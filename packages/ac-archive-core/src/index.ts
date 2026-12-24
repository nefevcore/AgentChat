// ============================================================
// ac-archive-core —— 归档算法纯库（零 cordis 依赖）
//
// src svc/archive 的算法半边原样平移（服务编排半边归 ac-archive 行）：
//   · estimateMessagesTokens —— 会话消息估算（触发依据 = 会话消息估算，
//     而非 usage.total_tokens：系统提示固定开销不应触发归档——src 实测
//     大 AGENT.md 让任何 run 都"超阈值"的教训）
//   · replayTokensOf / estimateReplayTokens —— 回放口径估算：镜像
//     ac-session history() 的注入形状（viewer 自有 steps[] 轨迹展开 +
//     partial/空行/event+context 视点过滤 + 步 reasoning 计入；逐行可见
//     性由 ac-session tests/replay-parity.test.ts 交叉锁定）。归档阈值/
//     水位判断的唯一口径——
//     2026-09-04 事故：replayTrajectory 缺省 true 后 LLM 上下文含轨迹
//     展开（实测 196K），content-only 估算只见 4.3K → 手工/自动归档
//     恒判"无需移出"（分割 0 条），上下文只涨不降
//   · truncateTail           —— 尾部预算截断（不拆 tool-call/response 对）
//   · dedupCutoff            —— 二次归档去重（message_id 精确 > role+content）
//   · splitForArchive        —— 归档分割（去重 + 截断的复合）
//
// 消息形状 = ac-session SessionRecord 的结构子集（"与 ac-session 共享格式"
// ——纯库零依赖，结构化兼容即可；type-import 由消费行自行完成）。
// 估算器复用 ac-text-budget（纯库依赖纯库，声明于 package.json）。
// ============================================================
import { estimateTokens } from 'ac-text-budget';
// cr-1245 B2：回放投影单源（shadow 过滤 + 伪行合成 + 摘要头选择）
export * from './projection.ts';
// cr-1876：模型上下文窗口（归档预算的物理上限面——手配 / 400 自学习 / 假定 256K）
export * from './model-window.ts';
// cr-1989：空闲压缩判定（趁供应商前缀缓存过期前发起整理轮——窗口有界、仅内存内会话）
export * from './idle-compact.ts';

/** 归档相关预算（缺省值对齐 src DEFAULT_SESSION_CFG） */
export interface ArchiveBudgets {
  /** 会话上下文上限（token） */
  maxContextTokens: number;
  /** 超阈值比例（估算 > maxContextTokens × ratio 触发归档） */
  archiveTokenRatio: number;
  /** 归档后尾部保留比例（≤ maxContextTokens × ratio 的近期消息留在会话流） */
  keepRecentRatio: number;
  /**
   * 归档总结长度上限（字——cr-1754）：session_digest 提交超过本值即拒收，
   * 回捞路径（digestFromRun）超限同样丢弃。护栏不是目标值——总结体量仍由
   * 整理指令的取舍规则约束（cr-1701），本值只兜「体量无界增长」的失效面
   *（news~news 12-10：单代 23.6 万字 ≈ 15 万 token，单独超过自会话硬上限；
   * 全库 750 代摘要 p50 0.7 万 / 非 news p90 1.1 万 / 非 news 最大 2.4 万）。
   * 缺省 2.4 万字 ≈ 1.5 万 token（CJK 0.6）= 缺省自会话桶软阈值的 15%，
   * 不误伤任何正常总结、拦住全部失控代。
   */
  maxDigestChars: number;
}

export const DEFAULT_ARCHIVE_BUDGETS: ArchiveBudgets = {
  maxContextTokens: 1_000_000,
  archiveTokenRatio: 0.5,
  keepRecentRatio: 0.03,
  maxDigestChars: 24_000,
};

/**
 * 机制桶 maxContextTokens 行缺省（cr-1556 三档同值 12 万；此前自会话独享
 * 40 万）：自会话桶（agent~agent 对角线，机制驱动的运行日志）/ 群成员流
 *（gid~member，群每条消息 ×N 成员各自 run——上下文无用户对冲、纯机制
 * 成本）/ 接待会话（reception，inbound 判定会话）。独立于
 * DEFAULT_ARCHIVE_BUDGETS（通用缺省 100 万）——缺省即收紧（阈值 = 本值 ×
 * archiveTokenRatio = 6 万触发）。
 */
export const DEFAULT_SELF_CONTEXT_TOKENS = 120_000;
export const DEFAULT_GROUP_CONTEXT_TOKENS = DEFAULT_SELF_CONTEXT_TOKENS;
export const DEFAULT_RECEPTION_CONTEXT_TOKENS = DEFAULT_SELF_CONTEXT_TOKENS;

