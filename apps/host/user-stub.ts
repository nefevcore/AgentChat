// ============================================================
// user-stub.ts —— user 壳桩（M8.4；R-2 webui 形态）
//
// user 端点无进程 → 必须有壳：webui 形态 = 宿主进程内极薄 user 壳
//（R-2）。send = 签发（R-1：发送方签发 UUIDv7）+ 邮局投递——发言行由
// 壳侧落 agent 域入站行（deliverRow）；收信面 = 邮局 local 通道（进程内
// 直调）。
// cr-1344（cr-1343 user 域对称化）：本桩成为 user 域唯一写者——agent→user
// 投递落 agents/user/sessions/<uuid>/messages.jsonl（入站行同构：role:agent、
// agent_id=sender、requestId 幂等锚；机制信 context+event 同 inboundRowOf 口径）。
// sender 侧出站行：cr-1344 曾整体退役；cr-1485 投递统一契约起恢复恒落——
// 一切投递方向恒持「发送方域出站行 + 接收方域入站行」（cr-1484 发现跨会话
// 发起时目标桶 LLM 回放失明，1485 收编为无方向特判管线）。本桩仍是 user
// 域唯一写者（agent→user 入站行；回放读面全域并读，conversationDirs 自动
// 带上 user 域）。直播帧顺序对齐壳侧入站语义：先 durable 后广播。
// cr-1547（IM 视图 = user 账本直读）：群账本同住本域——user 群发出站行
//（writeOutbound，扇出由群行承担）+ 成员**发言**经群扇出补投 user 端点
//（payload.broadcast）落 agents/user/sessions/<gid>/ 入站行；ask 作答出站行
// 同走 writeOutbound。成员终稿不进群账本（终稿 ≠ 投递事实——cr-712 广播
// 不回投语义维持，用户裁决 2026-12-03）。
// ============================================================
import type { Delivery, Envelope } from 'ac-envelope-core';
import { issueConversationId, issueRequestId, isEventEnvelope, makeEnvelope } from 'ac-envelope-core';
import { normalizeAttachments, projectUserReplay, LedgerWriter, sessionDir, type LedgerAttachment, type LedgerRow, type UserReplayRow } from 'ac-ledger';
import { PermanentDeliveryError, type PostOffice, type DispatchResult } from 'ac-post-office';

export interface UserSendOptions {
  /** 续聊会话键（缺省 = 新签发——R-1 发送方签发） */
  uuid?: string;
  requestId?: string;
  /** 会话级模型覆盖（deliver 合并点产物——随信投递，cr-565） */
  model?: string;
  /** 投递方式（cr-1542）：随 payload 透传壳侧 ConversationMachine 决策——steer 插话 / queue 排队 / silent 便签，缺省 queue */
  delivery?: Delivery;
  /**
   * 多模态附件引用（cr-1278）：随信封 payload 透传——壳侧入站行落账、
   * 回放还原为 LlmMessage.attachments（provider 边界物化）。只存引用。
   */
  attachments?: LedgerAttachment[];
  /**
   * run 成因声明（cr-1889 发信点显式）：随信封 payload.meta.origin 透传——壳侧
   * runOriginOf 读它定「本轮为何存在」；缺席不再被猜成用户直答（loop 盖 mechanism
   * 判无人）。webui conversation/deliver 恒传 'direct'（用户端点直接发言）。
   */
  origin?: 'direct';
}

/** 建桩（cr-1547）：宿主 boot 期先建——group 行（HOST_ROW_FACTORIES 自动
 *  装配）的群账本写面经它落 user 域；web 面回调由 attachWebSurface 接。 */
export function createUserStub(po: PostOffice, dataRoot: string): UserStub {
  return new UserStub(po, dataRoot);
}

/**
 * user 壳桩（宿主内极薄——非 cordis 行：user 端点无行集无 run，
 * 只是投递原语的 user 侧执行体 + user 域收信账本唯一写者〔cr-1344〕）。
 */
