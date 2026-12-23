// ============================================================
// ac-client-ui-tickets/tests/tickets-view.test.ts —— 注意力面板纯逻辑
//
// 覆盖（cr-1605 B5）：等人置顶排序 / chainPending 派生 / 五态标签与色档 /
// 控面可用性 / scope 过滤选项 / 相对时间 / RPC 读面与控面（含降级）；cr-1899 前台树 /
// cr-1896 入口策略；cr-1979 lead 票读面 + 两源建树（按 lead 分组 / 等人按账分叉 /
// 窄化 parent·updates·usage / digest 短路）。
// 组件渲染不在本档（apps/ui 的 vue-tsc 覆盖类型面）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ref } from 'vue';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { RpcClientFace } from 'ac-client-runtime';
import {
  bucketDefaultOpen, bucketOf, buildReceptionTree, canRetry, canStop, channelsOf, convTail, dispatchStateLabel,
  dispatchesOf, drillTargetOf, fetchTickets, inflightCount, isChainPending, isLeadWaiting, isWaiting, lastUpdateOf, openidTail,
  relativeAge, retryTicket, sortTickets, statusBadgeTone, statusLabel, waitingOf, webuiChannelIdOf, stopTicket, ticketShortId,
  type LeadGroup, type TicketsSnapshot, type WireTicket,
} from '../client/ticketsApi.ts';
import { fetchLeadTickets, LEAD_LIST_LIMIT, type LeadSnapshot, type WireLeadTicket } from '../client/leadTickets.ts';
import { enterReceptionPanel } from '../client/panelEntry.ts';

