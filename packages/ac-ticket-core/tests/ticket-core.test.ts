// ============================================================
// ac-ticket-core 单测（cr-1598 任务账 B0）：superagent-tickets-plan §六 B0
// 行——铸账 / 续投 / 未知票铸新 / 五态结算 / 取消拒后续 register / forScope
// 隔离 / chainPending 派生 / 序列化往返，外加帧绑定 /
// 等人归属 / 显式 settle / 零 cordis 依赖。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  TICKET_STATUSES,
  TICKET_UPDATES_CAP,
  TicketRejectedError,
  TicketTable,
  parseTicket,
  usageOf,
  type RegisterInput,
  type TicketScope,
  type TicketTableOptions,
} from '../src/index.ts';

const SCOPE: TicketScope = { channel: 'qq', openid: 'op-1' };
const SCOPE_OTHER_USER: TicketScope = { channel: 'qq', openid: 'op-2' };
const SCOPE_OTHER_CHANNEL: TicketScope = { channel: 'wechat', openid: 'op-1' };
const CONV = 'admin~worker-a';
const CONV_B = 'admin~worker-b';

let clock = 1_000_000;
let seq = 0;
const TICKET_OPTIONS: TicketTableOptions = { now: () => clock, issueId: () => 't-' + (++seq) };
const newTable = () => new TicketTable(TICKET_OPTIONS);
const tick = (ms: number) => { clock += ms; };
const reload = (t: TicketTable) => TicketTable.fromJSON(JSON.parse(JSON.stringify(t.toJSON())), TICKET_OPTIONS);

/** register 到 SCOPE / queue / CONV（decision 由 extra 给——续投可省） */
const register = (t: TicketTable, requestId: string, extra: Partial<RegisterInput> = {}) =>
  t.register({ scope: SCOPE, requestId, conversationId: CONV, delivery: 'queue', ...extra });

/** 铸新票 + 首派（判定摘要缺省 = 任务：<requestId>） */
const newTicket = (t: TicketTable, requestId: string, extra: Partial<RegisterInput> = {}) =>
  register(t, requestId, { decision: '任务：' + requestId, ...extra });

/** 取 register 的语义拒绝原因（未拒即测试失败） */
const rejection = (fn: () => unknown): TicketRejectedError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof TicketRejectedError) return e;
    throw e;
  }
  throw new Error('期望 register 被拒，实际通过');
};

describe('铸账：register 不带 ticketId', () => {
  it('铸新 + 首派：working、round 1、origin 记触发来源、decision 落票', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1', { decision: '修登录 bug', origin: 'in-1' });
    expect(tk.ticketId).toMatch(/^t-/);
    expect(tk.scope).toEqual(SCOPE);
    expect(tk.status).toBe('working');
    expect(tk.round).toBe(1);
    expect(tk.decision).toBe('修登录 bug');
    expect(tk.origin).toEqual(['in-1']);
    expect(tk.dispatches).toEqual([{ requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1 }]);
    expect(tk.blockers).toEqual([]);
    expect(tk.createdAt).toBe(clock);
    expect(tk.endedAt).toBeUndefined();
    expect(t.get(tk.ticketId)).toEqual(tk);
    expect(t.toJSON()).toEqual([tk]);
  });

  it('两张票各自有身份：ticketId 与 requestId 正交', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    const b = newTicket(t, 'R2', { conversationId: CONV_B });
    expect(a.ticketId).not.toBe(b.ticketId);
    expect(t.toJSON()).toHaveLength(2);
  });

  it('铸新缺判定摘要 / 派活 requestId 重复 → fail-loud，且不留半截票', () => {
    const t = newTable();
    expect(() => register(t, 'R1')).toThrow('判定摘要');
    expect(() => register(t, 'R1', { decision: '   ' })).toThrow('判定摘要');
    expect(t.toJSON()).toEqual([]);
    newTicket(t, 'R1');
    expect(() => newTicket(t, 'R1')).toThrow('重复');
    expect(t.toJSON()).toHaveLength(1);
  });

  it('返回的是快照：改返回值不污染账', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1');
    tk.status = 'done';
    tk.dispatches[0].outcome = 'ok';
    tk.origin.push('x');
    const back = t.get(tk.ticketId)!;
    expect(back.status).toBe('working');
    expect(back.dispatches[0].outcome).toBeUndefined();
    expect(back.origin).toEqual([]);
  });
});

describe('续投：register 带 ticketId', () => {
  it('有在飞派活 → 同轮扇出（round 不变，派活追加）', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    tick(5);
    const b = register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    expect(b.ticketId).toBe(a.ticketId);
    expect(b.round).toBe(1);
    expect(b.status).toBe('working');
    expect(b.dispatches.map((d) => d.requestId)).toEqual(['R1', 'R2']);
    expect(b.dispatches.map((d) => d.round)).toEqual([1, 1]);
    expect(t.toJSON()).toHaveLength(1);
  });

  it('done → 开新轮（round +1），endedAt 清空回到在飞；旧轮结局留存', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    tick(10);
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })!.status).toBe('done');
    expect(t.get(a.ticketId)!.endedAt).toBe(clock);
    tick(20);
    const b = register(t, 'R2', { ticketId: a.ticketId });
    expect(b.round).toBe(2);
    expect(b.status).toBe('working');
    expect(b.endedAt).toBeUndefined();
    expect(b.dispatches.map((d) => d.round)).toEqual([1, 2]);
    expect(b.dispatches[0].outcome).toBe('ok');
  });

  it('observed → 升 explicit：round 0 → 1，判定的摘要取代登记时的所见描述', () => {
    const t = newTable();
    const seen = t.observe({ scope: SCOPE, decision: '用户说：服务器挂了', origin: 'in-1' });
    expect(seen.status).toBe('observed');
    expect(seen.round).toBe(0);
    expect(seen.dispatches).toEqual([]);
    const tk = register(t, 'R1', { ticketId: seen.ticketId, decision: '派运维排查宕机', origin: 'in-1' });
    expect(tk.status).toBe('working');
    expect(tk.round).toBe(1);
    expect(tk.decision).toBe('派运维排查宕机');
    expect(tk.origin).toEqual(['in-1']);
    expect(t.toJSON()).toHaveLength(1);
  });

  it('续投不带 decision → 沿用票面描述；origin 只增去重', () => {
    const t = newTable();
    const a = newTicket(t, 'R1', { decision: '修登录 bug', origin: 'in-1' });
    const b = register(t, 'R2', { ticketId: a.ticketId, origin: 'in-1' });
    expect(b.decision).toBe('修登录 bug');
    expect(b.origin).toEqual(['in-1']);
    const c = register(t, 'R3', { ticketId: a.ticketId, origin: 'in-2' });
    expect(c.decision).toBe('修登录 bug');
    expect(c.origin).toEqual(['in-1', 'in-2']);
  });

  it('新轮不受旧轮 failed 拖累：recoverable 续投后本轮全 ok → done', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'error' });
    expect(t.get(a.ticketId)!.status).toBe('recoverable');
    register(t, 'R2', { ticketId: a.ticketId });
    expect(t.get(a.ticketId)!.round).toBe(2);
    t.onRunStarted({ conversationId: CONV, runId: 'run-2', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-2', finish: 'completed' })!.status).toBe('done');
  });
});

