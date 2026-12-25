// ============================================================
// face-runs.test.ts —— 宿主聚合面（cr-574）：session/tokens +
// runs/snapshot（digest 短路 + 活壳 run-state 合并）
//
// 数据源 = 临时数据根真文件（user 投影账本 + agent 域 journal 计量）；
// 编排面 = 假端口（run-state 帧形与活跃集投影）。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import { registerOpsFace } from '../src/face-ops.ts';
import { writeAgentConfig } from 'ac-agents-core';
import type { ShellAdminPort } from '../src/face-shell.ts';
import type { RunStateSnapshot } from 'ac-host-app/orchestrator';

type Handler = (params: unknown) => unknown;

function collect(): { web: { registerRpc(m: string, h: Handler): void }; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  return { web: { registerRpc: (m, h) => { handlers.set(m, h); } }, handlers };
}

/** ctx.get 全 undefined（config/usage 可选服务缺席 = 良定义降级） */
const ctx = { get: () => undefined } as unknown as Context;

function fakePort(states: Record<string, unknown>): ShellAdminPort {
  return {
    async ensureAgent() { throw new Error('不该拉起壳'); },
    handles() {
      return new Map(Object.entries(states).map(([agentId, st]) => [
        agentId,
        { control: async (frame: Record<string, unknown>) => {
          if (frame.op !== 'run-state') throw new Error('意外帧：' + String(frame.op));
          return st;
        } },
      ]));
    },
  };
}

function tmpRoot(tag: string): string {
  const root = path.join('sandbox', 'test-runs-face-' + tag + '-' + process.pid);
  fs.rmSync(root, { recursive: true, force: true });
  return root;
}

