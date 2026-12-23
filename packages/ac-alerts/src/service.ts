// ============================================================
// ac-alerts/src/service.ts —— 告警枢轴宿主行（cr-1984）
//
// 链路：告警源（post-office/frame-projected 的 run/settled 行 + host/supervise-event）
// → 归类（classify.ts）→ 去重 / 冷却（backoff.ts）→ 路由（judge / notify-only）
// → 记账 meta/alerts.jsonl（宿主单写者）+ system-events 零 LLM 广播 + alert/raised 帧
// → judge 时 po.dispatch 事件信封（origin:'alert'，delivery:'queue'——timers 同构）到
// 判定会话（判定 Agent = settings.alerts.judgeAgentId ∨ inbound.reception.agentId 上的
// 独立 uuid 会话，session.register origin agent:alerts-global；不入 SESSION_ORIGINS →
// 无人身份、ask fail-closed）。
//
// 退避：冷却阶梯按已处置次数进位；健康信号（同 provider / 同 agent 的 completed、
// 脱离重拉链的 adopted）闭卷复位；判定 run 撞 QUOTA/AUTH → 本卷 judgeDegraded（此后
// 只 notify-only，直至闭卷）；判定信投递被拒 → 2/4/8s 同 requestId 重投，超限记
// undelivered；每小时判定信上限 maxPerHour 全局闸。
//
// 回环防线：origin='alert' 的收束行不产告警（classify.signalOfRunSettled）。
// 系统只记账不拆解——修复边界 v1 = 只读诊断 + 通知 + alert_resolve（face.ts）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { issueConversationId, issueRequestId, makeEventEnvelope } from 'ac-envelope-core';
import { classifyLlmErrorText } from 'ac-error-core';
import { ALERTS_SESSION_ORIGIN_PREFIX, settingLayers } from 'ac-agents-core';
import { parseInboundConfig } from 'ac-inbound-row';
import { appendSystemEvent } from 'ac-system-events';
import { AlertLedger, readAlertsFile } from './backoff.ts';
import { DETAIL_MAX_CHARS, healthyFor, signalOfRunSettled, signalOfSupervise } from './classify.ts';
import { ALERT_KIND_LABELS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
import {
  alertsFile, alertsStateFile,
  type AlertRecord, type AlertRoute, type AlertSignal, type AlertsConfig, type RunSettledView, type SuperviseEventView,
} from './contract.ts';

/** 邮局消费面（宿主 rowOptionsFor 注入；结构子集——测试可替身） */
export interface PostOfficeLike {
  dispatch(envelope: unknown): Promise<Array<{ channel: string; reason?: string }>>;
}

/** 宿主服务台消费面（session.register 受理——HostServiceDesk 结构子集） */
export interface DeskLike {
  handle(frame: { svc: string; reqId?: string; payload: unknown }, senderSocket: unknown): Promise<unknown>;
}

export interface AlertsRowOptions {
  dataRoot: string;
  /** 邮局（判定信投递面；缺席 = 全部 notify-only） */
  postOffice?: PostOfficeLike;
  /** 服务台（判定会话登记；缺席 = 不登记——会话落判定者布局根、WebUI 不在册） */
  desk?: DeskLike;
  /** 时钟注入（测试；缺省 Date.now） */
  now?: () => number;
  /** 判定信重投间隔 ms（缺省 2s / 4s / 8s——resyncRetry 同构；测试可缩短） */
  retryDelaysMs?: number[];
}

/** 帧面订阅载荷（ac-post-office stream-bridge 投影后通知——与 inbound 行同一观察面） */
interface FrameProjectedPayload {
  agentId: string;
  frame: { type: string; data: { args: unknown[] } };
}

const HOUR_MS = 3_600_000;
const DEFAULT_RETRY_DELAYS_MS = [2_000, 4_000, 8_000];
/** 判定 run 收束 error 中触发降级的分类（账号级：额度 / 凭据） */
const DEGRADE_KINDS: ReadonlySet<string> = new Set(['QUOTA', 'AUTH']);

const iso = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s);
/** agent 作用域：agent 类告警 per-agent 可见；额度类跨 Agent（provider 事实）全局公告 */
const scopeOf = (r: AlertRecord): string | undefined =>
  (r.kind === 'run-error' || r.kind === 'shell-crash') ? r.subject : undefined;

