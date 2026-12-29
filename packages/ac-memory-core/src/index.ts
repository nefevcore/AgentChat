// ============================================================
// ac-memory-core/src/index.ts —— 记忆时间线渲染/解析纯库
//
// 正本：docs/design/platform/memory-timeline-v3.md（v3 四型 + 问题链，cr-2172；
// 单轴时间线的原始设计见 archive/platform/memory-timeline-plan.md）。
// 单文件 files/<agentId>/memory/timeline.md，条目 = 头注释（宿主铸造：at /
// origin=写入时会话标识 / seq / peers / tags / kind·thread·observe 等链字段）
// + 正文。seq 取头注释物化的单调号，无物化号时按位置派生 1-based——零计数器
// 状态。
//
// 本库只做纯计算（零 cordis 依赖）：条目头铸造 / 容错解析、快照 / delta
// 确定性渲染（legacy 尾部预算装载器；index 布局 = 身份块 + 问题簿索引 +
// 最近记录三段）、问题链派生（thread 显式 > links 收编 > 正文合并/更正引用 >
// 自开）、grep 过滤轴语义。I/O（读写文件 / origin 铸造）住 ac-memory 服务。
//
// 容错（fs 裸写破坏头）：头解析失败 → 条目降级为纯文本行（grep/渲染
// 不崩，丢失元数据轴）。协议正确性不依赖头的真实性（H<S 自愈、seq
// 位置派生）。
// ============================================================
import { estimateTokens } from 'ac-text-budget';

/** 条目四型（cr-2172）：型决定生命周期与注入策略——身份恒在 / 规则索引在场 /
 * 记录只检索 / 状态限时装载、过期交 dream 沉降 */
export type MemoryKind = 'identity' | 'rule' | 'record' | 'state';

const KINDS: readonly string[] = ['identity', 'rule', 'record', 'state'];

/** 标签 → 型的缺省推导（写口未带 kind 的存量条目；首个命中生效）。复合标签取 `·` 前首段
 * （`判据·环境` → 判据）；同义标签只收常见几例——词表外标签一律按记录（不注入，最安全） */
const KIND_BY_TAG: ReadonlyMap<string, MemoryKind> = new Map([
  ['档案', 'identity'],
  ['名册', 'identity'],
  ['偏好', 'identity'],
  ['教训', 'rule'],
  ['约定', 'rule'],
  ['判据', 'rule'],
  ['口径', 'rule'],
  ['纪律', 'rule'],
  ['规则', 'rule'],
  ['原则', 'rule'],
  ['机制', 'rule'],
  ['待办', 'state'],
  ['事实', 'record'],
  ['记录', 'record'],
  ['发现', 'record'],
]);

/** 验证事件（observe:<target> hit|miss|partial）：miss 即复发；缺省 outcome = hit */
export interface MemoryObserve {
  target: string;
  outcome: 'hit' | 'miss' | 'partial';
}

/** 记忆条目（解析产物；seq 物化号优先，缺省位置派生 1-based） */
export interface MemoryEntry {
  /** 条目序号（头注释物化 seq 优先，缺省位置派生 1-based）。物化 seq 单调：删除零漂移、跨会话句柄稳定 */
  seq: number;
  /** seq 是否为文件物化值（头注释带合法 seq:N 字段）——位置派生兜底时为 false。
   * 顺编保号与 forget 句柄守卫必须依赖本标记：parse 产物的 seq 值本身
   * 无法区分物化/派生（无 seq 条目的派生值会撞上物化 max）。 */
  materialized?: boolean;
  /** 头注释铸造时间（ISO 串；容错降级行为 undefined） */
  at?: string;
  /** 写入时会话标识（1v1 对键 / g:群id / gid~member 等；降级缺失） */
  origin?: string;
  /** 关联端点（逗号分隔，Agent 侧可选提供） */
  peers?: string[];
  /** 分类标签（Agent 侧可选提供） */
  tags?: string[];
  /** 四型（缺省由标签推导，见 kindOfEntry） */
  kind?: MemoryKind;
  /** 问题链 id：`#N`（本时间线条目号，N = 开启条 seq）或外部体系 id（cr-N / ISSUE-N / §21.x / 原则 N / goal id） */
  thread?: string;
  /** 跨 Agent 条目引用（`<agent>#<seq>`） */
  ref?: string;
  /** 规则的适用条件 / 预期（有 expect 无 observe = 验证欠账） */
  expect?: string;
  /** 一行索引句（根因 → 规则；问题簿索引行首选来源） */
  summary?: string;
  /** 验证事件 */
  observe?: MemoryObserve;
  /** 规则已固化形态（`mechanism` = 已进脚本/字段/守门） */
  fix?: string;
  /** 规则成立时的环境（模型名@行集指纹；≠ 当前 = 待重验） */
  env?: string;
  /** 状态型过期时刻（ISO；过期后不注入，留待 dream 沉降） */
  until?: string;
  /** 收编进本条问题链的既有条目 seq（backfill 用——不改写原件头） */
  links?: number[];
  /** 正文（头注释行之后的全部行，trim 尾空白） */
  content: string;
  /** 头解析失败（降级行——元数据轴不可用，正文仍可渲染） */
  degraded?: boolean;
}

