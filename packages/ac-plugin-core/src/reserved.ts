// ============================================================
// ac-plugin-core/src/reserved.ts —— 内置注册名保留字表
//
// 背景：ctx.tools / ctx.llm / ctx.agents 三注册面重名抛错方向不对称——
// 动态插件先抢注内置名（如 provider 名 openai）会让【出厂行】apply 抛错
// → fiber FAILED，内置注册全体消失。装载时比对活注册面又有时序竞争
// （出厂行可能尚未激活），只能常量表 + 出厂行增改同步 + 一致性测试锁定
// （apps/shell/tests/reserved-consistency.test.ts：bootShell 全树对照实际注册面
// ——方向 注册面 ⊆ 表，出厂行新增注册名未更新表 = 测试红灯）。
//
// 维护规约：出厂行新增/改名工具、provider、内置 Agent，必须同步本表。
// <agentId>-<name> 命名规约是软层（模板规约），本表机械拒绝才是硬的。
// ============================================================
import type { PluginManifest } from './manifest.ts';

/**
 * 内置工具名（出厂行注册面；ac-* 行源码逐一核对）。
 * 注意：新增出厂工具行 / 工具改名时同步本表（一致性测试锁定）。
 */
export const BUILTIN_TOOL_NAMES: readonly string[] = [
  // ac-hello
  'hello',
  // ac-fs-tools / ac-fs-search / ac-str-replace-editor（read_image 多模态读 /
  // share·unshare 工作区共享）
  'read', 'write', 'edit', 'glob', 'grep', 'str_replace_editor',
  'read_image', 'share', 'unshare',
  // ac-shell-tools（Windows → pwsh；Unix → bash。
  // 本表按占名超集维护（双名都保留——动态插件在任何平台都不得抢注
  // 内置 shell 工具名；实际注册面平台相关，单平台单工具）
  // / ac-web-tools（web_fetch）/ ac-computer-use（DOM 面
  // computer + ui_* 四件）
  'bash', 'pwsh', 'job', 'web_search', 'browser', 'web_fetch',
  'computer', 'ui_read', 'ui_invoke', 'ui_expand', 'ui_set_value',
  // ac-math
  'math',
  // ac-messaging-tools（list_tools 不在注册面——保留字留名：第三方抢注会让存量
  // 会话回放 / 旧提示里的调用名指向非自省工具，语义反转）
  'send_agent', 'send_group', 'list_agents', 'list_groups', 'list_tools',
  'read_agent_info', 'update_agent_profile', 'list_models', // list_models（连接池可用模型清单）
  // ac-dev-tools / ac-shell-rows restart 能力行（restart_shell / restart_host）
  // / ac-submit（协议载体——ToolResult.submit 收束）/ ac-shell-rows archive
  // （session_digest 协议载体）/ ac-help（help 自省工具）/ ac-invoke（invoke 渐进调用）
  'read_logs', 'reload', 'reload_modules', 'system_restart',
  'restart_shell', 'restart_host', 'submit', 'session_digest', 'help', 'invoke',
  // ac-shell-rows system-status 能力行；grep_history / read_history 不在注册面——留名：
  // 存量会话回放 / 旧提示里的调用名不得被第三方抢注，同 list_tools 先例
  'grep_history', 'read_history', 'system_status', // 系统状态自查
  // ac-memory（memory timeline：时间线结构化条目需宿主铸造头，fs 裸写无法承载）
  'memory_write', 'memory_grep', 'memory_forget', // 遗忘口（回收站语义）
  // ac-shell-subagent（按生命周期拆四；'subagent' 留名：存量会话回放 / 旧提示里的
  // 调用名不得被第三方抢注，同 list_tools 先例；执行者角色库增 define_executor /
  // forget_executor）/ ac-durable-interaction / ac-timer-tools
  'subagent', 'spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent', 'define_executor', 'forget_executor', 'ask_questions', 'timer',
  // ac-schedule-row schedule-face（用户日程 declare/clear/status——cr-2142）
  'schedule',
  // ac-panel（show_form 表单面板——交互式面板 P1，durable-interaction kind=form；
  // update_form 多轮改卡——P2-b，cr-2119；show_panel 自定义组件面板 kind=panel:<type>
  // ——P3，cr-2120）
  'show_form', 'update_form', 'show_panel',
  // ac-run-code（程序化模式 PTC：tc-programmatic 标签门禁——标签即模式）
  'run_code',
  // ac-harness-tools（run_harness：本地 CLI 委托）
  'run_harness',
  // ac-goal / ac-todo（任务追踪工具面）
  'goal', 'todo',
  // ac-skill（技能加载工具：按名加载全局/本 Agent 专属技能正文）
  'load_skill',
  // ac-mcp（cr-2127：单工具动态分发 MCP 调用——server + tool + arguments）
  'execute_mcp_tool',
  // ac-plugin-registry（install_plugin）
  'register_plugin', 'unregister_plugin', 'install_plugin',
  // ac-sap-adt（37 个 adt_* 工具：SAP ADT 直连——需 sap-adt 能力标签才可见，
  // 但注册面无条件占名；清单由引擎 assembleAdtTools 锁定，一致性测试对账。
  // 引擎 npm 0.13.0 发布版（cr-2238）：adt_dumps / adt_gateway_errors → adt_log_read、
  // adt_transport_diff → adt_transports{diff}；新增 adt_call / adt_keyword_doc）
  'adt_activate', 'adt_atc_exemption', 'adt_atc_runs', 'adt_batch', 'adt_call',
  'adt_check', 'adt_cochange', 'adt_create_destination', 'adt_data_preview',
  'adt_debug', 'adt_execute', 'adt_export_objects', 'adt_keyword_doc',
  'adt_list_destinations', 'adt_list_gui_connections', 'adt_local_check',
  'adt_lock_info', 'adt_log_read', 'adt_object_delete', 'adt_object_edit',
  'adt_object_read', 'adt_object_types', 'adt_object_versions', 'adt_object_write',
  'adt_permissions', 'adt_ping', 'adt_quickfix', 'adt_release_gate', 'adt_run_atc',
  'adt_run_unit_tests', 'adt_search', 'adt_selfcheck', 'adt_system_info',
  'adt_transports', 'adt_unlock_all', 'adt_version_diff', 'adt_where_used',
];

