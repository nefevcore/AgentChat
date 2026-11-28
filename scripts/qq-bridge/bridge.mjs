#!/usr/bin/env node
// ============================================================
// bridge.mjs —— QQ 机器人「Neko」↔ AgentChat 双向桥接 v2
//
// v2 相对 v1 的修正（2026-11-27）：
//   ① 消息加 [QQ远程] 标记 + 行为约束注记（可区分来源、禁 ask_questions）
//   ② 主动轮询 interaction/list —— Agent 若调了 ask_questions，把问题转发到 QQ，
//      用户回复经 interaction/reply 回传（硬兜底，不只靠提示词）
//   ③ 等待上限 4min → 30min；任务持久化到 pending.json，桥接重启后继续等
//      并最终补发（v1 的 4 分钟超时是「收不到结果」的直接原因）
//
// 依赖 wechat-ai 已验证的 QQ 实现（网关/重连/发送/凭证）。
// ============================================================
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, appendFileSync, existsSync, statSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const CFG_PATH = join(HERE, 'config.json');
const CFG = existsSync(CFG_PATH) ? JSON.parse(readFileSync(CFG_PATH, 'utf8')) : {};
const WX = CFG.wechatAiNode || 'C:/Users/xiaofeng/Documents/Dev/WorkDev/wechat-ai/node';

// QQ 网关改为自带实现（qqgateway.mjs）：原 QQBotGateway 在「open 成功但 IDENTIFY
// 4004」时把退避清零，导致 2 秒恒定重连，10 小时打满 /gateway 触发限流。
import { QQGateway, sendC2C } from './qqgateway.mjs';
const { loadConfig } = require(join(WX, "src/push/config.js"));
const PUSH = loadConfig();
const QQCFG = PUSH.qqbot || {};

const AGENT = CFG.agentId || "admin";
// 任务执行会话：single 单聊（默认开）。模型须写 provider@model ——
// 只写 glm-5.3 会让 resolveLlmApiKey 取不到 pool:<provider>，直接 401。
const USE_SINGLE = CFG.useSingle !== false;
const SINGLE_MODEL = CFG.singleModel || "zai-coding-cn@glm-5.3";
const SINGLE_TITLE = CFG.singleTitle || "QQ远程";
const CONV = CFG.conversationId || "admin~user";   // 仅 USE_SINGLE=false 时用
let singleId = CFG.singleId || "";
const RUN_TIMEOUT = CFG.runTimeoutMs || 1800000;   // 30 分钟
const MAX_REPLY = CFG.maxReplyChars || 1400;
const POLL_MS = CFG.pollMs || 2500;
const PROGRESS_EVERY = CFG.progressEveryMs || 0;    // 0 = 不发进度提示

// 时间戳用**本地时间 + 偏移**：v1/v2 用 toISOString()（UTC），排查时把 UTC 当本地读，
// 整条时间线错 8 小时（2026-11-27 事故实录）。带 +08:00 就不会再误读。
function localStamp() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const ymd = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const hms = pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  return ymd + "T" + hms + sign + pad(off / 60) + ":" + pad(off % 60);
}

function log(...parts) {
  const line = '[' + localStamp() + '] ' + parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ');
  console.log(line);
  try {
    const lf = join(HERE, CFG.logFile || 'bridge.log');
    // 轮转：重连风暴曾把日志写到 3MB / 3.4 万行，需要上限
    try {
      if (statSync(lf).size > 5 * 1024 * 1024) renameSync(lf, lf + '.1');
    } catch { /* 文件不存在等，忽略 */ }
    appendFileSync(lf, line + '\n');
  } catch { /* ignore */ }
}

// ---------------- AgentChat RPC ----------------
class AgentChat {
  constructor(port) {
    this.url = 'ws://127.0.0.1:' + port + '/';
    this.ws = null; this.pending = new Map(); this.seq = 0; this.stopped = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url); this.ws = ws;
      const t = setTimeout(() => reject(new Error('AgentChat 连接超时')), 10000);
      ws.onopen = () => { clearTimeout(t); resolve(); };
      ws.onerror = () => { clearTimeout(t); reject(new Error('AgentChat 连接失败')); };
      ws.onclose = () => {
        this.ws = null;
        for (const [, p] of this.pending) p.reject(new Error('连接断开'));
        this.pending.clear();
        if (this.stopped) return;
        setTimeout(() => this.connect().catch(e => log('AgentChat 重连失败', e.message)), 3000);
      };
      ws.onmessage = (ev) => {
        let f; try { f = JSON.parse(String(ev.data)); } catch { return; }
        if (f.type !== 'rpc/result') return;
        const d = f.data || {};
        const p = this.pending.get(d.requestId);
        if (p) { this.pending.delete(d.requestId); clearTimeout(p.timer); p.resolve(d); }
      };
    });
  }
  call(method, params = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!this.ws) return reject(new Error('未连接 AgentChat'));
      const requestId = 'qqb-' + (++this.seq) + '-' + Date.now();
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error(method + ' 超时')); }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: 'rpc/call', data: { method, requestId, params } }));
    });
  }
}