describe('未知票与越界（宁可多开，不可错并）', () => {
  it('未知 ticketId（已裁剪 / 编造）→ 按铸新：新 id，不沿用给定 id', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1', { ticketId: 't-pruned-or-fabricated' });
    expect(tk.ticketId).not.toBe('t-pruned-or-fabricated');
    expect(tk.round).toBe(1);
    expect(t.toJSON()).toHaveLength(1);
  });

  it('scope 不一致 → 拒（scope-mismatch），不并入他人的票', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    for (const scope of [SCOPE_OTHER_USER, SCOPE_OTHER_CHANNEL]) {
      const err = rejection(() => t.register({
        ticketId: a.ticketId, scope, requestId: 'R-' + scope.channel + scope.openid,
        conversationId: CONV, delivery: 'queue', decision: '越界续投',
      }));
      expect(err.reason).toBe('scope-mismatch');
    }
    expect(t.get(a.ticketId)!.dispatches).toHaveLength(1);
    expect(t.toJSON()).toHaveLength(1);
  });
});

describe('五态结算（结算单点）', () => {
  it('observed：observe 只登记、不去重（判定重放的重复铸账各自成票）', () => {
    const t = newTable();
    const a = t.observe({ scope: SCOPE, decision: '所见一', origin: 'in-1' });
    const b = t.observe({ scope: SCOPE, decision: '所见一', origin: 'in-1' });
    expect(a.status).toBe('observed');
    expect(a.ticketId).not.toBe(b.ticketId);
    expect(t.toJSON()).toHaveLength(2);
    expect(() => t.observe({ scope: SCOPE, decision: ' ' })).toThrow('所见描述');
  });

  it('working：有在飞派活（未绑 run 也在飞）', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1');
    expect(tk.status).toBe('working');
    expect(tk.dispatches[0].runId).toBeUndefined();
  });

  it('done：无在飞且本轮全部 ok——ok ⇔ finish = stop；finish 落条目、记 endedAt', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    tick(10);
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toEqual({
      ticketId: a.ticketId, requestId: 'R1', outcome: 'ok', finish: 'completed', status: 'done',
    });
    const tk = t.get(a.ticketId)!;
    expect(tk.status).toBe('done');
    expect(tk.dispatches[0]).toEqual({
      requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1, runId: 'run-1', finish: 'completed', outcome: 'ok',
    });
    expect(tk.endedAt).toBe(clock);
  });

  it.each(['interrupted', 'error'] as const)('recoverable：finish=%s 记 failed', (finish) => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish })).toEqual({
      ticketId: a.ticketId, requestId: 'R1', outcome: 'failed', finish, status: 'recoverable',
    });
    expect(t.get(a.ticketId)!.dispatches[0].finish).toBe(finish);
  });

  it('扇出多派活全 ok 才 done：一 ok 一在飞 → working；另一个 failed → recoverable', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onRunStarted({ conversationId: CONV_B, runId: 'run-2', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })!.status).toBe('working');
    expect(t.onRunSettled({ conversationId: CONV_B, runId: 'run-2', finish: 'error' })!.status).toBe('recoverable');
  });
});

describe('帧：run-started 绑定 / run/settled 结算', () => {
  it('绑定：票内「在飞未绑 ∧ 会话一致」的派活填 runId；requestId 在场即精确命中', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    // requestId 与会话不符 → 不绑
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId, requestId: 'R2' })).toBe(false);
    expect(t.onRunStarted({ conversationId: CONV_B, runId: 'run-2', ticketId: a.ticketId, requestId: 'R2' })).toBe(true);
    // requestId 缺席 → 按会话命中在飞未绑者
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId })).toBe(true);
    expect(t.get(a.ticketId)!.dispatches.map((d) => d.runId)).toEqual(['run-1', 'run-2']);
  });

  it('未知票 / 会话不符 / 已绑（幂等不覆盖）→ false，账面不动', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-x', ticketId: 't-unknown' })).toBe(false);
    expect(t.onRunStarted({ conversationId: CONV_B, runId: 'run-x', ticketId: a.ticketId })).toBe(false);
    expect(t.get(a.ticketId)!.dispatches[0].runId).toBeUndefined();
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId })).toBe(true);
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId })).toBe(false); // 同帧重放
    expect(t.onRunStarted({ conversationId: CONV, runId: 'run-9', ticketId: a.ticketId })).toBe(false); // 已绑不覆盖
    expect(t.get(a.ticketId)!.dispatches[0].runId).toBe('run-1');
  });

  it('未命中索引的收束帧（不是本账的 run）→ null，账面不动', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toBeNull(); // 未绑 run
    expect(t.onRunSettled({ conversationId: 'nobody~x', runId: 'run-1', finish: 'completed' })).toBeNull();
    expect(t.get(a.ticketId)!.status).toBe('working');
    expect(t.get(a.ticketId)!.dispatches[0].outcome).toBeUndefined();
  });

  it('收束幂等：结算后同帧再来 → null（索引已撤），结局不被改写', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).not.toBeNull();
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'error' })).toBeNull();
    expect(t.get(a.ticketId)!.dispatches[0].outcome).toBe('ok');
  });

  it('收束后等人仍在（cr-1613）：run 收束不清该派活的未关闭 interaction——出账只随交互关闭', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onRunStarted({ conversationId: CONV_B, runId: 'run-2', ticketId: a.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    t.onInteraction({ phase: 'opened', key: CONV_B, interactionId: 'dur-2' });
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' });
    expect(t.get(a.ticketId)!.blockers).toEqual([{ interactionId: 'dur-1', requestId: 'R1' }, { interactionId: 'dur-2', requestId: 'R2' }]);
    t.onInteraction({ phase: 'closed', interactionId: 'dur-1' });
    expect(t.get(a.ticketId)!.blockers).toEqual([{ interactionId: 'dur-2', requestId: 'R2' }]);
  });
});

