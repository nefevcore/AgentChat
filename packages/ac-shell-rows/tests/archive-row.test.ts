// ============================================================
// archive 行单测（注入驱动 / 结构化提交）——
// ① 触发检测（注册式——token 阈值缺省 + run-count 扩展注册）→ 机制信
//   deliver 唤醒整理轮（注入行落账）→ digest 捞取 → 摘要行 + 边界；
// ② 结构化提交闭环：摘要注入行全文 = digest 参数；compaction 事件无 summary；
// ③ 无提交退化：Agent 不调 digest → 边界照落、摘要行缺席、回放头沿用上一代；
// ④ 载体守卫：整理轮形态 submit / 非整理轮 = 自主形态——闸拒绝无副作用（详见文末 describe）；
// ⑤ fs 无关性 + 存量兼容（v2 事件摘要代回放头不回退）；
// ⑥ 逐会话归档面 + 二次压缩（逻辑代叠加 + 物理解耦）——触发按会话，无批量面。
// ⑦ uuid 形会话进归档——触发面不按会话键设门（同壳任务 / singles 是主形态）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Context, Service } from '@agentchat/cordis';
import { ArchiveShellService, makeArchiveRow } from '../src/archive.ts';
import { makeSessionDigestRow } from '../src/session-digest.ts'; // 整理轮载体独立能力行
import { makeLedgerRow, readLedger, readDomainFacts, foldSession, foldDigestOf, ARCHIVE_SUMMARY_SOURCE, ARCHIVE_REVIEW_REQUEST_SOURCE, LedgerService } from 'ac-ledger';
import { replayProjection, replayTokensFor } from 'ac-archive-core';
import * as toolsRow from 'ac-tools';
import { makeShimsRow } from '../src/shims.ts';

const ROOT = path.join('sandbox', 'test-archive-' + process.pid);
/** 整理轮 run meta（投递槽）：机制标记 + 投递契约——守卫 / discover / loop 收束同读 deliverable */
const REVIEW_META: Record<string, unknown> = { 'archive-review-request': true, deliverable: { kind: 'summary', via: 'session_digest', stop: true } };
/** 真身 loop 同形：工具结果 submit 键 → 盖 via → run-end 行随行事实 */
const reviewFactsOf = (meta: Record<string, unknown> | undefined, r: unknown): Record<string, unknown> => {
  const sub = (r as { ok?: boolean; submit?: Record<string, unknown> }).ok === true ? (r as { submit?: Record<string, unknown> }).submit : undefined;
  return {
    ...(sub !== undefined ? { submission: { ...sub, via: 'session_digest' } } : {}),
    ...(meta?.deliverable !== undefined ? { deliverable: meta.deliverable } : {}),
  };
};
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** 段注册面桩：session-digest 行注册 GUIDELINES_DIGEST 段（行 inject agentLoop——缺席即行不激活） */
class StubAgentLoopService extends Service {
  readonly sections = new Map<string, { name: string; text: (request: { agent?: string; conversationId?: string; tools?: string[] }) => string }>();
  constructor(ctx: Context) { super(ctx, 'agentLoop'); }
  registerPromptSection(section: { name: string; text: (request: { agent?: string; conversationId?: string; tools?: string[] }) => string }) {
    this.sections.set(section.name, section);
    this.ctx.fiber.effect(() => () => { this.sections.delete(section.name); }, 'agentLoop.registerPromptSection(' + section.name + ')');
  }
}

/**
 * 最小壳环境：ledger + conversation stub（deliver 接口契约——archive 行
 * 唯一依赖面；真身链 agent-loop/llm 归 conversation 行自测）。stub 的
 * deliver 模拟压缩轮：机制信落 context 行 + run 事实（可选 session_digest
 * 调用对）+ run-end + 收束点 turn-settled（真身 driveRun 每轮收束点
 * await 发——整理轮自身的收束点兑现编排收尾 settleReview），再回执。
 */
interface DeliverOptions { conversationId?: string; requestId?: string; origin?: string; sender?: string; meta?: Record<string, unknown>; priority?: boolean }
type DeliverFn = (agentId: string, inbound: string, options?: DeliverOptions) => Promise<unknown>;

interface StubSetup {
  deliver: DeliverFn;
  /** 模拟整理轮内 Agent 是否调 session_digest；文本 = digest 参数 */
  digestText: string | null;
  /** 整理轮 runId 纪录（断言面） */
  seenRunIds: string[];
  /** 整理信 priority 位纪录（断言面：收束点触发 = 插队头） */
  seenPriorities: Array<boolean | undefined>;
  /** 会话生效模型（stub 暴露 conversation.modelRefFor——archive 行按模型解析窗口；缺省不暴露 = 模型不可辨 → 不钳） */
  modelRef?: { provider?: string; model: string };
  /** 连接池原值（注册 config-stub 服务暴露 get('llmProviders')——手配 contextWindow 来源；缺省无 config 服务） */
  pool?: Record<string, unknown>;
  /** 不装 session-digest 能力行（载体缺席降级：archive precheck 跳过整理轮） */
  noDigestRow?: boolean;
  /** 不装 archive 骨架行（自主形态的载体缺席面——session-digest 行可独立装载） */
  noArchiveRow?: boolean;
}

async function bootShellRows(agentId: string, setup: Partial<StubSetup> = {}) {
  const ctx = new Context();
  const f0 = ctx.plugin(toolsRow as unknown as Parameters<typeof ctx.plugin>[0]);
  const f1 = ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId }));
  const fLoop = ctx.plugin(class extends StubAgentLoopService { constructor(c: Context) { super(c); } });
  // 首代整理轮不提交 digest 不落边界——缺省壳提交一段总结，让「触发 → 归档」
  // 形态的用例（估算 / 字节 / 滞回 / 回收 / 预算）仍以 compaction 落代为信号；
  // 测「无提交退化」的用例显式传 digestText: null
  const stub: StubSetup = { deliver: async () => undefined, digestText: '缺省整理轮总结。', seenRunIds: [], seenPriorities: [], ...setup };
  const f3 = ctx.plugin({
    name: 'conversation-stub',
    inject: ['ledger'],
    apply(c: Context) {
      c.plugin(class extends Service {
        constructor(cc: Context) { super(cc, 'conversation'); }
        // 模型读面按 setup 暴露（缺省缺席——真身 conversation 行之外的 stub 无模型知识）
        modelRefFor = setup.modelRef !== undefined ? (_id: string) => setup.modelRef : undefined;
        deliver = async (agentId: string, inbound: string, options?: DeliverOptions) => {
          stub.seenRunIds.push(options?.requestId ?? "");
          stub.seenPriorities.push(options?.priority);
          const uuid = options?.conversationId ?? "";
          if (uuid === "") return { kind: 'sent', handle: '' };
          const runId = 'run-' + (options?.requestId ?? 'local');
          // 事件信落账（inboundRowOf 同形：context + event——按 origin 判）
          if (options?.origin !== undefined) {
            await c.ledger.deliverRow(uuid, [agentId], 'user', {
              role: 'context', source: 'event', content: inbound, agent_id: agentId, requestId: options?.requestId ?? 'x', uuid,
            });
          }
          // 模拟整理轮内 Agent 调 session_digest（真工具链：守卫 → 观察面 →
          // ledger 结果事件行；runId/toolCallId 在场 = after-execute 落账面）。
          // meta 透传走真身链（deliver.meta → LoopRunRequest.meta
          // → ToolCall.meta）——守卫按 meta 判定整理轮，stub 同样把投递 meta
          // 带进子调用，与真身链一致。
          let facts: Record<string, unknown> = {};
          if (stub.digestText !== null) {
            const tools = c.get('tools') as unknown as {
              execute(call: { name: string; args: Record<string, unknown>; agentId?: string; conversationId?: string; runId?: string; toolCallId?: string; meta?: Record<string, unknown> }): Promise<unknown>;
            };
            // 真身链同形（投递槽）：工具只返 submit 键，loop 盖 via、run-end 行落 submission + deliverable
            const r = await tools.execute({ name: 'session_digest', args: { text: stub.digestText }, agentId, conversationId: uuid, runId, toolCallId: 'tc-digest-1', ...(options?.meta !== undefined ? { meta: options.meta } : {}) });
            facts = reviewFactsOf(options?.meta, r);
          }
          await c.ledger.settleRun(uuid, [agentId], 'user', {
            role: 'agent', content: '整理完成', agent_id: agentId, requestId: 'reply-' + (options?.requestId ?? 'x'), uuid, run: runId,
          }, runId, 'completed', facts as never);
          await c.parallel('conversation/turn-settled', { agentId, conversationId: uuid, run: runId });
          return { kind: 'run', result: { text: '整理完成', finish: 'completed' } };
        };
      });
    },
  });
  // 连接池 config-stub（setup.pool 在场才注册——archive 行经 ctx.get('config') 读手配 contextWindow）
  const f3b = setup.pool !== undefined
    ? ctx.plugin({
        name: 'config-stub',
        apply(c: Context) {
          c.plugin(class extends Service {
            constructor(cc: Context) { super(cc, 'config'); }
            get = <T,>(key: string): T | undefined => (key === 'llmProviders' ? setup.pool as T : undefined);
          });
        },
      })
    : undefined;
  const f4 = setup.noArchiveRow === true ? undefined : ctx.plugin(makeArchiveRow({ dataRoot: ROOT, agentId }));
  // session_digest 载体住独立能力行（archive 骨架行零工具面）——缺省壳装上
  const f5 = setup.noDigestRow === true ? undefined : ctx.plugin(makeSessionDigestRow());
  await Promise.all([f1, fLoop, f3, f4, ...(f3b !== undefined ? [f3b] : []), ...(f5 !== undefined ? [f5] : [])].filter((x) => x !== undefined));
  const conv = ctx.get('conversation') as unknown as { deliver: DeliverFn };
  return {
    ctx,
    ledger: ctx.ledger,
    archive: (ctx as unknown as { archive: ArchiveShellService }).archive,
    conversation: conv,
    stub,
    loop: (ctx as unknown as { agentLoop: StubAgentLoopService }).agentLoop,
    async dispose() {
      for (const f of [f5, f4, f3, f3b, fLoop, f1, f0].reverse()) { if (f !== undefined) await f.dispose(); }
    },
  };
}
function seedAgent(id: string, settings?: Record<string, unknown>) {
  const dir = path.join(ROOT, 'agents', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ id, model: 'mock', ...(settings !== undefined ? { settings } : {}) }), 'utf-8');
  // settings 按插件单元拆文件（生产 writePluginConfig →
  // agents/<id>/<unit>.json）。archive 行读单元文件 archive.json 本体，
  // 不读 config.json（config 已入 RESERVED_UNIT_NAMES）。
  const archiveUnit = (settings as { archive?: unknown } | undefined)?.archive;
  if (archiveUnit !== undefined) {
    fs.writeFileSync(path.join(dir, 'archive.json'), JSON.stringify(archiveUnit), 'utf-8');
  }
}

/** 直落 N 行大内容（超阈值——每行 ~500 token × N）。offset：requestId 偏移
 *  （同会话多次 seed 须错开——writer admission 幂等按键去重，同键第二次不落行） */
async function seedBulkyConversation(ledger: LedgerService, uuid: string, agentId: string, rows: number, offset = 0) {
  const big = 'x'.repeat(2000);
  for (let i = 0; i < rows; i++) {
    await ledger.deliverRow(uuid, [agentId, 'user'], 'user', {
      role: 'agent',
      content: i % 2 === 0 ? big : '回复 ' + i,
      agent_id: i % 2 === 0 ? agentId : 'user',
      requestId: 'seed-' + (offset + i),
      uuid,
    });
  }
}