/** 结构化消息（SessionRecord / LlmMessage 的公共子集） */
export interface ArchiveMessage {
  role: string;
  content?: string | null;
  message_id?: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
  /** 单调序号（M21 步骤 7 / D8：writer 分配；归档二次去重序号锚） */
  seq?: number;
  /** 行归属端点（SessionRecord 中性词表：role='agent' 时记说话人） */
  agent_id?: string;
  /** 步级部分行标记（run 进行中 checkpoint；history() 不回放） */
  partial?: boolean;
  /** run 内轨迹（viewer 自己的回复行经 expandTrajectory 全量注入回放） */
  steps?: ArchiveStep[];
  /** 多模态附件引用（cr-2006：图片注入按张计入回放口径——正文只是标签文本） */
  attachments?: Array<{ kind?: string; detail?: string }>;
}

/** 轨迹步骤（SessionRecord.steps 的结构子集；reasoning 回放计入见 replayTokensOf） */
export interface ArchiveStep {
  content?: string | null;
  /** 步级思考（cr-294 回放：live 与回放同形注入；DeepSeek/GLM wire 家族强制回传） */
  reasoning?: string | null;
  toolCalls?: Array<{
    id?: string;
    name?: string;
    arguments?: string;
    result?: unknown;
    /** run_code 程序内子调用平铺卡（cr-760：不进回放注入/估算——展示面专属） */
    subcall?: boolean;
  }>;
}

/** 图片附件估算（cr-2006）：多模态注入的真实占用与行正文（只是标签文本）无关——
 *  按图片 detail 档给常量（实测 GLM high 档 ≈ 840 token/张，取 1000 宁早勿晚；low 档
 *  供应商侧缩略 ≈ 1/4）。非图片附件不计。 */
export const IMAGE_TOKENS_BY_DETAIL: Readonly<Record<string, number>> = { low: 256, high: 1000, original: 1600 };

export function estimateAttachmentsTokens(atts: Array<{ kind?: string; detail?: string }> | undefined): number {
  let total = 0;
  for (const a of atts ?? []) {
    if (a.kind !== 'image') continue;
    total += IMAGE_TOKENS_BY_DETAIL[a.detail ?? 'high'] ?? IMAGE_TOKENS_BY_DETAIL.high!;
  }
  return total;
}

/** 估算消息数组的 token 数（仅 content——content-only 对比锚；步 reasoning 计入走 replayTokensOf） */
export function estimateMessagesTokens(messages: Array<{ content?: string | null }>): number {
  let total = 0;
  for (const m of messages) total += estimateTokens(m.content ?? '');
  return total;
}

/**
 * 回放口径的单行估算：镜像 ac-session history() 的注入形状——
 *   · partial 行：工具结果补记齐全（stepsComplete——与 history() 同判）
 *     → 视同普通行回放；不齐（悬空 tool_calls）→ 跳过计 0；
 *   · 空 content 的 agent 行：viewer 轨迹可展开（有 steps）→ 保留
 *     （中断/max-steps 收束行，内容全在 steps）；否则跳过计 0；
 *   · event/context 行带投递目标且非 viewer：视点过滤 → 0（context 系
 *     journal-inject 机制行主流载体——cr-424 对齐 history() 双角色过滤）；
 *   · viewer 自己的回复行（role='agent' 且 agent_id===viewer）有 steps：
 *     轨迹全量物化（每步 content + 工具名/参数 + 结果 JSON——与
 *     expandTrajectory 同构；行 content 即末步 content，不重复计）；
 *   · 其余：content。
 * viewer 缺省 = 匿名读者（无轨迹展开——对话级口径，向后兼容）。
 */
