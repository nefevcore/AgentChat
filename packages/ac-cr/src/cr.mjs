#!/usr/bin/env node
// ============================================================
// ac-cr —— CR 变更登记台账 CLI（cr-58 起；v2 = cr-982/983/984；
// v3 = cr-1043 索引/内容分离；v3.1 = cr-1045 元数据出索引——
// 尾部块迁 cr-meta.json，索引行纯净，头行「当前号」退役 →
// cr-log.md 真 append-only；v3.5 = cr-2045 commit 子命令——并行委派下把
// 提交纪律机械化；v3.6 = cr-2046 ledger 子命令——台账按批龄提交）
//
// 定位：本地零依赖脚本（Node 内置模块 only）。CR = Change Record，
// 登记是动手前自律动作，非审批流。寻址自包含：工具与台账同住 cr/。
//
// 三件分工（v3.1）：
//   cr-log.md    纯索引：一行一条【cr-N 日期 一句话】——只追加，
//                永不改写（append-only；状态/标签不污染索引面）
//   cr-meta.json 元数据：{status,scopes,refs} 稀疏存储（CLI 维护，
//                禁手编；无记录 = done 无标签）
//   logs/cr-N.md 详情正本：可选，整文件自由写
//
//   init    目标项目落地 cr/（工具+skill 复制；台账存在即跳过、
//           工具恒覆盖——重跑 = 升级路径）
//   append  登记新条目——自动取号（索引最大号 +1）、当日日期；
//           #词 → scopes、→cr-N → refs（写 meta）；--status 缺省
//           done；描述 >200 字警告。O_EXCL 锁 + 写前重读 + 写后重验。
//           回执回显实际落盘的标签/引用——shell 吞参在此可见（cr-1566：
//           PowerShell 把未引号 #词 当注释，连带其后参数全丢，须 '#词'）。
//   get     取条目——索引行 + meta + logs/cr-N.md 详情聚合。
//   set     状态流转 + 标签/引用后补：set <crN> [plan|doing|done|drop]
//           [#词…] [→cr-N…]——标签/引用增量合并、status 可省；只改
//           meta 不动索引；多余 token fail-loud（静默吞参 = 报成功而
//           不落盘，cr-1566）
//   grep    检索——多词 AND；head（缺省）只查索引行，detail 连
//           logs/ 一并检索；--status/--id/--scope 维度过滤（走 meta）。
//   stats   计数面 + plan/doing 欠账清单。
//   commit  提交——subject 一行自动拼（索引行描述带类型前缀则复用，否则
//           --type；保证含本号；>100 字截断、全文进 body）+ body 指向
//           logs/cr-N.md + pathspec 提交只带点名路径（共享工作树并行的
//           安全形态，台账文件拒入；不碰 meta——commit ≠ 收口）。
//   ledger  台账提交门（v3.6）：最老未提交行批龄 ≥ --max-age H（缺省 4h）
//           或条数 ≥ --min N 才提交，--force 无条件；只带 cr-log.md /
//           cr-meta.json。批龄起点住本地标记 cr-pending.since（不入库）。
//           append / set / commit 回执报「台账未提交 k 条，批龄 Xh」。
//   selftest sandbox 临时 cr/ 副本命令面自测。
//
// git 面（sync/check）住 cr-git.mjs。
// 文件形态：LF / 结尾单换行 / 无 BOM；全 CRLF 单态自动修形。
// 测试隔离：CR_HOME 环境变量指向 cr/ 副本根。
// 用法示例：
//   node cr/cr.mjs append '一句话描述' '#webui' '→cr-981' --status plan
//   node cr/cr.mjs set 1043 done
//   node cr/cr.mjs get 1043
//   node cr/cr.mjs grep detail 记忆 --status plan -n 30
// ============================================================
import * as fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HOME = process.env.CR_HOME
  || (fs.existsSync(join(dirname(fileURLToPath(import.meta.url)), 'cr-log.md'))
    ? dirname(fileURLToPath(import.meta.url))
    : fileURLToPath(new URL('../../../cr', import.meta.url)));
const LOG = join(HOME, 'cr-log.md');
const META = join(HOME, 'cr-meta.json');
const LOGS_DIR = join(HOME, 'logs');
const LOCK = join(HOME, 'cr.lock');
// v3.6 台账批龄标记（本地，不入库）：非空待提交集首次被写命令观察到的时刻
const PENDING = join(HOME, 'cr-pending.since');
const LEDGER_MAX_AGE_H = 4;
const STATUSES = new Set(['plan', 'doing', 'done', 'drop']);

// v3.1 索引行：纯【cr-N 日期 描述】（无尾部块）；legacy 兼容读：
// 行内 】{…} 块在载入时折入 meta 视图（迁移残留，check 会提示剥离）
const ENTRY_RE = /^- 【cr-(\d+) (\d{4}-\d{2}-\d{2}) (.*?)】(\{[^}]*\})?$/;
const META_SPEC = { status: 'string', scopes: 'array', refs: 'array' };

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function readLog() {
  try {
    return fs.readFileSync(LOG, 'utf8');
  } catch {
    return die('读不到 cr-log：' + LOG + '（未 init？）');
  }
}

// —— 解析 ————————————————————————————————————————
function parseTail(raw) {
  if (!raw) return null;
  const out = { status: null, scopes: [], refs: [] };
  for (const f of raw.slice(1, -1).split('|')) {
    const s = f.trim();
    if (!s) continue;
    if (STATUSES.has(s)) out.status = s;
    else if (/^#\S+$/.test(s)) out.scopes.push(s);
    else if (/^→cr-\d+$/.test(s)) out.refs.push(Number(s.slice(4)));
    else return { ...out, bad: s };
  }
  return out;
}

function parse(text) {
  const lines = text.split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ENTRY_RE);
    if (m) entries.push({
      n: Number(m[1]), date: m[2], desc: m[3],
      tailRaw: m[4] || null, tail: parseTail(m[4] || null),
      raw: lines[i], lineIdx: i,
    });
  }
  return { lines, entries };
}

// —— meta 面 ————————————————————————————————————————
// cr-meta.json = { "<crN>": {status?, scopes?, refs?} }——稀疏：只有
// 非缺省元数据的条目占位（done 且无标签无引用 = 无记录）。
function readMeta() {
  // 返回裸映射 {"<crN>": {…}}（包装的 entries 解包；兼容裸形态）
  try {
    const o = JSON.parse(fs.readFileSync(META, 'utf8'));
    if (o && typeof o === 'object' && !Array.isArray(o)) return o.entries || o;
  } catch { /* 缺失/损坏 = 空（首条 meta 写入时重建） */ }
  return {};
}

