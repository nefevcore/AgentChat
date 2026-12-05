// ============================================================
// ac-client-ui-tickets/tests/tickets-view.test.ts —— 注意力面板纯逻辑
//
// 覆盖（cr-1605 B5）：等人置顶排序 / chainPending 派生 / 五态标签与色档 /
// 控面可用性 / scope 过滤选项 / 相对时间 / RPC 读面与控面（含降级）。
// 组件渲染不在本档（apps/ui 的 vue-tsc 覆盖类型面）。
// ============================================================
import { describe, it, expect } from 'vitest';
import type { RpcClientFace } from 'ac-client-runtime';
import {
  canRetry, canStop, channelsOf, dispatchStateLabel, fetchTickets, inflightCount,
  isChainPending, isWaiting, openidTail, relativeAge, retryTicket, sortTickets,
  statusBadgeTone, statusLabel, stopTicket,
  type WireTicket,
} from '../client/ticketsApi.ts';

type CallFace = Pick<RpcClientFace, 'call'>;

/** 假 rpc（只收 call；返回值与入参由用例给） */
function fakeRpc(impl: (method: string, params?: unknown) => Promise<unknown>): CallFace {
  return { call: impl as CallFace['call'] };
}

function ticket(over: Partial<WireTicket> = {}): WireTicket {
  return {
    ticketId: 'tk-1',
    scope: { channel: 'qq-main', openid: '70EBBE4FFF826C3E6BB32863D8878141' },
    status: 'working',
    round: 1,
    origin: ['in-1'],
    decision: '把报告整理成表格',
    dispatches: [],
    blockers: [],
    interventions: [],
    createdAt: 1_000,
    ...over,
  };
}

describe('B5 面板派生：等人置顶与标注', () => {
  it('sortTickets：等人（working ∧ blockers）恒排最前，其余新→旧', () => {
    const older = ticket({ ticketId: 'a', createdAt: 100 });
    const newer = ticket({ ticketId: 'b', createdAt: 900 });
    const waiting = ticket({ ticketId: 'c', createdAt: 50, blockers: [{ interactionId: 'i1', requestId: 'r1' }] });
    const sorted = sortTickets([older, newer, waiting]);
    expect(sorted.map((t) => t.ticketId)).toEqual(['c', 'b', 'a']);
  });

  it('isWaiting 只认 working ∧ blockers 非空（已收束票上的残留 blocker 不算）', () => {
    expect(isWaiting(ticket({ status: 'working', blockers: [{ interactionId: 'i', requestId: 'r' }] }))).toBe(true);
    expect(isWaiting(ticket({ status: 'working', blockers: [] }))).toBe(false);
    expect(isWaiting(ticket({ status: 'done', blockers: [{ interactionId: 'i', requestId: 'r' }] }))).toBe(false);
  });

  it('isChainPending：在飞且已绑 run → 不可续投；未绑 / 已撤回 / 有结局 → 否', () => {
    expect(isChainPending(ticket({ dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1, runId: 'run-1' }] }))).toBe(true);
    expect(isChainPending(ticket({ dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1 }] }))).toBe(false);
    expect(isChainPending(ticket({ status: 'cancelled', dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1, runId: 'run-1' }] }))).toBe(false);
    expect(isChainPending(ticket({ dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1, runId: 'run-1', outcome: 'ok' }] }))).toBe(false);
  });

  it('inflightCount：只数无 outcome 派活（已撤回票恒 0）', () => {
    expect(inflightCount(ticket({ dispatches: [
      { requestId: 'r1', conversationId: 'c1', delivery: 'queue', round: 1 },
      { requestId: 'r2', conversationId: 'c2', delivery: 'queue', round: 1, outcome: 'ok' },
      { requestId: 'r3', conversationId: 'c3', delivery: 'queue', round: 2 },
    ] }))).toBe(2);
    expect(inflightCount(ticket({ status: 'cancelled', dispatches: [{ requestId: 'r', conversationId: 'c', delivery: 'queue', round: 1 }] }))).toBe(0);
  });

  it('五态标签与徽章色档', () => {
    expect(statusLabel('observed')).toBe('仅登记');
    expect(statusLabel('working')).toBe('进行中');
    expect(statusLabel('recoverable')).toBe('待续投');
    expect(statusLabel('done')).toBe('已完成');
    expect(statusLabel('cancelled')).toBe('已撤回');
    expect(statusLabel('whatever')).toBe('whatever'); // 未知态透传
    expect(statusBadgeTone('done')).toBe('ok');
    expect(statusBadgeTone('recoverable')).toBe('warn');
    expect(statusBadgeTone('working')).toBe('info');
    expect(statusBadgeTone('observed')).toBe('dim');
    expect(statusBadgeTone('cancelled')).toBe('dim');
  });

  it('控面可用性：stop 限于 observed/working，retry 限于 recoverable/done', () => {
    const states: WireTicket['status'][] = ['observed', 'working', 'recoverable', 'done', 'cancelled'];
    const stop = states.filter((s) => canStop(ticket({ status: s })));
    const retry = states.filter((s) => canRetry(ticket({ status: s })));
    expect(stop).toEqual(['observed', 'working']);
    expect(retry).toEqual(['recoverable', 'done']);
  });

  it('通道过滤选项 / openid 尾 / 派活结局词 / 相对时间', () => {
    expect(channelsOf([ticket({ scope: { channel: 'b', openid: 'x' } }), ticket({ scope: { channel: 'a', openid: 'x' } }), ticket({ scope: { channel: 'b', openid: 'y' } })])).toEqual(['a', 'b']);
    expect(openidTail('70EBBE4FFF826C3E6BB32863D8878141')).toBe('…D8878141');
    expect(openidTail('short')).toBe('short');
    expect(dispatchStateLabel(undefined)).toBe('在飞');
    expect(dispatchStateLabel('ok')).toBe('完成');
    expect(dispatchStateLabel('failed')).toBe('失败');
    expect(dispatchStateLabel('cancelled')).toBe('已撤回');
    const now = 10 * 24 * 3600_000;
    expect(relativeAge(now - 30_000, now)).toBe('刚刚');
    expect(relativeAge(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(relativeAge(now - 3 * 3600_000, now)).toBe('3 小时前');
    expect(relativeAge(now - 2 * 24 * 3600_000, now)).toBe('2 天前');
  });
});