export function replayTokensOf(m: ArchiveMessage, viewer?: string): number {
  // 与 history() 的 stepsComplete 同判（含法：合法 null/undefined 工具终值
  // 视为不齐——两侧口径锁死，不在此处单方面"修正"）
  const stepsComplete = (m.steps ?? []).length > 0
    && m.steps!.every((s) => (s.toolCalls ?? []).every((tc) => tc.result !== null && tc.result !== undefined));
  if (m.partial === true && !stepsComplete) return 0;
  const replaySteps = viewer !== undefined
    && m.role === 'agent'
    && m.agent_id === viewer
    && (m.steps ?? []).length > 0;
  if (m.role === 'agent' && !(m.content ?? '').trim() && !replaySteps) return 0;
  if (
    (m.role === 'event' || m.role === 'context') &&
    viewer !== undefined &&
    m.agent_id !== undefined &&
    m.agent_id !== viewer
  ) {
    return 0;
  }
  if (replaySteps) {
    let total = 0;
    for (const s of m.steps!) {
      total += estimateTokens(s.content ?? '');
      // 思考回放（cr-294）：DeepSeek/GLM wire 家族强制回传，实测为步体积
      // 大头（cr-55：单步 reasoning 6~7KB vs content 0.9KB）——计入取回传
      // 家族口径，strip 家族剥掉属高估安全向（归档估算宁早勿晚）
      total += estimateTokens(s.reasoning ?? '');
      for (const tc of s.toolCalls ?? []) {
        // subcall 平铺卡不计（cr-760）：run_code 程序内子调用不进回放注入
        // （trajFromRows 过滤同源）——估算口径 = 注入口径，上下文占用不再
        // 随子调用体积膨胀。
        if (tc.subcall === true) continue;
        total += estimateTokens(`${tc.name ?? ''}${tc.arguments ?? ''}`);
        total += estimateTokens(JSON.stringify(tc.result ?? null));
      }
    }
    return total + estimateAttachmentsTokens(m.attachments);
  }
  return estimateTokens(m.content ?? '') + estimateAttachmentsTokens(m.attachments);
}

// summaryCommittable 启发式校验随 V2 概要提交协议退役（cr-1189 §2.4）——
// 工具参数 = 显式提交意图，无「误把汇报当摘要」的提取歧义。

/**
 * 回放口径的会话估算（归档阈值/水位判断的唯一口径；viewer = 回读的 Agent）。
 * opts.summary：会话概要（history() 注入头部 system 行；给定时计入——
 * 此前 ac-archive 阈值检测漏计、web-api 仪表手拼，同款估算器三消费方
 * 两种口径已走散，cr-424 并源为会话占用单口径）。
 */
export function estimateReplayTokens(
  messages: ArchiveMessage[],
  viewer?: string,
  opts: { summary?: string } = {},
): number {
  let total = opts.summary !== undefined ? estimateTokens(opts.summary) : 0;
  for (const m of messages) total += replayTokensOf(m, viewer);
  return total;
}

/** 归档阈值（估算超过即触发） */
export function thresholdOf(budgets: ArchiveBudgets): number {
  return Math.ceil(budgets.maxContextTokens * budgets.archiveTokenRatio);
}

/** 归档后尾部安全水位 */
export function keepBudgetOf(budgets: ArchiveBudgets): number {
  return Math.ceil(budgets.maxContextTokens * budgets.keepRecentRatio);
}

/**
 * 会话级归档上限的会话设置键（cr-1549）：住 conv-settings 域
 * （meta/conv-settings/<会话键>.json，按会话键寻址、与判定者 Agent 无关）
 * ——接待会话换判定者 Agent 时覆盖不随 agents/<id>/archive.json 失效。
 * 该域落盘即真相（字符串值），垃圾值由 archiveMaxTokensOfConvSettings 回落。
 */
export const ARCHIVE_MAX_CONTEXT_TOKENS_KEY = 'archiveMaxContextTokens';

