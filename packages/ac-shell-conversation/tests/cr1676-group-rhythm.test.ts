// ============================================================
// cr-1676：壳侧 CONVERSATION 段 + 群节奏引导——**装配链测试**。
//
// cr-1650/cr-1657 把群块修正与节奏注入挂在主线 ac-conversation 上，单测全绿
// 但该包从未装进壳（壳侧会话行 = ac-shell-conversation），成员流零落账。
// 本文件经 makeConversationRow 真实 boot 壳树（loop / ledger / conversation +
// 群 / agents 服务面），断言的是「壳里真的装配上了」而不是函数能跑。
// 数据根恒 sandbox 独立目录。
//
// cr-1728：档位化 + 失控档熔断的装配链断言——熔断在 receiveEnvelope 决策点
//（成员帖超线 → 只落账）：同一棵真树里验「不起 run」「用户帖豁免」「线内照常」
//「线可调」。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { makeLedgerRow, readLedger } from 'ac-ledger';
import { makeConversationRow, type ConversationService } from 'ac-shell-conversation';
import { makeEnvelope, makeEventEnvelope } from 'ac-envelope-core';
import { writeAgentConfig } from 'ac-agents-core';
import { rhythmGuideLine, GROUP_RHYTHM_SOURCE } from '../src/group-rhythm.ts';

const ROOT = path.join('sandbox', 'test-cr1676-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const SHELL_ROWS = ['fs-tools', 'shell-tools'].map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
const GID = 'g-room';
/** settings.group 注入位（cr-1728：rhythmThreshold 覆盖用例） */
let rhythmSettings: Record<string, unknown> | undefined;

function seedAgent(agentId: string, name?: string): void {
  writeAgentConfig(ROOT, { id: agentId, model: 'mock-1', ...(name !== undefined ? { name } : {}) } as never, { shellRows: SHELL_ROWS });
}

function seedGroup(gid: string, members: string[], description?: string): void {
  fs.mkdirSync(path.join(ROOT, 'meta', 'groups', gid), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'groups', gid, 'group.json'),
    JSON.stringify({ id: gid, name: '愉快玩耍', members, createdAt: 1, ...(description !== undefined ? { description } : {}) }), 'utf-8');
}

/** 群账本（user 域——recentPosts 的读面）直写帖 */
function seedPosts(gid: string, posts: Array<{ content: string; from: string; ts: number }>): void {
  const dir = path.join(ROOT, 'agents', 'user', 'sessions', gid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
    { type: 'session-header', version: 1, createdAt: 't', participants: ['user'], kind: 'user' },
    ...posts.map((p, i) => ({ role: 'agent', content: p.content, agent_id: p.from, message_id: 'p' + i, timestamp: p.ts })),
  ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

type ChatMessage = { role: string; content: string };

/** 真树 boot：tools → llm → mock → loop → ledger → agents 面 → group 面 → conversation
 *  行（makeConversationRow——与 apps/shell/boot.ts rowAssemblers 同一工厂）。 */
async function bootShell(agentId: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow]) fibers.push(ctx.plugin(row as never, undefined as never));
  const chatMessages: ChatMessage[][] = [];
  fibers.push(ctx.plugin({
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      c.llm.register('mock', () => ({
        stream: async function* (input: { messages: Array<{ role: string; content: string }> }) {
          chatMessages.push(input.messages.map((m) => ({ role: m.role, content: m.content })));
          yield { delta: '[回复]' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-1'] });
    },
  }));
  fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId })));
  // agents / group 服务面：最小桩（ac-shell-rows 依赖本包——测试不能反向引）。
  // 形状对齐壳垫片消费口：agents.get / settingsOf；group.get / recentPosts。
  class AgentsStub extends Service {
    constructor(c: Context) { super(c, 'agents'); }
    get(id: string) { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', id, 'agent.json'), 'utf-8')); } catch { return undefined; } }
    settingsOf(_id: string, name?: string) { return name === undefined ? {} : name === 'group' ? rhythmSettings : undefined; }
  }
  class GroupStub extends Service {
    constructor(c: Context) { super(c, 'group'); }
    get(id: string) { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'groups', id, 'group.json'), 'utf-8')); } catch { return undefined; } }
    recentPosts(gid: string, viewer: string, sinceMs: number) {
      // 与 GroupShim.recentPosts 同算法（读 user 域群账本）——这里文件小，全读
      const file = path.join(ROOT, 'agents', 'user', 'sessions', gid, 'messages.jsonl');
      let rows: Array<{ role: string; content: string; agent_id: string; timestamp: number }> = [];
      try { rows = fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* 无账本 = 零计数 */ }
      const posts = rows.filter((r) => r.role === 'agent');
      let lastOwnAt = 0;
      for (const r of posts) if (r.agent_id === viewer && r.timestamp > lastOwnAt) lastOwnAt = r.timestamp;
      const wake = posts.filter((r) => r.timestamp > lastOwnAt && r.agent_id !== 'user' && r.agent_id !== viewer);
      const names = [viewer];
      const d = (this.ctx.get('agents', false) as { get(id: string): { name?: string } | undefined } | undefined)?.get(viewer)?.name;
      if (d !== undefined && d !== '') names.push(d);
      return {
        total: posts.filter((r) => r.timestamp >= sinceMs).length,
        mine: posts.filter((r) => r.timestamp >= sinceMs && r.agent_id === viewer).length,
        wake: { count: wake.length, mentioned: wake.filter((r) => names.some((n) => n !== '' && r.content.includes('@' + n))).length },
        userWake: posts.some((r) => r.timestamp > lastOwnAt && r.agent_id === 'user'),
      };
    }
  }
  fibers.push(ctx.plugin(AgentsStub));
  fibers.push(ctx.plugin(GroupStub));
  fibers.push(ctx.plugin(makeConversationRow({ dataRoot: ROOT, agentId, rowToolFace: () => ({ 'fs-tools': ['read'] }) })));
  for (const fiber of fibers) await fiber;
  return { ctx, fibers, chatMessages, conv: ctx.get('conversation', false) as unknown as ConversationService };
}

