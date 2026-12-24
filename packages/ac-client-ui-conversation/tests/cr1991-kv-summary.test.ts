// ============================================================
// cr1991-kv-summary.test.ts —— KV 摘要与冷启动归因（cr-1991）
// 面板摘要条 / 走势弹窗清单的数据源纯函数：run 分界（宿主 run 序号 / 旧宿主
// 间隔回落）、冷启动只认每轮首请求、推测原因三分类（空闲过期 / 压缩后首请求 /
// 其他）。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  KV_COMPACTION_WINDOW_MS, KV_IDLE_GAP_MIN, fmtClockShort, kvRunStartsOf, kvSummaryOf, type KvTimelinePoint,
} from '../client/tokens.ts';

const MIN = 60_000;
const T0 = 1_700_000_000_000;
const pt = (dtMin: number, hit: number, miss: number, run?: number): KvTimelinePoint =>
  ({ ts: T0 + Math.round(dtMin * MIN), hit, miss, ...(run !== undefined ? { run } : {}) });

describe('kvRunStartsOf（run 分界）', () => {
  it('有 run 序号：序号变化处为一轮之首；无 run 序号（旧宿主）：间隔 ≥ 5 分视为新轮', () => {
    expect(kvRunStartsOf([pt(0, 1, 1, 0), pt(1, 1, 1, 0), pt(3, 1, 1, 1), pt(4, 1, 1, 1), pt(20, 1, 1, 2)])).toEqual([0, 2, 4]);
    // 旧宿主：第 3 点与上一 点隔 17 分 → 新轮；第 2 点隔 2 分不拆（同轮）
    expect(kvRunStartsOf([pt(0, 1, 1), pt(2, 1, 1), pt(19, 1, 1)])).toEqual([0, 2]);
    expect(kvRunStartsOf([])).toEqual([]);
  });
});

describe('kvSummaryOf（冷启动识别与归因）', () => {
  it('累计命中 / 未命中 / 总命中率；无计量点不计入分母', () => {
    const s = kvSummaryOf([pt(0, 0, 200_000, 0), pt(1, 200_000, 5_000, 0), pt(2, 0, 0, 0)]);
    expect(s.hit).toBe(200_000);
    expect(s.miss).toBe(205_000);
    expect(s.hitRate).toBeCloseTo(200_000 / 405_000);
    expect(s.steps).toBe(3);
    expect(kvSummaryOf([]).hitRate).toBeNull();
  });

  it('有 run 序号：只认每轮首请求——步 1+ 命中 <50% 不算冷启动；轮 1 首请求 <50% 算', () => {
    const s = kvSummaryOf([
      pt(0, 0, 100, 0),        // 会话首请求：0% 但不算（见下一用例）
      pt(1, 60, 50, 0),        // 轮 0 步 1：54.5% → 不是
      pt(2, 40, 60, 0),        // 轮 0 步 2：40% 但非首请求 → 不是（run 序号口径）
      pt(3, 0, 100, 1),        // 轮 1 首请求：0% → 冷启动
    ]);
    expect(s.runs).toBe(2);
    expect(s.runStarts).toEqual([0, 3]);
    expect(s.coldStarts.map((c) => c.i)).toEqual([3]);
    expect(s.coldStarts[0].run).toBe(1);
    expect(s.coldStarts[0].gapMin).toBe(1); // 距上一步（步 2 在第 2 分）
  });

  it('cr-1994：会话首请求不算冷启动——新会话第一个请求必然无缓存可命中（两种口径都跳）', () => {
    expect(kvSummaryOf([pt(0, 0, 100_000, 0), pt(1, 100_000, 2_000, 0)]).coldStarts).toEqual([]);
    expect(kvSummaryOf([pt(0, 0, 100_000), pt(1, 100_000, 2_000)]).coldStarts).toEqual([]); // 旧宿主口径
    expect(kvSummaryOf([pt(0, 0, 100_000, 0)]).coldStarts).toEqual([]);
  });

  it('无 run 序号（旧宿主）：逐点判 <50%，run 按回落分界计', () => {
    const s = kvSummaryOf([pt(0, 0, 100), pt(2, 40, 60), pt(30, 100, 1)]);
    expect(s.coldStarts.map((c) => c.i)).toEqual([1]); // 首请求不算（cr-1994）
    expect(s.coldStarts[0].run).toBe(0); // 回落分界只有 [0, 2]——30 分那点才是新轮
    expect(s.runs).toBe(2);
  });

  it('推测原因：间隔 ≥ 50 分 → 空闲过期；压缩收束 3 分内 → 压缩后首请求；其余 → 其他', () => {
    const compactions = [{ endTs: T0 + 100 * MIN + 30_000 }];
    const s = kvSummaryOf([
      pt(0, 0, 100, 0),         // 会话首请求：不算（cr-1994）
      pt(60, 0, 100, 1),        // 隔 60 分 → idle
      pt(61, 0, 50, 1),         // 同轮步 1：40% 非首请求 → 不算
      pt(101, 0, 50, 2),        // 压缩后 30 秒 → compaction
    ], compactions);
    expect(s.coldStarts.map((c) => c.cause)).toEqual(['idle', 'compaction']);
    expect(s.coldStarts[0].gapMin).toBe(60);
    expect(s.coldStarts[0].causeText).toContain('空闲 60 分');
    expect(s.coldStarts[1].causeText).toContain('压缩后首请求');
    // 压缩窗口边界（间隔 < 50 分排除 idle 分支）：压缩后恰 3 分算、3.5 分不算
    const c36 = [{ endTs: T0 + 36 * MIN }];
    expect(kvSummaryOf([pt(0, 0, 1, 0), pt(39, 0, 1, 1)], c36).coldStarts[0].cause).toBe('compaction');
    expect(kvSummaryOf([pt(0, 0, 1, 0), pt(39.5, 0, 1, 1)], c36).coldStarts[0].cause).toBe('other');
    expect(KV_IDLE_GAP_MIN).toBe(50);
    expect(KV_COMPACTION_WINDOW_MS).toBe(3 * 60_000);
  });

  it('冷启动 ≥50% 命中不算；50% 恰好不算（半开：< 阈值才冷）', () => {
    const s = kvSummaryOf([pt(0, 50, 50, 0), pt(1, 0, 100, 1)]);
    expect(s.coldStarts.map((c) => c.i)).toEqual([1]);
  });
});

describe('fmtClockShort', () => {
  it('MM-DD HH:mm 补零；无效 / 0 → 空串', () => {
    expect(fmtClockShort(new Date(2026, 0, 5, 7, 8).getTime())).toBe('01-05 07:08');
    expect(fmtClockShort(0)).toBe('');
    expect(fmtClockShort(Number.NaN)).toBe('');
  });
});
