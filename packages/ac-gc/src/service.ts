// ============================================================
// ac-gc/src/service.ts —— 数据根 GC 底座宿主行
//
// 职责边界：底座不认识任何一类产物——回收判据归各收集器（ctx.gc.register，
// 随注册行 fiber 归属自动撤注册）；底座只做调度（boot 延迟首轮 + 周期）、
// 逐收集器错误隔离（一个收集器炸不拖累其他）、一轮报告（gc/ran + report()
// 读面）。内置只有媒体收集器（media.ts）；其他行的卫生任务接注册面即可，
// 不必各写定时器。
// 行摘除 = 不回收（fail-soft：磁盘只增不减，无功能依赖本行激活）。
// ============================================================
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { DEFAULT_GC_GRACE_MS, mediaCollector } from './media.ts';
import type { GcCollector, GcCollectorReport, GcRowOptions, GcRunReport } from './contract.ts';

/** 周期缺省 24h；boot 首轮延迟缺省 2 分钟（让位 boot 对账与壳拉起） */
const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BOOT_DELAY_MS = 2 * 60_000;

const fmtBytes = (n: number): string => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MiB' : Math.round(n / 1024) + ' KiB');

export class GcService extends Service {
  private readonly dataRoot: string;
  private readonly graceMs: number;
  private readonly now: () => number;
  private readonly collectors = new Map<string, GcCollector>();
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private last: GcRunReport | null = null;

  constructor(ctx: Context, options: GcRowOptions) {
    super(ctx, 'gc');
    this.dataRoot = path.resolve(options.dataRoot);
    this.graceMs = options.graceMs ?? DEFAULT_GC_GRACE_MS;
    this.now = options.now ?? Date.now;
    if (options.media !== false) this.collectors.set('media', mediaCollector({ graceMs: this.graceMs }));
    const interval = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    if (interval > 0) {
      const tick = (): void => { void this.runAll({ dryRun: false }); };
      this.bootTimer = setTimeout(() => {
        this.bootTimer = null;
        tick();
        this.timer = setInterval(tick, interval);
        this.timer.unref();
      }, options.bootDelayMs ?? DEFAULT_BOOT_DELAY_MS);
      this.bootTimer.unref();
    }
    ctx.fiber.effect(() => () => {
      if (this.bootTimer !== null) { clearTimeout(this.bootTimer); this.bootTimer = null; }
      if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    }, 'gc.stop');
  }

  /**
   * 登记收集器（撞名 fail-loud）。随调用方 fiber 归属：注册行卸载即撤登记
   *（返回的 disposer 亦可显式撤）。
   */
  register(collector: GcCollector): () => void {
    if (collector.name === '' || this.collectors.has(collector.name)) {
      throw new Error('GC 收集器名非法或已登记：' + collector.name);
    }
    const name = collector.name;
    this.ctx.fiber.effect(() => {
      this.collectors.set(name, collector);
      return () => { this.collectors.delete(name); };
    }, 'gc.collector(' + name + ')');
    return () => { this.collectors.delete(name); };
  }

  /** 已登记收集器名 */
  listCollectors(): string[] {
    return [...this.collectors.keys()];
  }

  /** 最近一轮报告（无轮次 = null） */
  report(): GcRunReport | null {
    return this.last;
  }

  /**
   * 跑一轮：逐收集器串行（同一数据根不并发删文件）；单收集器抛错只记
   * 该项失败。并发调用复用在途轮次的结果（不叠加）。dryRun 只报告不删除。
   */
  async runAll(opts: { dryRun?: boolean } = {}): Promise<GcRunReport> {
    if (this.running) return this.last ?? { at: this.now(), dryRun: true, durationMs: 0, collectors: [] };
    this.running = true;
    const startedAt = this.now();
    const startedMs = Date.now();
    const dryRun = opts.dryRun === true;
    const reports: GcCollectorReport[] = [];
    try {
      for (const collector of [...this.collectors.values()]) {
        try {
          const r = await collector.sweep({ dataRoot: this.dataRoot, dryRun, now: this.now() });
          reports.push({
            name: collector.name, ok: true, removed: r.removed, bytes: r.bytes,
            ...(r.kept !== undefined ? { kept: r.kept } : {}),
            ...(r.scanned !== undefined ? { scanned: r.scanned } : {}),
            ...(r.note !== undefined ? { note: r.note } : {}),
          });
        } catch (err) {
          reports.push({ name: collector.name, ok: false, removed: 0, bytes: 0, error: err instanceof Error ? err.message : String(err) });
        }
      }
    } finally {
      this.running = false;
    }
    const report: GcRunReport = { at: startedAt, dryRun, durationMs: Date.now() - startedMs, collectors: reports };
    this.last = report;
    const summary = reports
      .map((r) => r.name + (r.ok ? ' −' + r.removed + ' (' + fmtBytes(r.bytes) + ')' : ' ✗ ' + r.error))
      .join('；');
    this.ctx.logger.info('[gc] 一轮收束（%C，%C ms）：%C', dryRun ? 'dryRun' : 'live', report.durationMs, summary);
    this.ctx.emit('gc/ran', report);
    return report;
  }
}