function writeMeta(meta) {
  const keys = Object.keys(meta).map(Number).filter(Number.isInteger).sort((a, b) => a - b);
  const sorted = Object.fromEntries(keys.map((k) => [String(k), meta[String(k)]]));
  fs.writeFileSync(META, JSON.stringify({
    _comment: 'CR 元数据（v3.1 cr-1045）：status/scopes/refs 稀疏存储，CLI 维护禁手编；无记录 = done 无标签',
    entries: sorted,
  }, null, 1) + '\n');
}

// 条目元数据视图 = meta 记录 ∪ legacy 行内块（迁移残留兼容读）
function metaOf(e, meta) {
  const rec = meta[String(e.n)] || {};
  const legacy = e.tail && !e.tail.bad ? e.tail : null;
  const status = rec.status
    ?? legacy?.status
    ?? 'done';
  const scopes = [...new Set([...(rec.scopes || []), ...(legacy?.scopes || [])])];
  const refs = [...new Set([...(rec.refs || []), ...(legacy?.refs || [])])];
  return { status, scopes, refs };
}

function statusOf(e, meta) {
  return metaOf(e, meta).status;
}

function detailPath(n) {
  return join(LOGS_DIR, 'cr-' + n + '.md');
}

// —— 公共件 ——————————————————————————————————
// today()：登记人本地日历日（cr-1052 声明——CR 台账是开发者本地工作流，
// 本地时区即正确口径；补零维持 YYYY-MM-DD 规约）
function today() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + mm + '-' + dd;
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12) return false;
  return d >= 1 && d <= new Date(y, m, 0).getDate();
}

// EOL 规整：混杂 → die；全 CRLF 单态 → 修形 LF（通知）
function normalizeEol(text) {
  const hasCrlf = text.includes('\r\n');
  const hasBareLf = /(?<!\r)\n/.test(text);
  if (hasCrlf && hasBareLf) die('cr-log 存在裸 LF 行（EOL 混杂），先统一再登记');
  if (hasCrlf && !hasBareLf) {
    fs.writeFileSync(LOG, text.replace(/\r\n/g, '\n'));
    console.error('提示：cr-log 为全 CRLF 单态（历史约定形态），已修形为 LF');
    return fs.readFileSync(LOG, 'utf8');
  }
  return text;
}

// 写前不变量自检：号唯一且单调不减（append-only：新号只进尾部）
function assertInvariant(p) {
  const nums = p.entries.map((e) => e.n);
  if (!nums.length) return 0;
  if (new Set(nums).size !== nums.length) throw new Error('索引存在重复 cr 号');
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] < nums[i - 1]) throw new Error('索引物理逆序：cr-' + nums[i] + ' 位于 cr-' + nums[i - 1] + ' 后');
  }
  return Math.max(...nums);
}

