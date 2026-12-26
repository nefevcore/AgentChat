// ============================================================
// history.ts —— 判定者读面（cr-1453）：会话历史 / 跨会话检索 / 工作区侦察
//
// 定位：判定者是**路由角色**，不是执行角色。它需要的读面 = 「这条消息该落
// 哪里 / 那边现在什么状态」。本模块只做只读解析，不写账本、不碰执行面。
//
// 与壳侧会话读面的分工（D10 裁决：agent 只搜自己）：
//   壳侧 grep_history / read_history 曾是**壳内工具**，按 agent 域收敛（本 agent 账本
//   只读）——两工具随 session-query 行退役（cr-2031，用量趋零），壳侧不再有会话读面工具；
//   判定者必须跨域（用户会话 / worker 会话 / reception 真身），故读面住宿主
//   行（数据根直读 + 重定向表单源解析），不越权改 D10 语义。
//
// 目录解析（与 ac-ledger resolveDir 同源语义）：
//   ① 重定向表 meta/session-redirects.json 命中 → 表值（reception 真身，
//      reception/sessions/<uuid> / reception/delegations/<uuid>）
//   ② 否则扫 agents/<agent>/sessions/<conversationId>/
// 只读 messages.jsonl，坏行跳过（不静默改盘）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runDeliveryStateOf, runSubmissionOf, sessionRedirectOf, type RunDeliveryState } from 'ac-ledger-core';

/** 会话键安全词形（禁路径分隔与上跳——账本目录名直接拼） */
const SAFE_KEY = /^[A-Za-z0-9_.~:@-]+$/;

/** 单文件读取上限（超限读尾部——判定读面要「最近聊到哪」，尾部优先） */
const FILE_CAP_BYTES = 8 * 1024 * 1024;
/** 跨会话检索的候选会话上限（按 mtime 新→旧取，防全库扫描） */
export const SEARCH_MAX_CONVERSATIONS = 60;
/** 会话列表单次扫描上限 */
export const LIST_MAX = 200;

export interface HistoryRow {
  /** 序号（1 基，投影后连续） */
  index: number;
  /** 时间（ISO；行无时间戳则缺席） */
  at?: string;
  /** 发言人（agent_id；机制行 = 'system'） */
  speaker: string;
  /**
   * 行类：message = 会话发言；context/inject = 机制材料；content = 步内发言（step/content——
   * 模型在工具步旁说的那段话，cr-1950：cr-1949 登记型下 worker 提交后的补充住这里）。
   * 非 message 行归 meta 档——include_meta=false 时不出（纯发言视图）
   */
  kind: 'message' | 'context' | 'inject' | 'content';
  content: string;
  /** 生产该行的 run（在场时——判定「这条是哪次任务的结果」） */
  run?: string;
  /** IM 行方向（通道端账） */
  direction?: 'in' | 'out';
}

export interface ConversationFile {
  dir: string;
  rows: RawRow[];
  truncated: boolean;
}

type RawRow = Record<string, unknown>;

/** 会话键词形校验（非法即不解析——fail-loud 由调用方给错误文案） */
export function isSafeConversationKey(id: string): boolean {
  return id !== '' && id.length <= 200 && SAFE_KEY.test(id) && !id.includes('..');
}

/** 已登记工作区（单源 meta/workspaces.json——cr-1457 并源：此前 service / face / probePath 三处各解析一份） */
export interface WorkspaceEntry {
  id: string;
  name: string;
  /** 工作区根绝对路径（缺席 = 仅登记未落盘） */
  path?: string;
}

export function readWorkspaces(dataRoot: string): WorkspaceEntry[] {
  let raw: unknown = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'workspaces.json'), 'utf8'));
  } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceEntry[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const id = typeof w.id === 'string' ? w.id : '';
    if (id === '') continue;
    const name = typeof w.name === 'string' && w.name !== '' ? w.name : id;
    out.push({
      id,
      name,
      ...(typeof w.path === 'string' && w.path !== '' ? { path: path.resolve(w.path) } : {}),
    });
  }
  return out;
}