// ---------------- 文本工具 ----------------
function splitText(text, max) {
  if (text.length <= max) return [text];
  const out = []; let s = text;
  while (s.length > max) {
    let cut = s.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = max;
    out.push(s.slice(0, cut));
    s = s.slice(cut).replace(/^\n+/, '');
  }
  if (s) out.push(s);
  return out;
}
function plainify(text) {
  const BT = String.fromCharCode(96);
  return String(text || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(new RegExp(BT + '([^' + BT + ']+)' + BT, 'g'), '$1')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .trim();
}

// ---------------- 任务持久化 ----------------
const PENDING_FILE = join(HERE, 'pending.json');
const tasks = new Map();   // openid -> task

function persist() {
  const arr = [];
  for (const [k, v] of tasks) arr.push({ openid: k, ...v });
  try { writeFileSync(PENDING_FILE, JSON.stringify(arr, null, 2)); } catch (e) { log('持久化失败', e.message); }
}
function restore() {
  try {
    if (!existsSync(PENDING_FILE)) return 0;
    const arr = JSON.parse(readFileSync(PENDING_FILE, "utf8"));
    let n = 0;
    for (const t of arr) { if (t && t.openid && t.since) { tasks.set(t.openid, t); n++; } }
    return n;
  } catch { return 0; }
}

// ---------------- 发送 ----------------
let gtw = null;   // 网关实例（main 里装配；sendQQ 依赖它取 token）

async function sendQQ(openid, text, msgId, passiveSince) {
  const parts = splitText(plainify(text), MAX_REPLY);
  // 被动回复窗口 5 分钟：超时后必须走主动消息（不带 msg_id）
  const withinPassive = passiveSince && msgId && (Date.now() - passiveSince) < 4.2 * 60 * 1000;
  for (let i = 0; i < parts.length; i++) {
    const extra = (i === 0 && withinPassive) ? { msgId } : {};
    await sendC2C(gtw, openid, parts[i], extra.msgId);
    if (i < parts.length - 1) await new Promise(r => setTimeout(r, 400));
  }
  return parts.length;
}

// ---------------- 轮询等待结果 ----------------
// 同时看两件事：① 新的 assistant 终稿 = 完成  ② pending interaction = 被 ask_questions 卡住
// cr-1346：视图 im→lite。im 白名单（fold.ts cr-1334）只投 delivered:true 的投递
// 事实行，终稿行（delivered:'final'）被刻意剔除——旧 admin~user 会话靠存量零标
// 回退排除法照投终稿，新建 single 会话天然纯白名单 → im 永远无终稿（干等到
// 超时）。lite 终稿可见且 steps 截断载荷小。终稿行写面约定：requestId =
// 'reply-' + 投递 requestId（runId 前缀去掉 run- 后恰为 turnId）。
async function pollOnce(task) {
  // ① 结果（精确匹配优先，时间戳兜底）
  try {
    const r = await ac.call('session/history', { conversationId: target(), view: 'lite', limit: 40 }, 25000);
    const recs = (r.result || r).records || [];
    // ①a 精确：终稿行 requestId = 'reply-' + 本任务投递 id（requestId 前缀
    // run-/send- 时为 turnId 词形——写面终稿行携带同词形）
    const wantReq = 'reply-' + String(task.requestId || '');
    for (let i = recs.length - 1; i >= 0; i--) {
      const x = recs[i];
      if (x.role !== 'assistant') continue;
      if (x.partial === true) continue;              // 在途步行
      // 注意：**不要**排除 delivered===true —— 实测 admin~user 的正常终稿
      // delivered 就是布尔 true（2026-11-27 实测 31/31），排除它等于永远取不到结果。
      // 区分本次回复靠 requestId 精确匹配（reply-<taskRequestId> 唯一）。
      const text = String(x.content || '').trim();
      if (!text) continue;
      if (x.requestId === wantReq) return { kind: "done", text };
    }
    // ①b 兜底：**仅 single 专用会话可用**。
    // 主会话（admin~user）与 WebUI 共用——那里任何一条 assistant 终稿都可能是
    // 用户在 WebUI 侧的对话回复，按时间戳兜底会把别处的话错发到 QQ。
    // 宁可超时（用户可发「继续」重查），也不误发他人的话。
    if (USE_SINGLE) {
      for (let i = recs.length - 1; i >= 0; i--) {
        const x = recs[i];
        if (x.role !== 'assistant' || x.partial === true) continue;
        const text = String(x.content || '').trim();
        const ts = Date.parse(x.timestamp || 0) || 0;
        if (text && ts && ts >= task.since - 3000) return { kind: "done", text };
      }
    }
  } catch (e) { log("读历史失败", e.message); }

  // ② 挂起提问（ask_questions / ask 类）
  try {
    const q = await ac.call('interaction/list', { state: 'pending' }, 20000);
    // 实测结构：{ interactions: [{ id, key, kind, payload, state, owner, createdAt(数字毫秒) }] }
    const items = (q.result || q).interactions || [];
    for (const it of items) {
      if (String(it.state || "") !== "pending") continue;
      const owner = String(it.owner || it.agentId || it.agent_id || "");
      if (owner !== AGENT) continue;   // 只要本 Agent 自己的提问
      const at = Number(it.createdAt) || 0;   // 数字毫秒，非字符串
      if (at && at < task.since - 5000) continue;
      if (it.id === task.askedId) continue;
      return { kind: "ask", id: it.id, payload: it };
    }
  } catch { /* interaction/list 不可用不致命 */ }

  return { kind: "wait" };
}

// 把用户的纯文本回答转成 ask_questions 要的结构：{ answers: Array<string|string[]|null> }
// 单问题：整条消息即答案，若形如 A/B/C 且该题有选项，映射成选项文本
// 多问题：按行切分，缺的补 null
function buildAnswer(it, text) {
  const qs = (it && it.payload && it.payload.questions) || [];
  const n = qs.length || 1;
  const pick = (line, q) => {
    const s = String(line || '').trim();
    const m = s.match(/^([A-Za-z])\s*[.、):]?\s*$/);
    if (m && q && Array.isArray(q.options)) {
      const idx = m[1].toUpperCase().charCodeAt(0) - 65;
      if (idx >= 0 && idx < q.options.length) return q.options[idx];
    }
    return s;
  };
  if (n === 1) return { answers: [pick(text, qs[0])] };
  const lines = String(text).split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
  const answers = [];
  for (let i = 0; i < n; i++) answers.push(lines[i] !== undefined ? pick(lines[i], qs[i]) : null);
  return { answers };
}

