// ============================================================
// runStatus.ts —— 会话状态推导纯函数层
//
// 发起会话到前端首输出的静默空窗可视化判据（全部来自 feed 分区态，
// 零后端改动）。状态按【分区当前活动】推导而非按帧序推进——任一帧
// 丢失只影响相邻档位细分，不会卡死（run-started 帧在冷启动场景可能
// 落在 tap 桥接建立前丢失，delta 到达仍能点亮 thinking/replying）：
//   waking    streaming 但无任何 run 迹象——投递/冷启动窗口
//   connecting waking 窗细分：wire 断开、消息未出门（连接 host 等待——
//             本地判定，见 deriveRunStatus 的 env.wireConnected）
//   spawning  waking 窗细分：宿主确认壳拉起在飞（启动 shell 等待——
//             spawn → boot.ready 窗口，宿主 stats 轮询回填的 inflight 集）
//   calling   占位已建（或 runStartAt 已设）但全空——模型 API 往返窗口
//   thinking  流式占位有思考内容——reasoning delta 到达
//   tooling   有运行中工具（未闭合 tool 行 / running toolCalls；IM 档走
//             相位旁带 phase='tooling'——工具在途集，见 feed-core 相位戳）
//   replying  流式占位有正文——content delta 到达（IM 档相位旁带）
//   error     busyFeedback error 通道（投递失败/看门狗超时并入——反馈面
//             收敛到一处）
//   hidden    无分区 / run 不在途（组合判据，见 runInFlight）
// 计时：全档共用 sinceMs——「整体耗时」从用户发送那一刻起算，跨档连续不归零；
// 锚见 clockAnchorOf：runStartAt 在场取 max(末条 viewer 消息 ts, runStartAt)
//（机制 run 钉启动时刻）；缺席时末条 viewer 行只有在其后无已落账行时才是起点，
// 否则无锚不出时钟——切档/刷新进来的旧 viewer 行不是当前 run 的起点（cr-2216）。
// 消费方：RunStatusDockHost（feed 分区态 → 本层推导 → 纯展示卡）。
// ============================================================

/** 会话状态（hidden = 卡不渲染） */
export type RunStatus =
  | { kind: 'waking'; sinceMs: number }
  | { kind: 'connecting'; sinceMs: number }
  | { kind: 'spawning'; sinceMs: number }
  | { kind: 'calling'; sinceMs: number }
  | { kind: 'thinking'; sinceMs: number }
  | { kind: 'tooling'; sinceMs: number }
  | { kind: 'replying'; sinceMs: number }
  | { kind: 'error'; text: string }
  | { kind: 'hidden' };

/** 分区态最小面（DialogFeed 结构子集——测试可直接造桩） */
export interface RunStatusDialog {
  streaming: boolean;
  runStartAt?: number;
  /**
   * 相位戳：路由层帧到达即记的旁带（viewMode 无关）——IM 档
   * 直播帧不建行，载体判据无源，本字段在无载体时接管
   * thinking/tooling/replying 相位；trace 档载体优先（更精确）。缺省
   * undefined = 无更细相位（calling 缺省）。
   */
  phase?: 'thinking' | 'tooling' | 'replying';
  /** 最近分区活动时刻（bump 刷新——权威判死的静默豁免窗基准） */
  lastStreamAt?: number;
  rawMessages: Array<{
    role: string;
    agent_id?: string;
    timestamp?: number;
    content?: string;
    thinking?: string;
    reasoning_content?: string;
    isStreaming?: boolean;
    toolCalls?: unknown[];
    files?: unknown[];
    /** 服务端锚（历史重拉行在场；直播行/本地行刻意缺席——计时锚判据见 clockAnchorOf） */
    persistedMsgId?: string;
  }>;
}

/** 末条 viewer 消息（sendMessage append 时刻——整体耗时锚）与其行位；缺席 null */
function lastViewerRow(d: RunStatusDialog): { ts: number; idx: number } | null {
  for (let i = d.rawMessages.length - 1; i >= 0; i--) {
    const m = d.rawMessages[i]!;
    if (m.agent_id === 'user' && typeof m.timestamp === 'number') return { ts: m.timestamp, idx: i };
  }
  return null;
}

/** 计时起点：末条 viewer 消息 ts（整体耗时锚；无 viewer 行 = 0） */
export function lastViewerTs(d: RunStatusDialog): number {
  return lastViewerRow(d)?.ts ?? 0;
}

