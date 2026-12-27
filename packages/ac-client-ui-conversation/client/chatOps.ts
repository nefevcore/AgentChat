// ============================================================
// ac-client-ui-conversation/client/chatOps.ts —— 聊天面共享操作件
//（chatPresence 单例跨消费面共享）
//
// 持久件：
//   · chatPresence：singles/groups 存在集合（帧路由判别）+ 上传指纹
//     →路径（附件行合成）——api/singles·groups/files 与 feed 事件共写
//   · routeDialog / isUserConversation：preview 帧载荷 → feed 分区
//     （1v1=direct:agentId、single=sid、群成员 run=群分区过滤）
//   · ToolStreams：llm/delta 工具调用参数按 index 累积（delta-end 解析
//     → tool_execution.start 语义）
//   · history 游标：src 轮次 offset → preview 消息 offset
//   · stringifyToolResult/errText：工具终值字符串化
// ============================================================

import type { DialogId } from './feed.ts';
import { directDialog, singleDialog, groupDialog, pairDialog } from './feed.ts';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源
import type { ChatMessage, FormActionUi, FormSpecUi } from './types.ts';

// ---- 存在集合 ----

interface ChatPresence {
  knownSingles: Set<string>;
  knownGroups: Set<string>;
  /** 已知子/任务会话 id：routeDialog 兜底闸用——裸 id 帧
   *  若在此册则不落 direct（子 Agent 会话 / 任务会话 uuid 都不是 1v1 直答桶）。
   *  维护面 = subagents/list 首拉 + subagents/updated 帧（与 knownSingles 同款
   *  presence 设计：就绪前窗口仍可能漏，就绪后正常路由）。 */
  knownChildren: Set<string>;
  /** 上传指纹 → workspace 路径（chat.send 附件行合成；api/files 上传时登记） */
  uploadPaths: Map<string, string>;
}

export const chatPresence: ChatPresence = {
  knownSingles: new Set(),
  knownGroups: new Set(),
  knownChildren: new Set(),
  uploadPaths: new Map(),
};

/** 本地行 id 生成（feed-core/chat-core 共用单源——重复两份迟早走散） */
export function uid(prefix: string) { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; }

// ---- 帧载荷路由（feed 三关的 preview 词汇版） ----

interface FrameKeys {
  /** feed 分区键语义：pair:<a>|<b> / single:<sid> / group:<gid>（群被 isUserConversation 过滤） */
  dialogId: DialogId;
  agentId?: string;
  /** 发送方端点 id（身份而非拓扑词） */
  sender: string;
  /**
   * 信封拓扑词（source：'user'|'agent'|'event'；缺省 '' = 未知——工具级
   * 事件无信封载荷）。'event' = 机制唤醒 run（late-reply 回投 / timer 定点
   * 等）落在用户可见会话——后端 ws-bridge 已按同口径放行广播，前端
   * isForCurrentUser 据此放行（本会话内容，非串台）。
   */
  source: string;
}

/**
 * preview 帧载荷（agentId/conversationId/sender）→ 分区路由。
 * 对键统一：对桶 'a~b' → pair:a|b（含 viewer = 直答可写会话，
 * 不含 = 矩阵只读视角）；single=sid；群成员 run conversationId=gid
 * （feed 群分区由 group/message-posted 驱动，过程流经 isUserConversation
 * 过滤防串台）。conversationId 缺省回退 agent（无会话键的直连 run）→
 * viewer 直答对桶。
 */
