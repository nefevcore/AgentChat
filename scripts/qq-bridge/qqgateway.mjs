// ============================================================
// qqgateway.mjs —— QQ 官方机器人网关（v2，替换 wechat-ai 的 QQBotGateway）
//
// 为什么不用原实现：2026-11-27 实测 10 小时重连风暴被腾讯限流（code 100017）。
// 原实现的三个缺陷：
//   ① ws.on("open") 里 attempts=0 —— 但 open 只是传输握手成功，IDENTIFY 仍可能
//      4004 失败；导致退避永不生效，恒定 2 秒重连。
//   ② token 只在 start() 取一次、从不刷新 —— 4004（认证失败）时继续用旧 token，
//      必然无限失败。
//   ③ 4004 / 100017 不设长退避 —— 认证错和限流都会被高频重试放大。
//
// 本实现：READY 才重置退避；4004 强制刷新 token；限流长退避；连败熔断告警。
// ============================================================

const API = "https://api.sgroup.qq.com";
const TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const INTENT_C2C_GROUP = 1 << 25;

// 关闭码释义（官方文档）
const CLOSE_REASONS = {
  4004: "认证失败",
  4006: "无效 session",
  4007: "seq 错误",
  4008: "发送 payload 过快",
  4009: "连接过期",
  4010: "无效 shard",
  4011: "连接需要重连",
  4012: "无效 version",
  4013: "无效 intents",
  4914: "机器人已下线/仅沙箱",
  4915: "机器人被封禁",
};

export class QQGateway {
  constructor(cfg, opts = {}) {
    this.appId = cfg.appId;
    this.clientSecret = cfg.clientSecret;
    this.log = opts.log || console.log;
    this.onMessage = opts.onMessage || (() => {});
    this.onFatal = opts.onFatal || (() => {});
    this.token = "";
    this.tokenExp = 0;
    this.ws = null;
    this.seq = null;
    this.sessionId = null;
    this.hbTimer = null;
    this.hbAcked = true;
    this.attempts = 0;         // 只在 READY 时清零
    this.authFails = 0;        // 连续 4004 计数
    this.totalFails = 0;       // 连续失败总数（熔断用）
    this.stopped = false;
    this.ready = false;
  }

