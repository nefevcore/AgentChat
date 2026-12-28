#!/usr/bin/env node
// ============================================================
// timer-health.cjs —— 定时任务健康检查（只读）
//
// 用途：对照 state.json 的 nextAtCache/记账 与 audit.jsonl 的实际触发，找
// 「应有而未触发」的空窗；空窗先做 OS 待机解释，再判真静默。
//
// 用法：
//   node scripts/timer-health.cjs [--hours 24] [--json] [--strict] [--root <dataRoot>]
//     --json    机器可读输出（宿主启动自检消费）
//     --strict  存在「未被电源窗解释」的问题时 exit 1
//     --root    数据根（缺省：脚本同级 ../workspace/home，可经 AGENTCHAT_HOME 覆盖）
//
// 判据：
//   · 空窗先做「OS 待机解释」再判缺陷。两类电源窗合并：
//       S3 睡眠   = Power-Troubleshooter Id=1（睡眠时间/唤醒时间）
//       S0 现代待机 = Kernel-Power Id=506/507 配对
//     待机期不触发是设计行为（missed=skip）→ 标 SLEEP-* 不计告警；
//     只有未被电源窗覆盖的空窗才升 ⚠（真静默停摆）。
//   · 非 Windows / 取不到电源事件 → 待机解释不可用，标记 NO-POWER-DATA。
//   · 空窗再做「日程解释」（cr-2142）：meta/schedule.json 里 expectOnline=false
//     （机器预期关）的日程窗覆盖空窗（重叠 ≥ min(10min, 空窗一半)——与电源窗同构）
//     → 不进 issues、行内标 EXPECTED-SCHEDULE、汇总行尾 EXPECTED-SCHEDULE。
//     UNDER-FIRE 同电源窗守卫（日程覆盖 ≥ 窗口一半不算真欠发）。无日程文件 =
//     输出与无日程时逐字节不变（不增键）。
//
// 输出分级：
//   ⚠OVERDUE          nextAt 已过期 >5 分钟（排程链可能断了）
//   ⚠UNDER-FIRE      触发数显著低于应有数且非待机所致
//   ⚠GAP             最大间隔超过 2.5× 周期且非待机所致
//   ⚠SILENT          距上次触发过久且非待机所致
//   SLEEP-GAP/SILENT  同样现象但可被待机解释（信息，不告警）
// ============================================================
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const HOURS = Number(argOf('--hours', 24)) || 24;
const AS_JSON = process.argv.includes('--json');
const STRICT = process.argv.includes('--strict');
const ROOT = String(
  argOf('--root', '') ||
  process.env.AGENTCHAT_HOME ||
  path.resolve(__dirname, '..', 'workspace', 'home'),
);

const now = Date.now();
const since = now - HOURS * 3600e3;
const TIMER_DIR = path.join(ROOT, 'meta', 'timer');

function psJson(cmd) {
  // powershell.exe 重定向到管道时按控制台 OEM 代码页（GBK）输出，直接按 utf8 解码会把
  // 消息正文打成乱码——PowerTroubleshooter 的 Sleep/Wake 时间串里的分隔符被打成 '?'，
  // 正则全部落空（待机窗静默丢失）。
  const out = cp.execSync('powershell -NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;' + cmd + '"', {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30000, windowsHide: true,
  });
  const j = JSON.parse(out || '[]');
  return Array.isArray(j) ? j : (j ? [j] : []);
}

/**
 * 从消息正文抽 ISO 时刻（ms）。容忍 LRM/ZWSP 等不可见字符与编码降级产生的 '?'：
 * 例 `Sleep Time: ‎2026‎-‎11‎-‎30T05:09:53.231Z`（零宽字符夹在数字间）。
 */
function isoStamps(msg) {
  const out = [];
  const re = /(\d{4})[^0-9]{0,4}(\d{1,2})[^0-9]{0,4}(\d{1,2})T(\d{2}):(\d{2}):(\d{2})/g;
  let m;
  while ((m = re.exec(msg)) !== null) {
    const iso = m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') +
      'T' + m[4] + ':' + m[5] + ':' + m[6] + 'Z';
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) out.push(ms);
  }
  return out;
}