/**
 * 计时锚。runStartAt 在场：max(末条 viewer ts, runStartAt)——机制触发 run（无新
 * viewer 消息）钉 run 启动时刻；排队/插话的 viewer 后到消息取其发送时刻。
 * runStartAt 缺席（run-started 帧不重放：切档/刷新后靠权威 stats 或直播帧点亮）：
 * 末条 viewer 行只有在「其后没有任何已落账行」时才是当前 run 的起点——本端刚发送
 * 的行后面只会跟直播占位/工具行（无服务端锚）；切档进来的旧 viewer 行后面是整段
 * 落账行，不是起点，此时无锚不出时钟（不猜时长、不用阈值）。此前一律回落旧 viewer
 * ts，判定会话（末条 viewer 行 10 天前）显示 260h 陈旧读数（cr-2216）。
 */
function clockAnchorOf(d: RunStatusDialog): number {
  const v = lastViewerRow(d);
  if (d.runStartAt !== undefined) return Math.max(v?.ts ?? 0, d.runStartAt);
  if (v === null) return 0;
  for (let i = v.idx + 1; i < d.rawMessages.length; i++) {
    if (d.rawMessages[i]!.persistedMsgId) return 0;
  }
  return v.ts;
}

// ── 相位判据（全部就地推导，不依赖帧序）──

/** 运行中 toolCall 判定（宽松形状收窄——直播 toolCalls 是宽松对象；
 * 死 partial 行无 running/preparing 标记不误判） */
function isRunningTc(tc: unknown): boolean {
  return typeof tc === 'object' && tc !== null
    && ((tc as { running?: unknown }).running === true || (tc as { preparing?: unknown }).preparing === true);
}

/** 工具执行窗口（无活跃步载体时——after-step 关载体到下一步 step-started
 * 建新载体之间）：直播 tool 占位（isStreaming——含最短转圈延迟关停窗）
 * 或 agent.toolCalls 有 running/preparing */
function hasRunningTool(d: RunStatusDialog): boolean {
  return d.rawMessages.some((m) =>
    (m.role === 'tool' && m.isStreaming === true)
    || (m.role === 'agent' && (m.toolCalls ?? []).some(isRunningTc)));
}

/** 最后一个流式 agent 占位（当前步载体；null = 无在途占位） */
function lastStreamingAgent(d: RunStatusDialog): RunStatusDialog['rawMessages'][number] | null {
  for (let i = d.rawMessages.length - 1; i >= 0; i--) {
    const m = d.rawMessages[i]!;
    if (m.role === 'agent' && m.isStreaming === true) return m;
  }
  return null;
}

/** run 进行中组合判据：streaming 标志（发送即置/边界帧维护）+ 流式
 * 占位在场 + 相位戳在场。单押 streaming 会在边界帧丢失窗口（后端重启/
 * 刷新撞上广播帧）漏判——中途 delta 帧只写占位不置 streaming，占位在场
 * 即 run 在途。相位戳只可能在 run 在途时存在（一切 run 边界整清），是比
 * streaming 更细的确凿在途证据；IM 档无载体，缺了这条切档/重连窗口里
 * phase 写上了却不显示。
 * 【刻意不含「content 空的 tool 行」】工具执行窗口由 d.streaming 兜住
 * （onStepEnd 带工具调用不熄灭）；而 run 进行中刷新带回的 partial 检查
 * 点行同为 content 空——后端已重启时是死行（收束行永不到），计入则
 * 状态卡恒 tooling 不收束。 */
function runInFlight(d: RunStatusDialog): boolean {
  return d.streaming || d.phase !== undefined || d.rawMessages.some((m) => m.isStreaming === true);
}

/** 权威在途判定（唯一定活口径）：stats 应答里 running 命中（会话
 * 级——run 已诞生）∪ spawning 命中（agent 级——spawn→boot.ready 拉壳窗，
 * run 尚未诞生）。「宿主仍在为这个会话工作」的完整事实是两者并集：
 * 只认 running 会把 spawning 窗判成权威 miss——切走再切回即被 20s 静默
 * 判死误杀。消费点：dock 对账（pollAuthoritative）、悬挂探针
 * （onStaleProbeFire）、发送看门狗先问后杀；stats 缺 spawning 字段
 * （旧后端）按空集。 */
export function agentInFlight(
  stats: { running?: Array<{ agentId?: unknown; conversationId?: unknown }>; spawning?: unknown },
  agentId: string,
  conversationId: string,
): boolean {
  return runStarted(stats, agentId, conversationId)
    || (Array.isArray(stats.spawning) && (stats.spawning as unknown[]).includes(agentId));
}

/** 会话级 run 已诞生（stats.running 命中）：与 agentInFlight 的 running 支同源。
 * 与「壳在拉（spawning，run 尚未诞生）」严格区分：后者仍是冷启动窗
 * （spawning/waking），不能按 calling 陈述。 */
export function runStarted(
  stats: { running?: Array<{ agentId?: unknown; conversationId?: unknown }> },
  agentId: string,
  conversationId: string,
): boolean {
  return (stats.running ?? []).some((r) => r.agentId === agentId && r.conversationId === conversationId);
}

