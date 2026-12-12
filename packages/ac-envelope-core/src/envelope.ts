// ============================================================
// envelope.ts —— 信封 schema 与字段语义（协议规格 A1 / A3 / A4）
//
// 一切投递的统一载体（A6）：uuid = 会话身份（一次会话一个，永不重发），
// requestId = 投递幂等键（每封一个，重发不变）。EndpointId 开放词汇：
// user / agent id / host / group 地址 / child id。
//
// 信封分形（cr-1520）：投递分两类，类型层分开——
//   · Envelope（话语）：某端点对某端点说的。sender 永远是端点（硬闸），
//     可回信。
//   · EventEnvelope（事件）：因果机器在某会话里点火——timer / job / goal /
//     archive / inbound / plugin …。没有 sender（它不是谁说的）、没有 replyTo
//     （没有发送方自然没有回信目标）。
// 投递方式（cr-1542）：两类信封各带一个 `delivery`（steer / queue / silent）——
// 发信方声明「这封信以什么形态进入会话」，收方状态机决策；防自激预算 budget
// 已退役（真实靴带 = replyTargetOf 自回环判定 + completion 标记 + 引导文案）。
// 此前机制信往 sender 塞词（host / event / 凑对端 / 凑 target）是伪造族根因
//（cr-1177 / 1244 / 1441 / 1517 / 1518 事故谱）——类型分离后无槽可塞。
// ============================================================

import { isAgentIdentity } from 'ac-conv-keys';

/** 信封 kind（A1）：message = 普通发言/任务信/终稿回复；grant/revoke = 授权
 * 状态变更信（域外唯一动作类）。receipt 词随 cr-1520 批 E 退役——观察回执
 * 不再是信封（它既不给用户看也不给模型看，只在会话账本留一条来自 host 的
 * 空发言）：结构化回执归服务帧 response（plugin.request / grant.apply 的
 * receipt 字段）与 RSI evolve 的返回值。 */
export type EnvelopeKind = 'message' | 'grant' | 'revoke';

/** 投递方式（cr-1542）：这封信以什么形态进入会话——发信方声明意图，收方
 *  状态机决策（ac-shell-conversation state.plan）。三值按打扰程度同族：
 *   · steer   唤起；活跃 run 的下一个步边界注入（无活跃 run 则开新轮）；不可撤销
 *   · queue   唤起；本轮收束后的新 run（turnQueue 条目，QueueDock 可拔出 / 删）
 *   · silent  不唤起；只落账，下次任意 run 复读（historyFor）
 * 收方降级（cr-1728）：群节奏失控档的群成员帖由收方会话机降为 silent——发信方
 * 仍声明 queue，唤不唤起归收方（时机与形态是收方状态机的决策面）。
 * 缺省 queue。 */
export type Delivery = 'steer' | 'queue' | 'silent';
export const DELIVERIES: ReadonlySet<string> = new Set(['steer', 'queue', 'silent']);

/** 端点 id（开放词汇——不做结构断言，寻址归邮局/直投层） */
export type EndpointId = string;