export function routeDialog(agent: string | undefined, conversationId: string | undefined, sender?: string, source?: string): FrameKeys | null {
  const conv = conversationId || agent;
  if (!conv) return null;
  const senderKey = typeof sender === 'string' && sender ? sender : '';
  const sourceKey = typeof source === 'string' && source ? source : '';
  if (chatPresence.knownSingles.has(conv)) {
    return { dialogId: singleDialog(conv), ...(agent ? { agentId: agent } : {}), sender: senderKey, source: sourceKey };
  }
  if (chatPresence.knownGroups.has(conv)) {
    if (!agent) return null;
    return { dialogId: groupDialog(conv), agentId: agent, sender: senderKey, source: sourceKey };
  }
  // 对桶：'a~b'（含 a~a 自会话与 user~agent 直答）→ pair 分区
  // 键词法单源：parseKey 判形
  const s = parseKey(conv);
  if (s.shape === 'pair') {
    return { dialogId: pairDialog(s.left, s.right), ...(agent ? { agentId: agent } : {}), sender: senderKey, source: sourceKey };
  }
  // 已知子/任务会话 id（presence 注册面）→ 不落 direct（丢弃，
  // 与 uuid/g- 闸同语义；比词形前缀更可靠——不依赖 sub-/sub_ 命名与 uuid 化）。
  if (chatPresence.knownChildren.has(conv)) return null;
  // 无会话键（loop 直连 run 等）：viewer 直答对桶。词法闸：
  // conv 形状在此不可能合法——uuid 形 = 独立会话键（knownSingles 未就绪/
  // 拉取失败时到达的 single 帧，误落 direct 即 unread 徽章错位到别的
  // Agent——丢弃，presence 就绪后正常路由）；'g-' 前缀 = 群键（群 run
  // 过程流本就不进 1v1）。与服务端键库词法即身份裁决（ac-conv-keys 单源）。
  // 子 Agent 裸 id 帧不在此闸面：键库无子专档（是不是子归注册面），前端
  // conversation 包无子注册面可问（依赖方向 subagent → conversation，
  // 不可逆）；裸子 id 落 direct 与裸 agentId 同款。
  if (!agent) return null;
  if (s.shape !== 'plain') return null; // uuid/g- 形不落 direct（词法闸——单源判形）
  return { dialogId: directDialog(agent), agentId: agent, sender: senderKey, source: sourceKey };
}

/** 群桶过程流过滤（feed.isUserDialog 的 preview 版）：群会话键 → 不进 1v1 流 */
export function isUserConversation(agent: string | undefined, conversationId: string | undefined): boolean {
  const conv = conversationId || agent;
  if (!conv) return true;
  return !chatPresence.knownGroups.has(conv);
}

// ---- 工具调用参数累积（llm/delta toolCalls 分片 → 完整调用） ----

interface ToolCallAcc {
  /** 累积式（对齐 chat() 聚合器）：id/name 分片各自到达即记，双全才成调用 */
  id?: string;
  name?: string;
  buf: string;
}

export interface StreamState {
  sawReasoning: boolean;
  reasoningClosed: boolean;
  /** 思考相位起点（首个 reasoning 片到达时刻；收束时定格耗时 label 用） */
  reasoningStartAt?: number;
  /**
   * 已见工具调用分片（步内相位序自判——textBeforeTools 的直播源）：
   * 首个正文 delta 到达时若为 false → 标记 textBeforeTools=true（正文
   * 先行）；首个工具分片到达时若正文已出现 → 不标（工具先行，缺省序）。
   */
  sawToolCall?: boolean;
  /** 已见正文 delta（相位判定只在首见时刻做一次） */
  sawText?: boolean;
  /** index → 累积（id/name 分片各自到达即记、双全才成调用；argumentsDelta 拼接） */
  tools: Map<number, ToolCallAcc>;
  /**
   * 参数流式阶段已建 preparing 占位的 index 集合（模型生成工具参数的数秒里
   * 前端完全静默——首个分片到达即建占位卡填补）。delta-end 时显式清空
   * （StreamState 寿命延至 run 收束——见 feed-core delta-end）；重复分片 /
   * 冲洗片靠它去重，防止同调用两张卡。
   */
  preps: Set<number>;
  /**
   * 步身份键 → 该步的流式载体消息：step-started / 首 delta 到达时登记，
   * 本步 delta 帧经 meta.stepId O(1) 直达（不做位置扫描）。旧后端帧无
   * stepId 时索引空置，回落启发式。
   */
  carrier: Map<string, ChatMessage>;
  /** 相位标志所属步的 stepId（onStepStart 换步即重置——见 feed-core） */
  phaseStepId?: string;
  /**
   * 步级 seq 已见水位（帧有序性）：stepId → 该步已见最大 seq。llm/delta
   * 帧携带 meta.seq 时按步配对去重——同 stepId 的回退帧（seq < 已见，
   * 重放/迟到旧批）整帧丢弃（重放不回退）。stepId 前缀已含 runId，水位
   * 天然按 run 分段（跨 run 永不混比）；帧无 seq（旧后端）索引空置，
   * 行为不变（缺席回落）。
   */
  lastStepSeq?: Map<string, number>;
}