function hasLedger(dir: string): boolean {
  try { return fs.statSync(path.join(dir, 'messages.jsonl')).isFile(); } catch { return false; }
}

/**
 * 会话账本目录解析（绝对）：重定向表优先（cr-1890 并源 ac-ledger-core
 * redirect——寻址契约单源），否则 agent 域扫描。多域同键（同一会话在多个
 * agent 域都有账本——群/多端）时全部返回。
 */
export function resolveConversationDirs(dataRoot: string, conversationId: string): string[] {
  if (!isSafeConversationKey(conversationId)) return [];
  const out: string[] = [];
  const hit = sessionRedirectOf(dataRoot, conversationId);
  if (hit?.session !== undefined) {
    const dir = hit.session;
    if (dir.startsWith(path.resolve(dataRoot)) && hasLedger(dir)) out.push(dir);
  }
  let agents: string[] = [];
  try { agents = fs.readdirSync(path.join(dataRoot, 'agents')); } catch { /* 无 agents 域 */ }
  for (const agent of agents) {
    const dir = path.join(dataRoot, 'agents', agent, 'sessions', conversationId);
    if (hasLedger(dir) && !out.includes(dir)) out.push(dir);
  }
  return out;
}

/** 读 messages.jsonl（超限读尾部并丢首个残行——判定读面尾部优先） */
export function readConversationFile(dir: string): ConversationFile {
  const file = path.join(dir, 'messages.jsonl');
  let text: string;
  let truncated = false;
  try {
    const size = fs.statSync(file).size;
    if (size <= FILE_CAP_BYTES) {
      text = fs.readFileSync(file, 'utf8');
    } else {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(FILE_CAP_BYTES);
        fs.readSync(fd, buf, 0, FILE_CAP_BYTES, size - FILE_CAP_BYTES);
        text = buf.toString('utf8');
      } finally { fs.closeSync(fd); }
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : text; // 丢半行
      truncated = true;
    }
  } catch {
    return { dir, rows: [], truncated: false };
  }
  const rows: RawRow[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) rows.push(parsed as RawRow);
    } catch { /* 坏行跳过 */ }
  }
  return { dir, rows, truncated };
}

/** 行时刻（账本行 timestamp = epoch ms，cr-1589）→ 判定读面 ISO 文本 */
function atOf(row: RawRow): string | undefined {
  if (typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) && row.timestamp > 0) return new Date(row.timestamp).toISOString();
  return undefined;
}

/**
 * 行 → 判定读面投影：会话发言恒出；机制材料（context/inject/步内发言）归 meta 档。
 * cr-1950：includeMeta 缺省开——判定者每次读会话都要摸一遍「不带 include_meta 只回 message」
 *（admin 真机 22:53 自述小坑），缺省给全、显式 false 才收窄。step/content 同批进 meta 档：
 * 它是模型在步内的可见发言（UI「思考过程」旁那段），不是工具轨迹——读它与读 message 行同一性质；
 * cr-1949 后 worker 提交后的补充住这里，不出即「多走了一步却看不到做了什么」。
 */
