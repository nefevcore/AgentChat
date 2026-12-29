// ============================================================
// ac-client-ui-conversation/client/feed.ts —— 统一信息流纯函数层
//
// 单一真相源：rawMessages（append-only 事件流）→ buildTurns() 纯函数 → Turn[]；
//   视图只消费派生结果，不直接维护第二份展示数据。
//
// 不变量：
//   · 消息入位即冻结（freezeMsg），一切变异经换身产生新引用——deriveTurns 据引用
//     diff 复用前缀轮对象，漏改的原地变异在严格模式当场 throw；
//   · 轮边界由 turnId 键控（同值恒并轮、异值恒拆轮），行身份靠键族配对
//     （stepId/runId/persistedMsgId/seq），不靠位置或内容猜测。
//
// 设计文档：docs/design/webui/render-contract.md（渲染管线五段与键控口径）
// ============================================================

import type { ChatMessage, FileAttachment, InjectCard, Turn, TurnStep } from './types.ts';
import { VIEWER_ID } from './viewer.ts';
import { hasInjectCardView, injectPlacementOf } from './injectCardViews.ts';
import { probeHit } from './fallback-probes.ts';
import { pairKey } from 'ac-conv-keys'; // 对桶键词法单源——bucketKey 在此转发，不本地镜像

// ── Dialog 标识 ──

/**
 * DialogKind（viewer 直答也是对桶，无独立 direct 分区）：
 *   pair   = 对桶（含 viewer ⇒ 直答可写会话；不含 ⇒ 矩阵只读视角）
 *   group  = 群聊
 *   single = 独立会话（同一 Agent 的多个隔离上下文）
 */
export type DialogKind = 'pair' | 'group' | 'single';

/**
 * 对话 ID（前端统一信息流的路由键）：
 *   pair:${a}|${b}（对桶：两端点排序后 | 连接——含 viewer 的即直答会话，
 *                可写；不含 viewer 为 Agent 对只读视角）
 *   group:${groupId}（群聊）
 *   single:${sessionId}（独立会话）
 */
export type DialogId = `pair:${string}` | `group:${string}` | `single:${string}`;

/** 后端对桶键的镜像——转发 ac-conv-keys pairKey（键词法单源；历史导出面保留） */
export const bucketKey = pairKey;

/** 构造 pair 对话 ID（两端点排序去序，保证同对会话共享分区缓存） */
export function pairDialog(a: string, b: string): DialogId {
  return `pair:${[a, b].sort().join('|')}`;
}

/**
 * 直答会话 ID（viewer⇄agent 对桶）：统一 pair: 键（无 direct: 分区），
 * 本函数是"点开 Agent 即对话"的 viewer 相对糖（对端 = agent）。
 */
export function directDialog(agentId: string): DialogId {
  return pairDialog(VIEWER_ID.value, agentId);
}

/**
 * pair 分区键（'a|b'）→ 对端解析：含 viewer 取另一端（直答对端）；
 * 不含 viewer（Agent 对视角）取首端（真实身份由流式帧的 streamAgent 覆盖）。
 */
export function pairPartnerOf(key: string): string {
  const parts = key.split('|');
  if (parts.length !== 2) return key;
  const viewer = VIEWER_ID.value;
  if (parts[0] === viewer) return parts[1];
  if (parts[1] === viewer) return parts[0];
  return parts[0];
}

/** pair 分区是否含 viewer（可写直答会话判定；不含 = 矩阵只读视角） */
export function pairHasViewer(key: string): boolean {
  return key.split('|').includes(VIEWER_ID.value);
}

/** pair 分区键（`a|b`，pairDialog 构造时已排序）→ 会话桶键（`a~b`）——
 *  stats/探针/看门狗按会话键寻址时的单源换算（各消费方手写 split.join 会令
 *  词法走散）。 */
export function pairConversationKey(key: string): string {
  return key.split('|').join('~');
}

/** 构造 group 对话 ID */
export function groupDialog(groupId: string): DialogId {
  return `group:${groupId}`;
}

/** 构造 single 对话 ID（独立会话） */
export function singleDialog(sessionId: string): DialogId {
  return `single:${sessionId}`;
}

/** 解析 DialogId → { kind, key } */
export function parseDialogId(id: DialogId): { kind: DialogKind; key: string } {
  const sep = id.indexOf(':');
  const kind = id.slice(0, sep) as DialogKind;
  const key = id.slice(sep + 1);
  return { kind, key };
}

// ── 历史分页合并（纯函数）──

/** 行去重键（mergeHistoryPage / olderPrefixOf 同源）：persistedMsgId + id
 *  双键——多步轮步行共享收束行 message_id（同锚）但 id（sid）各异，单键会把
 *  同轮第二条起的步行全部吞掉；「锚 + 渲染 id 都相同」才判重。无服务端锚
 *  （persistedMsgId 缺席）= 空键，不参与去重与重叠判定。 */
function rowKeyOf(m: ChatMessage): string {
  return m.persistedMsgId ? `${m.persistedMsgId}|${m.id}` : '';
}

/** 耗时格式：45s / 12m34s / 1h2m5s（时/分为 0 的前导单位隐藏，数字均
 *  不补零——99h59m59s 形态）。思考消息「已思考 · XmYs」与链栏耗时共用。 */
export function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (h > 0) return `${h}h${m}m${ss}s`;
  if (m > 0) return `${m}m${ss}s`;
  return `${ss}s`;
}

/**
 * 历史分页合并：新返回的较早消息在前 + 已有较晚消息在后，按 message_id 去重防重复。
 * 服务端按用户轮精确分页，页内 viewer 消息数不参与 offset 校准。
 */
