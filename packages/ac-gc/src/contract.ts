// ============================================================
// ac-gc/src/contract.ts —— GC 域契约（纯类型，零运行时）
//
// 垃圾回收的判定权归各收集器（它们知道自己那类产物的「仍在用」判据），
// 底座只负责：注册面、调度（boot 延迟 + 周期）、逐收集器错误隔离、
// 一轮报告（gc/ran）。缺省纪律：**引用在场的产物永不回收**——回收只针对
// 可证明无人引用（且过了宽限期）的孤儿；判不出 = 保留。
// ============================================================

/** 单收集器扫描上下文 */
export interface GcSweepContext {
  dataRoot: string;
  /** 只报告不删除（诊断 / 预览面） */
  dryRun: boolean;
  now: number;
  signal?: AbortSignal;
}

/** 单收集器结果 */
export interface GcSweepResult {
  /** 删除（dryRun = 将删除）的条目数 */
  removed: number;
  /** 对应字节 */
  bytes: number;
  /** 保留条目数（引用在场 / 宽限期内） */
  kept?: number;
  /** 扫描条目总数 */
  scanned?: number;
  note?: string;
}

/** 收集器：name 唯一（撞名 fail-loud）；sweep 抛错 = 该收集器本轮失败，不拖累其他 */
export interface GcCollector {
  name: string;
  description?: string;
  sweep(ctx: GcSweepContext): Promise<GcSweepResult> | GcSweepResult;
}

export interface GcCollectorReport extends GcSweepResult {
  name: string;
  ok: boolean;
  error?: string;
}

/** 一轮运行报告（gc/ran 载荷；report() 读面） */
export interface GcRunReport {
  at: number;
  dryRun: boolean;
  durationMs: number;
  collectors: GcCollectorReport[];
}

export interface GcRowOptions {
  dataRoot: string;
  /** 周期（缺省 24h；≤0 = 不调度，只留 runAll 手动面） */
  intervalMs?: number;
  /** boot 后首轮延迟（缺省 2 分钟——让位 boot 对账与壳拉起） */
  bootDelayMs?: number;
  /** 孤儿宽限期（缺省 24h：上传 / 入站图落盘到账本行落地之间的在途窗口） */
  graceMs?: number;
  /** 内置媒体收集器（缺省开；关 = 只保留注册面给其他行用） */
  media?: boolean;
  /** 时钟注入（测试） */
  now?: () => number;
}