export function projectHistory(rows: RawRow[], includeMeta = true): HistoryRow[] {
  const out: HistoryRow[] = [];
  // 步内发言（step/content）的行无 agent_id——按同 run 的发言行回填 speaker（它就是那个 Agent 说的）
  const speakerOfRun = new Map<string, string>();
  for (const row of rows) {
    if (row.type === 'message' && typeof row.run === 'string' && typeof row.agent_id === 'string' && row.agent_id !== '') speakerOfRun.set(row.run, row.agent_id);
  }
  for (const row of rows) {
    const type = typeof row.type === 'string' ? row.type : '';
    if (type === 'session-header' || type === 'run-end' || type === 'step') continue;
    if (type.startsWith('step/') && type !== 'step/content') continue;
    const kind: HistoryRow['kind'] | undefined = type === 'message' ? 'message'
      : type === 'context' ? 'context'
        : type === 'inject' ? 'inject'
          : type === 'step/content' ? 'content'
            : undefined;
    if (kind === undefined) continue;
    if (kind !== 'message' && !includeMeta) continue;
    const content = typeof row.content === 'string' ? row.content
      : type === 'step/content' && typeof row.text === 'string' ? row.text : '';
    if (content === '') continue;
    const at = atOf(row);
    const payload = row.payload !== null && typeof row.payload === 'object' ? (row.payload as RawRow) : undefined;
    const direction = payload?.direction === 'in' || payload?.direction === 'out' ? payload.direction : undefined;
    out.push({
      index: out.length + 1,
      ...(at !== undefined ? { at } : {}),
      speaker: typeof row.agent_id === 'string' && row.agent_id !== ''
        ? row.agent_id
        : kind === 'content' ? (typeof row.run === 'string' ? speakerOfRun.get(row.run) : undefined) ?? 'agent' : 'system',


      kind,
      content,
      ...(typeof row.run === 'string' && row.run !== '' ? { run: row.run } : {}),
      ...(direction !== undefined ? { direction } : {}),
    });
  }
  return out;
}

/** 最近一次 run 收束摘要（判定「跑完没有/失败没有」的核心事实）。cr-1918：submitted =
 *  worker 是否经 submit 显式交付（run-end 行 submission）——completed 且 false = 产出未确认。
 *  cr-1944：delivery = 投递态五词（runDeliveryStateOf 单点）——无契约 / 载体缺席不再与「未调 submit」同形。 */
export interface RunSummary {
  run: string;
  finish: string;
  at?: string;
  runMs?: number;
  steps?: number;
  submitted: boolean;
  /** 投递态：submitted / unsubmitted / carrier-absent / blocked / none（无契约的普通会话） */
  delivery: RunDeliveryState;
  status?: 'completed' | 'blocked';
  artifacts?: string[];
}

export function lastRunOf(rows: RawRow[]): RunSummary | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.type !== 'run-end') continue;
    const usage = row.usage !== null && typeof row.usage === 'object' ? (row.usage as RawRow) : undefined;
    const submission = runSubmissionOf(row.submission);
    return {
      run: typeof row.run === 'string' ? row.run : '',
      finish: typeof row.finish === 'string' ? row.finish : 'unknown',
      ...(atOf(row) !== undefined ? { at: atOf(row)! } : {}),
      ...(typeof row.runMs === 'number' ? { runMs: row.runMs } : {}),
      ...(typeof usage?.steps === 'number' ? { steps: usage.steps } : {}),
      submitted: submission !== undefined,
      delivery: runDeliveryStateOf(row),
      ...(submission?.status === 'blocked' ? { status: 'blocked' } : {}),
      ...(submission?.artifacts !== undefined ? { artifacts: submission.artifacts } : {}),
    };
  }
  return undefined;
}

/**
 * 会话账本里一条已落盘的收束（对账回读面，cr-1622——帧是通知不是账本，丢帧的收束由它补）。
 */
export interface RunEndSlice {
  run: string;
  finish: string;
  /** run-end 行 usage 原样带出（LoopRunUsage 累加轨由任务账投影——票跨轮累计的预算面，cr-1603） */
  usage?: unknown;
  /**
   * 同切片的终稿行正文；缺席 = 切片无终稿行（压缩 / 机制收束的 run-end，或读尾截断把终稿行
   * 切在窗外）。在场的空串才是「终稿为空」。
   */
  text?: string;
  /** 驱动信封 id + 合并消费批信封 id 集（cr-1618：未绑派活条目的结构命中键） */
  envelopeId?: string;
  inboundRequestIds?: string[];
  /** 提交载荷 + 投递契约回声原样带出（cr-1944：对账补结重放 run/settled 帧时投递态不丢） */
  submission?: unknown;
  deliverable?: unknown;
}

/**
 * 某会话账本里全部已落盘的收束（对账回读——一次读盘，多候选共用）。
 * 终稿行定位 = settle 切片结构（ac-ledger writer.settle：终稿 message 行 +〔error 时
 * context/error 行〕+ run-end 行同批原子追加）：自 run-end 向前跳过本 run 的错误行，紧邻须是
 * 本 run 的 agent 终稿行。压缩收束（compactionFor）只落 compaction + run-end，无终稿行。
 * 账本缺席 / 非法会话键 = 空数组（不猜）。
 */