/** 会话设置 → 会话级归档上限（非有限正数 / 缺席 = 未设）。 */
export function archiveMaxTokensOfConvSettings(convSettings: Record<string, unknown> | undefined): number | undefined {
  const raw = convSettings?.[ARCHIVE_MAX_CONTEXT_TOKENS_KEY];
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const n = typeof raw === 'number' ? raw : Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 会话的机制档判别（cr-1556）：键面不可辨公理——gid~member 与 a~b 同形，
 * 机制语义问登记层（群名册 / inbound 接待登记面），不问键面。返回档词：
 * self（自会话对角线，键面即可判）/ group / reception / undefined（常规）。
 * 三档互斥按特异性：reception（显式登记的会话键）> group（成员流）> self。
 */
export type ArchiveBucket = 'self' | 'group' | 'reception';

export function archiveBucketOf(
  conversationKey: string,
  agentId: string,
  registry: { isGroupMemberStream?: (key: string) => boolean; isReception?: (key: string) => boolean } = {},
): ArchiveBucket | undefined {
  if (registry.isReception?.(conversationKey) === true) return 'reception';
  if (registry.isGroupMemberStream?.(conversationKey) === true) return 'group';
  if (conversationKey === agentId + '~' + agentId) return 'self';
  return undefined;
}

/** 机制档 → archive.json 键名（三档同形：max<Kind>ContextTokens） */
export const BUCKET_SETTING_KEYS: Readonly<Record<ArchiveBucket, string>> = {
  self: 'maxSelfContextTokens',
  group: 'maxGroupContextTokens',
  reception: 'maxReceptionContextTokens',
};

/** 机制档 → 行缺省（三档同值 DEFAULT_SELF_CONTEXT_TOKENS=120K） */
export const BUCKET_DEFAULTS: Readonly<Record<ArchiveBucket, number>> = {
  self: DEFAULT_SELF_CONTEXT_TOKENS,
  group: DEFAULT_GROUP_CONTEXT_TOKENS,
  reception: DEFAULT_RECEPTION_CONTEXT_TOKENS,
};

/**
 * 预算解析单源（cr-1548 / cr-1549 / cr-1556）——按特异性自外向内：
 *   ① 行缺省（DEFAULT_ARCHIVE_BUDGETS；机制桶另见 ④）；
 *   ② 全局层 globalSettings['archive']（config.json settings 域——全局压缩设置）；
 *   ③ per-Agent 单元文件 archive.json（= settings['archive'] 差异层原值）；
 *   ④ 机制桶键：self（<agent>~<agent>）/ group（gid~member，群名册判定）/
 *      reception（接待会话，inbound 登记面判定）——档键 max<Kind>ContextTokens
 *      取「Agent 层 → 全局层」首个有效值，都缺席回落档缺省；档键缺席时
 *      不回落 maxContextTokens（机制桶语义：不配置即收紧）；
 *   ⑤ 会话级上限 conversationMaxContextTokens（conv-settings 域，调用方经
 *      archiveMaxTokensOfConvSettings 解析后传入）压过一切；
 *   ⑥ 模型窗口钳位（cr-1876）：modelWindow 在场时最终上限 = min(上述结果, 模型窗口)
 *      ——配置压不过物理事实（手配 contextWindow / 400 自学习 / 未知假定 256K，合成见
 *      effectiveModelWindow）；缺席 = 调用方无模型知识，不钳。
 *   ratio / keep / maxDigestChars 无会话级与档口径，沿「Agent 层 → 全局层 → 行缺省」。
 * shell 归档行（触发判定 budgetsFor）与宿主 session/tokens 仪表分母同调此
 * 函数——两侧各写一份解析链曾是口径走散的源头（宿主侧曾不识自会话桶）。
 */
export function resolveArchiveBudgets(
  settings: Record<string, unknown> | undefined,
  conversationKey: string,
  agentId: string,
  defaults: ArchiveBudgets = DEFAULT_ARCHIVE_BUDGETS,
  conversationMaxContextTokens?: number,
  globalSettings: Record<string, unknown> | undefined = undefined,
  registry: { isGroupMemberStream?: (key: string) => boolean; isReception?: (key: string) => boolean } = {},
  modelWindow?: number,
): ArchiveBudgets {
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const global = globalSettings;
  // 合成层：全局层打底、Agent 层覆盖（settingsOf/deepMerge 同语义——对象递归）
  const merged = global === undefined ? settings : settings === undefined ? global : { ...global, ...settings };
  let maxContextTokens = num(merged?.maxContextTokens, defaults.maxContextTokens);
  const bucket = archiveBucketOf(conversationKey, agentId, registry);
  if (bucket !== undefined) {
    const key = BUCKET_SETTING_KEYS[bucket];
    maxContextTokens = num(settings?.[key], num(global?.[key], BUCKET_DEFAULTS[bucket]));
  }
  if (conversationMaxContextTokens !== undefined) maxContextTokens = conversationMaxContextTokens;
  if (modelWindow !== undefined) maxContextTokens = Math.min(maxContextTokens, modelWindow);
  return {
    maxContextTokens,
    archiveTokenRatio: num(merged?.archiveTokenRatio, defaults.archiveTokenRatio),
    keepRecentRatio: num(merged?.keepRecentRatio, defaults.keepRecentRatio),
    maxDigestChars: num(merged?.maxDigestChars, defaults.maxDigestChars),
  };
}

/**
 * 从尾部保留消息至指定 token 预算（src truncateMessagesByTokenBudget 语义
 * 原样：单条超预算 ×1.5 且已有累积时停——允许末条略超预算换完整语义单元）。
 * tokensOf 可选：单行计量函数（回放口径 = replayTokensOf；缺省 content-only）。
 */
export function truncateByTokenBudget<T extends ArchiveMessage>(
  messages: T[],
  tokenBudget: number,
  tokensOf: (m: T) => number = (m) => estimateTokens(m.content ?? ''),
): T[] {
  let accumulated = 0;
  let splitIdx = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msgTokens = tokensOf(messages[i]);
    if (accumulated + msgTokens > tokenBudget * 1.5 && accumulated > 0) break;
    accumulated += msgTokens;
    splitIdx = i;
  }
  return messages.slice(Math.max(0, splitIdx));
}

