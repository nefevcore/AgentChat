// ============================================================
// ac-inbound-row/tests/notify-hold.test.ts —— notify 攒批队列（日程降噪，cr-2144）
// 纯模块：注入时钟 / 攒批源 / 投递桩——不装行。覆盖：入队与回执、窗末 timer
// 合并投出、schedule/changed 即时 flush、上限丢旧审计、投出失败保队列重试、
// 多收件人独立、源缺席恒直发。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NotifyHold, NOTIFY_HOLD_MAX, renderHeldDigest, type NotifyHoldSource } from '../src/notify-hold.ts';

afterEach(() => { vi.useRealTimers(); });

function setup(src: NotifyHoldSource | undefined) {
  vi.useFakeTimers();
  let now = Date.parse('2026-12-29T09:00:00+08:00');
  const delivered: Array<{ channel: string; openid: string; digest: string }> = [];
  const audits: Array<{ channel: string; openid: string; text: string; count: number }> = [];
  let deliverOk = true;
  const hold = new NotifyHold({
    now: () => now,
    source: () => src,
    audit: (d) => { audits.push(d); },
    deliver: async (c, o, d) => { if (deliverOk) delivered.push({ channel: c, openid: o, digest: d }); return deliverOk; },
    stamp: (ms) => new Date(ms).toISOString().slice(11, 16),
  });
  return { hold, delivered, audits, advance: (ms: number) => { now += ms; vi.advanceTimersByTime(ms); }, failNext: () => { deliverOk = false; }, fix: () => { deliverOk = true; } };
}

/** 不可达窗 [−∞, untilMs]（与真实 source 同语义：at 落在窗内才回窗） */
const unreachable = (untilMs: number): NotifyHoldSource => ({
  isReachableAt: (at) => at > untilMs,
  unreachableWindowAt: (at) => (at <= untilMs ? { untilMs } : undefined),
});

describe('NotifyHold', () => {
  it('源缺席 = 不攒（hold 返回 undefined，调用方直发）', () => {
    const h = setup(undefined);
    expect(h.hold.hold({ text: 'a', channel: 'qq', openid: 'u1' })).toBeUndefined();
    expect(h.hold.snapshot()).toEqual([]);
  });

  it('不可达窗内入队（回执恢复点 + 条数），窗末 timer 合并一条摘要；多收件人独立', async () => {
    const T0 = Date.parse('2026-12-29T09:00:00+08:00');
    const h = setup(unreachable(T0 + 3_600_000));
    const r1 = h.hold.hold({ text: '通知 1', channel: 'qq', openid: 'u1' });
    expect(r1).toEqual({ untilMs: T0 + 3_600_000, queued: 1 });
    h.hold.hold({ text: '通知 2', channel: 'qq', openid: 'u1' });
    h.hold.hold({ text: '别的收件人', channel: 'qq', openid: 'u2' });
    expect(h.delivered).toEqual([]);
    expect(h.hold.snapshot().map((s) => [s.openid, s.count, s.until])).toEqual([['u1', 2, T0 + 3_600_000], ['u2', 1, T0 + 3_600_000]]);
    h.advance(3_600_001);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered.map((d) => [d.openid, d.digest])).toEqual([
      ['u1', '【日程静默期攒批 2 条】01:00 ~ 01:00\n1. 通知 1\n2. 通知 2'],
      ['u2', '【日程静默期攒批 1 条】01:00 ~ 01:00\n1. 别的收件人'],
    ]);
    expect(h.hold.snapshot()).toEqual([]);
  });

  it('schedule/changed：撤销 → 可达即投；窗延长 → 仍不可达则按新窗重挂 timer', async () => {
    const T0 = Date.parse('2026-12-29T09:00:00+08:00');
    let until = T0 + 3_600_000;
    let reachable = false;
    const h = setup({ isReachableAt: () => reachable, unreachableWindowAt: () => (reachable ? undefined : { untilMs: until }) });
    h.hold.hold({ text: 'x', channel: 'qq', openid: 'u1' });
    until = T0 + 7_200_000; // 窗延长
    h.hold.onScheduleChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered).toEqual([]);
    h.advance(3_600_001); // 旧恢复点已过——未重挂就会在这里空投
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered).toEqual([]);
    reachable = true; // 用户撤销行程
    h.hold.onScheduleChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.digest).toContain('攒批 1 条】01:00 ~ 01:00');
  });

  it('上限：第 21 条丢最旧 + 审计帧（带被丢文本），摘要只含后 20 条', async () => {
    const T0 = Date.parse('2026-12-29T09:00:00+08:00');
    const h = setup(unreachable(T0 + 3_600_000));
    for (let i = 1; i <= NOTIFY_HOLD_MAX + 1; i++) h.hold.hold({ text: '第' + i + '条', channel: 'qq', openid: 'u1' });
    expect(h.audits).toEqual([{ channel: 'qq', openid: 'u1', text: '第1条', count: NOTIFY_HOLD_MAX }]);
    h.hold.onScheduleChanged();
    expect(h.delivered).toEqual([]); // 仍不可达
  });

  it('直发前 flushKey：窗结束后 timer 未到也先投旧摘要', async () => {
    const T0 = Date.parse('2026-12-29T09:00:00+08:00');
    let reachable = false;
    const h = setup({ isReachableAt: () => reachable, unreachableWindowAt: () => (reachable ? undefined : { untilMs: T0 + 3_600_000 }) });
    h.hold.hold({ text: '旧的', channel: 'qq', openid: 'u1' });
    reachable = true;
    expect(h.hold.hold({ text: '新的', channel: 'qq', openid: 'u1' })).toBeUndefined(); // 调用方直发
    await h.hold.flushKey('qq', 'u1');
    expect(h.delivered).toHaveLength(1);
    expect(h.hold.snapshot()).toEqual([]);
  });

  it('投出失败：保留队列，RETRY_MS 后重试成功', async () => {
    const T0 = Date.parse('2026-12-29T09:00:00+08:00');
    let reachable = false;
    const h = setup({ isReachableAt: () => reachable, unreachableWindowAt: () => (reachable ? undefined : { untilMs: T0 + 3_600_000 }) });
    h.hold.hold({ text: 'x', channel: 'qq', openid: 'u1' });
    reachable = true;
    h.failNext();
    h.hold.onScheduleChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered).toEqual([]);
    expect(h.hold.snapshot().map((s) => s.count)).toEqual([1]);
    h.fix();
    h.advance(60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.delivered).toHaveLength(1);
  });
});

describe('renderHeldDigest', () => {
  it('超长条目截断加省略号', () => {
    const q = { items: [{ text: 'x'.repeat(500), at: 2 }], since: 1 };
    const d = renderHeldDigest(q, () => 'T');
    expect(d).toBe('【日程静默期攒批 1 条】T ~ T\n1. ' + 'x'.repeat(200) + '…');
  });
});
