// ============================================================
// ac-im-qqbot —— QQ 官方机器人适配器纯库（cr-1404 inbound P2）
//
// 实现 ac-inbound-core 的 ChannelAdapter 契约；协议实现是数据不是行
//（新增 IM 平台 = 新增适配器包，ac-inbound-row 零改动）。
//
// 网关移植自 scripts/qq-bridge/qqgateway.mjs（附录 B 明言移植；该桥接脚本已于
// cr-1458 退役——历史见 git），保留
// 四道实测修复（附录 A #4 的 10 小时重连风暴事故教训）：
//   ① READY/RESUMED 才重置退避——ws open 只是传输握手，IDENTIFY 仍可能
//      4004 失败；早清零 = 恒定 2s 重连 → 平台限流封禁
//   ② 4004 强制 token 失效重取（token 2h 过期）
//   ③ 限流（100017）长退避，不火上浇油
//   ④ 连败熔断（30 分钟长退避 + onFatal 告警）
//
// 退避数值计算走 ac-inbound-core BackoffCalculator（纯库单测），本包只
// 做 IO 与状态机编排。
// ============================================================
import WS from 'ws';
import { BackoffCalculator } from 'ac-inbound-core';
import type {
  ChannelAdapter,
  ChannelStartOptions,
  InboundAttachment,
  InboundMessage,
  OutboundMedia,
  Recipient,
  SendResult,
} from 'ac-inbound-core';

const API = 'https://api.sgroup.qq.com';
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
/** C2C + 群@ 双事件位（官方 intents） */
const INTENT_C2C_GROUP = 1 << 25;

/** 关闭码释义（官方文档） */
const CLOSE_REASONS: Record<number, string> = {
  4004: '认证失败',
  4006: '无效 session',
  4007: 'seq 错误',
  4008: '发送 payload 过快',
  4009: '连接过期',
  4010: '无效 shard',
  4011: '连接需要重连',
  4012: '无效 version',
  4013: '无效 intents',
  4914: '机器人已下线/仅沙箱',
  4915: '机器人被封禁',
};

export interface QqBotConfig {
  appId: string;
  clientSecret: string;
}

// ============================================================
// 消息解析（纯函数——单测面，零 IO）
// ============================================================

/** QQ 事件帧形状（只用到的字段；raw 原样留给 InboundMessage.raw） */
export interface QqEvent {
  t?: string;
  d?: {
    id?: string;
    content?: string;
    group_openid?: string;
    author?: { user_openid?: string; member_openid?: string; username?: string };
    attachments?: Array<{ content_type?: string; filename?: string; url?: string }>;
    timestamp?: string;
  };
}

/** 群事件（GROUP_AT_MESSAGE_CREATE）；C2C 走 user_openid */
export function isGroupEvent(event: QqEvent): boolean {
  return event.t === 'GROUP_AT_MESSAGE_CREATE';
}

/**
 * 来源 openid（回程路由键）：
 *   · C2C = author.user_openid（私聊对象）
 *   · 群  = group_openid（回程发到群）
 * 群消息的发言者另取 member_openid（from.id）——白名单按发言者判。
 */
export function openidOf(event: QqEvent): string {
  const d = event.d ?? {};
  return isGroupEvent(event) ? (d.group_openid ?? '') : (d.author?.user_openid ?? '');
}

/** 附件 → InboundAttachment（图片按 content_type 或扩展名判定；鉴权 URL 原样带，P4 才转存） */
export function attachmentsOf(event: QqEvent): InboundAttachment[] {
  const raw = Array.isArray(event.d?.attachments) ? event.d!.attachments! : [];
  const out: InboundAttachment[] = [];
  for (const a of raw) {
    const url = typeof a.url === 'string' ? a.url : '';
    if (url === '') continue;
    const isImage = /^image\//i.test(String(a.content_type ?? ''))
      || /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(a.filename ?? url));
    out.push({
      kind: isImage ? 'image' : 'file',
      url,
      ...(typeof a.content_type === 'string' ? { mime: a.content_type } : {}),
    });
  }
  return out;
}

