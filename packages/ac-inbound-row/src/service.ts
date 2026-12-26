// ============================================================
// service.ts —— 入向通道宿主行服务（cr-1404 P2）
//
// 宿主侧通道域机制全量（§2）：适配器收发 · 白名单 · 配对表 · 判定投递 ·
// 终稿捕获 · outbound 回程路由 · 超时。判定智能租用壳 run（判定 Agent），
// 机制状态恒在宿主——本服务不含任何 Agent 实体。
//
// 关键链路（§2.1 非阻塞时序）：
//   适配器 onMessage → 白名单 → 配对登记 pending → 判定投递（信封，meta
//   带 inboundRequestId + origin:'inbound'）→ 判定 run 起跑
//   run-started 帧（宿主已观察）→ meta.inboundRequestId 命中 → 绑定 runId
//   run/settled 帧 → (conversationId, runId) 精确命中 → outbound 回发 → completed
//   （起跑前拦截 veto 不发 run-started：收束帧带驱动信封 id——run-end 行 envelopeId——
//   按它补绑未绑的派活条目，两账当场结算；cr-1618）
//
// 宿主观察面 = ac-post-office stream-bridge 投影处的 post-office/frame-projected
// 通知（cr-1403 P1.5 ② 铺底，cr-1404 消费）。交互（ask_questions / 审批卡）同走该面：
// durable-interaction/opened·replied·closed 帧（cr-1709——cordis 事件不出进程，壳行的
// durable-interaction 事件宿主侧收不到）。
//
// 任务账（cr-1599 B1 / cr-1600 B2，tickets-plan §3.0–§3.7）：reception 的第二本账——
//   dispatch_task 过三闸 → 行内 register（铸会话之后、配对登记之前；记账失败照投，P8）
//   → ticketId 随信封 meta 与配对条目下发 → run-started 绑 run / run-settled 记 outcome
//   （steer 并入随主结算；interaction 开 / 答 / 关 记 blocker 出账）
//   取消 = 账面 cancelled + 配对表 cancelled + 活壳 queue-remove / interrupt（尽力）；
//   判定输入并入任务段；派活收束投判定会话结束通知（配对表未命中时以任务账为路由依据）。
//   channel:webui（cr-1898）：WebUI 运营者前台作为虚拟通道——webui 适配器无连接、出向只落通信卷；
//   web-api 对其判定会话的发言经 deliverInbound 走本条入站链（白名单 / 幂等 / 配对 / 判定信），
//   dispatch_task 核心路径零改动；回程（终稿 / send_reply / 结束通知产出）由判定会话通信卷 im 视图呈现给运营者。
//   channel:system（cr-2015）：系统内部源作为虚拟通道——内部告警枢轴（ac-alerts）经 deliverSystem
//   走本条入站链进判定会话，由判定者 dispatch_task 决定哪个会话处理（无人在场的触发源必经判定）。
//   出口显式化（cr-1908）：通道出口 = 配置 egress × 适配器能力 → self / none / redirect（resolveEgress），
//   全部出向点经 sendRouted 按出口路由——不再默认「来源通道能发」（事件源 / webui = none，CI 可 redirect 到 IM）。
//   判定会话全局一条（cr-1899）：判定者是职位不是 Agent——agentId / tools / workspace /
//   timezone 住全局块 inbound.reception（ensureReception：读块 → 低权校验 → 铸 / 采用 uuid →
//   重定向表 → session.register，与通道启停解耦，零通道在场仍在场）；配对 / 两本账 / 注册表
//   全部寻址同一 uuid；跨源不并批（judgeDeliveryOf：判定会话上 pending 条目全属本通道才 steer）。
//   B3 强度 Gate（cr-1601）：bot 作者只登记 observed 票、不起判定 run；
//   B6 线程键（cr-1602）：同线程键的后续事件直通所属票（threadPassthrough，与 dispatch_task 同一事务尾）；
//   B4 看护（cr-1603，custody.ts 纯逻辑）：循环 / 预算走帧面、停滞走定时扫（对账补结之后才判），
//   介入三级 nudge → escalate → stop（记录 append-only 落票面）。
//   对账补结（cr-1622，sweepReconcile——60s 扫首位）：帧是通知不是账本，宿主重启窗口 / 壳连接
//   中断时收束帧永久丢失；回读会话账本收束切片，按收束帧同形重进 onFrame——两账结算、回程、
//   结束通知与帧路径逐字同一条，不再等配对超时。
//   cr-1608：预算缺省不限——只观测不介入（任务中断成本 > 超量 token 成本）；显式阈值也只登记
//   越线 + 日志，绝不 steer / 投判定会话 / 终止 run；用量记账照旧。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { formatAgo, formatSpan, formatStamp, formatStampMinute } from './time.ts';
import { normalizeInboundText } from './text.ts';
import { Service, type Context } from '@agentchat/cordis';
import { PairingTable, isAllowedSender, plainify, splitText, type SettleOutcome } from 'ac-inbound-core';
import type { ChannelAdapter, InboundMessage, OutboundMedia, PairingRecord, Recipient, SourceTriple } from 'ac-inbound-core';
import { issueConversationId, issueRequestId, makeEventEnvelope } from 'ac-envelope-core';
import { createQqBotAdapter } from 'ac-im-qqbot';
import { normalizePoolModels, splitModelRef, type LlmPoolEntry } from 'ac-llm';
import { credentialsOf, parseInboundConfig, type InboundChannelConfig, type ReceptionConfig, type RouteTemplate } from './config.ts';
import { readWorkspaces, runEndsOf, type RunEndSlice } from './history.ts';
import { saveImagesIntoText } from './image.ts';
import { createWebuiAdapter } from './webui-adapter.ts';
import { createSystemAdapter, SYSTEM_ADAPTER_ID, SYSTEM_SENDER_ID } from './system-adapter.ts';
import { makeSecretRedactor } from 'ac-sandbox-core';
import { readAgentConfig, recordOf, resolveToolNames, settingLayers } from 'ac-agents-core';
import { ExternalLedgerWriter, RUN_FINISH_LABEL, runDeliveryStateOf, type RunDeliveryState } from 'ac-ledger-core';
import { RUN_FINISH_WORDS, TicketRejectedError, TicketTable, usageOf, type CustodyKind, type CustodyLevel, type DispatchOutcome, type DispatchSettled, type RunFinish, type Ticket, type TicketDispatch, type TicketIntervention, type TicketUsage } from 'ac-ticket-core';
import { DEFAULT_CUSTODY, LoopTracker, judgePhase, runKeyOf, type CustodyBucket, type CustodyConfig, type PhaseSuspect } from './custody.ts';

/**
 * 任务账登记的来源面（cr-1602 B6）：配对条目的子集——判定者 dispatch_task 传入站条目本身，线程直通
 * 合成同形对象（入站键 + 来源三元组 + 线程键）。两账关联只经这些键抄写，不读其余字段（P7）。
 */
type TicketOrigin = Pick<PairingRecord, 'requestId' | 'source' | 'thread'>;

/** 看护信的事实词（升级信标题：票 X（decision）<词>——<detail>） */
const CUSTODY_KIND_WORD: Record<CustodyKind, string> = { loop: '疑似循环', stall: '疑似停滞', budget: '预算越线' };

/** 邮局最小面（宿主 boot 注入单例；dispatch_task 为投递执行器） */
export interface PostOfficeLike {
  dispatch(envelope: unknown): Promise<unknown>;
}

/** approval 合法档位（档位序 deny < ask < allow-sandbox < allow-full） */
const APPROVAL_TIERS = ['deny', 'ask', 'allow-sandbox', 'allow-full'] as const;

/** 通道配置字形（宿主行 options——boot 装配传入） */
export interface InboundRowOptions {
  dataRoot: string;
  postOffice?: PostOfficeLike;
  /** 行集目录（判定 Agent 配置读口径——低权校验用；缺省 = 数据根 row-catalog.json） */
  catalogFile?: string;
  /** 宿主服务台（新会话登记 session.register——dispatch_task new 形态） */
  desk?: { handle(frame: { svc: string; reqId?: string; payload: unknown }, senderSocket: unknown): Promise<unknown> };
  /**
   * 适配器工厂（测试注入 fake / 第一方装配期追加）。生产态扩展点不是它——是
   * 服务面 `inbound.registerAdapter`（cr-1913：宿主面插件行 apply 内调用；
   * 注册随调用方 fiber 生命周期，行卸载自动撤）。缺省内置 qqbot / webui。
   */
  adapterFactories?: Record<string, (cfg: InboundChannelConfig) => ChannelAdapter | null>;
  /**
   * 壳控制面（cr-1600 B2 取消协作，tickets-plan §3.2）：对**活壳**发控制帧——queue-remove
   * 作废未起派活、run-state 对拍后 interrupt 在飞 run。契约：只作用于活壳、不拉起（队列
   * 随壳生灭，拉起空壳去删队列没有意义）；壳不在 / 编排面缺席 → null（良定义降级：账面
   * 与配对表的 cancelled 已确定，只是队列条目留在壳里——其 run 起跑后收束帧也回发不出去）。
   */
  shellControl?: (agentId: string, frame: Record<string, unknown>) => Promise<unknown> | null;
  /**
   * 壳状态镜像读端口（cr-1613 看护按相位判定）：宿主 poller 快照（agentId → 会话活动桶）。
   * 缺席 / 返回 null = 本拍无数据——看护不判（未知不猜）。镜像由宿主侧订阅养活，本行只读。
   */
  runStateSnapshot?: () => Map<string, { conversations: ReadonlyArray<CustodyBucket> }> | null;
}

/**
 * 判定会话登记 origin（cr-1899 全局一条）：前缀 agent:inbound- 命中即前台（前端
 * sessionRoleOf 零改动）；不带通道键——判定会话不属于任何入口。
 */
const RECEPTION_SESSION_ORIGIN = 'agent:inbound-global';
/**
 * 生效中的判定职位（ensureReception 产物，cr-1899）：全局块 + 铸 / 采用的判定会话 uuid。
 * undefined = 全局块缺席 / 低权校验不过（首启 error + 全部通道拒启；热更 warn + 保留旧值）。
 * 不变量：运行时通道在场 ⟹ 本对象在场（reload 先 ensureReception 再启通道）。
 */
interface ActiveReception {
  conv: string;
  agentId: string;
  tools: readonly string[];
  workspace?: string;
  timezone?: string;
}

/** WebUI 运营者通道（cr-1898）：无连接、无 IM 回程——出向只落通信卷（出口 none，cr-1908），交互不转发（运营者在 WebUI 待答卡作答） */
const WEBUI_CHANNEL = 'webui';
/** WebUI 运营者的 openid 词（票 scope / 配对条目 source.openid；隔离态与否都是它——运营者只有一个） */
const WEBUI_OPERATOR_OPENID = 'operator';

/**
 * 出口路由（cr-1908）：通道级解析一次（配置 egress × 适配器能力），全部出向点统一消费——
 * 出向不再默认「来源通道能发」。
 *   · self：回本通道来源 openid（被动锚按来源条目）
 *   · none：无出口——出向只落通信卷（记账 egress:'none'），不发送、不积压、不补发
 *   · redirect：转送到另一通道固定收件人（主动消息；目标通道运行时 + 白名单在发送时判，
 *     不满足 → undelivered 带原因，目标通道该收件人下一条入站时补发）
 */
type EgressRoute =
  | { kind: 'self' }
  | { kind: 'none' }
  | { kind: 'redirect'; channel: string; openid: string };

/** 配置 egress × 适配器能力 → 出口路由：显式配置优先，缺省按能力（有 send → self，无 → none） */
function resolveEgress(cfg: InboundChannelConfig, adapter: ChannelAdapter): EgressRoute {
  if (cfg.egress === false) return { kind: 'none' };
  if (cfg.egress !== undefined) return { kind: 'redirect', channel: cfg.egress.channel, openid: cfg.egress.openid };
  return adapter.send === undefined ? { kind: 'none' } : { kind: 'self' };
}

function egressText(route: EgressRoute): string {
  return route.kind === 'redirect' ? 'redirect → ' + route.channel + ':' + route.openid.slice(0, 12) : route.kind;
}

/** 每次 reload 的通道运行时（入口 + 出口属性；判定会话不在通道上——cr-1899 全局一条，见 InboundService.reception） */
interface ChannelRuntime {
  cfg: InboundChannelConfig;
  adapter: ChannelAdapter;
  egress: EgressRoute;
}

/** 持久化交互记录最小面（ac-durable-interaction DurableInteraction 子集） */
export interface InteractionRecord {
  id: string;
  /** 路由身份 = conversationId（durable-interaction 约定） */
  key: string;
  kind: string;
  payload: unknown;
}

/**
 * 交互帧载荷 → 记录形（cr-1709）：ask_questions 的前端 wire 形把 payload.questions 上提
 * 顶层并剥除 payload（ac-post-office stream-bridge interactionWireOf，主线 ws-bridge 同义）
 * ——本行收到的是投影后的前端帧，在此还原 payload 形；其余 kind 帧载荷即记录形。
 */
function interactionRecordOf(wire: unknown): InteractionRecord {
  const w = wire as Partial<InteractionRecord> & { questions?: unknown };
  if (w.payload === undefined && Array.isArray(w.questions)) {
    return { ...w, payload: { questions: w.questions } } as InteractionRecord;
  }
  return w as InteractionRecord;
}

/** 帧通知载荷（ac-post-office events.ts） */
interface FrameProjectedPayload {
  agentId: string;
  frame: { type: string; data: { args: unknown[] } };
}

/** 适配器工厂签名：通道配置 → 适配器；null = 凭据不可用（通道不启动，可 reload 重试） */
export type AdapterFactory = (cfg: InboundChannelConfig) => ChannelAdapter | null;

/**
 * 内置适配器（cr-1913 起与第三方同一注册面的第一个提供者——构造期经
 * registerAdapter 注册；id 与 ac-plugin-core BUILTIN_INBOUND_ADAPTER_IDS 对齐）。
 * webui / system 是无连接虚拟通道（入站分别经 deliverInbound / deliverSystem 直送）。
 */
const DEFAULT_FACTORIES: Record<string, AdapterFactory> = {
  webui: () => createWebuiAdapter(),
  system: () => createSystemAdapter(),
  qqbot: (cfg) => {
    const creds = credentialsOf(cfg);
    if (creds === null) return null;
    return createQqBotAdapter(creds);
  },
};

/**
 * 工作类行 id（§5.1 判定 Agent 低权要求的判据）：判定层无执行职责——越界
 * 后果上限 = 消息投错会话，不承担文件/命令/浏览器/子代理执行。
 *
 * 注意：判据是**行 id**（resolveToolNames 返回行 id 清单，非工具名）——
 * 一度误按工具名（read/pwsh…）写，导致 fs-tools 这类行漏检。
 */
const WORK_ROWS: ReadonlySet<string> = new Set([
  'fs-tools', 'fs-search', 'shell-tools', 'str-replace-editor', 'run-code',
  'browser', 'web-tools', 'harness-tools', 'mcp', 'subagent', 'sap-adt',
  'bench', 'plugin-dev', 'restart', 'messaging-tools', 'computer', // computer use 是执行面（cr-2032 补——判据漏行 = 判定者可截屏点鼠标）
]);

/** 判定 Agent 低权校验结果 */
export interface LowPrivilegeCheck {
  ok: boolean;
  /** 违规工作类工具（ok=false 时在场） */
  offending?: string[];
  error?: string;
}

/**
 * 前台判定会话缺省工具面（cr-1437 能力面固化）：dispatch_task/conversations/
 * send_reply/notify——「按什么分派/在飞什么/给用户回什么/主动通知」。
 * cr-1451 补 load_skill：判定会话挂靠工作区后，工作区约定目录（skills/）
 * 的手册以技能目录注入——技能正文要经 load_skill 拉取，缺它则看得到
 * 卡片却打不开（实测：手册 skill 注入在场，工具面被固化吃掉加载入口）。
 * load_skill 是只读加载器，不进 WORK_ROWS 低权判据。
 * cr-1914：补 session_digest——判定会话同样会触发归档整理轮（archive 行
 * requestArchive 注入整理请求，要求调 session_digest 提交），缺它在受限
 * 工具面里时归档轮只能手工替代；守卫语义不变（仅整理轮 meta 放行，见
 * ac-shell-rows/src/archive.ts），非工作类工具不进 WORK_ROWS。
 */
/** 内容指纹幂等窗（cr-1453：平台消息 id 缺席时的去重窗口） */
const CONTENT_DEDUPE_MS = 10 * 60_000;

/**
 * 判定投递单批图片附件上限（cr-1460）：判定者只为「认出是什么/交给谁」看图，
 * 张数一多就变成图像分析会话——且 attachments 会随每次回放重进上下文。
 * 超出部分只在 [图片] 段列落盘路径（可引用），不挂多模态。
 * 5 = 与 ac-fs-tools read_image 单次注入上限同口径。
 */
const MAX_JUDGE_IMAGES = 5;
/**
 * 合并投递窗口（cr-1455）：缺省 1.2 秒——够吸收连发/刷屏（实测连发间隔
 * 多在 200~800ms），又短到用户无感（平台侧 2 秒内到达的延迟不可感知）。
 * 配置 0 = 关闭合并（逐条立即投递）。
 */
const DEFAULT_MERGE_WINDOW_MS = 1_200;
/** 单次合并上限（条）：合并不得自己制造超长正文；超出立即转下一批 */
const DEFAULT_MERGE_MAX = 5;

/** 待投递的一条入向消息（cr-1455 合并批次的成员） */
interface DeliveryItem {
  msg: InboundMessage;
  requestId: string;
  receptionConv: string;
  /** 入缓冲时刻（批次内用于算「连发跨度」） */
  at: number;
  /** 崩溃恢复重投（cr-1456）：正文标注「恢复补投」，不按连发跨度渲染 */
  recovered?: boolean;
}


export const DEFAULT_RECEPTION_TOOLS: readonly string[] = [
  // 路由/回执面（notify 退出缺省面 cr-2032：判定账本 52:1、用例不可达——实现保留给显式配置）
  'dispatch_task', 'list_conversations', 'send_reply',
  // 技能（cr-1451：工作区手册）
  'load_skill',
  // 读面（cr-1453）：会话历史 / 跨会话检索 / 分派状态 / 工作区侦察
  'read_conversation', 'search_history', 'dispatch_status', 'probe_path',
  // 记忆（cr-1453）：写口恒落判定者自己的记忆时间线（MemoryService 的
  // agentId 作用域），不碰文件/账本——路由角色需要的「记住用户偏好」
  'memory_write', 'memory_grep',
  // 判定会话归档整理轮的提交载体（cr-1914 → cr-1932）：这是菜单轴「有没有能力」——判定会话的 rows 由本清单
  // 固化（toolsOverride），少了它整理轮载体缺席（carrierAbsent）；可见性另由 run meta.deliverable.via 门控
  //（session-digest 能力行 discover），普通轮不见——不是死配置
  'session_digest',
  // 告警闭卷口（cr-2032；cr-2015 设计「告警必经判定」）：system 通道的信教判定者处置后登记闭卷——
  // 缺省面少了它 = 教了调不了（账本 29 条告警全部只记账）
  'resolve_alert',
];

/**
 * §5.1 判定 Agent 低权校验（cr-1437 扩展为双判据）：
 *
 *  ① Agent 级（原判据）：判定 Agent 行集不含工作类行——判定层无执行职责。
 *  ② 职位级（前台能力面固化）：全局块配了 tools 且清单不含工作类工具 →
 *     豁免 Agent 级行集要求——判定会话的工具面经首投信封 meta.tools 固化
 *     （effectiveConfigOf 合成覆写），与入住者行集无关。前台「可随意换判定者」
 *     契约的安全等价：注入攻击进入判定会话，其工具面仍只有分派/会话/回复/
 *     通知——越界后果上限 = 消息投错会话（与低权 Agent 等价）。
 *
 * 判据② 不含工作类工具 = fail-closed（含 → 职位级豁免失效，回判据①）。
 * ensureReception 校验（首启 + 热切换判定者——cr-1899 全局一次，不按通道）。
 */
export function checkReceptionLowPrivilege(
  dataRoot: string,
  agentId: string,
  catalogFile?: string,
  /** 全局块 tools（判据②；缺省清单 = 仅判据①——缺省前台工具面不含工作类行，走判据①要求 Agent 自证低权） */
  receptionTools?: readonly string[],
): LowPrivilegeCheck {
  // 判据②：职位级能力面在场且干净 → 豁免 Agent 级要求
  if (receptionTools !== undefined && receptionTools.length > 0) {
    const bad = receptionTools.filter((t) => WORK_ROWS.has(t));
    if (bad.length === 0) {
      const cfg = readAgentConfig(dataRoot, agentId, catalogFile !== undefined ? { catalogFile } : {});
      if (cfg === null) return { ok: false, error: '判定 Agent 不存在或配置缺席：' + agentId };
      return { ok: true };
    }
    // 通道级清单含工作类工具——豁免失效，继续走判据①（Agent 级必须自证低权）
  }
  const cfg = readAgentConfig(dataRoot, agentId, catalogFile !== undefined ? { catalogFile } : {});
  if (cfg === null) return { ok: false, error: '判定 Agent 不存在或配置缺席：' + agentId };
  const rows = resolveToolNames(cfg.rows);
  // rows 缺席 = 行集全集（= 全部工作类工具在场）——判定 Agent 必须显式收窄
  if (rows === undefined) {
    return { ok: false, offending: [...WORK_ROWS], error: '判定 Agent ' + agentId + ' 未显式收窄行集——两条路任选其一：① 在其 agent.patch.yml 收窄为前台所需；② 全局块 inbound.reception 配置 tools（前台能力面固化，判定会话工具面与 Agent 行集解耦）' };
  }
  const offending = rows.filter((id) => WORK_ROWS.has(id));
  if (offending.length > 0) {
    return { ok: false, offending, error: '判定 Agent ' + agentId + ' 含工作类工具行（' + offending.join(', ') + '）——§5.1 低权要求 fail-closed 拒启；两条路任选其一：移除这些行，或全局块 inbound.reception 配置 tools（能力面固化豁免）' };
  }
  return { ok: true };
}

/** pending 表注入上限（cr-1418）：判定上下文有界——超出部分只报总数 */
const PENDING_TABLE_LIMIT = 20;

/**
 * 任务账投影上限（cr-1600 B2，tickets-plan §3.4 总量上限）：按任务数截断、省略项计数。
 * decision 不截断，故段体积由条数单控——与 pending 表同值，等人置顶 + 新→旧保住要紧的。
 */
const TICKET_INPUT_LIMIT = 20;

/** 铸新票缺 summary 时的判定摘要回退（投递正文首行，cr-1600）：账要的是「这件事是什么」 */
const TICKET_DECISION_FALLBACK_CHARS = 120;

/** inbound/tickets 读面单次上限（cr-1599 B1）：票面暂无保留策略——先 bounded，省略项计数 */
const TICKETS_RPC_MAX = 200;

/**
 * 入站图片保留期（cr-1420）：24h（与配对表同节奏）。图片只写不删会无限
 * 增长磁盘，且内容属用户隐私面——超过保留期即清（用户若需长期留存，
 * 应自行另存）。
 */
const IMAGE_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * 配对表终态留痕期（cr-1416）：24h。终态条目（已回发/已过期）超期即裁——
 * 诊断面（inbound/list）看当日足够；永久留存是隐私与体积双负担。
 */
const PAIRING_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * 被动回复锚有效期。QQ 官方文档（2026-12-01 核实）分场景：C2C 单聊 60 分钟
 * （每条消息最多回复 4 次）；群聊 5 分钟（5 次，开发者为群主/管理员 50 次）。
 * 现行 outbound 恒走 C2C 端点（群消息在行侧被明确拒绝，cr-1410），msgRef
 * 恒为 C2C msg_id → 取单聊 60 分钟。此前 4.2min 是 bridge.mjs 时代群聊经验值
 * 过保守——长任务收束几乎恒超窗，被动通道（免配额）被无谓绕开。
 * 超窗后带 msg_id 发送会被平台拒，必须回落主动消息（不带锚）。
 * cr-1490 2026-12-01
 */
const PASSIVE_WINDOW_MS = 60 * 60 * 1000;

/**
 * 路径段安全化（openid/msgId 落盘用——防目录穿越）。
 * cr-1431 加强：连点号序列也归一（`..` 只在作为独立段时才有穿越语义，
 * 但落盘文件名里保留它会让审计困惑，且某些平台/工具会二次解码）——
 * 连续两个以上点号压成一个。
 */
function safeSegment(s: string): string {
  const out = s
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(0, 64);
  return out === '' || out === '.' || out === '..' ? 'x' : out;
}

/**
 * 会话键 → 目标 Agent。
 *   · pair 键（a~b）：取非 user 侧；agent~agent 委托桶取右段。
 *   · uuid 键（任务/独立会话）：静态键推不出——回读 `meta/sessions/<uuid>.json`
 *     的 agentId（cr-1414 修：此前直接返 null，导致 dispatch_task new 开出的会话
 *     无法再被 continue 追加（用户补一句就被拒），而 uuid 正是 dispatch_task new 的产物）。
 */
function agentOfConversation(dataRoot: string, conversationId: string): string | null {
  const parts = conversationId.split('~');
  if (parts.length === 2 && parts[0] !== '' && parts[1] !== '') {
    if (parts[0] === 'user') return parts[1];
    if (parts[1] === 'user') return parts[0];
    return parts[1]; // agent~agent 委托桶：to = 右段
  }
  // uuid 会话：登记面 meta/sessions/<uuid>.json（session.register 落盘）
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'sessions', conversationId + '.json'), 'utf8'));
    if (raw !== null && typeof raw === 'object') {
      const agentId = (raw as { agentId?: unknown }).agentId;
      if (typeof agentId === 'string' && agentId !== '') return agentId;
    }
  } catch { /* 缺席/损坏 = 无法判定 */ }
  return null;
}

/**
 * 契约 C4 channel 词形（cr-1596 dispatch-session-contract §四）：
 * '<channelId>@<openid>'——经哪条通道、代表哪个远程用户开立；无用户身份的
 * 来源（事件源）只给 channelId。
 */
function channelWordOf(source: SourceTriple): string {
  return source.openid === '' ? source.channel : source.channel + '@' + source.openid;
}

/**
 * 契约 C1 会话先在（cr-1596 §二）：dispatch_task 任何形态投递前 conversationId 显式
 * 在场——接收侧的对桶缺省（ac-conversation：conversationId ?? pairKey(sender,
 * agentId)）对 dispatch_task 禁用：判定者代用户派活 = 代理投递，必须显式目的地。
 * 缺席 = 拒（不登记配对、不投递）。
 */
function isExplicitConversationId(id: unknown): id is string {
  return typeof id === 'string' && id.trim() !== '';
}
const C1_MISSING_CONVERSATION = '缺少显式目的地 conversationId（契约 C1：会话先在——对桶缺省对 dispatch_task 禁用）';

/**
 * 派活的投递契约（cr-1932 → cr-1945）：判定者代用户派活 = 产出由判定者机器消费——worker 会话
 * 须显式提交。随信封 meta 跨壳（driveRun 信封显式源；inbound 事件首信对无快照键的会话固化契约键）
 */
const SUBMIT_DELIVERABLE = { kind: 'result', via: 'submit' } as const;

/**
 * 交付契约的入站指令（cr-1944）：singles 任务会话的前缀快照不带 run 事实（cr-888），
 * GUIDELINES_SUBMIT 的门控读 request.deliverable（cr-1931）——快照请求永远不满足，段被冻结前缀
 * 吞掉（真机 01a29cdc：19 步未提交、判定者派活正文也没要求）。与 cr-1942 归档请求行同一通则：
 * run 事实层的指令落 history（本轮入站正文），system 字节不动、KV 前缀不受影响。
 */
const DELIVERABLE_CONTRACT_NOTE = '\n\n【交付契约】本任务由判定者（机器消费者）派发，产出不是给人聊天：任务完成时调用 submit 工具提交产出'
  + '（result = 给消费者的完整答复；受阻时 status=blocked 并写清卡点与下一步；产出物给 artifacts 坐标）。提交后产出即登记——'
  + '有补充可再提交一次（内容合并汇总），没有就用一句话收束。不调 submit 的收束会被标为「未提交」、按草稿对待。若本轮工具面没有 submit，直接在终稿给出结论。';


function withContractNote(text: string): string {
  return text + DELIVERABLE_CONTRACT_NOTE;
}

/**
 * 结束通知的投递态标注（cr-1944）：态的判读归 runDeliveryStateOf（ac-ledger-core 五态单点——
 * 壳侧任务回执同读，cr-1939），本函数只是态 → 面向判定者的文案。此前只读 submission：
 * 无契约 / 载体缺席一律读成「未调 submit」——cr-1918 否决能力行的 dispatch_task 假阳性原样存在。
 * none（无契约——普通会话 / 续投到非 worker 会话）不标注。
 */
function deliveryNoteOf(delivery: RunDeliveryState): string {
  switch (delivery) {
    case 'submitted': return '（已显式提交）';
    case 'blocked': return '（受阻提交：run 正常收束，但 worker 声明任务未完成——result 写卡点与下一步建议；按需 dispatch_task 带 ticket 续投）';
    case 'unsubmitted': return '（worker 未调 submit——产出未经它确认，按草稿对待：需确认就 dispatch_task 带 ticket 续问并要求完成后 submit）';
    case 'carrier-absent': return '（worker 会话无提交面——目标 Agent 未装 submit 能力行，产出按普通终稿对待，不是 worker 没交；要显式提交需给目标 Agent 装 submit 行）';
    default: return '';
  }
}

/** Windows 瞬时占用码：rename 撞杀毒 / 索引器短暂锁目标文件（并发 / 高负载下偶发——cr-1767 实测 EPERM；cr-705 同款口径） */
function isTransientRenameError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EACCES' || code === 'EBUSY' || code === 'EPERM';
}
const RENAME_MAX_RETRIES = 10;
const RENAME_BACKOFF_MS = 25;

/**
 * tmp + rename 原子写 JSON（配对表 / 任务账 / 缓冲盘面共用）：rename 撞瞬时占用码时
 * 有界退避重试（25ms 线性退避、上限 10 次，最坏约 1.4s 同步阻塞——只在病态占用下才
 * 付这段代价，落盘频率本身很低）；非瞬时错不重试。仍失败清掉 tmp 残留后抛出，由调用方
 * 按各自口径告警，内存态照走（P8：写失败不阻断派活）。
 */
function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        if (!isTransientRenameError(err) || attempt >= RENAME_MAX_RETRIES) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_BACKOFF_MS * (attempt + 1));
      }
    }
  } catch (err: unknown) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原始错误 */ }
    throw err;
  }
}

/**
 * 收束词归一（cr-1600 / cr-1616）：收束帧与账本 run-end 行同拼写，词表内原样；缺席 / 词外
 * 按 error 记 failed（ok ⇔ completed，架构档 §4.2 #4）。
 */
function runFinishWordOf(finish: string): RunFinish {
  return RUN_FINISH_WORDS.has(finish) ? (finish as RunFinish) : 'error';
}

/**
 * 收束帧的驱动信封 id 集（cr-1618）：envelopeId = 驱动本 run 的信封，inboundRequestIds =
 * 合并消费批的信封 id 集（run-end 行同键投影）。去重保序；非字符串 / 空串剔除。
 */
function envelopeIdsOf(frame: { envelopeId?: unknown; inboundRequestIds?: unknown }): string[] {
  const ids = [frame.envelopeId, ...(Array.isArray(frame.inboundRequestIds) ? frame.inboundRequestIds : [])]
    .filter((x): x is string => typeof x === 'string' && x !== '');
  return [...new Set(ids)];
}

/**
 * 派活失败原因的可读括注（cr-1618 结束通知写明原因）：显式结算的原因（投递失败 / 超时 /
 * 通道停用）原样；run 收束词取词表标注单源（RUN_FINISH_LABEL——此前只拼收束词，判定者要
 * 自己解 max-steps 一类词）。ok / 撤回 / 无原因 = 空串。
 */
