// ============================================================
// ac-inbound-row/tests/judge-gate.test.ts —— 判定者门控 + 热切换 resync（cr-2035 并源：
// inbound-face / alerts-face 此前各写一份同形块）
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import { judgeGate, receptionAgentsOf } from '../src/judge-gate.ts';

/** 最小 ctx 桩：config 服务（inbound 块可动态换）+ config/changed 订阅捕获 */
function mount(inbound: () => unknown, withConfig = true): { ctx: Context; fire: () => void } {
  let changed: (() => void) | null = null;
  const ctx = {
    get: (k: string, _strict?: boolean) => (k === 'config' && withConfig
      ? { get: (key: string) => (key === 'inbound' ? inbound() : undefined) }
      : undefined),
    on: (_n: string, cb: () => void) => { changed = cb; },
  } as unknown as Context;
  return { ctx, fire: () => changed?.() };
}

describe('receptionAgentsOf（判定者清源——parseInboundConfig 同口径）', () => {
  it('inbound.reception.agentId 在场 = [id]；块缺席 / agentId 非法 / config 服务缺席 / 整块非对象 = 空集', () => {
    expect(receptionAgentsOf(mount(() => ({ reception: { agentId: 'bot-a' }, channels: [] })).ctx)).toEqual(['bot-a']);
    expect(receptionAgentsOf(mount(() => ({ channels: [] })).ctx)).toEqual([]);
    expect(receptionAgentsOf(mount(() => ({ reception: { agentId: '' }, channels: [] })).ctx)).toEqual([]);
    expect(receptionAgentsOf(mount(() => 'garbage').ctx)).toEqual([]);
    expect(receptionAgentsOf(mount(() => undefined).ctx)).toEqual([]);
    expect(receptionAgentsOf(mount(() => ({ reception: { agentId: 'bot-a' } }), false).ctx)).toEqual([]);
  });
});

describe('judgeGate（门控对象 + config/changed 热切换）', () => {
  it('gate.agents 取首算；判定者不变不重同步；变了就地改写 + resync + onChange（序：改写 → resync → 回调）', () => {
    let judge: string | undefined = 'bot-a';
    const h = mount(() => ({ reception: { agentId: judge }, channels: [] }));
    let resyncs = 0;
    const order: string[] = [];
    const seenAtResync: string[][] = [];
    const registry = { resync: () => { resyncs++; order.push('resync'); seenAtResync.push([...gate.agents]); } };
    const changes: string[][] = [];
    const gate = judgeGate(h.ctx, registry, () => (judge === undefined ? [] : [judge]), (next) => { order.push('log'); changes.push(next); });
    expect(gate).toEqual({ agents: ['bot-a'] });
    h.fire(); // 同判定者
    expect(resyncs).toBe(0);
    expect(changes).toEqual([]);
    judge = 'bot-b';
    h.fire();
    expect(gate.agents).toEqual(['bot-b']); // 契约持有方共享同一对象——就地可见
    expect(resyncs).toBe(1);
    expect(seenAtResync[0]).toEqual(['bot-b']); // resync 时字段已改写
    expect(order).toEqual(['resync', 'log']);
    expect(changes).toEqual([['bot-b']]);
    judge = undefined;
    h.fire();
    expect(gate.agents).toEqual([]);
    expect(resyncs).toBe(2);
    judge = undefined;
    h.fire(); // 空 → 空：不变
    expect(resyncs).toBe(2);
  });

  it('registry 无 resync / 无 onChange 也可用（可选面）；判定者集合相同即不变（序无关）', () => {
    const h = mount(() => ({ reception: { agentId: 'bot-a' }, channels: [] }));
    const gate = judgeGate(h.ctx, {}, () => ['bot-a']);
    expect(gate.agents).toEqual(['bot-a']);
    expect(() => h.fire()).not.toThrow();
    expect(gate.agents).toEqual(['bot-a']);
    // 同集合不同序：不重同步
    let flip = false;
    let resyncs = 0;
    const g2 = judgeGate(h.ctx, { resync: () => { resyncs++; } }, () => (flip ? ['b', 'a'] : ['a', 'b']));
    flip = true;
    h.fire();
    expect(resyncs).toBe(0); // 集合相等（序无关）→ 不重同步
    expect(g2.agents).toEqual(['a', 'b']); // 也不改写（保持原序）
  });
});