export class UserStub {
  private readonly po: PostOffice;
  private readonly dataRoot: string;
  /** user 域 writer 注册表（per-uuid 惰性——cr-1344 收信落账面） */
  private readonly writers = new Map<string, LedgerWriter>();
  /** 会话新行通知（cr-870/973：宿主装配点连 ctx.emit——语义 = 该会话
   *  agent 域有新事实，singles 注册表条目宜标 stale） */
  private onAppend?: (uuid: string) => void;
  /** 独立私信直播帧（cr-1144）：send_agent(to:'user') 的非回信信封 →
   *  router/message-received 前端帧出口（装配点注入 webServer.broadcast）。
   *  缺席 = 无直播面（CLI/纯测试形态）。 */
  private onStandalone?: (agentId: string, text: string, requestId: string, uuid: string) => void;
  /** 群广播入站通知（cr-1547）：成员发言经群扇出到达 user 端点——宿主
   *  桥接面据此广播 group/message-posted 帧 + 群未读（群行 group/send
   *  from=user 的本地回显不经此面）。 */
  private onGroupPost?: (groupId: string, post: { from: string; content: string; requestId: string }) => void;

  constructor(
    po: PostOffice,
    dataRoot: string,
    onAppend?: (uuid: string) => void,
    onStandalone?: (agentId: string, text: string, requestId: string, uuid: string) => void,
    onGroupPost?: (groupId: string, post: { from: string; content: string; requestId: string }) => void,
  ) {
    this.po = po;
    this.dataRoot = dataRoot;
    this.onAppend = onAppend;
    this.onStandalone = onStandalone;
    this.onGroupPost = onGroupPost;
  }

  /** web 面回调接线（cr-1547）：宿主 boot 先建桩（group 行写面要用——装配
   *  序在 web 表面之前），web 表面装配时再接直播帧/未读回调。重复接线 =
   *  覆盖（后到者赢）。 */
  bindWebFaces(
    onAppend?: (uuid: string) => void,
    onStandalone?: (agentId: string, text: string, requestId: string, uuid: string) => void,
    onGroupPost?: (groupId: string, post: { from: string; content: string; requestId: string }) => void,
  ): void {
    this.onAppend = onAppend;
    this.onStandalone = onStandalone;
    this.onGroupPost = onGroupPost;
  }

  /** user 域 writer（agents/user/sessions/<uuid>/——cr-1344 收信落账面） */
  private writerFor(uuid: string): LedgerWriter {
    let w = this.writers.get(uuid);
    if (w === undefined) {
      // participants 首建生效（对桶键双端 / single 桶 uuid——写者域恒 user）
      w = new LedgerWriter(sessionDir(this.dataRoot, 'user', uuid), { participants: ['user'], kind: 'user' });
      this.writers.set(uuid, w);
    }
    return w;
  }

  /** 起桩：user 端点注册进邮局 local 通道 */
  start(): void {
    // user 端点只收话语（cr-1520）：事件信封是因果机器向 Agent 点火，没有 user
    // 收信面——到达即 fail-loud（类型收口：LocalReceiver 是两类信封的联合）。
    // 抛 PermanentDeliveryError（cr-1553）：这是按类型的永久拒收，邮局不得
    // 当通道故障留箱重投（现场：restart_host 完成通知误投 user → 死信每拍刷屏）。
    this.po.registerLocal('user', async (env) => {
      if (isEventEnvelope(env)) throw new PermanentDeliveryError('user 端点不接收事件信封（' + env.requestId + '）——事件信封的目标须是 Agent 端点');
      return this.receive(env);
    });
  }

  stop(): void {
    this.po.unregisterLocal('user');
  }

