// ============================================================
// post-office.ts —— 邮局投递执行器（三通道执行面）
//
// 路由决策（router.ts 纯函数）× IO 执行：direct = ipc 帧投递
// （连接池）或进程内直调（hint local:<endpointId>——宿主内端点，
// 如 user 壳桩）；outbox = 落盘滞留（at-least-once——重投由接收方
// requestId 幂等去重）。会话登记校验在路由内先行，冲突 fail-loud。
// ============================================================
import * as path from 'node:path';
import type { AnyEnvelope } from 'ac-envelope-core';
import { socketPathFor, isEventEnvelope, validateEnvelope, validateEventEnvelope } from 'ac-envelope-core';
import { ConversationRegistry, ReachabilityTable } from './registry.ts';
import { routeEnvelope, type MulticastTable, type RouteTarget } from './router.ts';
import { Outbox, type OutboxEntry } from './outbox.ts';
import { listenIpc, IpcClient, isServiceFrame, type IpcServer, type ServiceRequestFrame } from 'ac-envelope-core';
import type { ServiceDeskLike } from './service-verbs.ts';

/** 端点收信面（进程内直调通道——hint local:<endpointId> 的落点） */
export type LocalReceiver = (envelope: AnyEnvelope) => Promise<{ ack: string; fresh: boolean }>;

/**
 * 接收方永久拒收：收信面按**类型/语义**拒绝这封信——重投多少次
 * 结果都一样（典型：事件信封投 user 端点，user 桩恒抛「不接收事件信封」，
 * 若当通道瞬态故障留箱就会每拍 flush 重投刷屏）。与连接类失败（端点死 /
 * pipe 断 / 超时——留箱 at-least-once 等通道恢复）的边界就在这个类型：
 * 接收方显式抛出 = 发信方须修正，邮局不重试。
 */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDeliveryError';
  }
}

const LOCAL_PREFIX = 'local:';

/**
 * ipc 帧形检：话语形（requestId + sender 均 string）**或**事件形
 * （requestId 为 string、origin 在场且 sender 缺席——isEventEnvelope 单源）。
 * 两者皆非 = 非信封帧；词法合法性归 dispatch 入口闸，此处只判形。
 */
function isEnvelopeFrame(frame: unknown): frame is AnyEnvelope {
  if (typeof frame !== 'object' || frame === null) return false;
  const e = frame as { requestId?: unknown; sender?: unknown };
  if (typeof e.requestId !== 'string') return false;
  return typeof e.sender === 'string' || isEventEnvelope(frame);
}

/**
 * 保留字端点判据（单源）：host / user / @前缀是机制端点，宿主侧无壳可拉
 * ——ensureHook 对它们恒拒。dispatch 落箱分支与 flushOutbox 补拉分支必须
 * 共用本判据（否则滞留的 to=host 回信每轮 flush 都会重触发注定被拒的拉起）。
 */
function isReservedEndpoint(to: string): boolean {
  return to === 'host' || to === 'user' || to.startsWith('@');
}

/** 单端点投递结果 */
export interface DispatchResult {
  to: string;
  /** rejected = 接收方永久拒收——未落箱、不重试，发信方须修正 */
  channel: 'direct' | 'local' | 'outbox' | 'rejected';
  /** 接收方 ack（落账即确认）；null = 投递失败已转滞留 / 永久拒收 */
  ack: { ack: string; fresh: boolean } | null;
  /** 拒收原因（channel:'rejected' 时在场——发信方修正指引随 message） */
  reason?: string;
}

export interface PostOfficeOptions {
  dataRoot: string;
  /** ipc 监听地址（缺省 = <dataRoot>/ipc/post-office——socketPathFor） */
  address?: string;
  multicast?: MulticastTable;
  /**
   * 端点拉起钩子（按需拉起——编排面注入）：投递中端点不可达时以
   * fire-and-forget 触发（结果不改投递路径——信恒落箱，拉起完成经通道
   * 恢复节拍转投）。拒绝/缺钩子不阻塞投递。
   */
  ensureHook?: (target: RouteTarget) => void;
  /** 诊断日志面（滞留/转投/出箱失败的告警出口；不注入则这些路径静默无痕） */
  onLog?: (level: 'W' | 'E', message: string) => void;
}

