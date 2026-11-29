// ============================================================
// ac-inbound-row/tests/time.test.ts —— cr-1454 时序标注格式化
// ============================================================
import { describe, it, expect } from 'vitest';
import { formatAgo, formatSpan, formatStamp, formatStampMinute } from '../src/time.ts';

describe('cr-1454 时间戳格式', () => {
  it('绝对时刻：日期 + 星期 + 时分秒 + 时区偏移', () => {
    // 2026-11-29T08:40:23Z = 16:40:23 +08:00（周日）
    expect(formatStamp(Date.UTC(2026, 10, 29, 8, 40, 23), 'Asia/Shanghai'))
      .toBe('2026-11-29 周日 16:40:23 +08:00');
  });

  it('时区按参数生效（非进程本地 TZ）', () => {
    const ms = Date.UTC(2026, 10, 29, 8, 40, 23);
    expect(formatStamp(ms, 'UTC')).toBe('2026-11-29 周日 08:40:23 +00:00');
    expect(formatStamp(ms, 'America/New_York')).toBe('2026-11-29 周日 03:40:23 -05:00');
    expect(formatStamp(ms, 'Asia/Tokyo')).toBe('2026-11-29 周日 17:40:23 +09:00');
  });

  it('跨日边界：UTC 23:30 = 次日北京时间', () => {
    expect(formatStamp(Date.UTC(2026, 10, 29, 23, 30, 0), 'Asia/Shanghai'))
      .toBe('2026-11-30 周一 07:30:00 +08:00');
  });

  it('分钟精度（pending 表用）', () => {
    expect(formatStampMinute(Date.UTC(2026, 10, 29, 8, 40, 23), 'Asia/Shanghai'))
      .toBe('2026-11-29 周日 16:40 +08:00');
  });

  it('时长人读分档', () => {
    expect(formatSpan(400)).toBe('0.4 秒');
    expect(formatSpan(37_000)).toBe('37 秒');
    expect(formatSpan(200_000)).toBe('3 分 20 秒');
    expect(formatSpan(3 * 60_000)).toBe('3 分');
    expect(formatSpan(2 * 3600_000 + 5 * 60_000)).toBe('2 小时 5 分');
    expect(formatSpan(2 * 3600_000)).toBe('2 小时');
  });

  it('距今多久（含天级）', () => {
    expect(formatAgo(Date.now() - 3 * 60_000)).toBe('3 分前');
    expect(formatAgo(Date.now() - (2 * 86_400_000 + 4 * 3600_000))).toBe('2 天 4 小时前');
  });
});