export class AlertsService extends Service {
  static inject = ['config'];

  private readonly dataRoot: string;
  private readonly po: PostOfficeLike | undefined;
  private readonly desk: DeskLike | undefined;
  private readonly now: () => number;
  private readonly retryDelaysMs: number[];
  private cfg: AlertsConfig;
  private readonly ledger: AlertLedger;
  /** 判定会话 uuid（持久 meta/alerts-state.json；进程内缓存） */
  /** 宿主收面闸（cr-1984 验收 中-2）：stop 后不再从源产告警——宿主 reap 路径先 stop 再收割壳，
   *  否则收割打断在途 run 的 aborted 收束会被当 run-error 记账 + 投判定信 */
  private stopped = false;
  private judgeConv: string;
  /** 本进程已为哪个判定 Agent 登记（判定者热切换 → rebind 重登记） */
  private judgeRegisteredFor = '';
  /** 判定信处置时刻（maxPerHour 滚动窗） */
  private judgeLetters: number[] = [];
  /** 判定信 requestId → alertId（判定 run 收束回锚——帧 envelopeId = 驱动信封 requestId） */
  private readonly pendingJudge = new Map<string, string>();
  /** 最近一次投递的 alertId（envelopeId 缺席 / 宿主换代后的回锚兜底） */
  private lastJudgeAlert = '';
  /** 处于重拉链的 agent（respawned → adopted 之间的 adopted 不是健康信号） */
  private readonly respawnPending = new Set<string>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(ctx: Context, options: AlertsRowOptions) {
    super(ctx, 'alerts');
    this.dataRoot = path.resolve(options.dataRoot);
    this.po = options.postOffice;
    this.desk = options.desk;
    this.now = options.now ?? Date.now;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.cfg = resolveAlertsConfig(settingLayers(ctx).globalUnit(ALERTS_SETTINGS_UNIT), this.inboundJudge());
    this.ledger = new AlertLedger(this.cfg.cooldowns);
    this.ledger.load(readAlertsFile(alertsFile(this.dataRoot)));
    this.judgeConv = this.loadJudgeConv();
    // 宿主观察面：run/settled 投影行（终稿 / 收束帧唯一宿主可见点）+ 监护编排事件
    ctx.on('post-office/frame-projected', (p: FrameProjectedPayload) => this.onFrame(p));
    ctx.on('host/supervise-event', (e) => this.onSupervise(e));
    ctx.on('config/changed', () => this.reload());
    ctx.fiber.effect(() => () => {
      for (const t of this.retryTimers) clearTimeout(t);
      this.retryTimers.clear();
    }, 'alerts.stop');
  }

  /** 生效配置（诊断 / face 行门控读） */
  config(): AlertsConfig { return this.cfg; }

  /** 停止从源产告警（幂等；宿主 close 收割壳之前调用——见 stopped） */
  stop(): void { this.stopped = true; }

  /** 开卷告警（账本视图——alert_resolve 回执 / 诊断） */
  open(): AlertRecord[] { return this.ledger.openAll(); }

  /** 登记处置（alert_resolve 工具面）：非开卷 id = null */
  resolve(alertId: string, reason: 'healthy' | 'judge'): AlertRecord | null {
    const row = this.ledger.resolve(alertId, this.now(), reason);
    if (row !== null) this.append(row, false);
    return row;
  }

  // ---------------- 配置 ----------------

