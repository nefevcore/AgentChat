// ============================================================
// ac-alerts/src/service.ts —— 告警枢轴宿主行（cr-1984；cr-2015 路由改入向通道）
//
// 链路：告警源（post-office/frame-projected 的 run/settled 行 + host/supervise-event）
// → 归类（classify.ts）→ 去重 / 冷却（backoff.ts）→ 路由（judge / notify-only）
// → 记账 meta/alerts.jsonl（宿主单写者）+ alert/raised 帧
// → judge 时经入向通道入站（InboundService.deliverSystem：system 虚拟通道 → 白名单 /
// 幂等 / 配对登记 / 判定信带入站锚 → 判定会话），由判定者（inbound.reception）dispatch_task
// 分派给某个会话处理——告警是「无人在场的触发源」，与 IM / WebUI 源同一条入站链、同一个
// 判定会话、同一套分派闸面；不写 system-events / [系统状态] 注入（cr-2015 撤）。
//
// 退避：冷却阶梯按已处置次数进位；健康信号（同 provider / 同 agent 的 completed、脱离
// 重拉链的 adopted）闭卷复位；判定会话上由本告警点火的 run 撞 QUOTA/AUTH → 本卷
// judgeDegraded（此后只 notify-only，直至闭卷）；每小时判定信上限 maxPerHour 全局闸。
//
// 回环防线：判定会话（inbound.isReception）上的收束行永不产告警（其 error 只作降级回锚）。
// 判定者分派出的 worker 失败仍告警（run-error|worker 另开卷，受阶梯与 maxPerHour 约束——
// 有界放大）。系统只记账不拆解——修复边界 v1 = 判定者只读诊断 + 通知 + resolve_alert。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { classifyLlmErrorText } from 'ac-error-core';
import { settingLayers } from 'ac-agents-core';
import { parseInboundConfig } from 'ac-inbound-row';
import { AlertLedger, readAlertsFile } from './backoff.ts';
import { DETAIL_MAX_CHARS, healthyFor, signalOfRunSettled, signalOfSupervise } from './classify.ts';
import { ALERT_KIND_LABELS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig } from './config.ts';
import {
  alertsFile,
  type AlertRecord, type AlertRoute, type AlertSignal, type AlertsConfig, type RunSettledView, type SuperviseEventView,
} from './contract.ts';

/**
 * 入向通道消费面（use-time 软取 ctx.get('inbound')——ac-inbound-row 结构子集，测试可替身）：
 * judge 路由的全部投递经它；行缺席 / system 通道未配置 = judge 不可用（全 notify-only）。
 */
export interface InboundLike {
  systemChannelReady(): boolean;
  isReception(conversationId: string): boolean;
  deliverSystem(text: string, options?: { msgId?: string }): Promise<boolean>;
}

export interface AlertsRowOptions {
  dataRoot: string;
  /** 时钟注入（测试；缺省 Date.now） */
  now?: () => number;
}

/** 帧面订阅载荷（ac-post-office stream-bridge 投影后通知——与 inbound 行同一观察面） */
interface FrameProjectedPayload {
  agentId: string;
  frame: { type: string; data: { args: unknown[] } };
}

const HOUR_MS = 3_600_000;
/** 判定会话收束 error 中触发降级的分类（账号级：额度 / 凭据） */
const DEGRADE_KINDS: ReadonlySet<string> = new Set(['QUOTA', 'AUTH']);

const iso = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s);

export class AlertsService extends Service {
  static inject = ['config'];

  private readonly dataRoot: string;
  private readonly now: () => number;
  private cfg: AlertsConfig;
  private readonly ledger: AlertLedger;
  /** 宿主收面闸（cr-1984 验收 中-2）：stop 后不再从源产告警——宿主 reap 路径先 stop 再收割壳，
   *  否则收割打断在途 run 的 aborted 收束会被当 run-error 记账 + 投判定信 */
  private stopped = false;
  /** 判定信处置时刻（maxPerHour 滚动窗） */
  private judgeLetters: number[] = [];
  /** 最近一次投入向通道的 alertId（降级回锚——判定信 envelopeId 由 inbound 行随机铸造，外部不可锚） */
  private lastDispatched = '';
  /** 处于重拉链的 agent（respawned → adopted 之间的 adopted 不是健康信号） */
  private readonly respawnPending = new Set<string>();

  constructor(ctx: Context, options: AlertsRowOptions) {
    super(ctx, 'alerts');
    this.dataRoot = path.resolve(options.dataRoot);
    this.now = options.now ?? Date.now;
    this.cfg = resolveAlertsConfig(settingLayers(ctx).globalUnit(ALERTS_SETTINGS_UNIT));
    this.ledger = new AlertLedger(this.cfg.cooldowns);
    this.ledger.load(readAlertsFile(alertsFile(this.dataRoot)));
    // 宿主观察面：run/settled 投影行（终稿 / 收束帧唯一宿主可见点）+ 监护编排事件
    ctx.on('post-office/frame-projected', (p: FrameProjectedPayload) => this.onFrame(p));
    ctx.on('host/supervise-event', (e) => this.onSupervise(e));
    ctx.on('config/changed', () => this.reload());
  }

  /** 入向判定者 id（resolve_alert 门控清源；inbound.reception.agentId 解析单源在 ac-inbound-row 的纯解析器） */
  receptionAgentId(): string | undefined {
    const cfgSvc = this.ctx.get('config', false) as { get<T>(k: string, f?: T): T | undefined } | undefined;
    try { return parseInboundConfig(cfgSvc?.get('inbound')).reception?.agentId; } catch { return undefined; }
  }

