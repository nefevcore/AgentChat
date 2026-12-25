// ============================================================
// ac-run-code/src/protocol.ts —— 主线程 ⇄ worker 桥接协议（纯类型）
//
// 结构化克隆可序列化（无函数/无引用逃逸面）。主线程是唯一执行方
// （worker = containment 非 boundary，DSH 口径）：子调用全部发回
// ctx.tools.execute 走全安全面；worker 只做资源约束与控制流。
// ============================================================
import type { HelpIndex } from 'ac-run-code-core';

/**
 * 引导协议版本（立项①防退化护栏的时效性闸）：主线程与 worker 就绪握手
 * 时互认。语义 =「worker 源码生成的快照与主线程协议代码的兼容代次」——
 * 协议消息形状（init/ready/done/invoke/result/abort 字段）有增删改时递增。
 * 旧快照 protocolVersion < 当前 → 拒用并告警（宁可重试坏 dev 也让错误
 * 可见，防陈旧快照跑新协议消息出错）。
 */
export const PROTOCOL_VERSION = 6;

/** 主线程 → worker：启动载荷（worker 就绪后第一条消息） */
export interface WorkerInit {
  type: 'init';
  /** 运行 id（run_code 调用的 toolCallId 缺省合成） */
  runId: string;
  /** 可擦除 TS 程序体 */
  code: string;
  /** 预算：墙钟上限毫秒（durable 冻结期不计；0 = 不限）。2026-09-23 收敛：compute 轴退役，墙钟唯一时间防线 */
  maxWallMs: number;
  /** 预算：输出字节上限——return 值与单条 console 条目共用（0 = 不限） */
  maxOutputBytes: number;
  /**
   * 会话级 lib 注册表注入（2026-09-17 lib 扩展）：key = 库名，value =
   * 源码文本（函数源码或含 return 的程序体——worker 侧前置求值）。
   * 主线程 run 间持有（同 agent+conversation 命名空间），worker 即用即弃。
   */
  libSource?: Record<string, string>;
  /**
   * 常量入参（cr-1670；cr-2019 载体定稿 Record<string,string>）：主线程 parseVarsObject
   * 校验所得（键名经 isVarsKeySafe，值恒为字符串）——worker 侧按名注入闭包参数，
   * 程序体直接按名引用（大内容不进字符串字面量）。
   */
  vars?: Record<string, string>;
  /**
   * 按需披露索引（cr-1801 全文表；cr-1980 升 HelpIndex——协议 v5）：工具名 →
   * { name, summary, doc }（摘要 + 用法全文：描述 + @param + 签名）。与 SDK 索引同一
   * 可见面（resolveEffectiveTools 快照）——worker 内置 tools.help(name | names)
   * 同步查表返回，不过桥、不计子调用。空面省略。
   */
  toolDocs?: HelpIndex;
}

/** 主线程 → worker：子调用结果回填 */
export interface WorkerInvokeResult {
  type: 'result';
  seq: number;
  ok: boolean;
  output?: unknown;
  error?: string;
}

/** 主线程 → worker：中止（用户中断/超预算） */
export interface WorkerAbort {
  type: 'abort';
  reason: string;
}

export type MainToWorker = WorkerInit | WorkerInvokeResult | WorkerAbort;

/** worker → 主线程：就绪 */
export interface WorkerReady {
  type: 'ready';
  /**
   * 引导协议版本（立项①：快照回退的时效性闸——dev worker 源码演进后
   * 版本递增，旧快照与之错配即拒用并告警，防陈旧快照与主线程协议错配）。
   * 兼容：缺省视为 v1（v1 期产物/测试桩不发该字段也不至于全废）。
   */
  protocolVersion?: number;
}

/** worker → 主线程：子调用请求（结构化克隆传值） */
export interface WorkerInvoke {
  type: 'invoke';
  seq: number;
  name: string;
  args: Record<string, unknown>;
}

