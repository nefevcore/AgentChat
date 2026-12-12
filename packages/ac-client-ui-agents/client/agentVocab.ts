// ============================================================
// client/agentVocab.ts —— Agent 档位词面单源（cr-1687 2026-12-10）
//
// tag 退役（cr-953 / cr-1082）后 AgentConfig 的档位面是结构化字段：
//   · toolMode        工具调用模式（cr-1049 开放词——核心两档之外由模式行注册）
//   · levels.browser  浏览器层级（observe ⊂ manipulate ⊂ inject）
// 表单抉择组与选中档说明用本词面（cr-1687 建立时列表行卡徽章共用——此前
// 两处各写一份，走散成「编辑器叫程序化、列表直接显示原词 tc-programmatic」；
// cr-1700 清单列只陈述身份，徽章函数随列表页形态退役）。开放词未收录时原词
// 显示（扩展档由模式行注册，面板不预知词表——不谎报、不丢弃）。
//
// 纯模块（零 vue / 零 rpc）：tests/agent-vocab.test.ts 直测。
// ============================================================

export interface ToolModeVocab {
  id: string;
  /** 抉择组段名 */
  label: string;
  /** 选中档说明（抉择组下方动态文案） */
  description: string;
}

/** 缺省档（AgentConfig.toolMode 缺席即此——存储不落键） */
export const DEFAULT_TOOL_MODE = 'tc-base';

/** 段序 = 约束由松到紧，缺省档在前 */
export const TOOL_MODES: readonly ToolModeVocab[] = [
  {
    id: 'tc-base',
    label: '标准',
    description: '模型逐个调用工具（每个工具独立 schema 直调）——缺省档。',
  },
  {
    id: 'tc-programmatic',
    label: '程序化',
    description: '工具面收窄为 run_code 单入口：模型写一段程序编排子调用，只有最终返回值回上下文（省 token）。需在「插件与装配」为本 Agent 装备提供该模式的行——未装备时运行回落标准档。',
  },
  {
    id: 'tc-none',
    label: '无工具',
    description: '纯聊天——不出任何工具 schema。',
  },
];

export function toolModeVocabOf(id: string | undefined): ToolModeVocab {
  const key = id || DEFAULT_TOOL_MODE;
  return TOOL_MODES.find((m) => m.id === key) ?? {
    id: key,
    label: key,
    description: '扩展档（由模式行注册）——运行时无入口工具则回落标准档。',
  };
}

/** 抉择组段表：内置三档 + 当前值保显（未收录的扩展档追加一段，选中态可见） */
export function toolModeItems(current: string): Array<{ id: string; label: string }> {
  const items = TOOL_MODES.map(({ id, label }) => ({ id, label }));
  return items.some((i) => i.id === current)
    ? items
    : [...items, { id: current, label: toolModeVocabOf(current).label }];
}

export interface BrowserLevelVocab {
  /** '' = 关闭 */
  id: string;
  label: string;
  description: string;
}

/** browser 行的行 id——levels.browser 存储归位的落点行（镜像 ac-agents-core
 *  patch-doc.ts 的 LEVELS_ROW_OF.browser；tests/agent-vocab.test.ts 文本扫描锁定） */
export const BROWSER_ROW_ID = 'browser';

/** 段序：关闭在前，层级由低到高 */
export const BROWSER_LEVELS: readonly BrowserLevelVocab[] = [
  { id: '', label: '关闭', description: 'browser 工具不可用。' },
  { id: 'observe', label: '只读', description: '打开 / 读取 / 等待页面——不能点击、输入、注入。' },
  { id: 'manipulate', label: '交互', description: '含只读层 + 点击 / 输入 / 按键等页面交互。' },
  { id: 'inject', label: '注入', description: '含交互层 + 页面内执行 JS（eval）——最高档，慎开。' },
];

/** 当前层级词（levels.browser；非字符串〔存量布尔〕视同关闭——后端
 *  capabilitySetOf 同样只认字符串档位） */
export function browserLevelOf(levels: unknown): string {
  const v = (levels as Record<string, unknown> | null | undefined)?.browser;
  return typeof v === 'string' ? v : '';
}

export function browserLevelVocabOf(id: string): BrowserLevelVocab {
  return BROWSER_LEVELS.find((l) => l.id === id) ?? {
    id,
    label: id,
    description: '未知层级词——后端只认 observe / manipulate / inject，未收录词不授予浏览器能力。',
  };
}

/** 抉择组段表：内置四档 + 当前值保显（未收录词追加一段） */
export function browserLevelItems(current: string): Array<{ id: string; label: string }> {
  const items = BROWSER_LEVELS.map(({ id, label }) => ({ id, label }));
  return items.some((i) => i.id === current)
    ? items
    : [...items, { id: current, label: browserLevelVocabOf(current).label }];
}

