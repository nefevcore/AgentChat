// ============================================================
// timer-health-check.ts —— 宿主启动自检：定时面断档发现
//
// 为什么在启动时做：断档本身可能是常态（人总要关机/合盖），但**断档不被
// 发现**不可接受——它可能静默数小时而无任何机制察觉。
//
// 形态：boot 完成后异步跑 scripts/timer-health.cjs（子进程，带超时，失败
// 不影响启动）：
//   · 结果落 meta/timer/health.json（机器可读，判定者/运营者可查）
//   · needsAttention 时写一条全局系统事件 kind='timer-health'（所有 Agent
//     下次 run 的「自上次活跃后系统状态」注入里能看到）
//   · 同时 hostLog 一条 W
//
// 不做的事（明确划界）：**不自动补跑**。补跑是业务决策（补一格还是补全部？），
// 由定时条目自己的 missed 策略（如 catchup-all）或 Agent 判断承担；
// 本模块只负责「让断档可见」。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendSystemEvent } from 'ac-system-events';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export interface TimerHealthIssue {
  key: string;
  interval: string;
  missed: string;
  fired: number;
  expected: number | null;
  lastAt: string | null;
  issues: string[];
  maxGapMin: number;
  gapFrom: string | null;
  silentMin: number;
}

export interface TimerHealthReport {
  generatedAt: string;
  windowHours: number;
  dataRoot: string;
  powerWindows: Array<{ from: string; to: string }> | null;
  /** 日程窗投影（cr-2142：expectOnline=false 的事件窗——断档可被它解释；无日程文件时缺键） */
  scheduleWindows?: Array<{ from: string; to: string; kind?: string }>;
  entries: number;
  issues: number;
  needsAttention: boolean;
  issueSummary: TimerHealthIssue[];
}

export interface TimerHealthOptions {
  /** 回看窗口（小时，缺省 6——覆盖一次长待机/一次过夜） */
  hours?: number;
  /** 子进程超时（缺省 30s：内部要查 Windows 事件日志） */
  timeoutMs?: number;
  /** 发现断档时回调（cr-2228：把断档并入告警账——同一套 origin/severity/policy，缺省只写系统事件） */
  onIssue?: (issue: { issues: number; keys: string[]; windowHours: number }) => void;
  /** 自检通过时回调（健康复位开卷的 timer-health 卷） */
  onHealthy?: () => void;
}

/**
 * 启动自检（fire-and-forget）：不阻塞 boot，任何失败只记日志。
 * log(level, scope, message) 由宿主传入 hostLog。
 */
export function runTimerHealthCheck(
  dataRoot: string,
  log: (level: 'I' | 'W' | 'E', scope: string, message: string) => void,
  options: TimerHealthOptions = {},
): void {
  const hours = options.hours ?? 6;
  const timeoutMs = options.timeoutMs ?? 30_000;
  // 仓库形态：<repo>/scripts/timer-health.cjs；打包形态可能缺席 → 静默跳过
  const script = path.resolve(HERE, '..', '..', 'scripts', 'timer-health.cjs');
  if (!fs.existsSync(script)) {
    log('I', 'timer-health', '自检脚本缺席（打包形态）——跳过');
    return;
  }
  execFile(
    process.execPath,
    [script, '--json', '--hours', String(hours), '--root', dataRoot],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    (err, stdout) => {
      if (err !== null) {
        log('W', 'timer-health', '启动自检失败（不影响宿主）：' + String(err.message).slice(0, 200));
        return;
      }
      let report: TimerHealthReport;
      try {
        report = JSON.parse(stdout) as TimerHealthReport;
      } catch {
        log('W', 'timer-health', '自检输出无法解析——跳过');
        return;
      }
      // 落盘：健康快照（运营者/Agent 可查）
      try {
        const file = path.join(dataRoot, 'meta', 'timer', 'health.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
      } catch (e: unknown) {
        log('W', 'timer-health', '健康快照落盘失败：' + String(e));
      }
      if (!report.needsAttention) {
        log('I', 'timer-health', '自检通过（' + report.entries + ' 个定时条目，窗口 ' + report.windowHours + 'h）');
        try { options.onHealthy?.(); } catch { /* 回调是尽力面：不阻断自检 */ }
        return;
      }
      // 告警：日志 + 全局系统事件（每个 Agent 下次 run 都能看到）
      const keys = report.issueSummary.slice(0, 5).map((r) => r.key + '[' + r.issues.join('/') + ']');
      log('W', 'timer-health', '发现 ' + report.issues + ' 个条目有断档/静默（非待机所致）：' + keys.join(' '));
      try {
        appendSystemEvent(dataRoot, 'timer-health', {
          issues: report.issues,
          windowHours: report.windowHours,
          summary: report.issueSummary.slice(0, 8).map((r) => ({
            key: r.key, issues: r.issues, fired: r.fired, expected: r.expected,
            maxGapMin: r.maxGapMin, silentMin: r.silentMin, lastAt: r.lastAt,
          })),
          hint: '断档详情见 meta/timer/health.json；如需自动补跑，把对应条目的 missed 设为 catchup-all',
        });
      } catch (e: unknown) {
        log('W', 'timer-health', '系统事件写入失败：' + String(e));
      }
      try {
        options.onIssue?.({ issues: report.issues, keys, windowHours: report.windowHours });
      } catch (e: unknown) {
        log('W', 'timer-health', '告警账并入失败：' + String(e));
      }
    },
  );
}