/**
 * 邮局（宿主进程内单例）：投递执行 + 端点可达登记 + 发件箱滞留。
 * user 壳桩等宿主内端点经 registerLocal 注册（local 通道——「通道多种、
 * 协议层恒一」的进程内形态）。
 */
export class PostOffice {
  readonly registry = new ConversationRegistry();
  readonly reach = new ReachabilityTable();
  private readonly outbox: Outbox;
  private readonly address: string;
  private readonly multicast: MulticastTable | undefined;
  /** 诊断日志面（转投/出箱失败） */
  private readonly onLog: ((level: 'W' | 'E', message: string) => void) | undefined;
  private readonly locals = new Map<string, LocalReceiver>();
  private readonly pool = new Map<string, IpcClient>();
  private ensureHook: ((target: RouteTarget) => void) | undefined;
  private server: IpcServer | null = null;
  /** flush 失败日志去重集：requestId → 已记过；转投成功/死信出箱即清 */
  private readonly flushWarned = new Set<string>();
  /** 宿主服务台（svc 帧通道受理面——HostServiceDesk（ac-host-rows）经 boot
   *  装配注入；未注入 = svc 帧 W 日志即弃（纯信封形态） */
  private desk: ServiceDeskLike | null = null;

  constructor(options: PostOfficeOptions) {
    this.outbox = new Outbox(options.dataRoot);
    this.address = options.address ?? socketPathFor(path.resolve(options.dataRoot), 'post-office');
    this.multicast = options.multicast;
    this.onLog = options.onLog;
  }

  /** 进程内端点注册（user 壳桩等）：可达表同步标记 local:<endpointId> */
  registerLocal(endpointId: string, receiver: LocalReceiver): void {
    this.locals.set(endpointId, receiver);
    this.reach.markReachable(endpointId, LOCAL_PREFIX + endpointId);
  }

  unregisterLocal(endpointId: string): void {
    this.locals.delete(endpointId);
    this.reach.markGone(endpointId);
  }

  /** 端点拉起钩子注册（编排面——boot 后接线；构造期注入同形） */
  setEnsureHook(hook: (target: RouteTarget) => void): void {
    this.ensureHook = hook;
  }

  /** 服务台注入（boot 装配 HostServiceDesk 后接线——svc 帧分派目标） */
  setServiceDesk(desk: ServiceDeskLike): void {
    this.desk = desk;
  }

  /** 服务台读面（诊断/测试——注入后原对象引用） */
  get serviceDesk(): ServiceDeskLike | null {
    return this.desk;
  }

  /** 单 hint 投递：local 直调 / ipc 帧（连接池——失败逐出，下次重连） */
  private async deliverVia(hint: string, envelope: AnyEnvelope): Promise<{ ack: string; fresh: boolean }> {
    if (hint.startsWith(LOCAL_PREFIX)) {
      const receiver = this.locals.get(hint.slice(LOCAL_PREFIX.length));
      if (receiver === undefined) throw new Error('local 端点未注册：' + hint);
      return receiver(envelope);
    }
    let client = this.pool.get(hint);
    if (client === undefined || !client.connected()) {
      // 陈旧池项拒用：壳 idle 退出/死后连接残留——可达表摘项不覆盖连接池
      // 这层缓存，照缓存直写会撞死 pipe（outbox 转投每拍「socket ended」W），
      // 断开即弃旧重连。
      if (client !== undefined) { client.close(); this.pool.delete(hint); }
      client = new IpcClient();
      await client.connect(hint);
      this.pool.set(hint, client);
    }
    // ack 帧谓词：壳连接上混走的旁带 stream 帧（壳 uplink 广播）跳过
    const isAckFrame = (frame: unknown): boolean => {
      if (typeof frame !== 'object' || frame === null) return false;
      const f = frame as { ack?: unknown; fresh?: unknown };
      return typeof f.ack === 'string' && typeof f.fresh === 'boolean';
    };
    try {
      return (await client.request(envelope, isAckFrame)) as { ack: string; fresh: boolean };
    } catch (err) {
      this.pool.delete(hint);
      client.close();
      throw err;
    }
  }

