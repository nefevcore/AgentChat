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
// cr-1731：刻度改 token——群服务桩按「usage 流水 → recentSpend」同口径实现，
// 帖数不再影响档位（专设「帖多 token 少不熔断」用例）。
// cr-1733：刻度改计费口径（命中 × 0.02 / 输出 × 4，线缺省 100 万）；冷却期成员帖
// 只落账不唤醒、消息轨迹不丢（专设「冷却期成员帖的消息轨迹不丢」用例）。
// cr-1847：引导行改三字段「群聊面板」+ 条件注入——线内档无 @ 且非用户唤醒不注
//（专设「条件注入」用例），storm 档恒注；注入诊断 label 改「群聊面板」。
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
import { rhythmGuideLine, shouldInjectPanel, GROUP_RHYTHM_SOURCE } from '../src/group-rhythm.ts';

const ROOT = path.join('sandbox', 'test-cr1676-' + process.pid);
beforeEach(() => { fs.mkdirSync(ROOT, { recursive: true }); usageFlow = []; });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const SHELL_ROWS = ['fs-tools', 'shell-tools'].map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
const GID = 'g-room';
/** settings.group 注入位（cr-1728 / cr-1731：rhythmTokenThreshold 覆盖用例） */
let rhythmSettings: Record<string, unknown> | undefined;
/** usage 流水注入位（cr-1731——GroupStub.recentSpend 的数据源） */
let usageFlow: Array<{ conversationId: string; agent: string; cost: number; ts: number }>;

function seedAgent(agentId: string, name?: string): void {
  writeAgentConfig(ROOT, { id: agentId, model: 'mock-1', ...(name !== undefined ? { name } : {}) } as never, { shellRows: SHELL_ROWS });
}

function seedGroup(gid: string, members: string[], description?: string): void {
  fs.mkdirSync(path.join(ROOT, 'meta', 'groups', gid), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'groups', gid, 'group.json'),
    JSON.stringify({ id: gid, name: '愉快玩耍', members, createdAt: 1, ...(description !== undefined ? { description } : {}) }), 'utf-8');
}

/** 群账本（user 域——recentPosts 唤醒面的读面）直写帖 */
function seedPosts(gid: string, posts: Array<{ content: string; from: string; ts: number }>): void {
  const dir = path.join(ROOT, 'agents', 'user', 'sessions', gid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
    { type: 'session-header', version: 1, createdAt: 't', participants: ['user'], kind: 'user' },
    ...posts.map((p, i) => ({ role: 'agent', content: p.content, agent_id: p.from, message_id: 'p' + i, timestamp: p.ts })),
  ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

/**
 * usage 流水种子（cr-1731 / cr-1733）：三成员轮流出账，全落在 1 小时窗内。
 * 入参 = 计费等效量（桩直接按 cost 累加——三桶加权归 GroupShim 单测）。
 */
function seedSpend(cost: number): void {
  const now = Date.now();
  const runs = 12;
  usageFlow = Array.from({ length: runs }, (_, i) => ({
    conversationId: GID + '~' + ['nana', 'neko', 'tester'][i % 3]!,
    agent: ['nana', 'neko', 'tester'][i % 3]!,
    cost: Math.floor(cost / runs) + (i === 0 ? cost % runs : 0),
    ts: now - 3_000_000 + i * 1_000,
  }));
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
  // 说话人标注的显示名解析器（cr-1562）——壳 boot 同款注入；缺席则回落 [成员 <id>]
  fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId, displayNameOf: (id) => {
    try { return (JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', id, 'agent.json'), 'utf-8')) as { name?: string }).name; } catch { return undefined; }
  } })));
  // agents / group 服务面：最小桩（ac-shell-rows 依赖本包——测试不能反向引）。
  // 形状对齐壳垫片消费口：agents.get / settingsOf；group.get / recentSpend / recentPosts。
  class AgentsStub extends Service {
    constructor(c: Context) { super(c, 'agents'); }
    get(id: string) { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', id, 'agent.json'), 'utf-8')); } catch { return undefined; } }
    settingsOf(_id: string, name?: string) { return name === undefined ? {} : name === 'group' ? rhythmSettings : undefined; }
  }
  class GroupStub extends Service {
    constructor(c: Context) { super(c, 'group'); }
    get(id: string) { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'groups', id, 'group.json'), 'utf-8')); } catch { return undefined; } }
    recentSpend(gid: string, _viewer: string, sinceMs: number) {
      const mine = usageFlow.filter((r) => r.conversationId.startsWith(gid + '~') && r.ts >= sinceMs);
      return { cost: mine.reduce((s, r) => s + r.cost, 0) };
    }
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

