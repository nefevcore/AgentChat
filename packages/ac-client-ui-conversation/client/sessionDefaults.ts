// ============================================================
// ac-client-ui-conversation/client/sessionDefaults.ts —— 默认会话设置
//
// 新会话的显式缺省（设置 →「默认会话设置」节写入；localStorage 单键
// agentchat.sessionDefaults）：新建独立会话的身份字段（Agent/预设 · 模型 ·
// 工作区）与输入栏组合初值（思考强度 · 工具调用模式 · 浏览器档 · 工具审批）
// 都取初值于此。cr-1689 起取代「上次会话选择」回放（composePrefs）——会话内
// 的选择只属于该会话、不再写回：新会话不继承上一会话的任何设置。
//
// 归位：本件住 conversation 行 client（组合表单的 owning 件）。写方 = 设置节
// SessionDefaultsSection（本行）；读方 = ChatInput〔组合初值〕与 singles 行的
// 草稿位〔会话身份，经 package.json 依赖面 import〕。不引 DOM lib——
// localStorage 经结构化类型访问（本包进根 tsc 程序），jsdom/node 环境缺省
// undefined → try/catch 兜底无持久化。
//
// 语义边界：
//   · 键缺席 = 出厂缺省（默认预设 / Agent 原配置模型 / 思考 High / 跟随
//     Agent 档 / 工作区不指定）。'' 只对 effort（思考关闭）与 workspaceId
//     （未分组）是有效设置值；其余键的 '' 读侧归一为键缺席（与缺省同义）。
//   · 初值只作初值：Agent/模型/工作区随草稿身份在首次发送时落盘，组合项
//     在发送边界写会话键（cr-1093）；工具审批（cr-1692）只落新建会话——
//     首条消息写会话键 approval，压过模式 / Agent 审批设置，委派子任务继承；
//     已有会话无显式键时不被默认改写（输入栏回读服务端）。
//   · 失效的缺省值由消费方用前回落：Agent 不在名册/预设目录、工作区不在
//     登记表 → 视为未设置（singles board.defaultsForDraft）；模型连接已删 /
//     模型下架 → 草稿位清覆盖（ChatInput.dropUnreachableDraftModel）。
//   · 存量 agentchat.composePrefs（上次会话选择记录）不迁移：升级即回到
//     出厂缺省，旧键读侧不再触及。
// ============================================================

import {
  APPROVAL_OPTIONS,
  BROWSER_TIER_OPTIONS,
  EFFORT_OPTIONS,
  TOOL_MODE_OPTIONS,
  type ComposeApproval,
  type ComposeBrowserTier,
  type ComposeEffort,
  type ComposeToolMode,
} from './composeOptions.ts';

/** 默认会话设置（wire 形 = 持久形态；键缺席 = 出厂缺省） */
export interface SessionDefaults {
  /** 新会话的 Agent/预设 id（缺席 = 默认预设） */
  agentId?: string;
  /** 新会话的模型覆盖（name@model 引用；缺席 = Agent 原配置模型） */
  model?: string;
  /** 新会话所属工作区（'' = 未分组；缺席 = 不指定——落点由入口定：顶部新增
   *  跟随当前所在会话的工作区，工作区 + 号挂所点击的工作区） */
  workspaceId?: string;
  /** 思考强度初值（'' = 关闭；缺席 = High） */
  effort?: ComposeEffort;
  /** 工具调用模式初值（缺席 = 跟随 Agent 档） */
  toolMode?: ComposeToolMode;
  /** 浏览器档初值（缺席 = 跟随 Agent 档） */
  browserTier?: ComposeBrowserTier;
  /** 工具审批初值（cr-1692）：新会话的会话键 approval 初值；缺席 = 跟随
   *  （不落会话键——审批落模式 / Agent 审批设置 > 实例级缺省 > 每次询问链） */
  approval?: ComposeApproval;
}

/** 结构化 localStorage 面（jsdom/node 环境缺省 undefined——既有 try/catch 兜底） */
interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
const store: StorageLike | undefined = (globalThis as { localStorage?: StorageLike }).localStorage;

const KEY = 'agentchat.sessionDefaults';

/** 值是否在词汇内（读侧 wire 宽容闸：非法档位值不进设置） */
function inVocab<V extends string>(options: ReadonlyArray<{ value: V }>, raw: unknown): raw is V {
  return typeof raw === 'string' && options.some((o) => o.value === raw);
}

/** 读默认会话设置（无记录/损坏 → 空对象 = 全部出厂缺省）。
 *  wire 宽容：非法档位值与未知键忽略。 */
export function loadSessionDefaults(): SessionDefaults {
  try {
    const raw = store?.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const v = parsed as Record<string, unknown>;
    const out: SessionDefaults = {};
    if (typeof v.agentId === 'string' && v.agentId !== '') out.agentId = v.agentId;
    if (typeof v.model === 'string' && v.model !== '') out.model = v.model;
    if (typeof v.workspaceId === 'string') out.workspaceId = v.workspaceId; // '' = 未分组，有效设置值
    if (inVocab(EFFORT_OPTIONS, v.effort)) out.effort = v.effort;
    if (inVocab(TOOL_MODE_OPTIONS, v.toolMode) && v.toolMode !== '') out.toolMode = v.toolMode;
    if (inVocab(BROWSER_TIER_OPTIONS, v.browserTier) && v.browserTier !== '') out.browserTier = v.browserTier;
    if (inVocab(APPROVAL_OPTIONS, v.approval) && v.approval !== '') out.approval = v.approval;
    return out;
  } catch {
    return {}; // 损坏/不可用：出厂缺省
  }
}

/** 整份写回（唯一写方 = 设置节，它持有完整记录；undefined 键随序列化脱落）。
 *  失败静默（无 localStorage 面）。 */
export function saveSessionDefaults(next: SessionDefaults): void {
  try {
    store?.setItem(KEY, JSON.stringify(next));
  } catch { /* ignore：不可用即无持久化 */ }
}