/**
 * 调整分割点：落在 tool 消息上时回退到其配对 assistant(tool_calls) 之前
 * ——不拆 tool-call/response 对（src safeSplitIdx 语义）。
 * 【M15 对账标注】preview 会话记录当前为对话级（user/assistant 正文；
 * 工具对不落盘——ac-session 头注释），本函数现无工具对输入，属
 * 前向防御；会话记录粒度升级（工具对入账）后即刻生效，零改动。
 */
export function safeSplitIdx(messages: ArchiveMessage[], splitIdx: number): number {
  while (splitIdx > 0 && splitIdx < messages.length) {
    if (messages[splitIdx].role !== 'tool') break;
    let found = false;
    for (let j = splitIdx - 1; j >= 0; j--) {
      const prev = messages[j];
      if (prev.role === 'tool') continue; // 同批工具结果，继续回找
      if (prev.role === 'assistant' && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0) {
        splitIdx = j;
        found = true;
      }
      break; // 入站边界（首个非 tool 消息）
    }
    if (!found) break;
  }
  return splitIdx;
}

/** 从尾部保留消息至预算（不拆 tool-call/response 对） */
export function truncateTail<T extends ArchiveMessage>(
  messages: T[],
  tokenBudget: number,
  tokensOf?: (m: T) => number,
): T[] {
  const truncated = truncateByTokenBudget(messages, tokenBudget, tokensOf);
  const splitIdx = safeSplitIdx(messages, messages.length - truncated.length);
  return messages.slice(Math.max(0, splitIdx));
}

/**
 * 二次归档去重：在上次归档已覆盖的尾部消息处定位重叠分界。
 * 匹配优先级（M21 步骤 7 / D8）：seq 序号锚（O(1) 语义、免内容比对）
 * > message_id 精确匹配（content 为空的工具消息大量同形，role+content
 * 会错位——src 教训）> role+content 退化匹配。
 * @returns cutoff（0 = 无重叠；messages[..cutoff) 已被上次归档覆盖）
 */
export function dedupCutoff<T extends ArchiveMessage>(
  messages: T[],
  lastArchived: ArchiveMessage | null,
): number {
  if (!lastArchived) return 0;
  if (typeof lastArchived.seq === 'number') {
    const bySeq = messages.findIndex((m) => m.seq === lastArchived.seq);
    if (bySeq >= 0) return bySeq + 1;
  }
  if (lastArchived.message_id) {
    const byId = messages.findIndex((m) => m.message_id && m.message_id === lastArchived.message_id);
    if (byId >= 0) return byId + 1;
  }
  const targetContent = lastArchived.content ?? '';
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === lastArchived.role && messages[i].content === targetContent) return i + 1;
  }
  return 0;
}

/** 归档分割结果 */
export interface ArchiveSplit<T> {
  /** 写入本次归档段的区间（去重后、截断前） */
  archive: T[];
  /** 重建会话流的尾部保留 */
  keep: T[];
  /** 去重分界（messages[..cutoff) 已被上次归档覆盖） */
  cutoff: number;
  /** 截断分界（messages[truncStart..) 为尾部保留） */
  truncStart: number;
}

/**
 * 归档分割（去重 + 截断复合）：
 *   archive = messages[cutoff, truncStart)（被截掉且未被上次归档覆盖）
 *   keep    = messages[truncStart..]（尾部安全水位内，不拆工具对）
 * opts.viewer：回读 Agent——给定时尾部预算按回放口径计量（含该 Agent 自有
 * steps 轨迹展开），与 history() 实际注入一致；缺省 content-only（兼容）。
 */
export function splitForArchive<T extends ArchiveMessage>(
  messages: T[],
  budgets: ArchiveBudgets,
  lastArchived: ArchiveMessage | null,
  opts: { viewer?: string } = {},
): ArchiveSplit<T> {
  const cutoff = dedupCutoff(messages, lastArchived);
  const keep = truncateTail(
    messages,
    keepBudgetOf(budgets),
    opts.viewer !== undefined ? (m: T) => replayTokensOf(m, opts.viewer) : undefined,
  );
  const truncStart = messages.length - keep.length;
  return {
    archive: messages.slice(cutoff, Math.max(cutoff, truncStart)),
    keep,
    cutoff,
    truncStart,
  };
}