export function mergeHistoryPage(
  incoming: ChatMessage[],
  existing: ChatMessage[],
  isFirstPage: boolean,
): ChatMessage[] {
  const raw = isFirstPage ? incoming : [...incoming, ...existing];
  // 去重键 = rowKeyOf 双键（判据见其注释）：历史行与直播行重复投递的场景
  // 两键皆同，仍判重。
  const seen = new Set<string>();
  const merged = raw.filter((m) => {
    const key = rowKeyOf(m);
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
  // 前插后稳定排序（toHistoryMessages 同款）：上翻续拉的拼接假设「incoming
  // 全部早于 existing」在直播中续拉（incoming 尾与 existing 头 ts 交叉）被
  // 打破——拼接把本该插中的行顶到头部，指纹短路把乱序固化到手动刷新。
  // 交叉输入按 ts 局部有序 + 等时刻保持输入序（首屏路径输入已有序，稳定
  // 排序幂等；缺时刻行沉底与 toHistoryMessages 缺时刻继承前驱的口径差由
  // 调用方输入已带 ts 保证）。排序键 = 送达时刻优先（deliveredAt ?? 发言
  // 时刻）——排队信按实际进入会话的位置落位，与落账序一致。
  const ordered = merged
    .map((m, idx) => ({ m, idx, t: m.deliveredAt ?? m.timestamp }))
    .sort((a, b) => (a.t || 0) - (b.t || 0) || a.idx - b.idx)
    .map((e) => e.m);
  return ordered;
}

/**
 * 首屏整体替换时保留的「更早页」行：existing 中位于首屏区间之前
 * 的行——已上翻续拉加载的更早页。首屏重载（run 收束重拉 / 重连对账 / 切回
 * 重入）只换首屏区间，不把它们整段丢弃（否则「上翻阅读中收束 → 历史塌回
 * 最近一页」）。
 * 连续性判据 = 同键行重叠（键与 mergeHistoryPage 去重同源）：existing 中首个
 * 与首屏同键的行之前 = 更早页。无重叠（切走期间追加整页以上的轮 / 行被
 * 重写 / 本地行无服务端锚）= 无法对齐 → 不保留，调用方整体替换。
 */
export function olderPrefixOf(incoming: ChatMessage[], existing: ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0 || existing.length === 0) return [];
  const incomingKeys = new Set(incoming.map(rowKeyOf).filter((k) => k !== ''));
  if (incomingKeys.size === 0) return [];
  const boundary = existing.findIndex((m) => {
    const k = rowKeyOf(m);
    return k !== '' && incomingKeys.has(k);
  });
  return boundary <= 0 ? [] : existing.slice(0, boundary);
}

/**
 * 时序归并：历史块（按 ts 有序）与直播尾（到达序 = ts 序）按
 * timestamp 稳定归并。若恒 `[...历史, ...直播尾]` 拼接，直播期已上屏的
 * 注入行会被整体押到历史块之后（每次合并再往后挪一截）——表现为「已收到
 * 用户回复」挂在倒数第二。同 ts 保持「历史在前、直播在后」的
 * 输入序（去重已由 persistedMsgId 双键承担，这里只负责次序）。
 */
/** 归并排序键：送达时刻优先——历史行带 deliveredAt，直播行缺席
 *  回落到达时刻（直播本就在落账后到达，口径一致）。 */
function mergeKey(m: ChatMessage): number {
  return m.deliveredAt ?? m.timestamp;
}

export function mergeTimeOrdered(history: ChatMessage[], live: ChatMessage[]): ChatMessage[] {
  if (live.length === 0) return history;
  const out: ChatMessage[] = [];
  let i = 0;
  let j = 0;
  while (i < history.length && j < live.length) {
    const h = history[i];
    const l = live[j];
    if (mergeKey(l) < mergeKey(h)) out.push(live[j++]);
    else out.push(history[i++]);
  }
  while (i < history.length) out.push(history[i++]);
  while (j < live.length) out.push(live[j++]);
  return out;
}

// ── Turn 构建（rawMessages → Turn[]）──

/** 流式内部消息形态（thinking + tool_calls + content） */
interface FeedAgentMsg {
  thinking: string;
  tool_calls: any[];
  content: string;
  ts: number;
  label?: string;
  /** 步级 API 计时/补全 token（after-step 透传）——链头速率数据源 */
  apiMs?: number;
  apiCompletion?: number;
  /** 链栏耗时校准对（直播 after-step 写入；见 types.ts ChatMessage 同名注释） */
  runCalibMs?: number;
  runCalibAt?: number;
  /** 思考相位起点（直播驻留；见 types.ts ChatMessage 同名注释） */
  reasoningStartAt?: number;
  /** 本 run 前端起点（run-started 驻留；链栏过渡期计时源） */
  runStartAt?: number;
  /** 步内相位序（直播自判/历史透传）：true = 正文先于工具调用分片到达 */
  textBeforeTools?: boolean;
  /** 流式中（用于派生 turns 保留 isStreaming，驱动流式渲染与思考相位判定） */
  isStreaming?: boolean;
  /** 原始消息 id：final 沿用之——合成 id 在 rawMessages 里查不到，edit/
   *  regenerate/delete 按 id 定位会静默失效 */
  id?: string;
  /** 服务端消息锚点（历史/收束行才有；final 沿用——分支按钮等按行定位
   *  的操作据此门控，直播行/本地行无权威边界不显示） */
  persistedMsgId?: string;
  /** 用户附件（final 渲染附件 chips 用；派生时丢失会导致附件不显示） */
  files?: any[];
  agent_id?: string;
  /** run 身份键（历史 steps 展开透传——注入卡 run 键挂靠判定源） */
  runId?: string;
  /** 步摘要标记（历史透传——与 runId 成对，TurnDisplayItem.requestLazySteps 的
   *  触发判据：步 assistant 缺任一键链栏展开即不换身；见 types.ts ChatMessage.stepsLazy） */
  stepsLazy?: boolean;
  /** run 墙钟耗时（历史透传——终稿行 runMs；链栏「用时」段权威锚） */
  runMs?: number;
  /** 合并回复计数（历史透传——终稿行 mergedCount；链栏标注源） */
  mergedCount?: number;
  /** run 收束词与可读标注（历史透传——非 completed 的 run 才在场；链栏 / 纯文本轮标注源） */
  finish?: string;
  finishLabel?: string;
  /** 轮身份键：轮分组权威键——flush 时随产物写 Turn */
  turnId?: string;
  /** 投递标记（历史行透传——final 物化随行携带，徽标显示面） */
  delivered?: boolean | 'final';
  /** 结构化载荷（历史行透传——ask 作答用户行的问答 Q/A，final 物化沿用） */
  payload?: InjectCard['payload'];
}

/** 注入型 event 行判定：true = 注入材料行（不拆轮，原位挂进当前在场轮）；
 *  false = 机制行 / 无 source 行，走 event 分隔符通道。
 *  · source.kind 非机制词（event/error 之外，如 skill）= 注入材料。kind 收窄
 *    string 再比：toHistoryMessages 把存储 source 决策词原样塞进 source.kind，
 *    运行时值域宽于 MessageSourceKind 枚举（仅收窄比较，不改数据）。
 *  · 机制词行（event/error）带注载体亦成卡：contextContent 在场（历史投影已判
 *    注入——与 toHistoryMessages.isInjectionRow 单源对齐）或直播行带
 *    contextContent/injectBytes/payload；纯机制行（无载体）维持分隔符。
 *  · 结构位置由投递方式决定：steer/queue 是唤起（行 = 轮首，分隔行如实标出
 *    轮边界）；silent 是便签（不唤起，关于刚收束/在途 run 的注记）→ 成卡不
 *    拆轮。delivery 缺席（存量行）= queue 语义。 */
function isInjectEvent(m: ChatMessage): boolean {
  const kind = m.source?.kind as string | undefined;
  // 渲染契约：注册声明优先——词已注册专用卡即卡（owning 插件自声明通道）；
  // 未注册走兜底启发式（历史存量 / 行未装载降级）——兜底命中挂探针，
  // 观察窗归零即删该分支
  if (kind !== undefined && hasInjectCardView(kind)) return true;
  if (!!kind && kind !== 'event' && kind !== 'error') { probeHit('inject-heuristic', m.id); return true; }
  if (kind !== 'event' && kind !== 'error') return false;
  // silent 便签即载体（无数据面也成卡——它是注记不是边界）
  if (m.delivery === 'silent') return true;
  return m.contextContent !== undefined || m.injectBytes !== undefined || m.payload !== undefined;
}

/** 注入 event 消息 → 注入卡（afterStep 由调用方按挂靠时刻补）。
 *  agent_id 透传：注入行自带归属——挂轮按 agent 归属匹配，而非「当前 cur
 *  是哪个」（否则群聊/多 agent 会话注入会挂到别人的轮上）。 */
function toInjectCard(m: ChatMessage): InjectCard {
  // 卡 kind——事件行（source.kind 机制词 event/error）取成因词 origin
  //（timer / job / mechanism…→ 卡语义图标）；非事件行沿用 source.kind（skill /
  // durable-interaction…专用卡注册键）
  const kind = m.source?.kind as string | undefined;
  const cardKind = (kind === 'event' || kind === 'error') ? m.origin : kind;
  // silent 便签：事件行无数据面——正文进展开体，标题取首行
  //（通知全文作标题会把链栏撑开；多行通知首行即摘要）
  const silentNote = m.delivery === 'silent' && m.contextContent === undefined ? m.content : undefined;
  const silentLabel = silentNote !== undefined ? (silentNote.split('\n')[0] ?? '').trim() : undefined;
  const label = silentLabel !== undefined && silentLabel !== ''
    ? silentLabel
    : m.content || m.source?.summary || '';
  return {
    label,
    ...(m.contextContent !== undefined
      ? { content: m.contextContent }
      : silentNote !== undefined && silentNote !== silentLabel ? { content: silentNote } : {}),
    ...(cardKind !== undefined ? { kind: cardKind } : {}),
    ...(m.agent_id ? { agent_id: m.agent_id } : {}),
    ...(m.payload !== undefined ? { payload: m.payload } : {}),
    ...(m.injectBytes !== undefined ? { bytes: m.injectBytes } : {}),
    // 注入附件随卡（read_image 图片注入——图片即注入体本体，直接渲染）
    ...(m.files !== undefined ? { files: m.files } : {}),
    ...(m.anchor !== undefined ? { anchor: m.anchor } : {}),
    ...(m.runId !== undefined ? { runId: m.runId } : {}),
    ts: m.timestamp,
    key: `inj-${m.id}`,
  };
}

/** ask 作答载荷判据：outcome='answered' + 关联键 + 题目在场——作答行
 *  （agent 域事件行 / user 域出站行）与提问行的对账依据；UserMessage 据此切 QA 气泡。 */
export function isAskAnswer(p: InjectCard['payload'] | undefined): p is InjectCard['payload'] & { interactionId: string; outcome: 'answered'; questions: NonNullable<InjectCard['payload']>['questions'] } {
  return !!p && p.outcome === 'answered' && typeof p.interactionId === 'string' && Array.isArray(p.questions);
}

/** 表单作答载荷判据：三态 outcome + 关联键（无 questions——与 ask 作答区分）。
 *  作答行不另出卡：回并到同 interaction_id 的 show_form 工具步结果（answer 补丁，
 *  工具卡据此翻「已提交 / 已拒绝 / 已关闭」）；工具步不在窗口（分页切掉）→
 *  作答行独立成卡（回落，不丢事实）。 */
export function isFormAnswer(p: InjectCard['payload'] | undefined): p is InjectCard['payload'] & { interactionId: string; outcome: 'submitted' | 'declined' | 'cancelled' } {
  return !!p && typeof p.interactionId === 'string'
    && (p.outcome === 'submitted' || p.outcome === 'declined' || p.outcome === 'cancelled');
}

/** 工具行 content → output 对象（三形归一：{ok,output} 信封 / 裸 output / 其余 null） */
function toolOutputOf(content: string): Record<string, unknown> | null {
  try {
    const obj = JSON.parse(content) as unknown;
    if (!obj || typeof obj !== 'object') return null;
    const out = typeof (obj as { ok?: unknown }).ok === 'boolean' ? (obj as { output?: unknown }).output : obj;
    return out && typeof out === 'object' && !Array.isArray(out) ? (out as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 作答文本格式化（问答卡 / QA 气泡共用单源）：多选数组 → 「A、B」；null → (跳过) */
export function formatAskAnswer(v: string | string[] | null | undefined): string {
  if (Array.isArray(v)) return v.length ? v.join('、') : '(跳过)';
  return v ?? '(跳过)';
}

/**
 * 将 AgentMsg 数组转换为 TurnStep[] + final ChatMessage。
 * 纯函数：输入不可变，输出全新对象。
 */
function buildTurnFromAgentMsgs(msgs: FeedAgentMsg[], streaming: boolean, agentId: string): Turn {
  const steps: TurnStep[] = msgs.map((t, i) => {
    const ts = t.ts || Date.now();
    const stepStreaming = streaming || (i === msgs.length - 1 && !!t.isStreaming);
    const asst: ChatMessage = {
      id: `step-${ts}-${i}`, role: 'agent', content: t.content || '',
      label: t.label || '', thinking: t.thinking, reasoning_content: t.thinking,
      ...(t.textBeforeTools !== undefined ? { textBeforeTools: t.textBeforeTools } : {}),
      ...(t.apiMs !== undefined ? { apiMs: t.apiMs } : {}),
      ...(t.apiCompletion !== undefined ? { apiCompletion: t.apiCompletion } : {}),
      ...(t.runMs !== undefined ? { runMs: t.runMs } : {}),
      ...(t.mergedCount !== undefined ? { mergedCount: t.mergedCount } : {}),
      ...(t.finishLabel !== undefined ? { finish: t.finish, finishLabel: t.finishLabel } : {}),
      ...(t.runCalibMs !== undefined && t.runCalibAt !== undefined ? { runCalibMs: t.runCalibMs, runCalibAt: t.runCalibAt } : {}),
      ...(t.reasoningStartAt !== undefined ? { reasoningStartAt: t.reasoningStartAt } : {}),
      ...(t.runStartAt !== undefined ? { runStartAt: t.runStartAt } : {}),
      // 懒加载触发对（cr-2186）：TurnDisplayItem.requestLazySteps 按步 assistant 读
      // runId + stepsLazy——此前两键未透传，历史摘要行永不换身（口述停在 600 字 /
      // 工具参数裁值 / 结果占位）
      ...(t.runId !== undefined ? { runId: t.runId } : {}),
      ...(t.stepsLazy === true ? { stepsLazy: true } : {}),
      toolCalls: t.tool_calls.map((tc: any) => ({ id: tc.id, name: tc.name, arguments: tc.arguments })) as any,
      isStreaming: stepStreaming && i === msgs.length - 1, timestamp: ts,
    };
    // 工具卡在途判定与 asst 行 isStreaming 同口径：只在末尾步流式期判在途
    //——running 显标记（直播执行窗口）或 result 终值缺席（undefined/null）。
    // 空串 = 空输出工具的合法终值（stringifyToolResult 空输出 → ''），不能当
    // 未到：否则收束后/刷新前恒转圈（中段已收束步同病），而历史路径
    // projectStep 合成 {ok:true} 不转——同一工具两态漂移。
    const toolsLive = stepStreaming && i === msgs.length - 1;
    const tools: ChatMessage[] = t.tool_calls.map((tc: any) => {
      const pending = toolsLive && (tc.running === true || tc.result === undefined || tc.result === null);
      return {
        id: `tool-${tc.id}`, role: 'tool', content: tc.result || '',
        name: tc.name, toolName: tc.name, tool_call_id: tc.id, label: tc.label || tc.name || '',
        // 携带工具参数：让 ToolMessage 在"结果返回前"即可按参数渲染专用卡片
        // （如 bash 显示命令、edit/read 显示文件路径），无需等结果 JSON。
        arguments: tc.arguments,
        ...(tc.subcall === true ? { subcall: true } : {}), // run_code 子调用平铺标记
        // 结构化面板状态（cr-2118）：在途 live 来自 tool/panel 帧合并（onToolPanel 同步到
        // toolCalls 条目）；收束后终态在 content（= 结果 JSON 的 output.panel）
        ...(tc.panel !== undefined ? { panel: tc.panel } : {}),
        isStreaming: pending, status: pending ? 'running' : undefined, timestamp: ts,
      } as ChatMessage;
    });
    return { assistant: asst, tools, isStreaming: stepStreaming && i === msgs.length - 1 };
  });
  // final 的强生命周期语义（loop/after-run）：
  //   · loop 进行中——final 悬置（null）：正文尚属链内在出的口述、不是
  //     定稿，展示层以步骤流式渲染。在途判定 = run 级 streaming（步间
  //     静默窗口：上一步 after-step 已关闭消息级标记、下一步 step-started
  //     未到——整个 LLM API 往返期间消息级全关，只有 run 级信号在场）
  //     ∨ 轮内有消息仍带 isStreaming 标记；
  //   · after-run（熄灭点 = 自然收束步（无工具调用）/ loop/after-run 帧
  //     → closeAllStreaming 关闭全部标记）——final 一次性物化为「最后
  //     step 的正文」：取最后一条有正文的消息（与收束行 result.text
  //     一致；末步无正文时为其前最后的正文），全轮无正文退回末条，
  //     恒非流式。不能取字面末条：新步以空 thinking 开始即翻空 → 气泡
  //     闪退 + stableKey（含 final 正文长度）反复变化整轮重挂载。
  // steps 内与 final 同正文的步由展示层去重。
  const inFlight = streaming || msgs.some(m => m.isStreaming);
  let src = msgs[msgs.length - 1];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if ((msgs[i].content || '').trim()) { src = msgs[i]; break; }
  }
  const final: ChatMessage | null = inFlight ? null : {
    // 沿用原始消息 id（缺省才合成）：edit/regenerate/delete 按 id 定位 raw 消息，
    // 合成 id 永远查不到 → 操作按钮静默失效
    id: src.id || `final-${src.ts || Date.now()}`, role: 'agent',
    content: src.content || '',
    reasoning_content: '', thinking: '',
    files: src.files, agent_id: src.agent_id,
    ...(src.persistedMsgId !== undefined ? { persistedMsgId: src.persistedMsgId } : {}),
    // 终稿投递标记随 final 物化透传（徽标显示面——delivered:'final'）
    ...(src.delivered !== undefined ? { delivered: src.delivered } : {}),
    // 结构化载荷随 final 物化透传——用户气泡渲染的是 turn.final（非原始
    // 消息），ask 作答行的问答载荷不带到 final 即 QA 气泡判据恒假、回落纯文本
    ...(src.payload !== undefined ? { payload: src.payload } : {}),
    isStreaming: false,
    timestamp: src.ts || Date.now(),
  } as ChatMessage;
  return { agent_id: agentId, steps, final };
}

/**
 * 思维链承载的步（纯函数——TurnDisplayItem 与回归测试共用）：
 *   · 有思考/工具活动的步恒入链；
 *   · 纯正文步只在本轮**另有活动**时入链（中间口述：合轮/续跑场景下，前
 *     一段 run 的终稿在此位置只是链内一步；只收思考/工具步会把非 final
 *     的纯正文步整段吞掉）；
 *   · 纯正文轮（全轮无活动）返回空数组——维持 final 气泡路径。
 * 终稿由模板侧「正文 == final 正文」去重，不会双投。
 */
export function chainSteps(steps: TurnStep[]): TurnStep[] {
  const hasActivity = steps.some((s) =>
    (s.assistant.thinking || s.assistant.reasoning_content || '').trim() !== '' || s.tools.length > 0);
  if (!hasActivity) return [];
  return steps.filter((s) =>
    (s.assistant.thinking || s.assistant.reasoning_content || '').trim() !== ''
    || s.tools.length > 0
    || (s.assistant.content || '').trim() !== '');
}

/**
 * 由原始消息流构建 Turn[]。
 * - event 消息（定时/归档/继续/重启等系统事件）→ 独立 system turn（渲染为分隔符）
 * - agent/user 消息按 sender 分组为 turn 链，轮边界 = turnId 键控（同值恒
 *   并轮、异值恒拆轮；无时间/形态启发）
 * - tool 消息匹配 tool_call_id 补 result/label
 */
export function buildTurns(msgs: ChatMessage[], streaming = false): Turn[] {
  const allTurns: Turn[] = [];
  let cur: { agent_id: string; turns: FeedAgentMsg[] } | null = null;
  // 本轮影响域末界：产出轮依赖的最后一条消息索引——flush 时盖到 Turn 上
  // 作 _end 界标（deriveTurns 前缀复用的依赖边界）
  let curEnd = -1;

  // live：run 级流式态只作用于「末尾轮」——中段 flush 的轮次被后续消息
  // 关闭、按定义已完成（否则 run 中的历史轮会被误标流式）
  // curInjects：流式中挂进 cur 的注入卡（flush 时刻随产物携带——
  // cur 的 Turn 对象由 buildTurnFromAgentMsgs 新建，无法原位追加）
  let curInjects: InjectCard[] = [];
  const flush = (live = false) => {
    if (cur?.turns.length) {
      // flush 快照本轮各 run 步数终值 + run→轮映射（迟到 run 卡回挂）
      for (const t0 of cur.turns) {
        if (t0.runId !== undefined) {
          doneRunStep.set(t0.runId, (doneRunStep.get(t0.runId) ?? 0) + 1);
        }
      }
      const t = buildTurnFromAgentMsgs([...cur.turns], live, cur.agent_id);
      // 轮身份键随产物携带（渲染 key 源——useTurnDisplayItems 消费）。行键
      // 缺席（旧帧 / 无 stepId 的惰性载体）回落首行 run 键：历史投影的
      // turnId = run、占位轮 turnId = run——直播/刷新/首步前后三态同键不重挂载
      const head0 = cur.turns[0];
      if (head0.turnId !== undefined) t.turnId = head0.turnId;
      else if (head0.runId !== undefined && cur.agent_id !== VIEWER_ID.value) t.turnId = head0.runId;
      if (curInjects.length) t.injects = curInjects;
      for (const t0 of cur.turns) {
        if (t0.runId !== undefined && !runTurnIndex.has(t0.runId)) runTurnIndex.set(t0.runId, t);
      }
      (t as any)[TURN_END] = curEnd;
      allTurns.push(t);
      curInjects = [];
      cur = null;
    }
  };

  // 暂存注入卡（cur 为空 / viewer 轮在场时挂下一 agent 轮头部；
  // 收尾仍积压 = 无 agent 轮 → 由 useTurnDisplayItems 降级独立卡）
  const pendingInjects: InjectCard[] = [];
  // 锚挂靠（投影层锚定）：投影为无 run 键的直落卡派生 anchor（时间线上最近
  // agent 发言行 message_id，全会话视野——群聊/跨轮交错下精确）。窗口内目标
  // 在场 → 精确挂（目标在卡后挂其轮头、在卡前挂最近 agent 轮尾）；目标被
  // 分页边界切掉 → 剥锚走位置启发（挂窗口内下一 agent 轮头）。降级 system
  // 空轮仅服务「窗口内无任何 agent 轮」场景。
  const anchorTargets = new Set<string>();
  for (const m of msgs) {
    if (m.role === 'agent' && m.agent_id !== undefined && m.agent_id !== VIEWER_ID.value && m.persistedMsgId) anchorTargets.add(m.persistedMsgId);
  }
  const seenAgentIds = new Set<string>();
  const deferredAnchored: InjectCard[] = [];
  // run 键挂靠索引：窗口内出现的 run 键集 + 各 run 当前已积步数（消息流
  // 推进到卡时 cur 内同 run 步数）+ 延迟卡（run 首步晚于卡到窗）。
  // 只认轮承载域行（agent/user/tool）的 runId——注入 event 行自带的键不算
  // 「run 在窗」（否则卡恒自证在窗，剥键路径不可达）
  const runsInWindow = new Set<string>();
  for (const m of msgs) {
    // 只认会承载步/轮的实心行——空终稿行（error 收束零步 run）带 run 键但
    // 不承载任何步，若计入则该 run 的注入卡 defer 永悬（首步永不到来），
    // 收尾兜底漂挂会话末轮链尾。
    const carries = (m.role === 'tool') || (m.role === 'user')
      || (m.role === 'agent' && !!(m.content || m.thinking || m.reasoning_content || m.toolCalls?.length || m.files?.length));
    if (carries && m.runId !== undefined) runsInWindow.add(m.runId);
  }
  const deferredByRun: InjectCard[] = [];
  // run 首步前到窗的 run 键卡（cr-2141 2026-12-28）：before-run 材料（时间
  // 信息 / MCP 目录 / 技能目录 / 执行者清单）的直播帧与刷新投影行都先于该
  // run 首步入窗——runsInWindow 判不出来。卡落在窗口尾段（其后无任何轮承载
  // 域行）= 该 run 在途等首步 → 保留 run 键，收尾聚成占位轮；非尾段（其后
  // 已有别的轮）= run 中断于首步前的存量 → 维持剥键走位置启发。
  const pendingRunCards: InjectCard[] = [];
  let lastCarrierIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const role = msgs[i].role;
    if (role === 'agent' || role === 'user' || role === 'tool') { lastCarrierIdx = i; break; }
  }
  // 问答回并：窗口内已见的提问卡 interactionId 集 + 作答补丁（提问行先于
  // 作答行入窗——账本序）。补丁在收尾写到各轮已挂载的提问卡上：挂载路径对卡
  // 做展开拷贝（pendingInjects / deferred* / curInjects 落位全是 {...card}），
  // 原地改发起卡对象到不了轮上。
  const askIds = new Set<string>();
  const askPatches = new Map<string, { answers: NonNullable<InjectCard['payload']>['answers']; outcome: 'answered' }>();
  // 表单回并：作答行 → 同 interaction_id 的 show_form 工具步结果补丁（收尾落地）
  const formPatches = new Map<string, InjectCard>();
  // 各 run 当前已积步数（cur 内同 run 步数——agent 分支推进）与已收束轮的
  // run 步数终值（flush 快照）：延迟卡到达 run 首步时挂头（afterStep=0）、
  // run 已过则挂其轮尾（afterStep=终值）。runTurnIndex = run → 已 flush 轮
  //（首含该 run 的轮——穿插会话中迟到卡回挂正确轮，不落 cur）
  const runStepIndex = new Map<string, number>();
  const doneRunStep = new Map<string, number>();
  const runTurnIndex = new Map<string, Turn>();
  const mountAnchoredTail = (card: InjectCard): void => {
    if (cur && cur.agent_id !== VIEWER_ID.value && cur.turns.length) {
      curInjects.push({ ...card, afterStep: cur.turns.length });
      return;
    }
    for (let j = allTurns.length - 1; j >= 0; j--) {
      const t = allTurns[j]!;
      if (t.agent_id !== 'system' && t.agent_id !== VIEWER_ID.value && t.steps.length) {
        t.injects = [...(t.injects ?? []), { ...card, afterStep: t.steps.length }];
        return;
      }
    }
    pendingInjects.push(card); // 窗口内无 agent 轮——收尾降级
  };

  for (let k = 0; k < msgs.length; k++) {
    const msg = msgs[k];
    if (msg.role !== 'agent' && msg.role !== 'user' && msg.role !== 'tool') curEnd = k; // 非轮承载域行也推进影响域界
    // event 系统事件消息：渲染为独立系统分隔符，不进普通 turn 链。
    const isEventMsg = msg.role === 'event';
    // 注入型 event：不 flush 不拆轮——原位挂进当前在场轮（afterStep = 已积
    // 步数，run 中途注入落在两步之间还原落盘序；走分隔符通道会把同一 run
    // 拆成两个「思考过程」轮——折叠态割裂）。cur 为空 / viewer 轮 → 暂存
    // 挂下一轮头部。
    if (isEventMsg && isInjectEvent(msg)) {
      const card0 = toInjectCard(msg);
      // 问答回并：作答行（outcome='answered' + interactionId）不另出卡 / 分隔行
      //——并回同 interactionId 的发起卡（就地翻「用户已回答」+ 所选答案）。
      // 发起卡不在窗口（分页切掉）→ 作答行独立成卡（回落，不丢事实）；专用卡
      // 未注册（ac-client-ui-ask 摘除）→ 不并——通用卡不认 payload，并了就丢
      // 「已回答」这个事实。
      const askId = card0.payload?.interactionId;
      if (askId !== undefined) {
        if (isAskAnswer(card0.payload)) {
          if (askIds.has(askId) && hasInjectCardView(card0.kind)) {
            askPatches.set(askId, { answers: card0.payload.answers, outcome: 'answered' });
            continue;
          }
        } else if (isFormAnswer(card0.payload)) {
          // 表单作答：不另出卡——回并到 show_form 工具步（收尾补丁；工具步不在
          // 窗口时收尾独立成卡回落）
          formPatches.set(askId, card0);
          continue;
        } else {
          askIds.add(askId);
        }
      }
      // 时间线位卡：注册视图声明 placement:'timeline'（入站消息一类「用户侧
      // 事实」——右侧气泡，不进 agent 轮链体）→ 不挂轮，独立成 system 空轮占
      // 时间线原位（useTurnDisplayItems 降级位逐卡直出；服务端派生的 anchor /
      // run 归口在此不消费——位置即行时刻）
      if (injectPlacementOf(card0.kind) === 'timeline') {
        flush();
        allTurns.push({ agent_id: 'system', steps: [], final: null, injects: [card0], turnId: card0.key });
        continue;
      }
      // run 键挂靠——主机制。直播帧与刷新投影行同键（journal-inject 落账恒带
      // run，context-injected 帧随发），注入卡归属 run 在窗口内 → 挂到该 run
      // 步序所在轮（afterStep = 卡时刻前同 run 已积步数——run 中途注入还原
      // 落盘序）；run 在窗口内无承载行 → 卡在窗口尾段 = run 在途等首步
      //（保留键 → 占位轮，见 pendingRunCards）；否则 run 起点被分页边界切掉
      // 或中断于首步前 → 剥键走后续路径并挂探针（观察窗归零即删该兜底）。
      if (card0.runId !== undefined && runsInWindow.has(card0.runId)) {
        // 目标 run 已过（其轮已 flush——穿插会话中注入行按 ts 落在轮收束后）
        // → 回挂该 run 所在轮尾；在跑（cur 内）→ 挂已积步数处；首步未到 →
        // 延迟到该 run 首步行
        const rid = card0.runId;
        const flushed = runTurnIndex.get(rid);
        if (flushed !== undefined) {
          flushed.injects = [...(flushed.injects ?? []), { ...card0, afterStep: doneRunStep.get(rid) ?? flushed.steps.length }];
          continue;
        }
        const step = runStepIndex.get(rid);
        if (step !== undefined) {
          curInjects.push({ ...card0, afterStep: step });
          continue;
        }
        deferredByRun.push(card0);
        continue;
      }
      if (card0.runId !== undefined) {
        if (k > lastCarrierIdx) {
          pendingRunCards.push(card0);
          continue;
        }
        probeHit('inject-run-miss', card0.key);
        card0.runId = undefined; // 剥键走兜底（窗口边界态——与下方剥锚同义）
      }
      // 锚有效性——窗口内目标在场才精确挂，被分页边界切掉剥锚走启发
      const card = card0.anchor !== undefined && !anchorTargets.has(card0.anchor) ? { ...card0, anchor: undefined } : card0;
      if (card.anchor !== undefined) {
        // 目标已过（前向回落锚）→ 挂最近 agent 轮尾；目标在后 → 延迟到目标轮头
        if (seenAgentIds.has(card.anchor)) mountAnchoredTail(card);
        else deferredAnchored.push(card);
        continue;
      }
      // 无键卡（旧后端帧 / 旧投影行）：位置启发——cur 在场（注入时刻有进行
      // 中/已收束的 agent 轮）→ 原位挂入：afterStep = 已积步数（消息序 =
      // ts 序——历史路径 toHistoryMessages 已稳定排序；直播路径 append
      // 尾部即当前轮），挂靠时刻即落盘位。归属匹配：注入行自带 agent_id 时
      // 只挂同归属轮——群聊/多 agent 会话里「cur 是谁」≠「注入给谁」。
      const curOwner = cur && cur.agent_id !== VIEWER_ID.value ? cur : null;
      // 归属可挂：无归属标记（agent_id 缺席）或 'system'（直播行恒系值——
      // showEventNotice 写死，不代表归属）或与轮主同归——只拦真归属异轮
      const ownedByCur = !card.agent_id || card.agent_id === 'system' || card.agent_id === curOwner?.agent_id;
      if (curOwner && ownedByCur) {
        curInjects.push({ ...card, afterStep: curOwner.turns.length });
      } else {
        // cur 为空 / viewer 轮 / 归属不匹配 → 暂存挂下一同归属 agent 轮头部
        pendingInjects.push(card);
      }
      continue;
    }
    if (isEventMsg) {
      flush();
      const ts = msg.timestamp || Date.now();
      allTurns.push({
        agent_id: 'system',
        steps: [],
        // 时间线分隔符展示完整事件正文（可多行换行）；source.summary 仅用于列表/活动摘要
        final: { id: `event-${ts}-${allTurns.length}`, role: 'event', content: msg.content || msg.source?.summary || '', timestamp: ts, agent_id: 'system', source: msg.source },
      });
      (allTurns[allTurns.length - 1] as any)[TURN_END] = k;
      continue;
    }
    // error 消息（如 LLM 调用失败）：独立系统 turn，渲染为红色错误分隔符（同 event 分隔）
    if (msg.role === 'error') {
      flush();
      const ts = msg.timestamp || Date.now();
      allTurns.push({
        agent_id: 'system',
        steps: [],
        final: { id: `error-${ts}-${allTurns.length}`, role: 'error', content: msg.content || '', timestamp: ts, agent_id: 'system' },
      });
      (allTurns[allTurns.length - 1] as any)[TURN_END] = k;
      continue;
    }
    if (msg.role === 'agent' || msg.role === 'user') {
      curEnd = k;
      // 跳过完全空白的流式占位（thinking/content/toolCalls 皆空），避免产生空气泡；
      // 附件 chips 在场（纯附件消息 content 为空）不算空白——否则刷新后
      // chips-only 用户气泡整条消失
      const empty = !msg.content && !msg.thinking && !msg.reasoning_content && !(msg.toolCalls?.length) && !(msg.files?.length);
      if (empty) continue;
      const senderId = msg.agent_id || '';
      const ts = msg.timestamp || Date.now();
      const lastTurn = cur?.turns.at(-1);
      // 空终稿行（error 收束零步 run）在 run 步序推进前跳过——runStepIndex
      // 不推进 = 该 run 无承载步，与 runsInWindow 判据同源（迟到的非空行仍
      // 正常推进；延迟卡由首条非空行落位）。
      // 键控拆轮：双方 turnId 在场 = 分组权威判据——同值恒并轮（跨间隔/中途
      // 总结步/平文插行，run 事实先行）、异值恒拆轮（run 边界）；跨 sender
      // 键撞车由下方 sender 判据承接。无时间/形态启发判据；键缺席域仅
      // sub_* v0 旧写面存量（读侧按 sender 拆轮）。
      const keyedDiff = !!msg.turnId && !!lastTurn?.turnId && msg.turnId !== lastTurn.turnId;
      if (!cur || keyedDiff || cur.agent_id !== senderId) {
        flush();
        cur = { agent_id: senderId, turns: [] };
        // 暂存注入卡落地：本轮即其服务对象（注入行在本轮之前落账——
        // pre-run 手势注入 / 前一轮结束后的收束注入），挂头部 afterStep=0。
        // 归属匹配：只落同归属（或无归属/system 标记）的注入卡
        if (pendingInjects.length && senderId !== VIEWER_ID.value) {
          const ownable = (c: InjectCard) => !c.agent_id || c.agent_id === 'system' || c.agent_id === senderId;
          const mine = pendingInjects.filter(ownable);
          if (mine.length) {
            pendingInjects.splice(0, pendingInjects.length, ...pendingInjects.filter((c) => !ownable(c)));
            curInjects = mine.map((c) => ({ ...c, afterStep: 0 }));
          }
        }
      }
      // 锚目标登记 + 延迟锚卡落位（目标轮头）——agent 发言行处。
      // 锚目标 = 该消息所在轮：afterStep = 落位时刻已积步数（目标在卡后
      // → 卡挂其轮头即 0 步处；同轮后续消息累积时此值即轮内位次）。
      if (msg.persistedMsgId) seenAgentIds.add(msg.persistedMsgId);
      // cur 恒非空（上方 if 已保证；turns.push 同款裸用）
      const anchorOwner: { agent_id: string; turns: FeedAgentMsg[] } | null = cur.agent_id !== VIEWER_ID.value ? cur : null;
      if (msg.persistedMsgId !== undefined && anchorOwner !== null) {
        const pid = msg.persistedMsgId;
        const hits = deferredAnchored.filter((c) => c.anchor === pid);
        if (hits.length) {
          const rest = deferredAnchored.filter((c) => c.anchor !== pid);
          deferredAnchored.length = 0;
          deferredAnchored.push(...rest);
          const step = anchorOwner.turns.length;
          curInjects = [...curInjects, ...hits.map((c) => ({ ...c, afterStep: step }))];
        }
      }
      // run 步数推进（run 键挂靠的 afterStep 源——含多 run 并轮：Map 按 run
      // 分段计数）+ 同步处理该 run 的延迟卡（挂头 afterStep=0）
      if (msg.runId !== undefined) {
        const rid = msg.runId;
        runStepIndex.set(rid, (runStepIndex.get(rid) ?? 0) + 1);
        if (deferredByRun.length) {
          const hits = deferredByRun.filter((c) => c.runId === rid);
          if (hits.length) {
            const rest = deferredByRun.filter((c) => c.runId !== rid);
            deferredByRun.length = 0;
            deferredByRun.push(...rest);
            curInjects = [...curInjects, ...hits.map((c) => ({ ...c, afterStep: runStepIndex.get(rid)! - 1 }))];
          }
        }
      }
      cur.turns.push({
        thinking: msg.reasoning_content || msg.thinking || '',
        label: (msg as any).label || '',
        ...(msg.textBeforeTools !== undefined ? { textBeforeTools: msg.textBeforeTools } : {}),
        ...(typeof (msg as any).apiMs === 'number' ? { apiMs: (msg as any).apiMs } : {}),
        ...(typeof (msg as any).apiCompletion === 'number' ? { apiCompletion: (msg as any).apiCompletion } : {}),
        // 链栏耗时校准对透传（直播 after-step 写入；驻留最后一条 agent 消息——
        // 校准对象征「截至最近步收束的整轮耗时」，随步推进更新到最后消息上）
        ...(typeof (msg as any).runCalibMs === 'number' && typeof (msg as any).runCalibAt === 'number'
          ? { runCalibMs: (msg as any).runCalibMs, runCalibAt: (msg as any).runCalibAt }
          : {}),
        ...(typeof (msg as any).reasoningStartAt === 'number' ? { reasoningStartAt: (msg as any).reasoningStartAt } : {}),
        ...(typeof (msg as any).runStartAt === 'number' ? { runStartAt: (msg as any).runStartAt } : {}),
        // 幻影调用（id/name 双空——provider 空冲洗片的聚合残片）不进派生
        tool_calls: (msg.toolCalls || []).filter((tc: any) => tc.id || tc.name || tc.function?.name).map((tc: any) => ({
          id: tc.id, name: tc.name || tc.function?.name || '',
          arguments: tc.arguments || tc.function?.arguments || '',
          result: '', label: tc.label || tc.name || '',
          ...(tc.subcall === true ? { subcall: true } : {}),
          ...(tc.panel !== undefined ? { panel: tc.panel } : {}), // 结构化面板状态（cr-2118）
        })),
        content: msg.content || '',
        ts,
        isStreaming: msg.isStreaming,
        // run 身份键透传（注入卡 run 键挂靠——runsInWindow 判定源）
        ...(msg.runId !== undefined ? { runId: msg.runId } : {}),
        // 步摘要标记透传（懒加载触发对——与 runId 成对；cr-2186）
        ...(msg.stepsLazy === true ? { stepsLazy: true } : {}),
        // 轮身份键透传（键装配判据源）
        ...(msg.turnId !== undefined ? { turnId: msg.turnId } : {}),
        // run 墙钟耗时透传（历史首步在场——链栏「用时」段权威锚）
        ...(typeof (msg as any).runMs === 'number' ? { runMs: (msg as any).runMs } : {}),
        // 合并回复计数透传
        ...(msg.mergedCount !== undefined ? { mergedCount: msg.mergedCount } : {}),
        // 非正常收束标注透传
        ...(msg.finishLabel !== undefined ? { finish: msg.finish, finishLabel: msg.finishLabel } : {}),
        // 投递标记透传（终稿行 final 物化随行——徽标显示面）
        ...(msg.delivered !== undefined ? { delivered: msg.delivered } : {}),
        // 结构化载荷透传（ask 作答用户行的问答 Q/A——final 物化沿用，
        // UserMessage 的 QA 气泡判据源）
        ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
        // 透传原始 id/附件/身份/锚点：final 沿用（edit/regenerate/delete 按 id 命中、
        // 附件渲染、分支按钮按 persistedMsgId 门控）
        id: msg.id,
        persistedMsgId: msg.persistedMsgId,
        files: msg.files,
        agent_id: msg.agent_id,
      });
    }
    if (msg.role === 'tool' && cur?.turns.length) {
      curEnd = k;
      const last = cur.turns[cur.turns.length - 1];
      const tc = last.tool_calls.find((t: any) => t.id === msg.tool_call_id);
      // running 随 tool 行回填：直播在途信号源 = 工具行 isStreaming
      //（onToolStart 置位 / onToolEnd 收口）——只回填 result 的话派生层拿不到
      // 在途态，只能靠「result 空」反推（空输出工具会被误判永转）。
      if (tc) { tc.result = msg.content || ''; tc.label = msg.label || msg.name || tc.name; tc.running = msg.isStreaming === true; if (msg.panel !== undefined) tc.panel = msg.panel; }
    }
  }
  // run 级流式只归 agent 轮：step-started 已点亮 d.streaming 而首个
  // thinking token 未到时（空占位被跳过），末尾轮仍是用户轮——不得悬置
  // 用户消息的 final（否则用户气泡误走 assistant 分支）
  flush(streaming && !!cur && cur.agent_id !== VIEWER_ID.value);
  // 残留延迟锚卡（锚目标晚于窗口尾 → 目标轮不在窗口内）：走窗口内最近
  // agent 轮尾挂（mountAnchoredTail 语义——此时刻 cur 已 flush，直接扫
  // allTurns）。cur 置空（flush 已收束闭包态——下段尾挂分支只看 allTurns）。
  cur = null;
  for (const card of deferredAnchored) mountAnchoredTail(card);
  // 残留 run 延迟卡（run 首步晚于窗口尾 → 目标轮不在窗内）——同
  // deferredAnchored 语义挂窗口内最近 agent 轮尾；无轮降级
  for (const card of deferredByRun) mountAnchoredTail(card);
  // run 首步前到窗的 run 键卡 → 占位轮（零步 agent 轮，卡挂轮头 afterStep=0）：
  // 读作「该 agent 的轮已开始（材料已到位），回复未到」——首步行到达即被真轮
  // 接替（同 turnId = run 键：渲染 key 稳定不重挂载，卡转链头随链栏折叠）。
  // 归属缺席（system / viewer）无法成轮 → 回落 pendingInjects 降级路径。
  if (pendingRunCards.length) {
    const byRun = new Map<string, InjectCard[]>();
    for (const c of pendingRunCards) {
      const rid = c.runId!;
      const list = byRun.get(rid) ?? [];
      list.push(c);
      byRun.set(rid, list);
    }
    for (const [rid, cards] of byRun) {
      const owner = cards.find((c) => !!c.agent_id && c.agent_id !== 'system' && c.agent_id !== VIEWER_ID.value)?.agent_id;
      if (owner === undefined) {
        pendingInjects.push(...cards);
        continue;
      }
      const t: Turn = { agent_id: owner, steps: [], final: null, injects: cards.map((c) => ({ ...c, afterStep: 0 })), turnId: rid };
      (t as any)[TURN_END] = curEnd;
      allTurns.push(t);
    }
  }
  // 无轮可挂的注入卡处置：尾挂优先——最后一条在场是 agent 轮时挂其尾部
  //（afterStep = steps.length，链尾注入不降级成独立卡割裂读序：run 收束后
  // 的 after-run 兜底落账、收束后记忆写入等常见形态）；仅「整个会话无任何
  // agent 轮」（首条即注入）保留降级 system 空轮（useTurnDisplayItems 转独立卡）。
  if (pendingInjects.length) {
    const lastTurn = allTurns.length > 0 ? allTurns[allTurns.length - 1]! : null;
    if (lastTurn !== null && lastTurn.agent_id !== 'system' && lastTurn.agent_id !== VIEWER_ID.value && lastTurn.steps.length) {
      const tail = lastTurn.injects ?? [];
      lastTurn.injects = [...tail, ...pendingInjects.map((c) => ({ ...c, afterStep: lastTurn.steps.length }))];
    } else {
      allTurns.push({ agent_id: 'system', steps: [], final: null, injects: pendingInjects });
      (allTurns[allTurns.length - 1] as any)[TURN_END] = msgs.length - 1;
    }
  }
  // 问答回并落地——作答补丁写到已挂载的提问卡（换新卡对象，不改挂在
  // 别处的同一卡）
  if (askPatches.size) {
    for (const t of allTurns) {
      if (!t.injects?.some((c) => c.payload?.interactionId !== undefined && askPatches.has(c.payload.interactionId))) continue;
      t.injects = t.injects.map((c) => {
        const patch = c.payload?.interactionId !== undefined ? askPatches.get(c.payload.interactionId) : undefined;
        return patch === undefined ? c : { ...c, payload: { ...c.payload, ...patch } };
      });
    }
  }
  // 表单回并落地——作答补丁写进同 interaction_id 的 show_form 工具行（换新行对象
  // 与 content，不改冻结原行；output.answer = 作答载荷，工具卡据此固化）；工具行
  // 不在窗口的作答 → system 空轮独立成卡（与问答回并的回落同款，不丢事实）
  if (formPatches.size) {
    const applied = new Set<string>();
    for (const t of allTurns) {
      for (const step of t.steps) {
        step.tools = step.tools.map((m) => {
          if (m.toolName !== 'show_form' && m.name !== 'show_form') return m;
          const out = toolOutputOf(m.content);
          const id = out === null ? '' : String(out.interaction_id ?? '');
          const patch = id ? formPatches.get(id) : undefined;
          if (!patch || !out) return m;
          applied.add(id);
          return { ...m, content: JSON.stringify({ ok: true, output: { ...out, answer: patch.payload } }) };
        });
      }
    }
    for (const [id, card] of formPatches) {
      if (!applied.has(id)) allTurns.push({ agent_id: 'system', steps: [], final: null, injects: [card], turnId: card.key });
    }
  }
  return allTurns;
}

// ── keyed store 引用 diff 派生──

/**
 * keyed store 派生状态：rawMessages（不可变消息引用）→ Turn[] 的引用 diff
 * 复用。前缀消息引用全部相同（且边界后首条 agent/user 行引用相同——分组
 * 判据的外部依赖防护，仅 sender 维度）⇒ 由它们产出的轮对象整体复用（Turn
 * 记非枚举 _end 界标 = 产出该轮的末条消息索引）。任何变异必经 reviseMsg
 * 换身（Object.freeze 构造性强制）——引用不同即重建，不依赖字段枚举签名。
 */
export interface TurnsState {
  turns: Turn[];
  /** rawMessages 快照（引用 diff 比对基线） */
  msgs: ChatMessage[];
  /** run 级流式态（翻转 = 全量重建：final 悬置/物化依赖它） */
  streaming: boolean;
}

/** Turn 末条源消息界标（非枚举属性——不进渲染面；buildTurns 写入） */
export const TURN_END = '_end';

/**
 * 引用 diff 派生 Turn[]：前缀引用相同 ⇒ 复用旧 Turn 对象身份（Vue props
 * 稳定 → 组件跳过重渲染）。O(n) 引用比较即可——换身变异构造性覆盖一切
 * 字段变化，漏改即冻结 throw。
 */
export function deriveTurns(prev: TurnsState | null, msgs: ChatMessage[], streaming: boolean): TurnsState {
  // 尾部公共前缀之外任一引用变化 → 从头重算（buildTurns 为消息序的确定
  // 函数，前缀一致即产物一致；引用不同必是换身变异，不存在等值漏检）
  let common = 0;
  if (prev && prev.streaming === streaming) {
    const n = Math.min(prev.msgs.length, msgs.length);
    while (common < n && prev.msgs[common] === msgs[common]) common++;
  }
  const full = buildTurns(msgs, streaming);
  if (common === 0 || prev === null || prev.streaming !== streaming || prev.turns.length === 0) {
    return { turns: full, msgs, streaming };
  }
  // 前缀复用（逐轮单调校验，首个不安全轮即停）：
  //   ① 末轮恒重建——其派生含尾部兜底态（streaming 物化、pendingInjects
  //      尾挂 / cur flush 语义）；
  //   ② _end 界标须落在 common 域内（该轮消息全部引用相同）；
  //   ③ 分组外部依赖防护：界标之后的首条 agent/user 行（sender 判定的
  //      下游供给者）也须落在 common 域内——在变化域或缺席（尾部截断）
  //      都会改变该轮的分组判定。
  let reuse = 0;
  while (reuse < prev.turns.length - 1) {
    const e = (prev.turns[reuse] as any)[TURN_END];
    if (typeof e !== 'number' || e >= common) break;
    let j = e + 1;
    while (j < msgs.length && msgs[j].role !== 'agent' && msgs[j].role !== 'user') j++;
    if (j >= common) break;
    reuse++;
  }
  const turns = reuse > 0 ? [...prev.turns.slice(0, reuse), ...full.slice(reuse)] : full;
  return { turns, msgs, streaming };
}

/** 从消息中查找最后一条流式消息（可选 role 过滤） */
export function lastStreaming(msgs: ChatMessage[], role?: 'agent' | 'tool'): ChatMessage | null {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.isStreaming && (!role || m.role === role)) return m;
  }
  return null;
}

