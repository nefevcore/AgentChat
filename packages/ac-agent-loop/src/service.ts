// ============================================================
// ac-agent-loop/src/service.ts —— ReAct 循环服务（cordis Service）
//
// 本包同时是循环域契约的 owning package：域类型见 ./contract.ts，
// loop/* 事件目录见 ./events.ts（谁 emit 谁声明）；跨域词汇
// （LlmMessage 等）type-import 自 owning 包 ac-llm / ac-tools。
//
// ctx.agentLoop.run(request)：能力调用（有返回值、依赖由 inject 保证）。
// ctx.agentLoop.steer(handle, message)：向活跃 run 注入消息（ADR-1；
//   handle = runAddress(agent, conversationId)，ac-conversation 的串行化门
//   与本方法共用同一寻址词汇）。
// 边界全部事件化（./events.ts）：
//   · loop/before-run（waterfall；cr-881 三档退役后为唯一 run 前事件——
//     通用 run 边界 seam：veto/预算/messages 改写/懒准备；系统提示词
//     装配走 PromptSection 注册制（./sections.ts），run() 入口按具名
//     order 组装，先于本链）—— 改写请求 / veto / 包裹观察
//   · loop/run-started（emit）—— run 开始通知（三档全过后）
//   · loop/after-run（emit）—— 持久化/审计/指标订阅
//   · loop/before-step（waterfall）—— 改写本步消息
//   · loop/step-started（emit）—— step 开始通知（before-step 通过后）
//   · loop/after-step（emit）—— 步级订阅
// 工具执行走 ctx.tools.execute → 自动获得 tool/before-execute
// 拦截链（veto/改写）与 tool/after-execute 通知 —— 循环不重新实现拦截。
// 中断（ADR-2 最小方案）：request.signal 在 step 边界检查 →
//   finish='interrupted' + interruptReason。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
// (cr-1092 grants 退役：sessionCapsOf/toolAllowedFor 撤用——闸门放行面不再依赖 caps)
import { describeError } from 'ac-error-core';
// run 寻址/工具规范化——cr-318 下沉 ac-core-utils 的词汇（本包仍是协议
// owning，单源住纯库；其余三词汇包内无使用、不在本包导出）
import { runAddress } from 'ac-core-utils';
import { disclosureFor, normalizeToolSpecs } from 'ac-tool-disclosure';
import { isModeToolFace, resolveEffectiveTools, resolveToolMode } from 'ac-agents';
import type { LlmMessage, LlmToolCall, LlmToolSpec, LlmUsage } from 'ac-llm';
import type { ToolCall, ToolResult, ToolSubmission } from 'ac-tools';
import type {
  FrozenPromptSection,
  LoopInterruptReason,
  LoopRunCall,
  LoopRunPhase,
  LoopRunPhaseFact,
  LoopRunRequest,
  LoopRunResult,
  LoopRunTransform,
  LoopRunUsage,
  LoopStepCall,
  LoopStepRecord,
  LoopStepTransform,
} from './contract.ts';
import { attachSubmitHint, mergeSubmissions, SUBMIT_MERGE_MAX, submissionIndexOf } from './contract.ts';
import {
  assembleSystemPrompt,
  RESERVED_SECTION_NAMES,
  SECTION_ORDER,
  validateSectionName,
  validateSectionOrder,
  type RegisteredSection,
  type SectionContribution,
  type SectionView,
} from './sections.ts';

/** 工具调用 arguments（JSON 字符串）→ 参数对象；解析失败透传原文 */
function parseArgs(tc: LlmToolCall): Record<string, unknown> {
  if (!tc.arguments) return {};
  try {
    const parsed = JSON.parse(tc.arguments);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { __raw: tc.arguments };
  } catch {
    return { __raw: tc.arguments };
  }
}

/** signal.reason → 可读文本 */
function abortText(signal: AbortSignal): string | undefined {
  const r = signal.reason;
  if (r instanceof Error) return r.message;
  if (typeof r === 'string' && r) return r;
  return undefined;
}

/**
 * 有界并发映射（对齐 src mapLimit(5)：同一步的多个工具调用并发执行，
 * 结果按输入序回填——OpenAI 多工具调用语义要求 tool 消息与
 * tool_calls 顺序一致）。limit=1 即串行。
 */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 合并单步用量到 run 统计（双轨制，src accumulateUsage 语义原样）：
 *   prompt/total → 覆盖为最新值（当次上下文大小，供归档阈值判断）；
 *   promptAccumulated/totalAccumulated/completion/cache → 累加（展示总用量）；
 *   steps → 每次供给 +1（react_steps）。
 */
function mergeUsage(
  acc: LoopRunUsage | undefined,
  usage: LlmUsage,
  elapsedMs: number | undefined,
): LoopRunUsage {
  if (!acc) {
    return {
      prompt: usage.prompt,
      completion: usage.completion,
      ...(usage.total != null ? { total: usage.total } : {}),
      promptAccumulated: usage.prompt,
      ...(usage.total != null ? { totalAccumulated: usage.total } : {}),
      ...(usage.cacheHit != null ? { cacheHit: usage.cacheHit } : {}),
      ...(usage.cacheMiss != null ? { cacheMiss: usage.cacheMiss } : {}),
      steps: 1,
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    };
  }
  const out: LoopRunUsage = {
    ...acc,
    prompt: usage.prompt, // 覆盖轨：当次上下文
    completion: acc.completion + usage.completion,
    promptAccumulated: acc.promptAccumulated + usage.prompt,
    steps: acc.steps + 1,
    ...(elapsedMs !== undefined ? { elapsedMs: (acc.elapsedMs ?? 0) + elapsedMs } : {}),
  };
  if (usage.total != null) {
    out.total = usage.total; // 覆盖轨
    out.totalAccumulated = (acc.totalAccumulated ?? 0) + usage.total;
  }
  if (usage.cacheHit != null) out.cacheHit = (acc.cacheHit ?? 0) + usage.cacheHit;
  if (usage.cacheMiss != null) out.cacheMiss = (acc.cacheMiss ?? 0) + usage.cacheMiss;
  return out;
}

// runAddress / pairKey / ARCHIVE_REVIEW_META / isArchiveReviewRun /
// normalizeToolSpecs 已下沉 ac-core-utils（cr-318：跨行协议词汇单源，
// 8+ 包值导入免拉插件行）——本包 import 自用，protocol 注释见彼处。
import { wrapSystemReminder } from 'ac-core-utils';
import type { InjectMeta } from './contract.ts';

/**
 * steer 队列（run 生灭）：
 *   · items——待注入消息 + 投递元数据
 *   · durable——run 级驻留注入（2026-09-21 裁决：技能正文等长效材料）：进
 *     数组一次、后续步自然继承（前缀稳定——KV 全命中；取代旧「每步
 *     before-step 重现」形态——那会在每次请求尾部重算整块正文）。
 *     与 items 同点消费（步边界 splice），但不参与 steer 的丢弃/sealed
 *     语义（长效材料不是投递消息——迟到注入仍可入队，消费点在下一步）。
 *   · sealed——收束判定已过：不再接受新注入（迟到的 steer 返回 false，
 *     ac-conversation 优雅回落 next-run：消息作为下一条独立 run 的入站，
 *     入账一次、不丢不重——D3 修复的核心）
 */
interface SteerQueue {

  items: Array<{ message: LlmMessage; sender?: string; source?: string; requestId?: string; replay?: 'original' | 'wrapper' | 'none'; injectMeta?: Omit<InjectMeta, 'replay' | 'requestId'> }>

  durable: Array<{ message: LlmMessage; meta?: InjectMeta }>;

  /** before-run 注入面登记（cr-1251——waterfall 期间经 call.inject 受理） */
  face: Array<{ message: LlmMessage; meta: InjectMeta }>;

  sealed: boolean;

}

export class AgentLoopService extends Service {
  /** 活跃 run 的 steer 队列（runAddress → 队列）；随 run 生灭 */
  private steerQueues = new Map<string, SteerQueue>();
  /** 活跃 run 的相位事实（runAddress → {conversationId, fact}）；随 run 生灭（cr-1611） */
  private readonly phases = new Map<string, { conversationId: string; fact: LoopRunPhaseFact }>();

  /** system prompt 段注册表（cr-881 注册制；cr-944 动态化）：段名 → 贡献。
   *  注册随 fiber 归属自动回收（ctx.fiber.effect）；同名重复注册抛错。 */
  private promptSections = new Map<string, RegisteredSection>();