  async getToken(force = false) {
    const now = Date.now();
    if (!force && this.token && now < this.tokenExp - 300000) return this.token;
    const r = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: this.appId, clientSecret: this.clientSecret }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) throw new Error("取 token 失败: " + JSON.stringify(j).slice(0, 200));
    this.token = j.access_token;
    this.tokenExp = now + (Number(j.expires_in) || 7200) * 1000;
    this.log("token 已刷新（有效 " + Math.round((Number(j.expires_in) || 7200) / 60) + " 分钟）");
    return this.token;
  }

  async gatewayUrl() {
    const tk = await this.getToken();
    const r = await fetch(API + "/gateway", { headers: { Authorization: "QQBot " + tk } });
    const txt = await r.text();
    if (!r.ok) {
      const err = new Error("GET /gateway " + r.status + " " + txt.slice(0, 220));
      err.status = r.status;
      err.body = txt;
      throw err;
    }
    const j = JSON.parse(txt);
    if (!j.url) throw new Error("gateway 响应无 url: " + txt.slice(0, 160));
    return j.url;
  }

  async start() {
    this.stopped = false;
    await this.getToken(true);
    await this.connect();
    return this;
  }

  async connect() {
    if (this.stopped) return;
    let url;
    try {
      url = await this.gatewayUrl();
    } catch (e) {
      // 限流：长退避，别火上浇油
      if (String(e.body || "").includes("100017") || /频率限制/.test(String(e.message))) {
        this.log("⚠ /gateway 被限流（100017），退避 10 分钟");
        this.scheduleReconnect(600000, "rate-limit");
        return;
      }
      throw e;
    }
    this.log("连接网关 " + url);
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;
    let identified = false;

    ws.onopen = () => { opened = true; };   // 注意：不重置 attempts，等 READY

    ws.onmessage = (ev) => {
      let f;
      try { f = JSON.parse(String(ev.data)); } catch { return; }
      const op = f.op;
      if (f.s !== undefined && f.s !== null) this.seq = f.s;

      if (op === 10) {
        const iv = (f.d && f.d.heartbeat_interval) || 30000;
        if (this.sessionId && this.seq !== null) {
          this.send({ op: 6, d: { token: "QQBot " + this.token, session_id: this.sessionId, seq: this.seq } });
          this.log("尝试 RESUME");
        } else {
          this.send({ op: 2, d: { token: "QQBot " + this.token, intents: INTENT_C2C_GROUP, shard: [0, 1], properties: {} } });
        }
        this.startHeartbeat(iv);
        return;
      }
      if (op === 11) { this.hbAcked = true; return; }
      if (op === 7) { this.log("服务端要求重连"); try { ws.close(4000); } catch { /* */ } return; }
      if (op === 9) {
        this.log("Session 失效，清空后重新 IDENTIFY");
        this.sessionId = null; this.seq = null;
        try { ws.close(4000); } catch { /* */ }
        return;
      }
      if (op === 0) {
        if (f.t === "READY") {
          identified = true;
          this.ready = true;
          this.sessionId = f.d && f.d.session_id;
          this.attempts = 0;        // ← 只有真正上线才重置
          this.authFails = 0;
          this.totalFails = 0;
          this.log("已上线：" + ((f.d && f.d.user && f.d.user.username) || "") + "（session=" + this.sessionId + "）");
        } else if (f.t === "RESUMED") {
          identified = true;
          this.ready = true;
          this.attempts = 0; this.totalFails = 0;
          this.log("会话已恢复（RESUMED）");
        } else if (f.t === "C2C_MESSAGE_CREATE" || f.t === "GROUP_AT_MESSAGE_CREATE") {
          try { this.onMessage(f); } catch (e) { this.log("消息处理异常: " + e.message); }
        }
        return;
      }
    };

    ws.onerror = (e) => { this.log("WS 错误: " + (e.message || e.type || "")); };

    ws.onclose = (ev) => {
      this.clearHeartbeat();
      this.ready = false;
      if (this.stopped) return;
      const code = ev.code;
      const reason = CLOSE_REASONS[code] || ev.reason || "";
      this.log("连接断开 code=" + code + " " + reason);

      if (code === 4914 || code === 4915) {
        this.log("致命关闭码 " + code + "：" + reason + "（不重连，需去开放平台处理）");
        this.stopped = true;
        this.onFatal(code, reason);
        return;
      }

      // 认证失败：强制刷新 token 再试（旧 token 已不可用）
      if (code === 4004) {
        this.authFails += 1;
        this.tokenExp = 0;          // 下次 getToken 必然重取
        this.log("认证失败累计 " + this.authFails + " 次，已强制 token 失效");
        if (this.authFails >= 5) {
          this.log("⚠ 连续 5 次认证失败：检查 appId/clientSecret 是否被重置、机器人是否被下线");
          this.onFatal(4004, "连续认证失败");
        }
      }

      this.scheduleReconnect(null, "close-" + code);
    };

    // 握手超时：开了但迟迟没 IDENTIFY 成功
    setTimeout(() => {
      if (!identified && !this.stopped && ws === this.ws) {
        this.log("握手超时（20s 未 READY），主动断开");
        try { ws.close(4000); } catch { /* */ }
      }
    }, 20000);
  }

  // delay 显式传入时用它（限流场景）；否则指数退避
  scheduleReconnect(delay, why) {
    if (this.stopped) return;
    this.totalFails += 1;
    this.attempts += 1;
    const backoff = Math.min(300000, 2000 * Math.pow(2, Math.min(this.attempts - 1, 7)));
    const wait = delay !== null && delay !== undefined ? delay : backoff;
    this.log(Math.round(wait / 1000) + "s 后重连（第 " + this.attempts + " 次，原因 " + why + "）");

    // 熔断：连续失败过多 → 长退避并告警，避免把接口打成封禁
    if (this.totalFails >= 20) {
      this.log("⛔ 连续失败 " + this.totalFails + " 次，转入 30 分钟长退避（不再密集重试）");
      this.onFatal(0, "连续失败 " + this.totalFails + " 次");
      setTimeout(() => { this.attempts = 0; this.connect().catch((e) => this.log("重连异常: " + e.message)); }, 1800000);
      return;
    }

    setTimeout(() => { this.connect().catch((e) => {
      this.log("重连异常: " + e.message);
      this.scheduleReconnect(null, "exception");
    }); }, wait);
  }

  send(obj) { try { this.ws && this.ws.send(JSON.stringify(obj)); } catch (e) { this.log("发送失败: " + e.message); } }

  startHeartbeat(interval) {
    this.clearHeartbeat();
    this.hbAcked = true;
    this.hbTimer = setInterval(() => {
      if (!this.hbAcked) { this.log("心跳超时，重连"); try { this.ws && this.ws.close(4000); } catch { /* */ } return; }
      this.hbAcked = false;
      this.send({ op: 1, d: this.seq });
    }, interval);
  }

  clearHeartbeat() { if (this.hbTimer) { clearInterval(this.hbTimer); this.hbTimer = null; } this.hbAcked = true; }

  stop() { this.stopped = true; this.clearHeartbeat(); try { this.ws && this.ws.close(1000); } catch { /* */ } }
}

// ---- REST 发送（不改用 qqbot.js 的 api，因为要自己管 token 刷新）----
export async function sendC2C(gtw, openid, content, msgId, msgSeq = 1) {
  const tk = await gtw.getToken();
  const body = { msg_type: 0, content, msg_seq: msgSeq };
  if (msgId) body.msg_id = msgId;
  const r = await fetch(API + "/v2/users/" + encodeURIComponent(openid) + "/messages", {
    method: "POST",
    headers: { Authorization: "QQBot " + tk, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) {
    const err = new Error("sendC2C " + r.status + " " + txt.slice(0, 200));
    err.status = r.status;
    // token 失效 → 下次调用会因 tokenExp 已过期而自动重取
    if (r.status === 401) gtw.tokenExp = 0;
    throw err;
  }
  return txt ? JSON.parse(txt) : {};
}