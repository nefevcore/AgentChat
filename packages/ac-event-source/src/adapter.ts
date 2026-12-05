// ============================================================
// adapter.ts —— 事件源适配器（ChannelAdapter 契约实现，cr-1607 B7）
//
// 与 ac-im-qqbot 同一形态：纯库、零 cordis / 零行依赖，只做「机制 + IO」，
// 装配经 inbound 行既有 `adapterFactories` 挂载点（行本体零改动）。差别只有
// 拉取式本身：
//
//   start ──► 读游标 ──► 周期 poll(provider) ──► 逐事件 onMessage
//                ▲                                  │
//                └────────── 投递完成后推进游标并落盘 ┘
//
// 两个裁决：
//
// ① **先投递、后推进游标**（at-least-once）。反过来（先推进）会在两行之间崩溃
//    时永久丢事件；这个方向崩溃只重拉，行侧按 msgId 幂等去重（cr-1453）吸收。
//    「拉过的事件不重拉」由游标落盘保证（正常路径零重拉），崩溃窗口退化为至多重投。
//
// ② **首启默认只落水位不投递**（bootstrap='baseline'）：新装的事件源若把整页
//    历史事件当新消息，一次性起 N 次判定 / 铸 N 张 observed 票；运营者要回放
//    历史时显式设 'emit'。
//
// 失败处理：provider 抛错 = 本轮失败，按 ac-inbound-core BackoffCalculator 退避
// （与 qqbot 网关同一套计算），连败熔断走 onFatal 告警；**不向 start 的调用方
// 抛错**——启动成功 = 拉取循环已排程（拉取失败是运行期事实，行侧启动退避
// 重试没有意义，重试会把「平台 502」误报成「通道启动失败」）。
// ============================================================
import { BackoffCalculator } from 'ac-inbound-core';
import type { ChannelAdapter, ChannelStartOptions, Recipient, SendResult } from 'ac-inbound-core';
import { toInboundMessage, type EventMappingOptions } from './mapping.ts';
import type { CursorStore, EventSourceProvider } from './types.ts';

/** 缺省拉取周期（30s）：CI / 代码托管事件分钟级足够；高频可调小 */
const DEFAULT_INTERVAL_MS = 30_000;
/** 周期下限（1s）：再小就是把平台接口当轮询靶子 */
const MIN_INTERVAL_MS = 1_000;
/** 单次 tick 内连拉批次数上限（hasMore 连拉的保护——不在一次 tick 里饿死其他定时器） */
const DEFAULT_MAX_BATCHES_PER_TICK = 10;

export interface EventSourceAdapterOptions {
  /** 平台协议实现（拉取面） */
  provider: EventSourceProvider;
  /** 游标存储（缺省建议 `createFileCursorStore(<dataRoot>/meta/inbound-eventsource-cursors.json)`） */
  cursorStore: CursorStore;
  /**
   * 事件源身份（无用户身份）→ `InboundMessage.from.id`。配成与通道 id 同词
   * （如通道 id='git' → sourceId='git'）即得 dispatch-session-contract §四 的
   * 纯 `<channelId>` 词形；白名单 `allowFrom` 必须包含它（fail-closed，空 = 全拒）。
   */
  sourceId: string;
  /** 判定读面展示名（`from.name`，如 'GitHub Actions（owner/repo）'） */
  sourceName?: string;
  /** `InboundMessage.channel` 占位（行按 cfg.id 归一；缺省 = sourceId） */
  channel?: string;
  /** 拉取周期（缺省 30s，下限 1s） */
  intervalMs?: number;
  /** 单次 tick 连拉批次数上限（缺省 10） */
  maxBatchesPerTick?: number;
  /** 首启（无游标）策略：'baseline'（缺省，只落水位）/ 'emit'（照常投递） */
  bootstrap?: 'baseline' | 'emit';
  /** 退避计算器（缺省 BackoffCalculator 缺省档；测试 / 嵌入可注入） */
  backoff?: BackoffCalculator;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 游标日志摘要（游标是不透明的，可能很长——日志只取可读前缀） */
function cursorText(cursor: string | null): string {
  if (cursor === null) return '无（首启）';
  return cursor.length > 48 ? cursor.slice(0, 48) + '…' : cursor;
}

class EventSourceAdapter implements ChannelAdapter {
  readonly id = 'event-source';