/** 浏览器层级可编辑的前提 = browser 行在菜单：v3 存储把 levels.browser 归位到
 *  该行条目的 config.level，行不在菜单则档位不落盘（cr-1022「不进即不装」）。
 *  行未装备 = 无 browser 工具（cr-1717）：整行收成单行提示（cr-1719）——不给
 *  「选了却不生效」的空操作。 */
export function browserLevelEditable(equippedRows: readonly string[]): boolean {
  return equippedRows.includes(BROWSER_ROW_ID);
}

// ── 工具审批（cr-1730 2026-12-12）──
// Agent 层 = settings['permission-gate'].onAsk，审批链第二层（会话键 approval >
// Agent 层 > 全局层 > 缺省 ask）。值域三值、无全权档——全权放行只在会话键与
// 全局 config 两层合法，Agent 层手写 allow-full 门不认（跳层，cr-1261 /
// cr-1688）。值词与门同源（ac-permission-gate agentOnAsk），文案与会话档位
// 下拉同词根（ac-client-ui-conversation composeOptions APPROVAL_OPTIONS）
// ——tests/agent-vocab.test.ts 文本扫描锁定。

/** Agent 层审批词（三值） */
export type AgentOnAsk = 'allow' | 'ask' | 'deny';

export interface ApprovalVocab {
  /** '' = 未设置（跟随全局层） */
  id: '' | AgentOnAsk;
  /** 下拉选项名 */
  label: string;
  /** 选中档 / 继承态说明（说明位） */
  description: string;
}

/** 未设置词：单元缺席或 onAsk 非三值（门跳层）——链落全局层 */
export const APPROVAL_FOLLOW = '';

/** 段序：未设置在前，其后由宽到严（同会话档位下拉与通用节声明序） */
export const AGENT_APPROVALS: readonly ApprovalVocab[] = [
  { id: '', label: '跟随全局设置', description: '未设置时按「通用」设置的权限审批缺省处置（均未设置 = 每次询问）。' },
  { id: 'allow', label: '沙箱内自动放行', description: '需审批的调用免弹卡放行，保留沙箱检查（沙箱外路径、机密文件仍拦）。' },
  { id: 'ask', label: '每次询问', description: '需审批时弹卡问人；无人会话（定时 / Agent 间 / 群）问不出即拒绝。' },
  { id: 'deny', label: '一律拒绝', description: '需审批的调用一律拒绝，不弹卡。' },
];

/** 当前值（raw.approval——rosterApi 自审批单元物化）：三值原样；其余非空字符串
 *  （存量手写词，如 allow-full）原样保显；缺席 / null（清除标记）/ 非字符串 = 未设置 */
export function agentApprovalOf(raw: unknown): string {
  const v = (raw as Record<string, unknown> | null | undefined)?.approval;
  return typeof v === 'string' ? v : '';
}

export function approvalVocabOf(id: string): ApprovalVocab {
  return AGENT_APPROVALS.find((a) => a.id === id) ?? {
    id: id as AgentOnAsk,
    label: id,
    description: '存量词——Agent 层只认 allow / ask / deny，门按跳层处理（等同未设置，回落全局层）。',
  };
}

/** 下拉选项：未设置 + 三值 + 当前值保显（未收录的存量词追加一项，选中态可见） */
export function approvalSelectOptions(current: string): Array<{ value: string; label: string }> {
  const opts = AGENT_APPROVALS.map(({ id, label }) => ({ value: id, label }));
  return current !== '' && !opts.some((o) => o.value === current)
    ? [...opts, { value: current, label: current + '（存量·门不识别）' }]
    : opts;
}
// ── 沙箱允许路径（cr-1732 2026-12-12）──
// Agent 层安全单元 settings.security 的 allowedPaths——沙箱轴（与审批轴正交）：
// 允许根 = 会话当前工作目录 ∪ 本清单 ∪ 会话挂载的工作区根 / 共享授予 / Agent
// 专用空间，黑名单恒优先。壳侧只认非空字符串条目（workspace 垫片的
// sandboxAllowedPaths），读取同口径归一。

/** raw.security（rosterApi 原样物化的安全单元）→ 允许路径清单：缺席 / 非对象 /
 *  非数组 = 空；条目只认非空字符串（其余忽略），原值保留（不顺手改写盘上数据） */
export function securityAllowedPathsOf(raw: unknown): string[] {
  const unit = (raw as Record<string, unknown> | null | undefined)?.security;
  const v = unit !== null && typeof unit === 'object' && !Array.isArray(unit)
    ? (unit as { allowedPaths?: unknown }).allowedPaths
    : undefined;
  return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p.trim() !== '') : [];
}