  /** 段装配前置缝（cr-944 P2b）：owner → 就绪回调。run() 入口第一拍 await
   *  全部回调（懒装配行在此完成段注册——如 host-face-client 远程段），先于
   *  singles 物化与 system 组装。回调抛错/超时放行（不得 veto run）。 */
  private sectionPrepares = new Map<string, () => Promise<void> | void>();

  constructor(ctx: Context) {
    super(ctx, 'agentLoop');
    // ---- ENV_PLATFORM 段（cr-1865）：[平台环境] 行——AgentChat 平台身份 ----
    // 静态串、零依赖：平台是模型运行所在的运行时本体，没有比循环服务更小的
    // owner 行（工作目录 / 宿主 / 模型能力各归其事实源行，本段只说「你在哪、
    // 是什么、能力面从哪来」）。内容边界：只写平台结构事实（Agent 常驻实体 /
    // 能力可插拔 / 工作区分层），不重复各环境段与指引段的细节。
    this.registerPromptSection({
      name: 'ENV_PLATFORM',
      text: '[平台环境] 你在 AgentChat（多 Agent 社区平台）上作为一个 Agent 运行：Agent 是常驻实体，人格、记忆、技能与工具集随其配置以插件行装配、可插拔——本会话列出的工具与指引段就是你当前的全部能力面，不要假设未列出的工具存在；工作区分 Agent 私有工作区与会话挂载的共享工作区（见 [工作目录] 段）；可与其他 Agent / 群组协作（取决于装备的协作工具）。',
    }, 'ac-agent-loop');
    // ---- ENV_MODEL 段（cr-881，自 ac-system-prompt 迁）：[模型能力] 行 ----
    // 注册住本服务构造器而非行 apply：本行 inject ['llm','tools']，自注册
    // 场景 apply 里走 ctx.agentLoop 即 "cannot get property without inject"
    //（cr-538 先例：同 fiber 自注册经服务实例直引）；visionOf 仍 use-time
    // 软取（段 provider 执行时 llm 服务在场——本行 inject ['llm'] 已保证）。
    // 防两类实测高频幻觉：视觉模型自认"看不了图"、文本模型硬猜图片内容。
    this.registerPromptSection({
      name: 'ENV_MODEL',
      text: (request) => {
        const llm = ctx.get('llm', false) as
          | { visionOf?(model: string, provider?: string): boolean | undefined }
          | undefined;
        if (typeof llm?.visionOf !== 'function') return '';
        const vision = llm.visionOf(request.model, request.provider);
        if (vision === true) {
          return `[模型能力] 当前对话模型 ${request.model} 支持图片输入（多模态）——用户消息中的附件图片会直接送达，请直接基于图片内容回答，不要声称无法查看图片`;
        }
        if (vision === false) {
          return `[模型能力] 当前对话模型 ${request.model} 为纯文本模型——附件以 [附件] 路径行提供，图片内容不可见（read 工具可读文本类附件）；涉及图片内容时如实说明这一限制，不要猜测或虚构图片`;
        }
        return ''; // 无能力元数据（undefined）零噪音
      },
    }, 'ac-agent-loop');
  }

  /**
   * system prompt 组装预览（cr-881）：与 run() 入口同源（同一注册面 + 同一
   * assembleSystemPrompt 纯函数），供 previewSystemPrompt 等干跑面镜像
   * 真实 run 的装配结果。纯读——不改注册面、不发 run。
   */
  assemblePreview(request: LoopRunRequest): string | undefined {
    // cr-888：frozenSections 分支与 run() 入口同源（快照段直组装，跳过注册面）
    return request.frozenSections !== undefined
      ? assembleSystemPrompt(request.frozenSections, request.system, request)
      : assembleSystemPrompt(this.promptSections.values(), request.system, request);
  }

  /**
   * 段清单读面（cr-1802 预览面）：与 assemblePreview 同源（注册面 / 快照段
   * 同一双分支、同一排序、同一求值），带 owner 的段明细——供 System Prompt
   * 面板「组成透视」呈现（折叠 / 来源行 / 占比）。纯读——不发 run。
   * 空串段不落（与组装面跳过语义一致）。
   */
  sectionsView(request: LoopRunRequest): SectionView[] {
    const source = request.frozenSections !== undefined
      ? request.frozenSections.map((s) => ({ ...s, owner: s.owner ?? null }))
      : this.promptSections.values();
    const sorted = [...source].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const out: SectionView[] = [];
    if (request.system !== undefined && request.system !== '') {
      out.push({ name: 'CALLER', order: SECTION_ORDER.CALLER, owner: null, text: request.system });
    }
    for (const s of sorted) {
      const text = typeof s.text === 'function' ? s.text(request) : s.text;
      if (text) out.push({ name: s.name, order: s.order, owner: s.owner ?? null, text });
    }
    return out;
  }