/** 头注释行形如：<!-- at:2026-12-08T14:32 | origin:g:前端群 | seq:12 | kind:rule | thread:#7 -->。
 * 取头内文本用懒惰匹配到行尾 `-->`（值里允许出现 `>`——summary/expect 常含「A > B」「<名>.vN」；
 * `-->` 本身由铸造侧净化成 `--›`，不会提前结束头）。旧正则 `[^>]*` 遇值内 `>` 整头失配，条目会被并入前一条正文
 * （cr-2172 推广中 writer #265/#280 实锤）。 */
const HEADER_RE = /^<!--\s*(.*?)\s*-->$/;

/** 头内字段分隔：k:v 键值对以 | 分隔 */
function parseHeaderFields(inner: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of inner.split("|")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out.set(key, value);
  }
  return out;
}

function csv(value: string | undefined): string[] | undefined {
  if (value === undefined || !value) return undefined;
  const items = value.split(",").map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/** 链字段铸造/解析共用：头字段值不得含 `|`（分隔符）、`-->`（头结束）与换行 */
function sanitizeField(value: string): string {
  return value.replace(/-->/g, '--›').replace(/\|/g, '/').replace(/\s*\n\s*/g, ' ').trim();
}

/** 条目链字段 → 头注释字段串（mint / forget 归档 / 头行重建三处同源） */
function metaFields(m: Pick<MemoryEntry, 'kind' | 'thread' | 'ref' | 'expect' | 'summary' | 'observe' | 'fix' | 'env' | 'until' | 'links'>): string[] {
  const out: string[] = [];
  const push = (key: string, value: string | undefined): void => {
    const s = value === undefined ? '' : sanitizeField(value);
    if (s !== '') out.push(`${key}:${s}`);
  };
  push('kind', m.kind);
  push('thread', m.thread);
  push('ref', m.ref);
  push('expect', m.expect);
  push('summary', m.summary);
  if (m.observe !== undefined) push('observe', `${m.observe.target} ${m.observe.outcome}`);
  push('fix', m.fix);
  push('env', m.env);
  push('until', m.until);
  if (m.links !== undefined && m.links.length > 0) push('links', m.links.join(','));
  return out;
}

function parseObserve(raw: string | undefined): MemoryObserve | undefined {
  if (raw === undefined || raw === '') return undefined;
  const m = /^(\S+)(?:\s+(hit|miss|partial))?$/.exec(raw);
  if (m === null) return undefined;
  return { target: m[1], outcome: ((m[2] as string | undefined) ?? 'hit') as MemoryObserve['outcome'] };
}

/**
 * 解析时间线全文为条目流。
 *   · 以头注释行分界：头注释行开启新条目，其后正文行累积至下一头；
 *   · 无头前导正文（人工编辑/损坏）→ 各行各自成为降级条目；
 *   · 头字段格式坏（时间戳非 ISO 等）→ 条目降级（at 缺失，正文保留）。
 */
export function parseTimeline(text: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  let current: MemoryEntry | null = null;
  const push = (entry: MemoryEntry): void => {
    // tags 轴权威 = 正文前缀（`[date] [tag|tag] 正文`——Agent 直写通道）：首行
    // 带前缀标签段则提升覆盖；无前缀段保留头注释 tags（头注释形态兼容）。
    const m = entry.content.match(/^\[\d{4}-\d{2}-\d{2}\]\s+\[([^\]\n]+)\]/);
    if (m) entry.tags = m[1].split("|").map((t) => t.trim()).filter(Boolean);
    entry.seq = entry.seq > 0 ? entry.seq : entries.length + 1; // 物化 seq 优先，缺省位置派生
    entries.push(entry);
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trimEnd();
    const m = HEADER_RE.exec(line);
    if (m) {
      if (current) push(current);
      const fields = parseHeaderFields(m[1]);
      const at = fields.get("at") ?? fields.get("timestamp");
      const origin = fields.get("origin");
      if (at === undefined && origin === undefined && fields.size === 0) {
        // 空/坏头：降级条目（正文照常累积）
        current = { seq: 0, content: "", degraded: true };
      } else {
        const seqRaw = fields.get("seq");
        const materialized = seqRaw !== undefined && /^\d+$/.test(seqRaw) && Number(seqRaw) > 0;
        const kindRaw = fields.get("kind");
        const untilRaw = fields.get("until");
        current = {
          seq: materialized ? Number(seqRaw) : 0,
          ...(materialized ? { materialized: true } : {}),
          at: at !== undefined && !Number.isNaN(Date.parse(at)) ? at : undefined,
          origin,
          peers: csv(fields.get("peers")),
          tags: csv(fields.get("tags")),
          ...(kindRaw !== undefined && KINDS.includes(kindRaw) ? { kind: kindRaw as MemoryKind } : {}),
          ...(fields.get("thread") ? { thread: fields.get("thread") } : {}),
          ...(fields.get("ref") ? { ref: fields.get("ref") } : {}),
          ...(fields.get("expect") ? { expect: fields.get("expect") } : {}),
          ...(fields.get("summary") ? { summary: fields.get("summary") } : {}),
          ...(parseObserve(fields.get("observe")) !== undefined ? { observe: parseObserve(fields.get("observe"))! } : {}),
          ...(fields.get("fix") ? { fix: fields.get("fix") } : {}),
          ...(fields.get("env") ? { env: fields.get("env") } : {}),
          ...(untilRaw !== undefined && !Number.isNaN(Date.parse(untilRaw)) ? { until: untilRaw } : {}),
          ...(csv(fields.get("links")) !== undefined
            ? { links: csv(fields.get("links"))!.map(Number).filter((n) => Number.isInteger(n) && n > 0) }
            : {}),
          content: "",
          degraded: at === undefined ? true : undefined,
        };
      }
      continue;
    }
    if (!line.trim()) {
      // 空行：条目间分隔（丢）或正文内空行（保留在条目内）
      if (current) current.content += current.content ? "\n" : "";
      continue;
    }
    // 无头区（fs 裸写/人工编辑）：带 [date] 前缀的行 = 独立 log 条（前缀即边界，
    // 自提取 at/tags 轴自愈）；无前缀裸行并入当前条目（多行一段语义）。
    // 正牌头注释条目（degraded 无标志）的正文行不参与切分——多行正文允许日期开头。
    const isLogLine = /^\[\d{4}-\d{2}-\d{2}\]/.test(line);
    if (isLogLine && current?.degraded === true) {
      push(current);
      current = null;
    }
    if (current) {
      current.content += (current.content ? "\n" : "") + line;
    } else {
      const dateM = /^\[(\d{4}-\d{2}-\d{2})\]/.exec(line);
      const tagsM = /^\[\d{4}-\d{2}-\d{2}\]\s+\[([^\]\n]+)\]/.exec(line);
      current = {
        seq: 0,
        ...(dateM ? { at: new Date(`${dateM[1]}T00:00:00.000Z`).toISOString() } : {}),
        ...(tagsM ? { tags: tagsM[1].split("|").map((t) => t.trim()).filter(Boolean) } : {}),
        content: line,
        degraded: true,
      };
    }
  }
  if (current) push(current);
  // 条目正文 trim（头后首尾空行丢弃）；空内容条目滤除（文件尾残留空头）
  return entries
    .map((e) => ({ ...e, content: e.content.trim() }))
    .filter((e) => e.content.length > 0);
}