  private readonly provider: EventSourceProvider;
  private readonly cursorStore: CursorStore;
  private readonly mapping: EventMappingOptions;
  private readonly intervalMs: number;
  private readonly maxBatchesPerTick: number;
  private readonly bootstrap: 'baseline' | 'emit';
  private readonly backoff: BackoffCalculator;

  private cursor: string | null = null;
  private started = false;
  private polling = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startOpts: ChannelStartOptions | null = null;
  /** 首启只落水位：本 tick 拉到的批次不投递，推进游标后即解除 */
  private baselinePending = false;

  constructor(opts: EventSourceAdapterOptions) {
    // 运行时校验（TS 调用方由类型保证；JS / 配置装配经 unknown 面校验，fail-loud 而非半启动）
    const raw = opts as unknown;
    if (raw === null || typeof raw !== 'object') throw new Error('事件源适配器缺少 options');
    const fields = raw as Record<string, unknown>;
    const provider = fields.provider as { poll?: unknown } | null | undefined;
    if (provider === null || typeof provider !== 'object' || typeof provider.poll !== 'function') {
      throw new Error('事件源适配器缺少 provider（须实现 poll(cursor)）');
    }
    if (fields.cursorStore === null || typeof fields.cursorStore !== 'object') {
      throw new Error('事件源适配器缺少 cursorStore（游标落盘面——断点续拉的前提）');
    }
    if (typeof fields.sourceId !== 'string' || fields.sourceId === '') {
      throw new Error('事件源适配器缺少 sourceId（无用户身份的事件源身份，如 git）');
    }
    this.provider = opts.provider;
    this.cursorStore = opts.cursorStore;
    this.mapping = {
      channel: opts.channel ?? opts.sourceId,
      sourceId: opts.sourceId,
      ...(opts.sourceName !== undefined ? { sourceName: opts.sourceName } : {}),
    };
    this.intervalMs = Math.max(MIN_INTERVAL_MS, opts.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.maxBatchesPerTick = Math.max(1, opts.maxBatchesPerTick ?? DEFAULT_MAX_BATCHES_PER_TICK);
    this.bootstrap = opts.bootstrap ?? 'baseline';
    // 与 qqbot 网关同口径：base 5s 起、封顶 5 分钟、20 连败熔断转 30 分钟长退避
    this.backoff = opts.backoff ?? new BackoffCalculator({ baseMs: 5_000 });
  }

  async start(opts: ChannelStartOptions): Promise<void> {
    if (this.started) return; // 幂等（行侧 reload 复用同一实例时不重开轮询）
    this.startOpts = opts;
    this.cursor = this.loadCursor(opts);
    this.baselinePending = this.cursor === null && this.bootstrap === 'baseline';
    this.started = true;
    opts.log(
      '事件源 ' + this.provider.id + ' 起拉取（游标 ' + cursorText(this.cursor) + '，周期 ' + this.intervalMs + 'ms'
      + (this.baselinePending ? '，首启只落水位' : '') + '）',
    );
    this.schedule(0); // 首次立即拉（start 不阻塞：拉取失败走运行期退避）
  }

  async send(to: Recipient, _text: string, _msgRef?: string): Promise<SendResult> {
    // 事件源只入站（架构档 §三：无应答能力）。出向没有落点——显式失败让行侧
    // undelivered / 日志可见；不做假成功（假成功 = 用户零回复且零痕迹）。
    return { ok: false, error: '事件源适配器只入站，无出向通道（to=' + to.id + '）' };
  }

  stop(): void {
    this.started = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.cursorStore.flush?.();
    } catch {
      /* 收束面失败不阻断停通道 */
    }
  }

  /** 在途拉取返回后的收束判定（stop 之后到达的批次不再投递 / 排程） */
  private wasStopped(): boolean {
    return !this.started;
  }

  /** 读游标（读失败按首启处理——最坏是重拉，行侧幂等吸收） */
  private loadCursor(opts: ChannelStartOptions): string | null {
    try {
      return this.cursorStore.get(this.provider.id) ?? null;
    } catch (err: unknown) {
      opts.log('⚠ 游标读取失败（按首启处理）：' + errText(err));
      return null;
    }
  }

  private schedule(delayMs: number): void {
    if (!this.started) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const timer = setTimeout(() => {
      this.timer = null;
      void this.pollOnce();
    }, delayMs);
    timer.unref();
    this.timer = timer;
  }

