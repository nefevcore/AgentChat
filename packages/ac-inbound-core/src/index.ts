// ============================================================
// ac-inbound-core —— 入向通道纯库（零 cordis 依赖）
//
// 设计正本：docs/design/platform/inbound-channel-plan.md
// 外部 IM 消息进入 AgentChat 的通道机制纯库——机制状态恒在宿主，
// 本库不含任何 cordis/IO：
//   · 通道契约 —— ChannelAdapter / InboundMessage
//   · 配对状态机 —— PairingTable：requestId 多任务并存；
//     run 绑定经 run-started 帧（conversationId + meta.requestId 命中）；
//     终稿配对 (conversationId, runId) 精确命中——未绑 run 的终稿不回发
//     （宁漏不误由结构保证，非时间戳启发式）；steer 并入随主同生共死；
//     awaiting_answer（ask/审批卡在途）；pending 关闭唯一条件 =
//     已绑 run 的 run/settled（判定终稿回发/判定 run 收束不关闭分派）
//   · 文本分片 —— splitText（换行优先切点）+ plainify（markdown 瘦身）
//   · 白名单 —— isAllowedSender（fail-closed：空 = 全拒）
//   · 退避策略计算 —— BackoffCalculator（READY/RESUMED 才
//     清零、限流显式长退避、连败熔断；只算等待时长，定时器在行）
// 装配行（适配器收发/判定投递/outbound 回程）在 ac-inbound-row；
// 配对表持久化在行（宿主数据根），本库只出 toJSON/fromJSON 面。
// ============================================================

// ============================================================
// 通道契约（适配器实现面；适配器是数据不是行）
// ============================================================

/** 出向收件人（来源三元组的 openid 落点） */
export interface Recipient {
  id: string;
  name?: string;
  /**
   * 被动回复序号：QQ 等平台按 (msg_id, msg_seq) 去重——同一
   * 入站消息的多次回复（已派活告知 / 分片 / 终稿）必须互不重号，重号即静默丢弃
   * （平台 2xx、零痕迹）。序号是平台侧去重事实，寿命 ≥ 被动锚窗口，由行侧配对表
   * 持久化供给（PairingTable.nextSeq）；适配器不得自持进程内计数——宿主重启即清零
   * 回 1，与重启前已发的序号撞键。缺席 = 行侧未供给（适配器兜底自算 / 主动消息）。
   */
  seq?: number;
}

/**
 * 作者类型（强度语义）：发言者是人还是机器。
 * 缺省（未标注）按人处理——存量适配器零改动、行为不变；事件源适配器把 CI /
 * 代码托管等机器作者映射到 'bot'。
 */
export type InboundAuthor = 'human' | 'bot';

/** 附件（图片为平台鉴权 URL + 有效期——下载转存在行侧 image.ts） */
export interface InboundAttachment {
  kind: 'image' | 'file';
  url: string;
  mime?: string;
}

/** 入站表情（结构化：QQ faceType/faceId + 解析名称；前端按 faceId 渲染 emoji/图） */
export interface InboundFace {
  faceType: number;
  faceId: string;
  name?: string;
}

/** 入站消息（纯图片消息 text 为空，勿以 text 判丢弃） */
export interface InboundMessage {
  /**
   * 通道身份。**由行按 cfg.id 归一**——适配器可填占位值，但不得
   * 据此假定通道 id（配对键 / 盘面过滤 / 账本定位全按行归一后的值）。
   */
  channel: string;
  from: Recipient;
  text: string;
  attachments?: InboundAttachment[];
  /** 结构化表情（与文本占位 [表情:名称] 并存；原始标记在 raw/通信账 rawContent 可回溯） */
  faces?: InboundFace[];
  msgId: string;
  at: number;
  /**
   * 群会话 id：在场 = 群消息（from = 群内发言者）。群会话语义
   * （g- 键、群内回发）未接通——行侧据此明确拒绝而非静默当私聊回复
   *（群 openid 发到 C2C 端点必失败，且语义错）。
   */
  groupId?: string;
  /**
   * 作者类型：'bot' = inferred 触发——行侧强度 Gate 只登记 observed 票、
   * 不起判定 run（机器作者不得命令判定）；缺省 / 'human' 照常判定。
   */
  author?: InboundAuthor;
  /**
   * 线程键（结构化直通）：适配器给的平台结构化关联键——
   * 话题 / 群帖 / PR / issue 的 id，不透明字符串（行与任务账不解其语义，只做相等比较）。
   * 同键的后续消息命中本 scope 已有的票即直通续投、不触发判定 run；
   * 无票照常判定，票诞生即继承该键。
   */
  thread?: string;
  raw?: unknown;
}

/** 适配器启动回调面 */
export interface ChannelStartOptions {
  onMessage(msg: InboundMessage): void;
  onFatal(code: number, reason: string): void;
  log(line: string): void;
}

/** 发送结果（失败不抛——由调用方决定重试/记日志） */
export interface SendResult {
  ok: boolean;
  error?: string;
  messageId?: string;
}

/**
 * 出向附件：摘要正文 + 文件卡片（「轰炸 vs 信息损失」的中间态——
 * 正文短摘要、全文走附件）。
 *
 * 两种来源（url 与 path 至少给一个）：
 *   · url  —— 可公开访问的 http(s) 地址，平台拉取转存；
 *   · path —— 本机文件绝对路径（行侧校验在数据根/已登记工作区根内后交给适配器，
 *             适配器读文件自行上传——解决「本地截图无法先放到公网」）。
 */
export interface OutboundMedia {
  /** 平台文件类型：'image' | 'video' | 'voice' | 'file'（任意格式文件卡片） */
  kind: 'image' | 'video' | 'voice' | 'file';
  /** 可公开访问的文件 URL（平台拉取转存）；与 path 二选一 */
  url?: string;
  /** 本机文件绝对路径（适配器读文件自行上传）；与 url 二选一 */
  path?: string;
  /** 文件名（可选；path 来源缺省取 basename） */
  filename?: string;
}

