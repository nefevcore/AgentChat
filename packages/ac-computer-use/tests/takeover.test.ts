// ============================================================
// ac-computer-use：用户接管仲裁（takeover.ts）行为锁
//   · 判定矩阵：角落 / 位移 / 输入滴答 / 前台变化 / 滴答不可用退化 / 键入守卫忽略前台
//   · 让路升级计数窗口；waitForIdle 空闲门控与上限；模型可读文案
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  TakeoverArbiter, waitForIdle, pauseMessage,
  IDLE_RESUME_MS, WAIT_CAP_MS, ESCALATE_WINDOW_MS, type Sense,
} from '../src/takeover.ts';

const SCREEN = { width: 2000, height: 1000 };
const S = (x: number, y: number, tick?: number, fg?: number): Sense => ({ tick, mouse: { x, y }, fg });

describe('TakeoverArbiter.detect：判定矩阵', () => {
  it('角落急停优先于一切（有基线前也判）；边距 3px 内', () => {
    const a = new TakeoverArbiter();
    expect(a.detect(S(0, 0), SCREEN)?.reason).toBe('corner');
    expect(a.detect(S(1999, 999), SCREEN)?.reason).toBe('corner');
    expect(a.detect(S(1995, 999), SCREEN)).toBeUndefined();
    expect(a.detect(S(4, 4), SCREEN)).toBeUndefined();
  });
  it('基线前不判 tick / 前台；位移 >60px → displaced（带基线光标）', () => {
    const a = new TakeoverArbiter();
    expect(a.detect(S(500, 500, 999, 7), SCREEN)).toBeUndefined();
    a.observe(S(100, 100, 1000, 7));
    expect(a.detect(S(160, 100, 1000, 7), SCREEN)).toBeUndefined();
    const v = a.detect(S(300, 100, 1000, 7), SCREEN)!;
    expect(v).toEqual({ reason: 'displaced', from: { x: 100, y: 100 } });
  });
  it('tick 推进 → input（任意位移，含 0px 的按键 / 点击）；tick 未推进不动光标 → 放行', () => {
    const a = new TakeoverArbiter();
    a.observe(S(100, 100, 1000, 7));
    expect(a.detect(S(100, 100, 1000, 7), SCREEN)).toBeUndefined();
    expect(a.detect(S(100, 100, 1001, 7), SCREEN)).toEqual({ reason: 'input' });
    expect(a.detect(S(130, 120, 1005, 7), SCREEN)).toEqual({ reason: 'input' });
    a.observe(S(130, 120, 1005, 7));
    expect(a.detect(S(130, 120, 1005, 7), SCREEN)).toBeUndefined();
  });
  it('前台 hwnd 变化 → fg_changed（带旧 hwnd）；ignoreFg（键入守卫）只看用户信号', () => {
    const a = new TakeoverArbiter();
    a.observe(S(100, 100, 1000, 7));
    expect(a.detect(S(100, 100, 1000, 9), SCREEN)).toEqual({ reason: 'fg_changed', fgAt: 7 });
    expect(a.detect(S(100, 100, 1000, 9), SCREEN, { ignoreFg: true })).toBeUndefined();
    expect(a.detect(S(100, 100, 1001, 9), SCREEN, { ignoreFg: true })).toEqual({ reason: 'input' });
  });
  it('tick 不可用（非 win32 / koffi 缺失）→ 退化为纯位移 + 前台', () => {
    const a = new TakeoverArbiter();
    a.observe(S(100, 100, undefined, 7));
    expect(a.detect(S(140, 140, undefined, 7), SCREEN)).toBeUndefined();
    expect(a.detect(S(300, 100, undefined, 7), SCREEN)?.reason).toBe('displaced');
    expect(a.detect(S(100, 100, undefined, 8), SCREEN)?.reason).toBe('fg_changed');
    a.observe(S(100, 100, undefined, undefined));
    expect(a.detect(S(100, 100, undefined, 99), SCREEN)).toBeUndefined();
  });
});

describe('让路升级计数与空闲等待', () => {
  it('recordPause 返回窗口内次数；过期让路不计', () => {
    const a = new TakeoverArbiter();
    expect(a.recordPause(0)).toBe(1);
    expect(a.recordPause(1)).toBe(2);
    expect(a.recordPause(ESCALATE_WINDOW_MS)).toBe(3);
    expect(a.pausedCount(ESCALATE_WINDOW_MS + 2)).toBe(1);
  });
  it('waitForIdle：tick 稳定 idleMs → idle；持续变动到 cap → idle:false；tick 不可用直接 idle', async () => {
    let now = 0;
    const ticks = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10];
    const sleep = async (ms: number) => { now += ms; };
    const read = () => ticks[Math.min(ticks.length - 1, Math.floor(now / 100))];
    const r = await waitForIdle(read, { sleep, now: () => now, idleMs: 500, capMs: 5000 });
    expect(r).toEqual({ idle: true, waitedMs: 500 });
    now = 0;
    const busy = await waitForIdle(() => now, { sleep, now: () => now, idleMs: 500, capMs: 1500 });
    expect(busy).toEqual({ idle: false, waitedMs: 1500 });
    expect(await waitForIdle(() => undefined, { sleep, now: () => now })).toEqual({ idle: true, waitedMs: 0 });
  });
  it('缺省参数：idle 2s / cap 10s；文案含关键指引（ask_questions / 新截图 / 持有者）', async () => {
    let now = 0;
    const sleep = async (ms: number) => { now += ms; };
    const r = await waitForIdle(() => 1, { sleep, now: () => now });
    expect(r.waitedMs).toBeGreaterThanOrEqual(IDLE_RESUME_MS);
    now = 0;
    const b = await waitForIdle(() => now, { sleep, now: () => now });
    expect(b.idle).toBe(false);
    expect(b.waitedMs).toBeGreaterThanOrEqual(WAIT_CAP_MS);
    expect(pauseMessage('input', S(1, 1), { waitedMs: 2000 })).toMatch(/键鼠输入.*新截图/);
    expect(pauseMessage('escalated', S(1, 1), { count: 3 })).toContain('ask_questions');
    expect(pauseMessage('locked', S(1, 1), { holder: 'other/u~x', pid: 4242, ageMs: 5, leaseMs: 60000 })).toContain('other/u~x');
    expect(pauseMessage('corner', S(0, 0))).toMatch(/急停/);
  });
});
