// ============================================================
// events-core.ts —— 事件词汇 v2 + 跨版本归一化·纯核（cr-974 / cr-972；cr-1245 B1 自 ac-ledger events-v2 拆入——零 fs，fs 壳 readDomainFacts/readConversationFacts 留 ac-ledger）
//
// 单文件事件日志（messages.jsonl 头行 version:2）的一等事件词汇
//（D-2：标记行 run-end + step/* 细粒度相位族；行序即步内序——cr-946
// textBeforeTools 退役）。归一化层 readSessionFacts 把 v1 三文件形态
//（messages 行 + journal 双判别行 + subcalls 档案）映射进同一词汇——
// fold 单源只认本文件词汇（fold.ts）。
//
// v1 映射要点：journal-step 按相位拆行（textBeforeTools 存量保留）；
// journal-settled → run-end（ok→completed）；段行（source='segment'）是
// journal 的物化产物——归一化不展开进事件流，作为该 run 的**聚合轨迹**
// 直入（与 journal 相位事件互斥优先，沿用 stepsOfLedger ?? stepsOfRun
// 回落语义）；subcalls.jsonl 档案行 → subcall 结果事件（D-1 内联的 v1 形）。
// cr-1307：aggOrder 顺序簿退役（段行/注入行的插位还原账）——cr-1306
// 存量归一后盘上段行/注入行归零、迁移边直产 v2 相位行，记账分支删除。
// ============================================================
import { normalizeAttachments, type JournalLine, type JournalStep, type JournalToolResult, type LedgerAttachment, type LedgerRow, type ProjectedStep, type RunUsage } from './records.ts';

/** 附件旁挂（cr-1278）：行体 → 事件的可选键片段（非法/空 = 零键） */
function attachOf(v: unknown): { attachments?: LedgerAttachment[] } {
  const a = normalizeAttachments(v);
  return a !== undefined ? { attachments: a } : {};
}

/** 行时刻归一（cr-1589：盘面恒 epoch ms；缺时刻的裸行归 0——排序键恒有限） */
function msOf(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * run 收束词（run-end.finish；cr-1616 全链单源——循环结果 / 收束帧 / 任务账同拼写，
 * 契约见 docs/design/session/run-finish-vocabulary.md）。只陈述循环为何停下；v1
 * journal-settled.finish 的 ok 只在 v1→v2 归一处（下方 domainFactsOf）映射。
 */
export type RunFinish = 'completed' | 'max-steps' | 'veto' | 'error' | 'interrupted';

export const RUN_FINISH_WORDS: ReadonlySet<string> = new Set<RunFinish>(['completed', 'max-steps', 'veto', 'error', 'interrupted']);

/** 收束词判别（写面枚举校验用） */
export function isRunFinish(v: unknown): v is RunFinish {
  return typeof v === 'string' && RUN_FINISH_WORDS.has(v);
}

/**
 * 盘面收束词归一：词表内原样；缺席 / 词外表落 error——读侧不把未知猜成成功
 *（此前词外一律归 completed，max-steps 一类新词会被读成自然收束）。
 */
export function runFinishOf(v: unknown): RunFinish {
  return isRunFinish(v) ? v : 'error';
}

/**
 * 收束词的人读标注（cr-1618 消费端同源）：读侧投影的视图行标注、入向通道的结束通知
 * 与失败文案都取本表——词是事实，标注只是它的展示，消费端不各写一套（两处各写迟早走散）。
 */
export const RUN_FINISH_LABEL: Readonly<Record<RunFinish, string>> = {
  completed: '自然收束',
  'max-steps': '步数预算耗尽',
  veto: '起跑前被拦截',
  error: '运行出错',
  interrupted: '被中断',
};

/**
 * run 中断原因（run-end 行 interruptReason；finish=interrupted 时在场，cr-1619）：循环产出
 * 的 LoopInterruptReason 同形（`type` 开放词汇，现仅 `user-abort`；`reason` 人读细节）。
 * 账本不依赖循环包，形状并存——入账后读侧可区分「谁停的」（此前只有 finish=interrupted
 * 一个词，人停 / 看护超时 / 停机前中止无从分辨）。
 */
export interface RunInterruptReason {
  type: string;
  reason?: string;
}

/**
 * 显式提交载荷（cr-1918：run-end 行 submission；循环产出的 ToolSubmission 同形——
 * 账本不依赖工具包，形状并存）。status 区分做完 / 受阻；artifacts = 产出物坐标。
 * 在场 = run 由 submit 工具收束（终稿行 content 即 result）；缺席 ≠ 失败，是
 * 「产出未经显式确认」的判据。
 */
export interface RunSubmission {
  result: string;
  status: 'completed' | 'blocked';
  artifacts?: string[];
  /** 载体工具名（cr-1931：loop 盖章——产出 submit 键的调用名；消费方按 deliverable.via 校验） */
  via?: string;
}

/** run-end 行 submission 键的读侧归一（脏值当缺席，不猜）——账本 / 收束帧 / 子 Agent 读面共用 */
export function runSubmissionOf(v: unknown): RunSubmission | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const s = v as Record<string, unknown>;
  if (typeof s.result !== 'string' || (s.status !== 'completed' && s.status !== 'blocked')) return undefined;
  return {
    result: s.result,
    status: s.status,
    ...(Array.isArray(s.artifacts) ? { artifacts: s.artifacts.filter((x): x is string => typeof x === 'string') } : {}),
    ...(typeof s.via === 'string' && s.via !== '' ? { via: s.via } : {}),
  };
}