/** 平台协议契约（QQ 官方 bot / 微信 / … 实现，纯库形态） */
export interface ChannelAdapter {
  readonly id: string;
  start(opts: ChannelStartOptions): Promise<void>;
  /**
   * 出向发送（可选面）：无出向能力的适配器（事件源 / WebUI 运营者前台）不实现
   * ——行侧据此解析通道出口（缺省 none：出向只落通信卷，不发送）；要转送到别处由通道
   * 配置 `egress: { channel, openid }` 显式声明。实现了 send 的适配器缺省 self（回本通道来源 openid）。
   */
  send?(to: Recipient, text: string, msgRef?: string): Promise<SendResult>;
  /**
   * 富媒体发送（可选面）：不支持富媒体的适配器不实现——行侧
   * fail-soft 提示（缺特性按调用点既定策略降级，插槽-插头原则）。
   */
  sendMedia?(to: Recipient, media: OutboundMedia, msgRef?: string): Promise<SendResult>;
  stop(): void;
}

// ============================================================
// 配对状态机（requestId 多任务并存，终稿配对 (conversationId, runId)）
// ============================================================

/**
 * 配对状态：pending →（已绑 run 的 run/settled）→ settled →（分片发送后）→ sent；awaiting_answer = ask/审批卡在途；
 * expired = 超时（告知用户，可「继续」重查）；cancelled = 人撤回（任务账 stop 的配对侧协作——
 * 终态：收束帧不回发、不超时告知）。
 *
 * settled 陈述「终稿已配对、待回发 / 通知在飞」（与条目上的 settledAt 同源），和 run 收束词
 * completed（自然收束）不是一回事——两词同屏异义，读码易误判，故状态词命名避开 completed。
 * 盘面旧词由 fromJSON 兼容读。
 */
export type PairingStatus = 'pending' | 'awaiting_answer' | 'settled' | 'sent' | 'expired' | 'cancelled';

const PAIRING_STATUS_SET = new Set<string>(['pending', 'awaiting_answer', 'settled', 'sent', 'expired', 'cancelled']);
/** 盘面旧词（completed → settled）——只在反序列化处映射，留痕期（24h）内自然轮换 */
const LEGACY_PAIRING_STATUS: Readonly<Record<string, PairingStatus>> = { completed: 'settled' };
const ACTIVE_STATUSES = new Set<PairingStatus>(['pending', 'awaiting_answer']);
/** 状态次序（steer 级联用）：在飞 1 → settled 2 → 终态 3 */
const STEER_RANK: Record<PairingStatus, number> = { pending: 1, awaiting_answer: 1, settled: 2, sent: 3, expired: 3, cancelled: 3 };

/** 来源三元组（outbound 回程路由键）：channel + openid + msgRef（被动回复锚） */
export interface SourceTriple {
  channel: string;
  openid: string;
  msgRef?: string;
}

/** 配对表条目（宿主数据根、通道行私有持久化；判定历史 = dispatchNote 随表不随判定 Agent） */
export interface PairingRecord {
  readonly requestId: string;
  source: SourceTriple;
  conversationId: string;
  /** run-started 帧（conversationId 命中 + meta.requestId 命中）回传后填入；steer 形态恒空 */
  runId?: string;
  status: PairingStatus;
  /** steer 并入的主 pending（continue+steer 形态；不独立关闭，随主同生共死） */
  mergedInto?: string;
  /** 登记时覆写缺省超时（判定 pending 用 receptionTimeoutMs，分派用 pendingTimeoutMs） */
  timeoutMs?: number;
  /** 判定摘要（分派依据——判定 Agent 换人后的连续性供给） */
  dispatchNote?: string;
  /**
   * 摘要出口（digest）：分派时判定者声明——worker 终稿不直接回发
   * 用户，先回判定会话产出 IM 摘要（长报告防碎片轰炸/平台限频）。
   */
  digest?: boolean;
  /** worker 终稿正文（settleRun 落行——两级超时的 undelivered 原文唯一来源） */
  text?: string;
  createdAt: number;
  settledAt?: number;
  sentAt?: number;
  expiredAt?: number;
  /**
   * 未送达的出向：终稿/告知分片被平台拒收后留在条目上的
   * 「待补发」事实——正文 + 拒收原因 + 时刻 + 重试状态。补发时机两路：
   * 定时扫描按指数退避自动重试（PASSIVE_WINDOW_MS 内复用原 msg_id），
   * 该用户下一条入站消息到达时也用其新鲜 msgRef 兜底补发；成功即清。
   * 补发前它是「用户零回复」的唯一可查证据（配对表 status=settled
   * 看不出原因，拒收也不止一行 warn 日志）。
   */
  undelivered?: UndeliveredRecord;
  // 通知在飞锚（最小登记）。成员资格可派生（status=settled ∧
  // 无 sentAt ∧ 无 undelivered ∧ notifiedAt 在场），但投出时刻与通知 run 的
  // 键值对是「存活/在途」事实——纯计算判不出编排方存活，登记补空隙。
  // notifiedAt 同时是两级超时（sweepDigesting 10 分钟）的计时锚——durable 后
  // 重启不清零，跨重启继续走兜底。
  notifiedAt?: number;
  /** 通知信封开出的 run id（flushDigest 按 run 精确对账——防跨条目复制） */
  notifiedRun?: string;
  /** 最近一次 reply 的文本锚（落行：终稿/reply 去重跨重启生效——内存态丢失即重复可发） */
  lastReplyText?: string;
  /**
   * 所属任务票（关联键）：dispatch 行内登记后原样留存——取消时按它
   * 定位派活（配对表不读任务账字段，任务账经 revoked requestId 回查本表）。
   */
  ticketId?: string;
  /**
   * 驱动本条目的信封 requestId——结构命中键：
   *   · 派活条目：壳侧队列条目 id = 'req:' + 本键、runId = 'run-' + 本键——取消作废
   *     未起派活时据此定位 next-turn 队列条目（run 未起时配对表尚无 runId）；
   *   · 判定条目：驱动它的判定投递信封（合并批的每条入站条目落同一个信封 id）。
   * run-end 行带驱动信封 id——run-started / 收束两帧都丢时，对账补结与收束兜底
   * （bindUnstarted）按本键结构命中未绑的待飞条目，不等配对超时。
   */
  dispatchEnvelopeId?: string;
  /** 人撤回时刻（cancelled 终态的时间锚——裁剪与诊断用） */
  cancelledAt?: number;
  /** 触发它的入站消息的线程键：dispatch 登记时原样抄进票面（票诞生即继承）；行内续投 / 诊断用 */
  thread?: string;
}