/** 条目的型：显式 kind 优先，缺省按正文标签推导（无标签 = 记录） */
export function kindOfEntry(e: MemoryEntry): MemoryKind {
  if (e.kind !== undefined) return e.kind;
  for (const t of e.tags ?? []) {
    const k = KIND_BY_TAG.get(t.split('·')[0]);
    if (k !== undefined) return k;
  }
  return 'record';
}

/** 状态型过期判定（until 已过）；非状态型恒不过期 */
export function isExpired(e: MemoryEntry, now: number): boolean {
  return e.until !== undefined && Date.parse(e.until) < now;
}

/** 问题链 id 归一：`169` / `#169` → `#169`；外部 id 原样（去首尾空白） */
export function normalizeThreadId(raw: string): string {
  const s = raw.trim();
  const m = /^#?(\d+)$/.exec(s);
  return m !== null ? `#${m[1]}` : s;
}

/** 正文里的链式引用词（合并/更正/取代/承接既有条目）——首个 `#N` 即所挂问题 */
const BODY_LINK_RE = /(合并原|合并|更正|取代|接|承|修订|作废)\s*[#＃](\d+)/;

/** 问题链（同根因条目的集合 + 派生统计；问题簿索引行 = 一链一行） */
export interface MemoryThread {
  /** 归一 id：`#169` 或外部体系 id */
  id: string;
  /** 成员 seq（升序） */
  seqs: number[];
  kind: MemoryKind;
  /** 最新一条带 summary 成员的索引句 */
  summary?: string;
  /** 最新一条 expect */
  expect?: string;
  /** 已固化（任一成员 fix:mechanism） */
  fix: boolean;
  /** 任一成员声明的成立环境 */
  env?: string;
  miss: number;
  hit: number;
  partial: number;
  /** 最新成员（seq 最大） */
  latest: MemoryEntry;
  /** 非单例或根条目显式挂链——false = 孤立条目（dream 归链对象） */
  linked: boolean;
}

export interface ThreadIndex {
  threads: MemoryThread[];
  /** seq → 链 id */
  threadIdOf: Map<number, string>;
  /** seq → 型（含 links 收编后的推导） */
  kindOf: Map<number, MemoryKind>;
}

/**
 * 派生问题链（纯函数，不改写文件）：
 *   1. 根 id：显式 thread > 被他条 links 收编 > observe 目标 > 正文合并/更正引用 > 自开（#seq）；
 *      引用链传递到根（A 承 B、B 更正 C ⇒ 同归 C），环/悬空引用按字面 id 归组。
 *   2. links 收编同时收编型：被收编条目无显式 kind 时取收编条的型（backfill 把
 *      标成「教训」的研究轮次归为记录，不改原件头）。
 */
export function deriveThreads(entries: MemoryEntry[]): ThreadIndex {
  const bySeq = new Map<number, MemoryEntry>();
  for (const e of entries) bySeq.set(e.seq, e);
  const kindOf = new Map<number, MemoryKind>();
  for (const e of entries) kindOf.set(e.seq, kindOfEntry(e));
  const override = new Map<number, string>();
  const selfId = (e: MemoryEntry): string => normalizeThreadId(e.thread !== undefined ? e.thread : `#${e.seq}`);
  for (const e of entries) {
    if (e.links === undefined) continue;
    const root = selfId(e);
    for (const s of e.links) {
      const target = bySeq.get(s);
      if (target === undefined) continue;
      if (target.kind === undefined) kindOf.set(s, kindOf.get(e.seq)!);
      override.set(s, root);
    }
  }
  const rawRoot = new Map<number, string>();
  for (const e of entries) {
    if (override.has(e.seq)) {
      rawRoot.set(e.seq, override.get(e.seq)!);
      continue;
    }
    if (e.thread !== undefined) {
      rawRoot.set(e.seq, normalizeThreadId(e.thread));
      continue;
    }
    if (e.observe !== undefined) {
      rawRoot.set(e.seq, normalizeThreadId(e.observe.target));
      continue;
    }
    const m = BODY_LINK_RE.exec(e.content);
    rawRoot.set(e.seq, m !== null ? `#${m[2]}` : `#${e.seq}`);
  }
  const threadIdOf = new Map<number, string>();
  const resolve = (seq: number, seen: Set<number>): string => {
    const r = rawRoot.get(seq)!;
    const m = /^#(\d+)$/.exec(r);
    if (m === null) return r;
    const n = Number(m[1]);
    if (n === seq || !bySeq.has(n) || seen.has(n)) return r;
    seen.add(seq);
    return resolve(n, seen);
  };
  for (const e of entries) threadIdOf.set(e.seq, resolve(e.seq, new Set([e.seq])));
  const groups = new Map<string, MemoryEntry[]>();
  for (const e of entries) {
    const id = threadIdOf.get(e.seq)!;
    const list = groups.get(id) ?? [];
    list.push(e);
    groups.set(id, list);
  }
  const threads: MemoryThread[] = [];
  for (const [id, members] of groups) {
    members.sort((a, b) => a.seq - b.seq);
    const latest = members[members.length - 1];
    const rootSeq = /^#(\d+)$/.exec(id);
    const root = rootSeq !== null ? bySeq.get(Number(rootSeq[1])) : undefined;
    const t: MemoryThread = {
      id,
      seqs: members.map((m) => m.seq),
      kind: kindOf.get((root ?? members[0]).seq)!,
      fix: false,
      miss: 0,
      hit: 0,
      partial: 0,
      latest,
      linked: members.length > 1 || (root !== undefined && root.thread !== undefined) || root === undefined,
    };
    let observeSummary: string | undefined;
    for (const m of members) {
      // 索引句 = 规则本身：observe 条目的 summary 是观察笔记，只在链里没有规则句时兜底
      if (m.summary !== undefined) {
        if (m.observe === undefined) t.summary = m.summary;
        else observeSummary = m.summary;
      }
      if (m.expect !== undefined) t.expect = m.expect;
      if (m.env !== undefined) t.env = m.env;
      if (m.fix === 'mechanism') t.fix = true;
      if (m.observe !== undefined) t[m.observe.outcome] += 1;
    }
    if (t.summary === undefined) t.summary = observeSummary;
    threads.push(t);
  }
  threads.sort((a, b) => a.latest.seq - b.latest.seq);
  return { threads, threadIdOf, kindOf };
}

/**
 * 正文行首前缀 `[date] `——日期段由宿主铸造；tags 段由 Agent 直接写进正文
 * （`[date] [tag|tag] 正文`——前缀即标签通道，parse 侧提取为轴）。
 *
 * **日期按本地日历取**：at 是 UTC ISO 串，直接 slice(0,10) 得到的是 UTC 日——
 * 东八区 05:00 前的条目会显示成前一天（本地 11-23 05:36 的条目写成
 * at=…T21:36Z，slice 得 11-22）。所以把 at 转本地时刻后取年月日；
 * 无法解析的 at（降级行/畸形串）回落 slice(0, 10)。
 */
function entryPrefix(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return `[${at.slice(0, 10)}] `;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `[${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}] `;
}

/** 剥离正文自带的日期前缀段（防重复；标签段是 Agent 的内容通道，保留） */
function stripEntryPrefix(content: string): string {
  return content.replace(/^\[\d{4}-\d{2}-\d{2}\]\s?/, "");
}

/**
 * 铸造条目行（memory_write 服务写口/测试共用）：头注释 + 正文，
 * 追加到文件尾的完整文本块（含首尾换行对齐）。origin/at 由宿主
 * 铸造，Agent 不接触。
 *
 * 条目格式约定（log 形态）：正文行首由宿主铸 `[YYYY-MM-DD] ` 日期段；
 * 标签段 `[tag|tag]` 紧随其后由 Agent 直接写进正文（标签唯一通道，parse
 * 侧提取为轴）。正文在时间线里自描述，渲染/人工阅读不依赖头注释。
 * Agent 传入正文若已带日期段则去重（标签段保留）。
 * 链字段（kind/thread/ref/expect/summary/observe/fix/env/until/links）住头注释，
 * 字段串与 parse 对称（forget 的头行重建依赖同一铸造）。
 */
export function mintEntry(input: {
  at: string;
  origin: string;
  peers?: string[];
  /** 物化序号（宿主铸单调节点；缺省不写——兼容无 seq 的头注释形态） */
  seq?: number;
  kind?: MemoryKind;
  thread?: string;
  ref?: string;
  expect?: string;
  summary?: string;
  observe?: MemoryObserve;
  fix?: string;
  env?: string;
  until?: string;
  links?: number[];
  content: string;
}): string {
  const fields = [`at:${input.at}`, `origin:${input.origin}`];
  if (input.seq !== undefined) fields.push(`seq:${input.seq}`);
  if (input.peers && input.peers.length > 0) fields.push(`peers:${input.peers.join(",")}`);
  fields.push(...metaFields(input));
  const body = stripEntryPrefix(input.content.trim());
  return `<!-- ${fields.join(" | ")} -->\n${entryPrefix(input.at)}${body}\n`;
}

/** 快照/delta 渲染参数（快照与 delta 同一预算口径） */
export interface RenderOptions {
  /** token 预算（含统计/说明行；<=0 不截断；缺省 2000） */
  maxTokens?: number;
  /** 最大条目数上限（防超多条碎条挤爆；缺省 200） */
  maxEntries?: number;
  /** 快照布局：index（缺省，cr-2172 三段式）/ legacy（纯尾部预算装载） */
  layout?: 'index' | 'legacy';
  /** 过期判定基准时刻（缺省 Date.now()；测试注入确定性） */
  now?: number;
}

const DEFAULT_MAX_TOKENS = 2000;
const DEFAULT_MAX_ENTRIES = 200;
/** 三段预算份额：身份 ≤ min(600, 25%)、问题簿 50%、余量给最近记录 */
const IDENTITY_TOKENS_CAP = 600;
const IDENTITY_TOKENS_SHARE = 0.25;
const INDEX_TOKENS_SHARE = 0.5;
/** 索引句机械提炼的字符上限 */
const INDEX_SUMMARY_CHARS = 90;
/** 运行日志形态（正文以时刻开头 `MM-DD HH:MM` / `YYYY-MM-DD HH:MM`）——最近段不装载，只可 grep */
const LOG_LIKE_RE = /^\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}|^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}/;

