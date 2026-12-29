// ============================================================
// reader.ts —— 账本读面（宿主 webui 只读投影 / 回放；壳侧 run 前重读）
//
// viewer 投影内建于行协议：agent_id === viewer → assistant 视角，
// 否则 user/对端视角（own/peer 投影通例）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { type LedgerRow, type LedgerHeader, type JournalLine, type JournalStep, type JournalInject, type JournalToolResult, type ProjectedStep } from './records.ts';
import type { LlmMessage } from 'ac-llm';
import { readTailLines } from 'ac-core-utils'; // 文件级尾读原语（ac-core-utils 内实现）
import { conversationDirs } from 'ac-ledger-core'; // 会话键 → 全域目录（判定者读面同枚举）

interface ReadResult {
  header: LedgerHeader | null;
  rows: LedgerRow[];
}

/** 归档段文件清单（archive/history_N.jsonl〔.gz〕，段序 = 代序——history_1 最早）；
 *  无归档目录 = 空。readArchiveRows / searchLedgerText 共用的枚举单源。 */
function listArchiveSegments(dir: string): string[] {
  const archiveDir = path.join(dir, 'archive');
  let names: string[];
  try {
    names = fs.readdirSync(archiveDir);
  } catch {
    return []; // 无归档段
  }
  return names
    .map((n) => ({ n, m: /^history_(\d+)\.jsonl(\.gz)?$/.exec(n) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => x.m !== null)
    .sort((a, b) => Number(a.m[1]!) - Number(b.m[1]!))
    .map((x) => path.join(archiveDir, x.n));
}

/** 单文件字节（.gz 段同步解压）；缺席 / 撕裂 / 损坏 = null（段不可变，损坏即历史事故）。
 *  回 Buffer 不回文本：消费方先做字节级预筛，只为命中文件付 UTF-8 解码。 */
function readFileMaybeGz(file: string): Buffer | null {
  try {
    const buf = fs.readFileSync(file);
    return file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf;
  } catch {
    return null;
  }
}

/**
 * 读归档段行（archive/history_N.jsonl〔.gz〕——compact 物理回收
 * 搬走的原行，按段序拼接；格式与主日志同形，可直接过 domainFactsOf）。
 * 段内无 session-header（头行永留主日志）；坏行跳过（readLedger 同款防御）。
 * 仅 webui 展示投影消费——LLM 回放路径不读（归档 = 从模型上下文移出，
 * 并入即回放重新膨胀）。
 */
export function readArchiveRows(dir: string): LedgerRow[] {
  const out: LedgerRow[] = [];
  for (const file of listArchiveSegments(dir)) {
    const buf = readFileMaybeGz(file);
    if (buf === null) continue; // 撕裂/损坏段跳过（下一段照常）
    const text = buf.toString('utf-8');
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed = JSON.parse(line) as { type?: string };
        if (parsed.type === 'session-header') continue;
        out.push(parsed as LedgerRow);
      } catch { /* 撕裂行跳过 */ }
    }
  }
  return out;
}

/** 头行读取缓冲上限（participants 名册远小于此；超长即判非头行——判据面回落 null） */
const HEADER_READ_MAX = 64 * 1024;

/** 只读账本头行（messages.jsonl 首行；文件缺席 / 首行非 session-header = null）。
 *  高频判据面（用户会话判定 / 未读轴门控）要的是 participants 名册，不读
 *  全量行——readLedger 整文件读在大会话上是 MB 级。 */
