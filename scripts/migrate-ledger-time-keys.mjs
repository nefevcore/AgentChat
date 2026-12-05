#!/usr/bin/env node
// ============================================================
// scripts/migrate-ledger-time-keys.mjs —— 账本时刻键一次性迁移（cr-1590）
//
// 账本时刻词汇统一（cr-1589，计划 docs/design/session/
// ledger-time-key-unification-plan.md）的存量落地：读面自 cr-1589 起按
// 「行时刻 = timestamp: number（epoch ms）」读，存量行须经本脚本变换。
// 三种变换正交、逐行独立、幂等（已是终态的行零变换）：
//   ① 任意行 appendedAt → deliveredAt（cr-1591 T1 键名收口）
//   ② 轨迹行（step/* · inject · run-end · compaction*）ts → timestamp（值不变）
//   ③ 任意行 timestamp ISO 串 → epoch ms（账本行时刻唯一键：message / context 行、
//      无 type 的 v1 role 行、旧 baked role:event/error 行同键同义——读面同走 msOf）
// 不动：session-header.createdAt、压缩边界 endTs、步投影嵌套 steps[].ts、
// 时长词（*Ms）、journal/subcalls v1 载体（.migrated 审计副本）。
//
// 扫描范围：数据根 agents/ · viewer/ · reception/ 下的全部账本卷——
// messages.jsonl + 同目录 archive/history_N.jsonl〔.gz〕归档段（readDomainFactsWithArchive
// 读它们，同是账本行）。
//
// 安全：--dry-run 只统计（按变换类型 / 文件计数）+ 抽样前后对照，不写；
// 真跑要求 --yes；--backup <目录> 在写入前把候选文件按相对路径整份拷贝
// （copy 不 move——回退 = 用备份目录覆盖回去）；逐文件原子写（.tmp → rename），
// 中断后重跑幂等；非法 timestamp（Date.parse → NaN）不改、记错误清单、
// 退出码非 0（fail-loud——人工处置后重跑）。每文件变换行数记
// sandbox/ledger-migrate-<YYYY-MM-DD>.log。
//
// 迁移后注意：
//   · 会话指针索引（ac-session-index sqlite）须整库重建——cr-1589 起旧 schema
//     （records 含 ts 文本列）打开即弃重建，无需手工处理；
//   · 运行中的旧代进程仍会按旧键写行（T1~T3 期间不重启纪律）——重启换代后
//     **再跑一遍本脚本**收尾（幂等：二次 dry-run 零变换即收敛）；
//   · v1 存量根若还要跑 migrate-sessions-v2.mjs，须先跑本脚本（该链按数字面读）。
//
// 用法：node scripts/migrate-ledger-time-keys.mjs [--root <数据根>] [--dry-run] [--backup <目录>] [--yes] [--verbose]
//   --root    数据根（缺省 workspace/home）
//   --dry-run 只统计不写
//   --backup  写入前把候选文件拷到该目录（保留相对路径）
//   --yes     真跑（缺 --yes 即便有可变换行也只报告）
//   --verbose 抽样打印前后对照（每变换类型至多 5 条）
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** 轨迹行 type 词（cr-974 事件词汇 v2——行键 ts → timestamp） */
const TRACK_TYPES = new Set([
  'step/reasoning', 'step/content', 'step/tool-call', 'step/tool-call-result',
  'inject', 'run-end', 'compaction', 'compaction/start', 'compaction/summary', 'compaction/end',
]);
/** 扫描的顶层域目录（账本卷所在——其余顶层目录不扫） */
const SCOPE_DIRS = ['agents', 'viewer', 'reception'];
const MESSAGES = 'messages.jsonl';
const ARCHIVE_RE = /^history_\d+\.jsonl(\.gz)?$/;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * 单行变换。入参 = 不含换行的原文；返回 { line, changes, error }：
 *   changes = 命中的变换名列表（空 = 零变换，line 原样返回）
 *   error   = 非法 timestamp（该行不改——调用方按文件级 fail-loud 处理）
 * 坏行（非 JSON / 非对象）：不改不报（撕裂行由读面跳过——与 readLedger 同款防御）。
 */
