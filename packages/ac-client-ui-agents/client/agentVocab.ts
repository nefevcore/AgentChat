// ============================================================
// client/agentVocab.ts —— Agent 档位词面单源（cr-1687 2026-12-10）
//
// tag 退役（cr-953 / cr-1082）后 AgentConfig 的档位面是结构化字段：
//   · toolMode        工具调用模式（cr-1049 开放词——核心两档之外由模式行注册）
//   · levels.browser  浏览器层级（observe ⊂ manipulate ⊂ inject）
// 列表行卡徽章与编辑器抉择组共用本词面——此前两处各写一份，走散成
// 「编辑器叫程序化、列表直接显示原词 tc-programmatic」。开放词未收录时
// 原词显示（扩展档由模式行注册，面板不预知词表——不谎报、不丢弃）。
//
// 纯模块（零 vue / 零 rpc）：tests/agent-vocab.test.ts 直测。
// ============================================================

export interface ToolModeVocab {
  id: string;
  /** 抉择组段名 / 行卡徽章 */
  label: string;
  /** 选中档说明（抉择组下方动态文案）/ 徽章 title */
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

/** 行卡徽章：缺省档是常态不占位；null = 不出徽章 */
export function toolModeBadgeOf(id: string | undefined): { label: string; title: string } | null {
  if (!id || id === DEFAULT_TOOL_MODE) return null;
  const v = toolModeVocabOf(id);
  return { label: v.label, title: `工具调用模式：${v.label}——${v.description}` };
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
 *  行未装备时抉择组置灰并说明去向——不给「选了却不生效」的空操作。 */
export function browserLevelEditable(equippedRows: readonly string[]): boolean {
  return equippedRows.includes(BROWSER_ROW_ID);
}

/** 行卡徽章：关闭是常态不占位；null = 不出徽章 */
export function browserBadgeOf(levels: unknown): { label: string; title: string } | null {
  const id = browserLevelOf(levels);
  if (id === '') return null;
  const v = browserLevelVocabOf(id);
  return { label: `浏览器 · ${v.label}`, title: `浏览器层级：${v.label}——${v.description}` };
}
