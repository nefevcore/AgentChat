// ============================================================
// service.ts —— 会话行装配面（M8.2：全量 loop 接线）
//
// 纯状态机（state.ts）+ 服务面（本模块）合体 = 壳 conversation 行：
//   信封入站 → inboxDecision（A4 + delivery）→ ledger 落账（A2 落账即
//   确认）→ ConversationMachine 决策 → ctx.agentLoop.run 真身
//   （主线 ac-agent-loop——请求装配吸收主线 router 的 send 半边：
//   agents-core 直读配置 + 行集投影工具面 + system 装配链经
//   loop/before-run waterfall 由 persona/system-prompt 行注入）→
//   settle 终稿 + journal → 跨壳回复经邮局投递（send_agent 语义半边）。
// 原主线 ac-conversation（cr-1680 退役删除——从未装进壳）的 deliver 语义面
// （串行化门/steer/next-run/防自激）由 ConversationMachine + 本服务链跑循环
// 承担，信封面（A6 统一载体）是新架构的输入边界。
// ============================================================
import * as crypto from 'node:crypto';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { ConversationMachine, type ConversationQueuedItem, type DeliverPlan, type QueuedTurn } from './state.ts';
import type {} from './events.ts';
import { readAgentConfig, readPluginConfigsAt, writePluginConfigAt, type AgentConfig } from 'ac-agents-core';
import { pairKey } from 'ac-core-utils';
import { disclosureFor, projectToolSpec } from 'ac-tool-disclosure';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B3）
import type { AnyEnvelope, Delivery, Envelope, EventEnvelope } from 'ac-envelope-core';
import { DELIVERIES, deliver, isEventEnvelope, makeEventEnvelope, type RendezvousPaths } from 'ac-envelope-core';
import { normalizeAttachments, readLedger, readJournal, ledgerKindOf, type InboxSnapshot, type LedgerAttachment, type LedgerKind } from 'ac-ledger';
import { poolFallbackRef, splitModelRef } from 'ac-llm'; // 模型缺省回落单源（cr-313 语义——cr-561 复用）+ name@model 引用拆分
import { effectiveToolMode, discoverTools, narrowToolsByMode, splitDeferredFace, humanReachable, sessionOriginOf, type SessionOrigin, type ToolMode } from 'ac-agents'; // 工具调用模式收窄单源（估算与真实 run 同口径）+ 两步投影（cr-1049）+ 档位判定单源（cr-888 指纹键面 / cr-947 access 词面）+ 人可达谓词（cr-1889 peer 提问路由轴）+ 会话身份归一
import { answerNotice } from 'ac-ask-questions'; // 应答通知正文单源（cr-636 恢复面重放口径与主线 late-reply 同源）
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { diffFingerprints, driftedKeysOf, readPrefixSnapshot, writePrefixSnapshot, workspaceNotice, type PrefixSnapshot } from './prefix-snapshot.ts'; // cr-888 singles 前缀物化；cr-1865 #5 工作区句单源
import { registerConversationSections, groupWakeMuted } from './group-rhythm.ts'; // cr-1676 壳侧 CONVERSATION 段 + 群节奏引导；cr-1728 失控档唤醒熔断
import { registerWorkdirSection } from './workdir-section.ts'; // cr-1865 ENV_WORKDIR 段（cr-955 随 ac-workspace 误删后复活）
import { SPEECH_ORIGINS, deliverableOf, type DeliverableSpec, type EventOrigin, type FrozenPromptSection, type LoopFinish, type LoopRunPhaseFact, type LoopRunRequest, type RunDeliverable, type RunOrigin } from 'ac-agent-loop';
import { RUN_FINISH_LABEL, runDeliveryStateOf, type RunDeliverableFacts, type RunDeliveryState, type RunFinish } from 'ac-ledger-core'; // 投递态判读单点（cr-1939：任务回执与账本读面同一份词表）；收束词人读标注单点（cr-2011：回执头与结束通知同表）

/** System Prompt 装配预览回执（cr-1802）：systemPrompt = 拦截链后终值；sections =
 * 组装面段明细（name / order / owner / text）。终值被 before-run 拦截器整体改写时
 * sections 为空——消费方按「单块终值」呈现。 */
export interface SystemPromptView {
  systemPrompt: string;
  sections: Array<{ name: string; order: number; owner: string | null; text: string }>;
}

/** approval 合法值（cr-1393——与 ac-conv-settings 契约 approval 键同词表） */
const APPROVAL_VALUES: ReadonlySet<string> = new Set(['allow-sandbox', 'allow-full', 'ask', 'deny', 'allow']);

/** 会话级配置快照（cr-1380 A1）：sessions/<uuid>/session.json 单元形态。
 *  origin / replyConversation 由首信封固化（cr-1367 B3.2 + cr-1377 白名单）；
 *  system / tools / model / name 由 spawn 方显式写（R-5 物化即快照）。
 *  cr-1846：spawn 方也可显式写 replyConversation（同壳任务发起时就知道发起
 *  会话——工具调用所在会话；sync / waitMs 形态不投回执也写：子 Agent 清单
 *  「按发起会话过滤」认它，与回执投递解耦）。 */
export interface SessionSnapshot {
  origin?: string;
  replyConversation?: string;
  system?: string;
  /** 行 id 清单（行集词形——与 AgentConfig.rows 同形；filterSpawnTools.granted 直落） */
  tools?: string[];
  /** 'name@model' 或裸模型名（splitModelRef 拆分） */
  model?: string;
  name?: string;
  /** 工作区锚点（对应子 config 的 settings.security.workdir，cr-758 挂载即基准） */
  workdir?: string;
  /** 层级覆盖（对应子 config 的 levels，如 browser） */
  levels?: Record<string, string | boolean>;
  /** 审批裁决（cr-1393：发起会话 approval 固化——子任务按发起会话意愿裁决） */
  approval?: 'allow-sandbox' | 'allow-full' | 'ask' | 'deny' | 'allow';
  /** 工具调用模式固化（cr-1437）：前台判定会话须 base 档——扩展档
   *  （tc-programmatic）下 narrowToolsByMode 只留入口工具（run_code），
   *  快照 rows 里的直调工具（dispatch 等）会被吃掉。判定者若是程序化
   *  模式的 Agent（如 admin），不固化此项则判定会话拿不到 dispatch。 */
  toolMode?: 'tc-base' | 'tc-programmatic' | 'tc-none';
  /** 会话级投递契约（cr-1931 / cr-1932 取代 cr-1918 的 submit flag）：派活方声明本会话
   *  产出有机器消费者（reception dispatch new 的 worker 会话——会话来由 inbound 本身
   *  不足以派生，须显式声明）。driveRun 读它派生 run.deliverable（任务 / 子 Agent 会话
   *  按会话身份派生，无需此键）——载体 discover / 守卫 / loop 收束同读，不再并入 rows。 */
  deliverable?: DeliverableSpec;
}

/**
 * 任务回执的投递态标注（cr-1931 / cr-1939）：态的判读归 runDeliveryStateOf（ac-ledger-core 单点——
 * 账本读面 / 机制消费方 / 本回执同一份词表），本函数只是态 → 文案的呈现。
 * cr-2011 文案：只说事实与可行的下一步——载体缺席此前写成「submit 载体未装配…续问或重派」，每份回执都像
 * 系统故障；续问对无提交面的子也不可行。cr-2012 起点名清单自动补授予载体，缺席只剩三种刻意 / Agent 级成因。
 */
function deliveryNoteOf(state: RunDeliveryState): string {
  switch (state) {
    case 'carrier-absent': return '[子任务无提交面：该子没有 submit（tools 为空的纯推理子、显式 exclude，或 Agent 未装 submit 行）——以下为普通终稿，不是显式提交] ';
    case 'unsubmitted': return '[子任务未显式提交：收束时未调 submit，以下内容未经它确认、按草稿对待——要确认就 send_subagent 续问并要求完成后 submit] ';
    case 'blocked': return '[子任务受阻提交：子声明任务未完成，正文是卡点与下一步建议] ';
    default: return ''; // none（无契约——普通会话）/ submitted（已确认，正文自明）
  }
}

export interface ConversationRowOptions {
  dataRoot: string;
  agentId: string;
  /** 跨壳投递面（邮局 ipc——send_agent 半边）；缺省 = 无邮局（CLI 直连形态） */
  postOfficeAddress?: string;
  /**
   * 行 id → 工具名清单（cr-590 装配期投影 → cr-1114 批1 活查询化）：
   * AgentConfig.rows 词形是行 id，LLM 工具面要的是工具名。boot 期一次性
   * 回填投影退役——懒注册行（host-face-client 静态承诺面 / MCP 懒发现）
   * 追不上静态快照（cr-1114 根因 1）。现由注册面现算：回调 = listWithOwner
   * 按 fiber 归属分组（owner = 注册行 fiber 名 = 行名）。缺席 = 不展开
   * （词形已是工具名的存量直用）。
   */
  rowToolFace?: () => Record<string, string[]>;
  /** 全部 shell 行 id（cr-1007：工具面滤除无工具行 id 的单源——白名单
   * 重建含无工具基础行，face 投影时滤除；行集目录引用兼作差量组合读面） */
  allRowIds?: string[];
  catalogFile?: string;
}

/**
 * answered 记录 → answerNotice 正文（cr-636 恢复面比对键）：list 拿到的
 * 是完整 DurableInteraction 投影（payload/answer 在场），直接走主线
 * 同款格式化——单源，不另造正文。
 */
function answerNoticeOf(record: { id: string; payload?: unknown; answer?: unknown }): string {
  return answerNotice(record as Parameters<typeof answerNotice>[0]);
}

/** 交互开启通知正文（cr-1366 U.3 统一词汇——原 peerAskNotice）：机器应答者
 * 视角的一段自然语言（含问题载荷与 interaction id）。模型读到即可作答；
 * 本题所在会话的下一次终稿即被壳自动回投为代答答案（无需特殊标记）。 */
function openedNoticeText(peer: string, asker: string, record: { id: string; payload?: unknown }): string {
  const qs = Array.isArray((record.payload as { questions?: unknown } | null)?.questions)
    ? (record.payload as { questions: Array<{ question?: string; options?: string[]; multi?: boolean }> }).questions
    : [];
  const lines = qs.map((q) => '- ' + (q.question ?? '') + (q.multi ? '（多选）' : '') + ': ' + (q.options ?? []).map((o, j) => String.fromCharCode(65 + j) + '. ' + o).join('　'));
  return '[系统通知] ' + asker + ' 在无人值守会话 ' + asker + '~' + peer + ' 里发起提问并挂起等待（interaction ' + record.id + '）：\n'
    + (lines.length > 0 ? lines.join('\n') : '（问题载荷缺席——正文不完整）') + '\n'
    + '该会话无用户在场，由你代答。**直接回答即可**——你在本会话的下一次终稿会被自动回投为答案（无需 send_agent、无需任何标记）；若认为不该等待，回复「自行决断」；不回则它将在超时后自动收束。';
}

/**
 * deliver 选项（cr-1367 B3 收拢为具名类型——消费方 = messaging-tools send_agent /
 * ac-shell-subagent 注入件）：
 *   · delivery：投递方式（cr-1542）——steer 忙即注入活跃 run步边界 / queue
 *     排队到下一轮 / silent 只落账。决策归会话状态机（machine.plan），调用方
 *     不再手工判忙 + agentLoop.steer（B3.1 消解注入件双缓存的前提）。
 */
/** 事件投递的展示数据面（cr-1737）：事件行落 context 行时随行落盘的卡片 kind
 *  （injectSource——UI 注入卡注册键，如 ask 作答的 durable-interaction）+ 文案
 *  （label）+ 结构化载荷（payload）。缺席 = 裸机制行（前端渲染为事件分隔符、
 *  正文直出）。 */
export interface EventDisplayMeta {
  injectSource: string;
  label?: string;
  payload?: Record<string, unknown>;
}

export interface DeliverOptions {
  sender?: string;
  conversationId?: string;
  requestId?: string;
  timeoutMs?: number;
  replyTo?: string;
  notice?: boolean;
  replyConversation?: string;
  meta?: Record<string, unknown>;
  /** 事件投递的展示数据面（cr-1737——话语投递无位，不读；经信封 payload.display
   *  透明通道承载，入站 inboundRowOf 读回随行落盘） */
  display?: EventDisplayMeta;
  /** 插队头（cr-1858）：事件投递撞 busy 排队时入队头而非队尾——轮间让位的
   *  机制信（归档整理轮）须先于已排队的下一轮起跑。门空闲时无位（直达 run）。 */
  priority?: boolean;
  /** 投递方式（cr-1542）：缺省 queue（话语进 payload.delivery，事件进本体字段） */
  delivery?: Delivery;
  /** 事件成因（cr-1520 B5；cr-1889 类型闸）：在场 = **事件投递**——deliver 合成
   *  EventEnvelope（无 sender / replyTo / mechanism），发信点只声明「哪台机器点的
   *  火」。此时 sender / replyTo / notice / replyConversation 对事件无位，一律不读；
   *  delivery 进本体字段，meta 随 payload 透明通道承载。
   *  词面收窄为事件词 EventOrigin（RunOrigin 去话语词）：端点发言不走本位——走
   *  sender + meta.origin（话语词 direct 误投此处 = 用户发言落成 context 行、判无人）。
   *  直接按壳类型调用的点编译即红；各消费方自声明的窄接口 origin?: string 由
   *  deliver() 入口的运行时闸兜底。 */
  origin?: EventOrigin;
}

/**
 * deliver 方言叶的结果形状（主线 ConversationOutcome 近似——终稿从账本回放取）。
 * `ledgered`（cr-1636）= 不唤起的落账（silent 便签 / 控制面 / 完成回执 /
 * 代答）：与 `queued`（唤起已排队、对端空闲即跑）分开——此前并入 queued，
 * 消费方把「不会有人回复」报成「对方正忙，消息已入队」。`sent` = 跨壳投递
 * 已发（对端壳自行消费，本壳不知其 run 结果）。
 */
export type DeliverOutcome =
  | { kind: 'run'; result: { steps: unknown[]; text: string; finish: string; usage: { prompt: number; completion: number; promptAccumulated: number; steps: number } } }
  | { kind: 'steered'; handle: string }
  | { kind: 'queued'; handle: string }
  | { kind: 'ledgered'; handle: string }
  | { kind: 'timeout'; handle: string }
  | { kind: 'deduped'; handle: string }
  | { kind: 'sent'; handle: string };

/** 信封的 run 装配覆盖面（话语信封子集；事件信封无此两位——传 {}，cr-1520） */
type RunOverrides = { model?: string; access?: 'sandbox-access' | 'full-access' };

/** 续跑态（cr-667，A1）：恢复面传入 driveRun 的中断 run 重建前缀 */
interface RunResume {
  messages: import('ac-llm').LlmMessage[];
  committedSteps: number;
  /** 步序基数（cr-1804）：续跑段步序自此起——同 runId 内不与中断段撞 stepId */
  stepBase: number;
}

/**
 * 终稿回信目标（cr-638）：replyTo（显式指定）优先 → sender（信源即回信
 * 目标，大多数信封同源）。目标 = 本壳 agent 时返回 null——自己回自己会
 * 再拉起一轮 run（壳内单 agent + 收束点回投 = 自激回环：每轮自答一次，
 * 用户侧却收不到终稿）。
 * 事件信封（cr-1520）恒 null：没有发送方，自然没有回信目标——类型层成立
 * （EventEnvelope 无 replyTo/sender），运行时也判（消费面不得对事件 postReply）。
 */
export function replyTargetOf(env: AnyEnvelope, agentId: string): string | null {
  if (isEventEnvelope(env)) return null;
  // 群广播扇出（cr-712 方案 A）：信封带 broadcast 标记 = 群成员流入站
  //——收信方终稿不回投（回投 = 串键污染发送方账本 + 群内互答链，两缺口
  // 同因）。cr-1547 复议维持：群 IM 账本只收成员**发言**（send_group 扇出
  // 补投 user 端点），终稿 ≠ 投递事实——N 成员 × 每条消息 = N 倍终稿进 IM
  // 流（多为「保持沉默」收尾），且广播回投易诱发会话风暴（用户裁决）。
  if ((env.payload as { broadcast?: unknown } | null)?.broadcast === true) return null;
  // 机制端点特判（cr-1518 的 event / host / @群）随 cr-1520 退役：事件信封没有
  // sender / replyTo（上方已判），host 不再发信（receipt 删除——回执归服务帧
  // response），sender:'host' / 'event' 由 PostOffice 入口闸在投递面拒斥。
  const to = env.replyTo ?? env.sender;
  return to === agentId ? null : to;
}

/**
 * 本 run 是否调过 send_group（cr-1558 判据）：顶层工具调用 + run_code 程序内
 * 子调用两面看——tc-programmatic 档下 send_group 恒为 run_code 的子调用
 *（ac-run-code 结果 summary.trace 携子调用名；trace 上限 50，超限的
 * 子调用只在 traceTruncated 计数——极端形态下漏判方向 = 多注一条便签，无害）。
 */
export function runCalledSendGroup(steps: Array<{ toolCalls: Array<{ name: string }>; toolResults: Array<{ output?: unknown }> }>): boolean {
  for (const s of steps) {
    for (let i = 0; i < s.toolCalls.length; i++) {
      if (s.toolCalls[i]!.name === 'send_group') return true;
      if (s.toolCalls[i]!.name !== 'run_code') continue;
      const trace = (s.toolResults[i]?.output as { summary?: { trace?: Array<{ name: string }> } } | null | undefined)?.summary?.trace;
      if (Array.isArray(trace) && trace.some((t) => t.name === 'send_group')) return true;
    }
  }
  return false;
}

/**
 * 群未发言便签（cr-1558 / cr-1894）：requestId 前缀单源——收束点据此识别
 * 「本 run 由便签唤醒」（纠正轮），入参 = 本轮驱动信封 + 合并项整批。
 */
const GROUP_UNSENT_PREFIX = 'group-unsent-';

function isGroupUnsentNote(env: AnyEnvelope): boolean {
  return isEventEnvelope(env) && env.requestId.startsWith(GROUP_UNSENT_PREFIX);
}

/**
 * 子 Agent 在管面（可选服务——conversation 不硬依赖 subagent 行，cr-710）：
 * 回信目标若是本壳子 Agent，必须由拥有子壳的 subagent 行直投 ipc——子壳
 * 端点不在宿主可达表，裸子 id 走邮局只会拉起同 id 的顶层幽灵身份。
 */
interface OwnedChildFace {
  ownsChild?(childId: string): boolean;
  deliverToChild?(childId: string, env: Envelope): Promise<boolean>;
  /** 子域提问信封转交（cr-863）：盘校验 + 幂等门 + emit + 注入（subagent 行单源） */
  notifyChildAsk?(childId: string, interactionId: string): void;
}

/** peer 提问路由判据（cr-1148 → cr-1366 统一通道保留此判定）：ask 交互的
 * 会话键是否 agent~agent 无人桶，是则返回对端 agent id（opened 通知目标），
 * 否则 null（有人桶/子域/自桶——不路由）。子域 ask 的 key 形如 <parent>~<child>
 * 且 owner 是子 id——本函数只在 owner=本壳顶层 agent 的分支被调用。 */
function peerOfAsk(record: { key?: unknown; owner?: unknown }): string | null {
  if (typeof record.key !== 'string' || record.key === '') return null;
  const s = parseKey(record.key);
  if (s.shape !== 'pair' || humanReachable(record.key)) return null; // 有人桶不路由（单源判定——含 user 对桶排除）
  const owner = typeof record.owner === 'string' ? record.owner : '';
  if (owner === '' || (s.left !== owner && s.right !== owner)) return null;
  return s.left === owner ? s.right : s.left;
}

