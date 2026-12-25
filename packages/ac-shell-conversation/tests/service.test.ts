// ============================================================
// M8.2 conversation 服务面验收：信封入站 → ledger 落账 →
// ConversationMachine 决策 → ctx.agentLoop 全量真身 → settle。
// 编排：真 cordis 树（tools/llm/mock-provider/agent-loop/ledger/
// conversation）× 信封直投——验收 boot 收信面同一链路。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import type { LoopRunCall, LoopRunResult } from 'ac-agent-loop';
import { makeLedgerRow, readLedger, readJournal } from 'ac-ledger';
import * as durableInteractionRow from 'ac-durable-interaction';
import * as gateRow from 'ac-permission-gate';
import { makeConversationRow, replyTargetOf, runCalledSendGroup, type ConversationService } from 'ac-shell-conversation';
import { isEventEnvelope, makeEnvelope, makeEventEnvelope, socketPathFor, listenIpc, type Envelope } from 'ac-envelope-core';
import { writeAgentConfig, writeAgentPatchV3At } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-conv-svc-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

// mini shell 目录（fixture 面——seedAgent 的 v3 写口输入；行 id 与真实投影同词）
const SHELL_ROWS = ['fs-tools', 'fs-search', 'shell-tools', 'run-code', 'math', 'subagent'].map((id) => ({
  id, tree: 'shell' as const, zone: 'capability' as const,
}));
function seedAgent(agentId: string, extra: Record<string, unknown> = {}): void {
  // cr-1036 批3：身份 fixture 走 v3 写口（config.json 读窗退役——残留死文件视同缺席）；
  // 旧词形归一：tools → rows、tags 档位词 → access/toolMode（读侧归一窗口关闭）
  const { tools, tags, ...rest } = extra as { tools?: unknown; tags?: unknown };
  const cfg: Record<string, unknown> = { id: agentId, model: 'mock-1', ...rest };
  if (tools !== undefined) cfg.rows = tools;
  if (Array.isArray(tags)) {
    if (tags.includes('full-access')) cfg.access = 'full-access';
    if (tags.includes('tc-programmatic')) cfg.toolMode = 'tc-programmatic';
  }
  writeAgentConfig(ROOT, cfg as unknown as import('ac-agents-core').AgentConfig, { shellRows: SHELL_ROWS });
}

/** 真树 boot：tools → llm → mock provider → loop → ledger → conversation。
 *  chatModels（可选）= 捕获 provider 实收的 model（cr-565 覆盖生效断言面）；
 *  gate（可选）= 慢 mock 闸门（首流挂起直到放行——busy 窗口用，cr-575）；
 *  gates（可选）= 逐调用闸门（第 n 次流调用等 gates[n]——多 run 顺序挂起，
 *  cr-745 链跑交接面用；与 gate 二选一）。 */
async function bootTree(agentId: string, chatModels?: string[], gate?: Promise<void>, providerError?: Error, chatTools?: string[][], chatMessages?: Array<Array<{ role: string; content: string; attachments?: unknown }>>, postOfficeAddress?: string, gates?: Array<Promise<void>>): Promise<{ ctx: Context; fibers: Fiber[]; conv: ConversationService }> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<unknown> = [toolsRow, llmRow, loopRow];
  for (const row of rows) {
    const fiber = ctx.plugin(row as never, undefined as never);
    fibers.push(fiber);
  }
  const mockFiber = ctx.plugin({
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      let streamN = 0;
      c.llm.register('mock', () => ({
        stream: async function* (input: { model?: string; messages: Array<{ role: string; content: string }>; tools?: Array<{ function?: { name?: string } }> }) {
          if (gates !== undefined) { const g = gates[streamN++]; if (g !== undefined) await g; }
          else if (gate !== undefined) await gate;
          if (providerError !== undefined) throw providerError;
          chatModels?.push(input.model ?? '');
          chatTools?.push((input.tools ?? []).map((t) => t.function?.name ?? ''));
          chatMessages?.push(input.messages.map((m) => ({ role: m.role, content: m.content, ...((m as { attachments?: unknown }).attachments !== undefined ? { attachments: (m as { attachments?: unknown }).attachments } : {}) })));
          const last = input.messages.filter((m) => m.role === 'user').at(-1);
          yield { delta: '[回复 ' + (last?.content ?? '') + ']' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-1'] });
    },
  });
  fibers.push(mockFiber);
  const ledgerFiber = ctx.plugin(makeLedgerRow({
    dataRoot: ROOT, agentId,
  }));
  fibers.push(ledgerFiber);
  // durable-interaction 行（cr-636 恢复面测试——壳行集第四批同款零改动导入；
  // apply(ctx, options) 惯例——options 第二参直达行 options）
  const diFiber = ctx.plugin(durableInteractionRow as never, { root: path.join(ROOT, 'agents', agentId) } as never);
  fibers.push(diFiber);
  const convFiber = ctx.plugin(makeConversationRow({
    dataRoot: ROOT, agentId,
    ...(postOfficeAddress !== undefined ? { postOfficeAddress } : {}),
    // cr-590：行 id → 工具名展开词汇（cr-1114 批1 活查询回调——测试注入静态样例）
    rowToolFace: () => ({ 'fs-tools': ['read', 'write', 'edit'], 'shell-tools': ['pwsh'] }),
  }));
  fibers.push(convFiber);
  for (const fiber of fibers) await fiber;
  // 键 'conversation' 类型被主线行占用——软取后经 unknown 断言到 preview 实现
  return { ctx, fibers, conv: ctx.get('conversation', false) as unknown as ConversationService };
}

async function dispose(fibers: Fiber[]): Promise<void> {
  for (const fiber of [...fibers].reverse()) {
    if (fiber.uid !== null) await fiber.dispose();
  }
}

// 话语信封 fixture：发信点显式 meta.origin:'direct'（cr-1889——与 web-api / send_agent / 群扇出
// 同形；缺席形态的用例直接构造 makeEnvelope 以建模存量信封）
function msg(uuid: string, requestId: string, text: string, sender = 'user', delivery?: 'steer' | 'queue' | 'silent', attachments?: unknown[]): Envelope {
  return makeEnvelope({ uuid, requestId, sender, to: 'alpha', payload: { text, meta: { origin: 'direct' }, ...(delivery !== undefined ? { delivery } : {}), ...(attachments !== undefined ? { attachments } : {}) } });
}

const UUID = 'u-conv-1';

// cr-1332 IM 白名单写面打标：入站/出站/终稿三点 + origin 门控。
// delivered:true = 通道投递行；'final' = 终稿行（独特值——用户裁决便于观察）；
// 机制/notice 不打标（opt-in 封闭集合）。
describe('IM 白名单打标（cr-1332 写面三点）', () => {
  it('入站行/终稿行打标：viewer 成因终稿 = final；事件信封（context 行）无 delivered 位', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(UUID, 'm1', '白名单消息'), { fresh: true });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      const inb = rows.find((r) => r.requestId === 'm1');
      expect(inb?.delivered).toBe(true); // 入站投递行
      const final = rows.find((r) => r.requestId === 'reply-m1');
      expect(final?.delivered).toBe('final'); // 用户轮终稿（cr-1889：判据 = source=user）
      // 事件信封：context+event 行——无 delivered 位（IM 白名单不收事件）
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'm2', to: 'alpha', origin: 'mechanism', text: '机制通知',
      }), { fresh: true });
      const rows2 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      expect(rows2.find((r) => r.requestId === 'm2')?.delivered).toBeUndefined();
      void ctx;
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('cr-1335 → cr-1520：事件 deliver（origin:goal）归 context+event 行不打标；notice 转投维持发言行不打标', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const UUID3 = 'u-conv-cr1335';
      // goal 轮唤醒 = 事件（cr-1520 B5：deliver 传 origin）
      await conv.deliver('alpha', '机制轮唤醒正文', { origin: 'goal', conversationId: UUID3 });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID3)).rows;
      // 机制语义词贯通：入站按 context+event 行落账（非发言行）——事件分隔符形态
      const mech = rows.find((r) => String(r.content ?? '').includes('机制轮唤醒正文'));
      expect(mech?.role).toBe('context');
      expect(mech?.source).toBe('event');
      expect(mech?.delivered).toBeUndefined(); // 不打标——IM 白名单不收机制通知
      // notice（回执转投）维持发言行形态（归属 sender）——话语侧语义
      const UUID4 = 'u-conv-cr1335n';
      await conv.deliver('alpha', '[Agent beta 回复]\n正文', { sender: 'beta', conversationId: UUID4, notice: true, requestId: 'subagent-done-x' });
      const rows2 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID4)).rows;
      const noticeRow = rows2.find((r) => String(r.content ?? '').includes('[Agent beta 回复]'));
      expect(noticeRow?.role).toBe('agent'); // 发言行（归属 sender）
      expect(noticeRow?.agent_id).toBe('beta');
      expect(noticeRow?.delivered).toBeUndefined(); // notice 不打标（既有口径）
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('打标判据改读说话人（cr-1889）：机制轮（事件信封）与 Agent 委托轮终稿不打标；用户轮即便缺 meta.origin 也打标', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      // 机制轮 = 事件信封（cr-1520 形态——没有说话人）
      const UUID2 = 'u-conv-mech';
      await conv.deliver('alpha', '定时触发轮', { origin: 'timer', conversationId: UUID2 });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID2)).rows;
      const ev = rows.find((r) => r.requestId !== undefined && !r.requestId.startsWith('reply-') && r.role === 'context');
      expect(ev?.delivered).toBeUndefined(); // 事件行无 delivered 位（IM 白名单不收事件）
      const final = rows.find((r) => r.requestId === 'reply-' + (ev?.requestId ?? ''));
      expect(final?.delivered).toBeUndefined(); // 机制成因终稿不打标（宁漏不误）
      // Agent 委托轮（send_agent 两分支显式 meta.origin:'direct'，修 H3）：source=agent → 不打 final
      const UUID5 = 'u-conv-deleg';
      await conv.deliver('alpha', '委托任务', { sender: 'beta', conversationId: UUID5, meta: { origin: 'direct' } });
      const rows5 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID5)).rows;
      expect(rows5.find((r) => r.requestId === 'reply-local-' + '')).toBeUndefined();
      expect(rows5.filter((r) => r.role === 'agent' && r.agent_id === 'alpha' && r.run !== undefined).every((r) => r.delivered === undefined)).toBe(true);
      // 用户轮（source=user）：终稿打 final——判据是说话人，不依赖发信点写没写 meta.origin
      await conv.receiveEnvelope(msg(UUID, 'cr1889-u1', '用户直答'), { fresh: true });
      const rowsU = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      expect(rowsU.find((r) => r.requestId === 'reply-cr1889-u1')?.delivered).toBe('final');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

