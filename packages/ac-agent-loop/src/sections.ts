// ============================================================
// ac-agent-loop/src/sections.ts —— system prompt 段注册契约
//
// PromptSection 注册制：system prompt 的次序从控制流挪进数据（排序键）。贡献方
// 注册具名段，agent-loop 在 run() 入口按 (order, name) 升序组装——排序确定性 =
// 字节确定性（KV cache 前缀稳定）。
//
// 动态注册：name 开放任意非空串、order 贡献方自报，无词表审批。两条边界：
//   · order ∈ [0, 900)：900+ 为会话动态收尾区（CONVERSATION 核心保留）——会话
//     动态量居尾，其前静态段的 KV 前缀不被会话切换打死。每 run 动态量（日期、
//     环境变化）不进 system（before-run 消息流注入——KV 纪律）。
//   · SECTION_ORDER 是核心行共用惯例表（单源防魔法数字漂移），不构成注册
//     白名单；生态段建议落 300-899 惯例带（指引 300-499 / 扩展 500+）。
//
// 认知信息分层：身份（0-99）→ 词汇（100-199 聚簇）→ 世界模型（200-299）→
// 行为指令（300-499）→ 参考材料（450+，字典式投影不吃 primacy 红利）→
// 会话动态（900+）。判据正本：
// docs/design/platform/prompt-section-ecosystem-fix.md §8。
// 位号不回收不复用（存量快照读面墓碑见 ac-shell-conversation/src/prefix-snapshot.ts）。
//
// 不引入：complete 排他段、变量插值、PromptContext 快照化。
// ============================================================
import type { LoopRunRequest } from './contract.ts';

/** 核心段惯例位分配表（惯例而非白名单：核心行单源引用防魔法数字，
 * 不约束生态段注册。语义分组：身份（0-99）→ 词汇（100-199）→ 世界模型（200-299）
 * → 行为指令（300-499）→ 参考材料（450+）→ 会话动态（900+）。 */
