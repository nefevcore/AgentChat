// ============================================================
// client/promptSections.ts —— System Prompt 面板「组成」视图的段行文案
//（纯数据 + 纯函数、零 Vue 依赖——jsdom 单测直测）
//
// SECTION_LABEL = 段名 → 中文可读名：键面覆盖 ac-agent-loop SECTION_ORDER
// 全部惯例键 + 已知生态动态段（显式 order、非惯例名：BROWSER / COMPUTER /
// INBOUND）；未登记的动态段回落段名本身。本表是 SECTION_ORDER 的前端侧
// 副本——同步由 tests/prompt-sections.test.ts 锁住（惯例键新立未登记即红），
// 键序按段位排列便于与 sections.ts 对照。
// ============================================================

export const SECTION_LABEL: Record<string, string> = {
  // 身份层（0-99）
  CALLER: '调用方前缀',
  PERSONA: '人格',
  SUBAGENT_CONTEXT: '子 Agent 身份语境',
  MEMORY: '记忆',
  // 引用 / 词汇层（110-122）
  REFERENCE_FS: '文件引用',
  REFERENCE_AGENT: 'Agent 引用',
  REFERENCE_SESSION: '会话引用',
  TERMINOLOGY: '术语约定',
  // 世界模型（200-220）
  ENV_WORKDIR: '工作目录',
  ENV_PLATFORM: '平台环境',
  ENV_APPROVAL: '审批档位',
  ENV_MODEL: '模型能力',
  // 行为指令（300-395；BROWSER 332 / COMPUTER 333 / INBOUND 358 为生态动态段）
  GUIDELINES_FS: '文件操作',
  GUIDELINES_SHELL: '命令执行',
  GUIDELINES_RESTART: '安全重启',
  GUIDELINES_JOBS: '后台任务',
  GUIDELINES_WEB: '网络结果',
  GUIDELINES_SECURITY: '安全边界',
  GUIDELINES_BROWSER: '浏览器',
  GUIDELINES_COMPUTER: '电脑操作',
  GUIDELINES_COLLAB: '多 Agent 协作',
  GROUP_CONTRACT: '群聊契约',
  DIRECT_IM_CONTRACT: 'IM 直答契约',
  GUIDELINES_INBOUND: '入向通道判定',
  GUIDELINES_TIMER: '定时任务',
  GUIDELINES_SCHEDULE: '用户日程',
  GUIDELINES_ASK: '不可逆操作',
  GUIDELINES_PANEL: '面板选型',
  GUIDELINES_SUBAGENT: '子 Agent 委派',
  GUIDELINES_SUBMIT: '显式提交',
  GUIDELINES_GOAL: '目标与待办',
  GUIDELINES_TODO: '待办清单',
  GUIDELINES_DIGEST: '阶段收口即压缩',
  GUIDELINES_PTC: '程序化纪律',
  // 行为规范 / 参考材料 / 会话动态（410 / 450 / 900）
  CONDUCT: '行为规范',
  PTC_SDK: '程序化 SDK',
  CONVERSATION: '会话上下文',
};

/** 段名 → 中文可读名（核心惯例段；动态段回落段名本身） */
export function sectionLabel(name: string): string {
  return Object.hasOwn(SECTION_LABEL, name) ? SECTION_LABEL[name] : name;
}

/** 段来源行展示：owner 去 ac- 前缀（「来自 ac-persona 行」→ persona）；CALLER =
 *  调用方前缀；其余 owner 缺席 = 存量快照（注册段恒有 owner） */
export function ownerLabel(owner: string | null, name: string): string {
  if (owner !== null) return owner.replace(/^ac-/, '');
  return name === 'CALLER' ? '调用方前缀' : '快照';
}