// O_EXCL 锁 + stale 清退（10s）+ 短等待重试。
// 释放挂 exit 钩：锁内 die() 走 process.exit 不跑 finally，锁残留会毒化
// 10s 内的下一次调用（误报「锁不可得」）——cr-1566
function withLock(fn) {
  for (let attempt = 0; ; attempt++) {
    try { fs.closeSync(fs.openSync(LOCK, 'wx')); break; }
    catch {
      if (attempt >= 2) return die('cr 锁不可得（' + LOCK + '）——目录缺失或并行写在途');
      let stale = false;
      try { stale = Date.now() - fs.statSync(LOCK).mtimeMs > 10_000; } catch { stale = true; }
      if (stale) { try { fs.rmSync(LOCK); } catch {} continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }
  }
  const release = () => { try { fs.rmSync(LOCK); } catch {} };
  process.once('exit', release);
  try { return fn(); } finally { process.removeListener('exit', release); release(); }
}

// 尾部 O(1) 追加写（保留结尾空白区形态）
function appendLine(text, line) {
  let end = text.length;
  while (end > 0 && /\s/.test(text[end - 1])) end--;
  if (end === text.length) {
    fs.appendFileSync(LOG, (text.endsWith('\n') ? '' : '\n') + line + '\n');
    return;
  }
  const keep = text.slice(0, end) + '\n';
  const runTail = text.slice(end).replace(/^\r?\n/, '');
  const fd = fs.openSync(LOG, 'r+');
  try { fs.ftruncateSync(fd, Buffer.byteLength(keep, 'utf8')); }
  finally { fs.closeSync(fd); }
  fs.appendFileSync(LOG, line + '\n' + runTail);
}

// meta 更新（锁内）：合并写，保持稀疏（全缺省即删记录）
function putMeta(meta, n, { status, scopes, refs }) {
  const cur = meta[String(n)] || {};
  const next = {
    status: status ?? cur.status,
    scopes: scopes ?? cur.scopes,
    refs: refs ?? cur.refs,
  };
  if (next.status === 'done' && !(next.scopes || []).length && !(next.refs || []).length) delete meta[String(n)];
  else meta[String(n)] = next;
}

// —— init ————————————————————————————————————————
function cmdInit(args) {
  const target = args[0] ? resolveTarget(args[0]) : process.cwd();
  const self = fileURLToPath(import.meta.url);
  // skill 源两级候选：包内（开发态）→ 脚本旁 skill/（安装态自包含）
  const skillSrc = [fileURLToPath(new URL('../skill/SKILL.md', import.meta.url)), join(dirname(self), 'skill', 'SKILL.md')]
    .find((p) => fs.existsSync(p));
  if (!fs.existsSync(self)) die('init 源缺失：' + self);
  const crDir = join(target, 'cr');
  const gitTool = fileURLToPath(new URL('./cr-git.mjs', import.meta.url));
  fs.mkdirSync(crDir, { recursive: true });
  fs.mkdirSync(join(crDir, 'logs'), { recursive: true });
  fs.copyFileSync(self, join(crDir, 'cr.mjs'));
  if (fs.existsSync(gitTool)) fs.copyFileSync(gitTool, join(crDir, 'cr-git.mjs'));
  if (skillSrc) {
    fs.mkdirSync(join(crDir, 'skill'), { recursive: true });
    fs.copyFileSync(skillSrc, join(crDir, 'skill', 'SKILL.md'));
  }
  const skillDir = join(target, '.dsh', 'skills', 'cr');
  fs.mkdirSync(skillDir, { recursive: true });
  if (skillSrc) fs.copyFileSync(skillSrc, join(skillDir, 'SKILL.md'));
  const log = join(crDir, 'cr-log.md');
  if (!fs.existsSync(log)) {
    fs.writeFileSync(log, [
      '# 变更登记目录（CR log）',
      '',
      '> 一切变更（含日常 bugfix）动手前**先登记一条 CR**（`node cr/cr.mjs append "一句话描述" [#标签] [--status plan|doing|drop]`——自动取号/当日日期；详情 `get`；查询 `grep [head|detail] <词>`；欠账 `stats`），再动代码。',
      '> 本文件纯索引（append-only，永不手编）；状态/标签住 cr-meta.json（CLI 维护）；细节住 logs/cr-N.md（CR 只登记变更情报，规划类内容勿入）。',
      '',
      '## 目录',
      '',
      '',
    ].join('\n'));
    console.log('init 完成：' + crDir + '（新建台账）+ ' + skillDir);
    console.log('下一条登记号：cr-1');
  } else {
    console.log('init 完成：' + crDir + '（台账已存在，未触碰）+ ' + skillDir);
  }
}

function resolveTarget(p) {
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')) return p;
  return join(process.cwd(), p);
}

// —— append ————————————————————————————————————————
function cmdAppend(args) {
  const pos = [];
  let date = null, status = 'done';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--date') date = args[++i];
    else if (args[i] === '--status') {
      status = args[++i];
      if (!STATUSES.has(status)) die('--status 取值：' + [...STATUSES].join(' / '));
    } else pos.push(args[i]);
  }
  const isScope = (t) => /^#\S+$/.test(t);
  const isRef = (t) => /^→cr-\d+$/.test(t);
  const scopes = pos.filter(isScope);
  const refs = pos.filter(isRef).map((t) => Number(t.slice(4)));
  const desc = pos.filter((t) => !isScope(t) && !isRef(t)).join(' ').replace(/\s+/g, ' ').trim();
  if (!desc) die("append 缺描述：node cr/cr.mjs append '一句话描述' [#标签] [→cr-引用] [--status plan]");
  if (desc.includes('】')) die('描述不得包含「】」（条目行以 】 收尾）');
  if (desc.length > 200) console.error('警告：描述 ' + desc.length + ' 字（>200）——细节应迁 logs/cr-N.md，条目保持一句话');
  if (date != null && !validDate(date)) die('--date ' + date + ' 不是合法日历日 YYYY-MM-DD');
  withLock(() => {
    const text = normalizeEol(readLog());
    const p = parse(text);
    let next;
    try { next = assertInvariant(p) + 1; } catch (e) { return die(e.message); }
    const known = new Set(p.entries.map((e) => e.n));
    for (const r of refs) if (!known.has(r)) return die('→cr-' + r + ' 引用不存在，先确认目标号');
    appendLine(text, '- 【cr-' + next + ' ' + (date || today()) + ' ' + desc + '】');
    try { // 写后重验（append-only：尾部应恰为新增行）
      const after = assertInvariant(parse(fs.readFileSync(LOG, 'utf8')));
      if (after !== next) throw new Error('写后重验号不符（' + after + ' ≠ ' + next + '）');
    } catch (e) { return die('写后重验失败：' + e.message); }
    // 元数据（非缺省才落 meta——稀疏）
    if (status !== 'done' || scopes.length || refs.length) {
      const meta = readMeta();
      putMeta(meta, next, { status, scopes, refs });
      writeMeta(meta);
    }
    // 回执回显实际落盘的标签/引用：shell 吞参（PowerShell 未引号 #词 = 注释）
    // 在此可见——与传入意图不符即 shell 层丢参（cr-1566）
    const tail = [...scopes, ...refs.map((r) => '→cr-' + r)].join(' ');
    console.log('已登记 cr-' + next + '（' + (date || today()) + (status !== 'done' ? '，' + status : '') + '）'
      + (tail ? ' ' + tail : '')
      + (fs.existsSync(detailPath(next)) ? '（logs/cr-' + next + '.md 已在场——随批沉淀详情）' : ''));
  });
  const hint = pendingHint(pendingState({ write: true }));
  if (hint) console.log(hint);
}