export function runEndsOf(dataRoot: string, conversationId: string): RunEndSlice[] {
  const out: RunEndSlice[] = [];
  for (const dir of resolveConversationDirs(dataRoot, conversationId)) {
    const rows = readConversationFile(dir).rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.type !== 'run-end' || typeof row.run !== 'string') continue;
      let k = i - 1;
      while (k >= 0 && rows[k].type === 'context' && rows[k].source === 'error' && rows[k].run === row.run) k--;
      const finalRow = k >= 0 ? rows[k] : undefined; // run-end 是首行时 k = -1（下标 -1 运行时为 undefined，类型面看不出）
      const located = finalRow !== undefined && finalRow.type === 'message' && finalRow.role === 'agent' && finalRow.run === row.run;
      out.push({
        run: row.run,
        finish: typeof row.finish === 'string' ? row.finish : '',
        ...(row.usage !== undefined ? { usage: row.usage } : {}),
        ...(located ? { text: typeof finalRow.content === 'string' ? finalRow.content : '' } : {}),
        ...(typeof row.envelopeId === 'string' ? { envelopeId: row.envelopeId } : {}),
        ...(Array.isArray(row.inboundRequestIds) ? { inboundRequestIds: row.inboundRequestIds.filter((x): x is string => typeof x === 'string') } : {}),
        ...(row.submission !== undefined ? { submission: row.submission } : {}),
        ...(row.deliverable !== undefined ? { deliverable: row.deliverable } : {}),
      });
    }
  }
  return out;
}


/** 账本最后写入时刻（活跃度判据——mtime 比解析行更便宜且等价） */
export function lastWriteOf(dir: string): number {
  try { return fs.statSync(path.join(dir, 'messages.jsonl')).mtimeMs; } catch { return 0; }
}

/** 会话标题（meta/sessions/<id>.json 的 title——判定者认「用户指的那个会话」靠它） */
export function titleOf(dataRoot: string, conversationId: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'sessions', conversationId + '.json'), 'utf8')) as RawRow;
    return typeof raw.title === 'string' && raw.title !== '' ? raw.title : undefined;
  } catch { return undefined; }
}

export interface ConversationEntry {
  agent: string;
  conversationId: string;
  title?: string;
  /** 最近一条会话发言的预览（读尾部——不整文件读） */
  preview: string;
  lastAt: number;
  sizeBytes: number;
}

/**
 * 尾部读取最近一条 message 行（性能：conversations 每调用一次要扫全库）。
 * 两档窗口：64KB（常态够）+ 512KB（大工具轮次把发言挤出尾窗时）。
 */
function tailPreview(dir: string, previewChars: number, size?: number): string {
  const file = path.join(dir, 'messages.jsonl');
  const total = size ?? (() => { try { return fs.statSync(file).size; } catch { return 0; } })();
  if (total === 0) return '';
  // 由尾向头按块回扫：工具密集的会话（单轮输出数百 KB）发言会被挤出首个
  // 尾窗——限定总回扫量（4MB）防病态文件拖慢列表。
  const CHUNK = 256 * 1024;
  const MAX_SCAN = 4 * 1024 * 1024;
  let carried = ''; // 跨块的行片段（下一次回扫拼在前面）
  let start = total;
  let scanned = 0;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      while (start > 0 && scanned < MAX_SCAN) {
        const len = Math.min(CHUNK, start);
        const from = start - len;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, from);
        scanned += len;
        const text = buf.toString('utf8') + carried;
        const lines = text.split('\n');
        // 首个元素可能是被块边界截断的半行——留待下一块拼接（start === 0 时它才是真首行）
        carried = from === 0 ? '' : (lines.shift() ?? '');
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i];
          if (line.trim() === '') continue;
          try {
            const row = JSON.parse(line) as RawRow;
            if (row.type === 'message' && typeof row.content === 'string' && row.content !== '') {
              return row.content.slice(0, previewChars);
            }
          } catch { /* 半行/坏行跳过 */ }
        }
        start = from;
      }
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  return '';
}

