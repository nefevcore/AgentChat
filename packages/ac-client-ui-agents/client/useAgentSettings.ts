// ============================================================
// client/useAgentSettings.ts —— Agent 设置节编排（清单 / 表单共用）
//（M29 P1-3b 自 settings/useSettings 的 agent 编辑半边归域迁入）
//
// 动机（复审 F3 + M28 P2.5 遗留修复）：节迁入本行时编辑编排曾留 settings 的
// useSettings——每 useSettings() 调用是独立闭包，节宿主实例无人 loadMeta /
// save 断链（列表空 / 编辑不可保存的静默回归）。归域后本 composable 自足：
// agent CRUD（rosterApi 同宿）+ schemas / pools 元数据 + 定时任务 + wire 热刷新。
//
// cr-1687 2026-12-10 随面板重写收口三点：
//   · 装配通道（agents/assembly 读写）只在第三方插件页签在场时走——页签组件
//     经 raw.tools / raw.settings 读写装配差异是其唯一消费方；面板自有的装配
//     UI 已随 cr-1682 迁「插件与装配 → Agent 基座」。此前无条件加载：
//     agents/assembly 的工具目录要经编排面到壳内干跑，开一次表单可能拉起
//     该 Agent 的壳。
//   · 动作回执：loadAgent 失败回 false（宿主留在列表并呈现错误）。
//   · 装配热刷新只替换 tools / settings 两键时同步改写脏检测基线的同两键——
//     不再把未保存的档案编辑（名称等）静默基线化。
//
// cr-1700 2026-12-12 随面板改「清单 + 表单」单屏双栏：页头常驻「撤销更改」
// （revertAgent——草稿回到保存基线）；定时任务并入统一保存（表单不再单独出
// 定时保存钮——saveAgent 本就携带定时任务）。
// cr-1726 2026-12-12 新建的 RPC 归 AgentCreateDialog 自管（忙态 / 在途守卫 / 失败
// 就地呈现——聊天名册与设置清单列共用一件），本 composable 的 createAgent 退役：
// 宿主接弹窗 created 回执后 loadMeta + 选中。
// ============================================================
import { ref, computed } from 'vue';
import type { AgentConfigViews, AssemblyData, AssemblyPatch, PoolData } from 'ac-client-ui-settings/client/api';
import type { TimerEntry } from 'ac-timer-core';
import { defaultRpc, getAssembly, getGlobalConfig, getGlobalConfigSchema, getLlmSchemas, getPools, saveAssembly, sortedAgentSettingsTabs } from 'ac-client-ui-settings/client/api';
import type { AgentConfigEntry } from 'ac-client-ui-settings/client/api';
import { resyncRetry } from 'ac-client-runtime';
import { fetchAgents } from './index.ts';
import { deleteAgent as deleteAgentRpc, getAgentConfig, saveAgentConfig } from './rosterApi.ts';
import type { AgentConfigView } from './rosterApi.ts';

/** 定时任务数据面注入口（M29 P1-3c：timerApi 归 ui-timer——本包 .ts 不直连
 *  domain 行数据面〔R6〕，由宿主 .vue 注入 ui-timer 的 timerApi） */
export interface AgentTimerFace {
  getAgentTimers(agentId: string, rpc: { call: unknown }): Promise<{ entries: TimerEntry[] }>;
  saveAgentTimers(agentId: string, entries: TimerEntry[], rpc: { call: unknown }): Promise<{ entries: TimerEntry[] }>;
}

/** Agent 清单条目（agents/list → fetchAgents 投影；清单列行数据源） */
export interface AgentBrief {
  id: string;
  name: string;
  virtual?: boolean;
  avatar?: string | null;
  /** 工具调用模式（缺省档 tc-base 时可缺席） */
  toolMode?: string;
  /** 行内档位（levels.browser 等） */
  levels?: Record<string, unknown>;
  /** 模型配置（缺席 = 跟随连接 / 全局默认） */
  model?: string;
  provider?: string;
}