describe('B5 读面：inbound/tickets list', () => {
  it('正常快照：tickets / omitted 透传，list action 单源', async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const rpc = fakeRpc(async (method, params) => {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return { disabled: false, tickets: [ticket()], omitted: 3 };
    });
    const snap = await fetchTickets(rpc);
    expect(snap).toEqual({ disabled: false, tickets: [ticket()], omitted: 3 });
    expect(calls).toEqual([{ method: 'inbound/tickets', params: { action: 'list' } }]);
  });

  it('账停用 → disabled 空表；RPC 抛错 / 行缺席 → null（面板空态降级）', async () => {
    expect(await fetchTickets(fakeRpc(async () => ({ disabled: true })))).toEqual({ disabled: true, tickets: [], omitted: 0 });
    expect(await fetchTickets(fakeRpc(async () => { throw new Error('no route'); }))).toBeNull();
  });

  it('坏载荷防御：缺 ticketId / scope 字段 / 数组 / 标量字段的条目被丢弃；后加字段安全缺省', async () => {
    const rpc = fakeRpc(async () => ({
      disabled: false,
      tickets: [
        ticket({ ticketId: 'ok' }),
        { ticketId: 'no-scope', dispatches: [], blockers: [], interventions: [] },
        { ticketId: 'no-arrays' },
        { ...ticket({ ticketId: 'no-interventions' }), interventions: undefined },
        { ...ticket({ ticketId: 'no-scope-strings' }), scope: {} },
        { ...ticket({ ticketId: 'no-created' }), createdAt: undefined },
        null,
        'nope',
      ],
      omitted: -1,
    }));
    const snap = await fetchTickets(rpc);
    expect(snap?.tickets.map((t) => t.ticketId)).toEqual(['ok', 'no-interventions']);
    expect(snap?.tickets[1]?.interventions).toEqual([]); // B4 前的宿主不返回该字段
    expect(snap?.omitted).toBe(0);
  });

  it('派活 / 等人条目窄化：缺主键的条目丢弃，合法条目保留', async () => {
    const rpc = fakeRpc(async () => ({
      disabled: false,
      tickets: [ticket({
        dispatches: [
          { requestId: 'r1', conversationId: 'c1', delivery: 'queue', round: 1, runId: 'run-1' },
          { requestId: 'bad' } as never,
        ],
        blockers: [{ interactionId: 'i1', requestId: 'r1' }, { interactionId: 'bad' } as never],
      })],
    }));
    const snap = await fetchTickets(rpc);
    expect(snap?.tickets[0]?.dispatches.map((d) => d.requestId)).toEqual(['r1']);
    expect(snap?.tickets[0]?.blockers.map((b) => b.interactionId)).toEqual(['i1']);
  });

  it('scope 参数透传（channel / thread / limit）', async () => {
    const calls: unknown[] = [];
    const rpc = fakeRpc(async (_m, params) => { calls.push(params); return { disabled: false, tickets: [] }; });
    await fetchTickets(rpc, { channel: 'qq-main', thread: 't-1', limit: 10 });
    expect(calls[0]).toEqual({ action: 'list', channel: 'qq-main', thread: 't-1', limit: 10 });
  });
});

describe('B5 控面：stop / retry 调同一 RPC', () => {
  it('stop：{action:stop, ticketId} 回执带 revoked', async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const rpc = fakeRpc(async (method, params) => {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return { ok: true, ticketId: 'tk-1', revoked: ['r1', 'r2'] };
    });
    expect(await stopTicket(rpc, 'tk-1')).toEqual({ ok: true, revoked: ['r1', 'r2'] });
    expect(calls).toEqual([{ method: 'inbound/tickets', params: { action: 'stop', ticketId: 'tk-1' } }]);
  });

  it('retry：{action:retry, ticketId}；语义拒绝回 error', async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const rpc = fakeRpc(async (method, params) => {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return { ok: false, error: '仅已收束的票可重试（recoverable / done），当前 working' };
    });
    expect(await retryTicket(rpc, 'tk-2')).toEqual({ ok: false, error: '仅已收束的票可重试（recoverable / done），当前 working' });
    expect(calls).toEqual([{ method: 'inbound/tickets', params: { action: 'retry', ticketId: 'tk-2' } }]);
  });

  it('控面抛错 → ok:false + error 文案（面板就地提示，不击穿）', async () => {
    const rpc = fakeRpc(async () => { throw new Error('RPC 超时'); });
    expect(await stopTicket(rpc, 'tk-1')).toEqual({ ok: false, error: 'RPC 超时' });
    expect(await retryTicket(rpc, 'tk-1')).toEqual({ ok: false, error: 'RPC 超时' });
  });
});