/**
 * 会话清单（判定者读面）：跨 agent 域 + reception 域，按最后写入时间新→旧。
 * agentFilter 在场即只该 agent（'reception' 特指重定向表里的前台真身）。
 */
export function listConversations(
  dataRoot: string,
  opts: { agent?: string; limit?: number; previewChars?: number } = {},
): ConversationEntry[] {
  const previewChars = opts.previewChars ?? 200;
  const limit = Math.min(opts.limit ?? LIST_MAX, LIST_MAX);
  // 两段式：先只 stat（廉价）拿 mtime/size → 排序取前 limit → 再读尾部预览
  // 与标题（贵）。1500 会话的全库此时只 stat 一遍，读盘量 ~limit×64KB。
  const meta: Array<{ agent: string; conversationId: string; dir: string; lastAt: number; sizeBytes: number }> = [];
  let agents: string[] = [];
  try { agents = fs.readdirSync(path.join(dataRoot, 'agents')); } catch { /* 无 agents 域 */ }
  for (const agent of agents) {
    if (opts.agent !== undefined && agent !== opts.agent) continue;
    let sessions: string[] = [];
    try { sessions = fs.readdirSync(path.join(dataRoot, 'agents', agent, 'sessions')); } catch { continue; }
    for (const sid of sessions) {
      if (!isSafeConversationKey(sid)) continue;
      const dir = path.join(dataRoot, 'agents', agent, 'sessions', sid);
      let st: fs.Stats;
      try { st = fs.statSync(path.join(dir, 'messages.jsonl')); } catch { continue; }
      meta.push({ agent, conversationId: sid, dir, lastAt: st.mtimeMs, sizeBytes: st.size });
    }
  }
  meta.sort((a, b) => b.lastAt - a.lastAt);
  // 同键多域（同一会话在两端各有账本——peer/owner 双视角）：留更全的一份
  const byKey = new Map<string, { agent: string; conversationId: string; dir: string; lastAt: number; sizeBytes: number }>();
  for (const item of meta) {
    const prev = byKey.get(item.conversationId);
    if (prev === undefined || item.sizeBytes > prev.sizeBytes) byKey.set(item.conversationId, item);
  }
  const picked = [...byKey.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
  return picked.map((item) => ({
    agent: item.agent,
    conversationId: item.conversationId,
    ...(titleOf(dataRoot, item.conversationId) !== undefined ? { title: titleOf(dataRoot, item.conversationId)! } : {}),
    preview: tailPreview(item.dir, previewChars, item.sizeBytes),
    lastAt: item.lastAt,
    sizeBytes: item.sizeBytes,
  }));
}

export interface SearchMatch {
  agent: string;
  conversationId: string;
  title?: string;
  /** 匹配行在所属会话里的时间（判「哪次」） */
  at?: string;
  speaker: string;
  /** 命中行文本（截断） */
  content: string;
}

export interface SearchResult {
  scan: number;
  matchedConversations: number;
  matches: SearchMatch[];
  truncated: boolean;
}

/** 跨会话关键词/正则检索（候选按 mtime 新→旧 + 上限，防全库扫描） */
export function searchConversations(
  dataRoot: string,
  pattern: RegExp,
  opts: { conversationId?: string; agent?: string; limit?: number; maxConversations?: number } = {},
): SearchResult {
  const limit = Math.min(opts.limit ?? 50, 250);
  const maxConv = Math.min(opts.maxConversations ?? 20, SEARCH_MAX_CONVERSATIONS);
  // 候选集：指定会话 = 单点；否则按清单顺序（新→旧）取前 maxConv
  const candidates: Array<{ agent: string; conversationId: string; dirs: string[] }> = [];
  if (opts.conversationId !== undefined) {
    const dirs = resolveConversationDirs(dataRoot, opts.conversationId);
    if (dirs.length > 0) {
      candidates.push({ agent: agentOfDir(dataRoot, dirs[0]), conversationId: opts.conversationId, dirs });
    }
  } else {
    for (const entry of listConversations(dataRoot, { ...(opts.agent !== undefined ? { agent: opts.agent } : {}), limit: maxConv })) {
      const dirs = resolveConversationDirs(dataRoot, entry.conversationId);
      if (dirs.length > 0) candidates.push({ agent: entry.agent, conversationId: entry.conversationId, dirs });
      if (candidates.length >= maxConv) break;
    }
  }
  const matches: SearchMatch[] = [];
  const hitConvs = new Set<string>();
  let truncated = false;
  for (const cand of candidates) {
    for (const dir of cand.dirs) {
      const { rows } = readConversationFile(dir);
      for (const line of projectHistory(rows)) {
        if (matches.length >= limit) { truncated = true; break; }
        if (!pattern.test(line.content)) continue;
        hitConvs.add(cand.conversationId);
        matches.push({
          agent: cand.agent,
          conversationId: cand.conversationId,
          ...(titleOf(dataRoot, cand.conversationId) !== undefined ? { title: titleOf(dataRoot, cand.conversationId)! } : {}),
          ...(line.at !== undefined ? { at: line.at } : {}),
          speaker: line.speaker,
          content: line.content.length > 600 ? line.content.slice(0, 600) + '…' : line.content,
        });
      }
      if (matches.length >= limit) break;
    }
    if (matches.length >= limit) break;
  }
  return { scan: candidates.length, matchedConversations: hitConvs.size, matches, truncated };
}

/** 绝对路径 → 所属 agent 域名（agents/<agent>/... → agent；其余 = 'reception'/'unknown'） */
function agentOfDir(dataRoot: string, dir: string): string {
  const rel = path.relative(path.resolve(dataRoot), path.resolve(dir)).split(path.sep);
  if (rel[0] === 'agents' && rel.length > 1) return rel[1];
  if (rel[0] === 'reception') return 'reception';
  return 'unknown';
}

/** 工作区侦察（只读存在性/类型/大小——判定「该不该派」用；越界拒绝） */
export interface PathProbe {
  requested: string;
  resolved?: string;
  workspace?: string;
  exists: boolean;
  type?: 'file' | 'dir';
  sizeBytes?: number;
  refused?: string;
}

export function probePath(dataRoot: string, requested: string, existsFn?: (p: string) => boolean): PathProbe {
  const roots = readWorkspaces(dataRoot).flatMap((w) => w.path !== undefined ? [{ name: w.name, path: w.path }] : []);
  if (requested.trim() === '') return { requested, exists: false, refused: 'path 为空' };
  // 候选：① CWD 相对/绝对解析（调用方给的可能是数据根相对路径）
  //       ② 各工作区根相对解析（用户口语「README.md」的自然读法）
  const probes = [...new Set([
    path.resolve(requested),
    ...roots.map((r) => path.resolve(r.path, requested)),
  ])];
  const seen = existsFn ?? ((p: string) => fs.existsSync(p));
  let matchedRoot = false;
  for (const candidate of probes) {
    const root = roots.find((r) => candidate === r.path || candidate.startsWith(r.path + path.sep));
    if (root === undefined) continue; // 越界候选跳过（只认已登记工作区根）
    matchedRoot = true;
    if (!seen(candidate)) continue;
    let type: 'file' | 'dir' | undefined;
    let size: number | undefined;
    try {
      const st = fs.statSync(candidate);
      type = st.isDirectory() ? 'dir' : 'file';
      size = st.isDirectory() ? undefined : st.size;
    } catch { /* 存在性已判，类型读失败降级 */ }
    return {
      requested,
      resolved: candidate,
      workspace: root.name,
      exists: true,
      ...(type !== undefined ? { type } : {}),
      ...(size !== undefined ? { sizeBytes: size } : {}),
    };
  }
  return {
    requested,
    exists: false,
    ...(matchedRoot ? {} : { refused: '路径不在任何已登记工作区内（判定者只做工作区侦察，不做全盘探测）' }),
  };
}