describe('等人：onInteraction（不参与结算）', () => {
  it('开：按 key 归属到「该会话最近的派活」（cr-1613：不要求在飞已绑 run）；会话未知 / 无 key → 无主不记', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' })).toBe(true); // run 未绑也归最近派活
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-2' })).toBe(true);
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-2' })).toBe(true);
    expect(t.onInteraction({ phase: 'opened', key: 'nobody~x', interactionId: 'dur-3' })).toBe(false);
    expect(t.onInteraction({ phase: 'opened', interactionId: 'dur-4' })).toBe(false); // 无 key
    const tk = t.get(a.ticketId)!;
    expect(tk.blockers).toEqual([
      { interactionId: 'dur-1', requestId: 'R1' },
      { interactionId: 'dur-2', requestId: 'R1' },
    ]);
    expect(tk.status).toBe('working'); // 等人不动五态
  });

  it('同会话多票：交互归最近登记的派活；最近者的票已撤回 → 归次近的（撤回即等人出账）', () => {
    const t = newTable();
    const a = newTicket(t, 'RA');
    const b = newTicket(t, 'RB');
    t.onRunStarted({ conversationId: CONV, runId: 'run-a', ticketId: a.ticketId });
    t.onRunStarted({ conversationId: CONV, runId: 'run-b', ticketId: b.ticketId });
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' })).toBe(true);
    expect(t.get(a.ticketId)!.blockers).toEqual([]);
    expect(t.get(b.ticketId)!.blockers).toEqual([{ interactionId: 'dur-1', requestId: 'RB' }]);
    t.cancel(b.ticketId);
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-2' })).toBe(true);
    expect(t.get(a.ticketId)!.blockers).toEqual([{ interactionId: 'dur-2', requestId: 'RA' }]);
    expect(t.get(b.ticketId)!.blockers).toEqual([]);
  });

  it('收束后新开的交互仍归属该会话最近的派活（cr-1613：run 收束后等人仍在）', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' });
    expect(t.get(a.ticketId)!.blockers).toEqual([{ interactionId: 'dur-1', requestId: 'R1' }]);
    expect(t.get(a.ticketId)!.status).toBe('done'); // 等人不动五态
    // 收束后由回答唤起的新 run（未绑派活）再提问 → 仍归最近派活
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-2' })).toBe(true);
    expect(t.get(a.ticketId)!.blockers.map((b) => b.interactionId)).toEqual(['dur-1', 'dur-2']);
    t.onInteraction({ phase: 'closed', interactionId: 'dur-1' });
    t.onInteraction({ phase: 'closed', interactionId: 'dur-2' });
    expect(t.get(a.ticketId)!.blockers).toEqual([]);
  });

  it('重复 opened 不重复记；关：按 interactionId 出账', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    expect(t.get(a.ticketId)!.blockers).toHaveLength(1);
    expect(t.onInteraction({ phase: 'closed', interactionId: 'dur-1' })).toBe(true);
    expect(t.onInteraction({ phase: 'closed', interactionId: 'dur-1' })).toBe(false);
    expect(t.get(a.ticketId)!.blockers).toEqual([]);
    expect(t.get(a.ticketId)!.status).toBe('working');
  });
});

describe('显式 settle：投递失败 / 看护', () => {
  it('投递失败 → failed + 原因，票 recoverable；未知 / 已结算 → null', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    tick(10);
    expect(t.settle('R1', 'delivery-failed')).toEqual({
      ticketId: a.ticketId, requestId: 'R1', outcome: 'failed', reason: 'delivery-failed', status: 'recoverable', // reason 随结算产物带出（cr-1618 结束通知写明原因）
    });
    const tk = t.get(a.ticketId)!;
    expect(tk.dispatches[0]).toEqual({
      requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1, outcome: 'failed', reason: 'delivery-failed',
    });
    expect(tk.endedAt).toBe(clock);
    expect(t.settle('R1', 'again')).toBeNull();
    expect(t.settle('R-unknown', 'x')).toBeNull();
  });

  it('结算后迟到的收束帧不覆盖（索引已撤）', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.settle('R1', 'timeout');
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toBeNull();
    expect(t.get(a.ticketId)!.dispatches[0].outcome).toBe('failed');
    expect(t.get(a.ticketId)!.status).toBe('recoverable');
  });

  it('同票另一派活仍在飞 → settle 一个不落 recoverable；本轮有 failed，全收束后 recoverable', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.settle('R1', 'delivery-failed');
    expect(t.get(a.ticketId)!.status).toBe('working');
    t.onRunStarted({ conversationId: CONV_B, runId: 'run-2', ticketId: a.ticketId });
    t.onRunSettled({ conversationId: CONV_B, runId: 'run-2', finish: 'completed' });
    expect(t.get(a.ticketId)!.status).toBe('recoverable');
  });

  it('steer 并入随主收束（settleMerged）：结局与收束词随主、同一结算单点；未知 / 已结算跳过（cr-1600）', () => {
    const t = newTable();
    const a = newTicket(t, 'R1', { delivery: 'steer' }); // steer 派活：永无 run-started 帧
    register(t, 'R2', { ticketId: a.ticketId, delivery: 'steer' });
    register(t, 'R3', { ticketId: a.ticketId, delivery: 'queue', conversationId: CONV_B });
    t.onRunStarted({ conversationId: CONV_B, runId: 'run-3', ticketId: a.ticketId, requestId: 'R3' });
    expect(t.get(a.ticketId)!.status).toBe('working');
    // 主收束帧的配对表 cascade 产物 = [R1, R2]；R-unknown 不在账内
    expect(t.settleMerged(['R1', 'R-unknown', 'R2'], 'ok', 'completed')).toEqual([
      { ticketId: a.ticketId, requestId: 'R1', outcome: 'ok', finish: 'completed', status: 'working' },
      { ticketId: a.ticketId, requestId: 'R2', outcome: 'ok', finish: 'completed', status: 'working' },
    ]);
    expect(t.settleMerged(['R1'], 'failed', 'interrupted')).toEqual([]); // 已结算跳过
    t.onRunSettled({ conversationId: CONV_B, runId: 'run-3', finish: 'interrupted' });
    const tk = t.get(a.ticketId)!;
    expect(tk.dispatches.map((d) => [d.requestId, d.outcome, d.finish])).toEqual([
      ['R1', 'ok', 'completed'], ['R2', 'ok', 'completed'], ['R3', 'failed', 'interrupted'],
    ]);
    expect(tk.status).toBe('recoverable');
  });
});

