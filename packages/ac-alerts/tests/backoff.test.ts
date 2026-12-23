// ============================================================
// ac-alerts/tests/backoff.test.ts —— 去重 / 冷却阶梯 / 账折叠纯域（cr-1984）
// ============================================================
import { describe, it, expect } from 'vitest';
import { AlertLedger, alertKeyOf, cooldownFor, readAlertsFile } from '../src/backoff.ts';
import { alertsFile, type AlertRecord, type AlertSignal } from '../src/contract.ts';
import { resolveAlertsConfig, DEFAULT_ROUTES, DEFAULT_COOLDOWNS_MS } from '../src/config.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';

const LADDER = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const T0 = 1_700_000_000_000;
const sig = (kind: AlertSignal['kind'], subject: string): AlertSignal => ({ kind, subject, agentId: 'a' });
const judge = () => 'judge' as const;

describe('AlertLedger ingest', () => {
  it('首见 raised（count 1 / level 0 / 处置）；冷却内复现 = repeat 只累计不处置', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    const first = led.ingest(sig('quota', 'glm'), T0, judge);
    expect(first.dispatch).toBe(true);
    expect(first.record).toMatchObject({ event: 'raised', alertId: 'al-1', count: 1, level: 0, route: 'judge', seq: 1, firstAt: T0, lastAt: T0, dispatchedAt: T0 });
    const rep = led.ingest(sig('quota', 'glm'), T0 + 60_000, judge);
    expect(rep.dispatch).toBe(false);
    expect(rep.record).toMatchObject({ event: 'repeat', alertId: 'al-1', count: 2, lastAt: T0 + 60_000, seq: 2 });
    expect(led.ingest(sig('quota', 'glm'), T0 + 2 * 60_000, judge).record.count).toBe(3);
    expect(led.openAll()).toHaveLength(1);
  });
  it('冷却过期后复现 = escalated 进位（末位封顶）；冷却窗从上次处置起算而非 lastAt', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(sig('run-error', 'a'), T0, judge);
    // 持续失败流：每次都在冷却内 → repeat 不前移 dispatchedAt → 窗口不滑动
    led.ingest(sig('run-error', 'a'), T0 + 4 * 60_000, judge);
    const esc = led.ingest(sig('run-error', 'a'), T0 + 5 * 60_000 + 1, judge);
    expect(esc.dispatch).toBe(true);
    expect(esc.record).toMatchObject({ event: 'escalated', level: 1, count: 3, dispatchedAt: T0 + 5 * 60_000 + 1 });
    // 第二档 15m：14m 内 repeat；过期进位 level 2
    led.ingest(sig('run-error', 'a'), T0 + 5 * 60_000 + 1 + 14 * 60_000, judge);
    expect(led.ingest(sig('run-error', 'a'), T0 + 5 * 60_000 + 1 + 15 * 60_000 + 1, judge).record).toMatchObject({ event: 'escalated', level: 2 });
    // 连续进位到末位封顶
    let t = T0;
    for (let i = 0; i < 6; i++) { t += 7 * 60 * 60_000; led.ingest(sig('run-error', 'a'), t, judge); }
    expect(led.openAll()[0]!.level).toBe(LADDER.length - 1);
  });
  it('路由由 routeOf 按开卷状态裁断：repeat 继承、降级后 escalated 变 notify-only', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(sig('shell-crash', 'a'), T0, () => 'judge');
    led.markDegraded('al-1', T0 + 1);
    expect(led.openAll()[0]).toMatchObject({ event: 'degraded', judgeDegraded: true, route: 'notify-only' });
    const esc = led.ingest(sig('shell-crash', 'a'), T0 + 5 * 60_000 + 1, (open) => (open!.judgeDegraded === true ? 'notify-only' : 'judge'));
    expect(esc.record.route).toBe('notify-only');
    expect(esc.dispatch).toBe(true); // 仍处置（通知面），只是不起判定
  });
  it('(kind, subject) 异键异卷；同主体不同类不并卷', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(sig('quota', 'glm'), T0, judge);
    led.ingest(sig('auth', 'glm'), T0, judge);
    led.ingest(sig('quota', 'other'), T0, judge);
    expect(led.openAll().map((r) => r.alertId)).toEqual(['al-1', 'al-2', 'al-3']);
    expect(alertKeyOf('quota', 'glm')).toBe('quota|glm');
  });
});