/** 冻结消息：入位后不再原地变异——一切变异经 reviseMsg 换身（feed-core）。
 *  冻结使漏改的原地变异在严格模式当场 throw（任何变异必换引用，漏改不可能
 *  静默）。
 *  入参可能是 vue reactive proxy（merge 写回的 streamingTail / 吸收换身引用经
 *  深层 reactive 包装）——冻结 proxy 会把属性变只读不可配置，而其 get trap
 *  仍返回深层包装值 ≠ 原值，后续经 reactive 容器读取即抛 proxy invariant
 *  TypeError（restart_host converge 重拉时视角宿主崩溃退位）。先剥壳：
 *  __v_raw 是 reactive proxy 的公开内部约定（vue get trap 特判直回 target；
 *  普通对象无此键，恒等通过）。 */
export function freezeMsg(m: ChatMessage): ChatMessage {
  return Object.freeze((m as { __v_raw?: ChatMessage }).__v_raw ?? m);
}

/** 关闭流式标记（换身式关闭——不可变消息）。返回是否有变化；调用方负责
 *  同步槽位索引（feed-core rebuildSlots）。换身产物须经 freezeMsg——索引赋值
 *  绕过入位冻结面，不冻结则收口后消息退化为未冻结对象，「入位即冻结、漏改
 *  必抛」防线每 run 收束被撕开一次。 */