/**
 * run 级投递契约回声（cr-1931 投递槽；设计 run-level-slots §四）：发起方对这轮 run
 * 的结构化产出要求，随 run-end 行落盘——跨重启在账本，机制读行即知「这轮该交什么」。
 *   · kind —— 开放词标签（result / summary / …），loop 不解释、消费方校验；
 *   · via —— 载体工具名（缺省 = 任意带 submit 键的调用）；
 *   · carrierAbsent —— via 指名却不在本 run 请求面 ∧ 无提交：载体缺席态（行未装 /
 *     面没收窄到），机制据此不把「未提交」当草稿假阳性。
 */
export interface RunDeliverableFacts {
  kind: string;
  via?: string;
  carrierAbsent?: boolean;
}

/** run-end 行 deliverable 键的读侧归一（脏值当缺席，不猜）：kind 须为非空串 */
export function runDeliverableOf(v: unknown): RunDeliverableFacts | undefined {
  if (v === null || typeof v !== 'object') return undefined;
  const d = v as Record<string, unknown>;
  if (typeof d.kind !== 'string' || d.kind === '') return undefined;
  return {
    kind: d.kind,
    ...(typeof d.via === 'string' && d.via !== '' ? { via: d.via } : {}),
    ...(d.carrierAbsent === true ? { carrierAbsent: true } : {}),
  };
}

/** 投递五态（cr-1931；cr-1939 正名——此前误称四态）：机制无关的收束判读——无契约 / 载体缺席 / 未提交 / 受阻 / 已提交 */
export type RunDeliveryState = 'none' | 'carrier-absent' | 'unsubmitted' | 'blocked' | 'submitted';

/**
 * run-end 行投递态判读（cr-1931 单点；cr-1939 收口——账本读面 / 壳侧任务回执 / 机制消费方同一份
 * 词表）：契约缺席 = none；有提交按 status；无提交按载体在场性分 carrier-absent / unsubmitted。
 * 边界：
 *   · finish 非 completed 的 run 不在此判（整理轮失败 = 零总结出清，归调用方按 finish 先判）；
 *   · carrier-absent 只覆盖「面里根本没有载体」（行未装 / 行集没收窄到 / 门控谓词不发现，
 *     loop 开跑按面上下文判），**不覆盖**权限门拒绝 / gate.agents 未放行——载体在面里却调不动
 *     归 unsubmitted（消费方别把它误读成「装配漏了」）；
 *   · 机制要载荷时不走本函数：读 runSubmissionOf 并按 kind + via 校验（如 archive digestOf）——
 *     状态词答「交没交」，kind / via 校验答「是不是给我的」。
 */

export function runDeliveryStateOf(end: { deliverable?: unknown; submission?: unknown } | undefined): RunDeliveryState {
  if (end === undefined) return 'none';
  const d = runDeliverableOf(end.deliverable);
  if (d === undefined) return 'none';
  const sub = runSubmissionOf(end.submission);
  if (sub !== undefined) return sub.status === 'blocked' ? 'blocked' : 'submitted';
  return d.carrierAbsent === true ? 'carrier-absent' : 'unsubmitted';
}

/** 发言行（终稿 / 入站 / 通知——v2 type='message'；v1 role 判别行同构） */
export interface SpeechEvent {
  kind: 'speech';
  role: 'agent';
  agentId: string;
  /** 归属域（事件行投影的 agent_id 取源） */
  domain: string;
  content: string;
  /** 多模态附件引用（cr-1278：入站发言行旁挂——回放还原为 LlmMessage.attachments） */
  attachments?: LedgerAttachment[];
  messageId: string;
  requestId?: string;
  run?: string;
  runMs?: number;
  /** 发言时刻（epoch ms）——入站/出站行继承信封 sentAt（cr-1485） */
  timestamp: number;
  seq?: number;
  /** 送达时刻（cr-1588/cr-1591——见 LedgerRow.deliveredAt：仅送达点显式携带，
   *  缺省缺席；投影排序键 = deliveredAt ?? timestamp） */
  deliveredAt?: number;
  /** v1 viewer 存量行的 run 键落形（source=run:<id>） */
  sourceRun?: string;
  /** 发言行来源词（cr-1890）：通道通信账的投递标记 im-inbound / im-outbound
   *  （cr-1447 前入站行的 message 落形 / 出向回执行）——webui 视图归位判据：
   *  出向行是 reply/notify 工具事实的通道侧回声不重投，旧形入站行归一为
   *  context 行。其余发言行无此词（缺席）。 */
  source?: string;
  /** 投递标记（cr-1332 落盘词）：通道投递入站/出站行 = true；终稿行 =
   *  'final'（origin 门控——用户裁决独特值便于观察）；机制行/存量行/第三方
   *  写面缺省不打标。cr-1547 起 IM 视图 = user 域账本直读，本字段不再是 IM
   *  行集判据（前端 'final' 徽标观察面仍在）。 */
  delivered?: boolean | 'final';
  /** 结构化载荷（cr-1737：发言行公共数据面——ask 作答 user 域出站行携带问答
   *  Q/A，前端渲染专用气泡；存量行/普通发言缺席） */
  payload?: Record<string, unknown>;
}

