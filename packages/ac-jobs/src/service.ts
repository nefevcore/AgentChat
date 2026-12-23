// ============================================================
// ac-jobs/src/service.ts —— 后台任务注册中心（cordis Service）
//
// 本包同时是任务域契约的 owning package：域类型见 ./contract.ts，
// job/* 事件目录见 ./events.ts（谁 emit 谁声明）。
//
// ctx.jobs：start/list/get/kill/read + reattachable + job/settled(E)。
// src core/jobs 语义原样继承（owner 分桶 / 每 owner 活跃上限 /
// settle first-wins / 登记活得比 producer 调用久——done promise 驱动）；
// 完成通知从私有 listener 数组改为 ctx.emit('job/settled')
// （监听器随订阅方 fiber 撤销，零接线）。
//
// 持久登记与续接（cr-1977）：store 原为纯内存——壳一退登记全丢，新壳
// job list 为空、完成通知不发、idle-exit 守卫看不见它。JobsRowOptions.persist
// 注入即 start 落盘 / settle 删盘；jobs.reattachable(kind, factory) 登记
// 续接工厂后，首次服务访问（list/get/read/kill/start）触发一次 rehydrate
// ——不能构造期扫（producer 工厂未就位），也不能登记即扫（行 apply 期位于
// 壳装配循环内：立即 settle 的续接任务会经 job/settled → wakeup 拉起 run，
// 见到半装的工具面且先于装配后挂的 tools 授权门）。服务访问只来自装配
// 完成后的调用方（工具调用 / RPC / idle 探针），且此时全部 producer 的
// 工厂均已就位（无「更晚登记的 kind 被误判无工厂」竞态）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import type {
  JobHooks,
  JobOutcome,
  JobPersist,
  JobReattachFactory,
  JobSnapshot,
  JobStartSpec,
  JobStatus,
} from './contract.ts';

interface JobRecord extends JobSnapshot {
  cancel: (reason?: string) => void | Promise<void>;
  done: Promise<JobOutcome>;
  readOutput?: () => string;
}

/** 默认每 owner 活跃任务上限（包内缺省值；配置口 = JobsRowOptions.maxConcurrentJobsPerOwner） */
const DEFAULT_MAX_CONCURRENT_JOBS_PER_OWNER = 8;

/** 判断是否终态 */
function isTerminal(status: JobStatus): boolean {
  return status === 'completed' || status === 'killed' || status === 'failed';
}