/**
 * 配对表落盘形态：记录快照 + 被动回复序号表。toJSON 仍是纯记录数组
 * （盘面 / 诊断面消费方零改动）；fromJSON 兼容读裸记录数组（无序号表的形态）。
 */
export interface PairingTablePersist {
  records: PairingRecord[];
  seqs: Array<{ msgRef: string; seq: number; at: number }>;
}

/** dispatch / 判定投递的登记入参 */
export interface RegisterPairingInput {
  requestId: string;
  source: SourceTriple;
  conversationId: string;
  mergedInto?: string;
  timeoutMs?: number;
  dispatchNote?: string;
  digest?: boolean;
  ticketId?: string;
  dispatchEnvelopeId?: string;
  thread?: string;
}

/** run 帧最小面（(conversationId, runId) 是终稿配对键） */
export interface RunFrame {
  conversationId: string;
  runId: string;
}

/** run-started 帧：透传投递 meta 的 requestId（绑定键） */
export interface RunStartedFrame extends RunFrame {
  requestId: string;
}

/** run/settled 帧：text 随帧（缺席 = 重拉权威）；配对靠已绑 runId（未绑条目的兜底绑定见 bindUnstarted） */
export interface RunSettledFrame extends RunFrame {
  text: string;
}

/** 终稿命中产物：行据此经 outbound 回程路由发送 */
export interface SettleOutcome {
  requestId: string;
  /** 随主一并关闭的 steer 并入 pending */
  steerClosed: string[];
  /** 回程路由依据（dispatch 登记时的来源三元组；目标会话不知来源存在） */
  source: SourceTriple;
  /** 终稿文本（原样） */
  text: string;
  /** text 非空白才回发（判定终稿无事可报） */
  send: boolean;
  /** 摘要出口：digest 分派的终稿不直接回发，交判定会话产出摘要 */
  digest?: boolean;
  /**
   * 合并投递批次的其余条目：一次判定 run 处理 N 条入向消息时，
   * 全部 N 条 pending 随同一终稿收口（不能只关主条目——余下会挂到超时，
   * 变成「判完仍显示在飞」）。
   */
  batchClosed?: string[];
}

/** 未送达出向记录（正文始终是原始正文，不含补发前缀） */
export interface UndeliveredRecord {
  text: string;
  error: string;
  /** 首次失败时刻（补发文案「原回复 HH:MM」与退避起点） */
  at: number;
  /** 已自动重试次数（首败记 0；每次补发再败 +1） */
  attempts: number;
  /** 下次允许自动重试时刻（ms） */
  nextAttemptAt: number;
  /** 不可再自动重试（永久拒收 / 达重试上限 / 已过被动窗）——入站兜底仍可试 */
  terminal?: boolean;
  /** 多片发送已成功片数（重试从该片续发，不重发已送达片） */
  partsSent?: number;
}

/** 自动补发指数退避（ms）：5s → 15s → 45s → 2min → 5min → 10min */
export const UNDELIVERED_BACKOFF_MS: readonly number[] = [5_000, 15_000, 45_000, 120_000, 300_000, 600_000];
/** 最大自动重试次数（达上限标 terminal，入站兜底仍可试） */
export const UNDELIVERED_MAX_ATTEMPTS = UNDELIVERED_BACKOFF_MS.length;

/** 平台明确永久拒收的错误（重试同一 msg_id 无意义）——400 过期/非法参数、403 拒绝 */
export function isUndeliveredTerminalError(error: string): boolean {
  return /\b400\b[^\n]*(expired|invalid|msg.?id|param|unsupported)|^sendC2C 400 msg id expired/i.test(error)
    || /\b403\b/.test(error);
}

/** 超时产物：行据此告知用户（可「继续」重查） */
export interface ExpiredOutcome {
  requestId: string;
  steerClosed: string[];
  source: SourceTriple;
  /** 该条目所属会话（行据它以区分判定超时/分派超时——文案不同） */
  conversationId: string;
}

/** 判定输入面：pending 表快照（哪些分派在飞、各落哪个会话） */
export interface PendingSummary {
  requestId: string;
  conversationId: string;
  /** 来源通道（全局判定会话：判定输入全通道，行带通道标签；跨源不并批判据） */
  channel: string;
  status: PairingStatus;
  createdAt: number;
  dispatchNote?: string;
  /** 已绑 run（judgeDeliveryOf 判「判定 run 真在飞」）——缺席 = 未绑（刚投出 / 已收束待 reply） */
  runId?: string;
}

function snapshotOf(record: PairingRecord): PairingRecord {
  return {
    ...record,
    source: { ...record.source },
    ...(record.undelivered !== undefined ? { undelivered: { ...record.undelivered } } : {}),
  };
}

export class PairingTable {
  private readonly records = new Map<string, PairingRecord>();
  /** 被动回复序号表：msgRef → 已分配最大 seq + 末次分配时刻；随表落盘，宿主重启不清零 */
  private readonly seqs = new Map<string, { seq: number; at: number }>();
  private readonly now: () => number;