export interface Envelope {
  /** 会话身份键：首条消息发送方生成（UUIDv7），随首消息投递，之后不变 */
  uuid: string;
  /** 投递幂等键：每封独立生成（UUIDv4 即可）；同键重发 = 接收方去重 */
  requestId: string;
  /** 发送方端点：user | <agentId> | @<group>——词法受 validateEnvelope 硬闸
   *  （cr-1520 §2.3：host / event / 含 ~ / 空 一律拒；机制信走 EventEnvelope） */
  sender: EndpointId;
  /** 接收方端点（扇出时为多播地址，邮局展开） */
  to: EndpointId;
  kind: EnvelopeKind;
  /** 邮局中继跳数（直投 = 0；每经一次发件箱滞留中继 +1）——诊断用，
   * 不参与裁决 */
  hop?: number;
  /** 按 kind 分型：message = 行协议消息体；grant/revoke = 授权变更单。
   *
   * kind=message 的 payload 词汇（注记面——各键的读写归消费方，本包只记词；
   * cr-1364 B0 铺底）：
   *   text            会话发言正文（行协议消息体）
   *   delivery        投递方式 Delivery（cr-1542）：steer 插话 / queue 排队 /
   *                   silent 便签；缺省 queue。取代 cr-575 的 lane / placement 两轴
   *   replyConversation 发起会话键——任务信封携带、终稿回执原样往返（cr-711）
   *   completion=true 完成回执标记：不作会话发言，只投回发起会话（cr-712）
   *   notice=true     通知信：不触发回信（不入回信直投面）
   *   broadcast=true  群广播扇出标记：收方终稿不回投发送方（cr-712 方案 A）
   *   interactionOpened 交互开启通知 { record }：ask 提问发起时通知应答方（子域面 =
   *                   父壳、peer 面 = 委托对端），与 interactionReply 成对；
   *                   cr-1366 起为现行词（原 childAsk / peerAsk 两套并一）；
   *                   不用 interaction-opened——旁带流帧 kind 已占用，三层同名必混
   *   interactionReply 代答 { id, answer }：回投给开启方（转 durableInteraction.reply，
   *                   不作会话行，cr-736）；子域面与 peer 面同一词（cr-1366）
   *   meta            透明通道：run 请求 meta 的信封侧载体（cr-1050）；
   *                   meta.origin = run 成因声明（cr-1238 B5——task/viewer 等
   *                   话语成因；机制成因归 EventEnvelope.origin，cr-1520）
   *   attachments     入站附件（cr-1278 白名单窄化）
   *   （mechanism / mechTask 两个机制标记已随 cr-1520 批 D 退役——机制语义归
   *   EventEnvelope 类型本体，不再靠 payload 标记）
   */
  payload: unknown;
  /** 终稿回信目标覆盖（cr-638）：sender ≠ 回信目标时显式指定。late-reply
   * 重放以 owner（本 agent）作 sender 保 replayView 投影语义，但终稿必须回给
   * user——缺此字段时 postReply 投回自身端点，形成自激回环（每次收束再拉
   * 一轮 run，预算耗尽前反复自答）。缺席 = 回给 sender。词法同受硬闸。 */
  replyTo?: EndpointId;
  /** 会话级模型覆盖（'name@model' 或裸模型名）——deliver 合并点的产物
   * （显式入参 > conv-settings 存储，cr-565）。随信投递而非壳内查表：
   * 排队/inbox 重放的信仍按其投递时刻的覆盖跑，语义确定。 */
  model?: string;
  /** 单次投递执行档位（cr-1082 两态化）：'full-access' = 唯一授权值
   *（合法写方已全部退役——遗留值由 deliver 边界剥除；沙箱 = 缺席）。
   * 字段保留为 wire 容忍（存量信封/对端旧版），'sandbox-access' 仅
   * 校验容忍。 */
  access?: 'sandbox-access' | 'full-access';
  /**
   * 发送时刻（cr-1485 投递统一契约）：发送方 dispatch 前打戳（epoch ms）。
   * 双写账本（发送方域出站行 + 接收方域入站行）的行 timestamp 一律继承
   * 本值——同一事件的两个记录同一时刻，跨域读面按 ts 归并不漂移。
   * 缺席 = 旧版发送方（存量兼容）——落账方回落各自落行时刻。
   */
  sentAt?: number;
}

/**
 * 事件信封（cr-1520 §2.1）：因果机器在某会话里点火。没有 sender——它不是谁
 * 说的；没有 replyTo——没有发送方自然没有回信目标。
 *
 * 判别（协议位）：`origin` 在场且 `sender` 缺席——isEventEnvelope 单源。
 * 消费面（ac-shell-conversation.receiveEnvelope）按类型分流：context 行落账、
 * source='event'、origin 直通 LoopRunRequest、replyTargetOf 恒 null。
 */