// cr-1050：deliver options.meta → 信封 payload → LoopRunRequest.meta 贯通
//（goal-round 轮次记账消费此键——壳侧断链即 Round 恒 1 根因）。
describe('机制标记透明通道（cr-1050 meta 贯通）', () => {
  it('deliver(meta) 收到的 run 请求携带同 meta；after-run 订阅可读', async () => {
    seedAgent('alpha');
    const seenMeta: Array<Record<string, unknown> | undefined> = [];
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      ctx.on('loop/after-run', (request: { agent?: string; meta?: Record<string, unknown> }) => {
        if (request.agent === 'alpha') seenMeta.push(request.meta);
      });
      const out = await conv.deliver('alpha', '机制轮', {
        origin: 'goal',
        conversationId: UUID,
        meta: { 'goal-round': 7 },
      });
      expect(out.kind === 'run' || out.kind === 'queued' || out.kind === 'steered').toBe(true);
      // run 已收束（mock provider 即时回）——after-run 已见到 meta
      expect(seenMeta).toContainEqual({ 'goal-round': 7 });
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('无 meta 投递 → run 请求 meta 缺席（回归：普通轮零污染）', async () => {
    seedAgent('alpha');
    const seenMeta: Array<Record<string, unknown> | undefined> = [];
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      ctx.on('loop/after-run', (request: { agent?: string; meta?: Record<string, unknown> }) => {
        if (request.agent === 'alpha') seenMeta.push(request.meta);
      });
      await conv.deliver('alpha', '普通轮', { sender: 'user', conversationId: UUID });
      expect(seenMeta.every((m) => m === undefined)).toBe(true);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

describe('M8.2 conversation 服务面（信封 → 全量 loop → settle）', () => {
  it('user 直发多轮：每轮 run 真身收束 + 终稿入账 + 历史延续', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const s1 = await conv.receiveEnvelope(msg(UUID, 'r1', '第一问'), { fresh: true });
      expect(s1).toBe('settled');
      const s2 = await conv.receiveEnvelope(msg(UUID, 'r2', '第二问'), { fresh: true });
      expect(s2).toBe('settled');
      // 账本：header + 4 行（2 入站 + 2 终稿），终稿 mock 回声
      const { header, rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(header?.participants).toEqual(['alpha', 'user']);
      // cr-697：settlement 物化段行（source='segment'，content 恒空）——
      // 终稿层断言过滤物化行（steps 在场性归 ledger.test）
      const final = rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject');
      expect(final.map((r) => r.content)).toEqual(['第一问', '[回复 第一问]', '第二问', '[回复 第二问]']);
      expect(final[1]).toMatchObject({ agent_id: 'alpha', run: 'run-r1' });
      // cr-974 v2：步级相位行在事件日志（journal 停写）；run-end 收束标记在账
      expect(rows.some((r) => (r as unknown as Record<string, unknown>).type === 'step/content' && r.run === 'run-r1')).toBe(true);
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-r1', finish: 'completed' }));
      // 第二轮历史延续：mock 回声带最后一问 → 隐含多轮上下文装配
      void ctx;
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-639：当前消息重复投喂回归锁——deliverRow 已落 user 行，historyFor
  // 复读即含当前消息；再 append 同文本会让模型每轮收到双份当前消息
  //（01a16af1 活体 probe 实锤「probe4 出现两次」）。
  it('上下文单源 = 账本：当前消息在模型输入中恰好一份', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      await conv.receiveEnvelope(msg(UUID, 'dup-1', '第一问'), { fresh: true });
      await conv.receiveEnvelope(msg(UUID, 'dup-2', '第二问'), { fresh: true });
      expect(chatMessages.length).toBe(2);
      // 每轮：当前消息恰好一份
      expect(chatMessages[0].filter((m) => m.role === 'user' && m.content === '第一问')).toHaveLength(1);
      expect(chatMessages[1].filter((m) => m.role === 'user' && m.content === '第二问')).toHaveLength(1);
      // 第二轮完整历史 = 第一问 + 终稿 + 第二问（3 行，无重复）。cr-1676：壳侧
      // CONVERSATION 段在位——system 首位带 [当前会话]（uuid 键无对端可反演），
      // 剥掉后断言消息体（system 不是「当前消息」重复面）
      expect(chatMessages[1].filter((m) => m.role !== 'system').map((m) => m.content)).toEqual(['第一问', '[回复 第一问]', '第二问']);
      expect(String(chatMessages[1][0]?.content)).toContain('[当前会话] ' + UUID);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1278：多模态附件旁路（V3 重写丢账补回）——信封 payload.attachments →
  // 壳侧入站行落账 → 账本回放 → 模型输入。三处同源断言（防再次静默丢账）。
  it('cr-1278 附件旁路：入站 attachments 随行落账并进入模型输入', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string; attachments?: unknown }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const atts = [{ kind: 'image', ref: 'files/alpha/_tmp/x.png', mime: 'image/png', filename: 'x.png' }];
      await conv.receiveEnvelope(msg(UUID, 'att-1', '看图', 'user', undefined, atts), { fresh: true });
      // ① 账本行：入站发言行携带附件引用（只存 ref，不内联 base64）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const inbound = rows.find((r) => r.role !== undefined && r.agent_id === 'user' && r.content === '看图') as unknown as { attachments?: unknown };
      expect(inbound.attachments).toEqual(atts);
      // ② 模型输入：user 消息携带 attachments（base64 物化收敛在 provider 边界）
      expect(chatMessages[0].find((m) => m.role === 'user' && m.content === '看图')?.attachments).toEqual(atts);
      // ③ assistant 位恒无附件（两家协议只允许 user 消息带图）
      expect(chatMessages[0].find((m) => m.role === 'assistant')?.attachments).toBeUndefined();
      // 非法项丢弃（缺 ref / ref 超长）——单图缺失不炸轮、不留空壳
      await conv.receiveEnvelope(msg(UUID, 'att-2', '再看', 'user', undefined, [
        { kind: 'image' },
        { kind: 'video', ref: 'x'.repeat(3000) },
        { kind: 'image', ref: 'files/a/y.png' },
      ]), { fresh: true });
      const { rows: rows2 } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const second = rows2.find((r) => r.role !== undefined && r.agent_id === 'user' && r.content === '再看') as unknown as { attachments?: unknown };
      expect(second.attachments).toEqual([{ kind: 'image', ref: 'files/a/y.png' }]);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-565：模型菜单选择 → deliver 合并点 → 信封 model → 本壳 run 装配。
  // 配置模型故意指向未注册模型：不覆盖时 provider 链不达，覆盖后必须走通。
  it('信封 model 覆盖生效：name@model 拆 provider/model，裸名不带 provider', async () => {
    seedAgent('alpha', { model: 'cfg-model-not-registered' });
    const chatModels: string[] = [];
    const { fibers, conv } = await bootTree('alpha', chatModels);
    try {
      // ① 无覆盖：配置模型无注册 provider → provider 从未被调用
      await conv.receiveEnvelope(msg(UUID, 'r-cfg', '无覆盖一问'), { fresh: true }).catch(() => 'failed');
      expect(chatModels).toEqual([]);
      // ② 'mock@mock-1' 覆盖：provider = mock，模型名 = 右段
      const overridden = makeEnvelope({
        uuid: UUID, requestId: 'r-ov', sender: 'user', to: 'alpha',
        payload: { text: '带覆盖一问' }, model: 'mock@mock-1',
      });
      expect(await conv.receiveEnvelope(overridden, { fresh: true })).toBe('settled');
      expect(chatModels).toEqual(['mock-1']);
      // ③ 裸模型名覆盖：不带 provider（llm 注册面按模型名路由）
      const bare = makeEnvelope({
        uuid: UUID, requestId: 'r-bare', sender: 'user', to: 'alpha',
        payload: { text: '裸名一问' }, model: 'mock-1',
      });
      expect(await conv.receiveEnvelope(bare, { fresh: true })).toBe('settled');
      expect(chatModels).toEqual(['mock-1', 'mock-1']);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1876：归档行按会话模型解析上下文窗口（预算钳位）——与 driveRun 的 run 生效模型同一求值点。
  it('modelRefFor：会话生效模型读面——会话模型 conv-settings effective > Agent 配置 model/provider', async () => {
    seedAgent('alpha', { provider: 'mock', model: 'cfg-model-not-registered' });
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      expect(conv.modelRefFor(UUID)).toEqual({ provider: 'mock', model: 'cfg-model-not-registered' });
      const cs = ctx.plugin({
        name: 'conv-settings-stub',
        apply(c: Context) {
          c.plugin(class extends Service {
            constructor(cc: Context) { super(cc, 'convSettings'); }
            get = () => ({});
            effective = (id: string) => (id === UUID ? { model: 'pool-x@mock-1' } : {});
          });
        },
      });
      await cs; // fiber 就位（服务注册面激活）后 conversation 才软取得到
      try {
        expect(conv.modelRefFor(UUID)).toEqual({ provider: 'pool-x', model: 'mock-1' });
        expect(conv.modelRefFor('other-conv')).toEqual({ provider: 'mock', model: 'cfg-model-not-registered' });
      } finally {
        await cs.dispose();
      }
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('同 requestId 重发 = deduped（幂等短路不重复落账不重跑）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg(UUID, 'r1', '问'), { fresh: true });
      const dup = await conv.receiveEnvelope(msg(UUID, 'r1', '问（重发）'), { fresh: false });
      expect(dup).toBe('deduped');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      // 重发未增行（物化段行不计——幂等只看消息行）
      expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject')).toHaveLength(2);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('receipt kind = ledger-only（不激活 run，A4）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      // receipt 词随 cr-1520 批 E 退役——控制面以 grant 为代表（kind≠message → ledger-only）
      const grant = makeEnvelope({
        uuid: UUID, requestId: 'rc-1', sender: 'user', to: 'alpha',
        kind: 'grant', payload: { ok: true },
      });
      const out = await conv.receiveEnvelope(grant, { fresh: true });
      expect(out).toBe('ledger-only');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows).toHaveLength(1); // 落账一行，无终稿
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1542 V4：silent 话语便签——不开 run、不进 inbox、落发言行（role:agent，
  // agent_id:sender——user 的便签在 UI 上显示为用户气泡，只是没触发回复）；
  // 下次任意信触发的 run 复读得到它（historyMessagesFor）。
  it('silent 话语：便签不开 run + 落发言行 + 下轮复读可见（零 LLM 调用直到下一信）', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const note = makeEnvelope({ uuid: UUID, requestId: 'note-1', sender: 'user', to: 'alpha', payload: { text: '便签：记一下', delivery: 'silent' } });
      expect(await conv.receiveEnvelope(note, { fresh: true })).toBe('ledger-only');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const noteRow = rows.find((r) => r.requestId === 'note-1');
      expect(noteRow?.role).toBe('agent');
      expect(noteRow?.agent_id).toBe('user');
      expect(rows.some((r) => r.run !== undefined)).toBe(false); // 无 run 行
      expect(ctx.ledger.inboxRead(UUID, 'note-1')).toBeNull(); // 不进 inbox
      expect(chatMessages).toEqual([]); // 零 LLM 调用
      // 幂等：同 requestId 重发不双写
      expect(await conv.receiveEnvelope(note, { fresh: false })).toBe('deduped');
      expect(rows.filter((r) => r.requestId === 'note-1')).toHaveLength(1);
      // 下一封普通信触发 run：模型复读看到便签
      await conv.receiveEnvelope(msg(UUID, 'after', '接着说'), { fresh: true });
      expect(chatMessages).toHaveLength(1);
      expect(JSON.stringify(chatMessages[0])).toContain('便签：记一下');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // 旧信封 wire 容忍（cr-1542 §2.4）：inbox durable / 跨壳对端可能还是旧版——
  // budget:0 → silent；lane:next-turn / placement:next-run → queue；lane:next-step → steer
  it('旧信封容忍映射：budget:0 → silent 只落账；lane:next-turn → queue', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const legacy = { uuid: UUID, requestId: 'legacy-0', sender: 'kid1', to: 'alpha', kind: 'message' as const, budget: 0, payload: { text: '旧版只落账' } } as unknown as Envelope;
      expect(await conv.receiveEnvelope(legacy, { fresh: true })).toBe('ledger-only');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.filter((r) => r.requestId === 'legacy-0')).toHaveLength(1);
      expect(rows.some((r) => r.run !== undefined)).toBe(false);
      expect(chatMessages).toEqual([]);
      // lane:next-turn（busy 时排队）——idle 时与缺省同：run
      const legacyLane = { uuid: UUID, requestId: 'legacy-lane', sender: 'user', to: 'alpha', kind: 'message' as const, payload: { text: '旧版排队', lane: 'next-turn' } } as unknown as Envelope;
      expect(await conv.receiveEnvelope(legacyLane, { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(1);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-710：子 Agent 回信直投——在管子 id 不在宿主可达表，走邮局会拉起
  // 同 id 顶层幽灵身份；postReply 必须经 subagents 服务直投其 ipc。
  // cr-711：回信 payload 原样回带 replyConversation（完成回执的发起会话键）。
  it('postReply：目标是本壳子 Agent → 经 subagents 直投（不触邮局）', async () => {
    seedAgent('alpha');
    const deliveries: Envelope[] = [];
    class FakeChildren extends Service {
      constructor(c: Context) { super(c, 'subagents'); }
      ownsChild(id: string): boolean { return id === 'kid1'; }
      async deliverToChild(_id: string, env: Envelope): Promise<boolean> { deliveries.push(env); return true; }
    }
    // postOfficeAddress 故意给不可用值：命中子 Agent 分支就不应尝试连接邮局
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, 'pipe-never-used');
    const fakeFiber = ctx.plugin({
      name: 'fake-children',
      apply(c: Context) { c.plugin(FakeChildren); },
    } as never, undefined as never);
    fibers.push(fakeFiber);
    await fakeFiber;
    try {
      // 回信目标 = 子 Agent 由 replyTo 指定（sender 是发起会话的用户——
      // 子 Agent 自来信已归「完成回执」，不再起 run，见下一用例）
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: UUID, requestId: 'kid-rep', sender: 'user', to: 'alpha', 
        replyTo: 'kid1',
        payload: { text: '发起会话消息', replyConversation: 'u-init' },
      }), { fresh: true });
      expect(out).toBe('settled');
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({
        to: 'kid1', sender: 'alpha', requestId: 'reply-kid-rep', 
        payload: { replyConversation: 'u-init' },
      });
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-711：子 Agent 完成回执落点——父⇄子对桶只落账（不跑 run），结果作为
  // 一条来自子 Agent 的消息转投**发起会话**（spawn 工具调用所在 user⇄父），
  // 父以 replyTo=user 回复——不再出现「LLM 有消息必回」的父⇄子互答。
  it('子 Agent 完成回执：对桶只落账 + 结果转投发起会话（不起父⇄子 run）', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    class FakeChildren extends Service {
      constructor(c: Context) { super(c, 'subagents'); }
      ownsChild(id: string): boolean { return id === 'kid1'; }
      async deliverToChild(): Promise<boolean> { return true; }
    }
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    const fakeFiber = ctx.plugin({
      name: 'fake-children',
      apply(c: Context) { c.plugin(FakeChildren); },
    } as never, undefined as never);
    fibers.push(fakeFiber);
    await fakeFiber;
    const PAIR = 'alpha~kid1';
    const INIT = 'u-init~alpha';
    try {
      const done = makeEnvelope({
        uuid: PAIR, requestId: 'reply-sub-1', sender: 'kid1', to: 'alpha', 
        payload: { text: '子 Agent 的结果正文', replyConversation: INIT },
      });
      expect(await conv.receiveEnvelope(done, { fresh: true })).toBe('ledger-only');
      // 对桶：子终稿一行在账；父 run / 父回信都不存在
      const pairRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', PAIR)).rows;
      expect(pairRows.filter((r) => r.role === 'agent' && r.agent_id === 'kid1')).toHaveLength(1);
      expect(pairRows.some((r) => r.run !== undefined)).toBe(false);
      // 发起会话：结果作为**事件行**到达（cr-1578：context/event——与 job 回执
      // 同链，origin:'job'（cr-1765 修订）；无说话人，agent_id = 本壳）+ 父 run
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      const forwarded = initRows.find((r) => r.requestId === 'subagent-done-reply-sub-1');
      expect(forwarded).toMatchObject({ role: 'context', source: 'event', origin: 'job', delivery: 'steer' });
      expect(forwarded?.content).toContain('[子 Agent kid1 完成]');
      expect(forwarded?.content).toContain('子 Agent 的结果正文');
      expect(initRows.some((r) => r.role === 'agent' && r.agent_id === 'kid1')).toBe(false);
      expect(initRows.some((r) => r.agent_id === 'alpha' && typeof r.run === 'string')).toBe(true);
      expect(chatMessages).toHaveLength(1);
      // 同一回执重放（壳重启 inbox 重投）：通知 requestId 幂等 → 不再唤醒
      expect(await conv.receiveEnvelope(done, { fresh: true }, { recovered: true })).toBe('ledger-only');
      expect(chatMessages).toHaveLength(1);
      // sync/waitMs 完成（无 replyConversation）：只落账，不二次通知
      const syncDone = makeEnvelope({
        uuid: PAIR, requestId: 'reply-sub-2', sender: 'kid1', to: 'alpha', 
        payload: { text: '同步结果' },
      });
      expect(await conv.receiveEnvelope(syncDone, { fresh: true })).toBe('ledger-only');
      expect(chatMessages).toHaveLength(1);
    } finally {
      await dispose(fibers);
    }
  }, 30_000);

  // cr-713 → cr-1542 → cr-1578：完成回执 mid-run 到达发起会话——回执是事件信封
  //（origin:'job'，delivery:'steer'，与 job 回执同链——cr-1765 修订词面）：发起会话忙时**注入
  // 在途 run**（顺手读回执转发，省一次唤醒；cr-1543），不再排队另开续跑轮。
  // 注入落账归 journal inject 行（injectSource = origin 词，cr-1565——前端注入卡
  // kind 据此取图标）；重放按 requestId 幂等不二份。
  it('完成回执 mid-run 到达（发起会话 busy）：steer 注入在途 run（injectSource=event）→ 不另开续跑轮、重放不重复', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    class FakeChildren extends Service {
      constructor(c: Context) { super(c, 'subagents'); }
      ownsChild(id: string): boolean { return id === 'kid1'; }
      async deliverToChild(): Promise<boolean> { return true; }
    }
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const fakeFiber = ctx.plugin({
      name: 'fake-children',
      apply(c: Context) { c.plugin(FakeChildren); },
    } as never, undefined as never);
    fibers.push(fakeFiber);
    await fakeFiber;
    const PAIR = 'alpha~kid1';
    const INIT = 'u-init~alpha';
    const done = makeEnvelope({
      uuid: PAIR, requestId: 'reply-sub-9', sender: 'kid1', to: 'alpha',
      payload: { text: 'mid-run 结果正文', replyConversation: INIT },
    });
    try {
      const first = conv.receiveEnvelope(msg(INIT, 'm1', '发起任务'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80)); // 占门 + runStarted 补登
      expect(conv.isBusy()).toBe(true);
      expect(await conv.receiveEnvelope(done, { fresh: true })).toBe('ledger-only');
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', INIT);
      // 已 steer 注入在途 run：不入队（省一次唤醒）
      expect(conv.queue(INIT)).toHaveLength(0);
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(dir);
      // 注入行恰一份：journal inject（injectSource = origin 词）挂占门 run；无独立续跑 run
      const noticeRows = rows.filter((r) => r.requestId === 'subagent-done-reply-sub-9');
      expect(noticeRows).toHaveLength(1);
      // cr-1579：事件行词汇统一——injectSource = 通道词 'event'，成因词走 origin
      expect(noticeRows[0]).toMatchObject({ type: 'inject', injectSource: 'event', origin: 'job', run: 'run-m1' });
      expect(noticeRows[0]?.content).toContain('mid-run 结果正文');
      expect(rows.some((r) => r.run === 'run-subagent-done-reply-sub-9')).toBe(false);
      // 占门 run 的模型上下文吸入了回执（steer 注入即可见）——只跑了一轮
      const ledgerFace = ctx.get('ledger', false) as unknown as { historyMessagesFor(u: string): Array<{ content: string }> };
      expect(ledgerFace.historyMessagesFor(INIT).some((m) => m.content.includes('mid-run 结果正文'))).toBe(true);
      // 防自激引导（cr-1317）不进子 Agent 回执：子已退出、回信无处可回
      expect(ledgerFace.historyMessagesFor(INIT).some((m) => m.content.includes('[引导 防自激]'))).toBe(false);
      // 重放（壳重启 inbox 重投）：同键判重 → 不再唤醒、不二份
      expect(await conv.receiveEnvelope(done, { fresh: true }, { recovered: true })).toBe('ledger-only');
      expect(readLedger(dir).rows.filter((r) => r.requestId === 'subagent-done-reply-sub-9')).toHaveLength(1);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 30_000);
  it('deliver 方言叶（messaging-tools 消费面）：outcome run 形状 + isBusy', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      expect(conv.isBusy()).toBe(false);
      const outcome = await conv.deliver('alpha', '你好', { sender: 'beta' });
      expect(outcome.kind).toBe('run');
      if (outcome.kind === 'run') expect(outcome.result.text).toBe('[回复 你好]');
      expect(conv.isBusy()).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('busy 收口不变式（cr-549）：config 缺席 throw 不泄漏 busy——门清 + 异常如实上抛', async () => {
    // plan 占门后 config 重读 throw：busy 必须随异常路径清理（finally 收口），
    // 否则 idle 探针恒忙。验收：receiveEnvelope rejects +
    // isBusy() 回 false。
    const { fibers, conv } = await bootTree('ghost'); // ghost 无 config.json
    try {
      await expect(conv.receiveEnvelope(msg('u-ghost', 'g1', '问'), { fresh: true }))
        .rejects.toThrow('agent 配置缺席：ghost');
      expect(conv.isBusy()).toBe(false); // 门已清——无泄漏
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('cr-1333：busy-steer 插话注入行打标 delivered（cr-1345 回放原文档判据）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      const first = conv.receiveEnvelope(msg(UUID, 'm1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80)); // 占门 + runStarted 补登
      // busy 窗口插话（delivery:steer 显式声明，cr-1542）：machine.plan = steer → loop 注入 → inject-consumed 落账
      const second = conv.receiveEnvelope(msg(UUID, 's1', '中途插话内容', 'user', 'steer'), { fresh: true });
      await second;
      release();
      await first;
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      // busy-steer 插话落注入行（type=inject + injectSource=steer）——用户参与消息打标
      const inj = rows.find((r) => (r as unknown as Record<string, unknown>).type === 'inject'
        && (r as unknown as Record<string, unknown>).injectSource === 'steer');
      expect(inj).toBeDefined();
      expect((inj as unknown as Record<string, unknown>).delivered).toBe(true);
      // 对照：终稿行照常 'final'（同 run source=user）
      const final = rows.find((r) => r.requestId === 'reply-m1');
      expect(final?.delivered).toBe('final');
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('busy 时入站 = steer 注入活跃 run（串行化门 + 主线 loop steer；delivery:steer 显式声明）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      // 第一轮挂起（慢 mock——流不结束则 run 不收束）：用未决 promise 占住 machine
      // 直接验证 machine 语义面：busy 时第二封 delivery:steer 信封 = steer
      const first = conv.receiveEnvelope(msg(UUID, 's1', '慢问题'), { fresh: true });
      // 同 tick 内投第二封（run 未收束——busy）
      const second = conv.receiveEnvelope(msg(UUID, 's2', '插话', 'user', 'steer'), { fresh: true });
      await Promise.all([first, second]);
      // 两封都处理完（第二封 busy 时段注入或排队——无死锁无丢信）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.length).toBeGreaterThanOrEqual(3);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-575 队列产品面 → cr-1542 delivery:queue：busy + queue → 排队（QueueDock
  // 数据面）；queue 快照 / steerQueued 注入（journal-inject 落账）/ removeQueued 删除
  // cr-579：queue-changed 权威快照事件（入队/steer 出队/删除各发射点）
  it('队列产品面：busy + delivery:queue 入队 → 快照 → steer 注入 / 删除 → 放行收束', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const queueEvents: Array<[string, string, Array<{ id: string }>]> = [];
    ctx.on('conversation/queue-changed', (agentId, conversationId, handle, items) => {
      queueEvents.push([conversationId, handle, items]);
    });
    try {
      const first = conv.receiveEnvelope(msg(UUID, 'q1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80)); // 占门 + runStarted 补登
      expect(conv.isBusy()).toBe(true);
      // busy + queue → 排队（不驱动 run）；V5 同款：缺省也是 queue
      const queuedIn = makeEnvelope({ uuid: UUID, requestId: 'q2', sender: 'user', to: 'alpha', payload: { text: '排队消息A', delivery: 'queue' } });
      expect(await conv.receiveEnvelope(queuedIn, { fresh: true })).toBe('queued');
      // cr-579：入队点发射权威快照（主线四参序——handle = uuid~agent）
      expect(queueEvents.at(-1)).toEqual([UUID, UUID + '~alpha', [{ id: 'q2', preview: '排队消息A', sender: 'user', source: 'user', queuedAt: expect.any(Number) }]]);
      const items = conv.queue(UUID);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: 'q2', preview: '排队消息A', sender: 'user', source: 'user', conversationId: UUID });
      // steer：注入活跃 run → steered（journal-inject 落账 + 队列清空）
      await expect(conv.steerQueued('q2')).resolves.toBe('steered');
      expect(conv.queue(UUID)).toHaveLength(0);
      // cr-579：steer 出队点发射（空队列快照）
      expect(queueEvents.at(-1)).toEqual([UUID, UUID + '~alpha', []]);
      // 再排一条验证删除（含 not-found / 重复删 false）
      const queuedIn2 = makeEnvelope({ uuid: UUID, requestId: 'q3', sender: 'user', to: 'alpha', payload: { text: '排队消息B', delivery: 'queue' } });
      await conv.receiveEnvelope(queuedIn2, { fresh: true });
      expect(conv.removeQueued('q3')).toBe(true);
      expect(queueEvents.at(-1)![2]).toEqual([]); // 删除点发射（空快照）
      expect(conv.removeQueued('q3')).toBe(false);
      await expect(conv.steerQueued('ghost')).resolves.toBe('not-found');
      // 放行：首 run 收束，队列已空 → 空闲
      release();
      await first;
      expect(conv.isBusy()).toBe(false);
      // 账本：入站一行（慢问题）+ 终稿一行；q2 排队→steer 注入物化行
      // 携带 requestId（cr-1345：busy 排队信收信不落账，消费点单源 =
      // inject 事件行——入站 message 行退役，回放经注入轨迹归并无双喂）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      // cr-974 v2：注入事件行（type='inject'）不再用 source 判别
      expect(rows.filter((r) => r.requestId === 'q2').map((r) => (r as unknown as Record<string, unknown>).type ?? '')).toEqual(['inject']);
      const ledgerFace = ctx.get('ledger', false) as unknown as { historyMessagesFor(u: string): Array<{ content: string }> };
      expect(ledgerFace.historyMessagesFor(UUID).filter((m) => m.content === '排队消息A')).toHaveLength(1);
      // cr-974 v2：注入事件行内联 messages.jsonl；journal 停写（零行）
      expect(rows).toContainEqual(expect.objectContaining({ type: 'inject', run: 'run-q1', content: '排队消息A' }));
      expect(readJournal(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).some((l) => l.run === 'run-q1')).toBe(false);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 15_000);

  // cr-707：上下文注入落账口——注入身份缺省即铸（直播帧与物化行同锚）、
  // 事件先于落盘（journal IO 不得挡在帧前，否则续跑帧超车致直播注入行漂移）、
  // label/来源随行落盘（此前只进事件，刷新即丢文案）。
  it('recordContext：事件带注入身份+label，物化注入行同锚同文案（刷新可回放）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const injections: Array<{ source?: string; label?: string; injectionId?: string }> = [];
    ctx.on('session/context-injected', (_cid: string, _agent: string | undefined, meta: { source?: string; label?: string; injectionId?: string } | undefined) => {
      if (meta !== undefined) injections.push(meta);
    });
    try {
      const first = conv.receiveEnvelope(msg(UUID, 'rc1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80)); // 占门 + run 活跃
      expect(conv.isBusy()).toBe(true);
      await conv.recordContext(UUID, '[系统通知] 你此前发起的提问已收到用户回答：…', {
        source: 'durable-interaction', label: '已收到用户回答',
      });
      const ev = injections.at(-1)!;
      expect(ev).toMatchObject({ source: 'durable-interaction', label: '已收到用户回答' });
      expect(ev.injectionId).toMatch(/^inj-/);
      release();
      await first;
      // 落盘：收束物化后注入行 message_id = 直播帧 injectionId（同锚）+
      // 来源/文案随行（前端 context 行直出）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const inj = rows.find((r) => (r as unknown as Record<string, unknown>).type === 'inject') as unknown as { injectionId?: string; label?: string; injectSource?: string; run?: string };
      expect(inj).toMatchObject({
        injectionId: ev.injectionId,
        label: '已收到用户回答',
        injectSource: 'durable-interaction',
        run: 'run-rc1',
      });
    } finally {
      release();
      await dispose(fibers);
    }
  }, 15_000);

  // cr-591 → cr-976：run 收束通知退役（conversation/run-settled 词汇删除——
  // 前端收敛信号 = run-end 行 durable 落盘投影 run/settled 帧）。本用例改锁
  // durable 因果链：settle 点 ledger/event-appended 携带 run-end 行（E-2 的
  // 壳侧数据源）。
  it('run 收束经 ledger/event-appended 携带 run-end 行（失败终稿/error 行/run-end 同批）', async () => {    seedAgent('alpha');
    const events: Array<{ conversationId: string; rows: Array<Record<string, unknown>> }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, new Error('连接超时'));
    try {
      ctx.on('ledger/event-appended', (p) => events.push(p));
      const out = await conv.receiveEnvelope(msg(UUID, 'f1', '必败一问'), { fresh: true });
      expect(out).toBe('settled'); // run 收束（finish=error）——失败如实入账
      const settledBatch = events.find((p) => p.conversationId === UUID && p.rows.some((r) => r.type === 'run-end' && r.run === 'run-f1'));
      expect(settledBatch).toBeDefined();
      // 收束切片原子：终稿 message + error context 行 + run-end 同批（E-2 壳侧数据源）
      expect(settledBatch!.rows.map((r) => r.type)).toEqual(['message', 'context', 'run-end']);
      expect(settledBatch!.rows[2]).toMatchObject({ run: 'run-f1', finish: 'error' });
      // 终稿行如实落账（空文本 + finish error——账本仍是权威收束记录）；
      // cr-807：error 文案落 context+source:error 行（终稿行后）——刷新后
      // 前端红条仍可见（此前只活瞬态帧）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.find((r) => (r as unknown as Record<string, unknown>).type === 'message' && r.run === 'run-f1')).toMatchObject({ requestId: 'reply-f1', run: 'run-f1' });
      // cr-807：error 文案落 context/error 行；cr-974 v2：run-end 收束标记收尾
      expect(rows.some((r) => r.role === 'context' && r.source === 'error' && r.run === 'run-f1'
        && typeof r.content === 'string' && r.content.includes('连接超时'))).toBe(true);
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-f1', finish: 'error' }));
    } finally {
      await dispose(fibers);
    }

    // 成功收束同链（干净树）：run-end 行 finish=completed，终稿行同批
    const okEvents: Array<{ rows: Array<Record<string, unknown>> }> = [];
    const ok = await bootTree('alpha');
    try {
      ok.ctx.on('ledger/event-appended', (p) => okEvents.push(p));
      await ok.conv.receiveEnvelope(msg(UUID, 'f2', '成功一问'), { fresh: true });
      const batch = okEvents.find((p) => p.rows.some((r) => r.type === 'run-end' && (r as { finish?: string }).finish === 'completed'));
      expect(batch).toBeDefined();
      const finalMsg = batch!.rows.find((r) => r.type === 'message');
      expect(finalMsg).toMatchObject({ content: '[回复 成功一问]' });
    } finally {
      await dispose(ok.fibers);
    }
  }, 30_000);

  // cr-1616：收束词原样入账。此前壳收束把循环结果并成三词（非 error / interrupted 即 ok），
  // max-steps / veto 落盘即 completed——下游（任务账）把步数耗尽的派活读成自然收束。
  it('收束词原样入账（cr-1616）：max-steps / veto 的 run-end 行不并成 completed', async () => {
    // max-steps：步数预算 1 × 模型每步都要工具 → 循环判预算截断（工具不执行）
    seedAgent('alpha', { maxSteps: 1, model: 'mock-tc-1' });
    const a = await bootTree('alpha');
    try {
      const llm = a.ctx.get('llm', false) as unknown as {
        register(name: string, factory: () => { stream(): AsyncGenerator<Record<string, unknown>> }, opts: { models: string[] }): void;
      };
      llm.register('mock-tc', () => ({
        stream: async function* () {
          yield { delta: '', toolCalls: [{ index: 0, id: 'c1', name: 'math' }] };
          yield { delta: '', toolCalls: [{ index: 0, argumentsDelta: JSON.stringify({ expression: '1+1' }) }] };
          yield { delta: '', stopReason: 'tool_calls' };
        },
      }), { models: ['mock-tc-1'] });
      await a.conv.receiveEnvelope(msg(UUID, 'f3', '预算截断一问'), { fresh: true });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-f3', finish: 'max-steps' }));
      expect(a.conv.runState().recentSettled.map((s) => [s.runId, s.finish])).toContainEqual(['run-f3', 'max-steps']);
    } finally {
      await dispose(a.fibers);
    }

    // veto：before-run 拦截器不调 next——模型未被调用，循环结果即拦截器给的 finish=veto
    seedAgent('alpha');
    const b = await bootTree('alpha');
    try {
      b.ctx.on('loop/before-run', () => Promise.resolve({
        steps: [], text: '[被策略拦截]', finish: 'veto',
        usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
      }));
      await b.conv.receiveEnvelope(msg(UUID, 'f4', '被拦截一问'), { fresh: true });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-f4', finish: 'veto' }));
      // cr-1618：驱动信封 id 随 run-end 落账——veto 无 run-started 帧，入向通道收束
      // 兜底补绑派活条目全靠它（收束帧带 envelopeId）
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-f4', envelopeId: 'f4' }));
    } finally {
      await dispose(b.fibers);
    }
  }, 30_000);

  // cr-1619：中断原因入账——循环产出 interruptReason，壳收束此前没带进 run-end 行，读侧只有
  // finish=interrupted 一个词（人停 / 看护超时 / 停机前中止无从分辨）。
  it('中断原因入账（cr-1619）：用户 stop → run-end 行 finish=interrupted + interruptReason（type / reason 原样）', async () => {
    seedAgent('alpha', { model: 'mock-slow-1' });
    const a = await bootTree('alpha');
    try {
      // 慢 mock：流出半句后挂起，直到 signal 中止（按 signal.reason 拒绝——真适配器同形）
      let entered!: () => void;
      const inFlight = new Promise<void>((resolve) => { entered = resolve; });
      const llm = a.ctx.get('llm', false) as unknown as {
        register(name: string, factory: () => { stream(input: { signal?: AbortSignal }): AsyncIterable<Record<string, unknown>> }, opts: { models: string[] }): void;
      };
      llm.register('mock-slow', () => ({
        stream: (input: { signal?: AbortSignal }) => (async function* () {
          yield { delta: '半句' };
          entered();
          await new Promise<never>((_resolve, reject) => {
            input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true });
          });
        })(),
      }), { models: ['mock-slow-1'] });
      const delivering = a.conv.receiveEnvelope(msg(UUID, 'i1', '慢一问'), { fresh: true });
      await inFlight;
      expect(a.conv.interrupt(UUID)).toBe(true);
      await delivering;
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows).toContainEqual(expect.objectContaining({
        type: 'run-end', run: 'run-i1', finish: 'interrupted',
        interruptReason: { type: 'user-abort', reason: 'stop 请求' },
      }));
    } finally {
      await dispose(a.fibers);
    }
  }, 30_000);
});

describe('agent-admin 预览面（cr-552 跨进程 dry-run 壳内半边）', () => {
  /** cr-1865：ENV_PLATFORM 静态段随 ac-agent-loop 构造器恒注册——预览 system 恒以其开头 */
  const platformOf = (ctx: Context): string => ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'mock-1', messages: [] } as never);
  it('previewSystemPrompt：装配链空转载体不变（v3 世代 system 恒缺席——退役面）+ 干跑无副作用', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      // 无组装器时 = 载体原样直过（v3 组合读不产 system——cr-1036 批3 后恒空串）；
      // cr-1676：壳侧 CONVERSATION 段在位——缺省键 pairKey('user', alpha) 渲染
      // 对话对象行（此前段在壳内无注册方，预览恒空串）
      const system = await conv.previewSystemPrompt();
      expect(system).toBe(platformOf(ctx) + '\n\n[当前对话对象] 你正在与 user（user）对话');
      // 干跑无副作用：不落账、不占门、无 run
      expect(conv.isBusy()).toBe(false);
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions'))).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('cr-1802 previewSystemPromptView：拦截链未改写 → 段清单 = 组装面（含 CONVERSATION 段）；改写 → 段清单置空、终值为准', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const plain = await conv.previewSystemPromptView();
      expect(plain.systemPrompt).toBe(platformOf(ctx) + '\n\n[当前对话对象] 你正在与 user（user）对话');
      // cr-1865：ENV_PLATFORM 静态段（ac-agent-loop 构造器注册）居 CONVERSATION 之前
      expect(plain.sections.map((s) => s.name)).toEqual(['ENV_PLATFORM', 'CONVERSATION']);
      expect(plain.sections[1].owner).toBe('ac-shell-conversation');
      expect(plain.sections[0].owner).toBe('ac-agent-loop');
      // before-run 组装器追加（旧式整串改写）——终值 ≠ 段拼接，段清单置空
      const asmFiber = ctx.plugin({
        name: 'test-assembler',
        apply(c: Context) {
          c.on('loop/before-run', (call: LoopRunCall, next: () => Promise<LoopRunResult>) => {
            call.request.system = (call.request.system ?? '') + '\n[persona 块]';
            return next();
          });
        },
      } as never, undefined as never);
      fibers.push(asmFiber);
      await asmFiber;
      const rewritten = await conv.previewSystemPromptView();
      expect(rewritten.systemPrompt).toBe(platformOf(ctx) + '\n\n[当前对话对象] 你正在与 user（user）对话\n[persona 块]');
      expect(rewritten.sections).toEqual([]);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('previewSystemPrompt：装配链真实生效（before-run 组装器变异载体）', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    const platform = platformOf(ctx);
    try {
      // 主线 persona 行同构的组装器插件：waterfall 事件经 on('loop/before-run') 订阅
      const asmFiber = ctx.plugin({
        name: 'test-assembler',
        apply(c: Context) {
          c.on('loop/before-run', (call: LoopRunCall, next: () => Promise<LoopRunResult>) => {
            call.request.system = (call.request.system ?? '') + '\n[persona 块]';
            return next();
          });
        },
      } as never, undefined as never);
      fibers.push(asmFiber);
      await asmFiber;
      const system = await conv.previewSystemPrompt();
      expect(system).toBe(platform + '\n\n[当前对话对象] 你正在与 user（user）对话\n[persona 块]'); // ENV_PLATFORM（cr-1865）+ CONVERSATION 段（cr-1676）+ 组装器追加
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('assemblyToolsView：注册目录 + 行集投影生效集', async () => {
    seedAgent('alpha', { tools: { include: ['math'] } });
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      // 注册一个工具定义（目录数据源——工具行只提供注册面）
      ctx.tools.register({
        name: 'math',
        description: '计算',
        parameters: { type: 'object', properties: { expression: { type: 'string' } } },
        async execute() { return { ok: true }; },
      });
      const view = conv.assemblyToolsView();
      expect(view.enabled).toEqual(['math']);
      expect(view.tools.map((t) => t.name)).toContain('math');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

describe('工具面（cr-582：tools/list 目录 owner + agents/tool-defs 估算面）', () => {
  /** 注册两个工具（常规面 read + mode 面 run_code）+ 可选 convSettings 桩 */
  async function seedTools(ctx: Context, fibers: Fiber[], convSettings?: new (c: Context) => object): Promise<void> {
    const toolFiber = ctx.plugin({
      name: 'test-tool-row',
      inject: ['tools'],
      apply(c: Context) {
        c.tools.register({ name: 'read', description: '读文件', parameters: { type: 'object' }, async execute() { return { ok: true }; } });
        c.tools.register({ name: 'run_code', description: '跑代码', parameters: { type: 'object' }, modeEntry: 'tc-programmatic', discover: () => true, async execute() { return { ok: true }; } });
      },
    } as never, undefined as never);
    fibers.push(toolFiber);
    await toolFiber;
    if (convSettings !== undefined) {
      const csFiber = ctx.plugin(convSettings as never, undefined as never);
      fibers.push(csFiber);
      await csFiber;
    }
  }

  it('toolsCatalog：owner = 注册方行名（UI 按来源行分组锚点）；toolDefs 缺省 = 常规面（mode 工具不入）', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      await seedTools(ctx, fibers);
      expect(conv.toolsCatalog().map((t) => ({ name: t.name, owner: t.owner }))).toEqual([
        // 骨架零工具面（cr-1934）：ac-tools 不再自注册 help——本树只装测试工具行
        { name: 'read', owner: 'test-tool-row' },
        { name: 'run_code', owner: 'test-tool-row' },
      ]);
      expect(conv.toolDefs()).toEqual({
        names: ['read'],
        defs: [{ name: 'read', description: '读文件', parameters: { type: 'object' } }],
      });
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('toolDefs 模式收窄：tc-programmatic 合成 mode 面；会话覆盖 tc-none 压空（估算与主线同口径）', async () => {
    seedAgent('beta', { tags: ['tc-programmatic'] });
    const { ctx, fibers, conv } = await bootTree('beta');
    try {
      // 会话覆盖桩：c9 → tc-none（主线 convSettings.effective 同形——c9 是
      // singles sid 有人桶，effective 与 get 同值）
      await seedTools(ctx, fibers, class extends Service {
        constructor(c: Context) { super(c, 'convSettings'); }
        effective(id: string): { toolMode?: 'tc-none' } { return id === 'c9' ? { toolMode: 'tc-none' } : {}; }
      });
      // tc-programmatic（agent tags）→ mode 工具集合成（不经常规面过滤）
      expect(conv.toolDefs('other').names).toEqual(['run_code']);
      // 会话覆盖优先：tc-none → 空面
      expect(conv.toolDefs('c9').names).toEqual([]);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-590：config.tools 词形 = 行 id（cutover/模板/补迁单源）——toolFaceOf
  // 经 rowTools 投影展开为工具名；未展开词形（工具名直用）原样透传。
  it('行 id 展开：tools=[fs-tools] → 面=[read]（∩注册面）；assemblyToolsView.enabled 同源', async () => {
    seedAgent('gamma', { tools: ['fs-tools', 'math'] });
    const { ctx, fibers, conv } = await bootTree('gamma');
    try {
      await seedTools(ctx, fibers);
      // 'fs-tools' 展开 read/write/edit，'math' 词形原样（未注册 → toolDefs visible ∩ 剔除；
      // enabled = 意图清单——工具名词形透传合法）
      expect(conv.toolDefs().names).toEqual(['read']);
      expect(conv.assemblyToolsView().enabled).toEqual(['read', 'write', 'edit', 'math']);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1965：include / exclude 加减法单源（faceOfConfig）——两表各自展开到工具名后做差。resolveToolNames 的
  // 词级 exclude 在展开边界之前（exclude:['read'] 减不掉 include:['fs-tools'] 展开出的 read），faceOfConfig 不走它的
  // exclude 合成；{exclude} 单独出现 = 调用方持的全集（assemblyToolsView = 注册面 / toolDefs = 发现步）减 exclude。
  it('faceOfConfig 加减法：exclude 跨展开边界生效；{exclude} 单独出现 = 全集减 exclude；数组 / {include} 词形不变', async () => {
    seedAgent('delta');
    const { ctx, fibers, conv } = await bootTree('delta');
    try {
      await seedTools(ctx, fibers);
      ctx.tools.register({ name: 'write', description: '写文件', parameters: { type: 'object' }, async execute() { return { ok: true }; } });
      const spy = vi.spyOn(conv, 'readConfig');
      // {include, exclude}：fs-tools 展开 read/write/edit 减 read → write/edit（估算面 = 意图 ∩ 注册面）
      spy.mockReturnValue({ id: 'delta', model: 'mock-1', rows: { include: ['fs-tools'], exclude: ['read'] } } as never);
      expect(conv.toolDefs().names).toEqual(['write']);
      expect(conv.assemblyToolsView().enabled).toEqual(['write', 'edit']);
      // 同词级 exclude 仍成立（整行减光）
      spy.mockReturnValue({ id: 'delta', model: 'mock-1', rows: { include: ['fs-tools'], exclude: ['fs-tools'] } } as never);
      expect(conv.assemblyToolsView().enabled).toEqual([]);
      // {exclude} 单独出现：include 缺席 = 调用方全集减 exclude——assemblyToolsView 全集 = 注册面 [read, run_code, write]；
      // toolDefs 全集 = 发现步（本树 run_code 的 discover 恒 true 故在集内；生产 run_code 按模式门控，tc-base 不进发现集）
      spy.mockReturnValue({ id: 'delta', model: 'mock-1', rows: { exclude: ['read'] } } as never);
      expect(conv.assemblyToolsView().enabled).toEqual(['run_code', 'write']);
      expect(conv.toolDefs().names).toEqual(['run_code', 'write']);
      // 数组 / {include} 词形不变
      spy.mockReturnValue({ id: 'delta', model: 'mock-1', rows: { include: ['fs-tools', 'math'] } } as never);
      expect(conv.assemblyToolsView().enabled).toEqual(['read', 'write', 'edit', 'math']);
      spy.mockRestore();
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-593：run 面与估算面同口径（此前 driveRun 不收窄——tc-programmatic 会话
  // 估算报 mode 集而真 run 拿全量面，Agent 自省「生效集 1 个工具」的根源）。
  it('run 面模式收窄：真实 run 的 LLM tools 与 toolDefs 同口径（tc-programmatic → mode 集）', async () => {
    seedAgent('prog', { tags: ['tc-programmatic'], tools: ['fs-tools'] });
    const chatTools: string[][] = [];
    const { ctx, fibers, conv } = await bootTree('prog', undefined, undefined, undefined, chatTools);
    try {
      await seedTools(ctx, fibers);
      expect(await conv.receiveEnvelope(msg('u-prog', 'rq1', '问'), { fresh: true })).toBe('settled');
      // 真实 run：LLM 面 = mode 工具集（run_code）——非全量/非白名单常规面
      expect(chatTools[0]).toEqual(['run_code']);
      // 估算面同口径
      expect(conv.toolDefs('u-prog').names).toEqual(['run_code']);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('run 面缺省（base 档）：LLM 面 = 展开后 ∩ 可见面（mode 工具不入）', async () => {
    seedAgent('plain', { tools: ['fs-tools', 'run-code'] });
    const chatTools: string[][] = [];
    const { ctx, fibers, conv } = await bootTree('plain', undefined, undefined, undefined, chatTools);
    try {
      await seedTools(ctx, fibers);
      expect(await conv.receiveEnvelope(msg('u-plain', 'rq2', '问'), { fresh: true })).toBe('settled');
      // 白名单展开（fs-tools → read/write/edit）∩ 注册面（seed 只注册 read）
      expect(chatTools[0]).toEqual(['read']);
      expect(conv.toolDefs('u-plain').names).toEqual(['read']);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-746 per-门：busy 判定按 runAddress——跨会话信在自己门恒空闲，直接
  // 开跑（A 的 run 不再阻塞 B）。cr-627 的「跨会话转投 + 链跑消费」语义随
  // 单门退役；跨会话排队只发生在该会话自己的门 busy 时。
  it('跨会话并行（cr-746）：A 慢 run 占门期间 B 的信直接开跑——不排队不等 A', async () => {
    seedAgent('alpha');
    // 双闸门：A 首流挂起占 A 门；B 首流挂起后断言 B run 在途（A 仍挂）
    const gates = [0, 1].map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, gates.map((g) => g.promise));
    try {
      // 会话 A 慢 run（首流挂起——A 门 busy）
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      expect(conv.runState().conversations.map((c) => c.conversationId)).toEqual(['conv-a']);
      // 会话 B 的信：B 门空闲 → 直接 run（旧单门：steer 落空 → 转投队列等 A）
      const second = conv.receiveEnvelope(msg('conv-b', 'b1', '跨会话信'), { fresh: true });
      // B 的首流入闸 = B run 已在途（与 A 并行）
      await new Promise((r) => setTimeout(r, 200));
      const rs = conv.runState().conversations;
      expect(rs.map((c) => c.conversationId).sort()).toEqual(['conv-a', 'conv-b']);
      expect(rs.find((c) => c.conversationId === 'conv-b')!.run!.runId).toBe('run-b1');
      // cr-1611 相位：首流挂起 = 模型调用在途 → thinking（已完成步数 0）
      expect(rs.find((c) => c.conversationId === 'conv-b')!.run).toMatchObject({ phase: 'thinking', step: 0, tools: [] });
      // 各自收束互不干扰
      gates[1]!.resolve(); // 放行 B
      await second;
      gates[0]!.resolve(); // 放行 A
      await first;
      expect(conv.isBusy()).toBe(false);
      // cr-748 收束尾巴：两会话的 run 各入 recentSettled（runId 归属正确）
      const tail = conv.runState().recentSettled.map((s) => [s.conversationId, s.runId, s.finish]);
      expect(tail).toContainEqual(['conv-a', 'run-a1', 'completed']);
      expect(tail).toContainEqual(['conv-b', 'run-b1', 'completed']);
      // 活跃集已空——尾巴与会话桶独立（收束后仍可读）
      expect(conv.runState().busy).toBe(false);
      // 两会话账本各自闭环
      for (const [cid, text] of [['conv-a', '慢问题'], ['conv-b', '跨会话信']] as const) {
        const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', cid));
        expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject').map((x) => x.content)).toEqual([text, `[回复 ${text}]`]);
      }
    } finally {
      gates[0]!.resolve();
      gates[1]!.resolve();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-745 语义在 per-门下（cr-746）的同会话形态：next-turn 排队 → 收束点
  // 链跑消费，runState 的会话桶随 run 换届（runId 正确归属会话）。
  it('同会话链跑交接（cr-745×746）：排队 turn 的 run 在 runState 报正确 runId', async () => {
    seedAgent('alpha');
    const gates = [0, 1].map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, gates.map((g) => g.promise));
    try {
      // 会话 conv-a 首 run 占门（首流挂起）
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '第一问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.runState()).toMatchObject({ busy: true, conversations: [{ conversationId: 'conv-a', run: { runId: 'run-a1' } }] });
      // 同会话第二封 queue 排队（busy → delivery=queue 入队）
      await conv.receiveEnvelope(msg('conv-a', 'a2', '第二问', 'user', 'queue'), { fresh: true });
      expect(conv.queue('conv-a')).toHaveLength(1);
      // 放行首 run → 收束 → 链跑拉起 a2 run（第二流挂起）
      gates[0]!.resolve();
      for (let i = 0; i < 100 && conv.runState().conversations[0]?.run?.runId !== 'run-a2'; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const st = conv.runState();
      expect(st.busy).toBe(true);
      expect(st.conversations[0]?.conversationId).toBe('conv-a');
      expect(st.conversations[0]?.run?.runId).toBe('run-a2'); // runId 随链跑换届（cr-745 交接语义）
      gates[1]!.resolve();
      await first;
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-a'));
      // 行序（cr-1345 消费点落账）：a2 入站行在 a1 终稿后落（消费点真序），
      // a1 终稿在收束时——文件序 = 真实轮序
      expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject').map((x) => x.content)).toEqual(['第一问', '[回复 第一问]', '第二问', '[回复 第二问]']);
    } finally {
      gates[0]!.resolve();
      gates[1]!.resolve();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1611（run-state-conversation-buckets §3.1）：runState 按会话分桶——
  // run（门在途 + 循环相位）/ queue（排队未起 run）/ pending（等人挂会话，不挂 run）。
  it('runState 分桶（cr-1611）：在跑会话 run+相位、同会话排队 queue、等人会话 pending；收束清空', async () => {
    seedAgent('alpha');
    const gates = [0, 1].map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, gates.map((g) => g.promise));
    try {
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      // 同会话第二封排队（未起 run——挂在会话桶的 queue 面）
      await conv.receiveEnvelope(msg('conv-a', 'a2', '第二问', 'user', 'queue'), { fresh: true });
      // 等人会话：无 run、无排队，只有一条未答复提问（cr-1610：提问后 run 收束，等人是会话事实）
      const di = ctx.get('durableInteraction', false) as unknown as {
        open(i: Record<string, unknown>): { id: string };
        close(id: string, reason?: string): boolean;
      };
      const rec = di.open({ key: 'conv-b', kind: 'ask_questions', owner: 'alpha', payload: { questions: [{ question: 'q', options: ['x'] }] } });
      const st = conv.runState();
      expect(st.busy).toBe(true); // busy 只看在途 run——等人不算
      // 最早活动在前（conv-a 的 run 起于 conv-b 的提问之前）
      expect(st.conversations.map((c) => c.conversationId)).toEqual(['conv-a', 'conv-b']);
      const a = st.conversations[0]!;
      expect(a.run).toMatchObject({ runId: 'run-a1', phase: 'thinking', step: 0 });
      expect(typeof a.run?.startedAt).toBe('number');
      expect(typeof a.run?.since).toBe('number');
      expect(a.queue).toEqual([expect.objectContaining({ id: 'a2', source: 'user' })]);
      expect(typeof a.queue[0]?.enqueuedAt).toBe('number');
      expect(a.pending).toEqual([]);
      const b = st.conversations[1]!;
      expect(b.run).toBeUndefined(); // run 缺席 = 只有等人
      expect(b.queue).toEqual([]);
      expect(b.pending).toEqual([{ id: rec.id, kind: 'ask', since: expect.any(Number) }]);
      // 收束 + 提问终态 → 两桶皆空
      gates[0]!.resolve();
      gates[1]!.resolve();
      await first;
      di.close(rec.id, 'consumed');
      expect(conv.runState()).toMatchObject({ busy: false, conversations: [] });
    } finally {
      gates[0]!.resolve();
      gates[1]!.resolve();
      await dispose(fibers);
    }
  }, 20_000);

  it('链跑死信跳过（cr-685）：队头死信（inbox 无信封残迹）不再丢整队——后续合法 turn 照跑', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      // 会话 conv-b 慢 run 占门（首流挂起）
      const first = conv.receiveEnvelope(msg('conv-b', 'a1', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      // 同会话两封 next-turn 依次排队：b1（将被做成死信——inbox 残迹被清）+ b2（合法）
      await conv.receiveEnvelope(msg('conv-b', 'b1', '第一封', 'user', 'queue'), { fresh: true });
      await conv.receiveEnvelope(msg('conv-b', 'b2', '第二封', 'user', 'queue'), { fresh: true });
      expect(conv.queue('conv-b')).toHaveLength(2);
      // b1 的 inbox 信封文件移除 = 死信形态（已被消费的残迹 / 无信封合成轮）
      fs.rmSync(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-b', 'inbox', 'b1.json'));
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      // b1 死信被跳过（无 run 轨迹）；b2 照跑——修复前 b1 miss 即 break +
      // finally 再移位丢 b2，两 turn 全蒸发（creator 实锤现场）。
      // 行序（cr-1345 消费点落账）：b2 入站行在占门终稿后落（消费点真序）；
      // b1 死信无消费点 = 无行（收信未落 + inbox 无信封）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-b'));
      expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject').map((x) => x.content)).toEqual(['占门问', '[回复 占门问]', '第二封', '[回复 第二封]']);
      expect(rows.find((r) => (r as unknown as Record<string, unknown>).type === 'message' && r.run === 'run-b2')).toMatchObject({ run: 'run-b2' });
      expect(conv.queue('conv-b')).toHaveLength(0);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('restart break 不丢队列（cr-685）：收束点早退后排队 turn 原位保留', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const restartReady: string[] = [];
    ctx.on('conversation/restart-ready', (p2: { conversationIds?: string[] }) => { restartReady.push((p2.conversationIds ?? []).join('+')); });
    try {
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      await conv.receiveEnvelope(msg('conv-a', 'b1', '排队信', 'user', 'queue'), { fresh: true }); // 同会话排队
      expect(conv.requestRestart('conv-a')).toBe(true); // 收束点将 break（restart 兑现）
      release();
      await first;
      expect(restartReady).toEqual(['conv-a']);
      expect(conv.isBusy()).toBe(false);
      // 修复前：finally runSettled(false) 移位丢弃队头（b1 静默蒸发）；
      // 修复后：清门不动队列——b1 原位保留（新代 boot 恢复面/下一封信消费）
      expect(conv.queue('conv-a')).toHaveLength(1);
      expect(conv.queue('conv-a')[0]!.id).toBe('b1');
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

// —— cr-629 安全重启面 + boot 恢复面 ——
describe('安全重启（restart_shell 面）与 boot 恢复面', () => {
  // cr-658 自然收束语义：不中断、不回队——run 恰好消费一次，重启通知
  // 携会话键（新壳 marker 注入「已重启」续跑轮的依据）。
  it('requestRestart：busy → 只挂起不中断 → run 自然收束 → restart-ready 携会话键 + 无回队', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const events: Array<string | undefined> = [];
    ctx.on('conversation/restart-ready', (p: { conversationIds?: string[] }) => { events.push((p.conversationIds ?? []).join('+')); });
    try {
      const first = conv.receiveEnvelope(msg('conv-r', 'rr1', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      expect(conv.requestRestart('conv-r')).toBe(true); // busy → 挂起（不中断）
      expect(conv.isBusy()).toBe(true); // run 仍在途
      release();
      await first;
      expect(events).toEqual(['conv-r']); // 通知携发起方键
      // 不回队：inbox 已清（消息自然消费）、队列空
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-r', 'inbox');
      expect(fs.readdirSync(inboxDir)).toEqual([]);
      expect(conv.queue('conv-r')).toEqual([]);
      expect(conv.isBusy()).toBe(false);
      // 终稿照常入账（run 自然收束，非 interrupted）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-r'));
      expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject').map((x) => x.content)).toEqual(['慢问题', '[回复 慢问题]']);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1527 会话门收口通知：driveRun 收束尾（finally 清门后）emit
  // conversation/run-settled——归档触发检测挂此处（门已空，机制信直达 run）。
  // 此前挂 run-end 行 ledger/event-appended：彼时 driveRun 未走到 runSettled
  //（中间隔着 postReply 等 await），归档信恒撞 busy 门排队（01a2346f 现场）。
  it('run-settled（cr-1527）：普通 run 收束尾 emit，emit 时该会话门已空', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    const settled: Array<{ agentId: string; conversationId: string; run: string; busyAtEmit: boolean }> = [];
    ctx.on('conversation/run-settled', (p: { agentId: string; conversationId: string; run: string }) => {
      settled.push({ ...p, busyAtEmit: conv.isRunActive(p.conversationId) });
    });
    try {
      await conv.receiveEnvelope(msg('conv-s', 's1', '普通问题'), { fresh: true });
      expect(settled).toEqual([{ agentId: 'alpha', conversationId: 'conv-s', run: 'run-s1', busyAtEmit: false }]);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('run-settled（cr-1527）：restart 兑现轮不发（归档交新壳 boot 自愈）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const settled: string[] = [];
    const restartReady: string[] = [];
    ctx.on('conversation/run-settled', (p: { conversationId: string }) => { settled.push(p.conversationId); });
    ctx.on('conversation/restart-ready', () => { restartReady.push('x'); });
    try {
      const first = conv.receiveEnvelope(msg('conv-r3', 'r3', '慢问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.requestRestart('conv-r3')).toBe(true);
      release();
      await first;
      expect(restartReady).toHaveLength(1);
      expect(settled).toEqual([]);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-650 的回队面已随 cr-658 退役：恢复面 run 内 restart_shell 同样自然
  // 收束——消息被本轮消费，「消费即清」照常清行（无回队信可保留）。
  it('恢复面 run 内 restart_shell：自然收束即消费——inbox 清行照常（cr-650 回队面退役）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    const events: Array<string | undefined> = [];
    ctx.on('conversation/restart-ready', (p: { conversationIds?: string[] }) => { events.push((p.conversationIds ?? []).join('+')); });
    try {
      // 跨代 pending 形态：inbox 先有信 → 恢复面（recovered=true）起 run
      const ledger = ctx.get('ledger', false) as unknown as { inboxStore(uuid: string, env: unknown): void };
      ledger.inboxStore('conv-q', makeEnvelope({
        uuid: 'conv-q', requestId: 'qq1', sender: 'user', to: 'alpha', payload: { text: '恢复面问题' },
      }));
      const recovery = conv.recoverPendingInbox();
      for (let i = 0; i < 100 && !conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(conv.isBusy()).toBe(true);
      expect(conv.requestRestart('conv-q')).toBe(true);
      release();
      await recovery;
      expect(events).toEqual(['conv-q']);
      // 消息已自然消费：清行照常（不再有回队面）
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-q', 'inbox');
      expect(fs.readdirSync(inboxDir)).toEqual([]);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1159 多会话并发：两会话各自调用 restart_shell——通知链按发起方键集
  // 投递，不再被后收束会话顶替（修复前单槽：marker 只带最后收束者键，
  // 另一发起方永等不到「已重启」，滞留到下一条外部消息）。
  it('requestRestart 多会话并发（cr-1159）：两会话各记各键 → restart-ready 携键集', async () => {
    seedAgent('alpha');
    const gates = [0, 1].map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, gates.map((g) => g.promise));
    const events: string[] = [];
    ctx.on('conversation/restart-ready', (p: { conversationIds?: string[] }) => { events.push((p.conversationIds ?? []).join('+')); });
    try {
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '慢问题'), { fresh: true });
      const second = conv.receiveEnvelope(msg('conv-b', 'b1', '并行问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 200));
      expect(conv.runState().conversations.map((c) => c.conversationId).sort()).toEqual(['conv-a', 'conv-b']);
      expect(conv.requestRestart('conv-a')).toBe(true);
      expect(conv.requestRestart('conv-b')).toBe(true);
      gates[1]!.resolve(); // B 先收束——A 仍在途，全闲未到
      await second;
      expect(events).toEqual([]);
      gates[0]!.resolve(); // A 最后收束 → 兑现
      await first;
      expect(events).toEqual(['conv-a+conv-b']); // 键集 = 两发起方（插入序）
      expect(conv.isBusy()).toBe(false);
    } finally {
      gates[0]!.resolve();
      gates[1]!.resolve();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1159 场景 2：非发起方最后收束——通知按发起方键集投递（修复前
  // restart-ready 携最后收束者键：非发起方收到多余开跑轮，发起方反而等不到）。
  it('requestRestart 非发起方最后收束（cr-1159）：通知仍归发起方键', async () => {
    seedAgent('alpha');
    const gates = [0, 1].map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      return { promise, resolve };
    });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, gates.map((g) => g.promise));
    const events: string[] = [];
    ctx.on('conversation/restart-ready', (p: { conversationIds?: string[] }) => { events.push((p.conversationIds ?? []).join('+')); });
    try {
      const first = conv.receiveEnvelope(msg('conv-a', 'a1', '发起方问题'), { fresh: true });
      const second = conv.receiveEnvelope(msg('conv-b', 'b1', '路人问题'), { fresh: true });
      await new Promise((r) => setTimeout(r, 200));
      expect(conv.requestRestart('conv-a')).toBe(true); // 仅 A 发起
      gates[0]!.resolve(); // A（发起方）先收束——B 仍在途
      await first;
      expect(events).toEqual([]);
      gates[1]!.resolve(); // B（非发起方）最后收束 → 兑现
      await second;
      expect(events).toEqual(['conv-a']); // 只携发起方键——不错投 B
      expect(conv.isBusy()).toBe(false);
    } finally {
      gates[0]!.resolve();
      gates[1]!.resolve();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-639 at-least-once 在途标记：run 起步入 inbox durable、收束即清——
  // 壳被硬杀（无 restart 回队面）时在途信随盘保留，下代恢复面重投续跑
  //（run 7vmy 形态：interrupted/硬死窗口消息整轮蒸发）。
  it('硬死在途信不蒸发：run 起步有标记 → 跨代 recoverPendingInbox 重投续跑', async () => {
    seedAgent('alpha');
    // 第一代：gate 挂住 provider——run 在途时「硬杀」（直接 dispose，不
    // requestRestart、不 settle），模拟外部杀进程/崩溃
    {
      // 永不放行的闸门：run 悬挂在 provider 首流上（硬杀形态的时序等价物）
      const gate = new Promise<void>(() => {});
      const { fibers, conv } = await bootTree('alpha', undefined, gate);
      try {
        void conv.receiveEnvelope(msg('conv-k', 'kk1', '硬死在途信'), { fresh: true }).catch(() => 'killed');
        for (let i = 0; i < 100 && !conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
        expect(conv.isBusy()).toBe(true);
      } finally {
        // 闸门不放（硬杀形态）：run 悬挂在 provider 流上，dispose 即进程死
        await dispose(fibers);
      }
      // 盘面：在途标记在（inbox durable）
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-k', 'inbox');
      expect(fs.readdirSync(inboxDir)).toContain('kk1.json');
    }
    // 第二代：恢复面重投 → run 真跑 → 终稿入账 + 标记清
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      const n = await conv2.recoverPendingInbox();
      expect(n).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < 100 && conv2.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-k'));
      expect(rows.some((r) => r.agent_id === 'alpha' && r.content === '[回复 硬死在途信]')).toBe(true);
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-k', 'inbox');
      expect(fs.existsSync(inboxDir) ? fs.readdirSync(inboxDir) : []).toEqual([]);
    } finally {
      await dispose(f2);
    }
  }, 20_000);

  it('recoverPendingInbox：跨代重投续跑——不重复落账 + run 真跑 + inbox 清空', async () => {
    seedAgent('alpha');
    // 第一代：跑完一轮后直接落一封待消费信（plan=queue 落 inbox durable 的
    // 跨代等价物——省去 gate 时序竞态）
    {
      const { ctx, fibers, conv } = await bootTree('alpha');
      try {
        await conv.receiveEnvelope(msg('conv-p', 'p1', '第一代问题'), { fresh: true });
        const pending = makeEnvelope({ uuid: 'conv-p', requestId: 'p2', sender: 'user', to: 'alpha', payload: { text: '排队信' } });
        const ledger = ctx.get('ledger', false) as unknown as { inboxStore(uuid: string, env: unknown): void };
        ledger.inboxStore('conv-p', pending);
        // 对照封 p3：行已落（首投代 deliverRow 已达的常态形态）——重投须短路
        const settled = makeEnvelope({ uuid: 'conv-p', requestId: 'p3', sender: 'user', to: 'alpha', payload: { text: '已落行的排队信' } });
        await (ctx.get('ledger', false) as unknown as { deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean> }).deliverRow('conv-p', ['alpha', 'user'], 'user', { role: 'agent', content: '已落行的排队信', agent_id: 'user', requestId: 'p3', uuid: 'conv-p' });
        ledger.inboxStore('conv-p', settled);
      } finally {
        await dispose(fibers);
      }
    }
    // 第二代（新服务实例 = 跨重启）：恢复面重投 → run 真跑 + 无重复入站行
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      const n = await conv2.recoverPendingInbox();
      expect(n).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < 100 && conv2.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-p'));
      // cr-639 恢复面补行门：行缺席（首投代未落/直投 inbox 形态）→ 补写恰一份
      //（在场则短路——上下文单源 = 账本，run 靠这行拿到当前消息）
      expect(rows.filter((r) => r.content === '排队信')).toHaveLength(1);
      // 对照封：行在场 → 重投短路，不双写
      expect(rows.filter((r) => r.content === '已落行的排队信')).toHaveLength(1);
      // run 真跑：终稿行在场（mock 回声带原信文本）
      expect(rows.some((r) => r.agent_id === 'alpha' && r.content === '[回复 排队信]')).toBe(true);
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-p', 'inbox');
      expect(fs.existsSync(inboxDir) ? fs.readdirSync(inboxDir) : []).toEqual([]);
    } finally {
      await dispose(f2);
    }
  }, 20_000);
  // cr-1533：恢复面定义域 = 收信前快照。实锤形态——宿主见 boot.ready 即投
  //（拉起壳的那封信），run 起步即在途标记进 inbox（cr-639）；恢复面逐封
  // await 整轮 run，扫到该会话时标记已在盘 → 误当上代遗留重投 → steer
  // 注入活跃 run（一条消息投两次）。快照门：快照外的 id 不重投；快照内
  // 的上代遗留（另一会话 busy 排队信）仍恢复续跑。
  it('recoverPendingInbox：快照门——本代在途标记不重投，上代遗留信仍恢复', async () => {
    seedAgent('alpha');
    // 跨代 fixture：第一代直接落两封上代遗留信（plan=queue 落 inbox durable
    // 的跨代等价物）——conv-q（待恢复）与 conv-r（对照：本代在途标记）
    const { ctx, fibers } = await bootTree('alpha');
    try {
      const ledger = ctx.get('ledger', false) as unknown as { inboxStore(uuid: string, env: unknown): void };
      ledger.inboxStore('conv-q', makeEnvelope({ uuid: 'conv-q', requestId: 'q1', sender: 'user', to: 'alpha', payload: { text: '上代遗留信' } }));
      ledger.inboxStore('conv-r', makeEnvelope({ uuid: 'conv-r', requestId: 'r1', sender: 'user', to: 'alpha', payload: { text: '本代在途标记' } }));
    } finally {
      await dispose(fibers);
    }
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      // 本代收信：快照后到达 → 起 run + 在途标记（conv-r 的 r1 已在盘——
      // 模拟「扫描到达前实时路径已写标记」）
      const live = msg('conv-r', 'r1', '本代在途标记');
      const running = conv2.receiveEnvelope(live, { fresh: true });
      const n = await conv2.recoverPendingInbox(new Map([['conv-q', ['q1']]]));
      expect(n).toBe(1); // 只恢复快照内的上代遗留
      await running;
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-r'));
      // 入站行恰一份（发言行形态 role:agent、归属 sender）、journal 无 inject 行
      //（steer 注入 = 同一消息双喂，物化为 journal-inject 行）
      expect(rows.filter((r) => r.requestId === 'r1' && r.role === 'agent' && r.agent_id === 'user').length).toBe(1);
      expect(readJournal(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-r')).some((l) => l.type === 'journal-inject')).toBe(false);
      const q = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-q')).rows;
      expect(q.some((r) => r.agent_id === 'alpha' && r.content === '[回复 上代遗留信]')).toBe(true);
    } finally {
      await dispose(f2);
    }
  }, 20_000);
  // cr-1630：inbox durable 先于落账——根除 cr-666 的崩溃窗口「只落账未执行」
  //（账本有 / inbox 无 / 无 run 轨迹：三面都不认领，此前靠 boot 收尾对账
  // 全量扫账本打捞）。不变式：标记从 run/steer/queue 决策点起在盘，直到收束
  // / 注入消费 / 队列删除才清——每个崩溃点都落进 recoverPendingInbox：重投
  // → 恢复面补行门（行缺席才落，cr-639）→ run。对账面随之退役。
  type LedgerFace = {
    deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
    inboxStore(uuid: string, env: unknown): void;
  };
  const inboxFile = (uuid: string, id: string) => path.join(ROOT, 'agents', 'alpha', 'sessions', uuid, 'inbox', id + '.json');
  const waitIdle = async (conv: ConversationService): Promise<void> => {
    for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
  };
  /** 记录每次 deliverRow 调用时刻该 requestId 的 inbox 标记是否已在盘 */
  const spyDeliverOrder = (ctx: Context): Map<string, boolean> => {
    const seen = new Map<string, boolean>();
    const ledger = ctx.get('ledger', false) as unknown as LedgerFace;
    const orig = ledger.deliverRow.bind(ledger);
    ledger.deliverRow = async (uuid, participants, kind, row) => {
      const req = row.requestId;
      if (typeof req === 'string') seen.set(req, fs.existsSync(inboxFile(uuid, req)));
      return orig(uuid, participants, kind, row);
    };
    return seen;
  };
  it('inbox 先于落账（cr-1630）：run 态入站行落账时刻在途标记已在盘；收束即清', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const seen = spyDeliverOrder(ctx);
      await conv.receiveEnvelope(msg(UUID, 'o-run', '顺序信'), { fresh: true });
      expect(seen.get('o-run')).toBe(true);
      expect(fs.existsSync(inboxFile(UUID, 'o-run'))).toBe(false);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      expect(rows.filter((r) => r.requestId === 'o-run')).toHaveLength(1);
    } finally { await dispose(fibers); }
  }, 20_000);
  it('崩溃窗口「标记已打、行未落」（cr-1630）：落账抛错不泄漏门；下代恢复面补行 + run 恰一次', async () => {
    seedAgent('alpha');
    {
      const { ctx, fibers, conv } = await bootTree('alpha');
      try {
        const ledger = ctx.get('ledger', false) as unknown as LedgerFace;
        ledger.deliverRow = async () => { throw new Error('模拟落账失败'); };
        await expect(conv.receiveEnvelope(msg('conv-x', 'x1', '窗口信'), { fresh: true })).rejects.toThrow('模拟落账失败');
        expect(fs.existsSync(inboxFile('conv-x', 'x1'))).toBe(true); // 标记先于落账已在盘
        expect(conv.isBusy()).toBe(false); // plan 占的门随落账失败释放——会话不卡死
      } finally { await dispose(fibers); }
    }
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      expect(await conv2.recoverPendingInbox()).toBe(1);
      await waitIdle(conv2);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-x')).rows;
      expect(rows.filter((r) => r.requestId === 'x1' && r.content === '窗口信')).toHaveLength(1); // 补行恰一次
      expect(rows.some((r) => r.agent_id === 'alpha' && r.content === '[回复 窗口信]')).toBe(true); // run 真跑
      expect(fs.existsSync(inboxFile('conv-x', 'x1'))).toBe(false);
      expect(await conv2.recoverPendingInbox()).toBe(0); // 收敛
    } finally { await dispose(f2); }
  }, 20_000);
  it('崩溃窗口「标记与行都在盘、run 未起」（cr-1630）：下代重投不双写行', async () => {
    seedAgent('alpha');
    {
      const lctx = new Context();
      const lf = lctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'alpha' }));
      await lf;
      const ledger = lctx.get('ledger', false) as unknown as LedgerFace;
      await ledger.deliverRow('conv-y', ['alpha', 'user'], 'user', { role: 'agent', content: '已落账信', agent_id: 'user', requestId: 'y1', uuid: 'conv-y' });
      ledger.inboxStore('conv-y', msg('conv-y', 'y1', '已落账信'));
      await lf.dispose();
    }
    const { fibers, conv } = await bootTree('alpha');
    try {
      expect(await conv.recoverPendingInbox()).toBe(1);
      await waitIdle(conv);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-y')).rows;
      expect(rows.filter((r) => r.requestId === 'y1')).toHaveLength(1);
      expect(rows.some((r) => r.agent_id === 'alpha' && r.content === '[回复 已落账信]')).toBe(true);
      expect(fs.existsSync(inboxFile('conv-y', 'y1'))).toBe(false);
    } finally { await dispose(fibers); }
  }, 20_000);
  it('预写不扩面（cr-1630）：silent / deduped / completion 回执不入 inbox', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      expect(await conv.receiveEnvelope(msg(UUID, 'n-silent', '静默便签', 'user', 'silent'), { fresh: true })).toBe('ledger-only');
      expect(await conv.receiveEnvelope(msg(UUID, 'n-dup', '重发', 'user', 'silent'), { fresh: false })).toBe('deduped');
      const done = makeEnvelope({ uuid: 'alpha~beta', requestId: 'reply-n1', sender: 'beta', to: 'alpha', payload: { text: '回执', replyConversation: 'user~alpha', completion: true } });
      expect(await conv.receiveEnvelope(done, { fresh: true })).toBe('ledger-only');
      await waitIdle(conv); // completion 转投发起会话的 run 收束
      const names = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d) : []);
      expect(names(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID, 'inbox')).filter((n) => n.startsWith('n-'))).toEqual([]);
      expect(names(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~beta', 'inbox'))).toEqual([]);
      expect(readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows.some((r) => r.requestId === 'n-silent')).toBe(true); // 静默便签只落账
    } finally { await dispose(fibers); }
  }, 20_000);
  it('链跑消费窗口（cr-1630）：排队信出队不清标记——消费点落账时刻标记仍在盘，收束清整批', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      const seen = spyDeliverOrder(ctx);
      const first = conv.receiveEnvelope(msg(UUID, 'c-1', '占门信'), { fresh: true });
      for (let i = 0; i < 100 && !conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
      await conv.receiveEnvelope(msg(UUID, 'c-2', '排队信甲'), { fresh: true });
      await conv.receiveEnvelope(msg(UUID, 'c-3', '排队信乙'), { fresh: true });
      expect(fs.existsSync(inboxFile(UUID, 'c-2'))).toBe(true);
      expect(fs.existsSync(inboxFile(UUID, 'c-3'))).toBe(true);
      release();
      await first;
      await waitIdle(conv);
      expect(seen.get('c-2')).toBe(true); // deliverQueuedRow 落账时刻：标记未被出队清掉
      expect(seen.get('c-3')).toBe(true);
      expect(fs.existsSync(inboxFile(UUID, 'c-2'))).toBe(false); // 收束清整批（驱动 + 合并）
      expect(fs.existsSync(inboxFile(UUID, 'c-3'))).toBe(false);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      expect(rows.filter((r) => r.requestId === 'c-2')).toHaveLength(1);
      expect(rows.filter((r) => r.requestId === 'c-3')).toHaveLength(1);
      expect(rows.some((r) => r.run === 'run-c-2' && r.role === 'agent')).toBe(true);
    } finally { release(); await dispose(fibers); }
  }, 20_000);
  // cr-667（A1）：中断 run 原地续跑——不再从 step 0 重做：前缀（含未提交调用
  // 合成「结果未知」）进模型 messages、同 runId 收束恰一次、resume 标注。
  it('recoverPendingInbox 续跑分支：中断 run 前缀重建 + 同 runId 收束 + context-injected(resume)', async () => {
    seedAgent('alpha');
    // 预置崩溃现场（gen1 等价物）：入站行 + 中断 run 步行（已提交步 + 未提交
    // pwsh 调用步）+ inbox 在途标记，无 settled
    {
      const { Context } = await import('@agentchat/cordis');
      const { makeLedgerRow } = await import('ac-ledger');
      const lctx = new Context();
      const lf = lctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'alpha' }));
      await lf;
      try {
        const ledger = lctx.ledger as unknown as {
          deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
          journalStep(uuid: string, run: string, step: unknown): Promise<void>;
          inboxStore(uuid: string, env: unknown): void;
        };
        await ledger.deliverRow('conv-f', ['alpha', 'user'], 'user', { role: 'agent', content: '原任务', agent_id: 'user', requestId: 'f1', uuid: 'conv-f' });
        await ledger.journalStep('conv-f', 'run-f1', { index: 0, text: '已完成的分析', toolCalls: [], toolResults: [] });
        await ledger.journalStep('conv-f', 'run-f1', { index: 1, text: '建目录', toolCalls: [{ id: 'c9', name: 'pwsh', arguments: '{}' }], toolResults: [] });
        ledger.inboxStore('conv-f', makeEnvelope({ uuid: 'conv-f', requestId: 'f1', sender: 'user', to: 'alpha', payload: { text: '原任务' } }));
      } finally {
        await lf.dispose();
      }
    }
    // 第二代：恢复面 → 续跑分支（provider 输入捕获）
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    const injections: Array<{ source?: string }> = [];
    ctx.on('session/context-injected', (_cid: string, _agent: string | undefined, meta: { source?: string } | undefined) => {
      if (meta !== undefined) injections.push({ source: meta.source });
    });
    try {
      await conv.recoverPendingInbox();
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(chatMessages).toHaveLength(1);
      const msgs = chatMessages[0]!;
      // 前缀重建：已提交步 + 未提交调用（合成「结果未知」）都进 messages
      expect(msgs.some((m) => m.role === 'assistant' && m.content === '已完成的分析')).toBe(true);
      expect(msgs.some((m) => m.role === 'assistant' && m.content === '建目录')).toBe(true);
      expect(msgs.some((m) => m.role === 'tool' && m.content.includes('未确认'))).toBe(true);
      // 当前消息恰一份（history 复读 + 前缀无双计）
      expect(msgs.filter((m) => m.role === 'user' && m.content === '原任务')).toHaveLength(1);
      // 同 runId 收束恰一次 + resume 标注
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-f')).rows;
      // 终稿 message 行恰一份 + run-end 收束标记恰一条（cr-974 v2：无物化段行）
      expect(rows.filter((r) => r.agent_id === 'alpha' && r.run === 'run-f1' && (r as unknown as Record<string, unknown>).type === 'message')).toHaveLength(1);
      expect(rows.filter((r) => (r as unknown as Record<string, unknown>).type === 'run-end' && r.run === 'run-f1')).toHaveLength(1);
      // cr-1804：续跑段步序续接——原段 0、1，续跑模型步 = 2（同 runId 内 stepId 不撞）
      const stepNums = [...new Set(rows.filter((r) => r.run === 'run-f1').map((r) => (r as unknown as Record<string, unknown>).step).filter((s): s is number => typeof s === 'number'))];
      expect(stepNums).toEqual([0, 1, 2]);
      expect(injections.some((i) => i.source === 'resume')).toBe(true);
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-f', 'inbox');
      expect(fs.existsSync(inboxDir) ? fs.readdirSync(inboxDir) : []).toEqual([]);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1643 甲②③ → 乙 C：上代遗留审批卡——等待方随壳蒸发（审批等待住在工具
  // 执行栈上）。带 checkpoint 的卡（乙开卡即带）是可恢复检查点：留作等人，答复
  // 到达由 replayAnsweredInteractions 步级判定唤起；无 checkpoint 的遗留卡（升级
  // 前 / 宿主直调）按甲语义关闭。其调用一律补落「未执行」结果行：续跑前缀不再是
  // 「结果未知」。ask_questions 不在此面。
  it('cr-1643 乙 C：壳死于审批等待点 → 不原地续跑、不重投（模型零噪音）、补「未执行」行、卡 pending 等人；无 checkpoint 遗留卡照旧关闭', async () => {
    seedAgent('alpha');
    const conv2Key = 'conv-orphan';
    // 预置崩溃现场：入站行 + 中断 run（已提交步 + 等审批的调用步，无结果行）+ inbox 在途标记
    {
      const { Context } = await import('@agentchat/cordis');
      const { makeLedgerRow } = await import('ac-ledger');
      const lctx = new Context();
      const lf = lctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'alpha' }));
      await lf;
      try {
        const ledger = lctx.ledger as unknown as {
          deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
          journalStep(uuid: string, run: string, step: unknown): Promise<void>;
          inboxStore(uuid: string, env: unknown): void;
        };
        await ledger.deliverRow(conv2Key, ['alpha', 'user'], 'user', { role: 'agent', content: '原任务', agent_id: 'user', requestId: 'o1', uuid: conv2Key });
        await ledger.journalStep(conv2Key, 'run-o1', { index: 0, text: '已完成的分析', toolCalls: [], toolResults: [] });
        await ledger.journalStep(conv2Key, 'run-o1', { index: 1, text: '建目录', toolCalls: [{ id: 'c-orph', name: 'pwsh', arguments: '{}' }], toolResults: [] });
        // 活体形态（01a250f7）：run_code 体内卡在子调用 write 的审批等待——宿主调用
        // 行在场、无结果行；子调用 write 无调用行
        await ledger.journalStep(conv2Key, 'run-o1', { index: 2, text: '', toolCalls: [{ id: 'c-host', name: 'run_code', arguments: '{}' }], toolResults: [] });
        ledger.inboxStore(conv2Key, makeEnvelope({ uuid: conv2Key, requestId: 'o1', sender: 'user', to: 'alpha', payload: { text: '原任务' } }));
      } finally {
        await lf.dispose();
      }
      // 孤儿卡：本 run 等审批的 pending 卡 + 另一（已收束 run 的）answered 卡；
      // 对照：ask_questions pending 不在此面
      const { JsonlDurableInteractionStore } = await import('ac-durable-interaction');
      const di = new JsonlDurableInteractionStore(path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'));
      // 带 checkpoint 的卡（乙形态）——对照：留存不关
      di.open({ id: 'dur-orph-cp', key: conv2Key, kind: 'approval', payload: { tool: 'pwsh', args: { cmd: 'cp' }, checkpoint: { run: 'run-o1', step: 1, toolCallId: 'c-cp' } }, correlationId: 'c-cp', owner: 'alpha' });
      di.open({ id: 'dur-orph-sub', key: conv2Key, kind: 'approval', payload: { tool: 'write', args: { file_path: 'x.txt' }, checkpoint: { run: 'run-o1', step: -1, toolCallId: 'c-host#1' } }, correlationId: 'c-host#1', owner: 'alpha' });
      di.open({ id: 'dur-orph-1', key: conv2Key, kind: 'approval', payload: { tool: 'pwsh', args: {} }, correlationId: 'c-orph', owner: 'alpha' });
      di.open({ id: 'dur-orph-2', key: conv2Key, kind: 'approval', payload: { tool: 'pwsh', args: {} }, correlationId: 'c-other-run', owner: 'alpha' });
      di.reply('dur-orph-2', { approved: true, scope: 'call' });
      di.open({ id: 'dur-ask-keep', key: conv2Key, kind: 'ask_questions', payload: { questions: [{ question: '继续？', options: ['是', '否'] }] }, owner: 'alpha' });
      di.dispose();
    }
    // 第二代：恢复面——本 run 死在审批点（带 checkpoint 的卡指向 run-o1）
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const n = await conv.recoverPendingInbox();
      await new Promise((r) => setTimeout(r, 150));
      // 核心（活体实测 13 步噪音的根治）：模型**没有被唤醒**——不原地续跑、不重投。
      // 原 run 的下一步只能是「等审批」，续跑等于把 run 重新吊在门上。
      expect(chatMessages).toHaveLength(0);
      expect(conv.isBusy()).toBe(false);
      expect(n).toBe(1); // 已收口（不是死信）
      const di2 = ctx.get('durableInteraction', false) as unknown as { get(id: string): { state: string; closedReason?: string } | undefined };
      // 带 checkpoint 的卡：pending 留存等人（批准后由 §3.4 唤起续跑）
      expect(di2.get('dur-orph-cp')).toMatchObject({ state: 'pending' });
      expect(di2.get('dur-ask-keep')).toMatchObject({ state: 'pending' });
      // 无 checkpoint 的遗留卡照旧关闭（甲语义）
      expect(di2.get('dur-orph-1')).toMatchObject({ state: 'closed', closedReason: 'aborted' });
      expect(di2.get('dur-orph-2')).toMatchObject({ state: 'closed', closedReason: 'discarded' });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', conv2Key)).rows.map((r) => r as unknown as Record<string, unknown>);
      // 本 run 的调用 c-orph 补「未执行」行（文案带「批准后自动续跑」——等人态）
      const orph = rows.filter((r) => r.type === 'step/tool-call-result' && r.toolCallId === 'c-orph');
      expect(orph).toHaveLength(1);
      expect(String((orph[0]!.result as { error?: string }).error)).toContain('批准后自动续跑');
      expect(rows.filter((r) => r.type === 'step/tool-call-result' && r.toolCallId === 'c-other-run')).toHaveLength(0);
      expect(rows.filter((r) => r.type === 'step/tool-call-result' && r.toolCallId === 'c-cp')).toHaveLength(0); // 调用行不在事实流
      // 宿主 run_code 调用补「未执行」行（子调用卡在审批等待 = 程序未产生副作用）；
      // 子调用 c-host#1 自身无调用行 → 不写（甲③边界：子调用未执行 ≠ 程序无副作用，
      // 此处结论由宿主行承担）
      const host = rows.filter((r) => r.type === 'step/tool-call-result' && r.toolCallId === 'c-host');
      expect(host).toHaveLength(1);
      expect(String((host[0]!.result as { error?: string }).error)).toContain('run_code 程序体在审批等待处挂起');
      expect(rows.filter((r) => r.type === 'step/tool-call-result' && r.toolCallId === 'c-host#1')).toHaveLength(0);
      // 续跑前缀里宿主调用是「未执行」而非「结果未知」
      const resume = (ctx.get('ledger', false) as unknown as { resumeStateFor(u: string, r: string): { messages: Array<{ role: string; content: string }> } | null }).resumeStateFor(conv2Key, 'run-o1');
      const hostMsg = resume!.messages.find((m) => m.role === 'tool' && m.content.includes('c-host') || (m.role === 'tool' && m.content.includes('挂起')));
      expect(hostMsg).toBeDefined();
      expect(hostMsg!.content).not.toContain('未确认');
      // 无 resume 标注、无 run-end（原 run 保持孤儿态——cr-974 不回写）
      expect(rows.some((r) => r.source === 'resume')).toBe(false);
      expect(rows.some((r) => r.type === 'run-end' && r.run === 'run-o1')).toBe(false);
      // 在途标记已清（消息已被原 run 消费到审批点）；再跑恢复面不再处理
      const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', conv2Key, 'inbox');
      expect(fs.existsSync(inboxDir) ? fs.readdirSync(inboxDir) : []).toEqual([]);
      expect(await conv.recoverPendingInbox()).toBe(0);
      // 幂等：带 checkpoint 的卡仍进补行清单（不关）；补行由 journalToolResult 窄闸保证不重写
      expect(conv.closeOrphanApprovals().map((o) => o.id)).toEqual(['dur-orph-cp', 'dur-orph-sub']);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  // 甲语义回归锁：死在审批点的判定只认「带 checkpoint 的卡指向本 run」——无 checkpoint
  // 的遗留卡（升级前记录 / 宿主直调）不触发，cr-667 原地续跑照旧。
  it('cr-1643 甲：无 checkpoint 遗留卡不改变 cr-667 原地续跑——前缀「未执行」而非「未确认」', async () => {
    seedAgent('alpha');
    const key = 'conv-orph-legacy';
    {
      const { Context } = await import('@agentchat/cordis');
      const { makeLedgerRow } = await import('ac-ledger');
      const lctx = new Context();
      const lf = lctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'alpha' }));
      await lf;
      try {
        const ledger = lctx.ledger as unknown as {
          deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
          journalStep(uuid: string, run: string, step: unknown): Promise<void>;
          inboxStore(uuid: string, env: unknown): void;
        };
        await ledger.deliverRow(key, ['alpha', 'user'], 'user', { role: 'agent', content: '原任务', agent_id: 'user', requestId: 'l1', uuid: key });
        await ledger.journalStep(key, 'run-l1', { index: 0, text: '', toolCalls: [{ id: 'c-legacy', name: 'pwsh', arguments: '{}' }], toolResults: [] });
        ledger.inboxStore(key, makeEnvelope({ uuid: key, requestId: 'l1', sender: 'user', to: 'alpha', payload: { text: '原任务' } }));
      } finally {
        await lf.dispose();
      }
      const { JsonlDurableInteractionStore } = await import('ac-durable-interaction');
      const di = new JsonlDurableInteractionStore(path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'));
      di.open({ id: 'dur-legacy-1', key, kind: 'approval', payload: { tool: 'pwsh', args: {} }, correlationId: 'c-legacy', owner: 'alpha' });
      di.dispose();
    }
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      await conv.recoverPendingInbox();
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(chatMessages).toHaveLength(1); // 原地续跑：模型被唤醒一次
      const tool = chatMessages[0]!.find((m) => m.role === 'tool')!;
      expect(tool.content).toContain('工具未执行');
      expect(tool.content).not.toContain('未确认');
      const di2 = ctx.get('durableInteraction', false) as unknown as { get(id: string): { state: string; closedReason?: string } | undefined };
      expect(di2.get('dur-legacy-1')).toMatchObject({ state: 'closed', closedReason: 'aborted' });
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1643 甲①：等审批处 stop 端到端——真门行 + 真工具链 + 真会话机。此前
  // interrupt() 只 abort.abort()，门的等待面不看 signal，loop 停在 mapLimit 的
  // Promise.all 上无人能收束（run 不收束、串行化门不释放、后续消息全排队、
  // 再点停止无效——直到有人答卡）。
  it('cr-1643 乙：等审批处 stop → run 立即 interrupted 收束、门释放、卡留存为检查点；批准 → 续跑 run 以回放步执行原调用', async () => {
    seedAgent('alpha', { model: 'mock-gated-1' });
    const a = await bootTree('alpha');
    // bootTree 缺省不装门行——本用例装真行（真 ac-tools + 真 durable-interaction 已在树）
    const gateFiber = a.ctx.plugin(gateRow as never, undefined as never);
    await gateFiber;
    a.fibers.push(gateFiber);
    try {
      let executed = 0;
      // 工具名取请求面内的 pwsh（bootTree 的 rowToolFace 静态样例列了它；真 shell-tools
      // 行不在树——此处注册同名桩：needPermission 让门走弹卡；面外名字会被 cr-5 请求面
      // 硬闸拦截、不经门）
      a.ctx.tools.register({ name: 'pwsh', needPermission: true, execute: () => { executed += 1; return { ok: true, output: 'ran' }; } });
      const llm = a.ctx.get('llm', false) as unknown as {
        register(name: string, factory: () => { stream(): AsyncGenerator<Record<string, unknown>> }, opts: { models: string[] }): void;
      };
      let streamN = 0;
      llm.register('mock-gated', () => ({
        stream: async function* () {
          if (streamN++ === 0) { // 首流：模型要调需审批的工具（此后各流直出终稿）
            yield { delta: '', toolCalls: [{ index: 0, id: 'g1', name: 'pwsh' }] };
            yield { delta: '', toolCalls: [{ index: 0, argumentsDelta: JSON.stringify({ cmd: 'dir' }) }] };
            yield { delta: '', stopReason: 'tool_calls' };
            return;
          }
          yield { delta: '[回复 完毕]', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-gated-1'] });
      const di = a.ctx.get('durableInteraction', false) as unknown as {
        listOpen(f: { kind: string }): Array<{ id: string }>;
        list(f: { kind: string }): Array<{ id: string; state: string; closedReason?: string }>;
      };
      const delivering = a.conv.receiveEnvelope(msg(UUID, 'g1', '列目录'), { fresh: true });
      for (let i = 0; i < 200 && di.listOpen({ kind: 'approval' }).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(di.listOpen({ kind: 'approval' })).toHaveLength(1);
      expect(a.conv.isBusy()).toBe(true); // run 悬在审批等待（有人在跑）
      expect(executed).toBe(0);
      // stop：此前无效（等待面不监听 signal）；甲：等待面与 signal 竞速 → 立即收束
      expect(a.conv.interrupt(UUID)).toBe(true);
      const settled = await Promise.race([delivering, new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))]);
      expect(settled).not.toBe('TIMEOUT');
      expect(a.conv.isBusy()).toBe(false); // 串行化门释放
      expect(executed).toBe(0); // 门在工具体之前：确定未执行
      // 乙 A′（I2）：stop 不关卡——卡片 pending 留存，payload 带 checkpoint
      expect(di.list({ kind: 'approval' })[0]!.state).toBe('pending');
      expect((di.list({ kind: 'approval' })[0] as unknown as { payload: { checkpoint: unknown } }).payload.checkpoint).toEqual({ run: 'run-g1', step: 0, toolCallId: 'g1' });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-g1', finish: 'interrupted' }));
      // 显式「未执行」结果行（veto 补发 after-execute，cr-1498）——读侧不再合成「结果未知」
      expect(rows).toContainEqual(expect.objectContaining({
        type: 'step/tool-call-result', run: 'run-g1', toolCallId: 'g1',
        result: expect.objectContaining({ ok: false, error: expect.stringContaining('工具未执行') }),
      }));
      // 批准到达 → 无等待方 → 步级齐备 → 一个续跑事件（origin=interaction）→ 新 run
      // 第 0 步 = 回放步：原调用按批准执行（参数逐字节等于开卡参数）→ 模型接着干
      const card = di.list({ kind: 'approval' })[0]!;
      const diSvc = a.ctx.get('durableInteraction', false) as unknown as { reply(id: string, answer: unknown): void };
      const before = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows.filter((r) => (r as unknown as Record<string, unknown>).type === 'run-end').length;
      diSvc.reply(card.id, { approved: true, scope: 'call' });
      for (let i = 0; i < 200 && !a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 300 && a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(executed).toBe(1); // 恰一次
      expect(di.list({ kind: 'approval' })[0]).toMatchObject({ state: 'closed', closedReason: 'consumed' });
      const rows2 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows.map((r) => r as unknown as Record<string, unknown>);
      expect(rows2.filter((r) => r.type === 'run-end').length).toBe(before + 1); // 续跑 run 已收束
      // 回放步落账：step 0 调用行 + 结果行（toolCallId 新 id，run = 续跑 run）
      const resumeRun = rows2.filter((r) => r.type === 'run-end').at(-1)!.run;
      expect(rows2.some((r) => r.type === 'step/tool-call' && r.run === resumeRun && r.step === 0 && String(r.toolCallId).startsWith('replay-'))).toBe(true);
      expect(rows2.some((r) => r.type === 'step/tool-call-result' && r.run === resumeRun && r.result !== undefined && (r.result as { ok: boolean }).ok === true)).toBe(true);
      // 事件行（origin=interaction）在场：模型在续跑 run 的首步看到通知
      expect(rows2.some((r) => r.source === 'event' && r.origin === 'interaction')).toBe(true);
      expect(a.conv.isBusy()).toBe(false);
    } finally {
      await dispose(a.fibers);
    }
  }, 30_000);

  /** 乙用例公共脚手架：真门行 + 两个需审批工具（pwsh / write）+ 首流发 N 个并行
   *  工具调用的 mock（此后各流直出终稿）。返回执行计数与审批服务面。 */
  async function bootGatedMulti(agentId: string, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>) {
    const a = await bootTree(agentId);
    const gateFiber = a.ctx.plugin(gateRow as never, undefined as never);
    await gateFiber;
    a.fibers.push(gateFiber);
    const executed: Record<string, Array<Record<string, unknown>>> = {};
    for (const name of new Set(calls.map((c) => c.name))) {
      executed[name] = [];
      a.ctx.tools.register({ name, needPermission: true, execute: (args: Record<string, unknown>) => { executed[name]!.push(args); return { ok: true, output: 'ran' }; } });
    }
    const llm = a.ctx.get('llm', false) as unknown as {
      register(name: string, factory: () => { stream(): AsyncGenerator<Record<string, unknown>> }, opts: { models: string[] }): void;
    };
    let streamN = 0;
    llm.register('mock-gated', () => ({
      stream: async function* () {
        if (streamN++ === 0) {
          for (const [i, c] of calls.entries()) {
            yield { delta: '', toolCalls: [{ index: i, id: c.id, name: c.name }] };
            yield { delta: '', toolCalls: [{ index: i, argumentsDelta: JSON.stringify(c.args) }] };
          }
          yield { delta: '', stopReason: 'tool_calls' };
          return;
        }
        yield { delta: '[回复 完毕]', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
      },
    }), { models: ['mock-gated-1'] });
    const di = a.ctx.get('durableInteraction', false) as unknown as {
      listOpen(f: { kind: string }): Array<{ id: string }>;
      list(f: { kind: string }): Array<{ id: string; state: string; closedReason?: string; payload: { checkpoint?: { run: string; step: number }; tool: string } }>,
      reply(id: string, answer: unknown): void;
    };
    return { ...a, executed, di };
  }

  // cr-1643 乙 D7（用户裁决 2026-12-07）：同一步多个调用各自等审批 → 至多一个
  // 续跑事件、批准的在一条 assistant 消息里整体回放。逐卡各唤起一个续跑 = 把一步
  // 的并行调用拆散成多步，LLM API 不支持（同一步 tool_use/tool_result 配对被拆坏）。
  it('cr-1643 乙 D7：同一步两个审批调用——只批一张不唤起；两张都批 → 恰一个续跑 run、回放步带两个调用（一条 assistant 消息）', async () => {
    seedAgent('alpha', { model: 'mock-gated-1' });
    const key = 'conv-step';
    const a = await bootGatedMulti('alpha', [
      { id: 'm1', name: 'pwsh', args: { cmd: 'dir' } },
      { id: 'm2', name: 'write', args: { path: 'a.txt' } },
    ]);
    try {
      const delivering = a.conv.receiveEnvelope(msg(key, 's1', '并行两件事'), { fresh: true });
      for (let i = 0; i < 200 && a.di.listOpen({ kind: 'approval' }).length < 2; i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.di.listOpen({ kind: 'approval' })).toHaveLength(2);
      expect(a.conv.isBusy()).toBe(true);
      expect(a.conv.interrupt(key)).toBe(true);
      await Promise.race([delivering, new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))]);
      expect(a.conv.isBusy()).toBe(false);
      const cards = a.di.list({ kind: 'approval' });
      expect(cards).toHaveLength(2);
      expect(cards.every((c) => c.state === 'pending')).toBe(true);
      expect(new Set(cards.map((c) => c.payload.checkpoint!.run + ':' + c.payload.checkpoint!.step)).size).toBe(1); // 同一步
      // 只批一张 → 不齐备 → 不唤起
      const first = cards.find((c) => c.payload.tool === 'pwsh')!;
      const before = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.filter((r) => (r as unknown as Record<string, unknown>).type === 'run-end').length;
      a.di.reply(first.id, { approved: true, scope: 'call' });
      await new Promise((r) => setTimeout(r, 150));
      expect(a.conv.isBusy()).toBe(false);
      expect(a.executed['pwsh']).toHaveLength(0);
      expect(readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.filter((r) => (r as unknown as Record<string, unknown>).type === 'run-end').length).toBe(before);
      expect(a.di.list({ kind: 'approval' }).find((c) => c.id === first.id)!.state).toBe('answered'); // 已批未兑现（等待齐备）
      // 两张都批 → 齐备 → 恰一个续跑 run；回放步带两个调用（一条 assistant 消息）
      const second = cards.find((c) => c.payload.tool === 'write')!;
      a.di.reply(second.id, { approved: true, scope: 'call' });
      // 续跑事件是 fire-and-forget 投递：先等 run 起步（busy），再等它收束
      for (let i = 0; i < 200 && !a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 300 && a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.executed['pwsh']).toEqual([{ cmd: 'dir' }]); // 参数逐字节等于开卡参数
      expect(a.executed['write']).toEqual([{ path: 'a.txt' }]);
      const after = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.map((r) => r as unknown as Record<string, unknown>);
      const resumeRuns = after.filter((r) => r.type === 'run-end' && r.origin === 'interaction');
      expect(resumeRuns).toHaveLength(1); // 恰一个续跑 run（D7 核心断言）
      const resumeRun = resumeRuns[0]!.run;
      expect(a.di.list({ kind: 'approval' }).every((c) => c.state === 'closed' && c.closedReason === 'consumed')).toBe(true);
      // 回放步：step 0 的两个调用行同 run 同 step（= 一条 assistant{tool_calls[2]}），各带结果行
      const replayCalls = after.filter((r) => r.type === 'step/tool-call' && r.run === resumeRun && r.step === 0);
      expect(replayCalls).toHaveLength(2);
      expect(new Set(replayCalls.map((r) => String(r.toolCallId))).size).toBe(2);
      const replayResults = after.filter((r) => r.type === 'step/tool-call-result' && r.run === resumeRun);
      expect(replayResults).toHaveLength(2);
      expect(replayResults.every((r) => (r.result as { ok: boolean }).ok === true)).toBe(true);
      // 模型步自 step 1 起（回放步不占模型步序）
      expect(after.some((r) => r.type === 'step/content' && r.run === resumeRun && r.step === 1)).toBe(true);
    } finally {
      await dispose(a.fibers);
    }
  }, 30_000);

  // cr-1643 乙 C（§3.6）：停机期间答复——壳死于等待期（卡片 pending 留盘），停机期间
  // 用户在他端答复；新壳 boot 的 replayAnsweredInteractions 按步级齐备唤起续跑，
  // 回放步兑现。两张卡（同一步）都批 → 一个事件。
  it('cr-1643 乙 C：壳死于等待期 + 停机期间两张都批 → boot 后恰一个续跑 run、回放步带两个调用', async () => {
    seedAgent('alpha', { model: 'mock-gated-1' });
    const key = 'conv-crash';
    // 第一代：真链路开两张卡后硬杀（dispose 不 settle）
    {
      const a = await bootGatedMulti('alpha', [
        { id: 'k1', name: 'pwsh', args: { cmd: 'dir' } },
        { id: 'k2', name: 'write', args: { path: 'b.txt' } },
      ]);
      void a.conv.receiveEnvelope(msg(key, 'k0', '硬杀场景'), { fresh: true }).catch(() => 'killed');
      for (let i = 0; i < 200 && a.di.listOpen({ kind: 'approval' }).length < 2; i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.di.listOpen({ kind: 'approval' })).toHaveLength(2);
      await dispose(a.fibers); // 壳死：等待方蒸发，卡 pending 留盘
      // 停机期间：用户答复两张（直接写盘——壳不在场）
      const { JsonlDurableInteractionStore } = await import('ac-durable-interaction');
      const di = new JsonlDurableInteractionStore(path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'));
      for (const r of di.list({ kind: 'approval', state: 'pending' })) di.reply(r.id, { approved: true, scope: 'call' });
      di.dispose();
    }
    // 第二代：boot 恢复面
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const b = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const gateFiber = b.ctx.plugin(gateRow as never, undefined as never);
      await gateFiber;
      b.fibers.push(gateFiber);
      let executed = 0;
      const seen: Record<string, unknown>[] = [];
      b.ctx.tools.register({ name: 'pwsh', needPermission: true, execute: (args: Record<string, unknown>) => { executed += 1; seen.push(args); return { ok: true }; } });
      b.ctx.tools.register({ name: 'write', needPermission: true, execute: (args: Record<string, unknown>) => { executed += 1; seen.push(args); return { ok: true }; } });
      await b.conv.recoverPendingInbox();
      for (let i = 0; i < 100 && b.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      const n = await b.conv.replayAnsweredInteractions();
      expect(n).toBe(1); // 一个事件（两张卡同一步）
      for (let i = 0; i < 200 && !b.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
      for (let i = 0; i < 300 && b.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(executed).toBe(2); // 两个批准各兑现一次
      expect(seen).toEqual([{ cmd: 'dir' }, { path: 'b.txt' }]);
      const di2 = b.ctx.get('durableInteraction', false) as unknown as { list(f: { kind: string }): Array<{ state: string; closedReason?: string }> };
      expect(di2.list({ kind: 'approval' }).every((c) => c.state === 'closed' && c.closedReason === 'consumed')).toBe(true);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.map((r) => r as unknown as Record<string, unknown>);
      expect(rows.filter((r) => r.type === 'run-end' && r.origin === 'interaction')).toHaveLength(1); // 恰一个续跑 run
      // 原 run 孤儿态：续跑前缀补了「未执行」行（甲③）而非「结果未知」
      expect(rows.some((r) => r.type === 'step/tool-call-result' && (r.result as { error?: string })?.error?.includes('工具未执行'))).toBe(true);
      // 幂等：再扫一次无卡可重放（全部 consumed）
      expect(await b.conv.replayAnsweredInteractions()).toBe(0);
    } finally {
      await dispose(b.fibers);
    }
  }, 30_000);

  // cr-1679（用户活体 2026-12-09）：**正常**弹卡 → 批准 → 会话完成后，过一段
  // 时间（期间有 restart_shell / restart_host）会话又被唤起——不是稳定出现。
  // 根因：正常路径由等待方直接放行，卡永远停在 answered（close('consumed') 只在
  // 回放步的兑现分支）；壳重启后 replayAnsweredApprovals 把它当「停机期间答复、
  // 无人兑现」重放续跑事件 → 工具二次执行。「不稳定」= 每张卡只在它之后的第一次
  // 壳重启触发一次（之后 consumed），不同会话的存量卡分散在不同重启里。
  // 锁：正常批准的卡即 consumed；换代 boot 后 replayAnsweredInteractions = 0、
  // 模型零唤醒、工具体不二次执行。
  it('cr-1679：正常弹卡批准 → 会话完成 → 壳重启：不重放续跑（卡即 consumed、模型零唤醒、工具不二次执行）', async () => {
    seedAgent('alpha', { model: 'mock-gated-1' });
    const key = 'conv-normal-approval';
    {
      const a = await bootGatedMulti('alpha', [{ id: 'n1', name: 'pwsh', args: { cmd: 'dir' } }]);
      const delivered = a.conv.receiveEnvelope(msg(key, 'n0', '列目录'), { fresh: true });
      for (let i = 0; i < 200 && a.di.listOpen({ kind: 'approval' }).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.di.listOpen({ kind: 'approval' })).toHaveLength(1);
      a.di.reply(a.di.listOpen({ kind: 'approval' })[0]!.id, { approved: true, scope: 'call' });
      await Promise.race([delivered, new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))]);
      for (let i = 0; i < 200 && a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.executed.pwsh).toHaveLength(1); // 正常路径：批准 → 等待方放行 → 执行恰一次
      expect(a.conv.isBusy()).toBe(false); // 会话完成
      // 卡即 consumed（修前停在 answered）
      expect(a.di.list({ kind: 'approval' })[0]).toMatchObject({ state: 'closed', closedReason: 'consumed' });
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.map((r) => r as unknown as Record<string, unknown>);
      expect(rows.filter((r) => r.type === 'run-end')).toHaveLength(1);
      expect(rows.find((r) => r.type === 'run-end')!.finish).toBe('completed');
      await dispose(a.fibers);
    }
    // 换代（restart_shell / restart_host 后 boot 恢复面）
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const b = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const gateFiber = b.ctx.plugin(gateRow as never, undefined as never);
      await gateFiber;
      b.fibers.push(gateFiber);
      let executed = 0;
      b.ctx.tools.register({ name: 'pwsh', needPermission: true, execute: () => { executed += 1; return { ok: true }; } });
      await b.conv.recoverPendingInbox();
      expect(await b.conv.replayAnsweredInteractions()).toBe(0); // ★ 修前：1（误重放）
      await new Promise((r) => setTimeout(r, 300));
      expect(chatMessages).toHaveLength(0); // 模型零唤醒
      expect(executed).toBe(0); // 工具不二次执行
      expect(b.conv.isBusy()).toBe(false);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.map((r) => r as unknown as Record<string, unknown>);
      expect(rows.filter((r) => r.type === 'run-end')).toHaveLength(1); // 无新 run
      expect(rows.some((r) => r.source === 'event' && r.origin === 'interaction')).toBe(false); // 无续跑事件行
    } finally {
      await dispose(b.fibers);
    }
  }, 30_000);

  // cr-1643 乙 D（§3.7）：等审批处 restart_shell——审批停点没有自然收束（等人不归
  // run），此前 restart 永不兑现。改中断语义：卡片留存为检查点，批准后新壳续跑。

  it('cr-1643 乙 D：等审批处 requestRestart → 停点 run 被中断（run interrupted、卡 pending 留存）、restart-ready 兑现', async () => {
    seedAgent('alpha', { model: 'mock-gated-1' });
    const key = 'conv-restart';
    const a = await bootGatedMulti('alpha', [{ id: 'r1', name: 'pwsh', args: { cmd: 'dir' } }]);
    try {
      const restartReady = new Promise<void>((resolve) => a.ctx.on('conversation/restart-ready', () => resolve()));
      void a.conv.receiveEnvelope(msg(key, 'q1', '重启场景'), { fresh: true }).catch(() => 'restarted');
      for (let i = 0; i < 200 && a.di.listOpen({ kind: 'approval' }).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.conv.isBusy()).toBe(true);
      expect(a.conv.requestRestart(key)).toBe(true); // 有在途 run：restart-ready 在收束后到达
      await Promise.race([restartReady, new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))]);
      for (let i = 0; i < 100 && a.conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(a.conv.isBusy()).toBe(false);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', key)).rows.map((r) => r as unknown as Record<string, unknown>);
      expect(rows).toContainEqual(expect.objectContaining({ type: 'run-end', run: 'run-q1', finish: 'interrupted' }));
      expect(a.di.list({ kind: 'approval' })[0]!.state).toBe('pending'); // 检查点留存（新壳批准后续跑）
    } finally {
      await dispose(a.fibers);
    }
  }, 30_000);

  // cr-636：answered ask_questions 交互跨壳重放——作答时发起 run 已死且壳已
  // 代（dur-mvjk1ook 形态：答案落盘正确、无人消费），新壳 boot 恢复面重投。
  it('replayAnsweredInteractions：跨代重放——run 真跑 + close consumed + 幂等', async () => {
    seedAgent('alpha');
    // 第一代：真行树开一个 ask_questions 交互并作答（模拟 run 死后作答——
    // 不走 execute，直接 open+reply 落盘）
    {
      const { fibers } = await bootTree('alpha');
      try {
        const di = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        di.open({
          id: 'dur-test-1', key: 'conv-a', kind: 'ask_questions',
          payload: { questions: [{ question: '选哪条路径？', options: ['A', 'B'] }] },
          owner: 'alpha',
        });
        di.reply('dur-test-1', { answers: ['A'] });
        di.dispose();
      } finally {
        await dispose(fibers);
      }
    }
    // 第二代（新服务实例 = 跨壳换代）：恢复面重放 → 开新 run（mock 回声消费答案）
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      const n = await conv2.replayAnsweredInteractions();
      expect(n).toBe(1);
      for (let i = 0; i < 100 && conv2.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv2.isBusy()).toBe(false);
      // run 真跑：答案通知行入账 + mock 终稿行跟随（late-reply 重放闭环）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-a'));
      const noticeRow = rows.find((r) => r.content.includes('dur-test-1'));
      expect(noticeRow).toBeDefined();
      expect(rows.some((r) => r.agent_id === 'alpha' && r.run === 'run-late-reply-dur-test-1')).toBe(true);
      // close consumed：终态收缩，重跑恢复面 = 0（幂等）
      const di2 = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
        path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
      );
      expect(di2.get('dur-test-1')?.state).toBe('closed');
      di2.dispose();
      expect(await conv2.replayAnsweredInteractions()).toBe(0);
    } finally {
      await dispose(f2);
    }
  }, 20_000);

  // cr-747 回归：steer/挂起注入路径消费的答案行是 source='inject' 形态——
  // replayView 恒过滤 inject 行，旧比对（historyFor 投影）恒失配 → 每次
  // 重启重放已消费答案（二次唤醒事故现场 dur-mvrrebv9）。新比对扫原始
  // 账本行，inject 答案行 + 其后终稿行 = 已消费，不重放。
  it('replayAnsweredInteractions：inject 形态消费（答案行+终稿行）不重放', async () => {
    seedAgent('alpha');
    {
      const { ctx, fibers } = await bootTree('alpha');
      try {
        const di = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        di.open({
          id: 'dur-inj-1', key: 'conv-inj', kind: 'ask_questions',
          payload: { questions: [{ question: '继续吗？', options: ['是', '否'] }] },
          owner: 'alpha',
        });
        di.reply('dur-inj-1', { answers: ['是'] });
        di.dispose();
        const { answerNotice } = await import('ac-ask-questions');
        const store2 = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        const rec = store2.get('dur-inj-1')!;
        store2.dispose();
        const ledger = ctx.get('ledger', false) as unknown as { deliverRow(uuid: string, p: string[], kind: string, row: Record<string, unknown>): Promise<boolean> };
        // 事故现场形态：notice 落 inject 行（steer 注入路径）+ 其后终稿行
        await ledger.deliverRow('conv-inj', ['alpha', 'user'], 'user', { role: 'agent', content: answerNotice(rec), agent_id: 'alpha', requestId: 'seed-1', uuid: 'conv-inj', source: 'inject' });
        await ledger.deliverRow('conv-inj', ['alpha', 'user'], 'user', { role: 'agent', content: '[终稿] 已按回答处理', agent_id: 'alpha', requestId: 'seed-2', uuid: 'conv-inj' });
      } finally {
        await dispose(fibers);
      }
    }
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      expect(await conv2.replayAnsweredInteractions()).toBe(0);
      expect(conv2.isBusy()).toBe(false);
    } finally {
      await dispose(f2);
    }
  }, 20_000);

  // cr-636 幂等兜底：close 未达（竞态/失败）但转录已消费（答案行 + 终稿行）
  // ——转录比对拦截，不重放（重复 run 防线）。
  it('replayAnsweredInteractions：已消费形态（答案行+终稿行）不重放', async () => {
    seedAgent('alpha');
    {
      const { ctx, fibers } = await bootTree('alpha');
      try {
        const di = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        di.open({
          id: 'dur-test-2', key: 'conv-b', kind: 'ask_questions',
          payload: { questions: [{ question: '继续吗？', options: ['是', '否'] }] },
          owner: 'alpha',
        });
        di.reply('dur-test-2', { answers: ['是'] });
        di.dispose();
        // 模拟已消费转录：answerNotice 行 + 终稿行（late-reply deliver 的
        // replayView 形态——sender=self 投 assistant）
        const { answerNotice } = await import('ac-ask-questions');
        const store2 = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        const rec = store2.get('dur-test-2')!;
        store2.dispose();
        const ledger = ctx.get('ledger', false) as unknown as { deliverRow(uuid: string, p: string[], kind: string, row: Record<string, unknown>): Promise<boolean> };
        await ledger.deliverRow('conv-b', ['alpha', 'user'], 'user', { role: 'agent', content: answerNotice(rec), agent_id: 'alpha', requestId: 'seed-1', uuid: 'conv-b' });
        await ledger.deliverRow('conv-b', ['alpha', 'user'], 'user', { role: 'agent', content: '[终稿] 已处理', agent_id: 'alpha', requestId: 'seed-2', uuid: 'conv-b' });
      } finally {
        await dispose(fibers);
      }
    }
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      expect(await conv2.replayAnsweredInteractions()).toBe(0);
      expect(conv2.isBusy()).toBe(false);
    } finally {
      await dispose(f2);
    }
  }, 20_000);

  // cr-638：自激回环根因回归——late-reply 重放以 owner 作 sender（保账本
  // 投影），终稿回信必须指 user。缺 replyTo 时 postReply 投回自身端点，
  // 落账又是入站 message → 再拉一轮 run（实锤：活体账本同 requestId 的
  // 终稿行两行、后一行无 run 字段 = 自投回来那条）。
  it('replyTargetOf：sender 与回信目标分离，回自体 = null（回环防线）', () => {
    const base = { uuid: 'c', requestId: 'r', kind: 'message' as const, to: 'alpha', payload: {} };
    expect(replyTargetOf({ ...base, sender: 'user' }, 'alpha')).toBe('user');
    // 跨壳 agent 回信：信源即目标
    expect(replyTargetOf({ ...base, sender: 'beta' }, 'alpha')).toBe('beta');
    // 自身 = 自激回环 → null
    expect(replyTargetOf({ ...base, sender: 'alpha' }, 'alpha')).toBeNull();
    // replyTo 覆盖优先（late-reply 重放形态）
    expect(replyTargetOf({ ...base, sender: 'alpha', replyTo: 'user' }, 'alpha')).toBe('user');
  });

  // broadcast 抑制（cr-712 群扇出；cr-1547 复议维持——群终稿 ≠ 投递事实，不进群
  // IM 账本）：通用回信判据
  it('replyTargetOf：broadcast 标记 → 恒 null（回信不投发送方——终稿不进群 IM 账本）', () => {
    const base = { uuid: 'c', requestId: 'r', kind: 'message' as const, to: 'alpha', payload: {} };
    expect(replyTargetOf({ ...base, sender: 'user', payload: { broadcast: true } }, 'alpha')).toBeNull();
    // broadcast 优先于 replyTo（显式回程也不投——抑制是硬判据）
    expect(replyTargetOf({ ...base, sender: 'user', replyTo: 'beta', payload: { broadcast: true } }, 'alpha')).toBeNull();
    // 非 true 不抑制（严格 === true，truthy 值不误伤）
    expect(replyTargetOf({ ...base, sender: 'beta', payload: { broadcast: 'yes' } }, 'alpha')).toBe('beta');
  });

  // cr-1518 的「机制端点特判」随 cr-1520 批 E 退役：事件信封没有 sender / replyTo
  //（恒 null，见 B 组用例），host 不再发信（receipt 删除），sender:'host' / 'event' 由
  // PostOffice 入口闸在投递面拒斥——收信面不再需要一张豁免名单。
  it('replyTargetOf：事件信封恒 null；话语信封 replyTo 覆盖优先照旧', () => {
    const base = { uuid: 'c', requestId: 'r', kind: 'message' as const, to: 'alpha', payload: {} };
    expect(replyTargetOf(makeEventEnvelope({ uuid: 'c', requestId: 'r', to: 'alpha', origin: 'timer', text: '' }), 'alpha')).toBeNull();
    expect(replyTargetOf({ ...base, sender: 'beta', replyTo: 'admin' }, 'alpha')).toBe('admin');
  });

  it('replayAnsweredInteractions：重放信封携 replyTo=user（终稿不回自体）', async () => {
    seedAgent('alpha');
    {
      const { fibers } = await bootTree('alpha');
      try {
        const di = new (await import('ac-durable-interaction')).JsonlDurableInteractionStore(
          path.join(ROOT, 'agents', 'alpha', 'interactions.jsonl'),
        );
        di.open({
          id: 'dur-test-3', key: 'conv-c', kind: 'ask_questions',
          payload: { questions: [{ question: '选哪条？', options: ['A', 'B'] }] },
          owner: 'alpha',
        });
        di.reply('dur-test-3', { answers: ['B'] });
        di.dispose();
      } finally {
        await dispose(fibers);
      }
    }
    const { fibers: f2, conv: conv2 } = await bootTree('alpha');
    try {
      // deliver 是本服务公开方言叶（真 run 面另测）——此处只验信封构造
      const spy = vi.spyOn(conv2 as unknown as { deliver: (...a: unknown[]) => Promise<unknown> }, 'deliver')
        .mockResolvedValue({ kind: 'run', result: { steps: [], text: '', finish: 'completed', usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 } } });
      expect(await conv2.replayAnsweredInteractions()).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
      const opts = spy.mock.calls[0]![2] as { sender: string; replyTo?: string; requestId: string };
      expect(opts.sender).toBe('alpha'); // 账本投影口径不变（owner）
      expect(opts.replyTo).toBe('user'); // 回信目标 = user（回环根因）
      expect(opts.requestId).toBe('late-reply-dur-test-3');
    } finally {
      await dispose(f2);
    }
  }, 20_000);
});

});

// ============================================================
// cr-712：跨壳投递接通（send_agent 断点 #3）+ 完成回执泛化（cr-711
// 语义推广到跨壳 Agent 委托）+ 群广播不回投（方案 A）+ 失败文案。
// ============================================================
describe('cr-712 跨壳投递与完成回执', () => {
  it('deliver 目标非本壳 agent：信封经邮局外发 + 本侧只落出站行（不自己消费自己）', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const address = socketPathFor(path.resolve(ROOT), 'po-c712a');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages, address);
    try {
      const out = await conv.deliver('beta', '委托任务', {
        sender: 'alpha',
        conversationId: 'alpha~beta',
        replyConversation: 'user~alpha',
      });
      // 受理即返（跨壳异步——run 在对端壳）
      expect(out).toMatchObject({ kind: 'sent' });
      // 邮局外发信封：to=目标 / 对桶键 / 发起会话键随 payload
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({
        to: 'beta', sender: 'alpha', uuid: 'alpha~beta', kind: 'message',
        payload: { text: '委托任务', replyConversation: 'user~alpha' },
      });
      // 本壳只落自己的出站行（对桶 sender 侧投影）——不起 run（修复前
      // 喂本壳 receiveEnvelope：发送方自己跑一轮、对端永远收不到）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~beta'));
      expect(rows.filter((r) => r.role !== undefined && r.source !== 'segment' && r.source !== 'inject').map((r) => r.content)).toEqual(['委托任务']);
      expect(rows.some((r) => r.run !== undefined)).toBe(false);
      expect(chatMessages).toEqual([]);
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  it('无邮局形态（CLI 直连）跨壳投递 fail-loud', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await expect(conv.deliver('beta', 'x', { sender: 'alpha' })).rejects.toThrow('邮局未装配');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1485 投递统一契约：一切投递方向恒持「发送方域出站行 + 接收方域
  // 入站行」——无方向特判。agent→user 出站行恒落（跨会话发起修 LLM 回放
  // 失明〔cr-1484 根因〕；同桶中途通报 = 轨迹 tool 对 + 出站行双份冗余，
  // 无害——cr-1344 前既有形态回归）。user→agent 由 UserStub.send 同款
  // 承载（e2e-user 断言）。
  it('deliver 目标 user：信封外发 + sender 域恒落出站行（统一契约）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c1485a');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, [], address);
    try {
      // 跨会话发起（自会话 run 向 user 通报——cr-1484 根因场景）
      const out = await conv.deliver('user', '定时作业简报', {
        sender: 'alpha',
        conversationId: 'alpha~user',
      });
      expect(out).toMatchObject({ kind: 'sent' });
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ to: 'user', sender: 'alpha', uuid: 'alpha~user', kind: 'message', payload: { text: '定时作业简报' } });
      // sender 域出站行在场（agent_id=sender、delivered:true、无 run 键）
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~user')).rows.filter((r) => r.role !== undefined);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ role: 'agent', agent_id: 'alpha', content: '定时作业简报', delivered: true });
      expect(rows[0].run).toBeUndefined();
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  it('deliver 目标 user 机制信：出站行照落但不打 delivered 标（IM 封闭集合）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c1485b');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, [], address);
    try {
      const out = await conv.deliver('user', '回执转投通知', {
        sender: 'alpha',
        conversationId: 'alpha~user',
        notice: true,
      });
      expect(out).toMatchObject({ kind: 'sent' });
      // 出站行照落（统一契约——durable 早于投递的兜底面），但无 delivered 标
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~user')).rows.filter((r) => r.role !== undefined);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ role: 'agent', agent_id: 'alpha', content: '回执转投通知' });
      expect(rows[0].delivered).toBeUndefined();
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  it('跨壳 Agent 完成回执（completion 标记）：对桶只落账 + 结果转投发起会话', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    const PAIR = 'alpha~beta';
    const INIT = 'user~alpha';
    try {
      const done = makeEnvelope({
        uuid: PAIR, requestId: 'reply-x1', sender: 'beta', to: 'alpha', 
        payload: { text: '跨壳终稿正文', replyConversation: INIT, completion: true },
      });
      expect(await conv.receiveEnvelope(done, { fresh: true })).toBe('ledger-only');
      // 对桶：终稿一行在账、无 run
      const pairRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', PAIR)).rows;
      expect(pairRows.filter((r) => r.role === 'agent' && r.agent_id === 'beta')).toHaveLength(1);
      expect(pairRows.some((r) => r.run !== undefined)).toBe(false);
      // 发起会话：'[Agent beta 回复]' 通知注入 + alpha 面向用户的一轮 run
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      expect(initRows.find((r) => r.agent_id === 'beta')?.content).toContain('[Agent beta 回复]');
      expect(initRows.find((r) => r.agent_id === 'beta')?.content).toContain('跨壳终稿正文');
      // 防自激引导（cr-1317）：对等 Agent 回执含引导行、置标签与正文之间
      expect(initRows.find((r) => r.agent_id === 'beta')?.content).toContain('[引导 防自激]');
      expect(initRows.find((r) => r.agent_id === 'beta')?.content.indexOf('[引导 防自激]'))
        .toBeGreaterThan(initRows.find((r) => r.agent_id === 'beta')?.content.indexOf('[Agent beta 回复]') ?? -1);
      expect(initRows.some((r) => r.agent_id === 'alpha' && typeof r.run === 'string')).toBe(true);
      expect(chatMessages).toHaveLength(1);
      // 重放幂等：不再二次唤醒
      expect(await conv.receiveEnvelope(done, { fresh: true }, { recovered: true })).toBe('ledger-only');
      expect(chatMessages).toHaveLength(1);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('任务信封（replyConversation 无 completion 标记）不是回执——照常起 run', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const task = makeEnvelope({
        uuid: 'alpha~beta', requestId: 'task-x1', sender: 'beta', to: 'alpha', 
        payload: { text: '反向委托任务', replyConversation: 'user~beta' },
      });
      expect(await conv.receiveEnvelope(task, { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(1);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('群广播扇出（broadcast 标记）：成员 run 收束不回投发送方（无串键/回声）、终稿不进群 IM 账本（cr-1547 复议维持）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c712b');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    try {
      const groupMsg = makeEnvelope({
        uuid: 'g1~alpha', requestId: 'g-msg1', sender: 'gamma', to: 'alpha', 
        payload: { text: '群消息', broadcast: true },
      });
      expect(await conv.receiveEnvelope(groupMsg, { fresh: true })).toBe('settled');
      // 终稿只落自己成员流；邮局零回信（修复前 postReply 回投 gamma = 发送方
      // 账本多出 g1~alpha 成员流目录 + 群内互答链）。cr-1547 复议：终稿亦不投
      // user 端点——群 IM 账本只收成员发言（N 成员终稿 = N 倍噪声 + 风暴风险）
      expect(frames).toEqual([]);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'g1~alpha'));
      // cr-1558 / cr-1894：未调 send_group 的直答 run 收束后自注便签（context 行，过滤）并
      // 立即唤醒纠正轮——第三条发言行 = 纠正轮对便签的回声终稿（归下方 cr-1894 用例锁）
      const speech = rows.filter((r) => r.role === 'agent' && r.source !== 'segment' && r.source !== 'inject').map((r) => r.content);
      expect(speech.slice(0, 2)).toEqual(['群消息', '[回复 群消息]']);
      expect(speech).toHaveLength(3);
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  // cr-1558 → cr-1894：群成员流未发言自注——broadcast 入站的 run 说了话没调 send_group →
  // 收束后向自己成员流投事件信。cr-1894：投递方式 silent → queue——收束点入队、链跑
  // 立即消费成纠正轮（模型当场决定发送或静默；此前 silent 只贴便签、要等下一封信才被
  // 读到，隔几小时补发）；纠正轮自身再失败 → 便签只落账（silent）不再唤醒：一条链至多
  // 唤醒一次。「调过 send_group」分支由 runCalledSendGroup 纯函数用例覆盖（mock 恒回声）。
  it('cr-1894 群广播直答未发言：收束自注便签排队即唤醒纠正轮（delivery:queue）+ 纠正轮再失败只落账不再唤醒 + 下轮模型输入可见', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const groupMsg = (id: string, text: string) => makeEnvelope({
        uuid: 'g1~alpha', requestId: id, sender: 'user', to: 'alpha', payload: { text, broadcast: true },
      });
      // ① 直答（mock 回声，不调工具）→ 收束自注 → 便签排队 → 链跑立即消费：一次入站 = 两个 run
      expect(await conv.receiveEnvelope(groupMsg('gq-1', '群消息一'), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(2);
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'g1~alpha');
      const rows1 = readLedger(dir).rows;
      const note = rows1.find((r) => r.requestId === 'group-unsent-run-gq-1');
      // 便签行 = 纠正轮轮首事件行（queue 语义：消费点落账、分隔行 / 轮边界），origin mechanism
      expect(note).toMatchObject({ role: 'context', source: 'event', agent_id: 'alpha', delivery: 'queue', origin: 'mechanism' });
      expect(String(note?.content)).toContain('没有发送到群聊');
      // 纠正轮模型输入：便签在 user 位、system-reminder 包裹（恰好一份）
      const second = chatMessages[1]!;
      const seen = second.filter((m) => m.role === 'user' && m.content.includes('没有发送到群聊'));
      expect(seen).toHaveLength(1);
      expect(seen[0]!.content).toContain('<system-reminder>');
      // 便签消费即清 inbox durable（不在 inbox 滞留）
      expect(ctx.ledger.inboxRead('g1~alpha', 'group-unsent-run-gq-1')).toBeNull();
      // ② 纠正轮（mock 仍直答）再失败 → 第二张便签只落账（silent：无 run 键、不进 inbox）：不开第三个 run
      expect(chatMessages).toHaveLength(2);
      const note2 = readLedger(dir).rows.find((r) => r.requestId === 'group-unsent-run-group-unsent-run-gq-1');
      expect(note2).toMatchObject({ role: 'context', source: 'event', delivery: 'silent' });
      expect(note2?.run).toBeUndefined();
      expect(ctx.ledger.inboxRead('g1~alpha', 'group-unsent-run-group-unsent-run-gq-1')).toBeNull();
      // ③ 下一条群消息照常起 run（新链）：输入复读两张便签；它自己也直答 → 第三张 queue 便签 + 纠正轮
      expect(await conv.receiveEnvelope(groupMsg('gq-2', '群消息二'), { fresh: true })).toBe('settled');
      expect(chatMessages).toHaveLength(4);
      expect(chatMessages[2]!.filter((m) => m.role === 'user' && m.content.includes('没有发送到群聊'))).toHaveLength(2);
      const notes = readLedger(dir).rows.filter((r) => String(r.requestId ?? '').startsWith('group-unsent-'));
      expect(notes.map((r) => r.delivery)).toEqual(['queue', 'silent', 'queue', 'silent']);
      // 终稿行照常（广播入站零回信）
      expect(rows1.filter((r) => r.requestId === 'reply-gq-1')).toHaveLength(1);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('runCalledSendGroup（cr-1558 判据纯函数）：顶层 send_group / run_code 子调用 trace 含 send_group → true；其余 false', () => {
    const step = (calls: string[], results: unknown[]) => ({ toolCalls: calls.map((name) => ({ id: 'c', name, arguments: '{}' })), toolResults: results as Array<{ output?: unknown }> });
    expect(runCalledSendGroup([step(['send_group'], [{ ok: true }])])).toBe(true);
    expect(runCalledSendGroup([step(['run_code'], [{ ok: true, output: { summary: { trace: [{ name: 'pwsh' }, { name: 'send_group' }] } } }])])).toBe(true);
    expect(runCalledSendGroup([step(['run_code'], [{ ok: true, output: { summary: { trace: [{ name: 'read' }] } } }])])).toBe(false);
    expect(runCalledSendGroup([step([], [])])).toBe(false);
    expect(runCalledSendGroup([])).toBe(false);
  });

  it('error 收束 + 跨壳 Agent 收信人：回信带失败文案（发起方不再空等）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c712c');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, new Error('连接超时'), undefined, undefined, address);
    try {
      const task = makeEnvelope({
        uuid: 'alpha~beta', requestId: 'fail-x1', sender: 'beta', to: 'alpha', 
        payload: { text: '会失败的任务' },
      });
      expect(await conv.receiveEnvelope(task, { fresh: true })).toBe('settled');
      // 回信 beta：空终稿被失败文案取代（修复前空文本跳过 = 对端永不知情）
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ to: 'beta', sender: 'alpha' });
      expect((frames[0]!.payload as { text?: string }).text).toContain('[执行失败：连接超时]');
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  // cr-1046 → cr-1370（B6）：当年为绕 registry 参与者冲突把投 user 的键改成
  // `alpha~user` 对桶；该病灶已由 cr-1213 键形权威制根除（登记表按键形反演
  // 名册 + union 语义），绕行退役——终稿回 user 落**原会话键**，同一会话的
  // user 域行不再被劈成两个桶。
  it('cr-1370（B6）终稿通知投 user：uuid 恒用原会话键（cr-1046 绕行退役）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c1046');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    try {
      const task = makeEnvelope({
        uuid: 'alpha~beta', requestId: 'reply-u1', sender: 'beta', to: 'alpha', 
        replyTo: 'user',
        payload: { text: '跨壳任务（终稿回 user）' },
      });
      expect(await conv.receiveEnvelope(task, { fresh: true })).toBe('settled');
      // 回信投 user：uuid = 原会话键 alpha~beta（不再改写成 alpha~user 对桶）——
      // 且不撞 registry 参与者校验（cr-1213 键形权威制 + union 语义）
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ to: 'user', sender: 'alpha', uuid: 'alpha~beta' });
      expect(frames[0]!.requestId).toBe('reply-reply-u1');
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  // cr-1370（B6）正例：uuid 会话（singles）的终稿回 user 落**同一 uuid 桶**——
  // 不劈成 `<agent>~user` 对桶（dev 数据根 10 桶分裂的根因）。
  it('cr-1370（B6）uuid 会话终稿回 user：落同一 uuid 桶（不劈对桶）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-b6');
    const frames: Envelope[] = [];
    const server = await listenIpc(address, (frame) => {
      frames.push(frame as Envelope);
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    const SID = '0198b2c1-7a2e-7d1e-9f0a-d60000000001';
    try {
      const task = makeEnvelope({
        uuid: SID, requestId: 'b6-u1', sender: 'user', to: 'alpha', 
        payload: { text: 'singles 会话里的问题' },
      });
      expect(await conv.receiveEnvelope(task, { fresh: true })).toBe('settled');
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ to: 'user', sender: 'alpha', uuid: SID });
      expect(frames[0]!.uuid).not.toBe('alpha~user'); // 关键：不劈对桶
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);
});

/** 子任务会话 uuid 夹具（cr-1365 B1：发起方铸造、随信封携带——子壳按它定会话目录；
 * 此前 pairKey 父~子 形退役） */
const KIDDO_UUID = '0198b2c1-7a2e-7d1e-9f0a-c0ffee000001';

describe('cr-863 盘面会合第 3 步：interactionOpened 信封父侧拦截（cr-1366 词汇统一；子壳回执换轨面随 cr-1396 E2 退役）', () => {
  it('父侧 interactionOpened 拦截：子域面转 notifyChildAsk（单源），非本壳子登记代答桥', async () => {
    seedAgent('alpha');
    const seen: Array<{ childId: string; interactionId: string }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      // 假 subagent 行：只提供 ownsChild/notifyChildAsk 面（测试替身）
      const fakeSub = ctx.plugin({
        name: 'fake-subagents',
        apply(c: Context) {
          class Fake extends Service {
            static inject = [];
            constructor(cc: Context) { super(cc, 'subagents'); }
            ownsChild(id: string): boolean { return id === 'kid-1'; }
            notifyChildAsk(childId: string, interactionId: string): void { seen.push({ childId, interactionId }); }
          }
          c.plugin(Fake as never, undefined as never);
        },
      });
      await fakeSub;
      try {
        // ① 本壳子：转交单源面（ledger-only，不进会话机）
        expect(await conv.receiveEnvelope(makeEnvelope({
          uuid: 'alpha~kid-1', requestId: 'iopen-i1', sender: 'kid-1', to: 'alpha', kind: 'message', 
          payload: { interactionOpened: { record: { id: 'i-001' } }, text: 'x' },
        }), { fresh: true })).toBe('ledger-only');
        expect(seen).toEqual([{ childId: 'kid-1', interactionId: 'i-001' }]);
        // ② 非本壳子（peer 面）：登记代答桥，作为普通消息继续走会话机
        await conv.receiveEnvelope(makeEnvelope({
          uuid: 'alpha~stranger', requestId: 'iopen-i2', sender: 'stranger', to: 'alpha', kind: 'message', 
          payload: { interactionOpened: { record: { id: 'i-002' } }, text: '对方提问' },
        }), { fresh: true });
        expect(seen).toHaveLength(1); // 未进子域单源面
      } finally {
        if (fakeSub.uid !== null) await fakeSub.dispose();
      }
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

describe('父侧代答（cr-736）：interactionReply 标记信封 → durableInteraction.reply', () => {
  it('标记信封不进会话机（ledger-only）——直接落 interaction store', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const rec = (ctx.get('durableInteraction', false) as unknown as { open(i: Record<string, unknown>): { id: string } }).open({
        key: 'u-conv-1', kind: 'ask_questions', payload: { questions: [{ question: '怎么走？', options: ['A', 'B'] }] },
      });
      const outcome = await conv.receiveEnvelope(makeEnvelope({
        uuid: 'u-conv-1', requestId: 'sub-answer-1', sender: 'papa', to: 'alpha', kind: 'message', 
        payload: { interactionReply: { id: rec.id, answer: { answers: ['A'] } } },
      }), { fresh: true });
      expect(outcome).toBe('ledger-only');
      expect((ctx.get('durableInteraction', false) as { get(id: string): { state: string } }).get(rec.id)?.state).toBe('answered');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

describe('cr-1368 B4.2 per-session system 覆写（D1/cr-1363）', () => {
  it('会话 session.json 有 system → assemblePreview 的 system 段 = 覆写值（替换 config.system 作 CALLER 前缀）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    const SID = '0198b2c1-7a2e-7d1e-9f0a-c4e0000000a1';
    try {
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ origin: 'agent:papa', system: '你是本次任务的执行者' }), 'utf-8');
      const assembled = await conv.previewSystemPrompt(SID);
      expect(assembled).toContain('你是本次任务的执行者');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('无 system 覆写的会话不回落到覆写路径（preview 不抛，run 照常收束）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    const SID = '0198b2c1-7a2e-7d1e-9f0a-c4e0000000a2';
    try {
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ origin: 'agent:papa' }), 'utf-8'); // 无 system
      const assembled = await conv.previewSystemPrompt(SID);
      expect(assembled).not.toContain('你是本次任务的执行者');
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'b4-sys-2', sender: 'papa', to: 'alpha', kind: 'message', 
        payload: { text: '执行任务' },
      }), { fresh: true });
      expect(out).toBe('settled');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

describe('cr-1367 B3.2 会话元信息落盘（origin 随 session）', () => {
  it('首信封 origin / replyConversation → sessions/<uuid>/session.json；幂等不覆盖', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(makeEnvelope({
        uuid: '0198b2c1-7a2e-7d1e-9f0a-b30000000001', requestId: 'b3-r1', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '任务首信', replyConversation: 'u-origin~alpha', meta: { origin: 'task' } },
      }), { fresh: true });
      const unitFile = path.join(ROOT, 'agents', 'alpha', 'sessions', '0198b2c1-7a2e-7d1e-9f0a-b30000000001', 'session.json');
      const unit = JSON.parse(fs.readFileSync(unitFile, 'utf-8')) as { origin?: string; replyConversation?: string };
      expect(unit.origin).toBe('task');
      expect(unit.replyConversation).toBe('u-origin~alpha');
      // 幂等：第二封信（不同 origin）不覆盖首见固化值
      await conv.receiveEnvelope(makeEnvelope({
        uuid: '0198b2c1-7a2e-7d1e-9f0a-b30000000001', requestId: 'b3-r2', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '第二封', meta: { origin: 'direct' } },
      }), { fresh: true });
      expect((JSON.parse(fs.readFileSync(unitFile, 'utf-8')) as { origin?: string }).origin).toBe('task');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('无元信息信封不落盘（不造空单元文件）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(makeEnvelope({
        uuid: '0198b2c1-7a2e-7d1e-9f0a-b30000000002', requestId: 'b3-r3', sender: 'alpha~beta', to: 'alpha', kind: 'message', 
        payload: { text: '普通委托' },
      }), { fresh: true });
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', '0198b2c1-7a2e-7d1e-9f0a-b30000000002', 'session.json'))).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

describe('cr-1377 会话来由与账本头基数词', () => {
  it('机制轮首信不写 session.json（本轮来由不是会话身份）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000001';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1377-m1', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '归档整理轮', meta: { origin: 'archive' } },
      }), { fresh: true });
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'session.json'))).toBe(false);
      // run-end 行按本轮来由记账（如实）——不是会话身份，不受首见固化影响
      const lines = fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'messages.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as { type?: string; origin?: string });
      expect(lines.find((l) => l.type === 'run-end')?.origin).toBe('archive');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('机制轮之后用户首信落 direct（会话来由到达才固化；cr-1889 改词 viewer→direct）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000002';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1377-m2a', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '定时轮先到', meta: { origin: 'timer' } },
      }), { fresh: true });
      const unitFile = path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'session.json');
      expect(fs.existsSync(unitFile)).toBe(false);
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1377-m2b', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '用户来了', meta: { origin: 'direct' } },
      }), { fresh: true });
      expect((JSON.parse(fs.readFileSync(unitFile, 'utf-8')) as { origin?: string }).origin).toBe('direct');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1765：事件信封的本体 origin 只有 'inbound' 是会话来由（判定会话因外部
  // IM 消息而存在，cr-1520 C1）；其余事件词恒为本轮来由——即便撞上
  // SESSION_ORIGINS 白名单词（'subagent' 回执曾在表上：cr-1578 把发起会话钉成
  // 任务身份）也不得固化进 session.json。
  it('cr-1765：事件信封 origin 撞白名单词（subagent）不固化会话身份', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000005';
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: SID, requestId: 'c1765-ev1', to: 'alpha', origin: 'subagent', text: '[子 Agent x 完成]\n结果', sentAt: Date.now(),
      }), { fresh: true });
      // 账本行如实带本轮来由；session.json 不因此落盘（身份未固化）
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      const rows = readLedger(dir).rows;
      expect(rows.some((r) => r.requestId === 'c1765-ev1' && r.origin === 'subagent')).toBe(true);
      expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(false);
      // 其后用户首信到达 → 正常落 direct（身份面未被回执占用；cr-1889 改词）
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1765-ev2', sender: 'user', to: 'alpha', kind: 'message',
        payload: { text: '用户来了', meta: { origin: 'direct' } },
      }), { fresh: true });
      expect((JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf-8')) as { origin?: string }).origin).toBe('direct');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('cr-1765：事件信封 origin=inbound 仍是会话来由（判定会话身份照常固化）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000006';
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: SID, requestId: 'c1765-inb1', to: 'alpha', origin: 'inbound', text: '[入向消息 · qq-main] 来自测试用户', sentAt: Date.now(),
      }), { fresh: true });
      expect((JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'session.json'), 'utf-8')) as { origin?: string }).origin).toBe('inbound');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('毒化存量：session.json.origin=archive（cr-1377 前钉错）不冒充会话身份', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000003';
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ origin: 'archive', recordedAt: new Date().toISOString() }));
      const origins: Array<string | undefined> = [];
      const snaps: Array<string | undefined> = [];
      ctx.on('loop/after-run', (request: { agent?: string; origin?: string; sessionOrigin?: string }) => {
        if (request.agent === 'alpha') { origins.push(request.origin); snaps.push(request.sessionOrigin); }
      });
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1377-m3', sender: 'agent', to: 'alpha', kind: 'message', 
        payload: { text: '委托轮', meta: { origin: 'direct' } },
      }), { fresh: true });
      // 盘面 archive 非会话来由 → 不冒充（cr-1889 压顶撤销后 run 成因只来自信封：
      // 本轮 direct 就是 direct——此前被会话身份顶成 archive/viewer）
      expect(origins).toEqual(['direct']);
      // 会话身份透传位（cr-1889）：毒化词经 sessionOriginOf 归一为缺席——不透传、不污染
      expect(snaps).toEqual([undefined]);
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('账本头 kind 按名册基数：uuid[user,alpha] → private；a~a 对角线 → self', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-b40000000004';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'c1377-k1', sender: 'user', to: 'alpha', kind: 'message', 
        payload: { text: '私聊' },
      }), { fresh: true });
      const header = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'messages.jsonl'), 'utf-8').split('\n')[0]) as { kind: string; participants: string[] };
      expect(header.kind).toBe('private');
      expect(header.participants).toEqual(['alpha', 'user']);
      await conv.receiveEnvelope(makeEnvelope({
        uuid: 'alpha~alpha', requestId: 'c1377-k2', sender: 'alpha', to: 'alpha', kind: 'message', 
        payload: { text: '自会话' },
      }), { fresh: true });
      const self = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~alpha', 'messages.jsonl'), 'utf-8').split('\n')[0]) as { kind: string };
      expect(self.kind).toBe('self');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});
describe('cr-1380 A1 会话级配置快照', () => {
  it('快照 tools 合成 config：toolDefs 收窄到快照子集（估算面与真实 run 同口径）', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      // 注册两个工具（行 id 即工具名——测试树无行归属，按裸名注册直接可见）
      for (const name of ['math', 'wide_tool']) {
        ctx.tools.register({ name, description: name, parameters: { type: 'object', properties: {} }, async execute() { return { ok: true }; } });
      }
      const SID = '0198d2c1-7a2e-7d1e-9f0a-a10000000001';
      const OTHER = '0198d2c1-7a2e-7d1e-9f0a-b00000000001';
      const before = conv.toolDefs(SID).names;
      expect(before).toContain('math'); // fixture 缺省面含 math
      // 快照只点名 fs-search（fixture 行集有但缺省面不展开工具的行）→ math 被收窄掉
      conv.writeSessionSnapshot(SID, { tools: ['fs-search'] });
      const after = conv.toolDefs(SID).names;
      expect(after).not.toContain('math'); // 收窄生效
      expect(conv.toolDefs(OTHER).names).toContain('math'); // 对照会话不受影响
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('recordSessionOrigin 合并写：先落的快照不被首信覆盖', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198d2c1-7a2e-7d1e-9f0a-a10000000002';
      conv.writeSessionSnapshot(SID, { tools: ['fs-tools'], model: 'openai/gpt-4o', system: '你是执行者', name: '子任务' });
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'a1-m1', sender: 'alpha', to: 'alpha', kind: 'message', 
        payload: { text: '执行', meta: { origin: 'subagent' } },
      }), { fresh: true });
      const snap = conv.readSessionSnapshot(SID);
      expect(snap).toMatchObject({ origin: 'subagent', tools: ['fs-tools'], model: 'openai/gpt-4o', system: '你是执行者', name: '子任务' });
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('B4 断链修复：首信封 meta.system 落快照 → 服务方壳 system 覆写生效', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const SID = '0198d2c1-7a2e-7d1e-9f0a-a10000000003';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'b4-fix-1', sender: 'papa', to: 'alpha', kind: 'message', 
        payload: { text: '执行任务', meta: { origin: 'task', system: '你是本次任务的执行者' } },
      }), { fresh: true });
      expect(conv.readSessionSnapshot(SID)?.system).toBe('你是本次任务的执行者');
      expect(await conv.previewSystemPrompt(SID)).toContain('你是本次任务的执行者');
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('真实 run 的工具面经快照收窄（provider 实收 tools 观察）', async () => {
    seedAgent('alpha');
    const chatTools: string[][] = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, chatTools);
    try {
      const SID = '0198d2c1-7a2e-7d1e-9f0a-a10000000004';
      conv.writeSessionSnapshot(SID, { tools: ['fs-search'] }); // 收窄掉 math
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'a1-inv-1', sender: 'alpha', to: 'alpha', kind: 'message', 
        payload: { text: '执行', meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(chatTools.length).toBeGreaterThan(0);
      expect(chatTools.at(-1)).not.toContain('math'); // 真实 run 吃到收窄（与 toolDefs 估算同口径）
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});
describe('cr-946 机制通知信封（壳重启「已重启」续跑通知——cr-1520 起为事件信封）', () => {
  it('事件信封 → 按机制行（context+event）落账，仍开续跑 run 且模型上下文可见', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      // boot 的 restartedNote 注入形态（cr-1520 C7：makeEventEnvelope origin:'mechanism'）
      const out = await conv.receiveEnvelope(makeEventEnvelope({
        uuid: 'u-mech-1', requestId: 'restarted-r1', to: 'alpha', origin: 'mechanism',
        text: '壳已重启完成（restart_shell 已兑现）',
      }), { fresh: true });
      // 机制通知不是「只落账」——它仍要驱动续跑 run
      expect(out).toBe('settled');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'u-mech-1'));
      const note = rows.find((r) => r.requestId === 'restarted-r1')!;
      // 落账形态 = 机制行（不是会话发言行）
      expect(note).toMatchObject({
        role: 'context',
        source: 'event',
        content: '壳已重启完成（restart_shell 已兑现）',
        agent_id: 'alpha',
      });
      // LLM 回放仍作 user 上下文（historyMessagesFor 的 context+event 分支）——
      // mock 回声证明模型收到了这条通知；cr-1101 wrapper：回放统一包裹
      const lastUser = chatMessages[0]!.filter((m) => m.role === 'user').at(-1);
      expect(lastUser?.content).toBe('<system-reminder>壳已重启完成（restart_shell 已兑现）</system-reminder>');
      // 终稿行照常落账（run 键随 requestId 派生）
      expect(rows.some((r) => r.run === 'run-restarted-r1' && r.role === 'agent')).toBe(true);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1119：busy 排队的机制行不收信落账——收信即落会把 context 行插进
  // 占门 run 收束前的步块（restart_host 通知 seq 抢跑现场）。消费点（链跑
  // takeFromInbox）才落账 → 行序 = 真实轮序（原 run 终稿在前）。
  it('cr-1119：busy 排队的机制行不抢跑——落账晚于占门 run 终稿（消费点真序）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      // 首 run 占门（慢 mock 挂起）
      const first = conv.receiveEnvelope(msg('conv-m', 'm1', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      // busy + 事件（缺省 queue，cr-1542）→ 排队，不落账（修复点：修复前收信即落）
      const q = await conv.receiveEnvelope(makeEventEnvelope({
        uuid: 'conv-m', requestId: 'notify-1', to: 'alpha', origin: 'mechanism',
        text: '宿主已重启完成（restart_host 已兑现）',
      }), { fresh: true });
      expect(q).toBe('queued');
      expect(readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-m')).rows
        .filter((r) => r.requestId === 'notify-1')).toHaveLength(0);
      // 放行 → 占门 run 收束 → 链跑消费机制信（独立续跑轮）
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-m'));
      // 机制行在场、形态不变（context+event），且晚于占门 run 终稿
      const note = rows.find((r) => r.requestId === 'notify-1');
      expect(note).toMatchObject({ role: 'context', source: 'event', content: '宿主已重启完成（restart_host 已兑现）' });
      const noteIdx = rows.indexOf(note!);
      const replyIdx = rows.findIndex((r) => r.role === 'agent' && r.run === 'run-m1');
      expect(replyIdx).toBeGreaterThan(-1);
      expect(noteIdx).toBeGreaterThan(replyIdx);
      // 链跑续跑轮终稿照常
      expect(rows.some((r) => r.run === 'run-notify-1' && r.role === 'agent')).toBe(true);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1345：busy 用户排队信同并入消费点落账（三轨闭合 cr-971/cr-1119）——
  // 收信不落（旧到达序落账把用户行插进占门 run 步块中间），链跑消费点落账
  // 且文件序晚于占门 run 终稿；消费点先落再 driveRun（回放含当前消息）。
  it('cr-1345：busy 排队的用户信不抢跑——消费点落账晚于占门 run 终稿（发言行形态）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      const first = conv.receiveEnvelope(msg('conv-u', 'u1', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      // busy + queue 用户信 → 排队，不落账（修复点：修复前收信即落——
      // 行插在占门 run 步块中间，账本时序 ≠ 真实轮序）
      const q = await conv.receiveEnvelope(makeEnvelope({ uuid: 'conv-u', requestId: 'u2', sender: 'user', to: 'alpha', payload: { text: '排队消息乙', delivery: 'queue' } }), { fresh: true });
      expect(q).toBe('queued');
      expect(readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-u')).rows
        .filter((r) => r.requestId === 'u2')).toHaveLength(0);
      // 放行 → 占门 run 收束 → 链跑消费用户信（独立续跑轮）
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'conv-u'));
      // 用户行在场、形态 = 发言行（role=agent + agent_id=user + delivered 打标），
      // 且文件序晚于占门 run 终稿（消费点真序）
      const userRow = rows.find((r) => r.requestId === 'u2');
      expect(userRow).toMatchObject({ role: 'agent', agent_id: 'user', content: '排队消息乙' });
      const uIdx = rows.indexOf(userRow!);
      const replyIdx = rows.findIndex((r) => r.role === 'agent' && r.run === 'run-u1');
      expect(replyIdx).toBeGreaterThan(-1);
      expect(uIdx).toBeGreaterThan(replyIdx);
      // 消费点先落再 driveRun：链跑轮模型上下文复读含当前消息（上下文单源不变）
      const ledgerFace = ctx.get('ledger', false) as unknown as { historyMessagesFor(u: string): Array<{ content: string }> };
      expect(ledgerFace.historyMessagesFor('conv-u').filter((m) => m.content === '排队消息乙')).toHaveLength(1);
      // 链跑续跑轮终稿照常
      expect(rows.some((r) => r.run === 'run-u2' && r.role === 'agent')).toBe(true);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1588 收口（cr-1591 T1）：steer 落空转投是第二处「发言时刻早于进入因果流」
  // 的写点——run 收束封口（sealed）后到达的 steer 信被 loop 拒绝，转投点补落
  // 入站行；行先落、后续消费点被 hasInboundRow 短路永不补标，故必须在此处带
  // 送达时刻（否则读面按发言时刻把它排到在途 run 终稿之前）。封口窗口用终稿
  // 回信帧闸门钉住：回信到达邮局 = loop 已 sealed、机器仍占门（runSettled 在
  // postReply 之后）。
  it('steer 落空转投：补落入站行带 deliveredAt（number，不早于占门 run 终稿 timestamp）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-steer-miss');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const frames: Array<Record<string, unknown>> = [];
    const server = await listenIpc(address, async (frame) => {
      const f = frame as Record<string, unknown>;
      frames.push(f);
      if (f.requestId === 'reply-q-s1') await gate;
      return { dispatched: true };
    });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    try {
      const first = conv.receiveEnvelope(msg(UUID, 'q-s1', '占门问'), { fresh: true });
      for (let i = 0; i < 500 && !frames.some((f) => f.requestId === 'reply-q-s1'); i++) await new Promise((r) => setTimeout(r, 10));
      expect(frames.some((f) => f.requestId === 'reply-q-s1')).toBe(true);
      expect(conv.isBusy()).toBe(true);
      // busy + delivery:steer → plan=steer → loop.steer 落空（sealed）→ 转投
      const before = Date.now();
      const out = await conv.receiveEnvelope(msg(UUID, 'q-s2', '迟到的插话', 'user', 'steer'), { fresh: true });
      expect(out).toBe('queued');
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      const row = rows.find((r) => r.requestId === 'q-s2')!;
      const final = rows.find((r) => r.requestId === 'reply-q-s1' && r.agent_id === 'alpha')!;
      expect(final).toBeDefined();
      expect(typeof row.deliveredAt).toBe('number');
      expect(row.deliveredAt).toBeGreaterThanOrEqual(before);
      expect(row.deliveredAt).toBeGreaterThanOrEqual(final.timestamp);
      // 对照：占门 run 终稿行不带送达时刻（发言时刻 = 收束时刻，常态缺席）
      expect(final.deliveredAt).toBeUndefined();
      // 放行 → 占门 run 收束 → 链跑消费转投的插话（行已落——不重复落账）
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const after = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows;
      expect(after.filter((r) => r.requestId === 'q-s2')).toHaveLength(1);
      expect(after.some((r) => r.run === 'run-q-s2' && r.role === 'agent')).toBe(true);
    } finally {
      release();
      await dispose(fibers);
      await server.close();
    }
  }, 20_000);
  // cr-1946：真机 2026-12-22 19:49——归档整理轮 tools.session_digest 提交即收束（一步即停，
  // 没有「steer 落空转投」的收束点），结束通知在工具执行的 2 秒窗口里 steer 进去：loop 受理成功、
  // 没有下一个模型步消费 → 随 finally 的 dropped 只发观测、零订阅方 = 从未落账从未重投。
  // 修：loop 封口时仍在队列的注入 → loop/steer-leftover；壳侧按 requestId 取回 inbox durable
  // 信封重走 receiveEnvelope（此刻门仍由本 run 持有 → queue 落 turnQueue），本次链跑消费。
  it('cr-1946：submit 收束的 run 内受理的 steer → leftover 转投 → 链跑起新轮消费（落账一次、inbox 清空、不双投）', async () => {
    seedAgent('alpha', { model: 'mock-submit-1' }); // digest 工具挂 math 行（SHELL_ROWS 内——rowToolFace 映射进面）
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const llm = ctx.get('llm', false) as unknown as {
        register(name: string, factory: () => { stream(): AsyncGenerator<Record<string, unknown>> }, opts: { models: string[] }): void;
      };
      let turn = 0;
      llm.register('mock-submit', () => ({
        stream: async function* () {
          // 首轮：调 digest 工具（提交即停）；转投轮：mock 正常回声（模型看到通知正文）
          if (turn++ === 0) {
            yield { delta: '', toolCalls: [{ index: 0, id: 'c1', name: 'math' }] };
            yield { delta: '', toolCalls: [{ index: 0, argumentsDelta: '{}' }] };
            yield { delta: '', stopReason: 'tool_calls' };
            return;
          }
          yield { delta: '[回复 通知已消费]' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        },
      }), { models: ['mock-submit-1'] });
      ctx.tools.register({
        name: 'math', // 测试树无 ac-math 行——注册中心里这个名字空着，借用 math 行进面
        execute: async () => {
          // 工具执行期间到达的结束通知（真机：inbound 行 requestDigest 投 steer）
          const out = await conv.receiveEnvelope(makeEventEnvelope({
            uuid: UUID, requestId: 'inbound-digest-1', to: 'alpha', origin: 'inbound', text: '【结束通知】worker 已收束', delivery: 'steer',
            payload: { meta: { inboundRequestId: 'd-1' } },
          }), { fresh: true });
          expect(out).toBe('steered');
          return { ok: true, submit: { result: '总结', status: 'completed' } };
        },
      });
      const leftoverSeen: string[] = [];
      ctx.on('loop/steer-leftover', (_a: string | undefined, convId: string | undefined, _r: string | undefined, items: Array<{ meta?: { requestId?: string } }>) => {
        for (const it of items) leftoverSeen.push(convId + ':' + String(it.meta?.requestId));
      });
      // 整理轮（带投递契约的机制事件——与 archive requestReview 同形）
      void conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'archive-run-1', to: 'alpha', origin: 'archive', text: '[归档整理] 请提交总结',
        payload: { meta: { deliverable: { kind: 'summary', via: 'math', stop: true } } },
      }), { fresh: true });
      for (let i = 0; i < 100 && !conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
      // 工具执行前先等它进 execute（release 门不用于此——digest 内部同步完成；此处等 leftover 事件）
      for (let i = 0; i < 200 && leftoverSeen.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(leftoverSeen).toEqual([UUID + ':inbound-digest-1']);
      // 链跑：转投的排队信被消费为新 run（mock 第二轮回声带通知正文）
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.filter((r) => r.requestId === 'inbound-digest-1')).toHaveLength(1); // 落账一次
      expect(rows.find((r) => r.requestId === 'inbound-digest-1')).toMatchObject({ role: 'context', source: 'event' });
      expect(rows.some((r) => r.run === 'run-inbound-digest-1' && r.role === 'agent')).toBe(true); // 新 run 真跑
      expect(rows.some((r) => r.run === 'run-archive-run-1' && (r as { type?: string; submission?: unknown }).type === 'run-end' && (r as { submission?: unknown }).submission !== undefined)).toBe(true); // 整理轮按提交收束
      expect((ctx.get('ledger', false) as unknown as { inboxRead(u: string, id: string): unknown }).inboxRead(UUID, 'inbound-digest-1')).toBeNull(); // inbox 清空
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('常规信不受影响：仍按发言行落账（role=agent、归属 sender）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await conv.receiveEnvelope(msg('u-plain-1', 'rq-1', '普通消息'), { fresh: true });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'u-plain-1'));
      const row = rows.find((r) => r.requestId === 'rq-1')!;
      expect(row).toMatchObject({ role: 'agent', agent_id: 'user', content: '普通消息' });
      expect((row as { source?: string }).source).toBeUndefined();
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

});

describe('recordContext run 死窗口兜底（cr-1106——拆 once 面 #3）', () => {
  it('run 不活跃 → 直落会话级 context 行(不丢落账),回放时间线在场', async () => {
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      await conv.recordContext('user~alpha', '[系统通知] 迟到注入', { source: 'durable-interaction', label: '迟到' });
      const ledger = ctx.get('ledger', false) as unknown as { historyMessagesFor(u: string): Array<{ content: string }> };
      // cr-1106 时间线全量准入 + 缺省 wrapper:迟到注入跨 run 在场
      expect(ledger.historyMessagesFor('user~alpha').some((m) => typeof m.content === 'string' && m.content.includes('迟到注入'))).toBe(true);
      const file = path.join(ROOT, 'agents', 'alpha', 'sessions', 'user~alpha', 'messages.jsonl');
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter((x) => x.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(rows.some((r) => r.role === 'context' && r.source === 'durable-interaction')).toBe(true);
    } finally {
      await dispose(fibers);
    }
  });
});

// cr-1460：判定投递形态（sender=host，非 'user'）——附件旁路必须同样生效。
// 判定会话的 viewer 是判定者 agentId，host 行按 toUser 投影为 user 消息；
// 若这里丢了，判定者就永远看不到入站图片（本次修复的最终落点）。
describe('cr-1460 判定投递附件旁路（cr-1520 C1 起判定投递 = 事件信封）', () => {
  it('事件信封 payload.attachments → context 行携带 → 模型 user 位携带', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string; attachments?: unknown }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const atts = [{ kind: 'image', ref: '/abs/exports/inbound/qq-main/op/msg/0.png', mime: 'image/png', detail: 'low' }];
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'att-evt', to: 'alpha', origin: 'inbound', text: '（纯图片消息，无文字）',
        payload: { attachments: atts, meta: { origin: 'inbound' } },
      }), { fresh: true });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const inbound = rows.find((r) => r.requestId === 'att-evt') as unknown as { attachments?: unknown; role?: string };
      expect(inbound.role).toBe('context'); // 事件行（不再是 agent_id:'event' 的伪发言行）
      expect(inbound.attachments).toEqual(atts);
      // 模型输入侧：context 行经回放投为 user 消息（wrapper 包裹）→ 携带 attachments
      const userMsg = chatMessages[0]!.find((m) => m.role === 'user' && m.content.includes('纯图片消息'));
      expect(userMsg?.attachments).toEqual(atts);
      void ctx;
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

// ============================================================
// cr-1520 批 B：事件信封消费面——receiveEnvelope 分流（B1）与 receiveEvent（B2）
// ============================================================
describe('cr-1520 事件信封消费面（B1/B2）', () => {
  it('事件信封驱动 run：source=event、origin 直通、sender 缺席、context 行落账、零回信', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const started: Array<{ source?: string; origin?: string; sender?: string }> = [];
      ctx.on('loop/run-started', (req) => { started.push({ source: req.source, origin: req.origin, sender: req.sender }); });
      const out = await conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'ev-1', to: 'alpha', origin: 'timer', text: '定时唤醒', sentAt: Date.now(),
      }), { fresh: true });
      expect(out).toBe('settled');
      // run 请求：source='event'（此前机制信按 sender 推成 'agent' 委托——误分类根除）、
      // origin 与信封一致（不经 source 推导）、sender 缺席
      expect(started.at(-1)).toMatchObject({ source: 'event', origin: 'timer' });
      expect(started.at(-1)?.sender).toBeUndefined();
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      // 入站 = context 行（source:event、归属本壳——无说话人），非发言行
      const inbound = rows.find((r) => r.requestId === 'ev-1')!;
      expect(inbound).toMatchObject({ role: 'context', source: 'event', agent_id: 'alpha', content: '定时唤醒' });
      expect(typeof inbound.timestamp).toBe('number'); // sentAt 继承（cr-1485 双写对齐；epoch ms——cr-1589）
      expect(inbound.delivered).toBeUndefined();
      // 终稿行照常（run 键）；timer 成因不打 IM final 标（宁漏不误——与话语机制信同口径）
      const final = rows.find((r) => r.run === 'run-ev-1' && r.role === 'agent');
      expect(final).toBeDefined();
      expect(final?.delivered).toBeUndefined();
      // 零回信：无 postReply 形态的 reply 行（事件无 replyTo——replyTargetOf 恒 null）
      expect(rows.filter((r) => r.requestId === 'reply-ev-1' && r.agent_id !== 'alpha')).toHaveLength(0);
      // replyTargetOf 对事件恒 null（类型层 + 运行时双成立）
      expect(replyTargetOf(makeEventEnvelope({ uuid: UUID, requestId: 'x', to: 'alpha', origin: 'timer', text: '' }), 'alpha')).toBeNull();
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1542 V3：事件信封 busy 时缺省 queue（原 steer 并入在途 run 当素材——
  // §2.5 行为变更：timer / job / goal 等独立轮排队，不被当轮消化）
  it('事件 busy 缺省 → queued（durable inbox 存事件形）→ 链跑消费落 context 行；delivery:steer → steered', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      const first = conv.receiveEnvelope(msg(UUID, 'm1', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      const q = await conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'ev-q', to: 'alpha', origin: 'job', text: '任务完成回投',
      }), { fresh: true });
      expect(q).toBe('queued');
      // durable：按 delivery 入箱（cr-1542 inboxWorthy），存的是事件形
      const stored = (ctx.get('ledger', false) as unknown as { inboxRead(u: string, id: string): unknown }).inboxRead(UUID, 'ev-q') as Record<string, unknown>;
      expect(stored).toMatchObject({ origin: 'job', text: '任务完成回投' });
      expect('sender' in stored).toBe(false);
      // 队列快照：source=event（分类词），sender 位填目标端点（展示面契约）
      const queued = conv.queue(UUID);
      expect(queued.map((t) => t.source)).toEqual(['event']);
      expect(queued[0]?.sender).toBe('alpha');
      // delivery:steer → 注入活跃 run（显式声明才是插话）
      expect(await conv.receiveEnvelope(makeEventEnvelope({
        uuid: UUID, requestId: 'ev-s', to: 'alpha', origin: 'job', text: '插一句素材', delivery: 'steer',
      }), { fresh: true })).toBe('steered');
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const note = rows.find((r) => r.requestId === 'ev-q')!;
      expect(note).toMatchObject({ role: 'context', source: 'event', content: '任务完成回投' });
      // cr-1565：事件行携带投递方式 + 成因词（前端渲染归位判据 / 卡语义）
      expect(note).toMatchObject({ delivery: 'queue', origin: 'job' });
      // cr-1565：steer 忙路径注入落账的 journal inject 行——injectSource = origin 词
      //（此前缺省 'steer'，注入卡 kind 退化）
      const steered = rows.find((l) => (l as { type?: string }).type === 'inject' && l.requestId === 'ev-s');
      // cr-1579：事件行词汇统一——injectSource = 'event'，成因词走 origin
      expect(steered).toMatchObject({ injectSource: 'event', origin: 'job', run: 'run-m1' });
      // 消费点真序（cr-1119）：事件行晚于占门 run 终稿
      expect(rows.indexOf(note)).toBeGreaterThan(rows.findIndex((r) => r.role === 'agent' && r.run === 'run-m1'));
      // 链跑续跑轮终稿照常，且零回信行
      expect(rows.some((r) => r.run === 'run-ev-q' && r.role === 'agent')).toBe(true);
      expect(rows.filter((r) => r.requestId === 'reply-ev-q' && r.agent_id !== 'alpha')).toHaveLength(0);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('事件排队后壳换代：recoverPendingInbox 从 inbox 重投事件形 → run 真跑 + 清行', async () => {
    seedAgent('alpha');
    // 第一代：闸门永不放行（硬杀形态——run 悬挂在 provider 首流上时 dispose）
    const gate = new Promise<void>(() => {});
    const first = await bootTree('alpha', undefined, gate);
    try {
      void first.conv.receiveEnvelope(msg(UUID, 'm1', '占门问'), { fresh: true }).catch(() => 'killed');
      await new Promise((r) => setTimeout(r, 80));
      expect(first.conv.isBusy()).toBe(true);
      expect(await first.conv.receiveEnvelope(makeEventEnvelope({ uuid: UUID, requestId: 'ev-r', to: 'alpha', origin: 'goal', text: 'goal 轮' }), { fresh: true })).toBe('queued');
    } finally {
      await dispose(first.fibers);
    }
    // 盘面：排队事件在 inbox durable（事件形）
    const inboxDir = path.join(ROOT, 'agents', 'alpha', 'sessions', UUID, 'inbox');
    expect(fs.readdirSync(inboxDir)).toContain('ev-r.json');
    const second = await bootTree('alpha');
    try {
      const started: Array<{ source?: string; origin?: string }> = [];
      second.ctx.on('loop/run-started', (req) => { started.push({ source: req.source, origin: req.origin }); });
      const n = await second.conv.recoverPendingInbox();
      expect(n).toBeGreaterThanOrEqual(1);
      expect(started.some((s) => s.source === 'event' && s.origin === 'goal')).toBe(true);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.find((r) => r.requestId === 'ev-r')).toMatchObject({ role: 'context', source: 'event' });
      expect(rows.some((r) => r.run === 'run-ev-r' && r.role === 'agent')).toBe(true);
      // 消费即清（inbox 不残留）
      expect((second.ctx.get('ledger', false) as unknown as { inboxRead(u: string, id: string): unknown }).inboxRead(UUID, 'ev-r')).toBeNull();
    } finally {
      await dispose(second.fibers);
    }
  }, 20_000);
});

// ============================================================
// cr-1520 B5：deliver 合成面——origin 在场即事件（发信点只传 origin）
// ============================================================
describe('cr-1520 B5 deliver 合成面：origin → EventEnvelope', () => {
  it('壳内：deliver 传 origin → 事件 run（source=event / origin 直通 / sender 缺席 / context 行 / 零回信）；话语位一律不读', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const started: Array<{ source?: string; origin?: string; sender?: string; meta?: unknown }> = [];
      ctx.on('loop/run-started', (req) => { started.push({ source: req.source, origin: req.origin, sender: req.sender, meta: req.meta }); });
      const out = await conv.deliver('alpha', 'job 完成回投', {
        origin: 'job', conversationId: UUID, requestId: 'dj-1',
        // 以下话语位对事件无位——在场也不读（反证：notice / replyTo 都不改变事件语义）
        sender: 'user', replyTo: 'user', notice: true,
        meta: { jobId: 'j-9' },
      });
      expect(out.kind).toBe('run');
      expect(started.at(-1)).toMatchObject({ source: 'event', origin: 'job' });
      expect(started.at(-1)?.sender).toBeUndefined();
      expect(started.at(-1)?.meta).toMatchObject({ jobId: 'j-9' }); // meta 透明通道贯通
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      expect(rows.find((r) => r.requestId === 'dj-1')).toMatchObject({ role: 'context', source: 'event', agent_id: 'alpha', content: 'job 完成回投' });
      expect(rows.some((r) => r.run === 'run-dj-1' && r.role === 'agent')).toBe(true);
      expect(rows.filter((r) => r.requestId === 'reply-dj-1' && r.agent_id !== 'alpha')).toHaveLength(0);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  // cr-1737：事件投递的展示数据面（ask 作答回投）——随行落盘（卡片 kind / 文案 /
  // 结构化载荷）+ 落账即发 context-injected 直播帧（source = 卡片 kind；前端直播期
  // 即把作答并回原提问卡，不等收束重拉）。此前作答行 = 裸机制行 → 前端把给模型
  // 看的全文当事件分隔行直出、原提问卡永远「等待中」。
  it('deliver 带 display → context 行携 injectSource/label/payload；context-injected 帧同数据面', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    try {
      const frames: Array<Record<string, unknown>> = [];
      const started: Array<Record<string, unknown> | undefined> = [];
      ctx.on('session/context-injected', (conversationId: string, agentId: string, meta: Record<string, unknown>) => {
        frames.push({ conversationId, agentId, ...meta });
      });
      ctx.on('loop/run-started', (req: { meta?: Record<string, unknown> }) => { started.push(req.meta); });
      const display = { injectSource: 'durable-interaction', label: '已收到用户回答', payload: { interactionId: 'dur-x1', outcome: 'answered', answers: ['A'] } };
      const out = await conv.deliver('alpha', '[系统通知] 已收到用户回答：A', {
        origin: 'interaction', conversationId: UUID, requestId: 'dj-ask', display,
      });
      expect(out.kind).toBe('run');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      // 落盘行：source 仍是机制词 event（LLM 回放 / 轮边界语义不变），展示数据面在旁键
      expect(rows.find((r) => r.requestId === 'dj-ask')).toMatchObject({
        role: 'context', source: 'event', origin: 'interaction', delivery: 'queue',
        injectSource: 'durable-interaction', label: '已收到用户回答', payload: display.payload,
      });
      expect(frames.find((f) => f.injectionId === 'dj-ask')).toMatchObject({
        conversationId: UUID, agentId: 'alpha',
        source: 'durable-interaction', origin: 'interaction', delivery: 'queue', label: '已收到用户回答', payload: display.payload,
      });
      // run 请求 meta 不混入展示数据面（display 是行的展示键，不走 run meta 透明通道）
      expect(started.at(-1)).toBeUndefined();
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('跨壳：deliver 传 origin → 邮局外发事件信封（isEventEnvelope、无 sender 键）+ 本域 context 出站行、不起 run', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c1520');
    const frames: unknown[] = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame); return { dispatched: true }; });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    try {
      const out = await conv.deliver('beta', '整理唤醒', { origin: 'archive', conversationId: 'alpha~beta', requestId: 'de-1' });
      expect(out).toMatchObject({ kind: 'sent' });
      expect(frames).toHaveLength(1);
      expect(isEventEnvelope(frames[0])).toBe(true);
      expect(frames[0]).toMatchObject({ to: 'beta', uuid: 'alpha~beta', origin: 'archive', text: '整理唤醒', requestId: 'de-1' });
      expect('sender' in (frames[0] as object)).toBe(false);
      // delivery 显式声明进本体字段（cr-1542）
      const out2 = await conv.deliver('beta', '插话', { origin: 'timer', conversationId: 'alpha~beta', requestId: 'de-2', delivery: 'steer' });
      expect(out2).toMatchObject({ kind: 'sent' });
      expect(frames[1]).toMatchObject({ delivery: 'steer' });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', 'alpha~beta'));
      expect(rows.find((r) => r.requestId === 'de-1')).toMatchObject({ role: 'context', source: 'event', agent_id: 'alpha', content: '整理唤醒' });
      expect(rows.some((r) => r.run !== undefined)).toBe(false);
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  // cr-1552：终稿回信信封带 sentAt（cr-1485 漏网点——postReply 直发 sendEnvelope
  // 不经 deliver 的打戳分支）。user 域入站行继承该值；缺戳时 user 桩回落落行
  // 时刻，与 user 域出站行（send 时刻）口径不一——「答一送达前用户已发第二问」
  // 场景下 foldUserReplay 按 ts 归并把答一排到第二问之后（e2e-user 满载复现）。
  it('终稿回信信封带 sentAt，且与 agent 域终稿行 timestamp 同刻（双域 ts 口径一致）', async () => {
    seedAgent('alpha');
    const address = socketPathFor(path.resolve(ROOT), 'po-c1552');
    const frames: Array<Record<string, unknown>> = [];
    const server = await listenIpc(address, (frame) => { frames.push(frame as Record<string, unknown>); return { dispatched: true }; });
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, address);
    try {
      const before = Date.now();
      await conv.receiveEnvelope(msg(UUID, 'q-1552', '问'), { fresh: true });
      const reply = frames.find((fr) => fr.requestId === 'reply-q-1552');
      expect(reply).toBeDefined();
      expect(reply?.to).toBe('user');
      expect(typeof reply?.sentAt).toBe('number');
      expect(reply?.sentAt as number).toBeGreaterThanOrEqual(before);
      expect(reply?.sentAt as number).toBeLessThanOrEqual(Date.now());
      // 与 agent 域终稿行 timestamp 恒等（终稿时刻单源——同一值两用）
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const finalRow = rows.find((r) => r.requestId === 'reply-q-1552' && r.agent_id === 'alpha')!;
      expect(finalRow).toBeDefined();
      expect(finalRow.timestamp).toBe(reply?.sentAt);
    } finally {
      await dispose(fibers);
      await server.close();
    }
  }, 15_000);

  // cr-1542 V4：silent 事件便签——不开 run、不进 inbox、落 context 行（source:event），
  // 下次任意信触发的 run 复读得到它；幂等重发不双写
  it('silent 事件：便签不开 run + 落 context 行 + 下轮复读可见 + 幂等', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const note = makeEventEnvelope({ uuid: UUID, requestId: 'ev-note', to: 'alpha', origin: 'timer', text: '到期提醒：该整理了', delivery: 'silent' });
      expect(await conv.receiveEnvelope(note, { fresh: true })).toBe('ledger-only');
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID));
      const noteRow = rows.find((r) => r.requestId === 'ev-note');
      expect(noteRow).toMatchObject({ role: 'context', source: 'event', content: '到期提醒：该整理了' });
      expect(rows.some((r) => r.run !== undefined)).toBe(false);
      expect((ctx.get('ledger', false) as unknown as { inboxRead(u: string, id: string): unknown }).inboxRead(UUID, 'ev-note')).toBeNull();
      expect(chatMessages).toEqual([]);
      expect(await conv.receiveEnvelope(note, { fresh: false })).toBe('deduped');
      expect(readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', UUID)).rows.filter((r) => r.requestId === 'ev-note')).toHaveLength(1);
      await conv.receiveEnvelope(msg(UUID, 'after-ev', '来了'), { fresh: true });
      expect(chatMessages).toHaveLength(1);
      expect(JSON.stringify(chatMessages[0])).toContain('到期提醒：该整理了');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

// ============================================================
// cr-1543 合并消费：收束点批量出队——同组可合并条目一并进一个 run（N 条排队
// = 1 次唤醒），不可合并的各起独立 run；死信跳过不丢批；inbound 复数键贯通。
// ============================================================
describe('cr-1543 合并消费（链跑批量出队）', () => {
  const CONV = 'u-merge-1';

  it('三条同组 user 排队信 → 收束后一个 run：三行都落、模型一次看到三条、runId = 首条', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: string[] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      for (const id of ['q1', 'q2', 'q3']) {
        expect(await conv.receiveEnvelope(msg(CONV, id, '排队' + id, 'user', 'queue'), { fresh: true })).toBe('queued');
      }
      expect(conv.queue(CONV)).toHaveLength(3);
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(conv.isBusy()).toBe(false);
      // 占门 run + 合并 run = 两次 LLM 调用（旧行为 = 1 + 3 = 4）
      expect(chatMessages).toHaveLength(2);
      // runId = 批首条 q1；q2/q3 不再各自起 run
      expect(started).toEqual(['run-m0', 'run-q1']);
      // 三行都在消费点落账（晚于占门终稿），且合并 run 的模型输入一次含三条
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', CONV));
      for (const id of ['q1', 'q2', 'q3']) {
        expect(rows.find((r) => r.requestId === id)).toMatchObject({ role: 'agent', agent_id: 'user', content: '排队' + id });
      }
      const mergedInput = JSON.stringify(chatMessages[1]);
      for (const id of ['q1', 'q2', 'q3']) expect(mergedInput).toContain('排队' + id);
      expect(conv.queue(CONV)).toHaveLength(0);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('user 与 agent 委托不混：user 两条 + agent 一条 → 两 run（user 批 + agent 独立）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: string[] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      await conv.receiveEnvelope(msg(CONV, 'u1', '用户一', 'user', 'queue'), { fresh: true });
      await conv.receiveEnvelope(msg(CONV, 'u2', '用户二', 'user', 'queue'), { fresh: true });
      await conv.receiveEnvelope(msg(CONV, 'a1', '委托一', 'beta', 'queue'), { fresh: true });
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(chatMessages).toHaveLength(3); // 占门 + user 批（u1,u2）+ agent（a1）
      expect(started).toEqual(['run-m0', 'run-u1', 'run-a1']);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('任务信封（带 replyConversation）各自独立成 run——完成回执只回带给的发起会话', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: string[] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      for (const id of ['t1', 't2']) {
        await conv.receiveEnvelope(makeEnvelope({ uuid: CONV, requestId: id, sender: 'beta', to: 'alpha', payload: { text: '任务' + id, delivery: 'queue', replyConversation: 'u-init-' + id } }), { fresh: true });
      }
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(started).toEqual(['run-m0', 'run-t1', 'run-t2']); // 不合并
      expect(chatMessages).toHaveLength(3);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('死信在批前 / 批中：跳过不丢批——后续可合并条目照常一并进 run', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      for (const id of ['d1', 'q1', 'q2']) {
        await conv.receiveEnvelope(msg(CONV, id, '排队' + id, 'user', 'queue'), { fresh: true });
      }
      // 队头 d1 做成死信（inbox 残迹移除——cr-685 形态）
      fs.rmSync(path.join(ROOT, 'agents', 'alpha', 'sessions', CONV, 'inbox', 'd1.json'));
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      // 占门 + 合并批（q1,q2）= 两次调用；d1 无 run 轨迹
      expect(chatMessages).toHaveLength(2);
      const { rows } = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', CONV));
      expect(rows.some((r) => r.run === 'run-d1')).toBe(false);
      expect(rows.find((r) => r.requestId === 'q1')).toBeDefined();
      expect(rows.find((r) => r.requestId === 'q2')).toBeDefined();
      expect(conv.queue(CONV)).toHaveLength(0);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('inbound 分派事件合并：run meta 带 inboundRequestIds 复数键（配对表一次 run 绑 N 条）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const metas: Array<Record<string, unknown> | undefined> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { meta?: Record<string, unknown> }) => { metas.push(req.meta); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      for (const id of ['ib-1', 'ib-2']) {
        await conv.receiveEnvelope(makeEventEnvelope({
          uuid: CONV, requestId: id, to: 'alpha', origin: 'inbound', text: 'IM 消息 ' + id,
          payload: { meta: { inboundRequestId: 'pair-' + id } },
        }), { fresh: true });
      }
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(chatMessages).toHaveLength(2); // 占门 + 合并 run
      expect(metas[1]).toMatchObject({ inboundRequestIds: ['pair-ib-1', 'pair-ib-2'] });
      expect(metas[1]?.inboundRequestId).toBe('pair-ib-1'); // 单键保留（兼容读侧）
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  it('goal 轮（meta 带 goal-round 记账键）不合并——按轮计数不失准', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: string[] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      for (const [id, round] of [['g1', 1], ['g2', 2]] as const) {
        await conv.receiveEnvelope(makeEventEnvelope({
          uuid: CONV, requestId: id, to: 'alpha', origin: 'goal', text: 'goal 轮 ' + round,
          payload: { meta: { 'goal-round': round } },
        }), { fresh: true });
      }
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(started).toEqual(['run-m0', 'run-g1', 'run-g2']);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1576：同壳任务（cr-1396 E2 单形态——sender = 本壳自身）的完成回执面。
  // 旧链路假定回执由子壳回信携带（postReply → completion 标记 → notifyCompletion），
  // 但同壳任务 run 的 sender = 自身 → replyTargetOf 返 null（cr-638 自回环防线），
  // 回执从未发出：发起会话永远收不到「完成/失败」通知（2026-12-03 调研任务
  // LLM 超时 error 收束后父会话零回执实证——用户只能手动取回结果）。
  it('cr-1576：同壳任务带 replyConversation 收束 → 发起会话收到完成回执并开续跑轮', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const INIT = 'u-cr1576-init';
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a157600000001';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent' });
      // 任务信封：sender = 本壳自身（同壳任务形态）+ replyConversation = 发起会话
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1576', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(out).toBe('settled');
      // 发起会话：收到一条完成回执行 + 一轮面向用户的续跑 run
      // cr-1578：回执 = 事件行（context/event，与 job 回执同链——origin:'job'，
      // cr-1765 修订），不再是 sender=自身的 agent 消息行
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      const noticeRow = initRows.find((r) => r.requestId === 'subagent-done-t1576');
      expect(noticeRow).toMatchObject({ role: 'context', source: 'event', origin: 'job', delivery: 'steer' });
      // cr-2011 回执头身份 = 快照 name · 会话 uuid（无名只出 uuid）——同壳任务 sender = 本壳自身，不再是「[子 Agent alpha 完成]」
      expect(noticeRow?.content).toContain('[子 Agent ' + TASK + ' 完成]');
      expect(initRows.some((r) => r.role === 'agent' && r.requestId === 'subagent-done-t1576')).toBe(false);
      // 续跑轮真开了（任务 run + 发起会话 run = 两次模型调用），终稿行带 run 键
      expect(initRows.some((r) => r.agent_id === 'alpha' && typeof r.run === 'string')).toBe(true);
      expect(chatMessages).toHaveLength(2);
    } finally {
      await dispose(fibers);
    }
  }, 30_000);

  // cr-2011：回执头身份取快照 name（executor 角色名 / 自定义名）· 会话 uuid——多子并行时按头分得清谁是谁，
  // uuid 是续聊 / 取终稿的句柄；无名只出 uuid（上一用例）
  it('cr-2011：同壳任务快照带 name → 回执头「[子 Agent <name> · <uuid> 完成]」', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const INIT = 'u-cr2011-init';
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a201100000001';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent', name: 'v3-adjudicator' });
      expect(await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't2011', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '裁决', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true })).toBe('settled');
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      expect(initRows.find((r) => r.requestId === 'subagent-done-t2011')?.content).toContain('[子 Agent v3-adjudicator · ' + TASK + ' 完成]');
    } finally {
      await dispose(fibers);
    }
  }, 30_000);

  // cr-1970 验收跟进 M1：挂票子的完成通知归一到票——subagents 行读面命中（该 run 在票上追加过 update，
  // 收束态已由它投出）→ 不叠带终稿的完成回执；读面落空 → 照投。subagents 行缺席的形态即上一用例（cr-1576）。
  it('cr-1970 M1：同壳任务收束 → subagents.ticketUpdateNotified(子会话, runId) 命中则发起会话无完成回执行；落空照投', async () => {
    seedAgent('alpha');
    const { ctx, fibers, conv } = await bootTree('alpha');
    const asked: Array<[string, string]> = [];
    let verdict = true;
    const mockFiber = ctx.plugin({
      name: 'mock-subagents', apply(c: Context) { c.provide('subagents', { ticketUpdateNotified: (cid: string, run: string) => { asked.push([cid, run]); return verdict; } }); },
    } as never, undefined as never);
    fibers.push(mockFiber);
    await mockFiber;
    try {
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a197000000001';
      const INIT = 'u-cr1970m1-init';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent' });
      const task = (requestId: string) => makeEnvelope({ uuid: TASK, requestId, sender: 'alpha', to: 'alpha', kind: 'message', payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent', ticketId: 'tk-1' } } });
      expect(await conv.receiveEnvelope(task('t1970a'), { fresh: true })).toBe('settled');
      expect(asked).toEqual([[TASK, 'run-t1970a']]);
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT))).toBe(false); // 发起会话没被回执拉起
      verdict = false;
      expect(await conv.receiveEnvelope(task('t1970b'), { fresh: true })).toBe('settled');
      expect(asked).toEqual([[TASK, 'run-t1970a'], [TASK, 'run-t1970b']]);
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      expect(initRows.find((r) => r.requestId === 'subagent-done-t1970b')?.content).toContain('[子 Agent ' + TASK + ' 完成]');
      expect(initRows.some((r) => r.requestId === 'subagent-done-t1970a')).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 30_000);

  it('cr-1918/cr-1932：writeSessionSnapshot 合并语义——部分键补写不吃既有键（toolMode / deliverable / tools 原样保留；在场键覆盖）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      const S = '0198d2c1-7a2e-7d1e-9f0a-a191800000002';
      conv.writeSessionSnapshot(S, { origin: 'inbound', toolMode: 'tc-base', deliverable: { kind: 'result', via: 'submit' }, tools: ['fs-tools'], model: 'mock-1' });
      conv.writeSessionSnapshot(S, { tools: ['shell-tools'] }); // 判定会话 toolsOverride 同形：只带变化的键
      const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', S, 'session.json'), 'utf-8')) as Record<string, unknown>;
      expect(snap).toMatchObject({ origin: 'inbound', toolMode: 'tc-base', deliverable: { kind: 'result', via: 'submit' }, tools: ['shell-tools'], model: 'mock-1' });
      expect(snap).not.toHaveProperty('submit'); // cr-1918 快照 flag 退役（cr-1932）
      // cr-1936：会话级 deliverable 只对 inbound 来由固化——direct 首信带 meta.deliverable（归档整理轮
      // 事件形态）不钉进快照（真机实证：summary 契约被钉进 direct 会话 session.json 永久生效）
      const D = '0198d2c1-7a2e-7d1e-9f0a-a193600000001';
      await conv.receiveEnvelope(makeEnvelope({ uuid: D, requestId: 't1936', sender: 'user', to: 'alpha', kind: 'message',
        payload: { text: '整理', meta: { origin: 'direct', deliverable: { kind: 'summary', via: 'session_digest' } } } }), { fresh: true });
      const dsnap = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', D, 'session.json'), 'utf-8')) as Record<string, unknown>;
      expect(dsnap.origin).toBe('direct');
      expect(dsnap).not.toHaveProperty('deliverable');
      conv.writeSessionSnapshot(S, { origin: 'archive' } as never); // 非会话来由词：不落也不抹既有身份
      expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', S, 'session.json'), 'utf-8')).origin).toBe('inbound');
    } finally { await dispose(fibers); }
  });

  it('cr-1932（承 cr-1918）：任务会话的 submit 可见性经 discover 读会话身份（估算面可见、非任务会话不见）；未提交收束 → 回执带「未显式提交」、run-end 落 deliverable 回声无 submission；载体缺席 → 回执另一态 + carrierAbsent', async () => {
    seedAgent('alpha');
    const chatTools: string[][] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, chatTools);
    try {
      // 本树不装 ac-submit——按投递槽契约同形 mock（可见性谓词与 ac-submit 同源：读会话身份）
      ctx.tools.register({
        name: 'submit',
        discover: (f) => f.sessionOrigin === 'task' || f.sessionOrigin === 'subagent',
        execute: (args) => ({ ok: true, submit: { result: String(args.result ?? ''), status: 'completed' } }),
      });
      const INIT = 'u-cr1932-init';
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a193200000001';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent', tools: ['submit'] });
      expect(conv.toolDefs(TASK).names).toContain('submit'); // 估算面：会话身份是会话事实，三面同判
      expect(conv.toolDefs(INIT).names).not.toContain('submit');
      // mock 直接文本收束（不调 submit）
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1932a', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(out).toBe('settled');
      expect(chatTools[0]).toContain('submit'); // 任务 run 的真请求面
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      const notice = initRows.find((r) => r.requestId === 'subagent-done-t1932a');
      expect(notice?.content).toContain('[子任务未显式提交');
      expect(notice?.content).toContain('[回复 '); // 标注后仍带原终稿
      const taskRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', TASK)).rows as unknown as Array<Record<string, unknown>>;
      const end = taskRows.find((r) => r.type === 'run-end');
      expect(end).toMatchObject({ finish: 'completed', deliverable: { kind: 'result', via: 'submit' } }); // 契约回声
      expect(end).not.toHaveProperty('submission');
      // 载体缺席：任务会话但行集不含 submit（行未装）——不是「未提交」假阳性
      const TASK2 = '0198d2c1-7a2e-7d1e-9f0a-a193200000002';
      conv.writeSessionSnapshot(TASK2, { origin: 'subagent', tools: ['read'] });
      expect(conv.toolDefs(TASK2).names).not.toContain('submit');
      const out2 = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK2, requestId: 't1932b', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(out2).toBe('settled');
      const initRows2 = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      expect(initRows2.find((r) => r.requestId === 'subagent-done-t1932b')?.content).toContain('[子任务无提交面');
      const end2 = (readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', TASK2)).rows as unknown as Array<Record<string, unknown>>).find((r) => r.type === 'run-end');
      expect(end2).toMatchObject({ deliverable: { kind: 'result', via: 'submit', carrierAbsent: true } });
    } finally {
      await dispose(fibers);
    }
  }, 30_000);
  it('cr-1929：面上下文携带会话身份与 run meta——读 sessionOrigin 的 discover 三面同判；读 meta 的 run 门控工具只进真 run 面、不进估算面', async () => {
    seedAgent('alpha');
    const chatTools: string[][] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, chatTools);
    try {
      const seen: Array<{ sessionOrigin?: string; withMeta: boolean }> = [];
      ctx.tools.register({
        name: 'gate_by_session', description: '会话身份门控',
        discover: (f) => { seen.push({ sessionOrigin: f.sessionOrigin, withMeta: f.meta !== undefined }); return f.sessionOrigin === 'task'; },
        execute: () => ({ ok: true }),
      });
      ctx.tools.register({
        name: 'gate_by_meta', description: 'run meta 门控',
        discover: (f) => f.meta?.probe === true,
        execute: () => ({ ok: true }),
      });
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a192900000001';
      const INIT = 'u-cr1929-init';
      // 任务会话快照：会话身份 task + tools 覆写 rows（本树无 rowToolFace 桥，工具名直通行集）
      conv.writeSessionSnapshot(TASK, { origin: 'task', tools: ['gate_by_session', 'gate_by_meta'] });
      // 估算面：会话身份可读（task 会话见 gate_by_session）；run meta 缺席——run 门控工具
      // 不计估算面固定开销
      expect(conv.toolDefs(TASK).names).toContain('gate_by_session');
      expect(conv.toolDefs(TASK).names).not.toContain('gate_by_meta');
      expect(conv.toolDefs(INIT).names).not.toContain('gate_by_session');
      // 真 run：run meta（信封 payload.meta）透传到 discover
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1929', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行', replyConversation: INIT, meta: { origin: 'subagent', probe: true } },
      }), { fresh: true });
      expect(out).toBe('settled');
      expect(chatTools[0]).toContain('gate_by_session');
      expect(chatTools[0]).toContain('gate_by_meta');
      // 谓词确实读到了两事实（估算面无 meta / 真 run 带 meta）
      expect(seen.some((s) => s.sessionOrigin === 'task' && !s.withMeta)).toBe(true);
      expect(seen.some((s) => s.sessionOrigin === 'task' && s.withMeta)).toBe(true);
    } finally { await dispose(fibers); }
  }, 30_000);
  it('cr-1951：渐进暴露轴——只因 run meta 进面的工具不进 request.tools（拆延迟面，invoke ∈ 面才拆）；会话身份门控照旧投影；摘 invoke 行 = 载体照旧投影（降级）', async () => {
    seedAgent('alpha');
    const chatTools: string[][] = [];
    // 收束通知会在发起会话 INIT 上起对照 run（cr-1946 链跑）——按会话键过滤只看 TASK 的请求面
    const reqs: Array<{ cid?: string; tools?: string[]; deferred?: string[] }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, chatTools);
    try {
      const obsFiber = ctx.plugin({
        name: 'test-face-observer',
        apply(c: Context) {
          c.on('loop/before-run', (call: LoopRunCall, next: () => Promise<LoopRunResult>) => {
            reqs.push({ cid: call.request.conversationId, tools: call.request.tools, deferred: call.request.deferred });
            return next();
          });
        },
      } as never, undefined as never);
      fibers.push(obsFiber);
      // 最小 invoke 桩（真行住 ac-invoke——此处只验拆分语义）：discover tc-base
      const disposeInvoke = ctx.tools.register({ name: 'invoke', description: '渐进调用', discover: (f) => f.toolMode === 'tc-base', execute: () => ({ ok: true }) });
      ctx.tools.register({ name: 'gate_by_session', description: '会话身份门控', discover: (f) => f.sessionOrigin === 'task', execute: () => ({ ok: true }) });
      ctx.tools.register({ name: 'gate_by_meta', description: 'run meta 门控', discover: (f) => f.meta?.probe === true, execute: () => ({ ok: true }) });
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a195100000001';
      const INIT = 'u-cr1951-init';
      conv.writeSessionSnapshot(TASK, { origin: 'task', tools: ['invoke', 'gate_by_session', 'gate_by_meta'] });
      // 真 run（带 meta.probe）：gate_by_meta 被发现但拆进延迟面——会话身份门控的 gate_by_session 照旧投影
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1951a', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行', replyConversation: INIT, meta: { origin: 'subagent', probe: true } },
      }), { fresh: true });
      expect(out).toBe('settled');
      const taskReqs = (): Array<{ tools?: string[]; deferred?: string[] }> => reqs.filter((r) => r.cid === TASK).map(({ tools, deferred }) => ({ tools, deferred }));
      expect(taskReqs()[0]).toEqual({ tools: ['invoke', 'gate_by_session'], deferred: ['gate_by_meta'] });
      // 对照：无 run 事实的轮——无延迟面，request.tools 与契约轮逐字节一致（provider tools 数组 = 其规范化，KV cache 前缀命中）
      const out2 = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1951b', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '继续', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(out2).toBe('settled');
      expect(taskReqs()[1]).toEqual({ tools: ['invoke', 'gate_by_session'], deferred: undefined });
      expect(taskReqs()[1]!.tools).toEqual(taskReqs()[0]!.tools);
      // 摘 invoke 行（降级）：延迟面不拆、载体照旧进 tools 数组（前缀失效一次，不丢功能）
      disposeInvoke();
      const out3 = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1951c', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '再执行', replyConversation: INIT, meta: { origin: 'subagent', probe: true } },
      }), { fresh: true });
      expect(out3).toBe('settled');
      expect(taskReqs()[2]).toEqual({ tools: ['gate_by_session', 'gate_by_meta'], deferred: undefined });
    } finally { await dispose(fibers); }
  }, 30_000);
  it('cr-1576/cr-1578：同壳任务 error 收束 → 发起会话回执（事件行）携带失败文案（不再静默）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, new Error('LLM 响应超时（180s 无进展）'));
    try {
      const INIT = 'u-cr1576-err-init';
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a157600000002';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent' });
      // provider 恒抛（第 4 参 providerError）：任务 run error 收束、无终稿文本；
      // 续跑轮同样 error——只断言回执行本身
      const out = await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1576e', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true });
      expect(out).toBe('settled');
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      const noticeRow = initRows.find((r) => r.requestId === 'subagent-done-t1576e');
      expect(noticeRow?.content).toContain('[子 Agent ' + TASK + ' 运行出错]'); // cr-2011：收束态按 RUN_FINISH_LABEL，error 不写成「完成」
      expect(noticeRow?.content).toContain('[执行失败：LLM 响应超时');
    } finally {
      await dispose(fibers);
    }
  }, 30_000);
  // cr-1578：发起会话忙时到达的回执——steer 并入在途 run（与 job 回执同链：
  // 顺手读回执转发，省一次唤醒；journal inject 行 injectSource='event' + origin
  // 词（cr-1579），前端注入卡 kind 据此取图标——cr-1765 起词 = job）。
  it('cr-1578：发起会话在途 run 忙时回执到达 → steer 注入在途 run（injectSource=event, origin=job），不另开续跑轮', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    // 逐调用闸门（gates 参数）：仅第 1 次流调用（发起会话占门轮）挂起；任务 run 的
    // 流调用不挂（gates[1] 缺席）——单 gate 形态会把任务轮一起挂死（cr-1578 首写踩坑）
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages, undefined, [gate]);
    const started: string[] = [];
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const INIT = 'u-cr1578-busy-init';
      const TASK = '0198d2c1-7a2e-7d1e-9f0a-a157800000001';
      conv.writeSessionSnapshot(TASK, { origin: 'subagent' });
      // 发起会话先占门；任务 run 在自己的门跑完、收束点向发起会话投回执
      const first = conv.receiveEnvelope(msg(INIT, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      expect(await conv.receiveEnvelope(makeEnvelope({
        uuid: TASK, requestId: 't1578', sender: 'alpha', to: 'alpha', kind: 'message',
        payload: { text: '执行子任务', replyConversation: INIT, meta: { origin: 'subagent' } },
      }), { fresh: true })).toBe('settled');
      // 已 steer 并入在途 run：不入队、不开独立续跑 run（run-m0 仍在途——注入行
      // 要到其收束点才物化，账本断言放 release 之后）
      expect(conv.queue(INIT)).toHaveLength(0);
      expect(started.some((id) => id === 'run-subagent-done-t1578')).toBe(false);
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      const initRows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', INIT)).rows;
      // journal inject 行（cr-1579：injectSource='event' + origin 词）挂占门 run；始终无独立续跑 run
      expect(initRows.find((l) => (l as { type?: string }).type === 'inject' && l.requestId === 'subagent-done-t1578')).toMatchObject({ injectSource: 'event', origin: 'job', run: 'run-m0' });
      expect(started.some((id) => id === 'run-subagent-done-t1578')).toBe(false);
      // run 数 = 2（发起会话占门轮 run-m0 + 任务轮 run-t1578），回执没多开一轮；
      // 流调用数不等于 run 数——占门轮吸收 steer 注入后多跑一步是预期行为
      expect(started.filter((id) => id.startsWith('run-')).length).toBe(2);
      // 回执文本进了占门轮的上下文：吸收注入后的那一步模型输入可见（steer 即可见）
      expect(chatMessages.some((msgs) => msgs.some((m) => m.content.includes('[子 Agent ' + TASK + ' 完成]')))).toBe(true);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 30_000);
  it('cr-1560：归档整理轮（meta archive-review-request）不与群广播话语合并——各起独立 run，整理 run 守住授权键', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: Array<{ runId: string; meta?: Record<string, unknown> }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string; meta?: Record<string, unknown> }) => { started.push({ runId: req.runId ?? '', meta: req.meta }); });
    try {
      const first = conv.receiveEnvelope(msg(CONV, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      // 群广播话语（cr-1560 显式 queue）+ 归档整理请求（事件，run-settled 触发
      // 与群消息撞窗的形态）交替入队——修复前两者同组键 'x||' 会被并进同一 run
      for (const id of ['q1', 'ar-1', 'q2']) {
        await conv.receiveEnvelope(id === 'ar-1'
          ? makeEventEnvelope({
            uuid: CONV, requestId: id, to: 'alpha', origin: 'archive', text: '归档整理轮',
            payload: { meta: { origin: 'archive', 'archive-review-request': true } },
          })
          : makeEnvelope({ uuid: CONV, requestId: id, sender: 'beta', to: 'alpha', payload: { text: '群消息' + id, broadcast: true, delivery: 'queue' } }), { fresh: true });
      }
      expect(conv.queue(CONV)).toHaveLength(3);
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      // q1 独占一轮（下一条 ar-1 不可合并即停）；ar-1 独占整理轮；q2 独占
      expect(started.map((s) => s.runId)).toEqual(['run-m0', 'run-q1', 'run-ar-1', 'run-q2']);
      expect(chatMessages).toHaveLength(4);
      // 整理 run 的授权键在场（session_digest 守卫读 meta[archive-review-request]）
      expect(started.find((s) => s.runId === 'run-ar-1')?.meta).toMatchObject({ 'archive-review-request': true });
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1632 现场回放（01a24c1b）：restart_shell 兑现后新壳的「已重启」续跑轮在途时，boot
  // 自愈 archiveAll 的归档请求撞 busy 排队——续跑轮收束后链跑消费。整理轮首读的消息
  // 数组末条必须是归档指令（驱动行绑定：ac-ledger foldLlmReplay——此前请求行按落账
  // 时刻排进续跑轮轨迹之前，模型把上一终稿当对话末尾、不调 session_digest）。
  it('cr-1632：归档请求撞续跑轮 busy 排队 → 链跑消费的整理轮，消息数组末条 = 归档指令（不被在途轮轨迹压住）', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const started: string[] = [];
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, gate, undefined, undefined, chatMessages);
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    try {
      const C = 'u-cr1632-restart';
      // 新壳 boot 的「已重启」续跑注入（apps/shell/boot.ts restartedNoteDelivery 同形）——续跑轮占门
      const first = conv.receiveEnvelope(makeEventEnvelope({
        uuid: C, requestId: 'restarted-1', to: 'alpha', origin: 'mechanism', text: '壳已重启完成', delivery: 'steer',
      }), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      // archiveAll 自愈扫到本会话：requestArchive 同形——请求行落账 + 机制信 deliver（撞 busy → 排队）
      const ledger = ctx.get('ledger', false) as unknown as { deliverRow(uuid: string, roster: string[], kind: string, row: Record<string, unknown>): Promise<unknown> };
      await ledger.deliverRow(C, ['alpha'], 'user', {
        role: 'context', source: 'archive-review-request', content: '[归档整理] 请提交总结', label: '归档整理请求',
        agent_id: 'alpha', requestId: 'archive-run-1', uuid: C,
      });
      await conv.deliver('alpha', '[归档整理] 请提交总结', {
        origin: 'archive', conversationId: C, requestId: 'archive-run-1',
        meta: { origin: 'archive', 'archive-review-request': true },
      });
      expect(conv.queue(C)).toHaveLength(1); // 撞 busy → 排队
      expect(started).toEqual(['run-restarted-1']); // 整理轮未起跑（排队）
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(started).toEqual(['run-restarted-1', 'run-archive-run-1']); // 续跑轮收束后链跑消费，整理轮独占一轮
      // 整理轮（第 2 次 LLM 调用）所见消息数组：续跑轮终稿在前、归档指令 = 末条
      const review = chatMessages[1]!;
      expect(review.at(-2)?.content).toBe('[回复 <system-reminder>壳已重启完成</system-reminder>]');
      expect(review.at(-1)).toEqual({ role: 'user', content: '<system-reminder>[归档整理] 请提交总结</system-reminder>' });
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1634：deliver 撞 busy 排队——回执如实为 queued（此前映射 kind:'run' + 空 result，
  // 终稿取账本末行：send_agent wait=false 把「已排队」当「已投递并收到对方回复」）。
  it('cr-1634：deliver 撞 busy 排队 → outcome kind=queued（无 result 字段）；排队信照常消费', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { fibers, conv } = await bootTree('alpha', undefined, gate);
    try {
      const C = 'u-cr1634-queued';
      const first = conv.receiveEnvelope(msg(C, 'm0', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      const out = await conv.deliver('alpha', '排队问', { sender: 'user', conversationId: C, requestId: 'q1', delivery: 'queue', meta: { origin: 'direct' } });
      expect(out).toEqual({ kind: 'queued', handle: C + '~alpha' });
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', C)).rows;
      expect(rows.some((r) => r.requestId === 'reply-q1')).toBe(true); // 排队信链跑消费照常
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1858：轮间让位——链跑每轮收束点 await 发 conversation/turn-settled（门仍由本
  // run 持有、下一批未取）。mathematician~mathematician 12-18 现场：goal 续轮（after-run
  // 投轮 → busy 排队 → 链跑消费）把链跑占满整段目标期，只挂链尾 run-settled 的归档
  // 检测整段 starvation——19 轮 223k → 1.05M 撞模型硬上限 400，阈值 60k 零次触发。
  it('cr-1858：每轮收束点发 turn-settled（门仍持有、下一批未取）；收束点 deliver({priority}) 插队头——链跑下一轮先跑它、不另起 driveRun；链尾 run-settled 只发末次', async () => {
    seedAgent('alpha');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { ctx, fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, undefined, undefined, [gate]);
    const started: string[] = [];
    ctx.on('loop/run-started', (req: { runId?: string }) => { started.push(req.runId ?? ''); });
    const settledPoints: Array<{ run: string; busy: boolean; queued: string[]; outcome: unknown; queuedAfter: string[] }> = [];
    let startedAtDeliver: string[] = [];
    ctx.on('conversation/turn-settled', async (p: { agentId: string; conversationId: string; run: string }) => {
      const snapshot = { run: p.run, busy: conv.isBusy(), queued: conv.queue(p.conversationId).map((t) => t.id), outcome: undefined as unknown, queuedAfter: [] as string[] };
      settledPoints.push(snapshot);
      // 归档行同形：收束点触发 → 整理信 priority 投递（门仍持有 → busy 排队插队头）
      if (p.run === 'run-m1') {
        snapshot.outcome = await conv.deliver('alpha', '[归档整理] 请提交总结', {
          origin: 'archive', conversationId: p.conversationId, requestId: 'archive-run-p', priority: true,
          meta: { origin: 'archive', 'archive-review-request': true },
        });
        snapshot.queuedAfter = conv.queue(p.conversationId).map((t) => t.id);
        startedAtDeliver = [...started];
      }
    });
    const chainEnds: string[] = [];
    ctx.on('conversation/run-settled', (p: { run: string }) => { chainEnds.push(p.run); });
    try {
      const C = 'u-cr1858-yield';
      const first = conv.receiveEnvelope(msg(C, 'm1', '占门问'), { fresh: true });
      await new Promise((r) => setTimeout(r, 80));
      expect(conv.isBusy()).toBe(true);
      // goal 续轮同形：在途 run 的 after-run 投下一轮 → busy 排队
      expect(await conv.receiveEnvelope(makeEventEnvelope({ uuid: C, requestId: 'goal-2', to: 'alpha', origin: 'goal', text: '<goal_round>下一轮</goal_round>' }), { fresh: true })).toBe('queued');
      release();
      await first;
      for (let i = 0; i < 100 && conv.isBusy(); i++) await new Promise((r) => setTimeout(r, 50));
      // 起跑序：m1 → 整理轮（插队头）→ goal-2
      expect(started).toEqual(['run-m1', 'run-archive-run-p', 'run-goal-2']);
      // 收束点每轮一次（含末轮），时刻门仍持有；末轮 run-settled 只发一次
      expect(settledPoints.map((s) => s.run)).toEqual(['run-m1', 'run-archive-run-p', 'run-goal-2']);
      expect(settledPoints.every((s) => s.busy)).toBe(true);
      expect(settledPoints[0]?.queued).toEqual(['goal-2']); // 取下一批之前：队列原样
      expect(settledPoints[0]?.outcome).toMatchObject({ kind: 'queued' });
      expect(settledPoints[0]?.queuedAfter).toEqual(['archive-run-p', 'goal-2']); // 插队头
      expect(startedAtDeliver).toEqual(['run-m1']); // 未另起 driveRun
      expect(settledPoints[1]?.queued).toEqual(['goal-2']); // 整理轮跑完，goal-2 仍未取（归档行此刻落边界）
      expect(chainEnds).toEqual(['run-goal-2']);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', C)).rows;
      // 账本真序：整理轮终稿行先于 goal-2 终稿行
      const idxReview = rows.findIndex((r) => r.run === 'run-archive-run-p' && r.role === 'agent');
      const idxGoal = rows.findIndex((r) => r.run === 'run-goal-2' && r.role === 'agent');
      expect(idxReview).toBeGreaterThan(-1);
      expect(idxGoal).toBeGreaterThan(idxReview);
    } finally {
      release();
      await dispose(fibers);
    }
  }, 20_000);

  // cr-1636：不唤起的落账经 deliver 回执如实为 ledgered（此前并入 queued——
  // 「对方正忙，消息已入队」对 silent 便签撒谎：没有 run 会来处理它）。
  it('cr-1636：deliver silent 便签 → outcome kind=ledgered（非 queued、非 run）；账本有行、零 LLM 调用', async () => {
    seedAgent('alpha');
    const chatMessages: Array<Array<{ role: string; content: string }>> = [];
    const { fibers, conv } = await bootTree('alpha', undefined, undefined, undefined, undefined, chatMessages);
    try {
      const C = 'u-cr1636-silent';
      const out = await conv.deliver('alpha', '便签：记一下', { sender: 'user', conversationId: C, requestId: 'note-1', delivery: 'silent', meta: { origin: 'direct' } });
      expect(out).toEqual({ kind: 'ledgered', handle: C + '~alpha' });
      expect(chatMessages).toHaveLength(0);
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', C)).rows;
      expect(rows.some((r) => r.requestId === 'note-1' && r.content === '便签：记一下')).toBe(true); // 只落账
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});

// cr-1606 G7 执行面边界（superagent-tickets-plan.md §六 G7 / inbound-channel-plan.md §4.2 绑定键）：
// runMeta 是「投递信封自带机制键」的透明通道——inboundRequestId 只随 dispatch 投递的
// 信封到 worker run，让该 run 的 reply / dispatch 有入站来源可锚；不经 dispatch 的 run
//（WebUI 直聊 / timer 事件唤醒）其信封不带该键，runMeta 里也必然没有。
// 这里锁的是壳侧唯一的成形点（runMetaOf = 驱动信封 payload.meta，cr-1543 只加复数键）：
// 谁把它改成「按会话记住最近入站键 / 从会话快照补齐」的全局行为，下面两条负例即红。
describe('G7 执行面边界：runMeta 不含非本 run 来源的 inboundRequestId', () => {
  const DISPATCH_CONV = 'u-g7-dispatch';
  const WEBUI_CONV = 'u-g7-webui';
  const SELF_CONV = 'alpha~alpha';

  it('分派信封 → runMeta 带 inboundRequestId（正向基线）；WebUI 直聊 / timer 事件唤醒 → 不带', async () => {
    seedAgent('alpha');
    const started: Array<{ conversationId?: string; meta?: Record<string, unknown> }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha');
    ctx.on('loop/run-started', (req: { conversationId?: string; meta?: Record<string, unknown> }) => {
      started.push({ conversationId: req.conversationId, meta: req.meta });
    });
    try {
      // ① 分派形态（inbound 行 dispatchQueued / dispatchNew 同一信封形）：
      //    事件信封 + payload.meta.inboundRequestId
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: DISPATCH_CONV, requestId: 'g7-d1', to: 'alpha', origin: 'inbound', text: '派活任务',
        delivery: 'queue', payload: { meta: { inboundRequestId: 'qqb-g7-1' } },
      }), { fresh: true });
      // ② WebUI 直聊：话语信封，payload 无 meta
      await conv.receiveEnvelope(msg(WEBUI_CONV, 'g7-w1', 'WebUI 直聊'), { fresh: true });
      // ③ timer 唤醒：事件信封（timers 行形态），不带绑定键
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: SELF_CONV, requestId: 't-g7-1', to: 'alpha', origin: 'timer', text: '巡检前台',
      }), { fresh: true });

      expect(started.map((s) => s.conversationId)).toEqual([DISPATCH_CONV, WEBUI_CONV, SELF_CONV]);
      // 正向基线：绑定键（receiveEnvelope 已收束——runMeta 在 run 起步时成形）
      expect(started[0]!.meta).toMatchObject({ inboundRequestId: 'qqb-g7-1' });
      // 负向：worker run 的 runMeta 无绑定键（两种键位都在断言面——复数键是同链合并产物）
      for (const s of started.slice(1)) {
        expect(s.meta?.inboundRequestId).toBeUndefined();
        expect(s.meta?.inboundRequestIds).toBeUndefined();
      }
    } finally {
      await dispose(fibers);
    }
  }, 20_000);

  it('防回归：同会话先有分派 run，随后的 WebUI 直聊 run 不继承绑定键（键不落会话态）', async () => {
    seedAgent('alpha');
    const started: Array<{ conversationId?: string; meta?: Record<string, unknown> }> = [];
    const { ctx, fibers, conv } = await bootTree('alpha');
    ctx.on('loop/run-started', (req: { conversationId?: string; meta?: Record<string, unknown> }) => {
      started.push({ conversationId: req.conversationId, meta: req.meta });
    });
    try {
      await conv.receiveEnvelope(makeEventEnvelope({
        uuid: DISPATCH_CONV, requestId: 'g7-d2', to: 'alpha', origin: 'inbound', text: '派活任务',
        delivery: 'queue', payload: { meta: { inboundRequestId: 'qqb-g7-2' } },
      }), { fresh: true });
      // 同一会话的人在 WebUI 里追问：新 run 的信封不带键——绑定键不得从会话历史 /
      // 快照「顺延」（顺延会让 reply 发往旧的配对条目；宁漏不误是 §4.2 的既定裁决）
      await conv.receiveEnvelope(msg(DISPATCH_CONV, 'g7-w2', '同一会话里的人工追问'), { fresh: true });

      expect(started.map((s) => s.conversationId)).toEqual([DISPATCH_CONV, DISPATCH_CONV]);
      expect(started[0]!.meta).toMatchObject({ inboundRequestId: 'qqb-g7-2' });
      expect(started[1]!.meta?.inboundRequestId).toBeUndefined();
      expect(started[1]!.meta?.inboundRequestIds).toBeUndefined();
    } finally {
      await dispose(fibers);
    }
  }, 20_000);
});

// cr-1889（run-origin-vocabulary-plan）：缺省章退役——origin 只答「本轮为何存在」，
// 缺席不猜（loop 最后防线盖 mechanism + warn = 判无人）；会话身份经 sessionOrigin
// 独立透传，不再压过来由；话语投递 sender 必填；事件分流位不收话语词。
describe('cr-1889 run 成因缺省章退役（发信点显式 / 分流闸 / sessionOrigin 透传）', () => {
  const seen: Array<{ origin?: string; sessionOrigin?: string; source?: string }> = [];
  const collect = (ctx: Context) => {
    ctx.on('loop/after-run', (req: { agent?: string; origin?: string; sessionOrigin?: string; source?: string }) => {
      if (req.agent === 'alpha') seen.push({ origin: req.origin, sessionOrigin: req.sessionOrigin, source: req.source });
    });
  };

  it('分流闸：deliver 传话语词 origin=direct → throw、零信封出站、零行落账（类型面 @ts-expect-error 同锁）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await expect(conv.deliver('alpha', '用户发言', {
        // @ts-expect-error cr-1889 类型闸：DeliverOptions.origin 收窄为 EventOrigin——话语词 direct 编译即红
        origin: 'direct', conversationId: 'u-cr1889-gate', requestId: 'g-direct-1',
      })).rejects.toThrow(/不收话语词/);
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', 'u-cr1889-gate'))).toBe(false); // 零行落账
      const spy = vi.spyOn(conv, 'sendEnvelope').mockResolvedValue(undefined as never);
      try {
        await expect(conv.deliver('beta', '用户发言', {
          // @ts-expect-error 同上（跨壳路径也在分流前 throw）
          origin: 'direct', conversationId: 'alpha~beta', requestId: 'g-direct-2',
        })).rejects.toThrow(/不收话语词/);
        expect(spy).not.toHaveBeenCalled(); // 零信封出站
      } finally {
        spy.mockRestore();
      }
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('话语投递 sender 必填：缺席 → throw、零行落账（此前缺省猜 user）', async () => {
    seedAgent('alpha');
    const { fibers, conv } = await bootTree('alpha');
    try {
      await expect(conv.deliver('alpha', '无主发言', { conversationId: 'u-cr1889-nosender' }))
        .rejects.toThrow(/缺 sender/);
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', 'u-cr1889-nosender'))).toBe(false);
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('任务会话里 sender=user 发言（修 H1）：request.origin=direct、sessionOrigin=task 独立透传（不再被身份压顶）', async () => {
    seedAgent('alpha');
    seen.length = 0;
    const { ctx, fibers, conv } = await bootTree('alpha');
    collect(ctx);
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-c18890000001';
      conv.writeSessionSnapshot(SID, { origin: 'task' });
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'cr1889-op-1', sender: 'user', to: 'alpha', kind: 'message',
        payload: { text: '运营者介入', meta: { origin: 'direct' } },
      }), { fresh: true });
      expect(seen.at(-1)).toMatchObject({ origin: 'direct', sessionOrigin: 'task', source: 'user' });
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      expect((JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf-8')) as { origin?: string }).origin).toBe('task'); // 首见固化不被运营者发言改写
      const rows = readLedger(dir).rows;
      expect(rows.find((r) => (r as { type?: string }).type === 'run-end')?.origin).toBe('direct'); // run-end 行按本轮来由记账
      expect(rows.find((r) => r.requestId === 'reply-cr1889-op-1')?.delivered).toBe('final');
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('话语缺席 meta.origin（存量信封）：origin=mechanism（fail-closed）、sessionOrigin 缺席；用户轮终稿仍打 final', async () => {
    seedAgent('alpha');
    seen.length = 0;
    const { ctx, fibers, conv } = await bootTree('alpha');
    collect(ctx);
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-c18890000002';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'cr1889-absent-1', sender: 'agent', to: 'alpha', kind: 'message',
        payload: { text: '旧版委托轮' },
      }), { fresh: true });
      expect(seen.at(-1)).toMatchObject({ origin: 'mechanism', sessionOrigin: undefined, source: 'agent' });
      expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'session.json'))).toBe(false); // 缺席不是会话身份
      const rows = readLedger(path.join(ROOT, 'agents', 'alpha', 'sessions', SID)).rows;
      expect(rows.find((r) => (r as { type?: string }).type === 'run-end')?.origin).toBe('mechanism');
      expect(rows.filter((r) => r.role === 'agent' && r.run !== undefined).every((r) => r.delivered === undefined)).toBe(true); // 修 H3：委托轮终稿不打 final
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('WebUI 新建 singles 首信（meta.origin=direct）→ session.json.origin=direct；其后 timer 轮 sessionOrigin=direct、origin=timer', async () => {
    seedAgent('alpha');
    seen.length = 0;
    const { ctx, fibers, conv } = await bootTree('alpha');
    collect(ctx);
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-c18890000003';
      await conv.receiveEnvelope(makeEnvelope({
        uuid: SID, requestId: 'cr1889-single-1', sender: 'user', to: 'alpha', kind: 'message',
        payload: { text: '首信', meta: { origin: 'direct' } },
      }), { fresh: true });
      expect((JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', SID, 'session.json'), 'utf-8')) as { origin?: string }).origin).toBe('direct');
      expect(seen.at(-1)).toMatchObject({ origin: 'direct', sessionOrigin: 'direct', source: 'user' });
      await conv.receiveEnvelope(makeEventEnvelope({ uuid: SID, requestId: 'cr1889-timer-1', to: 'alpha', origin: 'timer', text: '定时轮' }), { fresh: true });
      expect(seen.at(-1)).toMatchObject({ origin: 'timer', sessionOrigin: 'direct', source: 'event' }); // 修 H6：身份随会话，不随本轮来由翻转
    } finally {
      await dispose(fibers);
    }
  }, 15_000);

  it('存量 session.json.origin=viewer 读侧兼容（修 H6）：sessionOrigin 归一为 direct；写侧不改写盘', async () => {
    seedAgent('alpha');
    seen.length = 0;
    const { ctx, fibers, conv } = await bootTree('alpha');
    collect(ctx);
    try {
      const SID = '0198b2c1-7a2e-7d1e-9f0a-c18890000004';
      // 存量盘面形态（旧词）——直写文件模拟 cr-1889 前首见固化的 session.json
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', SID);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ origin: 'viewer', recordedAt: new Date().toISOString() }));
      await conv.receiveEnvelope(makeEventEnvelope({ uuid: SID, requestId: 'cr1889-legacy-1', to: 'alpha', origin: 'timer', text: '定时轮' }), { fresh: true });
      expect(seen.at(-1)).toMatchObject({ origin: 'timer', sessionOrigin: 'direct' });
      expect((JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf-8')) as { origin?: string }).origin).toBe('viewer'); // 事件轮不触快照重写（读侧兼容即可）
    } finally {
      await dispose(fibers);
    }
  }, 15_000);
});