const here = dirname(fileURLToPath(import.meta.url));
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

  it('控面可用性：stop 限 observed/working/recoverable（cr-1890 撤回含待续投），retry 限于 recoverable/done', () => {
    const states: WireTicket['status'][] = ['observed', 'working', 'recoverable', 'done', 'cancelled'];
    const stop = states.filter((s) => canStop(ticket({ status: s })));
    const retry = states.filter((s) => canRetry(ticket({ status: s })));
    expect(stop).toEqual(['observed', 'working', 'recoverable']);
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

describe('cr-1899 前台树派生（判定会话全局一条：置顶 + 通道根）', () => {
  const snap = (over: Partial<TicketsSnapshot> = {}): TicketsSnapshot => ({
    disabled: false, tickets: [], omitted: 0,
    reception: [{ key: 'global', conversationId: 'conv-global', agentId: 'admin' }],
    channels: [
      { id: 'tg', adapter: 'telegram', running: true },
      { id: 'qq-main', adapter: 'qqbot', running: true },
    ],
    ...over,
  });
  const d = (conversationId: string, round = 1, outcome?: 'ok' | 'failed'): WireTicket['dispatches'][number] => ({ requestId: 'r-' + conversationId, conversationId, delivery: 'queue', round, ...(outcome !== undefined ? { outcome } : {}) });

  it('分桶：等人 > working > recoverable > 已收束（done / cancelled / observed）；已收束缺省折叠', () => {
    expect(bucketOf(ticket({ status: 'working', blockers: [{ interactionId: 'i', requestId: 'r' }] }))).toBe('waiting');
    expect(bucketOf(ticket({ status: 'working' }))).toBe('working');
    expect(bucketOf(ticket({ status: 'recoverable' }))).toBe('recoverable');
    for (const s of ['done', 'cancelled', 'observed'] as const) expect(bucketOf(ticket({ status: s }))).toBe('closed');
    expect(bucketDefaultOpen('waiting')).toBe(true);
    expect(bucketDefaultOpen('closed')).toBe(false);
  });

  it('建树：判定会话置顶（reception[0]）；根 = 通道索引 ∪ 票面 scope（不在场的 running:false）；票按 scope.channel 归根（不同用户同根）；桶内等人置顶新→旧；根不带判定会话', () => {
    const tree = buildReceptionTree(snap({
      tickets: [
        ticket({ ticketId: 'a', status: 'working', createdAt: 100, scope: { channel: 'qq-main', openid: 'u1' }, dispatches: [d('conv-a')] }),
        ticket({ ticketId: 'w', status: 'working', createdAt: 10, blockers: [{ interactionId: 'i', requestId: 'r' }], scope: { channel: 'qq-main', openid: 'u2' }, dispatches: [d('conv-w')] }),
        ticket({ ticketId: 'old', status: 'done', createdAt: 50, scope: { channel: 'qq-main', openid: 'u1' }, dispatches: [d('conv-o', 1, 'ok')] }),
        ticket({ ticketId: 'orphan', status: 'working', createdAt: 70, scope: { channel: 'zz', openid: 'z9' }, dispatches: [d('conv-z')] }),
      ],
    }));
    expect(tree.reception).toEqual({ key: 'global', conversationId: 'conv-global', agentId: 'admin' });
    expect(tree.roots.map((r) => r.key)).toEqual(['qq-main', 'tg', 'zz']); // 通道序；无票通道也画根
    expect(tree.roots[0]).toMatchObject({ label: 'qq-main', running: true, adapter: 'qqbot', waiting: 1 });
    expect(tree.roots[0]).not.toHaveProperty('reception'); // 判定会话在树之上，不在根下
    // u1 / u2 的票同归 qq-main 根：等人 w 置顶 → working a → closed old
    expect(tree.roots[0]!.buckets.map((b) => [b.bucket, b.tickets.map((t) => t.ticketId)])).toEqual([['waiting', ['w']], ['working', ['a']], ['closed', ['old']]]);
    expect(tree.roots[1]).toMatchObject({ label: 'tg', adapter: 'telegram', running: true, tickets: [] });
    // 索引缺席的通道（票在、通道不在场）：合成根 running:false
    expect(tree.roots[2]).toMatchObject({ label: 'zz', running: false });
    expect(tree.roots[2]!.buckets[0]!.tickets.map((t) => t.ticketId)).toEqual(['orphan']);
  });

  it('职位不可用（reception 空）→ 置顶缺席、只画通道根；零通道在场 → 只有置顶判定会话（运营者可从 WebUI 进去说话）', () => {
    const none = buildReceptionTree(snap({ reception: [] }));
    expect(none.reception).toBeUndefined();
    expect(none.roots.map((r) => r.key)).toEqual(['qq-main', 'tg']);
    const zero = buildReceptionTree(snap({ channels: [], tickets: [] }));
    expect(zero.reception?.conversationId).toBe('conv-global');
    expect(zero.roots).toEqual([]);
  });

  it('运营者前台根置顶 + 根名不写通道 id（webui 通道照旧）；通道索引不再带判定者 / userIsolation', () => {
    const tree = buildReceptionTree(snap({ channels: [{ id: 'qq-main', adapter: 'qqbot', running: true }, { id: 'webui', adapter: 'webui', running: true }] }));
    expect(tree.roots.map((r) => [r.key, r.label])).toEqual([['webui', '运营者前台'], ['qq-main', 'qq-main']]);
    expect(tree.reception?.conversationId).toBe('conv-global'); // 判定会话不随通道——webui 在场不另立会话
    expect(webuiChannelIdOf(snap())).toBeUndefined();
    expect(webuiChannelIdOf(snap({ channels: [{ id: 'webui', adapter: 'webui', running: true }] }))).toBe('webui');
  });

  it('钻取：单派活 → single；多派活 → multi（同会话多轮去重取最近一轮结局）；零派活 → null', () => {
    expect(drillTargetOf(ticket({ dispatches: [] }))).toBeNull();
    expect(drillTargetOf(ticket({ dispatches: [d('c1'), d('c1', 2, 'ok')] }))).toEqual({ kind: 'single', conversationId: 'c1' });
    const multi = drillTargetOf(ticket({ dispatches: [d('c1'), d('c1', 2, 'failed'), d('c2')] }));
    expect(multi).toEqual({ kind: 'multi', items: [{ conversationId: 'c1', outcome: 'failed', round: 2 }, { conversationId: 'c2', round: 1 }] });
    expect(drillTargetOf(ticket({ dispatches: [d('c1')] }))).toEqual({ kind: 'single', conversationId: 'c1' });
    expect(dispatchesOf(ticket({ dispatches: [d('c1'), d('c1', 2, 'ok')] })).map((x) => x.outcome)).toEqual(['ok']);
  });

  it('短形：会话 id 尾 / 票 id 短形', () => {
    expect(convTail('01a24587-fd16-7d81-a5f0-ca4d657ca7a7')).toBe('…a7a7');
    expect(convTail('abc')).toBe('abc');
    expect(ticketShortId('0320e735-144a-4eb1-9a7a-9958e26921c1')).toBe('735-144');
    expect(ticketShortId('tk-1')).toBe('tk-1');
    expect(ticketShortId('solo')).toBe('solo');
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
    expect(snap).toEqual({ disabled: false, tickets: [ticket()], omitted: 3, reception: [], channels: [] });
    expect(calls).toEqual([{ method: 'inbound/tickets', params: { action: 'list' } }]);
  });

  it('账停用 → disabled 空表（索引面仍带）；RPC 抛错 / 行缺席 → null（面板空态降级）', async () => {
    expect(await fetchTickets(fakeRpc(async () => ({ disabled: true, reception: [{ key: 'global', conversationId: 'c1', agentId: 'admin' }], channels: [{ id: 'qq', adapter: 'qqbot', running: true }] }))))
      .toEqual({ disabled: true, tickets: [], omitted: 0, reception: [{ key: 'global', conversationId: 'c1', agentId: 'admin' }], channels: [{ id: 'qq', adapter: 'qqbot', running: true }] });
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

  it('cr-1890 / cr-1899 索引面窄化：reception[] 缺主键条目丢弃、channel / openid 可选（旧宿主词形兼容读）；channels[] 词形不符给安全缺省（退役键不读）；派活执行者 agentId 不再窄化（cr-1979 I15 死字段收口）', async () => {
    const rpc = fakeRpc(async () => ({
      disabled: false,
      tickets: [ticket({ dispatches: [{ requestId: 'r1', conversationId: 'c1', delivery: 'queue', round: 1, agentId: 'worker' } as never] })],
      reception: [
        { key: 'global', conversationId: 'conv-j', agentId: 'admin' },
        { key: 'qq-main:u1', conversationId: 'conv-j2', agentId: 'admin', channel: 'qq-main', openid: 'u1' },
        { key: 'bad' }, null, 'x',
      ],
      channels: [{ id: 'qq-main', receptionAgentId: 'admin', userIsolation: true }, { adapter: 'no-id' }],
    }));
    const snap = await fetchTickets(rpc);
    expect(snap?.reception).toEqual([
      { key: 'global', conversationId: 'conv-j', agentId: 'admin' },
      { key: 'qq-main:u1', conversationId: 'conv-j2', agentId: 'admin', channel: 'qq-main', openid: 'u1' },
    ]);
    expect(snap?.channels).toEqual([{ id: 'qq-main', adapter: '', running: false }]);
    expect(snap?.tickets[0]?.dispatches[0]).toEqual({ requestId: 'r1', conversationId: 'c1', delivery: 'queue', round: 1 });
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

describe('cr-1891 钻取浮层样式接线（源码对拍）', () => {
  // 组件渲染不在本档；漏解构 useAnchoredMenu 的 { style } 类型面抓不到（CSSProperties
  // 全可选键，整对象可赋值）——表现是多派活浮层贴 body 下沿落到视口外「点了没反应」
  const panel = readFileSync(join(here, '../client/ReceptionPanel.vue'), 'utf8');
  const drill = readFileSync(join(here, '../client/DrillMenu.vue'), 'utf8');

  it('ReceptionPanel 解构 style 再传 DrillMenu；DrillMenu 根元素把该 prop 绑到 :style', () => {
    expect(panel).toContain('const { style: drillStyle } = useAnchoredMenu(');
    expect(panel).toContain(':style="drillStyle"');
    expect(drill).toContain('class="ui-dd-menu rc-drill" :style="style"');
  });
});

describe('cr-1896 前台面板入口策略（client/panelEntry.ts）：进面板缺省落判定会话', () => {
  // 裁决 #4「进面板缺省落判定会话」（cr-1893 立于组件内，cr-1896 迁出为壳 meta.enter 契约）：
  // 主区不在前台相关会话（判定会话 ∪ 票的派活会话）时落判定会话——cr-1899 全局一条：落点 =
  // reception[0] 单 uuid（「优先落运营者前台」分支随判定者双前台退役）；已在前台则不动；
  // 归属判据读 activeSingle（可渲染行）——列表 refresh 会把前缀外会话挤掉（cr-1774），
  // id 仍在而 activeSingle 为 null 时主区是空态，不算「已在前台」（cr-1893 坑 ④）
  const snapOf = (over: Partial<TicketsSnapshot> = {}): TicketsSnapshot => ({
    disabled: false, tickets: [], omitted: 0,
    reception: [{ key: 'global', conversationId: 'conv-global', agentId: 'admin' }],
    channels: [{ id: 'tg', adapter: 'telegram', running: true }],
    ...over,
  });
  function rig(active: { id: string } | null, snapshot: TicketsSnapshot | null, gate?: Promise<void>) {
    const selected: string[] = [];
    const calls: string[] = [];
    const store = {
      snapshot: ref(snapshot),
      refresh: async () => { calls.push('store.refresh'); if (gate) await gate; },
      ticketOf: (id: string) => snapshot?.tickets.find((t) => t.dispatches.some((d) => d.conversationId === id)),
    };
    const board = {
      activeSingle: ref(active),
      refresh: async () => { calls.push('board.refresh'); },
      selectSingle: (id: string) => { selected.push(id); },
    };
    const roster = { clearSelection: () => { calls.push('roster.clearSelection'); } };
    const groups = { deselectGroup: () => { calls.push('groups.deselectGroup'); } };
    return { deps: { store, board, roster, groups }, selected, calls };
  }

  it('主区在普通会话 → 落判定会话（全局单 uuid）；落点前清 Agent / 群选中（互斥）', async () => {
    const r = rig({ id: 'conv-other' }, snapOf());
    expect(await enterReceptionPanel(r.deps)).toBe('conv-global');
    expect(r.selected).toEqual(['conv-global']);
    expect(r.calls).toEqual(['store.refresh', 'board.refresh', 'roster.clearSelection', 'groups.deselectGroup']);
  });

  it('已在前台（判定会话 / 票的任务会话）→ 不动；主区空态（activeSingle null）不算在前台 → 落', async () => {
    const taskTicket = ticket({ dispatches: [{ requestId: 'r', conversationId: 'conv-task', delivery: 'queue', round: 1 }] });
    const inJudge = rig({ id: 'conv-global' }, snapOf());
    expect(await enterReceptionPanel(inJudge.deps)).toBeNull();
    const inTask = rig({ id: 'conv-task' }, snapOf({ tickets: [taskTicket] }));
    expect(await enterReceptionPanel(inTask.deps)).toBeNull();
    expect(inJudge.selected).toEqual([]);
    expect(inTask.selected).toEqual([]);
    expect(inJudge.calls).toEqual(['store.refresh', 'board.refresh']); // 不动 = 不碰互斥
    const empty = rig(null, snapOf());
    expect(await enterReceptionPanel(empty.deps)).toBe('conv-global');
  });

  it('快照不可用 / 职位不可用（reception 空）/ singles 行缺席 → 不动', async () => {
    expect(await enterReceptionPanel(rig({ id: 'conv-other' }, null).deps)).toBeNull();
    expect(await enterReceptionPanel(rig({ id: 'conv-other' }, snapOf({ reception: [] })).deps)).toBeNull();
    const noBoard = rig({ id: 'conv-other' }, snapOf());
    expect(await enterReceptionPanel({ store: noBoard.deps.store, roster: noBoard.deps.roster })).toBeNull();
    expect(noBoard.selected).toEqual([]);
  });

  it('等两份数据就绪再落：票账刷新在途时落点挂起，落定后才 selectSingle（启动链 / 快照晚到不再靠 setTimeout 猜时序）', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const r = rig({ id: 'conv-other' }, snapOf(), gate);
    const p = enterReceptionPanel(r.deps);
    await Promise.resolve();
    expect(r.selected).toEqual([]);
    release();
    expect(await p).toBe('conv-global');
    expect(r.selected).toEqual(['conv-global']);
  });

  it('cr-1899：webui 通道在场不再另立判定会话——落点仍是单 uuid；树：运营者前台根置顶、根名不写通道 id', async () => {
    const snapOfWebui = snapOf({
      channels: [{ id: 'qq-main', adapter: 'qqbot', running: true }, { id: 'webui', adapter: 'webui', running: true }],
    });
    const r = rig({ id: 'conv-other' }, snapOfWebui);
    expect(await enterReceptionPanel(r.deps)).toBe('conv-global');
    // 已在判定会话 → 不动（已在前台）
    const inJudge = rig({ id: 'conv-global' }, snapOfWebui);
    expect(await enterReceptionPanel(inJudge.deps)).toBeNull();
    const tree = buildReceptionTree(snapOfWebui);
    expect(tree.roots.map((x) => [x.key, x.label])).toEqual([['webui', '运营者前台'], ['qq-main', 'qq-main']]);
    expect(tree.reception?.conversationId).toBe('conv-global');
    expect(webuiChannelIdOf(snapOf())).toBeUndefined();
    expect(webuiChannelIdOf(snapOfWebui)).toBe('webui');
  });
});

describe('cr-1979 lead 票读面：tasks/list 窄化 + digest 短路', () => {
  const lead = (over: Partial<WireLeadTicket> = {}): WireLeadTicket => ({
    ...ticket({ ticketId: '0320e735-144a-4eb1-9a7a-9958e26921c1', scope: { channel: 'agent', openid: 'lead-a' } }),
    leadId: 'lead-a', updatedAt: 5_000, ...over,
  });

  it('正常快照：tasks → tickets（leadId / updatedAt 必填——目录归属是分组键）；limit 取上限、不带 leadId / status（全部 = 缺席，词表外 fail-loud）', async () => {
    const calls: unknown[] = [];
    const rpc = fakeRpc(async (_m, params) => {
      calls.push(params);
      return { tasks: [lead(), { ...lead(), ticketId: 'no-lead', leadId: undefined }, { ...lead(), ticketId: 'bad-updated', updatedAt: 'x' }, null], total: 3, activeCount: 2, waitingCount: 0, omitted: 0, digest: 'd1', generatedAt: 1 };
    });
    const snap = await fetchLeadTickets(rpc);
    expect(calls).toEqual([{ limit: LEAD_LIST_LIMIT }]);
    expect(LEAD_LIST_LIMIT).toBe(100);
    expect(snap?.tickets.map((t) => t.ticketId)).toEqual(['0320e735-144a-4eb1-9a7a-9958e26921c1']);
    expect(snap?.tickets[0]).toMatchObject({ leadId: 'lead-a', updatedAt: 5_000, scope: { channel: 'agent', openid: 'lead-a' } });
    expect(snap).toMatchObject({ omitted: 0, digest: 'd1' });
  });

  it('整票同形窄化：parent / updates（坏条目丢弃、artifacts 过滤）/ dispatch usage（形状不对整条缺席）；末条 = kind 词 · summary', async () => {
    const rpc = fakeRpc(async () => ({ tasks: [lead({
      parent: { ticketId: 'parent-1', kind: 'external' },
      // 坏载荷按原始 JSON 形给（as never——类型面本就不该接受它们）
      updates: [
        { at: 1, from: 'conv-w', kind: 'milestone', summary: '阶段产出', artifacts: ['a.md', 7] },
        { at: 2, from: 'conv-w', kind: 'whatever', summary: 'bad' },
        { at: 3, from: 'conv-w', kind: 'note' },
      ] as never,
      dispatches: [
        { requestId: 'r1', conversationId: 'conv-w', delivery: 'queue', round: 1, outcome: 'ok', usage: { promptAccumulated: 10, completion: 20, steps: 3 } },
        { requestId: 'r2', conversationId: 'conv-x', delivery: 'queue', round: 1, usage: { completion: 1 } },
      ] as never,
    })], digest: '' }));
    const t = (await fetchLeadTickets(rpc))?.tickets[0];
    expect(t?.parent).toEqual({ ticketId: 'parent-1', kind: 'external' });
    expect(t?.updates).toEqual([{ at: 1, from: 'conv-w', kind: 'milestone', summary: '阶段产出', artifacts: ['a.md'] }]);
    expect(t?.dispatches[0]?.usage).toEqual({ promptAccumulated: 10, completion: 20, steps: 3 });
    expect(t?.dispatches[1]?.usage).toBeUndefined();
    expect(lastUpdateOf(t!)).toBe('里程碑 · 阶段产出');
    expect(lastUpdateOf(ticket())).toBeUndefined();
    expect(lastUpdateOf(ticket({ updates: [] }))).toBeUndefined();
    expect(lastUpdateOf(ticket({ updates: [{ at: 1, from: 'c', kind: 'blocked', summary: '缺凭据' }, { at: 2, from: 'c', kind: 'note', summary: '已读到一半' }] }))).toBe('进展 · 已读到一半');
  });

  it('digest 短路：带上一轮 digest 请求；unchanged → 原样返回上一轮（引用不变 → 面板 computed 短路）；无 previous / digest 为空 → 不带 digest 键', async () => {
    const calls: unknown[] = [];
    let reply: unknown = { tasks: [lead()], omitted: 0, digest: 'abc' };
    const rpc = fakeRpc(async (_m, params) => { calls.push(params); return reply; });
    const first = await fetchLeadTickets(rpc);
    expect(first?.digest).toBe('abc');
    reply = { unchanged: true, digest: 'abc', generatedAt: 9 };
    const second = await fetchLeadTickets(rpc, first);
    expect(calls[1]).toEqual({ limit: LEAD_LIST_LIMIT, digest: 'abc' });
    expect(second).toBe(first);
    // 宿主未给指纹（旧宿主）：digest '' → 下轮不带键，不短路
    reply = { tasks: [] };
    const third = await fetchLeadTickets(rpc);
    expect(third).toEqual({ tickets: [], omitted: 0, digest: '' });
    await fetchLeadTickets(rpc, third);
    expect(calls[3]).toEqual({ limit: LEAD_LIST_LIMIT });
  });

  it('RPC 抛错 / 行缺席 → null（根不画，不抛）；omitted 非正按 0；tasks 非数组按空', async () => {
    expect(await fetchLeadTickets(fakeRpc(async () => { throw new Error('no route'); }))).toBeNull();
    expect(await fetchLeadTickets(fakeRpc(async () => ({ tasks: 'nope', omitted: -2 })))).toEqual({ tickets: [], omitted: 0, digest: '' });
  });
});

describe('cr-1979 两源建树：lead 票按 lead 分组、等人按账分叉', () => {
  const snap = (over: Partial<TicketsSnapshot> = {}): TicketsSnapshot => ({
    disabled: false, tickets: [], omitted: 0,
    reception: [{ key: 'global', conversationId: 'conv-global', agentId: 'admin' }],
    channels: [{ id: 'qq-main', adapter: 'qqbot', running: true }],
    ...over,
  });
  const d = (conversationId: string, round = 1, outcome?: 'ok' | 'failed'): WireTicket['dispatches'][number] => ({ requestId: 'r-' + conversationId, conversationId, delivery: 'queue', round, ...(outcome !== undefined ? { outcome } : {}) });
  const lead = (ticketId: string, leadId: string, over: Partial<WireLeadTicket> = {}): WireLeadTicket => ({ ...ticket({ ticketId, scope: { channel: 'agent', openid: leadId }, dispatches: [d('conv-' + ticketId)] }), leadId, updatedAt: 1_000, ...over });
  const blocker = [{ interactionId: 'i', requestId: 'r' }];

  it('等人谓词按账分叉：inbound 只认 working ∧ blockers；lead 认 ¬cancelled ∧ blockers（done / recoverable 仍等人，cancelled 不算）；分桶 / 排序同口径，缺省账 = inbound 不变', () => {
    const doneWaiting = ticket({ status: 'done', blockers: blocker });
    expect(waitingOf('inbound', doneWaiting)).toBe(false);
    expect(waitingOf('lead', doneWaiting)).toBe(true);
    expect(isLeadWaiting(ticket({ status: 'cancelled', blockers: blocker }))).toBe(false);
    expect(isLeadWaiting(ticket({ status: 'recoverable', blockers: blocker }))).toBe(true);
    expect(isLeadWaiting(ticket({ status: 'working', blockers: [] }))).toBe(false);
    expect(bucketOf(doneWaiting, 'lead')).toBe('waiting');
    expect(bucketOf(ticket({ status: 'cancelled', blockers: blocker }), 'lead')).toBe('closed');
    expect(bucketOf(ticket({ status: 'working', blockers: blocker }), 'lead')).toBe('waiting');
    expect(bucketOf(doneWaiting)).toBe('closed');
    const sorted = sortTickets([ticket({ ticketId: 'w', createdAt: 1, status: 'done', blockers: blocker }), ticket({ ticketId: 'n', createdAt: 9 })], 'lead');
    expect(sorted.map((t) => t.ticketId)).toEqual(['w', 'n']);
  });

  it('建树：通道根只认 inbound 源；leads 按 leadId 分组（等人多的组置顶、其余按 id）、组内按 lead 口径分桶（done 等人进等人中）；空 / 不可用 → leads 空', () => {
    const leads: LeadSnapshot = { omitted: 2, digest: 'x', tickets: [
      lead('a1', 'lead-b', { status: 'done', blockers: blocker, createdAt: 10 }),
      lead('a2', 'lead-b', { status: 'working', createdAt: 20 }),
      lead('a3', 'lead-a', { status: 'working', blockers: blocker, createdAt: 30 }),
      lead('a4', 'lead-a', { status: 'cancelled', createdAt: 40 }),
      lead('a5', 'lead-c', { status: 'recoverable', createdAt: 50 }),
    ] };
    const tree = buildReceptionTree(snap({ tickets: [ticket({ scope: { channel: 'qq-main', openid: 'u1' } })] }), leads);
    expect(tree.roots.map((r) => r.key)).toEqual(['qq-main']);
    expect(tree.roots[0]!.tickets.map((t) => t.ticketId)).toEqual(['tk-1']); // inbound 票不混入 lead 组
    expect(tree.reception?.conversationId).toBe('conv-global');
    expect(tree.leads.map((g): [string, number, number] => [g.key, g.waiting, g.tickets.length])).toEqual([['lead-a', 1, 2], ['lead-b', 1, 2], ['lead-c', 0, 1]]);
    expect(tree.leads[1]!.buckets.map((b) => [b.bucket, b.tickets.map((t) => t.ticketId)])).toEqual([['waiting', ['a1']], ['working', ['a2']]]);
    expect(tree.leads[0]!.buckets.map((b) => [b.bucket, b.tickets.map((t) => t.ticketId)])).toEqual([['waiting', ['a3']], ['closed', ['a4']]]);
    expect(tree.leads[2]!.buckets.map((b) => b.bucket)).toEqual(['recoverable']);
    expect(tree.leads[0]!.buckets[0]!.tickets[0]).toMatchObject({ leadId: 'lead-a' }); // 组内票保 leadId（面板组头不读它，根键已带）
    expect(buildReceptionTree(snap()).leads).toEqual([]);
    expect(buildReceptionTree(snap(), null).leads).toEqual([]);
    expect(buildReceptionTree(snap(), { tickets: [], omitted: 0, digest: '' }).leads).toEqual([]);
  });

  it('lead 票钻取与 inbound 同路径：单派活 → single；零派活 → null（只读形态由面板按组传 readonly，不在票面）', () => {
    expect(drillTargetOf(lead('a1', 'lead-a'))).toEqual({ kind: 'single', conversationId: 'conv-a1' });
    expect(drillTargetOf(lead('a0', 'lead-a', { dispatches: [] }))).toBeNull();
  });
});