  /** 判定者缺省 = 入向判定者（裁决 ①：inbound 判定者同一 Agent 上的独立会话） */
  private inboundJudge(): string | undefined {
    const cfgSvc = this.ctx.get('config', false) as { get<T>(k: string, f?: T): T | undefined } | undefined;
    try { return parseInboundConfig(cfgSvc?.get('inbound')).reception?.agentId; } catch { return undefined; }
  }

  private reload(): void {
    const prevJudge = this.cfg.judgeAgentId;
    this.cfg = resolveAlertsConfig(settingLayers(this.ctx).globalUnit(ALERTS_SETTINGS_UNIT), this.inboundJudge());
    this.ledger.setLadder(this.cfg.cooldowns);
    if (this.cfg.judgeAgentId !== prevJudge) this.judgeRegisteredFor = ''; // 判定者变更 → 下次投递前 rebind
  }

  /** 判定可用 = 配置了判定 Agent ∧ 在场 ∧ 邮局在场（缺席 = 该告警 notify-only） */
  private judgeAvailable(): boolean {
    const id = this.cfg.judgeAgentId;
    if (id === undefined || this.po === undefined) return false;
    const agents = this.ctx.get('agents', false) as { has?(agentId: string): boolean } | undefined;
    if (typeof agents?.has === 'function') return agents.has(id);
    try { return fs.statSync(path.join(this.dataRoot, 'agents', id)).isDirectory(); } catch { return false; }
  }

  // ---------------- 源：run/settled 投影行 ----------------

  private onFrame(payload: FrameProjectedPayload): void {
    if (this.stopped || !this.cfg.enabled || payload.frame.type !== 'run/settled') return;
    const view = (payload.frame.data.args[0] ?? {}) as RunSettledView;
    // 判定会话的收束：completed 同样是健康信号；error 按分类降级（永不产告警——回环防线
    // 另有 origin='alert' 免疫兜底宿主换代后 judgeConv 为空的窗口）
    if (this.judgeConv !== '' && view.conversationId === this.judgeConv) {
      this.onJudgeSettled(view);
      return;
    }
    if (view.finish === 'completed') { this.onHealthy(view); return; }
    const signal = signalOfRunSettled(view);
    if (signal !== null) this.onSignal(signal);
  }

  private onHealthy(view: RunSettledView): void {
    for (const row of this.ledger.resolveWhere((r) => healthyFor(r.kind, r.subject, view), this.now(), 'healthy')) {
      this.append(row, false);
    }
  }

  /** 判定 run 收束：error ∧ 账号级分类 → 该告警 judgeDegraded（本卷此后只 notify-only） */
  private onJudgeSettled(view: RunSettledView): void {
    const anchored = typeof view.envelopeId === 'string' ? this.pendingJudge.get(view.envelopeId) : undefined;
    if (typeof view.envelopeId === 'string') this.pendingJudge.delete(view.envelopeId);
    if (view.finish === 'completed') { this.onHealthy(view); return; }
    if (view.finish !== 'error') return;
    // 只有我们投出的判定 run（envelopeId 回锚命中）或成因词 alert 的 run 才能降级——判定会话里
    // 用户手动 run 的额度错误不得经 lastJudgeAlert 错标无关卷（cr-1984 验收 低-1）
    if (anchored === undefined && view.origin !== 'alert') return;
    if (!DEGRADE_KINDS.has(classifyLlmErrorText(view.error ?? ''))) return;
    const target = anchored ?? (this.lastJudgeAlert !== '' ? this.lastJudgeAlert : undefined);
    if (target === undefined) return;
    const row = this.ledger.markDegraded(target, this.now());
    if (row !== null) this.append(row, true);
  }

  // ---------------- 源：监护编排事件 ----------------