export function closeAllStreaming(msgs: ChatMessage[]): boolean {
  let changed = false;
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].isStreaming) { msgs[i] = freezeMsg({ ...msgs[i], isStreaming: false }); changed = true; }
  }
  return changed;
}

/** 收口运行中工具卡（重连清理面）：tool/after-execute（含
 * run_code subcall 结果帧）是旁带瞬态帧——断连窗口丢失后卡片 running
 * 永真（转圈不死）。重连即收口：running=false + 空结果补断连标注
 *（非空结果也置位防 onToolProgress 按「结果为空」重开）；subcall
 * 独立消息随消息级 isStreaming 同步关闭。权威结果由后续帧/收束重拉
 * （settlement reload 换权威行）补齐。 */
export function closeRunningToolCalls(msgs: ChatMessage[]): boolean {
  let changed = false;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if ((m.toolCalls ?? []).some((tc: any) => tc.running)) {
      // 宽松类型（feed-core toolCallsOf 同款）：running/result/preparing 是
      // 直播运行期字段，不在 ToolCall 契约上。换身产物经 freezeMsg（同
      // closeAllStreaming）
      msgs[i] = freezeMsg({
        ...m,
        toolCalls: (m.toolCalls as any[]).map((tc: any) => {
          if (!tc.running) return tc;
          return {
            ...tc,
            running: false,
            ...(tc.result === undefined || tc.result === '' ? { result: '（断连中断——结果以刷新后为准）' } : {}),
          };
        }),
      });
      changed = true;
    }
    if (m.subcall && m.isStreaming) { msgs[i] = freezeMsg({ ...msgs[i], isStreaming: false }); changed = true; }
  }
  return changed;
}

