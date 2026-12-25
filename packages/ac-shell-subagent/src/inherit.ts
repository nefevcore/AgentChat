// ============================================================
// inherit.ts —— spawn 继承判据单源（cr-856 症状三收敛 → cr-1396 E2 收窄）
//
// 铸子路径退役后本文件只剩纯函数：spawn tools 参数的词形归一与求解
//（spawn ⊆ 父授权投影，cr-616/762/763 拒绝词；cr-1965 起行 id 与工具名
// 并列、{exclude} 减法）、继承路径的工具面、会话设置继承面
//（conv-settings → 子快照字段）。子 config 的物化合成（spawnChildConfigOf）
// 随子壳进程退役——同壳任务的配置快照直接写 sessions/<uuid>/session.json
//（conv.writeSessionSnapshot），run 装配经 conv.effectiveConfigOf 收窄。
// cr-1969：同壳委托链深度（spawnChainDepth——闸与指引段同一算法）与深度文案
//（subagentGuidanceText）也住此（文件名「继承」已不覆盖全部——不改名，记档）。
// ============================================================

/** spawn tools 参数归一形（cr-1965，与 AgentConfig.rows 同词法）：include = 点名清单；exclude = 减法表 */
export interface SpawnToolSpec {
  include?: string[];
  exclude?: string[];
}

/** 工具参数归一：缺省 / 非数组非对象 → undefined（继承路径）；数组 → {include}；对象只收数组键 */
export function spawnToolsOf(raw: unknown): SpawnToolSpec | undefined {
  if (Array.isArray(raw)) return { include: raw.map(String) };
  if (raw === null || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    ...(Array.isArray(r.include) ? { include: r.include.map(String) } : {}),
    ...(Array.isArray(r.exclude) ? { exclude: r.exclude.map(String) } : {}),
  };
}

/** 投递载体工具名：任务 / 子 Agent 会话的 deliverable 按会话身份派生（driveRun，via 恒 submit）——
 *  载体随契约不随点名清单（cr-2012；与 run_code 入口不吃行集收窄同理，cr-1930）。首信【回传约定】
 *  无条件要求经 submit 交付，点名清单（executor 角色 tools / 显式 tools）漏写它时此前整份回执标
 *  「无提交面」——而 ac-submit 设想的良定义降级只有「Agent 不装本行」一种。 */
export const DELIVERY_CARRIER = 'submit';

/** 父面判据集（服务侧按父配置 / 壳活行集现算，注入 filterSpawnTools） */
export interface SpawnToolParent {
  /** 父可分派的行 id：父 rows ∪ 已装行 ∩ 壳活装配行集——行 id 词形的合法域 */
  rowIds: ReadonlySet<string>;
  /** 父面工具名：父行 id 展开工具名 ∪ 父 rows 点名的工具名——工具名词形的合法域 */
  toolNames: ReadonlySet<string>;
  /** include 侧恒拒词：run-code 行及其工具名（子域程序化形态收窄全部授予——cr-763）。subagent 行不在恒拒面（cr-1969：递归由 maxDepth 闸治理，不再靠结构上不给） */
  forbidden: ReadonlySet<string>;
  /** 行 id → 工具名（exclude 展开用；索引无键 = undefined → 行词原样透传） */
  rowTools: Readonly<Record<string, string[] | undefined>>;
  /** 继承基准：父能力行集原样（run-code 保留，cr-1920；cr-1969 起不减 subagent 行——闸归位后子面可见 spawn_subagent）；include 缺席时的起点 */
  inheritBase: string[];
  /** 投递载体（cr-2012）：include 路径求解后补授予——授予非空 ∧ 载体行在父面（rowIds）∧ 未被 exclude ∧ 清单未含。
   *  继承路径不补（inheritBase 本含载体行 id）；缺席 = 不补（纯库调用方自决） */
  carrier?: string;
}