  /**
   * 一次 tick：拉批 → 投递 → 推进游标 → 排下一轮。
   * 单批内的事件顺序原样保留；单条事件映射 / 投递抛错只跳过该条（不拖垮整批，
   * 也不因此卡住游标——否则一条坏事件会让源永久停在原地）。
   */
  private async pollOnce(): Promise<void> {
    const opts = this.startOpts;
    if (!this.started || opts === null || this.polling) return;
    this.polling = true;
    try {
      let batches = 0;
      for (;;) {
        const batch = await this.provider.poll(this.cursor);
        batches += 1;
        if (this.wasStopped()) return; // stop 期间返回的批次：不再投递、不再排程
        const events = Array.isArray(batch.events) ? batch.events : [];
        if (this.baselinePending) {
          this.baselinePending = false;
          if (events.length > 0) {
            opts.log('首启：落水位（' + events.length + ' 条历史事件不回放——bootstrap=baseline）');
          }
          this.advanceCursor(batch.cursor, opts);
          // 水位已落；首启 tick 到此为止（历史事件不投递）
          break;
        }
        if (events.length > 0) {
          let delivered = 0;
          for (const event of events) {
            try {
              opts.onMessage(toInboundMessage(event, this.mapping));
              delivered += 1;
            } catch (err: unknown) {
              opts.log('事件映射 / 投递失败（跳过该事件）：' + (event.id === '' ? '?' : event.id) + '——' + errText(err));
            }
          }
          opts.log('拉取 ' + events.length + ' 条事件，投递 ' + delivered + ' 条（游标 ' + cursorText(batch.cursor) + '）');
        }
        // 先投递、后推进（见文件头 ①）
        this.advanceCursor(batch.cursor, opts);
        if (batch.hasMore !== true || batches >= this.maxBatchesPerTick) break;
      }
      this.backoff.recordSuccess();
      this.schedule(this.intervalMs);
    } catch (err: unknown) {
      const decision = this.backoff.recordFailure();
      opts.log(
        '⚠ 拉取失败（第 ' + decision.attempts + ' 次 / 连败 ' + decision.totalFails + '）：' + errText(err)
        + '——' + Math.round(decision.waitMs / 1000) + 's 后重试',
      );
      if (decision.fatal) {
        opts.onFatal(0, '事件源连续拉取失败 ' + decision.totalFails + ' 次：' + errText(err));
      }
      this.schedule(decision.waitMs);
    } finally {
      this.polling = false;
    }
  }

  /**
   * 推进游标：内存先动（本进程内不重拉），随即写穿盘面（跨重启不重拉）。
   * 落盘失败只告警——重拉由行侧 msgId 幂等去重兜住（游标坏 ≠ 事件丢）。
   */
  private advanceCursor(next: unknown, opts: ChannelStartOptions): void {
    if (typeof next !== 'string' || next === '' || next === this.cursor) return;
    this.cursor = next;
    try {
      this.cursorStore.set(this.provider.id, next);
    } catch (err: unknown) {
      opts.log('⚠ 游标落盘失败（下轮 / 重启将重拉，行按 msgId 幂等去重）：' + errText(err));
    }
  }
}

/**
 * 事件源适配器工厂（ChannelAdapter 契约实现）。
 *
 * 挂载（行本体零改动——`adapterFactories` 是 InboundRowOptions 既有注入面）：
 *
 * ```ts
 * new InboundService(ctx, {
 *   dataRoot,
 *   postOffice,
 *   adapterFactories: {
 *     'event-source': () => createEventSourceAdapter({
 *       provider: createGithubActionsProvider({ repository: 'owner/repo', token }),
 *       cursorStore: createFileCursorStore(path.join(dataRoot, 'meta', 'inbound-eventsource-cursors.json')),
 *       sourceId: 'git',              // 通道 id 也配 'git' → 会话 channel 词 = git
 *       sourceName: 'GitHub Actions', // 判定读面展示名
 *     }),
 *   },
 * })
 * // 通道配置：{ id: 'git', adapter: 'event-source', allowFrom: ['git'], receptionAgentId: '…' }
 * ```
 */
export function createEventSourceAdapter(opts: EventSourceAdapterOptions): ChannelAdapter {
  return new EventSourceAdapter(opts);
}