/** worker → 主线程：程序终值 */
export interface WorkerDone {
  type: 'done';
  ok: boolean;
  /** return 值（序列化 + 截断后） */
  value?: unknown;
  /** value 来源（复合返回协议）：'return' = 程序 return 值（null 视为无值）；'logs' = 无 return 值（undefined/null）时 console 收集合成的文本（字段名沿用——仅 ac-run-code 内部消费，cr-1818） */
  valueVia?: 'return' | 'logs';
  /** 错误（编译/执行/预算/中止） */
  error?: string;
  /**
   * 中止标记（预算耗尽/用户中止；error 已含原因文本）。cr-783：main 侧
   * 按普通失败回填，不再转 ToolResult.interrupt——M11 通道专属宿主级
   * 行为（reload/restart/插件装卸），预算耗尽不在其列。保留本字段供
   * UI/摘要区分「被杀」与「程序异常」。
   */
  interrupted?: boolean;
  /** 失败/中止时程序已收集 console 输出的末 5 条（诊断线索；成功不带） */
  logsTail?: string[];
  /** return 有值时未回流的 console 条目数（已收集 + 超限丢弃；>0 才带——主线程合成一行丢弃提示，cr-2018，协议 v6） */
  consoleDropped?: number;
  /** 执行摘要（子调用计数/耗时/被拒清单） */
  summary: RunSummary;
  /** 本程序内 lib.define 成功注册的库名（失败收束时也带——宿主据此提示注册丢弃） */
  libDefined?: string[];
  /**
   * 本轮程序的 lib 导出（lib 扩展）：程序经 lib.define 注册的全部条目
   * （含此前已注册的存量——注册表整体快照，主线程全量覆写）。结构化
   * 克隆可序列化（源码文本）。
   */
  libExports?: Record<string, string>;
  /**
   * 调用期发现引用悬空的坏条目（立项③：evalLibSource 包裹层在库函数
   * 调用爆 ReferenceError 时记名——主线程据 libRotted 从会话级注册表剔除，
   * 下 run 起不再注入；与「失败 run 不回写」正交：剔除的是存量坏条目，
   * 本程序新 define 的回滚语义不变）。
   */
  libRotted?: string[];
}

export type WorkerToMain = WorkerReady | WorkerInvoke | WorkerDone;

/** 执行摘要（入步记录 output 的骨架——裁决 #1：程序体全文不回上下文） */
export interface RunSummary {
  /** 子调用总数 */
  calls: number;
  /** 成功/失败计数 */
  ok: number;
  failed: number;
  /** 子调用累计执行耗时毫秒（审批等待不计入——ac-tools durationMs 口径） */
  computeMs: number;
  /** 墙钟毫秒（含审批等待） */
  wallMs: number;
  /**
   * 预算冻结区间毫秒（ask_questions/approval 用户应答等待期）：含在
   * wallMs 内但不计入 compute/墙钟预算（预算约束机器时间，人的应答
   * 时间不是机器时间）。无冻结区间时省略。
   */
  frozenMs?: number;
  /** 被安全面拒绝的子调用（name + error） */
  denied: Array<{ name: string; error: string }>;
  /** 串行执行的子调用 seq（写路径/命令类，提交序） */
  serialized: number[];
  /**
   * 子调用轨迹（UI 卡片「工具调用」段数据源；二测复盘：卡片要能展示
   * 调用了哪些工具——紧凑摘要级，不回原始结果）。上限 50 条，超出
   * 计入 traceTruncated。
   */
  trace: SubcallTrace[];
  /** 超上限截掉的子调用数（trace 上限 50） */
  traceTruncated?: number;
}

/** 单条子调用轨迹（紧凑摘要——name + 一句话 + 耗时 + 状态） */
export interface SubcallTrace {
  seq: number;
  name: string;
  ok: boolean;
  /** 执行耗时毫秒 */
  ms: number;
  /** 一句话简述（subcallBrief 生成：关键参数/结果字段，截 80 字符） */
  brief: string;
  /** 失败时的错误（截 200） */
  error?: string;
}