/** 电源窗（S3 + S0 合并）；null = 取不到（非 Windows / 事件日志不可读） */
function sleepWindows() {
  if (process.platform !== 'win32') return null;
  let ok = false;
  const win = [];
  try { // S3 睡眠窗
    const arr = psJson("Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Power-Troubleshooter';StartTime=(Get-Date).AddHours(-" + (HOURS + 2) + ")} -MaxEvents 200 -ErrorAction SilentlyContinue | Select-Object TimeCreated,Message | ConvertTo-Json -Compress");
    for (const it of arr) {
      // 宽松解析：Sleep/Wake 时间串夹着 LRM 等不可见字符（‎），且编码降级时
      // 分隔符可能变 '?'——只认数字与 T，再拼回 ISO（宁可宽松也不静默丢窗）
      const t = isoStamps(String(it.Message || ''));
      if (t.length < 2) continue;
      const s = t[0];
      const w = t[1];
      if (Number.isFinite(s) && Number.isFinite(w) && w > s) win.push([s, w]);
    }
    ok = true;
  } catch { /* 无该 provider */ }
  try { // S0 现代待机窗（506 进入 / 507 退出 配对）
    // Windows PowerShell 5.1 的 ConvertTo-Json 把 DateTime 序列化成 \/Date(ms)\/——先归一成 ISO UTC 再解析
    const arr = psJson("Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Power';Id=506,507;StartTime=(Get-Date).AddHours(-" + (HOURS + 2) + ")} -MaxEvents 400 -ErrorAction SilentlyContinue | Select-Object @{n='t';e={$_.TimeCreated.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')}},Id | ConvertTo-Json -Compress");
    const ev = arr
      .map((x) => ({ t: Date.parse(String(x.t)), id: Number(x.Id) }))
      .filter((x) => Number.isFinite(x.t))
      .sort((a, b) => a.t - b.t);
    // S0 睡眠的 506/507 是**唤醒时成对补记**（同一秒内 506+507），真实睡眠区间不在
    // 这一对里。若按「506 开 / 507 关」配对，会被这些成对标记错位跨接：醒着、定时
    // 正常触发的时段会被当成待机窗（误报 SILENT），真正的待机反而看不见（掩盖真静默）。
    // 先剔除 60s 内的 506/507 对（唤醒标记），只用剩下的孤立事件配对。
    const isMark = (a) => ev.some((b) => b.id !== a.id && Math.abs(b.t - a.t) < 60e3);
    const lone = ev.filter((e) => !isMark(e));
    let pend = null;
    for (const e of lone) {
      if (e.id === 506) pend = pend === null ? e.t : Math.min(pend, e.t);
      else if (e.id === 507 && pend !== null) {
        if (e.t > pend && e.t - pend > 60e3) win.push([pend, e.t]);
        pend = null;
      }
    }
    ok = true;
  } catch { /* 无该 provider */ }
  if (!ok) return null;
  win.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const w of win) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else merged.push([w[0], w[1]]);
  }
  return merged;
}

// --no-power：跳过电源事件查询（CI/测试/非 Windows 确定性场景——空窗一律按真静默上报）
const NO_POWER = process.argv.includes('--no-power');
const sleeps = NO_POWER ? null : sleepWindows();
const fmt = (ms) => new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

function overlapIn(windows, a, b) {
  if (!windows) return 0;
  let m = 0;
  for (const [s, w] of windows) {
    const lo = Math.max(a, s);
    const hi = Math.min(b, w);
    if (hi > lo) m += hi - lo;
  }
  return m;
}
function overlapMs(a, b) {
  return overlapIn(sleeps, a, b);
}
/** 空窗是否可被待机解释（重叠 > min(10min, 窗长一半)） */
function explainedBySleep(a, b) {
  return sleeps !== null && overlapMs(a, b) > Math.min(10 * 60e3, (b - a) * 0.5);
}

// ---- 日程窗（meta/schedule.json，cr-2142）：只取 expectOnline=false（机器预期关）的事件 ----
// 边界语义镜像 ac-schedule-core scheduleBoundMs（本脚本独立 CJS 子进程，无 TS 模块图）：
// 日键 → 当日 00:00 / until 含当日全天；无偏移墙钟时刻按事件 tz；其余 Date 解析。
// 缺席 / 坏文件 = null（调用方据此不增任何输出键）。
function zonedParts(ms, tz) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute') };
}
function wallToUtc(y, m, d, h, mi, tz) {
  const base = Date.UTC(y, m - 1, d, h, mi, 0, 0);
  let guess = base;
  let prev = NaN;
  for (let i = 0; i < 3; i++) {
    if (guess === prev) break;
    prev = guess;
    const p = zonedParts(guess, tz);
    guess = base + (guess - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, 0));
  }
  return guess;
}
function boundMs(s, tz, end) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (day) {
    const y = Number(day[1]), m = Number(day[2]), d = Number(day[3]);
    return end ? wallToUtc(y, m, d + 1, 0, 0, tz) - 1 : wallToUtc(y, m, d, 0, 0, tz);
  }
  const dt = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s || '');
  if (dt) {
    return wallToUtc(Number(dt[1]), Number(dt[2]), Number(dt[3]), Number(dt[4]), Number(dt[5]), tz) + Number(dt[6] || 0) * 1000;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}