describe('取消（I8）', () => {
  it('→ cancelled：返回待作废派活、在飞派活 outcome=cancelled、等人出账、记 endedAt', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    tick(10);
    expect(t.cancel(a.ticketId)).toEqual(['R1', 'R2']);
    const tk = t.get(a.ticketId)!;
    expect(tk.status).toBe('cancelled');
    expect(tk.dispatches.map((d) => d.outcome)).toEqual(['cancelled', 'cancelled']);
    expect(tk.dispatches[0].finish).toBeUndefined();
    expect(tk.blockers).toEqual([]);
    expect(tk.endedAt).toBe(clock);
  });

  it('此后 register 一律拒（cancelled），票面不再变化', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.cancel(a.ticketId);
    expect(rejection(() => register(t, 'R2', { ticketId: a.ticketId })).reason).toBe('cancelled');
    expect(t.get(a.ticketId)!.dispatches).toHaveLength(1);
  });

  it('未知 → null；重复取消 → []（幂等，无可作废）', () => {
    const t = newTable();
    expect(t.cancel('t-unknown')).toBeNull();
    const a = newTicket(t, 'R1');
    expect(t.cancel(a.ticketId)).toEqual(['R1']);
    expect(t.cancel(a.ticketId)).toEqual([]);
    expect(t.get(a.ticketId)!.status).toBe('cancelled');
  });

  it('observed / 已收束的票同样可撤回：无在飞即无可作废，撤后不可续投', () => {
    const t = newTable();
    const seen = t.observe({ scope: SCOPE, decision: '只登记' });
    expect(t.cancel(seen.ticketId)).toEqual([]);
    expect(rejection(() => register(t, 'R1', { ticketId: seen.ticketId })).reason).toBe('cancelled');
    const a = newTicket(t, 'R2');
    t.settle('R2', 'delivery-failed');
    expect(t.cancel(a.ticketId)).toEqual([]);
    expect(t.get(a.ticketId)!.status).toBe('cancelled');
  });

  it('取消后收束帧 / 交互 / settle 不再进账', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.cancel(a.ticketId);
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toBeNull();
    expect(t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-9' })).toBe(false);
    expect(t.settle('R2', 'timeout')).toBeNull();
    const tk = t.get(a.ticketId)!;
    expect(tk.status).toBe('cancelled');
    expect(tk.dispatches.map((d) => d.outcome)).toEqual(['cancelled', 'cancelled']);
    expect(tk.dispatches[0].finish).toBeUndefined();
  });
});

describe('forScope：判定输入投影（§3.4）', () => {
  it('scope 隔离：只给本通道 ∧ 本 openid；其他用户 / 通道的票不可见', () => {
    const t = newTable();
    const mine = newTicket(t, 'R1');
    t.register({ scope: SCOPE_OTHER_USER, requestId: 'RU', conversationId: CONV, delivery: 'queue', decision: '别人的任务' });
    t.register({ scope: SCOPE_OTHER_CHANNEL, requestId: 'RC', conversationId: CONV, delivery: 'queue', decision: '别通道的任务' });
    expect(t.forScope('qq', 'op-1').tickets.map((p) => p.ticketId)).toEqual([mine.ticketId]);
    expect(t.forScope('qq').tickets).toHaveLength(2); // 不按 openid 收窄 = 通道全量
    expect(t.forScope().tickets).toHaveLength(3);
    expect(t.forScope('qq', 'nobody')).toEqual({ tickets: [], omitted: 0 });
  });

  it('等人置顶，其余新→旧（同刻保持铸账序）；关闭交互后回到新→旧', () => {
    const t = newTable();
    const a = newTicket(t, 'RA');
    const b = newTicket(t, 'RB');
    const c = newTicket(t, 'RC');
    t.onRunStarted({ conversationId: CONV, runId: 'run-c', ticketId: c.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    const view = t.forScope('qq', 'op-1');
    expect(view.tickets.map((p) => p.ticketId)).toEqual([c.ticketId, a.ticketId, b.ticketId]);
    expect(view.tickets.map((p) => p.waiting)).toEqual([true, false, false]);
    t.onInteraction({ phase: 'closed', interactionId: 'dur-1' });
    expect(t.forScope('qq', 'op-1').tickets.map((p) => p.ticketId)).toEqual([a.ticketId, b.ticketId, c.ticketId]);
  });

  it('截断保住最近的任务：非等人票按 createdAt 新→旧，老的先被省略（cr-1600）', () => {
    const t = newTable();
    const a = newTicket(t, 'RA');
    tick(1_000);
    const b = newTicket(t, 'RB');
    tick(1_000);
    const c = newTicket(t, 'RC');
    expect(t.forScope('qq', 'op-1').tickets.map((p) => p.ticketId)).toEqual([c.ticketId, b.ticketId, a.ticketId]);
    const view = t.forScope('qq', 'op-1', 2);
    expect(view.tickets.map((p) => p.ticketId)).toEqual([c.ticketId, b.ticketId]);
    expect(view.omitted).toBe(1);
  });

  it('派活压缩：会话键末 8 位 · 状态 · 轮次；decision 不截断', () => {
    const t = newTable();
    const long = '一句话任务描述。'.repeat(300);
    const CONV_LONG = 'agent:admin~agent:worker-alpha-01';
    const a = newTicket(t, 'R1', { decision: long, conversationId: CONV_LONG });
    t.onRunStarted({ conversationId: CONV_LONG, runId: 'run-1', ticketId: a.ticketId });
    t.onRunSettled({ conversationId: CONV_LONG, runId: 'run-1', finish: 'completed' });
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    t.settle('R2', 'delivery-failed');
    register(t, 'R3', { ticketId: a.ticketId, conversationId: CONV_B });
    const [p] = t.forScope('qq', 'op-1').tickets;
    expect(p.decision).toBe(long);
    expect(p.status).toBe('working');
    expect(p.round).toBe(3);
    expect(p.dispatches).toEqual([
      { conversation: 'alpha-01', state: 'ok', round: 1 },
      { conversation: 'worker-b', state: 'failed', round: 2 },
      { conversation: 'worker-b', state: 'in-flight', round: 3 },
    ]);
  });

  it('总量上限：按任务数截断，omitted 计省略数（等人置顶故不因截断被挤掉）', () => {
    const t = newTable();
    const a = newTicket(t, 'RA');
    newTicket(t, 'RB');
    const c = newTicket(t, 'RC');
    const d = newTicket(t, 'RD'); // 同会话最近登记的派活——交互归它（cr-1613）
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    const view = t.forScope('qq', 'op-1', 2);
    expect(view.tickets.map((p) => p.ticketId)).toEqual([d.ticketId, a.ticketId]); // 其余保持铸账序（同刻）
    expect(view.omitted).toBe(2);
    expect(t.forScope('qq', 'op-1', 0)).toEqual({ tickets: [], omitted: 4 });
  });
});

describe('chainPending 派生（I14）', () => {
  it('在飞未绑 → false；run-started 绑定 → true；收束 → false', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    expect(t.chainPending(a.ticketId)).toBe(false);
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    expect(t.chainPending(a.ticketId)).toBe(true);
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' });
    expect(t.chainPending(a.ticketId)).toBe(false);
  });

  it('只看在飞：已收束的旧轮派活不算；显式 settle 落结局后即 false', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.settle('R1', 'timeout');
    expect(t.chainPending(a.ticketId)).toBe(false);
    register(t, 'R2', { ticketId: a.ticketId });
    expect(t.chainPending(a.ticketId)).toBe(false); // 新轮在飞但未绑 run
  });

  it('取消 / 未知票 → false', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.cancel(a.ticketId);
    expect(t.chainPending(a.ticketId)).toBe(false);
    expect(t.chainPending('t-unknown')).toBe(false);
  });

  it('只派生不拦截：chainPending 时续投照常登记、同轮扇出；投影带标注', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    const b = register(t, 'R2', { ticketId: a.ticketId });
    expect(b.dispatches).toHaveLength(2);
    expect(b.round).toBe(1);
    expect(t.chainPending(a.ticketId)).toBe(true);
    expect(t.forScope('qq', 'op-1').tickets[0].chainPending).toBe(true);
  });
});