  /**
   * 投递（路由三通道执行）：**入口闸** → 登记校验（冲突 throw）；
   * 直投失败转滞留。
   * 入口闸按信封类型分派校验：话语信封 validateEnvelope（sender / replyTo 端点
   * 词法硬闸——host / event / 含 ~ / 空一律拒，receipt 过渡放行）、事件信封
   * validateEventEnvelope（sender 必须缺席）。issues 非空 throw（fail-loud，与
   * routeEnvelope 的 uuid 冲突同语义）：否则任何字符串都能当 sender。闸在
   * dispatch 而非 makeEnvelope 构造器——裸对象直投（plugin-registry-row 续跑信
   * 形态）不经构造器。
   */
  async dispatch(envelope: AnyEnvelope): Promise<DispatchResult[]> {
    const issues = isEventEnvelope(envelope) ? validateEventEnvelope(envelope) : validateEnvelope(envelope);
    if (issues.length > 0) {
      throw new Error('信封入口闸拒绝（' + envelope.requestId + ' → ' + envelope.to + '）：'
        + issues.map((i) => i.field + '——' + i.message).join('；'));
    }
    const instructions = routeEnvelope(envelope, {
      registry: this.registry,
      reach: this.reach,
      ...(this.multicast !== undefined ? { multicast: this.multicast } : {}),
    });
    const out: DispatchResult[] = [];
    for (const inst of instructions) {
      if (inst.channel === 'outbox') {
        // 先落箱再触发拉起：ensureHook 可能在钩内立即回登记可达并
        // 同步 flushOutbox（撞活锁救援面）——信必须先入箱，否则本次转投看不
        // 见触发它的这封信，滞留成死信（宿主换代后活壳消息全滞留现场）。
        this.outbox.store(inst.envelope, inst.reason);
        // 保留字端点不拉起：机制端点宿主侧无壳可拉，ensureHook 恒拒——每轮
        // flush 重投都触发「拉起拒绝」刷屏且信永滞留。保留字信封的归宿由
        // 发信方修正（如 broadcast 抑制）；已滞留的废弃处理。
        if (!isReservedEndpoint(inst.to) && this.ensureHook !== undefined) {
          try { this.ensureHook(inst.to); } catch { /* 拉起拒绝不阻塞投递 */ }
        }
        out.push({ to: inst.to, channel: 'outbox', ack: null });
        continue;
      }
      try {
        const ack = await this.deliverVia(inst.transportHint, inst.envelope);
        out.push({
          to: inst.to,
          channel: inst.transportHint.startsWith(LOCAL_PREFIX) ? 'local' : 'direct',
          ack,
        });
      } catch (err) {
        if (err instanceof PermanentDeliveryError) {
          // 永久拒收：不落箱、不拉起——重投结果恒同，发信方须修正。
          out.push({ to: inst.to, channel: 'rejected', ack: null, reason: err.message });
          continue;
        }
        // 直投失败（端点死/连接断）→ 摘除陈旧可达项 + 落箱 + 按需拉起（at-least-once）。
        // 必须摘可达项：壳死但宿主不知情时，陈旧 transportHint 会让之后每一封
        // 信都静默进箱、无人重拉。与不可达同链：先落箱（ensureHook 内同步 flush
        // 要看得到触发信）再拉起。
        // local 通道（user/host 桩）不摘项：处理器抛错 ≠ 端点死，摘了会断掉
        // 同 requestId 的幂等重投（at-least-once 面由落箱重试承载）。
        if (!inst.transportHint.startsWith(LOCAL_PREFIX)) this.reach.markGone(inst.to);
        this.outbox.store(inst.envelope, 'send-failed');
        if (this.ensureHook !== undefined) {
          try { this.ensureHook(inst.to); } catch { /* 拉起拒绝不阻塞投递 */ }
        }
        out.push({ to: inst.to, channel: 'outbox', ack: null });
      }
    }
    return out;
  }