function formatQuestion(payload) {
  const p = payload || {};
  const qs = p.questions || (p.payload && p.payload.questions) || [];
  const lines2 = ["【需要你回答】"];
  if (Array.isArray(qs) && qs.length) {
    qs.forEach((q, i) => {
      lines2.push("");
      lines2.push((i + 1) + ". " + (q.question || q.text || ""));
      const opts = q.options || [];
      opts.forEach((o, j) => {
        const label = typeof o === "string" ? o : (o.label || o.value || JSON.stringify(o));
        lines2.push("   " + String.fromCharCode(65 + j) + ". " + label);
      });
    });
    lines2.push("");
    lines2.push("直接回复选项字母或内容即可。");
  } else {
    lines2.push(String(p.text || p.question || JSON.stringify(p).slice(0, 500)));
  }
  return lines2.join("\n");
}

async function runTask(task) {
  const deadline = task.since + RUN_TIMEOUT;
  let lastProgress = Date.now();
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_MS));
    const st = await pollOnce(task);

    if (st.kind === "done") {
      const n = await sendQQ(task.openid, st.text, task.msgId, task.since);
      log("✅ 已回复", st.text.length, "字 /", n, "段");
      tasks.delete(task.openid); persist();
      return;
    }

    if (st.kind === "ask") {
      task.askedId = st.id;
      task.askPayload = st.payload;
      persist();
      const text = formatQuestion(st.payload);
      try { await sendQQ(task.openid, text, task.msgId, task.since); log("❓ 已转发待答问题到 QQ"); }
      catch (e) { log("转发问题失败", e.message); }
      // 转入等待用户回答：由 onQQMessage 接手调 interaction/reply
      return;
    }

    if (PROGRESS_EVERY > 0 && Date.now() - lastProgress > PROGRESS_EVERY) {
      lastProgress = Date.now();
      const mins = Math.round((Date.now() - task.since) / 60000);
      try { await sendQQ(task.openid, "还在处理中（已 " + mins + " 分钟）…", task.msgId, task.since); } catch { /* ignore */ }
    }
  }
  // 超时
  try {
    await sendQQ(task.openid, "⏱ 处理超过 " + Math.round(RUN_TIMEOUT / 60000) + " 分钟仍未完成。任务可能还在跑——稍后发「继续」我可以再查一次结果。", task.msgId, task.since);
  } catch { /* ignore */ }
  log("⏱ 超时", task.openid.slice(0, 10));
  tasks.delete(task.openid); persist();
}