export function streamOf(streams: Map<string, StreamState>, dialogId: string): StreamState {
  let st = streams.get(dialogId);
  if (!st) {
    st = { sawReasoning: false, reasoningClosed: false, sawToolCall: false, sawText: false, tools: new Map(), preps: new Set(), carrier: new Map() };
    streams.set(dialogId, st);
  }
  return st;
}

/**
 * 参数流式粗提取：从半截 arguments JSON 文本里
 * 尽力截取指定字符串字段的已生成部分。模型写 run_code 的 code 参数可达
 * 数 KB，参数阶段全程（数十秒）卡片只有裸 spinner——粗提取让代码面板
 * 边生成边可见。JSON 未闭合，靠「"field"\s*:\s*"」锚点 + 反向扫描未转义
 * 引号截断；失败（字段未开始/形态意外）返回 undefined 不抛。
 * 转义还原：常见 \n \\ \" \t 还原为字面字符（渲染层显示近似终态）。
 */
export function extractPartialJsonString(buf: string, field: string): string | undefined {
  const key = `"${field}"`;
  const keyAt = buf.indexOf(key);
  if (keyAt < 0) return undefined;
  let i = buf.indexOf('"', keyAt + key.length);
  // 跳过键与冒号后的空白，找到开引号
  while (i >= 0) {
    const between = buf.slice(keyAt + key.length, i);
    if (/^\s*:\s*$/.test(between)) break;
    i = buf.indexOf('"', i + 1);
  }
  if (i < 0) return undefined;
  i += 1; // 进字符串体
  let out = '';
  while (i < buf.length) {
    const ch = buf[i];
    if (ch === '\\') {
      const next = buf.at(i + 1);
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'r') out += '\r';
      else if (next === '"') out += '"';
      else if (next === '\\') out += '\\';
      else if (next === undefined) return out; // 尾部孤立反斜杠
      else out += ch + next;
      i += 2;
      continue;
    }
    if (ch === '"') return out; // 闭合引号（字段完整）
    out += ch;
    i += 1;
  }
  return out; // 未闭合 = 已生成部分
}