  /**
   * 全段求值物化（cr-888 singles 前缀快照 ① 物化 / ③ 重算）：注册面按
   * request 逐段求值 → 静态段数组（快照正文 = 求值结果的冻结）。initial
   * 进 CALLER 段（order 0）；空串段不落（组装面本就跳过）。
   */
  materializeSections(request: LoopRunRequest, initial?: string): FrozenPromptSection[] {
    const out: FrozenPromptSection[] = [];
    if (initial !== undefined && initial !== '') {
      out.push({ name: 'CALLER', order: SECTION_ORDER.CALLER, text: initial });
    }
    const sorted = [...this.promptSections.values()]
      .sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const s of sorted) {
      const text = typeof s.text === 'function' ? s.text(request) : s.text;
      if (text !== '') out.push({ name: s.name, order: s.order, text, owner: s.owner });
    }
    return out;
  }

  /**
   * 单段当前求值文本（cr-888 指纹键面——PTC_SDK 投影漂移检测）；
   * 段缺席 = ''（注册面漂移本身即指纹变化）。
   */
  sectionText(name: string, request: LoopRunRequest): string {
    const s = this.promptSections.get(name);
    if (s === undefined) return '';
    return typeof s.text === 'function' ? s.text(request) : s.text;
  }

  /**
   * 注册一条 system prompt 段（cr-881 次序数据化；cr-944 动态注册——name 任意
   * 非空串（CONVERSATION 核心保留）、order 自报 [0,900)，无词表审批）。
   * @param section 段名 + 段位 + 文本/provider + 自述
   * @returns 注销函数（显式注销可选；行卸载由 fiber 归属自动回收）
   */
  registerPromptSection(section: SectionContribution, owner: string): () => void {
    validateSectionName(section.name, owner);
    // 段位解析（cr-944）：显式 order 优先；缺省回落 SECTION_ORDER 核心惯例表
    //（核心行零改动——表值即单一来源）；既非显式又非惯例名 = fail-loud。
    const CORE_ORDER: Record<string, number | undefined> = SECTION_ORDER;
    const order = section.order ?? CORE_ORDER[section.name];
    if (order === undefined) {
      throw new Error('[prompt-section] 段位未声明且非核心惯例名（动态段须显式 order）: ' + section.name);
    }
    // 核心保留名 owner（CONVERSATION）豁免 900 上界（位在惯例表 900）
    const reserved = RESERVED_SECTION_NAMES.has(section.name);
    validateSectionOrder(order, reserved);
    if (this.promptSections.has(section.name)) {
      throw new Error('[prompt-section] 段名已注册: ' + String(section.name));
    }
    const entry: RegisteredSection = { ...section, order, owner };
    this.promptSections.set(section.name, entry);
    return this.ctx.fiber.effect(() => {
      this.promptSections.set(section.name, entry);
      return () => {
        // 同名再注册后的旧注销不得误删新条目
        if (this.promptSections.get(section.name) === entry) this.promptSections.delete(section.name);
      };
    }, `agentLoop.registerPromptSection(${String(section.name)})`);
  }

  /**
   * 注册段装配前置回调（cr-944 P2b）：懒装配行声明「run 组装前需要完成的
   * 注册动作」（如 host-face-client 远程段契约应用）。回调在 run() 入口第一拍
   * 执行——先于调用方的 singles 物化读面与 system 组装。
   * @returns 注销函数（fiber 归属自动回收）
   */
  registerSectionPrepare(fn: () => Promise<void> | void, owner: string): () => void {
    if (this.sectionPrepares.has(owner)) {
      throw new Error('[prompt-section] prepare 已注册: ' + owner);
    }
    this.sectionPrepares.set(owner, fn);
    return this.ctx.fiber.effect(() => {
      this.sectionPrepares.set(owner, fn);
      return () => {
        if (this.sectionPrepares.get(owner) === fn) this.sectionPrepares.delete(owner);
      };
    }, `agentLoop.registerSectionPrepare(${owner})`);
  }

  /**
   * 段装配前置拍（cr-944 P2b）：await 全部 prepare 回调。故障策略 = 放行：
   * 单回调抛错 warn 后继续、1500ms 超时放行——宿主离线/装配失败不得
   * veto run（段缺席走 §3 指纹 diff 的「新增段落」通知兜底，下 run 自愈）。
   */
  private async prepareSections(): Promise<void> {
    if (this.sectionPrepares.size === 0) return;
    await Promise.all([...this.sectionPrepares.values()].map(async (fn) => {
      try {
        await Promise.race([
          Promise.resolve(fn()).then(() => undefined, (err) => {
            this.ctx.logger.warn('[prompt-section] prepare 回调失败（放行）: ' + String(err instanceof Error ? err.message : err));
          }),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      } catch {
        // race 已吸收回调异常——防御性兜底
      }
    }));
  }

  /**
   * run 前拦截链（cr-881 三档退役后）：loop/before-run 单事件 waterfall
   * ——通用 run 边界 seam（veto/预算/messages 改写/懒准备），不再承载
   * 系统提示词装配语义（提示词组装走 PromptSection 注册制，run() 入口
   * 组装先于本链）。任一 veto 即否决下游全部（含 execute 与 run-started）。
   *
   * cr-1251 注入面收口：waterfall 通过后，经 call.inject 受理的注入统一
   * 并入 request.messages 尾部（= 历史消费方的模型首见位置——run 起始
   * 材料 append 在触发消息之后，位置语义与既有双写形态一致）并发射
   * inject-consumed（落账在消费点——首步相位行之前）。veto 路径不消费
   * （face 注入随 run 否决废弃，与 steer-dropped 同语义——无消费 = 无落账）。
   */
  private beforeRunChain(
    call: LoopRunCall,
    start: () => Promise<LoopRunResult>,
  ): Promise<LoopRunResult> {
    // wrap start：waterfall 尾端（全体 next() 走完）执行前消费 face 注入——
    // 注入并入后的 messages 才是 execute 的起点（首步模型首见）。
    const startWithInjects = async (): Promise<LoopRunResult> => {
      await this.consumeFaceInjects(call);
      return start();
    };
    return this.ctx.waterfall('loop/before-run', call, startWithInjects);
  }

  /** face 注入统一消费（cr-1251）：并入消息数组 + 消费点发射。dryRun /
   *  address 缺席场景 call.inject 未装配（face 恒空——零行为）。 */
  private async consumeFaceInjects(call: LoopRunCall): Promise<void> {
    const queue = this.steerQueues.get(runAddress(call.request.agent, call.request.conversationId) ?? '');
    if (queue === undefined || queue.face.length === 0) return;
    const consumed = queue.face.splice(0);
    // 注入消息进触发消息之后（append 尾部——KV 前缀稳定，cr-1182/cr-1249 语义）
    call.request.messages = [...call.request.messages, ...consumed.map((c) => ({
      ...c.message,
      content: c.meta.replay === 'wrapper' ? wrapSystemReminder(c.message.content) : c.message.content,
    }))];
    this.ctx.emit('loop/inject-consumed', call.request.agent, call.request.conversationId, call.request.runId, consumed.map((c) => ({ message: c.message, meta: c.meta })));
  }

  /**
   * 执行一轮 Agent 循环（拦截链内环）。
   * 拦截器 veto（不调 next）时直接返回拦截器提供的 LoopRunResult。
   */
  async run(request: LoopRunRequest): Promise<LoopRunResult> {
    // run 身份键（2026-09-24 身份贯通）：缺省铸造并塞回 request——此后
    // run-started/after-run 载荷、步级 envelope、llm 流式 meta、ToolCall
    // 全系携带同一值（before-run 档可读到；调用方自带则原样沿用）
    if (request.runId === undefined) {
      request.runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }
    // run 成因最后防线（cr-1238 B5 缺省章 → cr-1889 极性翻转）：触发面未自带
    // origin 时不猜——一律盖 'mechanism'（未知 = 无人 = fail-closed：消费面读到的是
    // 恒有值，但方向是「判无人」而非 cr-1238 的「按 source 盖 viewer 判有人」）。
    // 批 1 后生产路径不可达（话语 = 发信点显式 meta.origin，事件 = 信封本体
    // origin 必填）；告警只对声明了拓扑（source）的请求——那是会话链形态（壳恒传
    // source），「发信点漏写」的现场；宿主直调 / 干跑 / 测试面两者皆缺 = 无会话语义，不告警。
    if (request.origin === undefined) {
      request.origin = 'mechanism';
      if (request.source !== undefined) {
        this.ctx.logger.warn(
          '[loop] run 成因缺席（cr-1889）：origin 未声明，按 mechanism 盖章 → 本 run 判无人（fail-closed）；触发面须自带 origin（话语 = 信封 meta.origin direct，事件 = 信封本体 origin）run=%C conversation=%C source=%C',
          request.runId ?? '(none)',
          request.conversationId ?? '(none)',
          request.source,
        );
      }
    }
    // 段装配前置缝（cr-944 P2b）：懒装配行（远程段代理等）在此完成注册——
    // 先于 singles 物化（调用方在 run() 之前的快照对账）与 system 组装，
    // 「物化 = 全段求值」不变量由此成立。单回调抛错/超时放行（warn，不得
    // veto run——宿主离线不是会话错误）。
    await this.prepareSections();
    // system prompt 组装（cr-881）：PromptSection 注册制——run() 入口按
    // (order, name) 升序拼装（排序确定性 = 字节确定性），先于 before-run
    // 拦截链（拦截器读到的是组装后的终值；拦截器仍可改写 request.system）。
    const initial = request.system;
    // cr-888：物化段集在场 = singles 快照装配面——跳过注册面求值（快照 =
    // 求值结果的冻结），段序由快照 order 承载；initial 前缀照常拼首。
    const assembled = request.frozenSections !== undefined
      ? assembleSystemPrompt(request.frozenSections, initial, request)
      : assembleSystemPrompt(this.promptSections.values(), initial, request);
    if (assembled !== undefined) request.system = assembled;
    const call: LoopRunCall = { request };
    // steer 注册先于 before-run（同步）：run 受理即可被注入；
    // veto / 异常路径经 finally 回收。同地址并发 run 由 ac-conversation
    // 串行化门防止；直接调用方并发自担（后者覆盖前者队列，回收仅认领自己的）。
    const address = runAddress(request.agent, request.conversationId);
    if (address === undefined) {
      return this.beforeRunChain(call, () => this.execute(call.request, undefined));
    }
    const queue: SteerQueue = { items: [], durable: [], face: [], sealed: false };
    // 注入面（cr-1251）：before-run 住户经 call.inject 声明注入——消息由 loop
    //    在 waterfall 通过后统一并入数组（首步之前 = 模型首见位置），消费点
    //    统一发射。dryRun 拒收（预览不落账不注水，与各住户自带 dryRun 早退同语义）。
    call.inject = request.dryRun === true ? () => false : (message, meta) => {
      queue.face.push({ message, meta: { replay: 'wrapper', ...meta, injectionId: meta.injectionId ?? 'inj-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) } });
      return true;
    };
    this.steerQueues.set(address, queue);
    const promise = this.beforeRunChain(call, () => this.execute(call.request, queue));
    return promise.finally(() => {
      if (this.steerQueues.get(address) !== queue) return;
      this.steerQueues.delete(address);
      this.phases.delete(address); // 相位随 run 生灭（cr-1611）
      // D3 残余观测：封口前已入队但未被消费（before-run veto 窗口）——
      // 消息已经 conversation/steered 事件入账/进视图，下一条自然 run
      // 可见（自愈）；发射通知供观测。不自动重投：next-turn 重投会经
      // router/message-received 二次入账（重复行）
      const dropped = queue.items.splice(0);
      if (dropped.length > 0) {
        this.ctx.emit('loop/steer-dropped', request.agent, request.conversationId, address, dropped);
      }
    });
  }

  /**
   * 向活跃 run 注入一条消息（ADR-1：steer 走 Service 方法，非事件）。
   * @param handle run 地址（= runAddress(agent, conversationId)）
   * @param meta 投递元数据（sender/source/requestId/replay 沿队列 item 走——
   *        消费点发射时映射进 InjectMeta；inject 面词汇〔label/injectSource 等〕
   *        经 injectMeta 携带，cr-1251）
   * @param injectMeta 注入元数据（label/injectSource/payload——落账行与直播卡）
   * @returns false = 该地址无活跃 run 或已收束（sealed——D3：收束判定后
   *          的注入不再受理，调用方回落 next-run）
   */
  steer(handle: string, message: LlmMessage, meta?: { sender?: string; source?: string; requestId?: string; replay?: 'original' | 'wrapper' | 'none' }, injectMeta?: Omit<InjectMeta, 'replay' | 'requestId'>): boolean {
    const queue = this.steerQueues.get(handle);
    if (!queue || queue.sealed) return false;
    queue.items.push({
      message,
      ...(meta?.sender !== undefined ? { sender: meta.sender } : {}),
      ...(meta?.source !== undefined ? { source: meta.source } : {}),
      ...(meta?.requestId !== undefined ? { requestId: meta.requestId } : {}),
      // cr-1104 注册制：生产方按其声明档传词（缺省 wrapper——与回放分档同源）
      ...(meta?.replay !== undefined ? { replay: meta.replay } : {}),
      ...(injectMeta !== undefined ? { injectMeta } : {}),
    });
    return true;
  }

  /**
   * run 级驻留注入（2026-09-21 裁决）：技能正文等长效材料进工作数组一次、
   * 后续步继承（前缀稳定 KV 全命中）。与 steer 的差异：不参与 sealed
   * 丢弃语义（run 收束后到达 = 无消费点，静默不入——调用方自持持久化
   * 通道，如 ac-skill 的 context 行落账）。
   * @param handle run 地址（= runAddress(agent, conversationId)）
   * @returns false = 该地址无活跃 run（正文持久性由调用方自己的落账承担）
   */
  injectDurable(handle: string, message: LlmMessage, meta?: InjectMeta): boolean {
    const queue = this.steerQueues.get(handle);
    if (!queue) return false;
    queue.durable.push({ message, ...(meta !== undefined ? { meta } : {}) });
    return true;
  }

  /**
   * 相位同步读（cr-1611）：该会话在途 run 的当前相位事实；无在途 run = undefined。
   * 相位是循环的状态而非通知——让壳去订阅多个细粒度事件再折叠一遍，等于在
   * 远离定义的地方复述定义。按 conversationId 寻址（会话态的对桶键）；返回
   * 不可变快照（转移整体替换，消费方无需复制）。
   */
  phaseOf(conversationId: string): LoopRunPhaseFact | undefined {
    for (const entry of this.phases.values()) {
      if (entry.conversationId === conversationId) return entry.fact;
    }
    return undefined;
  }

  /** 相位打点：每次调用即一次转移（进入模型调用前 → thinking；工具执行前 → acting） */
  private markPhase(request: LoopRunRequest, phase: LoopRunPhase, step: number, tools: Array<{ name: string; startedAt: number }> = []): void {
    const address = runAddress(request.agent, request.conversationId);
    if (address === undefined) return;
    this.phases.set(address, {
      conversationId: request.conversationId ?? '',
      fact: { runId: request.runId ?? '', phase, since: Date.now(), step, tools },
    });
  }

  private async execute(
    request: LoopRunRequest,
    steerQueue: SteerQueue | undefined,
  ): Promise<LoopRunResult> {
    const startedAt = Date.now(); // run 耗时（收束日志用）
    // run 开始通知（before-run 通过后；veto 不发）——WS 广播 / UI Turn 分组
    // 订阅面，不能挂在 before-run 决策链上
    this.ctx.emit('loop/run-started', request);
    const steps: LoopStepRecord[] = [];
    let usage: LoopRunUsage | undefined;
    // cr-1775：末个模型步的实际路由 provider（LoopStepRecord.provider）——run 级
    // provider 的取源
    let routed: string | undefined;
    // trigger/receive 双模式（对齐 src）：maxSteps > 0 = 上限；缺省/0 = 不限
    // （receive 模式靠"无工具调用"自然收束，中断由调用方 AbortSignal 负责）
    const maxSteps = request.maxSteps && request.maxSteps > 0 ? request.maxSteps : Infinity;
    // 工作消息：system + 历史；工具轮次在循环内追加（assistant/tool）
    const messages: LlmMessage[] = [
      ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
      ...request.messages,
    ];
    const specs = this.toolSpecs(request);
    // 请求面硬闸基线（cr-5）：run 开始时刻的注册面快照——run 期间动态
    // 注册的工具（插件安装中途启用等）不在其中，差集即「动态进面」放行集。
    // 闸门只拦「本 Agent 能力面内的收窄越面」（能力面 = 注册面——cr-953
    // 起授权 = 行装载单闸，cr-1092 caps 判据随 grants 退役撤用），不越权
    // 替安全行执法能力面外的调用。
    const baselineFace = new Set(this.ctx.tools.list().map((t) => t.name));
    // 动态进面（run 期间新注册工具）：每步现算注册面 − 基线——插件安装等
    // 中途启用即自动进放行集，无需预知
    const dynamicFace = () => new Set(this.ctx.tools.list().map((t) => t.name).filter((n) => !baselineFace.has(n)));
    // 载体可达（cr-1936 / cr-1939）：开跑判一次——与请求面硬闸基线 / 工具 spec 同一快照时刻；
    // 收尾重算会随 run 期间装卸漂移（run 中途装上的载体模型本轮从未见过，却把缺席判成可达）
    const carrierReachable = this.carrierReachable(request);
    let finish: LoopRunResult['finish'] = 'completed';
    let error: string | undefined;
    let interruptReason: LoopInterruptReason | undefined;
    // 显式提交（cr-1918）：工具结果带 submit 键 → 登记；收束与否按 request.deliverable.stop
    //（缺省 false，cr-1949）——stop:true 本步工具回填完即收束（下方循环条件）；stop:false 只登记、
    // 该调用的工具结果附收束引导（attachSubmitHint），模型顺势结束。via 盖产出键的调用名（cr-1931：
    // 载体不知道谁在要，盖章归 loop 单点）。取值规则（cr-1939）：via 指名 → 本步优先认命中 via 的
    // 提交（同步多载体并发不按调用序碰运气），无命中回落首个 ok；与前次比 rank（命中 via 高）——
    // 高者胜；同 via 多次提交合并汇总（cr-1949 mergeSubmissions，改「末次为准」）。
    let submission: ToolSubmission | undefined;
    let submitCount = 0;
    // 收束缺省分两种（cr-1949）：无契约的 run 保持 cr-1918 原义「工具请求收束即收束」（没有消费者，
    // 登记与引导都无意义）；有契约未显式 stop → 登记型（loop 在工具结果附引导，模型顺势收束）。
    // 登记型的防呆：合并到 SUBMIT_MERGE_MAX 次即转为提交即收束——模型若把「可以再提交」理解成
    //「每次都提交」，run 会一路跑到 max-steps；到顶强制收束（产出已登记，不丢）
    let stopsOnSubmit = request.deliverable === undefined ? true : request.deliverable.stop === true;

    const via = request.deliverable?.via;
    const takeSubmission = (step: { toolCalls: Array<{ name?: string }>; toolResults: ToolResult[] }): number => {
      const i = submissionIndexOf(step.toolResults, via, step.toolCalls);
      if (i < 0) return -1;
      // 宿主桥（run_code 冒泡子调用的 submit）已盖子调用名时不覆盖
      const sub = step.toolResults[i]!.submit!;
      const next: ToolSubmission = { ...sub, via: sub.via ?? step.toolCalls[i]?.name };
      if (submission !== undefined && via !== undefined && submission.via === via && next.via !== via) return i;
      submitCount += 1;
      submission = submission === undefined ? next : mergeSubmissions(submission, next);
      if (submitCount >= SUBMIT_MERGE_MAX) stopsOnSubmit = true;
      return i;

    };


    // cr-1804：步序基数——续跑段自存量最大步 + 1 起（stepId / journal 步序续接）；
    // 预算按本次已走步数计（下方 index - stepBase + 1），与基数无关
    const stepBase = request.stepBase !== undefined && request.stepBase > 0 ? request.stepBase : 0;
    let indexOffset = stepBase;
    try {
      // 回放步（cr-1643 乙 §3.5）：首步（序号 stepBase）按批准记录原样执行被中断
      // 的调用。合成一个步记录（text ''、toolCalls 全部项各带**新 id**），
      // 与正常步同序：调用行先落（after-step，副作用前 durable——cr-596），
      // 结果行由 tool/after-execute 落。请求面硬闸基线已含工具；signal 已中止
      // → 跳过回放（下方首步边界检查照常收束 interrupted）。
      if (request.replay !== undefined && request.replay.length > 0 && !(request.signal?.aborted === true)) {
        const replayStep: LoopStepRecord = {
          index: stepBase,
          stepId: (request.runId ?? '') + ':' + stepBase,
          text: '',
          toolCalls: request.replay.map((r, i) => ({ id: 'replay-' + (request.runId ?? 'run') + '-' + i, name: r.name, arguments: JSON.stringify(r.args) })),
          toolResults: [],
        };
        this.markPhase(request, 'acting', stepBase, replayStep.toolCalls.map((tc) => ({ name: tc.name, startedAt: Date.now() })));
        // 调用行先落（副作用前 durable）：账本订阅 loop/after-step 落 step/tool-call
        // 行，而工具结果经 tool/after-execute 即时落——调用行若等本段末尾才发，
        // 结果行已先在盘。journalStep 对步内调用无结果 → 不落 result 行（正常
        // 步同形），终值 after-step（下方）不再重复落调用行（读侧按 step 首见归并）。
        this.ctx.emit('loop/after-step', request.agent, { ...replayStep, toolResults: [] }, { conversationId: request.conversationId, ...(request.runId !== undefined ? { runId: request.runId } : {}), ...(request.sender !== undefined ? { sender: request.sender } : {}), ...(request.source !== undefined ? { source: request.source } : {}) });
        const replayCalls = await mapLimit(request.replay, 5, async (r, i) => {
          const base: ToolCall = {
            name: r.name,
            args: r.args,
            ...(request.agent !== undefined ? { agentId: request.agent } : {}),
            ...(request.conversationId !== undefined ? { conversationId: request.conversationId } : {}),
            ...(request.runId !== undefined ? { runId: request.runId } : {}),
            toolCallId: replayStep.toolCalls[i]!.id,
            step: stepBase,
            ...(request.origin !== undefined ? { origin: request.origin } : {}),
            ...(request.signal ? { signal: request.signal } : {}),
            ...(request.access ? { access: request.access } : {}),
            meta: { ...(request.meta ?? {}), approvalOf: r.approvalOf },
          };
          return await this.ctx.tools.execute(base);
        });
        for (let i = 0; i < replayCalls.length; i++) replayStep.toolResults.push(replayCalls[i]!);
        steps.push(replayStep);
        messages.push(this.assistantOf(replayStep));
        for (let i = 0; i < replayStep.toolCalls.length; i++) {
          messages.push({ role: 'tool', tool_call_id: replayStep.toolCalls[i]!.id, content: JSON.stringify(replayStep.toolResults[i]) });
        }
        // cr-1918：回放步里带提交 → 模型步循环不起（提交即终止；stop:false 的契约照常起）
        takeSubmission(replayStep);
        // 模型步自 index = stepBase + 1 起
        indexOffset = stepBase + 1;
      }
      for (let index = indexOffset; !(submission !== undefined && stopsOnSubmit); index++) {
        // step 边界中断检查（含首步之前）：已中止 → 保留已完成步收尾
        if (request.signal?.aborted) {
          finish = 'interrupted';
          const text = abortText(request.signal);
          interruptReason = { type: 'user-abort', ...(text ? { reason: text } : {}) };
          break;
        }
        // 消费 steer 注入（下一步生效；before-step 可继续改写）。
        // run 级驻留注入不在此消费——step() 内 before-step 后本步即取
        // （bade5362 实测：边界消费晚一步可见，模型困惑正文是否在场）
        const steering = steerQueue?.items.splice(0);
        if (steering && steering.length > 0) {
          // cr-1101 live 注入对齐：steer 消息统一包裹（与回放投影同字节源
          // wrapSystemReminder）——在途所见 = 事后回放所见，轮边界跨 run
          // 前缀字节一致；存量烘焙（ac-skill injectDurable 等）原样放行。
          messages.push(...steering.map((s) => ({ ...s.message, content: (s.replay ?? 'wrapper') === 'wrapper' ? wrapSystemReminder(s.message.content) : s.message.content })));
          // 消费点通知（cr-971 → cr-1251 统一事件）：注入行落账面订阅——
          // 账本文件序 = 模型消息序。meta 由 InjectMeta 统一形状随行（steer
          // 受理时的 sender/source/requestId/replay 映射进 injectSource 等
          // 字段——见 steer() 注）。
          this.ctx.emit('loop/inject-consumed', request.agent, request.conversationId, request.runId,
            steering.map((s) => ({
              message: s.message,
              meta: {
                injectSource: s.injectMeta?.injectSource ?? s.source ?? 'steer',
                // cr-1579：事件成因词随行（事件信封 steer 并入——前端事件行判定与图标源）
                ...(s.injectMeta?.origin !== undefined ? { origin: s.injectMeta.origin } : {}),
                ...(s.injectMeta?.injectionId !== undefined ? { injectionId: s.injectMeta.injectionId } : {}),
                ...(s.injectMeta?.label !== undefined ? { label: s.injectMeta.label } : {}),
                ...(s.injectMeta?.payload !== undefined ? { payload: s.injectMeta.payload } : {}),
                ...(s.requestId !== undefined ? { requestId: s.requestId } : {}),
                replay: s.replay ?? 'wrapper',
              },
              ...(s.sender !== undefined ? { sender: s.sender } : {}),
            })));
        }
        // 相位打点（cr-1611）：进入模型调用前 → thinking（已完成步数 = index）
        this.markPhase(request, 'thinking', index);
        const step = await this.step(request, index, messages, specs, steerQueue);
        steps.push(step);
        if (step.usage) usage = mergeUsage(usage, step.usage, step.elapsedMs);
        if (step.provider !== undefined) routed = step.provider;
        // 中止/错误步保真收束（cr-766 / cr-1042）：本步 LLM 流不完整
        // （被 abort 或中途失败）——步记录（部分 text/reasoning）已照常
        // 入 steps 并发 after-step（journal 落盘），此处跳过工具执行
        // （toolCalls 可能不完整——参数 JSON 截断）直接收束。收束归因：
        // streamError 在场 = 流中途失败 → error + 原因；否则 signal 中止
        // → interrupted + user-abort（abortText 取 signal reason，与步边界
        // 检查同源；无 reason 时如实缺省）。
        if (step.aborted === true) {
          if (step.streamError !== undefined) {
            finish = 'error';
            error = step.streamError;
          } else {
            finish = 'interrupted';
            const text = request.signal ? abortText(request.signal) : undefined;
            interruptReason = { type: 'user-abort', ...(text ? { reason: text } : {}) };
          }
          break;
        }

        // 自然收束条件：无工具调用且无待消费 steer（末轮 steer 不丢失）。
        // cr-1610：自然停点无拦截 seam（ask 挂起态的自然停点拦截已退役）——
        // 「等人」是会话的待办事实而非 run 的状态，run 停下即收束；外部材料
        // 经 steer / durable 队列在步边界进入。
        const pendingSteer = steerQueue !== undefined && steerQueue.items.length > 0;
        if (step.toolCalls.length === 0 && !pendingSteer) {
          // cr-1761 残缺响应兜底：末步无正文、无工具调用、无 usage = 模型流被服务端
          // 中途截断（正常响应恒有 usage）。已知形态已由 ac-llm 收敛 aborted（上方错误步
          // 路径），此处兜底未合成的 provider / 拦截器——此前按 completed 投递空终稿，零反馈。
          if (step.text === '' && step.usage === undefined) {
            finish = 'error';
            error = `模型返回了空响应（流可能被服务端截断${step.stopReason !== undefined ? '，finish_reason=' + step.stopReason : ''}）——请重试`;
          }
          break;
        }
        // 预算按本次已走步数计（index 自 stepBase 起：已完成步数 = index - stepBase + 1；
        // 回放步占 stepBase 一格同计——stepBase 0 时与旧口径 index + 1 等价）
        if (index - stepBase + 1 >= maxSteps) {
          // 预算耗尽：模型还想继续（带工具调用）→ max-steps；
          // 已给出终文本但 steer 仍待消费 → completed（steer 留给下一 run，
          // 由 ac-conversation 的会话上下文视图延续）
          if (step.toolCalls.length > 0) finish = 'max-steps';
          break;
        }
        messages.push(this.assistantOf(step));
        // 相位打点（cr-1611）：工具执行前 → acting（并发一组同时起跑；全部结束后
        // 下一轮循环的自然打点切回 thinking）
        const actingAt = Date.now();
        this.markPhase(request, 'acting', index, step.toolCalls.map((tc) => ({ name: tc.name, startedAt: actingAt })));
        // 工具执行（M11）：执行身份随 call 装配（agentId/conversationId/
        // toolCallId + signal 透传）；同一步并发执行（mapLimit 5，对齐 src），
        // 结果按 tool_calls 序回填。access（cr-1082 两态化）：run 档位
        // 装配位保留（写方已退役；full 唯一发放者 = 权限门按调用注入）
        // 请求面硬闸（cr-5，editor~user 事故根因修复）：LLM 发出的工具名不在
        // request.tools 内 = 越面调用（DeepSeek 等推理端不校验 tool_calls 函数名，
        // 长历史浸泡下模型会模仿历史直调模式点名面外工具）。不执行、不 veto——
        // 回填带引导的纠错结果（面内可用工具 + 程序化模式正确入口），模型下一
        // 步自然回落。放行面 = 请求面 ∪ 动态进面（run 期间新注册的工具——插件
        // 安装中途启用等合法自进面，如 install_plugin 装好后即可调）；
        // request.tools 未定义（全注册面语义）不判定，零行为变化。
        const face = Array.isArray(request.tools) ? new Set(request.tools) : undefined;
        // 延迟面（cr-1951 渐进暴露轴）：discover 按 run 事实发现、但不进 request.tools 的工具（invoke 路由）。
        // 可达集 = 请求面 ∪ 延迟面——模型照机制指令按名直调载体（session_digest({text})）照常执行，
        // 不按越面拦截：授权与投影面工具同源（discover ∧ 菜单），只差有没有进 tools 数组。
        const deferredFace = Array.isArray(request.deferred) ? new Set(request.deferred) : undefined;
        const toolResults = await mapLimit(step.toolCalls, 5, (tc) => {
          // 越面判定（能力面语义）：不在请求面 && 在本 Agent 能力面内 = 收窄越面
          // （幻觉直调主力形态——历史浸泡出的常规工具对本 Agent 全是能力面内，
          // 收窄后越面点名）→ 拦截。放行三支：请求面内；不在能力面（admin 自举
          // 工具对低权 Agent 本就不可见，interrupt/审批链路是既有语义——闸门
          // 不越权替安全行执法）；run 期间动态进面（插件安装中途启用）。
          const offFace = face !== undefined && !face.has(tc.name)
            && !dynamicFace().has(tc.name)
            && !deferredFace?.has(tc.name);
          // 执行身份单源（cr-1315）：拦截分支的 emit 与正常执行共用同一 call
          // 形状——载荷面不再各写一份（改一处漏一处即身份断链）。
          const call: ToolCall = {
            name: tc.name,
            args: parseArgs(tc),
            ...(request.agent !== undefined ? { agentId: request.agent } : {}),
            ...(request.conversationId !== undefined
              ? { conversationId: request.conversationId }
              : {}),
            ...(request.runId !== undefined ? { runId: request.runId } : {}),
            ...(tc.id ? { toolCallId: tc.id } : {}),
            step: index, // cr-1643 乙：权限门 checkpoint 归组键（同一步多调用同组）
            // run 成因透传（cr-1366 / cr-1889）：只答「本轮为何存在」——应答可达
            // 改由 sessionOrigin + source 经 humanReachOf 派生（会话身份不再压顶到本位）
            ...(request.origin !== undefined ? { origin: request.origin } : {}),
            // 会话身份透传（cr-1889）：门臂选择（subagent / inbound 快照臂）+ 可达判定的输入
            ...(request.sessionOrigin !== undefined ? { sessionOrigin: request.sessionOrigin } : {}),
            // 本轮说话人拓扑透传（cr-1889）：可达判定「运营者刚在本轮说话」的判据
            ...(request.source !== undefined ? { source: request.source } : {}),
            // run 机制标记透传（cr-1404）：入向通道工具读 meta.inboundRequestId
            // 锚定配对条目（dispatch/reply）；与 origin 正交的结构化载荷通道。
            ...(request.meta !== undefined ? { meta: request.meta } : {}),
            // 请求面透传（cr-1819）：自省类工具（help）据此限定可见集——与
            // 越面闸同一份 request.tools，不泄露被收窄 / 模式入口工具
            ...(Array.isArray(request.tools) ? { face: request.tools } : {}),
            // 延迟面透传（cr-1951）：invoke 据此定可达集、help 据此扩可见面
            ...(deferredFace !== undefined ? { deferred: request.deferred } : {}),
          };
          if (face === undefined || !offFace) {
            return this.ctx.tools.execute({
              ...call,
              ...(request.signal ? { signal: request.signal } : {}),
              ...(request.access ? { access: request.access } : {}),
            });
          }
          this.ctx.logger.warn(
            '[loop] 越面工具调用已拦截（cr-5 请求面硬闸）run=%C step=%C 拦截=%C——面内工具=%C',
            request.runId ?? '(none)',
            String(index),
            tc.name,
            request.tools!.join(','),
          );
          const denied: ToolResult = {
            ok: false,
            error: `工具 ${tc.name} 不在本 run 工具面，调用未执行。本 run 可用工具：${request.tools!.join(',')}${deferredFace !== undefined && deferredFace.size > 0 ? `；本轮另可经 invoke 按名调用：${request.deferred!.join(',')}` : ''}。${face.has('run_code') ? '本会话为程序化模式：请改用 run_code 编排调用（tools.<name> 子调用形态）。' : '请改用面内工具完成任务。'}`,
          };
          // cr-1315 拦截结果 durable 化：被拦调用是「模型曾见过的执行事实」，
          // 必须走与正常执行同一事件面——tool/after-execute emit 使 ledger 落
          // result 行（回放前缀与 live 字节一致，防「live 纠错 / 回放假成功」
          // 语义反转）、ws-bridge 投前端帧（卡片如实显示被拦而非「无输出」）。
          // 归位：after-execute 是观察通知位；与 before-execute veto 不 emit 的
          // 区分——veto 无模型侧调用对（无 step/tool-call 行），本拦截发生在
          // 步内、tool-call 行已落，缺终值行才是断链。
          this.ctx.emit('tool/after-execute', call, denied);
          return Promise.resolve(denied);
        });
        // 显式提交（cr-1918 / cr-1931）：本步工具全部执行后登记 submit 键——停与否由循环条件按
        // deliverable.stop 判（stop:true 提交即终止：再问一步只会得到重复旁白）；登记型（缺省，
        // cr-1949）在回填前给该调用的结果附收束引导——模型见到「已登记」顺势收束，而不是把
        // submit 当普通工具、想着返回后再说一句（真机实证：那句补充随 run 收束蒸发）
        // 判定读局部 toolResults（step.toolResults 此刻还没 push——登记必须在回填前，引导才能随结果进 messages）
        const submittedAt = takeSubmission({ toolCalls: step.toolCalls, toolResults });
        if (submittedAt >= 0 && !stopsOnSubmit) attachSubmitHint(toolResults[submittedAt]!, submitCount);
        for (let i = 0; i < step.toolCalls.length; i++) {
          step.toolResults.push(toolResults[i]);
          messages.push({
            role: 'tool',
            tool_call_id: step.toolCalls[i].id,
            content: JSON.stringify(toolResults[i]),
          });
        }


      }
    } catch (err) {
      // 中止归因（subagent 看门狗超时 / 用户中断直达传输层）：signal 已
      // 中止时的任何抛错（fetch AbortError、provider 中止拒绝）都是中断
      // 而非故障——如实标 interrupted + user-abort（abortReason 由调用方
      // 语义化，loop 只认 signal 状态）。此前无差别归 error：子 Agent 超时
      // 在 LLM 请求中段 abort 时终态误标 error（"This operation was
      // aborted"），ac-subagent 据此错报 timeout 语义。
      if (request.signal?.aborted) {
        finish = 'interrupted';
        const text = abortText(request.signal) ?? describeError(err);
        interruptReason = { type: 'user-abort', ...(text ? { reason: text } : {}) };
      } else {
        finish = 'error';
        // describeError 展开 cause 链（2026-09-05 nana 事故：Node fetch
        // 失败 message 只有 "fetch failed"，真实原因在 cause——裸 message
        // 落会话不可诊断）；非 Error 输入 String 兜底
        // cr-1477：空产出兜底——error 为空串时此前被 result 构造的
        // falsy 吞字段，error 收束无 errorMessage（前端 errText
        // 归 undefined）。describeError 空输入已语义化，此为双保险。
        error = describeError(err) || '（未知错误——异常无文本）';
      }
    }

    // D3 收束封口：settle 判定已过——此后到 run() finally 删队列之间
    // （transform-run waterfall + after-run emit 的异步窗口）迟到的
    // steer() 返回 false，ac-conversation 回落 next-run（消息入账一次、
    // 不丢不重）。此前窗口内 steer() 仍 true → 入账+ack 已注入 → 队列
    // 连消息一并删除，本轮永不消费。
    if (steerQueue) steerQueue.sealed = true;
    // cr-1946：封口未消费的 steer 转投（收束点版本——与 ac-conversation 的「steer 落空转
    // turnQueue」cr-627 同一语义）。一步即收束的 run（submit / max-steps 截断 / 模型自然停）
    // 没有下一个模型步来消费 SteerQueue 里的注入：此前随 run() finally 的 dropped 只发
    // 观测事件、零订阅方——消息既未落账也未重投 = 黑洞（真机 2026-12-22 19:49：inbound 结束
    // 通知 steer 进归档整理轮，整理轮 submit 即停 → 通知永不见天日）。转投条件 = 本 run 起跑
    // 之后受理的注入（arrival ≥ startedAt——上代残留不在本轮转投面）；emit 同步，壳侧订阅
    // 面走 receiveEnvelope 常规路径（plan=run 起新 run / busy 落 turnQueue——与实时投递同构，
    // 不自造队列）。消息已由壳侧预写在 inbox durable（cr-1630），重投面 receiveEnvelope 按
    // requestId 幂等（ack.fresh=false → deduped）——转投只补「消费点」不补「到达点」。
    const leftover = (steerQueue?.items.splice(0) ?? []).map((s) => ({
      // 与 loop/inject-consumed 同一载荷形状（meta.requestId = 到达键，订阅方按它对账 inbox durable）
      message: s.message,
      meta: { ...(s.requestId !== undefined ? { requestId: s.requestId } : {}), ...(s.sender !== undefined ? { sender: s.sender } : {}), ...(s.source !== undefined ? { source: s.source } : {}) },
    }));
    if (leftover.length > 0) {
      this.ctx.emit('loop/steer-leftover', request.agent, request.conversationId, request.runId, leftover);
    }

    // cr-1775：run 实际路由 provider——末个模型步的路由名；无模型步（起跑前中断）
    // 回落请求显式 provider（与 model 同为 run-end 行的归属键）
    const provider = routed ?? request.provider;
    const result: LoopRunResult = {
      steps,
      // 提交正文取代末步旁白（cr-1918）：显式产出即终稿——同步附带的说明文本
      // 是过程叙述，不混进交付物。cr-1949：登记型（缺省）同样取代——终稿行 = 交付正文
      //（消费方读的那份）；模型提交后说的收束语 / 补充住 step/content 行（账本可见、UI 可读），
      // 不冒充交付物。此前 stop:false 不取代是为「末步旁白即终稿」留的口子，缺省翻转后那是主流形态
      text: submission !== undefined ? submission.result : steps.at(-1)?.text ?? '',

      // run 墙钟耗时（cr-772）：终稿行 runMs 的取源——历史链栏耗时锚
      wallMs: Date.now() - startedAt,
      finish,
      ...(error ? { error } : {}),
      ...(interruptReason ? { interruptReason } : {}),
      usage: usage ?? { prompt: 0, completion: 0, promptAccumulated: 0, steps: 0 },
      ...(provider !== undefined ? { provider } : {}),
      ...(submission !== undefined ? { submission } : {}),
      // 投递槽回声（cr-1931）：契约原样给账本；载体缺席 = via 指名 ∧ 无提交 ∧ 载体在本 run 不可达。
      // cr-1936：可达按**面上下文发现步**判，不按 request.tools 直读——tc-programmatic 下请求面
      // 收窄到入口集 ['run_code']，载体经 SDK 子调用（tools.session_digest）可达，request.tools
      // 不含它不是缺席（归档整理轮真机实证：carrierAbsent 误标）。真缺席 = 行未装 / 行集没收窄到 /
      // run 门控谓词不发现。
      ...(request.deliverable !== undefined ? { deliverable: request.deliverable } : {}),
      ...(submission === undefined && !carrierReachable ? { carrierAbsent: true } : {}),
    };
    const payload: LoopRunTransform = { request, result };
    // transform-run 终值（seam 语义见 events.ts 目录）
    const final = await this.ctx.waterfall('loop/transform-run', payload, async () => payload.result);
    this.logRunSettlement(request, final, startedAt);
    this.ctx.emit('loop/after-run', request, final);
    return final;
  }

  /**
   * run 收束日志（M18 调试可见性：步数/耗时/用量/缓存/终态一目了然）。
   * in/out = 累加轨（全部步输入/输出之和）；cache = 缓存命中率
   * （hit/(hit+miss) 的 token 口径，无缓存数据时 '-'）
   */
  private logRunSettlement(request: LoopRunRequest, final: LoopRunResult, startedAt: number): void {
    const hit = final.usage.cacheHit ?? 0;
    const miss = final.usage.cacheMiss ?? 0;
    const cacheRate = hit + miss > 0 ? `${((hit / (hit + miss)) * 100).toFixed(1)}%` : '-';
    // API 速率（token/秒，输出口径）：completion ÷ API 流时间累加（elapsedMs
    // 口径见 dispatch 注释——工具执行/编排不计入）。不用 total：prompt 随
    // 上下文单调膨胀，Σtotal/Σms 持续虚高（反映上下文膨胀而非吞吐）。
    // 无计时数据的旧链路 = '-'。
    const apiMs = final.usage.elapsedMs;
    const tps = apiMs
      ? (final.usage.completion / apiMs * 1000).toFixed(1) + 't/s'
      : '-';
    this.ctx.logger.info(
      '[loop] run 收束 agent=%C conv=%C finish=%C steps=%C elapsed=%Cms in=%C out=%C total=%C cache=%C(hit=%C/miss=%C) tps=%C',
      request.agent ?? '(直连)',
      request.conversationId ?? request.agent ?? '-',
      final.finish,
      String(final.steps.length),
      String(Date.now() - startedAt),
      String(final.usage.promptAccumulated),
      String(final.usage.completion),
      String(final.usage.totalAccumulated ?? final.usage.promptAccumulated + final.usage.completion),
      cacheRate,
      String(hit),
      String(miss),
      tps,
    );
  }

  /**
   * 步 → assistant wire 消息（tool_calls 原样映射）。
   * thinking 回放（cr-98）：reasoning + thinkingSignature 透传——Anthropic
   * 协议适配层（toAnthropicMessages）据此重建 thinking 块，其余协议忽略。
   */
  private assistantOf(step: LoopStepRecord): LlmMessage {
    return {
      role: 'assistant',
      content: step.text,
      ...(step.reasoning ? { reasoning: step.reasoning } : {}),
      ...(step.thinkingSignature ? { thinkingSignature: step.thinkingSignature } : {}),
      ...(step.toolCalls.length > 0
        ? {
            tool_calls: step.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function' as const,
              function: { name: tc.name, arguments: tc.arguments },
              // 中性签名位（cr-443 Gemini thoughtSignature；Anthropic 走消息级
              // thinkingSignature）：Gemini 库 toGeminiContents 读本键回传
              ...(tc.signature ? { signature: tc.signature } : {}),
            })),
          }
        : {}),
    };
  }

  /** 单步：before-step waterfall（可改写本步消息）→ llm.chat → transform-step → after-step emit */
  private async step(

    request: LoopRunRequest,

    index: number,

    messages: LlmMessage[],

    specs: LlmToolSpec[] | undefined,

    steerQueue: SteerQueue | undefined,

  ): Promise<LoopStepRecord> {
    // conversationId 随步载体出生（2026-09-05 /name 手势注入需要会话键解析
    // singles 工作区技能——M25 §3.1 同款"真实需要出生"原则）
    const stepCall: LoopStepCall = { agent: request.agent, messages, conversationId: request.conversationId };
    // 信封子集（M13 载荷增强）：step/delta 级事件与 llm 调用共用，
    // WS 桥接按它过滤后台会话（source='event' 的流式输出不广播）。
    // runId/stepId（2026-09-24 身份贯通）：前端 delta 帧按键直达步载体
    const stepId = `${request.runId}:${index}`;
    const envelope = {
      runId: request.runId,
      stepId,
      conversationId: request.conversationId,
      sender: request.sender,
      source: request.source,
    };
    const record = await this.ctx.waterfall('loop/before-step', stepCall, async () => {

      // 【本步消费 run 级驻留注入（bade5362 实测反馈修复）】before-step 住户

      // （如 ac-skill injectDurable 入队）刚跑完——队内如有驻留材料，立刻进

      // 本步消息与工作数组（旧实现只入队、等下一边界消费 = 晚一步可见，

      // 实测模型在下一步 reasoning 里困惑「正文到底在不在」并浪费一次核查）。

      // 双写：stepCall.messages（本步请求）+ messages（工作数组——后续步继承）。

      const pendingDurable = steerQueue !== undefined ? steerQueue.durable.splice(0) : undefined;

      if (pendingDurable !== undefined && pendingDurable.length > 0) {

        // cr-1101 live 对齐续记:durable 注入同口径(烘焙 passthrough——裸文也包)
        const wrappedDurable = pendingDurable.map((m) => ({ ...m.message, content: m.message.role === 'user' ? wrapSystemReminder(m.message.content) : m.message.content }));

        stepCall.messages = [...stepCall.messages, ...wrappedDurable];

        messages.push(...wrappedDurable);

        // cr-1251 消费点发射：durable 注入实际进本步请求的瞬间（此前无通知

        // ——落账靠收束兜底倒挂到 run 尾）。

        this.ctx.emit('loop/inject-consumed', request.agent, request.conversationId, request.runId, pendingDurable.map((m) => ({ message: m.message, meta: { injectSource: 'durable', ...(m.meta ?? {}), replay: m.meta?.replay ?? 'wrapper' as const } })));

      }

      // step 开始通知（before-step 通过后、llm.chat 前；载荷 = 实际送入模型的消息）

      this.ctx.emit('loop/step-started', request.agent, index, stepCall.messages, envelope);
      const res = await this.ctx.llm.chat({
        ...(request.provider ? { provider: request.provider } : {}),
        model: request.model,
        messages: stepCall.messages,
        ...(specs ? { tools: specs } : {}),
        // 中断透传（C3）：signal 直达传输层（fetch abort），否则用户中断
        // /子代理超时只在步边界生效——当前步 LLM 请求照跑完整轮（token
        // 照扣、会话门不释放）。契约字段早已就位，纯接线遗漏。
        ...(request.signal ? { signal: request.signal } : {}),
        // 采样参数透传（M15：per-Agent 调参；键集由 ac-agents 白名单过滤）
        ...(request.llmParams ? request.llmParams : {}),
        meta: {
          agent: request.agent,
          conversationId: request.conversationId,
          sender: request.sender,
          source: request.source,
          // 身份贯通：delta-* 帧按键路由（dispatch 剥离，不进 provider body）
          runId: request.runId,
          stepId,
        },
      });
      return {
        index,
        // 步身份键（身份贯通）：与 envelope.stepId 同值——after-step 事件
        // 与 journal 落盘（SessionStepRecord.stepId）透传
        stepId,
        text: res.text,
        ...(res.reasoning ? { reasoning: res.reasoning } : {}),
        // 中止/错误步保真（cr-766 / cr-1042）：aborted 标记 + 失败原因 +
        // 相位时长透传——不完整步的部分聚合照常入档（textMs/reasoningMs
        // 均以最后片时刻收口）
        ...(res.aborted ? { aborted: true } : {}),
        ...(res.streamError !== undefined ? { streamError: res.streamError } : {}),
        toolCalls: res.toolCalls ?? [],
        toolResults: [] as LoopStepRecord['toolResults'],
        ...(res.textBeforeTools !== undefined ? { textBeforeTools: res.textBeforeTools } : {}),
        ...(res.reasoningMs !== undefined ? { reasoningMs: res.reasoningMs } : {}),
        ...(res.textMs !== undefined ? { textMs: res.textMs } : {}),
        ...(res.thinkingSignature !== undefined ? { thinkingSignature: res.thinkingSignature } : {}),
        ...(res.elapsedMs !== undefined ? { elapsedMs: res.elapsedMs } : {}),
        ...(res.usage ? { usage: res.usage } : {}),
        ...(res.provider ? { provider: res.provider } : {}),
        ...(res.stopReason ? { stopReason: res.stopReason } : {}),
      } satisfies LoopStepRecord;
    });
    // transform-step 终值（seam 语义见 events.ts 目录）：入档与通知均为变换后值
    const transform: LoopStepTransform = { agent: request.agent, step: record };
    const finalStep = await this.ctx.waterfall('loop/transform-step', transform, async () => transform.step);
    // 步级时序锚（2026-09-02 顺序反馈）：transform 可替换对象——ts 在变换后
    // 盖章（变换器不关心、也无需保留）；落盘行 steps[].ts 据此恢复中途插行的渲染序
    if (finalStep.ts === undefined) finalStep.ts = Date.now();
    this.ctx.emit('loop/after-step', request.agent, finalStep, envelope);
    return finalStep;
  }

  /**
   * 载体在本 run 可达吗（cr-1936 投递槽缺席判定——缺席 = 「面里根本没有载体」，不是「直调面没有」；
   * cr-1939：run() 开头判一次、与请求面同快照，收尾不重算）：

   *   · 请求面缺省 = 全部注册面 → 注册面有 via 即可达；
   *   · 请求面含 via → 可达；延迟面含 via（cr-1951 invoke 路由——载体不进 tools 数组但按名可达）→ 可达；
   *   · **程序化合成面**（请求面恰为模式入口集，isModeToolFace）：载体经 SDK 子调用 tools.<via>
   *     可达——按 SDK 投影源判（resolveEffectiveTools：入口外可发现者进投影，含会话快照收窄），
   *     request.tools 不含它不是缺席（归档整理轮真机实证）；
   *   · 其余显式请求面不含 via → 缺席（行未装 / 行集没收窄到 / 门控不发现——直调面无它就是没有）。
   */
  private carrierReachable(request: LoopRunRequest): boolean {
    const via = request.deliverable?.via;
    if (via === undefined) return true;
    if (request.tools === undefined) return this.ctx.tools.list().some((t) => t.name === via);
    if (request.tools.includes(via)) return true;
    if (request.deferred?.includes(via)) return true;
    const modeNames = this.ctx.tools.list().filter((t) => t.modeEntry !== undefined).map((t) => t.name);
    if (!isModeToolFace(request.tools, modeNames)) return false;
    return resolveEffectiveTools(this.ctx, request.agent, request.conversationId, request).some((t) => t.name === via);
  }

  /**
   * 工具名清单 → LlmToolSpec[]（normalizeToolSpecs 规范化：字典序，
   * 与注册/装卸时序解耦——M21/D4；cr-1819 起函数体经压缩投影——模型面 =
   * 摘要 + 参数首分句，用法全文按需 help 工具取）。cr-1933：压缩带前置条件
   * ——该面有全文取回通道才压（disclosureFor：tc-programmatic 内置 tools.help /
   * tc-base 需 help ∈ 面），否则全文（此前无条件压缩，loop 里 disclosure 恒缺省 {}）。
   */
  private toolSpecs(request: LoopRunRequest): LlmToolSpec[] | undefined {
    const all = this.ctx.tools.list();
    const specs = normalizeToolSpecs(all, request.tools, disclosureFor(request.tools, resolveToolMode(this.ctx, request.agent, request.conversationId), all.map((t) => t.name)));
    if (specs.length === 0) return undefined;
    return specs;
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** ReAct 循环服务（ac-agent-loop 提供；边界事件见本包 ./events.ts） */
    agentLoop: AgentLoopService;
  }
}