describe('序列化往返（toJSON / fromJSON）', () => {
  it('全字段保全：scope / round / origin / decision / dispatches（runId / finish / outcome / reason）/ blockers / endedAt', () => {
    const t = newTable();
    const a = newTicket(t, 'R1', { decision: '修登录 bug', origin: 'in-1' });
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' });
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B, origin: 'in-2' });
    newTicket(t, 'R3');
    t.settle('R3', 'delivery-failed');
    t.observe({ scope: SCOPE, decision: '只登记', origin: 'in-9' });
    const d = newTicket(t, 'R4');
    t.cancel(d.ticketId);
    const before = t.toJSON();
    expect(before.map((x) => x.status)).toEqual(['working', 'recoverable', 'observed', 'cancelled']);
    expect(before.length).toBe(4);
    const back = reload(t);
    expect(back.toJSON()).toEqual(before);
  });

  it('往返后 run 索引可用：重启前在飞已绑的派活，重启后收束帧照常结算', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    const back = reload(t);
    expect(back.chainPending(a.ticketId)).toBe(true);
    expect(back.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toEqual({
      ticketId: a.ticketId, requestId: 'R1', outcome: 'ok', finish: 'completed', status: 'done',
    });
    expect(back.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' })).toBeNull();
  });

  it('往返后等人归属 / 收束 / 续投开新轮照常', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    const back = reload(t);
    expect(back.onInteraction({ phase: 'opened', key: CONV, interactionId: 'dur-1' })).toBe(true);
    expect(back.get(a.ticketId)!.blockers).toEqual([{ interactionId: 'dur-1', requestId: 'R1' }]);
    expect(back.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' }))
      .toEqual({ ticketId: a.ticketId, requestId: 'R1', outcome: 'ok', finish: 'completed', status: 'done' });
    const next = back.register({ ticketId: a.ticketId, scope: SCOPE, requestId: 'R2', conversationId: CONV, delivery: 'queue' });
    expect(next.ticketId).toBe(a.ticketId);
    expect(next.round).toBe(2);
    expect(next.status).toBe('working');
    expect(next.decision).toBe('任务：R1');
  });

  it('坏载荷 fail-loud：非数组 / 缺主键 / 未知状态 / 派活缺键 / 未知 outcome / 重复主键', () => {
    const ok = {
      ticketId: 't-1', scope: SCOPE, status: 'working', round: 1, origin: [], decision: 'x',
      dispatches: [{ requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1 }],
      blockers: [], interventions: [], createdAt: 1,
    };
    expect(() => TicketTable.fromJSON({})).toThrow('非数组');
    expect(() => TicketTable.fromJSON(['x'])).toThrow('非对象');
    expect(() => TicketTable.fromJSON([{ ...ok, ticketId: undefined }])).toThrow('ticketId');
    expect(() => TicketTable.fromJSON([{ ...ok, scope: undefined }])).toThrow('scope');
    expect(() => TicketTable.fromJSON([{ ...ok, status: 'paused' }])).toThrow('未知状态');
    expect(() => TicketTable.fromJSON([{ ...ok, dispatches: [{ requestId: 'R1' }] }])).toThrow('派活');
    expect(() => TicketTable.fromJSON([{ ...ok, dispatches: [{ ...ok.dispatches[0], outcome: 'paused' }] }])).toThrow('outcome');
    expect(() => TicketTable.fromJSON([ok, ok])).toThrow('重复主键');
    expect(TicketTable.fromJSON([ok]).toJSON()).toEqual([ok]);
  });

  it('可选字段坏形状读侧丢弃；createdAt 缺失补 now', () => {
    const ok = {
      ticketId: 't-1', scope: SCOPE, status: 'working', round: 1, origin: [], decision: 'x',
      dispatches: [{ requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1, runId: 7, reason: 9 }],
      blockers: [], createdAt: 'bad', endedAt: 'bad',
    };
    const back = TicketTable.fromJSON([ok], { now: () => 42 });
    expect(back.get('t-1')).toEqual({
      ticketId: 't-1', scope: SCOPE, status: 'working', round: 1, origin: [], decision: 'x',
      dispatches: [{ requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1 }],
      blockers: [], interventions: [], createdAt: 42,
    });
  });

  // cr-1976：宿主侧 lead 票读面（ac-host-rows agent-tickets）盘直读经 parseTicket——导出面即 fromJSON 的单票解析
  it('parseTicket 导出（cr-1976）：与 fromJSON 同口径——旧词 inbound 宽进 / 坏形状 fail-loud / createdAt 缺失补 now；TICKET_STATUSES 词表', () => {
    const ok = {
      ticketId: 't-1', scope: SCOPE, status: 'working', round: 1, origin: [], decision: 'x',
      dispatches: [], blockers: [], interventions: [],
    };
    expect(parseTicket({ ...ok, parent: { ticketId: 'in-1', kind: 'inbound' } }, 42))
      .toEqual({ ...ok, parent: { ticketId: 'in-1', kind: 'external' }, createdAt: 42 });
    expect(() => parseTicket({ ...ok, status: 'paused' }, 42)).toThrow('未知状态');
    expect(() => parseTicket({ ...ok, updates: 'x' }, 42)).toThrow('updates 非数组');
    expect(() => parseTicket('x', 42)).toThrow('非对象');
    expect(TICKET_STATUSES).toEqual(['observed', 'working', 'recoverable', 'done', 'cancelled']);
    // 词表即 fromJSON 的判据：五态全部可解析
    for (const s of TICKET_STATUSES) expect(parseTicket({ ...ok, status: s }, 42).status).toBe(s);
  });

  it('零 cordis 依赖：package.json 无运行时依赖，源码只 import node 内建', () => {
    const pkgDir = fileURLToPath(new URL('..', import.meta.url));
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.peerDependencies ?? {}).toEqual({});
    const specifiers = readdirSync(join(pkgDir, 'src'))
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...readFileSync(join(pkgDir, 'src', f), 'utf8').matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]));
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.every((s) => s.startsWith('node:'))).toBe(true);
  });
});