  /**
   * user 发言（R-1/R-2）：签发 + 投递。cr-1485 起投递统一契约三段：
   *   ① 发送方域出站行（本函数——先 durable 后投递，durable 早于投递 =
   *      投递失败窗口消息不丢；user 域 writer 承载，行不进 LLM 回放——
   *      foldLlmReplay 单域读 agent 域，与发送方域语义一致）；
   *   ② 接收方域入站行（壳侧 receiveEnvelope → deliverRow——现状不变）；
   *   ③ 幂等 = requestId 键（user 域出站行 / agent 域入站行各自准入门，
   *      同键重发零重复）。
   *  投递统一契约（cr-1485）：一切方向恒持「发送方域出站行 + 接收方域
   *  入站行」——agent→agent 既有语义、agent→user 出站行、user→agent
   *  本函数，三方向同一形态，无方向特判。
   *  通知时机 = 投递完成（通知语义是「宜失效」，装载对账兜底；终稿信
   *  到达时还有一次精确通知）。 */
  async send(agentId: string, text: string, options: UserSendOptions = {}): Promise<{ uuid: string; dispatched: DispatchResult[] }> {
    const uuid = options.uuid ?? issueConversationId();
    const requestId = options.requestId ?? 'u-' + issueRequestId();
    // sentAt（cr-1485）：发送时刻单源——出站行 timestamp 与信封 sentAt 同值，
    // 壳侧入站行经信封继承 → 两域同一事件同一时刻（跨域 ts 归并不漂移）
    const sentAt = Date.now();
    // 发送方域出站行（③ 幂等门：writer requestId 准入——同键重发幂等，
    // options.requestId 显式携带时由调用方保证键稳定；幂等命中 false 不视为
    // 错误——重发同键语义）
    await this.writeOutboundRow(uuid, text, requestId, options.attachments, undefined, sentAt);
    const dispatched = await this.po.dispatch(makeEnvelope({
      uuid, requestId, sender: 'user', to: agentId,
      payload: {
        text,
        ...(options.delivery !== undefined ? { delivery: options.delivery } : {}),
        ...(options.attachments !== undefined ? { attachments: options.attachments } : {}),
        // run 成因显式（cr-1889）：用户端点直接发言 = 'direct'——壳侧据此记 run-end
        // 行 / 终稿打标，并首见固化为会话身份（session.json.origin）
        ...(options.origin !== undefined ? { meta: { origin: options.origin } } : {}),
      },
      ...(options.model !== undefined ? { model: options.model } : {}),
      sentAt,
    }));
    this.onAppend?.(uuid);
    return { uuid, dispatched };
  }

  /** user 视角回放（终稿层读时投影——webui 读面消费） */
  replay(uuid: string): UserReplayRow[] {
    return projectUserReplay(this.dataRoot, uuid);
  }

  /** 发送方域出站行（role:agent + agent_id:'user' + delivered:true——
   *  IM 档 user 域「我说的」行形态；send / writeOutbound 共用） */
  private async writeOutboundRow(uuid: string, text: string, requestId: string, attachments: LedgerAttachment[] | undefined, payload: Record<string, unknown> | undefined, timestamp: number): Promise<void> {
    await this.writerFor(uuid).deliver({
      role: 'agent',
      content: text,
      agent_id: 'user',
      requestId,
      uuid,
      ...(attachments !== undefined ? { attachments } : {}),
      ...(payload !== undefined ? { payload } : {}),
      delivered: true as const,
      timestamp,
    });
  }

  /** user 域出站行直写（cr-1547）：群发 / ask 作答等「扇出或投递由调用方
   *  承担」的发言——本桩只落发送方账本（投递统一契约 cr-1485 第 ① 段
   *  单独成形）。requestId 缺省签发（调用方给定 = 与扇出信封/交互 id 同键，
   *  群 history 读位锚）。 */
  async writeOutbound(uuid: string, text: string, options: { requestId?: string; attachments?: LedgerAttachment[]; payload?: Record<string, unknown> } = {}): Promise<string> {
    const requestId = options.requestId ?? 'u-' + issueRequestId();
    await this.writeOutboundRow(uuid, text, requestId, options.attachments, options.payload, Date.now());
    this.onAppend?.(uuid);
    return requestId;
  }

