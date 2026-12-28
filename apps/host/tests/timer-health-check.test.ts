// ============================================================
// timer-health-check.test.ts —— 定时面断档发现
//   ① scripts/timer-health.cjs：JSON 输出 / 空窗判定 / strict 退出码
//   ② apps/host/timer-health-check.ts：启动自检消费与告警落点
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 相对测试文件定位（vitest 的 cwd 是 sandbox 副本，不能用 cwd 拼）
const SCRIPT = fileURLToPath(new URL('../../../scripts/timer-health.cjs', import.meta.url));

let root = '';

function seed(opts: { gapMinutes: number }): void {
  // 一个 every 30m 条目：audit 里两格之间留一个大空窗（无电源事件可解释 → 真断档）
  fs.mkdirSync(path.join(root, 'meta', 'timer'), { recursive: true });
  const now = Date.now();
  const t1 = now - 3 * 3600e3; // 3h 前
  const t2 = now - 30 * 60e3; // 30m 前（中间空窗 2.5h ≈ gapMinutes）
  fs.writeFileSync(path.join(root, 'meta', 'timer', 'audit.jsonl'), [
    JSON.stringify({ owner: 'alpha', entryId: 't1', at: new Date(t1).toISOString(), cause: 'time' }),
    JSON.stringify({ owner: 'alpha', entryId: 't1', at: new Date(t2).toISOString(), cause: 'time' }),
  ].join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(root, 'meta', 'timer', 'state.json'), JSON.stringify({
    'alpha/t1': { lastFiredAt: t2, firedCount: 2, nextAtCache: t2 + 30 * 60e3 },
  }), 'utf8');
  const dir = path.join(root, 'agents', 'alpha', 'entries');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timer.json'), JSON.stringify({
    version: 3,
    entries: [{ id: 't1', enabled: true, when: [{ kind: 'every', iv: '30m' }], action: { text: 'tick' } }],
  }), 'utf8');
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1457-health-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('timer-health.cjs', () => {
  it('--json：输出结构 + 大空窗被判 needsAttention', () => {
    seed({ gapMinutes: 150 });
    const out = execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--hours', '6', '--root', root], { encoding: 'utf8' });
    const report = JSON.parse(out) as {
      entries: number; needsAttention: boolean; issues: number;
      issueSummary: Array<{ key: string; issues: string[]; maxGapMin: number }>;
    };
    expect(report.entries).toBe(1);
    expect(report.needsAttention).toBe(true);
    expect(report.issueSummary[0]!.key).toBe('alpha/t1');
    expect(report.issueSummary[0]!.issues).toContain('GAP');
    expect(report.issueSummary[0]!.maxGapMin).toBeGreaterThanOrEqual(140);
  });

  it('日程解释（cr-2142）：expectOnline=false 的窗覆盖空窗 → 不进 issues、行内 EXPECTED-SCHEDULE、汇总行尾；scheduleWindows 投影', () => {
    seed({ gapMinutes: 150 });
    fs.mkdirSync(path.join(root, 'meta'), { recursive: true });
    const now = Date.now();
    fs.writeFileSync(path.join(root, 'meta', 'schedule.json'), JSON.stringify({ version: 1, events: [
      { id: 'w', from: new Date(now - 5 * 3600e3).toISOString(), until: new Date(now - 10 * 60e3).toISOString(), kind: 'work-away', expectOnline: true, expectReachable: true },
      { id: 't', from: new Date(now - 4 * 3600e3).toISOString(), until: new Date(now - 20 * 60e3).toISOString(), kind: 'travel', expectOnline: false, expectReachable: false, note: '在呼市' },
    ] }), 'utf8');
    const out = execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--strict', '--hours', '6', '--root', root], { encoding: 'utf8' });
    const report = JSON.parse(out) as {
      needsAttention: boolean; issues: number;
      scheduleWindows: Array<{ from: string; to: string; kind: string }>;
      rows: Array<{ key: string; issues: string[]; explainedBySchedule: { gap: boolean; silent: boolean } }>;
    };
    expect(report.needsAttention).toBe(false);
    expect(report.issues).toBe(0);
    expect(report.scheduleWindows).toHaveLength(1); // 只投影 expectOnline=false
    expect(report.scheduleWindows[0]!.kind).toBe('travel');
    expect(report.rows[0]!.issues).toEqual([]);
    expect(report.rows[0]!.explainedBySchedule).toEqual({ gap: true, silent: false }); // silent 未达判据（上次触发仅 30min 前）
    const text = execFileSync(process.execPath, [SCRIPT, '--no-power', '--hours', '6', '--root', root], { encoding: 'utf8' });
    expect(text).toContain('EXPECTED-SCHEDULE');
    expect(text).toMatch(/无异常.*EXPECTED-SCHEDULE/);
  });

  it('日程解释：日键窗（until 含当日全天，Asia/Shanghai 墙钟）覆盖整窗 → UNDER-FIRE 被解释；expectOnline=true 不解释（仍报 GAP）', () => {
    seed({ gapMinutes: 150 });
    fs.mkdirSync(path.join(root, 'meta'), { recursive: true });
    const day = (off: number): string => new Date(Date.now() + off * 86_400_000).toISOString().slice(0, 10);
    const write = (expectOnline: boolean): void => fs.writeFileSync(path.join(root, 'meta', 'schedule.json'), JSON.stringify({ version: 1, events: [
      { id: 'x', from: day(-1), until: day(1), kind: 'offline', expectOnline, expectReachable: true },
    ] }), 'utf8');
    const run = (): { needsAttention: boolean; rows: Array<{ issues: string[]; explainedBySchedule?: { gap: boolean } }> } =>
      JSON.parse(execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--hours', '6', '--root', root], { encoding: 'utf8'})) as never;
    write(false);
    const explained = run();
    expect(explained.needsAttention).toBe(false);
    expect(explained.rows[0]!.explainedBySchedule?.gap).toBe(true);
    write(true);
    const notExplained = run();
    expect(notExplained.needsAttention).toBe(true);
    expect(notExplained.rows[0]!.issues).toContain('GAP');
  });

  it('无日程文件：不增 scheduleWindows / explainedBySchedule 键（输出形状与 cr-1459 逐字节不变）', () => {
    seed({ gapMinutes: 150 });
    const raw = execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--hours', '6', '--root', root], { encoding: 'utf8' });
    expect(raw).not.toContain('scheduleWindows');
    expect(raw).not.toContain('explainedBySchedule');
    const text = execFileSync(process.execPath, [SCRIPT, '--no-power', '--hours', '6', '--root', root], { encoding: 'utf8' });
    expect(text).toContain('未被电源窗解释的断档/静默');
    expect(text).not.toContain('EXPECTED-SCHEDULE');
  });

  it('--strict：有真断档 → 退出码 1（可接 CI/守护）', () => {
    seed({ gapMinutes: 150 });
    let code = 0;
    try {
      execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--strict', '--hours', '6', '--root', root], { encoding: 'utf8' });
    } catch (e: unknown) {
      code = (e as { status?: number }).status ?? -1;
    }
    expect(code).toBe(1);
  });

  it('无异常时 strict 退出码 0（正常触发间隔不大）', () => {
    fs.mkdirSync(path.join(root, 'meta', 'timer'), { recursive: true });
    const now = Date.now();
    // 3h 窗 × 30m 档 = 应触发 6 次，实际 6 次（-3h … -30m）→ 无缺口
    const rows = [0, 1, 2, 3, 4, 5].map((i) => JSON.stringify({
      owner: 'alpha', entryId: 't1', at: new Date(now - (6 - i) * 30 * 60e3).toISOString(), cause: 'time',
    }));
    fs.writeFileSync(path.join(root, 'meta', 'timer', 'audit.jsonl'), rows.join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(root, 'meta', 'timer', 'state.json'), JSON.stringify({
      'alpha/t1': { lastFiredAt: now - 30 * 60e3, firedCount: 6, nextAtCache: now + 30 * 60e3 },
    }), 'utf8');
    const dir = path.join(root, 'agents', 'alpha', 'entries');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'timer.json'), JSON.stringify({
      version: 3,
      entries: [{ id: 't1', enabled: true, when: [{ kind: 'every', iv: '30m' }], action: { text: 'tick' } }],
    }), 'utf8');
    const out = execFileSync(process.execPath, [SCRIPT, '--json', '--no-power', '--strict', '--hours', '3', '--root', root], { encoding: 'utf8' });
    const report = JSON.parse(out) as { needsAttention: boolean };
    expect(report.needsAttention).toBe(false);
  });
});