  private onSupervise(event: SuperviseEventView): void {
    if (this.stopped || !this.cfg.enabled) return;
    if (event.type === 'respawned') { this.respawnPending.add(event.agentId); return; }
    if (event.type === 'adopted') {
      // 重拉链上的 adopted 不算健康（崩溃→重拉→再崩会每次闭卷再开卷，告警随退避刷屏）；
      // 脱离重拉链的 adopted（熔断后人为重启 / idle 后按需拉起）= 该 agent 的壳真活了
      if (this.respawnPending.delete(event.agentId)) return;
      for (const row of this.ledger.resolveWhere(
        (r) => r.kind === 'shell-crash' && r.subject === event.agentId, this.now(), 'healthy')) {
        this.append(row, false);
      }
      return;
    }
    const signal = signalOfSupervise(event);
    if (signal !== null) this.onSignal(signal);
  }

  // ---------------- 枢轴：去重 / 路由 / 记账 / 投递 ----------------

  private onSignal(signal: AlertSignal): void {
    const { dispatch, record } = this.ledger.ingest(signal, this.now(), (open) => this.routeFor(open ?? signal));
    this.append(record, record.event !== 'repeat');
    if (dispatch && record.route === 'judge') void this.dispatchJudge(record);
  }

  /** 路由裁断：配置路由 → 判定可用 → 本卷未降级 → 全局闸 */
  private routeFor(target: AlertRecord | AlertSignal): AlertRoute {
    if (this.cfg.routes[target.kind] !== 'judge') return 'notify-only';
    if (!this.judgeAvailable()) return 'notify-only';
    if ('judgeDegraded' in target && target.judgeDegraded === true) return 'notify-only';
    const since = this.now() - HOUR_MS;
    this.judgeLetters = this.judgeLetters.filter((t) => t > since);
    if (this.judgeLetters.length >= this.cfg.maxPerHour) return 'notify-only';
    return 'judge';
  }