  /** now：时钟注入（单测定点；行用缺省墙钟） */
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** dispatch / 判定投递登记（主键重复 fail-loud；steer 并入目标校验） */
  register(input: RegisterPairingInput): PairingRecord {
    if (this.records.has(input.requestId)) {
      throw new Error('配对登记重复主键：' + input.requestId);
    }
    if (input.mergedInto !== undefined) {
      const host = this.records.get(input.mergedInto);
      if (host === undefined) throw new Error('steer 并入目标不存在：' + input.mergedInto);
      if (host.mergedInto !== undefined) throw new Error('steer 并入不链式（仅一层）：' + input.requestId);
      if (host.conversationId !== input.conversationId) throw new Error('steer 并入目标会话不一致：' + input.requestId);
      if (!ACTIVE_STATUSES.has(host.status)) throw new Error('steer 并入目标已终态（' + host.status + '）：' + input.requestId);
    }
    const record: PairingRecord = {
      requestId: input.requestId,
      source: { ...input.source },
      conversationId: input.conversationId,
      status: 'pending',
      createdAt: this.now(),
    };
    if (input.mergedInto !== undefined) record.mergedInto = input.mergedInto;
    if (input.timeoutMs !== undefined) record.timeoutMs = input.timeoutMs;
    if (input.dispatchNote !== undefined) record.dispatchNote = input.dispatchNote;
    if (input.digest === true) record.digest = true;
    if (input.ticketId !== undefined) record.ticketId = input.ticketId;
    if (input.dispatchEnvelopeId !== undefined) record.dispatchEnvelopeId = input.dispatchEnvelopeId;
    if (input.thread !== undefined) record.thread = input.thread;
    this.records.set(record.requestId, record);
    return snapshotOf(record);
  }

  /**
   * 驱动信封回填（判定条目）：判定投递的信封 id 投递时才知道（合并批共享一个信封，
   * 入站条目却逐条登记）——投出前把本批每条待飞条目的 dispatchEnvelopeId 回填为实际信封 id。
   * 已非待飞（投出前已被收口 / 撤回）的不改。返回回填的条数。
   */
  markEnvelope(requestIds: readonly string[], envelopeId: string): number {
    let marked = 0;
    for (const requestId of requestIds) {
      const record = this.records.get(requestId);
      if (record === undefined || !ACTIVE_STATUSES.has(record.status)) continue;
      record.dispatchEnvelopeId = envelopeId;
      marked += 1;
    }
    return marked;
  }

  /**
   * run 绑定步（run-started 帧）：conversationId 命中 + meta.requestId
   * 命中才填 runId。未知键 / 会话不一致 / steer 形态（恒空）/ 已绑
   * （幂等不覆盖）/ 非待飞态 → false 不绑——绑定前竞态窗内的外来 run
   * 不携带该键即不绑。
   */
  bindRun(frame: RunStartedFrame): boolean {
    const record = this.records.get(frame.requestId);
    if (record === undefined) return false;
    if (record.conversationId !== frame.conversationId) return false;
    if (record.mergedInto !== undefined) return false;
    if (record.runId !== undefined) return false;
    if (record.status !== 'pending') return false;
    record.runId = frame.runId;
    return true;
  }

  /**
   * 收束兜底绑定：起跑前拦截（veto）不发 run-started 帧——派活条目绑不上
   * run，终稿配对与任务账的 (conversationId, runId) 索引都查不到，不补绑就只能等配对超时。
   * 收束帧带驱动信封 id（run-end 行 envelopeId）时按它补绑「未绑的待飞条目」
   * （派活条目 / 判定条目——两类条目都落 dispatchEnvelopeId），返回补绑的条目。
   * 命中键 = 条目的 dispatchEnvelopeId 与信封 id 精确相等 + 会话一致
   * （结构命中，非启发式：只有该信封驱动的 run 才带这个 id）；其余守卫与 bindRun 同款
   * （steer 并入 / 已绑 / 非待飞 → 不绑）。常规路径（run-started 已绑）恒空。
   */
  bindUnstarted(conversationId: string, runId: string, envelopeIds: readonly string[]): PairingRecord[] {
    const wanted = new Set(envelopeIds);
    const out: PairingRecord[] = [];
    for (const record of this.records.values()) {
      if (record.dispatchEnvelopeId === undefined || !wanted.has(record.dispatchEnvelopeId)) continue;
      if (this.bindRun({ conversationId, requestId: record.requestId, runId })) out.push(snapshotOf(record));
    }
    return out;
  }

  /**
   * 终稿事件（run/settled）：只按 (conversationId, runId) 精确命中已绑
   * pending——未绑 run 的终稿（WebUI 直聊/timer/多源同会话外来 run）
   * 返回 null 静默忽略。pending 关闭唯一条件即此步；判定终稿回发/
   * 判定 run 收束不关闭分派（关闭解耦）。
   */
  settleRun(frame: RunSettledFrame): SettleOutcome | null {
    const record = this.findByRun(frame.conversationId, frame.runId);
    if (record === undefined) return null;
    const at = this.now();
    record.status = 'settled';
    record.settledAt = at;
    record.text = frame.text; // 终稿正文落行（undelivered 原文/sweep 单源）
    // 批次收口：同 runId 的其余条目一并 settled（它们与本条由同一次
    // 合并投递产生、经同一 run 判定——不关会挂到超时，用户看到「判完还在飞」）
    const batchClosed: string[] = [];
    for (const other of this.records.values()) {
      if (other.requestId === record.requestId) continue;
      if (other.runId !== frame.runId) continue;
      if (other.conversationId !== frame.conversationId) continue;
      if (other.status === 'settled' || other.status === 'expired') continue;
      other.status = 'settled';
      other.settledAt = at;
      batchClosed.push(other.requestId);
    }
    return {
      requestId: record.requestId,
      steerClosed: this.cascade(record.requestId, 'settled', 'settledAt', at),
      ...(batchClosed.length > 0 ? { batchClosed } : {}),
      source: { ...record.source },
      text: frame.text,
      send: frame.text.trim().length > 0,
      ...(record.digest === true ? { digest: true } : {}),
    };
  }

  /** 目标 run 命中 ask/approval → awaiting_answer（问题/审批卡经通道转发） */
  markAwaitingAnswer(frame: RunFrame): boolean {
    const record = this.findByRun(frame.conversationId, frame.runId);
    if (record === undefined || record.status !== 'pending') return false;
    record.status = 'awaiting_answer';
    return true;
  }

  /** 用户回复经 interaction/reply 回投 → 续走 pending */
  resumePending(requestId: string): boolean {
    const record = this.records.get(requestId);
    if (record === undefined || record.status !== 'awaiting_answer') return false;
    record.status = 'pending';
    return true;
  }

