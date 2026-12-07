// ============================================================
// ac-datetime/tests —— 日期注入（cr-1182 批2 全形态统一 before-run；cr-1462 单判定树两形态合一）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as agentsRow from 'ac-agents';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as datetimeRow from '../src/index';
import {
  datetimeLine, timeInfoLine, formatElapsed,
} from '../src/index';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const captured: LlmChatInput[] = [];
/** recordContext 捕获面（session 服务替身） */
const recorded: Array<{ id: string; agent: string; content: string; source: string; label?: string }> = [];

function scriptedProvider() {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      captured.push(input);
      yield { delta: 'ok' };
      yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
    },
  });
}

async function boot(ctx: Context, rows: unknown[], options?: Record<string, unknown>) {
  const fibers: Fiber[] = [];
  for (const row of rows) {
    const fiber = options === undefined ? ctx.plugin(row as any) : ctx.plugin(row as any, options);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return fibers;
}

function standardRows() {
  return [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] });
      },
    },
    agentsRow,
    loopRow,
  ];
}

/** session 替身行：recordContext 捕获到数组 */
function sessionStubRow() {
  return {
    name: 'session-stub',
    apply(c: Context) {
      c.provide('session', {
        recordContext(id: string, agent: string, content: string, extra: { source: string; label?: string }) {
          recorded.push({ id, agent, content, source: extra.source, ...(extra.label !== undefined ? { label: extra.label } : {}) });
        },
      });
    },
  };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('纯函数', () => {
  it('datetimeLine：仅日期 + 星期（YYYY-MM-DD 周X）', () => {
    expect(datetimeLine(new Date('2026-08-23T10:00:00Z'), 'UTC')).toBe('[当前时间] 2026-08-23 周日');
    expect(datetimeLine(new Date('2026-01-05T23:59:59Z'), 'UTC')).toBe('[当前时间] 2026-01-05 周一');
  });

  it('时区换算：同一时刻不同 tz 墙上日期不同', () => {
    const t = new Date('2026-08-23T20:00:00Z'); // UTC 20:00 = 上海 8/24 04:00
    expect(datetimeLine(t, 'UTC')).toContain('2026-08-23');
    expect(datetimeLine(t, 'Asia/Shanghai')).toContain('2026-08-24');
  });

  it('timeInfoLine：日期 + 时刻 + 间隔', () => {
    const line = timeInfoLine(new Date('2026-08-23T10:30:00Z'), 'UTC', 25 * 60 * 60 * 1000);
    expect(line).toBe('[当前时间] 2026-08-23 周日 10:30（距上次回复已过 25 小时）');
  });

  it('formatElapsed：分钟/小时组合', () => {
    expect(formatElapsed(30_000)).toBe('1 分钟');
    expect(formatElapsed(5 * 60_000)).toBe('5 分钟');
    expect(formatElapsed(60 * 60_000)).toBe('1 小时');
    expect(formatElapsed(90 * 60_000)).toBe('1 小时 30 分钟');
  });

  it('timeInfoLine 间隔格式：小时整 / 小时+分钟', () => {
    expect(timeInfoLine(new Date('2026-08-23T10:30:00Z'), 'UTC', 60 * 60 * 1000)).toContain('已过 1 小时');
  });
});

describe('行为（before-run 注入链——cr-1251 注入面）', () => {
  it('有会话键：日期锚经注入面进入消息数组 + 消费点事件发射；system 不含日期行', async () => {
    captured.length = 0;
    recorded.length = 0;
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], undefined);
    const consumed: Array<{ injectSource: string; label?: string; content: string }> = [];
    ctx.on('loop/inject-consumed', (agent, conversationId, _runId, items) => {
      expect(agent).toBe('__standard__');
      expect(conversationId).toBe('c1');
      for (const c of items) consumed.push({ injectSource: c.meta.injectSource, ...(c.meta.label !== undefined ? { label: c.meta.label } : {}), content: String(c.message.content) });
    });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const system = String(captured[0].messages[0].content);
    expect(system).toBe('BASE'); // DATETIME 段已移除——system 全静态
    // 注入体进入模型消息数组（尾部，包裹形态）
    const injected = captured[0].messages.filter((m) => String(m.content).includes('[当前时间]'));
    expect(injected).toHaveLength(1);
    // 消费点事件随行（元数据 = 落账面输入）
    expect(consumed).toHaveLength(1);
    expect(consumed[0]).toMatchObject({ injectSource: 'datetime', label: '日期锚' });
    expect(consumed[0].content).toMatch(/^\[当前时间\] \d{4}-\d{2}-\d{2} 周[日一二三四五六]$/);
  });

  it('conversationId 缺省（子 Agent / loop 直连）→ 不落盘不注入', async () => {
    captured.length = 0;
    recorded.length = 0;
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], undefined);
    await ctx.agentLoop.run({ model: 'mock-1', system: 'BASE', messages: [{ role: 'user', content: 'hi' }] });
    expect(recorded).toHaveLength(0);
    const system = String(captured[0].messages[0].content);
    expect(system).toBe('BASE');
  });

  it('cr-1233 dryRun（previewSystemPrompt 干跑）→ 不落盘不注入不写锚', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c-dry',
      messages: [], dryRun: true,
    });
    expect(recorded).toHaveLength(0);
    // 锚状态文件不写（凭空会话 + 下次真实 run 行为不变的根因锁）
    expect(fs.existsSync(path.join(root, 'files', '__standard__', 'datetime', '.day-anchor.json'))).toBe(false);
  });

  it('session 行未装 → 跳过（防重复注入）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const ctx = new Context();
    await boot(ctx, [...standardRows(), datetimeRow], undefined);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c2',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    expect(String(captured[0].messages[0].content)).toBe('BASE');
  });

  it('同日第二 run：状态文件已锚定今日 → 不重复落盘', async () => {
    recorded.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const anchorFile = path.join(root, 'files', '__standard__', 'datetime', '.day-anchor.json');
    fs.mkdirSync(path.dirname(anchorFile), { recursive: true });
    // cr-1198：锚须与产线同源时区（缺省 DEFAULT_TZ）——硬编码 'UTC' 在
    // Asia/Shanghai 00:00–08:00 窗口内写成前一日，锚必不匹配、用例恒败
    fs.writeFileSync(anchorFile, JSON.stringify({ c3: datetimeLine(new Date()) }), 'utf-8');
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c3',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
  });

  it('cr-1645：锚命中但回放读面无日期行（压缩出清）→ 重注日期行；回放在场 → 同日不重注', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    // 回放读面替身（账本最小面）：records() 按回放口径投影——被压缩边界
    // shadow 的行不出现（ac-ledger recordsFor，cr-1191）；消费点行经
    // loop/inject-consumed 入账。
    const replay: Array<{ source: string; content: string }> = [];
    const ctx = new Context();
    await boot(ctx, [...standardRows(), {
      name: 'session-replay-stub',
      apply(c: Context) {
        c.provide('session', { records: async () => [...replay] });
        c.on('loop/inject-consumed', (_a: string | undefined, _c: string | undefined, _r: string | undefined, items: Array<{ message: { content?: unknown }; meta: { injectSource: string } }>) => {
          for (const c of items) replay.push({ source: c.meta.injectSource, content: String(c.message.content) });
        });
      },
    }, datetimeRow], { root });
    const times = () => captured.at(-1)!.messages.filter((m) => String(m.content).includes('[当前时间]'));
    const run = (text: string) => ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c8',
      messages: [{ role: 'user', content: text }],
    });
    await run('hi');
    expect(times()).toHaveLength(1); // 首注日期锚
    await run('again');
    expect(times()).toHaveLength(0); // 同日已锚且回放在场 → 不注
    replay.length = 0; // 压缩：日期行被边界 shadow（.day-anchor 仍命中今日）
    await run('after-compaction');
    expect(times()).toHaveLength(1); // 重注
    const text = String(times()[0]!.content);
    expect(text.startsWith('<system-reminder>[当前时间] ')).toBe(true); // 包裹形态进模型数组
    expect(text.endsWith('</system-reminder>')).toBe(true);
    expect(text).not.toContain('距上次回复'); // 间隔 <1h → 纯日期行
    await run('next');
    expect(times()).toHaveLength(0); // 重注行回放在场 → 同日稳态
  });
});