async function dispose(fibers: Fiber[]): Promise<void> {
  for (const fiber of [...fibers].reverse()) {
    if (fiber.uid !== null) await fiber.dispose();
  }
}

describe('cr-1676 壳侧装配：CONVERSATION 段 + 群节奏引导经 makeConversationRow 真实生效', () => {
  it('system prompt（900 区）含群块：成员流键查册 → [当前群聊]/[群聊成员]/[群聊简介]/[群聊称呼]；不含节奏数字', async () => {
    seedAgent('news', '莉莉新闻');
    seedAgent('nana', '小七');
    seedGroup(GID, ['news', 'nana'], '约定：不要一次说太多');
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const system = await (ctx.get('conversation', false) as unknown as ConversationService).previewSystemPrompt('g-room~news');
      expect(system).toContain('[当前群聊] 愉快玩耍（g-room~news）');
      expect(system).toContain('[群聊成员]');
      expect(system).toContain('小七 (nana)');
      expect(system).not.toContain('news (news)'); // 显示名缺席 / 同名 → 只渲染 id
      expect(system).toContain('[群聊简介] 约定：不要一次说太多');
      expect(system).toContain('[群聊称呼]');
      expect(system).not.toContain('你正在与'); // 不再把 gid 当 1v1 对端
      expect(system).not.toContain('群聊节奏'); // 每 run 变化的量不进 900 区
      expect(chatMessages).toHaveLength(0); // 预览不触模型
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('非群会话照旧：uuid 渲染 [当前会话]；群键查册不中仍走 1v1', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news']);
    const { ctx, fibers } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.previewSystemPrompt('01a2011e-54fe-7a4f-b1e3-3fcd8e58e174')).toBe('[当前会话] 01a2011e-54fe-7a4f-b1e3-3fcd8e58e174');
      expect(await conv.previewSystemPrompt('someone~news')).toContain('[当前对话对象] 你正在与 someone（someone）对话');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('群广播入站 → 模型消息末位含 [引导 群聊节奏]（含唤醒提及面）+ 账本落 inject 行（injectSource）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    const now = Date.now();
    seedPosts(GID, [
      { content: '@莉莉新闻 这条你看看', from: 'nana', ts: now - 50_000 },
      { content: '大家觉得呢', from: 'neko', ts: now - 40_000 },
      { content: '我来补充一点', from: 'nana', ts: now - 30_000 },
    ]);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-in-1', sender: 'nana', to: 'news',
        payload: { text: '我来补充一点', broadcast: true, delivery: 'queue' } });
      expect(await conv.receiveEnvelope(env, { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(1);
      const msgs = chatMessages[0]!;
      expect(String(msgs[0]?.content)).toContain('[当前群聊] 愉快玩耍'); // system 首位
      // 引导行在触发消息之后（消息数组尾部），不在 system
      const guide = msgs.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide).toHaveLength(1);
      expect(guide[0]!.content).toContain('近 1 小时群内 3 条，你发了 0 条');
      expect(guide[0]!.content).toContain('本次唤醒 3 条成员帖，其中 1 条 @你');
      expect(guide[0]!.content).not.toContain('未提及你');
      expect(guide[0]!.content).toMatch(/@你。(<\/system-reminder>)?$/); // cr-1713：@ 计数之后不接「未提及你」（外层 system-reminder 包装除外）
      expect(guide[0]!.content).not.toContain('本轮由用户发言唤醒');
      expect(msgs.indexOf(guide[0]!)).toBeGreaterThan(msgs.findIndex((m) => m.content === '我来补充一点'));
      // 落账：inject 行进账本（消费点统一落账——收束后物化为 messages.jsonl 的 inject 行；
      // 下轮回放可见，字节 = run 内所见）
      const dir = path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news');
      const injected = readLedger(dir).rows.filter((r) => (r as { injectSource?: string }).injectSource === GROUP_RHYTHM_SOURCE);
      expect(injected).toHaveLength(1);
      expect(String(injected[0]!.content)).toContain('[引导 群聊节奏]');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('群广播入站、无显式 @（cr-1713）→ 引导行只有近窗计数：不写唤醒面，不出现「未提及你」/「@你」', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    const now = Date.now();
    seedPosts(GID, [
      { content: '大家觉得呢', from: 'neko', ts: now - 50_000 },
      { content: '我来补充一点', from: 'nana', ts: now - 40_000 },
      { content: '莉莉新闻 不带 @ 不算点名', from: 'neko', ts: now - 30_000 },
    ]);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-in-2', sender: 'nana', to: 'news',
        payload: { text: '我来补充一点', broadcast: true, delivery: 'queue' } });
      expect(await conv.receiveEnvelope(env, { fresh: true })).toBe('settled');
      const guide = chatMessages[0]!.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide).toHaveLength(1);
      expect(guide[0]!.content).toContain('[引导 群聊节奏] 近 1 小时群内 3 条，你发了 0 条，档位：平静。');
      expect(guide[0]!.content).not.toContain('本次唤醒');
      expect(guide[0]!.content).not.toContain('未提及你');
      expect(guide[0]!.content).not.toContain('@你');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('用户发言触发（cr-1678：致谢场景）→ 引导行标「本轮由用户发言唤醒」，不出现「未提及你」/ 沉默提示', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    const now = Date.now();
    seedPosts(GID, [
      { content: '我来补充一点', from: 'nana', ts: now - 50_000 },
      { content: '感谢大家今晚的验证', from: 'user', ts: now - 20_000 },
    ]);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-user-1', sender: 'user', to: 'news',
        payload: { text: '感谢大家今晚的验证', broadcast: true, delivery: 'queue' } });
      expect(await conv.receiveEnvelope(env, { fresh: true })).toBe('settled');
      const guide = chatMessages[0]!.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide).toHaveLength(1);
      // 另有 1 条成员帖且没 @：仍只到「本轮由用户发言唤醒」——不接「未回应」（cr-1714）
      expect(guide[0]!.content).toMatch(/本轮由用户发言唤醒。(<\/system-reminder>)?$/);
      expect(guide[0]!.content).not.toContain('未回应');
      expect(guide[0]!.content).not.toContain('未提及你');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  /** cr-1728：窗内 n 帖的风暴种子（三成员轮发，全落在 1 小时窗内）；extra 追加其后的帖 */
  function seedStorm(n: number, extra: Array<{ content: string; from: string; ts: number }> = []): void {
    const now = Date.now();
    seedPosts(GID, [
      ...Array.from({ length: n }, (_, i) => ({
        content: '风暴帖 ' + i, from: ['nana', 'neko', 'tester'][i % 3]!, ts: now - 3_500_000 + i * 1_000,
      })),
      ...extra.map((p, i) => ({ ...p, ts: now - 10_000 + i })),
    ]);
  }

  it('失控档熔断（cr-1728）：窗内群帖超线 → 成员帖只落账不唤醒——不起 run、不耗模型，行已在成员流账本、inbox 无在途标记', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedStorm(61);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const outcome = await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-storm-1', sender: 'nana', to: 'news',
        payload: { text: '风暴续帖', broadcast: true, delivery: 'queue' } }), { fresh: true });
      expect(outcome).toBe('ledger-only');
      expect(chatMessages).toHaveLength(0); // 不起 run
      // 行已落账：无补跑也不丢事实（下一轮 run 的 history 自带）
      const rows = readLedger(path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news')).rows;
      expect(rows.filter((r) => r.role === 'agent' && r.agent_id === 'nana').map((r) => r.content)).toEqual(['风暴续帖']);
      // 只落账不是待消费信：无 inbox 在途标记（壳重启不会把它重投成 run）
      expect((ctx.get('ledger', false) as unknown as { inboxSnapshot(): { size: number } }).inboxSnapshot().size).toBe(0);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
  it('熔断前已排队的在途标记（cr-1728）：壳换代后恢复面重投到熔断 → 只落账并清标记（不滞留 inbox、不起 run）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedStorm(61);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const ledger = ctx.get('ledger', false) as unknown as { inboxStore(uuid: string, env: unknown): void; inboxSnapshot(): { size: number } };
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-storm-recover', sender: 'nana', to: 'news',
        payload: { text: '换代前排队帖', broadcast: true, delivery: 'queue' } });
      ledger.inboxStore(GID + '~news', env); // 熔断前 busy 排队时打上的在途标记
      expect(ledger.inboxSnapshot().size).toBe(1);
      expect(await conv.receiveEnvelope(env, { fresh: true }, { recovered: true })).toBe('ledger-only');
      expect(chatMessages).toHaveLength(0);
      expect(ledger.inboxSnapshot().size).toBe(0); // 只落账即消费完毕
      const rows = readLedger(path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news')).rows;
      expect(rows.filter((r) => r.role === 'agent' && r.agent_id === 'nana').map((r) => r.content)).toEqual(['换代前排队帖']);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);


  it('失控档不熔断用户发言（cr-1728）：同一风暴窗内用户帖照常起 run；引导行 = 已失控档 + 冷却事实 + 本轮由用户发言唤醒', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedStorm(70, [{ content: '先别刷屏', from: 'user', ts: 0 }]);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-storm-user', sender: 'user', to: 'news',
        payload: { text: '先别刷屏', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(1);
      const guide = chatMessages[0]!.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide).toHaveLength(1);
      expect(guide[0]!.content).toContain('近 1 小时群内 71 条，你发了 0 条，档位：已失控。');
      expect(guide[0]!.content).toContain('群聊冷却中：成员的发言不再唤醒其他成员，近 1 小时群帖数回落到 60 条以内后恢复');
      expect(guide[0]!.content).toMatch(/本轮由用户发言唤醒。(<\/system-reminder>)?$/);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('线内不熔断（cr-1728）：窗内恰在线上（未超）成员帖照常起 run、引导行标「热烈」无冷却句；settings.group.rhythmThreshold 可调线', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedStorm(60);
    const first = await bootShell('news');
    try {
      const conv = first.ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-inline', sender: 'nana', to: 'news',
        payload: { text: '线内帖', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      const guide = first.chatMessages[0]!.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide[0]!.content).toContain('近 1 小时群内 60 条，你发了 0 条，档位：热烈。');
      expect(guide[0]!.content).not.toContain('冷却');
    } finally {
      await dispose(first.fibers);
    }
    // 线可调：rhythmThreshold = 50 → 同一窗（60 帖）已超线 → 熔断
    rhythmSettings = { rhythmThreshold: 50 };
    try {
      const second = await bootShell('news');
      try {
        const conv = second.ctx.get('conversation', false) as unknown as ConversationService;
        expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-inline-50', sender: 'nana', to: 'news',
          payload: { text: '超线帖', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('ledger-only');
        expect(second.chatMessages).toHaveLength(0);
      } finally {
        await dispose(second.fibers);
      }
    } finally {
      rhythmSettings = undefined;
    }
  }, 40_000);

  it('熔断只作用于群成员帖（cr-1728）：同一风暴窗内 1v1 信封与事件信封照常起 run（非 broadcast 不经熔断闸）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedStorm(80);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: 'news~user', requestId: 'p-storm', sender: 'user', to: 'news', payload: { text: '私聊' } }), { fresh: true })).toBe('settled');
      expect(await conv.receiveEnvelope(makeEventEnvelope({ uuid: GID + '~news', requestId: 'ev-storm', to: 'news', origin: 'timer', text: '定时唤醒', sentAt: Date.now() }), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(2);
      // 事件轮照常拿到引导行：如实标已失控（熔断的是「成员帖不唤醒」，不是「本 run 不该跑」）
      const guide = chatMessages[1]!.filter((m) => m.role === 'user' && m.content.includes('[引导 群聊节奏]'));
      expect(guide[0]!.content).toContain('档位：已失控');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
  it('非群会话不注入；干跑（previewSystemPrompt）不注入', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana']);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: 'news~user', requestId: 'p1', sender: 'user', to: 'news', payload: { text: '私聊' } }), { fresh: true })).toBe('settled');
      expect(chatMessages[0]!.some((m) => m.content.includes('群聊节奏'))).toBe(false);
      expect(await conv.previewSystemPrompt(GID + '~news')).not.toContain('群聊节奏');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

describe('rhythmGuideLine（纯函数）', () => {
  it('四档刻度（cr-1728）：线 60 → 20 平静 / 40 活跃 / 60 热烈 / 超线已失控 + 熔断事实；线值随行文给出', () => {
    expect(rhythmGuideLine({ total: 20, mine: 1, wake: { count: 0, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 20 条，你发了 1 条，档位：平静。');
    expect(rhythmGuideLine({ total: 40, mine: 6, wake: { count: 0, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 40 条，你发了 6 条，档位：活跃。');
    expect(rhythmGuideLine({ total: 60, mine: 0, wake: { count: 0, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 60 条，你发了 0 条，档位：热烈。'); // 恰在线上：未超，不熔断
    expect(rhythmGuideLine({ total: 118, mine: 14, wake: { count: 0, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 118 条，你发了 14 条，档位：已失控。群聊冷却中：成员的发言不再唤醒其他成员，近 1 小时群帖数回落到 60 条以内后恢复。');
    expect(rhythmGuideLine({ total: 200, mine: 3, wake: { count: 0, mentioned: 0 } }, 120))
      .toBe('[引导 群聊节奏] 近 1 小时群内 200 条，你发了 3 条，档位：已失控。群聊冷却中：成员的发言不再唤醒其他成员，近 1 小时群帖数回落到 120 条以内后恢复。');
  });

  it('成员帖面：有显式 @ 才写——「本次唤醒 K 条成员帖，其中 A 条 @你」，不接「未提及你」计数（cr-1713）', () => {
    expect(rhythmGuideLine({ total: 23, mine: 7, wake: { count: 5, mentioned: 1 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 23 条，你发了 7 条，档位：活跃。本次唤醒 5 条成员帖，其中 1 条 @你。');
    expect(rhythmGuideLine({ total: 23, mine: 7, wake: { count: 2, mentioned: 2 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 23 条，你发了 7 条，档位：活跃。本次唤醒 2 条成员帖，其中 2 条 @你。');
    // 无显式 @：不写唤醒面——「0 条 @你，K 条未提及你」把「没被点名」摆到眼前，偏向静默
    expect(rhythmGuideLine({ total: 23, mine: 7, wake: { count: 4, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 23 条，你发了 7 条，档位：活跃。');
  });

  it('userWake（cr-1678 / cr-1714：用户致谢全员沉默复盘）：本轮由用户发言唤醒——只陈述；另有成员帖也不接「未回应」，不出现「未提及你」与任何沉默提示', () => {
    // 另有 4 条成员帖且都没 @：「未回应」暗示回应义务，不写（cr-1714）
    expect(rhythmGuideLine({ total: 111, mine: 26, wake: { count: 4, mentioned: 0 }, userWake: true }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 111 条，你发了 26 条，档位：已失控。群聊冷却中：成员的发言不再唤醒其他成员，近 1 小时群帖数回落到 60 条以内后恢复。本轮由用户发言唤醒。');
  });
});