  /** 收信面（agent 终稿/通知/私信到达 user 端点）：cr-1344 起本桩是 user
   *  域唯一写者——收信先 durable 落 agents/user/sessions/<uuid>/（A2 落账
   *  即确认，requestId 幂等在 writer 内；机制信 context+event 同
   *  inboundRowOf 口径不打标），再走通知/直播（先 durable 后广播——与壳
   *  侧入站语义对齐）。回信信封的 run/runMs 随行透传（读面 steps 联查锚）。
   *  独立私信直播（cr-1144）：非回信信封（send_agent(to:'user')）发
   *  router/message-received 帧（前端既有 case 直消费，message_id =
   *  requestId 幂等锚）。回信信封（payload.run 在场）跳过帧：run/settled
   *  已计，再发即双计。 */
  private async receive(env: Envelope): Promise<{ ack: string; fresh: boolean }> {
    const payload = env.payload as { text?: unknown; run?: unknown; runMs?: unknown } | null;
    const text = env.kind === 'message' && payload !== null && typeof payload === 'object' && typeof payload.text === 'string'
      ? payload.text
      : '';
    // durable 落账（cr-1344）：一切 message 信封入账（grant/revoke 等 kind 非
    // 消息体不落；事件信封到不了 user 端点——registerLocal 收口，cr-1520）。
    // timestamp = 落行时刻（无快照语义需求——与壳侧 deliverRow 同口径）。
    // 群广播入站（cr-1547）：成员发言经群扇出补投到 user 端点——落
    // agents/user/sessions/<gid>/（群 IM 账本，键 = gid）后走群帧面；不走
    // 私信帧（router/message-received 按 1v1 分区路由，gid 键无归属）。
    const broadcast = env.kind === 'message' && (payload as { broadcast?: unknown } | null)?.broadcast === true;
    const run = typeof payload?.run === 'string' && payload.run !== '' ? payload.run : undefined;
    const runMs = typeof payload?.runMs === 'number' ? payload.runMs : undefined;
    // 附件旁路（cr-1278）：群扇出信封携带的附件随入站行落账（刷新后 chips 恢复）
    const attachments = env.kind === 'message' ? normalizeAttachments((payload as { attachments?: unknown } | null)?.attachments) : undefined;
    if (env.kind === 'message') {
      // sentAt 继承（cr-1485）：发送方打戳随信封到达——入站行 timestamp 与
      // 发送方域出站行同值（同一事件同一时刻）；缺席（旧版发送方/存量）回落
      // 落行时刻（writer 缺省语义）
      const ts = typeof env.sentAt === 'number' && Number.isFinite(env.sentAt)
        ? env.sentAt
        : undefined;
      const row: Omit<LedgerRow, 'message_id' | 'timestamp' | 'seq'> & { timestamp?: number } = {
        role: 'agent',
        content: text,
        agent_id: env.sender,
        requestId: env.requestId,
        uuid: env.uuid,
        ...(run !== undefined ? { run } : {}),
        ...(runMs !== undefined ? { runMs } : {}),
        ...(attachments !== undefined ? { attachments } : {}),
        delivered: true as const,
        ...(ts !== undefined ? { timestamp: ts } : {}),
      };
      await this.writerFor(env.uuid).deliver(row);
    }
    this.onAppend?.(env.uuid);
    if (broadcast) {
      this.onGroupPost?.(env.uuid, { from: env.sender, content: text, requestId: env.requestId });
    } else if (this.onStandalone !== undefined && env.kind === 'message') {
      if (text !== '' && payload?.run === undefined) {
        this.onStandalone(env.sender, text, env.requestId, env.uuid);
      }
    }
    return { ack: env.requestId, fresh: true };
  }
}
