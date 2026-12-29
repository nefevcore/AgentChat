// ============================================================
// ac-remote-link/src/service.ts —— 远程链路服务（ctx.remoteLink）
//
// 职责（正本：remote-client-relay-plan §4.4）：
//   · 身份密钥生命周期（remote/identity）；
//   · 设备注册表（known_devices.json：配对写入 / 吊销删除）；
//   · 配对会话状态机（二维码 URI 生成 → XK 握手 → SAS 确认 → 注册）；
//   · 出站 relay 连接管理（断线重连指数退避；常驻心跳懒拉起）；
//   · 远程 RPC 转发（全放行；保留 deliver 强制 sender/user 改写：防伪造端点，
//     非自我限制。access 放行——两档白名单窄化在 web-api deliver 边界）；
//   · 事件下行（emit 面白名单订阅 → 加密单播在线设备）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import type {} from './events.ts';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';
import { b64u } from 'ac-noise-core';
import { LlmDeltaBatcher, LLM_DELTA_BATCH, WireBatcher } from 'ac-wire-format';
import { MuxServer, type MuxStreamContext } from 'ac-wire-mux';
import { loadOrCreateIdentity, type StoredIdentity } from './identity.ts';
import { DeviceRegistry, type RemoteDevice, type RemoteScope } from './device-registry.ts';
import { RelayConnection, type LinkPayload } from './relay-connection.ts';
import type { PairingSession, RemoteLinkStatus } from './contract.ts';
import { appendAudit, auditCategoryOf, readAudit, type RemoteAuditCategory, type RemoteAuditEntry } from './audit.ts';

const gzipAsync = promisify(gzipCb);

/** RPC 应答压缩阈值：与 http-bridge GZIP_MIN_BYTES 同款语义——
 *  小应答的压缩收益不抵 CPU 与帧包装开销。 */
const RPC_GZIP_MIN_BYTES = 2048;

export interface RemoteLinkRowOptions {
  /** 数据根（缺省 AGENTCHAT_DATA_ROOT ?? ./data） */
  root?: string;
  /** relay 地址（wss://……；配对二维码写入；重连目标） */
  relayUrl?: string;
  /** relay TLS 证书 sha256 pin（hex；缺省跳过——测试） */
  tlsPin?: string;
  /** 新配对设备的缺省 scopes */
  defaultScopes?: RemoteScope[];
  /** 自动重连开关（缺省开） */
  autoReconnect?: boolean;
}

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60000;
const PAIRING_TTL_MS = 5 * 60 * 1000;
/** 远程应答单帧字节上限（移动网络对大帧敏感——超限截断 records 由前端分页续拉） */
const MAX_REMOTE_RESULT_BYTES = 300 * 1024;

/** deliver 类方法转发时的强制改写面（sender/source 恒 user）。
 * 不做按 scopes 的逐方法白名单：配对是本人扫码建立的信任，粒度权限是自我限制，
 * 且白名单与 webui 功能面容易失步（失步即黑屏或会话设置静默失效）。强制改写保留：
 * 防「被夺/伪造设备」注入伪造端点（非自我限制），语义见 forwardRpc 注释。 */
const DELIVER_METHODS = new Set(['conversation/deliver', 'group/send', 'interaction/reply']);

/** 进程级破坏性 RPC 拒绝转发（cr-2136）：registerRpc 处理器只收 params、无 caller 身份，
 * RPC 内分不出本地 WebUI 与远程转发——配对设备（哪怕只持 read 档）不得经此触发宿主 / 壳
 * 重启。不是 scopes 白名单（那会与 webui 功能面失步，见上），是「守卫无法自持」的方法
 * 清单：新增进程级破坏性 RPC（重启 / 关闭类）须同步登记此处。 */
const RPC_FORWARD_DENY: ReadonlySet<string> = new Set([
  'monitor/restart',
  // cr-2156 高风险拒转复核：配置 / 装配行 / 插件装卸 / 市场投放（改宿主行为面，
  // 手机端不做管理操作；与 cr-105 逐方法 scopes 白名单无关——本表只挡破坏性/
  // 高影响管理面，会话读写在 RPC 全放行语义下保持可用）。
  'config/save', 'config/set', 'config/delete', 'config/merge',
  'base/layer-set',
  'rows/set', 'rows/reset',
  'plugin/load', 'plugin/unload', 'plugin/uninstall',
  'plugin/approve', 'plugin/reject', 'plugin/stage',
  'market/stage',
]);

export class RemoteLinkService extends Service {
  static inject = ['webServer'];

  private identity: StoredIdentity;
  private registry: DeviceRegistry;
  /** 数据根（审计日志 meta/remote/audit.jsonl 落点） */
  private dataRoot: string;
  private options: Required<Pick<RemoteLinkRowOptions, 'relayUrl' | 'tlsPin' | 'defaultScopes' | 'autoReconnect'>> &
    Pick<RemoteLinkRowOptions, 'root'>;
  private pairing: PairingSession | null = null;
  private pairingResolve: ((accept: boolean) => void) | null = null;
  /** 在线设备连接表（deviceId → 连接） */
  private connections = new Map<string, RelayConnection>();
  /** 在途连接尝试去重（并发守卫，见 runDeviceConnection） */
  private connectingDevices = new Set<string>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** 启动即连已触发（applySettings 的 URL 到位补触发只跑一次） */
  private bootConnected = false;
  private lastError: string | null = null;
  /** 每设备当前链路的 Mux 服务端（cr-2158 / R5）与单调世代 */
  private muxServers = new Map<string, MuxServer>();
  private muxGeneration = new Map<string, number>();
  /** 自定义 mux 端点处理器（如 http/stream；未登记的 endpoint 回落 forwardRpc） */
  private muxEndpoints = new Map<string, (payload: unknown, ctx: MuxStreamContext) => Promise<void> | void>();