  /**
   * 人撤回（任务账 stop 的配对侧协作）：在飞条目 → cancelled（终态：收束帧不回发、
   * 不超时告知）；steer 并入条目随主级联，返回一并 cancelled 的键。非在飞 → []（幂等）。
   */
  cancel(requestId: string): string[] {
    const record = this.records.get(requestId);
    if (record === undefined || !ACTIVE_STATUSES.has(record.status)) return [];
    const at = this.now();
    record.status = 'cancelled';
    record.cancelledAt = at;
    return this.cascade(requestId, 'cancelled', 'cancelledAt', at);
  }

  /** settled →（分片发送完成后）sent；级联 steer 并入条目，返回一并 sent 的键 */
  markSent(requestId: string): string[] {
    const record = this.records.get(requestId);
    if (record === undefined || record.status !== 'settled') return [];
    const at = this.now();
    record.status = 'sent';
    record.sentAt = at;
    return this.cascade(requestId, 'sent', 'sentAt', at);
  }

  /**
   * 未送达登记：终稿/告知分片被平台拒收 → 正文与原因留在条目上
   * （status 不动：settled/expired 各自语义不变；「有没有送达」由本字段
   * 单独承载——审计不必从 settled 猜）。幂等覆盖：重试再败保留首败
   * 时刻与原始正文，attempts+1 并按指数退避排下次时刻；达上限或永久
   * 拒收标 terminal。
   */
  markUndelivered(requestId: string, text: string, error: string, opts: { partsSent?: number; terminal?: boolean } = {}): void {
    const record = this.records.get(requestId);
    if (record === undefined) return;
    const at = this.now();
    const prev = record.undelivered;
    const attempts = prev === undefined ? 0 : prev.attempts + 1;
    const delay = UNDELIVERED_BACKOFF_MS[Math.min(attempts, UNDELIVERED_BACKOFF_MS.length - 1)] ?? 600_000;
    const terminal = opts.terminal === true || prev?.terminal === true
      || attempts >= UNDELIVERED_MAX_ATTEMPTS || isUndeliveredTerminalError(error);
    const partsSent = opts.partsSent ?? prev?.partsSent;
    record.undelivered = {
      text: prev?.text ?? text,
      error,
      at: prev?.at ?? at,
      attempts,
      nextAttemptAt: at + delay,
      ...(partsSent !== undefined && partsSent > 0 ? { partsSent } : {}),
      ...(terminal ? { terminal: true } : {}),
    };
  }

  /** 标记未送达记录不可再自动重试（出被动窗等；入站兜底仍可试） */
  markUndeliveredTerminal(requestId: string): void {
    const record = this.records.get(requestId);
    if (record === undefined || record.undelivered === undefined) return;
    record.undelivered = { ...record.undelivered, terminal: true };
  }

  /** 到点的未送达条目（自动重试扫描用）：未 terminal 且 nextAttemptAt ≤ now，先积压先发 */
  dueUndelivered(now: number): PairingRecord[] {
    const out: PairingRecord[] = [];
    for (const record of this.records.values()) {
      const und = record.undelivered;
      if (und === undefined || und.terminal === true) continue;
      if (und.nextAttemptAt > now) continue;
      out.push(snapshotOf(record));
    }
    return out.sort((a, b) => a.undelivered!.at - b.undelivered!.at);
  }

  /** 全部未送达条目（含 terminal；诊断 / 入站兜底用） */
  allUndelivered(): PairingRecord[] {
    const out: PairingRecord[] = [];
    for (const record of this.records.values()) {
      if (record.undelivered !== undefined) out.push(snapshotOf(record));
    }
    return out.sort((a, b) => a.undelivered!.at - b.undelivered!.at);
  }

  /** 补发成功 → 清未送达事实（送达后条目即「已送达」，原因已无意义） */
  clearUndelivered(requestId: string): void {
    const record = this.records.get(requestId);
    if (record !== undefined) delete record.undelivered;
  }

  /** 某来源（通道 + openid）名下的未送达条目，按登记时刻升序（先积压先补发） */
  undeliveredFor(channel: string, openid: string): PairingRecord[] {
    return [...this.records.values()]
      .filter((r) => r.undelivered !== undefined && r.source.channel === channel && r.source.openid === openid)
      .sort((a, b) => (a.undelivered!.at - b.undelivered!.at));
  }

  /**
   * 超时扫描（行内定时器驱动，缺省 pendingTimeoutMs；记录级 timeoutMs
   * 覆写——判定 pending 用 receptionTimeoutMs）。steer 形态不独立过期，
   * 随主一起 expired；expired 后迟到终稿不回发（宁漏不误）。
   */
  expire(defaultTimeoutMs: number): ExpiredOutcome[] {
    const at = this.now();
    const out: ExpiredOutcome[] = [];
    for (const record of this.records.values()) {
      if (record.mergedInto !== undefined) continue;
      if (!ACTIVE_STATUSES.has(record.status)) continue;
      if (at - record.createdAt <= (record.timeoutMs ?? defaultTimeoutMs)) continue;
      record.status = 'expired';
      record.expiredAt = at;
      out.push({
        requestId: record.requestId,
        steerClosed: this.cascade(record.requestId, 'expired', 'expiredAt', at),
        source: { ...record.source },
        conversationId: record.conversationId,
      });
    }
    return out;
  }

  /**
   * 判定输入：pending 表快照（在飞分派 + 各落哪个会话）。
   * channel 在场即只取该通道条目（通道停用终结面）；缺席 = 全通道——判定会话
   * 全局一条，判定者统管全部入口的在飞任务，行带 channel 供标签。
   */
  pendingSummary(channel?: string): PendingSummary[] {
    return [...this.records.values()]
      .filter((r) => ACTIVE_STATUSES.has(r.status))
      .filter((r) => channel === undefined || r.source.channel === channel)
      .map((r) => ({
        requestId: r.requestId,
        conversationId: r.conversationId,
        channel: r.source.channel,
        status: r.status,
        createdAt: r.createdAt,
        ...(r.dispatchNote !== undefined ? { dispatchNote: r.dispatchNote } : {}),
        // 判定投递判据要分「pending 判定条目」与「判定 run 真在飞」（已绑 run）
        ...(r.runId !== undefined ? { runId: r.runId } : {}),
      }));
  }

