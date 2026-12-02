// ============================================================
// ac-shell-conversation 状态机单测（M3.4 验收）：投递方式三值决策表 /
// 串行化门 / 控制面不入 inbox
// cr-1542：delivery 单轴（steer / queue / silent）取代 lane + placement + budget。
// ============================================================
import { describe, it, expect } from 'vitest';
import { ConversationMachine } from '../src/state.ts';
import type { Delivery } from 'ac-envelope-core';

type PlanInput = Parameters<ConversationMachine['plan']>[0];
const msg = (sender: string, requestId: string, extra: Partial<PlanInput> = {}): PlanInput => ({
  kind: 'message', sender, requestId, admitted: true, delivery: 'queue', ...extra,
});

describe('投递决策（cr-1542 三值决策表）', () => {
  it('idle + 三值 → run（silent 除外）', () => {
    for (const delivery of ['steer', 'queue'] as Delivery[]) {
      expect(new ConversationMachine('alpha').plan(msg('user', 'r-' + delivery, { delivery }))).toEqual({ action: 'run' });
    }
  });

  it('grant / revoke → ledger-only（A4 不进 inbox；receipt 词随 cr-1520 批 E 退役）', () => {
    const m = new ConversationMachine('alpha');
    expect(m.plan({ kind: 'grant', sender: 'user', requestId: 'r2', admitted: true, delivery: 'queue' }))
      .toEqual({ action: 'ledger-only', reason: 'control' });
    expect(m.plan({ kind: 'revoke', sender: 'user', requestId: 'r3', admitted: true, delivery: 'queue' }))
      .toEqual({ action: 'ledger-only', reason: 'control' });
  });

  it('silent → ledger-only(reason:silent)：idle 与 busy 同判，不开 run 不占门不入队', () => {
    const idle = new ConversationMachine('alpha');
    expect(idle.plan(msg('user', 's1', { delivery: 'silent' }))).toEqual({ action: 'ledger-only', reason: 'silent' });
    expect(idle.state().busy).toBe(false); // 不占门
    const busy = new ConversationMachine('alpha');
    busy.plan(msg('user', 'r0'));
    busy.runStarted('run-1');
    expect(busy.plan(msg('agent-b', 's2', { delivery: 'silent' }))).toEqual({ action: 'ledger-only', reason: 'silent' });
    expect(busy.state().queuedTurns).toBe(0); // 不入队
    expect(busy.state().busy).toBe(true); // 在途 run 不受影响
  });

  it('事件信封 silent 同判（context 便签）；事件缺省 queue', () => {
    const m = new ConversationMachine('alpha');
    expect(m.plan({ kind: 'event', sender: 'alpha', requestId: 'ev-s', admitted: true, delivery: 'silent' }))
      .toEqual({ action: 'ledger-only', reason: 'silent' });
    expect(m.plan({ kind: 'event', sender: 'alpha', requestId: 'ev-q', admitted: true, delivery: 'queue' }))
      .toEqual({ action: 'run' });
  });

  it('幂等命中 → deduped（先于 silent 判）', () => {
    const m = new ConversationMachine('alpha');
    expect(m.plan(msg('user', 'r1', { admitted: false }))).toEqual({ action: 'deduped' });
    expect(m.plan(msg('user', 'r1', { admitted: false, delivery: 'silent' }))).toEqual({ action: 'deduped' });
  });
});