/**
 * 渲染单条（log 形态）：日期段以条目轴（头注释 at）为准重铸、正文首行若
 * 无标签段则从头注释 tags 补（头注释形态兼容）；正文其余原样。降级行裸正文直出。
 */
function renderEntry(e: MemoryEntry): string {
  if (e.at === undefined) return e.content;
  const body = stripEntryPrefix(e.content); // 只剥日期段
  if (body.startsWith("[")) return `${entryPrefix(e.at)}${body}`; // 正文自带标签段
  const tags = e.tags && e.tags.length > 0 ? `[${e.tags.join("|")}] ` : "";
  return `${entryPrefix(e.at)}${tags}${body}`;
}

/** 正文去前缀（日期段 + 标签段）——机械提炼与日志形态判定的输入 */
function bareBody(e: MemoryEntry): string {
  return stripEntryPrefix(e.content).replace(/^\[[^\]\n]+\]\s*/, "");
}

/**
 * 索引句机械提炼（条目无 summary 时的兜底；有 summary 的链直接用 summary）：
 * 首句（到 —— / 。 / ； / 换行；`标题：` 形态取冒号前）截到上限；正文若引
 * 正本（note 路径 / memory 路径 / §x.y / 原则 N）附指针。
 */
function mechanicalSummary(e: MemoryEntry): string {
  const body = bareBody(e).replace(/^[＊*★☆⚠\s]+/, "").replace(/\*\*/g, '');
  // 去开头时刻（`2026-12-28 11:2x：` / `12-28 11:20 `）——否则「标题：」切分只剩日期残片
  const text = body
    .replace(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?x?)?\s*[：:－\-—]?\s*/, '')
    .replace(/^\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?x?\s*[：:－\-—]?\s*/, '');
  let head = text.split(/——|。|；|\n/)[0];
  // 「标题：正文」形态取标题——标题须像话（≥8 个汉字），排除日期/编号残片
  const titled = /^(.{12,80}?)[：:]/.exec(head); // 懒惰：取首个冒号前的标题，不吞时刻里的冒号
  if (titled !== null && (titled[1].match(/[\u4e00-\u9fff]/g)?.length ?? 0) >= 8) head = titled[1];
  if (head.length > INDEX_SUMMARY_CHARS) head = head.slice(0, INDEX_SUMMARY_CHARS) + '…';
  const pointer = /(note\/[\w\-\/\.]+\.md|memory\/[\w\-\/\.]+\.md|§\d+\.\d+(?:\.\d+)*|原则[一二三四五六七八九十百零〇\d]+)/.exec(body)?.[1];
  return pointer !== undefined && !head.includes(pointer) ? `${head} → ${pointer}` : head;
}