describe('来源索引：seenOrigin（cr-1601 强度 Gate 幂等）', () => {
  it('register / observe 的 origin 进索引（续投追加）；往返后可用；未知 → false', () => {
    const t = newTable();
    expect(t.seenOrigin('in-1')).toBe(false);
    newTicket(t, 'R1', { origin: 'in-1' });
    expect(t.seenOrigin('in-1')).toBe(true);
    t.observe({ scope: SCOPE, decision: '只登记', origin: 'in-9' });
    expect(t.seenOrigin('in-9')).toBe(true);
    register(t, 'R2', { ticketId: t.toJSON()[0].ticketId, origin: 'in-2' });
    expect(t.seenOrigin('in-2')).toBe(true);
    const back = reload(t);
    expect(back.seenOrigin('in-1')).toBe(true);
    expect(back.seenOrigin('in-9')).toBe(true);
    expect(back.seenOrigin('in-nope')).toBe(false);
  });
});

describe('线程键（cr-1602 B6 结构化直通）', () => {
  it('register / observe 铸新即继承 thread；续投只补缺不覆写；序列化往返保全', () => {
    const t = newTable();
    const a = register(t, 'R1', { decision: '修 PR', thread: 'pr-42' });
    expect(a.thread).toBe('pr-42');
    expect(t.observe({ scope: SCOPE, decision: 'CI 失败', thread: 'pr-42' }).thread).toBe('pr-42');
    expect(register(t, 'R2', { ticketId: a.ticketId, thread: 'pr-99' }).thread).toBe('pr-42'); // 不覆写
    const c = newTicket(t, 'R3', { decision: '无键票' });
    expect(c.thread).toBeUndefined();
    expect(register(t, 'R4', { ticketId: c.ticketId, thread: 'issue-7' }).thread).toBe('issue-7'); // 补缺
    expect(reload(t).toJSON()).toEqual(t.toJSON());
  });

  it('byThread：scope 内带键且有派活的最新票；observed 票不算归属；撤回照样返回；跨通道 / 用户 / 未知不命中', () => {
    const t = newTable();
    t.observe({ scope: SCOPE, decision: '只登记', thread: 'pr-1' });
    expect(t.byThread('pr-1', 'qq', 'op-1')).toBeUndefined(); // observed 无会话可续投
    const a = newTicket(t, 'R1', { thread: 'pr-1' });
    expect(t.byThread('pr-1', 'qq', 'op-1')!.ticketId).toBe(a.ticketId);
    tick(5);
    const b = newTicket(t, 'R2', { thread: 'pr-1' });
    expect(t.byThread('pr-1', 'qq', 'op-1')!.ticketId).toBe(b.ticketId); // 最新
    expect(t.byThread('pr-1', 'qq')!.ticketId).toBe(b.ticketId);
    expect(t.byThread('pr-1', 'wechat', 'op-1')).toBeUndefined();
    expect(t.byThread('pr-1', 'qq', 'op-2')).toBeUndefined();
    expect(t.byThread('pr-nope')).toBeUndefined();
    t.cancel(b.ticketId);
    expect(t.byThread('pr-1', 'qq', 'op-1')).toMatchObject({ ticketId: b.ticketId, status: 'cancelled' });
  });

  it('forScope 按线程过滤（第四参）；投影带 thread（在场才投影）', () => {
    const t = newTable();
    const a = newTicket(t, 'R1', { thread: 'pr-1' });
    tick(1);
    newTicket(t, 'R2', { thread: 'pr-2' });
    tick(1);
    newTicket(t, 'R3');
    const view = t.forScope('qq', 'op-1', undefined, 'pr-1');
    expect(view.tickets.map((p) => p.ticketId)).toEqual([a.ticketId]);
    expect(view.tickets[0].thread).toBe('pr-1');
    expect(t.forScope('qq').tickets.map((p) => p.thread)).toEqual([undefined, 'pr-2', 'pr-1']); // 新→旧
    expect(t.forScope('qq', undefined, 1, 'pr-2')).toMatchObject({ tickets: [{ thread: 'pr-2' }], omitted: 0 });
  });

  it('坏形状线程键读侧丢弃（存量盘面无此键照样载入）', () => {
    const ok = {
      ticketId: 't-1', scope: SCOPE, status: 'observed', round: 0, origin: [], decision: 'x',
      dispatches: [], blockers: [], createdAt: 1, thread: 7,
    };
    expect(TicketTable.fromJSON([ok]).get('t-1')!.thread).toBeUndefined();
  });
});