/** 完成回执的发起会话键（任务信封 payload 原样往返；缺席 = 宿主直调/旧版子壳） */
function replyConversationOf(env: { payload?: unknown }): string | undefined {
  const payload = env.payload as { replyConversation?: unknown } | null;
  const value = payload?.replyConversation;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** 机制标记透明通道（cr-1050）：信封 payload.meta → run 请求 meta 的读侧
 * 单源——非对象值（含 undefined）视同缺席，跨壳投递的原样透传。
 * 话语 / 事件两形同读（事件信封 payload 承载同款 meta 键）。 */
function payloadMetaOf(env: { payload?: unknown }): Record<string, unknown> | undefined {
  const value = (env.payload as { meta?: unknown } | null)?.meta;
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 事件信封展示数据面读侧（cr-1737）：payload.display 原样透传——非对象 /
 *  injectSource 非字符串视同缺席（跨壳旧版对端不带该键）。 */
function eventDisplayOf(env: { payload?: unknown }): EventDisplayMeta | undefined {
  const value = (env.payload as { display?: unknown } | null)?.display;
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && typeof (value as { injectSource?: unknown }).injectSource === 'string'
    ? (value as EventDisplayMeta)
    : undefined;
}

/**
 * 投递方式解析（cr-1542 单源）：话语读 `payload.delivery`，事件读本体字段
 * `env.delivery`；两者缺省 `queue`。
 * 存量容忍（只读不写——发信面已不再产出旧键，下个整理批删）：inbox durable /
 * 跨壳对端可能还是旧版信封——`lane:'next-turn'` 或 `placement:'next-run'` → queue；
 * `lane:'next-step'` → steer；`budget===0` → silent（原「只落账」语义）。
 */
export function deliveryOf(env: AnyEnvelope): Delivery {
  if (isEventEnvelope(env)) {
    if (env.delivery !== undefined && DELIVERIES.has(env.delivery)) return env.delivery;
  } else {
    const payload = env.payload as Record<string, unknown> | null;
    const declared = payload?.delivery;
    if (typeof declared === 'string' && DELIVERIES.has(declared)) return declared as Delivery;
    if ((env as { budget?: unknown }).budget === 0) return 'silent'; // 旧信封位（类型已删，wire 容忍）
    const lane = payload?.lane;
    const placement = payload?.placement;
    if (lane === 'next-step') return placement === 'next-run' ? 'queue' : 'steer';
  }
  return 'queue';
}

/** 主线 loop 的 step 事件载荷词汇（type-only——同 ac-ledger loop-events） */
import type { LlmMessage } from 'ac-llm';

/** run 活动桶（cr-1611）：在途 run + 循环相位（agentLoop.phaseOf 同步读）。
 *  相位字段缺席 = 首 step 前窗口（门已占、循环尚未打点）——看护遇未知相位
 *  不做时间判定（宁漏不误）。 */
export type RunActivity = { runId: string | null; startedAt: number } & Partial<Pick<LoopRunPhaseFact, 'phase' | 'since' | 'step' | 'tools'>>;

/** 会话活动桶（run-state-conversation-buckets §3.1）：run / queue / pending 三面。
 *  一个会话至多一个 run；run 缺席 = 该会话此刻只有排队或等人。 */
export interface ConversationActivity {
  conversationId: string;
  run?: RunActivity;
  /** 排队中、未起 run */
  queue: Array<{ id: string; enqueuedAt: number; source: string }>;
  /** 该会话未答复的交互（等人事实——挂在会话上，不挂在 run 上） */
  pending: Array<{ id: string; kind: 'ask' | 'approval'; since: number }>;
}

export class ConversationService extends Service {
  private dataRoot: string;
  private agentId: string;
  private postOfficeAddress: string | undefined;
  private rowToolFace: (() => Record<string, string[]>) | undefined;
  private allRowIds: Set<string> | undefined;
  private catalogFileOpt: string | undefined;
  /** 在途 run 表（键 = 门键 runAddress(agent, conversationId)——值含中止信号
   * 与会话面；interrupt 按 run 中止、runState 多 run 投影） */
  private readonly activeRuns = new Map<string, { conversationId: string; startedAt: number; abort: AbortController }>();
  /** 审批停点（cr-1643 乙 D）：会话键集——有 run 正停在本壳 approval 卡的等待上 */
  private readonly approvalWaiting = new Set<string>();
  // （订阅 loop/inject-consumed 消费点统一落账，文件序 = 消型消息序；壳侧
  //  仅剩 inbox 对账〔注入消费即清 durable，防下代重投〕。崩溃安全 =
  //  inbox durable 不变——壳死于受理未消费窗口，下代 boot 重投独立 run。）
  // cr-1251：pendingSteerInjects 退役——落账归 ac-ledger（loop/inject-consumed 订阅）
  /** per-conversation 串行化门（cr-746：门键 = runAddress(agent, conversationId)，
   * 惰性建——同 Agent 多会话并行 run，同会话仍至多一个 run） */
  private readonly machines = new Map<string, ConversationMachine>();
  /** 门键（runAddress 同源：自会话 = agentId，其余 = uuid~agentId） */
  private gateKey(uuid: string): string {
    return uuid === this.agentId ? this.agentId : uuid + '~' + this.agentId;
  }
  private machineFor(uuid: string): ConversationMachine {
    const key = this.gateKey(uuid);
    let m = this.machines.get(key);
    if (m === undefined) {
      m = new ConversationMachine(key);
      this.machines.set(key, m);
    }
    return m;
  }
  /** 安全重启挂起意图（cr-629：restart_shell 置位——收束点消费，不中断
   * 〔cr-658 自然收束语义〕）。cr-1159：单布尔改发起方键集——多会话并
   * 发各调 restart_shell 时通知链按发起方多键投递（此前单槽 = 后收束
   * 会话顶替发起方，另一发起方永等不到「已重启」）。 */
  private readonly restartOrigins: Set<string> = new Set();
  /** 最近收束尾巴（cr-748 状态对账批）：run 收束即记——runState 携带，宿主
   * 轮询对拍「活跃集消失但从未见 settled 帧」的短命 run；纯内存，容量 8，
   * 旧条目随新收束挤出（活壳视角的对齐面，非持久面——壳死即蒸发，崩溃
   * 兜底归孤儿收口/inbox 恢复既有链） */
  private readonly recentSettled: Array<{ runId: string; conversationId: string; finishedAt: number; finish: LoopFinish }> = [];
  /** 跨壳发信面（惰性连接邮局） */
  private outbound: { send(env: AnyEnvelope): Promise<unknown>; close(): void } | null = null;

  constructor(ctx: Context, options: ConversationRowOptions) {
    super(ctx, 'conversation');
    this.dataRoot = options.dataRoot;
    this.agentId = options.agentId;
    this.postOfficeAddress = options.postOfficeAddress;
    this.rowToolFace = options.rowToolFace;
    this.allRowIds = options.allRowIds !== undefined ? new Set(options.allRowIds) : undefined;
    this.catalogFileOpt = options.catalogFile;
    // 驻留面收割（注册即归属——主线 web-server 同款）：outbound 常驻 ipc
    // 连接随 fiber dispose 关闭，不关则壳进程 close 链永挂。
    this.ctx.fiber.effect(() => () => { this.outbound?.close(); }, 'conversation.outbound');
    // 交互开启通知（cr-1366 U.3 / cr-1367 B2 词汇统一）：ask_questions opened
    // → interactionOpened 信封（childAsk 与 peerAsk 两套并一）。两个投递面：
    //   peer 面：agent~agent 无人桶的 ask 通知委托对端代答（cr-1148 → cr-1366
    //   统一词汇）。跨壳 deliver() 双层会合（活对端直投 ipc / 缺席落对端
    //   inbox——boot recoverPendingInbox 消费，延迟而非丢失）。子域面随铸子
    //   路径退役（cr-1396 E2：同壳任务的提问经父 await 直接可见）。
    this.ctx.on('durable-interaction/opened', (record) => {
      if (record.kind !== 'ask_questions') return;
      // peer 面：只路由本壳自己的 ask
      if (record.owner !== this.agentId) return;
      const peer = peerOfAsk(record);
      if (peer === null) return;
      void this.pushInteractionOpened(peer, this.agentId + '~' + peer, record).catch((err: unknown) => {
        process.stderr.write('[shell] peer 提问信封推送失败（' + record.id + '）：' + String(err) + '\n');
      });
    });
    // 审批停点登记（cr-1643 乙 D §3.7）：本壳的 approval 卡打开 = 该会话的 run
    // 停在审批等待（门在 before-execute waterfall 里 await，等人不归 run——没有
    // 自然收束）。requestRestart 据此把重启改为中断语义（可恢复续跑使中断无损）。
    // 等待方退出（replied / closed / 中止）即摘除；卡片本身可跨 run 存活（I2），
    // 但「有 run 停在这里」这件事随等待方结束。
    this.ctx.on('durable-interaction/opened', (record) => {
      if (record.kind !== 'approval' || record.owner !== this.agentId) return;
      this.approvalWaiting.add(record.key);
    });
    for (const evt of ['durable-interaction/replied', 'durable-interaction/closed'] as const) {
      this.ctx.on(evt, (record: { kind?: string; key?: string }) => {
        if (record.kind !== 'approval') return;
        this.approvalWaiting.delete(record.key!);
      });
    }
    // steer 注入消费对账（cr-971 → cr-1251）：落账归 ac-ledger（订阅
    // loop/inject-consumed 统一消费点落账——文件序 = 模型消息序）；壳侧只清
    // inbox durable（落账 durable 即消费完成，防下代重投双份）。
    this.ctx.on('loop/inject-consumed', (
      agent: string | undefined,
      conversationId: string | undefined,
      _runId: string | undefined,
      consumed: Array<{ meta: { requestId?: string } }>,
    ) => {
      if (agent !== this.agentId || conversationId === undefined) return; // 同壳多订阅面只认自己 run
      for (const c of consumed) {
        if (c.meta.requestId !== undefined) this.ctx.ledger.inboxClear(conversationId, c.meta.requestId);
      }
    });
    // cr-1946：收束封口未消费的 steer 转投（一步即收束的 run 没有「落空转投」的收束点——
    // cr-627 的转投只在 steer() 返回 false 时触发，而受理成功后 run 在下一步消费前就停了）。
    // 从 inbox durable 取回原信封走 receiveEnvelope 常规路径：此刻 loop 已返回、门仍由本 run
    // 持有（driveRun 的 finally 尚未 releaseGate）→ plan=queue 落 turnQueue，由本次链跑的
    // takeQueuedBatch 消费（与实时 steer 落空同一条路）；recoverPendingInbox 的「恢复面消费即清」
    // 不受影响（转投路径 recovered 未带）。inbox 幂等：ack.fresh 按 requestId 判重，第二次
    // receiveEnvelope 返回 deduped——但该路径 plan=deduped 不进队列，故此处先 inboxClear
    // 再重投（清的是「在途标记」，信封体从 emit 载荷重建——壳侧不保留 queue item 原文）。
    this.ctx.on('loop/steer-leftover', (
      agent: string | undefined,
      conversationId: string | undefined,
      _runId: string | undefined,
      leftover: Array<{ message: { content?: unknown }; meta?: { requestId?: string; sender?: string; source?: string } }>,
    ) => {
      if (agent !== this.agentId || conversationId === undefined) return;
      void this.requeueLeftoverSteer(conversationId, leftover);
    });
  }

  /**
   * 封口未消费 steer 的转投体（cr-1946）：按 requestId 从 inbox durable 取信封重投；inbox 无
   * 该信（非 inboxWorthy 形态 / 已被消费点清掉）→ 从载荷合成一封事件形最小信封（text 取
   * message.content——落账与模型可见靠它，不丢字）。重投失败只记日志：inbox durable 仍在，
   * 下代 boot 恢复面兜底。
   */
  private async requeueLeftoverSteer(conversationId: string, leftover: Array<{ message: { content?: unknown }; meta?: { requestId?: string; sender?: string; source?: string } }>): Promise<void> {
    for (const item of leftover) {
      const requestId = item.meta?.requestId;
      if (requestId === undefined) continue; // 无到达键的注入（face 注入残留）无从对账——不转投
      const stored = this.ctx.ledger.inboxRead(conversationId, requestId) as AnyEnvelope | null;
      this.ctx.ledger.inboxClear(conversationId, requestId);
      try {
        if (stored !== null) {
          await this.receiveEnvelope(stored, { fresh: true });
        } else {
          const text = typeof item.message.content === 'string' ? item.message.content : JSON.stringify(item.message.content);
          await this.receiveEnvelope(makeEventEnvelope({
            uuid: conversationId, requestId, to: this.agentId, origin: 'mechanism', text, delivery: 'queue',
            payload: { meta: { injectSource: 'steer', ...(item.meta?.sender !== undefined ? { sender: item.meta.sender } : {}), ...(item.meta?.source !== undefined ? { source: item.meta.source } : {}) } },
          }), { fresh: true });
        }
      } catch (err) {
        this.ctx.logger.warn('[conversation] steer 转投失败（' + requestId + '）：' + String(err));
      }
    }
  }


  /** 信封入站（boot 收信面唯一入口）：幂等 → 落账 → 决策 → 驱动。
   * 返回驱动概要（deduped / ledger-only / steered / settled）——deliver
   * 方言叶据此组装主线 Outcome 形状。
   * 两类信封在此分流（cr-1520 B1）：事件信封（isEventEnvelope 单源）走
   * receiveEvent；话语信封走下方路径。 */
  async receiveEnvelope(inbound: AnyEnvelope, ack: { fresh: boolean }, opts: { recovered?: boolean; resume?: RunResume; priority?: boolean } = {}): Promise<'deduped' | 'ledger-only' | 'queued' | 'steered' | 'settled'> {
    if (isEventEnvelope(inbound)) return this.receiveEvent(inbound, ack, opts);
    const env: Envelope = inbound;
    const ledger = this.ctx.ledger;
    const uuid = env.uuid;
    const text = this.textOf(env);
    // 投递方式（cr-1542）：payload.delivery 三值 + 旧信封 lane/placement/budget
    // 容忍映射——deliveryOf 单源解析，缺省 queue
    let delivery = deliveryOf(env);
    // cr-1728 群节奏失控档熔断：群成员帖命中 storm 档 → 降为只落账（复用 silent
    // 语义：不占门、不进 inbox、不起 run；行照常落入成员流，下一轮 history 自带）。
    // 用户发言不熔断；时机归收方状态机（发信方只声明意图，cr-1542 同裁）。
    const wakeMuted = delivery !== 'silent' && groupWakeMuted(this.ctx, uuid, this.agentId, env);
    if (wakeMuted) delivery = 'silent';
    // 子 Agent 完成回执（cr-711）：**不是会话发言**——不进会话机、不起

    // 父⇄子对桶 run（LLM 有消息必回 = 互答链），只落子账本 + 把结果投回
    // 发起会话。判定 = 发信方是本壳在管子 Agent（subagent 行 owning 面）。
    const fromChild = env.kind === 'message'
      && (env.payload as { notice?: unknown } | null)?.notice !== true
      && (this.ctx.get('subagents', false) as OwnedChildFace | undefined)?.ownsChild?.(env.sender) === true;
    // 跨壳 Agent 完成回执（cr-712，cr-711 语义泛化到 send_agent 委托）：
    // postReply 在回信上打的 completion 标记（任务信封本身虽带
    // replyConversation 但**不带**该标记——收方不得把任务当回执，否则
    // 委托根本不执行）。回执已落本壳对桶账本（上方 deliverRow），不再
    // 唤醒对桶会话（互答链），转投发起会话。
    const completion = fromChild
      || (env.kind === 'message'
        && (env.payload as { completion?: unknown } | null)?.completion === true
        && env.sender !== this.agentId
        && env.sender !== 'user');
    // 父侧代答（cr-736）：任务信封带 interactionReply 标记 = 父对 pending
    // 提问的作答——不是会话发言，转 durableInteraction.reply（replied 事件
    // 三态续走既有：忙步 steer / idle 半边 / late-reply）。通道信任面 = 子壳
    // IPC 管道本身（与 manage 帧同级），不作会话行——转录归 ask-questions
    // 监听器 recordContext。
    const iReply = env.kind === 'message'
      ? (env.payload as { interactionReply?: { id?: unknown; answer?: unknown } } | null)?.interactionReply
      : undefined;
    if (iReply !== undefined && typeof iReply.id === 'string' && iReply.id !== '') {
      const durable = this.ctx.get('durableInteraction', false) as
        | { reply(id: string, answer: unknown): unknown }
        | undefined;
      if (durable === undefined) throw new Error('durableInteraction 服务缺席——代答无落点');
      durable.reply(iReply.id, iReply.answer ?? null);
      return 'ledger-only';
    }
    // 交互开启通知（cr-1366 U.3 统一词汇——childAsk / peerAsk 并一）：
    //   · 子域面（发送方 = 本壳子）：不作会话行（同 interactionReply 的通道
    //     信任面），转 subagent 行 notifyChildAsk 单源处理（幂等门 + emit +
    //     注入发起会话 + watch 面重建）；发送方非本壳子 = 丢弃。
    //   · peer 面（委托对端发来）：登记代答桥——本会话下一次终稿即答案，
    //     由 postReply 自动回投 interactionReply（正文标记协议退役）；随后
    //     作为普通消息继续走会话机（对端起 run 读通知正文）。
    const iOpen = env.kind === 'message'
      ? (env.payload as { interactionOpened?: { record?: { id?: unknown } } } | null)?.interactionOpened
      : undefined;
    const iOpenId = typeof iOpen?.record?.id === 'string' && iOpen.record.id !== '' ? iOpen.record.id : undefined;
    if (iOpenId !== undefined) {
      const face = this.ctx.get('subagents', false) as OwnedChildFace | undefined;
      if (face?.ownsChild?.(env.sender) === true) {
        face.notifyChildAsk?.(env.sender, iOpenId);
        return 'ledger-only';
      }
      // peer 面：登记桥（回投目标 = 发起方），继续走会话机
      this.peerBridge.set(env.uuid, { interactionId: iOpenId, asker: env.sender });
    }
    // kind 词汇面：grant/revoke = ledger-only（A4——不进 inbox 不激活）
    const plan: DeliverPlan = env.kind !== 'message'
      ? { action: 'ledger-only', reason: 'control' }
      : completion
        ? { action: 'ledger-only', reason: 'child-completion' }
        : this.machineFor(uuid).plan({
          kind: 'message',
          sender: env.sender,
          requestId: env.requestId,
          admitted: ack.fresh,
          delivery,
          conversationId: uuid,
          preview: text,
          source: env.sender === 'user' ? 'user' : 'agent',
        });
    // 落账（A2：delivered 即 ack——requestId 幂等在 ledger writer 内）。
    // kind 按 sender 归域（ledgerKindOf 单源）。
    // cr-713：busy-steer 不落入站行——消息的账本记录归 journal-inject 单源
    //（settle 物化为 inject 行，落在 run 轨迹的真实到达位）。此前入站行在
    // run 进行中即时 append、而 run 段行收束才物化——mid-run 到达的消息恒
    // 排到整个 run 块之前（seq 错位）且与物化 inject 行同文双份（模型上下文
    // 双喂）。run/queue 路径不受影响：入站行仍是上下文单源（historyFor 复读
    // 当前消息）；steer 落空转投（cr-627）在转投点补落。
    // 恢复面补行门（cr-639）：writer 幂等门在内存、跨进程不防双写，此前
    // recovered 一律跳过落账——但首投代崩溃在 deliverRow 前的窗口（或直投
    // inbox durable 形态）行缺席 = 上下文单源断链（run 拿不到当前消息）。
    // 盘面按 requestId 查重（inject 行/注入台账同键——cr-713 steer 记录），
    // 缺席才补写（在场 = 幂等短路，同旧语义）。
    // cr-1119：机制行 busy 排队不收信落账——机制行 = 轮边界（cr-946），
    // 收信即落会把行插进原 run 收束前的步块（restart_host 通知实测：context
    // 行抢跑原 run 终稿 9s，链跑开的续跑轮排在后）。排队信改消费点落账
    //（链跑/drainQueuedTurn → deliverQueuedRow），文件序 = 真实轮序；
    // 壳死于排队窗口 → 恢复面 recovered 重投走 run 路径，由上方补行门收敛。
    // cr-1345：busy 用户排队信对称并入消费点落账（第三轨闭合 cr-971/cr-1119
    // 三轨不对称——旧到达序落账把用户行插进在途 run 步流中间，账本时序 ≠
    // 真实轮序，双视图/回放按文件序渲染即交错）。消费点先落再 driveRun，
    // historyFor 复读语义不变；崩溃安全链不变（inbox durable + 恢复面 run
    // 路径补行门）；queue-remove 删除不再需要回滚入站行（行从未落过）。
    const queued = plan.action === 'queue';
    // inbox durable 先于一切（cr-1630）：run / steer / queue 决策一经作出即打
    // 在途标记，落账随其后。此前「先落账、run 起步才打标记（driveRun）」的窗口
    // 里壳死 = 账本有 / inbox 无 / 无 run 轨迹——三面都不认领的死信，靠 boot
    // 收尾对账全量扫账本打捞（cr-666；cr-1629 曾做尾部读优化）。标记先行后每个
    // 崩溃点都落进 recoverPendingInbox：重投 → 恢复面补行门（行缺席才落，
    // cr-639）→ run；落账本身失败也留下标记（at-least-once：下代重投，此前 =
    // 丢信）。写入序有保证：ledger.inboxStore 按会话目录直写（tmp + rename
    // 同步落盘，返回即在盘；cr-1630 起不经 writer——writer 首建会钉会话头名册），
    // 之后才 await deliverRow。silent 只落账
    //（cr-1542 §2.3）；ledger-only / deduped 无 run 面不预写。标记存活到收束 /
    // 注入消费 / 队列删除（cr-548 孤儿形态的对称面从「起步打」前移到「决策打」）。
    if (this.inboxWorthy(env) && (plan.action === 'run' || plan.action === 'steer' || queued)) {
      ledger.inboxStore(uuid, env);
    }
    if (plan.action !== 'steer' && !queued
      && (opts.recovered !== true || !ledger.hasInboundRow(uuid, env.requestId))) {
      try {
        await ledger.deliverRow(uuid, [this.agentId, env.sender], this.ledgerKindOf(env), this.inboundRowOf(env, text));
      } catch (err) {
        // plan=run 决策即占门（state.ts），落账抛错发生在 driveRun 的 finally
        // 之外——不释放则会话本代恒 busy（既有泄漏，随预写一并兜住：标记已在
        // 盘、下代恢复面重投；本代会话仍可接信）。steer 的门属于活跃 run，不动。
        if (plan.action === 'run') this.machineFor(uuid).releaseGate();
        throw err;
      }
    }
    // 完成回执收束（cr-711 子 Agent / cr-712 跨壳委托同款）：对桶只落账    // 熔断降级 = 只落账即消费完毕：熔断前已排队、带在途标记的信（壳换代后由恢复面
    // 重投到这里）标记随手清——不清则永久滞留 inbox（阻止 idle-exit，每次 boot 重投）
    if (wakeMuted) ledger.inboxClear(uuid, env.requestId);
    //（子/委托会话保留任务与终稿事实），结果转投发起会话——不占串行化门
    //（忙态注入/排队归 machine.plan 决策）。
    if (completion) {
      await this.notifyCompletion(env, text, fromChild);
      return 'ledger-only';
    }
    // 队列快照推送（cr-579）：plan=queue = 队列新增点——权威快照 emit
    //（inbox durable 已在上方随决策预写——cr-1630）
    if (plan.action === 'queue') this.emitQueueChanged(uuid);
    if (plan.action === 'run' || plan.action === 'steer') {
      const outcome = await this.driveRun(uuid, env, plan, opts.resume);
      // 恢复面消费即清（cr-629）：run/steered = 已消费——inbox 剔行防下代
      // 重启再重投（queued = steer 落空转投已回存，保留）。restart_shell
      // 不再有回队面（cr-658 自然收束语义——run 恰好消费一次）。
      if (opts.recovered === true && outcome !== 'queued') {
        this.ctx.ledger.inboxClear(uuid, env.requestId);
      }
      return outcome;
    }
  // queue / ledger-only / deduped：落账即全部职责（队列消费在 run 收束点）
    return plan.action === 'queue' ? 'queued' : plan.action;
  }

  /**
   * 事件信封入站（cr-1520 B2）：因果机器在本会话点火——没有 sender / replyTo，
   * 与话语路径的差异逐项显式分流：
   *   · 投递方式读本体字段 env.delivery（cr-1542；话语读 payload.delivery）——
   *     缺省 queue；kind='event' 不经控制面判 ledger-only
   *   · 落账 = context 行（source:'event'，agent_id = 本壳——无说话人）；名册
   *     [agentId, to] 双元（§2.2：单方名册会把 uuid 键形会话头钉成 self）
   *   · inbox durable 按 delivery（排队事件也须 durable——崩溃恢复面不丢信）
   *   · source='event' + origin 直通 LoopRunRequest；replyTargetOf 恒 null → 零回信
   * 忙态排队 / steer 落空转投 / 恢复面语义与话语路径同构。
   */
  private async receiveEvent(env: EventEnvelope, ack: { fresh: boolean }, opts: { recovered?: boolean; resume?: RunResume; priority?: boolean } = {}): Promise<'deduped' | 'ledger-only' | 'queued' | 'steered' | 'settled'> {
    const ledger = this.ctx.ledger;
    const uuid = env.uuid;
    const text = env.text;
    const delivery = deliveryOf(env);
    const plan: DeliverPlan = this.machineFor(uuid).plan({
      kind: 'event',
      requestId: env.requestId,
      admitted: ack.fresh,
      delivery,
      sender: this.queueSenderOf(env),
      conversationId: uuid,
      preview: text,
      source: 'event',
      ...(opts.priority === true ? { priority: true } : {}),
    });
    // 收信落账门与话语路径同款（steer / busy 排队不收信落账——消费点真序，cr-1119；
    // 恢复面盘面查重，cr-639）。inbox durable 先于落账（cr-1630，话语路径同款
    // 不变式：标记从决策点起在盘，存活到收束 / 注入消费 / 队列删除）。
    const queued = plan.action === 'queue';
    if (this.inboxWorthy(env) && (plan.action === 'run' || plan.action === 'steer' || queued)) {
      ledger.inboxStore(uuid, env);
    }
    if (plan.action !== 'steer' && !queued
      && (opts.recovered !== true || !ledger.hasInboundRow(uuid, env.requestId))) {
      const row = this.inboundRowOf(env, text);
      try {
        await ledger.deliverRow(uuid, this.rosterOf(env), this.ledgerKindOf(env), row);
      } catch (err) {
        // 话语路径同款：plan=run 决策即占门，落账抛错释放门（标记已在盘，下代重投）
        if (plan.action === 'run') this.machineFor(uuid).releaseGate();
        throw err;
      }
      // cr-1565：silent 便签直播可见——不开 run 无收束重拉驱动，落账即发
      // context-injected（injectionId = requestId：事件行 message_id 同键，
      // 刷新投影行与直播行同锚去重——recordContext 同款模式）。delivery 随帧
      // 让前端走注入卡通道（而非分隔行）。
      // cr-1737：带展示数据面的事件行（ask 作答回投等——injectSource 在场）同此：
      // 卡 kind / label / payload 随帧，前端直播期即可把作答并回原提问卡（否则
      // 提问卡在整个唤醒 run 期间停在「等待中」，直到收束重拉才翻）。
      if (row.delivery === 'silent' || row.injectSource !== undefined) {
        // label 缺席取首行（直播卡标题；全文由延迟重拉的权威行 contextContent
        // 承载——瘦身纪律：正文不随帧广播）
        this.ctx.emit('session/context-injected', uuid, this.agentId, {
          source: row.injectSource ?? 'event', origin: env.origin, delivery: row.delivery, injectionId: env.requestId, bytes: text.length,
          label: row.label ?? (text.split('\n')[0] ?? '').trim(),
          ...(row.payload !== undefined ? { payload: row.payload } : {}),
        });
      }
    }
    if (queued) this.emitQueueChanged(uuid); // inbox durable 已随决策预写（cr-1630）
    if (plan.action === 'run' || plan.action === 'steer') {
      const outcome = await this.driveRun(uuid, env, plan, opts.resume);
      if (opts.recovered === true && outcome !== 'queued') this.ctx.ledger.inboxClear(uuid, env.requestId);
      return outcome;
    }
    return queued ? 'queued' : plan.action;
  }

  // —— peer 代答桥（cr-1366 U.3——正文标记协议退役）——

  /** 代答桥登记（会话键 → 待答提问）：本壳收到 interactionOpened 时登记，
   *  该会话的下一次终稿（postReply）自动额外投 interactionReply 回发起壳。
   *  一次一问一答：消费即清（与 cr-1148 consumed 同语义，去掉正文标记）。 */
  private peerBridge = new Map<string, { interactionId: string; asker: string }>();



  // —— 主线消费方言叶（messaging-tools 等 inject 'conversation' 的行——方法面
  // 子集适配：deliver 组装主线 ConversationOutcome 形状；目标非本壳 agent =
  // 跨壳经邮局。preview 壳内目标恒 self（本 agent），跨壳投递走 postReply 面。）

  /** 串行化门快照（主线 web-api 消费——多门任一 busy 即忙） */
  isBusy(): boolean {
    return this.activeRuns.size > 0;
  }

  /** 单会话门活跃判定（cr-1390 F3）：该 conversationId 是否有在途 run——
   *  per-门 activeRuns 直查，**首步之前即准**（账本 run 行要等步结束才物化，
   *  盘面判「在跑」有窗口盲区）。消费方：ac-shell-subagent 同壳任务状态快照。 */
  isRunActive(conversationId: string): boolean {
    return this.activeRuns.has(this.gateKey(conversationId));
  }

  /**
   * 会话元信息落盘（cr-1367 B3.2——origin 随 session）：首信封的 run 成因与
   * 发起会话键写入 `sessions/<uuid>/session.json`（新单元文件——不入账本头行：
   * v1 头行永不重写，且 splitHeader 白名单外全进 extra，会话语义入 header 属
   * 越权）。写者 = 本桶所属壳（D4 单写者约束：sessions/<uuid>/ 归服务方壳）。
   * 幂等：已存在即不重写（会话身份首见固化，后续信封不覆盖）。
   * cr-1377：**只固化会话来由**（SESSION_ORIGINS：direct / task / subagent / inbound——
   * cr-1889 改词 viewer→direct，读侧经 sessionOriginOf 认存量 'viewer'）。
   * 本轮来由（timer / archive / goal …）描述的是 run 不是 session——存量
   * 会话（B3 前建、无 session.json）续一封机制信即被钉成机制身份（本会话
   * 实证：与 user 的 1v1 被归档信封钉成 origin:"archive"），是 cr-1375 §1.3
   * 的毒化面。replyConversation 不受此限（任务回执地址与来由正交，仍首见落）。
   */
  /** 会话身份（cr-2039）：session.json.origin 经 sessionOriginOf 归一——run 请求（driveRun）、
   *  快照求值请求（snapshotRequest / 预览）、工具面上下文（llmToolFace）三处同源。此前快照
   *  求值不带身份：按会话身份求值的段（审批档位的子任务 / 入向臂）在冻结快照里按标准链算，
   *  模型看到的档位与门的实际裁决不一致。无快照 / 非会话来由词 = undefined。 */
  private sessionOriginOfSid(conversationId: string | undefined): SessionOrigin | undefined {
    return conversationId !== undefined ? sessionOriginOf(this.readSessionSnapshot(conversationId)?.origin) : undefined;
  }

  /** 会话级配置快照（cr-1380 A1：cr-1367 B3.2 origin 元信息扩为完整快照）。
   *  住 sessions/<uuid>/session.json——**恒落被委派方域**（会话身份不随账本
   *  视角走）。system/tools/model/name 由 spawn 方显式写（R-5 物化即快照：
   *  此后父再 spawn 不影响本会话）；origin 由首信封固化（cr-1377 会话来由白名单）。 */
  readSessionSnapshot(uuid: string): SessionSnapshot | undefined {
    try {
      // cr-1437 寻址契约：会话快照目录改调 sessionDirOf 单源（重定向会话的快照随真身走）
      const unit = readPluginConfigsAt(this.ctx.ledger.sessionDirOf(uuid)).session as
        | Record<string, unknown>
        | undefined;
      if (unit === undefined) return undefined;
      const deliverable = deliverableOf(unit.deliverable);
      const str = (k: string): string | undefined => (typeof unit[k] === 'string' && (unit[k] as string) !== '' ? unit[k] as string : undefined);
      const tools = Array.isArray(unit.tools) && unit.tools.every((x) => typeof x === 'string')
        ? (unit.tools as string[]) : undefined;
      const levels = typeof unit.levels === 'object' && unit.levels !== null && !Array.isArray(unit.levels)
        ? (unit.levels as Record<string, string | boolean>) : undefined;
      return {
        ...(str('origin') !== undefined ? { origin: str('origin') } : {}),
        ...(str('replyConversation') !== undefined ? { replyConversation: str('replyConversation') } : {}),
        ...(str('system') !== undefined ? { system: str('system') } : {}),
        ...(str('model') !== undefined ? { model: str('model') } : {}),
        ...(str('name') !== undefined ? { name: str('name') } : {}),
        ...(str('workdir') !== undefined ? { workdir: str('workdir') } : {}),
        ...(APPROVAL_VALUES.has(str('approval') ?? '') ? { approval: str('approval') as SessionSnapshot['approval'] } : {}),
        // 空数组**保留**（cr-1390 F2 修）：spawn 契约「过滤后空集 = 纯推理子
        // Agent」——此前 length > 0 才读，空集被当「字段缺席」→ toolFaceOf 回落
        // 全部工具（给得更多，授权方向反了）
        ...(tools !== undefined ? { tools } : {}),
        ...(levels !== undefined && Object.keys(levels).length > 0 ? { levels } : {}),
        // cr-1437 工具模式（三档词白名单——脏值当缺席，回落 Agent 档位）
        ...(str('toolMode') === 'tc-base' || str('toolMode') === 'tc-programmatic' || str('toolMode') === 'tc-none'
          ? { toolMode: str('toolMode') as SessionSnapshot['toolMode'] } : {}),
        ...(deliverable !== undefined ? { deliverable } : {}),
      };
    } catch { return undefined; }
  }

  /** 会话快照显式写（cr-1380 A1 / cr-1381 B）：spawn 方整写 / recordSessionOrigin
   *  部分键补写共用——**合并语义**（cr-1918 修：盘面整文件覆盖，此前只对 origin /
   *  replyConversation 保留既有值，部分键补写会吃掉其他键——判定会话 toolsOverride
   *  变更丢 toolMode 即此形）：snap 在场键优先，否则保留既有。origin 可写（同壳任务
   *  由 spawn 方声明 'subagent'：它比首信封更早、更权威——首信若晚到，recordSessionOrigin
   *  见 origin 已在即不覆盖；cr-1889：写侧恒经 sessionOriginOf 归一——存量 'viewer' 改写
   *  'direct'、非会话来由词不落也不抹既有身份）。 */
  writeSessionSnapshot(uuid: string, snap: SessionSnapshot): void {
    // cr-1437：sessionDirOf 单源——快照目录随真身（重定向会话照常）
    const dir = this.ctx.ledger.sessionDirOf(uuid);
    try {
      mkdirSync(dir, { recursive: true });
      const existing = this.readSessionSnapshot(uuid) ?? {};
      const merged: Record<string, unknown> = { ...existing };
      for (const [k, v] of Object.entries(snap)) if (v !== undefined) merged[k] = v;
      // cr-1846：replyConversation——spawn 声明优先（首信封前已在场，首见门随之保住它）
      const origin = sessionOriginOf(snap.origin) ?? sessionOriginOf(existing.origin);
      writePluginConfigAt(dir, 'session', {
        ...(origin !== undefined ? { origin } : {}),
        ...(merged.replyConversation !== undefined ? { replyConversation: merged.replyConversation } : {}),
        ...(merged.system !== undefined ? { system: merged.system } : {}),
        ...(merged.tools !== undefined ? { tools: merged.tools } : {}),
        ...(merged.model !== undefined ? { model: merged.model } : {}),
        ...(merged.name !== undefined ? { name: merged.name } : {}),
        ...(merged.workdir !== undefined ? { workdir: merged.workdir } : {}),
        ...(merged.levels !== undefined ? { levels: merged.levels } : {}),
        ...(merged.approval !== undefined ? { approval: merged.approval } : {}),
        ...(merged.toolMode !== undefined ? { toolMode: merged.toolMode } : {}),
        ...(merged.deliverable !== undefined ? { deliverable: merged.deliverable } : {}),
        recordedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      process.stderr.write('[conversation] 会话快照落盘失败（' + uuid + '）：' + String(err) + '\n');
    }
  }

  /** 快照合成到 config（cr-1380 A1）：rows / model / system 按会话快照覆写——
   *  llmToolFace / effectiveModelRef / effectiveSystemOf 吃合成 config 即收窄，
   *  三者内部零改动。无快照字段 = 原样返回。 */
  effectiveConfigOf(config: AgentConfig, conversationId: string): AgentConfig {
    const snap = this.readSessionSnapshot(conversationId);
    if (snap === undefined) return config;
    let out = config;
    if (snap.tools !== undefined) out = { ...out, rows: snap.tools } as AgentConfig;
    if (snap.model !== undefined) {
      const ref = splitModelRef(snap.model);
      out = { ...out, model: ref.model, ...(ref.provider !== undefined ? { provider: ref.provider } : {}) } as AgentConfig;
    }
    if (snap.levels !== undefined) out = { ...out, levels: { ...(out.levels ?? {}), ...snap.levels } } as AgentConfig;
    // cr-1437：工具模式固化（前台判定会话须 base 档——见 SessionSnapshot.toolMode）
    if (snap.toolMode !== undefined) out = { ...out, toolMode: snap.toolMode } as AgentConfig;
    if (snap.workdir !== undefined) {
      // 与 spawnChildConfigOf 同形：挂载即基准（settings.security.workdir）
      const sec = (out.settings as Record<string, unknown> | undefined)?.security as Record<string, unknown> | undefined;
      out = { ...out, settings: { ...(out.settings ?? {}), security: { ...(sec ?? {}), workdir: snap.workdir } } } as AgentConfig;
    }
    return out;
  }

  private recordSessionOrigin(uuid: string, env: AnyEnvelope): void {
    const meta = payloadMetaOf(env);
    // B4 断链修复（cr-1380 A1 顺带）：任务会话 system 文本此前只落宿主
    // meta/sessions，壳侧读面（session.json）拿不到——首信封 meta 带 system
    // 即落快照。cr-1403 P1.5 ③ 扩同款贯通：快照四键（model/approval/tools/
    // levels）随首信封 meta 跨壳，落 sessions/<uuid>/session.json，
    // effectiveConfigOf 合成 run 装配面（inbound dispatch 模板物化承载面；
    // cr-1969 后壳内 spawnToTarget 已退役，写方只剩宿主侧等价链）。
    const metaSystem = typeof meta?.system === 'string' && meta.system !== '' ? meta.system : undefined;
    if (metaSystem !== undefined && this.readSessionSnapshot(uuid)?.system === undefined) {
      this.writeSessionSnapshot(uuid, { system: metaSystem });
    }
    const snap: SessionSnapshot = {};
    if (typeof meta?.model === 'string' && meta.model !== '') snap.model = meta.model;
    if (typeof meta?.approval === 'string' && APPROVAL_VALUES.has(meta.approval)) snap.approval = meta.approval as SessionSnapshot['approval'];
    if (Array.isArray(meta?.tools) && meta.tools.every((x) => typeof x === 'string')) snap.tools = meta.tools as string[];
    // cr-1437：工具模式随首信封固化（前台判定会话 = base 档——四工具直调，
    // 不经程序化编排层；判定者自身若是 tc-programmatic 也不影响本会话）
    if (meta?.toolMode === 'tc-base' || meta?.toolMode === 'tc-programmatic' || meta?.toolMode === 'tc-none') {
      snap.toolMode = meta.toolMode;
    }
    // cr-1932：派活方声明会话级投递契约（reception dispatch new 的 worker 会话）——
    // 随首信封 meta 跨壳固化，与 approval / model / toolMode 同族。
    // cr-1936：**只对 inbound 会话来由固化**——会话级契约是「身份派生不出契约」的补位（inbound
    // 身份本身不说要交什么）；其他来由的 meta.deliverable 是**本轮**契约（archive 整理轮事件
    // 带 summary——机制轮首信若是 direct 会话首信，此前被钉进 session.json 永久生效，真机实证）
    const sessionOriginDeclared = isEventEnvelope(env) ? env.origin : this.declaredOriginOf(env);
    const declaredDeliverable = sessionOriginDeclared === 'inbound' ? deliverableOf(meta?.deliverable) : undefined;
    if (declaredDeliverable !== undefined) snap.deliverable = declaredDeliverable;
    if (typeof meta?.levels === 'object' && meta.levels !== null && !Array.isArray(meta.levels)) {
      const lv = meta.levels as Record<string, unknown>;
      const out: Record<string, string | boolean> = {};
      for (const k of Object.keys(lv)) {
        const v = lv[k];
        if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
      }
      if (Object.keys(out).length > 0) snap.levels = out;
    }
    if (Object.keys(snap).length > 0) {
      // 首见不覆盖（同 system 语义）：已落字段跳过，只补缺失键
      const existing = this.readSessionSnapshot(uuid);
      const patch: SessionSnapshot = {};
      if (snap.model !== undefined && existing?.model === undefined) patch.model = snap.model;
      if (snap.approval !== undefined && existing?.approval === undefined) patch.approval = snap.approval;
      // cr-1453 toolsOverride：宿主声明「工具面以信封为准」——重写而非首见
      // 固化（否则 receptionTools 变更永远到不了存量判定会话，只能手清快照）。
      // 仅在清单真的变了才写（防每封信重写 session.json）。
      const toolsOverride = meta?.toolsOverride === true;
      if (snap.tools !== undefined && (existing?.tools === undefined
        || (toolsOverride && JSON.stringify(existing.tools) !== JSON.stringify(snap.tools)))) {
        patch.tools = snap.tools;
      }
      if (snap.levels !== undefined && existing?.levels === undefined) patch.levels = snap.levels;
      if (snap.deliverable !== undefined && existing?.deliverable === undefined) patch.deliverable = snap.deliverable;
      if (Object.keys(patch).length > 0) this.writeSessionSnapshot(uuid, patch);
    }
    // 非会话来由（机制轮）不写 session——它不是会话身份。
    // cr-1765：话语信封按 payload.meta.origin 判（spawn / target 首信）；
    // 事件信封的本体 origin **只有 'inbound'** 是会话来由（cr-1520 C1：判定
    // 会话因外部 IM 消息而存在）——其余事件词恒为本轮来由，不进固化
    //（'subagent' 回执曾在白名单上，把发起会话钉成任务身份：白名单挡不住
    // 新词撞面，按「谁有资格让会话存在」分才是不变量）。
    const origin = isEventEnvelope(env)
      ? (env.origin === 'inbound' ? env.origin : undefined)
      : this.declaredOriginOf(env);
    // 读侧兼容存量 'viewer'（cr-1889 改词）：经 sessionOriginOf 归一——写侧只写 'direct'
    const sessionOrigin = sessionOriginOf(origin);
    const replyConv = replyConversationOf(env);
    if (sessionOrigin === undefined && replyConv === undefined) return; // 无可落
    // cr-1437：sessionDirOf 单源（同上——直拼债清零）
    const dir = this.ctx.ledger.sessionDirOf(uuid);
    try {
      const existing = this.readSessionSnapshot(uuid);
      if (existing?.origin !== undefined) return; // 首见固化——不覆盖（存量 'viewer' 读侧经 sessionOriginOf 同 direct，不改写）
      // 合并写（cr-1380 A1）：spawn 方可能已落快照（system/tools/model/name），
      // 整文件覆盖会吃掉它——首信只补 origin / replyConversation
      writePluginConfigAt(dir, 'session', {
        ...(existing?.system !== undefined ? { system: existing.system } : {}),
        ...(existing?.tools !== undefined ? { tools: existing.tools } : {}),
        ...(existing?.model !== undefined ? { model: existing.model } : {}),
        ...(existing?.name !== undefined ? { name: existing.name } : {}),
        ...(existing?.workdir !== undefined ? { workdir: existing.workdir } : {}),
        ...(existing?.levels !== undefined ? { levels: existing.levels } : {}),
        ...(existing?.approval !== undefined ? { approval: existing.approval } : {}),
        // cr-1437 工具模式（合并写透传——首信 snap 组装已解析 meta.toolMode，
        // 此处是 snap → 盘面 merge 的最后一环，漏它则快照永远缺 toolMode）
        ...(snap.toolMode !== undefined ? { toolMode: snap.toolMode }
          : existing?.toolMode !== undefined ? { toolMode: existing.toolMode } : {}),
        ...(existing?.deliverable !== undefined ? { deliverable: existing.deliverable } : {}),
        ...(sessionOrigin !== undefined ? { origin: sessionOrigin } : {}),
        ...((replyConv ?? existing?.replyConversation) !== undefined
          ? { replyConversation: replyConv ?? existing?.replyConversation } : {}),
        recordedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      process.stderr.write('[conversation] 会话元信息落盘失败（' + uuid + '）：' + String(err) + '\n');
    }
  }

  /**
   * 主线 deliver 方言叶（messaging-tools send_agent / subagent 行消费面）：
   * 目标 = 本壳 agent（壳内只有 self）→ 构造信封走 receiveEnvelope 全链；
   * outcome 映射：settled→run（LoopRunResult 近似——终稿从账本回放取）、
   * steered→steered、queue→queued、deduped→deduped。
   * 主线 Outcome.result 是完整 LoopRunResult——preview 以终稿文本近似组装
   *（steps/usage 明细归 journal/账本——恒等门口径）。
   */
  async deliver(
    agentId: string,
    inbound: string | LlmMessage,
    options: DeliverOptions = {},
  ): Promise<DeliverOutcome> {
    const content = typeof inbound === 'string' ? inbound : inbound.content;
    // 事件分流（cr-1520 B5）：origin 在场 = 因果机器点火——合成 EventEnvelope；
    // 下方话语路径只处理「某端点对某端点说的」
    if (options.origin !== undefined) {
      // 运行时闸（cr-1889 主闸）：话语词误投事件分流位 = 用户发言静默成事件（context
      // 行、source='event'、判无人）。各消费方自声明的窄接口 origin?: string 编译期
      // 不报，此处 throw 兜底——端点发言走 sender + meta.origin。
      if ((SPEECH_ORIGINS as readonly string[]).includes(options.origin)) {
        throw new Error('deliver：origin 是事件分流位，不收话语词 "' + options.origin + '"——端点发言走 sender + meta: { origin: "direct" }（cr-1889）');
      }
      return this.deliverEvent(agentId, content, options);
    }
    // 话语投递 sender 必填（cr-1889 缺省章退役）：此前缺席猜 'user'——发信点的
    // 遗漏被翻译成「用户直答」。谁在说是发信点的事实，缺席即拒（零信封出站）。
    const sender = options.sender;
    if (sender === undefined) {
      throw new Error('deliver：话语投递缺 sender（谁在说）——端点发言必带 sender（用户 = "user"）；因果机器点火带 origin（事件词，cr-1889）');
    }
    const uuid = options.conversationId ?? pairKey(sender, this.agentId);
    const handle = uuid === this.agentId ? this.agentId : uuid + '~' + this.agentId;
    // 跨壳投递（cr-712 修投递面断点 #3）：目标非本壳 agent——信封经邮局
    // dispatch 到目标壳（宿主 ensureHook 按需拉起），本壳只落自己的出站行
    //（对桶双侧账本各持一份投影）。此前 deliver 不看 to：构造 to=目标 的
    // 信封后直接喂本壳 receiveEnvelope = 发送方自己消费自己——消息只写进
    // 发送方账本并让发送方自己跑一轮，对端壳永远收不到。
    // 子 Agent 目标不经此面（postReply cr-710 同判——子壳端点不在宿主
    // 可达表，任务消息走 subagent 工具的直投分支）。
    if (agentId !== this.agentId) {
      if ((this.ctx.get('subagents', false) as OwnedChildFace | undefined)?.ownsChild?.(agentId) === true) {
        throw new Error('目标 ' + agentId + ' 是本壳子 Agent——子 Agent 任务消息走 subagent 工具（send_agent 的子 Agent 分支）');
      }
      const out: Envelope = {
        uuid,
        requestId: options.requestId ?? 'local-' + crypto.randomUUID(),
        sender,
        to: agentId,
        kind: 'message',
        // sentAt（cr-1485）：发送时刻单源——出站行 timestamp 与对端入站行
        // timestamp 都继承本值（同一事件两域同一时刻，跨域 timestamp 归并不漂移）
        sentAt: Date.now(),
        payload: {
          text: content,
          // 投递方式随信封下发（cr-1542）：决策归对端会话状态机，调用方不手工判忙
          ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
          ...(options.notice === true ? { notice: true } : {}),
          ...(options.replyConversation !== undefined ? { replyConversation: options.replyConversation } : {}),
          ...(options.meta !== undefined ? { meta: options.meta } : {}),
        },
        ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      };
      await this.sendEnvelope(out);
      // 出站行（cr-1485 投递统一契约——恒落）：一切投递方向恒持「发送方
      // 域出站行 + 接收方域入站行」——agent→agent 既有语义、agent→user
      // 同款、user→agent 由 user 桩同款承载（UserStub.send）。无方向特判。
      //   · LLM 回放/计量（foldLlmReplay 单域读 agent 域）得到出站行——
      //     a~user 桶的回放看得到本 agent 的投递（含同桶中途通报：轨迹
      //     tool 对携带参数、出站行携带正文，双份冗余但无害——cr-1344 前
      //     既有形态回归）；
      //   · UI 面（foldViewRecords 全域并读）同键去重：foldUserReplay 两遍
      //     收集 user 域入站行胜、出站行被吞（不双显）；直播帧 showInbound
      //     message_id 在场即弃；mergeHistoryPage 双键兜历史合并；
      //   · notice 路径同样落（出站行兜在投递失败窗口——信封丢失时
      //     发起方账本仍有事实），但不打 delivered 标（IM 白名单封闭集合）。
      //     机制信不走本分支（事件经 deliverEvent，出站行按 context+event 落）。
      // postReply 终稿回信不经此分支（直发 sendEnvelope）——直答终稿无双喂。
      await this.ctx.ledger.deliverRow(uuid, [this.agentId, sender], this.ledgerKindOf(out), {
        role: 'agent',
        content,
        agent_id: sender,
        requestId: out.requestId,
        uuid,
        // timestamp 继承 sentAt（cr-1485）——出站行与对端入站行同刻
        timestamp: out.sentAt,
        // cr-1332：出站投递行打标（IM 白名单词——agent→user 路径被
        // foldUserReplay 去重吞掉不进 UI，保留与 agent⇄agent 出站行同构）。
        // notice 同入站口径不打标（opt-in 封闭集合——回执转投非用户消息本体）。
        ...(options.notice === true ? {} : { delivered: true as const }),
      });
      return { kind: 'sent', handle };
    }
    const env: Envelope = {
      uuid,
      requestId: options.requestId ?? 'local-' + crypto.randomUUID(),
      sender,
      to: agentId,
      kind: 'message',
      payload: {
        text: content,
        ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
        ...(options.notice === true ? { notice: true } : {}),
        ...(options.replyConversation !== undefined ? { replyConversation: options.replyConversation } : {}),
        ...(options.meta !== undefined ? { meta: options.meta } : {}),
      },
      ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
    };
    return this.deliverOutcomeOf(uuid, handle, await this.receiveEnvelope(env, { fresh: true }));
  }

  /**
   * 事件投递（cr-1520 B5）：deliver 方言叶的事件形——跨壳经邮局 / 壳内直喂
   * receiveEnvelope 两条路径合成同一 EventEnvelope（text = content；delivery
   * 进本体字段；payload = meta 透明通道）。缺省会话键 = 自会话对角线（与 timer 唤醒同形）。
   * 跨壳出站行按 context+event 落本域（与对端入站行同形——cr-1485 恒落契约，
   * 不打 delivered 标）。
   */
  private async deliverEvent(agentId: string, content: string, options: DeliverOptions): Promise<DeliverOutcome> {
    const uuid = options.conversationId ?? this.agentId + '~' + this.agentId;
    const handle = uuid === this.agentId ? this.agentId : uuid + '~' + this.agentId;
    const payload: Record<string, unknown> = {
      ...(options.meta !== undefined ? { meta: options.meta } : {}),
      ...(options.display !== undefined ? { display: options.display } : {}),
    };
    const env: EventEnvelope = makeEventEnvelope({
      uuid,
      requestId: options.requestId ?? 'local-' + crypto.randomUUID(),
      to: agentId,
      origin: options.origin!,
      text: content,
      ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
      ...(Object.keys(payload).length > 0 ? { payload } : {}),
      sentAt: Date.now(),
    });
    if (agentId !== this.agentId) {
      if ((this.ctx.get('subagents', false) as OwnedChildFace | undefined)?.ownsChild?.(agentId) === true) {
        throw new Error('目标 ' + agentId + ' 是本壳子 Agent——子 Agent 任务消息走 subagent 工具（send_agent 的子 Agent 分支）');
      }
      await this.sendEnvelope(env);
      await this.ctx.ledger.deliverRow(uuid, [this.agentId, agentId], ledgerKindOf([this.agentId, agentId], uuid), {
        role: 'context',
        source: 'event',
        content,
        agent_id: this.agentId,
        requestId: env.requestId,
        uuid,
        // cr-1565：与对端入站行同形——delivery/origin 随行（出站回显同判据）
        origin: env.origin,
        delivery: deliveryOf(env),
        timestamp: env.sentAt,
      });
      return { kind: 'sent', handle };
    }
    return this.deliverOutcomeOf(uuid, handle, await this.receiveEnvelope(env, { fresh: true }, options.priority === true ? { priority: true } : {}));
  }

  /**
   * deliver 结果映射：settled → run（终稿从账本回放取——settlement 已落）；
   * queued / ledger-only / deduped 各自如实（cr-1634 / cr-1636——前两者曾落 run 分支或并入 queued）。
   */
  private deliverOutcomeOf(uuid: string, handle: string, summary: Awaited<ReturnType<ConversationService['receiveEnvelope']>>): DeliverOutcome {
    if (summary === 'steered') return { kind: 'steered', handle };
    // cr-1634：排队如实回报——此前落到下方 run 分支（空 result + 账本末行当
    // 终稿）：send_agent wait=false 把「已排队」当「已投递并收到对方回复」，
    // reply 字段是对端上一轮终稿。
    if (summary === 'queued') return { kind: 'queued', handle };
    if (summary === 'deduped') return { kind: 'deduped', handle };
    // cr-1636：不唤起的落账如实回报——此前并入 queued（「已入队，对端空闲
    // 即处理」对 silent 便签 / 完成回执是撒谎：没有 run 会来处理它）。
    if (summary === 'ledger-only') return { kind: 'ledgered', handle };
    const rows = this.ctx.ledger.historyFor(uuid);
    const last = rows.at(-1);
    return {
      kind: 'run',
      result: {
        steps: [],
        text: last?.role === 'assistant' ? last.content : '',
        finish: 'completed',
        usage: { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
      },
    };
  }

  /**
   * 子 Agent 完成回执转投（cr-711）：把任务终稿注入**发起会话**（spawn/send
   * 工具调用所在的 user⇄agent 会话），发起会话的续跑轮面向用户、不回投子
   *（否则又是互答）。发起会话键随任务信封往返（payload.replyConversation）；
   * 缺席 = 宿主直调/旧版子壳，无发起地可回——只落账。通知 requestId 由回执
   * requestId 派生，落账幂等门兼任重放去重（重启重投不重复唤醒）。
   *
   * 回执形态（cr-1578）：子 Agent 回执 = **事件信封**（与 job 回执同链
   * ——cr-1520 事件信封 / cr-1565 事件行）：没有发送方（同壳任务 sender =
   * 本壳自身；铸子子壳已退役），落账为 context/event 行、前端渲染为事件
   * 分割行（展开体 = 终稿全文），忙时 steer 并入在途 run（cr-1543：顺手读
   * 回执转发，省一次唤醒；落空转投队列兜底）。此前是 notice 话语信封
   *（sender = 自身）——账本成 agent 消息行、前端当消息渲染。
   * origin 词 = 'job'（cr-1765 修订 cr-1578 的 'subagent'）：'subagent' 是
   * SESSION_ORIGINS 成员（会话来由词——同壳任务 spawn 时固化进 session.json
   * 的身份），回执投到**发起会话**、origin 却取 'subagent' → cr-1377 首见
   * 固化把发起会话钉成任务身份、ToolCall.origin 命中审批门 cr-1394 快照臂
   * ——三层设置链被跳过（用户直发消息亦 fail-closed）。回执的本轮来由与
   * job 完成唤醒同性质（后台工作完成 → 唤醒发起会话），取同词。
   * 对等 Agent 回执（fromChild=false）维持话语 notice：它有真实说话人
   *（agent_id 归属）且带防自激引导，是会话发言而非机制事件。
   *
   * 回执头（cr-2011）：`[子 Agent <身份> <收束态>]`——同壳任务 sender = 本壳自身（此前头部恒为父
   * Agent 自己的 id，多子并行时分不出谁是谁），身份改取快照 name（executor 角色名 / 自定义名）· 会话
   * uuid（续聊 / 取终稿的句柄），无名则只出 uuid；存量跨壳形态（sender = 子 Agent id，对桶键不是
   * 会话句柄）沿用 sender。收束态取 RUN_FINISH_LABEL（与入向结束通知同表）——非 completed 的 run
   * 不再一律写成「完成」。
   */
  private async notifyCompletion(env: Envelope, text: string, fromChild: boolean, runId?: string, finish?: RunFinish): Promise<void> {
    const target = replyConversationOf(env);
    if (target === undefined) return;
    const requestId = 'subagent-done-' + env.requestId;
    if (this.ctx.ledger.hasInboundRow(target, requestId)) return; // 已投过（重放）
    // cr-1970 验收跟进 M1：挂票子的完成通知归一到票——该 run 在票上追加过 update 时，subagents 行已在
    // loop/after-run 投「收束态」（不带终稿；全文走 subagents({subagent_id})），此处不再叠一份带终稿的回执
    //（此前双份、闲时两次拉起）。只有同壳任务回执路径（带 runId）查；subagents 行 use-time 软取——缺席即现状。
    if (fromChild && runId !== undefined) {
      const subagents = this.ctx.get('subagents', false) as { ticketUpdateNotified?(conversationId: string, runId: string): boolean } | undefined;
      if (subagents?.ticketUpdateNotified?.(env.uuid, runId) === true) return;
    }
    if (fromChild) {
      const inProcess = env.sender === this.agentId;
      const name = inProcess ? this.readSessionSnapshot(env.uuid)?.name : undefined;
      const who = !inProcess ? env.sender
        : name !== undefined && name !== env.uuid ? name + ' · ' + env.uuid : env.uuid;
      const settled = finish === undefined || finish === 'completed' ? '完成' : RUN_FINISH_LABEL[finish];
      const notice = '[子 Agent ' + who + ' ' + settled + ']' + (text.trim() === '' ? '（无文本终稿）' : '\n' + text);
      try {
        await this.receiveEnvelope(makeEventEnvelope({
          uuid: target,
          requestId,
          to: this.agentId,
          origin: 'job',
          delivery: 'steer',
          text: notice,
          sentAt: Date.now(),
        }), { fresh: true });
      } catch (err) {
        process.stderr.write('[shell] 子 Agent 完成回执转投失败（' + target + '）：' + String(err) + '\n');
      }
      return;
    }
    const label = 'Agent ' + env.sender + ' 回复';
    // 防自激引导（cr-1317，对等 Agent 委托回执）：对方是长期实体，回执
    // 到达即本轮协作可自然收束——唤醒发起方只为呈递结果，缺「何时停」判据时
    // LLM 有消息必回，成无终止往返（2026-11-25 admin⇄mathematician 实证）。
    // 终止判据只依赖本引导（cr-1542：防自激预算 budget 已退役——它对回声链
    // 本就不提供保护）。子 Agent 回执走上事件分支，不经此处。
    const guide = '[引导 防自激] 以上是对方对你上一条消息的终稿回执，不是新任务。'
      + '无未决事项即视为本轮完成——不要仅为「回应」而再发消息；'
      + '确需继续时才复信，且一轮内把话说完，避免多轮往返。\n';
    const notice = '[' + label + ']\n' + guide + (text.trim() === '' ? '（无文本终稿）' : text);
    try {
      await this.deliver(this.agentId, notice, {
        sender: env.sender,
        conversationId: target,
        replyTo: 'user',
        requestId,
        notice: true,
        // 对等 Agent 的回执是它的话语（cr-1889 发信点显式）：本轮为何存在 = 对端
        // 端点直接发言；缺席会被 loop 盖 mechanism 判无人
        meta: { origin: 'direct' },
      });
    } catch (err) {
      process.stderr.write('[shell] 子 Agent 完成回执转投失败（' + target + '）：' + String(err) + '\n');
    }
  }

  /** 驱动一轮 run（plan = run）或注入活跃 run（plan = steer）。
   * 返回 true = steer 注入成功（run 仍在途）；false = run 已收束。
   *
   * busy 收口不变式（cr-549）：plan 占门后的一切异常路径（config 重读/
   * 落账失败/loop 抛错）都不得泄漏 busy——异常向上抛的同时 finally 清门。
   * 链跑循环「收束即重占门」：runSettled 清门后取批 + 落行 + 同步 runStarted
   * 重占——窗口内并发入站见空闲会自己 plan=run 占门（runStarted 对 currentRun
   * 为 null 的门不抛，两者之一胜出；cr-1543 合并消费把出队改成批量，窗口形态
   * 与单条时代相同）。 */
  /**
   * 运行模型引用（agent.model → 全局池默认连接回落；cr-561 根因修复）。
   *
   * 此前是 `config.model ?? 'mock'`：mock provider 只在 --mock-provider 时注册，
   * 正式宿主上每个 model 为 null 的 agent（旧数据根导入的 33 个全是 null）都会
   * 以「未知模型 mock」收束——空终稿 + finish=error，前端零反馈，看起来就是
   * 「消息发出去没反应」。回落口径与主线单源一致：poolFallbackRef（provider
   * 显式 → 该连接默认模型；未声明 → 全局默认连接）。
   */
  private modelRefOf(config: AgentConfig): { provider?: string; model: string } {
    const direct = typeof config.model === 'string' && config.model !== '' ? config.model : undefined;
    const declared = typeof config.provider === 'string' && config.provider !== '' ? config.provider : undefined;
    // 显式模型优先；'mock' 例外——它只可能是占位（真 mock 场景由 --mock-provider 兜）
    if (direct !== undefined && direct !== 'mock') {
      return { ...(declared !== undefined ? { provider: declared } : {}), model: direct };
    }
    const fallback = poolFallbackRef(this.readPoolConfig(), declared);
    if (fallback !== undefined) return { provider: declared ?? fallback.provider, model: fallback.model };
    return { ...(declared !== undefined ? { provider: declared } : {}), model: direct ?? 'mock' };
  }

  /**
   * run 生效模型（cr-1633）：信封显式 model > 会话模型（conv-settings——用户在
   * 该会话选定的模型。宿主发信合并点〔web-api send：显式入参 > conv-settings〕
   * 已把它并入用户信封的显式位；事件信封无 model 位、存量 / agent 发的话语
   * 信封也可能缺席——此前恒落末档 Agent 默认：restart_shell 续跑轮（「按终稿
   * 继续」）由另一档模型执行，且与用户轮交替逐轮触发快照 ③ 重算〔指纹 model
   * 域变〕）> 会话快照 / Agent 配置 + 池回落（effectiveModelRef）。
   * 会话模型读 effective（cr-1083 conv-scope：无人桶恒 {}——自会话 / 任务
   * 会话的残留值不压 Agent 配置）；垫片缺席（单测最小树）= 无会话模型。
   */
  private runModelRefOf(conversationId: string, config: AgentConfig, override: string | undefined): { provider?: string; model: string } {
    const sessionModel = override !== undefined && override !== ''
      ? override
      : (this.ctx.get('convSettings', false) as { effective(id: string): Record<string, string> } | undefined)
        ?.effective(conversationId).model;
    return this.effectiveModelRef(config, sessionModel);
  }

  /**
   * 生效模型引用：信封显式覆盖优先（deliver 合并点产物——显式入参 >
   * conv-settings 存储，cr-565），缺省回 agent 配置 + 池默认连接回落。
   * 覆盖 = 'name@model' 或裸模型名（splitModelRef 单源拆分——裸名不带
   * provider，由 llm 注册面按模型名路由，与主线 router 边界同义）。
   */
  private effectiveModelRef(config: AgentConfig, override: string | undefined): { provider?: string; model: string } {
    if (override !== undefined && override !== '') {
      const ref = splitModelRef(override);
      return ref.provider !== undefined ? { provider: ref.provider, model: ref.model } : { model: ref.model };
    }
    return this.modelRefOf(config);
  }

  /**
   * 会话的生效模型读面（cr-1876）：归档行按模型解析上下文窗口（预算钳位）——与
   * driveRun 的 run 生效模型同一求值点（会话模型 conv-settings > 会话 effective
   * 配置 + 池回落），只是不含话语信封的逐信显式 model 覆盖（API 调用方专属位；
   * 归档预算按会话常态模型计，逐信覆盖的 400 学习会归到会话模型——已知偏差）。
   * 公开方法：消费方 soft-get 本服务调用（archive 行）。
   */
  modelRefFor(conversationId: string): { provider?: string; model: string } {
    return this.runModelRefOf(conversationId, this.effectiveConfigOf(this.readConfig(), conversationId), undefined);
  }

  /** 数据根全局 config.json 的 llmProviders 节（池回落入参；缺席/坏文件 → undefined） */
  private readPoolConfig(): Record<string, unknown> | undefined {
    try {
      const cfg = JSON.parse(readFileSync(path.join(this.dataRoot, 'config.json'), 'utf-8')) as Record<string, unknown>;
      const pool = cfg.llmProviders;
      return pool !== null && typeof pool === 'object' && !Array.isArray(pool) ? (pool as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  private async driveRun(uuid: string, env: AnyEnvelope, plan: DeliverPlan, initialResume?: RunResume, merged: AnyEnvelope[] = []): Promise<'steered' | 'settled' | 'queued'> {
    if (plan.action === 'steer') {
      // steer：注入活跃 run（主线 loop Service 方法——runAddress 词汇）
      const handle = this.steerHandle(uuid);
      // cr-1278：插话携带的附件随 LlmMessage 进模型（回放由 inject 消费点落账承接）
      const steerAttachments = this.attachmentsOf(env);
      // cr-1565：事件信封 steer 并入——injectSource = origin 词（timer / job /
      // mechanism…），落账 inject 行与直播注入卡据此成卡（此前缺省落 'steer'，
      // 卡标题退化成通知全文）；话语信封（用户插话 / agent 委托）维持缺省词。
      // cr-1579：事件信封 steer 并入 → injectSource 用**通道词 'event'**、成因词走
      // origin（cr-1565 原先把 origin 词塞进 injectSource，前端事件行判据 source='event'
      // 永远不成立 → 事件行渲染成未知注入卡；subagent 回执实测）。
      const eventMeta = isEventEnvelope(env)
        ? { injectSource: 'event', origin: env.origin }
        : undefined;
      const injected = this.ctx.agentLoop.steer(handle, {
        role: 'user',
        content: this.textOf(env),
        ...(steerAttachments !== undefined ? { attachments: steerAttachments } : {}),
      }, { ...this.senderMetaOf(env), requestId: env.requestId }, eventMeta);
      if (injected) {
        // cr-1251：落账归 ac-ledger（消费点统一落账——loop/inject-consumed）。
        // 崩溃安全：不进机器队列（收束链跑不消费）；inbox durable 标记已在
        // receiveEnvelope 决策点预写（cr-1630），消费点落账后壳侧对账即清；
        // 壳死于窗口内 → 下代 boot 重投为独立 run。
        return 'steered';
      }
      // steer 落空（cr-627 语义在 per-门下收敛，cr-746）：本会话活跃 run
      // 收束封口后迟到（busy 判定已 per-门——不再有「活跃 run 属其他会话」
      // 形态；跨会话信在自己门是空闲，plan 恒为 run）。转投：本会话 turnQueue
      // 补入队尾，当前 run 收束点链跑消费；inbox durable 标记已在
      // receiveEnvelope 决策点预写（cr-1630——此前「先落账后打标记」）。
      // cr-713：入站行在转投点补落（steer 分支不再预落）——队信消费靠
      // historyMessagesFor 复读当前消息，行缺席 = 模型失明当前消息。
      // cr-1588/cr-1591：送达时刻——本行在 run 收束封口后的异步窗口内补落
      //（timestamp = 发言时刻，早于在途 run 终稿落账），且行先落、后续消费点
      // 被 hasInboundRow 短路永不补标：不带则读面按发言时刻把它排到在途 run
      // 的终稿之前。
      const text = this.textOf(env);
      await this.ctx.ledger.deliverRow(uuid, this.rosterOf(env), this.ledgerKindOf(env), { ...this.inboundRowOf(env, text), deliveredAt: Date.now() });
      this.machineFor(uuid).requeue({
        requestId: env.requestId,
        conversationId: uuid,
        preview: this.textOf(env),
        sender: this.queueSenderOf(env),
        source: this.sourceOf(env),
      });
      this.emitQueueChanged(uuid);
      return 'queued';
    }
    // run：串行化门 + 全量 loop 真身（signal = stop 中止面——ADR-2 步边界检查）。
    // config 读取移入 try（cr-549）：plan 已占门，读取 throw 需经 finally 清门
    // ——此前 throw 在 try 外，busy 泄漏（idle 探针恒忙）。
    const abort = new AbortController();
    let runId = '';
    let restartNow = false;
    // 合并消费（cr-1543）：与驱动信封同组一并出队的信封——行已落、historyMessagesFor
    // 天然复读，run meta 把 inboundRequestId 并成复数键（配对表一次 run 绑 N 条）
    let mergedEnv: AnyEnvelope[] = merged;
    // 续跑态（cr-667，A1）：首 run 用恢复面传入的前缀；链跑每轮按新信封
    // 重取（幂等——defer run 悬置/队列消费下轮续跑两形态共用）。
    let resume = initialResume ?? null;
    const machine = this.machineFor(uuid);
    try {
      // 首信封元信息先落快照（cr-1906）：下方合成面读的是会话快照，而快照的跨壳
      // 来源是 recordSessionOrigin（首信封 meta → session.json）。同壳任务在 spawn
      // 时已写（spawnInProcess 投递前 writeSessionSnapshot），但宿主侧等价链发起的
      // 会话（inbound dispatchNew）只登记 meta/sessions——壳侧快照要
      // 到这里才诞生。此前落盘点只在循环内、晚于合成：这类会话的**首个 run**（恰是
      // 派活那一轮）读到空快照，模板 model / tools / toolMode 全部落空、回落 Agent
      // 配置（approval 未见症状——权限门在工具调用时才读，届时已落盘）。
      this.recordSessionOrigin(uuid, env);
      // 会话级快照合成（cr-1380 A1）：rows / model 按会话快照覆写——
      // llmToolFace / effectiveModelRef 吃合成 config 即收窄；system 走
      // effectiveSystemOf（需 overridden 标记驱动 PERSONA 静音，不并入）。
      // 快照在 run 期间不变（spawn 时写死），链跑各轮不重算。
      const config = this.effectiveConfigOf(this.readConfig(), uuid);
      runId = 'run-' + env.requestId;
      machine.runStarted(runId);
      this.activeRuns.set(this.gateKey(uuid), { conversationId: uuid, startedAt: Date.now(), abort });
      if (resume !== null) {
        // A2 标注（事件归位：观察通知 emit——boot 旁带转发链既有消费面）
        this.ctx.emit('session/context-injected', uuid, this.agentId, { source: 'resume', label: '上一轮被中断，已原地续跑', injectionId: 'resume-' + runId });
        // cr-1111 resume 收编:生命周期事实落账(context 行,source='resume')
        // ——刷新后 UI 可恢复;回放档 = none(机制词集,从未进入过模型消息数组)
        await this.ctx.ledger.deliverRow(uuid, [this.agentId], 'user', {
          role: 'context', source: 'resume', content: '上一轮被中断，已原地续跑',
          label: '上一轮被中断，已原地续跑', // cr-1111 复查:label 数据面随行(与直播帧同形)——缺席时 UI 回落 source 词
          agent_id: this.agentId, requestId: 'resume-' + runId, uuid,
        });
      }
      for (;;) {
        // 在途标记（cr-639 at-least-once）已在 receiveEnvelope / receiveEvent
        // 决策点预写（cr-1630）、收束即清——壳被硬杀（无 restart 回队面：外部
        // 杀进程/崩溃）时在途信不再随进程蒸发，下代 boot recoverPendingInbox
        // 重投续跑（run 7vmy 实锤：interrupted 收束后无重投，消息整轮丢失）。
        // 链跑每轮同理：出队不清标记（takeQueuedBatch 非破坏性——cr-1630），
        // 标记从入队起一直在盘，收束清整批。事件信封恒 durable（cr-1520）。
        // run 装配覆盖面（cr-1520）：话语信封携 model/access 覆盖；事件信封无此
        // 两位（节律归因果机器；模型取会话模型——下方 runModelRefOf，cr-1633）——传空对象（≠ null：null 是干跑）
        const overrides: RunOverrides = isEventEnvelope(env) ? {} : env;
        // run 生效模型单点求值（cr-1633）：快照对账与 run 请求同引本值
        //（红线：快照指纹 model ≡ request.model）。
        const modelRef = this.runModelRefOf(uuid, config, overrides.model);
        // cr-888 singles 前缀快照对账（②diff 在 run 入口、history 派生之前）：
        // 变化通知行先落账——本 run messages 复读即自带（无需 splice 注入）。
        let frozen: FrozenPromptSection[] | undefined;
        if (this.isSingles(uuid)) {
          // cr-2041：对账先于物化——section prepares（host-face 契约对账重建代理工具 /
          // 远程段）此前只在 run() 入口跑，晚于本处物化：壳重启后首 run 冻结的是契约
          // 缓存里的旧面，对账紧接着在 run() 内换面，下一 run（常是 inbox 补投的压缩轮）
          // ③ 自愈 = 一次冷前缀。先跑 prepares 再物化，冻结的面恒为对账后的面；超时
          // 放行语义不变（宿主离线仍走 ③ 自愈兜底）。
          await this.ctx.agentLoop.prepareSections();
          frozen = await this.syncPrefixSnapshot(uuid, config, modelRef, overrides, runId);
        }
        // run 有效档位单次求值（cr-947：信封 ?? 会话键——装配与下文同源）
        const runAccess = this.effectiveAccessOfEnv(uuid, overrides);
        // 上下文单源 = 账本（cr-639/658）：轨迹读面——含各 run 的
        // assistant/tool 协议对（tool_calls + 结果），不再对既往工具工作
        // 失明。receiveEnvelope 已 deliverRow 落了本条 user 行（recovered
        // 重投时行也早已在盘）——复读即含当前消息，再 append 同文本 = 模型
        // 每轮收双份当前消息（01a16af1 probe 实锤）。链跑循环每轮顶复读
        // history，队信消费同理自带行（busy-steer 直注消息无入站行——
        // cr-713 记录归 inject 行，轨迹读面自带）。
        // cr-1101：排除本 run 在途轨迹——孤儿 run 回放 + resume 前缀各管
        // 一半（回放管其他 run 事实，resume 管本 run 前缀），轮间重派生无双喂
        const history = this.ctx.ledger.historyMessagesFor(uuid, { excludeRun: runId });
        // 机制标记透明通道贯通（cr-1050）：deliver options.meta 经信封
        // payload 携带，随本请求进 loop/after-run 等订阅面——主线
        // router.send 半边同语义（goal-round 轮次记账消费此键）。链跑轮
        // 各取当轮信封（env 在循环中被重赋值）。
        const meta = this.runMetaOf(env, mergedEnv);
        // cr-1367 B3.2：信封元信息落盘（origin / replyConversation 随 session）——
        // 后续轮次与跨重启读面同源（幂等，首见固化）。首轮与 run 入口的调用重合
        //（cr-1906：入口先落——合成面要读）；链跑后续轮的信封在此落（toolsOverride
        // 跟随每封信）。
        this.recordSessionOrigin(uuid, env);
        // 本轮成因（cr-1238 B5；cr-1377 分离两维；cr-1889 压顶撤销）：
        //   run 成因 = 触发本轮的那台机器（timer/archive/goal/direct…），记账
        //   进 run-end 行。**不读 session.json**——那是会话身份（cr-1375 §1.3：
        //   存量会话续机制信即被钉成机制身份）；此前 `sessionOrigin ?? runOrigin`
        //   让会话身份压过来由（任务会话里运营者说话被记成 task——H1），现两维各走各位。
        //   事件信封（cr-1520）：origin 是信封本体字段——直通；话语信封：
        //   payload.meta.origin（发信点显式），缺席 = undefined（不猜，loop 最后防线
        //   盖 mechanism + warn——fail-closed）。
        const runOrigin = this.runOriginOf(env);
        const source = this.sourceOf(env);
        // 会话身份（只对会话来由词有意义；存量/机制轮首信 = 未知；存量 'viewer' 读侧归一）
        const sessionMeta = this.readSessionSnapshot(uuid);
        const sessionOrigin = sessionOriginOf(sessionMeta?.origin);
        // per-session system 覆写（cr-1368 B4.2）：本会话有元信息覆写 → 替换
        // config.system 作 CALLER 前缀段，并经 request.meta 标记静音 PERSONA 段
        const effSystem = this.effectiveSystemOf(config, uuid);
        // 投递要求槽派生（cr-1931 §四——与 sessionOrigin / run meta 同作用域）：机制信封
        // 显式带 meta.deliverable {kind, via, stop}（archive 整理轮 stop:true）；任务会话按会话身份
        // 派生 {kind:'result', via:'submit'}——并入 rows（可见性经 discover 读同一份 meta，与载体守卫同源）。
        // 三源序：本轮信封显式（机制轮）> 会话级快照契约（reception worker 首信固化，cr-1932）
        // > 会话身份派生（任务 / 子 Agent 会话）；kind / via 词形校验与载体 discover / 守卫同一份
        //（ac-agent-loop deliverableOf——脏值当缺席，空 kind 不算声明；账本读侧同规则）。
        // stop 缺省 false（cr-1949：登记 + 工具结果引导收束；此前缺省 true 提交即停——真机实证
        // 模型把 submit 当普通工具、想好的补充随 run 收束蒸发）：只有信封显式 stop:true 才停
        //（机制轮一报了之）；快照与身份派生都不带 stop → loop 按缺省登记
        const declaredRaw = (meta?.deliverable ?? null) as { stop?: unknown } | null;
        const declared = deliverableOf(declaredRaw);
        const deliverable: RunDeliverable | undefined = declared !== undefined
          ? { ...declared, ...(declaredRaw?.stop === true ? { stop: true } : {}) }
          : sessionMeta?.deliverable !== undefined ? { ...sessionMeta.deliverable }
          : sessionOrigin === 'task' || sessionOrigin === 'subagent' ? { kind: 'result', via: 'submit' } : undefined;

        // 空 meta 不进请求：面上下文 meta 缺席 = 估算面同形（discover 读 f.meta 即知无 run 事实）
        const runMeta = {
          ...(meta ?? {}),
          ...(effSystem.overridden ? { systemOverride: true } : {}),
          ...(deliverable !== undefined ? { deliverable } : {}),
        };
        const runMetaOf = Object.keys(runMeta).length > 0 ? runMeta : undefined;
        // 冻结前缀 = 无 run 事实的基线（snapshotRequest 不带 meta，指纹亦无 meta 维度）。带载体契约的机制轮
        //（archive 整理轮 meta.deliverable.via=session_digest）同样吃冻结段——system 字节与基线轮完全一致，
        // KV cache 前缀命中。基线 SDK 索引不含载体（载体按 run meta 进 discover 面，cr-1932）：可见性由机制
        // 自己的入站指令承担（cr-1942：归档请求行正文写明载体名与调用方式——请求行是 history 内本轮指令，
        // 模型直接可见）；校验面（run_code validateInvoke / 载体守卫）按 call.meta 现算、载体可达。
        // 此前（cr-1938）契约轮 frozen=undefined 整段现场求值：实测整理轮 cacheHit=0 vs 前轮 11.7K——system 在
        // history 之前，改 system 任一字节 = 其后整段 history 缓存一并失效，每次归档多付一次 ~15K 全价前缀。
        // cr-1951：tools 数组同理——tc-base 面的载体（discover 按 run meta 进面）不进 request.tools、拆进延迟面经
        // invoke 按名可达（llmFace）；此前整理轮 tools 多一项 session_digest，与 system 同在 history 之前序列化，
        // 整段前缀同样失效（cr-1942 只稳住了 system 这一半）。

        // cr-1643 乙 §3.5 回放步：续跑事件（origin=interaction，meta.approval 在场）
        // → run 第 0 步按批准记录原样执行被中断的调用。续跑（resume 非空——cr-667
        // 原地续跑）不重传：已提交的回放步在前缀里，重传会二次兑现（I4）。
        const approvalReplay = resume === null && meta?.approval !== undefined && Array.isArray((meta.approval as { items?: unknown }).items)
          ? (meta.approval as { items: Array<{ id: string; tool: string; args: Record<string, unknown>; toolCallId: string; scope?: unknown }> }).items.map((it) => ({ name: it.tool, args: it.args, approvalOf: it.id }))
          : undefined;
        // 续跑前缀（cr-667）：中断 run 无终稿行 → history 天然不含其轨迹，
        // 拼接无双计；maxSteps 按剩余额度（已用尽 → 1 步收尾轮逼收束）。
        // 请求对象先组装（cr-1889：settle 入账读 loop 入口定值后的 request.origin——
        // 话语缺席经最后防线盖 mechanism，与 run-end 行同源）
        // 本轮 LLM 工具面（cr-1951 两层：tools 进 request.tools 保 KV 前缀；deferred 经 invoke 按名可达）
        const llmFace = this.llmToolFace(config, uuid, { meta: runMetaOf });
        const runRequest: LoopRunRequest = {
          runId,
          agent: this.agentId,
          ...modelRef,
          ...(effSystem.system !== undefined ? { system: effSystem.system } : {}),
          tools: llmFace.tools,
          ...(llmFace.deferred.length > 0 ? { deferred: llmFace.deferred } : {}),
          // cr-888：快照段集在场 = singles 冻结装配面（run() 入口跳过注册面求值）
          ...(frozen !== undefined ? { frozenSections: frozen } : {}),
          ...(config.maxSteps !== undefined && config.maxSteps > 0
            ? { maxSteps: resume !== null ? Math.max(1, config.maxSteps - resume.committedSteps) : config.maxSteps }
            : {}),
          // cr-1804：续跑段步序续接（存量最大步 + 1）——同 runId 内 stepId 不撞
          ...(resume !== null ? { stepBase: resume.stepBase } : {}),
          // 事件信封无 sender（cr-1520）：LoopRunRequest.sender 缺席、source='event'
          ...this.senderMetaOf(env),
          source,
          conversationId: uuid,
          // 本轮来由（cr-1889 压顶撤销）：只答「本轮为何存在」——话语缺席不再盖
          // viewer，透传 undefined 由 loop 最后防线盖 mechanism + warn（fail-closed）
          ...(runOrigin !== undefined ? { origin: runOrigin } : {}),
          // 会话身份（cr-1889 透传位）：门臂选择 / 可达判定 / auto-title 读它，
          // 不再压进 origin
          ...(sessionOrigin !== undefined ? { sessionOrigin } : {}),
          // 机制标记透明通道贯通（cr-1050）：deliver options.meta 经信封
          // payload 携带，随本请求进 loop/after-run 等订阅面——主线
          // router.send 半边同语义（goal-round 轮次记账消费此键）。
          // cr-1368：systemOverride 并入（per-session 覆写 → PERSONA 段静音）。
          ...(runMetaOf !== undefined ? { meta: runMetaOf } : {}),
          ...(deliverable !== undefined ? { deliverable } : {}),
          messages: resume !== null ? [...history, ...resume.messages] : history,
          // run 安全档位（cr-626/cr-947）：信封 access ?? conv-settings 会话
          // access 合成（主线 deliver 边界已做只升不降与 sanitize——壳侧信封
          // 值即终值；无信封档位时按会话键补齐，每步装配进 ToolCall.access）。
          ...(runAccess !== undefined ? { access: runAccess } : {}),
          ...(approvalReplay !== undefined ? { replay: approvalReplay } : {}),
          signal: abort.signal,
        };
        const result = await this.ctx.agentLoop.run(runRequest);
        // settle（终稿 + journal-settled；error 文本如实入账）
        // 收束词原样入账（cr-1616）：run 为何停下是事实，任务成没成由判定者读终稿判断——
        // 此前在此并成三词，max-steps / veto 落盘即成 completed、无从分辨
        const finish = result.finish;
        if (finish === 'error') process.stderr.write('[conversation] run 以 error 收束（' + runId + '）：' + (result.error ?? '无错误文本') + '\n');
        // cr-1251：收束兜底落账退役——sealed 后到达的 steer 永不被消费
        //（消息没进模型数组 = 不落账，无消费点语义如实）；inbox durable
        // 仍在，下代 boot 重投为独立 run，消息不丢。
        // 终稿时刻单源（cr-1552）：同一值既作本域终稿行 timestamp、又作回信
        // sentAt——两域行 timestamp 恒等（cr-1485「同一事件两域同一时刻」的精确落实）。
        // 此前终稿行由 writer 取 now、回信在 postReply 再取 now，满载下两者
        // 可差十几毫秒；user 域出站行（send 时刻）夹在这段差里就把归并序
        // 翻转（答一排到第二问之后——e2e-user 满载复现）。
        const finalMs = Date.now();
        // 投递契约的账本形状（RunDeliverableFacts：loop 的 carrierAbsent 并入 deliverable）——run-end 行
        // 回声与任务回执标注取同一份事实（cr-1939：回执判读改走 runDeliveryStateOf，不再自判）
        const deliverableFacts: RunDeliverableFacts | undefined = result.deliverable === undefined ? undefined : {
          kind: result.deliverable.kind,
          ...(result.deliverable.via !== undefined ? { via: result.deliverable.via } : {}),
          ...(result.carrierAbsent === true ? { carrierAbsent: true } : {}),
        };
        await this.ctx.ledger.settleRun(uuid, this.rosterOf(env), this.ledgerKindOf(env), {
          role: 'agent',
          content: result.text,
          agent_id: this.agentId,
          requestId: 'reply-' + env.requestId,
          uuid,
          run: runId,
          timestamp: finalMs,
          // run 墙钟耗时（cr-772）：终稿行持久锚——历史链栏「用时」段取源
          ...(result.wallMs !== undefined ? { runMs: result.wallMs } : {}),
          // cr-1332：终稿行打标（delivered:'final' 独特值——用户裁决便于观察）。
          // cr-1889 判据改读说话人与回信目标（origin 不再兼答「有人吗」）：终稿 =
          // 对人的回信——本轮是用户在说（source=user）/ 回信目标显式是 user（对等
          // Agent 回执转投发起会话、作答重放：sender 是 Agent 但回信投 user）/
          // 交互成因（interaction：ask 答复 / 审批续跑，终稿呈现在用户会话）。
          // 机制成因与 Agent 委托轮不打（修 H3；宁漏不误，缺标会话回退排除法兜底）。
          ...(source === 'user' || runOrigin === 'interaction' || replyTargetOf(env, this.agentId) === 'user'
            ? { delivered: 'final' as const } : {}),
          // cr-1477：error 文本落盘兜底——run-end 行的 errorMessage 缺席
          // 会让投影帧无 error 字段（前端 errText(undefined) 归裸 undefined）；
          // 与同函数 failText 的 ?? '未知错误' 口径对齐。writer 的 context/
          // error 行自带兜底，此为 run-end 行的对应面。
          // cr-1544：合并消费批的入站信 id 集（驱动 + 合并——cr-1543）随 run-end
          // 落账（writer 侧仅 N≥2 落键）：读侧投影终稿行 mergedCount，前端链栏
          // 「合并回复 N 条」标注
          // cr-1618：驱动信封 id 随 run-end 落账——入向通道收束兜底匹配键（veto 不发
          // run-started 帧，派活条目绑不上 run；收束帧带它即按它命中）
        }, runId, finish, {
          ...(finish === 'error' ? { errorMessage: result.error || '未知错误' } : {}),
          origin: runRequest.origin, // loop 入口最后防线已定值（话语缺席 = mechanism）
          ...(mergedEnv.length > 0 ? { inboundRequestIds: [env.requestId, ...mergedEnv.map((m) => m.requestId)] } : {}),
          envelopeId: env.requestId,
          // cr-1619：中断原因入账（循环 interruptReason 原样）——读侧据此分辨「谁停的」；
          // 此前只有 finish=interrupted 一个词
          ...(result.interruptReason !== undefined ? { interruptReason: result.interruptReason } : {}),
          // cr-1918：显式提交随 run-end 落盘（读面判「已提交 / 未确认」）
          ...(result.submission !== undefined ? { submission: result.submission } : {}),
          // cr-1931：投递契约回声 + 载体缺席态——机制读 run-end 行判五态
          ...(deliverableFacts !== undefined ? { deliverable: deliverableFacts } : {}),

        });
        // 在途标记收束即清（cr-639）：run 已 settle = 消息已消费。此后任何
        // 失败（postReply 断链等）不重跑整轮——run 锚缺口归 cr-628
        // anchorableRuns boot 补投面，不归消息重投面。合并批一并清（cr-1630：
        // 出队不再清 durable，批内合并信的标记从入队起一直在盘，至此才清）。
        this.ctx.ledger.inboxClear(uuid, env.requestId);
        for (const m of mergedEnv) this.ctx.ledger.inboxClear(uuid, m.requestId);
        this.noteSettled(runId, uuid, finish); // cr-748 收束尾巴（对账面）
        // run 收束通知（cr-591）随 cr-976 B 案退役：前端收敛信号 = run-end
        // 行 durable 落盘（ledger/event-appended 投影 run/settled 帧——与
        // 本 settle 同一因果，E-2 根治）；瞬态通知事件不再双发。
        // 终稿回复投递（R-2：终稿回复 = 一次普通 send——恒投回 sender；
        // user 回信经邮局 local 通道到 user 壳桩，跨壳回信投 sender 端点）。
        // user run 恒投（cr-628）：interrupted/error 收束常无终稿文本，此前
        // 空文本跳过 postReply → user 账本永无 run 键行 → 刷新后整个 run
        //（含 journal steps）从前端蒸发。空文本也投——run 键行是读侧联查
        // 的唯一锚点；跨壳 agent 收信人维持非空才投（空回信对端无消费面）。
        // 回信目标 = replyTo ?? sender（cr-638：sender 与回信目标分离——
        // late-reply 重放 sender=owner 保账本投影，终稿仍回 user）；
        // 目标 = 自身（回环）→ null，不投。
        const replyTo = replyTargetOf(env, this.agentId);
        // 同壳任务完成回执面（cr-1576）：sender = 本壳自身（cr-1396 E2 单形态），
        // replyTargetOf 的自回环防线（cr-638）使其没有回信面——回执由本壳直投
        // 发起会话（下方）。判据 = 任务信封带 replyConversation 且无回信目标；
        // sync / waitMs 调用不带该键（结果由工具返回值交付，不二次通知——cr-711 同规则）。
        const taskNotice = replyTo === null && !isEventEnvelope(env) && replyConversationOf(env) !== undefined;
        // 失败文案（cr-712）：error 收束常无终稿文本——跨壳 Agent 收信人
        // 此前被空文本跳过 = 发起方永远不知道委托失败。error 且收信方是
        // Agent 时合成失败文案随回信（user 收信人维持空文本 run 键行语义）。
        // 同壳任务回执同列（cr-1576）：此前 error 收束静默——父会话零回执，
        // 分不清「还在跑」与「已崩」（2026-12-03 调研任务 LLM 超时实证）。
        const agentRecipient = (replyTo !== null && replyTo !== 'user') || taskNotice;
        const failText = finish === 'error' && agentRecipient
          ? '[执行失败：' + (result.error ?? '未知错误') + ']'
          : '';
        const replyText = result.text !== '' ? result.text : failText;
        if (replyTo !== null && this.postOfficeAddress !== undefined && (replyText !== '' || replyTo === 'user')) {
          await this.postReply(replyTo, uuid, replyText, env, runId, result.wallMs, finalMs);
        }
        // 同壳任务回执直投（cr-1576）：与跨壳 completion 标记链同归 notifyCompletion
        //（requestId 幂等门 + busy 排队 + replyTo:'user' 面向用户不回投）。空文本不投，
        // 与跨壳 agent 收信人口径一致（interrupted 无文案 = 无可告知事实）。
        if (taskNotice && replyText !== '' && !isEventEnvelope(env)) {
          // cr-1918 / cr-1931：带投递契约的任务回执按投递态标注（父 Agent 读文本即知
          // 「已确认 / 受阻 / 未提交 / 无提交面」）；cr-1939：判读走 runDeliveryStateOf 单点——
          // 壳侧此前自判四态文案，与账本五态读面口径分叉；载体缺席（载体行未装）与未提交分两态
          const submitNote = deliveryNoteOf(runDeliveryStateOf({ deliverable: deliverableFacts, submission: result.submission }));
          await this.notifyCompletion(env, submitNote + replyText, true, runId, finish);
        }
        // peer 代答桥回投（cr-1366）：本会话登记了 opened 提问 → 本次终稿即代答
        // 答案。独立于 postReply 的邮局门（deliver() 双层会合本身无邮局也能投）。
        if (replyText !== '') await this.replyPeerBridge(uuid, replyText);
        // 群成员流未发言自注（cr-1558）：群广播入站的 run 说了话却没调 send_group
        //——那些话没进群（cr-1547 终稿不进群账本），但终稿行已落自己域，下一轮
        // 回放就是「我说过」的假事实。投一封事件信纠正认知。cr-1894：投递方式
        // silent → queue——silent 只贴便签、要等下一封信（可能是几小时后的群消息）
        // 才被读到，模型届时才补发一句早已过时的话；queue 在收束点（门仍持有）
        // 入队，链跑立即消费成纠正轮，当场决定 send_group 发送还是静默。判据扩到
        // 整批（驱动 + 合并项）：broadcast 入站 ∨ 批内含便签（纠正轮再失败也注——
        // 保住「上轮未送达」的认知事实）+ 本 run 全步无 send_group（cr-1559：含
        // silent 沉默标记——标记即群内动作，不注）+ 终稿非空。批内含便签 → 本张
        // 只落账不再唤醒：一条链至多唤醒一次，不构成自激环。
        const inbound = [env, ...mergedEnv];
        const correctionRun = inbound.some(isGroupUnsentNote);
        if ((correctionRun || inbound.some((e) => (e.payload as { broadcast?: unknown } | null)?.broadcast === true))

          && result.text.trim() !== ''
          && !runCalledSendGroup(result.steps)) {
          await this.noteGroupUnsent(uuid, runId, correctionRun);
        }
        // 安全重启收口（cr-629/658 自然收束语义）：restart_shell 只挂起
        // 标记、不中断 run——本轮已自然 settle（终稿/回信/清行恰好一次），
        // 标记命中即跳出链跑。boot 收 restart-ready 以重启码 42 退出；宿主
        // respawn 新壳，boot 按 marker 会话键注入「已重启」通知开续跑轮
        //（续跑上下文 = 轨迹读面，不依赖信封回投）。
        // 多 run 重启语义（cr-746）：等所有门收束——本 run 收束后仍有其他
        // 在途 run 则继续等（它们的收束点会再次检查）；全闲才兑现重启。
        // cr-1159：restart-ready 携发起方键集（marker 多键注入的依据——
        // 收束者不一定是发起方）。
        if (this.restartOrigins.size > 0 && this.activeRuns.size <= 1) {
          restartNow = true;
          break;
        }
        // 链跑：本会话 next-turn 队列消费（收束即重占门——runSettled 后
        // 同步 runStarted，见方法头注释；takeFromInbox 落空 = 该 turn 无
        // 信封可跑，break 后 finally 幂等收口）。cr-746 per-门后队列恒
        // 本会话的（跨会话信在自己门 plan=run 直接开跑，不再转投本队列）
        // ——cr-627 的按条目会话键取信分支随之退役。
        // 死信跳过（cr-685）：出队条目在 inbox 无信封（已被消费的残迹 / 无
        // 信封的合成轮）不再 break 丢整队——出队下一条直到取到可跑信。
        resume = null; // 本轮已收束——链跑下轮按新信封重取
        // 轮间让位（cr-1858）：每轮收束点、门仍由本 run 持有、下一批未取——
        // await 全部监听方。归档触发检测挂此处：命中时整理信以 priority 插
        // 队头（此刻恒 busy 排队，不会另起 driveRun），下方链跑接着先跑它；
        // 整理轮自身的收束点在同处落压缩边界——下一轮起跑即见压缩后回放。
        // 此前只挂链尾 run-settled：goal 续轮把链跑占满整段目标期，检测整段
        // starvation（mathematician~mathematician 12-18：19 轮 223k → 1.05M
        // 撞模型硬上限，阈值 60k 零次触发）。restart break 在上方已跳出，
        // 兑现轮不发——归档交新壳 boot 自愈。
        await this.ctx.parallel('conversation/turn-settled', { agentId: this.agentId, conversationId: uuid, run: runId });
        // 清门（cr-1543：runSettled 只清门，出队归 takeQueuedBatch——链窗口
        // 「收束即重占门」不变式靠下方同步 runStarted 维持，中间无 await 缝）
        machine.runSettled();
        const batch = await this.takeQueuedBatch(machine, uuid);
        if (batch.length === 0) break;
        // cr-1119/cr-1345：排队行消费点落账（排队期未落——receiveEnvelope）；
        // cr-1543 合并消费：批内每条都落（historyMessagesFor 复读自带，run 只开一个）
        for (const q of batch) await this.deliverQueuedRow(uuid, q);
        env = batch[0]!;
        mergedEnv = batch.slice(1);
        runId = 'run-' + env.requestId;
        // 链跑续跑重取（cr-667 R3）：队信自身可能是 defer 悬置的中断 run
        const st = this.ctx.ledger.resumeStateFor(uuid, runId);
        resume = st !== null && st !== 'degraded' ? st : null; // degraded/null → 常规跑
        machine.runStarted(runId);
        this.activeRuns.set(this.gateKey(uuid), { conversationId: uuid, startedAt: Date.now(), abort });
      }
    } finally {
      // 收口清门不动队列（cr-685）：早退路径（restart break / 死信跳空后
      // break / 异常）下不得移位队列——排队 turn 留给后续链跑 / 恢复面消费。
      machine.releaseGate();
      this.activeRuns.delete(this.gateKey(uuid));
    }
    // 安全重启通知（finally 后——链跑已 break，busy 已收口）：不回队在途
    // 信封（cr-658——本轮已自然消费），只携发起方键集通知 boot 退 42
    // （新壳按 marker 多键注入「已重启」续跑轮）。cr-1159：清意图须与
    // 发出同点——收束点孤儿化由 4 的检查兜底。
    if (restartNow) {
      const origins = [...this.restartOrigins];
      this.restartOrigins.clear();
      this.ctx.emit('conversation/restart-ready', { agentId: this.agentId, conversationIds: origins });
      return 'settled'; // 归档整理轮收束不发 run-settled：壳即将换代——收尾走整理轮自身收束点（cr-1858 / cr-1883 跨壳代同样成立）
    }
    // 会话门收口通知（cr-1527）：此刻串行化门已空（runSettled/releaseGate
    // 均已过）、链跑已尽——消费方 = goal 门收口补位（cr-1695：此刻投轮直达
    // run 不排队、不与 after-run 重复）与同壳任务收束帧（cr-1846），都要
    // 「链跑已尽」语义。归档触发检测 cr-1858 起移到每轮收束
    // 点 turn-settled（上方链跑内）：只挂这里的链尾形态在 goal 续轮链上整段
    // 不发。此前挂 run-end 行的 ledger/event-appended：emit 在 settleRun 内
    // 部、门未清，归档信恒撞 busy 门 → steer 落空转排队 → 排队消费断点 ×
    // 壳换代 = 整理轮跑了无人收尾（cr-1510 → cr-1527 沿革）。
    this.ctx.emit('conversation/run-settled', { agentId: this.agentId, conversationId: uuid, run: runId });
    return 'settled';
  }

  /**
   * 收束点批量出队（cr-1543 合并消费——链跑 / drainQueuedTurn 共用）：从队头起
   * 连续可合并的条目一并出队，死信跳过（cr-685：inbox 无信封的残迹不丢整队），
   * 每条在消费点落行（cr-1119/cr-1345 真序）。返回 [驱动信封, ...合并信封]，
   * 空数组 = 无可跑条目。合并判据见 mergeGroupOf。
   */
  private async takeQueuedBatch(machine: ConversationMachine, uuid: string): Promise<AnyEnvelope[]> {
    // 按队列快照非破坏性读信（inboxRead——判据要看信封，QueuedTurn 只带
    // requestId）。出队**不清** inbox durable（cr-1630）：标记从入队起一直在盘，
    // 直到该轮 run 收束才清——此前「出队即清、落账后再重打」的窗口里壳死 =
    // 账本有 / inbox 无 / 无轨迹的死信（且出队→落账之间壳死连账本都没有）。
    const snapshot = machine.queued(uuid);
    const batch: Array<{ turn: ReturnType<ConversationMachine['queued']>[number]; env: AnyEnvelope }> = [];
    let group: string | undefined;
    for (const turn of snapshot) {
      const stored = this.ctx.ledger.inboxRead(uuid, turn.id) as AnyEnvelope | null;
      if (stored === null) continue; // 死信（cr-685）：跳过不丢整队
      const g = this.mergeGroupOf(stored);
      if (batch.length === 0) group = g;
      else if (g !== group) break; // 遇到第一条不可合并的停下——它留作下一轮首条
      batch.push({ turn, env: stored });
    }
    if (batch.length === 0) {
      // 全是死信：出队丢弃（队列缩减点仍要 emit）
      machine.drainQueue();
      this.emitQueueChanged(uuid);
      return [];
    }
    // 机器队列破坏性出队（inbox durable 不清——见上）：批内条目 + 批前被跳过
    // 的死信，按队列序移除（到批尾止）
    for (const t of snapshot) {
      machine.removeQueued(t.id);
      if (t.id === batch.at(-1)!.turn.id) break;
    }
    this.emitQueueChanged(uuid); // 队列缩减点（链跑消费 / 死信出队）
    return batch.map((b) => b.env);
  }

  /**
   * 合并组键（cr-1543）：同组 = 可一并进同一 run。硬约束（任一不同即不同组）：
   *   · user 与 agent 委托不混（postReply 一封 orig 只回一个目标）
   *   · model 覆盖（链跑每轮按当轮信封装配，一 run 一模型）
   *   · 带 replyConversation 的任务信封（完成回执只回带给的那一个发起会话）
   *   · meta 含 run 级记账键（goal-round 按轮计数 / inbound escalation）
   *   · 维护指令轮（cr-1560）：归档整理请求——与群广播话语同组键（事件
   *     无 sender → 'x||'），此前被称「天然隔开」实未隔开：合并项 meta 被
   *     runMetaOf 丢弃 → session_digest 守卫判不出整理轮；作驱动信封则把
   *     整理指令与 k 条群消息并进同一 run（边总结边回群）。
   * 事件 origin 不设限（timer + job 同为「做一件事」类，合并合理）；goal /
   * plugin 各被上述硬约束隔开。
   */
  private mergeGroupOf(env: AnyEnvelope): string {
    const payload = (env.payload ?? {}) as Record<string, unknown>;
    const meta = (payload.meta ?? {}) as Record<string, unknown>;
    const model = !isEventEnvelope(env) ? env.model ?? '' : '';
    const userGroup = !isEventEnvelope(env) && env.sender === 'user' ? 'user' : 'x';
    const task = typeof payload.replyConversation === 'string' ? 'task:' + env.requestId : '';
    const accounting = typeof meta['goal-round'] !== 'undefined' || meta.escalation === true ? 'acct:' + env.requestId : '';
    // cr-1560：归档整理轮独占一 run（session_digest 授权绑定 run meta——合并即失权）
    const maintenance = meta['archive-review-request'] === true ? 'maint:' + env.requestId : '';
    // cr-1643 乙：审批续跑事件独占一 run——回放步必须位于 run 起点（I5 / D5），
    // 合并进别的 run 会让回放步不再是第 0 步
    const approval = meta.approval !== undefined ? 'approval:' + env.requestId : '';
    return [userGroup, model, task, accounting, maintenance, approval].join('|');
  }

  /** run 请求 meta（cr-1543）：驱动信封 meta + 合并条目的 inboundRequestId 并成复数键
   *  （cr-1455 配对表协议：一次 run 绑 N 条——onFrame 逐 id bindRun、settleRun 批量收口） */
  private runMetaOf(env: AnyEnvelope, merged: AnyEnvelope[]): Record<string, unknown> | undefined {
    const base = payloadMetaOf(env);
    const ids = [env, ...merged].map((e) => payloadMetaOf(e)?.inboundRequestId).filter((x): x is string => typeof x === 'string');
    if (ids.length <= 1) return base;
    return { ...(base ?? {}), inboundRequestIds: ids };
  }

  /** 排队 turn 唤醒消费（cr-688）：非链跑收束后队列无消费者——无新信时
   * 滞留到下次事件/壳重启。批量出队（cr-1543 合并消费）后重入 driveRun
   * （信封已落账，不重走 receive 面；driveRun 内部链跑自会清完剩余队列）。
   * 死信 / 无会话键条目不唤醒——留收束链跑与 boot 恢复面收敛。 */
  private async drainQueuedTurn(machine: ConversationMachine, uuid: string): Promise<void> {
    if (machine.state().busy) return;
    const batch = await this.takeQueuedBatch(machine, uuid);
    if (batch.length === 0) return;
    for (const e of batch) await this.deliverQueuedRow(uuid, e);
    await this.driveRun(uuid, batch[0]!, { action: 'run' }, undefined, batch.slice(1));
  }

  /** 队列变更权威快照 emit（conversation/queue-changed——声明住 ./events.ts，cr-1680 自主线 ac-conversation 归位；boot 旁带发射） */
  private emitQueueChanged(uuid: string): void {
    const handle = uuid === this.agentId ? this.agentId : uuid + '~' + this.agentId;
    this.ctx.emit('conversation/queue-changed', this.agentId, uuid, handle,
      this.machineFor(uuid).queued(uuid).map((t): ConversationQueuedItem => ({
        id: t.id,
        preview: t.preview,
        sender: t.sender,
        source: (t.source ?? (t.sender === 'user' ? 'user' : 'agent')) as ConversationQueuedItem['source'],
        queuedAt: t.queuedAt,
      })));
  }

  /** 中止在途 run（stop 面——多 run 时按会话键中止该会话的 run；缺省全中止。
   *  返回是否有在途 run 被中止） */
  interrupt(conversationId?: string): boolean {
    const targets = conversationId === undefined
      ? [...this.activeRuns.values()]
      : [this.activeRuns.get(this.gateKey(conversationId))].filter((r) => r !== undefined);
    if (targets.length === 0) return false;
    // 中止因由用 **AbortError 形态**（cr-1388）：provider 适配层常直接
    // `throw signal.reason`，而 ac-llm 的中止归因判 err.name === 'AbortError'
    // ——传普通 Error 会让它判「非中止」→ 记 streamError → loop 判
    // finish='error'（用户主动 stop 显示成失败）。DOMException 的 name 即
    // 'AbortError'，判据天然成立。
    for (const { abort } of targets) abort.abort(new DOMException('stop 请求', 'AbortError'));
    return true;
  }

  /**
   * 安全重启请求（cr-629/658，restart_shell 工具消费面）：busy → 只挂起
   * 标记、**不中断 run**（自然收束语义——本轮恰好 settle/回信/清行一次；
   * 模型已在工具返回里被引导收尾，终稿即重启后的接力上下文）；收束点
   * 发 conversation/restart-ready（携发起方键集）。空闲 → 直接发。返回
   * true = 有在途 run（restart-ready 在收束后到达）；false = 已发出。
   * cr-1159：conversationId = 发起方会话键（多会话并发各调各记，通知链
   * 不再被后收束会话顶替）；缺席 = 无会话上下文（测试/外部调用）——空
   * 键集直发，marker 兜多键注入。
   * cr-1643 乙 D：停在审批等待的 run 是例外——等人不归 run，没有自然收束，
   * 改为中断语义（卡片是可恢复检查点，批准到达后新壳续跑）。
   */
  requestRestart(conversationId?: string): boolean {
    if (conversationId !== undefined) this.restartOrigins.add(conversationId);
    // cr-1643 乙 D（§3.7）：停在审批等待的 run 没有自然收束（等人不归 run），
    // 维持「不中断」会让重启永不兑现。可恢复续跑使中断无损——卡片是检查点，
    // 批准到达后新壳续跑。故对审批停点的 run 改中断语义；其余在途 run 照旧。
    for (const run of [...this.activeRuns.values()]) {
      if (!this.approvalWaiting.has(run.conversationId)) continue;
      run.abort.abort(new DOMException('restart 请求（审批停点）', 'AbortError'));
    }
    if (this.activeRuns.size > 0) return true;
    // 空闲直发（与收束点同构：键集清零 + emit——单一兑现形态）
    const origins = [...this.restartOrigins];
    this.restartOrigins.clear();
    this.ctx.emit('conversation/restart-ready', { agentId: this.agentId, ...(origins.length > 0 ? { conversationIds: origins } : {}) });
    return false;
  }

  /**
   * boot 恢复面（cr-1643 甲②）：关闭上代遗留的审批卡，返回可对账到调用的
   * 卡片身份（供恢复面补落「未执行」结果行——甲③）。
   *
   * 审批等待住在工具执行栈上（门在 before-execute waterfall 里 await）——壳
   * 死则等待方蒸发，卡片永久悬置：pending 卡阻止 idle-exit、批它无人消费；
   * answered 卡的批准无人兑现。boot 时本壳尚无 run 在跑（activation.lock 辖
   * 域 agent 级——拿到锁 = 上代已死），全部 open 的 approval 卡都是孤儿：
   * pending → close('aborted')，answered → close('discarded')。ask_questions 不
   * 在此面（cr-1609：等人是会话事实，答复经 replayAnsweredInteractions 重放）。
   *
   * 乙 C（cr-1643 §3.6）：**带 checkpoint 的卡是可恢复检查点，不在关闭面**——
   * pending 留作等人，answered 由 replayAnsweredInteractions 步级判定唤起续跑。
   * 只关无 checkpoint 的遗留卡（升级前记录 / 宿主直调——无检查点即无续跑面）。
   *
   * 返回值 = **补行清单**（与关卡解耦）：全部可对账到调用的遗留卡（含带
   * checkpoint 的——它们的调用同样确定未执行：壳死于等待期，等待方蒸发）。
   * 恢复面据此补落「未执行」结果行，续跑前缀 / 读侧不再合成「结果未知」。
   */
  closeOrphanApprovals(): Array<{ key: string; id: string; toolCallId: string; name: string; run?: string; checkpoint: boolean }> {
    const di = this.ctx.get('durableInteraction', false) as
      | {
          list(filter?: { kind?: string; state?: string }): Array<{ id: string; key: string; kind: string; state: string; correlationId?: string; payload?: unknown }>;
          close(id: string, reason?: string): boolean;
        }
      | undefined;
    if (di === undefined) return []; // 行集不含 durable-interaction 行——无此面
    const out: Array<{ key: string; id: string; toolCallId: string; name: string; run?: string; checkpoint: boolean }> = [];
    for (const [state, reason] of [['pending', 'aborted'], ['answered', 'discarded']] as const) {
      for (const record of di.list({ kind: 'approval', state })) {
        const cp = (record.payload as { checkpoint?: unknown } | null)?.checkpoint;
        // 带 checkpoint = 可恢复检查点（乙 C）：不关，但**进补行清单**（调用未执行是事实）
        if (cp === undefined || cp === null) di.close(record.id, reason);
        const name = (record.payload as { tool?: unknown } | null)?.tool;
        // 无 correlationId / 工具名的卡（宿主直调等）关卡但不进补行清单——
        // 无调用行可对账
        if (record.correlationId !== undefined && typeof name === 'string') {
          const cpRun = cp !== null && typeof cp === 'object' ? (cp as { run?: unknown }).run : undefined;
          out.push({ key: record.key, id: record.id, toolCallId: record.correlationId, name, checkpoint: cp !== null && cp !== undefined, ...(typeof cpRun === 'string' ? { run: cpRun } : {}) });
        }
      }
    }
    return out;
  }

  /**
   * boot 恢复面（cr-629）：跨壳重启/崩溃的续跑链——inbox durable 里全是
   * 已落账未消费的信（排队/steer 落空转投/安全重启回队），逐封经标准
   * receiveEnvelope 链重投（recovered：跳过重复落账；机器空闲 → 开新 run）。
   * 此前无恢复面：pending inbox 只阻止 idle-exit，无人消费 = 死信。
   * 逐封串行（每封可能是整轮 run）；信封损坏跳过（fail-soft——恢复面
   * 不得因单封坏信拒绝整域续跑）。返回恢复封数。
   *
   * 定义域 = 上代遗留面（cr-1533）：snapshot 入参 = boot 收信前拍下的 inbox
   * 快照（ledger.inboxSnapshot——uuid → 信 id 集），只重投快照内的信；
   * 未传 = 现拍现用（测试/直调形态）。此前按盘面实时枚举——与实时收信并发：
   * 宿主见 boot.ready 即投（拉起壳的那封信起 run 即打在途标记进 inbox，
   * cr-639），恢复面逐封 await 整轮 run 扫到该会话时标记已在盘 → 当作
   * 上代遗留重投 → 忙 → steer 注入活跃 run，终稿被改写成重复提示
   *（admin 判定会话实锤：一条 QQ 消息投两次）。快照后出现的行必是本代
   * 自己写的（在途标记 / busy 排队 / steer 转投），不归恢复面。
   */
  async recoverPendingInbox(snapshot?: InboxSnapshot): Promise<number> {
    // 快照即定义域（cr-1629）：boot 拍下的快照直接消费，不再二扫会话目录
    let recovered = 0;
    // cr-1643 甲②③：上代遗留的审批卡全部关闭（等待方随进程蒸发）；其调用
    // 确定未执行（门在工具体之前）——下方逐 run 补落「未执行」结果行，续跑
    // 前缀不再是合成的「结果未知」，模型直接重问、重新开卡。
    const orphanApprovals = this.closeOrphanApprovals();
    for (const [uuid, ids] of snapshot ?? this.ctx.ledger.inboxSnapshot()) {
      for (const id of ids) {
        const env = this.ctx.ledger.inboxRead(uuid, id) as AnyEnvelope | null; // 话语 / 事件两形（cr-1520：事件排队也 durable）
        if (env === null || typeof env.requestId !== 'string') continue;
        // 续跑分支（cr-667，A1）：run 有步行且无 settled → 原地续跑（前缀重建、
        // 同 runId、剩余额度——不再从 step 0 重做）；degraded（轨迹损坏）/
        // null（无轨迹或已收束）→ 常规重投（cr-658 语义——轨迹经读面进上下文）。
        // 甲③：孤儿卡的调用补「未执行」结果行（写面自带窄闸：仅本 run 有该调用
        // 行 ∧ 无结果行时写——不覆盖真实结果、不误写进非所属 run）
        // 乙 C（§3.6）：本 run 有带 checkpoint 的审批卡 = 死在审批等待点。
        // 不原地续跑（原 run 的下一步只能是「等审批」——续跑等于把 run 重新
        // 吊在门上，模型看不到卡就去重新分析一轮：活体实测 13 步噪音）；也
        // 不重投（消息已被原 run 消费到审批点）。补「未执行」行、清在途标记，
        // 卡片留作会话事实——pending 等人，批准到达由 §3.4 唤起续跑。
        const runId = 'run-' + env.requestId;
        const heldAtApproval = orphanApprovals.some((o) => o.key === uuid && o.run === runId && o.checkpoint === true);
        const notRunError = heldAtApproval
          ? '审批等待期间壳中断，工具未执行；审批卡仍待处理，批准后自动续跑。'
          : '审批等待期间壳中断（崩溃/被杀），工具未执行；如需执行请重新发起，将重新请求审批。';
        for (const o of orphanApprovals) {
          if (o.key !== uuid) continue;
          await this.ctx.ledger.journalToolResult(uuid, runId, o.toolCallId, o.name, {
            ok: false,
            error: notRunError,
            output: { tool: o.name, vetoedBy: 'permission-gate', approvalId: o.id },
          }).catch(() => false);
          // 宿主调用补行（活体实测：run_code 体内卡在审批等待——子调用 id 形如
          // <hostCallId>#<n>；宿主调用本身无结果行，读侧只能合成「结果未知」）。
          // 审批等待在子调用工具体之前、worker 挂在 await 上——整个程序未产生
          // 副作用，「未执行」是准确事实。窄闸天然生效（宿主调用有调用行 ∧ 无
          // 结果行）；子调用无调用行、journalToolResult 直接跳过（甲③的边界不变）。
          const hash = o.toolCallId.lastIndexOf('#');
          if (hash <= 0) continue;
          const hostId = o.toolCallId.slice(0, hash);
          await this.ctx.ledger.journalToolResult(uuid, runId, hostId, 'run_code', {
            ok: false,
            error: notRunError + '（run_code 程序体在审批等待处挂起，后续步骤均未执行）',
            output: { tool: 'run_code', vetoedBy: 'permission-gate', approvalId: o.id, subcall: o.toolCallId },
          }).catch(() => false);
        }
        if (heldAtApproval) {
          this.ctx.ledger.inboxClear(uuid, id);
          recovered += 1; // 已收口（不是死信）——但不计重投
          continue;
        }
        const resume = this.ctx.ledger.resumeStateFor(uuid, runId);
        if (resume === 'degraded') {
          this.ctx.emit('session/context-injected', uuid, this.agentId, { source: 'resume', label: '上一轮被中断，已按摘要继续', injectionId: 'resume-degraded-' + env.requestId });
          // cr-1111 同源落账(词归 'resume'——UI 文案差异走 label)
          await this.ctx.ledger.deliverRow(uuid, [this.agentId], 'user', {
            role: 'context', source: 'resume', content: '上一轮被中断，已按摘要继续',
            label: '上一轮被中断，已按摘要继续',
            agent_id: this.agentId, requestId: 'resume-degraded-' + env.requestId, uuid,
          });
        }
        try {
          await (resume !== null && resume !== 'degraded'
            ? this.receiveEnvelope(env, { fresh: true }, { recovered: true, resume })
            : this.receiveEnvelope(env, { fresh: true }, { recovered: true }));
          recovered += 1;
        } catch (err) {
          this.ctx.logger.warn('[conversation] 恢复面：信封 ' + id + ' 重投失败——' + String(err));
          // R1 fail-safe：续跑面失败补 interrupted settled——防 defer 悬置
          //（下次 boot resume 态失效 → 常规重投收敛，不再永占 defer 集）。
          if (resume !== null && resume !== 'degraded') {
            try { await this.ctx.ledger.settleMechanismFor(uuid, 'run-' + env.requestId, 'interrupted'); } catch { /* 尽力收口 */ }
          }
        }
      }
    }
    return recovered;
  }

  /**
   * boot 恢复面（cr-636）：answered ask_questions 交互跨壳重放。
   *
   * 断链场景：作答时发起 run 已死且壳已换代（原 run interrupted 崩溃/宿主
   * 重启窗口）——主线 late-reply deliver 只在壳内 replied 事件面消费，作答时
   * 无活壳在场即无人重投，答案永久滞留盘上（dur-mvjk1ook
   * 实锤：answered 落盘正确、转录有答案行但无任何 run 跟随）。
   *
   * 重放口径 = 主线 late-reply 同款：answerNotice 正文（单源 import）经
   * receiveEnvelope 标准链重投——落账行去重由 transcript 比对承担：正文
   * 中的 interaction id 在会话账本在场 = 已消费（同款重放幂等键）。
   * 重投 run 收束成功后 close('consumed')——收缩下次扫描面（终态记录
   * 保留期缺省 7 天，sweep 归 durable-interaction 行自身节奏）。
   * 队列在途同 id 跳过（recoverPendingInbox 已覆盖该面）；busy 交由
   * receiveEnvelope 决策（plan=queue 排队——链跑消费，不丢）。
   */
  async replayAnsweredInteractions(): Promise<number> {
    const di = this.ctx.get('durableInteraction', false) as
      | { list(filter?: { kind?: string; owner?: string; state?: string }): Array<{ id: string; key: string; kind: string; owner?: string; payload?: unknown; answer?: unknown }>;
          close(id: string, reason?: string): boolean }
      | undefined;
    if (di === undefined) return 0; // 行集不含 durable-interaction 行——无重放面
    const pending = di.list({ kind: 'ask_questions', owner: this.agentId, state: 'answered' });
    let replayed = 0;
    for (const record of pending) {
      const uuid = record.key;
      // 队列在途跳过：该交互答案已在机器队列排队（recoverPendingInbox 面）
      if (this.machineFor(uuid).queued(uuid).some((t) => t.preview.includes(record.id))) continue;
      // 转录在场判定：answerNotice 正文精确行比对（正文含 interaction id），
      // 比对不限 role（late-reply 落 assistant 侧、inject 落 agent 侧都有）。
      // 已消费 = 答案行之后有终稿级文本行；仅答案行在场而其后无终稿（原 run
      // interrupted——落账了但 run 未拉起）仍重放。
      const notice = answerNoticeOf(record);
      // 比对扫原始账本行而非 historyFor 投影（cr-747）：replayView 滤掉
      // source='inject' 行（run 回放防双计），而 steer 注入路径消费的
      // notice 恒落 inject 行——投影比对恒失配，已消费答案被误判未消费、
      // 每次重启重放（现场 dur-mvrrebv9：row7 inject 消费 + row10 重放双投）。
      const rows = readLedger(this.ctx.ledger.sessionDirOf(uuid)).rows;
      const idx = rows.findIndex((r) => r.content === notice);
      if (idx >= 0 && rows.slice(idx + 1).some((r) => r.role === 'agent' && r.content.trim() !== '' && r.source !== 'segment' && r.source !== 'inject')) continue;
      // cr-1520 C8：作答回投是话语（user 的回答迟到投递——A 类语义），不是机制事件：
      // 此前带 source:'event' 被打 mechanism 标记落 context 行；类型分离后容忍面会
      // 把它分流成事件（replyTo 丢失 → cr-638 自激回环），故去 source——按 sender
      // 的发言行落账（与 ac-ask-questions 作答注入路径的 transcript 同形），保 replyTo。
      await this.deliver(this.agentId, notice, {
        sender: this.agentId,
        conversationId: uuid,
        requestId: 'late-reply-' + record.id,
        // 终稿回信目标 = user（cr-638）：sender 恒 owner 保 replayView 投影，
        // 但回信必须投 user——缺 replyTo 时 postReply 投回自身，自激回环
        // （壳内单 agent，收束点又能投给自己 = 每轮再拉一轮 run）。
        replyTo: 'user',
        // 成因与在线 late-reply 同词（ac-ask-questions deliver origin:'interaction'）：
        // 用户作答的交互回投（cr-1889 发信点显式——缺席会被 loop 盖 mechanism）
        meta: { origin: 'interaction' },
      });
      di.close(record.id, 'consumed');
      replayed += 1;
    }
    replayed += await this.replayAnsweredApprovals();
    return replayed;
  }

  /**
   * boot 恢复面（cr-1643 乙 C §3.6）：停机期间答复的审批卡跨壳重放。
   *
   * 场景：run 在审批点被中断（或壳死于等待期）后壳换代，停机期间用户在 IM /
   * 他端答复了卡片——门行（壳内）的 replied 监听器不在场，答复无人兑现。
   * 口径与门行 §3.4 同款**步级齐备判定**：同 checkpoint.{run, step} 的全部卡
   * 离开 pending ∧ 至少一张批准 → 恰一个续跑事件（origin=interaction、
   * meta.approval.items 全带）；拒绝 → close('rejected')。带 checkpoint 才是
   * 本面（遗留无检查点记录由 closeOrphanApprovals 收口）。
   * 幂等：兑现即 closed——同一步的卡一旦被回放步消费（consumed），下次扫描
   * 不再齐备；排队中的续跑事件（队列在场）跳过。
   */
  private async replayAnsweredApprovals(): Promise<number> {
    const di = this.ctx.get('durableInteraction', false) as
      | {
          list(filter?: { kind?: string; owner?: string; state?: string }): Array<{ id: string; key: string; kind: string; state: string; owner?: string; payload?: unknown; answer?: unknown }>;
          close(id: string, reason?: string): boolean;
        }
      | undefined;
    if (di === undefined) return 0;
    const answered = di.list({ kind: 'approval', owner: this.agentId, state: 'answered' })
      .filter((r) => {
        const cp = (r.payload as { checkpoint?: unknown } | null)?.checkpoint;
        return cp !== undefined && cp !== null;
      });
    if (answered.length === 0) return 0;
    // 拒绝 → 关卡（无 run 唤起）
    for (const r of answered) {
      if ((r.answer as { approved?: unknown } | null)?.approved !== true) di.close(r.id, 'rejected');
    }
    // 按 checkpoint 组归并，逐组做步级齐备判定
    const groups = new Map<string, typeof answered>();
    for (const r of answered) {
      if ((r.answer as { approved?: unknown } | null)?.approved !== true) continue;
      const cp = (r.payload as { checkpoint: { run: string; step: number } }).checkpoint;
      const gk = JSON.stringify([r.key, cp.run, cp.step]);
      const arr = groups.get(gk) ?? [];
      arr.push(r);
      groups.set(gk, arr);
    }
    let replayed = 0;
    for (const approved of groups.values()) {
      const first = approved[0]!;
      const uuid = first.key;
      const cp = (first.payload as { checkpoint: { run: string; step: number } }).checkpoint;
      // 同组全部卡（含 pending / closed）——须全部离开 pending 才齐备
      const siblings = di.list({ kind: 'approval', owner: this.agentId }).filter((r) => {
        const c = (r.payload as { checkpoint?: { run?: string; step?: number } | null } | null | undefined)?.checkpoint;
        return r.key === uuid && c != null && c.run === cp.run && c.step === cp.step;
      });
      if (siblings.some((r) => r.state === 'pending')) continue; // 不齐备——等人
      // 仍在等待的卡齐备后由 replied 监听器（壳内）或下次 boot 扫描处理
      // 已兑现的组（consumed）：全部 closed → 不再唤起（approved 里已滤掉 closed）
      if (this.machineFor(uuid).queued(uuid).some((t) => t.preview.includes('已批准此前被中断的工具调用'))) continue; // 续跑事件在队列
      const items = approved.map((r) => ({
        id: r.id,
        tool: String((r.payload as { tool?: unknown }).tool),
        args: (r.payload as { args?: unknown }).args as Record<string, unknown>,
        toolCallId: String((r.payload as { checkpoint?: { toolCallId?: unknown } }).checkpoint?.toolCallId ?? ''),
        scope: (r.answer as { scope?: unknown }).scope,
      }));
      const notice = `[系统通知] 用户已批准此前被中断的工具调用 ${items.map((i) => i.tool).join('、')}，已按批准执行，结果见随后的工具结果；请继续之前的任务。`;
      await this.deliver(this.agentId, notice, {
        origin: 'interaction',
        conversationId: uuid,
        delivery: 'queue',
        requestId: 'approval-' + cp.run + '-' + cp.step + '-' + Math.random().toString(36).slice(2, 8),
        meta: { approval: { run: cp.run, step: cp.step, items } },
      });
      replayed += 1;
    }
    return replayed;
  }

  /**
   * 会话活动快照（admin run-state 帧应答——宿主镜像 / runs/snapshot 活跃集数据源）。
   * cr-1611：按会话分桶（会话态按 conversationId 对桶键寻址——队列、run、等人
   * 都属于会话）。每桶三面：run（门在途 + 循环相位）/ queue（会话机排队，未起
   * run）/ pending（本壳交互存储里该会话未答复的 ask / approval）。只有「有
   * 活动」的会话成桶；一个会话至多一个 run。busy = 有在途 run——与等人的会话
   * 无关（等人不是 run 的状态）。
   */
  runState(): {
    busy: boolean;
    conversations: ConversationActivity[];
    /** cr-748：最近收束尾巴 */
    recentSettled: Array<{ runId: string; conversationId: string; finishedAt: number; finish: LoopFinish }>;
  } {
    const buckets = new Map<string, ConversationActivity>();
    const bucketOf = (conversationId: string): ConversationActivity => {
      let b = buckets.get(conversationId);
      if (b === undefined) {
        b = { conversationId, queue: [], pending: [] };
        buckets.set(conversationId, b);
      }
      return b;
    };
    for (const [key, r] of this.activeRuns) {
      const runId = this.machines.get(key)?.state().currentRun ?? null;
      const fact = runId === null ? undefined : this.ctx.agentLoop.phaseOf(r.conversationId);
      bucketOf(r.conversationId).run = {
        runId,
        startedAt: r.startedAt,
        // 相位只认当前 run 的（链跑换届窗口里循环尚未打点 = 无相位，不借用旧 run 的）
        ...(fact !== undefined && fact.runId === runId
          ? { phase: fact.phase, since: fact.since, step: fact.step, tools: fact.tools.map((t) => ({ ...t })) }
          : {}),
      };
    }
    for (const m of this.machines.values()) {
      for (const t of m.queued()) {
        if (t.conversationId === undefined) continue;
        bucketOf(t.conversationId).queue.push({ id: t.id, enqueuedAt: t.queuedAt, source: t.source ?? (t.sender === 'user' ? 'user' : 'agent') });
      }
    }
    const di = this.ctx.get('durableInteraction', false) as
      | { listOpen(): Array<{ id: string; key: string; kind: string; createdAt: number }> }
      | undefined;
    if (di !== undefined) {
      for (const rec of di.listOpen()) {
        const kind = rec.kind === 'ask_questions' ? 'ask' : rec.kind === 'approval' ? 'approval' : undefined;
        if (kind === undefined || rec.key === '') continue; // 其他交互种类各有等待方
        bucketOf(rec.key).pending.push({ id: rec.id, kind, since: rec.createdAt });
      }
    }
    /** 桶的最早活动时刻（排序键）：run 起始 > 最早入队 > 最早等人——桶恒有活动 */
    const sinceOf = (b: ConversationActivity): number => {
      if (b.run !== undefined) return b.run.startedAt;
      if (b.queue.length > 0) return b.queue[0]!.enqueuedAt;
      return b.pending[0]!.since;
    };
    return {
      busy: this.activeRuns.size > 0,
      conversations: [...buckets.values()].sort((a, b) => sinceOf(a) - sinceOf(b)),
      recentSettled: [...this.recentSettled],
    };
  }

  /** 收束尾巴入列（cr-748）：容量 8 环形挤出。finishedAt 域与 startedAt 同源
   *  （Date.now()——新旧 run 起收时序可比） */
  private noteSettled(runId: string, conversationId: string, finish: LoopFinish): void {
    this.recentSettled.push({ runId, conversationId, finishedAt: Date.now(), finish });
    if (this.recentSettled.length > 8) this.recentSettled.shift();
  }

  // —— next-turn 队列读写（排队 UI 数据面；主线 queue/removeQueued/steerQueued 同语义） ——

  /** 排队消息快照（conversationId 缺省 = user 直答对桶） */
  queue(conversationId?: string): Array<{ id: string; preview: string; sender: string; queuedAt: number; source?: string; conversationId?: string }> {
    return this.machineFor(conversationId ?? pairKey('user', this.agentId)).queued(conversationId);
  }

  /** 删除一条排队消息（同步清 inbox durable；已消费/不存在 → false）。
   *  id 全局唯一（requestId）——遍历各门查找。 */
  removeQueued(id: string): boolean {
    for (const m of this.machines.values()) {
      const removed: QueuedTurn | null = m.removeQueued(id);
      if (removed !== null) {
        if (removed.conversationId !== undefined) {
          // cr-1643 乙：拔出的是审批续跑事件 → 其批准未被兑现，卡片同步
          // close('discarded')（否则下次 boot 重放会再唤起，或卡片永久悬置）
          const env = this.ctx.ledger.inboxRead(removed.conversationId, id) as { payload?: { meta?: { approval?: { items?: Array<{ id: string }> } } } } | null;
          const items = env?.payload?.meta?.approval?.items;
          if (Array.isArray(items)) {
            const di = this.ctx.get('durableInteraction', false) as { close(id: string, reason?: string): boolean } | undefined;
            if (di !== undefined) {
              for (const it of items) { try { di.close(it.id, 'discarded'); } catch { /* 已关闭幂等 */ } }
            }
          }
          this.ctx.ledger.inboxClear(removed.conversationId, id);
          this.emitQueueChanged(removed.conversationId); // 队列缩减点
        }
        return true;
      }
    }
    return false;
  }

  /**
   * 排队消息插话（DSH 严格 steering 语义）：原子出队 → 注入活跃 run 下一步；
   * 窗口已关（空闲/收束竞态）→ 原位放回返回 'requeued'（不报失败，仍按队列投递）；
   * 条目不存在（已消费/已删）→ 'not-found'。
   */
  async steerQueued(id: string): Promise<'steered' | 'requeued' | 'not-found'> {
    // id 全局唯一（requestId）——定位条目所在门
    let machine: ConversationMachine | null = null;
    let taken: { item: QueuedTurn; index: number } | null = null;
    for (const m of this.machines.values()) {
      taken = m.steerTake(id);
      if (taken !== null) { machine = m; break; }
    }
    if (machine === null || taken === null) return 'not-found';
    const { item, index } = taken;
    const uuid = item.conversationId;
    // 窗口判定：本会话门非 busy / 会话键缺席（旧入队形态）/ 空预览 → 放回原位
    if (!machine.state().busy || uuid === undefined || item.preview === '') {
      machine.steerRestore(item, index);
      return 'requeued';
    }
    const handle = this.steerHandle(uuid);
    const injected = this.ctx.agentLoop.steer(handle, { role: 'user', content: item.preview }, { requestId: item.requestId });
    if (!injected) {
      machine.steerRestore(item, index);
      return 'requeued';
    }
    // cr-1251：落账归 ac-ledger（消费点）——此处只清 inbox（steer 出队即消费受理，
    // 消费点对账按 requestId 再清一次幂等）
    this.ctx.ledger.inboxClear(uuid, item.requestId);
    this.emitQueueChanged(uuid); // 队列缩减点（steer 出队）
    return 'steered';
  }

  /** 上下文注入落账口（cr-625：主线 session.recordContext 的壳侧形态——
   * run 活跃 journal-inject 落账〔消费点真序〕+ session/context-injected
   * 事件发射〔前端直播行〕。主线 ask-questions 行经 SessionShim 零改动
   * 消费：作答注入（已收到用户回答）/ 未响应通知两形态同口）。run 不活跃
   * 时 cr-1106 兜底直落会话级 context 行（不再丢落账；跨 run 持久归
   * late-reply deliver 的口径不变）。
   *
   * cr-707 两处根修：
   *  · 注入身份缺省即铸（injectionId）——直播帧与 settlement 物化行同锚
   *    （物化行 message_id = injectionId），前端 mergeHistoryPage 双键去重
   *    才能把「直播行」与「刷新行」认成同一份注入事实；
   *  · 事件先于落盘：journal IO 挡在帧前会让续跑帧（step-started/delta）
   *    超车——注入行在直播流里被顶到后续步之后（用户实测「挂到倒数第二」）。
   *    label/injectSource/ts 一并随行落盘（此前只进事件，刷新即丢文案）。 */
  async recordContext(
    conversationId: string,
    content: string,
    extra: { source: string; label?: string; injectionId?: string; payload?: { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string } },
  ): Promise<void> {
    const injectionId = extra.injectionId ?? 'inj-' + crypto.randomUUID();
    const timestamp = Date.now();
    const run = this.machines.get(this.gateKey(conversationId))?.state().currentRun ?? '';
    // 帧带轻量 meta（cr-765 #5）：bytes = 注入体字节数（载入态显示用）——
    // 正文仍不广播（瘦身纪律），几十字节 meta 不破例。payload 随帧透传
    //（#4 问答卡数据面）。run 随帧（cr-1285 P3-4 直播挂靠并轨）：注入卡
    // 直播行与刷新投影行（journal-inject 落账恒带 run 键）同键挂靠——
    // 前端 buildTurns 按 run 归口，不再位置启发。
    this.ctx.emit('session/context-injected', conversationId, this.agentId, {
      source: extra.source,
      injectionId,
      ...(run !== '' ? { run } : {}),
      ...(extra.label !== undefined ? { label: extra.label } : {}),
      bytes: content.length,
      ...(extra.payload !== undefined ? { payload: extra.payload } : {}),
    });
    // cr-1106 run 死窗口兜底:run 不活跃(收束竞态/迟到注入)不再只发直播帧
    // 丢落账——降级直落会话级 context 行(source 词 + label + payload 随行),
    // 回放经时间线全量准入在场(cr-1106),UI 注入卡同形。
    if (run === '') {
      await this.ctx.ledger.deliverRow(conversationId, [this.agentId], 'user', {
        role: 'context',
        source: extra.source,
        content,
        agent_id: this.agentId,
        ...(extra.injectionId !== undefined ? { requestId: extra.injectionId } : {}),
        ...(extra.label !== undefined ? { label: extra.label } : {}),
        ...(extra.payload !== undefined ? { payload: extra.payload } : {}),
      });
      return;
    }
    // cr-1251 过渡形态（生产方迁移 call.inject 前的兼容窗）：直落
    // journalInject——before-run 阶段受理时 step 尚未开始，受理位 = 模型
    // 首见位（首步相位行之前），不再挂 pending 等不存在的消费点（倒挂根因）。
    // 生产方全量迁移后本口整体退役。
    await this.ctx.ledger.journalInject(conversationId, run, content, undefined, {
      injectionId,
      injectSource: extra.source,
      ...(extra.label !== undefined ? { label: extra.label } : {}),
      ...(extra.payload !== undefined ? { payload: extra.payload } : {}),
      timestamp,
    });
  }

  /** 落账头 kind（cr-1377：名册基数 + 群地址——ac-ledger-core ledgerKindOf 单源；
   * 判据从键面/sender 移到名册，同一 1v1 会话不再因键形不同而 kind 不同） */
  private ledgerKindOf(env: AnyEnvelope): LedgerKind {
    return ledgerKindOf(this.rosterOf(env), env.uuid);
  }

  /** 落账名册（cr-1520 §2.2）：话语 [agentId, sender]；事件 [agentId, to]——事件
   *  也保双元基数：uuid 键形会话常先于任何话语信到达，单方名册会把账本头 kind
   *  钉成 self（ledgerKindOf 按基数推导 + writerAt 首建生效），之后用户首信也不改。 */
  private rosterOf(env: AnyEnvelope): string[] {
    return [this.agentId, isEventEnvelope(env) ? env.to : env.sender];
  }

  /** inbox durable 判定（cr-1542 统一按投递方式）：silent 只落账不进 inbox；
   *  steer / queue 在途均须 durable（崩溃恢复面不丢信）。 */
  private inboxWorthy(env: AnyEnvelope): boolean {
    return deliveryOf(env) !== 'silent';
  }

  /** 发送方拓扑类（LoopSource）：话语按 sender 推导；事件恒 'event'（cr-1520——
   *  此前机制信经 sender 推导全被判成 'agent' 委托） */
  private sourceOf(env: AnyEnvelope): 'user' | 'agent' | 'event' {
    return isEventEnvelope(env) ? 'event' : env.sender === 'user' ? 'user' : 'agent';
  }

  /** run 请求 / steer meta 的 sender 位：话语带 sender；事件缺席（没人说话） */
  private senderMetaOf(env: AnyEnvelope): { sender?: string } {
    return isEventEnvelope(env) ? {} : { sender: env.sender };
  }

  /** 队列快照 sender 位（QueuedTurn.sender: string 是展示面契约）：话语 = sender；
   *  事件无发送方——填目标端点（与现行 timer 唤醒 sender=target 的展示同形），
   *  分类词是 source='event' */
  private queueSenderOf(env: AnyEnvelope): string {
    return isEventEnvelope(env) ? env.to : env.sender;
  }

  /** 本轮成因（cr-1238 B5 / cr-1377 两维分离 / cr-1889 缺省章退役）：事件信封 origin
   *  直通（必填）；话语信封 payload.meta.origin（发信点显式），**缺席 = undefined**
   *  ——不猜：透传给 loop，由最后防线盖 mechanism + warn（未知 = 无人 = fail-closed） */
  private runOriginOf(env: AnyEnvelope): RunOrigin | undefined {
    if (isEventEnvelope(env)) return env.origin as RunOrigin;
    return this.declaredOriginOf(env) as RunOrigin | undefined;
  }

  /** 发信面自带的成因声明（会话身份固化与 run 成因的共同输入）：事件信封 =
   *  本体 origin；话语信封 = payload.meta.origin（cr-1238 B5） */
  private declaredOriginOf(env: AnyEnvelope): string | undefined {
    if (isEventEnvelope(env)) return env.origin;
    const meta = payloadMetaOf(env);
    return typeof meta?.origin === 'string' && meta.origin !== '' ? meta.origin : undefined;
  }

  /**
   * 入站落账行形态（cr-946；cr-1520 按信封类型分流）：话语信封 = 发言行
   * （role:agent，归属 sender）；事件信封 = 事件行（role:context + source:event，
   * 归属本壳——没有说话人）。
   *
   * 为什么事件必须是机制行：投成发言行时 viewer 投影对它恒盲（派生器只派生
   * agent 域自著行），webui 读面看不到这条边界 → 相邻两个 run 被前端并成
   * 一轮、前一段终稿降级成链内中间步而整段丢失。机制行在 repo 既有口径内
   * 两件事都对：LLM 回放仍作 user 上下文（historyMessagesFor 同款分支），
   * webui 读面投为事件分隔符（并因此成为轮边界）。
   */
  private inboundRowOf(
    env: AnyEnvelope,
    text: string,
  ): { role: 'agent' | 'context'; content: string; agent_id: string; requestId: string; uuid: string; source?: string; origin?: string; delivery?: 'steer' | 'queue' | 'silent'; injectSource?: string; label?: string; payload?: Record<string, unknown>; attachments?: LedgerAttachment[]; delivered?: true; timestamp?: number } {
    // 事件信封（cr-1520）：恒机制行——没有说话人，context 行无归属位
    // cr-1278：入站附件旁路（白名单窄化单源）——随行落账，回放还原（cr-1520：
    // context 行同样携带——事件信封的附件经 fold 回放投到 user 位）
    // cr-1565：delivery + origin 随行落账——前端渲染归位判据（分隔行 ⟺ 事件行
    // 且 delivery≠silent；silent 便签挂轮成卡）+ 卡语义图标（origin 词）。
    const attachments = this.attachmentsOf(env);
    if (isEventEnvelope(env)) {
      const ts = typeof env.sentAt === 'number' && Number.isFinite(env.sentAt)
        ? env.sentAt : undefined;
      // cr-1737：展示数据面随行落盘（卡片 kind / 文案 / 结构化载荷——发信方经
      // payload.display 声明；缺席 = 裸机制行）
      const display = eventDisplayOf(env);
      return {
        role: 'context', source: 'event', content: text, agent_id: this.agentId, requestId: env.requestId, uuid: env.uuid, origin: env.origin, delivery: deliveryOf(env),
        ...(attachments !== undefined ? { attachments } : {}), ...(ts !== undefined ? { timestamp: ts } : {}),
        ...(display !== undefined ? { injectSource: display.injectSource, ...(display.label !== undefined ? { label: display.label } : {}), ...(display.payload !== undefined ? { payload: display.payload } : {}) } : {}),
      };
    }
    // cr-1332：notice 转投通知（回执合成文本——非用户消息本体）不打标，
    // 白名单对齐 cr-1331「剔转发副本」语义
    const notice = (env.payload as { notice?: unknown } | null)?.notice === true;
    // timestamp 继承 sentAt（cr-1485）：发送方打戳随信封到达——入站行与
    // 发送方域出站行同刻（双写对齐）；缺席（旧版发送方/存量信封）回落
    // writer 落行时刻（不携带 timestamp 键）
    const ts = typeof env.sentAt === 'number' && Number.isFinite(env.sentAt)
      ? env.sentAt
      : undefined;
    return { role: 'agent', content: text, agent_id: env.sender, requestId: env.requestId, uuid: env.uuid, ...(attachments !== undefined ? { attachments } : {}), ...(notice ? {} : { delivered: true as const }), ...(ts !== undefined ? { timestamp: ts } : {}) };
  }

  /** 信封附件（cr-1278）：payload.attachments 白名单窄化（kind/ref 校验 + 50 上限） */
  private attachmentsOf(env: { payload?: unknown }): LedgerAttachment[] | undefined {
    return normalizeAttachments((env.payload as { attachments?: unknown } | null)?.attachments);
  }

  /** 排队信消费点落账（cr-1119 机制信 + cr-1345 用户信单源）：busy 排队信在
   *  receiveEnvelope 不落账（防行抢跑原 run 步块——收信时刻 ≠ 消费时刻），
   *  消费点（链跑/drainQueuedTurn）按 requestId 判重补落——文件序 = 真实轮序。
   *  行形态 = inboundRowOf（机制信 context / 用户信发言行 delivered）。
   *
   *  cr-1588：本处是两处送达时刻写点之一（另一处 = steer 落空转投补落，见
   *  driveRun）：行 timestamp 继承信封 sentAt = 发送时刻，落账在此刻（发言
   *  时刻早于进入因果流）——显式带 deliveredAt 让读面按落账位次投影（否则
   *  这条排队信会被排到在途 run 的终稿之前）。其它写点不携带，排序键回落
   *  timestamp（旧行为逐字节不变）。 */
  private async deliverQueuedRow(uuid: string, env: AnyEnvelope): Promise<void> {
    if (this.ctx.ledger.hasInboundRow(uuid, env.requestId)) return;
    await this.ctx.ledger.deliverRow(uuid, this.rosterOf(env), this.ledgerKindOf(env), {
      ...this.inboundRowOf(env, this.textOf(env)),
      deliveredAt: Date.now(),
    });
  }

  /** steer 寻址（主线 runAddress 词汇：conversationId ≠ agent → `<uuid>~<agent>`） */
  private steerHandle(uuid: string): string {
    return uuid === this.agentId ? this.agentId : uuid + '~' + this.agentId;
  }

  private textOf(env: AnyEnvelope): string {
    if (isEventEnvelope(env)) return env.text;
    const payload = env.payload as { text?: string } | null;
    return typeof payload?.text === 'string' ? payload.text : '';
  }

  /**
   * 配置直读（run 前重读——A14 同拍）。
   * 公开方法：agent-admin 预览面（boot 控制帧）与 run 链共用同一读取。
   */
  readConfig(): AgentConfig {
    const config = readAgentConfig(this.dataRoot, this.agentId, { catalogFile: this.catalogFileOpt });
    if (config === null) throw new Error('agent 配置缺席：' + this.agentId);
    return config;
  }

  /**
   * System Prompt 装配预览（cr-552 跨进程 dry-run 的壳内半边；cr-881 段
   * 注册制）：干跑请求过 PromptSection 组装 + before-run 拦截链（persona/
   * memory/skill 等全部段贡献真实生效，但不发 run——不落账、不占串行化
   * 门、无 LLM 调用）。virtual 身份无系统提示词 fail-loud。
   * 请求装配口径与 driveRun 同源（readConfig/toolFaceOf/sender=user/
   * 缺省键 pairKey('user', agent)）——预览 = 真实 run 的装配面镜像。
   */
  async previewSystemPrompt(conversationId?: string): Promise<string> {
    return (await this.previewSystemPromptView(conversationId)).systemPrompt;
  }

  /**
   * System Prompt 装配预览——段清单形态（cr-1802）：与 previewSystemPrompt 同一
   * 干跑管线（同请求装配、同组装、同 before-run 拦截链），回执携带段明细
   *（sectionsView 读面：name / order / owner / text）供前端面板按段折叠、
   * 标注来源行与 token 占比。before-run 组装器变异载体的语义同前：拦截链
   * 读到的是组装终值；最终 system 与段清单的差集 = 拦截器改写量（面板以
   * 终值为准、段清单作构成参考）。
   */
  async previewSystemPromptView(conversationId?: string): Promise<SystemPromptView> {
    // cr-2041：对账先于求值（与 driveRun 同序）——预览镜像的注册面 = 对账后的面；
    // 此前首 run 前按契约缓存旧面预览，首 run 对账后面即变
    await this.ctx.agentLoop.prepareSections();
    const config = this.readConfig();
    if (config.virtual === true) throw new Error('Agent "' + this.agentId + '" 是 virtual（无系统提示词）');
    const cid = conversationId ?? pairKey('user', this.agentId);
    // cr-888：singles 快照在读——预览 = 真实 run 装配面镜像：快照在场即
    // 读冻结段（模型取快照指纹域），不走注册面求值。首 run 前无快照 =
    // 按未来首 run 的注册面预览。例外见下方 cr-1866 陈旧检测。
    const frozen = this.isSingles(cid) ? readPrefixSnapshot(this.dataRoot, cid) : null;
    // cr-1866 预览面陈旧检测：快照段集 / 段位与当前注册面不符（新增段 / 段位
    // 漂移——如 cr-1865 复活 ENV_WORKDIR 后存量快照仍冻结旧段集）→ 预览改走
    // 注册面求值（与未来首 run 同口径）。只读判定、不落盘：③ 重算仍是真实
    // run 入口的唯一重写通道（run 一到即对齐）；正文域漂移（sectionTexts）
    // 不在此判——KV 前缀反正必死，预览读冻结正文仍是「模型此刻看到的」
    // 判定用快照冻结时的模型域（段集 / 段位不随模型文本变；ENV_MODEL 按 vision
    // 有无返回非空——两档都是「段在场」，不影响段集指纹）
    const stale = frozen !== null
      && this.snapshotRegistrationStale(cid, frozen, config, {
        model: frozen.settingsFingerprint.model,
        ...(frozen.settingsFingerprint.provider !== '' ? { provider: frozen.settingsFingerprint.provider } : {}),
      });
    const snap = stale ? null : frozen;
    // 工具面与 driveRun 同源走 llmToolFace（cr-590 行 id 展开 + cr-593
    // 模式收窄——tc-programmatic 会话干跑请求面 = ['run_code']，run_code
    // 行的 SDK 投影注入（isModeToolFace 判定）随之到达）。
    const tools = this.llmToolFace(config, cid).tools;
    const modelRef = snap !== null
      ? {
        model: snap.settingsFingerprint.model,
        ...(snap.settingsFingerprint.provider !== ''
          ? { provider: snap.settingsFingerprint.provider }
          : {}),
      }
      // cr-1633：无快照 = 按未来首 run 的模型预览（含会话模型——与 driveRun 同解析）
      : this.runModelRefOf(cid, config, undefined);
    const eff = this.effectiveSystemOf(config, cid);
    const sessionOrigin = this.sessionOriginOfSid(cid);
    const request = {
      agent: this.agentId,
      ...modelRef,
      ...(eff.system !== undefined ? { system: eff.system } : {}),
      tools,
      sender: 'user',
      source: 'user' as const,
      conversationId: cid,
      ...(sessionOrigin !== undefined ? { sessionOrigin } : {}),
      ...(eff.overridden ? { meta: { systemOverride: true } } : {}),
      messages: [],
      // cr-1233 干跑标记：装配链照常生效，落账/水位类订阅者（datetime/
      // env-pulse/memory）早退——预览不得凭空落 context 行或吃掉注入水位
      dryRun: true,
      ...(snap !== null ? { frozenSections: snap.sections } : {}),
    };
    // 段清单（cr-1802）：组装前取——request.system 此刻仍是调用方前缀
    //（CALLER 段），sectionsView 自行展开注册面 / 快照段。
    const sectionsBeforeChain = this.ctx.get('agentLoop')!.sectionsView(request);
    // 段组装（cr-881）：与 run() 入口同源（assemblePreview）——先组装后过
    // 拦截链（拦截器读到组装终值，与真实 run 时序一致）
    const assembled = this.ctx.get('agentLoop')!.assemblePreview(request);
    if (assembled !== undefined) request.system = assembled;
    const call = { request };
    await this.ctx.waterfall('loop/before-run', call, async () =>
      ({ steps: [], text: '', finish: 'completed', usage: null }) as never);
    // 读载体 call.request（拦截器以替换 request 的方式变异载体——本地别名仍是旧对象）
    const systemPrompt = call.request.system ?? '';
    // 拦截链改写量：终值 ≠ 段拼接 = 拦截器改写过（面板整篇按终值呈现、段清单置空）
    const joined = sectionsBeforeChain.map((s) => s.text).join('\n\n');
    const sections = systemPrompt === joined ? sectionsBeforeChain : [];
    return { systemPrompt, sections };
  }

  // —— cr-888 singles 前缀快照四机制（docs/design/platform/single-system-prompt-materialization-plan.md）——

  /** singles 判定（ctx.get('singles') 消费口——壳内 SinglesShim，ac-host-face-client 提供；行缺席 = 恒 false） */
  private isSingles(conversationId: string): boolean {
    const singles = this.ctx.get('singles', false) as { get(id: string): unknown } | undefined;
    return singles?.get(conversationId) !== undefined;
  }

  /**
   * 会话生效 system（cr-1368 B4.2 / cr-1363 用户裁决）：target 形态不铸身份，
   * per-session 覆写落会话元信息（sessions/<uuid>/session.json 的 system）——
   * 在场即替换 config.system 作 CALLER 前缀段；PERSONA 段对该会话静音
   *（由装配处把 systemOverride 标记经 request.meta 透给 persona 段）。
   * 铸子路径不受影响（子身份 config.system 自带，且无 session.json 覆写）。
   */
  private effectiveSystemOf(config: AgentConfig, conversationId: string): { system?: string; overridden: boolean } {
    const override = this.readSessionSnapshot(conversationId)?.system;
    if (typeof override === 'string' && override !== '') return { system: override, overridden: true };
    return { ...(config.system !== undefined ? { system: config.system } : {}), overridden: false };
  }

  /** 快照求值请求（物化段求值 + 指纹段求值共用——与真实 run 装配口径同源：tools 经 llmToolFace 收窄、sender=user） */
  private snapshotRequest(sid: string, config: AgentConfig, modelRef: { provider?: string; model: string }): LoopRunRequest {
    const eff = this.effectiveSystemOf(config, sid);
    const sessionOrigin = this.sessionOriginOfSid(sid);
    return {
      agent: this.agentId,
      ...(modelRef.provider !== undefined ? { provider: modelRef.provider } : {}),
      model: modelRef.model,
      ...(eff.system !== undefined ? { system: eff.system } : {}),
      ...(eff.overridden ? { meta: { systemOverride: true } } : {}),
      tools: this.llmToolFace(config, sid).tools,
      sender: 'user',
      source: 'user',
      conversationId: sid,
      ...(sessionOrigin !== undefined ? { sessionOrigin } : {}),
      messages: [],
    };
  }

  /**
   * run 有效档位（cr-1082 access 轴退役）：会话键 access 退役 + deliver
   * 剥除遗留 access 后，run 档位 = 沙箱常量——full 经权限门按 run 内
   * 工具调用逐个注入，不再是 run 级装配项。方法退役为恒 undefined
   * （残留信封值防炸兜底）。
   */
  private effectiveAccessOfEnv(_sid: string, env: RunOverrides | null): 'sandbox-access' | 'full-access' | undefined {
    if (env !== null && (env.access === 'sandbox-access' || env.access === 'full-access')) return env.access;
    return undefined;
  }

  /**
   * §3 diff 指纹键面（§4 注入清单的超集）：provider/model | 生效工具名清单 |
   * toolMode | browserTier | workspace | access（有效安全档位
   * ——cr-947 合并旧 tier/elevation 两键：行为面只看「本 run 实际跑什么档」，
   * Agent 底座/信封覆盖/会话覆盖三分量的合成终值）| ptcSdk 文本 hash | 技能
   * 结构化名清单 | ext.<扩展键>。技能用名清单比、不做文本 diff（描述性小改
   * 不触发）；PTC_SDK 存文本 hash（SDK 投影漂移检测）。
   */
  private fingerprintOf(sid: string, config: AgentConfig, modelRef: { provider?: string; model: string }, env: RunOverrides | null): Record<string, string> {
    const convSettings = this.ctx.get('convSettings', false) as
      | { effective(conversationId: string): { toolMode?: 'tc-base' | 'tc-programmatic' | 'tc-none' } }
      | undefined;
    const settings = convSettings?.effective(sid) as Record<string, string> | undefined ?? {};
    const ws = this.ctx.get('workspace', false) as
      | { conversationWorkspaceRoot?(cid: string): string | null }
      | undefined;
    const skillView = (this.ctx.get('skills', false) as
      | { listForAgent(agentId: string, conversationId?: string): { global: Array<{ name: string }>; own: Array<{ name: string }>; workspace: Array<{ skills: Array<{ name: string }> }> } }
      | undefined)?.listForAgent(this.agentId, sid);
    const fp: Record<string, string> = {
      provider: modelRef.provider ?? '',
      model: modelRef.model,
      tools: this.llmToolFace(config, sid).tools.join(','),
      toolMode: this.modeOf(config, sid),
      // #3 语义：knob 值（清除 = '' 静默——语义在 §4 注入模板处）
      browserTier: settings.browserTier as string | undefined ?? '',
      workspace: ws?.conversationWorkspaceRoot?.(sid) ?? '',
      //（cr-1082：access 指纹键随轴退役——会话键 access 退役 + Agent access
      // 恒缺席 + 信封 access 剥除，合成终值无变化面；存量快照旧值 diff 出
      // 一次通知行后自然对齐）
      ptcSdk: crypto.createHash('sha256')
        .update(this.ctx.agentLoop.sectionText('PTC_SDK', this.snapshotRequest(sid, config, modelRef)))
        .digest('hex').slice(0, 16),
      skills: skillView !== undefined
        ? [...skillView.workspace.flatMap((g) => g.skills.map((s) => s.name)), ...skillView.global.map((s) => s.name), ...skillView.own.map((s) => s.name)].sort().join(',')
        : '',
      // cr-944 §3 段集维度三键（求值口径与 ptcSdk 同——snapshotRequest 现算）：
      // sectionSet = 段名集（增删段检测）；sectionOrders = 名+位序列（段位漂移
      // 检测——order 变 = system 字节变 = 缓存域必死，diff 分流走 ③ 重算）；
      // sectionTexts = 名+位+文本 hash 序列（文本漂移检测——裁决 B：不通知）。
      // CALLER 排除（调用方前缀非注册面，已由快照正文承载）。
      ...this.sectionFingerprintKeys(sid, config, modelRef),
    };
    // 生态扩展键（conv-settings registerKey）：非内置键全量进指纹（值变 → 通用注入模板）
    for (const [k, v] of Object.entries(settings)) {
      // issueSubmit 已随 issue 功能退役（cr-1794）：存量落盘值按忽略键处理，不入扩展指纹
      if (k === 'model' || k === 'access' || k === 'toolMode' || k === 'browserTier' || k === 'issueSubmit') continue;
      fp['ext.' + k] = v;
    }
    return fp;
  }

  /**
   * cr-944 §3 段集指纹三键：对 PromptSection 注册面按 snapshotRequest 口径现算
   * 求值（与 ptcSdk 同链），产出 sectionSet / sectionOrders / sectionTexts。
   * 求值时 CALLER 段排除（初始前缀非注册面）；空串段仍计入（门控缺席是快照
   * 该段的缺席事实——重算/通知判定需要名集完整）。
   */
  private sectionFingerprintKeys(
    sid: string,
    config: AgentConfig,
    modelRef: { provider?: string; model: string },
  ): Record<string, string> {
    const snapReq = this.snapshotRequest(sid, config, modelRef);
    const sections = this.ctx.agentLoop.materializeSections(snapReq, undefined)
      .filter((s) => s.name !== 'CALLER');
    const byName = new Map(sections.map((s) => [s.name, s]));
    const names = [...byName.keys()].sort();
    const hash = (input: string): string => crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
    return {
      sectionSet: hash(names.join(',')),
      sectionOrders: hash(names.map((n) => `${n}=${byName.get(n)!.order}`).join(';')),
      sectionTexts: hash(names.map((n) => `${n}=${byName.get(n)!.order}:${hash(byName.get(n)!.text)}`).join(';')),
    };
  }

  /**
   * 快照段集 / 段位相对当前注册面是否陈旧（cr-1866 预览面判定；与
   * syncPrefixSnapshot 的 orderDrift 同键同源——sectionSet 变 = 段增删，
   * sectionOrders 变 = 段位漂移。正文域 sectionTexts 不在此判：预览镜像
   * 「模型此刻看到的冻结正文」仍有意义，段集变了才有「新段不可见」的面板缺口）。
   * 指纹键缺席（cr-944 前物化的存量快照无 sectionSet/sectionOrders）按陈旧
   * 处理——注册面口径已无从比对，走注册面预览恒安全。
   */
  private snapshotRegistrationStale(
    sid: string,
    snap: PrefixSnapshot,
    config: AgentConfig,
    modelRef: { provider?: string; model: string },
  ): boolean {
    const now = this.sectionFingerprintKeys(sid, config, modelRef);
    return snap.settingsFingerprint.sectionSet !== now.sectionSet
      || snap.settingsFingerprint.sectionOrders !== now.sectionOrders;
  }

  /** #5 通知的回落路径（工作区移除后的默认工作目录——sandboxWorkdir 单源） */
  private defaultWorkdirOf(): string {
    const ws = this.ctx.get('workspace', false) as
      | { sandboxWorkdir?(agentId: string, conversationId?: string): string | null; root: string }
      | undefined;
    if (ws !== undefined) return ws.sandboxWorkdir?.(this.agentId) ?? ws.root;
    return this.dataRoot;
  }

  /**
   * 快照对账（run 入口）：① 无快照 → 全段求值物化；③ provider/model 变化、
   * 段位漂移（cr-944 §3：sectionOrders 键变 = system 字节变 = 缓存域必死）
   * 或正文域漂移（cr-1114 批1：ptcSdk / tools / sectionTexts 键变——SDK 投影
   * 字节变 = KV cache 前缀必死，保留旧正文省不了缓存，重算白纸无代价；此前
   * ④ 只通知不重写正文，懒注册工具的首 run 物化永久冻结旧投影）→
   * 重算（唯一快照重写通道——缓存域必死时重建基线）；④ 其余指纹键变化 →
   * 通知行落账 + 指纹更新。快照正文不因 ④ 重写（指纹字段更新 ≠ 重写正文）。
   * cr-1865：工作区挂载变化现归 ③（ENV_WORKDIR 段正文携带挂载根）——③ 路径
   * 补发 #5 工作区通知句（切换事实「旧 → 新」正文表达不了）。
   * 崩溃顺序：先落账（await）后更新指纹——落账后崩 → 重复落同内容行
   *（requestId 幂等键收敛，冗余但如实）；反序则漏通知。
   * modelRef = 调用方的 run 生效模型（driveRun runModelRefOf——与本 run 请求
   * 同值，cr-1633；干跑面 previewSystemPrompt 不经本函数）；事件信封的 env
   * 传 {}（无 model / access 覆盖位——它们不是事件信封的字段，cr-1520）。
   */
  private async syncPrefixSnapshot(sid: string, config: AgentConfig, modelRef: { provider?: string; model: string }, env: RunOverrides, runId: string): Promise<FrozenPromptSection[]> {
    const nextFp = this.fingerprintOf(sid, config, modelRef, env);
    const snap = readPrefixSnapshot(this.dataRoot, sid);
    // ③ 重算触发：无快照 / model 域变 / 正文域漂移。正文域漂移（cr-1114 批1）=
    // ptcSdk / tools / sectionTexts 任一变——这些键承载正文字节，变 = KV cache
    // 前缀必死，重算白纸无代价（④ 通知的对应句已不可达——见 diffFingerprints
    // 同批调整）。sectionTexts 覆盖段名集 + 段位 + 段文本：段集增删与段位漂移
    // 皆落此键（注册面已退役的段如 DATETIME 不靠旧快照续命）；orderDrift 是其
    // 子集，留作段位漂移的显式判据。
    const fp = snap?.settingsFingerprint;
    const orderDrift = fp !== undefined
      && fp.sectionSet === nextFp.sectionSet
      && fp.sectionOrders !== nextFp.sectionOrders;
    const textDrift = fp !== undefined
      && (fp.ptcSdk !== nextFp.ptcSdk
        || fp.tools !== nextFp.tools
        || fp.sectionTexts !== nextFp.sectionTexts);
    if (snap === null
      || snap.settingsFingerprint.model !== nextFp.model
      || (snap.settingsFingerprint.provider as string | undefined ?? '') !== nextFp.provider
      || orderDrift
      || textDrift) {
      // cr-2041：物化 / 重算记一行——③ 逐键列漂移（短哈希，不倒全文）。此前只知
      //「重算了」不知「什么漂了」，旧指纹随即被覆盖，事后无法归因（2026-12-26
      // 16:05 压缩轮 0% 排查即卡在此）。
      // 写 stderr 诊断面（cr-1941：壳 logger 的 info 不落滚动日志，只有 warn/error 落；
      // 与 [archive] 空闲压缩 / 本文件快照落盘失败同通道）——③ 是杀前缀缓存的罕见事件，
      // 值得占滚动日志一行，但不构成 warn。
      if (snap === null) {
        process.stderr.write('[conversation] 前缀快照 ① 物化 sid=' + sid + '\n');
      } else {
        const modelChanged = snap.settingsFingerprint.model !== nextFp.model
          || (snap.settingsFingerprint.provider as string | undefined ?? '') !== nextFp.provider;
        const trigger = [modelChanged ? 'model' : '', orderDrift ? 'order' : '', textDrift ? 'text' : ''].filter(Boolean).join('+');
        process.stderr.write('[conversation] 前缀快照 ③ 重算 sid=' + sid + ' trigger=' + trigger + ' drifted=[' + driftedKeysOf(snap.settingsFingerprint, nextFp).join(', ') + ']\n');
      }
      const created: PrefixSnapshot = {
        version: 1,
        createdAt: new Date().toISOString(),
        sections: this.ctx.agentLoop.materializeSections(this.snapshotRequest(sid, config, modelRef), config.system),
        settingsFingerprint: nextFp,
      };
      // cr-1865：挂载根进正文（ENV_WORKDIR 段）后，工作区挂载变化必落 ③、④ 路径
      // 不再可达——切换事实正文表达不了，重算时补发 #5 句（requestId 取
      // diffFingerprints 同一幂等键）。先落账后写快照：落账后崩 → 下 run 再
      // 重算再发同 requestId（writer admission 幂等收敛冗余）；反序则漏通知。
      if (fp !== undefined) {
        const wsNotice = workspaceNotice(fp.workspace, nextFp.workspace, this.defaultWorkdirOf());
        if (wsNotice !== undefined) {
          const requestId = diffFingerprints(fp, nextFp, { defaultWorkdir: this.defaultWorkdirOf() }).requestId;
          await this.deliverSettingsNotice(sid, runId, wsNotice, requestId);
        }
      }
      writePrefixSnapshot(this.dataRoot, sid, created);
      return created.sections;
    }
    const d = diffFingerprints(snap.settingsFingerprint, nextFp, { defaultWorkdir: this.defaultWorkdirOf() });
    if (d.notices.length > 0) {
      await this.deliverSettingsNotice(sid, runId, d.notices.join('\n'), d.requestId);
      writePrefixSnapshot(this.dataRoot, sid, { ...snap, settingsFingerprint: nextFp });
    }
    return snap.sections;
  }

  /** §4 通知落账（④ 通道与 ③ 重算补发共用——同一 context 行形态与 label；崩溃顺序由调用方保证：先落账后写指纹/快照） */
  private async deliverSettingsNotice(sid: string, runId: string, content: string, requestId: string): Promise<void> {
    await this.ctx.ledger.deliverRow(sid, [this.agentId], 'user', {
      role: 'context',
      source: 'event',
      delivery: 'silent',
      label: '会话设置变更',
      content,
      agent_id: this.agentId,
      requestId,
      uuid: sid,
      run: runId,
    });
  }

  /**
   * 全量工具目录（tools/list 的壳内半边，cr-582）：注册面附注册方行名
   * （listWithOwner——owner 是框架侧事实不进定义契约）——UI 按来源行分组
   * 折叠（主线 tools/list / assemblyView catalog 同形）。
   */
  toolsCatalog(): Array<{
    name: string; description: string; parameters: Record<string, unknown>; owner: string;
    requiredTags?: string[]; needPermission?: boolean;
  }> {
    return this.ctx.tools.listWithOwner().map((t) => ({
      name: t.name,
      description: t.description ?? '',
      parameters: (t.parameters ?? {}) as Record<string, unknown>,
      ...(t.requiredTags ? { requiredTags: t.requiredTags } : {}),
      ...(t.needPermission ? { needPermission: true } : {}),
      owner: t.owner,
    }));
  }

  /**
   * 装配工具目录（agents/assembly 的壳内半边——cr-552）：已注册工具全量
   * 目录（含 owner 分组锚点，cr-582 补齐）+ 生效集（行集投影）。宿主
   * agent-admin 行拿目录数据源。
   */
  assemblyToolsView(): {
    tools: ReturnType<ConversationService['toolsCatalog']>;
    enabled: string[];
  } {
    const all = this.ctx.tools.list();
    const config = this.readConfig();
    // 现算不经缓存：预览语义 = 当前落盘态的镜像（写口落盘后立即可见）
    const registered = all.map((t) => t.name);
    return {
      tools: this.toolsCatalog(),
      enabled: this.faceOfConfig(config, registered) ?? registered,
    };
  }

  /** 生效工具调用模式（估算面 / 真 run / 指纹键三处同口径——会话覆盖经 convSettings 垫片现读） */
  private modeOf(config: AgentConfig, conversationId?: string): ToolMode {
    return effectiveToolMode(config, conversationId, {
      convSettings: this.ctx.get('convSettings', false) as
        | { effective(conversationId: string): { toolMode?: ToolMode } }
        | undefined,
    });
  }

  /**
   * LLM 工具面单源（cr-593；cr-1049 两步投影）：发现步（discoverTools——
   * discover 谓词按投影上下文过滤）∩ 行集词形展开（toolFaceOf）→ 模式
   * 处理步（narrowToolsByMode——主线 router dispatch 同口径单源引用）。
   * 估算面（toolDefs）与真实 run（driveRun / reviewRun）共用——此前
   * run 面不收窄：tc-programmatic 会话估算报 mode 集而真 run 拿全量面
   *（Agent 自省「生效集 1 个工具」的实锤根源）。面上下文经 run 参分档：
   * 会话身份三面同读，run meta 只有真 run 带（cr-1925 §3.2 ①）。
   *
   * 渐进暴露轴（cr-1951）：带 run meta 时面拆两层——tools（进 request.tools，与无 run 事实
   * 的基线逐字节一致：KV cache 前缀不因机制轮的载体进面失效）+ deferred（只因 run meta 发现、
   * 经 invoke 按名可达；splitDeferredFace——invoke ∈ 面才拆，否则载体照旧进 tools）。无 run
   * meta（估算 / 快照 / 指纹）deferred 恒空。
   */
  private llmToolFace(
    config: AgentConfig,
    conversationId?: string,
    run?: { meta?: Record<string, unknown> },
  ): { tools: string[]; deferred: string[] } {
    const allDefs = this.ctx.tools.list();
    const mode = this.modeOf(config, conversationId);
    // 两步投影·①发现：discover 缺省 true（普通工具零感知）；入口工具
    //（run_code 等）谓词按生效模式判定。面上下文三事实（cr-1925 §3.2 ①）：
    // 键形（conversationId）/ 会话身份（快照 origin——会话事实，三面同读）/ run meta
    //（只有 driveRun 传入——估算 / 预览面缺席，run 门控工具不进估算面）
    const sessionOrigin = this.sessionOriginOfSid(conversationId);
    const faceCtx = {
      toolMode: mode,
      agentId: config.id,
      conversationId,
      ...(sessionOrigin !== undefined ? { sessionOrigin } : {}),
    };
    const discovered = discoverTools(allDefs, run?.meta !== undefined ? { ...faceCtx, meta: run.meta } : faceCtx);
    const disc = new Set(discovered);
    // 常规候选面 = 行集展开 ∩ 发现步（tc-base 终值 / 扩展档回退值）
    const resolved = this.faceOfConfig(config, discovered) ?? discovered;
    const baseFace = resolved.filter((n) => disc.has(n));
    // 扩展档回退留痕（cr-1021）：生效模式为扩展档但发现步无入口工具
    //（模式行被摘/被停用）→ narrowToolsByMode 回退 baseFace——warn 非静默
    if (mode !== 'tc-base' && mode !== 'tc-none'
      && !allDefs.some((t) => t.modeEntry === mode && disc.has(t.name))) {
      this.ctx.logger.warn(
        '[conversation] ' + mode + ' 会话无入口工具（模式行未装/被停用）——LLM 工具面回退常规面：'
        + config.id + (conversationId ? ' @ ' + conversationId : ''),
      );
    }
    const face = narrowToolsByMode(baseFace, discovered, allDefs, mode);
    if (run?.meta === undefined) return { tools: face, deferred: [] };
    // 基线发现集 = 同上下文去掉 run meta（会话事实照算——任务会话的 submit 是会话条件可见，不拆）
    return splitDeferredFace(face, discoverTools(allDefs, faceCtx));
  }

  /**
   * 生效工具集（agents/tool-defs 估算面——Token 仪表固定开销，cr-582；
   * 主线 web-api 同构）：可见面 = 两步投影发现步（preview 无会话授权
   * caps 面——授权在执行时 gate〔cr-527 A14〕，LLM 面不按会话收窄）；
   * config.rows 点名 ∩ 可见面；模式收窄单源引用主线纯函数（估算与真实
   * run 同口径），会话覆盖经 convSettings 垫片现读。
   */
  toolDefs(conversationId?: string): {
    names: string[];
    defs: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
  } {
    // 会话快照合成（cr-1380 A1）：估算面与真实 run 同口径（cr-1049 教训）
    const config = conversationId !== undefined ? this.effectiveConfigOf(this.readConfig(), conversationId) : this.readConfig();
    const allDefs = this.ctx.tools.list();
    const names = this.llmToolFace(config, conversationId).tools;
    // cr-1819：估算面与真 run 同一压缩投影（projectToolSpec——摘要 + 参数首
    // 分句）；此前原文直达，模型面瘦身后仪表会高估固定开销。cr-1933：压缩前置条件
    // 同源（disclosureFor——help 不在面的会话按全文估算，与真 run 一致）
    const disclosure = disclosureFor(names, this.modeOf(config, conversationId));
    return {
      names,
      defs: allDefs
        .filter((t) => names.includes(t.name))
        .map((t) => {
          const spec = projectToolSpec(t, disclosure);
          return { name: spec.name, description: spec.description ?? '', parameters: (spec.parameters ?? {}) as Record<string, unknown> };
        }),
    };
  }

  /** 会话工具面（公开读面，cr-1392 F2）：经会话快照合成 config 后走
   *  toolFaceOf——有 tools 快照即收窄，无快照返回 undefined（调用方按
   *  全量处理）。消费方：ac-run-code 的子调用投影（软取，无硬依赖）。 */
  toolFaceOf(conversationId: string): string[] | undefined {
    // **无 tools 快照 = 不收窄**（返回 undefined，调用方按全量处理）——
    // 不能返回「展开原 rows 的结果」：那两者不可区分，普通会话会被误收窄
    const snap = this.readSessionSnapshot(conversationId);
    if (snap?.tools === undefined) return undefined;
    return this.faceOfConfig(this.effectiveConfigOf(this.readConfig(), conversationId));
  }

  /** 工具面（行集投影——AgentConfig.rows 点名 ∨ 行引用解析；缺省 = 全部注册）。
   * cr-1114 批1 活查询化：展开每次现算（rowToolFace = 注册面 listWithOwner
   * 按 fiber 归属分组——懒注册行 boot 后注册即感知，快照缓存退役）。
   * 行 id 展开（cr-590）：条目词形 = 行 id 时换行工具名（'fs-tools' →
   * read/write/edit）；工具名词形原样透传（visible ∩ 在 toolDefs/run
   * 装配处收敛）。cr-1007：白名单重建含无工具基础行——已知行 id 而
   * rowTools 无键 = 无工具面行，滤除（不透传——face 只出工具名）。
   *
   * include / exclude 加减法单源（cr-1965）：两表各自展开到工具名后做差——
   * resolveToolNames 的词级 exclude 在展开边界之前（exclude: ['read'] 减不掉
   * include: ['fs-tools'] 展开出的 read），故本函数不走它的 exclude 合成，只认词形。
   * fullSet = include 缺席（{exclude} 单独出现）时的全集，由调用方持（注册面全集 /
   * 发现步结果——各调用方的「全集」不同，本函数不猜）；fullSet 也缺席 = 返回
   * undefined，与 rows 缺席同信号（调用方按全量处理）。会话快照 tools 恒为展开后的
   * string[]（spawn 侧就地求值 exclude），不走减法分支。 */
  private faceOfConfig(
    config: { rows?: string[] | { include?: string[]; exclude?: string[] } },
    fullSet?: string[],
  ): string[] | undefined {
    const rows = config.rows;
    if (rows === undefined) return undefined;
    const rowTools = this.rowToolFace?.();
    const expand = (tokens: string[]): string[] => tokens.flatMap((token) => {
      const tools = rowTools?.[token];
      if (tools !== undefined) return tools;
      if (this.allRowIds?.has(token) === true) return []; // 无工具行——滤除
      return [token]; // 工具名/动态注册词形——透传（visible 收敛）
    });
    // 展开去重保序（多行别名/点名并集不产重复名——LLM schema 面干净）
    if (Array.isArray(rows)) return [...new Set(expand(rows))];
    const excluded = new Set(expand(Array.isArray(rows.exclude) ? rows.exclude : []));
    const included = Array.isArray(rows.include) ? expand(rows.include) : fullSet;
    if (included === undefined) return undefined;
    return [...new Set(included.filter((n) => !excluded.has(n)))];
  }

  /** 跨壳回复（邮局投递——sender 端点可达性由邮局路由判定） */
  private async postReply(to: string, uuid: string, text: string, orig: AnyEnvelope, runId: string, wallMs?: number, sentAt?: number): Promise<void> {
    // 事件信封没有回信面（cr-1520）：replyTargetOf 已返 null，正常路径到不了这里
    // ——类型收口（下方读 replyConversation 只对话语形成立）
    if (isEventEnvelope(orig)) return;
    // 自回环防线（cr-638）：目标 = 本壳 agent 即自己回自己，投递会再拉一轮
    // run（预算耗尽前反复自答、用户侧却收不到终稿）。fail-open 到日志——
    // 正常路径（user / 跨壳 agent）永不命中。
    if (to === this.agentId) {
      process.stderr.write('[shell] 终稿回信目标 = 自身（' + to + '），已跳过投放（replyTo 缺省回环）\n');
      return;
    }
    const replyConversation = replyConversationOf(orig);
    // 终稿回信恒用**原会话键**（cr-1370 B6 / 退役 cr-1046 绕行）：
    // cr-1046 当年把投 user 的键改成 user⇄本 agent 对桶，绕的是「原会话键在
    // 跨壳/自会话 run（designer~news 的 done-reply）上投 user 撞 registry 参与者
    // 校验」。该病灶已由 cr-1213 键形权威制根除（登记表按键形反演名册 + union
    // 语义），绕行可退——退回后同一会话的 user 域行落在**同一个 uuid 桶**，
    // 不再被劈成 `<agent>~user` 对桶（dev 数据根 10 桶分裂即此因）。
    // 注：对桶键（user⇄agent 1v1）天然与原键同值，行为不变。
    // 注：对桶键（user⇄agent 1v1）天然与原键同值，行为不变。群广播信封
    // 恒 null 不进本函数（replyTargetOf）——终稿不落群 IM 账本（cr-1547）。
    const replyUuid = uuid;
    const reply = {
      uuid: replyUuid,
      requestId: 'reply-' + orig.requestId,
      sender: this.agentId,
      to,
      kind: 'message' as const,
      // sentAt（cr-1552 补 cr-1485 漏网点）：终稿回信打戳 = 本域终稿行
      // timestamp 同值（调用方传入；缺省回落 now——非 run 收束路径的回信）。
      // 缺戳时 user 桩回落落行时刻（投递延迟后），而 user 域出站行是 send
      // 时刻——「用户在答一送达前发出第二问」场景下答一入站行 ts 晚于第二问
      // 出站行 ts，foldUserReplay 按 ts 归并便把答一排到第二问之后。
      sentAt: sentAt ?? Date.now(),
      // payload.run（cr-595）：终稿产生 run 的键——user 壳写穿 user 账本时
      // 盖 source=run:<id> 戳，webui history 据此联查 agent 账本 journal 带出
      // 思考/工具卡（D4.2）。缺席 = 读侧无键可联（刷新后只剩终稿文本）。
      // replyConversation（cr-711）：任务发起会话键原样回带——父壳据此把
      // 子 Agent 完成回执投回发起会话（user⇄父），而非唤醒父⇄子对桶。
      // completion 标记（cr-712）：回信（而非任务信封）才携带——收方据它
      // 判定「完成回执」转投发起会话；任务信封只带 replyConversation 不带
      // 此标记（判据混用会把委托任务当回执吞掉）。
      payload: {
        text,
        run: runId,
        // cr-1344：终稿墙钟随信透传——user 桩落 user 域入站行携带（读面
        // 「用时」段与 steps 联查同 settle 行口径；跨壳 agent 收信方无消费）
        ...(wallMs !== undefined ? { runMs: wallMs } : {}),
        ...(replyConversation !== undefined ? { replyConversation, completion: true } : {}),
      },
    };
    // 回程对称换轨（cr-863 盘面会合）：本壳是子壳、回信目标 = 父——
    // deliver() 双层会合：活父直投（父锁 → ipc），父缺席/陈锁落其会话
    // inbox（父 boot 的 recoverPendingInbox 消费——R2 既有面，requestId
    // 幂等）。直投竞态失败落 inbox = 信等人（父换代窗口的合法延迟而非
    // 丢失——矩阵「owner 缺位产生延迟」原则）。
    // 子 Agent 回信直投（cr-710）：子壳注册的端点是 `<parent>--<child>`
    //（boot 影子形态），裸子 id 在宿主可达表恒缺席——投邮局会触发宿主
    // ensureHook 按需拉起一个同 id 的顶层幽灵身份（空 config），回信即误投
    // 且互答链跨身份延续。在管（subagent 行持有句柄或物化清单）= 直投其
    // ipc；已退出的子 Agent 直接丢弃（不投邮局防幽灵）。
    const children = this.ctx.get('subagents', false) as OwnedChildFace | undefined;
    if (children?.ownsChild?.(to) === true) {
      const delivered = await children.deliverToChild?.(to, reply) ?? false;
      if (!delivered) {
        process.stderr.write('[shell] 回信目标 ' + to + ' 是本壳子 Agent 但当前不可达（已退出/无活锁）——不投邮局（防幽灵顶层身份）\n');
      }
      return;
    }
    await this.sendEnvelope(reply);
  }

  /**
   * 群成员流未发言自注（cr-1558 / cr-1894）：向自己的成员流投一封事件信——
   * EventEnvelope（origin:'mechanism'——会话状态机自己的纠正注入，无发送方）。
   * 投递方式：mute=false → queue（缺省形态：收束点门仍持有 → 入队 + inbox
   * durable → 链跑立即消费成纠正轮，模型当场决定发送或静默）；mute=true →
   * silent（纠正轮自身再失败的形态：只落 context 行、不唤起——一条链至多唤醒
   * 一次）。壳内直达 receiveEnvelope（不经邮局——目标就是本壳）；requestId 锚
   * runId 幂等。回放：source:'event' 为机制词 wrapper 档，historyMessagesFor 以
   * <system-reminder> 包裹进 user 位——模型复读即见。失败不阻断收束（便签是
   * 认知纠正，非投递事实）。
   */
  private async noteGroupUnsent(uuid: string, runId: string, mute: boolean): Promise<void> {
    const note = makeEventEnvelope({
      uuid,
      requestId: GROUP_UNSENT_PREFIX + runId,
      to: this.agentId,
      origin: 'mechanism',
      // 措辞双向：既纠正「以为说了其实没说」，也教正确的静默形态——与
      // GROUP_CONTRACT_TEXT 同形（silent=true 显式标记后不再输出文本）；「（沉默）」
      // 这类旁白本身也是一个不发送的终稿，会被再捕获一次（不写 = 不注）。
      // cr-1894：本信即纠正轮的触发器——「现在决定」明示决策时点，不再隔轮补发。
      text: '[群聊提示] 你上一轮输出的文本没有发送到群聊、群成员看不到——群内发言只能调用工具 send_group，不经工具调用的输出无人看到。现在决定：若那些内容值得群成员看到，用 send_group 发送；若决定保持静默，调用 send_group 并设 silent=true（显式的沉默标记），然后直接结束、不要再输出文本。',
      delivery: mute ? 'silent' : 'queue',
      sentAt: Date.now(),
    });
    try {
      await this.receiveEnvelope(note, { fresh: true });
    } catch (err: unknown) {
      process.stderr.write('[shell] 群成员流未发言自注失败（' + uuid + '）：' + String(err) + '\n');
    }
  }

  /** peer 代答桥回投（cr-1366 U.3）：本会话登记了 opened 提问 → 终稿即答案，
   *  投 interactionReply 回发起壳（正文标记协议退役——壳按桥登记自动回投；
   *  一次一答，消费即清桥）。走 deliver() 双层会合：无邮局形态也能投。
   *  与 postReply 的正常终稿回信并行——发起壳收 interactionReply 转
   *  store.reply（ledger-only），收正常终稿则落账。 */
  private async replyPeerBridge(uuid: string, text: string): Promise<void> {
    const bridge = this.peerBridge.get(uuid);
    if (bridge === undefined) return;
    this.peerBridge.delete(uuid);
    try {
      await deliver(this.agentPaths, {
        uuid,
        requestId: 'peer-answer-' + bridge.interactionId,
        sender: this.agentId,
        to: bridge.asker,
        kind: 'message',
        sentAt: Date.now(), // cr-1552：与 postReply 同款补戳（cr-1485 漏网点）
        // silent（cr-1542）：代答只落对方账本、不唤起对端 run（原 budget:0）
        payload: { delivery: 'silent', interactionReply: { id: bridge.interactionId, answer: { answers: [text] } } },
      });
    } catch (err: unknown) {
      process.stderr.write('[shell] 代答回投失败（' + bridge.interactionId + '）：' + String(err) + '\n');
    }
  }

  /** agent 域会合寻址（cr-863 → cr-1396 改名：原 parentPaths，子→父回程面
   *  随铸子退役；peer 代答桥 / interactionOpened 推送仍用——agents/<id>/
   *  顶层域，与 host/orchestrate 拉壳寻址同款代数）。 */
  private get agentPaths(): RendezvousPaths {
    return {
      agentDirOf: (id) => path.join(this.dataRoot, 'agents', id),
      sessionDirOf: (id, conv) => path.join(this.dataRoot, 'agents', id, 'sessions', conv),
    };
  }

  /**
   * 交互开启通知信封（cr-1366 U.3 统一词汇，子域面与 peer 面共用）：
   * payload 带完整 record（对端零盘读）+ replyConversation（回投键）。
   * requestId = iopen-<interactionId>（直投幂等与 inbox 文件名同键）。
   * 投递 = 缺省 queue（cr-1542：一次唤醒是缺省，无续跑概念）。
   */
  private async pushInteractionOpened(
    target: string,
    uuid: string,
    record: { id: string; key?: unknown; payload?: unknown },
  ): Promise<void> {
    const text = openedNoticeText(target, this.agentId, record);
    const env: Envelope = {
      uuid,
      requestId: 'iopen-' + record.id,
      sender: this.agentId,
      to: target,
      kind: 'message',
      payload: {
        text,
        // 回投键（子域面 = 父会话键；peer 面 = asker~peer 桶）
        replyConversation: uuid,
        interactionOpened: {
          record: {
            id: record.id,
            kind: 'ask_questions',
            key: typeof record.key === 'string' ? record.key : '',
            payload: record.payload ?? null,
          },
        },
      },
    };
    await deliver(this.agentPaths, env);
  }

  /** 跨壳信封发送（邮局 dispatch——deliver 跨壳面 / 群扇出 / postReply
   * 共用）。断链重试（cr-628/629）：宿主重启窗口（restart_host / 崩溃
   * 复活）邮局管道断——send 抛错后弃连接重连重试（run 键行只能经邮局
   * 到达 user 壳，一次失败即丢 = 刷新后 run 蒸发）。10 次 × 2s ≈ 20s，
   * 覆盖宿主复活档（supervisor 重拉退避基档 1.5s + boot 秒级）。 */
  async sendEnvelope(env: AnyEnvelope): Promise<void> {
    if (this.postOfficeAddress === undefined) {
      throw new Error('邮局未装配（CLI 直连形态）——跨壳投递不可用');
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await this.ensureOutbound();
        await this.outbound!.send(env);
        return;
      } catch (err) {
        if (attempt >= 9) throw err;
        this.outbound?.close();
        this.outbound = null;
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  }

  /** 邮局连接惰性建立（postReply / 断链重连共用半边） */
  private async ensureOutbound(): Promise<void> {
    if (this.outbound !== null) return;
    const { IpcClient } = await import('ac-envelope-core');
    const client = new IpcClient();
    await client.connect(this.postOfficeAddress!);
    this.outbound = {
      send: (e: AnyEnvelope) => client.send(e),
      close: () => client.close(),
    };
  }

}

// 服务键 'conversation' 的 Context 类型面由本包声明（cr-1680：主线 ac-conversation
// 退役删除后本行是唯一提供者。此前不重复 declare——全局合并同键须同类型，键类型
// 一直指向未装进壳的主线实现，消费方靠根 tsconfig 全包扫描间接拿到）。
declare module '@agentchat/cordis' {
  interface Context {
    conversation: ConversationService;
  }
}

/** conversation 行工厂（boot rowAssemblers 装配） */
export function makeConversationRow(options: ConversationRowOptions): Plugin {
  return {
    name: 'shell-conversation-row',
    // tools = run 装配硬依赖（cr-639）：llmToolFace 每轮 run 要 ctx.tools
    // 投影工具面——此前未声明，事件派生异步链（late-reply 唤醒等）里属性
    // 访问抛 "cannot get property tools without inject"，被发起方 .catch
    // 静默吞掉 = 唤醒 run 从未真正拉起（cr-636 报告与 run 7vmy 丢失同根因）。
    inject: ['agentLoop', 'ledger', 'tools'],
    apply(ctx: Context) {
      ctx.plugin(class extends ConversationService {
        constructor(c: Context) { super(c, options); }
      });
      // cr-1676：壳侧 CONVERSATION 段 + 群节奏引导——此前挂在未装进壳的主线
      // ac-conversation 上，群成员 run 的 system prompt 从无群成员表/群简介
      registerConversationSections(ctx);
      // cr-1865：ENV_WORKDIR 段复活（[工作目录] / [Agent 私有工作区] / [路径穿透
      // 白名单]）——cr-955 随 ac-workspace 行整体删除后无注册方；会话挂载工作区
      // 按 conversationId 解析，与指纹 workspace 键 / 快照对账同住本行
      registerWorkdirSection(ctx);
    },
  } satisfies Plugin;
}