function dispatchCauseOf(d: { outcome?: DispatchOutcome; finish?: RunFinish; reason?: string }): string {
  if (d.outcome !== 'failed') return '';
  if (d.reason !== undefined) return '（' + d.reason + '）';
  return d.finish !== undefined ? '（' + RUN_FINISH_LABEL[d.finish] + '）' : '';
}

/**
 * observed 票的所见描述上限（cr-1601 B3）：判定输入的票面行要一眼可读——事件载荷
 * （CI 日志 / JSON）不整段进账，取正文压一行后的前段。
 */
const OBSERVED_DECISION_CHARS = 200;

/** bot 消息 → observed 票的 decision（架构档 §4.1：所见事实的一句话描述）；纯附件消息给计数 */
function observedDecisionOf(msg: InboundMessage): string {
  const line = msg.text.split('\n').map((l) => l.trim()).filter((l) => l !== '').join(' ');
  if (line !== '') return 'bot 作者：' + line.slice(0, OBSERVED_DECISION_CHARS);
  return 'bot 作者：（无文字' + (msg.attachments !== undefined ? '，附件 ' + msg.attachments.length + ' 个' : '') + '）';
}

/**
 * 线程直通的投递正文（cr-1602 B6）：来源标注 + 原消息——执行会话要知道这是所属线程的后续事件
 * （未经判定直通），不是判定者的指令。派活面只带文本：附件不随续投转发，只报个数。
 */
function threadTextOf(msg: InboundMessage): string {
  const who = msg.from.name !== undefined ? msg.from.name + '(' + msg.from.id + ')' : msg.from.id;
  const body = msg.text !== ''
    ? msg.text
    : '（无文字' + (msg.attachments !== undefined ? '，附件 ' + msg.attachments.length + ' 个' : '') + '）';
  const notes = msg.attachments !== undefined && msg.attachments.length > 0
    ? '\n（本条带 ' + msg.attachments.length + ' 个附件，未随续投转发）'
    : '';
  return '【线程续投】线程「' + msg.thread + '」的后续消息，来自 ' + who + '（通道 ' + msg.channel + '，未经判定直通所属任务）\n' + body + notes;
}

export class InboundService extends Service {
  static inject = ['config'];

  private readonly dataRoot: string;
  private readonly po: PostOfficeLike | undefined;
  /** 适配器注册面（id → 工厂；内置 + 宿主面插件行经 registerAdapter 注册） */
  private readonly factories = new Map<string, AdapterFactory>();
  /**
   * boot 收束态（cr-1913）：构造期首次 reload 时宿主面插件行尚未装载（出厂行先 ACTIVE、
   * 插件行后装——适配器注册晚于行构造是常态），未知适配器此时不能判死；宿主 boot 装完
   * 插件行后调 settleAdapters()——仍 unknown 的才是配置错误，**在此处** throw（宿主
   * boot 的 try/catch 逆序收割）。构造期 / 注册回调内的 reload 一律不抛：Service 子类
   * 构造中途 throw 会留下半初始化实例（super 已注册服务、后段未跑——cordis 恢复语义
   * 不保证干净，cr-1913 e2e 实锤：服务从反射存储消失、依赖行 PENDING 零线索）。
   * settled 之后的未知适配器 = 热更期口径（error + 通道跳过续命）。
   */
  private settled = false;
  /** settle 内 reload 标：仅此路径的未知适配器 throw */
  private settling = false;
  /**
   * 曾在册的适配器 id（cr-1913）：内置 + 经 registerAdapter 注册过的。撤注册不从中删——
   * reload 的 wanted 据此区分「被撤注册的适配器（在场通道要停）」与「从未注册的
   * 未知适配器（走 startChannel 的 fail-loud / 指路路径）」。
   */
  private readonly everRegistered = new Set<string>();
  private readonly desk: InboundRowOptions['desk'];
  /** 壳控制面（取消协作，cr-1600）：缺席 = 不作废壳内队列 / run（账面与配对表照常 cancelled） */
  private readonly shellControl: InboundRowOptions['shellControl'];
  /** 壳状态镜像读端口（看护相位扫，cr-1613）：缺席 = 不判停滞 */
  private readonly runStateSnapshot: InboundRowOptions['runStateSnapshot'];
  /** 行集目录（判定 Agent 配置读取口径） */
  private readonly catalogFile: string | undefined;
  private table: PairingTable;
  /**
   * 任务账（cr-1599 B1）：undefined = 账停用（开关关 / 无运行通道要账）——不加载、
   * 不写文件、分流点空操作、inbound/tickets 返回 disabled。启停见 syncTicketLedger。
   */
  private tickets: TicketTable | undefined;
  /** 看护·循环计数（cr-1603）：按 (conversationId, runId) 键，只记本账在飞已绑的 run */
  private readonly loops = new LoopTracker();
  /** 'gone' 嫌疑首见时刻（requestId → at）：连续两拍成立才介入——壳状态镜像至多滞后一拍
   *  （2s），刚起跑的 run 可能尚未入镜像（宁漏不误）。每拍重建，不再嫌疑的条目自然出表 */
  private goneSeen = new Map<string, number>();
  private readonly runtimes = new Map<string, ChannelRuntime>();
  /** 判定会话 uuid（全局一条；meta/inbound-reception.json 持久化；'' = 尚未铸造） */
  private receptionConv = '';
  /** 生效中的判定职位（ensureReception 产物；undefined = 全局块缺席 / 校验不过——通道全拒启） */
  private reception: ActiveReception | undefined;
  /**
   * 判定会话上在飞的 run（cr-1946）：run-started 帧回记、run/settled 帧移除——内存态（层 3 合法瞬态：
   * 宿主换代 = 判定壳也换代，在飞 run 随之蒸发，初始空集正确）。judgeDeliveryOf 的 steer 判据。
   */
  private readonly judgeRuns = new Set<string>();
  private expireTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * openid → 挂起交互队列（用户下一条消息即答案——§7.3）。cr-1600 B2 改 FIFO：多任务并发
   * ask 时先开先答——此前单槽 set 覆盖，前一张 ask 的回投入口被后一张顶掉（它只能超时）。
   * answered / closed 帧按 id 出队（onFrame 观察面，cr-1709），队首恒是仍在等的最早一张。
   * 进程内存态：宿主重启即丢——未答的转发提问此后回落判定路由（WebUI 待答卡仍可答）。
   */
  private readonly pendingInteractions = new Map<string, Array<{ id: string; requestId: string; kind: string }>>();
  /** requestId → send_reply 次数（频控 maxRepliesPerPending） */
  // 层3 声明（cr-1500 补注）：重启丢失无害——频控配额重置=防轰炸软闸放宽一轮，
  // 语义是「本进程内连续 send_reply 计数」，非跨进程事实。
  private readonly replyCounts = new Map<string, number>();
  /** digest/通知在飞索引（cr-1450 / cr-1491 / cr-1494）：requestId → 回程路由 + 起时 +
   * 终稿原文（兜底材料）+ escalation 层级（0=首轮通知，1=已发异常分析通知）
   * + conv（判定会话 uuid——cr-1494 通知 run 收尾兜底按它命中）。send_reply 出向命中即删除。
   */
  // cr-1500：digesting Map 退役（层4→层1）——通知在飞集合 = table.digestingFor()
  // 派生（completed ∧ 无 sentAt ∧ 无 undelivered ∧ notifiedAt 在场），表即真相源。
  // notifiedAt/lastReplyText 已随 PairingRecord 落行，重启不清零。
  /** 判定会话登记已发（cr-1451 / cr-1890 / cr-1899：进程内去重——uuid × 判定者 × 工作区一键一次 RPC；判定者变更即重登记） */
  private readonly receptionRegistered = new Set<string>();
  /** 入站合并缓冲（cr-1455）：bufferKey → 待投递批次 + 窗口定时器 */
  private readonly deliveryBuffers = new Map<string, { items: DeliveryItem[]; timer: ReturnType<typeof setTimeout> | null }>();
  /** requestId → 最近一条 send_reply 正文（cr-1417 终稿去重：与终稿雷同则不重发） */
  // cr-1500：lastReplyText Map 退役——锚落 PairingRecord.lastReplyText（跨重启去重生效）
  // 层3 声明：escalatedDigest 重启丢失无害——升级幂等，丢失=最多多投一次异常
  // 分析通知（判定者语义处理，非机械直发），无害。
  private readonly escalatedDigest = new Set<string>();
  /** 出向脱敏器（§6.4 单源复用——信息出口不豁免敏感过滤） */
  private readonly redact = makeSecretRedactor([]);

  /** 出向文本统一出口：脱敏 → 返回（三处出向共用） */
  private outboundText(text: string): string {
    try { return this.redact(text); } catch { return text; }
  }

  /**
   * 被动回复锚：仅在窗口内用（cr-1413）。超窗回落 undefined = 主动消息——
   * 否则长任务（跑超 5min）的回发带过期 msg_id 必被平台拒、消息静默丢失。
   */
  private passiveRefOf(source: SourceTriple, sentAt: number): string | undefined {
    if (source.msgRef === undefined) return undefined;
    return Date.now() - sentAt < PASSIVE_WINDOW_MS ? source.msgRef : undefined;
  }

  /**
   * 被动回复收件人（cr-1796 2026-12-16）：锚在场即从配对表分配序号并立即落盘。
   * QQ 按 (msg_id, msg_seq) 去重、重号静默丢弃（2xx 零痕迹）；序号住表随盘——
   * 适配器进程内计数在宿主重启后清零回 1，与重启前已发的「已派活」告知撞键，
   * 派活终稿整条丢失（12-16 实锤：配对表 status=sent、日志零失败、用户零回复）。
   * 分配即落盘：发送中途崩溃 / 优雅重启不得让已投出的序号被复用。主动消息无锚不分配。
   */
  private passiveRecipient(openid: string, ref: string | undefined): Recipient {
    if (ref === undefined) return { id: openid };
    const seq = this.table.nextSeq(ref);
    this.persist();
    return { id: openid, seq };
  }

  /**
   * 逐片发送并检查 SendResult.ok（cr-1463）。适配器契约是「失败不抛——
   * 由调用方决定重试/记日志」，但此前 6 处调用都只 catch 异常、不读 ok：
   * 平台拒收（超窗主动消息 4xx 等）返回 {ok:false} 后调用方照样 markSent
   * + 账本记 delivered——用户零回复、日志零痕迹。统一在此把 {ok:false}
   * 转为抛错，让各调用点的 try/catch 真正能兜住；error 带片序与平台原文。
   */
  private async sendParts(rt: ChannelRuntime, openid: string, parts: string[], ref: string | undefined): Promise<void> {
    // 以方法形式调用（不解构——类方法形态的适配器依赖 this）；send 可选面 cr-1908
    if (rt.adapter.send === undefined) {
      throw new Error('通道 ' + rt.cfg.id + ' 的适配器无出向能力（cr-1908：出口 ' + rt.egress.kind + '——转送请配 egress）');
    }
    for (let i = 0; i < parts.length; i++) {
      const r = await rt.adapter.send(this.passiveRecipient(openid, ref), parts[i]!, ref);
      if (!r.ok) {
        throw new Error('通道 ' + rt.cfg.id + ' 发送第 ' + (i + 1) + '/' + parts.length + ' 片被拒：' + (r.error ?? '适配器未给出原因'));
      }
    }
  }

  /**
   * 出口落点（cr-1908）：self = 本通道 + 来源 openid；redirect = 目标通道 + 配置收件人（目标未运行 /
   * 不在白名单 → 抛错带原因——调用方 catch 落 undelivered，修复后补发）；none = undefined（不发送）。
   */
  private egressTarget(rt: ChannelRuntime, openid: string): { rt: ChannelRuntime; openid: string } | undefined {
    if (rt.egress.kind === 'none') return undefined;
    if (rt.egress.kind === 'self') return { rt, openid };
    const target = this.runtimes.get(rt.egress.channel);
    if (target === undefined) throw new Error('出口通道未运行：' + rt.egress.channel);
    if (!isAllowedSender(target.cfg.allowFrom, { id: rt.egress.openid })) {
      throw new Error('收件人不在出口通道 ' + rt.egress.channel + ' 白名单');
    }
    return { rt: target, openid: rt.egress.openid };
  }

  /**
   * 按出口路由发送（cr-1908）：返回实际落点（记账用；none = 未发送）。ref 是来源通道的被动锚——
   * 只对 self 有效；redirect 恒主动消息，仅 forceRef（补发路径带入的目标通道新鲜锚）可用。
   */
  private async sendRouted(rt: ChannelRuntime, openid: string, parts: string[], ref: string | undefined, forceRef?: string): Promise<{ rt: ChannelRuntime; openid: string } | undefined> {
    const target = this.egressTarget(rt, openid);
    if (target === undefined) return undefined;
    await this.sendParts(target.rt, target.openid, parts, rt.egress.kind === 'redirect' ? forceRef : (forceRef ?? ref));
    return target;
  }

  constructor(ctx: Context, options: InboundRowOptions) {
    super(ctx, 'inbound');
    this.dataRoot = options.dataRoot;
    this.po = options.postOffice;
    this.desk = options.desk;
    this.shellControl = options.shellControl;
    this.runStateSnapshot = options.runStateSnapshot;
    this.catalogFile = options.catalogFile;
    for (const [id, factory] of Object.entries({ ...DEFAULT_FACTORIES, ...(options.adapterFactories ?? {}) })) {
      this.factories.set(id, factory);
      this.everRegistered.add(id);
    }
    this.table = this.loadTable();
    this.receptionConv = this.loadReceptionConv();
    // 宿主侧帧观察面（终稿捕获 §7.2）
    ctx.on('post-office/frame-projected', (payload: FrameProjectedPayload) => this.onFrame(payload));
    // 目标 run 命中 ask/审批卡 → 经通道转发（§7.3）；用户回复经 inbound 回投。观察源是
    // onFrame 的 durable-interaction/opened·replied·closed 帧（cr-1709）：cordis 事件不出
    // 进程——durable-interaction 是壳行，其事件只在壳进程内发射，宿主侧 ctx.on 永不触发
    //（改前生产拓扑下 §7.3 整条断链，单测直发宿主 ctx 事件才绿）。
    ctx.on('config/changed', () => this.reload());
    // 超时扫描（行内定时器——不在任何 run 内）
    this.expireTimer = setInterval(() => this.sweepExpired(), 60_000);
    this.expireTimer.unref();
    ctx.fiber.effect(() => () => {
      if (this.expireTimer !== null) { clearInterval(this.expireTimer); this.expireTimer = null; }
      this.stopAll();
    }, 'inbound.stop');
    this.reload();
    this.registerRpc();
  }

  /**
   * boot 收束（宿主 boot 在宿主面插件行装载后调；裸 Context 装行由装配方调——
   * 不调 = 永不 fail-loud 未知适配器，只告警）：此后视全部已注册适配器为终态，
   * 配置里仍指向未知适配器的通道 = 配置错误 → throw（fiber FAILED → 装配终检拦）。
   * 幂等；重复调用只做一次 reload。
   */
  settleAdapters(): void {
    if (this.settled) return;
    this.settled = true;
    this.settling = true;
    try {
      this.reload();
    } finally {
      this.settling = false;
    }
  }

  /**
   * 注册入向通道适配器（cr-1913 扩展点——对齐 ctx.llm.register 的注册面形态）。
   * 调用方 = 宿主面插件行 apply（声明 host 权限且人审授予的插件行进宿主，
   * 向本服务注册）；注册随调用方 fiber 生命周期：fiber dispose 即撤注册并
   * reload（用该适配器的通道停掉——不留悬空运行时）。
   * - 重名 fail-loud：内置 id（qqbot / webui）与先注册者不被覆盖（插件间撞名
   *   = 安装期保留字护栏之外的运行时第二道闸——护栏只拦内置名）。
   * - 注册即生效：配置里已有 adapter 指向该 id 的通道（此前因未知跳过的）立即起。
   */
  registerAdapter(id: string, factory: AdapterFactory): void {
    if (id === '' ) throw new Error('[inbound] registerAdapter：适配器 id 不得为空');

    if (this.factories.has(id)) {
      throw new Error('[inbound] registerAdapter：适配器 id "' + id + '" 已注册（内置 id 见 ac-plugin-core BUILTIN_INBOUND_ADAPTER_IDS；第三方撞名 = 先注册者保留）');
    }
    this.factories.set(id, factory);
    this.everRegistered.add(id);
    this.ctx.fiber.effect(() => () => {
      this.factories.delete(id);
      this.reload(); // 撤注册 → 用它的通道停掉
    }, 'inbound.adapter:' + id);
    this.reload(); // 注册 → 等它的通道起（settle 前按 boot 口径 throw——注册方 apply 内即炸，可诊断）
  }

  /** 已注册适配器 id 清单（RPC / 诊断读面；boot 前后均可调） */
  adapterIds(): string[] {
    return [...this.factories.keys()];
  }

  /** RPC 面（§9：inbound/list · inbound/send · inbound/reload · inbound/tickets——webServer 在场才注册） */
  private registerRpc(): void {
    const web = this.ctx.get('webServer', false) as { registerRpc?(name: string, handler: (p: unknown) => unknown): void } | undefined;
    if (web?.registerRpc === undefined) return;
    // cr-1423：配对表可分页/过滤（24h 留痕期可达数千条，全量吐会撑爆 RPC 载荷
    // 与前端渲染）。缺省只给在飞 + 最近 20 条终态；plan 参数可显式取全量。
    web.registerRpc('inbound/list', (p: unknown) => {
      const a = (p ?? {}) as { channel?: unknown; status?: unknown; limit?: unknown; offset?: unknown; all?: unknown };
      const channel = typeof a.channel === 'string' && a.channel !== '' ? a.channel : undefined;
      const status = typeof a.status === 'string' && a.status !== '' ? a.status : undefined;
      const limit = typeof a.limit === 'number' && a.limit > 0 ? Math.min(a.limit, 200) : 20;
      const offset = typeof a.offset === 'number' && a.offset > 0 ? a.offset : 0;
      const active = this.pairings().filter((r) => r.status === 'pending' || r.status === 'awaiting_answer');
      let rest = this.pairings().filter((r) => r.status !== 'pending' && r.status !== 'awaiting_answer');
      if (channel !== undefined) {
        const f = (list: typeof rest) => list.filter((r) => r.source.channel === channel);
        rest = f(rest);
      }
      if (status !== undefined) rest = rest.filter((r) => r.status === status);
      rest.sort((x, y) => (y.sentAt ?? y.expiredAt ?? y.settledAt ?? y.createdAt) - (x.sentAt ?? x.expiredAt ?? x.settledAt ?? x.createdAt));
      return {
        channels: this.status(),
        // 在飞恒全给（量小且是诊断重点）；终态按需分页
        active: channel !== undefined ? active.filter((r) => r.source.channel === channel) : active,
        recent: a.all === true ? rest : rest.slice(offset, offset + limit),
        total: rest.length,
        ...(a.all === true ? {} : { limit, offset }),
      };
    });
    web.registerRpc('inbound/send', (p: unknown) => {
      const a = (p ?? {}) as { channel?: unknown; openid?: unknown; text?: unknown };
      if (typeof a.channel !== 'string' || typeof a.openid !== 'string' || typeof a.text !== 'string') {
        return { ok: false, error: 'inbound/send 需要 channel + openid + text' };
      }
      return this.sendDirect(a.channel, a.openid, a.text);
    });
    web.registerRpc('inbound/reload', (p: unknown) => {
      const a = (p ?? {}) as { channel?: unknown };
      if (typeof a.channel !== 'string') { this.reload(); return { ok: true, reloadedAll: true }; }
      return this.reloadChannel(a.channel);
    });
    // cr-1599 B1：任务账读面与控面——账停用返回 disabled（§3.7）
    web.registerRpc('inbound/tickets', (p: unknown) => this.ticketsRpc(p));
  }

  // ---------------- 配置与通道生命周期 ----------------

  /** 读配置并启停通道（config/changed 热重载；新增/删除/改动均收敛） */
  reload(): void {
    const cfgSvc = this.ctx.get('config') as { get<T>(key: string, fallback?: T): T | undefined } | undefined;
    const parsed = parseInboundConfig(cfgSvc?.get('inbound'));
    for (const d of parsed.diagnostics) this.ctx.logger.warn('[inbound] ' + d);
    // 判定职位先于通道（cr-1899 生命周期解耦）：全局块 → 低权校验 → 铸 / 采用 uuid → 重定向表
    // → 登记。不通过：首启 error（下方通道全拒启，fail-closed）/ 热更 warn + 保留旧职位（通道照常）
    this.ensureReception(parsed.reception);
    const wanted = new Map<string, InboundChannelConfig>();
    // 全局总开关（§8 settings.inbound.enabled）：false 即全部不启动（热生效）；职位缺席同。
    // 适配器被撤注册（cr-1913）的通道不进 wanted → 在场的走停止路径（配置 diff 只看配置
    // 会让已撤注册的适配器运行时悬空）。从未注册的未知适配器照常进 wanted——由
    // startChannel 报「适配器未知」并指路（boot 期 fail-loud / 热更期 error）。
    if (this.reception !== undefined && this.globalInboundEnabled()) {
      for (const c of parsed.channels) {
        if (!c.enabled) continue;
        if (this.everRegistered.has(c.adapter) && !this.factories.has(c.adapter)) continue;
        wanted.set(c.id, c);
      }
    }

    // 停用已消失/关闭的通道
    for (const [id, rt] of [...this.runtimes]) {
      if (!wanted.has(id)) {
        this.stopChannel(rt);
        this.runtimes.delete(id);
      }
    }
    // 启动/刷新在场通道：入口属性热生效（适配器不动）；判定者变更归全局块（ensureReception 已办）
    for (const [id, cfg] of wanted) {
      const existing = this.runtimes.get(id);
      if (existing !== undefined) {
        existing.cfg = cfg;
        existing.egress = resolveEgress(cfg, existing.adapter); // 出口属性热生效（cr-1908）
        continue;
      }
      this.startChannel(cfg);
    }
    this.validateEgress();
    this.syncTicketLedger();
  }

  /** redirect 出口校验（cr-1908）：目标通道未运行 / 收件人不在其白名单 → warn（发送时同判，落 undelivered 等修复后补发） */
  private validateEgress(): void {
    for (const rt of this.runtimes.values()) {
      if (rt.egress.kind !== 'redirect') continue;
      const target = this.runtimes.get(rt.egress.channel);
      const problem = target === undefined
        ? '目标通道未运行：' + rt.egress.channel
        : isAllowedSender(target.cfg.allowFrom, { id: rt.egress.openid }) ? null : '收件人不在目标通道 ' + rt.egress.channel + ' 白名单（fail-closed）';
      if (problem !== null) {
        this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 出口 ' + egressText(rt.egress) + ' 不可达——' + problem + '；出向将落 undelivered，可达后经该收件人下一条入站补发');
      }
    }
  }

  private startChannel(cfg: InboundChannelConfig): void {
    const factory = this.factories.get(cfg.adapter);
    if (factory === undefined) {
      // 未知适配器（cr-1913）：settle 收束时 fail-loud（throw → 宿主装配终检拦——与
      // llm-pool 未知协议 D4 同口径；「配了以为通、实际静默不收消息」比拒启危险），
      // 其余时机（构造期 / 注册回调 / 热更）error + 通道跳过续命。文案指路：装提供该
      // 适配器的插件（provides.inboundAdapters 声明）。
      const hint = '通道 ' + cfg.id + ' 的适配器未知：' + cfg.adapter
        + '（已注册：' + (this.factories.size === 0 ? '无' : [...this.factories.keys()].join(' / '))
        + '）——请安装提供该适配器的插件（manifest provides.inboundAdapters 含 "' + cfg.adapter + '"，经插件面板人审授予 host 权限），或改正 adapter 取值';
      if (this.settling) throw new Error('[inbound] ' + hint);
      this.ctx.logger.error('[inbound] ' + hint);
      return;
    }
    const adapter = factory(cfg);

    if (adapter === null) {
      this.ctx.logger.warn('[inbound] 通道 ' + cfg.id + ' 凭据不可用（credentialsRef/credentials 均未命中）——不启动');
      return;
    }
    const rt: ChannelRuntime = { cfg, adapter, egress: resolveEgress(cfg, adapter) };
    this.runtimes.set(cfg.id, rt);
    const log = (line: string): void => { this.ctx.logger.info('[inbound/' + cfg.id + '] ' + line); };
    log('出口 ' + egressText(rt.egress) + (cfg.egress === undefined ? '（未显式配置，按适配器能力）' : ''));
    // cr-1456：崩溃/强杀恢复——上代缓冲里没投出的消息先入队（窗口照常合并），
    // 再起适配器（先恢复后收新，避免新消息与恢复消息乱序）。
    this.recoverBuffers(rt);
    this.bootAdapter(rt, log, 0);
  }

