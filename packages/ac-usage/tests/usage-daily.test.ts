// ============================================================
// ac-usage/tests/usage-daily.test.ts —— DeepSeek 日消耗：
// byDayModelHour 聚合 + 定价/峰谷纯函数 + UsageService.deepSeekDaily
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import * as usageRow from '../src/index.ts';
import {
  estimateRunCostCny, isDeepSeekBilledModel, isPeakCnyTime, shiftDateKey, shanghaiDateKey,
  summarizeDeepSeekDay, DEEPSEEK_PRICES,
} from '../src/pricing.ts';

const tmps: string[] = [];
afterEach(() => { for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('DeepSeek 定价纯函数', () => {
  it('计费模型精确小写；订阅渠道 DeepSeek-Flash 不计费', () => {
    expect(isDeepSeekBilledModel('deepseek-flash')).toBe(true);
    expect(isDeepSeekBilledModel('deepseek-v4-pro')).toBe(true);
    expect(isDeepSeekBilledModel('DeepSeek-Flash')).toBe(false);
    expect(isDeepSeekBilledModel('glm-5.4')).toBe(false);
  });

  it('峰谷判定（Asia/Shanghai 工作日 09–12 / 14–18；周末/节假日空闲）', () => {
    // 2026-12-30 周三
    expect(isPeakCnyTime(Date.parse('2026-12-30T02:00:00Z'))).toBe(true); // 10:00 +08
    expect(isPeakCnyTime(Date.parse('2026-12-30T05:00:00Z'))).toBe(false); // 13:00 +08
    expect(isPeakCnyTime(Date.parse('2026-12-30T06:00:00Z'))).toBe(true); // 14:00 +08
    expect(isPeakCnyTime(Date.parse('2026-12-30T10:00:00Z'))).toBe(false); // 18:00 +08
    // 2026-12-26 周六
    expect(isPeakCnyTime(Date.parse('2026-12-26T02:00:00Z'))).toBe(false);
    // 节假日集合
    expect(isPeakCnyTime(Date.parse('2026-12-30T02:00:00Z'), new Set(['2026-12-30']))).toBe(false);
    expect(shanghaiDateKey(Date.parse('2026-12-29T16:30:00Z'))).toBe('2026-12-30'); // +08 跨日
  });

  it('单 run 费用：高峰 = 空闲 2 倍；非计费模型 null', () => {
    const base = { model: 'deepseek-flash', cacheHit: 1_000_000, cacheMiss: 1_000_000, completion: 1_000_000 };
    expect(estimateRunCostCny({ ...base, timestamp: '2026-12-30T02:00:00Z' })).toEqual({ costCny: 10.04, peak: true });
    expect(estimateRunCostCny({ ...base, timestamp: '2026-12-30T05:00:00Z' })).toEqual({ costCny: 5.02, peak: false });
    expect(estimateRunCostCny({ ...base, model: 'DeepSeek-Flash', timestamp: '2026-12-30T02:00:00Z' })).toBeNull();
    expect(DEEPSEEK_PRICES['deepseek-flash']!.peak.cacheMiss).toBe(2);
  });

  it('summarizeDeepSeekDay：按日×模型×小时聚合，排除订阅/其它模型，命中率与峰谷费用', () => {
    const rows = [
      { date: '2026-12-30', hour: 10, model: 'deepseek-flash', runs: 2, steps: 10, prompt: 3_000_000, completion: 1_000_000, cacheHit: 2_000_000, cacheMiss: 1_000_000 },
      { date: '2026-12-30', hour: 13, model: 'deepseek-flash', runs: 1, steps: 5, prompt: 2_000_000, completion: 500_000, cacheHit: 1_500_000, cacheMiss: 500_000 },
      { date: '2026-12-30', hour: 10, model: 'DeepSeek-Flash', runs: 9, steps: 9, prompt: 9_000_000, completion: 9_000_000, cacheHit: 0, cacheMiss: 9_000_000 },
      { date: '2026-12-30', hour: 10, model: 'glm-5.4', runs: 9, steps: 9, prompt: 9_000_000, completion: 9_000_000, cacheHit: 0, cacheMiss: 0 },
      { date: '2026-12-29', hour: 10, model: 'deepseek-flash', runs: 99, steps: 99, prompt: 9, completion: 9, cacheHit: 0, cacheMiss: 9 },
    ];
    const s = summarizeDeepSeekDay(rows, '2026-12-30');
    expect(s).toMatchObject({
      date: '2026-12-30', runs: 3, steps: 15, inputTokens: 5_000_000, outputTokens: 1_500_000,
      cacheHitTokens: 3_500_000, cacheMissTokens: 1_500_000, peakRuns: 2, offPeakRuns: 1,
    });
    expect(s.cacheHitRate).toBe(0.7);
    // 高峰：hit2M*0.04 + miss1M*2 + out1M*8 = 10.08；空闲：1.5M*0.02+0.5M*1+0.5M*4=2.53
    expect(s.costPeakCny).toBe(10.08);
    expect(s.costOffPeakCny).toBe(2.53);
    expect(s.costCny).toBe(12.61);
    expect(shiftDateKey('2026-12-30', -1)).toBe('2026-12-29');
    expect(shiftDateKey('2026-01-01', -1)).toBe('2025-12-31');
  });
});

describe('UsageService：byDayModelHour + deepSeekDaily', () => {
  it('reportMeter 入桶（日×模型×小时）→ deepSeekDaily 返回今日/昨日；Date 校验 fail-loud', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-usage-daily-'));
    tmps.push(root);
    const ctx = new Context();
    const fiber = ctx.plugin(usageRow as any, { root });
    await fiber;
    const svc = ctx.get('usage') as usageRow.UsageService;
    const meter = (over: Partial<Parameters<usageRow.UsageService['reportMeter']>[0]>) => ({
      agent: '__creator__', model: 'deepseek-flash', finish: 'completed',
      usage: { prompt: 100, completion: 10, promptAccumulated: 3_000_000, steps: 4, cacheHit: 2_000_000, cacheMiss: 1_000_000, totalAccumulated: 3_000_010 } as never,
      ...over,
    });
    svc.reportMeter(meter({ timestamp: '2026-12-30T02:00:00.000Z', runId: 'r1' })); // 10:00 +08 高峰
    svc.reportMeter(meter({ timestamp: '2026-12-30T05:00:00.000Z', runId: 'r2' })); // 13:00 +08 空闲
    svc.reportMeter(meter({ timestamp: '2026-12-30T02:00:00.000Z', runId: 'r3', model: 'DeepSeek-Flash' })); // 订阅渠道排除
    svc.reportMeter(meter({ timestamp: '2026-12-29T02:00:00.000Z', runId: 'r4' })); // 昨日
    const rows = svc.byDayModelHour();
    expect(rows.map((r) => [r.date, r.hour, r.model, r.runs])).toEqual([
      ['2026-12-29', 10, 'deepseek-flash', 1],
      ['2026-12-30', 10, 'deepseek-flash', 1],
      ['2026-12-30', 10, 'DeepSeek-Flash', 1],
      ['2026-12-30', 13, 'deepseek-flash', 1],
    ]);
    const res = svc.deepSeekDaily('2026-12-30');
    expect(res.timezone).toBe('Asia/Shanghai');
    expect(res.today).toMatchObject({ date: '2026-12-30', runs: 2, steps: 8, inputTokens: 6_000_000, outputTokens: 20, peakRuns: 1, offPeakRuns: 1 });
    expect(res.yesterday).toMatchObject({ date: '2026-12-29', runs: 1, peakRuns: 1 });
    expect(() => svc.deepSeekDaily('2026/12/30')).toThrow(/YYYY-MM-DD/);
    await fiber.dispose();
  });
});