describe('看护账面（cr-1603 B4：用量 / 介入记录 / 帧面归属 / 在飞派活）', () => {
  it('用量随结算落派活（收束帧 usage——丢帧由行侧对账按帧同形重放，同一入口，cr-1622）；ticketUsage 跨轮累计（totalAccumulated 缺席按 prompt + completion）；显式 settle 无用量；往返保全', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    const u1 = { promptAccumulated: 100, completion: 50, steps: 3 };
    const u2 = { promptAccumulated: 1000, completion: 100, totalAccumulated: 1300, steps: 7 };
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed', usage: u1 })!.status).toBe('done');
    expect(t.get(a.ticketId)!.dispatches[0].usage).toEqual(u1);
    expect(t.ticketUsage(a.ticketId)).toBe(150);
    register(t, 'R2', { ticketId: a.ticketId });
    t.onRunStarted({ conversationId: CONV, runId: 'run-2', ticketId: a.ticketId });
    expect(t.onRunSettled({ conversationId: CONV, runId: 'run-2', finish: 'completed', usage: u2 })).not.toBeNull();
    expect(t.get(a.ticketId)!.dispatches[1].usage).toEqual(u2);
    expect(t.ticketUsage(a.ticketId)).toBe(1450);
    expect(reload(t).ticketUsage(a.ticketId)).toBe(1450);
    register(t, 'R3', { ticketId: a.ticketId });
    expect(t.ticketUsage(a.ticketId)).toBe(1450); // 在飞不计
    t.settle('R3', 'timeout');
    expect(t.get(a.ticketId)!.dispatches[2].usage).toBeUndefined();
    expect(t.ticketUsage('t-nope')).toBe(0);
    // 返回快照：改返回值不污染账
    expect(t.forScope().tickets[0].interventions).toBe(0);
  });

  it('recordIntervention 三级阶梯（按轮）：nudge → escalate → stop；预算恒 escalate 且不占阶梯；续投开新轮重置；append-only；未知票 null', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    expect(t.recordIntervention('t-nope', 'loop', 'x')).toBeNull();
    expect(t.recordIntervention(a.ticketId, 'loop', 'd1')).toEqual({ level: 'nudge', kind: 'loop', round: 1, at: clock, detail: 'd1' });
    expect(t.recordIntervention(a.ticketId, 'stall', 'd2')!.level).toBe('escalate');
    expect(t.recordIntervention(a.ticketId, 'loop', 'd3')!.level).toBe('stop');
    expect(t.recordIntervention(a.ticketId, 'stall', 'd4')!.level).toBe('stop');
    const first = t.recordIntervention(a.ticketId, 'loop', 'd5')!;
    (first as unknown as { level: string }).level = 'nudge';
    expect(t.get(a.ticketId)!.interventions.at(-1)!.level).toBe('stop');
    // 预算：恒 escalate，不计入阶梯
    const b = newTicket(t, 'R9');
    expect(t.recordIntervention(b.ticketId, 'budget', 'd')!.level).toBe('escalate');
    expect(t.recordIntervention(b.ticketId, 'loop', 'd')!.level).toBe('nudge');
    // floor 下限（cr-1613）：排队超时直升判定会话；派生级别更高时不压低
    const c = newTicket(t, 'RC');
    expect(t.recordIntervention(c.ticketId, 'stall', 'q1', 'escalate')!.level).toBe('escalate');
    expect(t.recordIntervention(c.ticketId, 'stall', 'q2', 'nudge')!.level).toBe('escalate'); // 派生 escalate，floor nudge 不压低
    expect(t.recordIntervention(c.ticketId, 'stall', 'q3', 'nudge')!.level).toBe('stop');
    // 续投开新轮 → 阶梯重置
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' });
    register(t, 'R2', { ticketId: a.ticketId });
    expect(t.recordIntervention(a.ticketId, 'stall', 'd6')!.level).toBe('nudge');
    expect(t.get(a.ticketId)!.interventions.map((i) => [i.round, i.level])).toEqual([
      [1, 'nudge'], [1, 'escalate'], [1, 'stop'], [1, 'stop'], [1, 'stop'], [2, 'nudge'],
    ]);
    expect(t.forScope().tickets.find((p) => p.ticketId === a.ticketId)!.interventions).toBe(6);
    expect(reload(t).get(a.ticketId)!.interventions).toEqual(t.get(a.ticketId)!.interventions);
  });

  it('boundRun 只认在飞已绑派活；inFlightDispatches = 在飞全集（含未绑 run，cr-1613 看护相位扫候选）；结算 / 取消后退出；快照不污染', () => {
    const t = newTable();
    const a = newTicket(t, 'R1');
    register(t, 'R2', { ticketId: a.ticketId, conversationId: CONV_B });
    expect(t.inFlightDispatches().map((x) => x.dispatch.requestId)).toEqual(['R1', 'R2']); // 未绑也在册
    expect(t.boundRun(CONV, 'run-1')).toBeUndefined();
    t.onRunStarted({ conversationId: CONV, runId: 'run-1', ticketId: a.ticketId });
    t.onRunStarted({ conversationId: CONV_B, runId: 'run-2', ticketId: a.ticketId });
    const hit = t.boundRun(CONV, 'run-1')!;
    expect(hit).toMatchObject({ ticket: { ticketId: a.ticketId, status: 'working' }, dispatch: { requestId: 'R1', runId: 'run-1' } });
    hit.dispatch.runId = 'hacked';
    hit.ticket.status = 'done';
    expect(t.boundRun(CONV, 'run-1')!.dispatch.runId).toBe('run-1');
    expect(t.inFlightDispatches().map((x) => x.dispatch.requestId)).toEqual(['R1', 'R2']);
    t.onRunSettled({ conversationId: CONV, runId: 'run-1', finish: 'completed' });
    expect(t.boundRun(CONV, 'run-1')).toBeUndefined();
    expect(t.inFlightDispatches().map((x) => x.dispatch.requestId)).toEqual(['R2']);
    t.cancel(a.ticketId);
    expect(t.inFlightDispatches()).toEqual([]);
  });

  it('usageOf：LoopRunUsage 累加轨投影；非对象 / 计数缺失 → undefined；坏形状落盘 fail-loud；存量盘面（无 interventions / usage）照样载入', () => {
    expect(usageOf({ prompt: 10, completion: 5, promptAccumulated: 30, total: 40, totalAccumulated: 50, steps: 2 }))
      .toEqual({ promptAccumulated: 30, completion: 5, totalAccumulated: 50, steps: 2 });
    expect(usageOf({ prompt: 1, completion: 1, steps: 1 })).toBeUndefined();
    expect(usageOf({ promptAccumulated: 1, completion: 1, steps: Number.NaN })).toBeUndefined();
    expect(usageOf(null)).toBeUndefined();
    expect(usageOf('x')).toBeUndefined();
    const ok = {
      ticketId: 't-1', scope: SCOPE, status: 'working', round: 1, origin: [], decision: 'x',
      dispatches: [{ requestId: 'R1', conversationId: CONV, delivery: 'queue', round: 1 }], blockers: [], createdAt: 1,
    };
    expect(() => TicketTable.fromJSON([{ ...ok, dispatches: [{ ...ok.dispatches[0], usage: 'bad' }] }])).toThrow('usage');
    expect(() => TicketTable.fromJSON([{ ...ok, interventions: [{ level: 'nudge' }] }])).toThrow('介入');
    expect(() => TicketTable.fromJSON([{ ...ok, interventions: [{ level: 'pause', kind: 'loop', round: 1, at: 1, detail: 'x' }] }])).toThrow('级别');
    const back = TicketTable.fromJSON([ok]);
    expect(back.get('t-1')!.interventions).toEqual([]);
    expect(back.forScope().tickets[0].interventions).toBe(0);
    expect(TicketTable.fromJSON([{ ...ok, interventions: [{ level: 'nudge', kind: 'loop', round: 1, at: 1, detail: 'x' }] }]).get('t-1')!.interventions)
      .toEqual([{ level: 'nudge', kind: 'loop', round: 1, at: 1, detail: 'x' }]);
  });
});