  /** 停止从源产告警（幂等；宿主 close 收割壳之前调用——见 stopped） */
  stop(): void { this.stopped = true; }

  /** 开卷告警（账本视图——resolve_alert 回执 / 诊断） */
  open(): AlertRecord[] { return this.ledger.openAll(); }

  /** 登记处置（resolve_alert 工具面）：非开卷 id = null */
  resolve(alertId: string, reason: 'healthy' | 'judge'): AlertRecord | null {
    const row = this.ledger.resolve(alertId, this.now(), reason);
    if (row !== null) this.append(row, false);
    return row;
  }

  // ---------------- 配置 / 依赖面 ----------------

  private reload(): void {
    this.cfg = resolveAlertsConfig(settingLayers(this.ctx).globalUnit(ALERTS_SETTINGS_UNIT));
    this.ledger.setLadder(this.cfg.cooldowns);
  }

  /** 入向通道消费面（use-time 软取——inbound 行缺席 = undefined） */
  private inbound(): InboundLike | undefined {
    return this.ctx.get('inbound', false) as InboundLike | undefined;
  }

  /** 判定可用 = 入向通道在场且 system 通道运行中（缺席 = 该告警 notify-only） */
  private judgeAvailable(): boolean { return this.inbound()?.systemChannelReady() === true; }

  // ---------------- 源：run/settled 投影行 ----------------

  private onFrame(payload: FrameProjectedPayload): void {
    if (this.stopped || !this.cfg.enabled || payload.frame.type !== 'run/settled') return;
    const view = (payload.frame.data.args[0] ?? {}) as RunSettledView;
    if (view.finish === 'completed') { this.onHealthy(view); return; }
    // 判定会话上的收束永不产告警（回环防线）：error ∧ 账号级分类只作降级回锚
    if (this.inbound()?.isReception(view.conversationId ?? '') === true) { this.onReceptionSettled(view); return; }
    const signal = signalOfRunSettled(view);
    if (signal !== null) this.onSignal(signal);
  }

  private onHealthy(view: RunSettledView): void {
    for (const row of this.ledger.resolveWhere((r) => healthyFor(r.kind, r.subject, view), this.now(), 'healthy')) {
      this.append(row, false);
    }
  }

  /**
   * 判定会话收束 error ∧ 账号级分类（QUOTA / AUTH）→ 最近投入向通道的告警 judgeDegraded
   *（判定者 provider 挂了，本卷此后只记账；已降级不重复记账——判定会话被 IM 流量反复
   * 撞额度时每次收束都会到这里）。
   */
  private onReceptionSettled(view: RunSettledView): void {
    if (view.finish !== 'error' || this.lastDispatched === '') return;
    const open = this.ledger.openByAlertId(this.lastDispatched);
    if (open === undefined || open.judgeDegraded === true) return;
    if (!DEGRADE_KINDS.has(classifyLlmErrorText(view.error ?? ''))) return;
    const row = this.ledger.markDegraded(open.alertId, this.now());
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

  /** 账行落盘（append-only，宿主单写者）+ alert/raised 帧（处置 / 降级通知时刻） */
  private append(record: AlertRecord, notify: boolean): void {
    try {
      const file = alertsFile(this.dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf-8');
    } catch { /* fail-soft：告警账是尽力面，写失败不阻断处置 */ }
    if (notify) this.ctx.emit('alert/raised', record);
  }

  /**
   * 判定信：经入向通道入站（msgId = alertId × level 幂等键——同卷同级重投被配对表去重）。
   * 投递归通道：入站后的 at-least-once 由 inbound 行缓冲盘 / 邮局 outbox 承担，本枢轴不重投。
   */
  private async dispatchJudge(record: AlertRecord): Promise<void> {
    const inbound = this.inbound();
    if (inbound === undefined) return;
    this.lastDispatched = record.alertId;
    const ok = await inbound.deliverSystem(this.letterOf(record), { msgId: 'alert-' + record.alertId + '-' + String(record.level) });
    if (ok) this.judgeLetters.push(this.now());
    else this.ctx.logger.warn('[alerts] 判定信入站被拒（system 通道不在场）——本卷留账待下次进位再投：' + record.alertId);
  }

  /** 判定信正文（裁决 ③：判定者只读诊断 + 通知 + 登记处置——不给重启 / 切 provider） */
  private letterOf(r: AlertRecord): string {
    return [
      '[系统告警 #' + String(r.seq) + '] ' + ALERT_KIND_LABELS[r.kind] + ' · ' + r.subject,
      '首次 ' + iso(r.firstAt) + ' / 最近 ' + iso(r.lastAt) + ' / 累计 ' + String(r.count) + ' 次（第 ' + String(r.level + 1) + ' 次通知）',
      '现场：agent=' + (r.agentId ?? '-') + ' conv=' + (r.conv ?? '-') + ' run=' + (r.run ?? '-') + ' provider=' + (r.provider ?? '-'),
      '错误：' + (r.detail !== undefined ? clip(r.detail, DETAIL_MAX_CHARS) : '（无错误文案）'),
      '处置：本信由系统告警枢轴经入向通道投递（不是用户发言）。由你判断交给哪个会话处理（dispatch_task）；'
        + '处置后用 resolve_alert{alert_id:"' + r.alertId + '", note} 登记闭卷（健康信号也会自动闭卷）。alert_id=' + r.alertId,
    ].join('\n');
  }
}