// ---------------- 消息入口 ----------------
const busy = new Map();
const ac = new AgentChat(CFG.agentchatPort || 3830);
const ALLOW = (Array.isArray(CFG.allowOpenids) && CFG.allowOpenids.length)
  ? CFG.allowOpenids
  : (QQCFG.userOpenid ? [QQCFG.userOpenid] : []);

// 当前任务落哪个会话
function target() {
  return USE_SINGLE && singleId ? singleId : CONV;
}

// 启动时保证 single 会话存在（复用同一 id，上下文连续）
async function ensureSingle() {
  if (!USE_SINGLE) return;
  // 已有 id：校验是否还在
  if (singleId) {
    try {
      const h = await ac.call('session/history', { conversationId: singleId, view: 'im', limit: 1 }, 20000);
      if ((h.result || h).total !== undefined) { log('复用 single 会话', singleId); return; }
    } catch { log('原 single 会话已失效，重建'); }
  }
  // 复用同 Agent 的空会话；否则新建
  const c = await ac.call('singles/create', { agentId: AGENT, title: SINGLE_TITLE, model: SINGLE_MODEL, reuse: true }, 30000);
  const s = (c.result || c).single;
  if (!s || !s.id) throw new Error('single 会话创建失败');
  singleId = s.id;
  CFG.singleId = singleId;
  try { writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 2)); } catch (e) { log('回写 config 失败', e.message); }
  log('single 会话就绪', singleId, '| model =', s.model || SINGLE_MODEL);
}

// QQ 来源标记：让 Agent 知道这不是 WebUI 会话
function decorate(text) {
  return [
    "[QQ远程] " + text,
    "",
    "（注：本条消息经 QQ 远程发送，非 WebUI。请勿调用 ask_questions——用户无法在 QQ 侧作答交互面板；"
      + "若需用户决策，直接把选项写进你的文字回复。你的文字回复就是用户唯一看到的内容。）",
  ].join("\n");
}