  constructor(ctx: Context, options: RemoteLinkRowOptions = {}) {
    super(ctx, 'remoteLink');
    this.options = {
      relayUrl: options.relayUrl ?? '',
      tlsPin: options.tlsPin ?? '',
      // 空数组回落缺省档：loader 路径行无 config 时经 Config schema
      // 归一化得到 defaultScopes: []（schemastery 对 array 字段的缺省输出），
      // ?? 不认空数组——真机配对落库 scopes 为空、手机端 webui 装配黑屏。
      // 显式配 scopes: [] 才是真「零权限」意图，loader 缺省归一化产物不是。
      defaultScopes: options.defaultScopes?.length ? options.defaultScopes : ['read', 'chat'],
      autoReconnect: options.autoReconnect ?? true,
      root: options.root,
    };
    const root = this.options.root ?? process.env.AGENTCHAT_DATA_ROOT ?? './data';
    this.dataRoot = root;
    // 数据分层第二层：配对身份/设备绑定迁 meta/remote/（删了静默丢功能——
    // 配对失联）。identity/known_devices 是单写者原子文件，构造（boot 期、
    // 任何写前）一次性 rename 整目录迁移；新目录已在 = 新位置胜出，旧目录不动。
    const remoteDir = path.resolve(root, 'meta', 'remote');
    const legacyDir = path.resolve(root, 'remote');
    try {
      if (fs.existsSync(legacyDir) && !fs.existsSync(remoteDir)) {
        fs.mkdirSync(path.dirname(remoteDir), { recursive: true });
        fs.renameSync(legacyDir, remoteDir);
      }
    } catch { /* 迁移失败：按新位置空档起（identity 会重新生成） */ }
    this.identity = loadOrCreateIdentity(remoteDir);
    this.registry = new DeviceRegistry(remoteDir);
    // 全局设置层（settings.remoteLink.relayUrl）热更：config/set 落 settings →
    // config/changed → 重解析（boot 期已构造时吸收更早写入）。改 URL = 换 relay：
    // 断开现有连接（设备注册表/身份不动——换 relay 不换身份，老设备重连即恢复）
    // 行卸载清空在途批（不丢帧）：disposer 经 ctx.effect 挂本行 fiber——注册即归属
    this.ctx.effect(() => () => this.flushDeltas());
    this.ctx.on('config/changed', () => this.applySettings(), {
      description: 'remote-link relayUrl 热更（settings.remoteLink 全局层）',
    });
    // config 服务就位对账：loader 并发激活行，ac-config 可能晚于本行
    // 就位——构造器时 ctx.get('config', false) 为空，applySettings 空转，而
    // boot 期静态加载不广播 config/changed（该事件只覆盖写入路径）——启动即连
    // 被静默跳过。internal/service 是框架服务就位广播（ctx.provide → notify
    // → emit），config 到场即重跑对账，bootConnected 门闩保证只连一次。
    this.ctx.on('internal/service', (name: string) => {
      if (name === 'config') this.applySettings();
    }, {
      description: 'remote-link config 服务就位对账（启动即连的晚到 config 场景）',
    });
    this.applySettings();
    // 启动即连（config 已就位时此处直接生效；缺席时由 applySettings 的
    // 「URL 首次到位即连」补触发）。KK 的发起方在手机端，其 m1 只在
    // 「本端已在房」时才可达（relay 只转发实时帧）——核心端不先进房，
    // 手机重试再多也握不上手（设备 10 轮重试全部落空）。
    if (this.options.relayUrl && this.registry.list().length > 0) {
      this.bootConnected = true;
      void this.connect().catch(() => { /* 启动期 relay 不可达：scheduleReconnect 接管 */ });
    }
  }