/** 上下文行（v2 type='context'；v1 role='context' 行——source 词表沿用） */
export interface ContextEvent {
  kind: 'context';
  agentId: string;
  /** 归属域（cr-1132：viewer 域恒值归属归一判据——落账域目录，读侧单源） */
  domain?: string;
  source: string;
  content: string;
  label?: string;
  payload?: unknown;
  run?: string;
  requestId?: string;
  injectSource?: string;
  messageId: string;
  /** 行时刻（epoch ms） */
  timestamp: number;
  seq?: number;
  /** 送达时刻（cr-1588：见 SpeechEvent 同名注释） */
  deliveredAt?: number;
  /** 投递标记（cr-1332）：error 红条行随终稿同门控打标（失败须可见——IM 白名单含红条） */
  delivered?: boolean | 'final';
  /** 入站附件（cr-1520：事件信封落 context 行——附件旁路随行，回放还原到 user 位；
   *  此前只有发言行携带，inbound 判定投递从 sender:'event' 发言行迁事件行后不丢） */
  attachments?: LedgerAttachment[];
  /** 投递方式（cr-1565：事件信封入站 context 行携带——前端渲染归位判据，
   *  见 LedgerRow.delivery） */
  delivery?: 'steer' | 'queue' | 'silent';
  /** run 成因词（cr-1565：事件信封入站行携带——前端卡语义图标源；见 LedgerRow.origin） */
  origin?: string;
}

/** 步内相位事件族（v2 step/*；timestamp = epoch ms；步末计量随步内末相位行
 *  携带——usage/elapsedMs/aborted/textMs 为 wire 可选字段） */
export type PhaseEvent =
  | { kind: 'reasoning'; run: string; step: number; stepId?: string; text: string; reasoningMs?: number; timestamp?: number; seq?: number; usage?: StepMeter['usage']; elapsedMs?: number; aborted?: boolean; textMs?: number; stopReason?: string }
  | { kind: 'content'; run: string; step: number; stepId?: string; text: string; timestamp?: number; seq?: number; usage?: StepMeter['usage']; elapsedMs?: number; aborted?: boolean; textMs?: number; stopReason?: string }
  // 步末计量挂步内**末相位行**（写侧 ac-ledger service.journalStep 的
  // Object.assign(last, meter)）——纯工具步 / 正文先于工具调用的步，末行都是
  // tool-call，故本变体与 reasoning/content 同等承载计量（cr-1489：此前不承载，
  // 步计量整步丢失 → 步数/token 归零而 tool_calls 仍有值）
  | { kind: 'tool-call'; run: string; step: number; stepId?: string; toolCallId: string; name: string; arguments: string; timestamp?: number; seq?: number; usage?: StepMeter['usage']; elapsedMs?: number; aborted?: boolean; textMs?: number; stopReason?: string }
  | { kind: 'tool-call-result'; run: string; toolCallId: string; result: { ok: boolean; output?: unknown; error?: string }; durationMs?: number; subcall?: boolean; name?: string; arguments?: string; timestamp?: number; seq?: number };

/** 步末计量（usage/elapsed/aborted/stopReason——随步内末相位事件携带） */
export interface StepMeter {
  usage?: { prompt: number; completion: number; total?: number };
  elapsedMs?: number;
  aborted?: boolean;
  textMs?: number;
  /** 步级停因原值（cr-1761 落盘——诊断字段：流截断 vs 正常停事后可分辨） */
  stopReason?: string;
}

/** 注入事件（v2 type='inject'；cr-707 全字段快照） */
export interface InjectEvent {
  kind: 'inject';
  run: string;
  content: string;
  requestId?: string;
  injectionId?: string;
  injectSource?: string;
  /** 事件成因词（cr-1579：事件信封 steer 并入——injectSource='event' 的配套词；
   *  刷新路径事件行判定与卡图标） */
  origin?: string;
  label?: string;
  payload?: unknown;
  /** 多模态附件引用（cr-1278：busy-steer 插话携带的图——消费点落账、回放还原） */
  attachments?: LedgerAttachment[];
  /** 用户参与注入标记（cr-1333）：steer 插话/ask 作答（answered）——IM 白名单词 */
  delivered?: boolean | 'final';
  /** 行时刻（epoch ms） */
  timestamp?: number;
  seq?: number;
}

/** run 收束标记行（v2 type='run-end'——落账即 durable，回放闸门锚） */
export interface RunEndEvent {
  kind: 'run-end';
  run: string;
  finish: RunFinish;
  usage?: RunUsage;
  model?: string;
  /** 实际路由 provider（cr-1775——与 model 并列的 run 归属键：model 是请求模型名，
   * provider 是路由器解析到的执行方；存量行 / 无计量 run 缺席） */
  provider?: string;
  errorMessage?: string;
  runMs?: number;
  /** run 成因（cr-1242 落盘透传；cr-1331 im 档消费——机制 run 终稿不进 IM 流） */
  origin?: string;
  /** 合并消费（cr-1543）一次 run 消费的排队信 id 集（cr-1544 落盘——读侧
   *  投影给终稿行：前端链栏「合并回复 N 条」标注） */
  inboundRequestIds?: string[];
  /**
   * 驱动本 run 的信封 requestId（cr-1618）：run 由哪封信触发。入向通道收束兜底匹配的
   * 结构键——起跑前拦截（veto）不发 run-started 帧，派活条目绑不上 run，收束帧带本键
   * 即按它命中。机制 run 与 cr-1618 前的存量行缺席。
   *
   * 键名不复用行级 `requestId`：那个键在发言/上下文行上的语义是「本行即该信封的投递」
   * （幂等键——按它定位/删除消息行的读方不少），run-end 行是 run 事实不是投递，同键
   * 会让「按 requestId 删一行」连带删掉 run-end（run 变未闭合）。
   */
  envelopeId?: string;
  /** 中断原因（cr-1619：finish=interrupted 时在场——循环 interruptReason 原样入账） */
  interruptReason?: RunInterruptReason;
  /** 显式提交（cr-1918：run 由 submit 工具收束时在场） */
  submission?: RunSubmission;
  /** 投递契约回声（cr-1931：发起方声明本轮须交结构化产物时在场——五态判读见 runDeliveryStateOf） */
  deliverable?: RunDeliverableFacts;
  /** 收束时刻（epoch ms） */
  timestamp: number;
  seq?: number;
}