// —— set ————————————————————————————————————————
// set <crN> [status] [#词…] [→cr-N…]：标签/引用增量合并（并集），status
// 可省（只补标签）。token 校验在锁外 fail-loud——旧版静默忽略 args[2+]，
// 「set N done '#a'」报成功而标签被丢；done 无标签 = 稀疏无记录 → 文件
// 字节不变（cr-1566）
function cmdSet(args) {
  const n = Number(String(args[0] || '').replace(/^cr-/i, ''));
  const usageSet = 'set 用法：node cr/cr.mjs set <crN> [plan|doing|done|drop] [#标签…] [→cr-引用…]';
  if (!(Number.isInteger(n) && n > 0)) die(usageSet);
  let status = null;
  const scopes = [], refs = [];
  for (const a of args.slice(1)) {
    if (STATUSES.has(a)) {
      if (status) die('set 只接受一个状态（' + status + ' / ' + a + '）');
      status = a;
    } else if (/^#\S+$/.test(a)) scopes.push(a);
    else if (/^→cr-\d+$/.test(a)) refs.push(Number(a.slice(4)));
    else die('set 不认识的参数：' + a + '\n' + usageSet);
  }
  if (!status && !scopes.length && !refs.length) die('set 缺操作（状态或标签/引用至少一项）\n' + usageSet);
  withLock(() => {
    const p = parse(readLog());
    const e = p.entries.find((x) => x.n === n);
    if (!e) return die('cr-' + n + ' 不存在');
    const known = new Set(p.entries.map((x) => x.n));
    for (const r of refs) if (!known.has(r)) return die('→cr-' + r + ' 引用不存在，先确认目标号');
    const meta = readMeta();
    const cur = metaOf(e, meta);
    const next = {
      status: status ?? cur.status,
      scopes: [...new Set([...cur.scopes, ...scopes])],
      refs: [...new Set([...cur.refs, ...refs])],
    };
    putMeta(meta, n, next);
    writeMeta(meta);
    // 回执如实：稀疏删除（done 无标签无引用 = 无记录）不谎称「已写 meta」
    const sparse = next.status === 'done' && !next.scopes.length && !next.refs.length;
    const tail = [...next.scopes, ...next.refs.map((r) => '→cr-' + r)].join(' ');
    console.log('cr-' + n + ' → ' + next.status
      + (sparse ? '（缺省态：无 meta 记录）' : '（cr-meta.json' + (tail ? '：' + tail : '') + '）'));
  });
  const hint = pendingHint(pendingState({ write: true }));
  if (hint) console.log(hint);
}

// —— get ————————————————————————————————————————
function cmdGet(args) {
  const nums = args.map((a) => Number(String(a).replace(/^cr-/i, ''))).filter(Number.isInteger);
  if (!nums.length) die('get 用法：node cr/cr.mjs get <crN> [crM …]');
  const p = parse(readLog());
  const meta = readMeta();
  for (const n of nums) {
    const e = p.entries.find((x) => x.n === n);
    if (!e) { console.log('cr-' + n + '：不存在'); continue; }
    const m = metaOf(e, meta);
    console.log(e.raw);
    const parts = ['  [' + m.status + ']'];
    if (m.scopes.length) parts.push(m.scopes.join(' '));
    if (m.refs.length) parts.push(m.refs.map((r) => '→cr-' + r).join(' '));
    console.log(parts.join(' '));
    const dp = detailPath(n);
    if (fs.existsSync(dp)) {
      console.log(fs.readFileSync(dp, 'utf8').replace(/\s+$/, ''));
      console.log('');
    }
  }
}

// —— grep ————————————————————————————————————————
function cmdGrep(args) {
  let face = 'head';
  if (args[0] === 'head' || args[0] === 'detail') { face = args.shift(); }
  const words = [];
  let limitN = 15, oneline = false, status = null, id = null, scope = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-n') limitN = Number(args[++i]) || 15;
    else if (args[i] === '--oneline') oneline = true;
    else if (args[i] === '--status') status = args[++i];
    else if (args[i] === '--id') id = Number(String(args[++i]).replace(/^cr-/i, ''));
    else if (args[i] === '--scope') scope = args[++i];
    else words.push(args[i].toLowerCase());
  }
  if (status && !STATUSES.has(status)) die('--status 取值：' + [...STATUSES].join(' / '));
  if (!words.length && !status && !id && !scope) die('grep 缺条件：node cr/cr.mjs grep [head|detail] <词>... [--status S] [--id cr-N] [--scope #x] [-n N] [--oneline]');
  const p = parse(readLog());
  const meta = readMeta();
  const lc = (s) => s.toLowerCase();
  const dimOk = (e) => {
    const m = metaOf(e, meta);
    if (status && m.status !== status) return false;
    if (id && e.n !== id) return false;
    if (scope && !m.scopes.includes(scope)) return false;
    return true;
  };
  if (!words.length) { // 纯维度过滤
    printEntries(p.entries.filter(dimOk), meta, limitN, oneline);
    return;
  }
  if (face === 'head') {
    printEntries(p.entries.filter((e) => dimOk(e) && words.every((w) => lc(e.desc).includes(w))), meta, limitN, oneline);
    return;
  }
  // detail 面：索引命中 ∨ 详情文件命中（多词可跨面分布——按条目聚合后 AND）
  const hits = [];
  const detailContrib = new Set();
  for (const e of p.entries) {
    if (!dimOk(e)) continue;
    const inHead = words.every((w) => lc(e.desc).includes(w));
    const dp = detailPath(e.n);
    let inDetail = false;
    if (fs.existsSync(dp)) {
      const detail = lc(fs.readFileSync(dp, 'utf8'));
      inDetail = words.every((w) => lc(e.desc).includes(w) || detail.includes(w));
    }
    if (inHead || inDetail) {
      hits.push(e);
      if (!inHead) detailContrib.add(e.n);
    }
  }
  printEntries(hits, meta, limitN, oneline);
  const lines = [];
  for (const e of hits) {
    if (!detailContrib.has(e.n)) continue;
    const detail = fs.readFileSync(detailPath(e.n), 'utf8').split(/\r?\n/);
    detail.forEach((l, i) => {
      if (words.some((w) => lc(l).includes(w))) lines.push('cr-' + e.n + ' · logs/cr-' + e.n + '.md:' + (i + 1) + '  ' + l.trim().slice(0, 120));
    });
  }
  if (lines.length) {
    console.log('');
    console.log('详情命中行：');
    for (const l of lines.slice(0, 20)) console.log('  ' + l);
    if (lines.length > 20) console.log('  （…共 ' + lines.length + ' 行，仅示前 20）');
  }
}

function printEntries(entries, meta, limitN, oneline) {
  if (!entries.length) {
    console.log('（无命中）');
    return;
  }
  const shown = entries.slice(-limitN).reverse();
  for (const e of shown) {
    const m = metaOf(e, meta);
    const tail = m.status !== 'done' || m.scopes.length || m.refs.length
      ? ' {' + [m.status !== 'done' ? m.status : '', ...m.scopes, ...m.refs.map((r) => '→cr-' + r)].filter(Boolean).join('|') + '}'
      : '';
    console.log(e.raw.replace(/】(\{[^}]*\})?$/, '】') + tail);
    if (!oneline) {
      const dp = detailPath(e.n);
      if (fs.existsSync(dp)) console.log('  详情：logs/cr-' + e.n + '.md');
    }
  }
  if (entries.length > shown.length) console.log('（命中 ' + entries.length + ' 条，仅示最新 ' + shown.length + ' 条——-n N 调整）');
}

// —— stats ————————————————————————————————————————
function cmdStats() {
  const p = parse(readLog());
  const meta = readMeta();
  const byStatus = { plan: 0, doing: 0, done: 0, drop: 0 };
  const byDay = {};
  const open = [];
  let withDetail = 0;
  for (const e of p.entries) {
    const s = statusOf(e, meta);
    byStatus[s]++;
    byDay[e.date] = (byDay[e.date] || 0) + 1;
    if (fs.existsSync(detailPath(e.n))) withDetail++;
    if (s === 'plan' || s === 'doing') open.push(e);
  }
  console.log('总计 ' + p.entries.length + ' 条（详情 ' + withDetail + '）：done ' + byStatus.done + ' / doing ' + byStatus.doing + ' / plan ' + byStatus.plan + ' / drop ' + byStatus.drop);
  const days = Object.keys(byDay).sort().slice(-14);
  console.log('近 14 活跃日：' + days.map((d) => d.slice(5) + ':' + byDay[d]).join('  '));
  if (open.length) {
    console.log('欠账清单（plan/doing）：');
    for (const e of open) console.log('  cr-' + e.n + ' ' + statusOf(e, meta).padEnd(5) + ' ' + e.desc.slice(0, 60) + (e.desc.length > 60 ? '…' : ''));
  } else console.log('欠账清单：空');
}

