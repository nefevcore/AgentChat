// ============================================================
// ac-client-ui-agents/client/panelEntry.ts —— Agent 列表面板入口策略（cr-1896，壳
// primary-sidebar:domain meta.enter 契约——前台 / Agent 列表 / 会话列表三面板同一机制）
//
// 进面板 → 主区落本域（Agent 直聊 / 群聊——面板列的是 Agent 与群，二者皆算「已在
// 本域」）。已在本域 → 不动；否则清独立会话选中（互斥——与 AgentList 点击同口径）
// 后落 RosterCore.enterDefaultAgent（上次 Agent 可恢复则恢复，再回落名册首位）。
// 先等名册刷新落定（共享在途航班——chat-core 启动链 / 列表挂载补拉同一趟；
// chat-core 的 tryRestoreLastAgent 挂在更早的航班回调上先跑，本处恢复是其幂等
// 补位——切换面板时名册早已装载、chat-core 不再跑恢复链，只有本处在补）。
// 跨域服务经结构子集注入（groups / singles 行缺席 → 对应面跳过，不击穿）。
// ============================================================
import type { Ref } from 'vue';

/** 入口策略依赖面（壳 ctx 可选服务的结构子集——跨行不引用对方类型） */
export interface AgentsEntryDeps {
  roster?: {
    requestAgents(): Promise<void>;
    activeAgentId: Ref<string>;
    clearSelection(): void;
    enterDefaultAgent(): string | null;
  } | null;
  groups?: { activeGroupId: Ref<string> } | null;
  singles?: { activeSingleId: Ref<string>; deselectSingle(): void } | null;
}

/** 进 Agent 列表面板：返回落点 Agent id（已在本域 / 名册行缺席 / 名册空 → null 不动） */
export async function enterAgentsPanel(d: AgentsEntryDeps): Promise<string | null> {
  const { roster } = d;
  if (roster == null) return null;
  await roster.requestAgents();
  const inSingle = (d.singles?.activeSingleId.value ?? '') !== '';
  if (!inSingle && (roster.activeAgentId.value !== '' || (d.groups?.activeGroupId.value ?? '') !== '')) return null;
  // 不在本域却 activeAgentId 非空 = 残留选中（主区在独立会话时 talk 视角不激活）——
  // 先清再落：selectAgent 是 toggle，残留恰等于落点时会反选成空
  d.singles?.deselectSingle();
  roster.clearSelection();
  return roster.enterDefaultAgent();
}
