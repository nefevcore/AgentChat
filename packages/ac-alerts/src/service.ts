// ============================================================
// ac-alerts/src/service.ts —— 告警枢轴宿主行（方案 B：分级 / 聚合 / 四出口）
// cr-2227 2026-12-31 分级聚合路由改造
//
// 链路：告警源（post-office/frame-projected 的 run/settled 行 + host/supervise-event）
// → 归类（classify.ts：origin / sig）→ 聚合键 + 阈值 + 安静窗 / reopen（backoff.ts +
// policy.ts）→ 四出口（silent / judge-digest / operator / escalate）→ 记账
// meta/alerts.jsonl（宿主单写者）+ alert/raised 帧 → 非 silent 出口经入向通道入站
// （InboundService.deliverSystem：system 虚拟通道 → 判定会话）投**摘要判定信**
// （只带摘要与最近发生时间线，不带全量上下文）。
// 退避：upstream 阈值驱动（30min 聚合窗 / 3 次摘要 / 10 次升级）；providerOverrides
// 的 silentTransient（缺省 zai-coding-cn）全程 silent；平台 / 账号类沿用冷却阶梯。
// 自动闭卷：安静窗到期（quiet）+ 健康信号复位（同 provider / 同 agent 的 completed、
// 脱离重拉链的 adopted）；判定者 resolve_alert 立即闭卷，reopen 窗内同键复现续同 id。
// 回环防线：判定会话（inbound.isReception）上的收束行永不产告警（其 error 只作降级回锚）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { classifyLlmErrorText } from 'ac-error-core';
import { settingLayers } from 'ac-agents-core';
import { receptionAgentsOf } from 'ac-inbound-row';
import { AlertLedger, readAlertsFile } from './backoff.ts';
import { DETAIL_MAX_CHARS, healthyForAlert, signalOfRunSettled, signalOfSupervise, signalOfTimerHealth } from './classify.ts';
import {
  ALERT_EXIT_LABELS, ALERT_KIND_LABELS, ALERTS_SETTINGS_UNIT, resolveAlertsConfig,
} from './config.ts';
import { buildAlertStats, type AlertStats } from './stats.ts';
import {
  alertsFile, alertsStatsFile,
  type AlertExit, type AlertRecord, type AlertSignal, type AlertsConfig, type RunSettledView, type SuperviseEventView,
} from './contract.ts';