export const SECTION_ORDER = {
  // 注：SUBAGENT_CONTEXT（15）住身份层——标记判据见 ac-persona 注释
  CALLER: 0, // request.system 初始值（调用方前缀——物化快照段名，无注册方）
  PERSONA: 10, // <persona> 人设块
  SUBAGENT_CONTEXT: 15, // <subagent-context> 子 Agent 身份语境（ac-persona 按标记注入）
  MEMORY: 20, // 记忆静态指引
  REFERENCE_FS: 110, // [引用约定] @路径（ac-fs-tools）
  REFERENCE_AGENT: 114, // @名称引用（ac-messaging-tools）——组内 4 间隔留插入位
  REFERENCE_SESSION: 118, // #会话引用（位保留——无 owner 段）
  TERMINOLOGY: 122, // 术语约定（词汇层聚簇：110/114/118/122 连续成链）
  ENV_WORKDIR: 200, // [工作目录] + [Agent 私有工作区] + [路径穿透白名单]（注册方 ac-shell-conversation）
  ENV_PLATFORM: 205, // [平台环境]（AgentChat 平台身份，静态段——ac-agent-loop）
  // 210 空（原 [宿主环境]——cr-2131 并入 GUIDELINES_SHELL：宿主事实只有命令运行面）
  ENV_APPROVAL: 215, // [审批档位]（本会话生效的审批档位 / 裁决层 / 人可达——按会话现算，ac-permission-gate）
  ENV_MODEL: 220, // [模型能力]
  GUIDELINES_FS: 300, // 指引：文件操作
  GUIDELINES_SHELL: 310, // 指引：命令执行
  GUIDELINES_RESTART: 312, // 指引：安全重启（restart_shell / restart_host 判据与时序，ac-shell-rows restart 行）
  GUIDELINES_JOBS: 320, // 指引：后台任务
  GUIDELINES_WEB: 330, // 指引：网络结果防注入
  GUIDELINES_SECURITY: 331, // 指引：安全边界（外部数据 + 密钥保护；横向防御，ac-agent-loop）
  GUIDELINES_COLLAB: 350, // 指引：多Agent协作 + 群聊协作
  GROUP_CONTRACT: 355, // 群聊行为契约（纯行为规则静态化——群身份单源 CONVERSATION）
  DIRECT_IM_CONTRACT: 356, // 1v1 直答 IM 契约（send_agent(user) 主动通报教育——双轨并存）
  GUIDELINES_TIMER: 360, // 指引：主动安排（远程段；快照 singles 亦注入；哑触发层心智）
  GUIDELINES_SCHEDULE: 362, // 指引：用户日程声明（远程段；ac-schedule-row schedule-face——门禁/归因参照，cr-2142）
  GUIDELINES_ASK: 370, // 指引：不可逆操作前询问
  GUIDELINES_PANEL: 372, // 指引：面板选型（show_form / ask_questions；作答三态语义，ac-panel 行）
  GUIDELINES_SUBAGENT: 380, // 指引：并行子任务
  GUIDELINES_SUBMIT: 382, // 指引：显式提交（任务会话 submit 收束；ac-submit 骨架行）
  GUIDELINES_GOAL: 390, // 指引：目标与待办（goal）
  GUIDELINES_TODO: 391, // 指引：目标与待办（todo）
  GUIDELINES_DIGEST: 393, // 指引：阶段收口即压缩（session_digest 时机 / 压前落盘 / 单 run 只压一次，ac-shell-rows session-digest 行；cr-2175）
  GUIDELINES_PTC: 395, // 指引：程序化纪律（run_code 书写纪律，ac-run-code——与 PTC_SDK 参考块分离）
  CONDUCT: 410, // 专业客观
  PTC_SDK: 450, // run_code SDK 投影（位于参考材料带——数 KB 投影不吃 primacy 红利）
  CONVERSATION: 900, // 对话信息块（会话动态；system 绝对收尾段）
} as const;

/** 核心段名（SECTION_ORDER 键；仅为惯例表类型，注册面见 SectionName） */
export type CoreSectionName = keyof typeof SECTION_ORDER;

/** 会话动态收尾区下界（注册期硬边界：order ∈ [0, 900)——会话动态量居尾，生态段不得越过） */
export const DYNAMIC_ORDER_FLOOR = 900;

/** 900+ 动态区核心保留名的 owner 白名单（生态不得注册——防撞名后以任意
 * order 落入动态区语义；核心 owner 行不受限）。CONVERSATION 的壳侧承载 =
 * ac-shell-conversation。 */
const RESERVED_SECTION_OWNERS: Record<string, string | undefined> = {
  CONVERSATION: 'ac-shell-conversation',
};

/** 核心保留名集合（owner 白名单键面——注册面豁免 900 上界用） */
export const RESERVED_SECTION_NAMES: ReadonlySet<string> = new Set(Object.keys(RESERVED_SECTION_OWNERS));

/** 段名校验（注册入口唯一通道）：非空串；核心保留名仅限对应 owner。 */
export function validateSectionName(name: string, owner?: string): string {
  if (name === '' || name.trim() !== name) throw new Error('[prompt-section] 段名非法（空或首尾空白）: ' + JSON.stringify(name));
  const reservedOwner = RESERVED_SECTION_OWNERS[name];
  if (reservedOwner !== undefined && owner !== reservedOwner) {
    throw new Error('[prompt-section] 段名为 900+ 动态区核心保留名（仅 ' + reservedOwner + ' 可注册）: ' + name);
  }
  return name;
}

/** order 校验（注册入口唯一通道）：[0, 900)——生态段永不越过会话动态收尾区。
 * reserved=true（核心保留名 owner——CONVERSATION）豁免上界：其位由
 * SECTION_ORDER 惯例表单源（900），非生态自报。 */