function writeSession(root: string, agent: string, cid: string, rows: Array<Record<string, unknown>>): void {
  // cr-998：消息流单源 agent 域（viewer 投影域退役）
  const dir = path.join(root, 'agents', agent, 'sessions', cid);
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

function writeJournal(root: string, agent: string, cid: string, lines: Array<Record<string, unknown>>): void {
  const file = path.join(root, 'agents', agent, 'sessions', cid, 'journal', 'partials.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
}

describe('session/tokens（宿主聚合）', () => {
  it('回放估算 + journal 计量 cache 面 + 预算分母（缺省 1M / settings.archive 覆盖）', async () => {
    const root = tmpRoot('tokens');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: '你好', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
      { role: 'agent', agent_id: 'a1', content: '在的', message_id: 'm2', timestamp: Date.parse('2026-10-22T01:00:01Z') },
    ]);
    writeJournal(root, 'a1', 'c1', [
      { type: 'journal-settled', run: 'r1', finish: 'ok', usage: { prompt: 100, completion: 10, promptAccumulated: 300, steps: 2, cacheHit: 50, cacheMiss: 20 } },
      { type: 'journal-settled', run: 'r2', finish: 'ok', usage: { prompt: 200, completion: 5, promptAccumulated: 400, steps: 1, cacheHit: 70, cacheMiss: 30 } },
    ]);
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out.messageCount).toBe(2);
      // 回放口径（cr-714）：'你好' = 1.2 → 2；'在的' = 1.2 → 2（agent 域
      // 终稿行与 viewer 投影行同源直估，无轨迹时两口径等值）
      expect(out.contextTokens).toBe(4);
      expect(out.maxContextTokens).toBe(1_000_000);
      expect(out.agentId).toBe('a1');
      // cr-1838 热面载荷无死字段：比例/档位前端按含固定开销分子本地算，
      // cache 面随 cr-232 删「最近一次」行后无读点
      expect(out).not.toHaveProperty('status');
      expect(out).not.toHaveProperty('cache');
      expect(out).not.toHaveProperty('usagePercent');

      // agent 差异层覆盖预算分母（cr-1036 批3：v3 写口——settings 拆 archive 单元）
      fs.mkdirSync(path.join(root, 'agents', 'a1'), { recursive: true });
      writeAgentConfig(root, { id: 'a1', settings: { archive: { maxContextTokens: 500 } } });
      const out2 = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out2.maxContextTokens).toBe(500);

      // 会话级上限（cr-1549：conv-settings 域 archiveMaxContextTokens——压过 agent 差异层；
      // 与判定者 Agent 无关）。ctx 带宿主 conv-settings 服务窄面（get）
      const ctxConv = {
        get: (name: string) => (name === 'convSettings' ? { get: (id: string) => (id === 'c1' ? { archiveMaxContextTokens: '300' } : {}) } : undefined),
      } as unknown as Context;
      const again = collect();
      registerOpsFace(again.web, ctxConv, { dataRoot: root });
      const out3 = await again.handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out3.maxContextTokens).toBe(300);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('cr-1876：预算分母按模型窗口钳位——手配 contextWindow / 壳侧 400 学习取 min；未知假定 256K；模型不可辨不钳（与壳侧 budgetsFor 同合成）', async () => {
    const root = tmpRoot('tokens-window');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: '你好', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    fs.mkdirSync(path.join(root, 'agents', 'a1'), { recursive: true });
    writeAgentConfig(root, { id: 'a1', provider: 'intranet', model: 'qwen-72b' });
    // 连接池手配：该模型 300K
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({
      llmProviders: { intranet: { base_url: 'http://x', defaultModel: 'qwen-72b', models: [{ model: 'qwen-72b', contextWindow: 300_000 }] } },
    }), 'utf-8');
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out.maxContextTokens).toBe(300_000);
      // 壳侧 400 自学习落盘（agents/<id>/archive-model-windows.json）→ min(手配, 学习)
      fs.writeFileSync(path.join(root, 'agents', 'a1', 'archive-model-windows.json'), JSON.stringify({ v: 1, models: { 'intranet/qwen-72b': { window: 200_000, at: 1 } } }), 'utf-8');
      const out2 = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out2.maxContextTokens).toBe(200_000);
      // 手配与学习皆无（窗口未知）→ 假定 256K（2026-10-08 承诺：探测失败默认 256K）
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ llmProviders: { intranet: { base_url: 'http://x', models: ['qwen-72b'] } } }), 'utf-8');
      fs.rmSync(path.join(root, 'agents', 'a1', 'archive-model-windows.json'));
      const out3 = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out3.maxContextTokens).toBe(256_000);
      // 会话级配置压不过物理窗口（会话模型经 conv-settings 覆盖为另一模型：窗口 100K）
      const ctxConv = {
        get: (name: string) => (name === 'convSettings' ? { get: (id: string) => (id === 'c1' ? { archiveMaxContextTokens: 150_000 } : {}), effective: (id: string) => (id === 'c1' ? { model: 'tiny@small' } : {}) } : undefined),
      } as unknown as Context;
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ llmProviders: { tiny: { base_url: 'http://y', models: [{ model: 'small', contextWindow: 100_000 }] } } }), 'utf-8');
      const again = collect();
      registerOpsFace(again.web, ctxConv, { dataRoot: root });
      const out4 = await again.handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out4.maxContextTokens).toBe(100_000);
      // 模型不可辨（无 model / 无池默认）→ 不钳：既有链原值
      writeAgentConfig(root, { id: 'a1' });
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ llmProviders: {} }), 'utf-8');
      const bare = collect();
      registerOpsFace(bare.web, ctx, { dataRoot: root });
      const out5 = await bare.handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out5.maxContextTokens).toBe(1_000_000);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('轨迹展开计入（cr-714）：物化段行 steps 轨迹按注入形状估算——工具型会话不再低估', async () => {
    const root = tmpRoot('tokens-traj');
    writeSession(root, 'a1', 't1', [
      { role: 'agent', agent_id: 'user', content: '查', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    // agent 域：物化段行（steps 轨迹——工具调用/结果大头）+ 终稿行
    const agentDir = path.join(root, 'agents', 'a1', 'sessions', 't1');
    fs.writeFileSync(path.join(agentDir, 'messages.jsonl'), [
      JSON.stringify({ role: 'agent', agent_id: 'user', content: '查', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z'), requestId: 'q1' }),
      JSON.stringify({
        role: 'agent', agent_id: 'a1', content: '', message_id: 'seg-r1-0', run: 'r1', source: 'segment',
        timestamp: Date.parse('2026-10-22T01:00:02Z'),
        steps: [{ content: '', toolCalls: [{ id: 'c1', name: 'read', arguments: '{"file_path":"a.ts"}', result: { ok: true, output: '文件内容' } }] }],
      }),
      JSON.stringify({ role: 'agent', agent_id: 'a1', content: '结果', message_id: 'm2', run: 'r1', source: 'run:r1', timestamp: Date.parse('2026-10-22T01:00:03Z') }),
    ].join('\n') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 't1' }) as Record<string, unknown>;
      // viewer 终稿（'查' + '结果'）+ agent 自著段行轨迹（工具名+参数+结果
      // JSON）都计入——旧口径（终稿层直估）只有 viewer 行
      expect((out.contextTokens as number) > 6).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('cr-1191：压缩会话回落路径不计 shadowed 旧代 + V3 digest 行单源不双计（sessionIndex 缺席 = replayTokensOf 盘读）', async () => {
    const root = tmpRoot('tokens-archived');
    // 现场形态（01a1fd60）：旧代 user 行 + 旧代技能注入行 + digest 行 + compaction 事件
    const digestText = '# 会话总结（归档整理版）';
    writeSession(root, 'a1', 'c9', [
      { role: 'agent', agent_id: 'user', content: '旧代消息（很长——足以让旧代读数显著大于新代）' + 'x'.repeat(4000), message_id: 'm1', timestamp: Date.parse('2026-11-21T12:00:00Z'), seq: 10 },
      { role: 'context', source: 'skill', content: '<skill_content name="old">\n' + 'y'.repeat(4000) + '\n</skill_content>', agent_id: 'a1', timestamp: Date.parse('2026-11-21T12:00:01Z'), seq: 11 },
      { role: 'context', source: 'archive-summary', content: digestText, agent_id: 'a1', label: '归档总结', timestamp: Date.parse('2026-11-21T13:01:24Z'), seq: 12 },
      { type: 'compaction', run: 'r-arch', boundarySeq: 11, timestamp: Date.parse('2026-11-21T13:01:25Z') },
      { role: 'agent', agent_id: 'user', content: '新代消息', message_id: 'm2', timestamp: Date.parse('2026-11-21T13:02:00Z'), seq: 13 },
    ]);
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 'c9' }) as Record<string, unknown>;
      const tokens = out.contextTokens as number;
      // 旧代两行（~8000 字符 ≈ 2400+ est）被 shadow 不计；新代 = digest(短) + 新消息
      expect(tokens).toBeGreaterThan(0);
      expect(tokens).toBeLessThan(500); // 旧代若漏滤将 >2400
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('cr-1194：P+delta 载荷——lastRunPrompt 有效时组装 pdelta；P=0 / 锚面缺席 / 跨代时不出场', async () => {
    const root = tmpRoot('tokens-pdelta');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: '你好', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    writeJournal(root, 'a1', 'c1', [
      { type: 'journal-settled', run: 'r1', finish: 'ok', usage: { prompt: 1200, completion: 10, promptAccumulated: 300, steps: 2 } },
    ]);
    try {
      // usage 桶在场（lastContextPrompt=1200）+ sessionIndex 锚面在场（estSince=37）
      const idxFace = (anchor: unknown) => ({ activeContextTokens: () => 50, pdeltaAnchorOf: () => anchor, sessionMeta: () => ({ speech: 1 }) });
      const ctxFull = { get: (k: string) => (k === 'usage'
        ? { conversationOf: (id: string) => (id === 'c1' ? { lastContextPrompt: 1200 } : undefined) }
        : k === 'sessionIndex'
          ? idxFace({ anchorTs: 1, estSince: 37 })
          : undefined) } as unknown as Context;
      const { web, handlers } = collect();
      registerOpsFace(web, ctxFull, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out.pdelta).toEqual({ prompt: 1200, estSince: 37 });
      // cr-1838：usage 行缺席 → P 回退 journal-settled 末行 prompt（盘读的唯一
      // 保留用途）；messageCount 走索引 speech 聚合
      const ctxJournal = { get: (k: string) => (k === 'sessionIndex' ? idxFace({ anchorTs: 1, estSince: 37 }) : undefined) } as unknown as Context;
      const { web: wj, handlers: hj } = collect();
      registerOpsFace(wj, ctxJournal, { dataRoot: root });
      const outj = await hj.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(outj.pdelta).toEqual({ prompt: 1200, estSince: 37 });
      expect(outj.messageCount).toBe(1);
      // 跨代守卫在锚面（返回 null）→ 载荷无 pdelta 字段（前端回落净估算）
      const ctxCross = { get: (k: string) => (k === 'usage'
        ? { conversationOf: (id: string) => (id === 'c1' ? { lastContextPrompt: 1200 } : undefined) }
        : k === 'sessionIndex'
          ? idxFace(null)
          : undefined) } as unknown as Context;
      const { web: w2, handlers: h2 } = collect();
      registerOpsFace(w2, ctxCross, { dataRoot: root });
      const out2 = await h2.get('session/tokens')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect('pdelta' in out2).toBe(false);
      // P=0（无计量会话——journal 无 settled 行）→ 不出场
      writeSession(root, 'a1', 'no-meter', [
        { role: 'agent', agent_id: 'user', content: '没跑过 run', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
      ]);
      const ctxNoP = { get: (k: string) => (k === 'sessionIndex' ? idxFace({ anchorTs: 1, estSince: 37 }) : undefined) } as unknown as Context;
      const { web: w3, handlers: h3 } = collect();
      registerOpsFace(w3, ctxNoP, { dataRoot: root });
      const out3 = await h3.get('session/tokens')!({ conversationId: 'no-meter' }) as Record<string, unknown>;
      expect('pdelta' in out3).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('无账本会话 = 全零载荷（不抛）', async () => {
    const root = tmpRoot('tokens-empty');
    fs.mkdirSync(root, { recursive: true });
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/tokens')!({ conversationId: 'ghost' }) as Record<string, unknown>;
      expect(out).toMatchObject({ conversationId: 'ghost', messageCount: 0, contextTokens: 0, maxContextTokens: 1_000_000 });
      expect(out).not.toHaveProperty('pdelta');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('session/kv-timeline（cr-714 去 stub）', () => {
  it('usage 服务在场 → conversationTimeline 透传（points 键）', async () => {
    const root = tmpRoot('kv');
    try {
      const { web, handlers } = collect();
      const timeline = [{ ts: 1, hit: 90, miss: 10 }, { ts: 2, hit: 80, miss: 20 }];
      const ctxUsage = { get: (k: string) => (k === 'usage' ? { conversationTimeline: (id: string) => (id === 'c1' ? timeline : []) } : undefined) } as unknown as Context;
      registerOpsFace(web, ctxUsage, { dataRoot: root });
      const out = await handlers.get('session/kv-timeline')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out).toEqual({ conversationId: 'c1', points: timeline });
      // 会话键未入账 = 空序列（前端空态）
      const out2 = await handlers.get('session/kv-timeline')!({ conversationId: 'ghost' }) as Record<string, unknown>;
      expect(out2).toEqual({ conversationId: 'ghost', points: [] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('usage 行缺席 = 空序列（不抛、不垫假数）', async () => {
    const root = tmpRoot('kv-nousage');
    fs.mkdirSync(root, { recursive: true });
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const out = await handlers.get('session/kv-timeline')!({ conversationId: 'c1' }) as Record<string, unknown>;
      expect(out).toEqual({ conversationId: 'c1', points: [] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('runs/snapshot（宿主聚合 + digest 短路）', () => {
  it('账本行扫描（无索引：messageCount 0 / 无 windows 诚实值，size 按域）+ 活壳 run-state 合并 + digest 短路', async () => {
    const root = tmpRoot('snap');
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问题', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
      { role: 'agent', agent_id: 'a1', content: '长回答'.repeat(50), message_id: 'm2', timestamp: Date.parse('2026-10-22T01:00:01Z') },
    ]);
    // 同一对桶会话的 user 镜像域账本（cr-1854 双账本：两端各一行）
    writeSession(root, 'user', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问题', message_id: 'u1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    writeSession(root, 'a2', 'a2~user', [
      { role: 'agent', agent_id: 'user', content: 'hi', message_id: 'm3', timestamp: Date.parse('2026-10-22T02:00:00Z') },
    ]);
    // 非对桶会话不入 ledgers（矩阵只认对桶；singles 读面另有归属）
    writeSession(root, 'a2', 'c-single', [
      { role: 'agent', agent_id: 'user', content: 'x', message_id: 'm9', timestamp: Date.parse('2026-10-22T02:00:00Z') },
    ]);
    try {
      const { web, handlers } = collect();
      const port = fakePort({
        a1: { busy: true, conversationId: 'a1~user', runId: 'r1', startedAt: 42, queuedTurns: 1 },
        a2: { busy: false, conversationId: null, runId: null, startedAt: null, queuedTurns: 0 },
      });
      registerOpsFace(web, ctx, { dataRoot: root, shellPort: () => port });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(typeof snap.digest).toBe('string');
      expect(snap.groups).toEqual([]);
      expect(snap.conversations).toBeUndefined(); // 旧全量会话面退役（无读侧）
      expect(snap.usageTotals).toBeUndefined(); // 死载荷退役（前端无读点）
      // cr-1611：活跃面 = activity[]（分桶一贯到载荷）；老壳顶层单 run 回执回填为桶
      expect(snap.activity).toEqual([{ agentId: 'a1', conversationId: 'a1~user', handle: 'a1~user~a1', run: { runId: 'r1', startedAt: 42 }, queue: [], pending: [] }]);
      const ledgers = snap.ledgers as Array<Record<string, unknown>>;
      expect(ledgers.map((l) => l.conversationId + '@' + l.domain).sort()).toEqual(['a1~user@a1', 'a1~user@user', 'a2~user@a2']);
      const own = ledgers.find((l) => l.domain === 'a1')!;
      // 无索引行（collect ctx 无 sessionIndex）= messageCount 0 / 无 windows 诚实值
      //（SQL 单源——尾部摘要 last 已随名册脱离退役）；size = 该域账本字节
      expect(own.messageCount).toBe(0);
      expect(own.windows).toBeUndefined();
      expect(own.size).toBe(fs.statSync(path.join(root, 'agents', 'a1', 'sessions', 'a1~user', 'messages.jsonl')).size);
      expect(own.last).toBeUndefined();
      const mirror = ledgers.find((l) => l.domain === 'user')!;
      expect(mirror.messageCount).toBe(0);

      // 同 digest 二轮 → unchanged 轻载荷
      const again = await handlers.get('runs/snapshot')!({ digest: snap.digest }) as Record<string, unknown>;
      expect(again).toMatchObject({ unchanged: true, digest: snap.digest });

      // 账本变化 → digest 变、重新展开
      fs.appendFileSync(path.join(root, 'agents', 'a2', 'sessions', 'a2~user', 'messages.jsonl'),
        JSON.stringify({ role: 'agent', agent_id: 'a2', content: 'x', message_id: 'm4', timestamp: Date.parse('2026-10-22T03:00:00Z') }) + '\n', 'utf-8');
      const third = await handlers.get('runs/snapshot')!({ digest: snap.digest }) as Record<string, unknown>;
      expect(third.unchanged).toBeUndefined();
      expect((third.ledgers as Array<Record<string, unknown>>).find((l) => l.domain === 'a2')!.messageCount).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('观测失败（cr-802）：全部壳探测失败 → unchanged 轻载荷（activity 不清空）；恢复后正常步进', async () => {
    const root = tmpRoot('snap-observe-fail');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: 'q', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    // 可切换观测态的 port：fail=true 时全部 run-state 帧抛错（模拟 manage 探针
    // 超时 / 慢帧挤兑——「偶发光环消失」的宿主侧源）
    let fail = false;
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      liveShellIds: () => ['a1'],
      async control(_agentId, frame) {
        if (fail && (frame as { op?: string }).op === 'run-state') throw new Error('manage 回执超时');
        return { runs: [{ conversationId: 'c1', runId: 'r1', startedAt: 42, queuedTurns: 0 }] };
      },
    };
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root, shellPort: () => port });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect((snap.activity as unknown[]).length).toBe(1);
      // 观测失败拍：unchanged 轻载荷——activity 投影不清空（光环不闪）
      fail = true;
      const degraded = await handlers.get('runs/snapshot')!({ digest: snap.digest }) as Record<string, unknown>;
      expect(degraded.unchanged).toBe(true);
      // 观测恢复：正常投影（run 真收束后 digest 步进、activity 清空）
      fail = false;
      const settled: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        liveShellIds: () => ['a1'],
        async control() { return { runs: [] }; },
      };
      const { web: w2, handlers: h2 } = collect();
      registerOpsFace(w2, ctx, { dataRoot: root, shellPort: () => settled });
      const third = await h2.get('runs/snapshot')!({ digest: snap.digest }) as Record<string, unknown>;
      expect(third.unchanged).toBeUndefined();
      expect(third.activity).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // cr-824 批二：poller 镜像优先——在场时读镜像（零现探），缺席退回现探。
  // cr-1611：activity[] 分桶载荷 + 指纹纳相位 / 工具名 / since / 排队 id / 等人 id（step 不进）。
  it('activityOf（cr-824 批二 / cr-1611）：读镜像出分桶；相位转移与排队 / 等人入指纹、step 不进；缺席 → 现探退路（老壳回执回填）', async () => {
    const root = tmpRoot('snap-poller');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: 'q', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    // 现探 port 若被走到即抛（证明镜像优先、零现探）
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      liveShellIds: () => ['a1'],
      async control() { throw new Error('镜像在场不得现探'); },
    };
    let mirrorState: RunStateSnapshot = {
      bootId: 'b1', busy: true,
      conversations: [{ conversationId: 'c1', run: { runId: 'r1', startedAt: 42 }, queue: [], pending: [] }],
      recentSettled: [],
    };
    const mirror = new Map<string, RunStateSnapshot>([['a1', mirrorState]]);
    const refresh = (): void => { mirror.set('a1', mirrorState); };
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root, shellPort: () => port, pollerSnapshot: () => mirror });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(snap.activity).toEqual([{ agentId: 'a1', conversationId: 'c1', handle: 'c1~a1', run: { runId: 'r1', startedAt: 42 }, queue: [], pending: [] }]);
      const of = async (digest: string): Promise<Record<string, unknown>> => await handlers.get('runs/snapshot')!({ digest }) as Record<string, unknown>;
      const acting = (step: number) => ({ runId: 'r1', startedAt: 42, phase: 'acting' as const, since: 50, step, tools: [{ name: 'pwsh', startedAt: 50 }] });
      // 相位转移（run 不变）→ digest 步进，载荷带相位与工具名
      mirrorState = { ...mirrorState, conversations: [{ conversationId: 'c1', run: acting(1), queue: [], pending: [] }] };
      refresh();
      const phaseSnap = await of(snap.digest as string);
      expect(phaseSnap.unchanged).toBeUndefined();
      expect(phaseSnap.digest).not.toBe(snap.digest);
      expect((phaseSnap.activity as Array<{ run: { phase: string } }>)[0]!.run.phase).toBe('acting');
      // step 递增 → digest 不变（否则每步推整份载荷）
      mirrorState = { ...mirrorState, conversations: [{ conversationId: 'c1', run: acting(7), queue: [], pending: [] }] };
      refresh();
      expect(await of(phaseSnap.digest as string)).toMatchObject({ unchanged: true });
      // 排队 id / 等人 id 入指纹；等人会话成桶（run 缺席）
      mirrorState = {
        ...mirrorState,
        conversations: [
          { conversationId: 'c1', run: acting(7), queue: [{ id: 'q1', enqueuedAt: 60, source: 'user' }], pending: [{ id: 'dur-1', kind: 'ask', since: 61 }] },
          { conversationId: 'c9', queue: [], pending: [{ id: 'dur-9', kind: 'approval', since: 62 }] },
        ],
      };
      refresh();
      const queued = await of(phaseSnap.digest as string);
      expect(queued.unchanged).toBeUndefined();
      expect(queued.activity).toEqual([
        { agentId: 'a1', conversationId: 'c1', handle: 'c1~a1', run: acting(7), queue: [{ id: 'q1', enqueuedAt: 60, source: 'user' }], pending: [{ id: 'dur-1', kind: 'ask', since: 61 }] },
        { agentId: 'a1', conversationId: 'c9', handle: 'c9~a1', queue: [], pending: [{ id: 'dur-9', kind: 'approval', since: 62 }] },
      ]);
      // 镜像端口返回 null（orchestrate:false 形态）→ 退回现探：新壳分桶回执原样成条
      const probe: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        liveShellIds: () => ['a1'],
        async control() { return { busy: true, conversations: [{ conversationId: 'c1', run: { runId: 'r2', startedAt: 7, phase: 'thinking', since: 8, step: 0, tools: [] }, queue: [], pending: [] }] }; },
      };
      const { web: w2, handlers: h2 } = collect();
      registerOpsFace(w2, ctx, { dataRoot: root, shellPort: () => probe, pollerSnapshot: () => null });
      const snap2 = await h2.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(snap2.activity).toEqual([{ agentId: 'a1', conversationId: 'c1', handle: 'c1~a1', run: { runId: 'r2', startedAt: 7, phase: 'thinking', since: 8, step: 0, tools: [] }, queue: [], pending: [] }]);
      // 老壳回执（runs[]）→ 回填无相位的桶
      const oldShell: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        liveShellIds: () => ['a1'],
        async control() { return { runs: [{ conversationId: 'c1', runId: 'r4', startedAt: 9 }] }; },
      };
      const { web: w3, handlers: h3 } = collect();
      registerOpsFace(w3, ctx, { dataRoot: root, shellPort: () => oldShell, pollerSnapshot: () => null });
      const snap3 = await h3.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(snap3.activity).toEqual([{ agentId: 'a1', conversationId: 'c1', handle: 'c1~a1', run: { runId: 'r4', startedAt: 9 }, queue: [], pending: [] }]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('群面（cr-579）：groups/<gid>/group.json 扫描 → 主线同形载荷 + 入指纹（成员变更 digest 变）', async () => {
    const root = tmpRoot('snap-groups');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: 'q', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    const gdir = path.join(root, 'groups', 'g1');
    fs.mkdirSync(gdir, { recursive: true });
    fs.writeFileSync(path.join(gdir, 'group.json'), JSON.stringify({ id: 'g1', name: '群一', members: ['a1', 'a2'], createdAt: 1 }), 'utf-8');
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(snap.groups).toEqual([{ groupId: 'g1', name: '群一', memberCount: 2, members: ['a1', 'a2'] }]);
      const again = await handlers.get('runs/snapshot')!({ digest: snap.digest as string }) as Record<string, unknown>;
      expect(again.unchanged).toBe(true);
      // 成员表变更（join）→ 指纹元素变化 → digest 变
      fs.writeFileSync(path.join(gdir, 'group.json'), JSON.stringify({ id: 'g1', name: '群一', members: ['a1', 'a2', 'a3'], createdAt: 1 }), 'utf-8');
      const third = await handlers.get('runs/snapshot')!({ digest: snap.digest as string }) as Record<string, unknown>;
      expect(third.unchanged).toBeUndefined();
      expect((third.groups as Array<{ memberCount: number }>)[0].memberCount).toBe(3);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('群成员流入账本行（cr-2025）：在册群 g-<gid>~<member> 账本行展开（windows / messageCount / size / updatedAt）；孤儿群流排除；对桶行不受影响', async () => {
    const root = tmpRoot('snap-group-stream');
    const ts = (minutesAgo: number) => Date.now() - minutesAgo * 60_000;
    // 对桶会话（甲 ⇄ user）——与群格并存
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问', message_id: 'm1', timestamp: ts(30) },
    ]);
    // 在册群 g-team 的成员流：a1 / a2 各一份账本（持有人 = 成员，各记各的）
    writeSession(root, 'a1', 'g-team~a1', [
      { role: 'agent', agent_id: 'a2', content: '群里说', message_id: 'g1', timestamp: ts(10) },
      { role: 'agent', agent_id: 'a1', content: '收到', message_id: 'g2', timestamp: ts(20) },
    ]);
    writeSession(root, 'a2', 'g-team~a2', [
      { role: 'agent', agent_id: 'a2', content: '群里说', message_id: 'g1', timestamp: ts(10) },
    ]);
    // 孤儿群流：群 g-gone 已注销（无 group.json），账本目录残留——不入矩阵
    writeSession(root, 'a1', 'g-gone~a1', [
      { role: 'agent', agent_id: 'a2', content: '旧群', message_id: 'o1', timestamp: ts(5) },
    ]);
    const gdir = path.join(root, 'meta', 'groups', 'g-team');
    fs.mkdirSync(gdir, { recursive: true });
    fs.writeFileSync(path.join(gdir, 'group.json'), JSON.stringify({ id: 'g-team', name: '团队', members: ['a1', 'a2'], createdAt: 1 }), 'utf-8');
    // 甲的 Agent 层通用上限 500：对桶行吃它；群成员流走机制群档（档键缺席 → 档缺省 120K，不回落通用上限）
    writeAgentConfig(root, { id: 'a1', settings: { archive: { maxContextTokens: 500 } } });
    // 真 SessionIndex 账面（SQL 口径的发言行数 / 时间窗——与 cr-1854 warm 用例同款）
    const { SessionIndex } = await import('ac-session-index/src/core.ts');
    const real = new SessionIndex(path.join(root, 'index', 'session-index.db'));
    const idxCtx = { get: (key: string) => (key === 'sessionIndex' ? {
      refreshStats: (cid: string) => real.refreshStats(root, cid),
      catalog: () => real.catalog(),
      ledgerCatalog: () => real.ledgerCatalog(),
      ledgerStats: (ids: string[], at: number) => real.ledgerStats(ids, at),
      drop: (cid: string) => real.drop(cid),
    } : undefined) } as unknown as Context;
    try {
      for (const cid of ['a1~user', 'g-team~a1', 'g-team~a2', 'g-gone~a1']) real.refreshConversation(root, cid);
      const { web, handlers } = collect();
      registerOpsFace(web, idxCtx, { dataRoot: root });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      const ledgers = snap.ledgers as Array<Record<string, unknown>>;
      // 孤儿流排除（与 activity 分类同以在册为准）；对桶行照旧
      expect(ledgers.map((l) => l.conversationId + '@' + l.domain).sort()).toEqual(['a1~user@a1', 'g-team~a1@a1', 'g-team~a2@a2']);
      const cell = ledgers.find((l) => l.conversationId === 'g-team~a1' && l.domain === 'a1')!;
      expect(cell.messageCount).toBe(2);
      expect(cell.windows).toEqual({ h1: 2, d1: 2, d3: 2, d7: 2, d30: 2 });
      expect(cell.size).toBe(fs.statSync(path.join(root, 'agents', 'a1', 'sessions', 'g-team~a1', 'messages.jsonl')).size);
      expect(cell.updatedAt).toBeGreaterThan(0);
      // 上下文热力分母（cr-1855 同链）：成员流 = 群档缺省 120K（模型窗口未知假定 256K 不钳），
      // 分子 = 该账本活跃代估算；对照对桶行吃甲的 Agent 层 500
      expect(cell.maxContextTokens).toBe(120_000);
      expect(cell.contextTokens).toBeGreaterThan(0);
      expect(ledgers.find((l) => l.conversationId === 'a1~user')!.maxContextTokens).toBe(500);
      // 群面载荷照旧（列轴成员 + 成员数）
      expect(snap.groups).toEqual([{ groupId: 'g-team', name: '团队', memberCount: 2, members: ['a1', 'a2'] }]);
    } finally {
      real.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('多 run 壳（cr-746 per-门）：老壳 runs 数组 / 顶层单 run 字段回填为会话桶，新壳 conversations 分桶透传', async () => {
    const root = tmpRoot('snap-multirun');
    writeSession(root, 'a1', 'c1', [
      { role: 'agent', agent_id: 'user', content: 'q1', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    writeSession(root, 'a1', 'c2', [
      { role: 'agent', agent_id: 'user', content: 'q2', message_id: 'm2', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    try {
      const { web, handlers } = collect();
      const port = fakePort({
        // 新形状：一壳两会话并行 run
        a1: {
          busy: true, conversationId: 'c1', runId: 'r1', startedAt: 10, queuedTurns: 0,
          runs: [
            { conversationId: 'c1', runId: 'r1', startedAt: 10, queuedTurns: 0 },
            { conversationId: 'c2', runId: 'r2', startedAt: 20, queuedTurns: 1 },
          ],
        },
        // 旧形状：单 run 顶层字段（升级壳共存期）
        a2: { busy: true, conversationId: 'c3', runId: 'r3', startedAt: 30, queuedTurns: 0 },
        // cr-1611 新形状：分桶回执（在跑会话 + 仅等人会话）
        a3: {
          busy: true,
          conversations: [
            { conversationId: 'c5', run: { runId: 'r5', startedAt: 40, phase: 'acting', since: 41, step: 2, tools: [{ name: 'read', startedAt: 41 }] }, queue: [{ id: 'q5', enqueuedAt: 45, source: 'agent' }], pending: [] },
            { conversationId: 'c6', queue: [], pending: [{ id: 'dur-6', kind: 'ask', since: 46 }] },
          ],
        },
      });
      registerOpsFace(web, ctx, { dataRoot: root, shellPort: () => port });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      // 最早活动在前（在跑看 run 起始；仅等人看提问时刻）
      const startedOf = (c: Record<string, unknown>): number => (c.run as { startedAt: number } | undefined)?.startedAt ?? (c.pending as Array<{ since: number }>)[0]?.since ?? 0;
      expect([...(snap.activity as Array<Record<string, unknown>>)].sort((x, y) => startedOf(x) - startedOf(y))).toEqual([
        { agentId: 'a1', conversationId: 'c1', handle: 'c1~a1', run: { runId: 'r1', startedAt: 10 }, queue: [], pending: [] },
        { agentId: 'a1', conversationId: 'c2', handle: 'c2~a1', run: { runId: 'r2', startedAt: 20 }, queue: [], pending: [] },
        { agentId: 'a2', conversationId: 'c3', handle: 'c3~a2', run: { runId: 'r3', startedAt: 30 }, queue: [], pending: [] },
        { agentId: 'a3', conversationId: 'c5', handle: 'c5~a3', run: { runId: 'r5', startedAt: 40, phase: 'acting', since: 41, step: 2, tools: [{ name: 'read', startedAt: 41 }] }, queue: [{ id: 'q5', enqueuedAt: 45, source: 'agent' }], pending: [] },
        { agentId: 'a3', conversationId: 'c6', handle: 'c6~a3', queue: [], pending: [{ id: 'dur-6', kind: 'ask', since: 46 }] },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('编排面缺席 = 空活跃集（会话扫描照常）', async () => {
    const root = tmpRoot('snap-noport');
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: 'q', message_id: 'm1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    try {
      const { web, handlers } = collect();
      registerOpsFace(web, ctx, { dataRoot: root });
      const snap = await handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      expect(snap.activity).toEqual([]);
      expect(snap.ledgers).toHaveLength(1);
      expect(snap.usageTotals).toBeUndefined(); // usage 行缺席 = 不垫假数
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('runs/snapshot 展开单源（cr-1185 批3：SQL roster 小表）', () => {
  it('索引未入账：messageCount 0 / 无 windows 诚实值 + last 退役，且高频面不隐式建索引', async () => {
    const root = tmpRoot('roster-auth-cold');
    // 账本形态：发言行之后还有 v2 事件行（run-end 晚于终稿——真实数据常态）
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问', message_id: 'm1', timestamp: Date.parse('2026-11-16T00:00:00Z') },
      { role: 'agent', agent_id: 'a1', content: '答', message_id: 'm2', run: 'r1', timestamp: Date.parse('2026-11-16T00:00:01Z') },
      { type: 'run-end', run: 'r1', finish: 'completed', timestamp: 1794800000000 },
    ]);
    // 假 sessionIndex：走真 SessionIndex（SQLite 真账面——不 mock SQL 语义）。
    const { SessionIndex } = await import('ac-session-index/src/core.ts');
    const real = new SessionIndex(path.join(root, 'index', 'session-index.db'));
    const idxCtx = { get: (key: string) => (key === 'sessionIndex' ? {
      // 忠实代理：refreshStats 只入 stat 面（不建 records 行）——把它写成
      // refreshConversation 会让「高频面不隐式建索引」的断言失去意义。
      refreshStats: (cid: string) => real.refreshStats(root, cid),
      catalog: () => real.catalog(),
      ledgerCatalog: () => real.ledgerCatalog(),
      ledgerStats: (ids: string[], at: number) => real.ledgerStats(ids, at),
      drop: (cid: string) => real.drop(cid),
    } : undefined) } as unknown as Context;
    try {
      const withIdx = collect();
      registerOpsFace(withIdx.web, idxCtx, { dataRoot: root });
      const snap = await withIdx.handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      const ledgers = snap.ledgers as Array<Record<string, unknown>>;
      expect(ledgers).toHaveLength(1);
      const c1 = ledgers[0]!;
      // 未入账（records 无行 → 账本级聚合无行）= 0 / 无 windows 诚实值；尾部摘要 last 退役
      expect(c1).toMatchObject({ conversationId: 'a1~user', domain: 'a1', messageCount: 0 });
      expect(c1.windows).toBeUndefined();
      expect(c1.size).toBeGreaterThan(0); // stat 面账本行在场（ledgerCatalog 不依赖 records）
      expect(c1.last).toBeUndefined();
      expect(real.ledgerStats(['a1~user'], Date.now())).toEqual([]); // 只读聚合不建索引
      // 硬约束：高频聚合面绝不可触发索引建立（cr-1138：全量预热是显式动作）。
      // 探针 = 只读 sessionMeta 仍返回 null（records 表无行）；files 表 stat 面
      // 由 refreshStats 正常入账，不作建索引证据。
      expect(real.sessionMeta(root, 'a1~user', { refresh: false })).toBeNull();
    } finally {
      real.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('索引已入账：账本行 = 该域账本发言行数 + 时间窗（cr-1854 双账本——同一会话两端各一行，上下不对称）；时间窗老化入指纹', async () => {
    const root = tmpRoot('roster-auth-warm');
    // 墙钟锚定（时间窗相对 now 统计；时间桶入指纹——用假 Date 推进 6 分钟验 digest 步进）
    const base = Date.parse('2026-12-18T08:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'], now: base });
    const ts = (minutesAgo: number) => base - minutesAgo * 60_000;
    // 账本形态：发言行之后还有 v2 事件行（run-end 晚于终稿——真实数据常态）
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问', message_id: 'm1', timestamp: ts(30) },
      { role: 'agent', agent_id: 'a1', content: '答', message_id: 'm2', run: 'r1', timestamp: ts(120) },
      { type: 'run-end', run: 'r1', finish: 'completed', timestamp: ts(120) + 1 },
    ]);
    // 对端账本（user 镜像域）：记的是 user 侧投递行——行数 / 时标与 a1 域各算各的
    writeSession(root, 'user', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问', message_id: 'u1', timestamp: ts(30) },
      { role: 'agent', agent_id: 'a1', content: '答', message_id: 'u2', timestamp: ts(120) + 2 },
      { role: 'agent', agent_id: 'user', content: '再问', message_id: 'u3', timestamp: ts(2 * 24 * 60) },
    ]);
    // 非对桶会话不入 ledgers（singles 读面另有归属）
    writeSession(root, 'a2', 'c-single', [
      { role: 'agent', agent_id: 'user', content: '早', message_id: 'n1', timestamp: ts(60) },
    ]);
    // Agent 层预算覆盖（cr-1855 分母 = session/tokens 同一解析链）
    writeAgentConfig(root, { id: 'a1', settings: { archive: { maxContextTokens: 500 } } });
    const { SessionIndex } = await import('ac-session-index/src/core.ts');
    const real = new SessionIndex(path.join(root, 'index', 'session-index.db'));
    const idxCtx = { get: (key: string) => (key === 'sessionIndex' ? {
      refreshStats: (cid: string) => real.refreshStats(root, cid),
      catalog: () => real.catalog(),
      ledgerCatalog: () => real.ledgerCatalog(),
      ledgerStats: (ids: string[], at: number) => real.ledgerStats(ids, at),
      drop: (cid: string) => real.drop(cid),
    } : undefined) } as unknown as Context;
    try {
      // 显式读面建索引（模拟 session/meta RPC / historyView 访问——预热归它们）
      real.refreshConversation(root, 'a1~user');
      real.refreshConversation(root, 'c-single');
      expect(real.catalog().length).toBe(2);

      const warm = collect();
      registerOpsFace(warm.web, idxCtx, { dataRoot: root });
      const snap = await warm.handlers.get('runs/snapshot')!({}) as Record<string, unknown>;
      const ledgers = snap.ledgers as Array<Record<string, unknown>>;
      expect(ledgers.map((l) => l.conversationId + '@' + l.domain).sort()).toEqual(['a1~user@a1', 'a1~user@user']);
      const own = ledgers.find((l) => l.domain === 'a1')!;
      // SQL 发言行数口径：a1 域 = 2 发言行（run-end 事件行不计）；窗口按行时标
      expect(own.messageCount).toBe(2);
      expect(own.windows).toEqual({ h1: 1, d1: 2, d3: 2, d7: 2, d30: 2 });
      expect(own.size).toBe(fs.statSync(path.join(root, 'agents', 'a1', 'sessions', 'a1~user', 'messages.jsonl')).size);
      // 对端账本各算各的：user 域 3 行（2 天前一行只落 d3 窗）——同一会话上下不对称
      const mirror = ledgers.find((l) => l.domain === 'user')!;
      expect(mirror.messageCount).toBe(3);
      expect(mirror.windows).toEqual({ h1: 1, d1: 2, d3: 3, d7: 3, d30: 3 });
      expect(snap.usageTotals).toBeUndefined();
      // 上下文热力（cr-1855）：a1 账本 = 活跃代估算 / Agent 层预算上限（同 session/tokens 链）；
      // user 镜像账本无 LLM 上下文——两字段都不带
      expect(own.contextTokens).toBeGreaterThan(0);
      expect(own.maxContextTokens).toBe(500);
      expect(mirror).not.toHaveProperty('contextTokens');
      expect(mirror).not.toHaveProperty('maxContextTokens');


      // 时间窗随墙钟老化：无文件变更，跨过 5 分钟时间桶 → digest 步进、不再 unchanged
      vi.setSystemTime(base + 6 * 60_000);
      const later = await warm.handlers.get('runs/snapshot')!({ digest: snap.digest as string }) as Record<string, unknown>;
      expect(later.unchanged).toBeUndefined();
      expect(later.digest).not.toBe(snap.digest);
      // 桶内推 1 分钟：指纹不变
      vi.setSystemTime(base + 7 * 60_000);
      const sameBucket = await warm.handlers.get('runs/snapshot')!({ digest: later.digest as string }) as Record<string, unknown>;
      expect(sameBucket).toMatchObject({ unchanged: true, digest: later.digest });
    } finally {
      vi.useRealTimers();
      real.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

});

describe('runs/snapshot single-flight（cr-980 #1）', () => {
  it('并发调用共享同一趟（慢活跃集探测只发生一次），digest 各自对账', async () => {
    const root = tmpRoot('flight');
    writeSession(root, 'a1', 'a1~user', [
      { role: 'agent', agent_id: 'user', content: '问', message_id: 'm1', timestamp: Date.parse('2026-11-10T00:00:00Z') },
    ]);
    try {
      const { web, handlers } = collect();
      let probes = 0;
      const port: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        handles() {
          return new Map([['a1', {
            control: async (frame: Record<string, unknown>) => {
              probes += 1;
              await new Promise((r) => setTimeout(r, 30)); // 慢探测——拉开并发窗口
              return { busy: false };
            },
          }]]);
        },
      };
      registerOpsFace(web, ctx, { dataRoot: root, shellPort: () => port });
      await new Promise((r) => setTimeout(r, 80)); // 预热航班落定
      const before = probes;
      const [a, b] = await Promise.all([
        handlers.get('runs/snapshot')!({}),
        handlers.get('runs/snapshot')!({}),
      ]) as Array<Record<string, unknown>>;
      expect(probes - before).toBe(1); // 共享一趟：run-state 只探一次
      expect(a.digest).toBe(b.digest);
      expect(a.conversations).toEqual(b.conversations);
      // 共享航班结果对各自 digest 对账：同 digest → unchanged 轻载荷
      const c = await handlers.get('runs/snapshot')!({ digest: a.digest }) as Record<string, unknown>;
      expect(c).toMatchObject({ unchanged: true, digest: a.digest });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