/** 链的索引行：`#id 索引句 · ✗miss ✓hit · 机制化 / 待验证` */
export function renderIndexLine(t: MemoryThread): string {
  const counts: string[] = [];
  if (t.miss > 0) counts.push(`✗${t.miss}`);
  if (t.hit > 0) counts.push(`✓${t.hit}`);
  if (t.partial > 0) counts.push(`〜${t.partial}`);
  const marks: string[] = [];
  if (counts.length > 0) marks.push(counts.join(' '));
  if (t.expect !== undefined && t.miss + t.hit + t.partial === 0) marks.push('待验证');
  if (t.fix) marks.push('机制化');
  const head = t.summary !== undefined ? t.summary : mechanicalSummary(t.latest);
  return `${t.id} ${head}` + (marks.length > 0 ? ` · ${marks.join(' · ')}` : '');
}

/** 问题簿排序优先级：复发多、欠账的在前；已机制化沉底；同级按最近活动 */
function indexPriority(t: MemoryThread): number {
  if (t.kind !== 'rule') return -1;
  let p = t.miss * 10 + t.partial * 2;
  if (t.expect !== undefined && t.miss + t.hit + t.partial === 0) p += 1;
  if (t.fix) p -= 100;
  return p;
}

/**
 * 快照渲染（确定性）。index 布局三段：身份块（identity 型最近若干条）/ 问题簿
 * （每个规则链一行，按优先级）/ 最近（记录与未过期状态，运行日志形态不装载）；
 * 统计行 + 溢出注记。legacy 布局 = 预算内最近 M 条整数条。
 */