/** 压缩事件族（v2 compaction/*——§2.3；fold 三态的语义边界）
 *  cr-1160 P1：新增单事件形态 compaction（三连的收编——一行携带全部
 *  压缩语义；append+fsync 行级原子，无需两阶段）。旧三连读侧归并。 */
export type CompactionEvent =
  | { kind: 'compaction'; run: string; boundarySeq?: number; endTs: number; summary?: string; stats?: { shadowedRows?: number; estimatedTokens?: number }; model?: string; generation?: number; timestamp: number; seq?: number }
  | { kind: 'compaction-start'; run: string; timestamp: number; seq?: number }
  | { kind: 'compaction-summary'; run: string; summary: string; timestamp: number; seq?: number }
  | { kind: 'compaction-end'; run: string; boundarySeq?: number; timestamp: number; seq?: number };

/** v2 事件全集 */
export type SessionEvent = SpeechEvent | ContextEvent | PhaseEvent | InjectEvent | RunEndEvent | CompactionEvent;

/** 单 run 事实（fold 输入单位）：相位/注入/收束事件 + v1 聚合轨迹 */
export interface RunFactsV2 {
  events: Array<PhaseEvent | InjectEvent>;
  /** 步末计量（v1 journal-step / v2 末相位行——键 = step 序号） */
  meters: Map<number, StepMeter>;
  end?: RunEndEvent;
  /** v1 物化段行的聚合 steps（在场则优先于相位重建——读兼容） */
  aggregated?: ProjectedStep[];
}

/** 压缩事实（§2.3 fold 三态语义边界——最新一次压缩）
 *
 * cr-1160 P2：边界升级为多轮叠加——DomainFacts.compactions 按文件序记
 * 全部压缩代（compaction 单事件 + 旧三连归并；facts.compaction 保留最新
 * 一代兼容既有消费面）。行 shadow 判定 = 被任一代命中（fold 层
 * rowShadowedBy 谓词——位置/时刻/文件位置三级裁决）。 */
export interface CompactionFacts {
  /** 压缩 run */
  run: string;
  /** 摘要全文（compaction/summary 事件携带——回放注入 system 头取源；
   *  cr-1160 P3 起形态校验不合格的代落空串——回放头回落上一代概要） */
  summary: string;
  /** 覆盖边界（shadowed 前缀的最大 seq——exclusive；compaction/end 行
   *  携带，缺席回落该 run 三事件最大 seq） */
  boundarySeq: number;
  /** 压缩收束时刻（compaction/end 的 ts——cr-1156 时刻维兜底：物理重写
   *  后 writer 重启小 seq 空间，事件后落账行 seq 可能 ≤ boundarySeq——seq
   *  比较只对事件前 shadowed 前缀负责。缺省 0 = 时刻维不生效（纯 seq）。 */
  endTs: number;
  /** 压缩代序（1 起，cr-1160 P4：行 generation 坐标，域内单调） */
  generation?: number;
  /** 本代概要缺席标记（cr-1160 P3：形态不合格 → 概要未更新——回放头
   *  取上一代概要；stats/model 仍记） */
  summaryOmitted?: boolean;
  /** 审计面（cr-1160 P1：单事件携带；旧三连无） */
  stats?: { shadowedRows?: number; estimatedTokens?: number };
  /** 摘要生成模型（审计面） */
  model?: string;
}

/**
 * 一个域（agent 目录）的归一化事实
 */
export interface DomainFacts {
  domain: string;
  speech: SpeechEvent[];
  contexts: ContextEvent[];
  runs: Map<string, RunFactsV2>;
  /** v1 subcalls 档案（subcall 结果事件——联查注入聚合轨迹） */
  subcallArchive: JournalToolResult[];
  /** 日志版本（头行） */
  version: number;
  /** 最新压缩事实（compaction/* 事件——§2.3；缺席 = 无压缩；兼容面——
   *  最新代恒等于 compactions 末位） */
  compaction?: CompactionFacts;
  /** 全部压缩代（cr-1160 P2：按文件序——单事件 + 旧三连归并；多轮边界
   *  叠加判定的事实源） */
  compactions: CompactionFacts[];
}

const V2_TYPES = new Set(['message', 'context', 'step/reasoning', 'step/content', 'step/tool-call', 'step/tool-call-result', 'inject', 'run-end', 'compaction', 'compaction/start', 'compaction/summary', 'compaction/end']);

function runOf(facts: Map<string, RunFactsV2>, run: string): RunFactsV2 {
  let f = facts.get(run);
  if (f === undefined) { f = { events: [], meters: new Map() }; facts.set(run, f); }
  return f;
}