function loadScheduleWindows() {
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'schedule.json'), 'utf8')); } catch { return null; }
  if (!j || !Array.isArray(j.events)) return null;
  const out = [];
  for (const e of j.events) {
    if (!e || e.expectOnline !== false) continue;
    const tz = typeof e.tz === 'string' && e.tz ? e.tz : 'Asia/Shanghai';
    const from = boundMs(e.from, tz, false);
    const to = boundMs(e.until, tz, true);
    if (Number.isFinite(from) && Number.isFinite(to) && to >= from) out.push([from, to, e.kind]);
  }
  return out;
}
const schedule = loadScheduleWindows();
function awayMs(a, b) {
  return overlapIn(schedule, a, b);
}
/** 空窗是否可被日程解释（判据与电源窗同构） */
function explainedBySchedule(a, b) {
  return schedule !== null && awayMs(a, b) > Math.min(10 * 60e3, (b - a) * 0.5);
}

function parseIv(s) {
  if (!s) return null;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(s);
  if (!m) return null;
  return ((Number(m[1] || 0)) * 60 + Number(m[2] || 0)) * 60e3;
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(path.join(TIMER_DIR, 'state.json'), 'utf8')); } catch { return {}; }
}
function loadAudit() {
  try {
    return fs.readFileSync(path.join(TIMER_DIR, 'audit.jsonl'), 'utf8')
      .split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function main() {
  const state = loadState();
  const audit = loadAudit();
  const fires = new Map();
  for (const a of audit) {
    const k = a.owner + '/' + a.entryId;
    if (!Number.isFinite(Date.parse(a.at))) continue;
    if (!fires.has(k)) fires.set(k, []);
    fires.get(k).push(Date.parse(a.at));
  }
  const rows = [];
  let agents = [];
  try { agents = fs.readdirSync(path.join(ROOT, 'agents')); } catch { /* 无 agents 域 */ }
  for (const agent of agents) {
    const f = path.join(ROOT, 'agents', agent, 'entries', 'timer.json');
    if (!fs.existsSync(f)) continue;
    let j;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const e of j.entries || []) {
      const k = agent + '/' + e.id;
      const st = state[k] || {};
      const w = (e.when || [])[0] || {};
      const ivMs = w.kind === 'every' ? parseIv(w.iv) : null;
      const ts = (fires.get(k) || []).filter((t) => t >= since).sort((a, b) => a - b);
      const overdue = !e.enabled || st.pausedAt ? false : Boolean(st.nextAtCache && st.nextAtCache < now - 5 * 60e3);
      let maxGap = 0, gapAt = 0, gapEnd = 0;
      for (let i = 1; i < ts.length; i++) {
        const g = ts[i] - ts[i - 1];
        if (g > maxGap) { maxGap = g; gapAt = ts[i - 1]; gapEnd = ts[i]; }
      }
      const asleep = Math.min(HOURS * 3600e3, overlapMs(since, now));
      const away = Math.min(HOURS * 3600e3, awayMs(since, now));
      const expect = ivMs ? Math.floor((HOURS * 3600e3 - asleep) / ivMs) : null;
      const last = ts.length ? ts[ts.length - 1] : (st.lastFiredAt || 0);
      const gapBig = Boolean(ivMs && maxGap > Math.max(3 * 60e3, 2.5 * ivMs));
      const silentMs = (ivMs && e.enabled && !st.pausedAt && last) ? now - last : 0;
      const gapReal = gapBig && !explainedBySleep(gapAt, gapEnd) && !explainedBySchedule(gapAt, gapEnd);
      const silentReal = silentMs > 2.5 * (ivMs || Infinity) && !explainedBySleep(last, now) && !explainedBySchedule(last, now);
      // 日程覆盖 ≥ 窗口一半不算真欠发（与电源窗守卫同构）
      const underReal = Boolean(ivMs && expect > 2 && ts.length < expect * 0.8 && asleep < 0.5 * HOURS * 3600e3 && away < 0.5 * HOURS * 3600e3);
      rows.push({
        key: k, kind: w.kind, interval: w.iv || w.at || '',
        enabled: e.enabled !== false, paused: Boolean(st.pausedAt),
        lastAt: last || null, nextAt: st.nextAtCache || null,
        fired: ts.length, expected: expect,
        maxGapMs: maxGap, gapFrom: gapAt || null, gapTo: gapEnd || null,
        silentMs,
        missed: e.missed || (w.kind === 'once' ? 'catchup-once' : 'skip'),
        overdue,
        issues: [
          ...(overdue ? ['OVERDUE'] : []),
          ...(underReal ? ['UNDER-FIRE'] : []),
          ...(gapReal ? ['GAP'] : []),
          ...(silentReal ? ['SILENT'] : []),
        ],
        explainedBySleep: {
          gap: gapBig && !gapReal,
          silent: silentMs > 2.5 * (ivMs || Infinity) && !silentReal,
        },
        // 日程解释投影——仅在有日程文件时增键（无日程 = 输出逐字节不变）
        ...(schedule !== null ? {
          explainedBySchedule: {
            gap: gapBig && !explainedBySleep(gapAt, gapEnd) && explainedBySchedule(gapAt, gapEnd),
            silent: silentMs > 2.5 * (ivMs || Infinity) && !explainedBySleep(last, now) && explainedBySchedule(last, now),
          },
        } : {}),
      });
    }
  }
  rows.sort((a, b) => (b.issues.length - a.issues.length) || (b.maxGapMs - a.maxGapMs));
  const issueRows = rows.filter((r) => r.issues.length > 0);
  return {
    generatedAt: new Date(now).toISOString(),
    windowHours: HOURS,
    dataRoot: ROOT,
    powerWindows: sleeps === null ? null : sleeps.map(([s, w]) => ({ from: new Date(s).toISOString(), to: new Date(w).toISOString() })),
    ...(schedule !== null ? {
      scheduleWindows: schedule.map(([s, w, kind]) => ({ from: new Date(s).toISOString(), to: new Date(w).toISOString(), ...(kind ? { kind } : {}) })),
    } : {}),
    entries: rows.length,
    issues: issueRows.length,
    needsAttention: issueRows.length > 0,
    rows,
    issueSummary: issueRows.map((r) => ({
      key: r.key, interval: r.interval, missed: r.missed,
      fired: r.fired, expected: r.expected,
      lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : null,
      issues: r.issues,
      maxGapMin: r.maxGapMs ? Math.round(r.maxGapMs / 60e3) : 0,
      gapFrom: r.gapFrom ? new Date(r.gapFrom).toISOString() : null,
      silentMin: r.silentMs ? Math.round(r.silentMs / 60e3) : 0,
    })),
  };
}

const report = main();

if (AS_JSON) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  if (report.powerWindows === null) {
    console.log('(NO-POWER-DATA: 取不到系统电源事件，待机解释不可用——空窗一律按真静默上报)');
  }
  for (const r of report.rows) {
    const flags = [];
    if (!r.enabled || r.paused) flags.push('PAUSED');
    for (const i of r.issues) {
      if (i === 'GAP') flags.push('⚠GAP ' + Math.round(r.maxGapMs / 60e3) + 'min@' + fmt(r.gapFrom));
      else if (i === 'SILENT') flags.push('⚠SILENT ' + Math.round(r.silentMs / 60e3) + 'min');
      else if (i === 'UNDER-FIRE') flags.push('⚠UNDER-FIRE(' + r.fired + '/' + r.expected + ')');
      else flags.push('⚠' + i);
    }
    if (r.explainedBySleep.gap) flags.push('SLEEP-GAP ' + Math.round(r.maxGapMs / 60e3) + 'min');
    if (r.explainedBySleep.silent) flags.push('SLEEP-SILENT ' + Math.round(r.silentMs / 60e3) + 'min');
    if (r.explainedBySchedule && r.explainedBySchedule.gap) flags.push('EXPECTED-SCHEDULE ' + Math.round(r.maxGapMs / 60e3) + 'min');
    if (r.explainedBySchedule && r.explainedBySchedule.silent) flags.push('EXPECTED-SCHEDULE ' + Math.round(r.silentMs / 60e3) + 'min');
    console.log([
      r.key.padEnd(24), r.kind, r.interval,
      'missed=' + r.missed,
      'fired=' + r.fired + (r.expected ? '/' + r.expected : ''),
      'last=' + (r.lastAt ? fmt(r.lastAt) : '-'),
      'next=' + (r.nextAt ? fmt(r.nextAt) : '-'),
      flags.join(' '),
    ].join(' | '));
  }
  console.log('');
  const anySchedule = report.rows.some((r) => r.explainedBySchedule && (r.explainedBySchedule.gap || r.explainedBySchedule.silent));
  console.log((report.needsAttention
    ? '⚠ ' + report.issues + ' 个条目需要关注（未被电源窗' + (schedule !== null ? '/日程窗' : '') + '解释的断档/静默）'
    : '✓ 无异常（' + report.entries + ' 个条目，窗口 ' + report.windowHours + 'h）') + (anySchedule ? ' EXPECTED-SCHEDULE' : ''));
}

if (STRICT && report.needsAttention) process.exit(1);