describe('cr-1970 parent / updates：通用任务账第一步（inbound 行零影响）', () => {
  it('无 parent / updates 的票：序列化不出现这两个键（存量盘面字节不变）；载入后同样缺席', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1');
    expect(JSON.stringify(t.toJSON())).not.toContain('"updates"');
    expect(JSON.stringify(t.toJSON())).not.toContain('"parent"');
    const back = reload(t).get(tk.ticketId)!;
    expect('updates' in back).toBe(false);
    expect('parent' in back).toBe(false);
  });

  it('register 带 parent：铸新即定；续投带不同来处不覆写、缺键时补；往返保形', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1', { parent: { ticketId: 'in-1', kind: 'external' } });
    expect(tk.parent).toEqual({ ticketId: 'in-1', kind: 'external' });
    register(t, 'R2', { ticketId: tk.ticketId, parent: { ticketId: 'ag-9', kind: 'agent' } });
    expect(t.get(tk.ticketId)!.parent).toEqual({ ticketId: 'in-1', kind: 'external' });
    const bare = newTicket(t, 'R3');
    register(t, 'R4', { ticketId: bare.ticketId, parent: { ticketId: tk.ticketId, kind: 'agent' } });
    expect(t.get(bare.ticketId)!.parent).toEqual({ ticketId: tk.ticketId, kind: 'agent' });
    expect(reload(t).get(bare.ticketId)!.parent).toEqual({ ticketId: tk.ticketId, kind: 'agent' });
    // 快照是副本：改返回值不污染表
    (tk.parent as unknown as { kind: string }).kind = 'agent';
    expect(t.get(tk.ticketId)!.parent!.kind).toBe('external');
  });

  it('appendUpdate：追加带时钟、返回副本；未知票 / 已撤回 → undefined；首次追加后 updates 键出现', () => {
    const t = newTable();
    expect(t.appendUpdate('nope', { from: CONV, kind: 'note', summary: 'x' })).toBeUndefined();
    const tk = newTicket(t, 'R1');
    tick(5);
    const u = t.appendUpdate(tk.ticketId, { from: CONV, kind: 'milestone', summary: '阶段一完成', artifacts: ['a.md'] })!;
    expect(u).toEqual({ at: clock, from: CONV, kind: 'milestone', summary: '阶段一完成', artifacts: ['a.md'] });
    expect(t.get(tk.ticketId)!.updates).toEqual([u]);
    u.artifacts!.push('hacked');
    (u as { summary: string }).summary = 'hacked';
    expect(t.get(tk.ticketId)!.updates![0]).toEqual({ at: clock, from: CONV, kind: 'milestone', summary: '阶段一完成', artifacts: ['a.md'] });
    t.cancel(tk.ticketId);
    expect(t.appendUpdate(tk.ticketId, { from: CONV, kind: 'note', summary: 'late' })).toBeUndefined();
  });

  it('上限：到顶丢最旧 note；milestone / blocked 不丢（全是阶段产出时允许超限）', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1');
    for (let i = 0; i < TICKET_UPDATES_CAP + 3; i++) t.appendUpdate(tk.ticketId, { from: CONV, kind: 'note', summary: 'n' + i });
    expect(t.get(tk.ticketId)!.updates).toHaveLength(TICKET_UPDATES_CAP);
    expect(t.get(tk.ticketId)!.updates![0]!.summary).toBe('n3'); // 最旧三条 note 被挤掉
    // 一条 blocked 夹在中间：丢的仍只是 note
    t.appendUpdate(tk.ticketId, { from: CONV, kind: 'blocked', summary: '卡住' });
    const kinds = t.get(tk.ticketId)!.updates!.map((u) => u.kind);
    expect(kinds).toHaveLength(TICKET_UPDATES_CAP);
    expect(kinds.filter((k) => k === 'blocked')).toHaveLength(1);
    const t2 = newTable();
    const tk2 = newTicket(t2, 'R1');
    for (let i = 0; i < TICKET_UPDATES_CAP + 2; i++) t2.appendUpdate(tk2.ticketId, { from: CONV, kind: 'milestone', summary: 'm' + i });
    expect(t2.get(tk2.ticketId)!.updates).toHaveLength(TICKET_UPDATES_CAP + 2);
  });

  it('序列化往返含 parent / updates；坏形状 fail-loud（种类词外 / parent 来处词外 / 缺 summary / updates 非数组）', () => {
    const t = newTable();
    const tk = newTicket(t, 'R1', { parent: { ticketId: 'in-1', kind: 'external' } });
    t.appendUpdate(tk.ticketId, { from: CONV, kind: 'note', summary: '进展' });
    const back = reload(t).get(tk.ticketId)!;
    expect(back.parent).toEqual({ ticketId: 'in-1', kind: 'external' });
    expect(back.updates).toEqual(t.get(tk.ticketId)!.updates);
    const base = { ...t.toJSON()[0]! };
    expect(() => TicketTable.fromJSON([{ ...base, updates: [{ ...base.updates![0], kind: 'paused' }] }])).toThrow('种类');
    expect(() => TicketTable.fromJSON([{ ...base, updates: [{ at: 1, from: CONV, kind: 'note' }] }])).toThrow('summary');
    // 验收跟进 L2：在场非数组不再静默丢弃（与 parent 同严）；缺席仍合法（存量盘面无此键）
    expect(() => TicketTable.fromJSON([{ ...base, updates: 'x' }])).toThrow('updates 非数组');
    expect(() => TicketTable.fromJSON([{ ...base, updates: null }])).toThrow('updates 非数组');
    const { updates: _dropped, ...withoutUpdates } = base;
    expect(TicketTable.fromJSON([withoutUpdates]).get(base.ticketId)!.updates).toBeUndefined();
    expect(() => TicketTable.fromJSON([{ ...base, parent: { ticketId: 'in-1', kind: 'other' } }])).toThrow('parent');
    // cr-1973：旧词 'inbound'（cr-1970 落的存量）宽进映射到 external——不因改名变坏文件
    expect(TicketTable.fromJSON([{ ...base, parent: { ticketId: 'in-1', kind: 'inbound' } }]).get(base.ticketId)!.parent).toEqual({ ticketId: 'in-1', kind: 'external' });
  });
});