/** v2 单文件行 → 事件（未知 type 安全忽略） */
function v2RowToEvent(row: Record<string, unknown>): SessionEvent | 'segment' | null {
  switch (row.type) {
    case 'message':
      return { kind: 'speech', role: 'agent', agentId: String(row.agent_id ?? ''), domain: '', content: String(row.content ?? ''), messageId: String(row.message_id ?? ''), ...(row.requestId !== undefined ? { requestId: String(row.requestId) } : {}), ...(row.run !== undefined && row.run !== '' ? { run: String(row.run) } : {}), ...(row.runMs !== undefined ? { runMs: Number(row.runMs) } : {}), ...attachOf(row.attachments), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}), ...(row.deliveredAt !== undefined ? { deliveredAt: Number(row.deliveredAt) } : {}), ...(typeof row.source === 'string' && row.source.startsWith('run:') ? { sourceRun: row.source.slice(4) } : {}), ...(typeof row.source === 'string' && row.source !== '' && !row.source.startsWith('run:') ? { source: row.source } : {}), ...(row.delivered !== undefined ? { delivered: row.delivered as boolean | 'final' } : {}), ...(row.payload !== undefined ? { payload: row.payload as Record<string, unknown> } : {}) };
    case 'context':
      return { kind: 'context', agentId: String(row.agent_id ?? ''), source: String(row.source ?? ''), content: String(row.content ?? ''), ...(row.label !== undefined ? { label: String(row.label) } : {}), ...(row.payload !== undefined ? { payload: row.payload } : {}), ...(row.run !== undefined && row.run !== '' ? { run: String(row.run) } : {}), ...(row.requestId !== undefined ? { requestId: String(row.requestId) } : {}), ...(row.injectSource !== undefined ? { injectSource: String(row.injectSource) } : {}), messageId: String(row.message_id ?? ''), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}), ...(row.deliveredAt !== undefined ? { deliveredAt: Number(row.deliveredAt) } : {}), ...(row.delivered !== undefined ? { delivered: row.delivered as boolean | 'final' } : {}), ...attachOf(row.attachments), ...(typeof row.delivery === 'string' ? { delivery: row.delivery as 'steer' | 'queue' | 'silent' } : {}), ...(typeof row.origin === 'string' ? { origin: row.origin } : {}) };
    case 'step/reasoning':
    case 'step/content':
      return { kind: row.type === 'step/reasoning' ? 'reasoning' : 'content', run: String(row.run ?? ''), step: Number(row.step ?? 0), ...(row.stepId !== undefined ? { stepId: String(row.stepId) } : {}), text: String(row.text ?? ''), ...(row.reasoningMs !== undefined ? { reasoningMs: Number(row.reasoningMs) } : {}), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}), ...(row.usage !== undefined ? { usage: row.usage as StepMeter['usage'] } : {}), ...(row.elapsedMs !== undefined ? { elapsedMs: Number(row.elapsedMs) } : {}), ...(row.aborted === true ? { aborted: true } : {}), ...(row.textMs !== undefined ? { textMs: Number(row.textMs) } : {}), ...(row.stopReason !== undefined ? { stopReason: String(row.stopReason) } : {}) };
    case 'step/tool-call':
      return { kind: 'tool-call', run: String(row.run ?? ''), step: Number(row.step ?? 0), ...(row.stepId !== undefined ? { stepId: String(row.stepId) } : {}), toolCallId: String(row.toolCallId ?? ''), name: String(row.name ?? ''), arguments: String(row.arguments ?? '{}'), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}), ...(row.usage !== undefined ? { usage: row.usage as StepMeter['usage'] } : {}), ...(row.elapsedMs !== undefined ? { elapsedMs: Number(row.elapsedMs) } : {}), ...(row.aborted === true ? { aborted: true } : {}), ...(row.textMs !== undefined ? { textMs: Number(row.textMs) } : {}), ...(row.stopReason !== undefined ? { stopReason: String(row.stopReason) } : {}) };
    case 'step/tool-call-result':
      return { kind: 'tool-call-result', run: String(row.run ?? ''), toolCallId: String(row.toolCallId ?? ''), result: (row.result ?? { ok: false }) as { ok: boolean; output?: unknown; error?: string }, ...(row.durationMs !== undefined ? { durationMs: Number(row.durationMs) } : {}), ...(row.subcall === true ? { subcall: true, ...(row.name !== undefined ? { name: String(row.name) } : {}), ...(row.arguments !== undefined ? { arguments: String(row.arguments) } : {}) } : {}), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'inject':
      return { kind: 'inject', run: String(row.run ?? ''), content: String(row.content ?? ''), ...(row.requestId !== undefined ? { requestId: String(row.requestId) } : {}), ...(row.injectionId !== undefined ? { injectionId: String(row.injectionId) } : {}), ...(row.injectSource !== undefined ? { injectSource: String(row.injectSource) } : {}), ...(row.label !== undefined ? { label: String(row.label) } : {}), ...(row.payload !== undefined ? { payload: row.payload } : {}), ...attachOf(row.attachments), ...(row.delivered !== undefined ? { delivered: row.delivered as boolean | 'final' } : {}), timestamp: msOf(row.timestamp ?? Date.now()), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'compaction':
      return { kind: 'compaction', run: String(row.run ?? ''), ...(row.boundarySeq !== undefined ? { boundarySeq: Number(row.boundarySeq) } : {}), endTs: msOf(row.timestamp), ...(row.summary !== undefined ? { summary: String(row.summary ?? '') } : {}), ...(row.stats !== undefined ? { stats: row.stats as { shadowedRows?: number; estimatedTokens?: number } } : {}), ...(row.model !== undefined ? { model: String(row.model) } : {}), ...(row.generation !== undefined ? { generation: Number(row.generation) } : {}), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'compaction/start':
      return { kind: 'compaction-start', run: String(row.run ?? ''), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'compaction/summary':
      return { kind: 'compaction-summary', run: String(row.run ?? ''), summary: String(row.summary ?? ''), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'compaction/end':
      return { kind: 'compaction-end', run: String(row.run ?? ''), ...(row.boundarySeq !== undefined ? { boundarySeq: Number(row.boundarySeq) } : {}), timestamp: msOf(row.timestamp), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    case 'run-end':
      return { kind: 'run-end', run: String(row.run ?? ''), finish: runFinishOf(row.finish), ...(row.usage !== undefined ? { usage: row.usage as RunUsage } : {}), ...(row.model !== undefined ? { model: String(row.model) } : {}), ...(row.provider !== undefined ? { provider: String(row.provider) } : {}), ...(row.errorMessage !== undefined ? { errorMessage: String(row.errorMessage) } : {}), ...(row.runMs !== undefined ? { runMs: Number(row.runMs) } : {}), ...(row.origin !== undefined ? { origin: String(row.origin) } : {}), ...(Array.isArray(row.inboundRequestIds) ? { inboundRequestIds: row.inboundRequestIds.filter((x): x is string => typeof x === 'string') } : {}), ...(row.envelopeId !== undefined ? { envelopeId: String(row.envelopeId) } : {}), ...(row.interruptReason !== null && typeof row.interruptReason === 'object' ? { interruptReason: row.interruptReason as RunInterruptReason } : {}), ...(runSubmissionOf(row.submission) !== undefined ? { submission: runSubmissionOf(row.submission) } : {}), ...(runDeliverableOf(row.deliverable) !== undefined ? { deliverable: runDeliverableOf(row.deliverable) } : {}), timestamp: msOf(row.timestamp ?? Date.now()), ...(row.seq !== undefined ? { seq: Number(row.seq) } : {}) };
    default:
      return null; // 未知 type 安全忽略（compaction/* 由 fold 单独消费；段行另路）
  }
}

/** v1 journal-step → 相位事件序列（含步末计量挂末行；行序即步内序——
 *  textBeforeTools 存量行按其标注还原相位序，v2 起该字段退役） */
function expandJournalStep(line: JournalStep): { phases: Array<PhaseEvent | InjectEvent>; meter: StepMeter } {
  const phases: Array<PhaseEvent | InjectEvent> = [];
  const base = { run: line.run, step: line.step, ...(line.stepId !== undefined ? { stepId: line.stepId } : {}) };
  const contentEv = line.content !== '' ? { kind: 'content' as const, ...base, text: line.content, timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) } : undefined;
  if (line.reasoning !== undefined && line.reasoning !== '') {
    phases.push({ kind: 'reasoning', ...base, text: line.reasoning, ...(line.reasoningMs !== undefined ? { reasoningMs: line.reasoningMs } : {}), timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) });
  }
  // cr-946 相位序：textBeforeTools = 正文先于工具调用；缺省工具先行
  if (line.textBeforeTools === true && contentEv !== undefined) phases.push(contentEv);
  for (const tc of line.toolCalls ?? []) {
    phases.push({ kind: 'tool-call', ...base, toolCallId: tc.id, name: tc.name, arguments: tc.arguments, timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) });
  }
  if (line.textBeforeTools !== true && contentEv !== undefined) phases.push(contentEv);
  // 早期形态（cr-596 前）：步行自带 toolResults 按位对应 → 结果补行事件
  for (let i = 0; i < (line.toolResults?.length ?? 0); i++) {
    const tr = line.toolResults![i]!;
    const tc = (line.toolCalls ?? []).at(i);
    if (tc === undefined) break;
    phases.push({ kind: 'tool-call-result', run: line.run, toolCallId: tc.id, result: { ok: tr.ok, ...(tr.output !== undefined ? { output: tr.output } : {}), ...(tr.error !== undefined ? { error: tr.error } : {}) }, timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) });
  }
  const meter: StepMeter = {
    ...(line.usage !== undefined ? { usage: line.usage } : {}),
    ...(line.elapsedMs !== undefined ? { elapsedMs: line.elapsedMs } : {}),
    ...(line.aborted === true ? { aborted: true } : {}),
    ...(line.textMs !== undefined ? { textMs: line.textMs } : {}),
    ...(line.stopReason !== undefined ? { stopReason: line.stopReason } : {}),
  };
  return { phases, meter };
}