describe('archive 行', () => {
  it('V1 结构化提交闭环：摘要注入行全文 = digest 参数；compaction 事件无 summary 字段', async () => {
    seedAgent('alpha', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('alpha', { digestText: '此前会话的关键决策与结论……待办：X。' });
    try {
      await seedBulkyConversation(h.ledger, 'user~alpha', 'alpha', 6);
      await h.archive.requestArchive('user~alpha');
      const dir = path.join(ROOT, 'agents', 'alpha', 'sessions', 'user~alpha');
      const after = readLedger(dir);
      // 请求注入行随压缩边界出清（§2.3：机制请求非会话事实——进归档段可回查）
      const segTextAll = fs.readdirSync(path.join(dir, 'archive'))
        .filter((n) => n.startsWith('history_'))
        .map((n) => {
          const raw = fs.readFileSync(path.join(dir, 'archive', n));
          return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
        })
        .join('\n');
      expect(segTextAll.includes('archive-review-request')).toBe(true);
      // 请求行正文自带载体声明——冻结前缀不吃 run meta（system 稳定），载体可见性归机制入站指令
      // 两形态指路——载体恒可见直接在列表 / 程序化 SDK 桥
      // 账本行是 JSON 文本——引号以 \" 形在场，正则两面兼容
      expect(segTextAll).not.toMatch(/invoke\(\{ name: \\?"session_digest\\?"/);
      expect(segTextAll).toContain('session_digest({ text })');
      expect(segTextAll).toContain('tools.session_digest');
      // 摘要注入行在场（新代头部事实——留主日志）
      const sumRow = after.rows.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined;
      expect(sumRow?.content).toBe('此前会话的关键决策与结论……待办：X。');
      // compaction 事件不带 summary（单一事实源裁决）
      const cmp = after.rows.find((r) => (r as { type?: string }).type === 'compaction') as { summary?: string } | undefined;
      expect(cmp?.summary).toBeUndefined();
      // 回放头 = 摘要行（foldDigestOf 单源置首）
      const fold = foldSession(ROOT, 'user~alpha', [dir]);
      expect(foldDigestOf(fold)).toBe('此前会话的关键决策与结论……待办：X。');
      const hist = h.ledger.historyMessagesFor('user~alpha');
      const sysHead = hist.find((m) => m.role === 'system');
      expect(sysHead).toBeUndefined(); // 摘要行本体走 user 通道（wrapper），不叠 system 头
      expect(hist.some((m) => m.role === 'user' && m.content.includes('此前会话的关键决策'))).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('V2 无提交退化：首代不调 digest → 不落边界（无上一代摘要可沿用 = 失忆出清）；有上一代摘要 → 边界照落、摘要行缺席、回放头沿用上一代', async () => {
    seedAgent('beta', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('beta', { digestText: '第一代整理轮提交的总结。' });
    try {
      await seedBulkyConversation(h.ledger, 'user~beta', 'beta', 6);
      // 首代：不提交 digest → 不落边界
      (h.stub as { digestText: string | null }).digestText = null;
      const completed: Array<{ conversationId: string; archived: number }> = [];
      h.ctx.on('archive/completed', (p) => { completed.push(p); });
      await h.archive.requestArchive('user~beta');
      const dir = path.join(ROOT, 'agents', 'beta', 'sessions', 'user~beta');
      expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction')).toEqual([]);
      expect(completed).toEqual([{ agentId: 'beta', conversationId: 'user~beta', archived: 0, reason: 'no-summary' }]);
      // 首代正常提交 → 边界 + 摘要行（空转已进冷却——清锚，走完整编排）
      (h.archive as unknown as { lastCompactionAt: Map<string, number> }).lastCompactionAt.delete('user~beta');
      (h.stub as { digestText: string | null }).digestText = '第一代整理轮提交的总结。';
      await h.archive.requestArchive('user~beta');

      const gen1 = readLedger(dir).rows;
      expect(gen1.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(foldDigestOf(foldSession(ROOT, 'user~beta', [dir]))).toBe('第一代整理轮提交的总结。');
      // 二代：再超阈、不提交 → 边界照落（回放头沿用第一代）
      await seedBulkyConversation(h.ledger, 'user~beta', 'beta', 6, 100);
      (h.archive as unknown as { lastCompactionAt: Map<string, number> }).lastCompactionAt.delete('user~beta');
      (h.stub as { digestText: string | null }).digestText = null;
      await h.archive.requestArchive('user~beta');
      const gen2 = readLedger(dir).rows;      expect(gen2.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(2);
      // 摘要行未增（前代摘要行可能随回收搬进归档段；只断言回放头）
      expect(gen2.filter((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE && (r.seq ?? 0) > 0).every((r) => r.content === '第一代整理轮提交的总结。')).toBe(true);
      expect(foldDigestOf(foldSession(ROOT, 'user~beta', [dir]))).toBe('第一代整理轮提交的总结。'); // 沿用
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('V4 载体守卫：非整理轮调用 = 自主形态——空账本由可行性前置拒绝、无副作用（总结无处落，不给假回执）；最小上下文闸已退役（cr-2177）', async () => {
    seedAgent('gamma', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('gamma');
    try {
      // 无 meta 标记（非整理轮 run）→ 自主形态：账本无行 → archiveAndRebuild 对空账本直接
      // 返回、总结无处落——前置拒绝。非整理轮调用是合法的自主压缩入口，是否值得压归 Agent 判断
      const completed: unknown[] = [];
      h.ctx.on('archive/completed', (p) => { completed.push(p); });
      const toolsSvc = h.ctx.get('tools') as unknown as { execute(call: { name: string; args: Record<string, unknown>; conversationId?: string; meta?: Record<string, unknown> }): Promise<unknown> };
      const out = await toolsSvc.execute({ name: 'session_digest', args: { text: '不该被收' }, conversationId: 'user~gamma' });
      expect((out as { ok: boolean }).ok).toBe(false);
      expect((out as { submit?: unknown }).submit).toBeUndefined();
      expect(String((out as { error?: string }).error)).toContain('账本为空');
      expect(completed).toEqual([]); // 无副作用：未落边界、未广播
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('载体缺席降级：session-digest 能力行未装 → requestArchive 跳过整理轮（不投递）直接落边界，无摘要行', async () => {
    seedAgent('nod1932', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const seenRunIds: string[] = [];
    const h = await bootShellRows('nod1932', { noDigestRow: true, seenRunIds });
    try {
      const uuid = 'user~nod1932';
      await seedBulkyConversation(h.ledger, uuid, 'nod1932', 6);
      await h.archive.requestArchive(uuid);
      expect(seenRunIds).toEqual([]); // 不白发一轮 token
      const dir = path.join(ROOT, 'agents', 'nod1932', 'sessions', uuid);
      expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(readLedger(dir).rows.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)).toBeUndefined();
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBeNull();
    } finally { await h.dispose(); }
  }, 20_000);

  it('判定会话受限工具面：session_digest 由独立能力行注册（archive 骨架行零工具面），两形态语义（整理轮 submit 放行 / 普通轮 = 自主形态，空账本 → 前置拒绝）', async () => {
    seedAgent('recep1914', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('recep1914');
    try {
      const toolsSvc = h.ctx.get('tools') as unknown as {
        list(): Array<{ name: string }>;
        execute(call: { name: string; args: Record<string, unknown>; conversationId?: string; meta?: Record<string, unknown> }): Promise<unknown>;
      };
      expect(toolsSvc.list().map((t) => t.name)).toContain('session_digest');
      const uuid = 'reception/sessions/01a224ab-0000-7000-8000-000000000000';
      const ok = await toolsSvc.execute({ name: 'session_digest', args: { text: '判定会话归档总结。' }, conversationId: uuid, meta: REVIEW_META });
      expect((ok as { ok: boolean }).ok).toBe(true);
      expect((ok as { submit?: unknown }).submit).toEqual({ result: '判定会话归档总结。', status: 'completed' });
      // 无 meta = 自主形态：判定会话账本为空 → 可行性前置拒绝（裁决 ④：会话类型不特判）
      const bad = await toolsSvc.execute({ name: 'session_digest', args: { text: '普通轮自主压缩。' }, conversationId: uuid });
      expect((bad as { ok: boolean }).ok).toBe(false);
      expect(String((bad as { error?: string }).error)).toContain('账本为空');
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('回执去精炼引导：整理轮内超长提交 → 回执恒为已收录，不带「偏长 / 更精炼」提示', async () => {
    seedAgent('upsilon', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('upsilon');
    try {
      const toolsSvc = h.ctx.get('tools') as unknown as { execute(call: { name: string; args: Record<string, unknown>; conversationId?: string; meta?: Record<string, unknown> }): Promise<unknown> };
      // 远超 4k 建议篇幅的总结：回执不带精炼 note（篇幅不作建议值）
      const out = await toolsSvc.execute({ name: 'session_digest', args: { text: '轨迹细节。'.repeat(4000) }, conversationId: 'user~upsilon', meta: REVIEW_META });
      expect((out as { ok: boolean }).ok).toBe(true);
      expect(out).toMatchObject({ ok: true, submit: { status: 'completed' } }); // 回执 = 投递槽 submit 键，不带精炼提示
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('幽灵指令：授权随 run meta 生灭——meta 在场放行、缺席拒绝（与 pending 时间窗解耦）', async () => {
    // 授权面 = run meta（整理轮标记），与 pending 时间窗解耦：归档轮收束后
    // 注入行仍留在账本，后续轮次（如定时轮）读到它调 session_digest 时
    // pending 已清；反之时间窗内任意 run 误调也该拒。带标记的 run 放行
    // （哪怕会话无 pending），不带标记的 run 拒绝（哪怕 pending 还在）。
    seedAgent('kappa1480', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('kappa1480');
    try {
      const toolsSvc = h.ctx.get('tools') as unknown as { execute(call: { name: string; args: Record<string, unknown>; conversationId?: string; meta?: Record<string, unknown> }): Promise<unknown> };
      // 正向：整理轮形态（meta 带投递契约 deliverable.via）→ 放行
      const ok = await toolsSvc.execute({ name: 'session_digest', args: { text: '整理轮总结。' }, conversationId: 'user~kappa1480', meta: REVIEW_META });
      expect((ok as { ok: boolean }).ok).toBe(true);
      // 反向：同会话同拍、无 meta 的普通 run 不是整理轮形态——走自主形态，本会话账本为空
      // → 可行性前置拒绝；若账本有内容则真的压缩（合法自主入口，与整理轮授权无关）
      const bad = await toolsSvc.execute({ name: 'session_digest', args: { text: '普通轮自主压缩。' }, conversationId: 'user~kappa1480' });
      expect((bad as { ok: boolean }).ok).toBe(false);
      expect(String((bad as { error?: string }).error)).toContain('账本为空');
      expect((bad as { submit?: unknown }).submit).toBeUndefined();
    } finally {
      await h.dispose();
    }
  }, 10_000);


  it('归档预算读 v3 单元文件 archive.json——config.json 的 settings.archive 不作为预算来源', async () => {
    // 反例设计（区分读哪个文件的必要性）：
    //   config.json  = 阈值 100 万（若被读则【不触发】）
    //   archive.json = 阈值 100（v3 单元文件，若被读则【触发】）
    seedAgent('zeta', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5 } });
    const dir = path.join(ROOT, 'agents', 'zeta');
    // v3 单元文件（seedAgent 已按 settings.archive 写了一份 1M——此处覆盖为自会话键）
    fs.writeFileSync(path.join(dir, 'archive.json'), JSON.stringify({
      maxSelfContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03,
    }), 'utf-8');
    const h = await bootShellRows('zeta');
    try {
      // 直取预算面（private 仅编译期可见；运行时可达）——判断读的是哪个文件：
      //   config.json.settings.archive.maxContextTokens = 1,000,000
      //   archive.json.maxSelfContextTokens            = 100      （v3 单元文件）
      const budgetsOf = (h.archive as unknown as {
        budgetsFor(uuid: string): { maxContextTokens: number; archiveTokenRatio: number };
      }).budgetsFor.bind(h.archive);
      expect(budgetsOf('zeta~zeta').maxContextTokens).toBe(100);
      // 非自会话桶读同一单元文件的 maxContextTokens（未设 ⟹ 行缺省，不是 100）
      expect(budgetsOf('user~zeta').maxContextTokens).toBe(1_000_000);
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('归档预算读 v3 单元文件 archive.json——config.json 的 settings.archive 不作为预算来源', async () => {
    // 反例设计（区分读哪个文件的必要性）：
    //   config.json  = 阈值 100 万（若被读则【不触发】）
    //   archive.json = 阈值 100（v3 单元文件，若被读则【触发】）
    seedAgent('zeta', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5 } });
    const dir = path.join(ROOT, 'agents', 'zeta');
    // v3 单元文件（seedAgent 已按 settings.archive 写了一份 1M——此处覆盖为自会话键）
    fs.writeFileSync(path.join(dir, 'archive.json'), JSON.stringify({
      maxSelfContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03,
    }), 'utf-8');
    const h = await bootShellRows('zeta');
    try {
      const budgetsOf = (h.archive as unknown as {
        budgetsFor(uuid: string): { maxContextTokens: number; archiveTokenRatio: number };
      }).budgetsFor.bind(h.archive);
      expect(budgetsOf('zeta~zeta').maxContextTokens).toBe(100);
      // 非自会话桶读同一单元文件的 maxContextTokens（未设 ⟹ 行缺省，不是 100）
      expect(budgetsOf('user~zeta').maxContextTokens).toBe(1_000_000);
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('群成员流（gid~member）吃 maxGroupContextTokens 档——Agent 层 → 全局层（ctx.config）→ 档缺省 12 万；触发判定同预算', async () => {
    seedAgent('theta', { archive: { maxContextTokens: 1_000_000 } });
    // 群名册（GroupShim 读 meta/groups/<gid>/group.json）
    fs.mkdirSync(path.join(ROOT, 'meta', 'groups', 'g-th'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'groups', 'g-th', 'group.json'), JSON.stringify({ id: 'g-th', name: 'T', members: ['theta', 'iota'], createdAt: 1 }), 'utf-8');
    // 全局层 config.json settings.archive（ctx.config 读面——壳骨架 config 行同源）
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ settings: { archive: { maxGroupContextTokens: 70_000 } } }), 'utf-8');
    const h = await bootShellRows('theta');
    const f5 = h.ctx.plugin(makeShimsRow(ROOT)); // 壳侧 group 垫片（登记面）
    const f6 = h.ctx.plugin({
      name: 'config-stub',
      apply(c: Context) {
        c.plugin(class extends Service {
          constructor(cc: Context) { super(cc, 'config'); }
          get<T>(key: string): T | undefined {
            const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf-8')) as { settings?: Record<string, unknown> };
            return (cfg.settings as T | undefined);
          }
        });
      },
    });
    await Promise.all([f5, f6]);
    try {
      const budgetsOf = (h.archive as unknown as {
        budgetsFor(uuid: string): { maxContextTokens: number };
      }).budgetsFor.bind(h.archive);
      // 群成员流：全局层档键 7 万（不是 maxContextTokens 的 100 万，也不是档缺省 12 万）
      expect(budgetsOf('g-th~theta').maxContextTokens).toBe(70_000);
      // 非成员流同形键（a~b 对桶——左段不在册）不吃群档
      expect(budgetsOf('user~theta').maxContextTokens).toBe(1_000_000);
      // Agent 层档键压过全局层
      fs.writeFileSync(path.join(ROOT, 'agents', 'theta', 'archive.json'), JSON.stringify({ maxContextTokens: 1_000_000, maxGroupContextTokens: 50_000 }), 'utf-8');
      expect(budgetsOf('g-th~theta').maxContextTokens).toBe(50_000);
      // 触发判定走同一预算：阈值 = 5 万 × 0.5 = 2.5 万 → 6 行大内容（~3K token）不触发；
      // 档缺省路径（撤两档案键）12 万 × 0.5 = 6 万亦不触发——此处只锁「读的是哪一层」
      await seedBulkyConversation(h.ledger, 'g-th~theta', 'theta', 6);
      await h.archive.maybeArchive('g-th~theta');
      expect(readLedger(path.join(ROOT, 'agents', 'theta', 'sessions', 'g-th~theta')).rows.some((r) => (r as { type?: string }).type === 'compaction')).toBe(false);
    } finally {
      await f6.dispose();
      await f5.dispose();
      await h.dispose();
    }
  }, 20_000);

  it('会话级预算住 conv-settings 域（meta/conv-settings/<会话键>.json archiveMaxContextTokens）——压过自会话桶与 per-Agent 面，未覆盖会话沿 per-Agent 面', async () => {
    seedAgent('eta', { archive: { maxContextTokens: 1_000_000, maxSelfContextTokens: 100 } });
    // 会话级覆盖落 conv-settings（与判定者 Agent 无关——接待会话换 agent 不失效）
    const csDir = path.join(ROOT, 'meta', 'conv-settings');
    fs.mkdirSync(csDir, { recursive: true });
    fs.writeFileSync(path.join(csDir, 'user~eta.json'), JSON.stringify({ archiveMaxContextTokens: '2000' }), 'utf-8');
    fs.writeFileSync(path.join(csDir, 'eta~eta.json'), JSON.stringify({ archiveMaxContextTokens: '3000' }), 'utf-8');
    fs.writeFileSync(path.join(csDir, 'bad~eta.json'), JSON.stringify({ archiveMaxContextTokens: 'abc' }), 'utf-8');
    const h = await bootShellRows('eta');
    const f5 = h.ctx.plugin(makeShimsRow(ROOT)); // 壳侧 convSettings 垫片（boot 装配同款）
    await f5;
    try {
      const budgetsOf = (h.archive as unknown as {
        budgetsFor(uuid: string): { maxContextTokens: number; archiveTokenRatio: number };
      }).budgetsFor.bind(h.archive);
      expect(budgetsOf('user~eta').maxContextTokens).toBe(2_000); // 会话级覆盖
      expect(budgetsOf('eta~eta').maxContextTokens).toBe(3_000); // 压过自会话桶（100）
      expect(budgetsOf('bad~eta').maxContextTokens).toBe(1_000_000); // 垃圾值回落后沿 per-Agent 面
      expect(budgetsOf('other~eta').maxContextTokens).toBe(1_000_000); // 未覆盖会话沿 per-Agent 面
      // 触发判定走同一预算：同一批行在未覆盖会话（阈值 50 万）不触发，
      // 在会话级面（阈值 2_000×0.5=1_000）触发并落边界
      await seedBulkyConversation(h.ledger, 'other~eta', 'eta', 6);
      await h.archive.maybeArchive('other~eta');
      expect(readLedger(path.join(ROOT, 'agents', 'eta', 'sessions', 'other~eta')).rows.some((r) => (r as { type?: string }).type === 'compaction')).toBe(false);
      await seedBulkyConversation(h.ledger, 'user~eta', 'eta', 6);
      await h.archive.maybeArchive('user~eta');
      expect(readLedger(path.join(ROOT, 'agents', 'eta', 'sessions', 'user~eta')).rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
    } finally {
      await f5.dispose();
      await h.dispose();
    }
  }, 20_000);

  it('V4b 触发器注册式：run-count 触发器（appliesTo 自会话桶）命中；token 缺省行为等价', async () => {
    seedAgent('delta', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('delta');
    try {
      // 缺省 token-threshold：大会话不超阈 → maybeArchive 不触发
      await seedBulkyConversation(h.ledger, 'delta~delta', 'delta', 4);
      await h.archive.maybeArchive('delta~delta');
      expect([...(h.archive as unknown as { pending: Map<string, string> }).pending.keys()]).toEqual([]);
      // 注册 run-count 触发器（appliesTo 自会话桶）
      h.archive.registerTrigger({ id: 'run-count', shouldTrigger: (t) => t.runCountSinceCompaction >= 2 });
      await h.archive.maybeArchive('delta~delta');
      expect([...(h.archive as unknown as { pending: Map<string, string> }).pending.keys()]).toEqual([]);
      // 直落两个 run-end 事实后再触发
      const dir = path.join(ROOT, 'agents', 'delta', 'sessions', 'delta~delta');
      const runs = readLedger(dir).rows.length;
      void runs;
      // 通过 settleRun 落两个 run（带 run-end）——run-end 行 durable
      // 落盘即触发检测：第二个 run-end 让 run-count 命中，归档异步启动
      //（requestArchive 后台执行）；显式 requestArchive 同拍幂等直回
      await h.ledger.settleRun('delta~delta', ['delta'], 'user', { role: 'agent', content: 'r1', agent_id: 'delta', requestId: 'sr-1', uuid: 'delta~delta', run: 'run-sr-1' }, 'run-sr-1', 'completed');
      await h.ledger.settleRun('delta~delta', ['delta'], 'user', { role: 'agent', content: 'r2', agent_id: 'delta', requestId: 'sr-2', uuid: 'delta~delta', run: 'run-sr-2' }, 'run-sr-2', 'completed');
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, string> }).pending;
      for (let i = 0; i < 100 && !pendingOf().has('delta~delta'); i++) await new Promise((r) => setTimeout(r, 20)); // 等触发检测置位
      await h.archive.requestArchive('delta~delta');
      for (let i = 0; i < 100 && pendingOf().has('delta~delta'); i++) await new Promise((r) => setTimeout(r, 100)); // 等异步归档收束
      const fold = foldSession(ROOT, 'delta~delta', [dir]);
      expect(fold.compactions.length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('V6 存量兼容：v2 事件摘要代的回放头不回退（digest 缺席时 system 头照发）', async () => {
    seedAgent('eta', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('eta', { digestText: 'V3 新代总结。' });
    try {
      // 预置存量 v2 摘要代（手写 compaction 事件行——summary 在事件上）
      const dir = path.join(ROOT, 'agents', 'eta', 'sessions', 'user~eta');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: ['eta', 'user'], kind: 'user' }),
        JSON.stringify({ type: 'compaction', run: 'legacy-c1', boundarySeq: 0, endTs: 1, summary: '存量 v2 摘要。', timestamp: 1 }),
        JSON.stringify({ type: 'run-end', run: 'legacy-c1', finish: 'completed', timestamp: 1 }),
      ].join('\n') + '\n', 'utf-8');
      await seedBulkyConversation(h.ledger, 'user~eta', 'eta', 6);
      await h.archive.requestArchive('user~eta');
      // 新代有 digest 行 → system 头不发（单一事实源：digest 行本体在场）
      const hist = h.ledger.historyMessagesFor('user~eta');
      expect(hist.some((m) => m.role === 'system' && m.content === '存量 v2 摘要。')).toBe(false);
      expect(hist.some((m) => m.role === 'user' && m.content.includes('V3 新代总结'))).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('⑥ 逐会话归档面 + 二次压缩（逻辑代叠加 + 物理解耦 + anchor 去重）——无批量面，触发按会话（收束点 / 续跑 settle / 手工请求）', async () => {
    seedAgent('zeta', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('zeta', { digestText: '总结。' });
    try {
      // 一个超阈值会话 + 一个未超会话
      await seedBulkyConversation(h.ledger, 'user~zeta', 'zeta', 6);
      await h.ledger.deliverRow('x~zeta', ['zeta', 'x'], 'agent', {
        role: 'agent', content: '短会话', agent_id: 'x', requestId: 'short-1', uuid: 'x~zeta',
      });
      // 未超阈：判定不命中即返，不投整理轮、不落代
      await h.archive.maybeArchive('x~zeta');
      expect(readLedger(path.join(ROOT, 'agents', 'zeta', 'sessions', 'x~zeta')).rows.some((r) => (r as { type?: string }).type === 'compaction')).toBe(false);
      expect(h.stub.seenRunIds).toEqual([]);
      // 超阈：判定命中 → 编排到收束（maybeArchive 等整段）
      await h.archive.maybeArchive('user~zeta');
      expect(h.stub.seenRunIds).toHaveLength(1);
      const sdir = path.join(ROOT, 'agents', 'zeta', 'sessions', 'user~zeta');
      const cmpRows = () => readLedger(sdir).rows.filter((r) => (r as { type?: string }).type === 'compaction');
      const segCompactions = () => {
        let n = 0;
        for (const seg of fs.readdirSync(path.join(sdir, 'archive')).filter((s) => s.startsWith('history_'))) {
          const raw = fs.readFileSync(path.join(sdir, 'archive', seg));
          const text = seg.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
          n += (text.match(/\"type\":\"compaction\"/g) ?? []).length;
        }
        return n;
      };
      for (let i = 0; i < 30 && cmpRows().length < 1; i++) await new Promise((r) => setTimeout(r, 500));
      expect(cmpRows().length).toBe(1);
      // 新增行再压缩（第二次——shadowed 小，仅落逻辑代）
      await h.ledger.deliverRow('user~zeta', ['zeta', 'user'], 'user', {
        role: 'agent', content: 'y'.repeat(2000), agent_id: 'zeta', requestId: 'seed-a', uuid: 'user~zeta',
      });
      await h.archive.requestArchive('user~zeta');
      // 逻辑代叠加（历史代 compaction 随代出清进段——审计链在段内连续，
      // 主日志恒最新代；总数 = 主日志 + 段内）
      expect(cmpRows().length + segCompactions().valueOf()).toBe(2);
      const segs1 = fs.readdirSync(path.join(sdir, 'archive')).filter((n) => /^history_\d+\.jsonl(\.gz)?$/.test(n));
      // V3：第一轮整理轮事实行（终稿/工具结果/机制信——V2 时代 reviewRun
      // 不落账故无）计入第二轮 shadowed 集合，超回收阈即搬段（行为合法）
      expect(segs1.length).toBe(2);
      // 大量新增行第三次压缩——超回收阈物理搬运
      for (let i = 0; i < 6; i++) {
        await h.ledger.deliverRow('user~zeta', ['zeta', 'user'], 'user', {
          role: 'agent', content: 'z'.repeat(2000), agent_id: 'zeta', requestId: 'seed-b' + i, uuid: 'user~zeta',
        });
      }
      await h.archive.requestArchive('user~zeta');
      const segs2 = fs.readdirSync(path.join(sdir, 'archive')).filter((n) => /^history_\d+\.jsonl(\.gz)?$/.test(n)).sort();
      expect(segs2.length).toBe(3);
      const segText = (n: string) => {
        const raw = fs.readFileSync(path.join(sdir, 'archive', n));
        return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
      };
      const ids = (t: string) => new Set((t.match(/\"requestId\":\"[^\"]+\"/g) ?? []).map((s) => s.slice(13, -1)));
      const overlap = [...ids(segText(segs2[0]!))].filter((id) => ids(segText(segs2[1]!)).has(id));
      expect(overlap).toEqual([]); // anchor 去重
    } finally {
      await h.dispose();
    }
  }, 40_000);

  it('⑦ uuid 形会话进归档：触发面不按会话键设门——uuid 会话的收束点照样触发整理轮', async () => {
    seedAgent('iota', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('iota', { digestText: 'uuid 会话总结。' });
    try {
      // uuid 形超阈值会话（同壳任务 / singles 独立会话的键形）——触发面不按会话键形设门
      const uuid = '0192f3aa-7c1e-7d52-9b3e-5a6b7c8d9e0f';
      await seedBulkyConversation(h.ledger, uuid, 'iota', 6);
      // 收束点触发：本壳 run 的收束 → 触发检测 → 超阈 → 整理信 priority 投递 → stub 同步跑完
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'iota', conversationId: uuid, run: 'run-uuid-1' });
      expect(h.stub.seenRunIds).toHaveLength(1); // 进了编排面（触发面不按会话键形设门）
      const sdir = path.join(ROOT, 'agents', 'iota', 'sessions', uuid);
      for (let i = 0; i < 30 && readLedger(sdir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length < 1; i++) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const cmp = readLedger(sdir).rows.filter((r) => (r as { type?: string }).type === 'compaction');
      expect(cmp.length).toBe(1);          // 整理轮闭环：边界落代
    } finally {
      await h.dispose();
    }
  }, 30_000);


  it('v1 头行 + v2 事件行混合会话走 v2 语义——边界落代 + 摘要行 + 物理回收', async () => {
    seedAgent('iota', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('iota', { digestText: '混合会话总结。' });
    try {
      const dir = path.join(ROOT, 'agents', 'iota', 'sessions', 'user~iota');
      fs.mkdirSync(dir, { recursive: true });
      // v1 头行 + v2 事件行混合（user~writer 现场形态——头行永不重写）
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 1, createdAt: new Date().toISOString(), participants: ['iota', 'user'], kind: 'agent-pair' }),
        JSON.stringify({ role: 'agent', content: 'v1 老消息', agent_id: 'user', message_id: 'm1', timestamp: Date.parse('2026-01-01T00:00:00Z') }),
        JSON.stringify({ type: 'step/content', run: 'r-old', step: 0, text: 'x'.repeat(2000), timestamp: 1 }),
        JSON.stringify({ type: 'run-end', run: 'r-old', finish: 'completed', timestamp: 1 }),
        JSON.stringify({ role: 'agent', content: '近期消息', agent_id: 'user', message_id: 'm2', timestamp: Date.parse('2026-01-02T00:00:00Z'), seq: 5, type: 'message' }),
      ].join('\n') + '\n', 'utf-8');
      await h.archive.requestArchive('user~iota');
      const after = readLedger(dir);
      // 边界落代（混合会话走 v2 语义）
      expect(after.rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      // 摘要行在场
      expect(after.rows.some((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)).toBe(true);
      // 物理回收发生（shadowed 超回收阈）
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(true);
      // 回放头 = digest 行
      const fold = foldSession(ROOT, 'user~iota', [dir]);
      expect(foldDigestOf(fold)).toBe('混合会话总结。');
    } finally {
      await h.dispose();
    }
  }, 20_000);


  it('小会话归档边界兜底——keep 覆盖全表（archivedOriginal 空）时 boundary = 摘要行 seq-1，旧内容出清', async () => {
    // 估算远小于尾部保留预算 → splitForArchive keep 全表 → archivedOriginal 空
    // → V3 下摘要/事件已落而边界 0 = 零 shadow（回放全量且逐代堆积）。
    // boundary 锚摘要行 seq-1。
    seedAgent('eta', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('eta', { digestText: '小会话总结：测试手工归档行为。' });
    try {
      // 小会话：几行短消息（远小于 30K keep 预算）
      await h.ledger.deliverRow('user~eta', ['eta', 'user'], 'user', {
        role: 'agent', content: '你好，等会我做个测试，我会手工进行上下文压缩归档', agent_id: 'user', requestId: 'q1', uuid: 'user~eta',
      });
      await h.ledger.settleRun('user~eta', ['eta', 'user'], 'user', {
        role: 'agent', content: '好的，收到。你随时可以发起压缩归档。', agent_id: 'eta', requestId: 'reply-q1', uuid: 'user~eta', run: 'run-q1',
      }, 'run-q1', 'completed');
      await h.archive.requestArchive('user~eta');
      const dir = path.join(ROOT, 'agents', 'eta', 'sessions', 'user~eta');
      const after = readLedger(dir);
      // compaction 事件在场且 boundary > 0（兜底 = 事件前全表 max seq）
      const cmp = after.rows.find((r) => (r as { type?: string }).type === 'compaction') as { boundarySeq?: number; seq?: number } | undefined;
      expect(cmp).toBeDefined();
      expect((cmp?.boundarySeq ?? 0)).toBeGreaterThan(0);
      const sumRow = after.rows.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { seq?: number } | undefined;
      expect(sumRow?.seq).toBeDefined();
      // 调序断言：事件先落（分界线锚自身位置）、摘要行后落（新代首行）
      expect((sumRow?.seq ?? 0)).toBeGreaterThan((cmp?.seq ?? 0));
      expect((sumRow?.seq ?? 0)).toBeGreaterThan((cmp?.boundarySeq ?? 0)); // 摘要行不被 shadow
      // 回放：开场白被 shadow（不在回放），摘要行 + 尾部在场
      const fold = foldSession(ROOT, 'user~eta', [dir]);
      expect(foldDigestOf(fold)).toBe('小会话总结：测试手工归档行为。');
      const hist = h.ledger.historyMessagesFor('user~eta');
      expect(hist.some((m) => String(m.content).includes('你好，等会我做个测试'))).toBe(false); // 旧内容出清
      expect(hist.some((m) => String(m.content).includes('小会话总结'))).toBe(true); // 摘要行在场
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('reviewPrompt 对话方称呼——single 会话（uuid 键）称「用户」而非裸键', async () => {
    seedAgent('iota', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('iota', { digestText: '总结。' });
    try {
      // 触发一次真实归档，取落账的请求注入行文案（经 deliverRow 落账面）
      await h.archive.requestArchive('single-uuid-key');
      const dir = path.join(ROOT, 'agents', 'iota', 'sessions', 'single-uuid-key');
      // 请求注入行随压缩边界出清（物理回收后住归档段）——文案从归档段验
      const segTextAll = fs.readdirSync(path.join(dir, 'archive'))
        .filter((n) => n.startsWith('history_'))
        .map((n) => {
          const raw = fs.readFileSync(path.join(dir, 'archive', n));
          return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
        })
        .join('\n');
      expect(segTextAll.includes('archive-review-request')).toBe(true);
      // single：称「用户」，不把裸 uuid 当对方嵌进「你与「…」」
      expect(segTextAll.includes('你与「用户」的会话')).toBe(true);
      expect(segTextAll.includes('你与「single-uuid-key」')).toBe(false);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  // cr-2176 2026-12-29：请求行是 deliverRow 直落（不经 loop 消费点）——此前
  // 没有任何直播帧，前端要等下一次重拉才见到请求卡与「正在整理」态（用户现场：
  // 归档请求触发时无注入上下文）。锁：落账即发 session/context-injected，帧与
  // 落账行同锚（injectionId = requestId = 行 message_id）、同 run 键（整理轮 id）。
  it('请求行落账即发 context-injected 帧（同锚同 run 键，bytes 随帧）', async () => {
    seedAgent('kappa', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('kappa', { digestText: '总结。' });
    try {
      const frames: Array<{ uuid: string; agent: string; meta: Record<string, unknown> }> = [];
      h.ctx.on('session/context-injected', (uuid: string, agent: string, meta: Record<string, unknown>) => { frames.push({ uuid, agent, meta }); });
      await h.archive.requestArchive('user~kappa');
      const req = frames.filter((f) => f.meta.source === ARCHIVE_REVIEW_REQUEST_SOURCE);
      expect(req).toHaveLength(1);
      expect(req[0]!.uuid).toBe('user~kappa');
      expect(req[0]!.agent).toBe('kappa');
      expect(req[0]!.meta.label).toBe('归档整理请求');
      expect(String(req[0]!.meta.injectionId)).toMatch(/^archive-run-\d+$/);
      expect(req[0]!.meta.run).toBe('run-' + req[0]!.meta.injectionId);
      expect(req[0]!.meta.bytes as number).toBeGreaterThan(0);
      // 锚与落账行同键：整理轮 run 事实（stub deliver 落 context 行 + run 行）在归档段
      const dir = path.join(ROOT, 'agents', 'kappa', 'sessions', 'user~kappa');
      const segText = fs.readdirSync(path.join(dir, 'archive')).filter((n) => n.startsWith('history_'))
        .map((n) => { const raw = fs.readFileSync(path.join(dir, 'archive', n)); return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8'); }).join('\n');
      expect(segText.includes('"message_id":"' + req[0]!.meta.injectionId + '"')).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('reviewPrompt 不写篇幅建议值；总结是交接快照——重写而非续写、按接续需要取舍', async () => {
    seedAgent('tau', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    let prompt = '';
    const h = await bootShellRows('tau', { digestText: '总结。' });
    try {
      // 整理轮驱动信的正文即请求指令（与落账的 archive-review-request 行同串）
      // ——包一层 conversation stub 的 deliver 截取入参
      const inner = h.conversation.deliver;
      h.conversation.deliver = async (agentId, inbound, options) => { prompt = inbound; return inner(agentId, inbound, options); };
      await h.archive.requestArchive('user~tau');
      expect(prompt).toContain('你与「user」的会话');
      // 篇幅：指令面不给 token 建议值（提交回执面同样不引导）
      expect(prompt).not.toMatch(/token 内/);
      // 只增不减的病灶——前代总结原样搬运、逐份叠加（单会话可达 9.5 万 token）
      expect(prompt).toContain('重写，不是续写');
      expect(prompt).toContain('不原样搬运旧总结');
      expect(prompt).toContain('篇幅与未完成的工作量相称，不与历史长度相称');
      expect(prompt).toContain('已经收口、不再影响后续的工作只留一行结论');
      expect(prompt).toContain('不要写本次整理动作本身');
      // 只增不减的指令面根源（「尽可能完整保留」+「仍有效的内容带入」）不出现在指令里
      expect(prompt).not.toContain('保留正确的行动轨迹');
      // 目标：未收口的工作保留可复现粒度
      expect(prompt).toContain('可照着接续的粒度');
      expect(prompt).toContain('改了哪些文件、用了什么命令或方案');
      // 既有约束仍在：覆盖范围/ 首轮膨胀缓解（V3 §2.6）
      expect(prompt).toContain('不要只总结最近一次运行');
      expect(prompt).toContain('不必逐条回读');
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('自会话形态指令——确认面与必记条目分流（例行事务合并、待跟进在场、称「用户」）', async () => {
    seedAgent('self1701', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    let prompt = '';
    const h = await bootShellRows('self1701', { digestText: '总结。' });
    try {
      const inner = h.conversation.deliver;
      h.conversation.deliver = async (agentId, inbound, options) => { prompt = inbound; return inner(agentId, inbound, options); };
      await h.archive.requestArchive('self1701~self1701');
      expect(prompt).toContain('你的自会话运行日志');
      expect(prompt).toContain('验证通过、执行结果等事实');
      expect(prompt).toContain('待跟进事项及其当前进度');
      expect(prompt).toContain('重复的例行事务只留异常、变化与教训');
      expect(prompt).not.toContain('关键决策及其理由');
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('整理轮残留不占保留尾部、随本代压缩出清——保留预算留给真实的近期对话', async () => {
    // 现场形态（01a25fd7 / quant~quant）：请求行与整理轮整轮落在保留尾部，
    // 倒取预算时先被吃掉（残留 ≈ 总结全文 + 指令），且 seq 大于边界——压缩后
    // 活跃上下文 = 整理指令 + 含总结全文的调用 + 回执 + 摘要行，近期对话被归档。
    seedAgent('mu1702', { archive: { maxContextTokens: 2000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } }); // keep 窗口 60 token
    const h = await bootShellRows('mu1702', { digestText: '总结。' });
    try {
      await seedBulkyConversation(h.ledger, 'user~mu1702', 'mu1702', 8);
      await h.archive.requestArchive('user~mu1702');
      const dir = path.join(ROOT, 'agents', 'mu1702', 'sessions', 'user~mu1702');
      const after = readLedger(dir);
      const cmp = after.rows.find((r) => (r as { type?: string }).type === 'compaction') as { boundarySeq?: number } | undefined;
      const tailRow = after.rows.find((r) => typeof r.content === 'string' && r.content.includes('回复 7')) as { seq?: number } | undefined;
      expect(tailRow?.seq).toBeDefined();
      // 边界不被残留推高（推高 = 连带 shadow 掉预算内的真实尾行）
      expect(cmp?.boundarySeq ?? 0).toBeLessThan(tailRow?.seq ?? 0);
      // 残留随本代物理回收进归档段（残留不在归档集就按 seq 判不中边界，会滞留
      // 主日志到下一代）
      const segTextAll = fs.readdirSync(path.join(dir, 'archive'))
        .filter((n) => n.startsWith('history_'))
        .map((n) => {
          const raw = fs.readFileSync(path.join(dir, 'archive', n));
          return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
        })
        .join('\n');
      expect(segTextAll.includes('archive-review-request')).toBe(true);
      expect(after.rows.some((r) => (r as { source?: string }).source === ARCHIVE_REVIEW_REQUEST_SOURCE)).toBe(false);

      const text = h.ledger.historyMessagesFor('user~mu1702').map((m) => String(m.content));
      // 保留尾部 = 真实的近期对话（末条小行进得来，不被残留占用）
      expect(text.some((t) => t.includes('回复 7'))).toBe(true);
      // 残留出清：整理指令 / 整理轮终稿不进回放；总结全文只余摘要行一份
      expect(text.some((t) => t.includes('[归档整理]'))).toBe(false);
      expect(text.some((t) => t.includes('整理完成'))).toBe(false);
      expect(text.filter((t) => t.includes('总结。'))).toHaveLength(1);
      // 阈值估算同口径（残留不计活跃——残留不推动重新触发）
      const proj = replayProjection(after.rows, readDomainFacts(dir, 'mu1702'), null, { activeOnly: true, viewer: 'mu1702' });
      expect(replayTokensFor(proj, 'mu1702')).toBeLessThan(100);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('同源：单事件 compaction 行永留主日志（多代叠加时旧代事件不随归档段搬离）', async () => {

    // 单事件 type='compaction' 与三连形态的 'compaction/' 前缀同属 compaction 事件：
    // 只匹配 'compaction/' 前缀会漏判 → 计入 archivedOriginal 推高 boundary，或随
    // 归档段搬走致 fold.compactions 少代。多代场景锁：两代事件都在主日志。
    seedAgent('theta', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('theta', { digestText: '第一代总结。' });
    try {
      await seedBulkyConversation(h.ledger, 'user~theta', 'theta', 6);
      await h.archive.requestArchive('user~theta');
      await seedBulkyConversation(h.ledger, 'user~theta', 'theta', 6);
      await h.archive.requestArchive('user~theta');
      const dir = path.join(ROOT, 'agents', 'theta', 'sessions', 'user~theta');
      const after = readLedger(dir);
      // 两代单事件 compaction 均在主日志（未随归档段搬离）
      const cmps = after.rows.filter((r) => (r as { type?: string }).type === 'compaction');
      expect(cmps.length).toBe(2);
      // fold 侧同样看到两代（边界事实完整）
      const fold = foldSession(ROOT, 'user~theta', [dir]);
      expect(fold.compactions.length).toBe(2);
      // 各自 run-end 也在场（机制标记随行保护）
      const cmpRuns = new Set(cmps.map((r) => (r as { run?: string }).run));
      for (const run of cmpRuns) expect(run).toBeDefined();
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('无 seq 的 v1 僵尸行随位置归档出清——不永踞主日志', async () => {
    seedAgent('theta', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('theta', { digestText: '总结。' });
    try {
      const dir = path.join(ROOT, 'agents', 'theta', 'sessions', 'user~theta');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ role: 'context', source: 'memory-delta', agent_id: 'theta', content: 'v1 僵尸行 A' }),
        JSON.stringify({ role: 'context', source: 'memory-delta', agent_id: 'theta', content: 'v1 僵尸行 B' }),
      ].join('\n') + '\n', 'utf-8');
      await seedBulkyConversation(h.ledger, 'user~theta', 'theta', 6);
      await h.archive.requestArchive('user~theta');
      const after = readLedger(dir);
      expect(after.rows.find((r) => r.content === 'v1 僵尸行 A')).toBeUndefined();
      expect(after.rows.find((r) => r.content === 'v1 僵尸行 B')).toBeUndefined();
      let found = false;
      for (const n of fs.readdirSync(path.join(dir, 'archive'))) {
        if (!n.startsWith('history_')) continue;
        const raw = fs.readFileSync(path.join(dir, 'archive', n));
        const text = n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
        if (text.includes('僵尸行')) found = true;
      }
      expect(found).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('①：混合会话（v1 头行 + v2 事件行）阈值估算计入轨迹伪行 → token-threshold 命中', async () => {
    // 头行 version 永不重写（news~news 现场）：估算若按头行守门，伪行整代缺席 →
    // 估算只剩 content 面（12.7 万 vs 真实回放 105 万），阈值恒不命中。
    seedAgent('kappa', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('kappa');
    try {
      const dir = path.join(ROOT, 'agents', 'kappa', 'sessions', 'user~kappa');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 1, createdAt: new Date().toISOString(), participants: ['kappa', 'user'], kind: 'agent-pair' }),
        // 轨迹体积全在 step 行（无 role 无 content）——content-only 估算 = 0
        JSON.stringify({ type: 'step/content', run: 'run-big', step: 0, text: 'x'.repeat(3000), timestamp: 1, seq: 1 }),
        JSON.stringify({ type: 'run-end', run: 'run-big', finish: 'completed', timestamp: 2, seq: 2 }),
      ].join('\n') + '\n', 'utf-8');
      await h.archive.maybeArchive('user~kappa');
      const cmps = readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction');
      expect(cmps.length).toBe(1); // 阈值按回放口径（含伪行）命中
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('②：失败 run（finish=error）同样触发阈值检测——超限上下文可自愈', async () => {
    // 400 超限后每次 run 都以 error 收束：若失败 run 被跳过，归档永无入口。
    seedAgent('lambda', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('lambda');
    try {
      await seedBulkyConversation(h.ledger, 'user~lambda', 'lambda', 6);
      const dir = path.join(ROOT, 'agents', 'lambda', 'sessions', 'user~lambda');
      // 触发钩子 = 每轮收束点（conversation/turn-settled，轮间让位）——
      // 失败收束的 run 同样进入阈值检测（阈值是资源事实，与 run 成败无关）
      await h.ledger.settleRun('user~lambda', ['lambda'], 'user', { role: 'agent', content: '', agent_id: 'lambda', requestId: 'reply-err', uuid: 'user~lambda', run: 'run-t-err' }, 'run-t-err', 'error', { errorMessage: 'LLM 400' });
      void (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'lambda', conversationId: 'user~lambda', run: 'run-t-err' });
      // 轮询看 pending 而非读文件：读句柄与 writer 的 renameSync 在 Windows 上互斥
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, string> }).pending;
      for (let i = 0; i < 100 && pendingOf().has('user~lambda'); i++) await new Promise((r) => setTimeout(r, 100));
      expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('④：journal 老代 run（旧 seq 命中不了行面、无 ts）不得吃光 keep——保留的尾部必须是真实行', async () => {
    // 现场形态（news~news）：journal/partials.jsonl 残留上一生成代的 run，
    // 其 seq 属旧空间（物理重写后重置）、相位事件不带 ts → 三锚全失效。
    // 若归到「尾部兜底」，伪行体量（此处 2 万字符）会把 keep 预算吃尽，
    // 保留集里一条真实行都没有 → 落盘后回放只剩旧摘要。
    seedAgent('nu', { archive: { maxContextTokens: 1000, archiveTokenRatio: 0.5, keepRecentRatio: 0.5 } });
    const h = await bootShellRows('nu');
    try {
      const dir = path.join(ROOT, 'agents', 'nu', 'sessions', 'user~nu');
      fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
      const rowLine = (seq: number, content: string) => JSON.stringify({
        type: 'message', role: 'agent', content, agent_id: 'nu', message_id: 'm-' + seq, timestamp: new Date(2026, 0, 1, 0, 0, seq).getTime(), seq,
      });
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 1, createdAt: new Date().toISOString(), participants: ['nu', 'user'], kind: 'agent-pair' }),
        ...Array.from({ length: 40 }, (_, i) => rowLine(i + 1, (i === 39 ? '最新一条 ' : '') + 'y'.repeat(100))),
      ].join('\n') + '\n', 'utf-8');
      // 老代 journal 行：seq 99 属旧空间（行面是 1..40，命中不了），且不带 ts
      fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), JSON.stringify({
        type: 'journal-step', run: 'old-run', step: 1, seq: 99, content: 'z'.repeat(20000), toolCalls: [],
      }) + '\n', 'utf-8');
      await h.archive.requestArchive('user~nu');
      const after = readLedger(dir);
      expect(after.rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      // 保留集含最新真实行（不是只剩伪行——伪行不落盘）
      expect(after.rows.some((r) => typeof r.content === 'string' && r.content.includes('最新一条'))).toBe(true);
      const hist = h.ledger.historyMessagesFor('user~nu');
      expect(hist.some((m) => String(m.content).includes('最新一条'))).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('物理回收闸的阴影体量必须含轨迹伪行——否则「落边界但永不搬段」', async () => {
    // v2 事件行 content 多为空，体积全在伪行 steps 上：阴影体量必须含轨迹伪行，
    // 否则只加真行逐行体积：237 行合计 23,210 vs 闸 24,000（差 790 永远搬不动），
    // 而含伪行的真实阴影量 887,541——低估 38 倍。后果不止不回收：
    // 字节恒超 ledger-bytes 阈值 ⇒ 每次 run 收束都重新触发完整归档编排。
    // 预算取 1M：keep 水位 30,000、回收闸 60,000——必须让「真行体积 ~0」
    // 与「含伪行真实体积 ~9 万」跨在闸两侧，用例才具备区分力（预算取 1000
    // 时闸降到 60 token，请求行本身就越线，照样回收 → 假绿）。
    seedAgent('xi', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('xi');
    try {
      const dir = path.join(ROOT, 'agents', 'xi', 'sessions', 'user~xi');
      fs.mkdirSync(dir, { recursive: true });
      const lines: string[] = [
        JSON.stringify({ type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: ['xi', 'user'], kind: 'agent-pair' }),
      ];
      // 真行 content 全空（体积 = 0）——只有 seq/ts 骨架
      for (let i = 1; i <= 40; i++) {
        lines.push(JSON.stringify({ type: 'message', role: 'agent', content: '', agent_id: 'xi', message_id: 'm-' + i, timestamp: new Date(2026, 0, 1, 0, 0, i).getTime(), seq: i }));
      }
      // 轨迹伪行承载真正体积：一个 run 的 steps 里塞大文本
      const steps: Array<Record<string, unknown>> = [];
      for (let k = 0; k < 100; k++) steps.push({ content: 'z'.repeat(3000), toolCalls: [] });
      lines.push(JSON.stringify({ type: 'step/content', run: 'r-big', step: 1, text: 'z'.repeat(3000), timestamp: new Date(2026, 0, 1, 0, 0, 20).getTime(), seq: 20 }));
      lines.push(JSON.stringify({ type: 'run-end', run: 'r-big', finish: 'completed', timestamp: new Date(2026, 0, 1, 0, 0, 21).getTime(), seq: 21 }));
      // journal 提供该 run 的完整步事实（foldStepsOf 合成带体积的伪行）
      fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), steps.map((s, i) => JSON.stringify({
        type: 'journal-step', run: 'r-big', step: i + 2, ts: new Date(2026, 0, 1, 0, 0, 20).getTime(), ...s,
      })).join('\n') + '\n', 'utf-8');
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), lines.join('\n') + '\n', 'utf-8');
      await h.archive.requestArchive('user~xi');
      // 物理回收发生（真行体积 0 时须按含伪行的阴影体量过闸）
      const archiveDir = path.join(dir, 'archive');
      expect(fs.existsSync(archiveDir)).toBe(true);
      const segs = fs.readdirSync(archiveDir).filter((n) => /^history_\d+\.jsonl(\.gz)?$/.test(n));
      expect(segs.length).toBeGreaterThanOrEqual(1);
      // 边界照落
      expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('③：账本字节硬上限触发器——估算面看不到的行型（未知 type 大载荷）也能触发归档', async () => {
    // token 估算是启发式：任何未被估算面覆盖的行型都会让它系统性偏低。
    // 字节硬上限（thresholds × 8 字节/token）是兜底事实面。
    seedAgent('mu', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('mu');
    try {
      const dir = path.join(ROOT, 'agents', 'mu', 'sessions', 'user~mu');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: ['mu', 'user'], kind: 'agent-pair' }),
        // 未知 type 大载荷：估算面（role/content 行 + 轨迹伪行）一律看不见
        JSON.stringify({ type: 'future-row-kind', payload: 'x'.repeat(3000), seq: 1 }),
      ].join('\n') + '\n', 'utf-8');
      await h.archive.maybeArchive('user~mu');
      const cmps = readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction');
      expect(cmps.length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('压缩产出滞回：压缩后不足 2 个 run 时软阈值不触发（硬上限仍触发）；run 数达 2 后恢复', async () => {
    // 压缩后基线 + 单轮增长 ≥ 软阈值 → 每轮都压缩。
    seedAgent('sigma', { archive: { maxContextTokens: 4_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('sigma');
    try {
      const uuid = 'user~sigma';
      const dir = path.join(ROOT, 'agents', 'sigma', 'sessions', uuid);
      const compactions = () => readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length;
      const ctxOf = () => (h.archive as unknown as { triggerCtxOf(u: string): { activeTokens: number; runCountSinceCompaction: number; compacted: boolean } }).triggerCtxOf(uuid);
      // 判定面单看 triggerDue：冷却锚是内存态，
      // 清掉防上一代压缩的 10 分钟冷却遮蔽判定
      const due = () => {
        (h.archive as unknown as { lastCompactionAt: Map<string, number> }).lastCompactionAt.delete(uuid);
        return (h.archive as unknown as { triggerDue(u: string): boolean }).triggerDue(uuid);
      };
      // 首代：从未压缩 → 软阈值照常触发（滞回不适用）
      await seedBulkyConversation(h.ledger, uuid, 'sigma', 12);
      expect(due()).toBe(true);
      await h.archive.requestArchive(uuid);
      expect(compactions()).toBe(1);
      // 压缩后再堆内容到软阈值之上、硬上限之下（无 run-end → run 数 0）→ 滞回窗内不触发
      await seedBulkyConversation(h.ledger, uuid, 'sigma', 12, 100);
      const c = ctxOf();
      expect(c).toMatchObject({ compacted: true, runCountSinceCompaction: 0 });
      expect(c.activeTokens).toBeGreaterThan(2_000);
      expect(c.activeTokens).toBeLessThan(4_000);
      expect(due()).toBe(false);
      expect(compactions()).toBe(1);
      // 两个 run 收束 → run 数达 MIN_RUNS_AFTER_COMPACTION → 软阈值恢复 → 第二代
      await h.ledger.settleRun(uuid, ['sigma'], 'user', { role: 'agent', content: 'r1', agent_id: 'sigma', requestId: 'sr-1', uuid, run: 'run-sr-1' }, 'run-sr-1', 'completed');
      await h.ledger.settleRun(uuid, ['sigma'], 'user', { role: 'agent', content: 'r2', agent_id: 'sigma', requestId: 'sr-2', uuid, run: 'run-sr-2' }, 'run-sr-2', 'completed');
      expect(ctxOf().runCountSinceCompaction).toBe(2);
      expect(due()).toBe(true);
      await h.archive.requestArchive(uuid);
      expect(compactions()).toBe(2);
      // 硬上限不受滞回约束：run 数 0 时活跃估算 > maxContextTokens 照样触发
      await seedBulkyConversation(h.ledger, uuid, 'sigma', 24, 200);
      const c2 = ctxOf();
      expect(c2.runCountSinceCompaction).toBe(0);
      expect(c2.activeTokens).toBeGreaterThan(4_000);
      expect(due()).toBe(true);
      await h.archive.requestArchive(uuid);
      expect(compactions()).toBe(3);
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('ledger-bytes 只计活跃字节：永留主日志的旧代摘要行不撑大字节阈；活跃区大载荷兜底仍在', async () => {
    // 主日志 15MB 里 14.8MB 是历代 archive-summary 行（永留主日志），
    // 整文件口径 → 字节阈 480KB 恒超 → 与 token 阈值无关地每轮触发。
    seedAgent('nu', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('nu');
    try {
      const uuid = 'user~nu';
      const dir = path.join(ROOT, 'agents', 'nu', 'sessions', uuid);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'messages.jsonl');
      fs.writeFileSync(file, [
        JSON.stringify({ type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: ['nu', 'user'], kind: 'agent-pair' }),
        // 旧代摘要行：seq ≤ 边界 → shadowed（永留主日志——foldDigestOf 读主日志 contexts）
        JSON.stringify({ type: 'context', role: 'context', source: 'archive-summary', content: 'x'.repeat(20_000), agent_id: 'nu', timestamp: 1_000, seq: 1 }),
        // 整理轮残留（真实时序：请求行 + 整理轮终稿/run-end 都落在压缩事件之前）——token 侧
        // replayProjection 出清，字节侧同样不计——否则压缩刚落的瞬间分子含残留、分母不含
        JSON.stringify({ type: 'context', role: 'context', source: ARCHIVE_REVIEW_REQUEST_SOURCE, content: 'r'.repeat(30_000), agent_id: 'nu', timestamp: 1_500, seq: 2, requestId: 'archive-run-1' }),
        JSON.stringify({ type: 'message', role: 'agent', content: '整理完成', agent_id: 'nu', timestamp: 1_600, seq: 3, run: 'run-archive-run-1' }),
        JSON.stringify({ type: 'run-end', run: 'run-archive-run-1', finish: 'completed', timestamp: 1_600, seq: 4 }),
        JSON.stringify({ type: 'compaction', run: '1-compaction-' + uuid, boundarySeq: 4, timestamp: 2_000, seq: 5 }),
      ].join('\n') + '\n', 'utf-8');
      const ctxOf = () => (h.archive as unknown as { triggerCtxOf(u: string): { ledgerBytes: number; activeTokens: number } }).triggerCtxOf(uuid);
      expect(fs.statSync(file).size).toBeGreaterThan(100 * 8); // 整文件口径下字节阈（800）恒超
      expect(ctxOf().ledgerBytes).toBeLessThan(100 * 8); // 活跃字节：只剩压缩事件行（旧代摘要行 + 整理轮残留均不计）
      // token 侧同集：整理轮残留（请求行 + 整理轮终稿）不计入活跃估算——否则 30KB 请求行会让估算虚高
      expect(ctxOf().activeTokens).toBe(0);
      expect((h.archive as unknown as { triggerDue(u: string): boolean }).triggerDue(uuid)).toBe(false); // 判定不命中
      // 活跃区出现估算面看不到的大载荷（未知行型）+ run 数出滞回窗 → 字节兜底照常触发
      fs.appendFileSync(file, JSON.stringify({ type: 'future-row-kind', payload: 'y'.repeat(3_000), timestamp: 3_000, seq: 6 }) + '\n', 'utf-8');
      await h.ledger.settleRun(uuid, ['nu'], 'user', { role: 'agent', content: 'r1', agent_id: 'nu', requestId: 'sr-1', uuid, run: 'run-sr-1' }, 'run-sr-1', 'completed');
      await h.ledger.settleRun(uuid, ['nu'], 'user', { role: 'agent', content: 'r2', agent_id: 'nu', requestId: 'sr-2', uuid, run: 'run-sr-2' }, 'run-sr-2', 'completed');
      expect(ctxOf().ledgerBytes).toBeGreaterThan(100 * 8);
      expect((h.archive as unknown as { triggerDue(u: string): boolean }).triggerDue(uuid)).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('anchor 撞 seq 空间重叠不得死锁物理回收——历代滞留行随回收出清', async () => {
    // 物理重写后 writer 从三文件种子重编号，anchor seq 撞上主日志无关新行 →
    // 若只按 seq 判锚，dedupCutoff 每轮锚死，各代 archive 集只有增量（< 回收闸），
    // 历次 shadow 的滞留行永踞主日志——ledger-bytes 兜底每 run 重触发压缩循环。
    // 故：① anchor 双锚验证（messageId 不符 = 无锚）；② 回收闸与搬移集按主日志
    // 存量（全量−活跃估算），不按本次雨量。
    seedAgent('omicron', { archive: { maxContextTokens: 40_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    // digest 提交路径已由 V1 用例覆盖；此处聚焦物理回收闸门（缺省壳提交总结，首代不提交不落边界）
    const h = await bootShellRows('omicron');
    try {
      const dir = path.join(ROOT, 'agents', 'omicron', 'sessions', 'user~omicron');
      fs.mkdirSync(dir, { recursive: true });
      // 第一代：旧代正文（seq 1..30，含体积）+ 成功压缩 → 物理回收搬走前缀
      const gen1: string[] = [
        JSON.stringify({ type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: ['omicron', 'user'], kind: 'agent-pair' }),
      ];
      for (let i = 1; i <= 30; i++) {
        gen1.push(JSON.stringify({ type: 'message', role: 'agent', content: '旧代消息 ' + i + ' ' + 'o'.repeat(500), agent_id: 'omicron', message_id: 'm1-' + i, timestamp: new Date(2026, 0, 1, 0, 0, i).getTime(), seq: i }));
      }
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), gen1.join('\n') + '\n', 'utf-8');
      await h.archive.requestArchive('user~omicron');
      // 第一代回收已发生（存量 ~15K token > 闸 2.4K）——anchor 写至末行
      const anchorFile = path.join(dir, 'archive', '.archive-anchor.json');
      expect(fs.existsSync(anchorFile)).toBe(true);
      const anchor = JSON.parse(fs.readFileSync(anchorFile, 'utf-8')) as { seq?: number; messageId?: string };
      expect(anchor.seq).toBeGreaterThan(0); // 第一代段尾锚就位（keep 截断后 < 30 是常态）
      const collideSeq = anchor.seq!;
      // 第二代：新代正文（seq 31..60，小体积）+ 撞锚行（seq=30 但 message_id
      // 不同、ts 在第一代后——模拟物理重写后 writer 从种子重编号撞旧锚）。
      const gen2: string[] = [];
      for (let i = 31; i <= 60; i++) {
        gen2.push(JSON.stringify({ type: 'message', role: 'agent', content: '新代消息 ' + i + ' ' + 'n'.repeat(500), agent_id: 'omicron', message_id: 'm2-' + i, timestamp: new Date(2026, 0, 2, 0, 0, i).getTime(), seq: i }));
      }
      gen2.push(JSON.stringify({ type: 'message', role: 'agent', content: '撞锚行', agent_id: 'omicron', message_id: 'collide-x', timestamp: new Date(2026, 0, 3, 0, 0, 0).getTime(), seq: collideSeq }));
      fs.appendFileSync(path.join(dir, 'messages.jsonl'), gen2.join('\n') + '\n', 'utf-8');
      await h.archive.requestArchive('user~omicron');
      // 双锚验证：首代锚（seq 30 / m1-30）与撞锚行 message_id 不同 → 该锚失效，
      // 第二代雨量不被撞锚行短路；闸门按存量 → 两代滞留行全部出清
      // （闸按本次雨量时撞锚后每代只剩增量 < 闸 → 永不搬 → ledger-bytes 循环）。
      const after = readLedger(dir);
      expect(after.rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(2);
      expect(after.rows.some((r) => r.message_id?.startsWith('m1-'))).toBe(false);
      expect(after.rows.some((r) => r.message_id?.startsWith('m2-'))).toBe(true);
      const segs = fs.readdirSync(path.join(dir, 'archive')).filter((n) => /^history_\d+\.jsonl(\.gz)?$/.test(n));
      expect(segs.length).toBeGreaterThanOrEqual(1);
    } finally {
      await h.dispose();
    }
  }, 30_000);
  it('触发钩子 = 每轮收束点（conversation/turn-settled）——after-run / run-end 行落盘 / 链尾 run-settled 均不触发；收束点触发 = priority 插队头；整理轮自身的收束点只收尾不二次落边界', async () => {
    seedAgent('rho1510', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('rho1510');
    try {
      await seedBulkyConversation(h.ledger, 'user~rho1510', 'rho1510', 6);
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, string> }).pending;
      const ctx = h.ctx as unknown as { emit(name: string, ...args: unknown[]): void; parallel(name: string, ...args: unknown[]): Promise<void> };
      const compactions = () => readLedger(path.join(ROOT, 'agents', 'rho1510', 'sessions', 'user~rho1510')).rows.filter((r) => (r as { type?: string }).type === 'compaction').length;
      // after-run（agentLoop.run() 内 emit、早于 settleRun）：不触发
      ctx.emit('loop/after-run', { agent: 'rho1510', conversationId: 'user~rho1510', runId: 'run-t-1' }, { finish: 'completed' });
      // run-end 行落盘（settleRun 内 emit）：不触发——彼时
      // driveRun 门未清（归档信撞 busy 门排队 → 整理轮跑了无人收尾）
      await h.ledger.settleRun('user~rho1510', ['rho1510'], 'user', { role: 'agent', content: '终稿', agent_id: 'rho1510', requestId: 'reply-1', uuid: 'user~rho1510', run: 'run-t-1' }, 'run-t-1', 'completed');
      // 链尾 run-settled：不触发——链尾在 goal 续轮链上整段不发
      ctx.emit('conversation/run-settled', { agentId: 'rho1510', conversationId: 'user~rho1510', run: 'run-t-1' });
      await new Promise((r) => setTimeout(r, 100));
      expect(pendingOf().has('user~rho1510')).toBe(false);
      expect(compactions()).toBe(0);
      // 现钩子：每轮收束点 → 触发检测 → 超阈 → 整理信 priority 入队 → 整理轮（stub
      // 同步跑完、自身收束点收尾）→ 边界。链跑 await 该监听
      await ctx.parallel('conversation/turn-settled', { agentId: 'rho1510', conversationId: 'user~rho1510', run: 'run-t-1' });
      for (let i = 0; i < 100 && pendingOf().has('user~rho1510'); i++) await new Promise((r) => setTimeout(r, 20));
      expect(pendingOf().has('user~rho1510')).toBe(false);
      expect(compactions()).toBe(1);
      expect(h.stub.seenPriorities).toEqual([true]); // 收束点触发 → 插队头（先于已排队的下一轮）
      // 整理轮自身的收束点再次到达（重放 / 重复投递）：waiter 已清，不二次落边界
      await ctx.parallel('conversation/turn-settled', { agentId: 'rho1510', conversationId: 'user~rho1510', run: 'run-archive-run-1' });
      expect(compactions()).toBe(1);
      expect(pendingOf().has('user~rho1510')).toBe(false);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  // 整理轮跑完、digest committed 后编排随 restart_shell 换代蒸发 → 新壳恢复面
  // 把整理轮跑了却无人收尾，compaction 直到 11 分钟超窗才兜底落账。
  // 新壳 boot 自愈 = archiveAll → requestArchive → stale digest 回捞。
  it('跨壳代收尾：上一代整理轮已 committed → 新壳 requestArchive 不投递整理轮、直接落边界 + 摘要行；digest 被本代消费后再请求走正常路径', async () => {
    seedAgent('tau1527', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~tau1527';
    const digestText = '上一代整理轮已提交的总结（编排未收尾）。';
    // 第一代壳：超阈会话 + 整理轮跑了并 committed（真实工具链落账：tool-call + 结果行），编排未收尾即换代
    const gen1 = await bootShellRows('tau1527');
    try {
      await seedBulkyConversation(gen1.ledger, uuid, 'tau1527', 6);
      const reviewRun = 'run-archive-run-' + Date.now();
      // 整理轮跑完并提交（digest 事实 = run-end 行 submission + deliverable 回声——
      // 载体无关，直调 / run_code 子调用形同一份），编排未收尾即换代
      await gen1.ledger.settleRun(uuid, ['tau1527'], 'user', { role: 'agent', content: '总结已提交', agent_id: 'tau1527', requestId: 'reply-' + reviewRun, uuid, run: reviewRun }, reviewRun, 'completed', {
        submission: { result: digestText, status: 'completed', via: 'session_digest' }, deliverable: { kind: 'summary', via: 'session_digest' },
      });
    } finally {
      await gen1.dispose();
    }
    // 第二代壳：新实例（pending / lastCompactionAt 全空——digest 事实全在账本）
    const seenRunIds: string[] = [];
    const gen2 = await bootShellRows('tau1527', { seenRunIds });
    try {
      const dir = path.join(ROOT, 'agents', 'tau1527', 'sessions', uuid);
      expect(readLedger(dir).rows.some((r) => (r as { type?: string }).type === 'compaction')).toBe(false);
      await gen2.archive.requestArchive(uuid);
      expect(seenRunIds).toEqual([]); // 不重跑整理轮
      const after = readLedger(dir).rows;
      const sumRow = after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined;
      expect(sumRow?.content).toBe(digestText);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe(digestText);
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      // digest 已被本代消费（整理轮收束早于本代 compaction）→ 再次请求走正常路径：投递整理轮
      await gen2.archive.requestArchive(uuid);
      expect(seenRunIds).toHaveLength(1);
    } finally {
      await gen2.dispose();
    }
  }, 20_000);

  it('跨壳代续跑的整理轮：新壳无 waiter，收束点照样回捞 digest 落边界 + 摘要行 + 完成广播；同 run 恰好一次', async () => {
    seedAgent('ups1883', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~ups1883';
    const digestText = '恢复面续跑的整理轮提交的总结。';
    // 第一代壳：达阈 → 整理信撞 busy 排队（未起跑），编排随壳换代蒸发（reviewWaiters 清零）
    const gen1 = await bootShellRows('ups1883');
    let queued: DeliverOptions | undefined;
    (gen1.conversation as unknown as { deliver: DeliverFn }).deliver = async (_agentId: string, _inbound: string, options?: DeliverOptions) => {
      queued = options;
      return { kind: 'queued', handle: uuid };
    };
    try {
      await seedBulkyConversation(gen1.ledger, uuid, 'ups1883', 6);
      void gen1.archive.requestArchive(uuid);
      for (let i = 0; i < 100 && queued === undefined; i++) await new Promise((r) => setTimeout(r, 20));
      expect(queued).toBeDefined();
    } finally {
      await gen1.dispose();
    }
    // 第二代壳：recoverPendingInbox 续跑同一封信（同 runId）→ Agent 提交 digest → 收束点到达
    const gen2 = await bootShellRows('ups1883');
    try {
      const dir = path.join(ROOT, 'agents', 'ups1883', 'sessions', uuid);
      const runId = 'run-' + String(queued!.requestId);
      const tools = gen2.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'ups1883', conversationId: uuid, runId, toolCallId: 'tc-d1', meta: queued!.meta });
      await gen2.ledger.settleRun(uuid, ['ups1883'], 'user', { role: 'agent', content: '总结已提交', agent_id: 'ups1883', requestId: 'reply-' + String(queued!.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(queued!.meta, r) as never);
      const completed: Array<{ conversationId: string; archived: number }> = [];
      gen2.ctx.on('archive/completed', (p) => { completed.push(p); });
      const ctx = gen2.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      await ctx.parallel('conversation/turn-settled', { agentId: 'ups1883', conversationId: uuid, run: runId });
      const after = readLedger(dir).rows;
      const sumRow = after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined;
      expect(sumRow?.content).toBe(digestText);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe(digestText);
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(completed).toHaveLength(1);
      expect(completed[0]?.archived).toBeGreaterThan(0);
      expect(completed[0]).toMatchObject({ reason: 'summary' }); // 归档发生的回声带原因
      // 恰好一次：收束点重入不二次落边界 / 摘要行
      await ctx.parallel('conversation/turn-settled', { agentId: 'ups1883', conversationId: uuid, run: runId });
      const again = readLedger(dir).rows;
      expect(again.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(again.length).toBe(after.length);
      expect(completed).toHaveLength(1);
    } finally {
      await gen2.dispose();
    }
  }, 20_000);

  it('staleDigestOf 后续内容守卫：整理轮 committed 后会话又有真实 run → digest 不回捞、改投新整理轮（直落边界只对「整理轮是最后一轮」成立）', async () => {
    seedAgent('phi1883', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~phi1883';
    const digestText = '整理轮提交后、会话又续聊了——这份总结已过时。';
    const gen1 = await bootShellRows('phi1883');
    try {
      await seedBulkyConversation(gen1.ledger, uuid, 'phi1883', 6);
      const reviewRun = 'run-archive-run-' + Date.now();
      await gen1.ledger.settleRun(uuid, ['phi1883'], 'user', { role: 'agent', content: '总结已提交', agent_id: 'phi1883', requestId: 'reply-' + reviewRun, uuid, run: reviewRun }, reviewRun, 'completed', {
        submission: { result: digestText, status: 'completed', via: 'session_digest' }, deliverable: { kind: 'summary', via: 'session_digest' },
      });
      // 整理轮之后又有真实对话 run（用户新一轮）——digest 未覆盖它
      await new Promise((r) => setTimeout(r, 5));
      await gen1.ledger.settleRun(uuid, ['phi1883'], 'user', { role: 'agent', content: '续聊后的回复', agent_id: 'phi1883', requestId: 'reply-late', uuid, run: 'run-late' }, 'run-late', 'completed');
    } finally {
      await gen1.dispose();
    }
    const seenRunIds: string[] = [];
    const gen2 = await bootShellRows('phi1883', { seenRunIds });
    try {
      await gen2.archive.requestArchive(uuid);
      expect(seenRunIds).toHaveLength(1); // 旧 digest 不回捞 → 投递新整理轮
      const dir = path.join(ROOT, 'agents', 'phi1883', 'sessions', uuid);
      const after = readLedger(dir).rows;
      expect(after.some((r) => (r as { content?: string }).content === digestText)).toBe(false); // 过时总结未落摘要行
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).not.toBe(digestText);
    } finally {
      await gen2.dispose();
    }
  }, 20_000);


  it('整理轮以 error 收束（供应商 429）→ 不落边界、不落摘要行、进冷却；完成广播 archived=0 收口前端 pending；冷却内再触发不投递', async () => {
    seedAgent('chi1884', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~chi1884';
    const h = await bootShellRows('chi1884');
    let queued: DeliverOptions | undefined;
    (h.conversation as unknown as { deliver: DeliverFn }).deliver = async (_agentId: string, _inbound: string, options?: DeliverOptions) => {
      queued = options;
      return { kind: 'queued', handle: uuid };
    };
    try {
      await seedBulkyConversation(h.ledger, uuid, 'chi1884', 6);
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, string> }).pending;
      const completed: Array<{ conversationId: string; archived: number }> = [];
      h.ctx.on('archive/completed', (p) => { completed.push(p); });
      void h.archive.requestArchive(uuid);
      for (let i = 0; i < 100 && queued === undefined; i++) await new Promise((r) => setTimeout(r, 20));
      expect(queued).toBeDefined();
      const dir = path.join(ROOT, 'agents', 'chi1884', 'sessions', uuid);
      const runId = 'run-' + String(queued!.requestId);
      // 整理轮起跑即被供应商拒绝（steps=0 以 error 收束）——捞不到 digest 就不落边界（否则零总结出清）
      await h.ledger.settleRun(uuid, ['chi1884'], 'user', { role: 'agent', content: '', agent_id: 'chi1884', requestId: 'reply-' + String(queued!.requestId), uuid, run: runId }, runId, 'error');
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      await ctx.parallel('conversation/turn-settled', { agentId: 'chi1884', conversationId: uuid, run: runId });
      for (let i = 0; i < 100 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 20));
      const after = readLedger(dir).rows;
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction')).toEqual([]);
      expect(after.some((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)).toBe(false);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBeNull();
      expect(completed).toEqual([{ agentId: 'chi1884', conversationId: uuid, archived: 0, reason: 'review-failed' }]);
      expect(pendingOf().has(uuid)).toBe(false);
      // 会话仍超阈，但失败已进冷却：收束点再触发不投递（立即重试只会再撞同一个错误）
      await h.archive.maybeRequestArchive(uuid);
      expect(h.stub.seenRunIds).toEqual([]);
      expect((h.archive as unknown as { lastCompactionAt: Map<string, number> }).lastCompactionAt.has(uuid)).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('超窗兜底撞上在途整理轮（end 未落）→ 不落边界、不记收口；其真实收束点到达时照常收尾', async () => {
    seedAgent('psi1884', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~psi1884';
    const digestText = '在途整理轮最终提交的总结。';
    const h = await bootShellRows('psi1884');
    let queued: DeliverOptions | undefined;
    (h.conversation as unknown as { deliver: DeliverFn }).deliver = async (_agentId: string, _inbound: string, options?: DeliverOptions) => {
      queued = options;
      return { kind: 'queued', handle: uuid };
    };
    try {
      await seedBulkyConversation(h.ledger, uuid, 'psi1884', 6);
      void h.archive.requestArchive(uuid);
      for (let i = 0; i < 100 && queued === undefined; i++) await new Promise((r) => setTimeout(r, 20));
      const runId = 'run-' + String(queued!.requestId);
      // 整理轮在途：已有注入事件、尚无 run-end → 等待窗超时兜底到达
      await h.ledger.journalInject(uuid, runId, '在途整理轮的注入事件', 'inj-1884');
      const archive = h.archive as unknown as { fallbackSettle(review: { uuid: string; runId: string; requestedAt: number; settled: Promise<void> }): Promise<void> };
      await archive.fallbackSettle({ uuid, runId, requestedAt: Date.now(), settled: new Promise<void>(() => {}) });
      const dir = path.join(ROOT, 'agents', 'psi1884', 'sessions', uuid);
      expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction')).toEqual([]);
      // 整理轮随后正常收束并提交 digest → 收束点收尾（未被兜底记为已收口）
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'psi1884', conversationId: uuid, runId, toolCallId: 'tc-d1', meta: queued!.meta });
      await h.ledger.settleRun(uuid, ['psi1884'], 'user', { role: 'agent', content: '总结已提交', agent_id: 'psi1884', requestId: 'reply-' + String(queued!.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(queued!.meta, r) as never);
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      await ctx.parallel('conversation/turn-settled', { agentId: 'psi1884', conversationId: uuid, run: runId });
      const after = readLedger(dir).rows;
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe(digestText);
    } finally {
      await h.dispose();
    }
  }, 20_000);


  it('整理轮并发闸：同拍 4 个达阈会话 → 请求段串行（同时 ≤1 个 requestReview 在途），其余 FIFO 排队；全部最终入队', async () => {
    const agent = 'mu1887';
    seedAgent(agent, { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows(agent, { digestText: '并发闸测试总结。' });
    try {
      const uuids = ['user~mu1887', 'u2~mu1887', 'u3~mu1887', 'u4~mu1887'];
      for (const u of uuids) await seedBulkyConversation(h.ledger, u, agent, 6);
      // 请求段落账（deliverRow 请求行）的并发观测：包一层 deliverRow 计数在途峰值
      const ledger = h.ledger as unknown as { deliverRow: (uuid: string, roster: string[], kind: string, row: Record<string, unknown>) => Promise<void> };
      const orig = ledger.deliverRow.bind(h.ledger);
      let inflight = 0; let peak = 0; const reviewRows: string[] = [];
      ledger.deliverRow = async (uuid: string, roster: string[], kind: string, row: Record<string, unknown>) => {
        const isReq = row.source === ARCHIVE_REVIEW_REQUEST_SOURCE;
        if (isReq) { inflight++; peak = Math.max(peak, inflight); await new Promise((r) => setTimeout(r, 15)); }
        try { return await orig(uuid, roster, kind, row); } finally { if (isReq) { inflight--; reviewRows.push(uuid); } }
      };
      await Promise.all(uuids.map((u) => h.archive.requestArchive(u)));
      expect(reviewRows).toHaveLength(4);
      expect(peak).toBe(1); // 同时只有 1 个请求段在途
      expect(h.stub.seenRunIds).toHaveLength(4);
      for (const u of uuids) {
        const dir = path.join(ROOT, 'agents', agent, 'sessions', u);
        expect(readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      }
    } finally {
      await h.dispose();
    }
  }, 30_000);


  it('②：等待窗排除请求时刻在途 run——其收束不得被当作整理轮完成（边界须在整理轮之后落）', async () => {
    // 判据：请求时刻账本里已存在且未收束的 run 排除；整理轮（请求后新 run）
    // 收束才落边界。按「任一 run endTs ≥ requestedAt」会把请求时刻在途 run 的
    // run-end 当作整理轮完成 → 边界先于整理轮落 → 请求行被本代边界 shadow
    // → 整理轮回放看不到指令。
    seedAgent('sigma1510', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    let h: Awaited<ReturnType<typeof bootShellRows>>;
    h = await bootShellRows('sigma1510');
    try {
      const uuid = 'user~sigma1510';
      // 在途 run：已有注入事件、尚无 run-end（请求时刻的 inflight 快照应含它）
      await h.ledger.journalInject(uuid, 'run-inflight', '在途 run 的注入事件（尚无 run-end）', 'inj-inflight');
      // 机制信被判 busy 排队：deliver 只登记不执行（整理轮由测试稍后模拟「链跑消费」）
      const digestText = '在途 run 排除后的整理总结。';
      let queued: { agentId: string; inbound: string; options: Record<string, unknown> } | undefined;
      (h.conversation as unknown as { deliver: (agentId: string, inbound: string, options?: Record<string, unknown>) => Promise<unknown> }).deliver =
        async (agentId: string, inbound: string, options?: Record<string, unknown>) => {
          queued = { agentId, inbound, options: options ?? {} };
          return { kind: 'queued', handle: uuid };
        };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, string> }).pending;
      void h.archive.requestArchive(uuid);
      // 等请求行落账 + 进入等待窗
      for (let i = 0; i < 100 && !pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 20));
      // 在途 run 在请求后收束（settle 晚于请求）——按「任一 run endTs ≥ requestedAt」会被
      // 其 run-end 骗过并落边界
      await h.ledger.settleRun(uuid, ['sigma1510'], 'user', { role: 'agent', content: '在途 run 终稿', agent_id: 'sigma1510', requestId: 'reply-inflight', uuid, run: 'run-inflight' }, 'run-inflight', 'completed');
      // 其收束点（非整理轮 → 触发检测，在途编排 pending 已置位 → 不动）
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      await ctx.parallel('conversation/turn-settled', { agentId: 'sigma1510', conversationId: uuid, run: 'run-inflight' });
      await new Promise((r) => setTimeout(r, 100));
      const early = readLedger(path.join(ROOT, 'agents', 'sigma1510', 'sessions', uuid)).rows
        .find((r) => (r as { type?: string }).type === 'compaction');
      expect(early).toBeUndefined(); // 在途 run 收束不得触发落边界
      // 链跑消费排队机制信：整理轮启动并提交 digest、收束
      expect(queued).toBeDefined();
      const runId = 'run-' + String(queued!.options.requestId);
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'sigma1510', conversationId: uuid, runId, toolCallId: 'tc-d1', meta: queued!.options.meta as Record<string, unknown> });
      await h.ledger.settleRun(uuid, ['sigma1510'], 'user', { role: 'agent', content: '整理完成', agent_id: 'sigma1510', requestId: 'reply-' + String(queued!.options.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(queued!.options.meta as Record<string, unknown>, r) as never);
      await ctx.parallel('conversation/turn-settled', { agentId: 'sigma1510', conversationId: uuid, run: runId }); // 整理轮收束点 → 收尾
      for (let i = 0; i < 100 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 100));
      const dir = path.join(ROOT, 'agents', 'sigma1510', 'sessions', uuid);
      const after = readLedger(dir).rows;
      const cmp = after.find((r) => (r as { type?: string }).type === 'compaction') as { boundarySeq?: number; seq?: number } | undefined;
      const sumRow = after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined;
      // 整理轮被等到：digest 落摘要行（边界先落会让整理轮看不到指令 → 无 digest）
      expect(sumRow?.content).toBe(digestText);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe(digestText);
      expect(cmp).toBeDefined();
    } finally {
      await h.dispose();
    }
  }, 20_000);

  // ---- restart_shell 续跑 × 归档整理轮：续跑注入与
  // boot 自愈归档竞态 → 归档请求撞 busy 排队 → 整理轮空转收束、
  // 边界照落、数十万 token 无总结出清 ----

  it('现场回放：续跑轮在途时归档请求排队 → 续跑轮收束后整理轮首读历史，指令行在时间线末（不被在途轮轨迹压住）', async () => {
    seedAgent('omega1632', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const digestText = '续跑轮之后提交的整理总结。';
    let h: Awaited<ReturnType<typeof bootShellRows>>;
    h = await bootShellRows('omega1632', { digestText });
    try {
      const uuid = 'user~omega1632';
      await seedBulkyConversation(h.ledger, uuid, 'omega1632', 6);
      // 新壳 boot 后「已重启」续跑轮在途（有注入事实、未收束）
      await h.ledger.journalInject(uuid, 'run-restarted-1', '壳已重启完成（续跑注入）', 'inj-restarted-1');
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, unknown> }).pending;
      // archiveAll 自愈的归档请求撞 busy：机制信只登记不执行（排队）
      let queued: { agentId: string; inbound: string; options: Record<string, unknown> } | undefined;
      (h.conversation as unknown as { deliver: (agentId: string, inbound: string, options?: Record<string, unknown>) => Promise<unknown> }).deliver =
        async (agentId: string, inbound: string, options?: Record<string, unknown>) => {
          queued = { agentId, inbound, options: options ?? {} };
          return { kind: 'queued', handle: uuid };
        };
      void h.archive.requestArchive(uuid);
      for (let i = 0; i < 100 && !(pendingOf().has(uuid) && queued !== undefined); i++) await new Promise((r) => setTimeout(r, 20));
      expect(queued).toBeDefined();
      // 续跑轮收束（终稿行 + run-end）——排队信此后才被链跑消费
      await h.ledger.settleRun(uuid, ['omega1632'], 'user', { role: 'agent', content: '续跑终稿', agent_id: 'omega1632', requestId: 'reply-restarted-1', uuid, run: 'run-restarted-1' }, 'run-restarted-1', 'completed');
      const runId = 'run-' + String(queued!.options.requestId);
      // 整理轮首步读历史（自身 run 事实尚未起步——excludeRun 同 driveRun 口径）
      const hist = h.ledger.historyMessagesFor(uuid, { excludeRun: runId });
      const last = hist.at(-1)?.content ?? '';
      // 指令行须是历史末条——请求行按落账时刻排进续跑轮步流之前会让末条 = 续跑终稿，模型看不见当前指令
      expect(last).toContain('[归档整理]');
      expect(hist.at(-2)?.content).toContain('续跑终稿');
      // 整理轮跑完（真工具链提交 digest）→ 摘要行落账、边界在其后
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'omega1632', conversationId: uuid, runId, toolCallId: 'tc-d-1', meta: queued!.options.meta as Record<string, unknown> });
      await h.ledger.settleRun(uuid, ['omega1632'], 'user', { role: 'agent', content: '整理完成', agent_id: 'omega1632', requestId: 'reply-' + String(queued!.options.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(queued!.options.meta as Record<string, unknown>, r) as never);
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'omega1632', conversationId: uuid, run: runId }); // 整理轮收束点 → 收尾
      for (let i = 0; i < 100 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 100));
      const after = readLedger(path.join(ROOT, 'agents', 'omega1632', 'sessions', uuid)).rows;
      const sumRow = after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined;
      expect(sumRow?.content).toBe(digestText);
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('收尾判据 = 整理轮自身的收束点：请求后才起步的无关 run 收束（其收束点到达）不被当作整理轮完成', async () => {
    // 判据 = 整理轮自身的收束点事件（无关 run 的收束点 = 触发检测面）
    seedAgent('psi1632', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const digestText = '无关轮之后整理轮提交的总结。';
    let h: Awaited<ReturnType<typeof bootShellRows>>;
    h = await bootShellRows('psi1632', { digestText });
    try {
      const uuid = 'user~psi1632';
      await seedBulkyConversation(h.ledger, uuid, 'psi1632', 6);
      let queued: { options: Record<string, unknown> } | undefined;
      (h.conversation as unknown as { deliver: (agentId: string, inbound: string, options?: Record<string, unknown>) => Promise<unknown> }).deliver =
        async (_agentId: string, _inbound: string, options?: Record<string, unknown>) => {
          queued = { options: options ?? {} };
          return { kind: 'queued', handle: uuid };
        };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, unknown> }).pending;
      void h.archive.requestArchive(uuid);
      for (let i = 0; i < 100 && !(pendingOf().has(uuid) && queued !== undefined); i++) await new Promise((r) => setTimeout(r, 20));
      const dir = path.join(ROOT, 'agents', 'psi1632', 'sessions', uuid);
      const compactionOf = () => readLedger(dir).rows.find((r) => (r as { type?: string }).type === 'compaction');
      // 请求之后才起步的无关 run 收束——不是整理轮信号
      await h.ledger.settleRun(uuid, ['psi1632'], 'user', { role: 'agent', content: '无关轮终稿', agent_id: 'psi1632', requestId: 'reply-unrelated', uuid, run: 'run-unrelated' }, 'run-unrelated', 'completed');
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      await ctx.parallel('conversation/turn-settled', { agentId: 'psi1632', conversationId: uuid, run: 'run-unrelated' });
      await new Promise((r) => setTimeout(r, 100));
      expect(compactionOf()).toBeUndefined(); // 无关 run 收束不落边界（否则请求行被 shadow → 整理轮空跑）
      const runId = 'run-' + String(queued!.options.requestId);
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'psi1632', conversationId: uuid, runId, toolCallId: 'tc-d-1', meta: queued!.options.meta as Record<string, unknown> });
      await h.ledger.settleRun(uuid, ['psi1632'], 'user', { role: 'agent', content: '整理完成', agent_id: 'psi1632', requestId: 'reply-' + String(queued!.options.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(queued!.options.meta as Record<string, unknown>, r) as never);
      await ctx.parallel('conversation/turn-settled', { agentId: 'psi1632', conversationId: uuid, run: runId }); // 整理轮收束点 → 收尾
      for (let i = 0; i < 100 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 100));
      expect(compactionOf()).toBeDefined();
      expect((readLedger(dir).rows.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined)?.content).toBe(digestText);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('requestArchive 合并在途编排：并发请求与 maybeArchive 等到同一次编排收束（不静默即返）', async () => {
    seedAgent('chi1632', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = await bootShellRows('chi1632', { digestText: '合并编排的总结。' });
    try {
      const uuid = 'user~chi1632';
      await seedBulkyConversation(h.ledger, uuid, 'chi1632', 6);
      // 整理轮投递先挂起（在途），放行后照常跑 stub 整理轮
      const orig = h.conversation.deliver;
      let deliverCalls = 0;
      (h.conversation as unknown as { deliver: typeof orig }).deliver = async (agentId: string, inbound: string, options?: DeliverOptions) => {
        deliverCalls += 1;
        await gate;
        return orig(agentId, inbound, options);
      };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, unknown> }).pending;
      const p1 = h.archive.requestArchive(uuid);
      let joinedDone = false;
      const p2 = h.archive.requestArchive(uuid).then(() => { joinedDone = true; });
      const p3 = h.archive.maybeArchive(uuid).then(() => { joinedDone = true; });
      for (let i = 0; i < 100 && !(pendingOf().has(uuid) && deliverCalls === 1); i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 100));
      expect(deliverCalls).toBe(1); // 同会话至多一次整理轮
      expect(joinedDone).toBe(false); // 后到者须等到同一次编排收束——静默即返会分不清「已收束」与「在途」
      release();
      await Promise.all([p1, p2, p3]);
      const after = readLedger(path.join(ROOT, 'agents', 'chi1632', 'sessions', uuid)).rows;
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
      expect(deliverCalls).toBe(1);
    } finally {
      release();
      await h.dispose();
    }
  }, 20_000);

  // ---- 每轮收束点触发（轮间让位）：
  // goal 续轮链 19 轮 1.5 小时 223k → 1.05M 撞模型硬上限 400，
  // 阈值 60k 零次触发（链尾 run-settled 整段不发）；链尾才跑的整理轮自身
  // prompt 1.04M，险些跟着 400 ----

  it('链中触发：收束点 → 整理信 priority 入队即返回（边界未落）→ 整理轮在途期间后续收束点不重复投递 → 整理轮收束点兑现（digest 落摘要行 + 边界）→ 冷却窗内不触发', async () => {
    seedAgent('nu1858', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const digestText = '链中整理轮提交的总结。';
    let queued: { options: DeliverOptions } | undefined; // DeliverOptions 无索引签名
    const h = await bootShellRows('nu1858', { digestText });
    try {
      const uuid = 'user~nu1858';
      await seedBulkyConversation(h.ledger, uuid, 'nu1858', 6);
      // 链中形态：门仍由本 run 持有 → deliver 撞 busy 只登记排队（priority 插队头），
      // 整理轮由链跑在收束点之后消费
      (h.conversation as unknown as { deliver: typeof h.conversation.deliver }).deliver =
        async (_agentId: string, _inbound: string, options?: DeliverOptions) => {
          queued = { options: options ?? {} };
          return { kind: 'queued', handle: uuid };
        };
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, unknown> }).pending;
      const dir = path.join(ROOT, 'agents', 'nu1858', 'sessions', uuid);
      const rowsNow = () => readLedger(dir).rows;
      const compactionOf = () => rowsNow().find((r) => (r as { type?: string }).type === 'compaction');
      // 第 1 轮收束点：超阈 → 整理信入队即返回（链跑 await 的是「入队」，不是编排收束）
      await ctx.parallel('conversation/turn-settled', { agentId: 'nu1858', conversationId: uuid, run: 'run-round-1' });
      expect(queued).toBeDefined();
      expect(queued!.options.priority).toBe(true);
      expect(pendingOf().has(uuid)).toBe(true); // 收束段挂起（等整理轮收束点）
      expect(compactionOf()).toBeUndefined(); // 边界未落——整理轮还没跑
      const reviewReq = String(queued!.options.requestId);
      const reviewRun = 'run-' + reviewReq;
      const reviewMeta = queued!.options.meta as Record<string, unknown>;
      // 第 2 轮收束点（整理轮仍在队列）：在途编排合并，不重复投递
      queued = undefined;
      await ctx.parallel('conversation/turn-settled', { agentId: 'nu1858', conversationId: uuid, run: 'run-round-2' });
      expect(queued).toBeUndefined();
      // 链跑消费整理信：整理轮跑完（真工具链提交 digest）+ 收束 → 其收束点兑现收尾
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      const r = await tools.execute({ name: 'session_digest', args: { text: digestText }, agentId: 'nu1858', conversationId: uuid, runId: reviewRun, toolCallId: 'tc-d-1', meta: reviewMeta });
      await h.ledger.settleRun(uuid, ['nu1858'], 'user', { role: 'agent', content: '整理完成', agent_id: 'nu1858', requestId: 'reply-' + reviewReq, uuid, run: reviewRun }, reviewRun, 'completed', reviewFactsOf(reviewMeta, r) as never);
      await ctx.parallel('conversation/turn-settled', { agentId: 'nu1858', conversationId: uuid, run: reviewRun });
      // 收束点兑现：digest 落摘要行 + 边界——链跑 await 的正是这一步，返回时已落定
      expect(compactionOf()).toBeDefined();
      expect((rowsNow().find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string } | undefined)?.content).toBe(digestText);
      for (let i = 0; i < 100 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 20));
      expect(pendingOf().has(uuid)).toBe(false);
      // 压缩后冷却窗：下一轮收束点不触发
      queued = undefined;
      await ctx.parallel('conversation/turn-settled', { agentId: 'nu1858', conversationId: uuid, run: 'run-round-3' });
      expect(queued).toBeUndefined();
    } finally {
      await h.dispose();
    }
  }, 20_000);

  // ---- session_digest 长度护栏（单代 23.6 万字 ≈ 15 万 token，
  // 单独超过自会话硬上限——取舍规则对失控总结无兜底）----

  it('护栏：超 maxDigestChars → ok:false 拒收（理由带当前字数 / 上限 / 取舍指令）；首代被拒收 = 无 digest → 不落边界；恰等于上限照常收录', async () => {
    seedAgent('cap1754', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03, maxDigestChars: 120 } });
    const over = '超'.repeat(121);
    const h = await bootShellRows('cap1754', { digestText: over });
    try {
      const uuid = 'user~cap1754';
      await seedBulkyConversation(h.ledger, uuid, 'cap1754', 6);
      await h.archive.requestArchive(uuid);
      const dir = path.join(ROOT, 'agents', 'cap1754', 'sessions', uuid);
      const after = readLedger(dir).rows;
      // 被拒收 = 无 digest：首代无上一代摘要可沿用 → 不落边界、摘要行缺席、回放头无
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction')).toEqual([]);
      expect(after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)).toBeUndefined();
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBeNull();
      // 拒收理由可行动：带上限值与取舍指令（模型据此重写——请求指令仍不写数字）
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<{ ok: boolean; error?: string; output?: unknown }> };
      const meta = REVIEW_META;
      const rejected = await tools.execute({ name: 'session_digest', args: { text: over }, agentId: 'cap1754', conversationId: uuid, runId: 'run-archive-run-x', toolCallId: 'tc-cap-1', meta });
      expect(rejected.ok).toBe(false);
      expect(rejected.error).toContain('121');
      expect(rejected.error).toContain('120');
      expect(rejected.error).toContain('重写而非续写');
      // 恰等于上限放行
      const accepted = await tools.execute({ name: 'session_digest', args: { text: '好'.repeat(120) }, agentId: 'cap1754', conversationId: uuid, runId: 'run-archive-run-x', toolCallId: 'tc-cap-2', meta });
      expect(accepted).toMatchObject({ ok: true, submit: { status: 'completed' } });
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('回捞面：账本里超限的 digest（护栏上线前提交 / 配置收紧后）视同缺席——不落摘要行、照常投递新整理轮', async () => {
    seedAgent('cap1754b', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03, maxDigestChars: 100 } });
    const uuid = 'user~cap1754b';
    const over = '旧'.repeat(500);
    const gen1 = await bootShellRows('cap1754b');
    try {
      await seedBulkyConversation(gen1.ledger, uuid, 'cap1754b', 6);
      const reviewRun = 'run-archive-run-' + Date.now();
      // 账本事实面：护栏外提交的 run-end submission（配置收紧后超限）
      await gen1.ledger.settleRun(uuid, ['cap1754b'], 'user', { role: 'agent', content: '总结已提交', agent_id: 'cap1754b', requestId: 'reply-' + reviewRun, uuid, run: reviewRun }, reviewRun, 'completed', {
        submission: { result: over, status: 'completed', via: 'session_digest' }, deliverable: { kind: 'summary', via: 'session_digest' },
      });
    } finally {
      await gen1.dispose();
    }
    const seenRunIds: string[] = [];
    const gen2 = await bootShellRows('cap1754b', { seenRunIds });
    try {
      await gen2.archive.requestArchive(uuid);
      // 超限 digest 不被当作可直落的 stale digest：照常投递一轮新整理（而非消费它落边界）
      expect(seenRunIds).toHaveLength(1);
      const dir = path.join(ROOT, 'agents', 'cap1754b', 'sessions', uuid);
      const after = readLedger(dir).rows;
      // 新整理轮（缺省壳）提交了合限总结 → 摘要行 = 新总结，不是账本里那份超限旧 digest
      expect(after.find((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)?.content).not.toBe(over);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).not.toBe(over);
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(1);
    } finally {
      await gen2.dispose();
    }
  }, 20_000);

  // ---- 前代 archive-summary 行随代物理归档（主日志 15MB 里 98.6%
  // 是 354 代摘要行，物理回收对它们永不触碰）----

  it('旧代摘要行随代物理归档：第二次压缩把第一代摘要行搬进归档段，最新一代留主日志作回放头；compaction 事件两代都留', async () => {
    seedAgent('sum1755', { archive: { maxContextTokens: 1000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('sum1755', { digestText: '第一代总结。' });
    try {
      const uuid = 'user~sum1755';
      const dir = path.join(ROOT, 'agents', 'sum1755', 'sessions', uuid);
      const segTextAll = () => fs.readdirSync(path.join(dir, 'archive'))
        .filter((n) => n.startsWith('history_'))
        .map((n) => {
          const raw = fs.readFileSync(path.join(dir, 'archive', n));
          return n.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
        })
        .join('\n');
      const summariesInMain = () => readLedger(dir).rows
        .filter((r) => (r as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE)
        .map((r) => (r as { content?: string }).content);
      await seedBulkyConversation(h.ledger, uuid, 'sum1755', 6);
      await h.archive.requestArchive(uuid);
      expect(summariesInMain()).toEqual(['第一代总结。']);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe('第一代总结。');
      // 第二代：新行 + 新总结（替换 deliver 以提交另一份 digest）
      await seedBulkyConversation(h.ledger, uuid, 'sum1755', 6, 100);
      const tools = h.ctx.get('tools') as unknown as { execute(call: Record<string, unknown>): Promise<unknown> };
      (h.conversation as unknown as { deliver: (agentId: string, inbound: string, options?: Record<string, unknown>) => Promise<unknown> }).deliver =
        async (agentId: string, _inbound: string, options?: Record<string, unknown>) => {
          const runId = 'run-' + String(options?.requestId);
          const r = await tools.execute({ name: 'session_digest', args: { text: '第二代总结。' }, agentId, conversationId: uuid, runId, toolCallId: 'tc-d2', meta: options?.meta as Record<string, unknown> });
          await h.ledger.settleRun(uuid, [agentId], 'user', { role: 'agent', content: '整理完成', agent_id: agentId, requestId: 'reply-' + String(options?.requestId), uuid, run: runId }, runId, 'completed', reviewFactsOf(options?.meta as Record<string, unknown> | undefined, r) as never);
          await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> }).parallel('conversation/turn-settled', { agentId, conversationId: uuid, run: runId });
          return { kind: 'run', result: { text: '整理完成', finish: 'completed' } };
        };
      await h.archive.requestArchive(uuid);
      const after = readLedger(dir).rows;
      // 主日志只剩最新一代摘要行（回放头）；旧代在归档段
      expect(summariesInMain()).toEqual(['第二代总结。']);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe('第二代总结。');
      expect(segTextAll()).toContain('第一代总结。');
      // 第二代摘要行不在归档段（留主日志作回放头）。按行判而非按文本：整理轮的
      // run-end 行自带 submission（digest 正文是 run 事实），随整理轮进段是合法的——
      // 要锁的是「摘要行（ARCHIVE_SUMMARY_SOURCE）没被搬走」
      const segRows = segTextAll().split('\n').flatMap((l) => { try { return [JSON.parse(l) as { source?: string; content?: string }]; } catch { return []; } });
      expect(segRows.some((r) => r.source === ARCHIVE_SUMMARY_SOURCE && r.content === '第二代总结。')).toBe(false);
      expect(segRows.some((r) => r.source === ARCHIVE_SUMMARY_SOURCE && r.content === '第一代总结。')).toBe(true);
      // compaction 事件两代都永留主日志（audit 面）
      expect(after.filter((r) => (r as { type?: string }).type === 'compaction').length).toBe(2);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  // ---- 归档预算与模型真实上下文窗口对齐 ----

  it('①：配置上限 > 真实上限——超限 400 解析出窗口 → 学习持久化 + 下一 run 前归档触发；压缩后超限事实被消费', async () => {
    // 自定义内网模型 ~200K，maxContextTokens 缺省 1M → 阈值 500K；
    // 活跃 token 远低于阈值即 400，三个触发器永不命中 → 永久 400 循环。
    // 按比例缩小：配置 1M / 模型窗口 2000 / 活跃 ≈1800（低于配置阈值 128K，高于模型半窗 1000）。
    seedAgent('omega1876', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('omega1876', { modelRef: { provider: 'intranet', model: 'qwen-72b' } });
    try {
      const uuid = 'user~omega1876';
      const dir = path.join(ROOT, 'agents', 'omega1876', 'sessions', uuid);
      const compactions = () => readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length;
      const svc = h.archive as unknown as {
        budgetsFor(u: string): { maxContextTokens: number };
        triggerCtxOf(u: string): { activeTokens: number; overflow?: { errorMessage: string } };
        pending: Map<string, string>;
      };
      await seedBulkyConversation(h.ledger, uuid, 'omega1876', 6);
      const active = svc.triggerCtxOf(uuid).activeTokens;
      expect(active).toBeGreaterThan(1_000); // 高于模型半窗
      expect(active).toBeLessThan(128_000); // 远低于配置阈值（按配置口径永不触发）
      // 400 前：窗口未知 → 假定 256K（探测失败默认 256K）
      expect(svc.budgetsFor(uuid).maxContextTokens).toBe(256_000);
      expect(svc.triggerCtxOf(uuid).overflow).toBeUndefined();
      // 模型以 400 拒绝（OpenAI 形态：报错带窗口与请求量）→ 收束点
      await h.ledger.settleRun(uuid, ['omega1876'], 'user', { role: 'agent', content: '', agent_id: 'omega1876', requestId: 'reply-ovf', uuid, run: 'run-ovf' },
        'run-ovf', 'error', { errorMessage: 'LLM HTTP 400: {"error":{"message":"This model\'s maximum context length is 2000 tokens. However, you requested 2500 tokens (2400 in the messages, 100 in the completion). Please reduce your prompt or output tokens.","type":"invalid_request_error","code":"context_length_exceeded"}}' });
      expect(svc.triggerCtxOf(uuid).overflow?.errorMessage).toContain('maximum context length');
      void (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'omega1876', conversationId: uuid, run: 'run-ovf' });
      for (let i = 0; i < 100 && svc.pending.has(uuid); i++) await new Promise((r) => setTimeout(r, 100));
      expect(compactions()).toBe(1); // 下一 run 前归档已触发并落边界
      // 学习持久化：按会话模型归属，窗口 = 报错解析值；预算随之钳位（阈值 1000 < 活跃 1800）
      const learned = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'omega1876', 'archive-model-windows.json'), 'utf-8')) as { v: number; models: Record<string, { window?: number; below?: number }> };
      expect(learned.v).toBe(1);
      expect(learned.models['intranet/qwen-72b']).toMatchObject({ window: 2_000 });
      expect(learned.models['intranet/qwen-72b']?.below).toBeUndefined();
      expect(svc.budgetsFor(uuid).maxContextTokens).toBe(2_000);
      // 压缩后超限事实被消费（失败 run 属压缩前代）：触发判定不命中（单看判定面——冷却另算）
      expect(svc.triggerCtxOf(uuid).overflow).toBeUndefined();
      expect((h.archive as unknown as { triggerHit(u: string, c: unknown): boolean }).triggerHit(uuid, svc.triggerCtxOf(uuid))).toBe(false);
      expect(compactions()).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('②：报错解析不到窗口数值——记录上界（活跃估算）；换代后滞回窗内的超限事实照样触发（资源事实优先）', async () => {
    seedAgent('psi1876', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const uuid = 'user~psi1876';
    const dir = path.join(ROOT, 'agents', 'psi1876', 'sessions', uuid);
    const compactions = () => readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction').length;
    // 第一代壳：手工归档一次 → 账本有压缩代（滞回前提）；冷却锚是内存态，随换代蒸发
    const h1 = await bootShellRows('psi1876', { modelRef: { model: 'mystery' } });
    try {
      await seedBulkyConversation(h1.ledger, uuid, 'psi1876', 6);
      await h1.archive.requestArchive(uuid);
      expect(compactions()).toBe(1);
    } finally {
      await h1.dispose();
    }
    // 第二代壳（boot 自愈形态）：唯一的压缩后 run 以超限 400 收束（Anthropic 形态——无窗口数值）
    const h = await bootShellRows('psi1876', { modelRef: { model: 'mystery' } });
    try {
      const svc = h.archive as unknown as {
        triggerCtxOf(u: string): { activeTokens: number; runCountSinceCompaction: number; compacted: boolean; overflow?: unknown };
        pending: Map<string, string>;
      };
      await h.ledger.settleRun(uuid, ['psi1876'], 'user', { role: 'agent', content: '', agent_id: 'psi1876', requestId: 'reply-ovf2', uuid, run: 'run-ovf2' },
        'run-ovf2', 'error', { errorMessage: 'Error: prompt is too long' });
      const c = svc.triggerCtxOf(uuid);
      expect(c).toMatchObject({ compacted: true, runCountSinceCompaction: 1 }); // 滞回窗内（< 2）
      expect(c.overflow).toBeDefined();
      // 滞回窗内只认硬上限 = min(1M, below=活跃估算) → 活跃 > 活跃 为假：若无超限事实则不触发；
      // 资源事实优先 → 第二代压缩
      void (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'psi1876', conversationId: uuid, run: 'run-ovf2' });
      for (let i = 0; i < 100 && svc.pending.has(uuid); i++) await new Promise((r) => setTimeout(r, 100));
      expect(compactions()).toBe(2);
      const learned = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'psi1876', 'archive-model-windows.json'), 'utf-8')) as { models: Record<string, { window?: number; below?: number }> };
      expect(learned.models.mystery?.window).toBeUndefined();
      expect(learned.models.mystery?.below).toBe(c.activeTokens);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('③：连接池手配 contextWindow 直接钳位预算（无需 400）；学习值更小取 min；配置低于窗口时配置胜出；模型不可辨不钳', async () => {
    seedAgent('chi1876', { archive: { maxContextTokens: 1_000_000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const pool = { intranet: { base_url: 'http://x', models: [{ model: 'qwen-72b', contextWindow: 300_000 }, { model: 'tiny', contextWindow: 1.5 }] }, other: { base_url: 'http://y', models: [{ model: 'qwen-72b', contextWindow: 400_000 }] } };
    const h = await bootShellRows('chi1876', { modelRef: { provider: 'intranet', model: 'qwen-72b' }, pool });
    try {
      const svc = h.archive as unknown as { budgetsFor(u: string): { maxContextTokens: number } };
      expect(svc.budgetsFor('user~chi1876').maxContextTokens).toBe(300_000); // provider 在场只看该连接
      // 学习值更小（手配 1M 写错 / 真实 200K 的方向）→ min
      fs.writeFileSync(path.join(ROOT, 'agents', 'chi1876', 'archive-model-windows.json'), JSON.stringify({ v: 1, models: { 'qwen-72b': { window: 200_000, at: 1 } } }), 'utf-8');
      expect(svc.budgetsFor('user~chi1876').maxContextTokens).toBe(200_000); // 裸模型名键也命中（后缀归并）
      // 配置低于窗口 → 配置胜出（运营侧收紧有效；会话级 / 档键同理——钳位只在链尾取 min）
      fs.writeFileSync(path.join(ROOT, 'agents', 'chi1876', 'archive.json'), JSON.stringify({ maxContextTokens: 150_000 }), 'utf-8');
      expect(svc.budgetsFor('user~chi1876').maxContextTokens).toBe(150_000);
      // 机制桶档键同样被钳（物理窗口对桶不豁免）
      fs.writeFileSync(path.join(ROOT, 'agents', 'chi1876', 'archive-model-windows.json'), JSON.stringify({ v: 1, models: { 'qwen-72b': { window: 100_000, at: 1 } } }), 'utf-8');
      expect(svc.budgetsFor('chi1876~chi1876').maxContextTokens).toBe(100_000); // 档缺省 120K > 窗口 100K
      // 模型不可辨（stub 无 modelRefFor）→ 不钳：配置原值
      const bare = await bootShellRows('chi1876', { pool });
      try {
        expect((bare.archive as unknown as { budgetsFor(u: string): { maxContextTokens: number } }).budgetsFor('user~chi1876').maxContextTokens).toBe(150_000);
      } finally {
        await bare.dispose();
      }
    } finally {
      await h.dispose();
    }
  }, 20_000);
});

// ============================================================
// 自主压缩：session_digest 非整理轮形态——discover 恒可见进基线面；
// execute 两形态同一入口（via 命中 = 整理轮 submit / 否则 = archive.compactNow
// 当场落边界，返普通回执不带 submit 键——run 不收束）；防滥用闸 + 空账本前置；在途
// run 轨迹完整性。整理轮形态的用例在上文 describe。
// ============================================================
describe('自主压缩（session_digest 非整理轮形态）', () => {
  interface ExecOut { ok: boolean; error?: string; submit?: unknown; output?: Record<string, unknown> }
  type Exec = (call: Record<string, unknown>) => Promise<ExecOut>;
  interface Def { description: string; discover?: (f: { toolMode: string; meta?: Record<string, unknown> }) => boolean }
  const toolsOf = (h: { ctx: Context }): { execute: Exec; get(name: string): Def | undefined } =>
    h.ctx.get('tools') as unknown as { execute: Exec; get(name: string): Def | undefined };
  const compactionsOf = (dir: string) => readLedger(dir).rows.filter((r) => (r as { type?: string }).type === 'compaction');
  const maxSeqOf = (dir: string) => readLedger(dir).rows.reduce((m, r) => Math.max(m, r.seq ?? 0), 0);
  /** 非整理轮调用（无 meta）= 自主形态入口 */
  const selfCall = (exec: { execute: Exec }, uuid: string, runId: string, text: string): Promise<ExecOut> =>
    exec.execute({ name: 'session_digest', args: { text }, conversationId: uuid, runId, toolCallId: 'tc-' + runId });

  it('自主形态闭环：非整理轮调用 → 普通回执（无 submit 键）+ compaction 事件 / archive-summary 行各一 + 回放头 = 新总结 + reason self-summary + 冷却锚；boundary ≤ 调用时全表 max seq', async () => {
    seedAgent('selfA', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('selfA');
    try {
      const uuid = 'user~selfA';
      const dir = path.join(ROOT, 'agents', 'selfA', 'sessions', uuid);
      await seedBulkyConversation(h.ledger, uuid, 'selfA', 6);
      const seqAtCall = maxSeqOf(dir);
      const completed: Array<{ conversationId: string; archived: number; reason: string }> = [];
      h.ctx.on('archive/completed', (p) => { completed.push(p); });
      const r = await selfCall(toolsOf(h), uuid, 'run-self-1', '自主总结：阶段已收口，待办 X。');
      expect(r.ok).toBe(true);
      expect(r.submit).toBeUndefined(); // 无 submit 键 = 无契约 run 不收束（ac-agent-loop stopsOnSubmit）
      expect(r.output).toMatchObject({ compacted: true });
      expect(String(r.output?.note)).toContain('本轮剩余步骤仍跑在全量上下文里');
      expect(String(r.output?.note)).toContain('从下一轮起回放 = 这份总结 + 本 run 在压缩点之后的步骤 + 最近消息');
      expect(String(r.output?.note)).toContain('不可回读');
      expect(r.output?.tokensBefore as number).toBeGreaterThan(r.output?.tokensAfter as number);
      expect(completed).toEqual([{ agentId: 'selfA', conversationId: uuid, archived: expect.any(Number), reason: 'self-summary' }]);
      expect((h.archive as unknown as { lastCompactionAt: Map<string, number> }).lastCompactionAt.has(uuid)).toBe(true);
      const rows = readLedger(dir).rows;
      expect(compactionsOf(dir)).toHaveLength(1);
      expect(readDomainFacts(dir, 'selfA').compactions.at(-1)!.boundarySeq).toBeLessThanOrEqual(seqAtCall);
      const sum = rows.find((x) => (x as { source?: string }).source === ARCHIVE_SUMMARY_SOURCE) as { content?: string; requestId?: string };
      expect(sum?.content).toBe('自主总结：阶段已收口，待办 X。');
      expect(sum?.requestId).toMatch(/^self-run-self-1-\d+$/);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe('自主总结：阶段已收口，待办 X。');
      // 出清真的发生：阴影体量（≈5 × 500 token）远超回收闸（keep 3 ×2）→ 物理回收，bulky 行离开主日志
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(true);
      expect(rows.filter((x) => typeof x.content === 'string' && x.content.includes('x'.repeat(2000))).length).toBeLessThan(6);
      expect(r.output?.archived as number).toBeGreaterThanOrEqual(5);
      // 下一 run 回放：头 = 新总结；自主形态不投递整理轮
      const hist = h.ledger.historyMessagesFor(uuid);
      expect(hist.some((m) => m.role === 'user' && String(m.content).includes('自主总结：阶段已收口'))).toBe(true);
      expect(h.stub.seenRunIds).toEqual([]);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('在途 run 前半步事件行落在压缩边界内且物理回收发生 → 发起 run 自己的行留在主日志；下一 run 回放按步出清前半（整步、不拆 tool 对）、后半完整', async () => {
    // 形态：长 run 中途自主压缩——伪行体量 > keep×1.5 使 keep 只剩伪行、兜底闸取「末 20 条
    // 真实行」→ run 更早的行划入归档集（边界盖过它们）；阴影体量（bulky 行）≫ 回收闸 →
    // 物理回收搬段。发起 run 的行不进回收集（fold 的 run 伪行由主日志事实重建，
    // readDomainFacts 不读归档段）；逻辑出清按步判（stepShadowMapOf）：边界内的整步
    // （tool-call 与 result 同出）出清、边界后的步完整回放——「前半由摘要
    // 承载、后半由轨迹承载」。整轮回放会使自主压缩对下一 run 上下文零效果
    // （现场数字：估算 61220→45157，真实 prompt 158280→158394）。
    seedAgent('selfB', { archive: { maxContextTokens: 1000, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } }); // keep 30 / 门槛 60 / 回收闸 60
    const h = await bootShellRows('selfB');
    try {
      const uuid = 'user~selfB';
      const dir = path.join(ROOT, 'agents', 'selfB', 'sessions', uuid);
      const run = 'run-self-2';
      await seedBulkyConversation(h.ledger, uuid, 'selfB', 4); // ≈2000 token 阴影体量 ≫ 回收闸
      // 在途 run 前半：8 步（各 3 行：content / tool-call / tool-call-result）+ 第 9 步调用
      // session_digest（loop 在 execute 前已落 tool-call 行——事实 12）
      for (let i = 0; i < 8; i++) {
        await h.ledger.journalStep(uuid, run, {
          index: i, text: '前半步' + i + '：' + 'p'.repeat(400),
          toolCalls: [{ id: 'c' + i, name: 'read', arguments: JSON.stringify({ file_path: i + '.md' }) }],
          toolResults: [{ ok: true, output: 'R' + i }],
        });
      }
      await h.ledger.journalStep(uuid, run, { index: 8, text: '', toolCalls: [{ id: 'c8', name: 'session_digest', arguments: '{"text":"…"}' }], toolResults: [] });
      const firstSeq = readLedger(dir).rows.find((x) => (x as { type?: string }).type === 'step/content')!.seq!;
      const seqAtCall = maxSeqOf(dir);
      const r = await selfCall(toolsOf(h), uuid, run, '自主总结（在途 run 中途压缩）。');
      expect(r.ok).toBe(true);
      // 前提坐实 ①：物理回收发生（归档段在、bulky 行离开主日志）
      expect(fs.existsSync(path.join(dir, 'archive'))).toBe(true);
      expect(readLedger(dir).rows.filter((x) => typeof x.content === 'string' && x.content.includes('x'.repeat(2000)))).toEqual([]);
      // 前提坐实 ②：边界盖过本 run 前半行（它们按行级 shadow 判定已出清）
      const boundary = readDomainFacts(dir, 'selfB').compactions.at(-1)!.boundarySeq;
      expect(boundary).toBeGreaterThanOrEqual(firstSeq);
      expect(boundary).toBeLessThanOrEqual(seqAtCall);
      // 发起 run 的行留在主日志（物理回收集排除它——轨迹由主日志事实重建）
      expect(readLedger(dir).rows.filter((x) => (x as { type?: string }).type === 'step/content' && String((x as { text?: string }).text).startsWith('前半步'))).toHaveLength(8);
      // run 后半：补结果行 + 再走一步 + 收束（终稿行锚定轨迹）
      await h.ledger.journalToolResult(uuid, run, 'c8', 'session_digest', { ok: true, output: r.output });
      await h.ledger.journalStep(uuid, run, {
        index: 9, text: '后半步：压缩后继续。',
        toolCalls: [{ id: 'c9', name: 'grep', arguments: '{"pattern":"q"}' }],
        toolResults: [{ ok: true, output: 'G' }],
      });
      await h.ledger.settleRun(uuid, ['selfB'], 'user', { role: 'agent', content: '完成', agent_id: 'selfB', requestId: 'reply-self-2', uuid, run }, run, 'completed');
      // 下一 run 回放：边界盖过的整步（调用 + 结果同出，无孤儿 tool 行）不在；边界后的步
      // （前半余步 + 后半）完整；回放头 = 新总结，其后首个轨迹消息是 assistant（不拆 tool 对）
      const hist = h.ledger.historyMessagesFor(uuid);
      const callIds = hist.flatMap((m) => (Array.isArray(m.tool_calls) ? m.tool_calls.map((tc) => tc.id) : []));
      const resultIds = hist.map((m) => m.tool_call_id).filter((id) => id !== undefined);
      const b2 = readDomainFacts(dir, 'selfB').compactions.at(-1)!.boundarySeq;
      const stepRows = readLedger(dir).rows.filter((x) => ['step/tool-call', 'step/content'].includes(String((x as { type?: string }).type)));
      const below = (x: { seq?: number }) => (x.seq ?? 0) <= b2;
      const shadowedCalls = stepRows.filter((x) => (x as { type?: string }).type === 'step/tool-call' && below(x)).map((x) => String((x as { toolCallId?: string }).toolCallId));
      const keptCalls = stepRows.filter((x) => (x as { type?: string }).type === 'step/tool-call' && !below(x)).map((x) => String((x as { toolCallId?: string }).toolCallId));
      expect(shadowedCalls.length).toBeGreaterThan(0); // 前提：边界确实盖过了前半步
      expect(keptCalls).toContain('c9');
      for (const id of shadowedCalls) { expect(callIds).not.toContain(id); expect(resultIds).not.toContain(id); }
      expect(callIds).toEqual(expect.arrayContaining(keptCalls));
      expect(resultIds).toEqual(expect.arrayContaining(keptCalls));
      // 协议合法：每个 tool 行的 id 此前已由某 assistant.tool_calls 发出，且无悬空调用
      const pending = new Set<string>();
      for (const m of hist) {
        for (const tc of (Array.isArray(m.tool_calls) ? m.tool_calls : [])) pending.add(tc.id as string);
        if (m.tool_call_id !== undefined) { expect(pending.has(m.tool_call_id)).toBe(true); pending.delete(m.tool_call_id); }
      }
      expect([...pending]).toEqual([]);
      // 正文按步同判：边界前的前半步正文不在、边界后的在；后半与终稿在
      for (const x of stepRows.filter((x) => (x as { type?: string }).type === 'step/content' && below(x))) {
        expect(hist.some((m) => String(m.content).includes(String((x as { text?: string }).text).slice(0, 4)))).toBe(false);
      }
      for (const x of stepRows.filter((x) => (x as { type?: string }).type === 'step/content' && !below(x) && String((x as { text?: string }).text) !== '')) {
        expect(hist.some((m) => String(m.content).includes(String((x as { text?: string }).text).slice(0, 4)))).toBe(true);
      }
      expect(hist.some((m) => String(m.content).includes('后半步'))).toBe(true);
      const headIdx = hist.findIndex((m) => m.role === 'user' && String(m.content).includes('自主总结（在途 run 中途压缩）'));
      expect(headIdx).toBeGreaterThanOrEqual(0);
      expect(hist[headIdx + 1]?.role).toBe('assistant');

      // 回放头 = 新总结；本 run 终稿在场
      expect(hist.some((m) => m.role === 'user' && String(m.content).includes('自主总结（在途 run 中途压缩）'))).toBe(true);
      expect(hist.some((m) => m.role === 'assistant' && String(m.content).includes('完成'))).toBe(true);
      // run 收束后的下一次压缩——R 整体进入压缩前代（runShadowedOf 为真）
      // → 其行照常出清（不泄漏），回放不含其轨迹，回放头 = 第二代总结
      await h.archive.archiveAndRebuild(uuid, Date.now(), { text: '第二代总结（R 已收束）。', requestId: 'self-gen2' });
      expect(readLedger(dir).rows.filter((x) => (x as { type?: string }).type === 'step/content' && String((x as { text?: string }).text).startsWith('前半步'))).toEqual([]);
      const hist2 = h.ledger.historyMessagesFor(uuid);
      expect(hist2.some((m) => String(m.content).includes('前半步0'))).toBe(false);
      expect(hist2.some((m) => m.role === 'user' && String(m.content).includes('第二代总结'))).toBe(true);
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('闸与前置：空账本 / 冷却内 / 编排在途 → ok:false 无副作用（回执带原因与数字）；text 护栏两形态同源', async () => {
    seedAgent('selfC', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03, maxDigestChars: 50 } });
    const h = await bootShellRows('selfC');
    try {
      const uuid = 'user~selfC';
      const dir = path.join(ROOT, 'agents', 'selfC', 'sessions', uuid);
      const exec = toolsOf(h);
      // 前置：账本为空——总结无处落，拒绝（不是策略闸：说「不能」而非「不值得」）
      const empty = await selfCall(exec, uuid, 'run-c0', '总结');
      expect(empty.ok).toBe(false);
      expect(empty.error).toContain('账本为空');
      // ③ text 护栏：空 / 超长（与整理轮形态同一处判定）
      expect((await selfCall(exec, uuid, 'run-c1', '   ')).error).toContain('text 不能为空');
      const over = await selfCall(exec, uuid, 'run-c1', '超'.repeat(51));
      expect(over.ok).toBe(false);
      expect(over.error).toContain('总结过长');
      expect(over.error).toContain('51');
      expect(over.error).toContain('50');
      expect(compactionsOf(dir)).toEqual([]);
      // 通过闸：真压缩
      await seedBulkyConversation(h.ledger, uuid, 'selfC', 6);
      expect((await selfCall(exec, uuid, 'run-c2', '自主总结。')).ok).toBe(true);
      expect(compactionsOf(dir)).toHaveLength(1);
      // ② 冷却内再调：回执带秒数
      const again = await selfCall(exec, uuid, 'run-c3', '再压一次。');
      expect(again.ok).toBe(false);
      expect(again.error).toContain('冷却');
      expect(again.error).toMatch(/\d+ 秒前/);
      // ① 编排在途：清冷却锚后以 pending 模拟整理轮 / 另一次压缩在跑
      const svc = h.archive as unknown as { lastCompactionAt: Map<string, number>; pending: Map<string, Promise<void>> };
      svc.lastCompactionAt.delete(uuid);
      svc.pending.set(uuid, new Promise<void>(() => {}));
      try {
        const busy = await selfCall(exec, uuid, 'run-c4', '编排在途时调用。');
        expect(busy.ok).toBe(false);
        expect(busy.error).toContain('在途');
      } finally {
        svc.pending.delete(uuid);
      }
      expect(compactionsOf(dir)).toHaveLength(1); // 三次拒绝皆无副作用
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('最小上下文闸已退役（cr-2177）：小上下文（活跃估算远低于旧门槛 2×keepBudget）照常压缩——值不值由 Agent 按任务判断；回放头 = 总结', async () => {
    seedAgent('selfSmall', { archive: { maxContextTokens: 1_000_000 } });
    const h = await bootShellRows('selfSmall');
    try {
      const uuid = 'user~selfSmall';
      await seedBulkyConversation(h.ledger, uuid, 'selfSmall', 1); // ≈ 500 token，远低于旧门槛 60,000（keep 30,000 ×2）
      const dir = path.join(ROOT, 'agents', 'selfSmall', 'sessions', uuid);
      const r = await selfCall(toolsOf(h), uuid, 'run-small', '小会话也压：阶段收口。');
      expect(r.ok).toBe(true);
      expect(r.output?.compacted).toBe(true);
      expect(compactionsOf(dir)).toHaveLength(1);
      expect(foldDigestOf(foldSession(ROOT, uuid, [dir]))).toBe('小会话也压：阶段收口。');
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('archive 行缺席 → 自主形态明确拒绝、无副作用（session-digest 行独立可装；整理轮形态不受影响）', async () => {
    seedAgent('noArch1982', { archive: { maxContextTokens: 100 } });
    const h = await bootShellRows('noArch1982', { noArchiveRow: true });
    try {
      const exec = toolsOf(h);
      const r = await selfCall(exec, 'user~noArch1982', 'run-n1', '自主总结。');
      expect(r.ok).toBe(false);
      expect(r.error).toContain('archive 行未装');
      // 整理轮形态：载体自足（护栏上限经软取缺席 = 不设护栏），照常 submit
      const review = await exec.execute({ name: 'session_digest', args: { text: '整理轮总结。' }, conversationId: 'user~noArch1982', runId: 'run-archive-run-n', meta: REVIEW_META });
      expect(review).toMatchObject({ ok: true, submit: { result: '整理轮总结。', status: 'completed' } });
      expect(readLedger(path.join(ROOT, 'agents', 'noArch1982', 'sessions', 'user~noArch1982')).rows).toEqual([]);
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('互动：冷却锚 + 滞回——自主压缩后同会话收束点不触发整理轮；staleDigestOf 不回捞自主 run；滞回窗内只认硬上限', async () => {
    // 预算取 800：软阈 400 / keep 24 / 硬上限 800——压缩后活跃 ≈ 摘要 + keep 末行 ≈ 510，
    // 落在软阈与硬上限之间：无滞回则收束点会再触发，有滞回（run 数 1 < 2）则不触发
    seedAgent('selfD', { archive: { maxContextTokens: 800, archiveTokenRatio: 0.5, keepRecentRatio: 0.03 } });
    const h = await bootShellRows('selfD');
    try {
      const uuid = 'user~selfD';
      const dir = path.join(ROOT, 'agents', 'selfD', 'sessions', uuid);
      const run = 'run-self-d';
      await seedBulkyConversation(h.ledger, uuid, 'selfD', 7); // 末行（i=6）是大行——压缩后 keep 只留它
      expect((await selfCall(toolsOf(h), uuid, run, '自主总结。')).ok).toBe(true);
      // 本 run 收束点：冷却内 → 不投递整理轮
      await h.ledger.settleRun(uuid, ['selfD'], 'user', { role: 'agent', content: '完成', agent_id: 'selfD', requestId: 'reply-d', uuid, run }, run, 'completed');
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> }).parallel('conversation/turn-settled', { agentId: 'selfD', conversationId: uuid, run });
      expect(h.stub.seenRunIds).toEqual([]);
      expect(compactionsOf(dir)).toHaveLength(1);
      const svc = h.archive as unknown as {
        staleDigestOf(u: string): string | undefined;
        triggerCtxOf(u: string): { runCountSinceCompaction: number; compacted: boolean; activeTokens: number };
        triggerDue(u: string): boolean;
        lastCompactionAt: Map<string, number>;
      };
      expect(svc.staleDigestOf(uuid)).toBeUndefined(); // 只扫 archive-run 前缀；自主 run 无 submission
      const c = svc.triggerCtxOf(uuid);
      expect(c.compacted).toBe(true);
      expect(c.activeTokens).toBeGreaterThan(400); // 仍超软阈——不触发靠的是滞回不是估算
      expect(c.activeTokens).toBeLessThan(800);
      expect(c.runCountSinceCompaction).toBe(1); // 新代落账 → 计数归零，只计本 run
      svc.lastCompactionAt.delete(uuid); // 冷却窗外再评估
      expect(svc.triggerDue(uuid)).toBe(false); // 滞回窗内（<2 run）只认硬上限 → 无循环压缩
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('引导与可见性：GUIDELINES_DIGEST 段承载时机 / 压前落盘 / 单 run 只压一次（载体在场才出段，程序化面经注册面展开）；description 只留调用语义 + 指路；discover 恒真（tc-base / tc-programmatic，整理轮 meta 下同样——基线一致），tc-none 除外', async () => {
    seedAgent('selfE', { archive: { maxContextTokens: 100 } });
    const h = await bootShellRows('selfE');
    try {
      const def = toolsOf(h).get('session_digest')!;
      const section = h.loop.sections.get('GUIDELINES_DIGEST')!;
      expect(section).toBeDefined();
      const text = section.text({ tools: ['session_digest', 'read'] });
      expect(text).toContain('阶段收口即压缩');
      expect(text).toContain('todo / 文件 / 记忆');
      expect(text).toContain('同一 run 内重复压缩不减压');
      expect(text).toContain('收束不等于停工');
      expect(text).toContain('goal 登记');
      expect(section.text({ tools: ['read', 'write'] })).toBe(''); // 载体不在面 → 不出段
      expect(section.text({ tools: [] })).toBe(''); // tc-none 空面
      // 程序化互斥形态：请求面 = 入口集 → 门控按注册面展开（session_digest 在场）
      (h.ctx.get('tools') as unknown as { register(d: Record<string, unknown>): void }).register({
        name: 'run_code', modeEntry: 'tc-programmatic', description: 'x', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }),
      });
      expect(section.text({ tools: ['run_code'] })).toContain('阶段收口即压缩');
      // description 只留调用语义 + 指路（时机 / 压前落盘句不在此复写）
      expect(def.description).toContain('不可回读');
      expect(def.description).toContain('本轮剩余步骤仍跑在全量上下文里');
      expect(def.description).toContain('「阶段收口即压缩」段');
      expect(def.description).not.toContain('时机由你判断');
      expect(def.discover!({ toolMode: 'tc-base' })).toBe(true);
      expect(def.discover!({ toolMode: 'tc-programmatic' })).toBe(true);
      expect(def.discover!({ toolMode: 'tc-base', meta: REVIEW_META })).toBe(true);
      expect(def.discover!({ toolMode: 'tc-none' })).toBe(false);
    } finally {
      await h.dispose();
    }
  }, 10_000);
});

// —— 空闲压缩——
// 候选 = 本壳内存里见过的会话（收束点活动锚），tick 60s、窗口 [afterMin, afterMin + windowMin)、
// 每 tick 至多 1 个、复用 requestArchive（非 priority——队尾，不插用户 run 的队）；探针续命面
// idleCompactPending 窗口未关为真。假定时器只伪造 setInterval / Date（setTimeout 保真——账本 I/O
// 与编排等待窗照常）。
describe('空闲压缩', () => {
  const MIN = 60_000;
  const anchorsOf = (h: { archive: ArchiveShellService }) =>
    (h.archive as unknown as { lastActivityAt: Map<string, { at: number; activeTokens: number }> }).lastActivityAt;
  afterEach(() => { vi.useRealTimers(); });

  it('收束点记活动锚 → 空闲 45 分 tick 命中 → 整理信恰好 1 次（非 priority）→ 出窗再推进不触发；pending 窗口内真、出窗假', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    seedAgent('idle1989', { archive: { maxContextTokens: 1_000_000, idleCompactMinTokens: 1_000 } });
    const h = await bootShellRows('idle1989');
    try {
      const uuid = 'user~idle1989';
      await seedBulkyConversation(h.ledger, uuid, 'idle1989', 6);
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, Promise<void>> }).pending;
      const compactions = () => readLedger(path.join(ROOT, 'agents', 'idle1989', 'sessions', uuid)).rows.filter((r) => (r as { type?: string }).type === 'compaction').length;
      // 非整理轮收束点：未超阈（500K）不触发归档，但活动锚记下「此刻 ~3K token」
      await ctx.parallel('conversation/turn-settled', { agentId: 'idle1989', conversationId: uuid, run: 'run-t-1' });
      expect(h.stub.seenRunIds).toEqual([]);
      expect(anchorsOf(h).get(uuid)?.activeTokens).toBeGreaterThan(1_000);
      expect(h.archive.idleCompactPending()).toBe(true); // 窗口内（0 分）——壳 idle-exit 探针据此续命
      expect(h.archive.idleCompactPending()).toBe(true); // 幂等读（探针每 30s 调一次）
      await vi.advanceTimersByTimeAsync(44 * MIN);
      expect(h.stub.seenRunIds).toEqual([]); // 未到 afterMin
      expect(h.archive.idleCompactPending()).toBe(true);
      await vi.advanceTimersByTimeAsync(2 * MIN); // 46 分：45 分 tick 已命中 → requestArchive → 整理轮（stub 同步跑完）
      for (let i = 0; i < 200 && (pendingOf().has(uuid) || h.stub.seenRunIds.length === 0); i++) await new Promise((r) => setTimeout(r, 20));
      expect(h.stub.seenRunIds.length).toBe(1); // 恰好 1 次
      expect(h.stub.seenPriorities).toEqual([undefined]); // 非 priority——手工归档同款队尾，不插用户 run 的队
      expect(compactions()).toBe(1);
      expect(anchorsOf(h).get(uuid)?.activeTokens).toBe(0); // 压缩收束重锚 0 token
      expect(h.archive.idleCompactPending()).toBe(false); // 不待压缩 → 15 分钟后正常 idle-exit
      // 再推进 10 分：无新收束点 → 不触发（重锚 0 token，不是候选）
      await vi.advanceTimersByTimeAsync(10 * MIN);
      expect(h.stub.seenRunIds.length).toBe(1);
      expect(compactions()).toBe(1);
      expect(anchorsOf(h).has(uuid)).toBe(true); // 锚以重锚时刻（~46 分）计窗——此刻才过 10 分
      // 再推进 51 分（相对重锚时刻 61 分，远出 51 分窗）：tick 清掉该锚（表有界），全程无第二次整理
      await vi.advanceTimersByTimeAsync(51 * MIN);
      expect(anchorsOf(h).has(uuid)).toBe(false);
      expect(h.stub.seenRunIds.length).toBe(1);
      expect(compactions()).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('窗口边界由探针面直读：50 分 pending 真、51 分（窗口上界）假——不跑 tick（setSystemTime 只拨钟）', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    seedAgent('idleWin', { archive: { maxContextTokens: 1_000_000, idleCompactMinTokens: 1_000 } });
    const h = await bootShellRows('idleWin');
    try {
      const uuid = 'user~idleWin';
      await seedBulkyConversation(h.ledger, uuid, 'idleWin', 6);
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'idleWin', conversationId: uuid, run: 'run-w-1' });
      const base = Date.now();
      vi.setSystemTime(base + 50 * MIN);
      expect(h.archive.idleCompactPending()).toBe(true);
      vi.setSystemTime(base + 51 * MIN);
      expect(h.archive.idleCompactPending()).toBe(false); // 出窗 = 缓存已过期，不阻止收割
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('enabled=false：pending 恒假且 tick 不触发；minTokens 门槛下的会话也不触发', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    seedAgent('idleOff', { archive: { maxContextTokens: 1_000_000, idleCompactEnabled: false, idleCompactMinTokens: 1_000 } });
    const h = await bootShellRows('idleOff');
    try {
      const uuid = 'user~idleOff';
      await seedBulkyConversation(h.ledger, uuid, 'idleOff', 6);
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'idleOff', conversationId: uuid, run: 'run-o-1' });
      expect(anchorsOf(h).has(uuid)).toBe(true); // 锚照记（关闭只是不触发）
      expect(h.archive.idleCompactPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(70 * MIN);
      expect(h.stub.seenRunIds).toEqual([]);
      // 门槛：关闭改回开启但 minTokens 高于会话 → 不触发
      fs.writeFileSync(path.join(ROOT, 'agents', 'idleOff', 'archive.json'), JSON.stringify({ maxContextTokens: 1_000_000, idleCompactMinTokens: 10_000_000 }), 'utf-8');
      await (h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> })
        .parallel('conversation/turn-settled', { agentId: 'idleOff', conversationId: uuid, run: 'run-o-2' });
      expect(h.archive.idleCompactPending()).toBe(false);
      await vi.advanceTimersByTimeAsync(70 * MIN);
      expect(h.stub.seenRunIds).toEqual([]);
    } finally {
      await h.dispose();
    }
  }, 30_000);

  it('冷却不绕过：收束点触发归档（冷却锚）后立刻到点的空闲压缩被拒，冷却过后才放行', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    seedAgent('idleCool', { archive: { maxContextTokens: 100, archiveTokenRatio: 0.5, keepRecentRatio: 0.03, idleCompactMinTokens: 1_000 } });
    const h = await bootShellRows('idleCool');
    try {
      const uuid = 'user~idleCool';
      await seedBulkyConversation(h.ledger, uuid, 'idleCool', 6);
      const ctx = h.ctx as unknown as { parallel(name: string, ...args: unknown[]): Promise<void> };
      const pendingOf = () => (h.archive as unknown as { pending: Map<string, Promise<void>> }).pending;
      // 超阈 → 收束点触发归档（第 1 次整理轮）→ completedOf 重锚 0 token + 冷却锚
      await ctx.parallel('conversation/turn-settled', { agentId: 'idleCool', conversationId: uuid, run: 'run-c-1' });
      for (let i = 0; i < 200 && pendingOf().has(uuid); i++) await new Promise((r) => setTimeout(r, 20));
      expect(h.stub.seenRunIds.length).toBe(1);
      expect(h.archive.idleCompactPending()).toBe(false); // 重锚 0 token：刚压缩过的会话不是候选
      await vi.advanceTimersByTimeAsync(70 * MIN);
      expect(h.stub.seenRunIds.length).toBe(1); // 全程不触发
    } finally {
      await h.dispose();
    }
  }, 30_000);
});

