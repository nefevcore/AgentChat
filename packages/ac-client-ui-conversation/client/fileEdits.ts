// ============================================================
// ac-client-ui-conversation/client/fileEdits.ts —— 文件编辑
// 面板纯函数层（右侧栏「文件编辑」选区数据面）
//
// cr-1822 范式重构：面板从「会话消息流重放」转为「文件版本优先」。
// 原 replayFiles / applySnapshots / applyDiskFinals / editStepsOf 一族
//（按工具调用参数逆向重推文件内容）整体退役——内容事实源 = 宿主落盘
// 版本链（fileVersions/chain，cr-1653），本层只做三件事：
//   1. extractFileEdits —— 消息流 → 编辑事件（会话文件清单补全 +
//      每文件编辑计数 / 末次编辑时刻；不再重放内容）；
//   2. buildVersions —— 版本链条目 → 节点模型（git log 心智：一个节点
//      = 一个内容状态，diff = 相对父节点）：
//        · read 锚点新哈希 = 外部产生的版本（非工具写入，由某 Agent
//          读取时发现）→ 'external' 节点（cr-1664「整体过滤 read」口径
//          修订：过滤会把外部版本藏起来、把它带来的变化算进下一条工具
//          写入的 diff）；哈希已在链上的锚点 = 纯观察，跳过；
//        · 缺口：条目 prev ≠ 链上前一哈希 ⇒ 中间有未归因外部修改
//          （contiguous=false，列表画分隔行、diff 标题附注）；
//        · parent = 链上前一节点哈希（diff 基准单源；contiguous 时
//          等于条目 prev）。
//   3. groupVersions / sessionDeltaOf —— 节点按「写入会话 × 写入者」
//      连续段分组（列表分段绘制单元）；本会话净变更 = 首个本会话写入
//      的 parent → 末个本会话写入的 hash。
//
// 纯函数层纪律（同 feed.ts）：零 vue/cordis 依赖，可独立单测。
// ============================================================

import type { ChatMessage } from './types.ts';

/** 编辑事件工具名（可追踪面） */
const FILE_EDIT_TOOLS = new Set(['write', 'edit', 'str_replace_editor']);

/** 编辑动作类型 */
export type FileEditAction = 'create' | 'overwrite' | 'edit' | 'insert' | 'replace' | 'unknown';

/** 从消息流提取的单条编辑事件（时间序） */
export interface FileEditEvent {
  /** 工具调用 id（直播与历史均携带；同一步内唯一） */
  callId: string;
  /** 工具名：write / edit / str_replace_editor */
  tool: string;
  /** 归一化动作 */
  action: FileEditAction;
  /** 目标文件路径（参数原样；空串 = 无法解析——事件仍保留供列表展示） */
  path: string;
  /** 执行成功与否（ok:false / error = 失败——失败编辑不计入清单） */
  ok: boolean;
  /** 执行者 Agent id（群聊多 Agent 场景；缺省 ''） */
  agentId: string;
  /** 消息时间戳（epoch ms；清单排序锚） */
  timestamp: number;
  /** 工具报告的 +N（结果 diff_added；缺省 undefined） */
  added?: number;
  /** 工具报告的 -M（结果 diff_removed） */
  removed?: number;
}

/** 参数宽松形态（直播 = 对象；历史 = JSON 字符串） */
function looseArgsOf(raw: unknown): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
  }
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  return {};
}

/** 结果宽松形态（直播 tool 消息 content = JSON 字符串；历史 toolCalls[].result = 对象（ToolResult {ok,output} 或裸 output）） */
function looseResultOf(msg: ChatMessage | undefined, tc: unknown): Record<string, unknown> | null {
  const parse = (v: unknown): Record<string, unknown> | null => {
    if (v == null) return null;
    if (typeof v === 'string') {
      try { return JSON.parse(v) as Record<string, unknown>; } catch { return null; }
    }
    if (typeof v === 'object') return v as Record<string, unknown>;
    return null;
  };
  /** ToolResult {ok, output} 包装层解包（output 为对象时）；裸对象原样 */
  const unwrap = (o: Record<string, unknown> | null): Record<string, unknown> | null =>
    o !== null && typeof o.output === 'object' && !Array.isArray(o.output)
      ? { ...(o.output as Record<string, unknown>), ok: o.ok ?? true }
      : o;
  return unwrap(parse((tc as { result?: unknown } | undefined)?.result))
    ?? unwrap(parse(msg?.content));
}