/** 附件引用数组 → ChatMessage.files（text=ref 即 workspace 路径，chips 点击
 *  预览/图片缩略图共用；无合法项 → undefined 不落键） */
export function attachmentFilesOf(
  atts: Array<{ kind?: string; ref?: string; filename?: string }> | undefined,
): import('./types.ts').FileAttachment[] | undefined {
  if (!Array.isArray(atts) || atts.length === 0) return undefined;
  const files = atts
    .filter((a) => typeof a.ref === 'string' && a.ref)
    .map((a) => ({
      hash: '',
      filename: a.filename ?? a.ref ?? '附件',
      filesize: 0,
      text: a.ref as string,
    }));
  return files.length > 0 ? files : undefined;
}

// ── [附件] 行剥离（刷新后气泡与实况同形）──

/** [附件] 行格式（chat store composeContent 的合成词表）：发送侧把附件
 *  合成为正文尾部的 `[附件] <ref>` 行，本函数在展示转换层把它剥回附件
 *  chips——互为镜像，改一处须同步另一处。 */
const ATTACHMENT_LINE_RE = /^\[附件\]\s+(.+)$/;
/** 上传路径未登记时的降级形后缀（composeContent 的 fallback 词表） */
const UNREGISTERED_SUFFIX = '（已上传，路径未记录）';