/** 常见 LLM provider 名（占名护栏：防动态插件抢注用户常用连接名——
 * openai/deepseek/glm 经 config 注册时与抢注动态插件撞名会让行 FAILED。
 * 注册面只来自 config 连接池，此表纯占名保护） */
export const BUILTIN_LLM_PROVIDER_NAMES: readonly string[] = ['openai', 'deepseek', 'glm'];

/**
 * 内置入向通道适配器 id（inbound 行经 ctx.inbound.registerAdapter 注册面
 * 注册的第一方提供者——qqbot / webui / system〔系统内部源——告警枢轴入站口〕）。
 * 动态插件抢注会让内置适配器被覆盖（通道配置 adapter:'qqbot' 被劫持到第三方实现），
 * 与工具 / provider 面同款护栏。
 */
export const BUILTIN_INBOUND_ADAPTER_IDS: readonly string[] = ['qqbot', 'webui', 'system'];

/**
 * 内置 Agent id（workspace 的 user/admin + ac-agent-presets-builtin 数据行
 * 注入的预设 id）。admin 仅在配置了 model 时物化——表按全集维护（一致性
 * 测试断言实际面 ⊆ 表）。
 */
export const BUILTIN_AGENT_IDS: readonly string[] = [
  'user',
  'admin',
  '__standard__',
  '__creator__', // 创造模式（ac-agent-presets-builtin 插件开发预设）
  // ac-sap-adt/preset 子行注入的 ABAP 开发模式
  '__abap_dev__',
  // __programmatic__ 不是预设身份：程序化 = 会话级开关
  // conv-settings.programmatic + router 收窄
];

/** 保留字冲突描述（可诊断拒绝的错误载荷） */
interface ReservedNameConflict {
  /** 冲突注册面 */
  face: 'tools' | 'llmProviders' | 'inboundAdapters' | 'agents';
  /** 冲突的保留名 */
  names: string[];
}

/**
 * 比对 manifest 声明的供给面（provides）与保留字表。
 * 冲突 → 返回冲突描述（装载管道据此 rejected，代码不进进程）；
 * 无冲突 → undefined。agents 面经 provides.agents 声明对账（内置 Agent id 抢注
 * 会让出厂数据被覆盖——声明即比对）。
 * inboundAdapters 面：内置适配器 id 抢注 = 通道配置被劫持。
 */
export function findReservedConflict(manifest: PluginManifest): ReservedNameConflict | undefined {
  const provides = manifest.provides;
  if (!provides) return undefined;

  const tools = (provides.tools ?? []).filter((n) => BUILTIN_TOOL_NAMES.includes(n));
  if (tools.length > 0) return { face: 'tools', names: tools };

  const providers = (provides.llmProviders ?? []).filter((n) =>
    BUILTIN_LLM_PROVIDER_NAMES.includes(n),
  );
  if (providers.length > 0) return { face: 'llmProviders', names: providers };

  const adapters = (provides.inboundAdapters ?? []).filter((n) => BUILTIN_INBOUND_ADAPTER_IDS.includes(n));
  if (adapters.length > 0) return { face: 'inboundAdapters', names: adapters };

  const agents = (provides.agents ?? []).filter((n) => BUILTIN_AGENT_IDS.includes(n));
  if (agents.length > 0) return { face: 'agents', names: agents };

  return undefined;
}

/** 冲突面标签（四面新增时映射强制补全） */
const FACE_LABELS: Record<ReservedNameConflict['face'], string> = {
  tools: '工具',
  llmProviders: 'LLM provider',
  inboundAdapters: '入向通道适配器',
  agents: 'Agent',
};


/** 保留字拒绝的错误文案（教插件作者改名的方向） */
export function reservedConflictError(conflict: ReservedNameConflict, manifestName: string): string {
  const faceLabel = FACE_LABELS[conflict.face];
  return (
    `插件 "${manifestName}" 声明提供的${faceLabel}名 [${conflict.names.join(', ')}] 与宿主内置名冲突` +
    `（保留字护栏：动态插件抢注内置名会让出厂行装载失败）。` +
    `请改名（推荐 <agentId>-<name> 命名规约，如 my-agent-${conflict.names[0]}）后重新安装。`
  );
}