/**
 * spawn 工具面求解（spawn ⊆ 父授权投影）：
 *   · include 逐词校验：行 id ∈ 父行集 ∨ 工具名 ∈ 父面；恒拒词 / 未命中词 / 越权词皆拒（rejected 回报）；
 *   · include 缺席 = 继承基准（inheritBase——继承路径不减法形态的工具面）；
 *   · exclude 逐词校验（防幻觉词；恒拒词可减——减法只收窄不扩面）后展开到工具名再做差：
 *     工具名词形直接减；行 id 只在**被 exclude 触及**时才展开为剩余工具名——未触及的行保留行 id
 *     （懒注册行〔cr-1114〕读时展开仍能拿到后注册的工具；快照形态与无 exclude 时一致）。
 *   · 投递载体补授予（cr-2012，parent.carrier 在场时）：include 路径求解后授予非空 ∧ 载体在父面 ∧
 *     未被 exclude ∧ 清单未含 → 追加到末尾。显式 exclude 是「明确不要」的退出开关；空授予（纯推理子）
 *     不补——零工具承诺连载体也不给，交付就是终稿文本。
 * 词面 = 父壳活装配行集（cr-1022 批4：bootShell 注入——静态目录不查）。
 */
export function filterSpawnTools(spec: SpawnToolSpec | undefined, parent: SpawnToolParent): { granted: string[]; rejected: string[] } {
  const base: string[] = [];
  const rejected: string[] = [];
  if (spec?.include === undefined) {
    base.push(...parent.inheritBase);
  } else {
    for (const token of spec.include) {
      if (parent.forbidden.has(token) || !(parent.rowIds.has(token) || parent.toolNames.has(token))) rejected.push(token);
      else base.push(token);
    }
  }
  const excludeTokens: string[] = [];
  for (const token of spec?.exclude ?? []) {
    if (parent.rowIds.has(token) || parent.toolNames.has(token)) excludeTokens.push(token);
    else rejected.push(token);
  }
  const excluded = new Set(excludeTokens.flatMap((token) => parent.rowTools[token] ?? [token]));
  const granted = base.flatMap((token) => {
    const names = parent.rowTools[token];
    if (names === undefined) return excluded.has(token) ? [] : [token]; // 工具名词形：直接减
    return names.some((n) => excluded.has(n)) ? names.filter((n) => !excluded.has(n)) : [token]; // 行 id：被触及才展开
  });
  const carrier = parent.carrier;
  if (carrier !== undefined && spec?.include !== undefined && granted.length > 0
    && parent.rowIds.has(carrier) && !excluded.has(carrier) && !granted.includes(carrier)) granted.push(carrier);
  return { granted, rejected };
}

/**
 * 继承路径的工具面（cr-1920：spawn 未传 tools）：父行集原样去重保序，**run-code
 * 保留**——工具调用模式是父 Agent 的形态属性，子按父模式继承：父 tc-programmatic
 * → 子 tc-programmatic（run_code 是入口，SDK 投影经会话快照 toolFaceOf 收窄到本
 * 清单）；父 tc-base → 子 tc-base（run_code 不进 LLM 面，清单留着语义正确）。
 * 此前继承路径不物化 tools 快照——子 = 父全量（subagent / run_code 可见，调用才被拒），
 * 且每步白背 ~9k 工具 schema。cr-1969：subagent 行不再从继承面减掉——递归由
 * spawnInProcess 入口的 maxDepth 闸治理（此前「子面无 spawn」让闸对同壳形态形同虚设）。
 */
export function inheritSpawnTools(parentRowIds: Iterable<string>): string[] {
  return [...new Set([...parentRowIds])];
}

/** 同壳任务会话快照（session.json）里与递归闸相关的字段——只声明消费面 */
export interface SpawnChainLink {
  origin?: unknown;
  replyConversation?: unknown;
}

/**
 * 同壳委托链深度（cr-1969 递归闸的单源；指引段按同一结果出文案）：本会话若是
 * 同壳任务（origin='subagent'）且带 replyConversation（父会话键），父会话再判——
 * 逐级到 origin≠subagent 的会话（user / task / direct）止。返回链上 subagent 会话数
 * （顶层 = 0）。readLink 读不到（会话键缺席 / 快照无）= 链断，按当前深度止。
 * guard 上限防坏数据成环（同壳形态 Agent 恒等，端点查重无意义——有限深度即有限链）。
 */