/** ref 是否可安全视为附件引用（防误吞用户手打的同形文本行）：已有 chips
 *  覆盖（attachments 旁挂，text=ref）、workspace 上传路径（files/ 前缀）、
 *  绝对路径（上传引用主形态：POSIX 根 / 或 Windows 盘符锚定）、
 *  或路径未登记降级形——皆否即用户正文，原样保留。 */
const ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;
function isAttachmentRef(ref: string, files: FileAttachment[] | undefined): boolean {
  if (files?.some((f) => f.text === ref)) return true;
  return ref.startsWith('files/') || ABS_PATH_RE.test(ref) || ref.endsWith(UNREGISTERED_SUFFIX);
}

/**
 * 用户消息正文尾部的 `[附件]` 行 → 剥离 + 恢复附件 chips。
 *
 * 刷新/回放路径的持久化正文含发送时合成的 `[附件] files/...` 行（LLM 通
 * 路——非视觉模型靠它拿路径 read 附件），直接渲染会与附件 chips 重复且
 * 突兀。本函数只在展示转换层剥离：落盘正文不动，LLM 行为零变化。
 *
 * - 只剥**尾部连续**行（compose 只在正文末尾追加）；任一行不过安全门
 *   即停（其上同形行视为用户正文）；
 * - 行恢复的 chips 与 attachments 旁挂 chips（files 入参）按 ref 去重
 *   合并，顺序 = 行序（= 发送时 files 序）；未被行覆盖的原 chips 保留
 *   （attachments 在场但正文无对应行的旧记录）；
 * - 路径形 ref 取 basename 作文件名（可预览）；降级形保留全文（无路径
 *   不可预览，说明文字不丢）。
 */