/** 新建 Agent 的表单载荷（AgentCreateDialog → rosterApi.createAgent）——名称与 ID
 *  皆可省但至少一项；名称唯一 / ID 未占用由服务端写面闸裁决（cr-1727） */
export interface CreateAgentPayload {
  /** 未命名身份在名册 / 表单头回落显示 ID */
  name?: string;
  /** 缺省按名称派生 */
  id?: string;
  provider?: string;
  llm?: Record<string, unknown>;
}

type Raw = Record<string, any>;

function strArrayOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
function toolOverridesOf(v: unknown): { include: string[]; exclude: string[] } {
  if (Array.isArray(v)) return { include: strArrayOf(v), exclude: [] };
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return {
      include: strArrayOf((v as Record<string, any>).include),
      exclude: strArrayOf((v as Record<string, any>).exclude),
    };
  }
  return { include: [], exclude: [] };
}
function settingsConfigsOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}
/** 装配差异（raw.tools / raw.settings 双形态归一——保存补丁与脏检测共用） */
function assemblyOf(raw: Raw): { tools: { include: string[]; exclude: string[] }; settings: Record<string, unknown> } {
  return { tools: toolOverridesOf(raw.tools), settings: settingsConfigsOf(raw.settings) };
}
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function useAgentSettings(timerApi: AgentTimerFace) {
  // ── 元数据（schemas / pools——表单「模型」分区数据源；agents——清单列） ──
  const llmSchemas = ref<Record<string, any[]>>({});
  const pools = ref<PoolData>({ llmProviders: {}, searchProviders: {} });
  const agents = ref<AgentBrief[]>([]);
  /** 声明单元组（cr-1760：config/schema 的 agentConfig——「行配置」分区的数据源；Agent 面板
   *  在场即取一次：宿主 useSettings 的同次 loadMeta 不共享闭包，本编排自足） */
  const schemaUnits = ref<AgentConfigEntry[]>([]);
  /** 全局默认层 settings.<unit> 现值（继承态说明位读出「继承全局：X」；缺省态回落声明 default） */
  const globalSettings = ref<Record<string, unknown>>({});
  /** 当前 Agent 的声明单元原始快照（保存 diff 基线——rosterApi getAgentConfig 回包） */
  const agentUnitsSaved = ref<Record<string, Record<string, unknown>>>({});
  const loading = ref(false);
  /** 最近一次动作的错误（宿主就地渲染 FeedbackNotice；每次动作开头清空——
   *  此前只写不渲染，保存 / 加载失败对用户不可见） */
  const error = ref('');

  // ── 当前 Agent（表单编辑状态：双视图 + 菜单行 + 文档 + 定时任务 + 装配） ──
  const agentId = ref('');
  const agentRaw = ref<Raw>({});
  const agentEffective = ref<Raw>({});
  /** 菜单内行 id（骨架 ∪ 装备——档位可编辑性判定用） */
  const agentRows = ref<string[]>([]);
  const sysContent = ref('');
  const sysEnabled = ref(false);
  const agentContent = ref('');
  const agentEnabled = ref(false);
  const agentTimers = ref<TimerEntry[]>([]);
  /** 配置脏检测基线（'' = 未装载） */
  const agentSaved = ref('');
  const agentTimersSaved = ref('');
  const agentAssembly = ref<AssemblyData | null>(null);
  const agentAssemblySaved = ref('');
  const agentAssemblyError = ref('');

  function stateKey(): string {
    return JSON.stringify({
      config: agentRaw.value,
      sysEnabled: sysEnabled.value, sysContent: sysContent.value,
      agentEnabled: agentEnabled.value, agentContent: agentContent.value,
    });
  }
  function assemblyKey(): string {
    const a = assemblyOf(agentRaw.value);
    return JSON.stringify({ tools: a.tools, settings: a.settings });
  }

  const agentDirty = computed(() => (agentSaved.value !== '' && stateKey() !== agentSaved.value)
    || (agentTimersSaved.value !== '' && JSON.stringify(agentTimers.value) !== agentTimersSaved.value));

  const agentAssemblyDirty = computed(() => agentAssemblySaved.value !== '' && assemblyKey() !== agentAssemblySaved.value);

  /** 第三方插件页签在场（settings-tab:agent 槽）——装配通道的唯一消费方 */
  const assemblyWanted = (): boolean => sortedAgentSettingsTabs.value.length > 0;

  // ── 加载 ──
  async function loadMeta(): Promise<void> {
    loading.value = true;
    error.value = '';
    try {
      const [llmR, poolR, agentsR, schemaR, globalR] = await Promise.allSettled([
        getLlmSchemas(),
        getPools(),
        fetchAgents(defaultRpc),
        getGlobalConfigSchema(),
        getGlobalConfig(),
      ]);
      if (llmR.status === 'fulfilled') llmSchemas.value = llmR.value;
      if (poolR.status === 'fulfilled') pools.value = poolR.value;
      if (agentsR.status === 'fulfilled') agents.value = agentsR.value.agents;
      if (schemaR.status === 'fulfilled') schemaUnits.value = schemaR.value.units ?? [];
      // 全局层 settings 非对象（损坏文件）= 空继承层——读取器同款降级
      const gs: unknown = globalR.status === 'fulfilled' ? globalR.value.config?.settings : undefined;
      if (gs !== null && typeof gs === 'object' && !Array.isArray(gs)) globalSettings.value = gs as Record<string, unknown>;
      const failed = [llmR, poolR, agentsR, schemaR, globalR].filter(r => r.status === 'rejected') as PromiseRejectedResult[];
      if (failed.length > 0) {
        error.value = `部分元数据加载失败（${failed.length}/5 项）：${failed.map(f => errMsg(f.reason)).join('; ')}`;
      }
    } finally {
      loading.value = false;
    }
  }

  /** 重拉 Agent 清单（保存成功后——清单的名称即时反映落盘结果；失败保留旧数据） */
  async function loadAgents(): Promise<void> {
    try {
      agents.value = (await fetchAgents(defaultRpc)).agents;
    } catch { /* ignore */ }
  }

  /** 清空编辑态字段（不动请求序号——loadAgent 失败分支用；使在途请求过期见 resetAgent） */
  function clearAgentState(): void {
    agentId.value = '';
    agentRaw.value = {};
    agentEffective.value = {};
    agentRows.value = [];
    sysContent.value = '';
    sysEnabled.value = false;
    agentContent.value = '';
    agentEnabled.value = false;
    agentTimers.value = [];
    agentSaved.value = '';
    agentTimersSaved.value = '';
    agentAssembly.value = null;
    agentAssemblySaved.value = '';
    agentAssemblyError.value = '';
    agentUnitsSaved.value = {};
  }

  let agentLoadSeq = 0;

  /** 加载 Agent 配置（双视图 + 定时任务 + 装配视图）。回 false = 未装载成
   *  （失败，或已被更晚的请求取代）——宿主据此不换人。
   *  竞态守卫：快速切换 Agent 时在途请求的晚到响应会覆盖新 Agent 的数据
   *  （dirty 基线错乱）——按请求序号丢弃过期响应。 */
  async function loadAgent(id: string): Promise<boolean> {
    const seq = ++agentLoadSeq;
    // 装载窗口：先撤基线与易串台的状态（上一位的定时任务 / 装配视图）——窗口内
    // 不可保存、不残留他人定时任务；档案字段留到新数据到达再整体替换（换选
    // 时表单不闪空）
    agentSaved.value = '';
    agentTimers.value = [];
    agentTimersSaved.value = '';
    agentAssembly.value = null;
    agentAssemblySaved.value = '';
    agentAssemblyError.value = '';
    error.value = '';
    try {
      const data = await getAgentConfig(id, defaultRpc, schemaUnits.value.map((u) => u.unit));
      if (seq !== agentLoadSeq) return false; // 已切走：丢弃过期响应
      applyAgentViews(id, data);
    } catch (e) {
      if (seq !== agentLoadSeq) return false;
      clearAgentState();
      error.value = `加载 Agent 配置失败: ${errMsg(e)}`;
      return false;
    }
    try {
      const t = await timerApi.getAgentTimers(id, defaultRpc);
      if (seq !== agentLoadSeq) return false;
      agentTimers.value = t.entries;
      agentTimersSaved.value = JSON.stringify(agentTimers.value);
    } catch { /* ignore */ }
    // 装配视图：仅第三方插件页签在场时取（agents/assembly 经活壳干跑——见文件头）
    if (assemblyWanted()) {
      try {
        const data = await getAssembly(id);
        if (seq !== agentLoadSeq) return false;
        agentAssembly.value = data.assembly;
        agentAssemblyError.value = '';
        syncAssemblyFields(data.assembly);
      } catch (e) {
        if (seq !== agentLoadSeq) return false;
        agentAssembly.value = null;
        agentAssemblySaved.value = '';
        agentAssemblyError.value = `装配视图加载失败: ${errMsg(e)}`;
      }
    }
    return true;
  }

  function applyAgentViews(id: string, data: AgentConfigView): void {
    agentId.value = id;
    agentRaw.value = data.raw;
    agentEffective.value = data.effective;
    agentUnitsSaved.value = data.unitsSaved ?? {};
    agentRows.value = data.rows;
    sysContent.value = data.sysContent;
    sysEnabled.value = data.sysContent.trim().length > 0;
    agentContent.value = data.agentContent;
    agentEnabled.value = data.agentContent.trim().length > 0;
    agentSaved.value = stateKey();
  }

  /** 装配两键（tools / settings）写回编辑态；脏检测基线同步只改这两键——
   *  装载晚到 / 热刷新不吞掉期间已有的档案编辑（名称等）。
   *  两侧都按「剥旧两键 → 尾部追加」重排，键序一致才有字符串等值可比。 */
  function syncAssemblyFields(assembly: AssemblyData): void {
    const tools = { include: [...assembly.tools.include], exclude: [...assembly.tools.exclude] };
    const settings = { ...assembly.settings.configs };
    const { tools: _t, settings: _s, ...restRaw } = agentRaw.value;
    agentRaw.value = { ...restRaw, tools, settings };
    if (agentSaved.value !== '') {
      const saved = JSON.parse(agentSaved.value) as { config: Raw };
      const { tools: _t0, settings: _s0, ...restSaved } = saved.config;
      saved.config = { ...restSaved, tools, settings };
      agentSaved.value = JSON.stringify(saved);
    }
    agentAssemblySaved.value = assemblyKey();
  }

  /** WS agents/updated / plugin 事件后的刷新；本地有装配编辑时不覆盖 raw——
   *  否则后端热重载事件会把未保存的装配编辑基线化。装配通道未启用时零请求。 */
  async function refreshAssembly(id: string): Promise<void> {
    if (!id || !assemblyWanted()) return;
    try {
      const data = await getAssembly(id);
      if (id !== agentId.value) return; // 已切走：丢弃过期响应
      agentAssembly.value = data.assembly;
      agentAssemblyError.value = '';
      if (!agentAssemblyDirty.value) syncAssemblyFields(data.assembly);
    } catch (e) {
      // 后端可能正在重启；已有视图时保留旧数据，无视图时给出可诊断错误
      if (!agentAssembly.value) agentAssemblyError.value = `装配视图刷新失败: ${errMsg(e)}`;
    }
  }

  // ── 保存 ──
  /** 保存 Agent 配置；装配字段（tools / settings）单独走 assembly 契约。
   *  身份快照：进入即固定目标 agentId 与数据快照——保存进行中用户切换 Agent 时，
   *  后续 await 恢复后重读 agentId.value 会把 A 的配置写给 B（数据损坏级串台）。 */
  async function saveAgent(): Promise<boolean> {
    error.value = '';
    const targetId = agentId.value;
    const rawSnapshot = agentRaw.value;
    const sysSnap = sysEnabled.value ? sysContent.value : '';
    const agentSnap = agentEnabled.value ? agentContent.value : '';
    const timersSnapshot = [...agentTimers.value];
    const timersDirtyOnEntry = agentTimersSaved.value !== '' && JSON.stringify(agentTimers.value) !== agentTimersSaved.value;
    try {
      const hasAssembly = agentAssembly.value !== null;
      if (hasAssembly && agentAssemblyDirty.value) {
        const a = assemblyOf(rawSnapshot);
        // settings per-name 浅合并（服务端语义——M22 D5）：全量快照幂等，
        // 既有未编辑字段原样回写（值不变 = 合并无操作）。
        const patch: AssemblyPatch = {
          rows: { include: a.tools.include, exclude: a.tools.exclude },
          settings: a.settings as Record<string, Record<string, unknown> | null>,
        };
        const saved = await saveAssembly(targetId, patch);
        if (targetId !== agentId.value) return false; // 保存期间已切走：不回写他人状态
        agentAssembly.value = saved.assembly;
        syncAssemblyFields(saved.assembly);
      }

      // 其余 Agent 配置仍走 agents/update-config；装配字段不重复写。
      const config = { ...rawSnapshot };
      if (hasAssembly) {
        delete config.presets;
        delete config.tools;
        delete config.settings;
        delete config.disabledTools;
        delete config.disabledSettings;
        delete config.plugins;
      }
      const saved = await saveAgentConfig(targetId, {
        config,
        sysContent: sysSnap,
        agentContent: agentSnap,
        unitsSaved: agentUnitsSaved.value,
      }, defaultRpc);
      if (targetId !== agentId.value) return false; // 保存期间已切走：不回写他人基线
      // 单元 diff 基线随已发补丁刷新（服务端语义回放）——下一次保存以新基线算 diff
      if (saved.unitsAfter !== undefined) agentUnitsSaved.value = saved.unitsAfter;
      if (agentAssembly.value !== null) await refreshAssembly(targetId);
      agentSaved.value = stateKey();
      if (timersDirtyOnEntry) {
        const ok = await saveTimersFor(targetId, timersSnapshot);
        if (!ok) {
          error.value = `配置已保存，但定时任务保存失败: ${error.value}`;
          return false;
        }
      }
      return true;
    } catch (e) {
      error.value = `保存失败: ${errMsg(e)}`;
      return false;
    }
  }

  /** 保存定时任务（身份快照版：saveAgent 携带进入时的目标与数据调用）。
   *  回包仅在"本地未继续编辑"时应用——保存 in-flight 期间用户又动了条目的话，
   *  服务端回显会把新编辑冲掉（丢失更新）。 */
  async function saveTimersFor(targetId: string, entries: TimerEntry[]): Promise<boolean> {
    const sentSnapshot = JSON.stringify(entries);
    try {
      const data = await timerApi.saveAgentTimers(targetId, entries, defaultRpc);
      if (targetId !== agentId.value) return true; // 已切走：成功但不回写他人状态
      if (JSON.stringify(agentTimers.value) === sentSnapshot) {
        agentTimers.value = data.entries;
      }
      agentTimersSaved.value = JSON.stringify(agentTimers.value);
      return true;
    } catch (e) {
      error.value = errMsg(e);
      return false;
    }
  }

  // ── Agent 删除（RPC 经 rosterApi 同宿直连；成功后重拉元数据刷新清单——
  //    新建的 RPC 归 AgentCreateDialog 自管，cr-1726） ──
  async function removeAgent(id: string): Promise<boolean> {
    error.value = '';
    try {
      await deleteAgentRpc(id, defaultRpc);
      await loadMeta();
      return true;
    } catch (e) {
      error.value = errMsg(e);
      return false;
    }
  }

  /** 重置 Agent 编辑态（取消选中 / 节宿主卸载时调用——「已放弃」的编辑不复活） */
  function resetAgent(): void {
    agentLoadSeq++; // 使在途 loadAgent 响应全部过期
    clearAgentState();
  }

  /** 撤销未保存编辑（页头常驻「撤销更改」）：草稿回到保存基线——配置 / 双文档 /
   *  定时任务各自从基线快照还原；装配两键随已装载的装配视图回位（基线键序同步，
   *  见 syncAssemblyFields）。头像上载即时落盘、不在草稿面，不随撤销回退。 */
  function revertAgent(): void {
    if (agentSaved.value === '') return;
    const saved = JSON.parse(agentSaved.value) as {
      config: Raw; sysEnabled: boolean; sysContent: string; agentEnabled: boolean; agentContent: string;
    };
    agentRaw.value = saved.config;
    sysEnabled.value = saved.sysEnabled;
    sysContent.value = saved.sysContent;
    agentEnabled.value = saved.agentEnabled;
    agentContent.value = saved.agentContent;
    if (agentTimersSaved.value !== '') agentTimers.value = JSON.parse(agentTimersSaved.value);
    if (agentAssembly.value !== null) syncAssemblyFields(agentAssembly.value);
  }

  // ── wire 订阅（装配热刷新；宿主卸载时 dispose） ──
  const disposeWs = defaultRpc.onEvent((type: string, args: unknown[]) => {
    if (type === 'agents/updated') {
      const cfg = args[0] as { id?: string } | undefined;
      if (cfg?.id && cfg.id === agentId.value) void refreshAssembly(cfg.id);
      return;
    }
    if (type === 'plugin/updated') {
      // 插件域变化会改变装配视图：当前 Agent 刷新（装配通道启用时）
      if (agentId.value) void refreshAssembly(agentId.value);
    }
  });
  // 重连恢复位（cr-948）：断连窗口 agents/updated / plugin/updated 帧丢失
  //  → 装配视图停在旧态。onOpen（普通闪断）按需刷当前 Agent；onEpoch（宿主
  //  换代——插件装载面可能整体变化）元数据 + 装配全刷。失败退避重试。
  //  loadMeta 内部 allSettled 不外抛——重试链需显式失败信号，包一层判 error。
  const resync = (meta: boolean): void => {
    if (meta) void resyncRetry('agentSettings.meta', async () => {
      await loadMeta();
      if (error.value) throw new Error(error.value);
    });
    // refreshAssembly 吞错写 agentAssemblyError（已有视图时保留旧数据）——
    // 重试链经该标志感知失败
    if (agentId.value && assemblyWanted()) void resyncRetry('agentSettings.assembly', async () => {
      await refreshAssembly(agentId.value);
      if (agentAssemblyError.value) throw new Error(agentAssemblyError.value);
    });
  };
  const disposeOpen = defaultRpc.onOpen?.(() => resync(false)) ?? (() => undefined);
  const disposeEpoch = defaultRpc.onEpoch?.(() => resync(true)) ?? (() => undefined);

  return {
    // 状态
    llmSchemas, pools, agents,
    schemaUnits, globalSettings,
    loading, error,
    agentId, agentRaw, agentEffective, agentRows, agentUnitsSaved,
    sysContent, sysEnabled, agentContent, agentEnabled,
    agentTimers, agentDirty,
    agentAssembly, agentAssemblyDirty, agentAssemblyError,
    // 动作
    loadMeta, loadAgents, loadAgent,
    saveAgent, resetAgent, revertAgent,
    removeAgent,
    disposeWs, disposeOpen, disposeEpoch,
  };
}