/**
 * 单域归一化纯核（messages rows + journal 行 + subcalls 档案三源 →
 * DomainFacts；fs 读入由 ac-ledger readDomainFacts 壳完成）。
 * v2 单文件：journal/subcalls 缺席为常态；v1 会话三源并存（段行聚合
 * 优先、journal 兜底的互斥语义在 fold 的 steps 重建处收口）。
 */
export function domainFactsOf(
  domain: string,
  version: number,
  rows: LedgerRow[],
  journal: JournalLine[],
  subcallArchive: JournalToolResult[],
): DomainFacts {
  const out: DomainFacts = { domain, speech: [], contexts: [], runs: new Map(), subcallArchive, version, compactions: [] };
  // 旧三连归并暂存（run → 半成品代；end 到达成代）
  const pendingCompactions = new Map<string, CompactionFacts>();
  for (const r of rows as Array<LedgerRow & Record<string, unknown>>) {
    if (V2_TYPES.has(String(r.type ?? ''))) {
      const ev = v2RowToEvent(r as Record<string, unknown>);
      if (ev === null) continue;
      if (ev === 'segment') continue;
      placeEvent(out, ev, pendingCompactions);
      continue;
    }
    // v1 role 判别行
    if (r.role === 'context') {
      out.contexts.push({ kind: 'context', agentId: r.agent_id, domain, source: r.source ?? '', content: r.content, ...(r.label !== undefined ? { label: r.label } : {}), ...(r.payload !== undefined ? { payload: r.payload } : {}), ...(r.run !== undefined ? { run: r.run } : {}), ...(r.requestId !== undefined ? { requestId: r.requestId } : {}), ...(r.injectSource !== undefined ? { injectSource: r.injectSource } : {}), messageId: r.message_id, timestamp: msOf(r.timestamp), ...(r.seq !== undefined ? { seq: r.seq } : {}), ...(r.deliveredAt !== undefined ? { deliveredAt: r.deliveredAt } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), ...(r.attachments !== undefined ? { attachments: r.attachments } : {}), ...(r.delivery !== undefined ? { delivery: r.delivery } : {}), ...(r.origin !== undefined ? { origin: r.origin } : {}) });
      continue;
    }
    // v1 发言行（role 判别仅 agent/context 两值——context 已分流）
    if (r.source === 'segment') {
      // v1 物化段行：聚合轨迹直入该 run（与 journal 相位事件互斥——fold 优先聚合）
      if (r.run === undefined) continue;
      const f = runOf(out.runs, r.run);
      const steps = Array.isArray(r.steps) ? r.steps as ProjectedStep[] : [];
      f.aggregated = [...(f.aggregated ?? []), ...steps];
      continue;
    }
    if (r.source === 'inject') {
      if (r.run === undefined) continue;
      const ev: InjectEvent = { kind: 'inject', run: r.run, content: r.content, ...attachOf(r.attachments), ...(r.requestId !== undefined ? { requestId: r.requestId } : {}), injectionId: r.message_id, ...(r.injectSource !== undefined ? { injectSource: r.injectSource } : {}), ...(r.label !== undefined ? { label: r.label } : {}), ...(r.payload !== undefined ? { payload: r.payload } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), timestamp: msOf(r.timestamp), ...(r.seq !== undefined ? { seq: r.seq } : {}) };
      const f = runOf(out.runs, r.run);
      f.events.push(ev);
      continue;
    }
    if (String(r.message_id).startsWith('seg-')) continue; // cr-640 存量文本段行（无 source 标记）——过滤防双计；String 容忍异常缺 id 行（手写夹具/极端存量）
    out.speech.push({ kind: 'speech', role: 'agent', agentId: r.agent_id, domain, content: r.content, ...attachOf(r.attachments), messageId: r.message_id, ...(r.requestId !== undefined ? { requestId: r.requestId } : {}), ...(r.run !== undefined && r.run !== '' ? { run: r.run } : {}), ...(r.runMs !== undefined ? { runMs: r.runMs } : {}), timestamp: msOf(r.timestamp), ...(r.seq !== undefined ? { seq: r.seq } : {}), ...(r.deliveredAt !== undefined ? { deliveredAt: r.deliveredAt } : {}), ...(typeof r.source === 'string' && r.source.startsWith('run:') ? { sourceRun: r.source.slice(4) } : {}), ...(typeof r.source === 'string' && r.source !== '' && !r.source.startsWith('run:') ? { source: r.source } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), ...(r.payload !== undefined ? { payload: r.payload } : {}) });
  }
  // v1 journal 行（v2 会话恒空）
  for (const line of journal) {
    if (line.type === 'journal-step') {
      const { phases, meter } = expandJournalStep(line);
      const f = runOf(out.runs, line.run);
      f.events.push(...phases);
      f.meters.set(line.step, meter);
    } else if (line.type === 'journal-inject') {
      runOf(out.runs, line.run).events.push({ kind: 'inject', run: line.run, content: line.content, ...(line.requestId !== undefined ? { requestId: line.requestId } : {}), ...(line.injectionId !== undefined ? { injectionId: line.injectionId } : {}), ...(line.injectSource !== undefined ? { injectSource: line.injectSource } : {}), ...(line.label !== undefined ? { label: line.label } : {}), ...(line.payload !== undefined ? { payload: line.payload } : {}), timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) });
    } else if (line.type === 'journal-tool-result') {
      runOf(out.runs, line.run).events.push({ kind: 'tool-call-result', run: line.run, toolCallId: line.toolCallId, result: line.result, ...(line.durationMs !== undefined ? { durationMs: line.durationMs } : {}), ...(line.subcall === true ? { subcall: true, ...(line.name !== undefined ? { name: line.name } : {}), ...(line.arguments !== undefined ? { arguments: line.arguments } : {}) } : {}), timestamp: line.ts, ...(line.seq !== undefined ? { seq: line.seq } : {}) });
    } else {
      // 判别剩余 = journal-settled（收束 → run-end，ok → completed）
      runOf(out.runs, line.run).end = { kind: 'run-end', run: line.run, finish: line.finish === 'ok' ? 'completed' : line.finish, ...(line.usage !== undefined ? { usage: line.usage } : {}), ...(line.model !== undefined ? { model: line.model } : {}), timestamp: (line as { ts?: number }).ts ?? 0, ...(line.seq !== undefined ? { seq: line.seq } : {}) };
    }
  }
  return out;
}