export function splitAttachmentLines(
  content: string,
  files?: FileAttachment[],
): { content: string; files?: FileAttachment[] } {
  if (!content.includes('[附件]')) return { content, ...(files?.length ? { files } : {}) };
  const lines = content.split('\n');
  const refs: string[] = [];
  while (lines.length > 0) {
    const ref = ATTACHMENT_LINE_RE.exec(lines[lines.length - 1].trim())?.[1];
    if (!ref || !isAttachmentRef(ref, files)) break;
    refs.unshift(ref);
    lines.pop();
  }
  if (refs.length === 0) return { content, ...(files?.length ? { files } : {}) };
  const used = new Set<FileAttachment>();
  const merged: FileAttachment[] = refs.map((ref) => {
    const hit = files?.find((f) => f.text === ref && !used.has(f));
    if (hit) { used.add(hit); return hit; }
    const unregistered = ref.endsWith(UNREGISTERED_SUFFIX);
    return {
      hash: '',
      // basename 双分隔符（/ 与 \——绝对路径引用 Windows 形）
      filename: unregistered ? ref : (ref.split(/[\\/]/).pop() || ref),
      filesize: 0,
      ...(unregistered ? {} : { text: ref }),
    };
  });
  for (const f of files ?? []) if (!used.has(f)) merged.push(f);
  return { content: lines.join('\n'), files: merged };
}

// ── 历史行转换单源 ──
// single/direct 历史、pair 只读、group 群历史三视角共用 historyRowToChatMessage。
// 三路输入行已同源（single/direct/pair = toHistoryMessages 输出行、group =
// expandGroupRecord 输出行，词汇一致），同一行三视角恒同一 ChatMessage，键族
// 全量透传——分视角各写一份会让透传面走散（漏键 / id 靠随机数致每次刷新 Vue
// key 全变）。群链只做行转换——投影端扩字段后零改动即得。