/** delta-end 解析参数（JSON 失败降级空对象——卡片少显示参数不崩） */
export function parseArgs(buf: string): Record<string, unknown> {
  try {
    return buf ? (JSON.parse(buf) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---- 工具定义形状（preview ToolDef 扁平 → src OpenAI 形；Token 弹层按 provider 载荷 JSON 估算工具定义开销） ----

export function toToolDefs(defs: Array<{ name: string; description: string; parameters: Record<string, unknown> }>): Array<Record<string, unknown>> {
  return defs.map((d) => ({
    type: 'function',
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}

// ---- 工具终值字符串化（tool/after-execute result.output unknown → 字符串） ----

export function errText(err: unknown): string {
  // 显示层防线：undefined/空串/空 message 原样返回会拼出
  //「生成失败：undefined」红条——兜为可读文本。上游（describeError +
  // settle 兜底）已断源，此为帧字段缺席/旧后端数据下的最后防线。
  const text = err instanceof Error ? err.message
    : typeof err === 'string' ? err
    : err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message)
    : String(err);
  return text.trim() !== '' ? text : '（未知错误）';
}

export function stringifyToolResult(result: { ok: boolean; output?: unknown; error?: string } | undefined, error?: unknown): string {
  // 失败两路都产出 {ok:false, error} 信封 JSON——parseToolResult 归一为
  // status:'error'（纯文本 "Error: …" 会让专用卡片（read/write/edit 等）
  // 解析恒 null → 失败原因在流式与历史中均不可见，仅未知工具的 <pre>
  // 兜底可见）。成功仍为裸 output（parseToolResult 两形都认）。
  if (error !== undefined && error !== null) return JSON.stringify({ ok: false, error: errText(error) });
  if (!result) return '';
  if (!result.ok) {
    return JSON.stringify({
      ok: false,
      error: result.error ?? '工具执行失败',
      ...(result.output !== undefined ? { output: result.output } : {}),
    });
  }
  const out = result.output;
  if (typeof out === 'string') return out;
  if (out === undefined || out === null) return '';
  try {
    return typeof out === 'object' ? JSON.stringify(out, null, 2) : String(out);
  } catch {
    return String(out);
  }
}

// ---- ask_questions 交互载荷归一（live 帧 / interaction/list 恢复记录两形） ----

/** ask_questions 单题（question + 选项；multi: true = 多选，答案为数组） */
export interface AskQuestionsItem {
  question: string;
  options: string[];
  multi?: boolean;
}

/** 待答条目公共面（按 kind 路由 / 排序 / 会话归属的共同字段——chat-core currentOf 的判据） */
export interface PendingUiBase {
  kind: string;
  interaction_id: string;
  agent_id: string;
  key?: string;
  created_at: number;
  timeout_ms: number;
}

/** ask_questions 弹窗状态（chat-core pendingByKind 中 kind='ask_questions' 的载荷形状） */
export interface AskQuestionsUiState extends PendingUiBase {
  kind: 'ask_questions';
  interaction_id: string;
  agent_id: string;
  /** 会话归属键（record.key = conversationId；多 Agent 并发提问时前端按它
   *  路由到各自会话——旧载荷缺省 undefined 回落 agent 匹配） */
  key?: string;
  /** 创建时刻（record.createdAt；多条 pending 并存时排序用） */
  created_at: number;
  /** 全部问题（工具支持最多 5 题——单题即选即发，多题逐题作答后一次提交） */
  questions: AskQuestionsItem[];
  allow_custom: boolean;
  timeout_ms: number;
}

/**
 * 选项文本归一：模型可发 {label, description} 对象形态选项——后端
 * ac-durable-interaction 已归一，此处为恢复路径历史污染数据的同款防御。
 * 规则与后端 optionText 一致；未知键单键对象（映射形 {"选项全文": "alias"}）
 * 取键——与后端归一同步。
 */
function optionTextOf(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const label = typeof o.label === 'string' ? o.label.trim() : typeof o.text === 'string' ? o.text.trim() : '';
    const desc = typeof o.description === 'string' ? o.description.trim() : typeof o.desc === 'string' ? o.desc.trim() : '';
    if (label && desc) return `${label} —— ${desc}`;
    if (label || desc) return label || desc;
    // 映射形兜底：无 label/text/description 键的对象，取首个键为选项文本
    const firstKey = Object.keys(o).at(0);
    return firstKey !== undefined ? firstKey.trim() : '';
  }
  return '';
}

function normalizeOptionList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(optionTextOf).filter((s) => s.length > 0);
}

/**
 * ask_questions 载荷 → 弹窗状态（两形归一）：
 *  · live 帧（durable-interaction/opened）：ws-bridge 已整形——questions 上提为顶层；
 *  · 恢复记录（interaction/list）：原始 store 记录——questions 在 payload 内。
 * 保留全部有效问题（每题 question + options 原样——只取第一题会让 Agent
 * 问多题时其余问题用户无从作答）。
 * timeout_ms：有 deadline 用剩余毫秒（下限 0）；无 deadline = 0（永不自动关
 * ——后端工具在永久等待，前端先关会让用户失去作答入口）。非 ask_questions
 * 载荷 / 无有效问题 → null。
 */
export function pickAskQuestions(r: Record<string, unknown> | null | undefined, now = Date.now()): AskQuestionsUiState | null {
  if (!r || r.kind !== 'ask_questions') return null;
  const raw = Array.isArray(r.questions)
    ? r.questions
    : r.payload && typeof r.payload === 'object' && Array.isArray((r.payload as { questions?: unknown[] }).questions)
      ? (r.payload as { questions: unknown[] }).questions
      : undefined;
  const questions: AskQuestionsItem[] = [];
  for (const q of (Array.isArray(raw) ? raw : []) as Array<Record<string, unknown> | null | undefined>) {
    if (!q) continue;
    const question = optionTextOf(q.question);
    if (!question) continue;
    questions.push({
      question,
      options: normalizeOptionList(q.options),
      // multi 仅显式 true 透传（旧载荷缺省单选）
      ...(q.multi === true ? { multi: true } : {}),
    });
  }
  if (questions.length === 0) return null;
  return {
    kind: 'ask_questions',
    interaction_id: String(r.id ?? ''),
    agent_id: String(r.owner ?? ''),
    ...(typeof r.key === 'string' && r.key ? { key: r.key } : {}),
    created_at: typeof r.createdAt === 'number' ? r.createdAt : 0,
    questions,
    allow_custom: true,
    timeout_ms: typeof r.deadline === 'number' ? Math.max(0, r.deadline - now) : 0,
  };
}

// ---- approval 提权审批载荷归一（access-tier §六；两形同 ask_questions） ----

/** 提权审批卡状态（chat-core pendingByKind 中 kind='approval' 的载荷形状） */
export interface ApprovalUiState extends PendingUiBase {
  kind: 'approval';
  interaction_id: string;
  agent_id: string;
  /** 会话归属键（record.key = conversationId；多 Agent 并发审批时按它路由） */
  key?: string;
  created_at: number;
  /** 申请执行的工具名 */
  tool: string;
  /** 参数摘要（bash 全文 / 写路径全文 / 其余 JSON 截断——审批卡全文展示） */
  args: unknown;
  /** 档位说明（need 提示——为什么需要、批准意味着什么） */
  need: string;
  timeout_ms: number;
}

/**
 * approval 载荷 → 审批卡状态（live 帧 / interaction/list 恢复记录两形归一，
 * 同 pickAskQuestions 模式）：payload 内取 {tool, args, need}；缺 tool →
 * null（不渲染）。timeout_ms 语义同 ask_questions（0 = 永不自动关）。
 */
export function pickApproval(r: Record<string, unknown> | null | undefined, now = Date.now()): ApprovalUiState | null {
  if (!r || r.kind !== 'approval') return null;
  const payload =
    r.payload && typeof r.payload === 'object'
      ? (r.payload as { tool?: unknown; args?: unknown; need?: unknown })
      : {};
  const tool = typeof payload.tool === 'string' && payload.tool ? payload.tool : '';
  if (!tool) return null;
  return {
    kind: 'approval',
    interaction_id: String(r.id ?? ''),
    agent_id: String(r.owner ?? ''),
    ...(typeof r.key === 'string' && r.key ? { key: r.key } : {}),
    created_at: typeof r.createdAt === 'number' ? r.createdAt : 0,
    tool,
    args: payload.args ?? null,
    need: typeof payload.need === 'string' ? payload.need : '',
    timeout_ms: typeof r.deadline === 'number' ? Math.max(0, r.deadline - now) : 0,
  };
}

// ---- form 表单面板载荷归一（live 帧 / 恢复记录同形：规格在 payload.form） ----

/** 表单卡状态（chat-core pendingByKind 中 kind='form' 的载荷形状） */
export interface FormUiState extends PendingUiBase {
  kind: 'form';
  form: FormSpecUi;
  /** 事件流 rev（cr-2119 多轮：updated / acted 帧递增；act 的 expectedRev 源） */
  rev?: number;
  /** 开卡声明的核写口（'update' | 'act'）——缺省 = 单轮（P1 语义） */
  writes?: string[];
  /** 最近一帧的写口成因（updated = Agent 补丁 / acted = 用户动作）——卡内提示据此分流 */
  last_event?: 'updated' | 'acted';
}

/** form 记录 → 表单卡状态：payload.form 缺席或字段非数组 → null（不渲染） */
export function pickForm(r: Record<string, unknown> | null | undefined, now = Date.now()): FormUiState | null {
  if (!r || r.kind !== 'form') return null;
  const payload = r.payload && typeof r.payload === 'object' ? (r.payload as { form?: unknown }) : null;
  const form = payload?.form;
  if (!form || typeof form !== 'object' || !Array.isArray((form as FormSpecUi).fields)) return null;
  return {
    kind: 'form',
    interaction_id: String(r.id ?? ''),
    agent_id: String(r.owner ?? ''),
    ...(typeof r.key === 'string' && r.key ? { key: r.key } : {}),
    created_at: typeof r.createdAt === 'number' ? r.createdAt : 0,
    timeout_ms: typeof r.deadline === 'number' ? Math.max(0, r.deadline - now) : 0,
    form: form as FormSpecUi,
    ...(typeof r.rev === 'number' ? { rev: r.rev } : {}),
    ...(Array.isArray(r.writes) ? { writes: r.writes.map(String) } : {}),
  };
}

// ---- 待答条目按 kind 分发（chat-core 单列 pendingByKind 的入列口） ----

// ---- panel 自定义组件面板载荷归一（cr-2120 P3：kind 'panel:<type>'，payload = props） ----

/** 自定义面板的 kind 前缀（durable kind = 前缀 + 面板类型；席位 panel:view 按 type 键控） */
export const PANEL_KIND_PREFIX = 'panel:';

/** 面板工具调用结果（宿主 RPC panel/tool-call 回执；与工具 ToolResult 同形） */
export interface PanelToolResult {
  ok: boolean;
  output?: unknown;
  error?: string;
}

/**
 * 面板组件契约的窄化桥（panel:view 贡献组件的 api prop）：全部方法已绑定到
 * 该 interaction id 与当前会话键——组件拿不到别的面板 / 别的会话的写口。
 * L3 模型级动作不开直调：组件要写文件 / 跑命令只能 followUp 落 user 消息，
 * 由 Agent 自己走正常权限门（interactive-panel §3.5 三级）。
 */
export interface PanelApi {
  /** 终态作答（reply 写口；replied 帧回投唤醒 Agent 并关卡） */
  reply(answer: unknown): void;
  /** 中途动作（act 写口；面板仍开着，Agent 被唤醒）。actionId 缺省 = 动作键 @ 当前 rev */
  act(action: unknown, actionId?: string): Promise<{ status?: string }>;
  /** 反向调工具（宿主 panel/tool-call；L1 直调 / L2 恒弹卡——门控在宿主与权限门） */
  callTool(name: string, args?: Record<string, unknown>): Promise<PanelToolResult>;
  /** 以用户身份在当前会话发一条消息（复用 sendMessage 路径——落 user 行进模型上下文） */
  followUp(text: string): void;
}

/** 自定义面板卡状态（chat-core pendingByKind 中 kind='panel' 的载荷形状；类型在 panelType） */
export interface PanelUiState extends PendingUiBase {
  kind: 'panel';
  /** 面板类型（席位 panel:view 的 match 键；= durable kind 'panel:<type>' 切片 / payload.type） */
  panelType: string;
  interaction_id: string;
  agent_id: string;
  /** 会话归属键（record.key；与 pending 条目 key 同词表——single = sid，pair = 对桶键） */
  key?: string;
  created_at: number;
  /** 面板不设期限（后端不设 deadline）——恒 0（与表单同：无倒计时逻辑） */
  timeout_ms: number;
  title: string;
  /** 渲染数据（show_panel 的 props 原样；组件自解释） */
  props: Record<string, unknown>;
  /** Agent 声明的动作钮（声明即开 act 写口；形同表单动作钮） */
  actions: FormActionUi[];
  /** 事件流 rev（updated / acted 帧递增；act 的 expectedRev 源） */
  rev?: number;
  /** 开卡声明的核写口（'update' | 'act'；缺省 = 只许 reply） */
  writes?: string[];
  /** 最近一帧的写口成因（updated = Agent 补丁 / acted = 用户动作） */
  last_event?: 'updated' | 'acted';
}

/** 动作钮归一：只收带字符串 key 的对象项（label 缺省 = key） */
function panelActionsOf(v: unknown): FormActionUi[] {
  if (!Array.isArray(v)) return [];
  const out: FormActionUi[] = [];
  for (const a of v as Array<Record<string, unknown> | null | undefined>) {
    if (!a || typeof a !== 'object') continue;
    const key = typeof a.key === 'string' ? a.key.trim() : '';
    if (!key) continue;
    out.push({
      key,
      label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : key,
      ...(typeof a.help === 'string' ? { help: a.help } : {}),
    });
  }
  return out;
}

/**
 * panel 记录 → 面板卡状态：kind 以 'panel:' 开头即认领（类型 = payload.type，
 * 缺席用 kind 切片）；payload { title?, props?, actions? } 原样归一——面板的
 * 数据形状归组件自解释，核心不校验 props（与 form 校验 fields 不同：没有
 * 通用规格可校）。切片为空（kind 恰为前缀）→ null。
 */
export function pickPanel(r: Record<string, unknown> | null | undefined, now = Date.now()): PanelUiState | null {
  if (!r || typeof r.kind !== 'string' || !r.kind.startsWith(PANEL_KIND_PREFIX)) return null;
  const payload = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
    ? (r.payload as Record<string, unknown>)
    : {};
  const panelType = typeof payload.type === 'string' && payload.type ? payload.type : r.kind.slice(PANEL_KIND_PREFIX.length);
  if (!panelType) return null;
  return {
    kind: 'panel',
    panelType,
    interaction_id: String(r.id ?? ''),
    agent_id: String(r.owner ?? ''),
    ...(typeof r.key === 'string' && r.key ? { key: r.key } : {}),
    created_at: typeof r.createdAt === 'number' ? r.createdAt : 0,
    timeout_ms: typeof r.deadline === 'number' ? Math.max(0, r.deadline - now) : 0,
    title: typeof payload.title === 'string' && payload.title ? payload.title : panelType,
    props: payload.props && typeof payload.props === 'object' && !Array.isArray(payload.props)
      ? (payload.props as Record<string, unknown>)
      : {},
    actions: panelActionsOf(payload.actions),
    ...(typeof r.rev === 'number' ? { rev: r.rev } : {}),
    ...(Array.isArray(r.writes) ? { writes: r.writes.map(String) } : {}),
  };
}

/** 全部待答条目形状（各 kind 的 UiState 并集——新 kind 在此并入） */
export type PendingUiState = AskQuestionsUiState | ApprovalUiState | FormUiState | PanelUiState;

/**
 * 交互记录（live opened 帧 / interaction/list 恢复记录）→ 待答条目：按 kind
 * 分发到各自的归一器；未认领的 kind 或无效载荷 → null（不渲染、不入列）。
 * 新 kind 是白名单：在此加一支即同时进 opened 分发与 interaction/list 恢复。
 */
export function pickPending(r: Record<string, unknown> | null | undefined, now = Date.now()): PendingUiState | null {
  if (!r || typeof r.kind !== 'string') return null;
  if (r.kind === 'ask_questions') return pickAskQuestions(r, now);
  if (r.kind === 'approval') return pickApproval(r, now);
  if (r.kind === 'form') return pickForm(r, now);
  if (r.kind.startsWith(PANEL_KIND_PREFIX)) return pickPanel(r, now);
  return null;
}