export function spawnChainDepth(readLink: (conversationId: string) => SpawnChainLink | undefined, conversationId: string | undefined): number {
  let depth = 0;
  let cursor = conversationId;
  for (let guard = 0; cursor !== undefined && guard < 16; guard++) {
    const link = readLink(cursor);
    if (link === undefined || link.origin !== 'subagent') break;
    depth++;
    cursor = typeof link.replyConversation === 'string' && link.replyConversation !== '' ? link.replyConversation : undefined;
  }
  return depth;
}

/**
 * 派发纪律正文（cr-1963 按任务类别分级 → cr-1993 改正向触发优先）：此前通篇是
 * 「不派 / 不起 / 以…为界」的约束清单，lead 读到的多是何时不该派——现在先说何时该派
 * 与收益（上下文隔离 / 并行 / 独立视角），再说怎么派、并行度与边界、生命周期。
 * 单源：GUIDELINES_SUBAGENT 段两形态（tc-base / tc-programmatic）同一正文——调用形态词
 * 以 {工具名} 占位，由 subagentGuidanceText 按模式拼（tools. 前缀 = SDK 调用形态）；
 * 此前程序化形态靠 ac-run-code-core 的 SDK 版复写一份再特判去重（cr-1963），cr-1992 随
 * 引导归位撤除。不写死并发数字（KV 纪律：额度按连接在池里配置，模型经 {list_models} 现查）。
 * cr-2008：任务数上限（settings.subagent.maxConcurrent → 达限 spawn 报 busy）退役——限错了
 * 对象，并发的真实约束是提供商 / 账号的模型并发额度；超额由 LlmService 按连接排队，不拒。
 */
export const SUBAGENT_DISPATCH_GUIDANCE = '子 Agent 委派：{spawn_subagent} 派出独立子任务——子 Agent 是全新独立会话（看不到你的会话、不接触任何接收方），它的探索过程不占你的上下文，只把终稿回投给你。该派的场合：广度调研（多来源 / 多候选并行摸底）、独立验证或评审（换一双眼睛复核你的方案或产出）、与主线无关的实现或实验（给它独立工作区或明确的文件边界）、任何「自包含、产出可文件化、你只需结论」的子链——判断标准：结果只需回传结论、过程会撑大你的上下文，就该派；小到读几个文件、小范围搜索直接 read/glob/grep 更快，不起子 Agent。怎么派：task 自包含（子 Agent 看不到你的会话——把目标与必要背景完整写进去，一段话即可，不必搬运会话）；人设 / 输出约束进 system（或 executor 按名取 <available_executors> 角色）；任务书四要素（目标 / 输出格式 / 边界 / 完成判据）经 brief 结构化给出；长产出（报告 / 清单 / 多文件分析）要求写入工作区文件、回复只报路径 + 要点（长回复走回传会被截断）。不带 wait_time 即转后台，完成终稿自动回投发起会话——派出后继续推进不依赖它的工作，不要干等；{subagents} 用小 timeout_s 短查（拿到 pending 即收手转做其他工作）。并行度与边界：相互独立的子任务可并行派出，并行数按模型连接的并发额度拿捏——额度在提供商 / 账号侧（{list_models} 列各连接的 max / 在途 / 排队；低额度的连接少派，高额度的可多派），超出的子任务不失败、只是排队等名额（不会更快）；任务书边界互斥防重复劳动与遗漏；写类任务同一时刻只让一个执行者写同一工作区（需并行写则各自独立工作区）；一条依赖链整体交给同一个子 Agent 串行做完——不要按步拆成多次派发，也不要因为「后面还有一步」就自己做。生命周期：补充指示 / 追问续聊既有子 Agent（保留上下文，优先续用而非新开）；跑偏的 {stop_subagent} 及时止损、不再需要的 delete；子 Agent 的回复只回给你——它不能替你向用户或其他 Agent 转达 / 推送，要发消息你自己用 send_agent / send_group。审查 / 评审类任务先报发现（按严重度排序、带文件行号），无发现时明说并报残余风险，再给综述。有 <available_executors> 时优先按角色委派（executor 参数——角色为底，system / tools / model 显式传入即替代）；同类任务手写 system ≥ 2 次可 {define_executor} 固化成角色，不再需要的 {forget_executor} 删除。';