const guideOf = (msgs: ChatMessage[]): string[] => msgs.filter((m) => m.role === 'user' && m.content.includes('[群聊面板]')).map((m) => m.content);
/** 三字段面板期望串（cr-1847） */
const panel = (tier: string, cooling: string, wake: string): string => `[群聊面板]\n群内活跃度：${tier}\n冷却：${cooling}\n本轮唤醒：${wake}`;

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
      expect(system).not.toContain('群聊面板'); // 面板每 run 变化，不进 900 区（cr-1657 落位裁决沿袭）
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
      // cr-1865：ENV_PLATFORM 静态段（ac-agent-loop 构造器注册）恒在，CONVERSATION 段居其后
      const platform = ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'mock-1', messages: [] } as never);
      expect(platform.startsWith('[平台环境] 你在 AgentChat')).toBe(true);
      expect(await conv.previewSystemPrompt('01a2011e-54fe-7a4f-b1e3-3fcd8e58e174')).toBe(platform + '\n\n[当前会话] 01a2011e-54fe-7a4f-b1e3-3fcd8e58e174');
      expect(await conv.previewSystemPrompt('someone~news')).toContain('[当前对话对象] 你正在与 someone（someone）对话');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('群广播入站（有显式 @）→ 模型消息末位含 [群聊面板]（活跃度 / 冷却 / 唤醒面）+ 账本落 inject 行（injectSource）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    const now = Date.now();
    seedPosts(GID, [
      { content: '@莉莉新闻 这条你看看', from: 'nana', ts: now - 50_000 },
      { content: '大家觉得呢', from: 'neko', ts: now - 40_000 },
      { content: '我来补充一点', from: 'nana', ts: now - 30_000 },
    ]);
    seedSpend(200_000);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-in-1', sender: 'nana', to: 'news',
        payload: { text: '我来补充一点', broadcast: true, delivery: 'queue' } });
      expect(await conv.receiveEnvelope(env, { fresh: true })).toBe('settled');
      // 两个 run：群帖轮 + 纠正轮（cr-1894：直答未调 send_group → 便签排队即唤醒）
      expect(chatMessages).toHaveLength(2);
      const msgs = chatMessages[0]!;
      expect(String(msgs[0]?.content)).toContain('[当前群聊] 愉快玩耍'); // system 首位
      // 引导行在触发消息之后（消息数组尾部），不在 system
      const guide = guideOf(msgs);
      expect(guide).toHaveLength(1);
      // cr-1742：刻度数字不进行文；cr-1847：三字段面板，无时间窗 / 统计来源 / 时间
      expect(guide[0]).toContain(panel('平静', '无', '3 条成员帖，其中 1 条 @你'));
      expect(guide[0]).not.toContain('未提及你');
      expect(guide[0]).toMatch(/@你(<\/system-reminder>)?$/); // cr-1713：@ 计数之后不接「未提及你」（外层 system-reminder 包装除外）
      expect(guide[0]).not.toContain('用户发言');
      for (const w of ['近 1 小时', '档位', '引导', '[当前时间]']) expect(guide[0]).not.toContain(w);
      expect(msgs.findIndex((m) => m.content === guide[0])).toBeGreaterThan(msgs.findIndex((m) => m.content === '我来补充一点'));
      // 落账：inject 行进账本（消费点统一落账——收束后物化为 messages.jsonl 的 inject 行；
      // 下轮回放可见，字节 = run 内所见）
      const dir = path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news');
      const injected = readLedger(dir).rows.filter((r) => (r as { injectSource?: string }).injectSource === GROUP_RHYTHM_SOURCE);
      // 两轮各一条：群帖轮 + 纠正轮（同在群语境、同一唤醒面——面板按 pulse 注，不按触发器）
      expect(injected).toHaveLength(2);
      expect(String(injected[0]!.content)).toContain('[群聊面板]');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('条件注入（cr-1847）：线内档 + 无显式 @ + 非用户唤醒 → 不注面板（尾部零系统注入）；账本无 inject 行；run 照常起', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    const now = Date.now();
    seedPosts(GID, [
      { content: '大家觉得呢', from: 'neko', ts: now - 50_000 },
      { content: '我来补充一点', from: 'nana', ts: now - 40_000 },
      { content: '莉莉新闻 不带 @ 不算点名', from: 'neko', ts: now - 30_000 },
    ]);
    seedSpend(200_000);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const env = makeEnvelope({ uuid: GID + '~news', requestId: 'g-in-2', sender: 'nana', to: 'news',
        payload: { text: '我来补充一点', broadcast: true, delivery: 'queue' } });
      expect(await conv.receiveEnvelope(env, { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(2); // run 照常起 + 纠正轮（cr-1894）——条件注入只省面板，不是熔断
      expect(guideOf(chatMessages[0]!)).toHaveLength(0);
      const injected = readLedger(path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news')).rows
        .filter((r) => (r as { injectSource?: string }).injectSource === GROUP_RHYTHM_SOURCE);
      expect(injected).toHaveLength(0);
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
      const guide = guideOf(chatMessages[0]!);
      expect(guide).toHaveLength(1);
      // 另有 1 条成员帖且没 @：唤醒字段只写「用户发言」——不接「未回应」（cr-1714）、不写成员帖计数
      expect(guide[0]).toContain(panel('平静', '无', '用户发言'));
      expect(guide[0]).not.toContain('未回应');
      expect(guide[0]).not.toContain('未提及你');
      expect(guide[0]).not.toContain('条成员帖');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  /** cr-1728：窗内 n 帖的种子（三成员轮发，全落在 1 小时窗内）；extra 追加其后的帖 */
  function seedPostsStorm(n: number, extra: Array<{ content: string; from: string; ts: number }> = []): void {
    const now = Date.now();
    seedPosts(GID, [
      ...Array.from({ length: n }, (_, i) => ({
        content: '风暴帖 ' + i, from: ['nana', 'neko', 'tester'][i % 3]!, ts: now - 3_500_000 + i * 1_000,
      })),
      ...extra.map((p, i) => ({ ...p, ts: now - 10_000 + i })),
    ]);
  }

  it('失控档熔断（cr-1728 / cr-1731）：窗内群 token 超线 → 成员帖只落账不唤醒——不起 run、不耗模型，行已在成员流账本、inbox 无在途标记', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedSpend(1_000_001);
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

  it('帖多 token 少不熔断（cr-1731）：刻度不看帖数——窗内 300 帖但 token 在线内，成员帖照常起 run、引导行如实报帖数外的 token 刻度', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedPostsStorm(300);
    seedSpend(200_000);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-many-posts', sender: 'nana', to: 'news',
        payload: { text: '短帖续聊', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      // 300 帖无 @（seedPostsStorm 正文不含 @）且线内：不注面板（cr-1847）——「帖多 token 少」由不熔断证，面板无需报刻度
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-many-posts-2', sender: 'nana', to: 'news',
        payload: { text: '短帖续聊', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      // 每帖 = 群帖轮 + 纠正轮（cr-1894：直答未调 send_group → 便签排队即唤醒；纠正轮再直答只落账）
      expect(chatMessages).toHaveLength(4);
      expect(guideOf(chatMessages[2]!)).toHaveLength(0); // 第二个群帖轮
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('熔断前已排队的在途标记（cr-1728）：壳换代后恢复面重投到熔断 → 只落账并清标记（不滞留 inbox、不起 run）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedSpend(1_000_001);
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
    seedPostsStorm(70, [{ content: '先别刷屏', from: 'user', ts: 0 }]);
    seedSpend(14_090_000); // 今晚风暴峰值窗的实测计费等效量（12-12 21:58：命中 3.57 亿 / 未命中 262 万 / 输出 108 万）
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-storm-user', sender: 'user', to: 'news',
        payload: { text: '先别刷屏', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      const guide = guideOf(chatMessages[0]!);
      expect(guide).toHaveLength(1);
      expect(guide[0]).toContain(panel('已失控', '进行中：成员发言不再唤醒其他成员，回落到线内后恢复；冷却期的发言留在会话记录里，下次被唤醒时读到', '用户发言'));
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('线内不熔断（cr-1728 / cr-1731）：窗内恰在线上（未超）成员帖照常起 run、引导行标「热烈」无冷却句；settings.group.rhythmTokenThreshold 可调线', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko', 'tester']);
    seedSpend(1_000_000);
    const first = await bootShell('news');
    try {
      const conv = first.ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-inline', sender: 'nana', to: 'news',
        payload: { text: '线内帖', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      // 热烈档（恰在线上）+ 无 @：线内档不注面板——「热烈」本身不是熔断，不向模型报
      expect(guideOf(first.chatMessages[0]!)).toHaveLength(0);
    } finally {
      await dispose(first.fibers);
    }
    // 线可调：rhythmTokenThreshold = 50 万 → 同一窗（100 万）已超线 → 熔断
    rhythmSettings = { rhythmTokenThreshold: 500_000 };
    try {
      const second = await bootShell('news');
      try {
        const conv = second.ctx.get('conversation', false) as unknown as ConversationService;
        expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-inline-500k', sender: 'nana', to: 'news',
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
    seedSpend(4_000_000);
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: 'news~user', requestId: 'p-storm', sender: 'user', to: 'news', payload: { text: '私聊' } }), { fresh: true })).toBe('settled');
      expect(await conv.receiveEnvelope(makeEventEnvelope({ uuid: GID + '~news', requestId: 'ev-storm', to: 'news', origin: 'timer', text: '定时唤醒', sentAt: Date.now() }), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(2);
      // 事件轮（storm 档恒注，cr-1847）照常拿到面板：如实标已失控 + 冷却进行中（熔断的是「成员帖不唤醒」，不是「本 run 不该跑」）
      const guide = guideOf(chatMessages[1]!);
      expect(guide).toHaveLength(1);
      expect(guide[0]).toContain('群内活跃度：已失控');
      expect(guide[0]).toContain('冷却：进行中');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('群服务无计量面（cr-1731 降级）：recentSpend 缺席 → 不注引导、不熔断（闸偏松不失灵）', async () => {
    seedAgent('news', '莉莉新闻');
    seedGroup(GID, ['news', 'nana', 'neko']);
    seedPostsStorm(500);
    seedSpend(50_000_000); // 即便流水上是风暴量级——没有计量面就不熔断
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      // 摘掉 token 计量面：群服务只剩读面 + 帖计数（模拟旧垫片 / 行未装 usage 读面）——
      // 方法在原型上，delete 删不掉；实例属性遮蔽
      const group = ctx.get('group', false) as unknown as { recentSpend?: unknown };
      Object.defineProperty(group, 'recentSpend', { value: undefined, configurable: true });
      expect(group.recentSpend).toBeUndefined();
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      expect(await conv.receiveEnvelope(makeEnvelope({ uuid: GID + '~news', requestId: 'g-no-spend', sender: 'nana', to: 'news',
        payload: { text: '无计量面帖', broadcast: true, delivery: 'queue' } }), { fresh: true })).toBe('settled');
      expect(chatMessages[0]!.some((m) => m.content.includes('群聊面板'))).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('冷却期成员帖的消息轨迹不丢（cr-1728 / cr-1733）：冷却期进来的成员帖只落账不起 run；用户发言唤醒的下一轮，模型消息数组里这些帖按时间序原样可见、带说话人标注、恰好一份', async () => {
    seedAgent('news', '莉莉新闻');
    seedAgent('nana', '小七');
    seedAgent('neko', '猫娘');
    seedGroup(GID, ['news', 'nana', 'neko']);
    seedSpend(1_000_001); // 已失控档
    const { ctx, fibers, chatMessages } = await bootShell('news');
    try {
      const conv = ctx.get('conversation', false) as unknown as ConversationService;
      const post = (requestId: string, sender: string, text: string) => makeEnvelope({ uuid: GID + '~news', requestId, sender, to: 'news',
        payload: { text, broadcast: true, delivery: 'queue' } });
      // 冷却期：三条成员帖相继到达——全部只落账，不起 run
      expect(await conv.receiveEnvelope(post('cd-1', 'nana', '第一条被冷却的帖'), { fresh: true })).toBe('ledger-only');
      expect(await conv.receiveEnvelope(post('cd-2', 'neko', '第二条被冷却的帖'), { fresh: true })).toBe('ledger-only');
      expect(await conv.receiveEnvelope(post('cd-3', 'nana', '@莉莉新闻 第三条，点了名'), { fresh: true })).toBe('ledger-only');
      expect(chatMessages).toHaveLength(0);
      // CD 结束后的第一次唤醒（这里由用户发言触发——用户帖不熔断；换成定时 / 事件轮同理，回放走同一读面）。
      // 用户帖在生产里先由宿主 group/send 落 user 域群账本（user.writeOutbound）再扇出——
      // userWake 读的正是这本账，测试树没有宿主 user 桩，这里补上同一笔
      seedPosts(GID, [{ content: '冷却结束了，大家继续', from: 'user', ts: Date.now() }]);
      expect(await conv.receiveEnvelope(post('u-after', 'user', '冷却结束了，大家继续'), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(2); // 用户帖轮 + 纠正轮（cr-1894）；面板断言看首轮

      const msgs = chatMessages[0]!;
      const texts = msgs.map((m) => String(m.content));
      // 三条冷却期帖都在模型的消息数组里，各恰好一份
      for (const t of ['第一条被冷却的帖', '第二条被冷却的帖', '第三条，点了名']) {
        expect(texts.filter((x) => x.includes(t))).toHaveLength(1);
      }
      // 带说话人标注（cr-1562：非 viewer 发言行前缀 [成员 <显示名> (<id>)]），user 位
      const p1 = msgs.findIndex((m) => String(m.content).includes('第一条被冷却的帖'));
      const p2 = msgs.findIndex((m) => String(m.content).includes('第二条被冷却的帖'));
      const p3 = msgs.findIndex((m) => String(m.content).includes('第三条，点了名'));
      const pu = msgs.findIndex((m) => String(m.content).endsWith('冷却结束了，大家继续'));
      expect(msgs[p1]!.role).toBe('user');
      expect(String(msgs[p1]!.content)).toContain('[成员 小七 (nana)]');
      expect(String(msgs[p2]!.content)).toContain('[成员 猫娘 (neko)]');
      expect(msgs[pu]!.role).toBe('user'); // 用户也是群成员，同样在 user 位
      // user 端点在本测试树无档案 → 标注回落 [成员 user]（真实数据根有显示名「风栗」→ [成员 风栗 (user)]）
      expect(String(msgs[pu]!.content)).toBe('[成员 user] 冷却结束了，大家继续');
      // 按时间序：帖 1 → 帖 2 → 帖 3 → 用户发言 → 引导行
      expect(p1).toBeLessThan(p2);
      expect(p2).toBeLessThan(p3);
      expect(p3).toBeLessThan(pu);
      // 面板如实：仍在已失控档（窗内量没变）+ 冷却进行中 + 本轮由用户发言唤醒
      const guide = guideOf(msgs);
      expect(guide).toHaveLength(1);
      expect(guide[0]).toContain('群内活跃度：已失控');
      expect(guide[0]).toContain('下次被唤醒时读到');
      expect(guide[0]).toContain('本轮唤醒：用户发言');


      // 账本侧：三条帖各一行入站发言行（消息轨迹的持久事实）
      const rows = readLedger(path.join(ROOT, 'agents', 'news', 'sessions', GID + '~news')).rows;
      const inbound = rows.filter((r) => r.role === 'agent' && ['cd-1', 'cd-2', 'cd-3'].includes(String(r.requestId)));
      expect(inbound.map((r) => r.content)).toEqual(['第一条被冷却的帖', '第二条被冷却的帖', '@莉莉新闻 第三条，点了名']);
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
      expect(chatMessages[0]!.some((m) => m.content.includes('群聊面板'))).toBe(false);
      expect(await conv.previewSystemPrompt(GID + '~news')).not.toContain('群聊面板');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

describe('rhythmGuideLine（纯函数，cr-1847 三字段面板）', () => {
  it('四档（cr-1728 / cr-1731 / cr-1733 / cr-1742）：线 100 万计费 token → 33.33 万平静 / 66.67 万活跃 / 100 万热烈 / 超线已失控 + 冷却进行中（含轨迹不丢）；刻度数字 / 时间窗 / 统计来源 / 时间都不进行文', () => {
    const line = (tier: string, cooling: string) => `[群聊面板]\n群内活跃度：${tier}\n冷却：${cooling}\n本轮唤醒：无`;
    expect(rhythmGuideLine({ cost: 300_000, wake: { count: 0, mentioned: 0 } }, 1_000_000)).toBe(line('平静', '无'));
    expect(rhythmGuideLine({ cost: 600_000, wake: { count: 0, mentioned: 0 } }, 1_000_000)).toBe(line('活跃', '无'));
    expect(rhythmGuideLine({ cost: 1_000_000, wake: { count: 0, mentioned: 0 } }, 1_000_000)).toBe(line('热烈', '无')); // 恰在线上：未超，不熔断
    const cooling = '进行中：成员发言不再唤醒其他成员，回落到线内后恢复；冷却期的发言留在会话记录里，下次被唤醒时读到';
    const storm = line('已失控', cooling);
    expect(rhythmGuideLine({ cost: 14_090_000, wake: { count: 0, mentioned: 0 } }, 1_000_000)).toBe(storm);
    // 自定义线：线值同样不进行文
    expect(rhythmGuideLine({ cost: 69_570_000, wake: { count: 0, mentioned: 0 } }, 50_000_000)).toBe(storm);
    // cr-1742：计费等效量 / 折合量 / 本人占比都不出现；cr-1847：设置词「档位」/ 标签「引导」/ 时间窗 / 时间不出现
    for (const w of ['计费', '折合', '其中你', '档位', '引导', '小时', '统计', '当前时间', '[当前时间]']) expect(storm).not.toContain(w);
  });

  it('本轮唤醒字段：有显式 @ 写「K 条成员帖，其中 A 条 @你」，无 @ 写「无」（不写「0 条 @你」——cr-1713）', () => {
    expect(rhythmGuideLine({ cost: 450_000, wake: { count: 5, mentioned: 1 } }, 1_000_000))
      .toBe(panel('活跃', '无', '5 条成员帖，其中 1 条 @你'));
    // 无显式 @：「0 条 @你，K 条未提及你」把「没被点名」摆到眼前，偏向静默——只写「无」
    expect(rhythmGuideLine({ cost: 450_000, wake: { count: 4, mentioned: 0 } }, 1_000_000))
      .toBe(panel('活跃', '无', '无'));
  });

  it('userWake（cr-1678 / cr-1714）：唤醒字段写「用户发言」——另有成员帖也不写计数、不接「未回应」', () => {
    const cooling = '进行中：成员发言不再唤醒其他成员，回落到线内后恢复；冷却期的发言留在会话记录里，下次被唤醒时读到';
    expect(rhythmGuideLine({ cost: 14_090_000, wake: { count: 4, mentioned: 0 }, userWake: true }, 1_000_000))
      .toBe(panel('已失控', cooling, '用户发言'));
    // 用户发言 + 同轮有成员 @：仍是「用户发言」（用户的话优先，不被计数稀释）
    expect(rhythmGuideLine({ cost: 200_000, wake: { count: 2, mentioned: 1 }, userWake: true }, 1_000_000))
      .toBe(panel('平静', '无', '用户发言'));
  });
});

describe('shouldInjectPanel（纯函数，cr-1847 条件注入——与熔断闸同判 pulse + tier）', () => {
  it('storm 档恒注（任何唤醒面）；线内档有显式 @ 或用户发言才注；线内档无 @ 且非用户唤醒不注', () => {
    const none = { count: 0, mentioned: 0 };
    const at = { count: 3, mentioned: 1 };
    const unmentioned = { count: 4, mentioned: 0 };
    // storm：三种唤醒面都注
    expect(shouldInjectPanel({ cost: 1_000_001, wake: none }, 1_000_000)).toBe(true);
    expect(shouldInjectPanel({ cost: 1_000_001, wake: unmentioned }, 1_000_000)).toBe(true);
    expect(shouldInjectPanel({ cost: 1_000_001, wake: none, userWake: true }, 1_000_000)).toBe(true);
    // 线内（含恰在线上的热烈档）：有 @ 注 / 用户发言注 / 无 @ 不注
    expect(shouldInjectPanel({ cost: 1_000_000, wake: at }, 1_000_000)).toBe(true);
    expect(shouldInjectPanel({ cost: 1_000_000, wake: none, userWake: true }, 1_000_000)).toBe(true);
    expect(shouldInjectPanel({ cost: 1_000_000, wake: unmentioned }, 1_000_000)).toBe(false);
    expect(shouldInjectPanel({ cost: 200_000, wake: unmentioned }, 1_000_000)).toBe(false);
    // 线可调：同一刻度在线上与否决定恒注
    expect(shouldInjectPanel({ cost: 600_000, wake: unmentioned }, 500_000)).toBe(true);
    // 零刻度 + 零唤醒（新群首帖）不注
    expect(shouldInjectPanel({ cost: 0, wake: none }, 1_000_000)).toBe(false);
  });
});