  /**
   * 全局设置层对账：settings.remoteLink.relayUrl 覆盖行配置。
   * 形状非法/缺失 = 保持现状。改 URL 即断开全部在线连接（新旧 relay 房间
   * 互不相通）；设备不需要重新配对（身份与注册表跟 relay 无关）。
   */
  private applySettings(): void {
    const config = this.ctx.get('config', false) as
      | { get<T>(key: string): T | undefined }
      | undefined;
    if (!config) return;
    const layer = config.get<Record<string, unknown>>('settings.remoteLink');
    if (layer === undefined) return;
    if (typeof layer !== 'object' || Array.isArray(layer)) {
      this.ctx.logger.warn('[remote-link] settings.remoteLink 形状非法（保持现状）');
      return;
    }
    const v = layer.relayUrl;
    if (v === undefined) return;
    if (typeof v !== 'string' || (v !== '' && !/^wss?:\/\//.test(v))) {
      this.ctx.logger.warn('[remote-link] settings.remoteLink.relayUrl 非法（须 ws:// 或 wss:// 开头；空串 = 清除），保持现状');
      return;
    }
    // TLS pin：hex sha256（64 hex）或空串清除；随二维码下发供手机端校验
    const pin = layer.tlsPin;
    if (pin !== undefined) {
      if (typeof pin !== 'string' || (pin !== '' && !/^[0-9a-fA-F]{64}$/.test(pin))) {
        this.ctx.logger.warn('[remote-link] settings.remoteLink.tlsPin 非法（须 64 位 hex sha256；空串 = 清除），保持现状');
      } else {
        this.options.tlsPin = pin;
      }
    }
    if (v === this.options.relayUrl) return;
    this.options.relayUrl = v;
    // 换 relay：断现有连接（重连由 connect/手机端触发——房间号是身份派生，
    // 新 relay 上直接重建）
    if (this.connections.size > 0) {
      this.ctx.logger.info('[remote-link] relayUrl 变更——断开 %s 个在线连接（设备无需重新配对）', this.connections.size);
      this.disconnect();
    }
    // URL 首次到位即连（构造器时序里 config 服务可能尚未就位——applySettings
    // 拿不到 relayUrl，启动即连被静默跳过，重启后手机端空撞门等 PC「待机」。
    // config 的 changed 只在写入时广播，boot 期静态加载无事件可依赖——把启动
    // 即连的触发点搬到「URL 首次就位」时刻，晚到比缺席好。）
    if (!this.bootConnected && this.registry.list().length > 0) {
      this.bootConnected = true;
      void this.connect().catch(() => { /* relay 不可达：scheduleReconnect 接管 */ });
    }
  }

  // ============ 管理面（RPC 转发目标） ============

  listDevices(): RemoteDevice[] {
    return this.registry.list();
  }

  revokeDevice(deviceId: string): RemoteDevice | undefined {
    const conn = this.connections.get(deviceId);
    if (conn) {
      conn.close('revoked');
      this.connections.delete(deviceId);
    }
    const removed = this.registry.revoke(deviceId);
    this.ctx.emit('remote/device-revoked', deviceId, removed);
    return removed;
  }

  status(): RemoteLinkStatus {
    // 两维度投影：传输面 link（本机→relay 可达性）与会话面 devices
    // （每设备的加密会话进度）独立呈现——单枚举把配对/在线/重试压扁排序会
    // 挤出显示值（手机缺席恒显连接中）。拆开后：手机离线 = link ok + device
    // waiting，一眼可判对端缺席。
    const devices = [...this.connections.entries()].map(([id, c]) => ({
      deviceId: id,
      session: c.state === 'online' ? ('online' as const) : ('waiting' as const),
    }));
    let link: RemoteLinkStatus['link'] = 'ok';
    if (!this.options.relayUrl) link = 'unconfigured';
    else if (this.lastError) link = 'error';
    return {
      identityPubkey: b64u(this.identity.publicKey),
      relayUrl: this.options.relayUrl || null,
      tlsPinConfigured: !!this.options.tlsPin,
      link,
      devices,
      lastError: this.lastError,
      // 配对会话快照：活动会话随 status 下发（UI 对账恢复用，见 contract 注释）
      pairing: this.pairing ? { ...this.pairing } : null,
    };
  }

  /** 取消配对会话（用户关闭二维码对话框等）——会话立即释放（可再 start） */
  cancelPairing(sessionId: string): PairingSession {
    const s = this.pairing;
    if (!s || s.sessionId !== sessionId) throw new Error('no such pairing session');
    this.pairingResolve?.(false);
    this.pairingResolve = null;
    s.state = 'expired';
    this.pairing = null; // 释放——同轮询窗口内的下一次 startPairing 不被挡
    return { ...s };
  }

  /** 断开全部在线连接（手动下线；自动重连暂停到下次 connect） */
  disconnect(): void {
    for (const [id, conn] of this.connections) {
      this.closeMuxForDevice(id);
      conn.close('manual-disconnect');
      this.connections.delete(id);
      this.ctx.emit('remote/device-offline', id, 'manual-disconnect');
    }
    this.disposeHeartbeat();
  }

  // ============ Mux 逻辑流路由（cr-2158 / R5） ============

  /** 注册自定义 mux 端点处理器（如 http/stream）；未登记的 endpoint 回落 forwardRpc */
  registerMuxEndpoint(endpoint: string, handler: (payload: unknown, ctx: MuxStreamContext) => Promise<void> | void): void {
    this.muxEndpoints.set(endpoint, handler);
  }

  private closeMuxForDevice(deviceId: string): void {
    const server = this.muxServers.get(deviceId);
    if (server) {
      server.close();
      this.muxServers.delete(deviceId);
    }
  }

  /**
   * 连接上线/重握手：新建 MuxServer（世代递增）并下发 mux/ready 首帧。
   * 旧 server 的取消在途流；与旧 rpc/call 线形并存（按 type 分流）。
   */
  private resetMuxForDevice(deviceId: string): void {
    this.closeMuxForDevice(deviceId);
    const conn = this.connections.get(deviceId);
    if (!conn) return;
    const generation = (this.muxGeneration.get(deviceId) ?? 0) + 1;
    this.muxGeneration.set(deviceId, generation);
    const server = new MuxServer({
      generation,
      clientId: 'core-' + deviceId.slice(-8),
      caps: ['stream', 'follow', 'http-stream'],
      send: (frame) => {
        const c = this.connections.get(deviceId);
        if (!c) return;
        try {
          c.sendPayload(frame as unknown as LinkPayload);
        } catch { /* 链路已断——丢弃单帧 */ }
      },
      handle: (payload, ctx) => this.handleMuxStream(deviceId, ctx.endpoint, payload, ctx),
    });
    this.muxServers.set(deviceId, server);
    server.emitReady();
  }

  private handleMuxStream(
    deviceId: string,
    endpoint: string,
    payload: unknown,
    ctx: MuxStreamContext,
  ): Promise<void> | void {
    const custom = this.muxEndpoints.get(endpoint);
    if (custom) return custom(payload, ctx);
    const device = this.registry.get(deviceId);
    if (!device) throw new Error('unknown device');
    return this.forwardRpc(device, endpoint, payload).then((result) => {
      ctx.item(result);
    });
  }

  // ============ 配对 ============

  /**
   * 开启配对会话：生成 roomId + 二维码 URI，等手机进房（XK 握手）。
   * 返回的会话含 qrUri——webui/CLI 展示二维码。
   */
  async startPairing(): Promise<PairingSession> {
    // 幂等：活动会话存在时返回它而非报错——多窗口/重开页重入
    // 拿同一会话（SAS 确认界面随之恢复），避免「被占用」死锁。
    // TTL 过期的 wait-join 会话直接废弃重建（原样返回过期房间 =
    // 抢先入房者的占座窗口无限续期；过期即换房，旧房作废）。
    if (this.pairing && this.pairing.state === 'wait-join' && this.pairing.expiresAt <= Date.now()) {
      this.pairing = null;
    }
    if (this.pairing && (this.pairing.state === 'wait-join' || this.pairing.state === 'sas-confirm')) {
      return { ...this.pairing };
    }
    if (!this.options.relayUrl) throw new Error('relayUrl not configured');
    // roomId 满足 relay 校验 [A-Za-z0-9_-]{22,43}：首字符 p = 配对模式信令
    const roomId = 'p' + crypto.randomBytes(18).toString('base64url');
    const sessionId = 'pair-' + crypto.randomBytes(8).toString('base64url');
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    const qrUri = [
      'agentchat://pair?v=1',
      'relay=' + encodeURIComponent(this.options.relayUrl),
      'room=' + encodeURIComponent(roomId),
      'pk=' + encodeURIComponent(b64u(this.identity.publicKey)),
      'exp=' + expiresAt,
      // TLS pin：随码带出——手机端 dial 校验证书 sha256，堵 KCI 场景
      // 下「relay 真伪无从验证」的缺口（无 pin 字段 = 部署方未配置，行为同旧）
      ...(this.options.tlsPin ? ['pin=' + encodeURIComponent(this.options.tlsPin)] : []),
    ].join('&');
    this.pairing = { sessionId, roomId, qrUri, expiresAt, state: 'wait-join' };
    // 后台起连接（等待手机 join → XK 握手 → SAS）
    void this.runPairingConnection(roomId);
    return { ...this.pairing };
  }

  /** SAS 确认（用户比对两端数字后调用；false = 拒绝配对）。
   * 接受时必须回传会话 SAS（堵盲确认——恶意 relay 抢先握手时 SAS
   * 必与手机屏显不一致，回传值与服务端持有的 sasFromHandshakeHash 产
   * 物核对，用户「不看数字直接点确认」无法通过校验；拒绝路径不受限）。 */
  confirmPairing(sessionId: string, accept: boolean, sasInput?: string): PairingSession {
    const s = this.pairing;
    if (!s || s.sessionId !== sessionId) throw new Error('no such pairing session');
    if (s.state !== 'sas-confirm') throw new Error(`pairing state is ${s.state}, not sas-confirm`);
    if (accept && s.sas !== undefined && sasInput !== s.sas) {
      throw new Error('SAS 数字不一致——请核对手机屏显数字后重新输入');
    }
    this.pairingResolve?.(accept);
    this.pairingResolve = null;
    return { ...s };
  }

  private async runPairingConnection(roomId: string): Promise<void> {
    const conn = new RelayConnection(this.identity);
    conn.onState = (note) => this.ctx.logger.info(`[remote-link] pairing ${roomId}: ${note}`);
    conn.onError = (msg) => this.ctx.logger.warn(`[remote-link] pairing ${roomId} 链路错误: ${msg}`);
    conn.onClose = () => {
      // 配对轮连接断开：若已转入在线态，由 adoptConnection 挂的 onClose 接管——
      // 这里只处理转入在线前的失败路径（runPairingConnection 的 catch 已置 expired）。
    };
    try {
      const outcome = await conn.connectAndHandshake(
        {
          url: this.options.relayUrl,
          roomId,
          tlsPin: this.options.tlsPin || undefined,
          // cr-2162：配对房等待窗 = 整个配对 TTL（5 分钟）——缺省 15s 会让
          // 核心端在用户扫码前就销毁配对连接，手机随后加入空房间永无应答
          waitFirstMsgMs: PAIRING_TTL_MS,
        },
        async (device, sas) => {
          // 进入 SAS 确认态——等 RPC confirmPairing
          const active = this.pairing;
          if (!active || Date.now() > active.expiresAt) return false;
          if (this.pairing) {
            this.pairing.state = 'sas-confirm';
            this.pairing.sas = sas;
            this.pairing.deviceName = device.name;
            this.pairing.devicePubkey = device.pubkey;
          }
          const accept = await new Promise<boolean>((resolve) => {
            this.pairingResolve = resolve;
            // TTL 兜底：超时视为拒绝
            const s = this.pairing;
            if (s) {
              setTimeout(() => resolve(false), Math.max(0, s.expiresAt - Date.now()));
            }
          });
          return accept;
        },
      );
      // 配对成功：注册设备（同公钥 upsert——重复配对必须替换，见 upsertByPubkey 注释）+ 转入在线
      const device = this.registry.upsertByPubkey(
        {
          name: outcome.device.name,
          pubkey: outcome.device.pubkey,
          scopes: [...this.options.defaultScopes],
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
        },
        () => 'dev-' + crypto.randomBytes(6).toString('base64url'),
      );
      const deviceId = device.id;
      this.ctx.emit('remote/device-paired', device);
      this.adoptConnection(deviceId, conn, outcome.transport);
      // 配对连接不转常住。它住在一次性配对房（p 前缀 rendezvous），
      // 手机 KK 重连撞的是派生房（r 前缀）——若在此待命则房间错位永不相遇
      // （重新配对后强杀手机，PC 在配对房 waiting、手机在派生房撞门不合）。
      // 对端离线即弃链，立即去派生房 dial 常住连接。
      conn.onPeerLeft = () => {
        this.ctx.emit('remote/device-offline', deviceId, 'pairing-room-left');
        if (this.connections.get(deviceId) === conn) {
          this.connections.delete(deviceId);
          conn.sever('move-to-derived-room');
        }
        void this.runDeviceConnection(deviceId);
      };
      // 告知手机自身 deviceId 与权限档。
      // 为什么必须下发：KK 重连房间号 = SHA256(core_pub‖deviceId‖device_pub)，
      // 而 deviceId 是**本端分配**的（dev-<rand>）——手机侧无从自行得知。
      // 缺这条信令时，手机在断线后算不出房间号，重连永久失败（loopback
      // 客户端靠直连本地 RPC 查注册表绕过了它，真机没有这个通道）。scopes
      // 一并下发供 UI 展示与权限提示。
      try {
        conn.sendPayload({ type: 'remote/paired', data: { deviceId, scopes: device.scopes } });
        this.ctx.logger.info(`[remote-link] 已向 ${deviceId} 下发 deviceId 信令`);
      } catch (err) {
        this.ctx.logger.warn(`[remote-link] deviceId 信令下发失败: ${err instanceof Error ? err.message : err}`);
      }
      this.sendResync(deviceId);
      this.finalizePairingDone();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 配对房是 XK 一次性 rendezvous——「等 m1 超时」= 没人扫码/TTL 到期，
      // 属配对面常态收尾（不污染传输面 link）；只有传输性错误
      // （dial 失败等）才算链路异常。
      if (!msg.includes('handshake timeout')) this.lastError = msg;
      conn.close('pairing-failed');
      if (this.pairing && this.pairing.state !== 'done') this.pairing.state = 'expired';
      this.pairing = null; // 失败即释放——下次 startPairing 不被残留会话挡
    }
  }

  /**
   * 配对成功收尾：置 done + 短驻后释放。
   *
   * done 会话短暂保留供对账（多窗口/刷新恢复「配对完成」面板），
   * 但永不清理会在真机上把面板变成常驻卡——短驻 10s 保留对账窗口，
   * 到期释放，此后 status().pairing 为 null，前端按既有对账语义收起面板。
   */
  private finalizePairingDone(): void {
    if (!this.pairing) return;
    this.pairing.state = 'done';
    const s = this.pairing;
    setTimeout(() => {
      if (this.pairing === s && s.state === 'done') this.pairing = null;
    }, 10_000).unref();
  }

  // ============ 在线设备连接管理 ============

  /**
   * 主动连 relay（重连模式：r:<deviceId>:<nonce> 房间——等手机进房 KK 握手）。
   * 手机侧同理主动连。两端谁先进房谁等。
   */
  async connect(opts?: { deviceId: string }): Promise<void> {
    if (!this.options.relayUrl) throw new Error('relayUrl not configured');
    const targets = opts ? [opts.deviceId] : this.registry.list().map((d) => d.id);
    for (const deviceId of targets) {
      // 健康连接跳过；死链（断链但 onClose 未触发——relay 单侧 failure 帧/半开连接，
      // connections 槽位残留会让 connect 短路、设备永不重连）交
      // runDeviceConnection 的 stale 清理处置。
      const existing = this.connections.get(deviceId);
      if (existing?.isOpen) continue;
      void this.runDeviceConnection(deviceId);
    }
  }

  private async runDeviceConnection(deviceId: string): Promise<void> {
    const device = this.registry.get(deviceId);
    if (!device) return;
    // 并发去重：connect 手动触发与 scheduleReconnect 退避并发时，多条 KK 链
    // 同时 join 同一房间把自己占满（2/2），手机 join 全被拒（relay 房间满员
    // 但手机不在其中）。同设备同时只允许一条在途连接尝试。
    if (this.connectingDevices.has(deviceId)) return;
    this.connectingDevices.add(deviceId);
    try {
      await this.runDeviceConnectionInner(deviceId);
    } finally {
      this.connectingDevices.delete(deviceId);
    }
  }

  private async runDeviceConnectionInner(deviceId: string): Promise<void> {
    const device = this.registry.get(deviceId);
    if (!device) return;
    // 死链清理：重连前先 dispose 同设备旧连接（对端已换新会话——旧链的 KK 帧序号
    // 必然错位，且它占着 connections 槽位会让 connect 短路跳过）
    const stale = this.connections.get(deviceId);
    if (stale) {
      this.connections.delete(deviceId);
      stale.sever('stale-before-reconnect'); // 失败路径 RST 立断，不占房
    }
    // 重连 roomId 确定性派生：'r' + SHA256(core_pub || device_pub) 前 22 字符的 base64url——
    // 双方各自可算（互相知道对方公钥），无需通信协商；被吊销设备预计算抢房只造成
    // join 失败（KK 握手必然失败），无害。
    const dev = this.registry.get(deviceId);
    const derived = crypto.createHash('sha256')
      .update(this.identity.publicKey)
      .update(Buffer.from(deviceId, 'utf8'))
      .update(Buffer.from(dev?.pubkey ?? '', 'utf8'))
      .digest();
    const roomId = 'r' + derived.subarray(0, 17).toString('base64url');
    const conn = new RelayConnection(this.identity);
    conn.onPayload = (payload) => this.handleDevicePayload(deviceId, payload);
    // 常住方：对端离线/回归由连接自身处理（peer-left → waiting 待命，
    // 新 m1 → 原地重握手）——服务层只观察状态迁移。
    conn.onPeerLeft = () => {
      this.ctx.emit('remote/device-offline', deviceId, 'peer-left');
      this.ensureHeartbeat(); // 心跳维持房间（无连接时它会自停）
    };
    conn.onRehandshake = (outcome) => {
      this.registry.touch(deviceId);
      this.ctx.emit('remote/device-online', deviceId);
      this.reconnectAttempt = 0;
      void outcome; // transport 已在连接内换新；adoptConnection 只做登记
      this.sendResync(deviceId);
      this.resetMuxForDevice(deviceId);
    };
    // onClose 不在此挂——统一由 adoptConnection 接管时挂（见彼处注释）
    try {
      const outcome = await conn.connectAndHandshake(
        { url: this.options.relayUrl, roomId, tlsPin: this.options.tlsPin || undefined, targetDevicePubkey: device.pubkey,
          // 首握等待窗：兜「对端在房但 m1 丢失」的抖动判定；超时走
          // holdForPeer 占座驻留（房间常驻，对端随到随握手），不弃房重拨。
          waitFirstMsgMs: 15_000 },
        async () => false, // KK 路径不进 SAS
      );
      this.registry.touch(deviceId);
      this.adoptConnection(deviceId, conn, outcome.transport);
      this.ctx.emit('remote/device-online', deviceId);
      this.reconnectAttempt = 0;
      this.sendResync(deviceId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 首握超时 = 对端不在线 → 占座驻留：房间保留（ping 保活），
      // 对端 m1 到达即在同一条 ws 上握手（onRehandshake 恢复在线）。会合
      // 与本端重试节律解耦——重启/退避间隙无相位空窗。
      if (msg.includes('handshake timeout')) {
        conn.holdForPeer();
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.adoptConnection(deviceId, conn, null);
        this.ctx.logger.info(`[remote-link] ${deviceId} 占座驻留（房间 ${roomId}，等对端上线）`);
        return;
      }
      this.lastError = msg;
      // sever 而非 close：失败路径 RST 立断，不占房。
      conn.sever('connect-failed');
      // join 被拒（room-unavailable）= 房里有人——大概率是手机在撞门窗内。
      // 手机 7s 循环 vs PC 退避重拨形成「拍手游戏」死锁（双端交替占房互斥永不相遇），
      // 常规退避只会恶化（退避拉长 → 错过手机间隙更多）；改 1s 短重试快速进房，
      // 进房即稳定占座（首握窗 15s 覆盖手机下两轮撞门）。其余错误（dial 失败/频控）
      // 常规退避。
      if (msg.includes('room-unavailable')) {
        this.reconnectAttempt = 0;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          void this.runDeviceConnection(deviceId);
        }, 1_000);
        this.reconnectTimer.unref();
        return;
      }
      this.scheduleReconnect(deviceId);
    }
  }