/** 历史投影输出行词汇（toHistoryMessages / expandGroupRecord 产物）。运行时
 *  未知键 tolerated——投影扩字段零改动即透传。 */
export interface HistoryRow {
  role: string;
  content: unknown;
  agent_id?: string;
  name?: string;
  toolName?: string;
  label?: string;
  /** 行时刻（epoch ms；缺席 = 客户端装载时刻） */
  timestamp?: number;
  /** 渲染 key 合成基（多步轮步行——toHistoryMessages 派生） */
  sid?: string;
  message_id?: string;
  /** 群行读位锚（group/history 行 id） */
  id?: string;
  reasoning_content?: string | null;
  tool_calls?: unknown[];
  tool_call_id?: string;
  attachments?: Array<{ kind?: string; ref?: string; filename?: string }>;
  textBeforeTools?: boolean;
  aborted?: boolean;
  stepId?: string;
  runId?: string;
  /** 原始 run 词（PSessionRecord.run——toHistoryMessages 转成 runId 透传） */
  run?: string;
  seq?: number;
  /** 送达时刻（见 ChatMessage.deliveredAt） */
  deliveredAt?: number;
  apiMs?: number;
  apiCompletion?: number;
  runMs?: number;
  source?: unknown;
  contextContent?: unknown;
  payload?: unknown;
  injectBytes?: number;
  anchor?: string;
  /** 轮身份键：run 承载行 = run；用户行 = message_id */
  turnId?: string;
  /** 合并回复计数（见 ChatMessage.mergedCount） */
  mergedCount?: number;
  /** run 收束词与可读标注（见 ChatMessage.finish / finishLabel） */
  finish?: string;
  finishLabel?: string;
  /** 投递标记：入站 = true / 终稿 = 'final'（运行时未知键 tolerated——投影扩字段零改动即透传，此处声明词汇） */
  delivered?: boolean | 'final';
  /** 投递方式 / 成因词（见 ChatMessage.delivery / origin） */
  delivery?: 'steer' | 'queue' | 'silent';
  origin?: string;
  /** 以下键 = toHistoryMessages 实际产词（thinking 声明词汇、其余三键消费透传） */
  thinking?: string;
  /** 步摘要标记（见 ChatMessage.stepsLazy） */
  stepsLazy?: boolean;
  subcall?: boolean;
  arguments?: unknown;
  /** 工具执行耗时（毫秒——工具卡 Label 尾缀） */
  durationMs?: number;
}

/**
 * 历史投影行 → ChatMessage（三视角单源：single/direct 历史、pair 只读、
 * group 群历史）。opts.idPrefix = id 兜底前缀（sid/message_id 双缺席的防御
 * 路径，投影恒带键故实际不可达）；opts.fallbackAgentId = agent_id 缺席时的
 * 归属兜底（pair 视角 = 对端端点）。
 */
export function historyRowToChatMessage(
  m: HistoryRow,
  opts: { idPrefix?: string; fallbackAgentId?: string } = {},
): ChatMessage {
  const prefix = opts.idPrefix ?? 'hist';
  const sid = typeof m.sid === 'string' && m.sid ? m.sid : undefined;
  const messageId = typeof m.message_id === 'string' && m.message_id ? m.message_id : undefined;
  // group 落盘锚（群读位键——行身份去重）
  const grpAnchor = typeof m.id === 'string' && m.id !== '' ? m.id : undefined;
  const role = (m.role === 'tool' ? 'tool'
    : m.role === 'event' || m.role === 'system' ? 'event'
      : m.role === 'error' ? 'error'
        : 'agent') as ChatMessage['role'];
  const reasoning = typeof m.reasoning_content === 'string' ? m.reasoning_content : undefined;
  // tool 行 content 是 ToolResult 对象（steps 展开）：对象漏进 buildTurns 会让
  // parseToolResult 的 content.trimEnd() 抛错（整个分区渲染失败）
  const rawContent = typeof m.content === 'string' ? m.content : m.content == null ? '' : JSON.stringify(m.content);
  // [附件] 行剥离（刷新后与实况同形）：正文尾部的合成路径行 → chips
  //（LLM 侧不动——落盘正文与非视觉模型的 read 路径原样保留）
  const files = attachmentFilesOf(Array.isArray(m.attachments)
    ? m.attachments as Array<{ kind?: string; ref?: string; filename?: string }>
    : undefined);
  const split = splitAttachmentLines(rawContent, files);
  return {
    // id 优先 sid（多步轮步行合成 key——同轮步行共享收束行 message_id，
    // Vue key 须唯一；sid 仅渲染去重用，服务端锚点恒走 persistedMsgId）。
    // 群行：无 sid/message_id、落盘锚在场 = 锚即行身份——与直播
    // 帧（id = 帧 message.id）同键，mergeHistoryPage 双键去重对历史/直播生效
    id: sid ?? messageId ?? grpAnchor ?? `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role,
    content: split.content,
    agent_id: m.agent_id ?? opts.fallbackAgentId,
    name: m.name,
    toolName: m.toolName ?? m.name,
    label: m.label,
    thinking: reasoning,
    reasoning_content: reasoning,
    // 键族全量透传：历史行与直播行按键控对齐——同键 = 同一事实，
    // mergeHistory/挂靠/去重不靠内容猜测
    ...(m.stepsLazy === true ? { stepsLazy: true } : {}),
    ...(m.tool_calls !== undefined ? { toolCalls: m.tool_calls as ChatMessage['toolCalls'] } : {}),
    ...(m.tool_call_id !== undefined ? { tool_call_id: m.tool_call_id as string } : {}),
    ...(m.textBeforeTools !== undefined ? { textBeforeTools: m.textBeforeTools as boolean } : {}),
    ...(m.aborted === true ? { aborted: true } : {}),
    ...(typeof m.stepId === 'string' && m.stepId ? { stepId: m.stepId } : {}),
    ...(typeof m.runId === 'string' && m.runId ? { runId: m.runId } : {}),
    ...(typeof m.seq === 'number' ? { seq: m.seq } : {}),
    ...(typeof m.deliveredAt === 'number' ? { deliveredAt: m.deliveredAt } : {}),
    ...(typeof m.apiMs === 'number' ? { apiMs: m.apiMs } : {}),
    ...(typeof m.apiCompletion === 'number' ? { apiCompletion: m.apiCompletion } : {}),
    ...(typeof m.runMs === 'number' ? { runMs: m.runMs } : {}),
    // 服务端锚点：group = 行 id（群读位键——同 record 展开行共锚去重）；
    // single/pair = 收束行真实 message_id（多步轮步行同锚——fork/truncate
    // 按整轮命中）。两键生产中从不同时在场（词汇不交叉），并列时群键优先
    persistedMsgId: grpAnchor ?? messageId,
    // 注入面透传：source 供挂轮判定、contextContent 供展开体、payload = 问答卡
    // outcome 判据、anchor = 投影层派生的时间线锚、injectBytes = 载入态 meta
    ...(m.source !== undefined ? { source: m.source as ChatMessage['source'] } : {}),
    // 工具行三键：arguments（工具卡按参数渲染专用视图——edit diff / write
    // 预览 / read 路径 / subcall 参数查询）、subcall（平铺卡缩进样式——视觉
    // 归属 run_code 程序卡）、durationMs（历史工具卡耗时）。
    ...(m.arguments !== undefined ? { arguments: m.arguments } : {}),
    ...(m.subcall === true ? { subcall: true } : {}),
    ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
    ...(m.contextContent !== undefined ? { contextContent: m.contextContent as string } : {}),
    ...(m.payload !== undefined ? { payload: m.payload as ChatMessage['payload'] } : {}),
    ...(typeof m.injectBytes === 'number' ? { injectBytes: m.injectBytes } : {}),
    ...(typeof m.anchor === 'string' && m.anchor ? { anchor: m.anchor } : {}),
    // 轮身份键透传：buildTurns 键装配 + 渲染 key 源
    ...(typeof m.turnId === 'string' && m.turnId ? { turnId: m.turnId } : {}),
    // 合并回复计数透传：历史首步在场——链栏标注源
    ...(typeof m.mergedCount === 'number' ? { mergedCount: m.mergedCount } : {}),
    // 非正常收束标注透传：历史首步 / 无步终稿行在场——链栏与纯文本轮标注源
    ...(typeof m.finishLabel === 'string' && m.finishLabel ? { finish: m.finish, finishLabel: m.finishLabel } : {}),
    // 投递标记透传：白名单模式会话的行集判据/终稿标记显示面
    ...(m.delivered !== undefined ? { delivered: m.delivered as ChatMessage['delivered'] } : {}),
    // 投递方式 + 成因词透传：事件行渲染归位判据 / 卡语义图标
    ...(m.delivery !== undefined ? { delivery: m.delivery } : {}),
    ...(typeof m.origin === 'string' && m.origin ? { origin: m.origin } : {}),
    ...(split.files ? { files: split.files } : {}),
    timestamp: m.timestamp ?? Date.now(),
  };
}
