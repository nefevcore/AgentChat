// ============================================================
// 宿主 usage 行单测（cr-538；cr-1175 批 2 起服务帧形态）：usage.report
// 受理 → 聚合并入账 → 非法 payload 拒收。cr-842 对账回填 + cr-871 水位
// 增量；cr-1904 对账事实源改账本 run-end 行（journal 退役）+ runId 精确对拍
// + origin 随补录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { makeUsageHostRow } from '../src/usage-row.ts';
import { HostServiceDesk } from '../src/service-desk.ts';

const ROOT = path.join('sandbox', 'test-host-usage-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

async function boot(): Promise<{ ctx: Context; desk: HostServiceDesk; dispose(): Promise<void> }> {
  const ctx = new Context();
  const desk = new HostServiceDesk();
  const fiber = ctx.plugin(makeUsageHostRow({ root: ROOT, desk }));
  await fiber;
  return { ctx, desk, dispose: () => fiber.dispose() };
}

/** 服务帧直投（report 档——reqId 缺席） */
const report = (desk: HostServiceDesk, payload: unknown): Promise<unknown> =>
  desk.handle({ svc: 'usage.report', reqId: undefined, payload }, null);

const meterPayload = (runId: string) => ({
  subject: 'usage-run' as const, agent: 'alpha', model: 'mock', finish: 'completed',
  usage: { prompt: 100, completion: 20, promptAccumulated: 150, steps: 2 },
  conversationId: 'user~alpha', runId,
});

describe('宿主 usage 行（usage.report 服务帧受理面）', () => {
  it('usage 帧 → 聚合并入账（byAgent prompt = 累加轨）+ 审计流水落盘', async () => {
    const h = await boot();
    try {
      await report(h.desk, meterPayload('run-r1'));
      const byAgent = h.ctx.usage.byAgent();
      expect(byAgent.alpha).toMatchObject({ runs: 1, steps: 2, prompt: 150, completion: 20 });
      // 审计流水（<root>/usage/usage-<date>.jsonl——主线聚合并单源）
      expect(fs.readdirSync(path.join(ROOT, 'usage')).filter((f) => f.endsWith('.jsonl')).length).toBe(1);
    } finally {
      await h.dispose();
    }
  });

  it('cr-1751：usage-run 带 origin=archive（归档整理轮）累加轨入账、覆盖轨 / KV 轨不记、pending 出清；流水带 origin', async () => {
    const h = await boot();
    try {
      // 普通 run 先锚定覆盖轨（prompt 100）
      await report(h.desk, meterPayload('run-normal'));
      // 整理轮步级实时段先到（宿主 pending）
      await report(h.desk, { subject: 'usage-step', agent: 'alpha', conversationId: 'user~alpha', runId: 'run-arch', step: 0, ts: 1, hit: 700_000, miss: 20_000, prompt: 720_000 });
      expect(h.ctx.usage.conversationTimeline('user~alpha')).toHaveLength(1);
      await report(h.desk, { ...meterPayload('run-arch'), origin: 'archive', usage: { prompt: 720_000, completion: 1, promptAccumulated: 1_436_000, steps: 2 } });
      // 累加轨计入（cr-1398 曾整体丢弃 → 压缩成本从看板蒸发）；覆盖轨停在普通 run
      expect(h.ctx.usage.byAgent().alpha).toMatchObject({ runs: 2, archiveRuns: 1, archiveTokens: 1_436_001, prompt: 1_436_150, lastContextPrompt: 100 });
      // KV 轨只剩普通 run 的 run 级单点；整理轮的 720k 步点已出清（不进 timeline）
      const tl = h.ctx.usage.conversationTimeline('user~alpha');
      expect(tl).toHaveLength(1);
      expect(tl.some((p) => p.prompt === 720_000)).toBe(false);
      const audit = fs.readdirSync(path.join(ROOT, 'usage')).filter((f) => f.endsWith('.jsonl'));
      expect(audit).toHaveLength(1);
      const lines = fs.readFileSync(path.join(ROOT, 'usage', audit[0]), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toHaveLength(2);
      expect(lines[0].origin).toBeUndefined();
      expect(lines[1]).toMatchObject({ agent: 'alpha', origin: 'archive' });
      // 普通 run 照常入账（通道仍活）
      await report(h.desk, meterPayload('run-normal-2'));
      expect(h.ctx.usage.byAgent().alpha.runs).toBe(3);
    } finally {
      await h.dispose();
    }
  });

  it('非法 payload fail-loud（handler 抛错——report 档 W/E 日志即丢，不炸通道）', async () => {
    const h = await boot();
    try {
      await report(h.desk, { ...meterPayload('run-bad'), agent: '' });
      expect(h.ctx.usage.byAgent()['']).toBeUndefined();
      // 通道仍活：好帧照常入账
      await report(h.desk, meterPayload('run-good'));
      expect(h.ctx.usage.byAgent().alpha.runs).toBe(1);
    } finally {
      await h.dispose();
    }
  });

  it('cr-842/cr-1904 对账回填：账本 run-end 有 audit 无 → 历史时间戳补录（带 runId/origin）；已到账不补；二次 boot 幂等', async () => {
    // 布置账本：agents/alpha/sessions/s1 的 run-end 行（usage 随行——cr-1489 起
    // 事实源；journal 退役）——A 已入 audit（收束信形态，带 runId）、B 与一条
    // 归档整理轮丢失（origin 必须随补录）+ 一条无 usage 行（不参与对拍）
    const sessDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 's1');
    fs.mkdirSync(sessDir, { recursive: true });
    const usageA = { prompt: 100, completion: 20, promptAccumulated: 150, totalAccumulated: 170, steps: 2 };
    const usageB = { prompt: 200, completion: 40, promptAccumulated: 300, totalAccumulated: 340, steps: 3 };
    const usageArch = { prompt: 700_000, completion: 10, promptAccumulated: 1_400_000, steps: 2 };
    fs.writeFileSync(path.join(sessDir, 'messages.jsonl'), [
      { type: 'run-end', run: 'run-ok', finish: 'completed', model: 'mock', usage: usageA, timestamp: Date.parse('2026-10-25T07:00:01.000Z') },
      { type: 'run-end', run: 'run-lost', finish: 'completed', model: 'mock', usage: usageB, timestamp: Date.parse('2026-10-25T08:00:00.000Z') },
      { type: 'run-end', run: 'run-archive-run-1', finish: 'completed', model: 'mock', usage: usageArch, origin: 'archive', timestamp: Date.parse('2026-10-25T09:00:00.000Z') },
      // 无 usage 的 run-end（错误收束）——不参与对拍
      { type: 'run-end', run: 'run-err', finish: 'error', model: 'mock', timestamp: Date.parse('2026-10-25T09:30:00.000Z') },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    // 预置 run-ok 已到账流水（收束信受理面形态——带 runId，cr-1904）
    const usageDir = path.join(ROOT, 'usage');
    fs.mkdirSync(usageDir, { recursive: true });
    fs.writeFileSync(path.join(usageDir, 'usage-2026-10-25.jsonl'), JSON.stringify({
      timestamp: '2026-10-25T07:00:01.500Z', agent: 'alpha', model: 'mock', finish: 'completed', usage: usageA, conversationId: 's1', runId: 'run-ok',
    }) + '\n');
    const readAll = (): any[] => fs.readdirSync(usageDir).filter((f) => f.endsWith('.jsonl')).sort()
      .flatMap((f) => fs.readFileSync(path.join(usageDir, f), 'utf-8').trim().split('\n')).map((l) => JSON.parse(l));
    // boot：对拍按 runId 判 run-ok 已到账 → 只补丢失的 B 与整理轮两条
    const h2 = await boot();
    try {
      const conv = h2.ctx.usage.byConversation()['s1'];
      expect(conv).toBeDefined();
      // 累加轨：A + 补录 B + 补录整理轮；覆盖轨 lastContextPrompt = B 的 200
      //（普通补录照常进覆盖轨；整理轮补录带 origin → 不进覆盖轨，仍是 B 而非 700k）
      expect(conv.prompt).toBe(150 + 300 + 1_400_000);
      expect(conv.runs).toBe(3);
      expect(conv.lastContextPrompt).toBe(200);
      expect(h2.ctx.usage.byAgent().alpha.archiveRuns).toBe(1);
      expect(h2.ctx.usage.byDay().map((d: any) => d.date)).toContain('2026-10-25');
      // 流水：预置 A + 两条补录行；补录行带 runId 与 origin，时间 = 账本时间
      const lines = readAll();
      expect(lines).toHaveLength(3);
      expect(lines.find((l) => l.runId === 'run-lost')).toMatchObject({ agent: 'alpha', conversationId: 's1', timestamp: '2026-10-25T08:00:00.000Z' });
      const arch = lines.find((l) => l.runId === 'run-archive-run-1');
      expect(arch).toMatchObject({ origin: 'archive', timestamp: '2026-10-25T09:00:00.000Z' });
    } finally {
      await h2.dispose();
    }
    // 幂等：补录后流水持 runId，二次 boot 不再补
    const h3 = await boot();
    try {
      expect(h3.ctx.usage.byConversation()['s1'].runs).toBe(3);
      expect(readAll()).toHaveLength(3);
    } finally {
      await h3.dispose();
    }
  });

  it('cr-1904 对拍回落：存量流水行无 runId → 五元组指纹容差判已到账（不重复补录）', async () => {
    const sessDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 's1');
    fs.mkdirSync(sessDir, { recursive: true });
    const usageA = { prompt: 100, completion: 20, promptAccumulated: 150, totalAccumulated: 170, steps: 2 };
    fs.writeFileSync(path.join(sessDir, 'messages.jsonl'), JSON.stringify({
      type: 'run-end', run: 'run-legacy', finish: 'completed', model: 'mock', usage: usageA, timestamp: Date.parse('2026-10-25T07:00:01.000Z'),
    }) + '\n');
    // 存量形态流水：同计量、无 runId（cr-1904 前落的行）
    const usageDir = path.join(ROOT, 'usage');
    fs.mkdirSync(usageDir, { recursive: true });
    fs.writeFileSync(path.join(usageDir, 'usage-2026-10-25.jsonl'), JSON.stringify({
      timestamp: '2026-10-25T07:00:02.000Z', agent: 'alpha', model: 'mock', finish: 'completed', usage: usageA, conversationId: 's1',
    }) + '\n');
    const h = await boot();
    try {
      expect(h.ctx.usage.byConversation()['s1'].runs).toBe(1);
    } finally {
      await h.dispose();
    }
  });

  it('cr-871 水位增量：已覆盖 session 跳过；回拨水位 → 照常补录且幂等', async () => {
    const s1 = path.join(ROOT, 'agents', 'alpha', 'sessions', 's1');
    fs.mkdirSync(s1, { recursive: true });
    fs.writeFileSync(path.join(s1, 'messages.jsonl'), JSON.stringify({
      type: 'run-end', run: 'run-l1', finish: 'completed', model: 'mock', timestamp: Date.now(),
      usage: { prompt: 10, completion: 2, promptAccumulated: 30, totalAccumulated: 32, steps: 1 },
    }) + '\n');
    const h0 = await boot();
    await h0.dispose();
    const wm = path.join(ROOT, 'usage', 'reconcile-watermark.json');
    expect(fs.existsSync(wm)).toBe(true);

    const s2 = path.join(ROOT, 'agents', 'alpha', 'sessions', 's2');
    fs.mkdirSync(s2, { recursive: true });
    fs.writeFileSync(path.join(s2, 'messages.jsonl'), JSON.stringify({
      type: 'run-end', run: 'run-l2', finish: 'completed', model: 'mock', timestamp: Date.now(),
      usage: { prompt: 20, completion: 4, promptAccumulated: 60, totalAccumulated: 64, steps: 2 },
    }) + '\n');
    fs.writeFileSync(wm, JSON.stringify({ at: new Date(Date.now() + 3600_000).toISOString() }));
    const h1 = await boot();
    try {
      expect(h1.ctx.usage.byConversation()['s2']).toBeUndefined();
    } finally {
      await h1.dispose();
    }

    fs.writeFileSync(wm, JSON.stringify({ at: new Date(0).toISOString() }));
    const h2 = await boot();
    try {
      expect(h2.ctx.usage.byConversation()['s2']?.runs).toBe(1);
      expect(h2.ctx.usage.byConversation()['s1']?.runs).toBe(1);
    } finally {
      await h2.dispose();
    }
  });
});