describe('AlertLedger 闭卷 / 折叠', () => {
  it('resolve 闭卷后同键再开卷新 id、count 归 1；resolveWhere 批量复位', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(sig('quota', 'glm'), T0, judge);
    led.ingest(sig('auth', 'glm'), T0, judge);
    led.ingest(sig('run-error', 'a'), T0, judge);
    const closed = led.resolveWhere((r) => r.kind !== 'run-error', T0 + 1000, 'healthy');
    expect(closed.map((r) => r.alertId).sort()).toEqual(['al-1', 'al-2']);
    expect(closed[0]).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(led.openAll().map((r) => r.kind)).toEqual(['run-error']);
    expect(led.resolve('al-1', T0 + 2000, 'judge')).toBeNull(); // 已闭卷
    const again = led.ingest(sig('quota', 'glm'), T0 + 3000, judge);
    expect(again.record).toMatchObject({ event: 'raised', alertId: 'al-4', count: 1, level: 0 });
  });
  it('折叠重建：按行序回放，resolved 闭卷、末行胜出（seq 续接 / degraded 跨代保留）', () => {
    let n = 0;
    const a = new AlertLedger(LADDER, () => 'al-' + String(++n));
    const r1 = a.ingest(sig('quota', 'glm'), T0, judge).record;
    const r2 = a.ingest(sig('quota', 'glm'), T0 + 1, judge).record;
    const r3 = a.markDegraded('al-1', T0 + 2)!;
    const r4 = a.ingest(sig('run-error', 'a'), T0 + 3, judge).record;
    const r5 = a.resolve('al-2', T0 + 4, 'healthy')!;
    const rows: AlertRecord[] = [r1, r2, r3, r4, r5];
    // 第一卷（al-1 degraded）仍开卷；第二卷（al-2）已闭卷 → 重建后只剩 al-1
    const b = new AlertLedger(LADDER, () => 'al-' + String(++n));
    expect(b.load(rows)).toBe(1);
    expect(b.openAll()[0]).toMatchObject({ alertId: 'al-1', judgeDegraded: true, count: 2 });
    const next = b.ingest(sig('quota', 'glm'), T0 + 7 * 60 * 60_000, (o) => (o!.judgeDegraded === true ? 'notify-only' : 'judge'));
    expect(next.record).toMatchObject({ alertId: 'al-1', level: 1, route: 'notify-only', seq: 6 }); // seq 续接尾行
  });
  it('readAlertsFile：缺席 = []；坏行跳过好行可读', () => {
    const ROOT = path.join('sandbox', 'test-alerts-backoff-' + process.pid);
    fs.rmSync(ROOT, { recursive: true, force: true });
    expect(readAlertsFile(alertsFile(ROOT))).toEqual([]);
    const file = alertsFile(ROOT);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ['not json', JSON.stringify({ seq: 1, ts: T0, event: 'raised', alertId: 'x', kind: 'quota', subject: 'p', count: 1, firstAt: T0, lastAt: T0, level: 0, route: 'judge' }), ''].join('\n'), 'utf-8');
    expect(readAlertsFile(file).map((r) => r.alertId)).toEqual(['x']);
    fs.rmSync(ROOT, { recursive: true, force: true });
  });
});

describe('cooldownFor / resolveAlertsConfig', () => {
  it('阶梯取值末位封顶；空阶梯 = 0', () => {
    expect(cooldownFor(LADDER, 0)).toBe(5 * 60_000);
    expect(cooldownFor(LADDER, 3)).toBe(6 * 60 * 60_000);
    expect(cooldownFor(LADDER, 9)).toBe(6 * 60 * 60_000);
    expect(cooldownFor([], 2)).toBe(0);
  });
  it('缺省：开 / 无判定者 / 额度类 notify-only 其余 judge / 阶梯 5m-15m-1h-6h / 每小时 6 / 双通知面', () => {
    const c = resolveAlertsConfig(undefined, undefined);
    expect(c).toEqual({ enabled: true, routes: DEFAULT_ROUTES, cooldowns: DEFAULT_COOLDOWNS_MS, maxPerHour: 6, notifyVia: ['system-events', 'frame'] });
    expect(c.routes).toEqual({ quota: 'notify-only', auth: 'notify-only', 'rate-limit': 'notify-only', 'run-error': 'judge', 'shell-crash': 'judge' });
    expect(resolveAlertsConfig({}, 'inbound-judge').judgeAgentId).toBe('inbound-judge');
  });
  it('显式配置：judgeAgentId 覆盖入向判定者、路由逐类覆盖、非法值回落缺省', () => {
    const c = resolveAlertsConfig({
      enabled: false, judgeAgentId: 'ops', routes: { quota: 'judge', 'run-error': 'notify-only', auth: 'bogus' },
      cooldowns: [1000, 2000], maxPerHour: 2, notifyVia: ['system-events', 'nope'],
    }, 'inbound-judge');
    expect(c.enabled).toBe(false);
    expect(c.judgeAgentId).toBe('ops');
    expect(c.routes).toEqual({ ...DEFAULT_ROUTES, quota: 'judge', 'run-error': 'notify-only' });
    expect(c.cooldowns).toEqual([1000, 2000]);
    expect(c.maxPerHour).toBe(2);
    expect(c.notifyVia).toEqual(['system-events']);
    expect(resolveAlertsConfig({ cooldowns: [0, -1], maxPerHour: 0, judgeAgentId: '' }, undefined)).toMatchObject({ cooldowns: DEFAULT_COOLDOWNS_MS, maxPerHour: 6 });
    expect(resolveAlertsConfig({ cooldowns: [0, -1] }, undefined).judgeAgentId).toBeUndefined();
  });
});
