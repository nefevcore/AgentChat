#!/usr/bin/env node
// ============================================================
// timer-health.cjs —— 定时任务健康检查（只读，cr-1459）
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
// 判据（v3 2026-11-29 起）：
//   · 空窗先做「OS 待机解释」再判缺陷。两类电源窗合并：
//       S3 睡眠   = Power-Troubleshooter Id=1（睡眠时间/唤醒时间）
//       S0 现代待机 = Kernel-Power Id=506/507 配对
//     待机期不触发是设计行为（missed=skip）→ 标 SLEEP-* 不计告警；
//     只有未被电源窗覆盖的空窗才升 ⚠（真静默停摆）。
//   · 非 Windows / 取不到电源事件 → 降级为旧行为并标记 NO-POWER-DATA。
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
  // 2026-11-30 修复：powershell.exe 重定向到管道时按控制台 OEM 代码页（GBK）输出，
  // 直接按 utf8 解码会把消息正文打成乱码——PowerTroubleshooter 的 Sleep/Wake 时间串
  // 里的分隔符被打成 '?'，正则全部落空（实测：3 条事件 t=null，待机窗静默丢失）。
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
    // 2026-11-30 修复：S0 睡眠的 506/507 是**唤醒时成对补记**（同一秒内 506+507），
    // 真实睡眠区间不在这一对里。旧实现按「506 开 / 507 关」配对，会被这些成对标记
    // 错位跨接：实测把 09:55:29→13:09:53（醒着、定时正常触发 29 次）当成待机窗，
    // 而真正的 13:09:53→22:18:07 待机反而看不见 ⟹ 既误报 SILENT 又可能掩盖真静默。
    // 修法：先剔除 60s 内的 506/507 对（唤醒标记），只用剩下的孤立事件配对。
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

function overlapMs(a, b) {
  if (!sleeps) return 0;
  let m = 0;
  for (const [s, w] of sleeps) {
    const lo = Math.max(a, s);
    const hi = Math.min(b, w);
    if (hi > lo) m += hi - lo;
  }
  return m;
}
/** 空窗是否可被待机解释（重叠 > min(10min, 窗长一半)） */
function explainedBySleep(a, b) {
  return sleeps !== null && overlapMs(a, b) > Math.min(10 * 60e3, (b - a) * 0.5);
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
      const expect = ivMs ? Math.floor((HOURS * 3600e3 - asleep) / ivMs) : null;
      const last = ts.length ? ts[ts.length - 1] : (st.lastFiredAt || 0);
      const gapBig = Boolean(ivMs && maxGap > Math.max(3 * 60e3, 2.5 * ivMs));
      const silentMs = (ivMs && e.enabled && !st.pausedAt && last) ? now - last : 0;
      const gapReal = gapBig && !explainedBySleep(gapAt, gapEnd);
      const silentReal = silentMs > 2.5 * (ivMs || Infinity) && !explainedBySleep(last, now);
      const underReal = Boolean(ivMs && expect > 2 && ts.length < expect * 0.8 && asleep < 0.5 * HOURS * 3600e3);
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
  console.log(report.needsAttention
    ? '⚠ ' + report.issues + ' 个条目需要关注（未被电源窗解释的断档/静默）'
    : '✓ 无异常（' + report.entries + ' 个条目，窗口 ' + report.windowHours + 'h）');
}

if (STRICT && report.needsAttention) process.exit(1);