export function readLedgerHeader(dir: string): LedgerHeader | null {
  let fd: number;
  try {
    fd = fs.openSync(path.join(dir, 'messages.jsonl'), 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.allocUnsafe(HEADER_READ_MAX);
    const n = fs.readSync(fd, buf, 0, HEADER_READ_MAX, 0);
    const text = buf.subarray(0, n).toString('utf8');
    const nl = text.indexOf('\n');
    const line = (nl === -1 ? text : text.slice(0, nl)).trim();
    if (line === '') return null;
    try {
      const parsed = JSON.parse(line) as { type?: string };
      return parsed.type === 'session-header' ? parsed as LedgerHeader : null;
    } catch {
      return null;
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** 读全量账本行（messages.jsonl；目录缺席 = 空账本） */
export function readLedger(dir: string): ReadResult {
  const file = path.join(dir, 'messages.jsonl');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch {
    return { header: null, rows: [] };
  }
  let header: LedgerHeader | null = null;
  const rows: LedgerRow[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // 撕裂行跳过（append+fsync 下不该出现；防御读）
    }
    if ((parsed as { type?: string }).type === 'session-header') {
      header = parsed as LedgerHeader;
      continue;
    }
    // 存量行可能缺 message_id/timestamp（role/content/agent_id/uuid 裸行）
    // ——读侧不突变行形状（所有读面共用），消费容错归 projectUserReplay
    // 判别面（idKeyOf / 可选链守卫）。
    rows.push(parsed as LedgerRow);
  }
  return { header, rows };
}

/**
 * 尾读账本行：messages.jsonl 末尾至多 maxBytes 字节里的完整行（文件
 * 级尾读 = ac-core-utils readTailLines）。消费方 = 近窗计数类读面（群节奏行按
 * 小时数帖）：窗外的行无需物化，整文件读在 MB 级账本上是纯浪费。目录缺席 = 空。
 */
export function readLedgerTail(dir: string, maxBytes: number): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const line of readTailLines(path.join(dir, 'messages.jsonl'), maxBytes)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // 撕裂行跳过（readLedger 同款防御）
    }
    if ((parsed as { type?: string }).type === 'session-header') continue;
    rows.push(parsed as LedgerRow);
  }
  return rows;
}


/** 行类型判别（读侧路由——readJournal 读过滤私有） */
function journalLineType(line: string): 'step' | 'inject' | 'tool-result' | 'settled' | null {
  const t = line.trimStart();
  if (t.startsWith('{"type":"journal-step"')) return 'step';
  if (t.startsWith('{"type":"journal-inject"')) return 'inject';
  if (t.startsWith('{"type":"journal-tool-result"')) return 'tool-result';
  if (t.startsWith('{"type":"journal-settled"')) return 'settled';
  return null;
}

/** 读 journal 全量（partials.jsonl；缺席 = 空） */
export function readJournal(dir: string): JournalLine[] {
  const file = path.join(dir, 'journal', 'partials.jsonl');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch {
    return [];
  }
  const out: JournalLine[] = [];
  for (const line of text.split('\n')) {
    if (journalLineType(line) === null) continue;
    try {
      out.push(JSON.parse(line) as JournalLine);
    } catch {
      // 撕裂行跳过
    }
  }
  return out;
}

/**
 * 读子调用永久档案（subcalls.jsonl；缺席 = 空）。
 * 行 = journal-tool-result 补行原样（subcall:true + name/arguments/result）。
 */
export function readSubcalls(dir: string): JournalToolResult[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, 'subcalls.jsonl'), 'utf-8');
  } catch {
    return [];
  }
  const out: JournalToolResult[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('{"type":"journal-tool-result"')) continue;
    try {
      out.push(JSON.parse(line) as JournalToolResult);
    } catch {
      // 撕裂行跳过
    }
  }
  return out;
}


// ============================================================
// 全文搜索读面（cr-2200 会话列表「扩展搜索」弹层——标题之外按内容定位会话）
// ============================================================

/** 命中文本块（账本一行里的一个可搜索字段） */
export interface LedgerTextHit {
  /** 'user' = 用户发言行（user 域出站 / agent 域入站副本）；'agent' = 对端发言 / 口述 / 思考 */
  role: 'user' | 'agent';
  /** message 发言行 / content 口述（步正文——末步正文即终稿）/ reasoning 思考 */
  kind: 'message' | 'content' | 'reasoning';
  /** 行时刻（epoch ms；存量缺键 = 0） */
  ts: number;
  /** 命中窗口：首个命中处前后各约 SNIPPET_RADIUS 字，换行折叠，截断处带省略号 */
  snippet: string;
}