  /**
   * 发件箱转投（通道恢复节拍）：ack 到手即出箱；失败留箱重试。
   * · 转投失败摘陈旧可达项（与 dispatch 直投失败同语义——hint 连不上即
   *   端点已死，不摘则后续 flush 恒撞死 pipe 且不触发按需拉起），并记诊断日志；
   * · 接收方永久拒收（PermanentDeliveryError）→ 出箱不重投（滞留的死信在
   *   此自然收敛，无需人工清箱）；
   * · 瞬态失败留箱不变，日志按 requestId 去重——同一封每拍失败只记首条，
   *   转投成功即清（否则 2s 节拍 × N 封会刷屏）。
   */
  async flushOutbox(): Promise<Array<{ entry: OutboxEntry; ack: { ack: string; fresh: boolean } }>> {
    const delivered: Array<{ entry: OutboxEntry; ack: { ack: string; fresh: boolean } }> = [];
    for (const { entry, transportHint } of this.outbox.flush((id) => this.reach.hintFor(id))) {
      try {
        const ack = await this.deliverVia(transportHint, entry.envelope);
        this.outbox.remove(entry.seq, entry.envelope.requestId);
        delivered.push({ entry, ack });
        this.flushWarned.delete(entry.envelope.requestId);
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err);
        if (err instanceof PermanentDeliveryError) {
          this.outbox.remove(entry.seq, entry.envelope.requestId);
          this.onLog?.('W', 'outbox 死信出箱（' + entry.envelope.requestId + ' → ' + entry.envelope.to
            + '，接收方永久拒收——已停止重投，发信方须修正）：' + message);
          continue;
        }
        if (!transportHint.startsWith(LOCAL_PREFIX)) this.reach.markGone(entry.envelope.to);
        // 同 requestId 同原因只记首条
        if (!this.flushWarned.has(entry.envelope.requestId)) {
          this.flushWarned.add(entry.envelope.requestId);
          this.onLog?.('W', 'outbox 转投失败（' + entry.envelope.requestId + ' → ' + entry.envelope.to
            + (transportHint.startsWith(LOCAL_PREFIX) ? '，local 端点可达项保留' : '，已摘可达项')
            + '，留箱待通道恢复；同信后续失败不再重复记录）：' + message);
        }
      }
    }
    // 不可达滞留目标补拉：只转投可达表命中项的话，不可达目标的滞留信只能
    // 等下一封新信重触发（adopt 失败后可滞留整整一个 cron 拍）。dispatch 的
    // ensureHook 语义在此复用：fire-and-forget 拉起（编排面在飞去重/冷却窗
    // 自防风暴），留箱 at-least-once 不变。
    if (this.ensureHook !== undefined) {
      const ensured = new Set<string>();
      for (const entry of this.outbox.list()) {
        const to = entry.envelope.to;
        // 补拉面同款保留字闸——否则滞留的 to=host/user/@ 信每拍 flush 都会
        // 触发一次注定被拒的拉起
        if (isReservedEndpoint(to) || ensured.has(to) || this.reach.hintFor(to) !== undefined) continue;
        ensured.add(to);
        try { this.ensureHook(to); } catch { /* 拉起拒绝不阻塞冲刷 */ }
      }
    }
    return delivered;
  }

  /** ipc 监听（外部发送方帧投递面）：svc 服务帧 → desk 分派；信封帧（话语形
   *  或事件形）→ dispatch；两者皆非（形坏帧）→ undefined 直过 + W 日志 */
  async listen(): Promise<IpcServer> {
    this.server = await listenIpc(this.address, async (payload, senderSocket) => {
      if (isServiceFrame(payload)) {
        if (this.desk === null) {
          this.onLog?.('W', 'svc 帧到达但服务台未注入（' + String((payload as { svc?: unknown }).svc) + '）——已回 ok:false');
          const frame = payload as ServiceRequestFrame;
          return typeof frame.reqId === 'string'
            ? { reqId: frame.reqId, ok: false, error: '服务台未注入（纯信封形态邮局）' }
            : undefined;
        }
        return this.desk.handle(payload as ServiceRequestFrame, senderSocket);
      }
      if (!isEnvelopeFrame(payload)) {
        this.onLog?.('W', 'ipc 帧非信封形（须 requestId + sender，或 requestId + origin 且无 sender）——已丢弃：'
          + (typeof payload === 'object' && payload !== null ? String((payload as { requestId?: unknown }).requestId) : String(payload)));
        return undefined;
      }
      return { dispatched: await this.dispatch(payload) };
    });
    return this.server;
  }

  get listeningAddress(): string {
    return this.address;
  }

  async close(): Promise<void> {
    for (const client of this.pool.values()) client.close();
    this.pool.clear();
    if (this.server !== null) await this.server.close();
    this.server = null;
  }
}