  /**
   * 按通道终结全部在飞条目（通道停用/重载时用）。返回终结的 requestId。
   * 与 expire() 区别：不受超时约束，是通道停用/重载时的管理性收束。
   */
  expireChannel(channel: string): string[] {
    const at = this.now();
    const out: string[] = [];
    for (const record of this.records.values()) {
      if (record.source.channel !== channel) continue;
      if (!ACTIVE_STATUSES.has(record.status)) continue;
      if (record.mergedInto !== undefined) continue; // steer 并入随主级联（与 expire 同契约）
      record.status = 'expired';
      record.expiredAt = at;
      out.push(record.requestId, ...this.cascade(record.requestId, 'expired', 'expiredAt', at));
    }
    return out;
  }

  /**
   * 在飞条目计数（pending / awaiting_answer）。可按通道过滤——多通道
   * 诊断面每通道报自己的在飞数。
   */
  activeCount(channel?: string): number {
    let n = 0;
    for (const record of this.records.values()) {
      if (!ACTIVE_STATUSES.has(record.status)) continue;
      if (channel !== undefined && record.source.channel !== channel) continue;
      n += 1;
    }
    return n;
  }

  /** 按会话键找最近的在飞条目（交互转发/诊断用——取 createdAt 最新） */
  byConversation(conversationId: string): PairingRecord | undefined {
    let hit: PairingRecord | undefined;
    for (const record of this.records.values()) {
      if (record.conversationId !== conversationId) continue;
      if (!ACTIVE_STATUSES.has(record.status)) continue;
      if (hit === undefined || record.createdAt > hit.createdAt) hit = record;
    }
    return hit === undefined ? undefined : snapshotOf(hit);
  }

  get(requestId: string): PairingRecord | undefined {
    const record = this.records.get(requestId);
    return record === undefined ? undefined : snapshotOf(record);
  }

  /**
   * 通知在飞集合（派生）：status=settled ∧ 无 sentAt ∧ 无
   * undelivered ∧ notifiedAt 在场——成员资格恒可从盘面重建（表即真相源，
   * 进程重启零恢复代码），不另设内存集合。
   */
  digestingFor(): PairingRecord[] {
    const out: PairingRecord[] = [];
    for (const record of this.records.values()) {
      if (record.status !== 'settled' || record.sentAt !== undefined) continue;
      if (record.undelivered !== undefined || record.notifiedAt === undefined) continue;
      out.push(snapshotOf(record));
    }
    return out;
  }

  /** 通知投出登记：notifiedAt=计时锚（两级超时 durable 不清零），notifiedRun=对账键 */
  markNotified(requestId: string, at: number): boolean {
    const record = this.records.get(requestId);
    if (record === undefined || record.status !== 'settled') return false;
    record.notifiedAt = at;
    return true;
  }

  /** 通知 run 回记：通知信封投出时 runId 不可知——判定壳 run-started 帧
   *  带 meta.inboundRequestId 回传时记，作 flushDigest 对账键（通知 run 唯一归属）。 */
  markNotifiedRun(requestId: string, run: string): void {
    const record = this.records.get(requestId);
    if (record === undefined) return;
    record.notifiedRun = run;
  }

  /** 通知 run 收口：找「通知在飞 ∧ notifiedRun 匹配」的条目。runId 全局唯一，
   *  无需 conv 过滤（条目挂 worker conv，通知 run 开在判定 conv——按 conv 滤恒不命中）。 */
  notifyHit(runKey: string): PairingRecord | undefined {
    for (const record of this.records.values()) {
      if (record.status !== 'settled' || record.sentAt !== undefined) continue;
      if (record.undelivered !== undefined || record.notifiedAt === undefined) continue;
      if (record.notifiedRun === runKey) return snapshotOf(record);
    }
    return undefined;
  }

  /** 通知收口（reply 命中 / run 直答 / 两级超时终态）：清 notified 锚（成员资格随之消失） */
  settleNotified(requestId: string): void {
    const record = this.records.get(requestId);
    if (record === undefined) return;
    delete record.notifiedAt;
    delete record.notifiedRun;
  }

  /** reply 文本锚（落行：终稿/reply 去重跨重启生效） */
  setReplyAnchor(requestId: string, text: string): void {
    const record = this.records.get(requestId);
    if (record !== undefined) record.lastReplyText = text;
  }

  /** 终态清锚（sent/undelivered 时随 updateRowSent/markUndelivered 调用） */
  clearReplyAnchor(requestId: string): void {
    const record = this.records.get(requestId);
    if (record !== undefined) delete record.lastReplyText;
  }

  /**
   * 按终态时效裁剪：终态条目（settled/sent/expired）超过 ttlMs
   * 即删——诊断面留痕够用，不无限累积（每条含来源三元组/会话键/任务描述，
   * 长期留存既膨胀又是隐私面）。在飞条目恒不裁。返回删除条数。
   * 带 undelivered 的条目同样不裁——它们是「待补发事实」，裁掉
   * = 补发机会随之消失（用户长期不发消息后回来，积压回复本应送达）。
   */
  prune(ttlMs: number): number {
    const at = this.now();
    let removed = 0;
    for (const [id, record] of [...this.records]) {
      if (ACTIVE_STATUSES.has(record.status) || record.undelivered !== undefined) continue;
      const endedAt = record.sentAt ?? record.expiredAt ?? record.settledAt ?? record.cancelledAt ?? record.createdAt;
      if (at - endedAt <= ttlMs) continue;
      this.records.delete(id);
      removed += 1;
    }
    return removed;
  }

  /**
   * 被动回复序号分配：同 msgRef 下已分配的最大序号 + 1。
   * 平台按 (msg_id, msg_seq) 去重——同号静默丢弃（2xx 零痕迹）；序号寿命 ≥ 被动锚
   * 窗口，故住表随盘持久化，不归适配器进程内存（进程内 Map 宿主重启即清零 →
   * 派活终稿与已发出的「已派活」告知同号被丢，整条丢失）。
   * 调用方分配即落盘：发送中途崩溃 / 优雅重启不得让已投出的序号被复用。
   */
  nextSeq(msgRef: string): number {
    const next = (this.seqs.get(msgRef)?.seq ?? 0) + 1;
    this.seqs.set(msgRef, { seq: next, at: this.now() });
    return next;
  }