/** waking 窗外部判据：两等待相位的真源在推导层之外——
 * connecting 是本地 wire 态（消息还压在 rpc-wire 的 queue 里没出门），
 * spawning 是宿主编排面 inflight 集（spawn → boot.ready 在飞）。两者
 * 都是「缺省按无」的可选信号：缺省 waking 不细分。 */
export interface WakeEnv {
  /** wire 连接态（缺省 true = 已连）；waking 窗内 false → connecting */
  wireConnected?: boolean;
  /** stats.running 命中（run 已诞生）：runStartAt 缺席窗口（刷新/切档）
   * 据此判 calling——与 spawning（壳在拉，run 未诞生）严格区分 */
  authoritativeRun?: boolean;
  /** 会话目标 agent（Host 席位数据）；宿主正在拉它的壳 → spawning */
  targetAgent?: string;
  /** 宿主正在拉壳的 agent 集（缺省空）；含目标 agent → spawning */
  spawningAgents?: ReadonlySet<string>;
}

/**
 * 状态推导（分区态 + busy 反馈 → 九态）。判据序：
 *   权威判死→ error → 在途组合判据 → 载体相位 → waking 细分。
 * 权威 miss + 20s 静默 = 死行收束（本地帧残留但 shell 说 settled——
 * 后端重启/刷新窗口的权威对账，替代启发式死行判别）；新帧到达
 * （bump 清标记）即恢复本地帧自治。
 * 多步 run 自然流转：唤醒 → API → 思考 → 工具 → API → 思考 → 回复 → … → hidden。
 * waking 细分优先级：connecting > spawning——wire 断开时宿主
 * 信号不可达（stats 轮询也在等重连），先陈述本地确凿事实。
 */
export function deriveRunStatus(
  d: RunStatusDialog | null | undefined,
  busyFeedback: string,
  busyTone: 'info' | 'error',
  authoritativeActive: boolean | undefined = undefined,
  nowMs: number = Date.now(),
  env: WakeEnv = {},
): RunStatus {
  if (busyFeedback !== '' && busyTone === 'error') {
    return { kind: 'error', text: busyFeedback };
  }
  // 权威判死：shell stats 确认不在跑 + 本地 20s 无新帧（豁免窗内后端可能
  // 只是还没广播下一帧——对齐悬挂探针 STREAM_STALE_PROBE_MS 口径）
  if (authoritativeActive === false && d && (nowMs - (d.lastStreamAt ?? 0)) > 20_000) {
    return { kind: 'hidden' };
  }
  if (!d || !runInFlight(d)) return { kind: 'hidden' };
  const sinceMs = clockAnchorOf(d);
  const carrier = lastStreamingAgent(d);
  if (carrier) {
    if (carrier.content) return { kind: 'replying', sinceMs };
    if (carrier.thinking || carrier.reasoning_content) return { kind: 'thinking', sinceMs };
    if ((carrier.toolCalls ?? []).some(isRunningTc)) return { kind: 'tooling', sinceMs }; // 载体自带工具分片（参数流式/preparing）
    return { kind: 'calling', sinceMs }; // 占位已建但全空——API 往返
  }
  if (hasRunningTool(d)) return { kind: 'tooling', sinceMs }; // 步间工具执行窗口
  // 相位旁带：载体判据无源（IM 档不建行）时由帧路由层记的相位戳
  // 接管——calling 兜底降级为「无载体且无相位戳」（真正的静默窗口）。
  if (d.phase !== undefined) return { kind: d.phase, sinceMs };
  if (d.runStartAt !== undefined) return { kind: 'calling', sinceMs }; // run 已启动、step 未到
  // 权威确认 run 已诞生：刷新/切档后 run-started 帧不会重放，runStartAt
  // 缺席——但此时 run 已可能跑了很久，落 waking（「正在唤醒中」）是错话。
  // **只认 running 命中**（runStarted），不认 spawning——拉壳窗 run 尚未
  // 诞生，仍归下面的 spawning/waking 细分。不猜时长、不用阈值。
  if (env.authoritativeRun === true) return { kind: 'calling', sinceMs };
  // waking 细分：无任何 run 迹象的静默窗——先看 wire 断开（消息
  // 未出门），再看宿主拉壳在飞；都不是则维持通用 waking。
  if (env.wireConnected === false) return { kind: 'connecting', sinceMs };
  if (env.targetAgent !== undefined && env.spawningAgents?.has(env.targetAgent) === true) {
    return { kind: 'spawning', sinceMs };
  }
  return { kind: 'waking', sinceMs }; // 投递在途/壳已就绪待响应——通用冷启动窗
}