/**
 * 指引段的深度文案（cr-1969；与闸同一深度算法 spawnChainDepth——文案是前置告知，闸是硬保障）：
 *   · depth 0 且 maxDepth 1（缺省）：派发纪律全文（顶层派一层、子不可再派——正文已自足）；
 *   · depth 0 且 maxDepth ≥ 2：全文 + 「子可再委派」提示（任务书该说清能否继续拆分）；
 *   · depth ≥ maxDepth（子，到底）：**替换**为「不可再派」——到底的子不需要派发纪律全文；
 *   · 0 < depth < maxDepth（子，未到底）：全文 + 层数提示（每层扇出放大 token）。
 * sdk = 程序化互斥形态（调用形态词带 tools. 前缀）；两形态同一正文（cr-1992 并源）。
 */
export function subagentGuidanceText(depth: number, maxDepth: number, sdk = false): string {
  const c = (name: string): string => (sdk ? 'tools.' + name : name);
  if (depth >= maxDepth) {
    return '你处于委托链第 ' + depth + ' 层（上限 ' + maxDepth + '），不可再派子 Agent——' + c('spawn_subagent') + ' 对本会话不可用：任务需要拆分时自己做，或在产出中说明哪部分适合独立派发。';
  }
  const tail = depth === 0
    ? (maxDepth >= 2 ? ' 子 Agent 可再委派（深度上限 ' + maxDepth + '）——派给子的任务书应说明它是否可以继续拆分。' : '')
    : ' 你处于委托链第 ' + depth + ' 层，可再委派至第 ' + maxDepth + ' 层；每层扇出都放大 token，只在确有并行收益时拆。';
  return SUBAGENT_DISPATCH_GUIDANCE.replace(/\{(\w+)\}/g, (_m, name: string) => c(name)) + tail;
}

/**
 * 会话设置继承面（cr-953 结构化换轨——tags 退役；cr-1082 access 臂退役；
 * cr-1092 grants 轴退役）：发起会话 conv-settings 覆盖值 → 子 config
 * 结构化字段。新增设置键的继承面在此登记。access 不继承（轴退役——子档位 = 沙箱常量，full 经父的
 * 门）。tc-* 不继承：交互形态非授权——子形态由装配结构化合成（cr-1920 修订：继承路径
 * 下子的工具调用模式跟随父生效模式——见 spawnInProcess 快照 toolMode；此处不读会话覆盖）。
 * browserTier → levels.browser（取高者——父级更高时保父）。issueSubmit
 * 已随 issue 功能退役（cr-1794），无结构化继承面。
 */
export function convInheritOf(
  settings: Record<string, string>,
): { browserLevel?: 'observe' | 'manipulate' | 'inject'; approval?: ApprovalSetting } {
  const BROWSER_ORDER = { observe: 0, manipulate: 1, inject: 2 } as const;
  const browserLevel = settings.browserTier === 'observe' || settings.browserTier === 'manipulate' || settings.browserTier === 'inject'
    ? settings.browserTier
    : undefined;
  // 审批继承（cr-1393 用户裁决「对齐发起会话权限」）：发起会话的 approval
  // 固化进子快照——子任务的 ask 裁决按**发起会话**的意愿，不按 Agent 层
  // 预授权（此前 effective(uuid) 恒 {} 直落 Agent 层 allow，无人子任务拿到
  // 父的预授权——tester 二测 F1 真因）。合法值白名单与 conv-settings 契约同。
  const approval = settings.approval;
  return {
    ...(browserLevel !== undefined ? { browserLevel } : {}),
    ...(approval === 'allow-sandbox' || approval === 'allow-full' || approval === 'ask' || approval === 'deny' || approval === 'allow'
      ? { approval }
      : {}),
  };
}

/** 审批设置合法值（与 ac-conv-settings 契约 approval 键同词表） */
export type ApprovalSetting = 'allow-sandbox' | 'allow-full' | 'ask' | 'deny' | 'allow';
