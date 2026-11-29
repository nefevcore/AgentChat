// ============================================================
// timer-health-check.test.ts —— cr-1459 定时面断档发现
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

describe('cr-1459 timer-health.cjs', () => {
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