/** 命中窗口半径（字符数） */
const SNIPPET_RADIUS = 80;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 命中窗口：定位首个命中，前后各取半径；空白折叠为单空格 */
function snippetOf(text: string, re: RegExp): string {
  const m = re.exec(text);
  const at = m === null ? 0 : m.index;
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(text.length, at + (m?.[0].length ?? 0) + SNIPPET_RADIUS);
  const flat = text.slice(start, end).replace(/\s+/g, ' ');
  return (start > 0 ? '…' : '') + flat + (end < text.length ? '…' : '');
}

/** 可搜索文本块（行内字段抽取——「哪些字段算会话内容」由此单源定） */
interface TextBlock {
  role: LedgerTextHit['role'];
  kind: LedgerTextHit['kind'];
  ts: number;
  text: string;
  /** 跨域去重键（requestId ?? message_id——同一条消息的 user 域出站行与 agent 域入站副本同键） */
  key?: string;
}

function nonEmpty(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/**
 * 账本行 → 可搜索文本块。搜索面判据：
 *   · 发言行（v2 type 'message' / v1 裸 role 行）的 content——agent_id 'user' 为用户发言；
 *   · v2 步行 step/content（口述——v2 终稿正文即末步 content）、step/reasoning（思考）的 text；
 *     v1 journal-step 行的 content / reasoning；v1 物化段行（source 'segment'）的 steps[] 口述 / 思考；
 *   · 不参与：context 材料 / inject 注入 / 工具调用与结果 / run-end / 压缩——是机制与材料，
 *     不是会话里「说过的话」；工具结果更是整段文件内容，纳入即噪声。
 */
function textBlocksOfRow(row: Record<string, unknown>): TextBlock[] {
  const ts = typeof row.timestamp === 'number' ? row.timestamp : typeof row.ts === 'number' ? row.ts : 0;
  const type = typeof row.type === 'string' ? row.type : '';
  if (type === 'step/content' || type === 'step/reasoning') {
    const text = nonEmpty(row.text);
    return text === null ? [] : [{ role: 'agent', kind: type === 'step/content' ? 'content' : 'reasoning', ts, text }];
  }
  if (type === 'journal-step') {
    const reasoning = nonEmpty(row.reasoning);
    const content = nonEmpty(row.content);
    return [
      ...(reasoning === null ? [] : [{ role: 'agent' as const, kind: 'reasoning' as const, ts, text: reasoning }]),
      ...(content === null ? [] : [{ role: 'agent' as const, kind: 'content' as const, ts, text: content }]),
    ];
  }
  // 判序与 fold 的 domainFactsOf 发言行判别同序：段行 → 注入行 → 存量文本段行 → 发言
  if (type !== '' && type !== 'message') return [];
  if (row.role === 'context' || row.source === 'inject') return [];
  if (row.source === 'segment') {
    const steps = Array.isArray(row.steps) ? row.steps as Array<Record<string, unknown>> : [];
    return steps.flatMap((s) => {
      const reasoning = nonEmpty(s.reasoning);
      const content = nonEmpty(s.content);
      return [
        ...(reasoning === null ? [] : [{ role: 'agent' as const, kind: 'reasoning' as const, ts, text: reasoning }]),
        ...(content === null ? [] : [{ role: 'agent' as const, kind: 'content' as const, ts, text: content }]),
      ];
    });
  }
  const messageId = typeof row.message_id === 'string' ? row.message_id : '';
  if (messageId.startsWith('seg-')) return []; // 存量文本段行（无 source 标记）——段内容已归 steps
  const content = nonEmpty(row.content);
  if (content === null) return [];
  const key = nonEmpty(row.requestId) ?? (messageId !== '' ? messageId : undefined);
  return [{ role: row.agent_id === 'user' ? 'user' : 'agent', kind: 'message', ts, text: content, ...(key !== undefined ? { key } : {}) }];
}

const isCasedChar = (ch: string): boolean => ch.toLowerCase() !== ch.toUpperCase();

/**
 * 字节预筛片段：关键词里字节最长的无大小写连续段（任何一次命中都必含它）；
 *  UTF-8 不足 2 字节 = null——单个 ASCII 字符的片段过泛，预筛等于全过，调用方
 *  退回解码后正则（含字母的短词只有这一条慢路径）。
 */
function prefilterChunk(q: string): string | null {
  let best = '';
  let cur = '';
  for (const ch of q) {
    if (isCasedChar(ch)) {
      if (Buffer.byteLength(cur) > Buffer.byteLength(best)) best = cur;
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (Buffer.byteLength(cur) > Buffer.byteLength(best)) best = cur;
  return Buffer.byteLength(best) >= 2 ? best : null;
}

/**
 * 会话全文搜索：扫该会话全部域目录（agents/<domain>/sessions/<uuid>——含 user 收信
 * 镜像域）的 messages.jsonl + 归档段 + journal 步行，按可搜索文本块匹配（大小写
 * 不敏感，关键词按字面量），命中按行时刻降序（最新在前）截 maxHits 条。
 * 三级漏斗（实测 1.25GB 账本：UTF-8 解码 5.2s 是大头，正则次之——预筛全在字节层）：
 *   ① 文件字节含预筛片段（无大小写关键词即整词，字节包含 = 精确判定）才解码；
 *   ② 解码文本过 JSON 编码态整词正则（引号 / 反斜杠 / 控制字符按 JSON.stringify
 *      同款转义形）——无命中的文件不切行；
 *   ③ 命中行才 JSON.parse，再按文本块精确匹配。
 * 跨域同一条消息（requestId / message_id 同键）只计一次。纯读面、零副作用。
 * opts.files 分面扫描：'main' = messages.jsonl + journal 步行；'archive' = 归档段
 *（要解压——全量扫描里最贵的一段，调用方可先扫主日志凑结果、未凑满再补归档）；
 * 缺省 = 全部。
 */
export function searchLedgerText(dataRoot: string, conversationId: string, query: string, opts: { maxHits?: number; files?: 'main' | 'archive' } = {}): LedgerTextHit[] {
  const q = query.trim();
  if (q === '') return [];
  const maxHits = opts.maxHits ?? 200;
  const re = new RegExp(escapeRegex(q), 'i');
  const reRaw = new RegExp(escapeRegex(JSON.stringify(q).slice(1, -1)), 'i');
  const chunk = prefilterChunk(q);
  const chunkBytes = chunk === null ? null : Buffer.from(JSON.stringify(chunk).slice(1, -1), 'utf8');
  const seen = new Set<string>();
  const hits: LedgerTextHit[] = [];
  const scanText = (text: string): void => {
    if (!reRaw.test(text)) return;
    for (const line of text.split('\n')) {
      if (line === '' || !reRaw.test(line)) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { continue; } // 撕裂行跳过
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      for (const b of textBlocksOfRow(parsed as Record<string, unknown>)) {
        if (!re.test(b.text)) continue;
        if (b.key !== undefined) {
          if (seen.has(b.key)) continue;
          seen.add(b.key);
        }
        hits.push({ role: b.role, kind: b.kind, ts: b.ts, snippet: snippetOf(b.text, re) });
      }
    }
  };
  let dirs: string[];
  try {
    dirs = conversationDirs(dataRoot, conversationId, { includeJournalOnly: true });
  } catch {
    return []; // 非法键等
  }
  for (const dir of dirs) {
    const files = opts.files === 'archive'
      ? listArchiveSegments(dir)
      : [path.join(dir, 'messages.jsonl'), path.join(dir, 'journal', 'partials.jsonl'), ...(opts.files === 'main' ? [] : listArchiveSegments(dir))];
    for (const file of files) {
      const buf = readFileMaybeGz(file);
      if (buf === null || (chunkBytes !== null && !buf.includes(chunkBytes))) continue;
      scanText(buf.toString('utf-8'));
    }
  }
  hits.sort((a, b) => b.ts - a.ts);
  return hits.slice(0, maxHits);
}

export type { ProjectedStep };

/**
 * journal → 指定 run 的 steps 投影（「webui 展开对方思考/工具内容时按
 * run 键直读 agent 账本 journal 带出」的读侧实现）。
 * 步行序 = 文件行序（= 模型消息数组实际序）；无 journal-settled 行 =
 * 中断/未收束 run → partial: true（前端渲染未完成态）；无步行 → null
 * （纯终稿 run 不挂 steps 键）。
 */
export function stepsOfRun(lines: JournalLine[], run: string): { steps: ProjectedStep[]; partial: boolean } | null {
  const facts = runFacts(lines, run);
  const steps: ProjectedStep[] = [];
  for (const line of facts.events) {
    if (line.type !== 'journal-step') continue;
    steps.push(projectStep(line, facts));
  }
  return steps.length === 0 ? null : { steps, partial: !facts.settled };
}

/** run 事实收集（stepsOfRun / segmentizeRun 共享）：收束态 + 结果补行索引
 *  + 子调用档案（按 seq 稳定序）+ 步行/注入行按真序。 */
interface RunFacts {
  settled: boolean;
  /** 收束形态（合成收尾）：journal-settled.finish——interrupted 时无结果
   *  调用按 aborted 步（未开始）/ 完整步（结果未知）合成确定性终态 */
  finish?: 'ok' | 'interrupted' | 'error';
  events: Array<JournalStep | JournalInject>;
  results: Map<string, { ok: boolean; output?: unknown; error?: string }>;
  /** 工具执行耗时索引（journal-tool-result.durationMs——projectStep 合并进 toolCalls） */
  durations: Map<string, number>;
  /** 中止步集合：step 序号 → aborted——轨迹/续跑读侧剔除不完整 tool_calls 的判据 */
  abortedSteps: Set<number>;
  subcallsByHost: Map<string, Array<{ toolCallId: string; name?: string; arguments?: string; result: unknown; seq?: number }>>;
}

function runFacts(lines: JournalLine[], run: string): RunFacts {
  // 先收束态 + 结果补行索引：after-step 先于工具执行落步行
  //（副作用前 durable），结果以 journal-tool-result 补行到达——按
  // toolCallId 覆盖。settle 行在步之后，须先扫一遍再投步骤。
  let settled = false;
  const results = new Map<string, { ok: boolean; output?: unknown; error?: string }>();
  const durations = new Map<string, number>();
  const abortedSteps = new Set<number>();
  // 子调用档案：run_code 程序内子调用补行（subcall=true 携带
  // 名/参）——注入宿主 run_code 卡后平铺（主线 injectSubcalls 同义）
  const subcalls: Array<{ toolCallId: string; name?: string; arguments?: string; result: unknown; seq?: number }> = [];
  const events: Array<JournalStep | JournalInject> = [];
  let finish: RunFacts['finish'];
  for (const line of lines) {
    if (line.run !== run) continue;
    if (line.type === 'journal-settled') {
      settled = true;
      finish = line.finish;
    }
    if (line.type === 'journal-tool-result') {
      results.set(line.toolCallId, line.result);
      if (line.durationMs !== undefined) durations.set(line.toolCallId, line.durationMs);
      if (line.subcall === true) {
        subcalls.push({ toolCallId: line.toolCallId, name: line.name, arguments: line.arguments, result: line.result, seq: line.seq });
      }
    }
    if (line.type === 'journal-step' && line.aborted === true) abortedSteps.add(line.step);
    if (line.type === 'journal-step' || line.type === 'journal-inject') events.push(line);
  }
  // 真序 = 文件行序（append-only）。writer 打开时扫尾行续接 max(seq)，
  // seq 跨 writer 实例单调不回退；行序仍是权威——seq 只作身份锚/水位用，
  // 不承担重排职责（历史文件里存量归零段仍在，按 seq 排序会交错，不做）。
  // 宿主索引：子调用 toolCallId 形如 <宿主callId>#<seq>——首 # 前段即宿主
  const subcallsByHost = new Map<string, typeof subcalls>();
  for (const k of subcalls) {
    const hash = k.toolCallId.indexOf('#');
    if (hash <= 0) continue;
    const host = k.toolCallId.slice(0, hash);
    const bucket = subcallsByHost.get(host);
    if (bucket) bucket.push(k);
    else subcallsByHost.set(host, [k]);
  }
  return { settled, finish, events, results, durations, abortedSteps, subcallsByHost };
}

/** 单步行 → ProjectedStep（补行覆盖 / 存量合成 / 子调用平铺 / ts 带出）。
 *  opts.subcalls = false（物化形态）：跳过子调用平铺——段行不含
 *  subcall 卡（档案分流 subcalls.jsonl），UI 平铺改由读侧 stepsOfLedger
 *  联查注入。 */
function projectStep(line: JournalStep, facts: RunFacts, opts: { subcalls?: boolean } = {}): ProjectedStep {
  return {
    content: line.content,
    ...(line.ts !== undefined ? { ts: line.ts } : {}),
    ...(line.stepId !== undefined ? { stepId: line.stepId } : {}),
    // 步级 seq 保留：journal 步行 seq 随步透传（存量行缺席）
    ...(line.seq !== undefined ? { seq: line.seq } : {}),
    ...(line.reasoning !== undefined ? { reasoning: line.reasoning } : {}),
    // 步内相位序：物化段行与读面同步透传——前端
    // 历史回放的「正文/工具卡」相对序契约。
    ...(line.textBeforeTools !== undefined ? { textBeforeTools: line.textBeforeTools } : {}),
    ...(line.aborted === true ? { aborted: true } : {}),
    ...(line.reasoningMs !== undefined ? { reasoningMs: line.reasoningMs } : {}),
    ...(line.textMs !== undefined ? { textMs: line.textMs } : {}),
    // 步级 API 计时/用量透传——历史链栏速率段数据源
    ...(line.elapsedMs !== undefined ? { elapsedMs: line.elapsedMs } : {}),
    ...(line.usage !== undefined ? { usage: line.usage } : {}),
    ...(line.toolCalls !== undefined && line.toolCalls.length > 0 ? {
      toolCalls: line.toolCalls.flatMap((tc, i) => {
        // 补行优先；步行自带 toolResults 兜底；已收束 run 两者皆缺——
        // 合成收尾（对齐 DSH repair 思想：「合不上」从运行时竞态变成
        // 恢复时确定性计算）：
        //   · finish=ok（含存量步行）→ 合成空成功，不留给前端
        //     「永恒运行中」的假在途态；
        //   · finish=interrupted/error + aborted 步 → 调用未开始，合成
        //     TOOL_NOT_STARTED（LLM 流被 abort/中途失败，参数可能截断、
        //     从未执行——aborted / error 步同判）；
        //   · finish=interrupted/error + 完整步 → 工具已发出但结果未回，
        //     合成 TOOL_OUTCOME_UNKNOWN（副作用是否已产生不确定——与
        //     resumeContextOfRun 的 UNCOMMITTED_TOOL_ERROR 同语义的 UI 面）。
        // UI 兜底链（spinHold/悬挂探针）对此降级为纯保险。
        const synth = facts.finish !== undefined && facts.finish !== 'ok'
          ? (facts.abortedSteps.has(line.step)
              ? { ok: false, error: 'TOOL_NOT_STARTED' }
              : { ok: false, error: 'TOOL_OUTCOME_UNKNOWN' })
          : { ok: true };
        const result = facts.results.get(tc.id) ?? line.toolResults?.[i]
          ?? (facts.settled ? synth : null);
        const dur = facts.durations.get(tc.id);
        const hostCard = {
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          result,
          ...(dur !== undefined ? { durationMs: dur } : {}),
        };
        // 子调用平铺：宿主卡后按提交序（seq）注入子调用卡——
        // 宿主不在场（步行缺失/被吸收）的子调用如实丢弃（无渲染锚）。
        // 物化形态关平铺（档案独立落盘，读面联查）
        const kids = opts.subcalls === false ? undefined : facts.subcallsByHost.get(tc.id);
        if (kids === undefined) return [hostCard];
        kids.sort((a, b) => (a.seq ?? idTailSeq(a.toolCallId)) - (b.seq ?? idTailSeq(b.toolCallId)));
        return [hostCard, ...kids.map((k) => ({
          id: k.toolCallId,
          name: k.name ?? '(unknown)',
          arguments: k.arguments ?? '{}',
          result: k.result,
          subcall: true as const,
        }))];
      }),
    } : {}),
  };
}

/**
 * 账本段行 → run steps（journal 收束即清后，settled run 的
 * steps 事实源 = 物化段行）。无段行 → null（消费方回落 journal 投影——
 * 存量会话 / in-flight run）。stepsOfLedger 与 stepsOfRun 同形，消费面零改动。
 *
 * subcalls：subcalls.jsonl 档案行在场时联查注入——段行不含
 * subcall 平铺卡（物化剥离），宿主卡后按提交序复原 UI 平铺。存量段行
 * （已内联平铺卡）天然防重：宿主已有 subcall 卡即跳过。
 */
export function stepsOfLedger(rows: LedgerRow[], run: string, subcalls?: JournalToolResult[]): { steps: ProjectedStep[]; partial: boolean } | null {
  // 行序 = 文件序（append-only 真序；seq 跨 writer 重启会归零，不排序）
  const segRows = rows.filter((r) => r.run === run && r.source === 'segment' && Array.isArray(r.steps));
  if (segRows.length === 0) return null;
  const steps = segRows.flatMap((r) => r.steps as ProjectedStep[]);
  if (subcalls !== undefined && subcalls.length > 0) injectSubcallCards(steps, subcalls);
  return { steps, partial: false };
}

/** 档案子调用卡 → 宿主卡后注入（读侧平铺复原；宿主缺席如实丢弃
 *  ——无渲染锚，与 journal 投影同语义）。存量内联形态防重：宿主卡组内
 *  已含 subcall 卡即整组跳过。 */
export function injectSubcallCards(steps: ProjectedStep[], subcalls: JournalToolResult[]): void {
  const byHost = new Map<string, JournalToolResult[]>();
  for (const k of subcalls) {
    // 旧轨道存量档案行宽容：toolCallId 缺席/无 # 前缀（无宿主锚）跳过
    if (typeof k.toolCallId !== 'string') continue;
    const hash = k.toolCallId.indexOf('#');
    if (hash <= 0) continue;
    const host = k.toolCallId.slice(0, hash);
    const bucket = byHost.get(host);
    if (bucket !== undefined) bucket.push(k);
    else byHost.set(host, [k]);
  }
  for (const s of steps) {
    if (s.toolCalls === undefined) continue;
    for (let i = 0; i < s.toolCalls.length; i++) {
      const group = [s.toolCalls[i]!];
      let j = i + 1;
      while (j < s.toolCalls.length && s.toolCalls[j]!.subcall === true) { group.push(s.toolCalls[j]!); j++; }
      const kids = byHost.get(s.toolCalls[i]!.id);
      if (kids === undefined) { i = j - 1; continue; }
      if (group.length > 1) { i = j - 1; continue; } // 存量内联防重
      kids.sort((a, b) => (a.seq ?? idTailSeq(a.toolCallId)) - (b.seq ?? idTailSeq(b.toolCallId)));
      s.toolCalls.splice(i + 1, 0, ...kids.map((k) => ({
        id: k.toolCallId,
        name: k.name ?? '(unknown)',
        arguments: k.arguments ?? '{}',
        result: k.result,
        subcall: true as const,
      })));
      i += kids.length;
    }
  }
}

/**
 * 未提交工具调用的合成结果（续跑恢复）：崩溃窗口内调用可能已执行
 * 也可能未执行——盲目重执行 = 副作用重复，丢弃 = 模型失忆，「结果未知」
 * 是唯一诚实状态（设计裁决：v1 不做 at-least-once 重执行，幂等白名单归 v2）。
 */
export const UNCOMMITTED_TOOL_ERROR = '壳在该调用执行中崩溃，是否已产生副作用未确认——请先核查（如重读文件/查进程）再决定是否重做。';

/** 子调用 toolCallId 尾段序数（<hostId>#<seq> 的 seq——无 seq 存量回退） */
function idTailSeq(toolCallId: string): number {
  const hash = toolCallId.indexOf('#');
  const tail = Number(hash > 0 ? toolCallId.slice(hash + 1) : NaN);
  return Number.isFinite(tail) ? tail : 0;
}