describe('busy 路由（steer / queue）', () => {
  it('busy + steer → 注入活跃 run；busy + queue → 入队', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0'));
    m.runStarted('run-1');
    expect(m.plan(msg('user', 'r1', { delivery: 'steer' }))).toEqual({ action: 'steer', runId: 'run-1' });
    expect(m.plan(msg('user', 'r2', { delivery: 'queue' }))).toEqual({ action: 'queue' });
    expect(m.state().queuedTurns).toBe(1);
  });

  it('steer 在 idle 时开新轮（忙即注 / 闲即跑的决策归状态机，cr-1367 B3.1）', () => {
    const m = new ConversationMachine('alpha');
    expect(m.plan(msg('user', 'r1', { delivery: 'steer' }))).toEqual({ action: 'run' });
    m.runStarted('run-1');
    expect(m.plan(msg('user', 'r2', { delivery: 'steer' }))).toEqual({ action: 'steer', runId: 'run-1' });
  });

  it('queue 入队；收束清门返有货信号；出队按 FIFO（快照序 = 消费序）', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0'));
    m.runStarted('run-1');
    m.plan(msg('user', 'r1', { delivery: 'queue' }));
    m.plan(msg('user', 'r2', { delivery: 'queue' }));
    expect(m.state().queuedTurns).toBe(2);
    // cr-1543：runSettled 只清门 + 报有货；取件归消费方（removeQueued 逐条）
    expect(m.runSettled()).toBe(true);
    expect(m.state().busy).toBe(false);
    expect(m.queued().map((q) => q.id)).toEqual(['r1', 'r2']);
    expect(m.removeQueued('r1')?.requestId).toBe('r1');
    expect(m.removeQueued('r2')?.requestId).toBe('r2');
    expect(m.runSettled()).toBe(false);
  });

  it('cr-1543：清门后队列原位保留——消费方按快照批量取件，未取的不丢', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0'));
    m.runStarted('run-1');
    m.plan(msg('user', 'r1', { delivery: 'queue', conversationId: 'c1' }));
    m.plan(msg('user', 'r2', { delivery: 'queue', conversationId: 'c2' }));
    m.plan(msg('user', 'r3', { delivery: 'queue', conversationId: 'c3' }));
    m.runSettled();
    // 批 = [r1, r2]（r3 留作下一轮首条）
    const batch = ['r1', 'r2'].map((id) => m.removeQueued(id)!);
    expect(batch.map((t) => t.conversationId)).toEqual(['c1', 'c2']);
    expect(m.queued().map((q) => q.id)).toEqual(['r3']);
    m.drainQueue(); // 死信清空面
    expect(m.state().queuedTurns).toBe(0);
  });

  it('cr-627 requeue 补入队尾（steer 落空转投）；条目随行 conversationId', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0', { conversationId: 'c0' }));
    m.runStarted('run-1');
    m.plan(msg('user', 'r1', { delivery: 'queue', conversationId: 'c1' }));
    // steer 落空转投：补入队尾（收束点链跑按随行会话键取信）
    m.requeue({ requestId: 'r9', conversationId: 'c9', preview: '跨会话信', sender: 'user', source: 'user' });
    expect(m.state().queuedTurns).toBe(2);
    m.runSettled();
    const first = m.removeQueued('r1');
    expect(first).toMatchObject({ requestId: 'r1', conversationId: 'c1' });
    const second = m.removeQueued('r9');
    expect(second).toMatchObject({ requestId: 'r9', conversationId: 'c9' });
    expect(m.removeQueued('r9')).toBeNull();
  });

  it('队列读写面：快照（会话过滤）+ 删除 + steer 取件/放回', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0'));
    m.runStarted('run-1');
    m.plan(msg('user', 'r1', { delivery: 'queue', conversationId: 'c1', preview: '甲', source: 'user' }));
    m.plan(msg('user', 'r2', { delivery: 'queue', conversationId: 'c2', preview: '乙' }));
    // 快照按会话过滤；条目形 = id/preview/sender/queuedAt（+source/conversationId）
    const c1 = m.queued('c1');
    expect(c1).toHaveLength(1);
    expect(c1[0]).toMatchObject({ id: 'r1', preview: '甲', sender: 'user', source: 'user', conversationId: 'c1' });
    expect(m.queued('c2')[0]).toMatchObject({ id: 'r2', preview: '乙' });
    expect(m.queued()).toHaveLength(2);
    // 删除：命中出队、未命中 null
    expect(m.removeQueued('ghost')).toBeNull();
    // steer：取件出队 → 放回原位（顺序不丢）
    const taken = m.steerTake('r1')!;
    expect(taken.item.requestId).toBe('r1');
    expect(m.queued()).toHaveLength(1);
    m.steerRestore(taken.item, taken.index);
    expect(m.queued().map((q) => q.id)).toEqual(['r1', 'r2']);
    expect(m.removeQueued('r2')!.requestId).toBe('r2');
    expect(m.queued().map((q) => q.id)).toEqual(['r1']);
  });
});

describe('串行化门', () => {
  it('busy 时 runStarted 抛错（单参与者串行）', () => {
    const m = new ConversationMachine('alpha');
    m.plan(msg('user', 'r0'));
    m.runStarted('run-1');
    expect(() => m.runStarted('run-2')).toThrow(/串行化门冲突/);
  });

  it('run 决策即占门：plan 与 runStarted 之间无并发缝（第二封恒 steer/queue）', () => {
    const m = new ConversationMachine('alpha');
    expect(m.plan(msg('user', 'r0'))).toEqual({ action: 'run' });
    expect(m.state().busy).toBe(true);
    expect(m.plan(msg('user', 'r1'))).toEqual({ action: 'queue' }); // 缺省 queue
    m.runStarted('run-0');
    m.runSettled();
    expect(m.state().busy).toBe(false);
  });
});