export function renderSnapshot(entries: MemoryEntry[], options: RenderOptions = {}): string {
  if (entries.length === 0) {
    return "（记忆时间线为空：尚无长期记忆条目）";
  }
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if ((options.layout ?? 'index') === 'legacy') return renderLegacy(entries, maxTokens, maxEntries);
  const now = options.now ?? Date.now();
  const live = entries.filter((e) => !isExpired(e, now));
  const times = live
    .map((e) => e.at)
    .filter((t): t is string => t !== undefined)
    .sort();
  const { threads, kindOf } = deriveThreads(live);
  const rules = threads.filter((t) => t.kind === 'rule');
  const unlinked = rules.filter((t) => !t.linked).length;
  const count = (k: MemoryKind): number => live.filter((e) => kindOf.get(e.seq) === k).length;
  const stat = `（记忆：${live.length} 条 · ${times.length > 0 ? `${times[0].slice(0, 10)} ~ ${times[times.length - 1].slice(0, 10)}` : "时间未知"} · 规则 ${rules.length} 链（未链 ${unlinked}）· 记录 ${count('record')} · 状态 ${count('state')}）`;
  if (maxTokens <= 0) {
    const lines = threads.filter((t) => t.kind === 'rule').map(renderIndexLine);
    const rest = live.filter((e) => kindOf.get(e.seq) !== 'rule').map(renderEntry);
    return [stat, '【问题簿】', ...lines, '【最近】', ...rest].join("\n");
  }
  const shown = new Set<number>();
  const segments: string[][] = [];
  let used = estimateTokens(stat);
  const spend = (line: string, budget: number): boolean => {
    const t = estimateTokens(line);
    if (used + t > budget) return false;
    used += t;
    return true;
  };
  // ① 身份块：identity 型最近若干条（预算 = min(600, 25%)；运行日志形态与超预算长条不进——段内严格预算，
  //    不沿「最新一条独自超预算仍保留」的快照规则，否则一条误标档案的长日志吃光三段）
  const identity = live.filter((e) => kindOf.get(e.seq) === 'identity' && !LOG_LIKE_RE.test(bareBody(e)));
  const { kept: identityKept } = loadTail(identity, 0, Math.min(IDENTITY_TOKENS_CAP, Math.floor(maxTokens * IDENTITY_TOKENS_SHARE)), maxEntries, false);
  const identityLines: string[] = [];
  for (const line of identityKept) if (spend(line, maxTokens)) identityLines.push(line);
  for (const e of identity) if (identityLines.includes(renderEntry(e))) shown.add(e.seq);
  if (identityLines.length > 0) segments.push(['【身份】', ...identityLines]);
  // ② 问题簿：规则链按优先级，预算至 50%（+身份余量）
  const indexBudget = used + Math.floor(maxTokens * INDEX_TOKENS_SHARE);
  const ranked = [...rules].sort((a, b) => indexPriority(b) - indexPriority(a) || (b.latest.at ?? '').localeCompare(a.latest.at ?? '') || a.id.localeCompare(b.id));
  const indexLines: string[] = [];
  for (const t of ranked) {
    const line = renderIndexLine(t);
    if (!spend(line, indexBudget)) break;
    indexLines.push(line);
    for (const s of t.seqs) shown.add(s);
  }
  if (indexLines.length > 0) segments.push(['【问题簿】', ...indexLines]);
  // ③ 最近：记录 + 未过期状态（运行日志形态不装载），余量预算
  const tail = live.filter((e) => {
    const k = kindOf.get(e.seq);
    return (k === 'record' || k === 'state') && !LOG_LIKE_RE.test(bareBody(e));
  });
  const { kept: tailKept } = loadTail(tail, 0, maxTokens - used, maxEntries, false);
  const tailLines: string[] = [];
  for (const line of tailKept) if (spend(line, maxTokens)) tailLines.push(line);
  const tailShown = new Set(tailKept);
  for (const e of tail) if (tailShown.has(renderEntry(e))) shown.add(e.seq);
  if (tailLines.length > 0) segments.push(['【最近】', ...tailLines]);
  const omitted = live.length - shown.size + (entries.length - live.length);
  const parts: string[] = [stat];
  for (const seg of segments) parts.push(...seg);
  if (omitted > 0) {
    parts.push(`（另有 ${omitted} 条未注入${entries.length - live.length > 0 ? '（含已过期状态）' : ''}，memory_grep 可查）`);
  }
  return parts.join("\n");
}