describe('间隔注入（状态文件基准）', () => {
  it('距上次回复 ≥1h → 时间信息行追加到信封尾', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const stateFile = path.join(root, 'files', '__standard__', 'datetime', '.last-reply.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ lastReplyAt: Date.now() - 2 * 60 * 60 * 1000 }), 'utf-8');
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c4',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const last = captured[0].messages.at(-1);
    expect(String(last?.content)).toMatch(/\[当前时间\].*距上次回复已过 2 小时/);
    // cr-1462 两形态合一：同日首条 + 间隔超阈值 → 只有一条时间行（时间行已含
    // 日期，不再叠日期锚）；幂等键仍写（纯日期行形态）
    expect(captured[0].messages.filter((m) => String(m.content).includes('[当前时间]'))).toHaveLength(1);
    const anchorFile = path.join(root, 'files', '__standard__', 'datetime', '.day-anchor.json');
    expect((JSON.parse(fs.readFileSync(anchorFile, 'utf-8')) as Record<string, string>)['c4']).toMatch(/^\[当前时间\] \d{4}-\d{2}-\d{2} 周[日一二三四五六]$/);
  });

  it('同日第二 run 且间隔 ≥1h → 仍注时间信息行（间隔语义不受日内幂等抑制）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const dir = path.join(root, 'files', '__standard__', 'datetime');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.day-anchor.json'), JSON.stringify({ c7: datetimeLine(new Date()) }), 'utf-8');
    fs.writeFileSync(path.join(dir, '.last-reply.json'), JSON.stringify({ lastReplyAt: Date.now() - 3 * 60 * 60 * 1000 }), 'utf-8');
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const times = captured[0].messages.filter((m) => String(m.content).includes('[当前时间]'));
    expect(times).toHaveLength(1);
    expect(String(times[0]?.content)).toMatch(/距上次回复已过 3 小时/);
  });

  it('距上次回复 <1h → 不注入时间信息行', async () => {
    captured.length = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const stateFile = path.join(root, 'files', '__standard__', 'datetime', '.last-reply.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ lastReplyAt: Date.now() - 5 * 60_000 }), 'utf-8');
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c5',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // 间隔判定：无「距上次回复」行注入（cr-1251 后日期锚作为独立注入体在场——
    // 尾部不再是裸 'hi'，但不得出现间隔行）
    const contents = captured[0].messages.map((m) => String(m.content));
    expect(contents.some((c) => c.includes('距上次回复'))).toBe(false);
  });

  it('after-run 记录最后回复时刻（状态文件）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dt-'));
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), datetimeRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c6',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const stateFile = path.join(root, 'files', '__standard__', 'datetime', '.last-reply.json');
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as { lastReplyAt: number };
    expect(raw.lastReplyAt).toBeGreaterThan(Date.now() - 60_000);
  });
});
