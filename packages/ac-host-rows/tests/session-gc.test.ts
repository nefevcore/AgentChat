// ============================================================
// session-gc.test.ts —— 会话 GC 纯判定面行为锁（cr-2232）
//   · 设置读面：缺席 / 非法形状 / 非法值回落缺省（enabled 缺省关）
//   · 超龄判定：闭边界（恰等于保留期 = 不删）、未知活动时刻 = 保留
// ============================================================
import { describe, it, expect } from 'vitest';
import { SESSION_GC_DEFAULTS, sessionGcDue, sessionGcSettingsOf } from '../src/session-gc.ts';

const DAY = 86_400_000;

describe('设置读面（settings.sessionGc）', () => {
  it('缺席 / 非法形状 → 缺省（关闭 + 90 天）；缺省关闭是产品决定', () => {
    for (const layer of [undefined, null, 'on', 42, [], {}]) {
      expect(sessionGcSettingsOf(layer)).toEqual({ enabled: false, maxIdleDays: SESSION_GC_DEFAULTS.maxIdleDays });
    }
    expect(SESSION_GC_DEFAULTS.enabled).toBe(false);
  });

  it('显式打开 + 保留天数；非法值回落（enabled 非布尔 = 关；天数非有限正数 = 缺省；小数向下取整）', () => {
    expect(sessionGcSettingsOf({ enabled: true, maxIdleDays: 7 })).toEqual({ enabled: true, maxIdleDays: 7 });
    expect(sessionGcSettingsOf({ enabled: 'true', maxIdleDays: 7 })).toEqual({ enabled: false, maxIdleDays: 7 });
    expect(sessionGcSettingsOf({ enabled: true })).toEqual({ enabled: true, maxIdleDays: 90 });
    for (const bad of [0, -3, '30', NaN, Infinity]) {
      expect(sessionGcSettingsOf({ enabled: true, maxIdleDays: bad }).maxIdleDays).toBe(90);
    }
    expect(sessionGcSettingsOf({ enabled: true, maxIdleDays: 2.9 }).maxIdleDays).toBe(2);
  });
});

describe('超龄判定', () => {
  const s = { enabled: true, maxIdleDays: 30 };
  it('最近活动早于 now − 保留期 = 超龄；恰等于（闭边界）/ 未来时刻 = 不删；未知时刻 = 保留', () => {
    const now = 1_800_000_000_000;
    expect(sessionGcDue(now - 30 * DAY - 1, now, s)).toBe(true);
    expect(sessionGcDue(now - 30 * DAY, now, s)).toBe(false);
    expect(sessionGcDue(now - 29 * DAY, now, s)).toBe(false);
    expect(sessionGcDue(now + 1000, now, s)).toBe(false); // 时钟回拨 / 未来时刻
    expect(sessionGcDue(undefined, now, s)).toBe(false);
    expect(sessionGcDue(NaN, now, s)).toBe(false);
  });
});