export function transformLine(line) {
  let row;
  try { row = JSON.parse(line); } catch { return { line, changes: [] }; }
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return { line, changes: [] };
  if (row.type === 'session-header') return { line, changes: [] };
  const changes = [];
  const rename = new Map(); // 原键 → 新键（原位改名保键序）
  let error;
  // ① appendedAt → deliveredAt
  if (has(row, 'appendedAt')) {
    if (has(row, 'deliveredAt')) error ??= '同时带 appendedAt 与 deliveredAt（键冲突——人工处置）';
    else { rename.set('appendedAt', 'deliveredAt'); changes.push('appendedAt→deliveredAt'); }
  }
  // ② 轨迹行 ts → timestamp
  if (typeof row.type === 'string' && TRACK_TYPES.has(row.type) && has(row, 'ts')) {
    if (has(row, 'timestamp')) error ??= '轨迹行同时带 ts 与 timestamp（键冲突——人工处置）';
    else { rename.set('ts', 'timestamp'); changes.push('ts→timestamp'); }
  }
  // ③ 任意行 timestamp ISO → epoch ms
  let timestampMs;
  if (typeof row.timestamp === 'string') {
    const n = Date.parse(row.timestamp);
    if (!Number.isFinite(n)) error ??= '非法 timestamp（Date.parse → NaN）：' + JSON.stringify(row.timestamp).slice(0, 60);
    else { timestampMs = n; changes.push('timestamp ISO→ms'); }
  }
  if (error !== undefined || changes.length === 0) return { line, changes: [], error };
  // 原位重写：键序不变（改名换键、改值换值）
  const out = {};
  for (const k of Object.keys(row)) {
    const nk = rename.get(k) ?? k;
    out[nk] = k === 'timestamp' && timestampMs !== undefined ? timestampMs : row[k];
  }
  return { line: JSON.stringify(out), changes };
}

/**
 * 整文件文本变换。行序与分隔符不动（逐行原样拼接）；返回统计 + 错误清单 +
 * 抽样。errors 非空时 text 原样返回（调用方不得写入该文件）。
 */
export function transformText(text) {
  const lines = text.split('\n');
  const stats = { 'appendedAt→deliveredAt': 0, 'ts→timestamp': 0, 'timestamp ISO→ms': 0, bare: 0 };
  const errors = [];
  const samples = [];
  let changed = 0;
  let out = text;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === '') continue;
    const r = transformLine(raw);
    if (r.error !== undefined) { errors.push({ line: i + 1, error: r.error, raw: raw.slice(0, 200) }); continue; }
    if (r.changes.length > 0) {
      changed++;
      if (out === text) out = lines.slice(); // 惰性拷贝
      out[i] = r.line;
      for (const c of r.changes) {
        stats[c]++;
        if (samples.filter((s) => s.kind === c).length < 5) samples.push({ kind: c, before: raw.slice(0, 240), after: r.line.slice(0, 240) });
      }
    } else {
      // 零变换行的观测计数（不改动）：缺时刻键的行（早期裸行——不补值）
      let row; try { row = JSON.parse(raw); } catch { continue; }
      if (row === null || typeof row !== 'object') continue;
      if (!has(row, 'timestamp') && !has(row, 'ts')) stats.bare++;
    }
  }
  return { text: Array.isArray(out) ? out.join('\n') : out, changed, stats, errors, samples };
}

/** 账本文件枚举：messages.jsonl + 同目录 archive/history_N.jsonl(.gz)（SCOPE_DIRS 下） */
export function listLedgerFiles(root) {
  const out = [];
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (e.name === MESSAGES) {
        out.push(p);
        let segs = [];
        try { segs = fs.readdirSync(path.join(dir, 'archive')); } catch { /* 无归档段 */ }
        for (const s of segs) if (ARCHIVE_RE.test(s)) out.push(path.join(dir, 'archive', s));
      }
    }
  };
  for (const d of SCOPE_DIRS) walk(path.join(root, d));
  return out.sort();
}

const readText = (file) => {
  const buf = fs.readFileSync(file);
  return file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf-8') : buf.toString('utf-8');
};
const writeAtomic = (file, text) => {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, file.endsWith('.gz') ? zlib.gzipSync(Buffer.from(text, 'utf-8')) : text, 'utf-8');
  fs.renameSync(tmp, file);
};

function parseArgs(argv) {
  const args = { root: 'workspace/home', dryRun: false, backup: undefined, yes: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--yes') args.yes = true;
    else if (a === '--verbose') args.verbose = true;
    else if (a === '--root' || a === '--backup') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(a + ' 缺参数值');
      args[a === '--root' ? 'root' : 'backup'] = v;
      i++;
    } else throw new Error('未知参数：' + a + '（用法见文件头）');
  }
  return args;
}