  /** 序号表裁剪：末次分配距今超 ttlMs 的 msgRef 删除——超被动窗的锚已无被动回复，序号随之失效。返回删除条数 */
  pruneSeqs(ttlMs: number): number {
    const at = this.now();
    let removed = 0;
    for (const [ref, entry] of [...this.seqs]) {
      if (at - entry.at <= ttlMs) continue;
      this.seqs.delete(ref);
      removed += 1;
    }
    return removed;
  }

  toJSON(): PairingRecord[] {
    return [...this.records.values()].map(snapshotOf);
  }

  /** 落盘形态：记录 + 被动序号表——行侧 persist 写它，fromJSON 读它 */
  toPersist(): PairingTablePersist {
    return {
      records: this.toJSON(),
      seqs: [...this.seqs].map(([msgRef, s]) => ({ msgRef, seq: s.seq, at: s.at })),
    };
  }

  static fromJSON(data: unknown, now: () => number = Date.now): PairingTable {
    // 兼容两种落盘形态：裸记录数组与 toPersist 的 { records, seqs }
    const persist = data !== null && typeof data === 'object' && Array.isArray((data as { records?: unknown }).records)
      ? data as Partial<PairingTablePersist>
      : undefined;
    const rawRecords: unknown = persist?.records ?? data;
    if (!Array.isArray(rawRecords)) throw new Error('配对表反序列化失败：载荷非数组');
    const table = new PairingTable(now);
    for (const raw of rawRecords) {
      if (typeof raw !== 'object' || raw === null) throw new Error('配对表反序列化失败：条目非对象');
      const r = raw as Record<string, unknown>;
      if (typeof r.requestId !== 'string' || typeof r.conversationId !== 'string') {
        throw new Error('配对表反序列化失败：主键/会话键缺失');
      }
      const src = r.source as Partial<SourceTriple> | undefined;
      if (src === undefined || typeof src.channel !== 'string' || typeof src.openid !== 'string') {
        throw new Error('配对表反序列化失败：来源三元组缺失（' + r.requestId + '）');
      }
      // 旧词兼容读（completed → settled）——升级时在飞条目不因换名整表载入失败
      const rawStatus = r.status;
      const status = typeof rawStatus === 'string' ? (LEGACY_PAIRING_STATUS[rawStatus] ?? rawStatus) : rawStatus;
      if (typeof status !== 'string' || !PAIRING_STATUS_SET.has(status)) {
        throw new Error('配对表反序列化失败：未知状态 ' + String(status));
      }
      if (table.records.has(r.requestId)) throw new Error('配对表反序列化失败：重复主键 ' + r.requestId);
      const record: PairingRecord = {
        requestId: r.requestId,
        source: { channel: src.channel, openid: src.openid },
        conversationId: r.conversationId,
        status: status as PairingStatus,
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : now(),
      };
      if (typeof src.msgRef === 'string') record.source.msgRef = src.msgRef;
      if (typeof r.runId === 'string') record.runId = r.runId;
      if (typeof r.mergedInto === 'string') record.mergedInto = r.mergedInto;
      if (typeof r.timeoutMs === 'number') record.timeoutMs = r.timeoutMs;
      if (typeof r.dispatchNote === 'string') record.dispatchNote = r.dispatchNote;
      // digest 随表持久化（漏恢复则宿主在「分派 → worker 终稿」间重启后
      // 摘要分派静默退直发 → 碎片轰炸）
      if (r.digest === true) record.digest = true;
      if (typeof r.settledAt === 'number') record.settledAt = r.settledAt;
      if (typeof r.sentAt === 'number') record.sentAt = r.sentAt;
      if (typeof r.expiredAt === 'number') record.expiredAt = r.expiredAt;
      // 未送达出向随表持久化（重启不丢待补发事实与重试计数）
      const undel = r.undelivered as Partial<UndeliveredRecord> | undefined;
      if (undel !== undefined
        && typeof undel.text === 'string' && typeof undel.error === 'string' && typeof undel.at === 'number') {
        const attempts = typeof undel.attempts === 'number' && undel.attempts >= 0 ? Math.floor(undel.attempts) : 0;
        const nextAttemptAt = typeof undel.nextAttemptAt === 'number'
          ? undel.nextAttemptAt
          : undel.at + (UNDELIVERED_BACKOFF_MS[0] ?? 5_000);
        record.undelivered = {
          text: undel.text,
          error: undel.error,
          at: undel.at,
          attempts,
          nextAttemptAt,
          ...(typeof undel.partsSent === 'number' && undel.partsSent > 0 ? { partsSent: Math.floor(undel.partsSent) } : {}),
          ...(undel.terminal === true ? { terminal: true } : {}),
        };
      }
      // 通知在飞锚随表持久化（重启不清零——两级超时跨重启继续走）
      if (typeof r.notifiedAt === 'number') record.notifiedAt = r.notifiedAt;
      if (typeof r.notifiedRun === 'string') record.notifiedRun = r.notifiedRun;
      if (typeof r.lastReplyText === 'string') record.lastReplyText = r.lastReplyText;
      // 任务账关联键 / 派活信封 id / 撤回锚随表持久化（重启后取消协作仍能定位队列条目）
      if (typeof r.ticketId === 'string') record.ticketId = r.ticketId;
      if (typeof r.dispatchEnvelopeId === 'string') record.dispatchEnvelopeId = r.dispatchEnvelopeId;
      if (typeof r.cancelledAt === 'number') record.cancelledAt = r.cancelledAt;
      // 线程键随表持久化（判定者 dispatch 时票面要继承它）
      if (typeof r.thread === 'string') record.thread = r.thread;
      table.records.set(record.requestId, record);
    }
    // 被动序号表随表恢复（裸记录数组无 seqs 段 = 空表）
    for (const s of persist?.seqs ?? []) {
      if (typeof s.msgRef === 'string' && typeof s.seq === 'number' && typeof s.at === 'number') {
        table.seqs.set(s.msgRef, { seq: s.seq, at: s.at });
      }
    }
    return table;
  }