  /** 账行落盘（append-only，宿主单写者）+ 通知面（system-events 零 LLM 广播 / alert/raised 帧） */
  private append(record: AlertRecord, notify: boolean): void {
    try {
      const file = alertsFile(this.dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf-8');
    } catch { /* fail-soft：告警账是尽力面，写失败不阻断处置 */ }
    if (!notify) return;
    if (this.cfg.notifyVia.includes('system-events')) {
      appendSystemEvent(this.dataRoot, 'alert', {
        alertId: record.alertId, alertKind: record.kind, subject: record.subject,
        route: record.route, count: record.count,
        summary: ALERT_KIND_LABELS[record.kind] + ' · ' + record.subject + '（累计 ' + String(record.count) + ' 次'
          + (record.judgeDegraded === true ? '；判定已降级为仅记账' : '') + '）'
          + (record.detail !== undefined ? '：' + clip(record.detail, 80) : ''),
      }, scopeOf(record));
    }
    if (this.cfg.notifyVia.includes('frame')) this.ctx.emit('alert/raised', record);
  }

  /** 判定信：事件信封直投判定会话（同 alertId × level 幂等 requestId——重投靠它去重） */
  private async dispatchJudge(record: AlertRecord): Promise<void> {
    const judge = this.cfg.judgeAgentId!;
    const conv = this.ensureJudgeConv(judge);
    const requestId = 'alert-' + record.alertId + '-' + String(record.level);
    this.judgeLetters.push(this.now());
    this.pendingJudge.set(requestId, record.alertId);
    this.lastJudgeAlert = record.alertId;
    const envelope = makeEventEnvelope({
      uuid: conv,
      requestId,
      to: judge,
      origin: 'alert',
      text: this.letterOf(record),
      delivery: 'queue',
      payload: { meta: { alertId: record.alertId, kind: record.kind, subject: record.subject, seq: record.seq } },
      sentAt: this.now(),
    });
    await this.deliver(record.alertId, envelope, 0);
  }

  /**
   * 投递 + 重投：direct / local / outbox 均为受理（outbox = 邮局 at-least-once 转投，
   * 壳不可达时按需拉起后送达）；rejected（永久拒收）与入口闸抛错 = 失败 →
   * 同 requestId 按 retryDelaysMs 逐档单链重投（缺省 2/4/8s 三次），超限记 undelivered。
   */
  private async deliver(alertId: string, envelope: ReturnType<typeof makeEventEnvelope>, attempt: number): Promise<void> {
    let failed: string | undefined;
    try {
      const results = await this.po!.dispatch(envelope);
      const rejected = results.find((r) => r.channel === 'rejected');
      if (rejected !== undefined) failed = rejected.reason ?? '永久拒收';
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
    }
    if (failed === undefined) {
      // 重投成功 → 清 undelivered（此前标记后永不清除——cr-1984 验收 低-2）
      if (attempt > 0) {
        const row = this.ledger.markDelivered(alertId, this.now());
        if (row !== null) this.append(row, false);
      }
      return;
    }
    if (attempt < this.retryDelaysMs.length) {
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        void this.deliver(alertId, envelope, attempt + 1);
      }, this.retryDelaysMs[attempt]);
      timer.unref();
      this.retryTimers.add(timer);
      return;
    }
    this.ctx.logger.warn('[alerts] 判定信重投超限（' + envelope.requestId + ' → ' + envelope.to + '）：' + failed);
    const row = this.ledger.markUndelivered(alertId, this.now());
    if (row !== null) this.append(row, false);
  }

  /** 判定信正文（裁决 ③：只读诊断 + 通知 + 登记处置——不给重启 / 切 provider） */
  private letterOf(r: AlertRecord): string {
    return [
      '[系统告警 #' + String(r.seq) + '] ' + ALERT_KIND_LABELS[r.kind] + ' · ' + r.subject,
      '首次 ' + iso(r.firstAt) + ' / 最近 ' + iso(r.lastAt) + ' / 累计 ' + String(r.count) + ' 次（第 ' + String(r.level + 1) + ' 次通知）',
      '现场：agent=' + (r.agentId ?? '-') + ' conv=' + (r.conv ?? '-') + ' run=' + (r.run ?? '-') + ' provider=' + (r.provider ?? '-'),
      '错误：' + (r.detail !== undefined ? clip(r.detail, DETAIL_MAX_CHARS) : '（无错误文案）'),
      '处置：本信由系统告警枢轴自动投递（不是用户发言）。可 send_agent 通知当事人；诊断后用 alert_resolve{alert_id:"'
        + r.alertId + '", note} 登记处置（健康信号也会自动闭卷）。alert_id=' + r.alertId,
    ].join('\n');
  }

  /** 判定会话 uuid：盘上取 / 铸新落盘；session.register 进 singles 注册表（WebUI 可开；判定者变更 rebind） */
  private ensureJudgeConv(judge: string): string {
    if (this.judgeConv === '') {
      this.judgeConv = this.loadJudgeConv();
      if (this.judgeConv === '') {
        this.judgeConv = issueConversationId();
        try {
          fs.mkdirSync(path.dirname(alertsStateFile(this.dataRoot)), { recursive: true });
          fs.writeFileSync(alertsStateFile(this.dataRoot), JSON.stringify({ judgeConv: this.judgeConv }, null, 2), 'utf-8');
        } catch { /* 落盘失败不阻断本代投递（内存态可用；下代铸新会话） */ }
      }
    }
    if (this.desk !== undefined && this.judgeRegisteredFor !== judge) {
      this.judgeRegisteredFor = judge;
      this.desk.handle({
        svc: 'session.register',
        reqId: 'alerts-judge-reg-' + issueRequestId(),
        payload: {
          id: this.judgeConv, agentId: judge,
          origin: ALERTS_SESSION_ORIGIN_PREFIX + 'global',
          participants: [judge],
          rebind: true,
        },
      }, undefined).catch(() => { /* 登记失败不阻断投递 */ });
    }
    return this.judgeConv;
  }

  private loadJudgeConv(): string {
    try {
      const raw = JSON.parse(fs.readFileSync(alertsStateFile(this.dataRoot), 'utf-8')) as { judgeConv?: unknown };
      return typeof raw.judgeConv === 'string' && raw.judgeConv !== '' ? raw.judgeConv : '';
    } catch { return ''; }
  }
}