export interface EventEnvelope {
  /** 落在哪个会话（会话键——与 Envelope.uuid 同一词法） */
  uuid: string;
  /** 投递幂等键（与话语信封同一语义） */
  requestId: string;
  /** 会话端点（Agent）——事件的目标恒是可达 Agent */
  to: EndpointId;
  /** 哪台机器点的火——词表 = ac-agent-loop RunOrigin（timer / job / goal /
   *  archive / inbound / plugin / mechanism / dream …）。纯库不 import 上游
   *  类型：此处 string，消费面直通 LoopRunRequest.origin 时由 typecheck 对齐。 */
  origin: string;
  /** 机制任务词（如 'archive-all'）——吸收原 payload.mechTask：壳 boot 的
   *  分发面读它（archive-all 在 receiveEnvelope 之前触发） */
  task?: string;
  /** 注入正文（原 payload.text） */
  text: string;
  /** 投递方式（cr-1542）：事件 payload 是透明通道，时机是协议位——住本体字段。
   *  缺省 queue（事件 = 独立轮是常态，steer 由发信点显式声明） */
  delivery?: Delivery;
  /** 透明通道：meta（含 origin 历史键 / tools 固化 / system 快照）/ attachments /
   *  ——话语信封 payload 的非发言侧键在此原样承载 */
  payload?: Record<string, unknown>;
  /** 邮局中继跳数（同话语信封 hop——诊断用，不参与裁决） */
  hop?: number;
  /** 发送时刻（同话语信封 sentAt——cr-1485 投递统一契约） */
  sentAt?: number;
}

/** 任一信封类型（邮局 / 收件箱 / 壳收信面等「两类都可能到达」的通道位用词） */
export type AnyEnvelope = Envelope | EventEnvelope;

/** 事件信封判别（协议位单源）：origin 在场为 string 且 sender 缺席 */
export function isEventEnvelope(env: unknown): env is EventEnvelope {
  if (typeof env !== 'object' || env === null) return false;
  const e = env as { origin?: unknown; sender?: unknown };
  return typeof e.origin === 'string' && e.sender === undefined;
}

/** 事件信封工厂（requestId 由发送方签发；payload/sentAt 可选） */
export function makeEventEnvelope(init: {
  uuid: string;
  requestId: string;
  to: EndpointId;
  origin: string;
  task?: string;
  text: string;
  delivery?: Delivery;
  payload?: Record<string, unknown>;
  hop?: number;
  sentAt?: number;
}): EventEnvelope {
  return {
    uuid: init.uuid,
    requestId: init.requestId,
    to: init.to,
    origin: init.origin,
    ...(init.task !== undefined ? { task: init.task } : {}),
    text: init.text,
    ...(init.delivery !== undefined ? { delivery: init.delivery } : {}),
    ...(init.payload !== undefined ? { payload: init.payload } : {}),
    ...(init.hop !== undefined ? { hop: init.hop } : {}),
    ...(init.sentAt !== undefined ? { sentAt: init.sentAt } : {}),
  };
}

export type EnvelopeField = 'uuid' | 'requestId' | 'sender' | 'to' | 'kind' | 'hop' | 'model' | 'access' | 'replyTo';

export interface EnvelopeValidationIssue {
  field: EnvelopeField;
  message: string;
}

const KINDS: ReadonlySet<string> = new Set(['message', 'grant', 'revoke']);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * 端点词法闸（cr-1520 §2.3）：sender / replyTo 必须是真实端点——
 *   合法 := 'user' | startsWith('@') | isAgentIdentity(id)（无 ~ 非空）
 *   非法 := 'host'（宿主服务帧域）/ 含 '~'（对键桶词形非身份词）/ 空
 *  'event' 不是保留字而是 agent 身份词形——但它作为 sender 是 cr-1518 的伪造
 *  形态：此处以显式拒斥封死（事件走 EventEnvelope，不走 sender 位）。
 * 词法单源取 ac-conv-keys（isAgentIdentity / RESERVED_ENDPOINT_IDS），不复制谓词。
 */
export function isValidEndpointId(id: unknown): id is EndpointId {
  if (!isNonEmptyString(id)) return false;
  if (id === 'host' || id === 'event') return false;
  if (id.startsWith('@')) return true;
  return isAgentIdentity(id);
}

