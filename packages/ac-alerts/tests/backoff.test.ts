// ============================================================
// ac-alerts/tests/backoff.test.ts —— 去重 / 聚合 / 阈值 / 安静窗 / reopen / 账折叠纯域
// ============================================================
import { describe, it, expect } from 'vitest';
import { AlertLedger, alertKeyOf, signalKeyOf, cooldownFor, readAlertsFile } from '../src/backoff.ts';
import { alertsFile, type AlertRecord, type AlertSignal } from '../src/contract.ts';
import { resolveAlertsConfig, DEFAULT_COOLDOWNS_MS, DEFAULT_RULES, DEFAULT_PROVIDER_OVERRIDES } from '../src/config.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';

const LADDER = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const T0 = 1_700_000_000_000;
const cfg = resolveAlertsConfig(undefined);
const upstream = (sig: string, provider = 'deepseek', extra: Partial<AlertSignal> = {}): AlertSignal =>
  ({ kind: 'run-error', subject: provider, origin: 'upstream', sig, provider, agentId: 'a', ...extra });
const quota = (provider = 'glm'): AlertSignal => ({ kind: 'quota', subject: provider, origin: 'account', sig: 'QUOTA', provider, agentId: 'a' });
const opts = { cfg };

describe('AlertLedger ingest · upstream 聚合 / 阈值', () => {
  it('同 provider+签名跨 agent/会话合并一卷：count 累加、occurrences 保留时间线、convs 去重；默认 silent 不处置', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    const a = led.ingest(upstream('ETIMEDOUT', 'deepseek', { agentId: 'a1', conv: 'c1', detail: 'x' }), T0, opts);
    expect(a.dispatch).toBe(false);
    expect(a.record).toMatchObject({ event: 'raised', alertId: 'al-1', kind: 'run-error', origin: 'upstream', sig: 'ETIMEDOUT', subject: 'deepseek', severity: 'info', route: 'silent', count: 1, level: 0 });
    const b = led.ingest(upstream('ETIMEDOUT', 'deepseek', { agentId: 'a2', conv: 'c2', detail: 'y' }), T0 + 60_000, opts);
    expect(b.dispatch).toBe(false);
    expect(b.record).toMatchObject({ event: 'repeat', alertId: 'al-1', count: 2, severity: 'info', route: 'silent' });
    expect(b.record.occurrences).toHaveLength(2);
    expect(b.record.occurrences![0]).toMatchObject({ ts: T0, agentId: 'a1', conv: 'c1' });
    expect(b.record.occurrences![1]).toMatchObject({ ts: T0 + 60_000, agentId: 'a2', conv: 'c2', detail: 'y' });
    expect(b.record.convs).toEqual(['c1', 'c2']);
    // 异签名 / 异 provider 异卷
    led.ingest(upstream('ECONNRESET', 'deepseek'), T0, opts);
    led.ingest(upstream('ETIMEDOUT', 'other'), T0, opts);
    expect(led.openAll()).toHaveLength(3);
    expect(alertKeyOf('quota', 'glm')).toBe('quota|glm');
    expect(signalKeyOf(upstream('ETIMEDOUT', 'zai-coding-cn'))).toBe('upstream|zai-coding-cn|ETIMEDOUT');
  });
  it('阈值驱动：累计 3 次 → escalated judge-digest（warn）；累计 10 次 → escalated escalate（actionable）', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(upstream('ETIMEDOUT'), T0, opts); // 1 silent
    led.ingest(upstream('ETIMEDOUT'), T0 + 1000, opts); // 2 repeat
    const third = led.ingest(upstream('ETIMEDOUT'), T0 + 2000, opts);
    expect(third.dispatch).toBe(true);
    expect(third.record).toMatchObject({ event: 'escalated', alertId: 'al-1', count: 3, level: 1, severity: 'warn', route: 'judge-digest', dispatchedAt: T0 + 2000 });
    let last = third;
    for (let i = 4; i <= 9; i++) last = led.ingest(upstream('ETIMEDOUT'), T0 + i * 1000, opts);
    expect(last.dispatch).toBe(false);
    expect(last.record).toMatchObject({ event: 'repeat', level: 1, count: 9 });
    const tenth = led.ingest(upstream('ETIMEDOUT'), T0 + 10_000, opts);
    expect(tenth.dispatch).toBe(true);
    expect(tenth.record).toMatchObject({ event: 'escalated', count: 10, level: 2, severity: 'actionable', route: 'escalate' });
    // 继续发生不再重复处置
    const eleventh = led.ingest(upstream('ETIMEDOUT'), T0 + 11_000, opts);
    expect(eleventh.dispatch).toBe(false);
    expect(eleventh.record).toMatchObject({ event: 'repeat', level: 2 });
  });
  it('provider 覆盖：zai-coding-cn 的瞬时全程 silent（永不 dispatch）；显式 silentTransient=false 可恢复阈值', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    let last = led.ingest(upstream('ETIMEDOUT', 'zai-coding-cn'), T0, opts);
    for (let i = 2; i <= 12; i++) last = led.ingest(upstream('ETIMEDOUT', 'zai-coding-cn'), T0 + i * 1000, opts);
    expect(last.dispatch).toBe(false);
    expect(last.record).toMatchObject({ count: 12, level: 0, severity: 'info', route: 'silent' });
    const loud = resolveAlertsConfig({ providerOverrides: { 'zai-coding-cn': { silentTransient: false, digestThreshold: 2 } } });
    let n2 = 0;
    const led2 = new AlertLedger(LADDER, () => 'al2-' + String(++n2));
    expect(led2.ingest(upstream('ETIMEDOUT', 'zai-coding-cn'), T0, { cfg: loud }).dispatch).toBe(false);
    expect(led2.ingest(upstream('ETIMEDOUT', 'zai-coding-cn'), T0 + 1, { cfg: loud })).toMatchObject({ dispatch: true, record: { route: 'judge-digest', level: 1 } });
  });
  it('gate 截流：处置点出口被闸到 silent → 不 dispatch、dispatchedAt 不改写', () => {
    const led = new AlertLedger(LADDER, () => 'al-1');
    led.ingest(upstream('ETIMEDOUT'), T0, opts);
    led.ingest(upstream('ETIMEDOUT'), T0 + 1, opts);
    const r = led.ingest(upstream('ETIMEDOUT'), T0 + 2, { cfg, gate: () => 'silent' });
    expect(r.dispatch).toBe(false);
    expect(r.record).toMatchObject({ event: 'escalated', level: 1, route: 'silent' });
    expect(r.record.dispatchedAt).toBeUndefined();
  });
});