// —— git 提交 / 台账待提交状态 ————————————————————————
// git commit（index.lock 竞态重试一次——并行会话同一工作树）；失败透出 stderr，
// 成功回短 sha。只走 pathspec：不动其他已暂存内容（commit / ledger 共用）。
function gitCommit(msgArgs, paths) {
  const gitArgs = ['commit', '-q', ...msgArgs, '--', ...paths];
  let r;
  for (let attempt = 0; ; attempt++) {
    r = spawnSync('git', gitArgs, { encoding: 'utf8' });
    if (r.status === 0 || attempt >= 1 || !/index\.lock/.test(r.stderr || '')) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }
  if (r.status !== 0) return die((r.stderr || r.stdout || '').trim() || 'git commit 失败（exit ' + r.status + '）');
  return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
}

function gitIn(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

// 未提交行 = 工作树 cr-log.md 相对 HEAD 新增的条目行（未入库 = 全部条目，首笔）；
// meta 脏 = cr-meta.json 与 HEAD 有差或未入库。批龄起点住 cr-pending.since：
// 索引行只有日期没有时刻，批龄只能从工具观察点起算——写命令（append / set /
// commit / ledger）首次见到非空待提交集即写 now，读命令（check）不写（cr-1136
// 守门零写副作用），标记缺席按 0 起算（首笔最多多等一个 H）。
function pendingState({ write = false } = {}) {
  const tracked = gitIn(['ls-files', '--error-unmatch', LOG]) != null;
  const diff = tracked ? gitIn(['diff', 'HEAD', '--', LOG]) : null;
  if (tracked && diff == null) return { git: false, lines: [], metaDirty: false, since: null, ageH: 0 };
  const lines = tracked
    ? [...diff.matchAll(/^\+- 【cr-(\d+) /gm)].map((m) => Number(m[1]))
    : parse(readLog()).entries.map((e) => e.n);
  const metaTracked = gitIn(['ls-files', '--error-unmatch', META]) != null;
  const metaDirty = !metaTracked
    ? fs.existsSync(META)
    : (gitIn(['diff', 'HEAD', '--name-only', '--', META]) || '').trim().length > 0;
  let since = null;
  try { since = Number(fs.readFileSync(PENDING, 'utf8').trim()) || null; } catch { /* 缺席 = 批龄未知 */ }
  if (lines.length || metaDirty) {
    if (since == null && write) { fs.writeFileSync(PENDING, String(Date.now())); since = Date.now(); }
  } else if (since != null) {
    if (write) { try { fs.rmSync(PENDING); } catch {} } // 待提交集清空（含他方手工提交）→ 标记退场
    since = null;
  }
  return { git: true, lines, metaDirty, since, ageH: since == null ? 0 : (Date.now() - since) / 3_600_000 };
}

function fmtAge(h) {
  return h < 1 ? Math.round(h * 60) + 'm' : h.toFixed(1) + 'h';
}

function pendingDesc(ps) {
  if (!ps.lines.length) return 'meta 变更';
  return ps.lines.length + ' 条' + (ps.metaDirty ? ' + meta' : '');
}

function pendingHint(ps) {
  if (!ps.git || (!ps.lines.length && !ps.metaDirty)) return null;
  const aged = ps.since != null && ps.ageH >= LEDGER_MAX_AGE_H;
  return '台账未提交 ' + pendingDesc(ps) + '，批龄 ' + (ps.since == null ? '未知' : fmtAge(ps.ageH))
    + (aged ? '——已到龄，跑 node cr/cr.mjs ledger' : '（到 ' + LEDGER_MAX_AGE_H + 'h 由任一会话 cr 调用触发提交；立即提交 ledger --force）');
}
// —— commit（v3.5 cr-2045）——————————————————————————————————
// 把提交纪律机械化：subject 一行（索引行描述 → 类型前缀 + 本号）、body 指向详情、
// pathspec 提交只带点名路径（共享工作树下无视其他已暂存内容——子 Agent / 多会话
// 并行的安全形态）、台账文件拒入（攒批独立 chore）。不碰 meta：commit ≠ 收口。
const TYPE_RE = /^(feat|fix|docs|refactor|chore|test|perf|style|build|ci)(\([^)]*\))?:\s*/;
const SUBJECT_MAX = 100;
const LEDGER_RE = /(^|[\\/])(cr-log\.md|cr-meta\.json)$/;

function cmdCommit(args) {
  const usageCommit = 'commit 用法：node cr/cr.mjs commit <crN> [--type feat|fix|docs|refactor|chore|test|…] [--scope 域] -- <paths>…'
    + '\n  （paths 必填、不得含 cr-log.md / cr-meta.json——台账攒批独立 chore 提交；只带点名路径，不动其他已暂存内容；新文件先 git add）';
  const sep = args.indexOf('--');
  const head = sep < 0 ? args : args.slice(0, sep);
  const paths = sep < 0 ? [] : args.slice(sep + 1);
  let n = null, type = null, scope = null;
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '--type') type = head[++i];
    else if (a === '--scope') scope = head[++i];
    else if (/^(cr-)?\d+$/i.test(a)) n = Number(a.replace(/^cr-/i, ''));
    else return die('commit 不认识的参数：' + a + '\n' + usageCommit);
  }
  if (n == null || !paths.length) return die(usageCommit);
  const ledger = paths.filter((p) => LEDGER_RE.test(p));
  if (ledger.length) return die('commit 不收台账文件（' + ledger.join(' ') + '）——攒批独立 chore 提交');
  const e = parse(readLog()).entries.find((x) => x.n === n);
  if (!e) return die('cr-' + n + ' 不存在');
  const m = TYPE_RE.exec(e.desc);
  if (m && type && type !== m[1]) return die('描述已带类型前缀 ' + m[1] + '，与 --type ' + type + ' 冲突');
  if (m && scope && m[2]) return die('描述已带域 ' + m[2] + '，与 --scope 冲突');
  const t = m ? m[1] : type;
  if (!t) return die('描述无类型前缀，需 --type（feat|fix|docs|refactor|chore|test…）\n' + usageCommit);
  if (!/^[a-z][a-z-]*$/.test(t)) return die('--type 只收小写词：' + t);
  const prefix = t + (m?.[2] || (scope ? '(' + scope + ')' : '')) + ':';
  const rest = m ? e.desc.slice(m[0].length) : e.desc;
  // 保证 subject 含本号（反向索引靠它）；描述已自带则不重复插
  const tag = 'cr-' + n;
  const subject = prefix + ' ' + (new RegExp('cr-' + n + '(?!\\d)').test(rest) ? rest : tag + ' ' + rest);
  const cut = subject.length > SUBJECT_MAX ? subject.slice(0, SUBJECT_MAX - 1) + '…' : null;
  const dp = detailPath(n);
  const body = [cut ? e.desc : '', fs.existsSync(dp) ? '详情 cr/logs/' + tag + '.md' : ''].filter(Boolean).join('\n\n');
  const sha = gitCommit(['-m', cut || subject, ...(body ? ['-m', body] : [])], paths);
  console.log('已提交 ' + sha + '：' + (cut || subject) + (cut ? '（截 ' + SUBJECT_MAX + ' 字，全文进 body）' : ''));
  // 共享 index 感知：点名之外仍有已暂存内容 → 提示（不带入、不丢弃）
  const staged = spawnSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' }).stdout.trim();
  if (staged) console.log('未带入（仍在暂存区，按各自 CR 另提）：' + staged.split(/\r?\n/).join(' '));
  const hint = pendingHint(pendingState({ write: true }));
  if (hint) console.log(hint);
}

