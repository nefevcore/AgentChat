// ============================================================
// ac-jobs/src/contract.ts —— 后台任务域契约（纯类型，零运行时）
//
// src core/jobs 平移（地图 §3.1）：统一任务词汇——bash 后台 / subagent /
// timer 等异步能力都以 JobHooks 形态登记，list/get/kill/read 统一消费。
// 语义原样继承：owner 分桶、每 owner 活跃上限、settle first-wins、
// 登记比 producer 调用活得久（done promise 驱动）。
// ============================================================

/** 任务终态（running/stopping 由注册表内部管理，producer 只报终态） */
export type JobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed';

/** producer 上报的终局（非零退出 = completed + detail，报告不报错） */
export interface JobOutcome {
  status: Exclude<JobStatus, 'running' | 'stopping'>;
  /** 人类可读的终态说明（如 `exit code: 0` / `signal: SIGKILL`） */
  detail?: string;
  /** 终态输出（settle 回写 meta.output——webui jobs/list 500 字预览；job read 兜底链 = readOutput → detail，不含此值） */
  output?: string;
}

/** producer 提供的任务钩子（bash / subagent / timer 等异步能力适配点） */
export interface JobHooks {
  /** 请求取消（kill 路径）：杀掉进程树 / abort 控制器等；可异步 */
  cancel: (reason?: string) => void | Promise<void>;
  /** 终态 promise：任务 settle 时 resolve 为 JobOutcome（first-wins） */
  done: Promise<JobOutcome>;
  /** 读取任务输出（可选；logs 路径；返回增量/结果文本） */
  readOutput?: () => string;
}

/** start 入参：producer 声明任务身份与执行钩子 */
export interface JobStartSpec {
  /** kind 前缀（id = `<kind>-N`，如 bash-1 / subagent-2） */
  kind: string;
  /** 展示标签（如原始命令 / 子任务摘要） */
  label: string;
  /** 归属 Agent id（owner 分桶与访问隔离；缺省 = 无主，任何 caller 可读） */
  ownerAgentId?: string;
  /**
   * 发起会话键（M11 执行身份 conversationId）：完成通知（行内 wakeup，
   * ./wakeup.ts）的回投目标——任务在哪个会话里启动，结果就回到哪个
   * 会话。缺省回 owner 自会话桶（宿主任务 / 旧 producer）。
   */
  conversationId?: string;
  /** producer 私有元数据（bash: pid/logFile/cwd；subagent: subagentId…） */
  meta?: Record<string, unknown>;
  /** 执行钩子工厂（start 时同步调用；producer 在此 spawn/启动并装配 hooks） */
  run: () => JobHooks;
}

/**
 * 持久登记面（cr-1977）：JobsRowOptions.persist 注入，ac-jobs 本体零 fs 语义——
 * 壳侧文件形态（agents/<agentId>/jobs/<jobId>.json）由同包 fileJobPersist 实现、
 * 装配点注入路径（同 logDir 注入先例 cr-718）。同步 IO：start / settle 路径
 * 内联调用（登记非热路径；settle 删盘必须先于进程可能退出的任何异步点）。
 */
export interface JobPersist {
  /** 载入全部持久记录（目录缺失 / 空 = []；损坏或形状不符的条目跳过） */
  load(): JobSnapshot[];
  /** 落一条运行态快照（start / rehydrate 登记；同 id 覆盖） */
  save(job: JobSnapshot): void;
  /** 删除（settle；缺失静默） */
  remove(id: string): void;
}

/**
 * 续接工厂（cr-1977）：持久快照 → 任务钩子。producer 按 kind 登记到
 * jobs.reattachable；壳重启后 rehydrate 以原 id 重登记。null = 无法续接
 * （meta 缺 pid / 日志路径等）——该任务 settle failed，通知照常回投。
 */
export type JobReattachFactory = (job: JobSnapshot) => JobHooks | null;

/** 注册表快照（只读投影；供 list/get/kill/read 与 job/settled 消费） */
export interface JobSnapshot {
  id: string;
  kind: string;
  label: string;
  status: JobStatus;
  /**
   * 终止发起方（cr-218）：'owner' = owner 本人经 job 工具 kill；
   * 'external' = 宿主全权视角（webui jobs/kill 等）。仅 kill 请求路径
   * 记录，settle 时保留（producer 可能把 kill 映射为 completed——如
   * Windows taskkill 的 exit code 1，终态字面不含归属），自然终态缺省
   * ——唤醒行据此裁剪 owner 自杀通知（接收者即制造者，kill 回执已在
   * tool result）。
   */
  killedBy?: 'owner' | 'external';
  /** 归属 Agent id（owner 分桶键；无主任务缺省） */
  ownerAgentId?: string;
  /** 发起会话键（完成通知回投目标；缺省 = 未记录，唤醒行回退 owner 自会话桶） */
  conversationId?: string;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
  meta?: Record<string, unknown>;
}