export function migrateRoot(opts) {
  const root = path.resolve(opts.root);
  const files = listLedgerFiles(root);
  const totals = { files: files.length, filesChanged: 0, filesWithErrors: 0, linesChanged: 0, 'appendedAt→deliveredAt': 0, 'ts→timestamp': 0, 'timestamp ISO→ms': 0, bare: 0 };
  const errors = [];
  const samples = [];
  const perFile = [];
  const write = opts.yes === true && opts.dryRun !== true;
  if (write && opts.backup !== undefined) {
    const t0 = Date.now();
    let bytes = 0;
    for (const f of files) {
      const dst = path.join(path.resolve(opts.backup), path.relative(root, f));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(f, dst);
      bytes += fs.statSync(f).size;
    }
    console.log('备份完成：' + files.length + ' 文件 / ' + (bytes / 1048576).toFixed(1) + ' MB → ' + opts.backup + '（' + (Date.now() - t0) + ' ms）');
  }
  const t0 = Date.now();
  for (const file of files) {
    const text = readText(file);
    const r = transformText(text);
    for (const k of Object.keys(totals)) if (k in r.stats) totals[k] += r.stats[k];
    totals.linesChanged += r.changed;
    if (r.errors.length > 0) { totals.filesWithErrors++; errors.push({ file, errors: r.errors }); }
    if (opts.verbose) samples.push(...r.samples.map((s) => ({ file, ...s })));
    if (r.changed === 0) continue;
    totals.filesChanged++;
    perFile.push({ file, changed: r.changed, stats: r.stats });
    if (!write || r.errors.length > 0) continue;
    writeAtomic(file, r.text);
    // 写后自检：行数恒等 + 首尾行可解析
    const back = readText(file).split('\n');
    if (back.length !== text.split('\n').length) throw new Error('写后行数不等（' + file + '）——已写盘，请用备份核验');
    for (const l of [back[0], back[back.length - 2], back[back.length - 1]]) {
      if (l !== undefined && l.trim() !== '') JSON.parse(l);
    }
  }
  return { root, files, totals, errors, samples, perFile, write, ms: Date.now() - t0 };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log('数据根：' + path.resolve(args.root) + '　模式：' + (args.dryRun ? 'dry-run（零写入）' : args.yes ? '真跑' : '仅报告（缺 --yes 不写）'));
  const r = migrateRoot(args);
  const t = r.totals;
  console.log('');
  console.log('==== 账本时刻键迁移报告（' + (r.write ? '执行' : 'dry-run / 报告') + '）====');
  console.log('账本文件（messages.jsonl + 归档段）: ' + t.files + '　用时 ' + r.ms + ' ms');
  console.log('可变换文件 / 已重写文件            : ' + t.filesChanged + ' / ' + (r.write ? t.filesChanged - t.filesWithErrors : 0));
  console.log('变换行数                           : ' + t.linesChanged);
  console.log('  ① appendedAt → deliveredAt       : ' + t['appendedAt→deliveredAt']);
  console.log('  ② ts → timestamp（轨迹行）        : ' + t['ts→timestamp']);
  console.log('  ③ timestamp ISO → epoch ms        : ' + t['timestamp ISO→ms']);
  console.log('观测（不改动）——缺时刻键的行（早期裸行，不补值）: ' + t.bare);
  console.log('含错误文件（未写——fail-loud）     : ' + t.filesWithErrors);
  for (const e of r.errors.slice(0, 50)) for (const x of e.errors.slice(0, 5)) console.log('  ✗ ' + path.relative(r.root, e.file) + ':' + x.line + ' ' + x.error + '　' + x.raw.slice(0, 120));
  if (r.errors.length > 50) console.log('  …（共 ' + r.errors.length + ' 个文件有错误）');
  if (args.verbose) for (const s of r.samples) console.log('  [' + s.kind + '] ' + path.relative(r.root, s.file) + '\n      前: ' + s.before + '\n      后: ' + s.after);
  if (!r.write) console.log(t.linesChanged > 0 ? '\n未写入（' + (args.dryRun ? '--dry-run' : '缺 --yes') + '）——确认后带 --yes [--backup <目录>] 重跑。' : '\n零变换——盘面已是终态。');
  else {
    const day = new Date().toISOString().slice(0, 10);
    const log = path.join('sandbox', 'ledger-migrate-' + day + '.log');
    fs.mkdirSync('sandbox', { recursive: true });
    const body = ['# ' + new Date().toISOString() + ' root=' + r.root + ' 文件=' + t.files + ' 重写=' + r.perFile.filter((p) => !r.errors.some((e) => e.file === p.file)).length + ' 行=' + t.linesChanged,
      ...r.perFile.map((p) => p.changed + '\t' + JSON.stringify(p.stats) + '\t' + path.relative(r.root, p.file))].join('\n') + '\n';
    fs.appendFileSync(log, body, 'utf-8');
    console.log('\n已写入；逐文件日志追加至 ' + log);
  }
  if (r.errors.length > 0) { console.log('存在错误清单——退出码 1（人工处置后重跑）'); process.exitCode = 1; }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (err) { console.error(String(err && err.message || err)); process.exit(2); }
}