// —— ledger（v3.6 cr-2046）—————————————————————————————————
// 台账提交门：最老未提交行批龄 ≥ --max-age H（缺省 4h）或条数 ≥ --min N 才提交，
// --force 无条件。模拟实测（近 31 天 610 行）：逐 CR 提交 242 次/月；批龄 ≥ 4h
// → ≈ 70 次/月、平均滞留 7h、p90 13h——条数阈值给不了滞留上界，固定钟点
// 间隔与年龄触发重合却要 timer，日边界 p90 27h 过粗。只带两台账文件。
function cmdLedger(args) {
  const usageLedger = 'ledger 用法：node cr/cr.mjs ledger [--max-age H] [--min N] [--force]\n'
    + '  （台账提交门：批龄 ≥ H（缺省 ' + LEDGER_MAX_AGE_H + 'h）或条数 ≥ N 才提交；--force 无条件；只带 cr-log.md / cr-meta.json，不动其他已暂存内容）';
  let maxAge = LEDGER_MAX_AGE_H, min = null, force = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--max-age') { maxAge = Number(args[++i]); if (!(maxAge > 0)) return die('--max-age 须为正数（小时）'); }
    else if (a === '--min') { min = Number(args[++i]); if (!(Number.isInteger(min) && min > 0)) return die('--min 须为正整数'); }
    else if (a === '--force') force = true;
    else return die('ledger 不认识的参数：' + a + '\n' + usageLedger);
  }
  const ps = pendingState({ write: true });
  if (!ps.git) return die('ledger 需要 git 仓库（cr/ 所在项目）');
  if (!ps.lines.length && !ps.metaDirty) return console.log('台账无未提交变更');
  const state = '未提交 ' + pendingDesc(ps) + '，批龄 ' + fmtAge(ps.ageH);
  const why = [];
  if (force) why.push('--force');
  if (min != null && ps.lines.length >= min) why.push(ps.lines.length + ' 条 ≥ --min ' + min);
  if (ps.ageH >= maxAge) why.push('批龄 ' + fmtAge(ps.ageH) + ' ≥ ' + maxAge + 'h');
  if (!why.length) return console.log('未到阈值：' + state + '（阈值 ' + maxAge + 'h' + (min != null ? ' / ' + min + ' 条' : '') + '）');
  const nums = ps.lines.slice().sort((a, b) => a - b);
  const range = nums.length
    ? 'cr-' + nums[0] + (nums.length > 1 ? '..cr-' + nums[nums.length - 1] : '') + '（' + nums.length + ' 条' + (ps.metaDirty ? ' + meta' : '') + '）'
    : 'meta 状态/标签同步';
  // 未入库（首笔）：pathspec 提交收不了未跟踪文件，先 add 这两个
  if (gitIn(['ls-files', '--error-unmatch', LOG]) == null) spawnSync('git', ['add', '--', LOG]);
  if (ps.metaDirty && gitIn(['ls-files', '--error-unmatch', META]) == null) spawnSync('git', ['add', '--', META]);
  const paths = [LOG, ...(ps.metaDirty ? [META] : [])];
  const sha = gitCommit(['-m', 'chore(cr): 台账 ' + range], paths);
  try { fs.rmSync(PENDING); } catch {} // 批已入库，标记退场
  console.log('已提交 ' + sha + '：chore(cr): 台账 ' + range + '  [' + why.join('；') + ']');
}
// —— selftest ————————————————————————————————————————
function cmdSelftest() {
  const dir = join(HOME, '..', 'sandbox', 'cr-selftest-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const home = join(dir, 'proj');
  const self = fileURLToPath(import.meta.url);
  const run = (a, env) => execFileSync(process.execPath, [self, ...a], { encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  const failures = [];
  const t = (name, fn) => {
    try { fn(); console.log('  ✓ ' + name); } catch (e) { failures.push(name + '：' + e.message); }
  };
  const henv = () => ({ CR_HOME: join(home, 'cr') });
  const logText = () => fs.readFileSync(join(home, 'cr', 'cr-log.md'), 'utf8');
  const metaText = () => fs.readFileSync(join(home, 'cr', 'cr-meta.json'), 'utf8');
  try {
    // init：全新项目闭环
    run(['init', home]);
    if (!fs.existsSync(join(home, 'cr', 'cr.mjs'))) throw new Error('init 未落 cr/cr.mjs');
    if (!fs.existsSync(join(home, 'cr', 'cr-log.md'))) throw new Error('init 未建台账');
    if (!fs.existsSync(join(home, 'cr', 'skill', 'SKILL.md'))) throw new Error('init 未落 cr/skill（自包含面）');
    if (!fs.existsSync(join(home, '.dsh', 'skills', 'cr', 'SKILL.md'))) throw new Error('init 未复制 skill');
    t('init 全新项目', () => {});
    // append 首条 + meta 落盘
    const out1 = run(['append', 'selftest 条目', '#selftest', '--status', 'plan'], henv());
    if (!/已登记 cr-1（.*，plan）/.test(out1)) throw new Error('append 首条输出异常：' + out1.trim());
    if (!/#selftest/.test(out1)) throw new Error('append 回执未回显标签（shell 吞参不可见）：' + out1.trim());
    if (!/^- 【cr-1 \S+ selftest 条目】$/m.test(logText())) throw new Error('索引行不纯净（含尾部块或形态不符）');
    const meta1 = JSON.parse(metaText());
    const m1 = meta1.entries?.['1'];
    if (m1?.status !== 'plan' || !m1?.scopes?.includes('#selftest')) throw new Error('meta 未落盘：' + metaText());
    t('append 索引纯净 + meta 落盘', () => {});
    // append 第二条：无元数据 = meta 无记录（稀疏）
    run(['append', '第二条 无标签'], henv());
    if (JSON.parse(metaText()).entries?.['2']) throw new Error('缺省 done 不应占 meta 记录');
    t('meta 稀疏（缺省不落盘）', () => {});
    // set：只改 meta，索引字节不变
    const before = logText();
    run(['set', '1', 'doing'], henv());
    if (logText() !== before) throw new Error('set 动了索引（append-only 破坏）');
    if (JSON.parse(metaText()).entries?.['1']?.status !== 'doing') throw new Error('set 未写 meta');
    t('set 只改 meta 不动索引', () => {});
    // get：索引 + meta + 详情聚合
    fs.writeFileSync(join(home, 'cr', 'logs', 'cr-1.md'), '# cr-1 详情\n\n动机：selftest。\n');
    const outG = run(['get', '1'], henv());
    if (!outG.includes('selftest 条目') || !outG.includes('[doing]') || !outG.includes('#selftest') || !outG.includes('动机：selftest')) throw new Error('get 未聚合：' + outG.trim());
    t('get 索引+meta+详情聚合', () => {});
    // grep head / detail + 维度过滤（走 meta）
    if (!run(['grep', 'head', 'selftest'], henv()).includes('cr-1')) throw new Error('grep head 未命中');
    if (!run(['grep', 'detail', '动机'], henv()).includes('cr-1')) throw new Error('grep detail 未命中详情');
    if (run(['grep', 'head', '动机'], henv()).includes('cr-1')) throw new Error('grep head 误命中详情词');
    if (!run(['grep', '--status', 'doing'], henv()).includes('cr-1')) throw new Error('grep 维度过滤（meta）失效');
    t('grep head/detail 双面 + meta 维度', () => {});
    // stats：欠账清单
    if (!run(['stats'], henv()).includes('cr-1')) throw new Error('stats 欠账未列出');
    t('stats 欠账清单', () => {});
    // legacy 行内块兼容读：手工注入后 grep 维度仍命中
    fs.appendFileSync(join(home, 'cr', 'cr-log.md'), '- 【cr-3 2026-11-13 legacy 块兼容读验证】{plan|#legacy}\n');
    if (!run(['grep', '--status', 'plan'], henv()).includes('cr-3')) throw new Error('legacy 行内块未被兼容读');
    t('legacy 行内块兼容读', () => {});
    // set 标签/引用后补（cr-1566）：done+标签保留记录；只补标签状态不变；
    // 非法 token / 无操作 / 双状态 fail-loud；缺省态回执如实；锁内 die 不泄漏锁
    run(['set', '1', 'done', '#added', '→cr-2'], henv());
    const mT = JSON.parse(metaText()).entries?.['1'];
    if (mT?.status !== 'done' || !mT.scopes.includes('#added') || !mT.refs.includes(2)) throw new Error('set 增量标签/引用未落盘：' + metaText());
    if (!run(['set', '1', '#more'], henv()).includes('cr-1 → done（cr-meta.json：#selftest #added #more')) throw new Error('set 只补标签：状态应不变、标签并集、回执回显');
    const dies = (a) => { try { run(a, henv()); return false; } catch { return true; } };
    if (!dies(['set', '1', 'done', 'bogus'])) throw new Error('set 应拒绝非法 token（静默吞参 = 报成功不落盘）');
    if (!dies(['set', '1'])) throw new Error('set 无操作应拒绝');
    if (!dies(['set', '1', 'done', 'doing'])) throw new Error('set 双状态应拒绝');
    if (!run(['set', '2', 'done'], henv()).includes('cr-2 → done（缺省态：无 meta 记录）')) throw new Error('set 缺省态回执应如实');
    if (JSON.parse(metaText()).entries?.['2']) throw new Error('缺省态不应占 meta 记录');
    dies(['set', '999', 'done']);
    run(['set', '1', 'done', '#added'], henv()); // 紧随锁内 die 的调用不应误报「锁不可得」
    t('set 增量标签/引用 + fail-loud + 缺省态回执 + 锁不泄漏', () => {});
    // init 幂等：台账不碰
    run(['init', home]);
    if (!logText().includes('selftest 条目')) throw new Error('重跑 init 触碰了台账');
    t('init 幂等（产物不碰）', () => {});
    // commit 子命令（v3.5）：subject 拼接 / 前缀复用 / 截断 / pathspec 隔离 / 台账拒入 / 无路径拒
    const gitH = (a) => execFileSync('git', a, { cwd: home, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    gitH(['init', '-q']);
    gitH(['config', 'user.email', 'selftest@local']);
    gitH(['config', 'user.name', 'selftest']);
    gitH(['config', 'core.autocrlf', 'false']);
    fs.writeFileSync(join(home, 'a.txt'), 'a');
    fs.writeFileSync(join(home, 'b.txt'), 'b');
    gitH(['add', '.']);
    gitH(['commit', '-qm', 'init']);
    const runIn = (a) => execFileSync(process.execPath, [self, ...a], { encoding: 'utf8', cwd: home, env: henv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const diesIn = (a, re) => { try { runIn(a); return false; } catch (e) { return re.test(String(e.stderr || '') + String(e.message || '')); } };
    if (!diesIn(['commit', '1', '--', 'a.txt'], /--type/)) throw new Error('commit 无类型前缀应要求 --type');
    fs.appendFileSync(join(home, 'a.txt'), 'a2');
    runIn(['commit', '1', '--type', 'fix', '--scope', 'ui', '--', 'a.txt']);
    const s1 = gitH(['log', '-1', '--format=%s']).trim();
    if (s1 !== 'fix(ui): cr-1 selftest 条目') throw new Error('subject 拼接异常：' + s1);
    if (!gitH(['log', '-1', '--format=%b']).includes('详情 cr/logs/cr-1.md')) throw new Error('body 缺详情指针');
    // 已暂存的 b.txt 不带入：仍留在暂存区 + 回执提示
    fs.appendFileSync(join(home, 'b.txt'), 'b2');
    gitH(['add', 'b.txt']);
    fs.appendFileSync(join(home, 'a.txt'), 'a3');
    const outC2 = runIn(['commit', '1', '--type', 'fix', '--', 'a.txt']);
    const staged = gitH(['diff', '--cached', '--name-only']).trim();
    if (staged !== 'b.txt') throw new Error('pathspec 提交吞了暂存区其他路径：' + staged);
    if (!/未带入/.test(outC2)) throw new Error('commit 未提示未带入的暂存路径：' + outC2);
    if (!diesIn(['commit', '1', '--type', 'fix', '--', 'cr/cr-log.md'], /攒批/)) throw new Error('commit 应拒绝台账文件');
    if (!diesIn(['commit', '1', '--type', 'fix'], /--/)) throw new Error('commit 无路径应拒绝');
    if (!diesIn(['commit', '999', '--type', 'fix', '--', 'a.txt'], /不存在/)) throw new Error('commit 不存在的号应拒绝');
    // 描述自带类型前缀 → 复用并插入本号；超长截 100 + body 带全文（新条目 = cr-4）
    run(['append', 'fix(webui): ' + '长'.repeat(150)], henv());
    if (!diesIn(['commit', '4', '--type', 'feat', '--', 'a.txt'], /冲突/)) throw new Error('描述自带前缀时 --type 冲突未拒');
    fs.appendFileSync(join(home, 'a.txt'), 'a4');
    runIn(['commit', '4', '--', 'a.txt']);
    const s4 = gitH(['log', '-1', '--format=%s']).trim();
    if (!s4.startsWith('fix(webui): cr-4 长') || s4.length > 100 || !s4.endsWith('…')) throw new Error('前缀复用/截断异常（' + s4.length + '）：' + s4);
    if (!gitH(['log', '-1', '--format=%b']).includes('长'.repeat(150))) throw new Error('截断后 body 应带全文');
    t('commit 子命令：拼接 / 前缀复用 / 截断 / pathspec 隔离 / 台账拒入', () => {});
    // ledger 子命令（v3.6）：阈值门 / 批龄标记（回拨到龄）/ 条数触发 / --force / meta-only / 回执提示
    const marker = join(home, 'cr', 'cr-pending.since');
    if (!fs.existsSync(marker)) throw new Error('append 未建批龄标记');
    const headBefore = gitH(['rev-parse', '--short', 'HEAD']).trim();
    const outL0 = runIn(['ledger', '--max-age', '4']);
    if (!/未到阈值：未提交 1 条，批龄/.test(outL0)) throw new Error('ledger 未到阈值应不提交：' + outL0);
    if (gitH(['rev-parse', '--short', 'HEAD']).trim() !== headBefore) throw new Error('未到阈值却提交了');
    fs.writeFileSync(marker, String(Date.now() - 5 * 3600_000)); // 回拨 5h → 到龄
    const outL1 = runIn(['ledger']);
    if (!/已提交 [0-9a-f]+：chore\(cr\): 台账 cr-4（1 条）  \[批龄 [\d.]+h ≥ 4h\]/.test(outL1)) throw new Error('到龄提交异常：' + outL1);
    if (fs.existsSync(marker)) throw new Error('提交后批龄标记未退场');
    if (gitH(['diff', 'HEAD', '--name-only', '--', 'cr/cr-log.md', 'cr/cr-meta.json']).trim() !== '') throw new Error('台账提交后仍有差异');
    if (gitH(['diff', '--cached', '--name-only']).trim() !== 'b.txt') throw new Error('台账提交动了其他暂存路径');
    runIn(['append', '第五条']);
    runIn(['append', '第六条']);
    if (!/未到阈值：未提交 2 条/.test(runIn(['ledger', '--min', '3', '--max-age', '999']))) throw new Error('条数不足应不提交');
    runIn(['append', '第七条']);
    if (!/台账 cr-5\.\.cr-7（3 条）  \[3 条 ≥ --min 3\]/.test(runIn(['ledger', '--min', '3', '--max-age', '999']))) throw new Error('条数触发异常');
    const outA = runIn(['append', '第八条']);
    if (!/台账未提交 1 条，批龄/.test(outA)) throw new Error('append 回执缺待提交提示：' + outA);
    if (!/台账 cr-8（1 条）  \[--force\]/.test(runIn(['ledger', '--force', '--max-age', '999']))) throw new Error('--force 提交异常');
    runIn(['set', '8', 'doing']);
    if (!/台账 meta 状态\/标签同步  \[--force\]/.test(runIn(['ledger', '--force', '--max-age', '999']))) throw new Error('meta-only 提交异常');
    if (!/台账无未提交变更/.test(runIn(['ledger', '--force']))) throw new Error('无变更应如实回执');
    t('ledger 子命令：阈值门 / 批龄回拨 / 条数触发 / --force / meta-only / 回执提示 / 标记退场', () => {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (failures.length) return die('selftest 失败：\n  ' + failures.join('\n  '));
  console.log('selftest 全绿（init/append 纯净+meta+回显/稀疏/set 隔离+标签后补+fail-loud+锁不泄漏/get 聚合/grep 双面+meta/legacy 兼容/幂等/commit 拼接+前缀复用+截断+pathspec 隔离+台账拒入/ledger 阈值门+批龄+条数+force+meta-only+标记退场）');
}

function usage() {
  console.log([
    '用法（CR_HOME 环境变量可覆盖 cr/ 根寻址）：',
    "  node cr/cr.mjs init [目标项目路径]          落地 cr/（工具+skill；重跑=升级）",
    "  node cr/cr.mjs append '一句话描述' ['#标签…'] ['→cr-引用…'] [--status plan|doing|done|drop] [--date YYYY-MM-DD]",
    '  node cr/cr.mjs get <crN> [crM …]           取索引行 + meta + logs/cr-N.md 详情',
    "  node cr/cr.mjs set <crN> [plan|doing|done|drop] ['#标签…'] ['→cr-引用…']   （标签/引用增量合并，状态可省；只改 cr-meta.json，不动索引）",
    '  （#标签 一律加引号：PowerShell 把未引号 #词 当注释，连带其后参数全丢）',
    '  node cr/cr.mjs grep [head|detail] <词>... [--status S] [--id cr-N] [--scope #x] [-n N] [--oneline]',
    '  node cr/cr.mjs stats                       计数面 + plan/doing 欠账清单',
    "  node cr/cr.mjs commit <crN> [--type T] [--scope S] -- <paths>…   提交：subject 一行自动拼 + pathspec 只带点名路径（新文件先 git add）",
    "  node cr/cr.mjs ledger [--max-age H] [--min N] [--force]   台账提交门：批龄 ≥ 4h（或 ≥ N 条）才提交；--force 无条件",
    '  node cr/cr.mjs selftest                    sandbox 临时 cr/ 命令面自测',
    'cr-log.md = 纯索引（append-only）；cr-meta.json = 元数据（CLI 维护）；logs/ = 详情正本。',
  ].join('\n'));
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'init') cmdInit(rest);
else if (cmd === 'append') cmdAppend(rest);
else if (cmd === 'set') cmdSet(rest);
else if (cmd === 'get') cmdGet(rest);
else if (cmd === 'grep') cmdGrep(rest);
else if (cmd === 'stats') cmdStats(rest);
else if (cmd === 'commit') cmdCommit(rest);
else if (cmd === 'ledger') cmdLedger(rest);
else if (cmd === 'selftest') cmdSelftest();
else usage();