/** 结构校验（纯函数，fail-closed：只收集不修复） */
export function validateEnvelope(env: Envelope): EnvelopeValidationIssue[] {
  const issues: EnvelopeValidationIssue[] = [];
  if (!isNonEmptyString(env.uuid)) issues.push({ field: 'uuid', message: '会话身份键缺失' });
  if (!isNonEmptyString(env.requestId)) issues.push({ field: 'requestId', message: '投递幂等键缺失' });
  if (!isNonEmptyString(env.sender)) {
    issues.push({ field: 'sender', message: '发送方端点缺失' });
  } else if (!isValidEndpointId(env.sender)) {
    issues.push({ field: 'sender', message: `发送方非端点词法（${env.sender}）——机制信走 EventEnvelope，host 走服务帧` });
  }
  if (!isNonEmptyString(env.to)) issues.push({ field: 'to', message: '接收方端点缺失' });
  if (env.replyTo !== undefined && !isValidEndpointId(env.replyTo)) {
    issues.push({ field: 'replyTo', message: `回信目标非端点词法（${String(env.replyTo)}）` });
  }
  if (!KINDS.has(env.kind)) issues.push({ field: 'kind', message: `未知 kind: ${String(env.kind)}` });
  if (env.hop !== undefined && (!Number.isInteger(env.hop) || env.hop < 0)) {
    issues.push({ field: 'hop', message: '跳数须为非负整数' });
  }
  if (env.model !== undefined && !isNonEmptyString(env.model)) {
    issues.push({ field: 'model', message: '模型覆盖须为非空字符串' });
  }
  if (env.access !== undefined && !(['sandbox-access', 'full-access'] as const).includes(env.access)) {
    issues.push({ field: 'access', message: '未知执行档位: ' + String(env.access) });
  }
  return issues;
}

export type EventEnvelopeField = 'uuid' | 'requestId' | 'to' | 'origin' | 'task' | 'text' | 'sender' | 'delivery';

export interface EventEnvelopeValidationIssue {
  field: EventEnvelopeField;
  message: string;
}

/** 事件信封结构校验（纯函数 fail-closed）：sender 必须缺席（有 sender 的事件
 *  形 = 伪造——话语就按话语走）；to 须是端点词法；origin 非空（词表归消费面）；
 *  text 须为字符串（可空——archive-all 等任务词驱动的事件正文可为空） */
export function validateEventEnvelope(env: EventEnvelope): EventEnvelopeValidationIssue[] {
  const issues: EventEnvelopeValidationIssue[] = [];
  if (!isNonEmptyString(env.uuid)) issues.push({ field: 'uuid', message: '会话键缺失' });
  if (!isNonEmptyString(env.requestId)) issues.push({ field: 'requestId', message: '投递幂等键缺失' });
  if (!isNonEmptyString(env.to)) issues.push({ field: 'to', message: '接收方端点缺失' });
  else if (!isValidEndpointId(env.to)) issues.push({ field: 'to', message: `接收方非端点词法（${env.to}）` });
  if (!isNonEmptyString(env.origin)) issues.push({ field: 'origin', message: '成因缺失' });
  if ((env as { sender?: unknown }).sender !== undefined) {
    issues.push({ field: 'sender', message: '事件信封不得携带 sender——有发送方的投递走话语 Envelope' });
  }
  if (env.task !== undefined && !isNonEmptyString(env.task)) issues.push({ field: 'task', message: '任务词须为非空字符串' });
  if (typeof env.text !== 'string') issues.push({ field: 'text', message: '注入正文须为字符串' });
  if (env.delivery !== undefined && !DELIVERIES.has(env.delivery)) {
    issues.push({ field: 'delivery', message: `未知投递方式: ${String(env.delivery)}` });
  }
  return issues;
}

/** 工厂（除 uuid/requestId 由发送方签发外全部缺省化） */
export function makeEnvelope(init: {
  uuid: string;
  requestId: string;
  sender: EndpointId;
  to: EndpointId;
  kind?: EnvelopeKind;
  hop?: number;
  payload?: unknown;
  replyTo?: EndpointId;
  model?: string;
  access?: 'sandbox-access' | 'full-access';
  sentAt?: number;
}): Envelope {
  return {
    uuid: init.uuid,
    requestId: init.requestId,
    sender: init.sender,
    to: init.to,
    kind: init.kind ?? 'message',
    hop: init.hop,
    payload: init.payload ?? null,
    ...(init.replyTo !== undefined ? { replyTo: init.replyTo } : {}),
    ...(init.model !== undefined ? { model: init.model } : {}),
    ...(init.access !== undefined ? { access: init.access } : {}),
    ...(init.sentAt !== undefined ? { sentAt: init.sentAt } : {}),
  };
}