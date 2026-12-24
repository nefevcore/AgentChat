// ============================================================
// idle-compact.test.ts —— 空闲压缩判定纯函数（cr-1989）
// 窗口边界 [afterMin, afterMin + windowMin) / minTokens 门槛 / enabled / pending / 冷却
// + idleCompactWaiting（探针续命面：窗口未关 = 续命，出窗 = 不阻止收割）
// ============================================================
import { describe, it, expect } from 'vitest';
import { DEFAULT_IDLE_COMPACT, idleCompactBool, idleCompactDue, idleCompactNum, idleCompactWaiting, type IdleCompactSettings } from '../src/index.ts';

const MIN = 60_000;
const T0 = 1_700_000_000_000;
const settings = (over: Partial<IdleCompactSettings> = {}): IdleCompactSettings => ({ ...DEFAULT_IDLE_COMPACT, ...over });
const due = (idleMin: number, s: IdleCompactSettings = settings(), extra: { pending?: boolean; lastCompactionAt?: number } = {}) =>
  idleCompactDue({
    now: T0 + Math.round(idleMin * MIN), lastActivityAt: T0, activeTokens: 300_000, settings: s,
    pending: extra.pending ?? false, lastCompactionAt: extra.lastCompactionAt, cooldownMs: 10 * MIN,
  });

describe('idleCompactDue（cr-1989 空闲压缩判定）', () => {
  it('窗口边界：afterMin−ε 不触发（not-yet）/ [afterMin, afterMin+windowMin) 触发 / 上界及之外永不触发（expired）', () => {
    expect(due(44.9)).toEqual({ due: false, reason: 'not-yet' });
    expect(due(0)).toEqual({ due: false, reason: 'not-yet' });
    expect(due(45)).toEqual({ due: true });
    expect(due(48)).toEqual({ due: true });
    expect(due(50.9)).toEqual({ due: true });
    // 上界 = 45 + 6 = 51（实测保留下界）：恰在上界即出窗（半开区间）——陈旧会话天然排除
    expect(due(51)).toEqual({ due: false, reason: 'expired' });
    expect(due(600)).toEqual({ due: false, reason: 'expired' });
    // 参数可调：窗口随 afterMin / windowMin 平移
    expect(due(30, settings({ afterMin: 30, windowMin: 2 }))).toEqual({ due: true });
    expect(due(32, settings({ afterMin: 30, windowMin: 2 }))).toEqual({ due: false, reason: 'expired' });
  });
  it('minTokens 门槛：活跃估算 < minTokens 不触发（small）；≥ 即触发', () => {
    const base = { now: T0 + 46 * MIN, lastActivityAt: T0, settings: settings(), pending: false, cooldownMs: 10 * MIN };
    expect(idleCompactDue({ ...base, activeTokens: 199_999 })).toEqual({ due: false, reason: 'small' });
    expect(idleCompactDue({ ...base, activeTokens: 200_000 })).toEqual({ due: true });
    expect(idleCompactDue({ ...base, activeTokens: 0 })).toEqual({ due: false, reason: 'small' }); // 压缩收束重锚为 0 = 不触发
  });
  it('enabled=false 恒不触发（即使到期且够大）', () => {
    expect(due(46, settings({ enabled: false }))).toEqual({ due: false, reason: 'disabled' });
  });
  it('在途编排（pending）拒绝；冷却窗内拒绝，冷却过后放行', () => {
    expect(due(46, settings(), { pending: true })).toEqual({ due: false, reason: 'pending' });
    // 10 分钟前刚压缩过：冷却中（与收束点触发同一锚——不绕过冷却）
    expect(due(46, settings(), { lastCompactionAt: T0 + 46 * MIN - 9 * MIN })).toEqual({ due: false, reason: 'cooldown' });
    expect(due(46, settings(), { lastCompactionAt: T0 + 46 * MIN - 10 * MIN })).toEqual({ due: true });
    expect(due(46, settings(), { lastCompactionAt: undefined })).toEqual({ due: true });
  });
});

describe('idleCompactWaiting（探针续命面）', () => {
  const waiting = (idleMin: number, s: IdleCompactSettings = settings(), activeTokens = 300_000) =>
    idleCompactWaiting({ now: T0 + Math.round(idleMin * MIN), lastActivityAt: T0, activeTokens, settings: s });
  it('窗口未关即续命（含尚未到 afterMin 的——它将会触发）；出窗不续命', () => {
    expect(waiting(0)).toBe(true);
    expect(waiting(15)).toBe(true); // 壳 idle-exit 15 分钟节拍——此刻正是要续命的那一拍
    expect(waiting(44)).toBe(true);
    expect(waiting(46)).toBe(true);
    expect(waiting(50.9)).toBe(true);
    expect(waiting(51)).toBe(false);
    expect(waiting(120)).toBe(false);
  });
  it('关闭 / 会话太小不续命', () => {
    expect(waiting(30, settings({ enabled: false }))).toBe(false);
    expect(waiting(30, settings(), 199_999)).toBe(false);
    expect(waiting(30, settings(), 200_000)).toBe(true);
  });
});

describe('取值归一（idleCompactNum / idleCompactBool）', () => {
  it('非有限 / 负数 / 非数值 → undefined（回落下一层）；非布尔 → undefined', () => {
    expect(idleCompactNum(54)).toBe(54);
    expect(idleCompactNum(0)).toBe(0);
    expect(idleCompactNum(-1)).toBeUndefined();
    expect(idleCompactNum(Number.NaN)).toBeUndefined();
    expect(idleCompactNum('54')).toBeUndefined();
    expect(idleCompactBool(false)).toBe(false);
    expect(idleCompactBool(0)).toBeUndefined();
    expect(idleCompactBool('true')).toBeUndefined();
  });
});
