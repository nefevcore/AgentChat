// ============================================================
// ac-client-ui-conversation/client/composeOptions.ts —— 输入栏组合
// 词汇单源
//
// 四组会话组合项的取值词汇 + 静态选项文案（思考强度 · 工具调用模式 · 浏览器
// 档 · 工具审批）：ChatInput 工具栏控件与设置「默认会话设置」节
// （SessionDefaultsSection）
// 共用——两边各写一份迟早走散。跟当前会话 Agent 联动的文案不在此（工具调用
// 模式「默认」项的实际档位、程序化项的可用性）——那是 ChatInput 按会话上下文
// 求值的，缺省值面没有这个上下文，只用静态项。
// ============================================================

/** 思考强度档位（''=关闭思考） */
export type ComposeEffort = '' | 'low' | 'high' | 'max';
/** 工具调用模式（tc-* 模式词汇；''=跟随 Agent tags 档） */
export type ComposeToolMode = '' | 'tc-base' | 'tc-programmatic' | 'tc-none';
/** 浏览器档（实验性钮词汇；''=跟随 Agent tags browser-tier 抉择组） */
export type ComposeBrowserTier = '' | 'observe' | 'manipulate' | 'inject' | 'disabled';
/** 工具审批（会话键 approval 词汇，cr-1692；''=跟随——不落会话键，审批落
 *  模式 / Agent 审批设置 > 实例级缺省 > 每次询问链） */
export type ComposeApproval = '' | 'allow-sandbox' | 'allow-full' | 'ask' | 'deny';

export const EFFORT_OPTIONS: ReadonlyArray<{ value: ComposeEffort; label: string }> = [
  { value: '', label: '思考·关' },
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' },
];

/** 档位选项（icon = 按钮与行首图标；detail = 选项行副文案；title = 悬停说明） */
export interface ComposeOption<V extends string> {
  value: V;
  label: string;
  icon: string;
  detail: string;
  title: string;
}

export const TOOL_MODE_OPTIONS: ReadonlyArray<ComposeOption<ComposeToolMode>> = [
  {
    value: '',
    label: '默认工具调用',
    icon: 'settings-2',
    detail: '', // 跟随项的实际档位随会话 Agent 变——ChatInput 按当前 Agent 填
    title: '按 Agent tags 决定的模式执行——持久程序化生效请给 Agent 配 tc-programmatic 标签',
  },
  {
    value: 'tc-base',
    label: '标准工具调用',
    icon: 'mouse-pointer-click',
    detail: '逐个调用',
    title: '标准档：模型逐个调用工具（每个工具独立 schema，直接直调）——压制 Agent 的 tc-programmatic/tc-none 标签档',
  },
  {
    value: 'tc-programmatic',
    label: '程序化工具调用',
    icon: 'braces',
    detail: '代码编排，省 token',
    title: '程序化档：工具面收窄为 run_code 单入口——模型写一段 TypeScript 程序经 tools.* API 编排成批工具调用，只有最终返回值回上下文（大幅降低 token 消耗）。run 间隙生效',
  },
  {
    value: 'tc-none',
    label: '无工具调用',
    icon: 'message-circle',
    detail: '纯聊天',
    title: '无工具档：移除 LLM 工具面（纯聊天——模型只输出文本，不调用任何工具）',
  },
];

export const BROWSER_TIER_OPTIONS: ReadonlyArray<ComposeOption<ComposeBrowserTier>> = [
  {
    value: '',
    label: '默认浏览器档',
    icon: 'globe',
    detail: '', // 跟随项的实际档位随会话 Agent 变——ChatInput 按当前 Agent 填
    title: '按 Agent tags 决定的档位执行（observe ⊂ manipulate ⊂ inject）——持久授权请到 Agent 配置的 browser-tier 抉择组',
  },
  {
    value: 'observe',
    label: '只读浏览',
    icon: 'eye',
    detail: 'open/read/logs',
    title: '临时授权 observe 层：打开页面、读正文/元素索引、查日志、截图——不点击不输入（只升不降，高于 Agent 自有档时生效）',
  },
  {
    value: 'manipulate',
    label: '交互操作',
    icon: 'mouse-pointer-click',
    detail: '可点击/输入',
    title: '临时授权 manipulate 层：observe 全部 + 点击/输入/按键/滚动（只升不降）',
  },
  {
    value: 'inject',
    label: 'JS 注入',
    icon: 'zap',
    detail: '含 eval',
    title: '临时授权 inject 层：manipulate 全部 + eval 执行任意 JS——最高档，慎用',
  },
  {
    value: 'disabled',
    label: '禁用浏览器',
    icon: 'ban',
    detail: '会话内不可用',
    title: '会话内整体禁用 browser 工具（Agent 有标签也拦）——防误用/省 token',
  },
];

/** 工具审批选项（cr-1692 新会话初值——设置「默认会话设置」节 + sessionDefaults
 *  读侧词表）。非空词与会话键 approval 的 enum 同序（ac-conv-settings
 *  BUILTIN_KEYS，有对账测试）；输入栏实验性菜单的档位文案走服务端键目录，
 *  不用本表。 */
export const APPROVAL_OPTIONS: ReadonlyArray<{ value: ComposeApproval; label: string }> = [
  { value: '', label: '跟随模式 / Agent 审批设置' },
  { value: 'allow-sandbox', label: '沙箱内自动放行' },
  { value: 'allow-full', label: '全权放行（慎用）' },
  { value: 'ask', label: '每次询问' },
  { value: 'deny', label: '一律拒绝' },
];