/** 从 id 尾部取序号（id = `<kind>-N`；非数字 = 0）——rehydrate 计数器种子 */
function idCounter(id: string): number {
  const n = Number(id.slice(id.lastIndexOf('-') + 1));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export interface JobsRowOptions {
  /** 每 owner 活跃（running/stopping）任务上限（缺省 8） */
  maxConcurrentJobsPerOwner?: number;
  /**
   * 持久登记面（cr-1977）：注入即 start 落盘 / settle 删盘，壳重启后经
   * reattachable(kind, factory) 首登记触发 rehydrate 续接。缺省 = 纯内存
   * （宿主侧 / 测试装配的合法降级——本服务对持久形态无硬依赖）。
   */
  persist?: JobPersist;
}

export class JobsService extends Service {
  private store = new Map<string, JobRecord>();
  private counters = new Map<string, number>();
  private maxPerOwner: number;
  private readonly persist: JobPersist | undefined;
  /** 续接工厂（kind → factory）；登记后置位，首次服务访问触发一次 rehydrate（见 reattachable） */
  private factories = new Map<string, JobReattachFactory>();
  private rehydratePending = false;

  constructor(ctx: Context, options: JobsRowOptions = {}) {
    super(ctx, 'jobs');
    this.maxPerOwner = options.maxConcurrentJobsPerOwner ?? DEFAULT_MAX_CONCURRENT_JOBS_PER_OWNER;
    this.persist = options.persist;
  }

  /**
   * 登记并启动任务，返回不透明 id（`<kind>-N`）。
   * 超出 owner 活跃上限抛错（producer 侧捕获返回错误给模型）。
   */
  start(spec: JobStartSpec): string {
    this.ensureRehydrated();
    if (spec.kind.trim().length === 0) throw new Error('invalid job kind: expected a non-empty string');
    if (spec.label.trim().length === 0) throw new Error('invalid job label: expected a non-empty string');
    if (spec.ownerAgentId !== undefined) {
      const active = [...this.store.values()].filter(
        (j) => j.ownerAgentId === spec.ownerAgentId && (j.status === 'running' || j.status === 'stopping'),
      ).length;
      if (active >= this.maxPerOwner) {
        throw new Error(
          `后台任务数已达上限（${this.maxPerOwner}）；先用 job kill 停掉不需要的任务，或等待其完成后再启动`,
        );
      }
    }

    const hooks = spec.run();
    const count = (this.counters.get(spec.kind) ?? 0) + 1;
    this.counters.set(spec.kind, count);
    const id = `${spec.kind}-${count}`;
    this.register({
      id,
      kind: spec.kind,
      label: spec.label,
      status: 'running',
      startedAt: Date.now(),
      ...(spec.ownerAgentId !== undefined ? { ownerAgentId: spec.ownerAgentId } : {}),
      ...(spec.conversationId !== undefined ? { conversationId: spec.conversationId } : {}),
      ...(spec.meta !== undefined ? { meta: spec.meta } : {}),
      cancel: hooks.cancel,
      done: hooks.done,
      ...(hooks.readOutput !== undefined ? { readOutput: hooks.readOutput } : {}),
    });
    return id;
  }

  /**
   * 登记续接工厂（cr-1977）：kind → (持久快照 → hooks | null)。producer 行
   * apply 期调用；真正的 rehydrate 推迟到首次服务访问（见文件头——装配循环
   * 内不得拉起 run）。无持久面 = 只记工厂（无记录可续）。
   */
  reattachable(kind: string, factory: JobReattachFactory): void {
    this.factories.set(kind, factory);
    if (this.persist !== undefined) this.rehydratePending = true;
  }

  /** 按 owner 列任务（ownerAgentId 缺省 = 全部，宿主/诊断用；工具总传本 Agent id） */
  list(ownerAgentId?: string): JobSnapshot[] {
    this.ensureRehydrated();
    return [...this.store.values()]
      .filter((j) => ownerAgentId === undefined || j.ownerAgentId === ownerAgentId)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((j) => this.snapshot(j));
  }

  /** 按 id 取快照（含 owner 断言；未知/跨 owner 抛错） */
  get(id: string, ownerAgentId?: string): JobSnapshot {
    this.ensureRehydrated();
    return this.snapshot(this.expect(id, ownerAgentId));
  }

  /** 读取任务输出（readOutput → 兜底终态 detail → 空串） */
  read(id: string, ownerAgentId?: string): { text: string; job: JobSnapshot } {
    this.ensureRehydrated();
    const job = this.expect(id, ownerAgentId);
    const text =
      job.readOutput !== undefined ? job.readOutput() : isTerminal(job.status) ? job.detail ?? '' : '';
    return { text, job: this.snapshot(job) };
  }

  /**
   * 按 id 请求取消（仅已登记 id）：置 stopping + 调 producer.cancel；
   * 真正的 killed/completed 由 done promise 回写。已终态 → already-finished。
   * killedBy（cr-218）：caller = owner 本人（job 工具分桶断言）记 'owner'，
   * 宿主全权视角（不传 owner）记 'external'——唤醒行据此裁剪 owner 自杀
   * 通知；kill 失败（settle 为 failed）是意外事件，照常通知。
   */
  kill(
    id: string,
    ownerAgentId?: string,
    reason?: string,
  ): { outcome: 'cancellation-requested' | 'already-finished'; job: JobSnapshot } {
    this.ensureRehydrated();
    const job = this.expect(id, ownerAgentId);
    if (isTerminal(job.status)) {
      return { outcome: 'already-finished', job: this.snapshot(job) };
    }
    job.killedBy = job.ownerAgentId !== undefined && ownerAgentId === job.ownerAgentId ? 'owner' : 'external';
    job.status = 'stopping';
    try {
      // C1：producer.cancel 可返回 Promise（如进程树 kill）——rejection
      // 悬空即 unhandledRejection；收敛为该任务 failed，不上炸宿主
      void Promise.resolve(job.cancel(reason)).catch((err: unknown) => {
        this.settle(job, { status: 'failed', detail: `cancel rejected: ${String(err)}` });
      });
    } catch (err: unknown) {
      this.settle(job, { status: 'failed', detail: `cancel threw: ${String(err)}` });
    }
    return { outcome: 'cancellation-requested', job: this.snapshot(job) };
  }

  // ---- internal ----

  /** 首次服务访问：工厂登记后挂起的一次性 rehydrate 在此执行（先清标志再跑——重入安全） */
  private ensureRehydrated(): void {
    if (!this.rehydratePending) return;
    this.rehydratePending = false;
    this.rehydrate();
  }

  /** 登记入表：持久落盘 → job/started → done 驱动 settle（start 与 rehydrate 共用） */
  private register(record: JobRecord): void {
    this.store.set(record.id, record);
    if (this.persist !== undefined) {
      try {
        this.persist.save(this.snapshot(record));
      } catch (err: unknown) {
        // 登记面尽力而为：落盘失败 = 该任务本世不跨重启，不影响本世执行
        this.ctx.logger.warn('[jobs] 持久登记失败（' + record.id + '）: ' + String(err));
      }
    }
    // 登记即发（host 域纯通知）：前端清单实时入列；终态走 job/settled
    this.ctx.emit('job/started', this.snapshot(record));
    void record.done.then(
      (outcome) => this.settle(record, outcome),
      (error: unknown) =>
        this.settle(record, {
          status: 'failed',
          detail: `producer done rejected: ${String(error)}`,
        }),
    );
  }

  /**
   * 持久记录续接（cr-1977）：载入 → 终态文件删掉（settle 与删盘之间的崩溃窗
   * 残留）→ 非终态以原 id / startedAt / meta / owner / conversationId 重登记
   * （hooks = 续接工厂；无工厂 / 工厂返 null → done 立即 failed，通知照常回投
   * 原会话）→ 计数器种子 = 已见最大 N（防新任务 id 与续接任务撞号）。
   */
  private rehydrate(): void {
    const persist = this.persist;
    if (persist === undefined) return;
    let loaded: JobSnapshot[];
    try {
      loaded = persist.load();
    } catch (err: unknown) {
      this.ctx.logger.warn('[jobs] 持久记录载入失败: ' + String(err));
      return;
    }
    for (const snap of loaded) {
      this.counters.set(snap.kind, Math.max(this.counters.get(snap.kind) ?? 0, idCounter(snap.id)));
      if (isTerminal(snap.status)) {
        this.persistRemove(snap.id);
        continue;
      }
      // 已在册的活任务：盘面是它的（settle 时才删）——二次 rehydrate 删盘会让它下一次壳重启静默蒸发（cr-1977 验收 Medium-1）
      if (this.store.has(snap.id)) continue;
      const factory = this.factories.get(snap.kind);
      const hooks = factory === undefined ? null : this.callFactory(snap, factory);
      const record: JobRecord = {
        id: snap.id,
        kind: snap.kind,
        label: snap.label,
        status: 'running',
        startedAt: snap.startedAt,
        ...(snap.ownerAgentId !== undefined ? { ownerAgentId: snap.ownerAgentId } : {}),
        ...(snap.conversationId !== undefined ? { conversationId: snap.conversationId } : {}),
        ...(snap.meta !== undefined ? { meta: snap.meta } : {}),
        ...(snap.killedBy !== undefined ? { killedBy: snap.killedBy } : {}),
        cancel: hooks?.cancel ?? (() => {}),
        done: hooks?.done ?? Promise.resolve({ status: 'failed' as const, detail: reattachRefused(snap, factory === undefined) }),
        ...(hooks?.readOutput !== undefined ? { readOutput: hooks.readOutput } : {}),
      };
      this.register(record);
    }
  }

  /** 工厂调用收敛：抛错 = 该任务 failed（不影响其余记录续接） */
  private callFactory(snap: JobSnapshot, factory: JobReattachFactory): JobHooks | null {
    try {
      return factory(snap);
    } catch (err: unknown) {
      return {
        cancel: () => {},
        done: Promise.resolve({ status: 'failed' as const, detail: `reattach factory threw: ${String(err)}` }),
      };
    }
  }

  private persistRemove(id: string): void {
    try {
      this.persist?.remove(id);
    } catch (err: unknown) {
      this.ctx.logger.warn('[jobs] 持久记录删除失败（' + id + '）: ' + String(err));
    }
  }

  private expect(id: string, ownerAgentId?: string): JobRecord {
    const job = this.store.get(id);
    if (!job) throw new Error(`未知后台任务 ${id}（job list 查看当前任务）`);
    if (ownerAgentId !== undefined && job.ownerAgentId !== undefined && job.ownerAgentId !== ownerAgentId) {
      throw new Error(`后台任务 ${id} 属于其他 Agent，无权操作`);
    }
    return job;
  }

  /** settle：first-wins（一个终态记录）+ job/settled 事件（一轮）；持久面同点删盘 */
  private settle(job: JobRecord, outcome: JobOutcome): void {
    if (isTerminal(job.status)) return;
    job.status = outcome.status;
    job.detail = outcome.detail;
    if (outcome.output !== undefined) job.meta = { ...job.meta, output: outcome.output };
    job.finishedAt = Date.now();
    this.persistRemove(job.id);
    this.ctx.emit('job/settled', this.snapshot(job));
  }

  private snapshot(job: JobRecord): JobSnapshot {
    return {
      id: job.id,
      kind: job.kind,
      label: job.label,
      status: job.status,
      ...(job.killedBy !== undefined ? { killedBy: job.killedBy } : {}),
      ...(job.ownerAgentId !== undefined ? { ownerAgentId: job.ownerAgentId } : {}),
      ...(job.conversationId !== undefined ? { conversationId: job.conversationId } : {}),
      ...(job.detail !== undefined ? { detail: job.detail } : {}),
      startedAt: job.startedAt,
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      ...(job.meta !== undefined && Object.keys(job.meta).length > 0 ? { meta: job.meta } : {}),
    };
  }
}

/** 无法续接的 failed 说明：无工厂（producer 未登记续接）/ 工厂拒接（meta 不足以重建钩子） */
function reattachRefused(snap: JobSnapshot, noFactory: boolean): string {
  return noFactory
    ? `续接失败：kind ${snap.kind} 无续接工厂（producer 未登记 reattachable——任务随上一世壳终止）`
    : '续接失败：producer 无法续接（持久快照缺 pid / 日志路径，任务随上一世壳终止）';
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 后台任务注册中心（ac-jobs 提供）：start/list/get/kill/read/reattachable + job/settled(E) */
    jobs: JobsService;
  }
}
