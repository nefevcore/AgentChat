// ============================================================
// ac-inbound-row/src/notify-hold.ts —— notify 攒批（日程降噪；cr-2144，设计
// 正本 docs/design/platform/schedule-domain.md §2.4）
//
// 用户声明 expectReachable=false 的日程窗内（飞行 / 休假……），发往用户的
// notify 不逐条投出，按 (channel, openid) 进内存队列攒批；恢复（窗结束 /
// 日程撤销或改回可达——schedule/changed）后合并成一条摘要投出。
// · 上限 NOTIFY_HOLD_MAX 条 / 收件人，超限丢最旧 + 记 notify-hold 事件帧
//（软降噪可审计——丢的那条 Agent 在下次 run 的 [系统状态] 里看得到，可重发）；
// · 攒批不落盘：retry 责任在 post-office outbox（at-least-once），内存队列与
//   outbox 双写即重复；宿主换代丢队列 = 丢通知（降噪面可接受，丢亦有审计）；
// · 日程行缺席 = 不攒（直发——弱耦合降级：source() 返回 undefined 即恒可达）；
// · 带附件的 notify 不攒（附件随发语义不可合并——调用方直发）。
// net-monitor 不在读面：它住壳基座（host.yml 无此行），宿主进程读不到；
// 离线时适配器发送本就失败，重投由 post-office outbox 承担。
// 本模块零 cordis 依赖（队列 / timer / 串行化——注入时钟与投递，可独立单测）。
// ============================================================

export const NOTIFY_HOLD_MAX = 20;
/** 摘要单条截断长度（防 20 条长文撑爆分片） */
const ITEM_MAX = 200;
/** setTimeout 毫秒上限（2^31-1 ≈ 24.8 天）：更长窗先挂满、到期再评估重挂 */
const TIMER_CAP_MS = 2_147_000_000;
/** 摘要投出失败后的重试间隔 */
const RETRY_MS = 60_000;

export interface HeldNotify {
  text: string;
  channel: string;
  openid: string;
  inboundRequestId?: string;
}

/** 攒批源（ScheduleService 结构子集——行缺席由调用方返回 undefined） */
export interface NotifyHoldSource {
  isReachableAt(ms: number): boolean;
  /** 此刻落在的不可达窗（untilMs = 恢复点）；可达 = undefined */
  unreachableWindowAt(ms: number): { untilMs: number } | undefined;
}

/** 诊断读面（inbound/list held）：每收件人一行 */
export interface HeldSummary {
  channel: string;
  openid: string;
  count: number;
  /** 首条入队时刻 */
  since: number;
  /** 恢复点（0 = 此刻已可达，等待投出） */
  until: number;
}

interface Queue {
  items: Array<{ text: string; at: number }>;
  since: number;
}

export function notifyHoldKey(channel: string, openid: string): string {
  return channel + '\u0000' + openid;
}

/** 摘要正文（纯函数）：头部（条数 + 首末时刻）+ 编号条目（各截 ITEM_MAX） */
export function renderHeldDigest(q: Queue, stamp: (ms: number) => string): string {
  const lines = q.items.map((it, i) => (i + 1) + '. ' + (it.text.length > ITEM_MAX ? it.text.slice(0, ITEM_MAX) + '…' : it.text));
  return '【日程静默期攒批 ' + q.items.length + ' 条】' + stamp(q.since) + ' ~ ' + stamp(q.items[q.items.length - 1]!.at) + '\n' + lines.join('\n');
}

export class NotifyHold {
  private readonly queues = new Map<string, Queue>();
  private timer: NodeJS.Timeout | undefined;
  private timerAt = 0;
  /** 投出串行链（timer / schedule/changed / 直发前 flushKey 三入口不并发投同一队列） */
  private chain: Promise<void> = Promise.resolve();
  private readonly deps: {
    now(): number;
    source(): NotifyHoldSource | undefined;
    /** 丢旧审计帧（宿主侧 appendSystemEvent 'notify-hold'） */
    audit(dropped: { channel: string; openid: string; text: string; count: number }): void;
    /** 摘要投出（直发路径；false = 保留队列、RETRY_MS 后重试） */
    deliver(channel: string, openid: string, digest: string): Promise<boolean>;
    stamp(ms: number): string;
  };

  constructor(deps: NotifyHold['deps']) {
    this.deps = deps;
  }

  /** 入队判定：此刻不可达 → 攒（返回恢复点与队内条数）；可达 → undefined（调用方直发） */
  hold(input: HeldNotify): { untilMs: number; queued: number } | undefined {
    const now = this.deps.now();
    const hit = this.deps.source()?.unreachableWindowAt(now);
    if (hit === undefined) return undefined;
    const key = notifyHoldKey(input.channel, input.openid);
    let q = this.queues.get(key);
    if (q === undefined) {
      q = { items: [], since: now };
      this.queues.set(key, q);
    }
    q.items.push({ text: input.text, at: now });
    if (q.items.length > NOTIFY_HOLD_MAX) {
      const dropped = q.items.shift()!;
      this.deps.audit({ channel: input.channel, openid: input.openid, text: dropped.text, count: NOTIFY_HOLD_MAX });
    }
    this.arm(Math.max(250, hit.untilMs + 1 - now));
    return { untilMs: hit.untilMs, queued: q.items.length };
  }

  /** 日程变更（schedule/changed）：此刻可达的队列立即合并投出；仍不可达 → 按新窗重挂恢复 timer */
  onScheduleChanged(): void {
    this.clearTimer();
    void this.flushAll();
  }

  snapshot(): HeldSummary[] {
    const now = this.deps.now();
    const until = this.deps.source()?.unreachableWindowAt(now)?.untilMs ?? 0;
    return [...this.queues].map(([key, q]) => {
      const [channel, openid] = key.split('\u0000') as [string, string];
      return { channel: channel!, openid: openid!, count: q.items.length, since: q.since, until };
    });
  }

  /** 单收件人 flush（直发前调用：窗刚结束、恢复 timer 未到，也不让旧摘要压到下一条之后） */
  flushKey(channel: string, openid: string): Promise<void> {
    const key = notifyHoldKey(channel, openid);
    return this.enqueue(async () => {
      const q = this.queues.get(key);
      if (q !== undefined) await this.flushNow(key, q);
    });
  }

  dispose(): void {
    this.clearTimer();
  }

  private flushAll(): Promise<void> {
    return this.enqueue(async () => {
      const now = this.deps.now();
      const src = this.deps.source();
      for (const [key, q] of this.queues) {
        const hit = src?.unreachableWindowAt(now);
        if (hit !== undefined) {
          this.arm(Math.max(250, hit.untilMs + 1 - now)); // 窗延长 / 新窗接续：重挂
          continue;
        }
        await this.flushNow(key, q);
      }
    });
  }

  private async flushNow(key: string, q: Queue): Promise<void> {
    const [channel, openid] = key.split('\u0000') as [string, string];
    const ok = await this.deps.deliver(channel!, openid!, renderHeldDigest(q, this.deps.stamp));
    if (ok) {
      this.queues.delete(key);
      return;
    }
    this.arm(RETRY_MS);
  }

  private arm(ms: number): void {
    const at = this.deps.now() + ms;
    if (this.timer !== undefined && this.timerAt <= at) return; // 已有更早的恢复点
    this.clearTimer();
    this.timerAt = at;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flushAll(); }, Math.min(ms, TIMER_CAP_MS));
    this.timer.unref();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task);
    this.chain = run.catch(() => {});
    return run;
  }
}