/** legacy 布局：预算内最近 M 条整数条（cr-2172 前的快照形态，settings.memory.layout 回退用） */
function renderLegacy(entries: MemoryEntry[], maxTokens: number, maxEntries: number): string {
  const times = entries
    .map((e) => e.at)
    .filter((t): t is string => t !== undefined)
    .sort();
  const tagSet = new Set<string>();
  for (const e of entries) for (const t of e.tags ?? []) tagSet.add(t);
  const stat = `（记忆时间线：${entries.length} 条 · ${times.length > 0 ? `${times[0].slice(0, 10)} ~ ${times[times.length - 1].slice(0, 10)}` : "时间未知"}${tagSet.size > 0 ? ` · tags: ${[...tagSet].join(",")}` : ""}）`;
  if (maxTokens <= 0) {
    return [stat, ...entries.slice(-maxEntries).map(renderEntry)].join("\n");
  }
  const { kept, omitted } = loadTail(entries, estimateTokens(stat), maxTokens, maxEntries);
  const parts: string[] = [stat];
  if (omitted > 0) {
    parts.push(`（另有 ${omitted} 条更早记忆未注入，memory_grep 可查）`);
  }
  return [...parts, ...kept].join("\n");
}

/**
 * 尾部预算装载（快照/delta 共用）：整数条、保留最近；超 maxEntries 先截；
 * reserved = 头部行已占 token；最新一条即便独自超预算也保留（空体注入比
 * 超预算更糟——单条限幅归写口，不在此截断）。omitted = 入参总数 - 保留数
 * （含 maxEntries 截断部分）。
 *
 * delta 必须同口径预算：会话休眠期间他源写入会堆积，注入行又随会话流每步
 * 重发，无预算一次就能吃进数万 token。
 */
function loadTail(entries: MemoryEntry[], reserved: number, maxTokens: number, maxEntries: number, keepOversize = true): { kept: string[]; omitted: number } {
  const candidate = entries.slice(-maxEntries);
  const kept: string[] = [];
  let used = reserved;
  for (let i = candidate.length - 1; i >= 0; i--) {
    const line = renderEntry(candidate[i]);
    const t = estimateTokens(line);
    if (used + t > maxTokens && (kept.length > 0 || !keepOversize)) break;
    used += t;
    kept.unshift(line);
  }
  return { kept, omitted: entries.length - kept.length };
}

/**
 * delta 渲染（(S, H] 区间条目，升序；origin 过滤由调用方先做；已过期状态
 * 不注入）：头行计区间全量条数，预算口径与快照同（RenderOptions 缺省
 * 2000/200）——预算外只注记「另有 N 条」，锚仍推进到 H、不追赶（追赶 =
 * 每 run 永久加价，比一次截断贵得多）。空区间返回 undefined（调用方据此不注入）。
 */
export function renderDelta(entries: MemoryEntry[], range: { from: number; to: number }, options: RenderOptions = {}): string | undefined {
  const now = options.now ?? Date.now();
  const slice = entries.filter((e) => e.seq > range.from && e.seq <= range.to && !isExpired(e, now));
  if (slice.length === 0) return undefined;
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const head = `（自上次会话后新增记忆 ${slice.length} 条——来自其他会话的长期记忆更新）`;
  if (maxTokens <= 0) {
    return [head, ...slice.slice(-maxEntries).map(renderEntry)].join("\n");
  }
  const { kept, omitted } = loadTail(slice, estimateTokens(head), maxTokens, maxEntries);
  const parts: string[] = [head];
  if (omitted > 0) {
    parts.push(`（另有 ${omitted} 条更早新增记忆未注入，memory_grep 可查）`);
  }
  return [...parts, ...kept].join("\n");
}