  /** transport 仅在线会话形态非空；占座驻留形态传 null——恢复在线经 onRehandshake */
  private adoptConnection(
    deviceId: string,
    conn: RelayConnection,
    transport: { send: import('ac-noise-core').TransportCipher; recv: import('ac-noise-core').TransportCipher } | null,
  ): void {
    // RelayConnection 内部已持有 transport；这里只挂回调与登记
    conn.onPayload = conn.onPayload ?? ((payload) => this.handleDevicePayload(deviceId, payload));
    const prev = this.connections.get(deviceId);
    if (prev && prev !== conn) {
      prev.onClose = null; // 替换前摘钩——旧链的 superseded 关闭不得误触发下线的清理
      prev.close('superseded');
    }
    // onClose 统一在此挂：手机离线后 relay 销房 RST，若连接内态已 closed
    // 但服务层无人通知 → connections 残留死链、status 恒报在线、重连永不触发，
    // 手机在派生房空撞门卡「正在连接」。配对与 KK 路径收敛到同一漏斗——
    // 两份 onClose 迟早走散。
    conn.onClose = (reason) => {
      // 新链已替换本链（superseded 摘钩在前，理论上到不了这里——防御性保留）
      if (this.connections.get(deviceId) !== conn) return;
      this.connections.delete(deviceId);
      this.closeMuxForDevice(deviceId);
      // 退避计数随断链归零（断链 = 新周期，退避应从 1s 重新爬）
      this.reconnectAttempt = 0;
      this.ctx.emit('remote/device-offline', deviceId, reason);
      this.scheduleReconnect(deviceId);
    };
    this.connections.set(deviceId, conn);
    // 在线会话（transport 非空）才下发 mux/ready；占座驻留等待 onRehandshake
    if (transport) this.resetMuxForDevice(deviceId);
    this.ensureHeartbeat();
  }

