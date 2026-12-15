// ============================================================
// usage-report.ts —— usage 计量帧 payload schema（cr-538；cr-1175 批 2 起
// 经服务帧通道 usage.report——report 档 fire-and-forget，丢失由宿主 boot
// 对账回填兜底〔journal 事实源〕）
//
// payload 双态：usage-run（run 收束聚合）/ usage-step（步级缓存实时段）。
// 信封构造器与判定器已随 cr-1175 批 3b 退役（服务帧不走信封）。
// ============================================================

/** run 级用量聚合（主线 LoopRunUsage 形状——双轨制；两侧 type-only 认识，
 * owning 归 ac-agent-loop 契约，此处本地声明保持纯库零依赖） */
export interface UsageRunMeter {
  prompt: number;
  completion: number;
  total?: number;
  promptAccumulated: number;
  totalAccumulated?: number;
  cacheHit?: number;
  cacheMiss?: number;
  steps: number;
  elapsedMs?: number;
}

/** usage 自报信 payload（形状对齐主线 UsageAuditLine——宿主聚合并恒等；
 *  自 cr-1175 走服务帧，kind=receipt 信封形态已退役） */
export interface UsageReportPayload {
  subject: 'usage-run';
  /** 计量主体（本壳 agent id） */
  agent: string;
  /** 模型（run request.model） */
  model: string;
  /** run 收束词（settle finish） */
  finish: string;
  /** run 级用量聚合（LoopRunUsage 双轨原样） */
  usage: UsageRunMeter;
  /** 会话键 */
  conversationId: string;
  /** run id */
  runId: string;
  /** run 成因（cr-1398：壳 settleRun 的 origin——'archive' = 归档整理轮；宿主
   *  按它分流记账〔cr-1751〕：累加轨入账、覆盖轨 / KV timeline 不记——巨型整理
   *  上下文不得顶掉桶 lastContextPrompt / 污染 KV timeline〔压缩后 livePrompt 读到
   *  旧代值〕；旧壳不发 = 缺席 = 普通 run） */
  origin?: string;
  /** 步级缓存序列（有缓存数据步；主线 stepCache 同形。prompt = 本步请求
   *  真实上下文 token（cr-761 上下文占用实时驱动） */
  stepCache?: Array<{ ts: number; hit: number; miss: number; prompt?: number }>;
}

/** 步级缓存信 payload（cr-760 运行中实时性）：after-step 即发——宿主
 *  pendingTimelineMap 入账（conversationTimeline 拼接尾段），run 收束信
 *  （usage-run）到达后由正式记账接管去重（ts 严格大于判重既有语义）。 */
export interface UsageStepPayload {
  subject: 'usage-step';
  /** 计量主体（本壳 agent id） */
  agent: string;
  /** 会话键 */
  conversationId: string;
  /** run id */
  runId: string;
  /** 步序（run 内 0 起——requestId 幂等键组分） */
  step: number;
  ts: number;
  hit: number;
  miss: number;
  /** 本步请求真实上下文 token（LlmUsage.prompt——上下文占用实时信号，cr-761） */
  prompt?: number;
}

/** payload 结构校验（纯函数 fail-closed——宿主服务台 handler 用） */
export function validateUsagePayload(payload: unknown): string[] {
  const issues: string[] = [];
  const p = payload as Partial<UsageReportPayload> & Partial<UsageStepPayload> | null;
  if (p === null || typeof p !== 'object') return ['payload 非对象'];
  const subject: unknown = p.subject;
  if (subject !== 'usage-run' && subject !== 'usage-step') issues.push('subject 非 usage-run/usage-step');
  if (typeof p.agent !== 'string' || p.agent.length === 0) issues.push('agent 缺席');
  if (typeof p.conversationId !== 'string' || p.conversationId.length === 0) issues.push('conversationId 缺席');
  if (typeof p.runId !== 'string' || p.runId.length === 0) issues.push('runId 缺席');
  if (subject === 'usage-step') {
    if (typeof p.step !== 'number') issues.push('step 缺席');
    if (typeof p.ts !== 'number') issues.push('ts 缺席');
    if (typeof p.hit !== 'number') issues.push('hit 缺席');
    if (typeof p.miss !== 'number') issues.push('miss 缺席');
    return issues;
  }
  if (typeof p.model !== 'string') issues.push('model 缺席');
  if (typeof p.finish !== 'string') issues.push('finish 缺席');
  const u = p.usage as Partial<UsageRunMeter> | undefined;
  if (u === undefined
    || typeof u.prompt !== 'number' || typeof u.completion !== 'number'
    || typeof u.promptAccumulated !== 'number' || typeof u.steps !== 'number') {
    issues.push('usage 聚合字段缺失');
  }
  return issues;
}