/**
 * 压缩代边界判定（cr-1245 B1 单源）：declared > 0 取声明值；≤0/缺席
 * （存量老 writer 显式写 0 的现场形态）= 无有效边界 → 回落事件自身
 * seq（边界 = 事件落账位置，其后行必属新一代）。此前 ac-session-index
 * boundaryOf 与本处 placeEvent 两份实现靠注释同步——现单源于此，
 * 摄取面（session-index）与折叠面（placeEvent）一律 import 本函数。
 */
export function compactionBoundaryOf(declared: number | undefined, eventSeq: number | undefined): number {
  return (declared ?? 0) > 0 ? declared! : (eventSeq ?? 0);
}

function placeEvent(facts: DomainFacts, ev: SessionEvent, pending: Map<string, CompactionFacts>): void {
  switch (ev.kind) {
    case 'speech': facts.speech.push({ ...ev, domain: facts.domain }); return;
    case 'context': facts.contexts.push({ ...ev, domain: facts.domain }); return;
    case 'reasoning': case 'content': case 'tool-call': case 'tool-call-result': case 'inject': {
      const f = runOf(facts.runs, ev.run);
      f.events.push(ev);
      // 计量行判据（cr-1489）：reasoning / content / tool-call 三词同等——
      // 写侧把步末计量挂在步内末行，末行是哪一词由相位序决定，读侧不能只认两种。
      if ((ev.kind === 'reasoning' || ev.kind === 'content' || ev.kind === 'tool-call') && (ev.usage !== undefined || ev.elapsedMs !== undefined || ev.aborted !== undefined || ev.textMs !== undefined || ev.stopReason !== undefined)) {
        const prev = f.meters.get(ev.step) ?? {};
        f.meters.set(ev.step, { ...prev, ...(ev.usage !== undefined ? { usage: ev.usage } : {}), ...(ev.elapsedMs !== undefined ? { elapsedMs: ev.elapsedMs } : {}), ...(ev.aborted !== undefined ? { aborted: ev.aborted } : {}), ...(ev.textMs !== undefined ? { textMs: ev.textMs } : {}), ...(ev.stopReason !== undefined ? { stopReason: ev.stopReason } : {}) });
      }
      return;
    }
    case 'run-end': runOf(facts.runs, ev.run).end = ev; return;
    // 压缩代累积（cr-1160 P1/P2）：单事件直入一代；旧三连按 run 归并成
    // 一代（start 开档 → summary 填文 → end 回填边界；end 到达才入列——
    // 崩溃残留的孤 summary 不建代，回放不受未完成压缩影响）。generation
    // = 入列序 + 1；facts.compaction 恒指最新代（兼容面）。
    case 'compaction': {
      const gen: CompactionFacts = {
        run: ev.run,
        summary: ev.summary ?? '',
        boundarySeq: compactionBoundaryOf(ev.boundarySeq, ev.seq),
        endTs: ev.endTs,
        generation: ev.generation ?? facts.compactions.length + 1,
        ...(ev.summary === undefined ? { summaryOmitted: true } : {}),
        ...(ev.stats !== undefined ? { stats: ev.stats } : {}),
        ...(ev.model !== undefined ? { model: ev.model } : {}),
      };
      appendGeneration(facts, gen);
      return;
    }
    case 'compaction-summary': {
      pending.set(ev.run, { run: ev.run, summary: ev.summary, boundarySeq: 0, endTs: 0 });
      return;
    }
    case 'compaction-end': {
      const pend = pending.get(ev.run);
      if (pend === undefined) return; // 孤 end（崩溃残留）——不建代
      // 边界语义（cr-1160 重写期回归修复）：boundarySeq **≤ 0 视为无有效边界**
      // ——存量老 writer 曾显式写 boundarySeq:0（admin~admin 现场 4 代全 0），
      // 此时回落该 end 行**自身 seq**（边界 = 事件落账位置，其后行必属新一代）。
      // 曾只写 `?? 0`：缺字段路径都救不了，boundary=0 让 rowShadowedBy 恒判
      // 不 shadow（seq≥1），壳侧阈值估算把已压缩内容全当活跃 → 老会话每 run
      // 收束反复触发整理压缩（花钱且账面不降）。
      pend.boundarySeq = compactionBoundaryOf(ev.boundarySeq, ev.seq);
      pend.endTs = ev.timestamp; // cr-1156：收束时刻（时刻维度兜底的判据）
      appendGeneration(facts, pend);
      pending.delete(ev.run);
      return;
    }
    case 'compaction-start': return;
    default: return; // 其余未知词汇安全忽略
  }
}

/** 代入列（generation 重编为入列序 + 1——盘面乱序/跳号时归一；最新代
 *  同步 facts.compaction） */
function appendGeneration(facts: DomainFacts, gen: CompactionFacts): void {
  gen.generation = facts.compactions.length + 1;
  facts.compactions.push(gen);
  facts.compaction = gen;
}