describe('AlertLedger · 安静窗 / reopen / 闭卷', () => {
  it('安静窗：lastAt 起 ≥ upstreamWindowMs 的 upstream 卷 → resolved(quiet)；平台卷按 platformQuietMs', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(upstream('ETIMEDOUT'), T0, opts);
    led.ingest({ kind: 'shell-crash', subject: 'a', origin: 'platform', sig: 'SHELL_EXIT', agentId: 'a' }, T0, opts);
    expect(led.sweep(T0 + DEFAULT_RULES.platformQuietMs, cfg).map((r) => r.kind)).toEqual(['shell-crash']);
    expect(led.openAll().map((r) => r.kind)).toEqual(['run-error']);
    expect(led.sweep(T0 + DEFAULT_RULES.upstreamWindowMs, cfg).map((r) => r.reason)).toEqual(['quiet']);
    expect(led.openAll()).toHaveLength(0);
  });
  it('reopen：resolved 后 reopen 窗内同键复现 → 同 alertId 续卷（reopened，count 续计，不换 id）；窗外新 id', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    led.ingest(upstream('ETIMEDOUT'), T0, opts);
    const closed = led.resolve('al-1', T0 + 1000, 'judge')!;
    expect(closed).toMatchObject({ event: 'resolved', reason: 'judge' });
    const re = led.ingest(upstream('ETIMEDOUT'), T0 + 5000, opts);
    expect(re.dispatch).toBe(false);
    expect(re.record).toMatchObject({ event: 'reopened', alertId: 'al-1', count: 2, firstAt: T0, level: 0 });
    expect(re.record.reason).toBeUndefined();
    // reopen 后累计到阈值仍会进位处置（count 3 = digest 阈值）
    const third = led.ingest(upstream('ETIMEDOUT'), T0 + 6000, opts);
    expect(third).toMatchObject({ dispatch: true, record: { alertId: 'al-1', event: 'escalated', count: 3, level: 1 } });
    const fourth = led.ingest(upstream('ETIMEDOUT'), T0 + 7000, opts);
    expect(fourth).toMatchObject({ dispatch: false, record: { alertId: 'al-1', event: 'repeat', count: 4, level: 1 } });
    led.resolve('al-1', T0 + 8000, 'healthy');
    // 超 reopen 窗 → 新卷新 id
    const fresh = led.ingest(upstream('ETIMEDOUT'), T0 + 8000 + DEFAULT_RULES.reopenWindowMs + 1, opts);
    expect(fresh.record).toMatchObject({ event: 'raised', alertId: 'al-2', count: 1, level: 0 });
  });
  it('非 upstream（account / platform）：冷却阶梯驱动 raised → repeat → escalated；resolveWhere 批量复位', () => {
    let n = 0;
    const led = new AlertLedger(LADDER, () => 'al-' + String(++n));
    const q = led.ingest(quota('glm'), T0, opts);
    expect(q.dispatch).toBe(true);
    expect(q.record).toMatchObject({ event: 'raised', alertId: 'al-1', kind: 'quota', origin: 'account', severity: 'actionable', route: 'operator', count: 1, level: 0, dispatchedAt: T0 });
    const rep = led.ingest(quota('glm'), T0 + 60_000, opts);
    expect(rep.dispatch).toBe(false);
    expect(rep.record).toMatchObject({ event: 'repeat', alertId: 'al-1', count: 2 });
    // 冷却窗从 dispatchedAt 起算（5m）——4m 内 repeat，过期 escalated 再处置
    led.ingest(quota('glm'), T0 + 4 * 60_000, opts);
    const esc = led.ingest(quota('glm'), T0 + 5 * 60_000 + 1, opts);
    expect(esc.dispatch).toBe(true);
    expect(esc.record).toMatchObject({ event: 'escalated', level: 1, count: 4 });
    // 壳崩溃：HEARTBEAT_LOST → judge-digest；CIRCUIT_BROKEN → escalate
    const hb = led.ingest({ kind: 'shell-crash', subject: 'a', origin: 'platform', sig: 'HEARTBEAT_LOST', agentId: 'a' }, T0, opts);
    expect(hb.record).toMatchObject({ route: 'judge-digest', severity: 'warn' });
    const cb = led.ingest({ kind: 'shell-crash', subject: 'b', origin: 'platform', sig: 'CIRCUIT_BROKEN', agentId: 'b' }, T0, opts);
    expect(cb.record).toMatchObject({ route: 'escalate', severity: 'actionable' });
    // 批量复位：quota 闭卷，其余保留
    const closed = led.resolveWhere((r) => r.kind === 'quota', T0 + 600_000, 'healthy');
    expect(closed.map((r) => r.alertId)).toEqual(['al-1']);
    expect(closed[0]).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(led.resolve('al-1', T0 + 700_000, 'judge')).toBeNull(); // 已闭卷
  });
  it('折叠重建：按行序回放，resolved 闭卷并进闭卷记忆（reopen 同 id）；degraded 跨代保留；旧账行缺 origin 兼容', () => {
    let n = 0;
    const a = new AlertLedger(LADDER, () => 'al-' + String(++n));
    const r1 = a.ingest(upstream('ETIMEDOUT'), T0, opts).record;
    const r2 = a.ingest(upstream('ETIMEDOUT'), T0 + 1, opts).record;
    const r3 = a.markDegraded('al-1', T0 + 2)!;
    expect(r3).toMatchObject({ event: 'degraded', judgeDegraded: true, route: 'silent' });
    const r4 = a.ingest(quota('glm'), T0 + 3, opts).record;
    const r5 = a.resolve('al-2', T0 + 4, 'healthy')!;
    const rows: AlertRecord[] = [r1, r2, r3, r4, r5];
    const b = new AlertLedger(LADDER, () => 'al-' + String(++n));
    expect(b.load(rows)).toBe(1);
    expect(b.openAll()[0]).toMatchObject({ alertId: 'al-1', judgeDegraded: true, count: 2 });
    const reopened = b.ingest(quota('glm'), T0 + 100, opts);
    expect(reopened.record).toMatchObject({ event: 'reopened', alertId: 'al-2', count: 2 });
    // 旧账行（无 origin/sig）折叠：键 = kind|subject
    const legacy = new AlertLedger(LADDER, () => 'legacy-1');
    expect(legacy.load([{ seq: 1, ts: T0, event: 'raised', alertId: 'old-1', kind: 'run-error', subject: 'a', count: 1, firstAt: T0, lastAt: T0, level: 0, route: 'silent' }])).toBe(1);
    expect(legacy.openAll()[0]!.alertId).toBe('old-1');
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

describe('cooldownFor / resolveAlertsConfig（方案 B 配置）', () => {
  it('阶梯取值末位封顶；空阶梯 = 0', () => {
    expect(cooldownFor(LADDER, 0)).toBe(5 * 60_000);
    expect(cooldownFor(LADDER, 3)).toBe(6 * 60 * 60_000);
    expect(cooldownFor(LADDER, 9)).toBe(6 * 60 * 60_000);
    expect(cooldownFor([], 2)).toBe(0);
  });
  it('缺省：开 / routes 空（按 origin 规则）/ 阶梯 5m-15m-1h-6h / 每小时 6 / 规则窗口 / zai-coding-cn silentTransient', () => {
    const c = resolveAlertsConfig(undefined);
    expect(c).toEqual({
      enabled: true, routes: {}, cooldowns: DEFAULT_COOLDOWNS_MS, maxPerHour: 6,
      rules: DEFAULT_RULES, providerOverrides: DEFAULT_PROVIDER_OVERRIDES,
    });
    expect(c.providerOverrides['zai-coding-cn']).toEqual({ silentTransient: true });
  });
  it('显式配置：routes 旧值归一（judge→judge-digest, notify-only→silent）/ 新出口直收 / 非法回落；rules 与 providerOverrides 覆盖', () => {
    const c = resolveAlertsConfig({
      enabled: false,
      routes: { quota: 'judge', 'run-error': 'notify-only', auth: 'bogus', 'shell-crash': 'escalate' },
      cooldowns: [1000, 2000], maxPerHour: 2,
      rules: { upstreamWindowMs: 600_000, digestThreshold: 5, escalateThreshold: 2, platformQuietMs: 60_000, reopenWindowMs: 120_000 },
      providerOverrides: { 'zai-coding-cn': { silentTransient: false, digestThreshold: 4 }, deepseek: { silentTransient: true } },
    });
    expect(c.enabled).toBe(false);
    expect(c.routes).toEqual({ quota: 'judge-digest', 'run-error': 'silent', 'shell-crash': 'escalate' });
    expect(c.cooldowns).toEqual([1000, 2000]);
    expect(c.maxPerHour).toBe(2);
    expect(c.rules).toEqual({ upstreamWindowMs: 600_000, digestThreshold: 5, escalateThreshold: 5, platformQuietMs: 60_000, reopenWindowMs: 120_000 }); // escalate < digest 抬到 digest
    expect(c.providerOverrides['zai-coding-cn']).toEqual({ silentTransient: false, digestThreshold: 4 });
    expect(c.providerOverrides['deepseek']).toEqual({ silentTransient: true });
    expect(resolveAlertsConfig({ cooldowns: [0, -1], maxPerHour: 0 })).toMatchObject({ cooldowns: DEFAULT_COOLDOWNS_MS, maxPerHour: 6, rules: DEFAULT_RULES });
  });
});