/**
 * 事件 → InboundMessage。纯图片消息 text 为空也不返回 null（附录 A #6：
 * 首行 if(!text) return 会静默吞掉）——由行按 attachments 决定处理方式。
 * 非消息事件（READY/RESUMED 等）返回 null。
 */
export function toInboundMessage(event: QqEvent, channel: string): InboundMessage | null {
  if (event.t !== 'C2C_MESSAGE_CREATE' && event.t !== 'GROUP_AT_MESSAGE_CREATE') return null;
  const d = event.d ?? {};
  const attachments = attachmentsOf(event);
  const text = String(d.content ?? '').trim();
  if (text === '' && attachments.length === 0) return null; // 真空消息才丢
  const group = isGroupEvent(event);
  const fromId = group ? (d.author?.member_openid ?? openidOf(event)) : (d.author?.user_openid ?? '');
  return {
    channel,
    // 群标记（cr-1410）：行侧据 groupId 在场判「群消息未支持」而非误当私聊
    ...(group && openidOf(event) !== '' ? { groupId: openidOf(event) } : {}),
    from: {
      id: fromId,
      ...(typeof d.author?.username === 'string' && d.author.username !== '' ? { name: d.author.username } : {}),
    },
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    msgId: String(d.id ?? ''),
    at: typeof d.timestamp === 'string' && d.timestamp !== '' ? Date.parse(d.timestamp) || Date.now() : Date.now(),
    raw: event,
  };
}

// ============================================================
// REST（token + C2C 发送）
// ============================================================

interface TokenState {
  token: string;
  exp: number;
}

async function fetchToken(cfg: QqBotConfig, state: TokenState, force: boolean, log: (l: string) => void): Promise<string> {
  const now = Date.now();
  if (!force && state.token !== '' && now < state.exp - 300_000) return state.token;
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: cfg.appId, clientSecret: cfg.clientSecret }),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (typeof j.access_token !== 'string' || j.access_token === '') {
    throw new Error('取 token 失败: ' + JSON.stringify(j).slice(0, 200));
  }
  state.token = j.access_token;
  const ttl = Number(j.expires_in) || 7200;
  state.exp = now + ttl * 1000;
  log('token 已刷新（有效 ' + Math.round(ttl / 60) + ' 分钟）');
  return state.token;
}

/**
 * C2C 富媒体发送（cr-1492）：URL 形态上传（POST /v2/users/{openid}/files，
 * 官方支持 url/file 两种）拿 file_info → msg_type=7 发送。文件上限 100MB；
 * 与文本同享被动锚（60 分钟窗口，cr-1490）与 msg_seq 递增（cr-1445）。
 */