  /** 按 (conversationId, runId) 找在飞（pending/awaiting_answer）的已绑记录 */
  private findByRun(conversationId: string, runId: string): PairingRecord | undefined {
    for (const record of this.records.values()) {
      if (
        record.runId === runId &&
        record.conversationId === conversationId &&
        ACTIVE_STATUSES.has(record.status)
      ) {
        return record;
      }
    }
    return undefined;
  }

  /** steer 并入条目随主同生共死——级联按状态次序（子可落后主一步，不滞留主的既往态） */
  private cascade(requestId: string, status: PairingStatus, atField: 'settledAt' | 'sentAt' | 'expiredAt' | 'cancelledAt', at: number): string[] {
    const closed: string[] = [];
    for (const record of this.records.values()) {
      if (record.mergedInto === requestId && STEER_RANK[record.status] < STEER_RANK[status]) {
        record.status = status;
        record[atField] = at;
        closed.push(record.requestId);
      }
    }
    return closed;
  }
}

// ============================================================
// 文本分片（bridge.mjs 移植——QQ 桥接形态）
// ============================================================

// 反引号以 fromCharCode 表达（源码可安全嵌入模板串，bridge.mjs 同法）
const BT = String.fromCharCode(96);
const MD_HEADING = /^#{1,6}\s+/gm;
const MD_BOLD = /\*\*([^*]+)\*\*/g;
const MD_INLINE_CODE = new RegExp(BT + '([^' + BT + ']+)' + BT, 'g');
const MD_LIST = /^\s*[-*]\s+/gm;

/** markdown 瘦身：标题/粗体/行内码/列表标记还原纯文本（IM 不渲染 markdown） */
export function plainify(text: string): string {
  return text
    .replace(MD_HEADING, '')
    .replace(MD_BOLD, '$1')
    .replace(MD_INLINE_CODE, '$1')
    .replace(MD_LIST, '· ')
    .trim();
}

/**
 * 超长文本分片：maxChars 内优先取最后一个换行作切点（切点过浅退硬切），
 * 切点后的前导换行吞掉。空文本 → 空数组（无内容无分片）。
 */
export function splitText(text: string, maxChars: number): string[] {
  if (maxChars <= 0) throw new Error('splitText maxChars 必须为正：' + maxChars);
  let rest = text;
  if (rest.length === 0) return [];
  const parts: string[] = [];
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n', maxChars);
    if (cut < maxChars * 0.5) cut = maxChars;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}

// ============================================================
// 白名单（fail-closed：allowFrom 空 = 全拒，非成员丢弃不回执）
// ============================================================

/** 匹配 from.id 或 from.name（桥接两键并查）；空表恒 false */
export function isAllowedSender(allowFrom: readonly string[], from: Recipient): boolean {
  if (allowFrom.length === 0) return false;
  if (allowFrom.includes(from.id)) return true;
  return from.name !== undefined && allowFrom.includes(from.name);
}

// ============================================================
// 退避策略计算（qqgateway.mjs 移植：READY 才清零、限流显式长退避、
// 连败熔断——纯计算，重连定时器在行与适配器）
// ============================================================

export interface BackoffOptions {
  /** 指数基数（缺省 2000ms） */
  baseMs?: number;
  /** 等待上限（缺省 300000ms） */
  maxMs?: number;
  /** 指数幂上限（缺省 7——2000×2^7 = 256000ms） */
  maxPower?: number;
  /** 连败熔断阈值（缺省 20——「连续失败 N 次转长退避」） */
  fatalThreshold?: number;
  /** 熔断长退避时长（缺省 1800000ms = 30 分钟） */
  fatalBackoffMs?: number;
}

export interface BackoffDecision {
  /** 下次重连等待 */
  waitMs: number;
  /** 熔断：连败达阈值，转长退避并告警（防把接口打成封禁） */
  fatal: boolean;
  /** 本次是第几次失败（熔断后序列重开） */
  attempts: number;
  /** 连败总数（recordSuccess 才清零） */
  totalFails: number;
}

const DEFAULT_BACKOFF: Required<BackoffOptions> = {
  baseMs: 2000,
  maxMs: 300000,
  maxPower: 7,
  fatalThreshold: 20,
  fatalBackoffMs: 1800000,
};

export class BackoffCalculator {
  private attempts = 0;
  private totalFails = 0;
  private readonly opts: Required<BackoffOptions>;

  constructor(options: BackoffOptions = {}) {
    this.opts = { ...DEFAULT_BACKOFF, ...options };
  }

  /**
   * 连接失败后求下次等待。explicitDelayMs = 平台明示等待（如限流
   * 100017 的 10 分钟）——显式值直接覆盖指数值（限流别火上浇油）；
   * 熔断时忽略之（长退避优先）。
   */
  recordFailure(explicitDelayMs?: number): BackoffDecision {
    const attemptNo = (this.attempts += 1);
    const totalFails = (this.totalFails += 1);
    if (totalFails >= this.opts.fatalThreshold) {
      this.attempts = 0; // 熔断后重开指数序列（长退避期间不叠加）
      return { waitMs: this.opts.fatalBackoffMs, fatal: true, attempts: attemptNo, totalFails };
    }
    const backoffMs = Math.min(this.opts.maxMs, this.opts.baseMs * 2 ** Math.min(attemptNo - 1, this.opts.maxPower));
    return { waitMs: explicitDelayMs ?? backoffMs, fatal: false, attempts: attemptNo, totalFails };
  }

  /** READY/RESUMED 才调（open ≠ 认证成功，早清零 = 恒定 2s 重连风暴 → 限流封禁） */
  recordSuccess(): void {
    this.attempts = 0;
    this.totalFails = 0;
  }

  get state(): { attempts: number; totalFails: number } {
    return { attempts: this.attempts, totalFails: this.totalFails };
  }
}