function pathOf(args: Record<string, unknown>): string {
  const p = args.file_path ?? args.filePath ?? args.path;
  return typeof p === 'string' ? p.trim() : '';
}

function actionOf(tool: string, args: Record<string, unknown>): FileEditAction {
  if (tool === 'write') return 'overwrite';
  if (tool === 'edit') return 'edit';
  if (tool === 'str_replace_editor') {
    const cmd = typeof args.command === 'string' ? args.command : '';
    if (cmd === 'create') return 'create';
    if (cmd === 'str_replace') return 'replace';
    if (cmd === 'insert') return 'insert';
    return 'unknown'; // view 等只读命令——extractFileEdits 已过滤
  }
  return 'unknown';
}

/**
 * 从消息流提取编辑事件（时间序）。
 *
 * 遍历 role:'agent' 消息的 toolCalls（直播与历史双形态——历史按步
 * 展开后 assistant 气泡带 tool_calls、工具结果在同 call 的 result
 * 字段或 role:'tool' 消息；直播结果在 role:'tool' 消息 content）。
 * view 等只读命令跳过；失败调用保留（清单计数只取 ok）。
 */
export function extractFileEdits(messages: ChatMessage[]): FileEditEvent[] {
  const out: FileEditEvent[] = [];
  // 直播形态结果查找索引（callId → role:'tool' 消息）：原逐调用 messages.find
  // 为 O(M×C)——长会话（面板自动拉全历史）数千消息时平方级，一次遍历建表消解。
  // 同 callId 多条 tool 消息取【最后】一条（与 find 首条语义的差异仅在异常消息流，
  // 正常流 callId 唯一——以最后落账为准与直播落点语义一致）。
  let toolMsgOf: Map<string, ChatMessage> | null = null;
  const lazyToolIndex = (): Map<string, ChatMessage> => {
    if (toolMsgOf) return toolMsgOf;
    toolMsgOf = new Map();
    for (const msg of messages) {
      if (msg.role === 'tool' && typeof msg.tool_call_id === 'string') toolMsgOf.set(msg.tool_call_id, msg);
    }
    return toolMsgOf;
  };
  for (const m of messages) {
    if (m.role !== 'agent' || !Array.isArray(m.toolCalls)) continue;
    for (const tc of m.toolCalls as unknown as Array<Record<string, unknown>>) {
      const name = typeof tc.name === 'string' ? tc.name : '';
      if (!FILE_EDIT_TOOLS.has(name)) continue;
      const args = looseArgsOf(tc.arguments ?? (tc as { function?: { arguments?: string } }).function?.arguments);
      const action = actionOf(name, args);
      if (action === 'unknown') continue; // str_replace_editor view 等只读命令
      const path = pathOf(args);
      if (!path) continue;
      // 结果：同消息 toolCalls[].result（历史）→ role:'tool' 消息（直播）
      const callId = typeof tc.id === 'string' ? tc.id : '';
      const toolMsg = callId ? lazyToolIndex().get(callId) : undefined;
      const result = looseResultOf(toolMsg, tc) ?? {};
      const ok = result.ok !== false && result.error === undefined;
      out.push({
        callId: callId || `t-${m.id}-${out.length}`,
        tool: name,
        action,
        path,
        ok,
        agentId: typeof m.agent_id === 'string' ? m.agent_id : '',
        timestamp: m.timestamp,
        added: typeof result.diff_added === 'number' ? result.diff_added : undefined,
        removed: typeof result.diff_removed === 'number' ? result.diff_removed : undefined,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------ 
// 会话文件清单（面板概览层）
// ------------------------------------------------------------ 

/** 清单项：路径 + 本会话编辑聚合 */
export interface SessionFileEntry {
  /** 展示 / 寻址路径（快照 absPath 优先——绝对形态可直接查链） */
  path: string;
  /** 本会话成功编辑次数（消息流口径——历史未拉全时偏少，面板标注 ≥） */
  edits: number;
  /** 末次编辑时刻（无事件 = 0——快照在场但消息流缺事件） */
  lastAt: number;
}

/** 路径归一键（分隔符统一——Windows 盘符路径与正斜杠形态同键） */
function pathKeyOf(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 版本指纹（git 心智：内容哈希前 8 位——行副文 / 对比标签用；不显会漂的序号） */
export function fingerprint(hash: string): string {
  return hash.slice(0, 8);
}

/**
 * 会话键 → 标题映射（版本列表他会话段头用——用户不认会话键，认标题）。
 * singles/list 的 SingleSession.id 对 single 会话 = 版本链 conv 键（cr-1653
 * call.conversationId 同源）；对桶（a~b）/ 群会话不在 singles 清单——查不到
 * = 不入表，调用方回落键原形。标题取 title（手改 / auto-title / 账本派生首行）。
 */
export function sessionTitlesOf(singles: Array<{ id: string; title?: string }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const s of singles) {
    const t = s.title?.trim();
    if (t) m.set(s.id, t);
  }
  return m;
}

/**
 * 会话文件清单 = 快照路径（服务端首见事实，含新建文件）∪ 消息流成功
 * 编辑事件路径（快照 RPC 缺席时兜底；事件路径可能相对——由链 RPC 按会话
 * 上下文解析）。同键合并：快照路径胜出（绝对形态），事件提供计数 / 时刻。
 * 排序（cr-1841）：按文件基名字典序（用户在清单里是按名找文件），同名按全路径；
 * 原按末次编辑时刻倒序——每次写入后清单整体重排，正在找的文件会跳位。
 */

/** 清单排序键：基名（最后一段）字典序，同基名按全路径——用真实 code point 序而非
 *  localeCompare：路径比较要稳定、不随运行环境区域变（Windows / Linux 同清单同序） */
export function fileBaseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i >= 0 ? p.slice(i + 1) : p;
}
function compareFileName(a: string, b: string): number {
  const byBase = fileBaseName(a) < fileBaseName(b) ? -1 : fileBaseName(a) > fileBaseName(b) ? 1 : 0;
  return byBase || (a < b ? -1 : a > b ? 1 : 0);
}
export function sessionFilesOf(snapshotPaths: string[], events: FileEditEvent[]): SessionFileEntry[] {
  const byKey = new Map<string, SessionFileEntry>();
  for (const p of snapshotPaths) {
    if (!p) continue;
    byKey.set(pathKeyOf(p), { path: p, edits: 0, lastAt: 0 });
  }
  for (const ev of events) {
    if (!ev.ok || !ev.path) continue;
    const key = pathKeyOf(ev.path);
    const cur = byKey.get(key);
    if (cur === undefined) { byKey.set(key, { path: ev.path, edits: 1, lastAt: ev.timestamp }); continue; }
    cur.edits += 1;
    if (ev.timestamp > cur.lastAt) cur.lastAt = ev.timestamp;
  }
  return [...byKey.values()].sort((a, b) => compareFileName(a.path, b.path));
}

// ------------------------------------------------------------ 
// 版本链 → 节点模型（文件版本优先，cr-1822）
// ------------------------------------------------------------ 

/** 链上单条（RPC entries[] 元素——VersionEntry 同形 + 宿主解析的 agentName） */
export interface VersionEntryLike {
  /** 写入时刻（epoch ms） */
  ts: number;
  /** 写入者 Agent（外部修改 = null） */
  agent: string | null;
  /** Agent 显示名（宿主 displayNameOf 解析；无名 / 外部修改缺席——回落 agent id） */
  agentName?: string;
  /** 写入者会话键（对桶原样 a~b；外部修改 = null） */
  conv: string | null;
  /** 工具名（外部修改 = null；read = 观察锚点——非变更） */
  tool: string | null;
  /** 行级 +N（外部修改 / 无 prev 全文 = null） */
  added: number | null;
  /** 行级 -M */
  removed: number | null;
  /** 全文 blob 是否在场（超限 / 二进制只记哈希——diff / 全文不可用） */
  blob: boolean;
  /** 写入前内容哈希（新建 / 未知 / read 锚点 = null） */
  prev: string | null;
  /** 写入后内容哈希（= blob 名；diff / 全文 RPC 的寻址键） */
  next: string;
}

/** 节点种类：write = 工具写入（有归因）；external = 外部产生的版本（写入者未归因） */
export type VersionKind = 'write' | 'external';

/** 版本节点（一个节点 = 一个内容状态；diff 基准 = parent） */
export interface VersionNode {
  /** 节点序（时间序） */
  index: number;
  /** 本版内容哈希（blob 寻址键） */
  hash: string;
  ts: number;
  /** 写入者 Agent（external = null） */
  agent: string | null;
  /** 写入者显示名（external = undefined） */
  agentName?: string;
  /** 写入会话键（external = null） */
  conv: string | null;
  /** 工具名（write / edit / str_replace_editor / pwsh / bash…；external = null） */
  tool: string | null;
  added: number | null;
  removed: number | null;
  blob: boolean;
  /** 父版本哈希 = 链上前一节点（首节点 = null = 无更早版本记录） */
  parent: string | null;
  /** 条目 prev 与父版本一致（false = 中间有未归因外部修改——diff 基准仍是 parent，
   *  所见变更含外部修改部分） */
  contiguous: boolean;
  kind: VersionKind;
  /** external 节点的发现者显示名（read 锚点归因——「由 X 读取时发现」；缺席 = 未知） */
  observedBy?: string;
  /** 写入会话 = 当前会话（本会话段） */
  inCurrentSession: boolean;
}

/**
 * 落盘链 → 版本节点。
 *  · read 锚点：next 已在链上 = 纯观察跳过；新哈希 = 外部版本（noteRead
 *    只在「read 到的内容在链上无 blob」时落锚点——首次接触非工具写入的
 *    文件，该内容不是任何工具写的），agent/conv 字段是发现者不是写入者
 *    → 节点 agent/conv/tool 置空，发现者进 observedBy；
 *  · agent null / tool null 条目 = 外部修改（格式允许的归因缺席）；
 *  · 其余 = 工具写入，字段原样。
 *  conv 匹配 = 字符串全等（面板 conversationId 与工具执行时 call.conversationId
 *  同源：single = 会话 id，pair = 对桶键 a~b）；currentConversationId 为 null
 *  = 全部不标。
 */
export function buildVersions(entries: VersionEntryLike[], currentConversationId: string | null): VersionNode[] {
  const nodes: VersionNode[] = [];
  const seenHash = new Set<string>();
  for (const e of entries) {
    const isRead = e.tool === 'read';
    if (isRead && seenHash.has(e.next)) continue;
    const external = isRead || e.agent === null || e.tool === null;
    const parent = nodes.at(-1)?.hash ?? null;
    nodes.push({
      index: nodes.length,
      hash: e.next,
      ts: e.ts,
      agent: external ? null : e.agent,
      agentName: external ? undefined : e.agentName,
      conv: external ? null : e.conv,
      tool: external ? null : e.tool,
      added: e.added,
      removed: e.removed,
      blob: e.blob,
      parent,
      contiguous: parent === null || e.prev === parent,
      kind: external ? 'external' : 'write',
      ...(isRead ? { observedBy: e.agentName ?? e.agent ?? undefined } : {}),
      inCurrentSession: !external && currentConversationId !== null && e.conv === currentConversationId,
    });
    seenHash.add(e.next);
  }
  return nodes;
}

/** 连续段（列表分段绘制单元）：同「写入会话 × 写入者」的相邻节点 */
export interface VersionGroup {
  /** 会话键（external 段 = null） */
  conv: string | null;
  /** 写入者（external 段 = null） */
  agent: string | null;
  agentName?: string;
  kind: VersionKind;
  inCurrentSession: boolean;
  /** 段首 / 段尾节点下标（闭区间） */
  first: number;
  last: number;
}

/** 节点 → 连续段（保持时间序；空 = 空段） */
export function groupVersions(nodes: VersionNode[]): VersionGroup[] {
  const out: VersionGroup[] = [];
  for (const n of nodes) {
    const last = out.at(-1);
    if (last !== undefined && last.conv === n.conv && last.agent === n.agent) { last.last = n.index; continue; }
    out.push({
      conv: n.conv, agent: n.agent, agentName: n.agentName, kind: n.kind,
      inCurrentSession: n.inCurrentSession, first: n.index, last: n.index,
    });
  }
  return out;
}

/** 本会话净变更（面板默认选中项） */
export interface SessionDelta {
  /** 本会话写入节点下标（时间序） */
  writes: number[];
  /** 基准 = 首个本会话写入的 parent（null = 本会话新建——无更早版本，全文皆新增） */
  from: string | null;
  /** 终版 = 末个本会话写入的 hash */
  to: string;
  /** 区间内非本会话节点数（外部修改 / 他会话写入穿插——净变更含之，列表标注） */
  interleaved: number;
}

/** 本会话净变更：无本会话写入 = null */
export function sessionDeltaOf(nodes: VersionNode[]): SessionDelta | null {
  const writes = nodes.filter((n) => n.inCurrentSession && n.kind === 'write').map((n) => n.index);
  const first = writes.at(0);
  if (first === undefined) return null;
  const last = writes[writes.length - 1];
  return { writes, from: nodes[first].parent, to: nodes[last].hash, interleaved: last - first + 1 - writes.length };
}

/** 版本链 GC 双限（RPC 随链返回的 limits——前端不自持常量） */
export interface VersionLimits {
  keepPerFile: number;
  maxAgeDays: number;
}

/** 整链距保留期到期不足此天数 = 「临近」（列表顶部标注） */
const RETENTION_WARN_DAYS = 7;
const DAY_MS = 86_400_000;

/** GC 截断标注（读面诚实性——cr-1664 方案 A：读面接受截断、UI 标注、不改 GC）。
 *  GC 语义（VersionStore.gc）：单文件链只保留最近 keepPerFile 条（按链尾截断）；
 *  链尾（最近一次写入）超龄 maxAgeDays → 整目录清理（无逐条过期）。 */
export interface TimelineTruncation {
  /** 链长已达保留上限——更早的版本可能已被截尾（按落盘条数计，含 read 锚点） */
  capped: boolean;
  /** 整链距保留期到期的天数（链尾起算；≤ RETENTION_WARN_DAYS 才报，否则 null） */
  expiresInDays: number | null;
}

export function timelineTruncation(
  entries: Array<{ ts: number }>,
  limits: VersionLimits,
  now: number = Date.now(),
): TimelineTruncation {
  const tail = entries.at(-1);
  if (tail === undefined) return { capped: false, expiresInDays: null };
  const days = Math.ceil((tail.ts + limits.maxAgeDays * DAY_MS - now) / DAY_MS);
  return {
    capped: entries.length >= limits.keepPerFile,
    expiresInDays: days <= RETENTION_WARN_DAYS ? Math.max(days, 0) : null,
  };
}

/** 文本 → 行列表（cr-1827）：尾随换行产生的末位空串不是真实行（源码常以换行结束，
 *  split 会多出一个空串）——行数 = 返回数组长度，调用方不再各写一套剥尾算法。 */
export function textLines(text: string): string[] {
  const ls = text.split('\n');
  if (ls.length > 1 && ls[ls.length - 1] === '') ls.pop();
  return ls;
}