async function onQQMessage(msg) {
  const t = msg.t, d = msg.d || {};
  const isGroup = t === 'GROUP_AT_MESSAGE_CREATE';
  const openid = isGroup ? (d.group_openid || '') : ((d.author && d.author.user_openid) || '');
  const who = isGroup ? ((d.author && d.author.member_openid) || '') : openid;
  const text = String(d.content || '').trim();
  const msgId = d.id || '';
  // 图片/富媒体附件：官方 bot 的 url 需鉴权下载，桥接当前不转存，故明确告知而非静默丢弃
  const atts = Array.isArray(d.attachments) ? d.attachments : [];
  const images = atts.filter((a) => /^image\//i.test(String(a.content_type || ''))
    || /\.(png|jpe?g|gif|webp|bmp)$/i.test(String(a.filename || a.url || '')));

  if (!ALLOW.includes(who) && !ALLOW.includes(openid)) { log("⛔ 非白名单：" + who.slice(0, 12)); return; }
  if (isGroup) { log("群聊未开放"); return; }

  if (images.length > 0) {
    log("🖼 图片消息 image×" + images.length + " text=" + JSON.stringify(text.slice(0, 60)));
    if (!text) {
      try {
        await sendQQ(openid, [
          "暂不支持直接发图片。",
          "",
          "原因：QQ 官方 bot 的图片是鉴权 URL，桥接取不到可读内容；",
          "而 AgentChat 的 read_image 只能读本机文件。",
          "",
          "两种替代方式：",
          "1. 把图片放到工作区（如 AgentChat/files/ 下），再用文字告诉我路径",
          "2. 直接用文字描述图片内容",
        ].join("\n"), msgId, Date.now());
      } catch (e) { log("回执失败", e.message); }
      return;
    }
    log("图片 + 文字：只处理文字部分");
  }

  if (!text) { log("空消息，忽略"); return; }
  log("📩 收到", text.slice(0, 80));

  // 有挂起提问 → 这条当回答处理
  const pendingTask = tasks.get(openid);
  if (pendingTask && pendingTask.askedId) {
    const id = pendingTask.askedId;
    log("↩ 作为待答问题的回答：", text.slice(0, 60));
    try {
      const answer = buildAnswer(pendingTask.askPayload, text);
      log("提交答案结构：", JSON.stringify(answer).slice(0, 200));
      const r = await ac.call('interaction/reply', { id, answer }, 30000);
      log("已提交回答", JSON.stringify(r.result || r).slice(0, 200));
      delete pendingTask.askedId;
      delete pendingTask.askPayload;
      pendingTask.since = pendingTask.since;  // 保持原投递时间，继续等最终结果
      persist();
      try { await sendQQ(openid, '已收到你的回答，继续处理中…', msgId, Date.now()); } catch { /* ignore */ }
      runTask(pendingTask).catch(e => log("继续处理失败", e.message));
    } catch (e) {
      log("提交回答失败", e.message);
      try { await sendQQ(openid, '提交回答失败：' + e.message.slice(0, 120), msgId, Date.now()); } catch { /* ignore */ }
    }
    return;
  }

  if (busy.get(openid)) {
    try { await sendQQ(openid, '上一条还在处理中，这条会在完成后处理…', msgId, Date.now()); } catch { /* ignore */ }
    return;
  }
  busy.set(openid, true);
  try {
    const since = Date.now();
    const rid = "qqb-" + (msgId || since);
    const task = { openid, since, msgId, requestId: rid, askedId: null };
    tasks.set(openid, task); persist();
    await ac.call("conversation/deliver", {
      agentId: AGENT,
      message: decorate(text),
      conversationId: target(),
      requestId: rid,
    }, 30000);
    log("已投递，开始等待结果…");
    await runTask(task);
  } catch (e) {
    log("处理失败", e.message);
    try { await sendQQ(openid, '处理出错：' + e.message.slice(0, 150)); } catch { /* ignore */ }
    tasks.delete(openid); persist();
  } finally {
    busy.delete(openid);
  }
}

async function main() {
  if (!QQCFG.appId || !QQCFG.clientSecret) { console.error("push.json 缺凭证"); process.exit(1); }
  if (ALLOW.length === 0) { console.error("白名单为空"); process.exit(1); }
  log("白名单：", ALLOW.map(x => x.slice(0, 12) + "…").join(", "));
  log("等待上限 " + Math.round(RUN_TIMEOUT / 60000) + " 分钟 · 轮询 " + POLL_MS + "ms · 会话 " + CONV);

  await ac.connect();
  log("AgentChat 已连接", ac.url);
  await ensureSingle();
  log("任务会话 " + target() + (USE_SINGLE ? "（single 单聊 · " + SINGLE_MODEL + "）" : "") );

  const restored = restore();
  if (restored > 0) {
    log("恢复未完成任务 " + restored + " 个，继续等待…");
    for (const [, t] of tasks) {
      if (Date.now() - t.since < RUN_TIMEOUT) runTask(t).catch(e => log("恢复任务失败", e.message));
    }
  }

  gtw = new QQGateway(
    { appId: QQCFG.appId, clientSecret: QQCFG.clientSecret },
    {
      onMessage: (m) => { onQQMessage(m).catch(e => log("消息处理异常", e.message)); },
      log: (s) => log("[QQ]", s),
      onFatal: (code, reason) => {
        log("⛔ 网关致命状态 code=" + code + " " + reason + "——写告警文件，等人工处理");
        try { writeFileSync(join(HERE, "ALERT.txt"), new Date().toISOString() + " 网关致命：code=" + code + " " + reason + "\n"); } catch { /* */ }
      },
    }
  );
  await gtw.start();
  log("桥接就绪（v3 · " + (USE_SINGLE ? "single 模式 · " + SINGLE_MODEL : "主会话模式 · 模型随会话设置") + " · lite 视图轮询）");
  process.on("SIGINT", () => { log("退出"); ac.stopped = true; try { gw.stop && gw.stop(); } catch {} process.exit(0); });
}

main().catch(e => { console.error("启动失败:", e.message); process.exit(1); });