  /**
   * 适配器启动（cr-1421：失败退避重试）。此前启动失败只 warn 即放弃——
   * 通道此后永久不工作，运营者必须手改配置触发 reload 才会再试。
   * 退避：5s → 15s → 60s 封顶，最多 5 次（避免长期失败刷屏）。
   */
  private bootAdapter(rt: ChannelRuntime, log: (line: string) => void, attempt: number): void {
    void rt.adapter.start({
      // cr-1457：channel 是通道身份（cfg.id），不由适配器决定——qqbot 适配器
      // 硬编码 'qq' 而线上通道 id 是 'qq-main'，recoverBuffers 按 msg.channel
      // === cfg.id 过滤恒空 → 崩溃恢复从未命中（缓冲盘面只增不减）。入口归一后
      // 盘面条目与通道身份恒一致。
      // cr-1586：onInbound 是 async——裸 void 丢弃 promise，内部一旦抛错即
      // unhandledRejection → 宿主进程整体退出（一条消息掀翻全部行装配，且
      // inbound 日志零痕迹——2026-12-04 首条 QQ 消息实锤）。行自己接住：记 warn。
      onMessage: (msg) => {
        void this.onInbound(rt, { ...msg, channel: rt.cfg.id }).catch((err: unknown) => {
          this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 入站处理异常（msgId=' + msg.msgId + '）：' + (err instanceof Error ? err.message : String(err)));
        });
      },
      onFatal: (code, reason) => { this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 适配器致命（' + code + '）：' + reason); },
      log,
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      const MAX_BOOT_RETRIES = 5;
      if (attempt >= MAX_BOOT_RETRIES) {
        this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 启动失败（已重试 ' + attempt + ' 次，放弃）：' + msg + '——修正配置后经 inbound/reload 重试');
        return;
      }
      const delay = [5_000, 15_000, 60_000, 60_000, 60_000][Math.min(attempt, 4)]!;
      this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 启动失败（' + (attempt + 1) + '/' + MAX_BOOT_RETRIES + '）' + msg + '——' + Math.round(delay / 1000) + 's 后重试');
      const timer = setTimeout(() => {
        // 期间被停用/移除则不再重试
        if (this.runtimes.get(rt.cfg.id) !== rt) return;
        this.bootAdapter(rt, log, attempt + 1);
      }, delay);
      timer.unref();
    });
  }

  /**
   * 停通道（cr-1415）：先告知该通道的在飞任务用户「通道已停用」，再把它的
   * 在飞条目终结（否则它们会留在表里被其他通道的 expire 扫到，届时用**已停
   * 用的适配器**发提示必然失败——消息静默丢失）。
   *
   * `terminate=false`（进程收束/宿主重启路径）：**不终结条目**——配对表已落盘，
   * 重启后条目仍在跑（分派任务在目标壳侧继续），终结它们等于凭空判死。
   * 只有运营者显式停用通道（配置 enabled:false / reload）才终结。
   */
  private stopChannel(rt: ChannelRuntime, terminate = true): void {
    // cr-1455：缓冲里还没投出的消息先投掉——停通道不得吞掉已受理的消息
    this.flushAllBuffers(rt);
    if (!terminate) {
      try { rt.adapter.stop(); } catch { /* 已断 */ }
      return;
    }
    const affected = this.table.pendingSummary(rt.cfg.id);
    for (const p of affected) {
      const rec = this.table.get(p.requestId);
      if (rec === undefined || rt.egress.kind === 'none') continue; // 无出口（cr-1898 webui / cr-1908）：无告知面——票面记「通道停用」即可
      // 尽力告知——失败可接受但要留痕（cr-1463：此前 {ok:false} 连日志都没有）
      void this.sendRouted(rt, rec.source.openid, ['通道已停用，正在进行的任务已中止。恢复后请重新发送需求。'], this.passiveRefOf(rec.source, rec.createdAt))
        .catch((err: unknown) => { this.ctx.logger.warn('[inbound] 停用告知发送失败：' + (err instanceof Error ? err.message : String(err))); });
    }
    this.ticketSettleFailed(this.table.expireChannel(rt.cfg.id), '通道停用');
    for (const p of affected) this.replyCounts.delete(p.requestId);
    if (affected.length > 0) {
      this.persist();
      this.ctx.logger.info('[inbound] 通道 ' + rt.cfg.id + ' 停用：终结 ' + affected.length + ' 条在飞任务');
    }
    try { rt.adapter.stop(); } catch { /* 已断 */ }
  }

  private stopAll(): void {
    // 进程收束：只断连接，不终结在飞条目（配对表已落盘，重启后继续）
    for (const rt of this.runtimes.values()) this.stopChannel(rt, false);
    this.runtimes.clear();
  }

  // ---------------- 入站：白名单 + 配对 + 判定投递 ----------------

  /**
   * WebUI 运营者发言入口（cr-1898）：web-api 对 webui 通道判定会话的 `conversation/deliver`
   * 改走本面——与适配器 onMessage 同一条入站链（白名单 / 幂等 / 交互 FIFO / 配对登记 / 判定信
   * 带入站锚），dispatch_task 核心路径零改动。通道未配置 / 未运行 → false（调用方回落直投 run——
   * 判定会话仍是可对话的会话，只是不经账）。失败不抛（onInbound 内部已接住）。
   */
  async deliverInbound(text: string, options: { msgId?: string; senderName?: string } = {}): Promise<boolean> {
    const rt = this.webuiRuntime();
    if (rt === undefined) return false;
    await this.onInbound(rt, {
      channel: rt.cfg.id,
      from: { id: WEBUI_OPERATOR_OPENID, name: options.senderName ?? '运营者' },
      text,
      msgId: options.msgId ?? '',
      at: Date.now(),
    });
    return true;
  }

  /** 会话是否为 WebUI 运营者通道的判定会话（cr-1898：web-api 据此决定发言走入站链还是直投 run；cr-1899：webui 通道在场 ∧ 全局判定会话——发言是否走入站链看 webui 通道是否配置） */
  isWebuiReception(conversationId: string): boolean {
    return this.webuiRuntime() !== undefined && this.isReception(conversationId);
  }

  private webuiRuntime(): ChannelRuntime | undefined {
    return [...this.runtimes.values()].find((rt) => rt.cfg.adapter === WEBUI_CHANNEL);
  }

  /**
   * 系统内部源入口（cr-2015）：内部告警枢轴（ac-alerts）把告警信经本面送进入站链——与适配器
   * onMessage / deliverInbound 同一条链（白名单 / 幂等 / 配对登记 / 判定信带入站锚），判定者据此
   * dispatch_task 决定哪个会话处理（无人在场的触发源必经判定）。msgId = 告警幂等键（同 alertId × level
   * 重投被配对表去重）。system 通道未配置 / 未运行 → false（调用方只记账）。
   */
  async deliverSystem(text: string, options: { msgId?: string } = {}): Promise<boolean> {
    const rt = this.systemRuntime();
    if (rt === undefined) return false;
    await this.onInbound(rt, {
      channel: rt.cfg.id,
      from: { id: SYSTEM_SENDER_ID, name: '系统告警枢轴' },
      text,
      msgId: options.msgId ?? '',
      at: Date.now(),
    });
    return true;
  }

  /** system 通道是否在场（通道在场 ⟹ 判定职位在场——告警枢轴据此裁断 judge 路由可用性） */
  systemChannelReady(): boolean {
    return this.systemRuntime() !== undefined;
  }

  private systemRuntime(): ChannelRuntime | undefined {
    return [...this.runtimes.values()].find((rt) => rt.cfg.adapter === SYSTEM_ADAPTER_ID);
  }

  private async onInbound(rt: ChannelRuntime, msg: InboundMessage): Promise<void> {
    const { cfg } = rt;
    // 群消息明确拒收（cr-1410）：群会话语义（g- 键 / 群内回发）未接通——
    // 若放行会被当私聊回发到 member_openid（C2C 端点必失败且语义错），
    // 宁可明确告知（与 bridge.mjs「群聊未开放」同口径）。
    if (msg.groupId !== undefined) {
      this.ctx.logger.info('[inbound/' + cfg.id + '] 群消息暂不支持（group=' + msg.groupId.slice(0, 12) + '）——群会话语义未接通');
      return;
    }
    // §6.1 白名单 fail-closed：非成员丢弃不回任何内容
    // §8 Agent 层开关：判定 Agent 不接受通道消息 → 整通道静默（不投递、不登记）
    const reception = this.receptionOf();
    if (!this.agentAcceptsInbound(reception.agentId)) {
      this.ctx.logger.info('[inbound/' + cfg.id + '] 判定 Agent ' + reception.agentId + ' 已关闭通道消息（settings.inbound.enabled=false）——丢弃');
      return;
    }
    if (!isAllowedSender(cfg.allowFrom, msg.from)) {
      this.ctx.logger.info('[inbound/' + cfg.id + '] 非白名单丢弃：' + msg.from.id.slice(0, 12));
      return;
    }
    // cr-1466：本条消息带来新鲜被动锚 → 先补发该用户此前被拒收的出向
    //（平台消息 id 缺席 = 无被动锚，补发也会被拒，跳过等下次）。失败不阻断本条投递。
    if (msg.msgId !== '') {
      try {
        await this.flushUndelivered(rt, msg.from.id, msg.msgId);
      } catch (err: unknown) {
        this.ctx.logger.warn('[inbound/' + cfg.id + '] 补发流程异常（不阻断本条投递）：' + (err instanceof Error ? err.message : String(err)));
      }
    }
    // §7.3：该用户有挂起交互 → 本条作答案回投（不另起判定 run）
    if (await this.tryAnswerInteraction(cfg, msg)) return;
    // 幂等（cr-1453 补齐缺口）：平台消息 id 在场按它去重（跨重投永久幂等）；
    // 缺席时原实现每次 issueRequestId() → 每次都是新键，通道补投即重复分派。
    // 改按「同用户同文本」内容指纹 + 10 分钟窗去重（含跨窗边界：同查上一
    // 桶——两条消息落在窗口两侧也不漏）。
    const dedupeKey = msg.msgId !== ''
      ? msg.msgId
      : 'h-' + createHash('sha1')
        .update(msg.from.id + '\u0000' + msg.text + '\u0000' + (msg.attachments?.map((a) => a.url).join(',') ?? ''))
        .digest('hex').slice(0, 20);
    let requestId = cfg.id + 'b-' + dedupeKey;
    if (msg.msgId === '') {
      const bucket = Math.floor(Date.now() / CONTENT_DEDUPE_MS);
      for (const b of [bucket, bucket - 1]) {
        const prior = this.table.get(cfg.id + 'b-' + dedupeKey + '-' + b);
        if (prior !== undefined && Date.now() - prior.createdAt < CONTENT_DEDUPE_MS) {
          this.ctx.logger.info('[inbound/' + cfg.id + '] 重复消息忽略（内容指纹，10 分钟窗）');
          return;
        }
      }
      requestId = cfg.id + 'b-' + dedupeKey + '-' + bucket;
    } else if (this.table.get(requestId) !== undefined) {
      // 幂等：同 msgId 重投不重复登记
      this.ctx.logger.info('[inbound/' + cfg.id + '] 重复消息忽略：' + msg.msgId);
      return;
    }
    // 强度 Gate（cr-1601 B3，tickets-plan §二处理序：幂等之后）：bot 作者 = inferred 触发——只登记
    // observed 票，不起判定 run（机器作者不得命令判定，架构档 §三）。交互答复在它之前（I1 豁免）。
    if (msg.author === 'bot') {
      this.observeInbound(rt, msg, requestId);
      return;
    }
    const source: SourceTriple = {
      channel: cfg.id,
      openid: msg.from.id,
      ...(msg.msgId !== '' ? { msgRef: msg.msgId } : {}),
    };
    // 线程直通（cr-1602 B6，架构档 G3 结构化直通）：同线程键的后续事件不触发判定 run，直接续投到
    // 所属票；无归属 / 已撤回 / 三闸拒 → 照常判定（票诞生即继承线程键，见下方配对登记）
    if (msg.thread !== undefined && await this.threadPassthrough(rt, msg, requestId, source)) return;
    // cr-1899：判定会话全局一条——配对条目的 conversationId 即它（按来源通道反查运行时不变）
    const receptionConv = reception.conv;
    // cr-1438 通道端通信账入向开卷：用户消息作为通信事实入 delegation 卷
    //（fail-soft：账本失败不阻断投递——记账与收发解耦）
    this.recordChannelInbound(rt, msg).catch(() => { /* 记账失败不阻断 */ });
    // cr-1461：表情标记在入站边界解码（判定者没有 base64 工具，实测把
    // [摆烂] 猜成「捂脸」、[笔芯] 猜成「笑哭」）。原文留 raw 供审计。
    const norm = normalizeInboundText(msg.text);
    const item: DeliveryItem = {
      msg: norm.changed ? { ...msg, text: norm.text } : msg,
      requestId,
      receptionConv,
      at: Date.now(),
    };
    // cr-1456 持久性边界（cr-1455 的新增风险收口）：正文**先落盘**再登记配对。
    // 合并窗口把投递推迟了 1.2 秒——这 1.2 秒是 cr-1455 自己引入的内存暂存
    // 窗口，强杀/断电即丢（此前直通无此窗）。落盘后启动期 recoverBuffers 重投：
    // 投递面暂存从「内存态」变「可恢复事实」。
    this.stageBuffer(item);
    this.table.register({
      requestId,
      source,
      conversationId: receptionConv,
      timeoutMs: cfg.receptionTimeoutMs,
      dispatchNote: '入向消息（' + cfg.id + '）',
      ...(msg.thread !== undefined ? { thread: msg.thread } : {}),
    });
    this.persist();
    // cr-1455：进缓冲等短窗合并（窗口 0 = 立即投递）。判定会话被连珠炮
    // 冲垮的根因不是并发（串行化门保证一次一个 run），而是**决策次数与
    // 上下文增长**——N 条消息 = N 个判定 run = N 次决策 + N 份上下文。
    this.activateDelivery(rt, item);
  }

  /**
   * 强度 Gate 的 inferred 登记（cr-1601 B3）：bot 消息 → observed 票（只登记、不升 explicit）——
   * 不登记配对、不进合并缓冲、不起判定 run。幂等按任务账 origin（它无配对条目，配对表去重失明）。
   * 闸门语义与账开关无关（bot 恒不命令判定）：账停用 / 登记失败 → 丢弃记日志，不回落判定。
   */
  private observeInbound(rt: ChannelRuntime, msg: InboundMessage, requestId: string): void {
    const tickets = this.tickets;
    const tag = '[inbound/' + rt.cfg.id + '] ';
    if (tickets === undefined) {
      this.ctx.logger.info(tag + 'bot 作者消息只登记不判定（任务账停用——无处登记，丢弃）：' + requestId);
      return;
    }
    if (tickets.seenOrigin(requestId)) {
      this.ctx.logger.info(tag + '重复消息忽略（bot 登记）：' + requestId);
      return;
    }
    this.recordChannelInbound(rt, msg).catch(() => { /* 记账失败不阻断 */ });
    try {
      const ticket = tickets.observe({
        scope: { channel: rt.cfg.id, openid: msg.from.id },
        decision: observedDecisionOf(msg),
        origin: requestId,
        ...(msg.thread !== undefined ? { thread: msg.thread } : {}),
      });
      this.persistTickets();
      this.ctx.logger.info(tag + 'bot 作者消息登记 observed 票 ' + ticket.ticketId + '（' + requestId + '，不起判定 run）');
    } catch (err: unknown) {
      this.ctx.logger.warn(tag + 'bot 作者消息登记失败（不起判定 run）：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  // ---------------- cr-1456 缓冲持久化（崩溃/强杀可恢复） ----------------

  /** 缓冲盘面文件（数据根 meta——与配对表同层，宿主 owning） */
  private bufferFile(): string {
    return path.join(this.dataRoot, 'meta', 'inbound-buffer.json');
  }

  /** 盘上待投递条目（坏文件 = 空——不因缓冲损坏阻断通道启动） */
  private readBufferFile(): DeliveryItem[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.bufferFile(), 'utf8')) as unknown;
      if (!Array.isArray(raw)) return [];
      const out: DeliveryItem[] = [];
      for (const item of raw) {
        if (item === null || typeof item !== 'object') continue;
        const e = item as Record<string, unknown>;
        const msg = e.msg;
        if (typeof e.requestId !== 'string' || e.requestId === '') continue;
        if (typeof e.receptionConv !== 'string' || e.receptionConv === '') continue;
        if (typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
        if (msg === null || typeof msg !== 'object') continue;
        const m = msg as Record<string, unknown>;
        if (typeof m.channel !== 'string' || typeof m.text !== 'string') continue;
        const from = m.from !== null && typeof m.from === 'object' ? (m.from as Record<string, unknown>) : {};
        if (typeof from.id !== 'string') continue;
        out.push({
          requestId: e.requestId,
          receptionConv: e.receptionConv,
          at: e.at,
          msg: {
            channel: m.channel,
            from: { id: from.id, ...(typeof from.name === 'string' ? { name: from.name } : {}) },
            text: m.text,
            msgId: typeof m.msgId === 'string' ? m.msgId : '',
            at: typeof m.at === 'number' && Number.isFinite(m.at) ? m.at : 0,
            ...(Array.isArray(m.attachments) ? { attachments: m.attachments as InboundMessage['attachments'] } : {}),
            ...(typeof m.groupId === 'string' ? { groupId: m.groupId } : {}),
            ...(m.author === 'bot' || m.author === 'human' ? { author: m.author } : {}),
            ...(typeof m.thread === 'string' ? { thread: m.thread } : {}),
          },
        });
      }
      return out;
    } catch { return []; }
  }

  /** 原子写盘（writeJsonAtomic——与两账同一写面，含瞬时占用重试）；失败只告警：缓冲是崩溃恢复的增强，丢一次写只等于该崩溃窗口内未投出的条目不恢复 */
  private writeBufferFile(entries: DeliveryItem[]): void {
    const file = this.bufferFile();
    try {
      if (entries.length === 0) {
        fs.rmSync(file, { force: true });
        return;
      }
      writeJsonAtomic(file, entries);
    } catch (err: unknown) {
      this.ctx.logger.warn('[inbound] 缓冲落盘失败：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /** 入盘（幂等：同 requestId 覆盖） */
  private stageBuffer(item: DeliveryItem): void {
    const all = this.readBufferFile().filter((e) => e.requestId !== item.requestId);
    all.push({ requestId: item.requestId, receptionConv: item.receptionConv, at: item.at, msg: item.msg });
    this.writeBufferFile(all);
  }

  /** 出盘（已投递或已判定终结） */
  private dropBuffered(requestIds: string[]): void {
    if (requestIds.length === 0) return;
    const set = new Set(requestIds);
    const rest = this.readBufferFile().filter((e) => !set.has(e.requestId));
    this.writeBufferFile(rest);
  }

  /**
   * 启动期恢复（cr-1456）：盘上未投出的条目录回内存缓冲。
   * 判据：
   *  · 超龄（> receptionTimeoutMs）→ 丢弃（配对表 sweepExpired 会给用户超时告知）
   *  · 配对已终结（completed/expired/...）→ 丢弃（消息已被判定过）
   *  · 配对缺席（崩溃窗口：盘上有、表没登记）→ 补登记后投递
   *  · 其余 → 重新入缓冲，按窗口合并投出（不另起特例路径）
   */
  private recoverBuffers(rt: ChannelRuntime): void {
    // 归属判据按 requestId 前缀（cr-1457：requestId 由本行按 cfg.id 生成——权威键），
    // 不按 msg.channel（适配器填写的占位字段，历史上就是它恒失配让恢复面形同虚设）。
    // 前缀同时天然吸收旧代盘面：修复前落盘的条目 msg.channel 仍是 'qq'，但
    // requestId 前缀已是本通道 id，照常恢复。
    const prefix = rt.cfg.id + 'b-';
    const staged = this.readBufferFile().filter((e) => e.requestId.startsWith(prefix));
    if (staged.length === 0) return;
    const timeout = rt.cfg.receptionTimeoutMs;
    const now = Date.now();
    const stale: string[] = [];
    let recovered = 0;
    for (const entry of staged) {
      if (now - entry.at > timeout) { stale.push(entry.requestId); continue; }
      const rec = this.table.get(entry.requestId);
      if (rec !== undefined && rec.status !== 'pending' && rec.status !== 'awaiting_answer') {
        stale.push(entry.requestId); // 已判定/已终结——不重投
        continue;
      }
      // 已绑 run = 上代投递成功（判定 run 已起）→ 不重投。这是「投递后-出盘前」
      // 崩溃窗口的去重判据（该窗口内盘上仍有条目，否则会双投）
      if (rec !== undefined && rec.runId !== undefined) {
        stale.push(entry.requestId);
        continue;
      }
      if (rec === undefined) {
        this.table.register({
          requestId: entry.requestId,
          source: {
            channel: rt.cfg.id,
            openid: entry.msg.from.id,
            ...(entry.msg.msgId !== '' ? { msgRef: entry.msg.msgId } : {}),
          },
          conversationId: entry.receptionConv,
          timeoutMs: timeout,
          dispatchNote: '入向消息（' + rt.cfg.id + '，崩溃恢复）',
        });
        this.persist();
      }
      this.activateDelivery(rt, { msg: entry.msg, requestId: entry.requestId, receptionConv: entry.receptionConv, at: entry.at, recovered: true }, { immediate: true });
      recovered += 1;
    }
    if (stale.length > 0) this.dropBuffered(stale);
    if (recovered > 0) {
      this.ctx.logger.info('[inbound/' + rt.cfg.id + '] 崩溃恢复：' + recovered + ' 条缓冲消息重新排队投递（未丢）');
    }
  }

  /**
   * 入站缓冲（cr-1455）：同用户短窗内的多条合并为一次判定投递。
   *  · 窗口（缺省 1.2 秒）：够吸收连发/刷屏，又短到用户无感延迟；
   *  · 上限（缺省 5 条）：合并本身不得制造超长正文；超出部分立即转下一批；
   *  · 每条仍独立登记（配对表/通信账/幂等键全不变）——合并只发生在**投递面**，
   *    requestId 一个不丢。
   */
  private activateDelivery(rt: ChannelRuntime, item: DeliveryItem, opts?: { immediate?: boolean }): void {
    const windowMs = rt.cfg.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS;
    if (windowMs <= 0) {
      // window=0 语义：不合并，立即投递
      void this.deliverReception(rt, [item]);
      return;
    }
    const key = this.bufferKeyOf(rt);
    let buf = this.deliveryBuffers.get(key);
    if (buf === undefined) {
      buf = { items: [], timer: null };
      this.deliveryBuffers.set(key, buf);
    }
    buf.items.push(item);
    // 恢复投递走 0 延迟（cr-1456）：这些消息本就已迟到，再等一个合并窗口
    // 没有合并收益（窗口内的新消息仍会并入同一批）。
    const delay = opts?.immediate === true ? 0 : windowMs;
    if (buf.timer === null || (opts?.immediate === true && delay === 0)) {
      if (buf.timer !== null) clearTimeout(buf.timer);
      const timer = setTimeout(() => {
        const cur = this.deliveryBuffers.get(key);
        if (cur !== undefined) cur.timer = null;
        void this.flushDeliveryByKey(rt, key);
      }, delay);
      timer.unref();
      buf.timer = timer;
    }
  }

  /** 缓冲键 = 通道（同源连发并批；跨源不并批在投递面 judgeDeliveryOf，cr-1899） */
  private bufferKeyOf(rt: ChannelRuntime): string {
    return rt.cfg.id;
  }

  /** 按 key 取批投递：取到上限即投，余量立即安排下一批（不攒、不丢） */
  private async flushDeliveryByKey(rt: ChannelRuntime, key: string): Promise<void> {
    const buf = this.deliveryBuffers.get(key);
    if (buf === undefined) return;
    if (buf.timer !== null) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    const max = rt.cfg.mergeMax ?? DEFAULT_MERGE_MAX;
    const batch = buf.items.splice(0, max);
    if (buf.items.length > 0) {
      // 余量立即转下一批（不额外等待——避免整体延迟随条数线性增长）
      const timer = setTimeout(() => {
        const cur = this.deliveryBuffers.get(key);
        if (cur !== undefined) cur.timer = null;
        void this.flushDeliveryByKey(rt, key);
      }, 0);
      timer.unref();
      buf.timer = timer;
    } else {
      this.deliveryBuffers.delete(key);
    }
    if (batch.length === 0) return;
    if (batch.length > 1) {
      this.ctx.logger.info('[inbound/' + rt.cfg.id + '] 合并投递 ' + batch.length + ' 条（窗口 ' + (rt.cfg.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS) + 'ms）');
    }
    // cr-1456：**投递成功后才出盘**——此前是「先出盘再投」，优雅退出（exit 42）
    // 时进程可能来不及完成异步 dispatch_task，消息就既不在盘上也没投出去（新的丢窗口）。
    // 投递失败（邮局未注入）则条目原样留盘。崩溃在「投递后-出盘前」的极小窗口
    // 内重投时，recoverBuffers 以「配对已绑 run」判据跳过（已投递成功）。
    const ok = await this.deliverReception(rt, batch);
    if (ok) this.dropBuffered(batch.map((it) => it.requestId));
  }

  /** 通道停止/重载时把缓冲里剩余消息立即投出（不吞消息） */
  private flushAllBuffers(rt: ChannelRuntime): void {
    for (const key of [...this.deliveryBuffers.keys()]) {
      if (!key.startsWith(rt.cfg.id)) continue;
      void this.flushDeliveryByKey(rt, key);
    }
  }

  /** 判定投递：信封进判定 Agent 壳（meta 带绑定键与会话来由） */
  private async deliverReception(rt: ChannelRuntime, batch: DeliveryItem[]): Promise<boolean> {
    const { cfg } = rt;
    if (batch.length === 0) return true;
    const reception = this.reception;
    if (reception === undefined || this.po === undefined) {
      // cr-1456：投递前置条件缺失（邮局未注入 / 判定职位未就绪）→ 条目放回盘上
      //（重启 / 就绪后可恢复），不静默消失
      for (const item of batch) this.stageBuffer(item);
      this.ctx.logger.warn('[inbound/' + cfg.id + '] ' + (reception === undefined ? '判定职位未就绪' : '邮局未注入') + '——判定投递不可用（' + batch.length + ' 条留在缓冲盘，待就绪后恢复）');
      return false;
    }
    const receptionConv = reception.conv;
    // 图片转存（cr-1406 P4）：鉴权 URL → 本机文件
    // 目录按 openid 隔离（多用户不串；§11 #3 schema 缝）。合并批次逐条转存。
    //
    // cr-1460 判定者看图：转存路径同时作为**多模态附件**挂进信封
    // （payload.attachments → 壳侧 attachmentsOf → 账本行 → 回放还原
    // LlmMessage.attachments → provider 经 ctx.workspace.resolveFile 物化）。
    // 为什么不是「给判定者 read_image」：exports/ 属持久化域读写双禁
    // （PERSISTENCE_TREES），read_image 走 fs-tools 的 readDeny，读这里必被
    // 拒——给了也是假能力。而 resolveFile 的根 = 数据根 ∪ 工作区根，不经
    // readDeny，故多模态直挂是唯一真正可用的路径。
    const imageNotes: string[] = [];
    const imageAttachments: Array<{ kind: 'image'; ref: string; mime: string; detail: 'low' }> = [];
    let skippedImages = 0;
    for (const item of batch) {
      const msg = item.msg;
      if (msg.attachments === undefined || !msg.attachments.some((a) => a.kind === 'image')) continue;
      const saved = await saveImagesIntoText(msg.attachments, this.imageDirOf(cfg.id, msg.from.id, msg.msgId));
      imageNotes.push(saved.text);
      for (const img of saved.images) {
        if (imageAttachments.length >= MAX_JUDGE_IMAGES) {
          skippedImages += 1;
          continue;
        }
        // detail: 'low' 是**声明式**的（DeepSeek 无 detail 语义、GLM 忽略）——
        // 真正压 token 的手段是上面的张数上限。保留字段是为了将来接支持
        // detail 的 provider 时无需再改投递面。
        imageAttachments.push({ kind: 'image', ref: img.ref, mime: img.mime, detail: 'low' });
      }
    }
    const text = this.receptionText(rt, batch) + imageNotes.join('')
      + (skippedImages > 0
        ? '\n（另有 ' + skippedImages + ' 张图未附多模态——单批上限 ' + MAX_JUDGE_IMAGES + ' 张；落盘路径已列出，如需查看请让用户分批重发）'
        : '');
    // cr-1437 能力面固化：首投带 meta.tools——壳侧 recordSessionOrigin 落快照
    // （首见固化），effectiveConfigOf 合成覆写 config.rows → 判定会话工具面恒
    // 为此清单，与判定者行集无关。快照在场后续投递不再重写（改配置需清快照）。
    const tools = reception.tools;
    // 判定信封 id 回填本批条目（cr-1623）：条目登记在入站时、信封在投递时才铸——合并批共享
    // 一个信封，逐条回填同一个 id。run 起跑 / 收束两帧都丢时，对账补结与收束兜底按它结构命中
    //（run-end 行带驱动信封 id，cr-1618），不再等判定超时（receptionTimeoutMs）才告知用户。
    const envelopeId = 'inbound-' + issueRequestId();
    if (this.table.markEnvelope(batch.map((it) => it.requestId), envelopeId) > 0) this.persist();
    try {
      // cr-1520 C1：判定投递是事件（外部 IM 到达这台机器点的火——没有发送方），
      // 走 EventEnvelope；判定终稿的消费者是宿主终稿捕获（配对表命中 → outbound
      // 回发用户），事件无回信面（replyTargetOf 恒 null）——cr-1441/1517/1518 在
      // sender 位贴的三块胶布（host / broadcast / event）随类型分离一并撤除。
      // delivery（cr-1542 §1.2 并批 → cr-1899 方案 a 跨源不并批）：判定会话全局一条后，steer 会把
      // 本通道消息注入**他通道**的在途判定 run（dispatch_task / send_reply 全锚错的来源）——judgeDeliveryOf：
      // 判定会话上 pending 条目全属本通道才 steer（同源连发并批照旧），否则 queue 独立起轮。
      await this.po.dispatch(makeEventEnvelope({
        uuid: receptionConv,
        requestId: envelopeId,
        to: reception.agentId,
        origin: 'inbound',
        text,
        delivery: this.judgeDeliveryOf(cfg.id),
        payload: {
          // cr-1460：图片多模态直挂（判定者直接看到图，不必也不能靠 read_image 读
          // exports——那是持久化域读写双禁）。壳侧 attachmentsOf → 账本行 →
          // 回放还原 LlmMessage.attachments → provider resolveFile 物化。
          ...(imageAttachments.length > 0 ? { attachments: imageAttachments } : {}),
          // cr-1437：工具模式固化 base 档——判定会话是直调工具面（dispatch_task/
          // list_conversations/reply/notify），不经程序化编排层。判定者自身若是
          // tc-programmatic（如 admin），不固化则 narrowToolsByMode 只留入口
          // 工具（run_code），快照 rows 的直调工具全被吃掉。
          // cr-1453：toolsOverride 让壳侧快照跟配置走（此前「首见固化」=
          // 改 receptionTools 必须手清快照，能力面更新永远到不了存量会话）
          // cr-1454：receivedAt（平台时间戳）/ deliveredAt（本次投递）进 meta——
          // 壳侧补投重放时可对照出「首次 vs 本次」，账本审计也有时间锚。
          meta: {
            // 首条为主锚（send_reply/dispatch 的默认回程），全量清单供 run 绑定
            // 批量收口（cr-1455：一次判定 run 对应 N 条入向消息）
            inboundRequestId: batch[0].requestId,
            ...(batch.length > 1 ? { inboundRequestIds: batch.map((it) => it.requestId) } : {}),
            tools: [...tools],
            toolMode: 'tc-base',
            toolsOverride: true,
            ...(Number.isFinite(batch[0].msg.at) && batch[0].msg.at > 0 ? { receivedAt: batch[0].msg.at } : {}),
            deliveredAt: Date.now(),
          },
        },
      }));
      return true;
    } catch (err: unknown) {
      // 投递失败：条目留盘（cr-1456——重启后 recoverBuffers 重投），不静默消失
      for (const item of batch) this.stageBuffer(item);
      this.ctx.logger.warn('[inbound/' + cfg.id + '] 判定投递失败（' + batch.length + ' 条留缓冲盘待恢复）：' + (err instanceof Error ? err.message : String(err)));
      return false;
    }
  }

  /**
   * 判定读面时区（cr-1454 → cr-1899 全局块）：inbound.reception.timezone → 全局
   * settings〔timers〕.timezone → Asia/Shanghai。与 ac-datetime / timer 同词源。
   */
  private tzOf(): string {
    const block = this.reception?.timezone;
    if (block !== undefined) return block;
    // 全局层经设置分层读取器（cr-1561——config 行缺席 = 该层空，不抛）
    const global = settingLayers(this.ctx).globalPath('timers.timezone');
    return typeof global === 'string' && global !== '' ? global : 'Asia/Shanghai';
  }

  /**
   * 判定投递现算（cr-1899 方案 a 跨源不并批）：判定会话上的 pending 判定条目（含未绑 run 的——
   * 关掉「已投递、run-started 帧未到」的竞态窗）**全部** source.channel === 本通道才 'steer'，
   * 否则 'queue'。无 run 在飞时 queue 无害（会话空闲即立即起 run）；同源连发并批走缓冲键（按通道）。
   * 两个投递点同用：deliverReception（入站判定）与 sendTicketLetter / requestDigest（结束通知 /
   * 重试 / 看护升级——锚 = 票 / 条目的来源通道）。
   */
  private judgeDeliveryOf(channelId: string): 'steer' | 'queue' {
    // cr-1946：「判定会话上没有在飞判定 run」≠「会话空闲」——判定 run 收束后归档整理轮 /
    // 看护信等别的 run 可能正在跑。steer 只应并入**判定 run**（并批语义：同源连发进同一轮）；
    // 否则 queue：会话空闲即起 run，忙则排在当前 run 之后——不会被一步即收束的 run 吞掉
    //（真机 2026-12-22 19:49：结束通知 steer 进归档整理轮，整理轮 submit 即停，通知从未消费）。
    if (this.judgeRuns.size === 0) return 'queue';
    for (const p of this.table.pendingSummary()) {
      if (!this.isReception(p.conversationId)) continue;
      // cr-1899：跨源不并批
      if (p.channel !== channelId) return 'queue';
    }
    return 'steer';
  }

  /** 生效中的判定职位（运行时在场即非空——ensureReception 失败时通道全拒启，热路径不可达） */
  private receptionOf(): ActiveReception {
    const r = this.reception;
    if (r === undefined) throw new Error('inbound: 判定职位缺席（全局块 inbound.reception 未就绪）——不该走到这里（通道在场 ⟹ 职位在场）');
    return r;
  }

  /**
   * 判定来信的 meta（判定会话收到的每封信同款）：回程锚 inboundRequestId（判定 run 的 dispatch_task /
   * send_reply 按它取入站来源）+ 工具面固化（cr-1437 / cr-1453——与首投同清单，通知 / 重试 / 升级 run
   * 也在判定会话）。
   */
  private judgeMeta(anchor: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      inboundRequestId: anchor,
      ...extra,
      tools: [...this.receptionOf().tools],
      toolMode: 'tc-base',
      toolsOverride: true,
    };
  }

  /** 判定输入装配（§5.2）：入站正文 + 时序标注 + pending 表 + 行为约束 */
  private receptionText(rt: ChannelRuntime, batch: DeliveryItem[]): string {
    const first = batch[0];
    // 全通道在飞条目（cr-1899：判定会话全局一条，判定者统管全部入口——行带通道标签；
    // 此前按通道 / openid 过滤的隐私面随 userIsolation 退役，隔离设计另立 CR）
    const pending = this.table.pendingSummary();
    const tz = this.tzOf();
    const now = Date.now();
    const lines: string[] = [];
    const fromLabel = first.msg.from.name !== undefined ? first.msg.from.name + '(' + first.msg.from.id + ')' : first.msg.from.id;
    lines.push('[入向消息 · ' + rt.cfg.id + '] 来自 ' + fromLabel
      + (batch.length > 1
        ? ' · 本轮合并 ' + batch.length + ' 条'
          + (first.recovered === true
            ? '（崩溃恢复补投：上代在合并窗口内被中断，本条批次重启后重投）'
            : '（' + formatSpan(now - first.at) + '内连发）')
        : ''));
    // cr-1455：合并投递的批次头给一次总投递时刻；逐条时刻在各条分节里
    if (batch.length > 1) {
      lines.push('[时间] 本次投递 ' + formatStamp(now, tz) + '（' + batch.length + ' 条合并为一次判定；各自时刻见分节）');
      lines.push('');
    }
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const msg = item.msg;
      if (batch.length > 1) {
        lines.push('—— 第 ' + (i + 1) + '/' + batch.length + ' 条 · requestId = ' + item.requestId + ' ——');
      }
      // cr-1454 时序标注：判定者的时序基准。三个时刻分开给——
      //   · 平台接收 = 适配器从平台拿到的时间戳（msg.at；平台侧事实）
      //   · 首次受理 = 宿主配对表登记时刻（到达本系统的墙钟）
      //   · 本次投递 = 本信封投进判定会话的时刻（判「这条是不是补投」）
      // 三者通常只差毫秒；补投/排队/壳重启重投时差异会拉开，故逐项标注。
      const platAt = Number.isFinite(msg.at) && msg.at > 0 ? msg.at : undefined;
      const firstSeen = this.table.get(item.requestId)?.createdAt ?? now;
      const redelivered = now - firstSeen > 2_000;
      if (batch.length === 1) {
        lines.push('[时间] 平台接收 ' + (platAt !== undefined ? formatStamp(platAt, tz) : '未知（适配器未提供时间戳）'));
        lines.push('       首次受理 ' + formatStamp(firstSeen, tz));
        lines.push('       本次投递 ' + formatStamp(now, tz)
          + (redelivered
            ? '（补投：距首次受理已过 ' + formatSpan(now - firstSeen) + '——不是新消息）'
            : platAt !== undefined && now - platAt > 1_000
              ? '（平台到投递相隔 ' + formatSpan(now - platAt) + '）'
              : '（与首次受理同一时刻）'));
        // 补投判据（cr-1454 要求 2）：宿主不重投同一 requestId（配对表幂等拦截），
        // 但壳侧 inbox 恢复会把**同一信封**再投一次——正文里的「本次投递」仍是
        // 首投时刻。故此句给出判据，而不是另存一份重投时间（那要在壳侧插行，
        // 会破坏「上下文末条 = 当前消息」不变量）。
        lines.push('       （判补投：若本行时刻明显早于你现在的时间，说明这是恢复重投的旧信封——按 requestId 判重，勿重复分派）');
      } else {
        lines.push('平台接收 ' + (platAt !== undefined ? formatStamp(platAt, tz) : '未知（适配器未提供时间戳）')
          + ' · 首次受理 ' + formatStamp(firstSeen, tz)
          + (redelivered || item.recovered === true ? '（补投/恢复）' : ''));
      }
      // 线程键（cr-1602 B6）：到达判定者的线程消息 = 本 scope 无归属票（或票已撤回）。分派出的票
      // 自动继承本键——此后同线程的后续消息直通续投该票，不再经判定
      if (msg.thread !== undefined) lines.push('[线程] ' + msg.thread + '（分派出的票将继承该线程键——同线程的后续消息直通所属票，不再经判定）');
      lines.push('');
      lines.push(msg.text !== '' ? msg.text : '（纯图片消息，无文字）');
      if (msg.attachments !== undefined && msg.attachments.length > 0) {
        lines.push('');
        // cr-1460：不再把平台 URL 截断成 80 字符当作"路径"给判定者（它既不是
        // 可用路径、截断后也无法解析）。这里只陈述事实：有几张图、以及
        // 「图片已随本消息直接提供」——本机落盘路径见文末 [图片] 段（完整）。
        lines.push('附件：' + msg.attachments.length + ' 个（'
          + msg.attachments.map((a) => a.kind).join('/') + '）——图片已作为多模态附件随本条消息提供，直接看即可');
      }
      if (batch.length > 1) lines.push('');
    }
    lines.push('');
    // pending 表上限（cr-1418）：任务多时不撑爆判定上下文（列表尾部省略）
    const shown = pending.slice(0, PENDING_TABLE_LIMIT);
    const omitted = pending.length - shown.length;
    // cr-1444：pending 表排除判定会话自身条目——判定 run 自己的 pending 对它
    // 不是「在飞任务」（实测：判定者反复把自身条目当待办读，甚至尝试
    // dispatch_task{continue} 指向自己再撞自激闸，浪费步数与上下文）
    const visible = shown.filter((p) => !this.isReception(p.conversationId));
    lines.push('[pending 分派表] ' + (visible.length === 0 ? '（空——无在飞任务）' : ''));
    for (const p of visible) {
      // cr-1454：绝对时刻 + 相对年龄双给——只有「N 分钟前」时，长时间挂着的
      // 项无法与外部事件（通道断连/宿主重启/睡眠）对时（实测踩坑）。
      // cr-1899：行首带来源通道——全通道一张表，判定者要能分清哪条从哪个入口来
      lines.push('- [' + p.channel + '] ' + p.requestId + ' → 会话 ' + p.conversationId + '（' + p.status
        + '，受理于 ' + formatStampMinute(p.createdAt, tz) + '，' + formatAgo(p.createdAt)
        + (p.dispatchNote !== undefined ? '，' + p.dispatchNote.slice(0, 60) : '') + '）');
    }
    if (omitted > 0) lines.push('…另有 ' + omitted + ' 条在飞任务（列表上限 ' + PENDING_TABLE_LIMIT + '，如需全量请查 inbound/list）');
    // 任务账投影（cr-1600 B2，tickets-plan §3.4）：pending 表之后并入；账停用即无此段
    const taskLines = this.ticketSection();
    if (taskLines.length > 0) lines.push('', ...taskLines);
    lines.push('');
    // 工具在场性决定提示词（cr-1419 可摘除性）：inbound-face 行被摘时
    // dispatch_task 不存在——仍教它调 dispatch_task 只会诱发幻觉/道歉。降级为纯直答。
    const reqIds = batch.map((it) => it.requestId).join(', ');
    // cr-1455 合并判定须知：与工具在场性无关（纯直答模式同样需要判据——
    // 否则合并投递反而让模型把 N 条当一条读）
    if (batch.length > 1) {
      lines.push('（合并判定须知：本轮 ' + batch.length + ' 条消息已在一次投递里给你，请一次判定完——'
        + '① 同一话题（连发补充 / 一句话拆成几条 / 重复表达）→ 合并成一次 dispatch_task，正文写清「用户连发 N 条，主旨是 X」；'
        + '② 不同话题 → 分别 dispatch_task，每条各落对应会话；'
        + '③ 纯闲聊 / ack → 合并成一句回复即可；'
        + '④ 逐条判重按各自 requestId，同一件事不要重复分派。）');
    }
    // cr-2015：system 通道——宿主内部的告警（来源无人在场）：判定者据 dispatch_task 分派会话处理，不向来源提问；
    // resolve_alert 不在场（alerts-face 行缺席）则不提登记（cr-1419 同款：不教判定者调不存在的工具）
    const resolveHint = this.faceHasTool('resolve_alert') ? '；处置后 resolve_alert{alert_id} 登记闭卷（alert_id 在正文）' : '';
    if (rt.cfg.adapter === SYSTEM_ADAPTER_ID) {
      lines.push(this.faceHasTool('dispatch_task')
        ? [
          '（本条来自系统告警枢轴——宿主内部的告警，不是用户发言，来源无人在场：由你判断交给谁处理——① 需要诊断 / 处置 → dispatch_task（new 开会话 / continue 并入相关在飞会话；worker 收束后结束通知回本会话）；② 只需运营者知道 → send_reply（出口按通道 egress：none 只落本会话通信卷，redirect 转送到配置的收件人）；③ 无需处理 → 直接作答' + resolveHint + '。不要向来源提问。本条 requestId = ' + reqIds + '）',
          '（终稿须知：按通道出口发出（none = 只落本会话通信卷；redirect = 发给配置的收件人）。简洁给结论——分派只需一句「已交给 X 处理」；无实质内容可说时宁可不发。）',
        ].join('')
        : '（本条来自系统告警枢轴。本次未装配任务分派能力（inbound-face 行缺席）——直接作答' + resolveHint + '。本条 requestId = ' + reqIds + '）');
    } else if (rt.cfg.adapter === WEBUI_CHANNEL) {
      // cr-1898：WebUI 运营者前台——发言人是坐在电脑前的运营者（指令，不是待判定的用户消息）；
      // 终稿进本会话通信卷给运营者看，不是 IM 消息。内部 id 可提（运营者看得懂），但仍要简洁。
      lines.push(this.faceHasTool('dispatch_task')
        ? [
          '（本条来自 WebUI 运营者前台——发言人是运营者，按指令执行：① 要派活 → dispatch_task（continue / new，可用模板与任务账，与 IM 路径同一闸面；派活进任务账，worker 收束后结束通知回本会话）；② 直接提问 → 直接作答。不要再次判定意图。本条 requestId = ' + reqIds + '）',
          '（终稿须知：你的终稿进本会话，运营者在 WebUI 读——直接给结论，可以提会话 id / 票 id / 文件路径等运营者要用的坐标；不必写成 IM 口吻。无实质内容可说时宁可不发。）',
        ].join('')
        : '（本条来自 WebUI 运营者前台。本次未装配任务分派能力（inbound-face 行缺席）——直接作答。本条 requestId = ' + reqIds + '）');
    } else {
      lines.push(this.faceHasTool('dispatch_task')
        ? [
          '（你是入向通道判定者：判断本条消息是①补充材料→dispatch_task{continue, delivery:"steer"}；②同目标新任务→dispatch_task{continue, delivery:"queue"}；③异目标新任务→dispatch_task{new}；④闲聊/ack→直接回复（你的终稿会回发给用户）。本条 requestId = ' + reqIds + '）',
          // cr-1444 输出风格：判定终稿是**发给外部用户的 IM 消息**，不是内部
          // 工作日志。实测：判定者把调试报告（工具名/requestId/表格/自省）原样
          // 回发，用户收到一堆看不懂的内部细节。
          '（终稿须知：它会原样发到用户的 IM。请用面向用户的口吻、简洁作答——不要暴露工具名、requestId、会话 id、内部推理或调试细节；分派/受理只需一句「已交给 X 处理，完成后告诉你」；无实质内容可说时宁可不发。）',
        ].join('')
        : '（你收到一条外部 IM 消息。本次未装配任务分派能力（inbound-face 行缺席）——请直接回复用户，用面向用户的简洁口吻（不暴露内部工具名/id）。本条 requestId = ' + reqIds + '）');
    }
    return lines.join('\n');
  }
  // ---------------- 终稿捕获与 outbound ----------------

  private onFrame(payload: FrameProjectedPayload): void {
    const { frame } = payload;
    const arg = Array.isArray(frame.data.args) ? frame.data.args[0] : undefined;
    if (arg === null || typeof arg !== 'object') return;
    // 交互三帧（cr-1709）：壳内 durable-interaction/opened·replied·closed 经旁带流投影到宿主
    //（apps/shell/boot.ts cr-625 旁带 → ac-post-office stream-bridge → 本观察面）——§7.3 唯一事件源
    if (frame.type === 'durable-interaction/opened') {
      this.onInteractionOpened(interactionRecordOf(arg));
      return;
    }
    if (frame.type === 'durable-interaction/replied' || frame.type === 'durable-interaction/closed') {
      // 任务账分流（cr-1599 B1）：交互答 / 关 → blocker 出账（配对表不消费这两面——仅账）；
      // cr-1600：同时出挂起队列（WebUI 代答 / 超时关闭后，用户下一条消息不该再被当作它的答案）
      const record = arg as InteractionRecord;
      this.ticketInteraction('closed', record);
      this.forgetInteraction(record.id);
      return;
    }
    if (frame.type === 'loop/run-started') {
      const a = arg as { conversationId?: unknown; run?: unknown; meta?: Record<string, unknown> };
      if (typeof a.conversationId !== 'string' || typeof a.run !== 'string') return;
      // cr-1946：判定会话上起跑的 run 入在飞集（judgeDeliveryOf 的 steer 判据）
      if (this.isReception(a.conversationId)) this.judgeRuns.add(a.run);
      // 任务账分流（cr-1599 B1）：runMeta.ticketId 在场才进账——只观察，下方配对绑定不变
      this.ticketRunStarted(a.conversationId, a.run, a.meta);
      // cr-1455：合并批次一次 run 绑定 N 条（meta.inboundRequestIds）。
      // 缺省回落单键（兼容既有单条投递）。
      const list = Array.isArray(a.meta?.inboundRequestIds)
        ? (a.meta!.inboundRequestIds as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      const single = typeof a.meta?.inboundRequestId === 'string' ? a.meta.inboundRequestId : undefined;
      const ids = list.length > 0 ? list : single !== undefined ? [single] : [];
      let bound = 0;
      // cr-1501：升级 run 不参与直答对账——其终稿是判定者的分析结论（可以是不
      // 回），不是给用户的内容。run-started 帧带 meta.escalation 即跳过回记，
      // 收束分支（settleRun null → flush）自然无键命中，零出向。
      const isEscalationRun = (a.meta as Record<string, unknown> | undefined)?.escalation === true;
      for (const reqId of ids) {
        if (this.table.bindRun({ conversationId: a.conversationId, requestId: reqId, runId: a.run })) { bound += 1; continue; }
        // cr-1500：通知 run 回记——通知信封投出时 runId 不可知，判定壳 run-started
        // 帧（meta.inboundRequestId = 分派 requestId）回传时记作对账键。bindRun
        // false = 条目非待飞（通知 run 对应条目已 completed）——此时 reqId 在场
        // 即回记；未知 reqId 的 markNotifiedRun 是空操作。
        if (!isEscalationRun) this.table.markNotifiedRun(reqId, a.run);
      }
      if (bound > 0) {
        this.persist();
        this.ctx.logger.info('[inbound] run 绑定：' + (ids.length > 1 ? ids.length + ' 条合并批次' : ids[0]) + ' → ' + a.run);
      }
      return;
    }
    // 看护·循环（cr-1603 B4，tickets-plan §3.5）：工具结果帧 → 循环判据（只看本账在飞已绑 run）
    if (frame.type === 'tool/result') {
      this.onToolResult(arg as Record<string, unknown>);
      return;
    }
    if (frame.type === 'run/settled') {
      const a = arg as { conversationId?: unknown; run?: unknown; text?: unknown; finish?: unknown; usage?: unknown; envelopeId?: unknown; inboundRequestIds?: unknown; submission?: unknown; deliverable?: unknown };
      if (typeof a.conversationId !== 'string' || typeof a.run !== 'string') return;
      // cr-1946：判定会话上的 run 收束即出在飞集（含归档整理轮等非判定 run——按会话键记）
      if (this.isReception(a.conversationId)) this.judgeRuns.delete(a.run);
      // cr-1918 / cr-1944：投递态随收束帧判读——契约回声 + 提交载荷（账本 run-end 行投影）走
      // runDeliveryStateOf 五态单点；此前只读 submission，无契约 / 载体缺席都读成「未调 submit」
      const delivery = runDeliveryStateOf({ deliverable: a.deliverable, submission: a.submission });
      // 收束兜底（cr-1618）：起跑前拦截（veto）不发 run-started 帧——派活条目绑不上 run，两账的
      // (会话, runId) 索引都查不到，此前只能等配对超时（票面记「超时」、用户收超时告知）。收束帧
      // 带驱动信封 id 时按它补绑未绑的待飞条目（结构命中，任意收束词同办——run-started 帧
      // 丢失的窗口同理受益），此后结算 / 回发 / 通知与常规路径同一条。
      const lateBound = this.table.bindUnstarted(a.conversationId, a.run, envelopeIdsOf(a));
      for (const rec of lateBound) {
        if (rec.ticketId !== undefined) this.ticketRunStarted(a.conversationId, a.run, { ticketId: rec.ticketId, inboundRequestId: rec.requestId });
      }
      if (lateBound.length > 0) {
        this.persist();
        this.ctx.logger.info('[inbound] 收束兜底：run 未经 run-started 帧即收束，按驱动信封补绑 '
          + lateBound.map((r) => r.requestId).join('，') + ' → ' + a.run + '（' + a.finish + '）');
      }
      // 任务账分流（cr-1599 B1 / cr-1600 B2）：(conversationId, runId) 索引命中才结算——两账
      // 各写各的；结算产物供下方结束通知带任务账（配对表未命中时它就是通知的路由依据）
      const finish = typeof a.finish === 'string' ? a.finish : '';
      const ticketSettled = this.ticketRunSettled(a.conversationId, a.run, finish, usageOf(a.usage));
      this.loops.forget(runKeyOf(a.conversationId, a.run)); // 看护：run 收束即释放循环计数
      const rawText = typeof a.text === 'string' ? a.text : '';
      // cr-1422：run 异常收束（finish=error/interrupted/max-steps）且无正文时，
      // 不能静默标记 sent —— 用户会以为「消息石沉大海」。给可读的失败文案。
      // cr-1616 起帧带五词：max-steps / veto 不再被并成自然收束，无正文时同样给可读文案
      const text = rawText.trim() === '' && finish !== '' && finish !== 'completed'
        ? this.failureNoticeOf(finish)
        : rawText;
      const out = this.table.settleRun({ conversationId: a.conversationId, runId: a.run, text });
      if (out === null) {
        // cr-1494 通知 run 收尾兜底：判定者没调 send_reply 直答时，其终稿就是给用户
        // 的内容（通知指令要求的产出）——在飞条目以终稿出向收口。
        // cr-1500：带 run 键精确对账（原按 conv 广播=跨条目复制根因）。
        // cr-1501：升级 run 已在 run-started 回记时被排除（meta.escalation 不回
        // 记 notifiedRun）——此处无键命中即零出向，无需额外判据。
        if (text.trim() !== '') this.flushDigestByRunText(text, a.run);
        // 配对表未命中而任务账有结算（条目已超时 / 已裁剪 / 记账后投递失败的边角）：结束通知的
        // 路由依据退到任务账（§3.6）——投判定会话一封信，由判定者决定续投或向来源汇报
        if (ticketSettled !== null) void this.notifyTicketSettled(ticketSettled, rawText);
        return; // 未绑 run 的终稿不回发（宁漏不误）
      }
      // steer 并入派活随主收束（cr-1600）：配对表 cascade 的任务账镜像——steer 无独立 run，
      // 不随主结算会永远在飞（票面卡 working）
      if (out.steerClosed.length > 0) this.ticketMergedSettled(out.steerClosed, finish);
      this.persist();
      this.ctx.logger.info('[inbound] 终稿命中：' + out.requestId + '（steer 并入 ' + out.steerClosed.length + ' 条）');
      // cr-1491 通知链路（digestMode）：'always' = pending 收束恒投判定会话结束
      // 通知（不携终稿全文——判定者 read_conversation 自读，短直发/长摘要分流）；
      // 'explicit' = 仅 digest 分派触发（cr-1450 语义，正文携全文的旧形态）；
      // 'off' = 直发。三档共用 digesting 在飞索引与 send_reply 出向收口。
      const rec1491 = this.table.get(out.requestId);
      const rt1491 = rec1491 !== undefined ? this.runtimes.get(rec1491.source.channel) : undefined;
      const mode1491 = rt1491?.cfg.digestMode ?? 'always';
      // 判定会话自身的终稿（直答/ack）= 窗口回复，收束即回发——不经通知链路
      //（否则 always 模式判定直答会「通知判定者分析自己」，自激循环）。
      const isJudge1491 = rec1491 !== undefined && this.isReception(rec1491.conversationId);
      if (!isJudge1491 && (out.digest === true || (mode1491 === 'always' && rec1491 !== undefined))) {
        // 显式 digest 声明（off/explicit 档）恒走全文形态——仅 always 档走通知形态；
        // 任务账行随通知同信（§3.6 结束通知：ticketId + 结局——不另发第二封）
        void this.requestDigest(out, mode1491 === 'always' ? 'always' : 'explicit', ticketSettled ?? undefined, runFinishWordOf(finish), delivery);
        return;
      }
      if (out.send) void this.sendOutbound(out.requestId, out.source, out.text);
      else this.table.markSent(out.requestId);
      // 频控计数随条目终结回收（cr-1413：此前恒增长，长期运行即泄漏）
      this.replyCounts.delete(out.requestId);
      this.persist();
    }
  }

  /** run 异常收束的失败文案（cr-1422：无正文时至少让用户知道出了什么事） */
  private failureNoticeOf(finish: string): string {
    if (finish === 'error') return '处理这条消息时出错了。可以重发一次；若反复出现，请换一种说法或拆分需求。';
    if (finish === 'interrupted') return '任务被中断了（可能另一条消息触发了新的处理）。如需继续请重新说明需求。';
    if (finish === 'max-steps') return '任务步骤用尽仍未完成——需求可能过于复杂。建议拆成几个小问题分别提问。';
    // cr-1618：起跑前拦截的终稿就是拦截说明（照发用户）；拦截器给了空文本时才有本兜底
    if (finish === 'veto') return '任务在起跑前被拦截，没有开始处理。可以重发一次；若反复出现，请换一种说法。';
    return '任务没有正常完成。可以重发一次或换种说法。';
  }

  /** 标记条目已发送 + 落盘（终稿去重路径与正常路径共用） */
  private updateRowSent(requestId: string): void {
    this.table.markSent(requestId);
    this.replyCounts.delete(requestId);
    this.table.settleNotified(requestId); // cr-1500：通知在飞随之收口（sent=终态）
    this.table.clearReplyAnchor(requestId);
    this.persist();
  }

  /**
   * digest 出口（cr-1450 → cr-1491 通知链路）：worker 终稿收束投判定会话。
   * 落点 = 全局判定会话（cr-1899；此前按发件人 per-openid 会话——cr-1627）；delivery 同
   * deliverReception（judgeDeliveryOf——锚 = 条目的来源通道）。
   * · mode='always'（cr-1491 缺省）：投**结束通知**（不携终稿全文）——判定者
   *   read_conversation 自读 worker 会话（终稿 + 近上下文），按长短分流：
   *   短终稿原样转发、长终稿摘要 + 全文指引，send_reply 回用户。判定会话上下文
   *   只进一行通知，全文留在 worker 会话账本按需拉（长滚动会话卫生）。
   * · mode='explicit'（cr-1450 旧语义）：终稿全文随通知投递，判定者就地摘要。
   * 内存索引 digesting 记录在飞通知（send_reply 出向命中即收口；超时两级兜底
   * 见 sweepDigesting）。
   */
  private async requestDigest(out: SettleOutcome, mode: 'always' | 'explicit' = 'always', ticket?: DispatchSettled, finish: RunFinish = 'completed', delivery: RunDeliveryState = 'none'): Promise<void> {
    const rec = this.table.get(out.requestId);
    const rt: ChannelRuntime | undefined = rec !== undefined ? this.runtimes.get(rec.source.channel) : undefined;
    if (rt === undefined || this.po === undefined) {
      // 通道已停/邮局缺席——退回直发（有总比没有强）
      void this.sendOutbound(out.requestId, out.source, out.text);
      return;
    }
    // cr-1500（层2）：通知投出落行——notifiedAt=两级超时计时锚（durable 重启
    // 不清零），notifyKeyOf 对账键见 notifyHit。digest 全文存 table 条目 text
    //（settleRun 已落），无需第二载体。
    this.table.markNotified(out.requestId, Date.now());
    this.persist();
    // 任务账行（§3.6）：票 id + 本派活结局 + 票面——判定者据此续投（同票）或向来源汇报
    const ticketLines = this.ticketNoticeLines(ticket);
    // 回程指引（cr-1908）：无出口通道的 send_reply 只落卷、发不到任何人——判定者改走 notify 显式指定收件人
    // （webui 例外：运营者就在判定会话里读 send_reply，走下方专属文案）
    const noEgress = rt.egress.kind === 'none' && rt.cfg.adapter !== WEBUI_CHANNEL;
    const replyLines = noEgress
      ? [
        '本条来源无出口（通道 ' + rt.cfg.id + ' egress none）：不要用 send_reply 回用户——发不到任何人，结果已在 worker 会话卷。',
        // notify 退出缺省面（cr-2032）：判定者面里有才教（faceHasTool = 注册面 ∩ 判定者实际面）
        '不需要就不回复。',
      ]
      : ['完成后用 send_reply 工具发送（本 run 已锚定原入站来源）'];
    const alwaysText = [
      '【结束通知】你分派的 worker 任务已收束：会话 ' + (rec?.conversationId ?? '(未知)'),
      // 收束态（cr-1618）：按收束词写明——max-steps 的末步旁白非空，按正文有无推「正常完成」
      // 会把步数耗尽读成完成；标注取词表单源（RUN_FINISH_LABEL）
      // 投递态（cr-1918 → cr-1944）：五态经 runDeliveryStateOf 判读，文案单点 deliveryNoteOf
      '- 收束态：' + (finish === 'completed' ? '正常完成' : RUN_FINISH_LABEL[finish])
        + deliveryNoteOf(delivery)
        + (out.text.trim() === '' ? '（无正文）' : '') + (out.steerClosed.length > 0 ? '（并入 ' + out.steerClosed.length + ' 条补充）' : ''),
      ...ticketLines,
      ...(rt.cfg.adapter === WEBUI_CHANNEL
        ? [ // cr-1898：WebUI 前台无 IM 回程——结果写进终稿（进判定会话通信卷给运营者）
          '请用 read_conversation 读取该会话（缺省读最新页即可），把结果直接写在你的终稿里给运营者：',
          '- 终稿 ≤600 字且完整：原样给出（可保留文件路径等运营者要用的坐标）',
          '- 长终稿/清单/报告：摘要 ≤300 字（突出结果与关键数字）+「全文在哪」指引',
          '- 收束异常（无正文/中断/报错）：如实告知运营者结果状态与可重试建议；需续投 → dispatch_task 带 ticket',
        ]
        : [
          '请用 read_conversation 读取该会话（缺省读最新页即可），然后 send_reply 回用户：',
          '- 终稿 ≤600 字且完整：原样转发（用户视角口吻，不暴露内部细节）',
          '- 长终稿/清单/报告：摘要 ≤300 字（突出结果与关键数字）+「全文在哪」指引（终稿提到文件路径就带上）',
          '- 收束异常（无正文/中断/报错）：如实告知用户结果状态与可重试建议',
          ...replyLines.map((l) => '- ' + l),
        ]),
    ].join('\n');
    const explicitText = [
      noEgress
        ? '【摘要任务】worker 终稿已收（digest 分派，只读——本来源无出口，不要 send_reply）。'
        : '【摘要任务】worker 终稿已收（digest 分派）。请产出面向 IM 用户的摘要并 send_reply 发送：',
      // cr-1945：explicit 形态此前无收束态 / 投递态行——草稿与已提交同形，与 always 形态分叉
      '- 收束态：' + (finish === 'completed' ? '正常完成' : RUN_FINISH_LABEL[finish]) + deliveryNoteOf(delivery),
      ...ticketLines,
      '- 300 字以内，突出结果与关键数字',
      '- 长文/清单给「全文在哪」指引（若终稿提到文件路径，带上）',
      '- 用户视角口吻（不暴露工具名/会话 id/内部细节）',
      ...replyLines.map((l) => '- ' + l),
      '',
      '—— worker 终稿全文 ——',
      out.text,
    ].join('\n');
    try {
      const reception = this.receptionOf();
      // delivery（cr-1542 §1.2 → cr-1899 方案 a）：同源才并入在途判定 run，跨源 queue
      await this.po.dispatch(makeEventEnvelope({
        uuid: reception.conv,
        requestId: 'inbound-digest-' + issueRequestId(),
        to: reception.agentId,
        origin: 'inbound',
        text: mode === 'always' ? alwaysText : explicitText,
        delivery: this.judgeDeliveryOf(rt.cfg.id),
        payload: { meta: this.judgeMeta(out.requestId) },
      }));
    } catch (err: unknown) {
      // 投递失败退直发（fail-safe：摘要链路自身故障不吞用户结果）
      this.table.settleNotified(out.requestId); // cr-1500：清在飞锚（直发路径接管）
      void this.sendOutbound(out.requestId, out.source, out.text);
      this.ctx.logger.warn('[inbound] digest 请求投递失败，退直发：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /**
   * outbound 回程路由（§7.4）：按来源三元组找通道适配器 → 分片发送。
   * forceRef（cr-1466 补发路径）：显式被动锚——补发用的是用户新消息的 msgRef，
   * 不受原条目 createdAt 的被动窗口判定（按原时刻判恒超窗 → 又走主动消息被拒）。
   */
  private async sendOutbound(requestId: string, source: SourceTriple, text: string, forceRef?: string): Promise<void> {
    // cr-1446：DSML 裸文本不当终稿发用户（症状文本——工具解析失败的漏出）
    if (this.isToolMarkupText(text)) {
      this.ctx.logger.warn('[inbound] 终稿为工具标记文本（DSML 裸文本），不回发用户：' + requestId);
      this.updateRowSent(requestId);
      return;
    }
    const rt = this.runtimes.get(source.channel);
    if (rt === undefined) {
      this.ctx.logger.warn('[inbound] outbound 无通道运行时（' + source.channel + '）——终稿滞留');
      return;
    }
    // 去重（cr-1417）：终稿与刚发过的 send_reply 雷同 → 不重发（用户已看到同样内容）
    // cr-1500：锚读盘面（跨重启生效——原内存态丢失=去重失效=重复可发）
    if (this.table.get(requestId)?.lastReplyText === text.trim()) {
      this.updateRowSent(requestId);
      this.ctx.logger.info('[inbound] 终稿与最近 send_reply 相同，跳过重发：' + requestId);
      return;
    }
    const parts = splitText(plainify(this.outboundText(text)), rt.cfg.maxReplyChars);
    const ref = forceRef ?? this.passiveRefOf(source, this.table.get(requestId)?.createdAt ?? 0);
    // cr-1463：发送全部成功后才记账/终态——失败则条目留在 completed（不
    // 冒充 sent），出向账本不记（账本 = 通信事实，没发出去就没事实）。
    // 日志带平台原文（适配器 error），否则拒收原因无处可查。
    let target: { rt: ChannelRuntime; openid: string } | undefined;
    try {
      target = await this.sendRouted(rt, source.openid, parts, ref, forceRef); // cr-1908：按出口路由（none = 只落卷）
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.ctx.logger.warn('[inbound] outbound 发送失败（' + requestId + '）：' + reason);
      // cr-1466：拒收不再只是日志——正文与原因落在条目上（配对表可查），
      // 等该用户下一条入站消息带来新鲜被动锚时补发（flushUndelivered）。
      this.table.markUndelivered(requestId, text, reason);
      this.persist();
      return;
    }
    // cr-1449 逐片记账：此前整段一行（10720 字 8 片只记 1 行合并文本）——
    // 账本失真（审计读不到实际分片/字长分布）。片 = 通信事实的最小单位
    //（平台 5 条被动上限按片计），逐片落行（payload 带序号/总数，供联查）。
    if (target === undefined) this.ctx.logger.info('[inbound] 出口 none——出向只落通信卷（' + requestId + '）');
    let idx = 0;
    for (const part of parts) {
      idx++;
      void this.recordChannelOutbound(rt, target?.openid ?? source.openid, part, requestId,
        { part: idx, parts: parts.length, fullLength: this.outboundText(text).length });
    }
    this.table.markSent(requestId);
    this.table.clearUndelivered(requestId);
    this.replyCounts.delete(requestId);
    this.table.settleNotified(requestId); // cr-1500：send_reply 命中=通知收口（原 digesting.delete）
    this.table.clearReplyAnchor(requestId);
    this.persist();
  }

  /**
   * 未送达补发（cr-1466）：该用户下一条入站消息到达时，把此前被平台拒收的
   * 出向（条目上的 undelivered）用本条消息的新鲜 msgRef（被动锚）补发——
   * 超窗主动消息被配额拒绝是常态，等下一条被动窗口是平台限制下唯一可靠的
   * 送达通道。每条前缀「【补发】」让用户知道这不是对本条消息的回答。
   * 逐条独立：一条再败不阻断其余（再败 = 刷新原因与时刻，继续等下一窗）。
   * 失败不影响本条消息的判定投递（调用方 try/catch 隔离）。
   */
  private async flushUndelivered(rt: ChannelRuntime, openid: string, freshRef: string): Promise<void> {
    const backlog = this.undeliveredBacklog(rt, openid);
    for (const rec of backlog) {
      const undel = rec.undelivered!;
      try {
        await this.sendOutbound(rec.requestId, { ...rec.source, msgRef: freshRef }, '【补发】此前未能送达的回复：\n' + undel.text, freshRef);
        if (rec.undelivered !== undefined) continue; // sendOutbound 内部再败（已刷新原因）
        this.ctx.logger.info('[inbound] 补发成功（' + rec.requestId + '，原拒收：' + undel.error + '）');
      } catch (err: unknown) {
        this.ctx.logger.warn('[inbound] 补发异常（' + rec.requestId + '）：' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }

  /**
   * 补发积压（cr-1466 → cr-1908 扩到 redirect）：本通道该 openid 名下的未送达 + 经 redirect 出口
   * 转到「本通道 × 该 openid」的其他通道未送达（其来源 openid 不限——同一出口收件人同一批）。
   */
  private undeliveredBacklog(rt: ChannelRuntime, openid: string): PairingRecord[] {
    const own = this.table.undeliveredFor(rt.cfg.id, openid);
    const routed = [...this.runtimes.values()]
      .filter((x) => x.egress.kind === 'redirect' && x.egress.channel === rt.cfg.id && x.egress.openid === openid)
      .flatMap((x) => this.table.toJSON().filter((r) => r.undelivered !== undefined && r.source.channel === x.cfg.id));
    return [...own, ...routed];
  }

  /**
   * awaiting_answer（§7.3）：目标 run 命中 ask/审批卡 → pending 转
   * awaiting_answer + 问题文本经通道转发（用户回复即答案，见 tryAnswerInteraction）。
   * 只处理绑定到本表 pending 的会话（无绑定 = 与本通道无关）。
   */
  private onInteractionOpened(record: InteractionRecord): void {
    // 任务账分流（cr-1599 B1）：该会话最近的派活记 blocker（cr-1613：等人是会话的待办事实——run 收束后
    // 等人仍在；下方配对表转发仍按在飞条目）——先于配对表判断，两账各写各的
    this.ticketInteraction('opened', record);
    const rec = this.table.byConversation(record.key);
    if (rec === undefined) return; // 非本通道发起的会话
    if (!this.table.markAwaitingAnswer({ conversationId: record.key, runId: rec.runId ?? '' }) && rec.runId === undefined) {
      // 未绑 run（判定会话自身的 ask 等）——只记日志，不转
      this.ctx.logger.info('[inbound] 交互开启（未绑定 run，不转发）：' + record.id);
      return;
    }
    this.persist();
    const rt = this.runtimes.get(rec.source.channel);
    if (rt === undefined) return;
    // 无出口（cr-1898 WebUI 运营者前台 / cr-1908 none）不转发——等人事实已记（票面 blocker / 待答徽章），
    // 运营者在 WebUI 待答卡作答；不入挂起队列（入队即把该 openid 的下一条发言吞作答案）
    if (rt.egress.kind === 'none') {
      this.ctx.logger.info('[inbound] 交互开启（通道 ' + rt.cfg.id + ' 出口 none，不转发——待答卡可答）：' + record.id);
      return;
    }
    const text = this.interactionText(record);
    // 无可转发的文本 = 用户看不到问题——不入队（入队即吞其下一条消息作答案，cr-1709）
    if (text === '') return;
    // cr-1600 FIFO：追加队尾（先开先答），不覆盖前一张。键 = 出口收件人（cr-1908：redirect 时
    // 答案从目标通道回来——是配置的收件人，不是来源 openid）
    const recipient = rt.egress.kind === 'redirect' ? rt.egress.openid : rec.source.openid;

    const queue = this.pendingInteractions.get(recipient) ?? [];
    queue.push({ id: record.id, requestId: rec.requestId, kind: record.kind });
    this.pendingInteractions.set(recipient, queue);
    // 交互可能在数分钟后才开启——同样受被动窗口约束（超窗 = 主动消息，平台可拒）
    void this.sendRouted(rt, rec.source.openid, [text], this.passiveRefOf(rec.source, rec.createdAt)).catch((err: unknown) => {
      // cr-1709：没送到 = 用户没看到问题——回滚入队与配对态，否则其下一条消息被无声吞作
      // 答案。等人事实不变：交互仍 pending（WebUI 待答卡可答），任务账 blocker 不动。
      this.forgetInteraction(record.id);
      this.table.resumePending(rec.requestId);
      this.persist();
      this.ctx.logger.warn('[inbound] ask 转发失败（已撤出挂起队列，改由 WebUI 作答）：' + (err instanceof Error ? err.message : String(err)));
    });
  }

  /** 交互记录 → IM 可读文本（ask_questions 逐题 + 选项；审批卡原样 args——§6.3 知情面不摘要） */
  private interactionText(record: InteractionRecord): string {
    const p = record.payload as { questions?: Array<{ question?: string; options?: string[]; multi?: boolean }>; command?: unknown; tool?: unknown; need?: unknown; args?: unknown } | null;
    if (Array.isArray(p?.questions)) {
      const lines = p.questions.map((q, i) => {
        const opts = Array.isArray(q.options) && q.options.length > 0
          ? '\n' + q.options.map((o, j) => String.fromCharCode(65 + j) + '. ' + o).join('\n')
          : '';
        return (i + 1) + '. ' + (q.question ?? '') + (q.multi === true ? '（可多选）' : '') + opts;
      });
      return ['【需要你确认】', ...lines, '', '直接回复答案即可（选项可写字母或内容）。'].join('\n');
    }
    if (p?.command !== undefined || p?.args !== undefined) {
      // 第二行 = 审批卡自带的 need 文案（ac-permission-gate approvalNeedText：工具 + 操作语义），
      // 缺席回落工具名（cr-1709：改前恒空行，用户只看到一串参数 JSON）。args 仍原样（§6.3 不摘要）。
      const head = typeof p.need === 'string' && p.need !== '' ? p.need : String(p.command ?? p.tool ?? '');
      return ['【需要你审批】', head, JSON.stringify(p.args ?? {}), '', '回复「同意」或「拒绝」（本次仅一次有效）。'].join('\n');
    }
    return '';
  }

  /**
   * 用户回复 → 若该用户有挂起交互则作为答案回投（在 onInbound 前判定）。应答面 =
   * `interaction/reply` RPC（cr-1709：与 WebUI 待答卡同一实现——ac-host-webui face-shell：
   * 活壳枚举 → 盘上定位持有 Agent 拉起重投 → user 账本落作答行）。改前取 ctx.durableInteraction
   * ——那是壳进程内的服务，宿主侧恒 undefined，本函数恒 false（入站行的 IM 代答从未生效）。
   */
  private async tryAnswerInteraction(cfg: InboundChannelConfig, msg: InboundMessage): Promise<boolean> {
    const record = this.pendingInteractions.get(msg.from.id)?.[0]; // FIFO：最早开的一张先答
    if (record === undefined) return false;
    const web = this.ctx.get('webServer', false) as { callRpc?(method: string, params?: unknown): Promise<unknown> } | undefined;
    if (web?.callRpc === undefined) return false; // web-api 行缺席 = 无应答面
    // 答案形态按交互种类分派（cr-1409 修：此前恒发 {answers}，审批卡消费方
    // ac-permission-gate 只认 {approved,scope} → 用户回「同意」也被判拒）
    let payload: unknown;
    if (record.kind === 'approval') {
      const verdict = this.parseApprovalAnswer(msg.text);
      if (verdict === null) {
        // 无法判定 → 不答（保持挂起；提示用户重答）
        const rt0 = this.runtimes.get(cfg.id);
        if (rt0 !== undefined) {
          void this.sendParts(rt0, msg.from.id, ['没听懂你的答复——请回复「同意」或「拒绝」。'], msg.msgId)
            .catch((err: unknown) => { this.ctx.logger.warn('[inbound] 答复回执发送失败：' + (err instanceof Error ? err.message : String(err))); });
        }
        return true; // 已消费本条（不另起判定 run）
      }
      payload = verdict;
    } else {
      payload = { answers: this.parseAnswer(msg.text) };
    }
    let outcome: { status?: string };
    try {
      outcome = await web.callRpc('interaction/reply', { id: record.id, answer: payload }) as { status?: string };
    } catch (err: unknown) {
      this.ctx.logger.warn('[inbound] 答案回投异常（' + record.id + '）：' + (err instanceof Error ? err.message : String(err)));
      return false;
    }
    if (outcome.status !== 'ok' && outcome.status !== 'duplicate') {
      // 已关闭 / 查无此条（WebUI 已答后帧丢失、超时关闭）→ 出队：其下一条消息走正常判定（cr-1709）
      if (outcome.status === 'closed' || outcome.status === 'not-found') this.forgetInteraction(record.id);
      this.ctx.logger.warn('[inbound] 答案回投失败（' + outcome.status + '）：' + record.id);
      return false;
    }
    this.forgetInteraction(record.id); // 按 id 出队（replied 事件可能已同步出队——幂等收口）
    this.table.resumePending(record.requestId);
    this.persist();
    const rt = this.runtimes.get(cfg.id);
    if (rt !== undefined) {
      void this.sendParts(rt, msg.from.id, ['已收到你的答复，继续处理中…'], msg.msgId)
        .catch((err: unknown) => { this.ctx.logger.warn('[inbound] 答复回执发送失败：' + (err instanceof Error ? err.message : String(err))); });
    }
    return true;
  }

  /** 挂起交互出队（按 id——answered / closed 事件与回投成功共用；空队列即删键） */
  private forgetInteraction(id: string): void {
    for (const [openid, queue] of this.pendingInteractions) {
      const rest = queue.filter((r) => r.id !== id);
      if (rest.length === queue.length) continue;
      if (rest.length === 0) this.pendingInteractions.delete(openid);
      else this.pendingInteractions.set(openid, rest);
    }
  }

  /**
   * 审批卡答复（ac-permission-gate ApprovalAnswer 同形）：{approved}。
   * §6.3 IM 审批恒单次 scope——不带 scope:'run'（远程面一次批准不放大为整轮全免）。
   * 无法判定的答复 → 不做答（保持挂起，让用户重答或自然超时）。
   */
  private parseApprovalAnswer(text: string): { approved: boolean } | null {
    const t = text.trim();
    if (/^(同意|批准|允许|可以|ok|allow|approve|yes|y)$/i.test(t)) return { approved: true };
    if (/^(拒绝|不同意|驳回|deny|reject|no|n)$/i.test(t)) return { approved: false };
    return null;
  }

  /** ask_questions 答复（answers 数组——与工具结果同形） */
  private parseAnswer(text: string): Array<string | string[] | null> {
    const t = text.trim();
    const parts = t.split(/[,，、]/).map((s) => s.trim()).filter((s) => s !== '');
    return parts.length > 1 ? [parts] : [t];
  }

  /**
   * 对账补结（cr-1622，60s 扫首位——先于相位扫与 expire）：帧是通知不是账本（架构档 §4.2 #1）。
   * 宿主重启窗口 / 壳 uplink 断连窗口内收束的 run，收束帧永久丢失（B3 瞬态语义，不重放）——
   * 此前配对条目只能等 pendingTimeoutMs 超时：worker 结果送不到用户，用户还收到一条假「超时」。
   * 账本才是事实：回读在飞条目所在会话的收束切片（runEndsOf），按收束帧同形重进 onFrame
   * ——两账结算、回程、结束通知与帧路径逐字同一条。三类覆盖：
   *   · 已绑 run 的在飞条目 → 按 runId 命中；
   *   · 未绑 run 的派活条目（run-started / 收束两帧都丢，或起跑前拦截本就无 run-started）→ 按
   *     run-end 行的驱动信封 id 结构命中（同 cr-1618 收束兜底的键；steer 并入条目无独立 run，不参与）；
   *   · 无在飞配对条目的任务账派活 → 任务账结算：条目已超时 / 已裁剪的投任务收束信（§3.6）；
   *     条目 settled / sent 的回程帧路径办过，只静默结算票面（账停用期间收束的形态）。
   * 不猜：账本读不到 / 收束词词外 / completed 却无终稿行（压缩与机制收束、读尾截断）一律不动，
   * 仍走超时。迟到帧幂等：补结后的条目已非在飞，同 run 的收束帧查不到它 → 零重复出向。
   */
  private sweepReconcile(): void {
    const endsByConv = new Map<string, RunEndSlice[]>();
    const endsOf = (conversationId: string): RunEndSlice[] => {
      let ends = endsByConv.get(conversationId);
      if (ends === undefined) {
        ends = runEndsOf(this.dataRoot, conversationId);
        endsByConv.set(conversationId, ends);
      }
      return ends;
    };
    for (const rec of this.table.toJSON()) {
      // 快照可能已被本拍更早一条的重放收口（同 run 的合并批次）——以现况为准
      const live = this.table.get(rec.requestId);
      if (live === undefined || live.mergedInto !== undefined || (live.status !== 'pending' && live.status !== 'awaiting_answer')) continue;
      const ends = endsOf(live.conversationId);
      const runId = live.runId;
      const envelopeId = live.dispatchEnvelopeId;
      const end = runId !== undefined
        ? ends.find((e) => e.run === runId)
        : envelopeId === undefined ? undefined : ends.find((e) => envelopeIdsOf(e).includes(envelopeId));
      // completed 的收束切片必带终稿行（writer.settle）；定位不到 = 切片不完整——补结会让空正文
      // 走「无事可报 → sent」，结果静默消失，不如留给超时告知
      if (end === undefined || !RUN_FINISH_WORDS.has(end.finish) || (end.finish === 'completed' && end.text === undefined)) continue;
      this.ctx.logger.info('[inbound] 对账补结：条目 ' + live.requestId + ' ← run ' + end.run + '（' + end.finish + '）——收束帧丢失，按账本收束切片重放');
      this.onFrame({
        agentId: '',
        frame: {
          type: 'run/settled',
          // cr-1944：提交载荷 + 契约回声随重放——帧丢失 ≠ 提交丢失，否则已提交的收束被补结成「未调 submit」
          data: { args: [{ conversationId: live.conversationId, run: end.run, text: end.text ?? '', finish: end.finish, usage: end.usage, envelopeId: end.envelopeId, inboundRequestIds: end.inboundRequestIds,
            ...(end.submission !== undefined ? { submission: end.submission } : {}), ...(end.deliverable !== undefined ? { deliverable: end.deliverable } : {}) }] },
        },
      });
    }
    const tickets = this.tickets;
    if (tickets === undefined) return;
    for (const { dispatch } of tickets.inFlightDispatches()) {
      if (dispatch.runId === undefined) continue;
      const rec = this.table.get(dispatch.requestId);
      // 在飞条目归上一段（连回程）；已撤回的票随撤回收口
      if (rec !== undefined && rec.status !== 'settled' && rec.status !== 'sent' && rec.status !== 'expired') continue;
      const end = endsOf(dispatch.conversationId).find((e) => e.run === dispatch.runId);
      if (end === undefined || !RUN_FINISH_WORDS.has(end.finish)) continue;
      const settled = this.ticketRunSettled(dispatch.conversationId, dispatch.runId, end.finish, usageOf(end.usage));
      if (settled === null) continue;
      // 条目已超时 / 已裁剪：结果没人办过——投任务收束信（§3.6；回程锚同重试信，无锚不发）
      if (rec === undefined || rec.status === 'expired') void this.notifyTicketSettled(settled, end.text ?? '');
    }
  }

  /**
   * 超时扫描（行内定时器）：expired → **告知用户**（§4.2「告知用户，可「继续」重查」）。
   * 判定 pending 用 receptionTimeoutMs、分派用 pendingTimeoutMs（记录级 timeoutMs）；
   * 两档超时文案不同——判定超时意味着这条消息没被处理，分派超时是任务没跑完。
   * 对账补结恒在首位（cr-1622）：先补上账本里已落盘的收束，相位扫与 expire 看到的才是现况
   * ——否则一个早已完成的任务会被判停滞 / 被告知超时。
   */
  private sweepExpired(): void {
    this.sweepReconcile(); // 对账补结（cr-1622：收束帧丢失的条目按账本收束切片重放）
    // 终态条文留痕期裁剪（cr-1416：此前表只增不减——长期运行膨胀 + 隐私留存）
    this.sweepImages(); // 图片保留期清理（cr-1420）
    this.sweepDigesting(); // cr-1450 摘要在飞兜底（超时直发防零通知）
    this.sweepPhases(); // 看护·相位扫（cr-1613：读壳状态镜像判相位——丢帧已在本拍首位补结）
    const pruned = this.table.prune(PAIRING_RETENTION_MS);
    // cr-1796：被动序号表随拍裁剪——超被动窗的锚不再有被动回复，序号随之失效
    const prunedSeqs = this.table.pruneSeqs(PASSIVE_WINDOW_MS);
    if (pruned > 0) this.ctx.logger.info('[inbound] 配对表裁剪 ' + pruned + ' 条终态记录（留痕期 24h）');
    if (pruned > 0 || prunedSeqs > 0) this.persist();
    for (const rt of this.runtimes.values()) {
      const expired = this.table.expire(rt.cfg.pendingTimeoutMs);
      if (expired.length === 0) continue;
      this.persist();
      // 任务账结算（cr-1600）：派活条目超时（run 从未起 / 等答案过久）→ 在飞派活落 failed
      for (const e of expired) this.ticketSettleFailed([e.requestId, ...e.steerClosed], '超时');
      for (const e of expired) {
        if (rt.egress.kind === 'none') continue; // 无出口（cr-1898 webui / cr-1908）：无告知面——票面记超时即可
        const isReception = this.isReception(e.conversationId);
        this.ctx.logger.info('[inbound] 过期：' + e.requestId + '（' + (isReception ? '判定' : '分派') + '）');
        this.replyCounts.delete(e.requestId); // 同回收
        const text = isReception
          ? '这条消息没能及时处理（超时）。可以把你的需求再发一次，或说得更具体些。'
          : '这个任务处理超时了（超过 ' + Math.round(rt.cfg.pendingTimeoutMs / 60000) + ' 分钟未完成）。可以发「继续」让我重新检查，或重新描述需求。';
        // cr-1463：过期告知恒带原 msgRef（即便已超窗——原锚多半已失效）。
        // cr-1466：被拒不再只记日志——登记为未送达，等该用户下一条入站的
        // 新鲜被动锚补发（此前超时告知被拒 = 用户永远不知道任务超时了）。
        void this.sendRouted(rt, e.source.openid, [this.outboundText(text)], e.source.msgRef).catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          this.ctx.logger.warn('[inbound] 过期告知发送失败：' + reason);
          this.table.markUndelivered(e.requestId, text, reason);
          this.persist();
        });
      }
    }
  }

  // ---------------- 持久化 ----------------

  /** 图片转存档位（按 channel/openid/msgId 三层隔离——多用户不串，§11 #3） */
  private imageDirOf(channelId: string, openid: string, msgId: string): string {
    return path.join(this.dataRoot, 'exports', 'inbound', channelId, safeSegment(openid), safeSegment(msgId || 'no-msgid'));
  }

  /**
   * digest/通知在飞兜底（cr-1450 → cr-1491 两级）：投出后 10 分钟未收 send_reply
   * （判定者故障/忙/信未被消费）——
   * · 一级（escalation 0→1）：改投异常分析通知给判定者（它可能判断「用户已
   *   看过/需要补发/自己重发」，语义处理优先于机械直发）；
   * · 二级（escalation 1→终态）：再超 10 分钟仍无 send_reply → 终稿落 undelivered
   *   等该用户下一条入站消息的新鲜被动窗补发（cr-1466 flushUndelivered，
   *   机械直发退为最后防线——worker 结果不能因通知层挂掉而消失）。
   */
  private sweepDigesting(): void {
    const LIMIT = 10 * 60_000;
    // cr-1500：在飞集合 = table.digestingFor() 派生（层1）。escalation 仍在
    // 内存（层3 合法瞬态：升级幂等——重启丢失=最多多投一次异常分析通知，无害）。
    const escalated = new Set(this.escalatedDigest);
    for (const rec of this.table.digestingFor()) {
      const requestId = rec.requestId;
      const entry = { source: rec.source, text: rec.text ?? '' };
      if (Date.now() - (rec.notifiedAt ?? 0) < LIMIT) continue;
      if (!escalated.has(requestId)) {
        this.escalatedDigest.add(requestId);
        this.ctx.logger.warn('[inbound] 结束通知 10 分钟未回——升级异常分析通知：' + requestId);
        this.escalateDigest(requestId, entry).catch(() => { /* 已记日志 */ });
        continue;
      }
      this.escalatedDigest.delete(requestId);
      this.ctx.logger.warn('[inbound] 异常分析通知仍未回——终稿落 undelivered 等被动窗补发：' + requestId);
      this.table.settleNotified(requestId);
      this.table.markUndelivered(requestId, entry.text, '结束通知两级超时（cr-1491）');
      this.persist();
    }
  }

  /**
   * 通知 run 收尾兜底（cr-1494）：判定会话 run 收束（settleRun 未命中——pending
   * 已 completed）且该会话有在飞 digest 条目 → 终稿即判定者产出（通知指令的
   * 直答形态）——直接出向发送并收口。多条在飞（合并批次）逐条收口同文。
   * 终稿空文本不处理（留给两级超时兜底）。
   */
  private flushDigestByRunText(text: string, runKey?: string): void {
    // cr-1500：run 精确对账——只收口「通知在飞 ∧ 对账键匹配本 run」的条目。
    // 原实现按 conv 广播（跨条目复制三份的根因）；对账键 = 分派 runId（恒在）
    // 或通知 run。runKey 缺席（兼容旧调用点）时退化为单条目任意命中——宁漏不误。
    if (runKey !== undefined) {
      const hit = this.table.notifyHit(runKey);
      if (hit === undefined) return;
      this.table.settleNotified(hit.requestId);
      this.persist();
      this.ctx.logger.info('[inbound] 通知 run 直答收尾（cr-1500 run 对账）：' + hit.requestId);
      void this.sendOutbound(hit.requestId, hit.source, text);
      return;
    }
    const first = this.table.digestingFor().at(0);
    if (first === undefined) return;
    this.table.settleNotified(first.requestId);
    this.persist();
    this.ctx.logger.info('[inbound] 通知 run 直答收尾（cr-1494 兜底出向·无 run 键退路）：' + first.requestId);
    void this.sendOutbound(first.requestId, first.source, text);
  }

  /** 一级兜底：投异常分析通知（判定者语义处理——不机械直发） */
  private async escalateDigest(requestId: string, entry: { source: SourceTriple; text: string }): Promise<void> {
    const rec = this.table.get(requestId);
    const rt: ChannelRuntime | undefined = rec !== undefined ? this.runtimes.get(rec.source.channel) : undefined;
    if (rt === undefined || this.po === undefined) {
      this.table.settleNotified(requestId); // cr-1500
      this.table.markUndelivered(requestId, entry.text, '异常分析通知无处投（通道已停/邮局缺席）');
      this.persist();
      return;
    }
    try {
      const reception = this.receptionOf();
      // delivery（cr-1542 §1.2 → cr-1899 方案 a）：升级通知同源才并入在途判定 run（落点同 requestDigest）
      await this.po.dispatch(makeEventEnvelope({
        uuid: reception.conv,
        requestId: 'inbound-digest-' + issueRequestId(),
        to: reception.agentId,
        origin: 'inbound',
        delivery: this.judgeDeliveryOf(rt.cfg.id),
        text: [
          '【超时升级】requestId ' + requestId + ' 的结束通知（worker 会话 ' + (rec?.conversationId ?? '(未知)') + '）已投 10 分钟未见 send_reply。',
          '请分析原因并处理（可选：read_conversation 核对该会话收束态；判断用户是否已看到结果；必要时直接 send_reply 重发摘要或补发终稿）。',
          '若再 10 分钟仍无 send_reply，系统将把终稿原文转入补发队列（用户下一条消息时送达）。',
        ].join('\n'),
        payload: {
          meta: this.judgeMeta(requestId, {
            // cr-1501：升级 run 标记——收束分流用。升级通知的语义是「让判定者
            // 判断要不要处理」，其终稿是判断结论（可以是不回），不等于给用户的
            // 内容——不得走直答兜底出向。判定者要发必须显式 send_reply。
            escalation: true,
          }),
        },
      }));
    } catch (err: unknown) {
      this.table.settleNotified(requestId); // cr-1500
      this.table.markUndelivered(requestId, entry.text, '异常分析通知投递失败：' + (err instanceof Error ? err.message : String(err)));
      this.persist();
      this.ctx.logger.warn('[inbound] 异常分析通知投递失败，落 undelivered：' + requestId);
    }
  }

  /**
   * 入站图片保留期清理（cr-1420）：按 <channel>/<openid>/<msgId> 三层遍历，
   * 整目录 mtime 超期即删（一个 msgId 目录 = 一条消息的图片组，成组清不带残）。
   * 失败不抛（清理是后台卫生，不该影响收发）。
   */
  private sweepImages(): void {
    const root = path.join(this.dataRoot, 'exports', 'inbound');
    let channels: string[];
    try { channels = fs.readdirSync(root); } catch { return; }
    const now = Date.now();
    let removed = 0;
    for (const ch of channels) {
      const chDir = path.join(root, ch);
      let openids: string[];
      try { openids = fs.readdirSync(chDir); } catch { continue; }
      for (const oid of openids) {
        const oidDir = path.join(chDir, oid);
        let msgIds: string[];
        try { msgIds = fs.readdirSync(oidDir); } catch { continue; }
        for (const mid of msgIds) {
          const dir = path.join(oidDir, mid);
          try {
            const st = fs.statSync(dir);
            if (!st.isDirectory()) continue;
            if (now - st.mtimeMs <= IMAGE_RETENTION_MS) continue;
            fs.rmSync(dir, { recursive: true, force: true });
            removed += 1;
          } catch { /* 竞态/权限——跳过，下次再清 */ }
        }
        // 空 openid 目录顺手收掉
        try { if (fs.readdirSync(oidDir).length === 0) fs.rmdirSync(oidDir); } catch { /* 非空/竞态 */ }
      }
    }
    if (removed > 0) this.ctx.logger.info('[inbound] 清理入站图片目录 ' + removed + ' 个（保留期 24h）');
  }

  private pairingsFile(): string {
    return path.join(this.dataRoot, 'meta', 'inbound-pairings.json');
  }

  private receptionFile(): string {
    return path.join(this.dataRoot, 'meta', 'inbound-reception.json');
  }

  private loadTable(): PairingTable {
    try {
      const raw = JSON.parse(fs.readFileSync(this.pairingsFile(), 'utf8')) as unknown;
      return PairingTable.fromJSON(raw);
    } catch { return new PairingTable(); } // 缺席/坏文件 = 空表
  }

  /** 配对表落盘（writeJsonAtomic：瞬时占用有界重试，cr-1767）；仍失败 → error 告警、内存态照走（P8），下次写入补齐 */
  private persist(): void {
    try {
      writeJsonAtomic(this.pairingsFile(), this.table.toPersist()); // cr-1796：记录 + 被动序号表（fromJSON 兼容读旧数组形态）
    } catch (err: unknown) {
      this.ctx.logger.error('[inbound] 配对表落盘失败（内存态照走，盘面停在上一拍、下次写入补齐）：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /**
   * 判定会话 uuid 读盘（meta/inbound-reception.json，cr-1899 单值形 { reception }）。
   * 迁移：旧 map 形（每通道 / 每 channel:openid 一条）——恰一条 → 采用为全局 uuid（重定向表、
   * 两本账、归档、注册表全部继续有效，零迁移）；多条 → warn 列出全部 + 返回 ''（ensureReception
   * 铸新；旧会话不删，留作历史会话——注册表 origin 仍是 agent:inbound-*，前端照旧识别为前台会话）。
   * 坏文件 / 缺席 = ''。
   */
  private loadReceptionConv(): string {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.receptionFile(), 'utf8'));
    } catch { return ''; }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const raw = parsed as Record<string, unknown>;
    if (typeof raw.reception === 'string' && raw.reception !== '') return raw.reception;
    const legacy = Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '');
    if (legacy.length === 1) return legacy[0]![1];
    if (legacy.length > 1) {
      this.ctx.logger.warn('[inbound] inbound-reception.json 为旧 map 形且含 ' + legacy.length + ' 条判定会话（'
        + legacy.map(([k, v]) => k + '=' + v).join('，') + '）——cr-1899 判定会话全局一条：铸新会话，旧会话保留为历史会话；升级前请按 reception-global-session-plan §2.8 修剪到一条');
    }
    return '';
  }

  /**
   * §8 settings 分层开关（cr-1425）：
   *   · 全局层 `settings.inbound.enabled`——总开关，false 即全部通道不启动（热生效）；
   *   · Agent 层 `settings.inbound.enabled`（经 settingLayers.unit——settingsOf 口径）——该 Agent 是否
   *     接受通道消息（判定/分派目标两处收信都要过这道）。
   * 缺省（未配置）= 开（行 config 是主配置面，settings 是叠加开关）。
   */
  private globalInboundEnabled(): boolean {
    return settingLayers(this.ctx).globalPath('inbound.enabled') !== false;
  }

  /** Agent 层是否接受通道消息（settings.inbound.enabled === false 即拒；非对象 / 缺席 = 开） */
  private agentAcceptsInbound(agentId: string): boolean {
    return settingLayers(this.ctx, { agentId }).unit('inbound')?.enabled !== false;
  }

  /**
   * 宿主能力面是否含某工具（cr-1419 可摘除性：行缺席 → 提示词不教判定者调不存在的工具——
   * dispatch_task 缺席降级直答；resolve_alert 缺席不提登记，cr-2015）。
   */
  private faceHasTool(name: string): boolean {
    // cr-2032：判据 = 注册面 ∩ 判定者实际面（reception.tools 固化进判定会话 meta.tools，与判定者
    // 行集无关）——只查注册面时「教了但面里没有」账本实证过：session_digest 8 轮、归档轮 dispatch_task/reply 5 次
    if (this.reception !== undefined && !this.reception.tools.includes(name)) return false;
    const registry = this.ctx.get('hostFaceRegistry', false) as { contract?(): { tools: Array<{ name: string }> } } | undefined;
    try {
      return registry?.contract?.().tools.some((t) => t.name === name) === true;
    } catch { return false; }
  }

  /**
   * 会话是否为判定会话（cr-1899 全局一条：conv === 生效判定会话 uuid）。消费面：自激闸
   * continueGates、pending 表排除自身、终稿分流 isJudge、超时文案、webui 入站链判据、
   * 归档接待档登记面（cr-1556——语义不变：接待档归本登记层）。
   */
  isReception(conversationId: string): boolean {
    return this.receptionConv !== '' && conversationId === this.receptionConv;
  }

  /**
   * 判定职位就绪（cr-1899，reload 首位——先于通道；与通道启停解耦）：读全局块 → 低权校验 →
   * 铸 / 采用 uuid → 重定向表 → session.register（刷新注册表判定者）→ 重定向一致性校验。
   * 不通过：首启（无旧职位）error + 通道全拒启（fail-closed）；热更 warn + 保留旧职位（通道照常
   * ——沿用判定者切换语义）。零通道在场同样执行——判定会话属于职位，运营者可从 WebUI 进去说话。
   * 铸新落盘 { reception }（cr-1437 前台会话契约：铸造同时写重定向表 meta/session-redirects.json，
   * 只增不改——真身恒在 reception/sessions/<uuid>/，判定者随意换，新判定者的壳查表命中同一目录）。
   */
  private ensureReception(block: ReceptionConfig | undefined): void {
    if (block === undefined) {
      this.rejectReception('全局块 inbound.reception 缺席或 agentId 非法');
      return;
    }
    // 判据②只认显式配置的 tools（缺省清单本身干净，拿它豁免等于判据①永不生效）
    const check = checkReceptionLowPrivilege(this.dataRoot, block.agentId, this.catalogFile, block.tools);
    if (!check.ok) {
      this.rejectReception(String(check.error));
      return;
    }
    const tools = block.tools ?? DEFAULT_RECEPTION_TOOLS;
    const prev = this.reception;
    if (prev !== undefined && prev.agentId === block.agentId && prev.tools.join('|') === tools.join('|')
      && prev.workspace === block.workspace && prev.timezone === block.timezone) return;

    if (this.receptionConv === '') {
      this.receptionConv = issueConversationId();
      try {
        fs.mkdirSync(path.dirname(this.receptionFile()), { recursive: true });
        fs.writeFileSync(this.receptionFile(), JSON.stringify({ reception: this.receptionConv }, null, 2), 'utf8');
      } catch { /* 落盘失败不阻断（内存态可用） */ }
    }
    // 存量 uuid 幂等补 delegation 条目（cr-1438 升级路径：registerSessionRedirect 判 both 完整即返回）
    this.registerSessionRedirect(this.receptionConv);
    this.reception = {
      conv: this.receptionConv,
      agentId: block.agentId,
      tools,
      ...(block.workspace !== undefined ? { workspace: block.workspace } : {}),
      ...(block.timezone !== undefined ? { timezone: block.timezone } : {}),
    };
    this.registerReceptionSession();
    this.verifyRedirectIntegrity();
  }

  /** 判定职位不可用：首启 error（下方通道全拒启）/ 热更 warn（保留旧职位，通道照常） */
  private rejectReception(reason: string): void {
    if (this.reception === undefined) this.ctx.logger.error('[inbound] 判定职位不可用——全部通道拒启：' + reason);
    else this.ctx.logger.warn('[inbound] 判定职位热更新被拒（保留判定者 ' + this.reception.agentId + '）：' + reason);
  }

  /**
   * 重定向表写面（cr-1437/1438 双端账本显式注册）：前台两端位置。
   *  · session 端（前台处理账）→ reception/sessions/<uuid>
   *  · delegation 端（通道通信账）→ reception/delegations/<uuid>
   *  只增不改——已在场（换判定者场景）零动作；失败不阻断投递（表缺席时
   *  壳回退布局根——reception 历史对壳不可见，故失败记 warn 提示运营者）。
   */
  private registerSessionRedirect(uuid: string): void {
    const file = this.sessionRedirectsFile();
    try {
      // 盘面形态校验：非对象（null/数组/标量——手改损坏）视同缺席重写，不让坏形态
      // 经 {...raw} 扩散进表（数组会展开成索引键）
      let parsed: unknown = undefined;
      try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 缺席/损坏 = 重写 */ }
      const raw: Record<string, unknown> = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>) : {};
      const cur = raw[uuid] as { session?: unknown; delegation?: unknown } | undefined;
      if (cur !== undefined && typeof cur.session === 'string' && typeof cur.delegation === 'string') return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({
        ...raw,
        [uuid]: { session: 'reception/sessions/' + uuid, delegation: 'reception/delegations/' + uuid },
      }, null, 2), 'utf8');
    } catch (err: unknown) {
      this.ctx.logger.warn('[inbound] 重定向表写失败（' + uuid + '）：' + (err instanceof Error ? err.message : String(err))
        + '——判定会话将落判定者布局根（换判定者历史不随行）');
    }
  }

  /** 重定向表文件（跨进程单源：宿主通道行写 / 各壳读） */
  private sessionRedirectsFile(): string {
    return path.join(this.dataRoot, 'meta', 'session-redirects.json');
  }

  // ---------------- cr-1438 通道端通信账（delegation 卷） ----------------

  /** 通道端通信账 writer（全局判定会话一卷：reception/delegations/<uuid>；惰性铸造——首条入账才开卷） */
  private channelLedger: ExternalLedgerWriter | undefined;

  private channelLedgerOf(): ExternalLedgerWriter {
    if (this.channelLedger === undefined) {
      this.channelLedger = new ExternalLedgerWriter(
        path.join(this.dataRoot, 'reception', 'delegations', this.receptionConv),
        { participants: ['channel', 'reception'], kind: 'agent' },
      );
    }
    return this.channelLedger;
  }

  /**
   * 入向消息入账（通信事实——用户消息进全局判定会话的 delegation 卷）。
   * cr-1447 结构化形态：方向/来源走 delivered 标记（cr-1332 IM 投递词——
   * IM 视图按它过滤）+ payload 通道数据（platform/openid/昵称/平台消息 id），
   * content = 纯通信原文。此前把方向拼进 content 前缀（「[入] 昵称: …」）
   * 是非结构化写法（无桥接契约依据——bridge.mjs 根本无账本），读面无法
   * 区分通信行与普通发言、平台侧字段全部丢失。
   */
  private async recordChannelInbound(rt: ChannelRuntime, msg: InboundMessage): Promise<void> {
    const receptionConv = this.receptionConv;
    if (receptionConv === '') return; // 判定会话未铸——跳过记账（fail-soft）
    try {
      await this.channelLedgerOf().deliver({
        role: 'context',
        type: 'context',
        content: msg.text,
        agent_id: 'channel:' + rt.cfg.id,
        requestId: rt.cfg.id + '-in-' + (msg.msgId !== '' ? msg.msgId : issueRequestId()),
        uuid: receptionConv,
        origin: 'inbound',
        source: 'im-inbound',
        delivered: true,
        payload: {
          channel: rt.cfg.id,
          platform: rt.cfg.adapter,
          openid: msg.from.id,
          ...(msg.from.name !== undefined ? { name: msg.from.name } : {}),
          ...(msg.msgId !== '' ? { platformMessageId: msg.msgId } : {}),
          direction: 'in',
        },
      });
    } catch { /* fail-soft：记账失败不阻断收发 */ }
  }

  /**
   * cr-1446 DSML 裸文本守卫：模型吐出的工具调用标记（<｜｜DSML｜｜ invoke …>）
   * 不是给用户的内容——它是「工具面丢失/解析失败」的症状（模型想调工具但
   * 无 tool_calls 通道，标记以纯文本形态漏出）。发给用户只会看到一串看不懂
   * 的标签（实测：发件箱滞留信封被错误转投 → 判定终稿捕获把 DSML 文本当
   * 终稿回发）。识别：剥空白后以 DSML 开标记开头即判。
   */
  private isToolMarkupText(text: string): boolean {
    const t = text.trim();
    return t.startsWith('<｜｜DSML｜｜');
  }

  /**
   * 出向回执入账（通信事实——终稿/reply/notify 经通道发给用户的消息）。
   * cr-1447 结构化形态（同入向）：content = 纯通信原文，方向走 delivered +
   * payload.direction。openid 是回发目标（与入向 openid 对应）。卷 = 全局判定会话（cr-1899）。
   */
  private async recordChannelOutbound(rt: ChannelRuntime, openid: string, text: string, requestId: string, fragment?: { part: number; parts: number; fullLength: number }): Promise<void> {
    const receptionConv = this.receptionConv;
    if (receptionConv === '') return; // 判定会话未铸——跳过记账（fail-soft）
    try {
      await this.channelLedgerOf().deliver({
        role: 'agent',
        type: 'message',
        // cr-1443：全文（此前只记首行，账本失真）
        content: text,
        agent_id: 'reception',
        requestId: requestId + '-out-' + issueRequestId(),
        uuid: receptionConv,
        origin: 'inbound',
        source: 'im-outbound',
        delivered: true,
        payload: {
          channel: rt.cfg.id,
          platform: rt.cfg.adapter,
          to: openid,
          direction: 'out',
          // cr-1908：出口路由——none 只落卷未发送；redirect 时 via = 实际发出通道
          egress: rt.egress.kind,
          ...(rt.egress.kind === 'redirect' ? { via: rt.egress.channel } : {}),
          trigger: requestId,
          // cr-1449 分片联查键：part/parts 唯一化分片行（requestId 相同），fullLength = 整段字长
          ...(fragment !== undefined ? { part: fragment.part, parts: fragment.parts, fullLength: fragment.fullLength } : {}),
        },
      });
    } catch { /* fail-soft */ }
  }

  /**
   * 工作区可选面（cr-1448）：单源 = meta/workspaces.json（与 WebUI 发起会话
   * 同一份清单），可选 workspaceMenu 白名单收窄（运营者限制 IM 侧可选范围）。
   * 返回 [{ id, name }]——判定者按 name 选、按 id 传参。清单读不到 = 空（不带
   * 挂靠照常分派）。
   */
  workspacesOf(inboundRequestId: string): Array<{ id: string; name: string }> {
    const rec = this.table.get(inboundRequestId);
    if (rec === undefined) return [];
    const allow = this.runtimes.get(rec.source.channel)?.cfg.workspaceMenu;
    return readWorkspaces(this.dataRoot)
      .filter((w) => allow === undefined || allow.includes(w.id))
      .map((w) => ({ id: w.id, name: w.name }));
  }

  /** 模板解析期诊断 → 可读错误（dispatch_task 与只读面共用；有诊断即 fail-loud） */
  private templateProblem(templateId: string, tpl: RouteTemplate): string | undefined {
    const parts: string[] = [];
    if (tpl.unknown !== undefined && tpl.unknown.length > 0) {
      parts.push('未知字段 ' + tpl.unknown.join('/') + '（拼写错误或未支持）');
    }
    if (tpl.unsupported !== undefined && tpl.unsupported.length > 0) {
      parts.push('未实现字段 ' + tpl.unsupported.join('/') + '（当前不会生效）');
    }
    if (tpl.invalid !== undefined && tpl.invalid.length > 0) {
      parts.push('字段非法 ' + tpl.invalid.join('/') + '（类型/词形不符）');
    }
    return parts.length > 0
      ? '模板 ' + templateId + ' 配置不可用：' + parts.join('；') + '——fail-closed，请修正配置'
      : undefined;
  }

  /** 模板 approval 合法性 + 通道上限比较（非法值不再被 indexOf(-1) 静默放行） */
  private approvalProblem(templateId: string, approval: string, maxTier: string): string | undefined {
    const tplIdx = (APPROVAL_TIERS as readonly string[]).indexOf(approval);
    if (tplIdx < 0) {
      return '模板 ' + templateId + ' 的 approval=' + approval + ' 非法（合法档位：'
        + APPROVAL_TIERS.join('/') + '）——fail-closed';
    }
    const capIdx = (APPROVAL_TIERS as readonly string[]).indexOf(maxTier);
    if (capIdx < 0) {
      return '通道 route.maxApprovalTier=' + maxTier + ' 非法（合法档位：'
        + APPROVAL_TIERS.join('/') + '）——fail-closed';
    }
    if (tplIdx > capIdx) {
      return '模板 ' + templateId + ' 的 approval=' + approval + ' 超出通道上限 ' + maxTier + '（fail-closed）';
    }
    return undefined;
  }

  /**
   * 模板 model 校验（cr-1902 模板级模型选择：model 随派活信封 meta 落新会话快照）：
   * 与 agent / workspace 同纪律——派发前对模型池（config.json llmProviders）校验，
   * 不让拼错的连接名 / 模型名等到任务会话首步才以难懂的路由 / API 错误失败。
   *   · `name@model`：连接须在池；连接清单非空时模型须被清单收录（或即该连接
   *     的 defaultModel）；
   *   · 裸模型名：按名路由要求被某连接清单收录；全部清单为空（未做模型发现）
   *     无从判定，放行交运行期路由。
   */
  private modelProblem(templateId: string, model: string): string | undefined {
    const ref = splitModelRef(model);
    const cfgSvc = this.ctx.get('config') as { get<T>(key: string, fallback?: T): T | undefined } | undefined;
    const pool = recordOf(cfgSvc?.get<unknown>('llmProviders')) ?? {};
    const entries: Array<[string, LlmPoolEntry]> = [];
    for (const [name, v] of Object.entries(pool)) {
      if (!name.startsWith('$') && recordOf(v) !== undefined) entries.push([name, v as LlmPoolEntry]);
    }
    const serves = (entry: LlmPoolEntry, id: string): boolean =>
      entry.defaultModel === id || normalizePoolModels(entry.models).some((m) => m.model === id);
    if (ref.provider !== undefined) {
      const entry = entries.find(([n]) => n === ref.provider)?.[1];
      if (entry === undefined) {
        return '模板 ' + templateId + ' 的 model=' + model + ' 引用的连接不在模型池：' + ref.provider
          + '（可用连接：' + (entries.map(([n]) => n).join(' / ') || '无') + '）——fail-closed';
      }
      const list = normalizePoolModels(entry.models);
      if (list.length > 0 && !serves(entry, ref.model)) {
        return '模板 ' + templateId + ' 的 model=' + model + '：模型 ' + ref.model + ' 不在连接 ' + ref.provider
          + ' 的清单内（可用：' + list.map((m) => m.model).join(' / ')
          + '；清单来自模型发现，新模型请先在模型池刷新发现）——fail-closed';
      }
      return undefined;
    }
    // 裸模型名：任一连接清单收录即放行；全部清单为空 = 无从判定
    if (!entries.some(([, e]) => normalizePoolModels(e.models).length > 0)) return undefined;
    if (!entries.some(([, e]) => serves(e, ref.model))) {
      return '模板 ' + templateId + ' 的 model=' + model + '：裸模型名不在任何连接的模型清单内'
        + '（可改写为 连接@模型，或先在模型池刷新发现）——fail-closed';
    }
    return undefined;
  }

  /** 模板问题合一（解析期诊断 → approval 档位 → model 池校验）：派发闸③与只读面同一判据 */
  private templateIssueOf(templateId: string, tpl: RouteTemplate, maxTier: string): string | undefined {
    return this.templateProblem(templateId, tpl)
      ?? (tpl.approval !== undefined ? this.approvalProblem(templateId, tpl.approval, maxTier) : undefined)
      ?? (tpl.model !== undefined ? this.modelProblem(templateId, tpl.model) : undefined);
  }

  /**
   * 按 inboundRequestId 解析路由模板（face 路由 / dispatchNew / 只读面共用）。
   * 不存在、字段诊断、approval 非法或超档、model 不在模型池 / 清单 → `{ok:false}`——调用方必须原样
   * 拒绝派发，不得降级（本任务根因：模板字段静默失效比报错危险）。
   */
  routeTemplateOf(inboundRequestId: string, templateId?: string):
    { ok: true; id?: string; template?: RouteTemplate } | { ok: false; error: string } {
    if (templateId === undefined || templateId === '') return { ok: true };
    const rec = this.table.get(inboundRequestId);
    if (rec === undefined) return { ok: false, error: '入站条目不存在：' + inboundRequestId };
    const rt = this.runtimes.get(rec.source.channel);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + rec.source.channel };
    // Record 索引签名在类型上恒有值；运行时可能缺键——显式收窄以允许 fail-loud
    const tpl = rt.cfg.route.templates[templateId] as RouteTemplate | undefined;
    if (tpl === undefined) {
      const ids = Object.keys(rt.cfg.route.templates);
      return {
        ok: false,
        error: '路由模板不存在：' + templateId
          + (ids.length > 0 ? '（本通道可用：' + ids.join(' / ') + '）' : '（本通道未配置模板）'),
      };
    }
    const problem = this.templateIssueOf(templateId, tpl, rt.cfg.route.maxApprovalTier);
    if (problem !== undefined) return { ok: false, error: problem };
    return { ok: true, id: templateId, template: tpl };
  }

  /**
   * 路由模板只读面（list_conversations 返回；cr-1499）：判定者不再猜模板名/字段。
   * 只投影生效字段 + 诊断（invalid/unsupported/unknown/problem）——诊断在场
   * 的模板 dispatch_task 必拒，读面先暴露。
   */
  templatesOf(inboundRequestId: string): Array<Record<string, unknown>> {
    const rec = this.table.get(inboundRequestId);
    if (rec === undefined) return [];
    const rt = this.runtimes.get(rec.source.channel);
    if (rt === undefined) return [];
    return Object.entries(rt.cfg.route.templates).map(([id, tpl]) => {
      const problem = this.templateIssueOf(id, tpl, rt.cfg.route.maxApprovalTier);
      return {
        id,
        ...(tpl.approval !== undefined ? { approval: tpl.approval } : {}),
        ...(tpl.model !== undefined ? { model: tpl.model } : {}),
        ...(tpl.workspace !== undefined ? { workspace: tpl.workspace } : {}),
        ...(tpl.agent !== undefined ? { agent: tpl.agent } : {}),
        ...(tpl.digest !== undefined ? { digest: tpl.digest } : {}),
        ...(tpl.outputLimit !== undefined ? { outputLimit: tpl.outputLimit } : {}),
        ...(tpl.invalid !== undefined ? { invalid: tpl.invalid } : {}),
        ...(tpl.unsupported !== undefined ? { unsupported: tpl.unsupported } : {}),
        ...(tpl.unknown !== undefined ? { unknown: tpl.unknown } : {}),
        ...(problem !== undefined ? { problem } : {}),
      };
    });
  }

  /**
   * Agent 是否存在：注册中心优先，回落数据根 `agents/<id>` 目录（预设身份经
   * boot reconcile 物化成目录；测试/半装配形态无 agents 服务时也可靠）。
   * 两处任一命中即存在——避免预设未注册进 roster 时被误判为不存在。
   */
  private agentExists(agentId: string): boolean {
    if (!/^[A-Za-z0-9_.~:@-]+$/.test(agentId)) return false;
    const agents = this.ctx.get('agents', false) as { has?(id: string): boolean } | undefined;
    if (typeof agents?.has === 'function' && agents.has(agentId)) return true;
    try { return fs.statSync(path.join(this.dataRoot, 'agents', agentId)).isDirectory(); } catch { return false; }
  }

  /**
   * 判定会话登记（cr-1451 挂靠工作区 → cr-1890 恒登记 → cr-1899 随职位重登记）：session.register
   * 把判定会话写进 singles 注册表（meta/sessions/<uuid>.json）——WebUI 前台树经 singlesBoard.selectSingle
   * → singles/get 打开判定会话，不在册 = 打不开；配了 workspace 则同链挂靠（手册 skill 跟工作区走：
   * conversationWorkspaceRoot → discoverWorkspaceSkills，沙箱允许根同受约束）。origin = agent:inbound-global
   * 是前端识别「判定会话」的登记面契约（前缀匹配，零改动）。rebind：存量采用 / 判定者热切换时刷新
   * 注册表 agentId（前台树 / 取消协作按它反查——singles 行首见固化之外的更新面）。
   * 进程内按 uuid × 判定者 × 工作区去重。fail-soft：登记失败不阻断判定。
   */
  private registerReceptionSession(): void {
    const r = this.reception;
    if (this.desk === undefined || r === undefined) return;
    const key = r.conv + '|' + r.agentId + '|' + (r.workspace ?? '');
    if (this.receptionRegistered.has(key)) return; // 进程内一次（幂等防抖；判定者 / 工作区变更才重发）
    this.desk.handle({
      svc: 'session.register',
      reqId: 'inbound-reception-reg-' + issueRequestId(),
      payload: {
        id: r.conv, agentId: r.agentId,
        origin: RECEPTION_SESSION_ORIGIN,
        participants: [r.agentId],
        rebind: true,
        ...(r.workspace !== undefined ? { workspaceId: r.workspace } : {}),
      },
    }, undefined).catch(() => { /* 登记失败不阻断判定 */ });
    this.receptionRegistered.add(key);
  }

  /**
   * 重定向一致性校验（cr-1437 → cr-1899 全局一次，ensureReception 末位）：判定会话的表条目 ↔
   * reception 真身目录。缺目录 / 缺条目 = 表指向不存在（手改/半删）→ warn；reception/sessions/ 下
   * 有目录但表无条目 = 孤儿会话（换判定者后表被误删——历史将不被寻址）→ warn。只告警不阻断。
   */
  private verifyRedirectIntegrity(): void {
    const uuid = this.receptionConv;
    let table: Record<string, unknown> = {};
    try { table = JSON.parse(fs.readFileSync(this.sessionRedirectsFile(), 'utf8')) as Record<string, unknown>; } catch { /* 缺席：下面孤儿检测兜底 */ }
    const entry = table[uuid] as { session?: string } | undefined;
    if (entry === undefined || typeof entry.session !== 'string' || entry.session === '') {
      this.ctx.logger.warn('[inbound] 判定会话 ' + uuid + ' 无重定向表条目——壳将回退判定者布局根（换判定者历史不随行）；建议恢复 meta/session-redirects.json 条目');
    } else if (!fs.existsSync(path.join(this.dataRoot, entry.session))) {
      this.ctx.logger.warn('[inbound] 重定向表指向不存在的目录：' + entry.session + '（' + uuid + '）——检查表是否被手改');
    }
    // 孤儿检测（粗粒度）：reception/sessions/ 下目录不在表 = 表被删过
    try {
      const root = path.join(this.dataRoot, 'reception', 'sessions');
      for (const uuid of fs.readdirSync(root)) {
        if (table[uuid] === undefined) {
          this.ctx.logger.warn('[inbound] reception/sessions/' + uuid + ' 不在重定向表（孤儿会话）——不会被任何壳寻址；建议补表条目 ' + JSON.stringify({ [uuid]: { session: 'reception/sessions/' + uuid } }));
        }
      }
    } catch { /* reception/ 缺席 = 尚无判定会话 */ }
  }

  // ---------------- 任务账（cr-1599 B1 装配 / cr-1600 B2 派活登记与取消协作） ----------------

  /**
   * 派活登记（计划档 §3.0：过三闸、铸会话之后、配对登记之前）。ticketId 随信封 meta 与
   * 配对条目下发；账停用 / 记账失败 = 无票照投（P8：账是增强不是依赖，后者告警）。语义拒绝
   * （续投已撤回 / 越 scope 的票）→ ok:false：判定者给错了票，不是账坏了——调用方拒派且零副作用。
   */
  private registerTicket(origin: TicketOrigin, input: {
    requestId: string; conversationId: string; delivery: string; ticketId?: string; decision?: string;
  }): { ok: true; ticketId?: string } | { ok: false; error: string } {
    const tickets = this.tickets;
    if (tickets === undefined) return { ok: true };
    try {
      const ticket = tickets.register({
        ...(input.ticketId !== undefined ? { ticketId: input.ticketId } : {}),
        scope: { channel: origin.source.channel, openid: origin.source.openid },
        requestId: input.requestId,
        conversationId: input.conversationId,
        delivery: input.delivery,
        ...(input.decision !== undefined ? { decision: input.decision } : {}),
        origin: origin.requestId,
        ...(origin.thread !== undefined ? { thread: origin.thread } : {}), // 票诞生即继承来源消息的线程键
      });
      this.persistTickets();
      this.ctx.logger.info('[inbound] 任务账登记：票 ' + ticket.ticketId + ' ← 派活 ' + input.requestId
        + '（' + ticket.status + ' · 第 ' + ticket.round + ' 轮' + (input.ticketId !== undefined ? ' · 续投' : '') + '）');
      return { ok: true, ticketId: ticket.ticketId };
    } catch (err: unknown) {
      if (err instanceof TicketRejectedError) {
        return { ok: false, error: err.message + '——要重新开始该任务请不带 ticket（铸新票）' };
      }
      this.ctx.logger.warn('[inbound] 任务账登记失败，派活照投无票（' + input.requestId + '）：'
        + (err instanceof Error ? err.message : String(err)));
      return { ok: true };
    }
  }

  /**
   * 判定摘要（票面 decision）：判定者给的 summary 优先；铸新票缺省取投递正文首行（账要的是
   * 「这件事是什么」——判定者漏给不该让整条链路无票）；续投缺省沿用票面（不覆写）。
   */
  private decisionOf(summary: string | undefined, text: string, ticketId: string | undefined): string | undefined {
    if (summary !== undefined && summary.trim() !== '') return summary.trim();
    if (ticketId !== undefined) return undefined;
    const first = text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
    return first.slice(0, TICKET_DECISION_FALLBACK_CHARS);
  }

  /**
   * 判定信的锚说明（cr-1898）：票的来源通道是 WebUI 前台 → 运营者任务（dispatch_task 可用、send_reply 不可用）；
   * 否则是 IM 判定 run 的既有措辞。
   */
  private anchorWordOf(ticket: Ticket): string {
    return this.ticketFromWebui(ticket)
      ? '（本 run 已锚定该票派活来源——运营者下达的任务，dispatch_task 可用、send_reply 不可用）'
      : '（本 run 已锚定入站来源，dispatch_task / send_reply 可用）';
  }

  /** 判定信的告知面（cr-1898）：WebUI 前台的票 → 写终稿给运营者；IM 票 → send_reply 回用户 */
  private informWordOf(ticket: Ticket): string {
    return this.ticketFromWebui(ticket)
      ? '需告知运营者 → 把结论写在终稿里（send_reply 不可用）'
      : '需告知用户 → send_reply';
  }

  /** 重试信的动作行（cr-1898）：IM 票保留「send_reply 告知用户」一条；WebUI 票只剩「写终稿」 */
  private judgeActionLines(ticket: Ticket, head: string): string[] {
    const lines = [head + this.anchorWordOf(ticket) + '：'];
    if (!this.ticketFromWebui(ticket)) lines.push('- 不可续投 / 需用户补充信息 → send_reply 告知用户原因与下一步');
    else lines.push('- 不可续投 / 需运营者补充信息 → 把原因与下一步写在终稿里（send_reply 不可用）');
    return lines;
  }

  /** 票是否来自 WebUI 运营者前台（cr-1898）：scope 通道 = webui 适配器通道（票 origin / 派活条目裁剪后仍可辨） */
  private ticketFromWebui(ticket: Ticket): boolean {
    return this.runtimes.get(ticket.scope.channel)?.cfg.adapter === WEBUI_CHANNEL;
  }

  /**
   * 判定输入的任务账投影（计划档 §3.4）：全量（cr-1899 判定会话全局一条——所有入口的票一张表，
   * 票行带通道标签；scope 过滤随 userIsolation 退役）/ decision 不截断 / 每派活一行（会话键末 8 位 ·
   * 状态 · 轮次）/ 等人置顶 + 新→旧（forScope）/ chainPending 标注「不可续投」/ 按任务数截断 + 省略计数。
   * 账停用或无票 = 空数组（无此段）。
   */
  private ticketSection(): string[] {
    const tickets = this.tickets;
    if (tickets === undefined) return [];
    const proj = tickets.forScope(undefined, undefined, TICKET_INPUT_LIMIT);
    if (proj.tickets.length === 0) return [];
    const lines = ['[任务账] ' + (proj.tickets.length + proj.omitted) + ' 件（等人置顶，其余新→旧；'
      + '同一件事的后续 / 补充 / 重试 → dispatch_task 带 ticket=<票 id>，不铸新；状态 observed=只登记 working=在飞 recoverable=本轮有失败 done=本轮全成 cancelled=已撤回）'];
    for (const t of proj.tickets) {
      const marks: string[] = [t.status, '通道 ' + t.channel];
      if (t.waiting) marks.push('等人中');
      if (t.thread !== undefined) marks.push('线程 ' + t.thread);
      if (t.interventions > 0) marks.push('看护已介入 ' + t.interventions + ' 次');
      if (t.chainPending) marks.push('不可续投：同票有在飞派活，续投将排在其后');
      lines.push('- 票 ' + t.ticketId + ' · ' + marks.join(' · ') + ' · 第 ' + t.round + ' 轮 · ' + t.decision.replace(/\s*\n\s*/g, ' '));
      if (t.dispatches.length > 0) {
        lines.push('  派活：' + t.dispatches.map((d) => '会话 …' + d.conversation + ' · ' + d.state + ' · 第 ' + d.round + ' 轮').join('；'));
      }
    }
    if (proj.omitted > 0) lines.push('…另有 ' + proj.omitted + ' 件未列（上限 ' + TICKET_INPUT_LIMIT + '，如需全量请查 inbound/tickets）');
    return lines;
  }

  /**
   * 任务账启停（开关 ticketLedger.enabled 是通道级键，账是行级单表）：任一运行通道要账
   * 即载入，全部关闭即卸载——卸载 = 内存态丢弃、不再落盘（盘上文件原样保留，重开时
   * 载回）。关闭期间不加载、不写文件、分流点空操作、RPC 返回 disabled（§3.7）；随
   * reload 热生效。
   */
  private syncTicketLedger(): void {
    const wanted = [...this.runtimes.values()].some((rt) => rt.cfg.ticketLedger?.enabled !== false);
    if (wanted === (this.tickets !== undefined)) return;
    if (!wanted) {
      this.tickets = undefined;
      return;
    }
    this.tickets = this.loadTickets();
    // 启动恢复（§3.7）不在载入时单边结算：帧是通知不是账本——宿主重启窗口内收束的 run 帧已丢，
    // 由 60s 扫首位的对账补结（sweepReconcile，cr-1622）连同配对表回程一起办；单边先结算会撤掉
    // run 索引，重放时补不回任务账行。
  }

  /** 任务账盘面（与配对表同目录——同根不同卷，§4.3；两账互不读字段） */
  private ticketsFile(): string {
    return path.join(this.dataRoot, 'meta', 'inbound-tickets.json');
  }

  /**
   * 载入（与配对表 loadTable 同形态）：缺席 = 空表；坏文件 = 空表 + 告警，不阻断通道行
   * 启动（§3.7）——账是增强不是依赖，盘面损坏不该让 IM 链路陪葬。
   */
  private loadTickets(): TicketTable {
    let text: string;
    try {
      text = fs.readFileSync(this.ticketsFile(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.ctx.logger.warn('[inbound] 任务账读取失败，按空表启动：' + (err instanceof Error ? err.message : String(err)));
      }
      return new TicketTable();
    }
    try {
      return TicketTable.fromJSON(JSON.parse(text));
    } catch (err) {
      this.ctx.logger.warn('[inbound] 任务账文件损坏，按空表启动（' + this.ticketsFile() + '）：' + (err instanceof Error ? err.message : String(err)));
      return new TicketTable();
    }
  }

  /**
   * 任务账落盘（writeJsonAtomic——与配对表同一写面，瞬时占用有界重试，cr-1767）：账停用 =
   * 不写文件；仍失败 → error 告警、内存态照走（P8：账是增强不是依赖，写失败不阻断派活）。
   * 盘面停在上一拍：非终态票由下次写入补齐；终态票（done / recoverable / cancelled）此后
   * 无写入则停旧至重启——重启后 sweepReconcile 按 runId 补结算行（cr-1622），丢的是绑定 /
   * 登记写入则不补（票面留在飞，到期走超时告知）。
   */
  private persistTickets(): void {
    if (this.tickets === undefined) return;
    try {
      writeJsonAtomic(this.ticketsFile(), this.tickets.toJSON());
    } catch (err) {
      this.ctx.logger.error('[inbound] 任务账落盘失败（内存态照走，盘面停在上一拍）：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /** 分流点·run-started 帧：runMeta.ticketId 在场 → 填派活 runId、建索引（未知票 / 无匹配不绑） */
  private ticketRunStarted(conversationId: string, runId: string, meta: Record<string, unknown> | undefined): void {
    const tickets = this.tickets;
    const ticketId = meta?.ticketId;
    if (tickets === undefined || typeof ticketId !== 'string' || ticketId === '') return;
    const requestId = meta?.inboundRequestId;
    const bound = tickets.onRunStarted({
      conversationId,
      runId,
      ticketId,
      ...(typeof requestId === 'string' ? { requestId } : {}),
    });
    if (!bound) return;
    this.persistTickets();
    this.ctx.logger.info('[inbound] 任务账 run 绑定：票 ' + ticketId + ' → ' + runId);
  }

  /**
   * 分流点·run/settled 帧：(conversationId, runId) 索引命中 → 记 outcome、finish 落条目；
   * 未命中 = 不是本账的 run（返回 null）。结算产物交 onFrame 带进结束通知（§3.6）。
   */
  private ticketRunSettled(conversationId: string, runId: string, finish: string, usage?: TicketUsage): DispatchSettled | null {
    const tickets = this.tickets;
    if (tickets === undefined) return null;
    const settled = tickets.onRunSettled({ conversationId, runId, finish: runFinishWordOf(finish), ...(usage !== undefined ? { usage } : {}) });
    if (settled === null) return null;
    this.persistTickets();
    this.ctx.logger.info('[inbound] 任务账派活收束：' + settled.requestId + ' → ' + settled.outcome + '（票 ' + settled.ticketId + ' · ' + settled.status + '）');
    // 预算观测推到本次结算的同步处理之后（cr-1608：缺省不限；仅显式阈值下降级记一条越线，不投信）
    queueMicrotask(() => this.custodyBudget(settled));
    return settled;
  }

  /** 分流点·主 run 收束帧的 steer 并入 cascade（配对表 steerClosed 的任务账镜像）：结局与收束词随主 */
  private ticketMergedSettled(requestIds: readonly string[], finish: string): void {
    const tickets = this.tickets;
    if (tickets === undefined) return;
    const word = runFinishWordOf(finish);
    const settled = tickets.settleMerged(requestIds, word === 'completed' ? 'ok' : 'failed', word);
    if (settled.length === 0) return;
    this.persistTickets();
    this.ctx.logger.info('[inbound] 任务账 steer 并入随主收束：' + settled.map((s) => s.requestId + ' → ' + s.outcome).join('，'));
  }

  /** 显式结算分流（投递失败 / 超时 / 通道停用）：在飞派活落 failed + 原因；账停用 / 无此派活 = 空操作 */
  private ticketSettleFailed(requestIds: readonly string[], reason: string): void {
    const tickets = this.tickets;
    if (tickets === undefined) return;
    let hit = false;
    for (const id of requestIds) hit = tickets.settle(id, reason) !== null || hit;
    if (hit) this.persistTickets();
  }

  /**
   * 结束通知的任务账行（§3.6：ticketId + 本派活结局 + 票面；recoverable 点明续投路径）。
   * cr-1618：失败写明原因——本派活的括注取 dispatchCauseOf（收束词标注 / 显式结算原因），
   * 同轮其余已结算派活另起一行（扇出多派时判定者据整票决定续投还是汇报——此前只拼本派活
   * 的收束词，同轮超时 / 投递失败的派活进不了文案）。
   */
  private ticketNoticeLines(settled: DispatchSettled | undefined): string[] {
    if (settled === undefined) return [];
    const ticket = this.tickets?.get(settled.ticketId);
    const round = ticket?.round;
    const head = '- 任务账：票 ' + settled.ticketId + ' · 本派活 ' + settled.outcome + dispatchCauseOf(settled)
      + ' → 票面 ' + settled.status + (round !== undefined ? '（第 ' + round + ' 轮）' : '');
    const rest = ticket !== undefined ? this.roundRestLine(ticket, settled.requestId) : [];
    if (settled.status === 'recoverable') {
      return [head + '——本轮有失败：可 dispatch_task 带 ticket=' + settled.ticketId + ' 续投（同票开新轮），或 send_reply 告知用户失败原因与下一步', ...rest];
    }
    if (settled.status === 'done') {
      return [head + '——任务完成；用户若要补充 / 重做，dispatch_task 带 ticket=' + settled.ticketId + '（同票续投，不铸新）', ...rest];
    }
    return [head + '——同票另有在飞派活，任务尚未结束', ...rest];
  }

  /** 本轮其余已结算派活的结局与原因行（cr-1618 结束通知写明整票；无 = 空数组） */
  private roundRestLine(ticket: Ticket, exceptRequestId: string): string[] {
    const rest = ticket.dispatches.filter((d) => d.round === ticket.round && d.requestId !== exceptRequestId && d.outcome !== undefined);
    if (rest.length === 0) return [];
    return ['- 本轮其余派活：' + rest.map((d) => '会话 ' + d.conversationId + ' · ' + d.outcome + dispatchCauseOf(d)).join('；')];
  }

  /**
   * 任务收束信（§3.6 结束通知——路由依据 = 任务账）：配对表未命中（条目已超时 / 已裁剪 /
   * 记账后投递失败）而任务账有结算时，仍投判定会话一封信（ticketId + 结局），由判定者决定
   * 续投或向来源汇报。与配对表命中的通知路径互斥——一次收束恒一封信。
   */
  private async notifyTicketSettled(settled: DispatchSettled, text: string): Promise<void> {
    const tickets = this.tickets;
    const ticket = tickets?.get(settled.ticketId);
    if (tickets === undefined || ticket === undefined) return;
    const dispatch = ticket.dispatches.find((d) => d.requestId === settled.requestId);
    const lines = [
      '【任务收束】你分派的派活已收束，但配对表无在飞条目（经任务账路由）：票 ' + settled.ticketId,
      '- 任务：' + ticket.decision,
      // cr-1618：失败原因写明（收束词标注 / 显式结算原因）+ 同轮其余派活结局
      '- 结局：会话 ' + (dispatch?.conversationId ?? '(未知)') + ' · ' + settled.outcome + dispatchCauseOf(settled)
        + ' → 票面 ' + settled.status + '（第 ' + ticket.round + ' 轮）',
      ...this.roundRestLine(ticket, settled.requestId),
      '- 终稿：' + (text.trim() !== '' ? '用 read_conversation 读该会话最新页' : '无正文（见收束说明）'),
      '- 请判定并处理' + this.anchorWordOf(ticket) + '：需续投 → dispatch_task 带 ticket='
        + settled.ticketId + '；' + this.informWordOf(ticket),
    ];
    const sent = await this.sendTicketLetter('任务收束信', ticket, 'inbound-ticket-settled-' + issueRequestId(), lines.join('\n'));
    if (!sent.ok) {
      this.ctx.logger.warn('[inbound] ' + sent.error);
      return;
    }
    this.ctx.logger.info('[inbound] 任务收束信已投：票 ' + settled.ticketId + '（' + settled.outcome + '）→ 判定会话 ' + sent.conv);
  }

  /**
   * 分流点·interaction：开 → 按 key（= conversationId）找「该会话最近的派活」记 blocker（cr-1613：
   * 等人是会话的待办事实——run 收束后等人仍在，不再要求在飞且已绑 run）；出账认 replied ∪ closed——审批卡消费方
   * （ac-permission-gate）答复后不 close（只超时才关），只认 closed 会让等人置顶在用户
   * 批准后仍挂着：人已回应即不等人。
   */
  private ticketInteraction(phase: 'opened' | 'closed', record: InteractionRecord): void {
    const tickets = this.tickets;
    if (tickets === undefined) return;
    const changed = tickets.onInteraction(phase === 'opened'
      ? { phase, interactionId: record.id, key: record.key }
      : { phase, interactionId: record.id });
    if (changed) this.persistTickets();
  }

  /**
   * inbound/tickets RPC（§9 读面与控面）：
   *   {action:'list', channel?, openid?, thread?, limit?}  按范围列票（等人置顶；thread = 按线程键过滤，cr-1602）；action 缺省即 list
   *   {action:'stop',  ticketId}                   撤回
   *   {action:'retry', ticketId}                   请判定者续投
   * 账停用 → {disabled:true}（§3.7）；list 回执恒带 reception[]（判定会话索引）
   * 与 channels[]（通道索引）——前台树在账停用时仍画根 + 判定会话叶（cr-1890）。
   */
  private async ticketsRpc(p: unknown): Promise<Record<string, unknown>> {
    const tickets = this.tickets;
    const index = { reception: this.receptionIndex(), channels: this.channelIndex() };
    if (tickets === undefined) return { disabled: true, ...index };
    const a = (p ?? {}) as { action?: unknown; ticketId?: unknown; channel?: unknown; openid?: unknown; thread?: unknown; limit?: unknown };
    const action = typeof a.action === 'string' && a.action !== '' ? a.action : 'list';
    if (action === 'list') {
      const channel = typeof a.channel === 'string' && a.channel !== '' ? a.channel : undefined;
      const openid = typeof a.openid === 'string' && a.openid !== '' ? a.openid : undefined;
      const thread = typeof a.thread === 'string' && a.thread !== '' ? a.thread : undefined;
      const limit = typeof a.limit === 'number' && a.limit > 0 ? Math.min(Math.floor(a.limit), TICKETS_RPC_MAX) : TICKETS_RPC_MAX;
      // 范围过滤 / 等人置顶 / 截断计数走 forScope；读面回完整票面（投影行是判定输入的
      // 压缩形——诊断与控面要 requestId / runId / 结局原因）。派活条目补执行者
      // agentId（注册表 meta——前台树叶行 / 钻取浮层显示执行者；账面不存）
      const proj = tickets.forScope(channel, openid, limit, thread);
      return {
        disabled: false,
        tickets: proj.tickets
          .map((t) => tickets.get(t.ticketId))
          .filter((t) => t !== undefined)
          .map((t) => this.withDispatchAgents(t)),
        omitted: proj.omitted,
        ...index,
      };
    }
    const ticketId = typeof a.ticketId === 'string' && a.ticketId !== '' ? a.ticketId : undefined;
    if (ticketId === undefined) return { ok: false, error: 'inbound/tickets ' + action + ' 需要 ticketId' };
    if (action === 'stop') return this.ticketStop(tickets, ticketId);
    if (action === 'retry') return this.ticketRetry(tickets, ticketId);
    return { ok: false, error: 'inbound/tickets 未知 action：' + action + '（list / stop / retry）' };
  }

  /**
   * 任务撤回（stop，取消协作 §3.2 一行内两账）：账 → cancelled（终态，此后 register 一律拒），
   * 在飞派活落 outcome=cancelled、等人出账；配对表里这些派活条目 → cancelled（确定：收束帧
   * 不再回发、不超时告知）；壳侧作废（未起 → queue-remove；已绑 run → 是会话当前 run 才
   * interrupt）尽力、异步。revoked = 在飞派活 requestId（配对表无此条目 = 记账后投递失败 /
   * 已裁剪，跳过）。
   */
  private ticketStop(tickets: TicketTable, ticketId: string): Record<string, unknown> {
    const revoked = tickets.cancel(ticketId);
    if (revoked === null) return { ok: false, error: '票不存在：' + ticketId };
    this.persistTickets();
    let paired = 0;
    for (const id of revoked) {
      const rec = this.table.get(id);
      if (rec === undefined) continue;
      const cascaded = this.table.cancel(id);
      if (cascaded.length > 0 || rec.status === 'pending' || rec.status === 'awaiting_answer') paired += 1 + cascaded.length;
    }
    if (paired > 0) this.persist();
    if (revoked.length > 0) void this.revokeDispatches(revoked);
    this.ctx.logger.info('[inbound] 任务撤回：' + ticketId + '（作废派活 ' + revoked.length + ' 条，配对表 ' + paired + ' 条）');
    return { ok: true, ticketId, revoked };
  }

  /**
   * 取消协作的壳侧作废（§3.2，尽力）：未绑 run 的派活 → queue-remove 其 next-turn 队列条目
   * （steer 并入条目已注入活跃 run、无队列身份——跳过）；已绑 run → run-state 对拍「是会话
   * 当前 run」才 interrupt（竞态：run 已收束、同会话新 run 已起时不误杀）。无壳控制面 / 壳
   * 不在 / 帧失败 → 记日志；账面与配对表的 cancelled 已确定，不受影响。
   */
  private async revokeDispatches(revoked: string[]): Promise<void> {
    for (const requestId of revoked) {
      const rec = this.table.get(requestId);
      if (rec === undefined || rec.status !== 'cancelled') continue;
      const agentId = agentOfConversation(this.dataRoot, rec.conversationId);
      if (agentId === null) {
        this.ctx.logger.warn('[inbound] 取消作废：无法推断目标 Agent（' + rec.conversationId + '）——派活 ' + requestId + ' 留壳内自然消费');
        continue;
      }
      try {
        if (rec.runId === undefined) {
          if (rec.mergedInto !== undefined || rec.dispatchEnvelopeId === undefined) continue;
          const out = await this.shellControl?.(agentId, {
            ctrl: 'admin', agentId, op: 'queue-remove', conversationId: rec.conversationId, id: 'req:' + rec.dispatchEnvelopeId,
          }) as { removed?: unknown } | null | undefined;
          this.ctx.logger.info('[inbound] 取消作废：派活 ' + requestId + ' 的队列条目'
            + (out?.removed === true ? '已删除' : '不在队列（已消费 / 未送达 / 壳不在）'));
          continue;
        }
        const st = await this.shellControl?.(agentId, { ctrl: 'admin', agentId, op: 'run-state' }) as
          | { busy?: unknown; conversationId?: unknown; runId?: unknown; runs?: Array<{ conversationId?: unknown; runId?: unknown }>; conversations?: Array<{ conversationId?: unknown; run?: { runId?: unknown } | null }> }
          | null | undefined;
        // cr-1611 分桶回执优先；老壳回执（cr-746 runs 数组 / 顶层单 run 字段）兼容
        const hit = Array.isArray(st?.conversations)
          ? st.conversations.some((c) => c.conversationId === rec.conversationId && c.run?.runId === rec.runId)
          : Array.isArray(st?.runs)
            ? st.runs.some((r) => r.conversationId === rec.conversationId && r.runId === rec.runId)
            : st?.busy === true && st.conversationId === rec.conversationId && st.runId === rec.runId;
        if (!hit) {
          this.ctx.logger.info('[inbound] 取消作废：派活 ' + requestId + ' 的 run ' + rec.runId + ' 已非会话当前 run——不中断');
          continue;
        }
        const out = await this.shellControl?.(agentId, { ctrl: 'interrupt', conversationId: rec.conversationId }) as { interrupted?: unknown } | null | undefined;
        this.ctx.logger.info('[inbound] 取消作废：派活 ' + requestId + ' 的 run ' + rec.runId + ' 中断' + (out?.interrupted === true ? '已发' : '未命中'));
      } catch (err: unknown) {
        this.ctx.logger.warn('[inbound] 取消作废失败（派活 ' + requestId + '）：' + (err instanceof Error ? err.message : String(err)));
      }
    }
  }

  /**
   * 任务重试（retry）：账面零写入——retry 不在显式写四类里（架构档 §4.2 #2），它是运营者
   * 发起的「请判定者续投」：投判定会话一封信（ticketId + 任务 + 上轮结局），由判定者决定
   * dispatch_task 续投还是 send_reply 向用户说明（全部介入走信封，P4）。仅已收束票可重试
   * （recoverable / done——续投开新轮）；在飞 / observed / cancelled 拒。
   */
  private async ticketRetry(tickets: TicketTable, ticketId: string): Promise<Record<string, unknown>> {
    const ticket = tickets.get(ticketId);
    if (ticket === undefined) return { ok: false, error: '票不存在：' + ticketId };
    if (ticket.status !== 'recoverable' && ticket.status !== 'done') {
      return { ok: false, error: '仅已收束的票可重试（recoverable / done），当前 ' + ticket.status };
    }
    const text = [
      '【任务重试】运营者请求重试任务 ' + ticket.ticketId + '（' + ticket.status + '，第 ' + ticket.round + ' 轮已收束）',
      '- 任务：' + ticket.decision,
      '- 上轮结局：' + ticket.dispatches.filter((d) => d.round === ticket.round)
        .map((d) => '会话 ' + d.conversationId + ' · ' + (d.outcome ?? 'in-flight') + dispatchCauseOf(d))
        .join('；'),
      ...this.judgeActionLines(ticket, '请判定并处理'),
      '- 可续投 → dispatch_task（continue 回原会话，或 new），正文说明这是重试',
    ].join('\n');
    const sent = await this.sendTicketLetter('重试信', ticket, 'inbound-retry-' + issueRequestId(), text);
    if (!sent.ok) return { ok: false, error: sent.error };
    this.ctx.logger.info('[inbound] 任务重试信已投：' + ticketId + ' → 判定会话 ' + sent.conv);
    return { ok: true, ticketId, dispatchedTo: sent.conv };
  }

  /**
   * 任务账侧判定信（sendTicketLetter）的回程锚（meta.inboundRequestId）：dispatch_task / send_reply 工具都按
   * 本 run 的这个键取入站来源（无键 = 「dispatch_task 仅在入向判定 run 内可用」拒绝），故无锚不
   * 发信。候选 = 派活条目（新→旧）回落来源入站条目。仍在飞（pending / awaiting_answer）与
   * 通知在飞（notifiedAt）的条目不作锚——判定 run 的 run-started 会绑上 / 回记它们，其终稿
   * 会被当作该条目的答复 / 摘要发出去。终态条目（sent / expired / cancelled）可作锚：
   * 绑定与回记对其空操作，send_reply 照常可用。
   */
  private judgeAnchorOf(ticket: Ticket): string | undefined {
    const candidates = ticket.dispatches.map((d) => d.requestId).reverse().concat([...ticket.origin].reverse());
    for (const id of candidates) {
      const rec = this.table.get(id);
      if (rec === undefined || rec.notifiedAt !== undefined) continue;
      if (rec.status === 'pending' || rec.status === 'awaiting_answer') continue;
      return id;
    }
    return undefined;
  }

  /**
   * 任务账侧三封判定信（任务收束 / 重试 / 看护升级）共用的投递面：投全局判定会话（cr-1899），
   * 回程锚同重试信（judgeAnchorOf——无锚不发：判定 run 的 dispatch_task / send_reply 都按 meta.inboundRequestId
   * 取入站来源，无键两者均不可用）；delivery = judgeDeliveryOf(票的来源通道)——同源才并入在途判定 run。
   * 失败不抛，返回整句原因（调用方记日志或回 RPC 错误）；成功返回判定会话 uuid。
   */
  private async sendTicketLetter(name: string, ticket: Ticket, requestId: string, text: string): Promise<{ ok: true; conv: string } | { ok: false; error: string }> {
    const rt = this.runtimes.get(ticket.scope.channel);
    if (rt === undefined || this.po === undefined) {
      return { ok: false, error: name + '无处投（' + (rt === undefined ? '通道未运行：' + ticket.scope.channel : '邮局未注入') + '）：票 ' + ticket.ticketId };
    }
    const anchor = this.judgeAnchorOf(ticket);
    if (anchor === undefined) {
      return { ok: false, error: name + '无回程锚，不投：票 ' + ticket.ticketId + '（该票的派活 / 来源配对条目已裁剪、在飞或通知在飞——判定 run 取不到入站来源，dispatch_task / send_reply 均不可用）' };
    }
    const reception = this.receptionOf();
    try {
      await this.po.dispatch(makeEventEnvelope({
        uuid: reception.conv,
        requestId,
        to: reception.agentId,
        origin: 'inbound',
        text,
        delivery: this.judgeDeliveryOf(rt.cfg.id),
        payload: { meta: this.judgeMeta(anchor) },
      }));
    } catch (err: unknown) {
      return { ok: false, error: name + '投递失败（票 ' + ticket.ticketId + '）：' + (err instanceof Error ? err.message : String(err)) };
    }
    return { ok: true, conv: reception.conv };
  }

  // ---------------- 看护（cr-1603 B4，tickets-plan §3.5）——任务账旁的策略模块 ----------------

  /** 通道的看护配置（未配置 / 通道已停 = 缺省） */
  private custodyOf(channelId: string): CustodyConfig {
    return this.runtimes.get(channelId)?.cfg.custody ?? DEFAULT_CUSTODY;
  }

  /** 看护·循环（事件路径）：tool/result 帧归属到本账在飞已绑派活才计数；命中 → 介入阶梯 */
  private onToolResult(a: Record<string, unknown>): void {
    const tickets = this.tickets;
    const conversationId = a.conversationId;
    const runId = a.run;
    if (tickets === undefined || typeof conversationId !== 'string' || typeof runId !== 'string') return;
    const hit = tickets.boundRun(conversationId, runId);
    if (hit === undefined) return; // 非本账的 run 不看护（零计数、零内存）
    const cfg = this.custodyOf(hit.ticket.scope.channel);
    if (!cfg.enabled || cfg.loopRepeats <= 0) return;
    const r = (a.result !== null && typeof a.result === 'object' ? a.result : {}) as { ok?: unknown; error?: unknown; output?: unknown };
    const ok = r.ok === true;
    const detected = this.loops.onResult(runKeyOf(conversationId, runId), {
      ok,
      ...(ok ? {} : { error: typeof r.error === 'string' ? r.error : String(r.error ?? '') }),
      ...(typeof a.name === 'string' ? { name: a.name } : {}),
      ...(typeof a.arguments === 'string' ? { arguments: a.arguments } : {}),
      output: r.output,
    }, cfg.loopRepeats);
    if (detected === undefined) return;
    void this.custodyIntervene(hit.ticket.ticketId, 'loop', detected, { conversationId, runId, requestId: hit.dispatch.requestId });
  }

  /**
   * 看护·相位定时扫（cr-1613，设计 §六；挂行内 60s 超时扫）：在飞派活逐个对照宿主壳状态镜像
   * （runStateSnapshot——poller 每 2 秒整份替换）按相位判（judgePhase）：pending 非空 = 等人不判；
   * acting 时长无关；thinking / 排队超阈值、或壳报 run 已不在飞而账面未收束 → 嫌疑。
   * 帧是通知不是账本（架构档 §4.2 #1）：丢帧 / 重启窗口内收束的派活已由本拍首位的对账补结
   * （sweepReconcile，cr-1622）办掉——走到这里的在飞派活都是回读过的「仍在飞」，直接介入。
   * 介入冷却：距本票本轮最近一次介入不足该判据阈值不再介入（三级靠时间拉开）。排队超时直升
   * 判定会话（nudge 对排队中的派活无目标），赶在配对表过期（pendingTimeoutMs）之前。「run 不在飞」
   * 须连续两拍成立（镜像滞后一拍，宁漏不误）。
   */
  private sweepPhases(): void {
    const tickets = this.tickets;
    const read = this.runStateSnapshot?.() ?? null;
    if (tickets === undefined || read === null) return;
    const now = Date.now();
    const suspects: Array<{ ticket: Ticket; dispatch: TicketDispatch; suspect: PhaseSuspect }> = [];
    const nextGone = new Map<string, number>();
    for (const { ticket, dispatch } of tickets.inFlightDispatches()) {
      const cfg = this.custodyOf(ticket.scope.channel);
      if (!cfg.enabled) continue;
      // 壳不在镜像（未观测 / 探测失败）= 未知——judgePhase 不判
      const agentId = agentOfConversation(this.dataRoot, dispatch.conversationId);
      const suspect = judgePhase(agentId === null ? undefined : read.get(agentId)?.conversations, dispatch, cfg, now);
      if (suspect === undefined) continue;
      // run 不在飞：连续两拍成立才介入（镜像滞后一拍——刚起跑的 run 可能尚未入镜像）
      if (suspect.reason === 'gone') {
        if (!this.goneSeen.has(dispatch.requestId)) {
          nextGone.set(dispatch.requestId, now);
          continue;
        }
        nextGone.set(dispatch.requestId, this.goneSeen.get(dispatch.requestId)!);
      }
      const last = ticket.interventions.filter((i) => i.round === ticket.round).at(-1);
      if (last !== undefined && now - last.at < suspect.threshold) continue;
      suspects.push({ ticket, dispatch, suspect });
    }
    this.goneSeen = nextGone;
    for (const { ticket, dispatch, suspect } of suspects) {
      void this.custodyIntervene(ticket.ticketId, 'stall', suspect.detail,
        { conversationId: dispatch.conversationId, runId: dispatch.runId, requestId: dispatch.requestId },
        suspect.reason === 'queued' ? 'escalate' : 'nudge');
    }
  }

  /**
   * 看护·预算（事件路径：派活收束触发观测，cr-1608 起**不介入**）：用量随结算落条目
   * （记账与闸无关）；票跨轮累计超阈值时只登记一条介入记录 + 日志，每轮一次。
   * 缺省 `budgetTokens = 0` = 不限预算——不判越线、不记录、不投信。
   * 显式阈值同样不 steer / 不投判定会话 / 不终止 run（中断成本 > 超量 token 成本）。
   */
  private custodyBudget(settled: DispatchSettled): void {
    const tickets = this.tickets;
    const ticket = tickets?.get(settled.ticketId);
    if (tickets === undefined || ticket === undefined) return;
    const cfg = this.custodyOf(ticket.scope.channel);
    if (!cfg.enabled || cfg.budgetTokens <= 0) return;
    if (ticket.interventions.some((i) => i.kind === 'budget' && i.round === ticket.round)) return;
    const used = tickets.ticketUsage(ticket.ticketId);
    if (used <= cfg.budgetTokens) return;
    tickets.recordIntervention(ticket.ticketId, 'budget', '累计用量 ' + used + ' tokens 超阈值 ' + cfg.budgetTokens + '（跨轮累计，仅观测）');
    this.persistTickets();
    this.ctx.logger.info('[inbound] 预算观测：票 ' + ticket.ticketId + ' 累计用量 ' + used + ' tokens 超阈值 ' + cfg.budgetTokens + '（只记录，不介入）');
  }

  /**
   * 看护介入（§3.5 介入三级，按票本轮阶梯）：登记（append-only）后按级别落动作——nudge 投执行
   * 会话（事件信）；escalate 与三级都投判定会话。cr-1612：**三级只通知不撤回**（级别词沿用
   * 账面历史的 stop）——中断丢失的是上下文与半截状态，等待只多花时间，两者损失不对等（与
   * cr-1608 预算闸退役同一原则）；升级信写明「已连续 N 次介入未改善、未自动撤回」，由判定者
   * 决定是否向用户汇报。撤回权留给人：面板手动 stop（ticketStop）路径不变。
   * 全部介入走信封，不操纵任何 Agent 的内部状态（P4）。cr-1608 起预算不走本路径（只观测）。
   */
  private async custodyIntervene(ticketId: string, kind: CustodyKind, detail: string, target: { conversationId: string; runId?: string; requestId: string }, floor: CustodyLevel = 'nudge'): Promise<void> {
    const tickets = this.tickets;
    const ticket = tickets?.get(ticketId);
    if (tickets === undefined || ticket === undefined || ticket.status === 'cancelled') return;
    const record = tickets.recordIntervention(ticketId, kind, detail, floor);
    if (record === null) return;
    this.persistTickets();
    this.ctx.logger.warn('[inbound] 看护介入（' + record.level + ' · ' + kind + '）：票 ' + ticketId + ' · 派活 ' + target.requestId + ' · ' + detail);
    if (record.level === 'nudge') {
      await this.custodyNudge(ticket, kind, detail, target);
      return;
    }
    // 本轮阶梯介入次数（预算不占阶梯——与 recordIntervention 的级别派生同口径）：ticket 是
    // 登记前取的快照，本条自加一
    const streak = ticket.interventions.filter((i) => i.round === ticket.round && i.kind !== 'budget').length + 1;
    await this.custodyEscalate(ticket, record, streak, target);
  }

  /** 一级 nudge：投执行会话一封事件信（steer 注入在跑的 run；run 已不在则由会话服务按常规消费） */
  private async custodyNudge(ticket: Ticket, kind: CustodyKind, detail: string, target: { conversationId: string; requestId: string }): Promise<void> {
    if (this.po === undefined) {
      this.ctx.logger.warn('[inbound] 看护 nudge 无投递面（邮局未注入）：派活 ' + target.requestId);
      return;
    }
    const agentId = agentOfConversation(this.dataRoot, target.conversationId);
    if (agentId === null) {
      this.ctx.logger.warn('[inbound] 看护 nudge 无处投（无法推断目标 Agent）：' + target.conversationId);
      return;
    }
    try {
      await this.po.dispatch(makeEventEnvelope({
        uuid: target.conversationId,
        requestId: 'inbound-custody-' + issueRequestId(),
        to: agentId,
        origin: 'inbound',
        text: [
          '【看护提醒】你正在执行的任务（' + ticket.decision + '）' + CUSTODY_KIND_WORD[kind] + '：' + detail,
          kind === 'stall'
            ? '若在等待外部结果，请改用可收束的方式（说明当前进展后结束，结果到了再续）；若已无事可做，请直接收束——持续无进展会升级给判定者。'
            : '请换一种做法或缩小范围；若任务无法完成，说明原因后收束——继续重复会升级给判定者。',
        ].join('\n'),
        delivery: 'steer',
        // 不带入站绑定键 / ticketId：这不是派活——不得绑上任何配对条目或派活（meta 仅作成因标记）
        payload: { meta: { custody: 'nudge' } },
      }));
    } catch (err: unknown) {
      this.ctx.logger.warn('[inbound] 看护 nudge 投递失败（票 ' + ticket.ticketId + '）：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /**
   * 升级信（二级 escalate / 三级）：投判定会话一封信（sendTicketLetter——回程锚同重试信）。
   * 三级 = 只通知（cr-1612）：写明已连续 N 次介入未改善、未自动撤回。
   */
  private async custodyEscalate(ticket: Ticket, record: TicketIntervention, streak: number, target: { conversationId: string; runId?: string; requestId: string }): Promise<void> {
    const final = record.level === 'stop'; // 三级：只通知不撤回
    const lines = [
      (final
        ? '【任务看护】已连续 ' + streak + ' 次介入未改善：票 '
        : '【任务看护】需要你注意：票 ') + ticket.ticketId + '（' + ticket.decision + '）' + CUSTODY_KIND_WORD[record.kind] + '——' + record.detail,
      '- 派活：' + target.requestId + ' · 会话 ' + target.conversationId + (target.runId !== undefined ? ' · run ' + target.runId : '') + ' · 第 ' + ticket.round + ' 轮',
      final
        ? '- 未自动撤回：在飞 run 未中断、票未取消（中断会丢失上下文与半截状态——撤回留给人）。持续出问题，请判定并处理：需纠偏 → dispatch_task{continue, delivery:"steer", ticket:' + ticket.ticketId + '} 带纠正说明；' + this.informWordOf(ticket) + '；确需撤回 → 面板 stop'
        : '- 请判定并处理' + this.anchorWordOf(ticket) + '：需纠偏 → dispatch_task{continue, delivery:"steer", ticket:' + ticket.ticketId + '} 带纠正说明；' + this.informWordOf(ticket) + '；再介入一次会再次升级（不自动撤回）',
    ];
    const sent = await this.sendTicketLetter('看护升级信', ticket, 'inbound-custody-' + issueRequestId(), lines.join('\n'));
    if (!sent.ok) this.ctx.logger.warn('[inbound] ' + sent.error);
  }

  // ---------------- dispatch_task（判定 run → 目标会话） ----------------

  /**
   * dispatch_task continue 形态（§5.3）：继续既有会话。
   * 三闸（§6.2，P2 基础版）：目标白名单 + 档位上限（P3 完整：模板物化）；
   * 登记配对（源从入站条目复制 → 终稿回发同一用户）+ 投递信封
   * （meta.inboundRequestId = 新分派键，run-started 帧回填绑定 runId）。
   * 事务序（契约档 §三）：三闸 → 任务账 register（cr-1600 插入点）→ 配对登记 → 投递。
   */
  async dispatchContinue(input: {
    inboundRequestId: string;
    conversationId: string;
    text: string;
    /** 投递方式（cr-1542）：steer 并入活跃 pending / queue 排队独立轮 */
    delivery: 'steer' | 'queue';
    /** 续投到该票（cr-1600 任务账）；缺省 = 铸新票 */
    ticketId?: string;
    /** 判定摘要（票面 decision）；铸新缺省取正文首行，续投缺省沿用票面 */
    summary?: string;
  }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    // 契约 C1（cr-1596）：目的地显式在场——对桶缺省对 dispatch_task 禁用（先于一切副作用）
    if (!isExplicitConversationId(input.conversationId)) {
      return { ok: false, error: 'dispatch_task continue ' + C1_MISSING_CONVERSATION };
    }
    const origin = this.table.get(input.inboundRequestId);
    if (origin === undefined) return { ok: false, error: '入站条目不存在：' + input.inboundRequestId + '（可能已过期）' };
    const rt = this.runtimes.get(origin.source.channel);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + origin.source.channel };
    if (this.po === undefined) return { ok: false, error: '邮局未注入——dispatch_task 无投递面' };
    const gates = this.continueGates(rt, input.conversationId);
    if (!gates.ok) return gates;
    // cr-1442 steer 并入：steer 形态没有独立 run 生命周期（注入活跃 run，
    // 不会再有 run-started 帧 → runId 永不行绑定）——必须挂到目标会话的
    // 活跃 pending 上随主同生共死。此前不传 mergedInto：孤儿 pending 永挂
    // 到 pendingTimeoutMs 超时（实测：三次复测的 steer 条目 runId 未绑、
    // 目标 run 早已 run-end，条目仍 pending）。
    const steerHost = input.delivery === 'steer' ? this.table.byConversation(input.conversationId) : undefined;
    if (input.delivery === 'steer' && steerHost === undefined) {
      // steer 无主（目标会话无活跃 pending）：注入会进「无主活跃 run」——
      // 终稿无配对锚，用户收不到回发。显式告知判定者换 queue。
      return { ok: false, error: '目标会话 ' + input.conversationId.slice(0, 14) + ' 无活跃 pending（无并入主）——steer 形态不可用，请改用 delivery=queue（排队新轮）或 dispatch_task new' };
    }
    return this.dispatchQueued(rt, origin, {
      conversationId: input.conversationId,
      target: gates.target,
      text: input.text,
      delivery: input.delivery,
      ticketId: input.ticketId,
      decision: this.decisionOf(input.summary, input.text, input.ticketId),
      ...(steerHost !== undefined && steerHost.requestId !== input.inboundRequestId
        ? { mergedInto: steerHost.requestId } : {}),
      dispatchNote: '判定分派（' + input.delivery + (steerHost !== undefined ? ' · 并入 ' + steerHost.requestId.slice(0, 12) : '') + '）',
      trace: '分派 ' + input.inboundRequestId,
    });
  }

  /**
   * continue 形态的三闸（§6.2；契约 C1 / 来源条目 / 通道 / 邮局四项前置由调用方先查）：自激闸 →
   * 目标白名单 → 目标 Agent 可推断 → Agent 层开关。判定者的 dispatch_task 与线程直通（cr-1602 B6）
   * 同一闸面——直通不是后门，续投到哪张票的会话照样过闸。不过 → {ok:false, error}。
   */
  private continueGates(rt: ChannelRuntime, conversationId: string): { ok: true; target: string } | { ok: false; error: string } {
    // 闸⓪ 自激防护（cr-1419）：不得 dispatch_task 回判定会话本身——那会让判定
    // Agent 在自己的会话里再跑一轮（上下文自吃 + 配对表语义混淆）。
    if (this.isReception(conversationId)) {
      return { ok: false, error: '不能把任务分派到判定会话本身（会形成自激回环）——请指定实际执行任务的目标会话' };
    }
    // 闸①：目标白名单（'*' = 全量；清单 = 显式列举——目标会话键或其 agent 段命中即放）
    const allowed = rt.cfg.route.allowedTargets;
    if (allowed !== '*') {
      const owner = agentOfConversation(this.dataRoot, conversationId) ?? conversationId;
      if (!allowed.includes(conversationId) && !allowed.includes(owner)) {
        return { ok: false, error: '目标 ' + conversationId + ' 不在 route.allowedTargets（fail-closed）' };
      }
    }
    // 闸③（P3 完整模板物化）：maxApprovalTier 在目标会话装配面执行——P2 记日志
    const target = agentOfConversation(this.dataRoot, conversationId);
    if (target === null) {
      return { ok: false, error: '无法推断目标 Agent：' + conversationId + '（uuid 会话未登记 agentId——检查 meta/sessions/）' };
    }
    // §8 Agent 层开关：目标 Agent 不接受通道消息 → 拒
    if (!this.agentAcceptsInbound(target)) {
      return { ok: false, error: '目标 ' + target + ' 已关闭通道消息（settings.inbound.enabled=false）' };
    }
    return { ok: true, target };
  }

  /**
   * 派活事务尾（契约档 §三：三闸之后——任务账 register → 配对登记 → 投递）：判定者的 continue
   * 形态与线程直通（cr-1602 B6）共用。requestId 缺省铸新（判定者派活）；线程直通传入入站键——消息
   * 自身的配对条目即派活条目（run 绑定 / 终稿回程走它，不再有第二张「来源条目」），并随条目落线程键。
   * 语义拒绝（TicketRejectedError）→ ok:false 且零副作用，由调用方处置；投递失败 → 派活 failed + ok:false。
   */
  private async dispatchQueued(rt: ChannelRuntime, origin: TicketOrigin, input: {
    requestId?: string; conversationId: string; target: string; text: string; delivery: 'steer' | 'queue';
    ticketId?: string; decision?: string; mergedInto?: string; dispatchNote: string; trace: string; thread?: string;
  }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const po = this.po;
    if (po === undefined) return { ok: false, error: '邮局未注入——dispatch_task 无投递面' };
    const requestId = input.requestId ?? rt.cfg.id + 'd-' + issueRequestId();
    // 派活信封 id：壳侧队列条目 id = 'req:' + 本键、runId = 'run-' + 本键（取消作废未起派活时定位）
    const envelopeId = 'inbound-dispatch-' + issueRequestId();
    // 任务账登记（cr-1600，契约档 §三插入点：三闸之后、配对登记之前）。语义拒绝 = 判定者给错了
    // 票（已撤回 / 越 scope）→ 拒派且零副作用；其余失败照投无票（P8：账是增强不是依赖）
    const registered = this.registerTicket(origin, {
      requestId, conversationId: input.conversationId, delivery: input.delivery, ticketId: input.ticketId,
      decision: input.decision,
    });
    if (!registered.ok) return registered;
    const ticketId = registered.ticketId;
    this.table.register({
      requestId,
      source: { ...origin.source }, // 终稿回发同一用户（跨端连续）
      conversationId: input.conversationId,
      ...(input.mergedInto !== undefined ? { mergedInto: input.mergedInto } : {}),
      timeoutMs: rt.cfg.pendingTimeoutMs,
      dispatchNote: input.dispatchNote,
      ...(ticketId !== undefined ? { ticketId } : {}),
      dispatchEnvelopeId: envelopeId,
      ...(input.thread !== undefined ? { thread: input.thread } : {}),
    });
    this.persist();
    try {
      // cr-1520 C1：分派 = 事件（因果机器点火，没有发送方）——EventEnvelope 无
      // replyTo / replyConversation。worker 收束的回程一律归 inbound 行的 run-end
      // 订阅面（onFrame run/settled → digestMode 分流：always/explicit 通知信封投
      // 判定会话 / off 直发用户）。此前 off 模式靠分派信封 replyTo 让 worker 终稿
      // 回投判定者（cr-1440 旧语义）——叠在订阅面之外的第二条旁路，与「off =
      // 终稿直发、无通知层」的文档定义相抵（cr-1494 已为 always/explicit 撤掉同款
      // 回程）；类型分离后退役，判定者不再被 worker 回执二次唤醒。
      // cr-1945：queue 形态 = 排队新轮，与 new 同为「判定者代用户派活」——本轮契约随信封（driveRun 信封显式源；
      // inbound 事件首信对无快照键的会话固化契约键，cr-1936 判据——cr-1932 前的存量 worker 会话由此补齐），
      // 交付契约指令同写正文。steer 注入活跃 run：本轮契约已定，不带——否则机制 meta 会固化进非 worker
      // 会话、指令注入一份无契约的 run。
      const contract = input.delivery === 'queue';
      await po.dispatch(makeEventEnvelope({
        uuid: input.conversationId,
        requestId: envelopeId,
        to: input.target,
        origin: 'inbound',
        text: contract ? withContractNote(input.text) : input.text,
        delivery: input.delivery,
        payload: { meta: { inboundRequestId: requestId, ...(ticketId !== undefined ? { ticketId } : {}), ...(contract ? { deliverable: { ...SUBMIT_DELIVERABLE } } : {}) } },
      }));
    } catch (err: unknown) {
      this.ticketSettleFailed([requestId], '投递失败');
      return { ok: false, error: '投递失败：' + (err instanceof Error ? err.message : String(err)) };
    }
    this.ctx.logger.info('[inbound] ' + input.trace + '：' + requestId + '@' + input.conversationId
      + (ticketId !== undefined ? '（票 ' + ticketId + '）' : ''));
    return { ok: true, result: { requestId, conversationId: input.conversationId, delivery: input.delivery, ...(ticketId !== undefined ? { ticketId } : {}) } };
  }

  /**
   * 线程直通（cr-1602 B6，架构档 G3 结构化直通）：带线程键的消息在本 scope 已有该线程的票（有派活——
   * 有会话可续投）→ 不起判定 run，直接以 continue 形态续投到票的最近派活会话（过三闸、登记派活与
   * 配对、投递——dispatchQueued 同一事务尾）；消息自身的配对条目即派活条目（run 绑定 / 终稿回程走它）。
   * 目标会话有活跃 pending → steer 注入（补充材料语义），否则 queue。返回 true = 已处理（含投递失败
   * 告知用户）；false = 无归属 / 票已撤回 / 三闸拒 / 零副作用拒绝 → 照常判定（判定者据任务段决定）。
   */
  private async threadPassthrough(rt: ChannelRuntime, msg: InboundMessage, requestId: string, source: SourceTriple): Promise<boolean> {
    const owner = this.tickets?.byThread(msg.thread!, rt.cfg.id, msg.from.id);
    if (owner === undefined || owner.status === 'cancelled') return false;
    // byThread 只返回有派活的票——最近一次派活的会话即续投落点
    const conversationId = owner.dispatches[owner.dispatches.length - 1].conversationId;
    const gates = this.continueGates(rt, conversationId);
    if (!gates.ok) return false;
    this.recordChannelInbound(rt, msg).catch(() => { /* 记账失败不阻断 */ });
    const steerHost = this.table.byConversation(conversationId);
    const res = await this.dispatchQueued(rt, { requestId, source, thread: msg.thread }, {
      requestId, conversationId, target: gates.target, text: threadTextOf(msg),
      delivery: steerHost !== undefined ? 'steer' : 'queue',
      ticketId: owner.ticketId,
      ...(steerHost !== undefined ? { mergedInto: steerHost.requestId } : {}),
      dispatchNote: '线程直通（' + msg.thread + (steerHost !== undefined ? ' · 并入 ' + steerHost.requestId.slice(0, 12) : '') + '）',
      trace: '线程直通 ' + msg.thread,
      thread: msg.thread,
    });
    if (res.ok) return true;
    // 三闸后仍零副作用（语义拒绝）→ 照常判定；配对已登记而投递失败 → 取消该条目（不留到超时误报
    // 「处理超时」）并直接告知用户——直通没有判定者兜底，失败不能静默
    if (this.table.get(requestId) === undefined) return false;
    this.table.cancel(requestId);
    this.persist();
    this.ctx.logger.warn('[inbound/' + rt.cfg.id + '] 线程直通投递失败（' + requestId + ' → 票 ' + owner.ticketId + '）：' + String(res.error));
    void this.sendRouted(rt, msg.from.id, ['这条消息没能续投到所属任务，请稍后重发。'], msg.msgId !== '' ? msg.msgId : undefined)
      .catch((err: unknown) => { this.ctx.logger.warn('[inbound] 线程直通失败告知发送失败：' + (err instanceof Error ? err.message : String(err))); });
    return true;
  }

  /**
   * dispatch_task new/pair 形态（§5.3）：向既有端点开新 uuid 会话并投首信。
   * 宿主侧等价链（与壳内已退役的 spawnToTarget 同构——但本链投的是 origin:'inbound' 事件信封，
   * 会话身份是 'inbound' 不是 'task'）：铸 uuid →
   * session.register（宿主受理面，origin='agent:<判定者>'=任务会话、channel=
   * '<channelId>@<openid>'）→ 任务账 register（cr-1600 插入点）→ 配对登记 → 投递带
   * meta.inboundRequestId / ticketId。事务序与双字段词形见 dispatch-session-contract.md
   * （cr-1596 C1/C4）。新会话的
   * ask 走「无人」路径（origin 非 viewer），由 durable-interaction/opened
   * 帧经 onFrame 转发到 IM（cr-1709）。
   */
  async dispatchNew(input: {
    inboundRequestId: string;
    /** 目标 Agent；缺省时取模板 agent（显式 new/pair 优先） */
    targetAgent?: string;
    text: string;
    templateId?: string;
    workspaceId?: string;
    digest?: boolean;
    outputLimit?: number;
    /** 续投到该票（cr-1600 任务账）；缺省 = 铸新票 */
    ticketId?: string;
    /** 判定摘要（票面 decision）；铸新缺省取正文首行，续投缺省沿用票面 */
    summary?: string;
  }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const origin = this.table.get(input.inboundRequestId);
    if (origin === undefined) return { ok: false, error: '入站条目不存在：' + input.inboundRequestId };
    const rt = this.runtimes.get(origin.source.channel);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + origin.source.channel };
    if (this.po === undefined) return { ok: false, error: '邮局未注入——dispatch_task 无投递面' };

    // 闸③：模板解析（不存在/字段诊断/approval 非法或超档 → 原样拒绝）
    const tplRes = this.routeTemplateOf(input.inboundRequestId, input.templateId);
    if (!tplRes.ok) return { ok: false, error: tplRes.error };
    const tpl = tplRes.template;
    const templateId = tplRes.id;

    // cr-1499 生效语义：显式参数优先、模板补缺。显式 = 判定者当场判断，
    // 模板 = 运营者预置缺省——两侧同时存在时显式赢，但模板声明的字段
    // 即使被覆盖也要校验（配置漂移必须显式暴露，不能被本次覆盖掩盖）。
    const explicitTarget = input.targetAgent !== undefined && input.targetAgent !== '' ? input.targetAgent : undefined;
    const targetAgent = explicitTarget ?? tpl?.agent;
    if (targetAgent === undefined) {
      return {
        ok: false,
        error: 'dispatch_task new/pair 缺少目标 Agent（显式 new/pair 或模板 '
          + (templateId ?? '?') + '.agent；fail-closed）',
      };
    }
    // 模板声明的 agent 即使被显式覆盖也校验存在性与通道开关——配置漂移
    // 必须显式暴露，不能靠本次覆盖掩盖。
    if (tpl?.agent !== undefined) {
      if (!this.agentExists(tpl.agent)) {
        return { ok: false, error: '模板 ' + templateId + ' 的 agent 不存在：' + tpl.agent + '（fail-closed，不降级）' };
      }
      if (!this.agentAcceptsInbound(tpl.agent)) {
        return { ok: false, error: '模板 ' + templateId + ' 的 agent ' + tpl.agent + ' 已关闭通道消息（settings.inbound.enabled=false）——fail-closed' };
      }
    }
    // §8 Agent 层开关：目标 Agent 不接受通道消息 → 拒
    if (!this.agentAcceptsInbound(targetAgent)) {
      return { ok: false, error: '目标 ' + targetAgent + ' 已关闭通道消息（settings.inbound.enabled=false）' };
    }
    // 闸①：目标白名单（allowedTargets 命中 agent id 即放）
    const allowed = rt.cfg.route.allowedTargets;
    if (allowed !== '*' && !allowed.includes(targetAgent)) {
      return { ok: false, error: '目标 ' + targetAgent + ' 不在 route.allowedTargets（fail-closed）' };
    }
    if (tpl?.agent !== undefined && allowed !== '*' && !allowed.includes(tpl.agent)) {
      return { ok: false, error: '模板 ' + templateId + ' 的 agent ' + tpl.agent + ' 不在 route.allowedTargets（fail-closed）' };
    }

    // 工作区：显式优先、模板补缺。模板 workspace 不在可用清单（含
    // workspaceMenu 收窄）= 无权 → 拒绝派发；绝不静默降级成「无工作区会话」。
    const explicitWorkspace = input.workspaceId !== undefined && input.workspaceId !== '' ? input.workspaceId : undefined;
    const workspaceId = explicitWorkspace ?? tpl?.workspace;
    const wsList = workspaceId !== undefined ? this.workspacesOf(input.inboundRequestId) : [];
    const wsMissing = (id: string): boolean => !wsList.some((w) => w.id === id);
    const wsHint = wsList.length > 0
      ? '（可选：' + wsList.map((w) => w.id + '=' + w.name).join(' / ') + '）'
      : '（本机无工作区登记）';
    if (tpl?.workspace !== undefined && wsMissing(tpl.workspace)) {
      return {
        ok: false,
        error: '模板 ' + templateId + ' 的 workspace 不在可用工作区清单内：' + tpl.workspace + wsHint
          + '——fail-closed，不降级为无工作区会话',
      };
    }
    if (explicitWorkspace !== undefined && wsMissing(explicitWorkspace)) {
      return {
        ok: false,
        error: 'workspace 不在可用工作区清单内：' + explicitWorkspace + wsHint + '——fail-closed',
      };
    }

    // digest / outputLimit：显式优先（显式 false 可覆盖模板 true）
    const digest = input.digest !== undefined ? input.digest : tpl?.digest;
    if (input.outputLimit !== undefined && (!Number.isInteger(input.outputLimit) || input.outputLimit <= 0)) {
      return { ok: false, error: 'outputLimit 非法：' + input.outputLimit + '（须为正整数）——fail-closed' };
    }
    const outputLimit = input.outputLimit ?? tpl?.outputLimit;

    const uuid = issueConversationId();
    // 契约 C1（cr-1596）：铸会话是事务序第一步（铸 → 登记 → 配对 → 投递）——
    // 登记前断言会话键在场：契约由检查保证，不靠行序巧合
    if (!isExplicitConversationId(uuid)) {
      return { ok: false, error: 'dispatch_task new 铸会话失败——' + C1_MISSING_CONVERSATION };
    }
    // 新会话登记（宿主受理面；无 desk = 降级跳过清单面，会话本身照常）
    if (this.desk !== undefined) {
      try {
        await this.desk.handle({
          svc: 'session.register',
          reqId: 'inbound-reg-' + issueRequestId(),
          payload: {
            id: uuid, agentId: targetAgent,
            // 契约 C4（cr-1596）双字段：origin = 实际执行判定的代理 Agent（与
            // subagent 路径同词形，不再借通道 id）；channel = 经哪条通道、代表
            // 哪个远程用户开立（通道权限处理的预留入口）。存量 agent:<channelId>
            // 条目首见固化不迁移；消费面按 'agent:' 前缀判断，不受影响。
            origin: 'agent:' + this.receptionOf().agentId,
            channel: channelWordOf(origin.source),
            participants: [targetAgent],
            // cr-1448 工作区挂靠（singles/create 同形链）；模板缺省同链
            ...(workspaceId !== undefined ? { workspaceId } : {}),
          },
        }, undefined);
      } catch (err: unknown) {
        this.ctx.logger.warn('[inbound] 新会话登记失败（' + uuid + '）：' + (err instanceof Error ? err.message : String(err)));
      }
    }
    const requestId = rt.cfg.id + 'd-' + issueRequestId();
    // 派活信封 id：壳侧队列条目 id = 'req:' + 本键、runId = 'run-' + 本键（取消作废未起派活时定位）
    const envelopeId = 'inbound-dispatch-' + issueRequestId();
    // 任务账登记（cr-1600，契约档 §三插入点：铸会话之后、配对登记之前——票诞生即带会话键）。
    // 语义拒绝 = 判定者给错了票（已撤回 / 越 scope）→ 拒派；其余失败照投无票（P8）
    const registered = this.registerTicket(origin, {
      requestId, conversationId: uuid, delivery: 'queue', ticketId: input.ticketId,
      decision: this.decisionOf(input.summary, input.text, input.ticketId),
    });
    if (!registered.ok) return registered;
    const ticketId = registered.ticketId;
    this.table.register({
      requestId,
      source: { ...origin.source },
      conversationId: uuid,
      timeoutMs: rt.cfg.pendingTimeoutMs,
      dispatchNote: '判定新会话分派（' + targetAgent + (templateId !== undefined ? '/' + templateId : '') + '）',
      ...(digest === true ? { digest: true } : {}),
      ...(ticketId !== undefined ? { ticketId } : {}),
      dispatchEnvelopeId: envelopeId,
    });
    this.persist();
    // outputLimit 是文本级约束（不是强制截断）：把派生约束确定性地写进投递
    // 正文——判定者不必每次手写、也不会漏，模板契约的一部分。
    // cr-1944：交付契约指令随派活正文（singles 冻结前缀吞 GUIDELINES_SUBMIT——见 DELIVERABLE_CONTRACT_NOTE）
    const dispatchText = withContractNote(outputLimit !== undefined
      ? input.text + '\n\n【输出约束】终稿 ≤ ' + outputLimit + ' 字；超出请给结构化摘要或文件指引。'
      : input.text);
    try {
      // cr-1440 回到前台：新会话分派同款显式回程（判定会话恒 ≠ 新会话 uuid）。
      // cr-1520 C1：新会话分派 = 事件（同 dispatchContinue 注——回程一律归 run-end
      // 订阅面，分派信封不带 replyTo / replyConversation；cr-1494 的 off 模式回执
      // 旧语义随类型分离退役）。
      await this.po.dispatch(makeEventEnvelope({
        uuid,
        requestId: envelopeId,
        to: targetAgent,
        origin: 'inbound',
        text: dispatchText,
        payload: {
          meta: {
            inboundRequestId: requestId,
            ...(ticketId !== undefined ? { ticketId } : {}),
            // cr-1932：worker 会话需显式产出（判定者是机器消费者）——会话级投递契约随首信封
            // 跨壳固化（recordSessionOrigin → session.json.deliverable；driveRun 派生 run.deliverable，
            // submit 载体经 discover 进面——不再并入 rows）
            deliverable: { ...SUBMIT_DELIVERABLE },
            ...(tpl !== undefined ? { systemOverride: false, dispatchTemplate: templateId } : {}),
            // cr-1495 模板 approval 物化（M-2）：随信封 meta 跨壳，经 cr-1403
            // recordSessionOrigin 首见固化进 sessions/<uuid>/session.json，
            // 权限门 inbound 任务会话读臂消费——此前发信端从未携带，闸③只
            // 做上限比较（设计未完成项）。上限钳制已在闸③完成。
            ...(tpl?.approval !== undefined ? { approval: tpl.approval } : {}),
            // cr-1902 模板 model 物化（模板级模型选择）：同款跨壳落快照——任务会话
            // 按模板指定的模型跑（如订阅额度耗尽时按任务切按量连接，不动目标 Agent
            // 的 agent 级模型）。只作用于 new/pair：新会话物化即快照。
            ...(tpl?.model !== undefined ? { model: tpl.model } : {}),
            // cr-1499 契约回显（审计面：产物落点/摘要/输出约束随信封可见）
            ...(workspaceId !== undefined ? { workspaceId } : {}),
            ...(digest !== undefined ? { digest } : {}),
            ...(outputLimit !== undefined ? { outputLimit } : {}),
          },
        },
      }));
    } catch (err: unknown) {
      this.ticketSettleFailed([requestId], '投递失败');
      return { ok: false, error: '投递失败：' + (err instanceof Error ? err.message : String(err)) };
    }
    this.ctx.logger.info('[inbound] 新会话分派：' + input.inboundRequestId + ' → ' + requestId + '@' + uuid + '（' + targetAgent + '）');
    // cr-1497 回执回显工作区落点（M-4 静默错位防线）；cr-1499 增模板补缺来源：
    // 判定者一眼看出哪些字段来自模板、哪些是当场显式指定（显式优先）。
    const templateApplied: string[] = [];
    if (tpl?.workspace !== undefined && explicitWorkspace === undefined) templateApplied.push('workspace');
    if (tpl?.agent !== undefined && explicitTarget === undefined) templateApplied.push('agent');
    if (tpl?.digest !== undefined && input.digest === undefined) templateApplied.push('digest');
    if (tpl?.outputLimit !== undefined && input.outputLimit === undefined) templateApplied.push('outputLimit');
    if (tpl?.approval !== undefined) templateApplied.push('approval');
    if (tpl?.model !== undefined) templateApplied.push('model');
    return {
      ok: true,
      result: {
        requestId, conversationId: uuid, agentId: targetAgent,
        ...(ticketId !== undefined ? { ticketId } : {}),
        workspaceId: workspaceId ?? null,
        ...(workspaceId === undefined
          ? { workspaceNote: '未挂工作区——相对路径落 Agent 专用空间（files/' + targetAgent + '/）；开发类任务请 dispatch_task 带 workspace（或让路由模板声明 workspace）' }
          : {}),
        ...(tpl?.model !== undefined ? { model: tpl.model } : {}),
        ...(templateId !== undefined ? { template: templateId } : {}),
        ...(templateApplied.length > 0 ? { templateApplied } : {}),
        ...(digest !== undefined ? { digest } : {}),
        ...(outputLimit !== undefined ? { outputLimit } : {}),
      },
    };
  }

  // ---------------- send_reply / notify（§5.3 / §7.4） ----------------

  /** send_reply：锚定本源（来源三元组反查）——频控 maxRepliesPerPending + 内容红act（P3 简化为长度约束）
   * attachment（cr-1492 可选）：富媒体随发（同锚、同频控计数）——适配器不支持
   * 则富媒体降级为文本指引行，文本本体照发（fail-soft）。 */
  async replyToSource(inboundRequestId: string, text: string, attachment?: OutboundMedia): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (this.isToolMarkupText(text)) {
      return { ok: false, error: '内容是工具标记文本（模型试图调工具但未走工具通道）——不是给用户的消息，已拦截' };
    }
    const rec = this.table.get(inboundRequestId);
    if (rec === undefined) return { ok: false, error: '入站来源不存在：' + inboundRequestId };
    const rt = this.runtimes.get(rec.source.channel);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + rec.source.channel };
    const used = (this.replyCounts.get(inboundRequestId) ?? 0);
    if (used >= rt.cfg.maxRepliesPerPending) {
      return { ok: false, error: '本条任务的 send_reply 次数已达上限（' + rt.cfg.maxRepliesPerPending + '）——请把剩余内容并入终稿' };
    }
    const parts = splitText(plainify(this.outboundText(text)), rt.cfg.maxReplyChars);
    const ref = this.passiveRefOf(rec.source, rec.createdAt);
    let target: { rt: ChannelRuntime; openid: string } | undefined;
    try {
      target = await this.sendRouted(rt, rec.source.openid, parts, ref); // cr-1463：ok:false 也走此 catch；cr-1908 按出口路由
    } catch (err: unknown) {
      return { ok: false, error: '发送失败：' + (err instanceof Error ? err.message : String(err)) };
    }
    // cr-1449 逐片记账（同 sendOutbound 形态；出口 none 的出向只在此落卷——不发送）
    {
      let idx = 0;
      for (const part of parts) {
        idx++;
        void this.recordChannelOutbound(rt, target?.openid ?? rec.source.openid, part, inboundRequestId,
          { part: idx, parts: parts.length, fullLength: this.outboundText(text).length });
      }
    }
    this.replyCounts.set(inboundRequestId, used + 1);
    this.table.setReplyAnchor(inboundRequestId, text.trim());
    // cr-1492：附件随发（文本已达——附件失败不回滚文本，仅报错）
    // 出口 none = 附件同样无落点（cr-1908）；redirect 恒主动消息，不带来源通道的被动锚
    let media1492: string | undefined;
    if (attachment !== undefined) {
      media1492 = target === undefined
        ? '通道 ' + rt.cfg.id + ' 无出口（egress none），富媒体未发送'
        : await this.sendMediaWithNote(target.rt, target.openid, attachment, rt.egress.kind === 'redirect' ? undefined : ref);
    }
    // cr-1450：摘要 send_reply 出向成功 → digest 条目收口（用户已收到摘要）
    // cr-1500：在飞判断走表派生（notifiedAt 在场 = 通知已投未收口）
    if (this.table.get(inboundRequestId)?.notifiedAt !== undefined) {
      this.updateRowSent(inboundRequestId);
    }
    return { ok: true, result: { sent: parts.length, remaining: rt.cfg.maxRepliesPerPending - used - 1, ...(media1492 !== undefined ? { media: media1492 } : {}) } };
  }

  /**
   * 富媒体随发（cr-1492）：文本后跟一条 msg_type=7。适配器无 sendMedia 或
   * 发送失败 → 返回错误字符串（调用方已保证文本先达，不回滚——fail-soft）。
   * 记账不带分片键（富媒体单条，无 part 语义），payload 走 trigger 联查。
   */
  private async sendMediaWithNote(rt: ChannelRuntime, openid: string, media: OutboundMedia, ref: string | undefined): Promise<string | undefined> {
    if (rt.adapter.sendMedia === undefined) {
      return '通道 ' + rt.cfg.id + ' 不支持富媒体发送（适配器未实现 sendMedia）';
    }
    const mr = await rt.adapter.sendMedia(this.passiveRecipient(openid, ref), media, ref);
    if (!mr.ok) return mr.error ?? '富媒体发送失败';
    void this.recordChannelOutbound(rt, openid, '[' + media.kind + '] ' + media.url, 'media-' + issueRequestId());
    return undefined;
  }

  /** notify：显式 channel/openid，缺省按入站来源兜底；收件人须白名单成员
   * attachment（cr-1492 可选）：富媒体随发（同 replyToSource 语义）。 */
  async notifySend(input: { text: string; channel?: string; openid?: string; inboundRequestId?: string; attachment?: OutboundMedia }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    let channel = input.channel;
    let openid = input.openid;
    if ((channel === undefined || openid === undefined) && input.inboundRequestId !== undefined) {
      const rec = this.table.get(input.inboundRequestId);
      if (rec !== undefined) {
        const src = this.runtimes.get(rec.source.channel);
        if (src !== undefined && src.egress.kind === 'redirect') {
          // cr-1908：来源通道有 redirect 出口 → 兜底到出口收件人（来源 openid 在目标通道无意义）
          channel = channel ?? src.egress.channel;
          openid = openid ?? src.egress.openid;
        } else {
          channel = channel ?? rec.source.channel;
          openid = openid ?? rec.source.openid;
        }
      }
    }
    if (channel === undefined || openid === undefined) {
      return { ok: false, error: 'notify 需要 channel + openid（本 run 无入站来源可兜底）' };
    }
    const rt = this.runtimes.get(channel);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + channel };
    if (rt.egress.kind === 'none') {
      return { ok: false, error: '通道 ' + channel + ' 无出口（egress none）——请显式指定有出口的 channel + openid' };
    }
    // 白名单按实际发出通道判（cr-1908）：redirect 通道的收件人由配置定，在 egressTarget 校验
    if (rt.egress.kind === 'self' && !isAllowedSender(rt.cfg.allowFrom, { id: openid })) {
      return { ok: false, error: '收件人 ' + openid + ' 不在通道白名单（§6.1 fail-closed）' };
    }
    const parts = splitText(plainify(this.outboundText(input.text)), rt.cfg.maxReplyChars);
    let target: { rt: ChannelRuntime; openid: string } | undefined;
    try {
      target = await this.sendRouted(rt, openid, parts, undefined); // cr-1463：主动消息（notify 恒无被动锚）
    } catch (err: unknown) {
      return { ok: false, error: '发送失败：' + (err instanceof Error ? err.message : String(err)) };
    }
    // cr-1449 逐片记账（同 sendOutbound 形态）
    {
      let idx = 0;
      for (const part of parts) {
        idx++;
        void this.recordChannelOutbound(rt, target?.openid ?? openid, part,
          input.inboundRequestId ?? 'notify-' + issueRequestId(),
          { part: idx, parts: parts.length, fullLength: this.outboundText(input.text).length });
      }
    }
    // cr-1492：附件随发（文本已达——附件失败不回滚文本，仅报错）
    const media1492 = input.attachment !== undefined && target !== undefined
      ? await this.sendMediaWithNote(target.rt, target.openid, input.attachment, undefined)
      : undefined;
    return { ok: true, result: { sent: parts.length, ...(media1492 !== undefined ? { media: media1492 } : {}) } };
  }

  // ---------------- 诊断面（RPC / 工具共用） ----------------

  /** 票面读侧补执行者：派活条目带 agentId（注册表 meta；不可辨 = 不带） */
  private withDispatchAgents(t: Ticket): Record<string, unknown> {
    return {
      ...t,
      dispatches: t.dispatches.map((d) => {
        const agentId = agentOfConversation(this.dataRoot, d.conversationId);
        return agentId === null ? { ...d } : { ...d, agentId };
      }),
    };
  }

  /**
   * 判定会话索引（cr-1890 前台树读面 → cr-1899 全局一条）：恒 ≤ 1 条 { key:'global',
   * conversationId, agentId }——判定者取全局块；职位不可用 = 空（前台树只画通道根）。
   */
  private receptionIndex(): Array<Record<string, unknown>> {
    const r = this.reception;
    return r === undefined ? [] : [{ key: 'global', conversationId: r.conv, agentId: r.agentId }];
  }

  /** 通道索引（cr-1890 前台树根）：在场运行时通道 { id, adapter, running }（入口属性——判定者不在通道上，cr-1899） */
  private channelIndex(): Array<Record<string, unknown>> {
    return [...this.runtimes.values()].map((rt) => ({
      id: rt.cfg.id,
      adapter: rt.cfg.adapter,
      running: true,
    }));
  }

  /** 通道状态快照（inbound/list；receptionAgentId / receptionConversationId = 全局判定者 / 判定会话——读面兼容，cr-1899） */
  status(): Array<Record<string, unknown>> {
    return [...this.runtimes.values()].map((rt) => ({
      id: rt.cfg.id,
      adapter: rt.cfg.adapter,
      egress: egressText(rt.egress), // cr-1908：出口路由摘要（self / none / redirect → 通道:收件人）
      enabled: true,
      receptionAgentId: this.receptionOf().agentId,
      receptionConversationId: this.receptionConv,
      allowFrom: rt.cfg.allowFrom,
      // 本通道在飞数（cr-1413：此前 filter 恒真 → 多通道下各报全局数）
      pending: this.table.activeCount(rt.cfg.id),
    }));
  }

  /** 配对表快照（诊断） */
  pairings(): PairingRecord[] {
    return this.table.toJSON();
  }

  /** 任务票只读视图（dispatch_status 任务维度）：账停用 / 未知票 → undefined */
  ticketView(ticketId: string): Record<string, unknown> | undefined {
    const ticket = this.tickets?.get(ticketId);
    return ticket === undefined ? undefined : { ...ticket };
  }

  /** 按 requestId 反查（send_reply 工具锚定本源；P3 消费） */
  pairingOf(requestId: string): PairingRecord | undefined {
    return this.table.get(requestId);
  }

  /** 按需发送（inbound/send RPC——运营者直发不走判定 run；适配器级直发，不经出口路由——无 send 的适配器由 sendParts 拒绝，cr-1908） */

  async sendDirect(channelId: string, openid: string, text: string): Promise<{ ok: boolean; error?: string }> {
    const rt = this.runtimes.get(channelId);
    if (rt === undefined) return { ok: false, error: '通道未运行：' + channelId };
    const parts = splitText(plainify(this.outboundText(text)), rt.cfg.maxReplyChars);
    try {
      await this.sendParts(rt, openid, parts, undefined); // cr-1463
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 热重载某通道（inbound/reload RPC） */
  reloadChannel(channelId: string): { ok: boolean; error?: string } {
    const rt = this.runtimes.get(channelId);
    if (rt !== undefined) { this.stopChannel(rt); this.runtimes.delete(channelId); }
    this.reload();
    return this.runtimes.has(channelId) ? { ok: true } : { ok: false, error: '重载后通道未运行（检查配置与凭据）' };
  }
}