/**
 * grep 过滤轴（memory_grep / 服务 grep 共用语义）：
 *   · pattern：JS 正则（new RegExp 编译；语法错抛错由调用方收敛）；
 *   · since/until：时间轴（at 缺失的降级行排除在时间过滤外——无法定位）；
 *   · peer/tag：包含匹配（条目字段含该值即命中）；
 *   · kind / thread：按派生型 / 问题链 id 过滤（thread 接受 `169` / `#169` / 外部 id）；
 *   · before / after：条目 seq 窗口（seq < before / seq > after）——翻页用：输出只给最近 50 条，
 *     溢出注记给最小 seq，再以 before 续翻（backfill 读全量规则的唯一通道；时间轴窗口对同日多条不便）。
 * 匹配目标 = 正文 + origin + tags（peers/tags 头字段），返回命中条目。
 */
export interface GrepQuery {
  pattern?: string;
  since?: string;
  until?: string;
  peer?: string;
  tag?: string;
  kind?: MemoryKind;
  thread?: string;
  before?: number;
  after?: number;
}

export function grepEntries(entries: MemoryEntry[], q: GrepQuery): MemoryEntry[] {
  let re: RegExp | undefined;
  if (q.pattern !== undefined && q.pattern !== "") {
    re = new RegExp(q.pattern, "i");
  }
  const sinceMs = q.since !== undefined ? Date.parse(q.since) : undefined;
  const untilMs = q.until !== undefined ? Date.parse(q.until) : undefined;
  const byChain = q.kind !== undefined || (q.thread !== undefined && q.thread !== "") ? deriveThreads(entries) : undefined;
  const wantThread = q.thread !== undefined && q.thread !== "" ? normalizeThreadId(q.thread) : undefined;
  return entries.filter((e) => {
    if (q.before !== undefined && e.seq >= q.before) return false;
    if (q.after !== undefined && e.seq <= q.after) return false;
    if (byChain !== undefined) {
      if (q.kind !== undefined && byChain.kindOf.get(e.seq) !== q.kind) return false;
      if (wantThread !== undefined && byChain.threadIdOf.get(e.seq) !== wantThread) return false;
    }
    if (re !== undefined) {
      const haystack = [e.content, e.origin ?? "", ...(e.tags ?? [])].join("\n");
      if (!re.test(haystack)) return false;
    }
    if (q.peer !== undefined) {
      if (!(e.peers ?? []).includes(q.peer)) return false;
    }
    if (q.tag !== undefined) {
      if (!(e.tags ?? []).includes(q.tag)) return false;
    }
    if (sinceMs !== undefined || untilMs !== undefined) {
      if (e.at === undefined) return false;
      const t = Date.parse(e.at);
      if (Number.isNaN(t)) return false;
      if (sinceMs !== undefined && !Number.isNaN(sinceMs) && t < sinceMs) return false;
      if (untilMs !== undefined && !Number.isNaN(untilMs) && t > untilMs) return false;
    }
    return true;
  });
}

/** 条目数组渲染为 grep 输出（分组条目级：seq 锚 + log 前缀 + 正文） */
export function renderGrepResult(entries: MemoryEntry[], limit = 50): string {
  if (entries.length === 0) return "（无匹配记忆条目）";
  const shown = entries.slice(-limit);
  const lines = shown.map((e) => `#${e.seq} ${renderEntry(e)}`);
  const overflow = entries.length - shown.length;
  return overflow > 0
    ? [`（更早 ${overflow} 条匹配未展示——memory_grep before:${shown[0].seq} 继续翻）`, ...lines].join("\n")
    : lines.join("\n");
}

/**
 * 文本内最大物化 seq（新条目 seq 的铸造基数——无物化 seq 时归 0）。
 * 行级正则扫描，不整文件 parseTimeline——forget.md 只承担 seq 高水位
 * 守护（不进注入/渲染），按行扫足够且 O(行) 快于 O(parse)。
 */
export function maxSeqOf(text: string): number {
  let max = 0;
  for (const m of text.matchAll(/\bseq:(\d+)/g)) {
    const n = Number(m[1]);
    if (n > max) max = n;
  }
  return max;
}

/**
 * 铸造遗忘归档行（memory_forget 写口——条目移入 forget 文件时宿主重铸单头：
 * 保留 at/origin/peers/seq/链字段 + forgotten 时间戳 + 可选 reason。forget 文件
 * 不进注入/grep，复用 parseTimeline 仅为恢复/审计面）。
 */
export function mintForgotten(e: MemoryEntry, forgottenAt: string, reason?: string): string {
  const fields = [
    `at:${e.at ?? ""}`,
    `origin:${e.origin ?? ""}`,
    `seq:${e.seq}`,
    `forgotten:${forgottenAt}`,
    ...(reason && reason.trim() !== "" ? [`reason:${reason.trim().replace(/\|/g, "/")}`] : []),
    ...(e.peers && e.peers.length > 0 ? [`peers:${e.peers.join(",")}`] : []),
    ...metaFields(e),
  ];
  return `<!-- ${fields.join(" | ")} -->\n${e.content}\n`;
}