export function validateSectionOrder(order: number, reserved = false): number {
  if (!Number.isInteger(order) || order < 0 || (!reserved && order >= DYNAMIC_ORDER_FLOOR)) {
    throw new Error(`[prompt-section] order 越界（须整数 ∈ [0, ${DYNAMIC_ORDER_FLOOR})）: ${order}`);
  }
  return order;
}

/** 核心段惯例位解析（核心行单源引用） */
export function sectionOrder(name: CoreSectionName): number {
  return SECTION_ORDER[name];
}

/**
 * 段位解析（注册入口唯一通道——本地段 registerPromptSection / 远程段宿主注册面
 * contribute 与壳消费面共用同一函数）：段名词形合法、非核心保留名
 * （owner = 保留名白名单判定；远程段不传 = 保留名一律拒）；显式 order 优先、
 * 缺省回落 SECTION_ORDER 惯例表；既非显式又非惯例名 / 越界 → throw，调用方决定
 * fail-loud 形态（注册 throw / 宿主 boot 期 throw / 壳 warn 拒装）。
 */
export function resolveSectionPlacement(name: string, order: number | undefined, owner?: string): number {
  validateSectionName(name, owner);
  const core: Record<string, number | undefined> = SECTION_ORDER;
  const resolved = order ?? core[name];
  if (resolved === undefined) {
    throw new Error('[prompt-section] 段位未声明且非核心惯例名（动态段须显式 order）: ' + name);
  }
  // 核心保留名 owner（CONVERSATION）豁免 900 上界（位在惯例表 900）——非 owner 已在上方被拒
  return validateSectionOrder(resolved, RESERVED_SECTION_NAMES.has(name));
}

/** 一条 system prompt 段贡献（注册输入）。text 为静态串或 per-run provider；
 * provider 返回空串 = 本 run 不贡献。KV 纪律：自报段 text 须 per-run 稳定；
 * 会话动态内容不进自报段（900+ 区或 context 行是正位）。 */
export interface SectionContribution {
  /** 段名（生态任意非空串，建议 行名-前缀 防撞；CONVERSATION 保留） */
  name: string;
  /** 段位（自报；[0,900)——按认知信息分层选位。核心惯例名（SECTION_ORDER 键）
   *  可缺省回落表值；动态段必填 */
  order?: number;
  /** 静态文本或 per-run 求值（门控/环境信息收集住此） */
  text: string | ((request: LoopRunRequest) => string);
  /** 自述（治理 UI / 诊断） */
  description?: string;
}

/** 段注册表条目（name 唯一性由注册方校验） */
export interface RegisteredSection {
  name: string;
  order: number;
  text: string | ((request: LoopRunRequest) => string);
  description?: string;
  owner: string;
}

/** 段清单读面条目（预览面）：求值后的段明细——owner = 注册行 id
 *（CALLER 前缀段与快照冻结段无 owner：null）。 */
export interface SectionView {
  name: string;
  order: number;
  owner: string | null;
  text: string;
}

/** 组装输入的最小段形状（物化快照段同形——text 恒静态串；注册面条目
 * RegisteredSection 结构兼容，两类输入共用组装纯函数）。 */
export interface AssembleSection {
  name: string;
  order: number;
  text: string | ((request: LoopRunRequest) => string);
  /** 注册面条目透传字段（组装面忽略——结构兼容 RegisteredSection） */
  owner?: string;
  description?: string;
}

/** 组装纯函数：(order, name) 升序 join，request.system 初始值作前缀。
 * 供 run() 入口与 previewSystemPrompt（含物化快照段）共用（同一事实源）。 */
export function assembleSystemPrompt(
  sections: Iterable<AssembleSection>,
  initial: string | undefined,
  request: LoopRunRequest,
): string | undefined {
  const parts: string[] = [];
  if (initial !== undefined && initial !== '') parts.push(initial);
  const sorted = [...sections].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const s of sorted) {
    const text = typeof s.text === 'function' ? s.text(request) : s.text;
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}