/**
 * 入向通道消费面（use-time 软取 ctx.get('inbound')——ac-inbound-row 结构子集，测试可替身）：
 * 非 silent 出口的全部投递经它；行缺席 / system 通道未配置 = 判定不可用（全退化为 silent）。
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
/** 安静窗扫描周期（宿主常驻；惰性扫描在每次事件 / open 时也做） */
const SWEEP_INTERVAL_MS = 30_000;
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
  /** 宿主收面闸：stop 后不再从源产告警——宿主 reap 路径先 stop 再收割壳 */
  private stopped = false;
  /** 判定信处置时刻（maxPerHour 滚动窗） */
  private judgeLetters: number[] = [];
  /** 最近一次投入向通道的 alertId（降级回锚） */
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
    this.writeStatsFile();
    // 宿主观察面：run/settled 投影行（终稿 / 收束帧唯一宿主可见点）+ 监护编排事件
    ctx.on('post-office/frame-projected', (p: FrameProjectedPayload) => this.onFrame(p));
    ctx.on('host/supervise-event', (e) => this.onSupervise(e));
    ctx.on('config/changed', () => this.reload());
    // 安静窗自动闭卷（周期扫描；unref 不吊住进程；随 fiber 卸载清理）
    const timer = setInterval(() => {
      try { this.sweep(); } catch (err: unknown) {
        this.ctx.logger.warn('[alerts] 安静窗扫描异常：' + (err instanceof Error ? err.message : String(err)));
      }
    }, SWEEP_INTERVAL_MS);
    timer.unref();
    ctx.fiber.effect(() => () => clearInterval(timer), 'alerts.sweep');
  }

  /** 入向判定者 id（resolve_alert 门控清源；解析单源 ac-inbound-row receptionAgentsOf） */
  receptionAgentId(): string | undefined {
    return receptionAgentsOf(this.ctx)[0];
  }

  /** 停止从源产告警（幂等；宿主 close 收割壳之前调用——见 stopped） */
  stop(): void { this.stopped = true; }

  /** 开卷告警（账本视图——resolve_alert 回执 / 诊断；先做一轮安静窗扫描） */
  open(): AlertRecord[] { this.sweep(); return this.ledger.openAll(); }

  /** 安静窗扫描：到期开卷 → 记账闭卷（resolved reason=quiet） */
  sweep(): void {
    for (const row of this.ledger.sweep(this.now(), this.cfg)) this.append(row, false);
  }

  /** 登记处置（resolve_alert 工具面）：非开卷 id = null */
  resolve(alertId: string, reason: 'healthy' | 'judge'): AlertRecord | null {
    const row = this.ledger.resolve(alertId, this.now(), reason);
    if (row !== null) this.append(row, false);
    return row;
  }

  /** 统计投影（只读派生：从全量账行现算——WebUI 告警面板 / system_status 共用口径） */
  stats(): AlertStats {
    return buildAlertStats(readAlertsFile(alertsFile(this.dataRoot)), this.now());
  }

  // ---------------- 旁路源：timer-health（宿主启动自检） ----------------

  /** 定时面断档并入告警账（platform / info / 缺省 silent 只入账；与 run-error 共用账本与统计） */
  timerHealth(input: { issues: number; keys: string[]; windowHours: number }): void {
    if (this.stopped || !this.cfg.enabled || input.issues <= 0) return;
    this.onSignal(signalOfTimerHealth(input));
  }

  /** 定时面自检通过 → 开卷的 timer-health 卷健康复位 */
  timerHealthHealthy(): void {
    if (this.stopped) return;
    this.sweep();
    for (const row of this.ledger.resolveWhere((r) => r.kind === 'timer-health', this.now(), 'healthy')) {
      this.append(row, false);
    }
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

  /** 判定可用 = 入向通道在场且 system 通道运行中（缺席 = 该告警退化为 silent） */
  private judgeAvailable(): boolean { return this.inbound()?.systemChannelReady() === true; }

  /** 出口闸：非 silent 需 判定可用 ∧ 本卷未降级 ∧ 本小时未超 maxPerHour，否则截流为 silent */
  private gateExit(exit: AlertExit, record: AlertRecord): AlertExit {
    if (exit === 'silent') return 'silent';
    if (!this.judgeAvailable()) return 'silent';
    if (record.judgeDegraded === true) return 'silent';
    const since = this.now() - HOUR_MS;
    this.judgeLetters = this.judgeLetters.filter((t) => t > since);
    if (this.judgeLetters.length >= this.cfg.maxPerHour) return 'silent';
    return exit;
  }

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
    this.sweep();
    for (const row of this.ledger.resolveWhere((r) => healthyForAlert(r, view), this.now(), 'healthy')) {
      this.append(row, false);
    }
  }

  /**
   * 判定会话收束 error ∧ 账号级分类（QUOTA / AUTH）→ 最近投入向通道的告警 judgeDegraded
   *（此后本卷只 silent；已降级不重复记账）。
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
      // 重拉链上的 adopted 不算健康；脱离重拉链的 adopted = 该 agent 的壳真活了
      if (this.respawnPending.delete(event.agentId)) return;
      this.sweep();
      for (const row of this.ledger.resolveWhere(
        (r) => r.kind === 'shell-crash' && r.subject === event.agentId, this.now(), 'healthy')) {
        this.append(row, false);
      }
      return;
    }
    const signal = signalOfSupervise(event);
    if (signal !== null) this.onSignal(signal);
  }

  // ---------------- 枢轴：聚合 / 阈值 / 路由 / 记账 / 投递 ----------------

  private onSignal(signal: AlertSignal): void {
    this.sweep();
    const { dispatch, record } = this.ledger.ingest(signal, this.now(), {
      cfg: this.cfg,
      gate: (exit, r) => this.gateExit(exit, r),
    });
    this.append(record, record.event !== 'repeat');
    if (dispatch && record.route !== 'silent') void this.dispatchLetter(record);
  }

  /** 账行落盘（append-only，宿主单写者）+ 状态迁移日志 + alert/raised 帧（处置 / 降级时刻） */
  private append(record: AlertRecord, notify: boolean): void {
    try {
      const file = alertsFile(this.dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf-8');
    } catch { /* fail-soft：告警账是尽力面，写失败不阻断处置 */ }
    this.ctx.logger.info(
      '[alerts] ' + record.event + ' ' + record.alertId
      + ' ' + record.kind + '·' + record.subject
      + ' origin=' + (record.origin ?? '-') + ' sig=' + (record.sig ?? '-')
      + ' severity=' + (record.severity ?? '-') + ' exit=' + record.route
      + ' count=' + String(record.count),
    );
    if (notify) this.ctx.emit('alert/raised', record);
    this.writeStatsFile();
  }

  /** 刷新派生统计投影 meta/alerts-stats.json（fail-soft：写失败不影响告警记账） */
  private writeStatsFile(): void {
    try {
      const file = alertsStatsFile(this.dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(this.stats(), null, 2), 'utf-8');
    } catch (err: unknown) {
      this.ctx.logger.warn('[alerts] 统计投影写盘失败：' + (err instanceof Error ? err.message : String(err)));
    }
  }

  /**
   * 摘要判定信：经入向通道入站（msgId = alertId × level 幂等键）。投递语义按出口：
   * judge-digest 判定者默认静默闭卷；operator 告知运营者；escalate 需人介入。
   */
  private async dispatchLetter(record: AlertRecord): Promise<void> {
    const inbound = this.inbound();
    if (inbound === undefined) return;
    this.lastDispatched = record.alertId;
    const ok = await inbound.deliverSystem(this.letterOf(record), { msgId: 'alert-' + record.alertId + '-' + String(record.level) });
    if (ok) this.judgeLetters.push(this.now());
    else this.ctx.logger.warn('[alerts] 判定信入站被拒（system 通道不在场）——本卷留账待下次进位再投：' + record.alertId);
  }

  /** 摘要判定信正文（只带摘要与最近发生时间线——不带全量上下文、不要求重读会话） */
  private letterOf(r: AlertRecord): string {
    const exitLabel = (ALERT_EXIT_LABELS as Record<string, string>)[r.route] ?? r.route;
    const lines = [
      '[系统告警 #' + String(r.seq) + '] ' + ALERT_KIND_LABELS[r.kind] + ' · ' + r.subject
        + '（' + (r.severity ?? 'info') + ' / ' + (r.origin ?? 'platform') + ' / ' + (r.sig ?? '-') + ' · 出口 ' + exitLabel + '）',
      '首次 ' + iso(r.firstAt) + ' / 最近 ' + iso(r.lastAt) + ' / 累计 ' + String(r.count) + ' 次（第 ' + String(r.level + 1) + ' 次通知）'
        + (r.convs !== undefined && r.convs.length > 0 ? ' / 影响会话 ' + String(r.convs.length) + ' 个' : ''),
      '现场：agent=' + (r.agentId ?? '-') + ' conv=' + (r.conv ?? '-') + ' run=' + (r.run ?? '-') + ' provider=' + (r.provider ?? '-'),
    ];
    const occs = r.occurrences ?? [];
    if (occs.length > 1) {
      lines.push('最近记录（最近 5 条）：');
      for (const o of occs.slice(-5)) {
        lines.push('  - ' + iso(o.ts) + ' agent=' + (o.agentId ?? '-') + ' conv=' + (o.conv ?? '-') + ' run=' + (o.run ?? '-')
          + (o.detail !== undefined ? ' ' + clip(o.detail, 120) : ''));
      }
    }
    lines.push('错误：' + (r.detail !== undefined ? clip(r.detail, DETAIL_MAX_CHARS) : '（无错误文案）'));
    lines.push('处置：本信由系统告警枢轴经入向通道投递（不是用户发言）。摘要已含现场事实，无需 read_conversation。'
      + this.instructionOf(r));
    lines.push('alert_id=' + r.alertId);
    return lines.join('\n');
  }

  /** 出口指令（判定者行为；四出口各自一句） */
  private instructionOf(r: AlertRecord): string {
    const resolve = 'resolve_alert{alert_id:"' + r.alertId + '", note}';
    switch (r.route) {
      case 'operator':
        return '需告知运营者：请 send_reply 向运营者发一句告知（无需 dispatch_task），然后 ' + resolve + ' 登记闭卷。';
      case 'escalate':
        return '升级（需人介入）：请 send_reply 告知运营者并视情 dispatch_task 分派诊断，处置后用 ' + resolve + ' 登记闭卷。';
      case 'judge-digest':
      default:
        return '聚合摘要：判定为无需动作时直接 ' + resolve + ' 静默闭卷，不要 send_reply、不要向运营者推送；确需处置才 dispatch_task（并告知运营者）。';
    }
  }
}