  private scheduleReconnect(deviceId: string): void {
    if (!this.options.autoReconnect) return;
    if (!this.registry.get(deviceId)) return; // 已吊销
    // 单槽记账：reconnectTimer 是服务级单槽（非按设备）——重拨前先清在途定时器，
    // 否则旧设备的退避定时器残留，新设备的重连请求被它覆盖丢失
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.reconnectAttempt);
    const jitter = delay * (0.8 + Math.random() * 0.4);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runDeviceConnection(deviceId);
    }, jitter);
  }

  /** 常驻心跳懒拉起（有连接才有定时器——pnpm dev 自退纪律） */
  private ensureHeartbeat(): void {
    if (this.heartbeatTimer || this.connections.size === 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.connections.size === 0) {
        this.disposeHeartbeat();
        return;
      }
      for (const conn of this.connections.values()) conn.ping();
    }, 30000);
  }

  private disposeHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // ============ RPC 转发（全放行；deliver 强制改写保留） ============

  /**
   * 远程设备发来的 rpc/call 帧的处理入口（relay-connection 解密后回调）。
   * forwardRpc → webServer.callRpc → 加密回帧。
   */
  private handleDevicePayload(deviceId: string, payload: LinkPayload): void {
    // Mux 逻辑流帧（cr-2158）：与旧 rpc/call 按 type 分流，共用同一条加密链路
    if (typeof payload.type === 'string' && payload.type.startsWith('mux/')) {
      const device = this.registry.get(deviceId);
      if (!device) return;
      const frame = payload as unknown as {
        type: string;
        generation?: number;
        data?: Record<string, unknown>;
      };
      if (!this.muxServers.has(deviceId)) this.resetMuxForDevice(deviceId);
      const server = this.muxServers.get(deviceId);
      if (!server) return;
      server.handleFrame({
        type: frame.type,
        generation: frame.generation,
        data: frame.data,
      });
      return;
    }
    if (payload.type !== 'rpc/call') {
      // 出站语义的帧不应入站——忽略（与 web-server 同款纪律）
      return;
    }
    const device = this.registry.get(deviceId);
    if (!device) return;
    const call = payload.data as { method?: string; requestId?: string; params?: unknown; supportsGzip?: unknown } | undefined;
    if (!call || typeof call.method !== 'string' || typeof call.requestId !== 'string') return;
    const { method, requestId, params } = call;
    const startedAt = Date.now();
    void (async () => {
      let result: unknown;
      let error: string | undefined;
      try {
        result = await this.forwardRpc(device, method, params);
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      // 设备审计（cr-2150）：方法类别 / 结果 / 字节 / 耗时——不记 params 与正文
      const resultBytes = error
        ? error.length
        : (() => {
          try {
            if (result === undefined) return 0;
            return String(JSON.stringify(result)).length;
          } catch {
            return 0;
          }
        })();
      this.audit(deviceId, method, !error, auditCategoryOf(method), resultBytes, Date.now() - startedAt, error ? 'error' : undefined);
      const conn = this.connections.get(deviceId);
      if (!conn) return;
      result = this.truncateRemoteResult(result);
      // RPC 应答压缩：协商位（call.supportsGzip）在才压——旧壳拿压缩形态当
      // 普通结果会解不出。错误应答是短文本，无压缩面。阈值与 http-bridge 同款语义
      //（2KB；RPC result 全 JSON 无需 content-type 白名单）。
      let resultField: unknown = result;
      let gz = false;
      if (!error && call.supportsGzip === true) {
        const serialized = JSON.stringify(result);
        if (serialized.length > RPC_GZIP_MIN_BYTES) {
          const packed = await gzipAsync(Buffer.from(serialized));
          resultField = packed.toString('base64url');
          gz = true;
        }
      }
      const frame: LinkPayload = error
        ? { type: 'rpc/result', data: { requestId: call.requestId, ok: false, error } }
        : gz
          ? { type: 'rpc/result', data: { requestId: call.requestId, ok: true, gz: true, resultB64: resultField } }
          : { type: 'rpc/result', data: { requestId: call.requestId, ok: true, result } };
      try {
        conn.sendPayload(frame);
      } catch { /* 连接已断——忽略 */ }
    })();
  }

  /**
   * 远程应答尺寸兜底：记录条数分页挡不住单轮超大（subcalls 投影后单条
   * 可达数百 KB）。超阈值的 records 从尾部截断保最近 2 条，hasMore 标记让前端
   * 自然上翻续拉——小步分页，不影响正确性。非 records 形态原样放行。
   */
  truncateRemoteResult(result: unknown): unknown {
    if (!result || typeof result !== 'object' || !Array.isArray((result as { records?: unknown[] }).records)) return result;
    const serialized = JSON.stringify(result);
    if (serialized.length <= MAX_REMOTE_RESULT_BYTES) return result;
    const r = result as { records: unknown[]; hasMore?: boolean; truncated?: boolean };
    r.records = r.records.slice(-2); // 保底最近 2 条（至少有反馈，不留空屏）
    r.hasMore = true;
    r.truncated = true;
    return r;
  }

  /** deliver 改写 + webServer.callRpc（全放行；进程级破坏性方法拒转——RPC_FORWARD_DENY） */
  private async forwardRpc(device: RemoteDevice, method: string, params: unknown): Promise<unknown> {
    if (RPC_FORWARD_DENY.has(method)) {
      throw new Error('remote: 方法不允许远程调用（进程级破坏性操作）：' + method);
    }
    let forwardParams = params;
    // 远程大应答止血：session/history 按记录条数分页挡不住
    // 「单轮超大」的会话（subcalls 投影展开后 50 条仍 1.28MB，移动网络必炸）。
    // 远程路径强制 limit=8（对齐前端首屏 5 轮量级），已有 limit 一律钳到 ≤8。
    // 桌面 webui 不经此路径不受影响。
    if (method === 'session/history' && params && typeof params === 'object') {
      const p = params as Record<string, unknown>;
      const asked = typeof p.limit === 'number' ? p.limit : undefined;
      const capped = asked === undefined ? 8 : Math.min(asked, 8);
      // lite 视图：steps 工具调用截断为摘要——重会话 98.7% 体积在
      // run_code 轨迹，移动端打开必须瘦身；前端传 view 时不覆盖。
      if (p.view !== undefined) {
        if (asked !== capped) forwardParams = { ...p, limit: capped };
      } else {
        forwardParams = { ...p, limit: capped, view: 'lite' };
      }
    }
    if (DELIVER_METHODS.has(method) && forwardParams && typeof forwardParams === 'object') {
      const p = { ...(forwardParams as Record<string, unknown>) };
      // sender=user：sender 是直答桶键的唯一输入（pairKey(sender,
      // agentId)）——remote: 前缀会让移动端 1v1 消息落桶 remote:xxx~agent，与
      // 桌面 user~agent 分裂（流式门控拦帧、历史读不回、conv-settings 错桶）。
      // 手机 = viewer 的另一块表面，端点身份不变；设备溯源留在链路层（deviceId
      // 在手），不进信封。强制改写保留——防配对设备伪造 sender 注入 agent⇄agent
      // 桶（正本：docs/design/archive/session/remote-deliver-sender-ruling.md）。
      p.sender = 'user';
      p.source = 'user';
      // access 不在此改写：web-api deliver 边界剥除遗留值——手机与桌面
      // 同语义〔沙箱缺省 + 权限门〕
      forwardParams = p;
    }
    // 经注册中心转发（webServer.callRpc——ac-web-server 的唯一新增公共面）。
    // inject 声明保证 webServer 在场；此处经 ctx.get 解析（跨服务深链纪律）。
    const webServer = this.ctx.get('webServer') as { callRpc?: (method: string, params?: unknown) => Promise<unknown> } | undefined;
    if (!webServer || typeof webServer.callRpc !== 'function') throw new Error('remote: webServer.callRpc unavailable');
    return webServer.callRpc(method, forwardParams);
  }

  /**
   * 重同步信令：设备上线/重握手成功时直发一帧 remote/resync——
   * 手机前端收到后重拉 interaction/list 与会话历史对账。投递保证从「至多
   * 一次」（事件帧失败即弃）升级为「至少一次」（断链期间丢失的问卡/审批卡
   * 在链路恢复时必然补达）。信令无载荷：恢复动作是纯前端拉取（RPC 面走
   * 加密链路，无需服务端预备数据）。
   */
  private sendResync(deviceId: string): void {
    const conn = this.connections.get(deviceId);
    if (!conn) return;
    // 结构化 resync 信令（cr-2151）：per-device generation 单调递增 + issuedAt；
    // 旧壳只认 type 不读 data 仍兼容（额外字段无害）。snapshot 留待后续接入账本游标。
    const generation = (this.resyncGenerations.get(deviceId) ?? 0) + 1;
    this.resyncGenerations.set(deviceId, generation);
    try {
      conn.sendPayload({
        type: 'remote/resync',
        data: { generation, issuedAt: Date.now(), protocol: 1 },
      });
    } catch { /* 连接已断——下次上线再补 */ }
  }

  /** per-device resync generation 计数（reconnect/rehandshake 触发递增） */
  private resyncGenerations = new Map<string, number>();

  // ============ 下行事件单播 ============

  /**
   * 事件下行入口（ws-bridge 同款订阅姿势的远程版：只单播在线设备）。
   *
   * 单批器漏斗：全部下行帧经 WireBatcher 合批出口——逐帧直发时供给速率无界，
   * 流式期工具事件突发叠加 delta 批帧轻易越过 relay 帧闸
   * （30/s）→ 静默 close → 断链重连风暴（ask_questions 执行瞬间
   * tool/started + after-execute + interaction/opened + after-step 连发即死链，
   * 问题卡帧恰好丢失）。漏斗把供给速率定为窗口常量（100ms → 稳态 ≤10 帧/s，
   * 结构性低于闸值）；交互类帧（durable-interaction/* 等）原生直发保投递延迟。
   *
   * delta 家族仍走 LlmDeltaBatcher（投影 + llm/delta-batch 词汇与前端解包
   * 契约共享），其批帧产出作为一帧进 WireBatcher 排队——两批器串联，
   * 出口唯一。
   */
  private deltaBatcher = new LlmDeltaBatcher((batchArgs) => {
    this.wireBatcher.push(LLM_DELTA_BATCH, [batchArgs]);
  });

  private wireBatcher = new WireBatcher((frame) => {
    this.sendToReadDevices(frame as unknown as LinkPayload);
  });

  /** 行卸载清空在途批（不丢帧；批器属行生命周期——卸载即下行面消失） */
  private flushDeltas(): void {
    this.deltaBatcher.flushNow();
    this.wireBatcher.flushNow();
  }

  broadcastEvent(type: string, args: unknown[]): void {
    // 清单/过滤/整形住共享目录（ac-wire-format createBridgeCatalog——
    // 订阅侧 index.ts 持实例先 wire 再入此），此处只管批器与单播。
    if (type === 'llm/delta') {
      this.deltaBatcher.push(args[0], args[1], args[2]);
      return;
    }
    // delta-end 边界帧本身照发（若在此提前 return 吞掉帧，前端 feed-core 的
    // 工具占位升级/参数清理/thinking 收束会在手机端静默失效；flush 只是保序
    // 前置，帧下发语义与 ws-bridge 侧 flush+forward 同源）
    if (type === 'llm/delta-end') {
      this.deltaBatcher.flushNow(); // 批内 delta 先于边界帧
      this.wireBatcher.flushNow(); // 在途批先出（直发帧不得早于先到帧）
    }
    this.wireBatcher.push(type, args);
  }

  /**
   * 原生通知直出（cr-2148）：轻量 remote/notify 帧直发（不经 WireBatcher
   * 批窗——通知时延敏感且量级稀少），只发 read 档在线设备。手机端
   * RemoteSession 原生消费并弹系统通知，不依赖 WebView 存活。
   */
  sendNotify(note: { title: string; body: string; tag: string; conversationId?: string; kind: string }): void {
    this.sendToReadDevices(this.notifyFrameOf(note));
  }

  /** 安全提醒（cr-2156）：发给除触发设备外的其他在线 read 设备（新设备配对/登录） */
  sendNotifyExcept(
    exceptDeviceId: string,
    note: { title: string; body: string; tag: string; conversationId?: string; kind: string },
  ): void {
    this.sendToReadDevices(this.notifyFrameOf(note), exceptDeviceId);
  }

  private notifyFrameOf(note: { title: string; body: string; tag: string; conversationId?: string; kind: string }): LinkPayload {
    return {
      type: 'remote/notify',
      data: {
        title: note.title,
        body: note.body,
        tag: note.tag,
        ...(note.conversationId !== undefined ? { conversationId: note.conversationId } : {}),
        kind: note.kind,
      },
    };
  }

  /** 单播全部 read 档在线设备（exceptDeviceId：安全提醒跳过触发者自身） */
  private sendToReadDevices(frame: LinkPayload, exceptDeviceId?: string): void {
    // read 过滤（scopes 仅存此语义）：下行事件全是会话内容流（llm/delta、
    // tool 轨迹等），chat-only（无 read 档）设备不应实时收明文——「能发不能看」
    // 的权限设计。
    for (const [deviceId, conn] of this.connections) {
      if (exceptDeviceId !== undefined && deviceId === exceptDeviceId) continue;
      const device = this.registry.get(deviceId);
      if (!device || !device.scopes.includes('read')) continue;
      try {
        conn.sendPayload(frame);
      } catch { /* 单个失败不影响其余 */ }
    }
  }

  /** 审计查询面（cr-2156）：最近 limit 条（上限 500，只读元数据） */
  auditEntries(limit = 200): RemoteAuditEntry[] {
    const n = Number.isFinite(limit) ? Math.max(0, Math.min(500, Math.floor(limit))) : 200;
    return readAudit(this.dataRoot, n).slice(-n);
  }

  /** 审计落盘入口（S1 / cr-2150）：生命周期与 RPC 元数据，不含内容/密钥 */
  audit(
    deviceId: string,
    action: string,
    ok: boolean,
    category: RemoteAuditCategory = 'lifecycle',
    bytes?: number,
    ms?: number,
    reason?: string,
  ): void {
    appendAudit(this.dataRoot, {
      ts: Date.now(),
      deviceId,
      category,
      action,
      ok,
      ...(bytes !== undefined ? { bytes } : {}),
      ...(ms !== undefined ? { ms } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  /** 连接测试口（测试直接注入 FakeConn 用） */
  testInjectConnection(deviceId: string, conn: RelayConnection): void {
    this.connections.set(deviceId, conn);
    this.ensureHeartbeat();
  }

}

declare module '@agentchat/cordis' {
  interface Context {
    /** 远程链路服务（ac-remote-link 提供）：设备/配对/连接管理 + RPC 转发 */
    remoteLink: RemoteLinkService;
  }
}