async function sendC2CMedia(
  cfg: QqBotConfig,
  state: TokenState,
  log: (l: string) => void,
  to: Recipient,
  media: OutboundMedia,
  msgRef: string | undefined,
): Promise<SendResult> {
  try {
    const tk = await fetchToken(cfg, state, false, log);
    // 1) 上传拿 file_info（url 形态——平台拉取转存）
    const up = await fetch(API + '/v2/users/' + encodeURIComponent(to.id) + '/files', {
      method: 'POST',
      headers: { Authorization: 'QQBot ' + tk, 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_type: 1, url: media.url, srv_file_id: 'cr-1492-' + Date.now() }),
    });
    const upTxt = await up.text();
    if (!up.ok) {
      if (up.status === 401) state.exp = 0;
      return { ok: false, error: 'upload media ' + up.status + ' ' + upTxt.slice(0, 200) };
    }
    const fileInfo = ((upTxt === '' ? {} : JSON.parse(upTxt)) as { file_info?: string }).file_info;
    if (typeof fileInfo !== 'string' || fileInfo === '') {
      return { ok: false, error: 'upload media 响应无 file_info: ' + upTxt.slice(0, 160) };
    }
    // 2) 发送（msg_type=7；seq 与文本同规——行侧供给优先，cr-1796）
    const body: Record<string, unknown> = { msg_type: 7, msg_seq: outboundSeq(to, msgRef), media: { file_info: fileInfo } };
    if (msgRef !== undefined && msgRef !== '') body.msg_id = msgRef;
    const r = await fetch(API + '/v2/users/' + encodeURIComponent(to.id) + '/messages', {
      method: 'POST',
      headers: { Authorization: 'QQBot ' + tk, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const txt = await r.text();
    if (!r.ok) {
      if (r.status === 401) state.exp = 0;
      return { ok: false, error: 'sendMedia ' + r.status + ' ' + txt.slice(0, 200) };
    }
    const j = (txt === '' ? {} : JSON.parse(txt)) as { id?: string };
    return { ok: true, ...(typeof j.id === 'string' ? { messageId: j.id } : {}) };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * per-msg_id 发送序号（进程内）——被动回复去重键 (msg_id, msg_seq)，分片/多次回复
 * 须递增（cr-1445）。cr-1796 起只是**兜底**：适配器被行侧装配时序号由行经 Recipient.seq
 * 持久化供给（outboundSeq）——本 Map 随宿主重启清零回 1，与重启前已发的回复撞键，
 * QQ 静默丢弃（12-16 实锤：派活终稿整条丢失、平台 2xx、日志零痕迹）。
 * QQ 官方另限同 msg_id 最多 5 条被动回复（被动窗口内）。
 */
export const msgSeqCounters = new Map<string, number>();
export function nextMsgSeq(msgId: string): number {
  const next = (msgSeqCounters.get(msgId) ?? 0) + 1;
  // 上限防泄漏：msg_id 数量有限（每条入站消息一个），但长时间运行仍清老条目
  if (msgSeqCounters.size > 2000) msgSeqCounters.clear();
  msgSeqCounters.set(msgId, next);
  return next;
}

/**
 * 出向 msg_seq 取值（cr-1796）：行侧供给（Recipient.seq，随配对表持久化）优先；
 * 无供给（适配器独立使用）退进程内计数。主动消息（无 msgRef）不进 msg_id 空间，seq 恒 1 合法。
 */
function outboundSeq(to: Recipient, msgRef: string | undefined): number {
  if (msgRef === undefined || msgRef === '') return 1;
  return to.seq ?? nextMsgSeq(msgRef);
}

/** C2C 发送（msgRef 在场即被动回复锚——单聊 60 分钟窗口内有效，cr-1490） */
async function sendC2C(
  cfg: QqBotConfig,
  state: TokenState,
  log: (l: string) => void,
  to: Recipient,
  content: string,
  msgRef: string | undefined,
): Promise<SendResult> {
  try {
    const tk = await fetchToken(cfg, state, false, log);
    // cr-1445 msg_seq 按 msg_id 递增：QQ 官方被动回复（同 msg_id）以 (msg_id, msg_seq)
    // 去重——恒 msg_seq:1 时同一消息的多个分片/多次回复只有第一条送达（实测：长终稿
    // 分片只收到第一片）。cr-1796：序号由行侧持久化供给（outboundSeq），进程内计数只兜底。
    const body: Record<string, unknown> = { msg_type: 0, content, msg_seq: outboundSeq(to, msgRef) };
    if (msgRef !== undefined && msgRef !== '') body.msg_id = msgRef;
    const r = await fetch(API + '/v2/users/' + encodeURIComponent(to.id) + '/messages', {
      method: 'POST',
      headers: { Authorization: 'QQBot ' + tk, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const txt = await r.text();
    if (!r.ok) {
      if (r.status === 401) state.exp = 0; // token 失效 → 下次重取
      return { ok: false, error: 'sendC2C ' + r.status + ' ' + txt.slice(0, 200) };
    }
    const j = (txt === '' ? {} : JSON.parse(txt)) as { id?: string };
    return { ok: true, ...(typeof j.id === 'string' ? { messageId: j.id } : {}) };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ============================================================
// 网关（WS 连接状态机）
// ============================================================

interface GatewayDeps {
  cfg: QqBotConfig;
  state: TokenState;
  channel: string;
  log: (line: string) => void;
  onMessage: (msg: InboundMessage) => void;
  onFatal: (code: number, reason: string) => void;
}

class QqGateway {
  private ws: WS | null = null;
  private seq: number | null = null;
  private sessionId: string | null = null;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private hbAcked = true;
  private authFails = 0;
  private readonly backoff = new BackoffCalculator();
  private stopped = false;
  private readonly deps: GatewayDeps;

  constructor(deps: GatewayDeps) {
    this.deps = deps;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await fetchToken(this.deps.cfg, this.deps.state, true, this.deps.log);
    await this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearHeartbeat();
    try { this.ws?.close(1000); } catch { /* 已断 */ }
  }

  private log(line: string): void {
    this.deps.log('[qqbot] ' + line);
  }

  private async gatewayUrl(): Promise<string> {
    const tk = await fetchToken(this.deps.cfg, this.deps.state, false, this.deps.log);
    const r = await fetch(API + '/gateway', { headers: { Authorization: 'QQBot ' + tk } });
    const txt = await r.text();
    if (!r.ok) {
      const err = new Error('GET /gateway ' + r.status + ' ' + txt.slice(0, 220));
      (err as Error & { body?: string }).body = txt;
      throw err;
    }
    const j = JSON.parse(txt) as { url?: string };
    if (typeof j.url !== 'string' || j.url === '') throw new Error('gateway 响应无 url: ' + txt.slice(0, 160));
    return j.url;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let url: string;
    try {
      url = await this.gatewayUrl();
    } catch (err: unknown) {
      const body = String((err as { body?: string }).body ?? '') + (err instanceof Error ? err.message : '');
      if (body.includes('100017') || body.includes('频率限制')) {
        this.log('⚠ /gateway 被限流（100017），退避 10 分钟');
        this.scheduleReconnect(600_000, 'rate-limit');
        return;
      }
      throw err;
    }
    this.log('连接网关 ' + url);
    const ws = new WS(url);
    this.ws = ws;
    let identified = false;

    ws.on('open', () => { /* 只握手成功——不重置退避（等 READY） */ });

    ws.on('message', (raw) => {
      let f: { op?: number; s?: number | null; t?: string; d?: Record<string, unknown> };
      try { f = JSON.parse(String(raw)) as typeof f; } catch { return; }
      if (typeof f.s === 'number') this.seq = f.s;
      const d = f.d ?? {};
      if (f.op === 10) {
        const iv = Number(d.heartbeat_interval) || 30_000;
        if (this.sessionId !== null && this.seq !== null) {
          this.send({ op: 6, d: { token: 'QQBot ' + this.deps.state.token, session_id: this.sessionId, seq: this.seq } });
          this.log('尝试 RESUME');
        } else {
          this.send({ op: 2, d: { token: 'QQBot ' + this.deps.state.token, intents: INTENT_C2C_GROUP, shard: [0, 1], properties: {} } });
        }
        this.startHeartbeat(iv);
        return;
      }
      if (f.op === 11) { this.hbAcked = true; return; }
      if (f.op === 7) { this.log('服务端要求重连'); try { ws.close(4000); } catch { /* 已断 */ } return; }
      if (f.op === 9) {
        this.log('Session 失效，清空后重新 IDENTIFY');
        this.sessionId = null;
        this.seq = null;
        try { ws.close(4000); } catch { /* 已断 */ }
        return;
      }
      if (f.op === 0) {
        if (f.t === 'READY') {
          identified = true;
          const user = (d.user as { username?: string } | undefined)?.username ?? '';
          this.sessionId = typeof d.session_id === 'string' ? d.session_id : null;
          this.backoff.recordSuccess(); // ← 只有真正上线才重置
          this.authFails = 0;
          this.log('已上线：' + user + '（session=' + String(this.sessionId) + '）');
        } else if (f.t === 'RESUMED') {
          identified = true;
          this.backoff.recordSuccess();
          this.log('会话已恢复（RESUMED）');
        } else {
          const msg = toInboundMessage({ t: f.t, d }, this.deps.channel);
          if (msg !== null) {
            try { this.deps.onMessage(msg); } catch (err: unknown) {
              this.log('消息处理异常: ' + (err instanceof Error ? err.message : String(err)));
            }
          }
        }
        return;
      }
    });

    ws.on('error', (err) => { this.log('WS 错误: ' + err.message); });

    ws.on('close', (code, reasonBuf) => {
      this.clearHeartbeat();
      if (this.stopped) return;
      const reason = CLOSE_REASONS[code] ?? String(reasonBuf);
      this.log('连接断开 code=' + code + ' ' + reason);
      if (code === 4914 || code === 4915) {
        this.log('致命关闭码 ' + code + '：' + reason + '（不重连，需去开放平台处理）');
        this.stopped = true;
        this.deps.onFatal(code, reason);
        return;
      }
      if (code === 4004) {
        this.authFails += 1;
        this.deps.state.exp = 0; // 强制下次重取 token
        this.log('认证失败累计 ' + this.authFails + ' 次，已强制 token 失效');
        if (this.authFails >= 5) {
          this.log('⚠ 连续 5 次认证失败：检查 appId/clientSecret 是否被重置、机器人是否被下线');
          this.deps.onFatal(4004, '连续认证失败');
        }
      }
      this.scheduleReconnect(undefined, 'close-' + code);
    });

    // 握手超时（开了但迟迟没 READY）
    const handshakeTimer = setTimeout(() => {
      if (!identified && !this.stopped && ws === this.ws) {
        this.log('握手超时（20s 未 READY），主动断开');
        try { ws.close(4000); } catch { /* 已断 */ }
      }
    }, 20_000);
    handshakeTimer.unref();
  }

  /** delay 显式传入（限流）覆盖指数退避；熔断走长退避（退避计算在纯库） */
  private scheduleReconnect(delay: number | undefined, why: string): void {
    if (this.stopped) return;
    const decision = this.backoff.recordFailure(delay);
    this.log(Math.round(decision.waitMs / 1000) + 's 后重连（第 ' + decision.attempts + ' 次，原因 ' + why + '）');
    if (decision.fatal) {
      this.log('⛔ 连续失败 ' + decision.totalFails + ' 次，转入 30 分钟长退避（不再密集重试）');
      this.deps.onFatal(0, '连续失败 ' + decision.totalFails + ' 次');
    }
    const timer = setTimeout(() => {
      this.connect().catch((err: unknown) => {
        this.log('重连异常: ' + (err instanceof Error ? err.message : String(err)));
        this.scheduleReconnect(undefined, 'exception');
      });
    }, decision.waitMs);
    timer.unref();
  }

  private send(obj: Record<string, unknown>): void {
    try { this.ws?.send(JSON.stringify(obj)); } catch (err: unknown) {
      this.log('发送失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  private startHeartbeat(interval: number): void {
    this.clearHeartbeat();
    this.hbAcked = true;
    this.hbTimer = setInterval(() => {
      if (!this.hbAcked) {
        this.log('心跳超时，重连');
        try { this.ws?.close(4000); } catch { /* 已断 */ }
        return;
      }
      this.hbAcked = false;
      this.send({ op: 1, d: this.seq });
    }, interval);
    this.hbTimer.unref();
  }

  private clearHeartbeat(): void {
    if (this.hbTimer !== null) { clearInterval(this.hbTimer); this.hbTimer = null; }
    this.hbAcked = true;
  }
}

// ============================================================
// 适配器工厂（ChannelAdapter 契约实现）
// ============================================================

export function createQqBotAdapter(cfg: QqBotConfig): ChannelAdapter {
  const state: TokenState = { token: '', exp: 0 };
  let gateway: QqGateway | null = null;
  let opts: ChannelStartOptions | null = null;
  return {
    id: 'qqbot',
    async start(startOpts: ChannelStartOptions): Promise<void> {
      opts = startOpts;
      gateway = new QqGateway({
        cfg,
        state,
        channel: 'qq',
        log: (line) => startOpts.log(line),
        onMessage: (msg) => startOpts.onMessage(msg),
        onFatal: (code, reason) => startOpts.onFatal(code, reason),
      });
      await gateway.start();
    },
    async send(to: Recipient, text: string, msgRef?: string): Promise<SendResult> {
      const log = opts?.log ?? ((line: string) => { console.log(line); });
      return sendC2C(cfg, state, log, to, text, msgRef);
    },
    async sendMedia(to: Recipient, media: OutboundMedia, msgRef?: string): Promise<SendResult> {
      const log = opts?.log ?? ((line: string) => { console.log(line); });
      return sendC2CMedia(cfg, state, log, to, media, msgRef);
    },
    stop(): void {
      gateway?.stop();
      gateway = null;
    },
  };
}
