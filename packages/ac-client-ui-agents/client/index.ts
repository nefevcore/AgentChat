/// <reference lib="dom" />
// ============================================================
// ac-client-ui-agents/client/index.ts —— agents 域前端行 client 半边
//（M27.1，D19 改裁：ac-client-ui-* 独立 UI 行包）
//
// 自 webui/src/clients/roster.ts 迁入（S3-1b 行包 → M27.1 独立行）。
// 层 2 身份面 + agents 域写面（服务名 'roster' 与服务端占名无碰撞，D22 查重）：
//   · RosterCore（纯 reactive 核心，零 cordis）+ RosterService（壳）；
//     Core 与壳分离的服务面收益：跨域消费面经取用口 useRosterCore
//     （rosterAccess.ts——M28 §4.2 起 pinia 门面退役：app 内绑
//     ctx.roster.core 单一事实源；无 runtime 回落模块级单例）；
//   · 名册/预设/选择 + 显示名/头像解析 + 名册刷新/活跃提升/头像同步；
//   · lastContext 持久化经 ac-client-runtime 共享小件；
//   · 可摘除性（M27.1 双向）：卸本行 → ctx.roster 不可解析 →
//     消费面经取用口回落独立 Core（宿主不残废）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext, type RpcClientFace, loadLastContext, saveLastContext, clearLastContextIf, VIEWER_ID } from 'ac-client-runtime';
import { computed, defineAsyncComponent, ref, type ComputedRef, type Ref } from 'vue';
import { parseKey } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B4）
import { avatarUrl } from './rosterApi.ts'; // 头像 URL 合成（cr-1642：头像三函数下沉 rosterApi——共享面归位）
import { requestAgentHeaderAction } from './headerActionsBus.ts';
import type { HeaderWidgetOwnerData } from 'ac-client-ui-conversation/client/api';
import type { PrimaryPanelMeta } from 'ac-client-ui-layout/client/api';
import { enterAgentsPanel } from './panelEntry.ts'; // Agent 列表面板入口策略（cr-1896）
import { traceSwitch } from 'ac-client-runtime'; // 会话切换时间戳追踪（诊断用——owning = ac-client-runtime）

// ---- 域契约（契约随 UI 行走：owning = ac-client-ui-agents） ----

/** Agent 名册条目（owning = ac-client-ui-agents；历史自 webui types.ts/api/roster.ts 迁入） */
export interface AgentInfo {
  id: string;
  name: string;
  description: string;
  avatar?: string | null;
  avatarVersion?: string;
  lastActivity?: number;
  /** 最后一条消息摘要（P4：runs/snapshot 尾部记录合成；实时侧由 bumpAgent 覆盖） */
  lastMessage?: {
    role: string;
    content: string;
    timestamp: string;
    agent_id?: string;
  } | null;
  virtual?: boolean;
  hasActiveSession?: boolean;
  /** 模式/行内档位（cr-953 结构化；cr-1082：access 随轴退役——投影已停，字段容忍存量 wire） */
  access?: string;
  toolMode?: string;
  levels?: Record<string, unknown>;
  /** 模型配置透传（"未配置模型"警示态判定用） */
  model?: string;
  provider?: string;
}

/** 预设 Agent 目录条目（空会话默认路由目标；ac-agent-presets 物化） */
export interface AgentPresetInfo {
  id: string;
  name: string;
  label: string;
  description: string;
  default: boolean;
  /** 头像（cr-1739：预设头像随模板自带——宿主 agents/presets 注入 hasAvatar/
   *  avatarVersion，URL 合成与名册同口径；无头像 / 旧宿主无字段 = null） */
  avatar?: string | null;
  avatarVersion?: string;
}

interface PAgentConfig {
  id: string;
  model?: string;
  provider?: string;
  virtual?: boolean;
  system?: string;
  name?: string;
  description?: string;
  access?: string;
  toolMode?: string;
  levels?: Record<string, unknown>;
  llmParams?: Record<string, unknown>;
  tools?: unknown;
  settings?: Record<string, unknown>;
  maxSteps?: number;
  /** 真有头像（agentStore 探测；ac-web-api 注入）——为 false 时前端不产 URL */
  hasAvatar?: boolean;
  /** 头像版本（size:mtimeMs；ac-web-api 注入）——版本化 URL 的 v 参数（cr-82） */
  avatarVersion?: string;
}

/** snapshot 会话尾部摘要（runs/snapshot conversations[].last） */
interface PConvTail {
  conversationId: string;
  updatedAt?: number;
  last?: { role: string; text: string; ts: string; agent_id?: string; name?: string };
}

/** session/roster 行（cr-1185 名册单源——宿主 roster 小表零盘读投影） */
interface PRosterRow {
  key: string;
  kind: 'pair' | 'single' | 'group' | 'other';
  lastSpeechAt: string | null;
  lastAgent: string | null;
  lastRole: string | null;
  lastText: string | null;
  lastAt: string | null;
  speech: number;
  total: number;
  /** 发言行数（runs/snapshot messageCount 同源——前端名册不消费，契约同形） */
  messageCount: number;
}

/** AgentConfig[] + running + snapshot → AgentInfo[]（名册合成：name←
 *  name??description（显示名单源 + 存量回退）；头像恒指真实端点，404 由
 *  <img> onerror 回退；P4/M19：名册活动源 = viewer⇄agent 直答对桶
 *  pairKey(viewer, agent)——lastActivity ← 桶 updatedAt，lastMessage ←
 *  尾部记录（说话人 = 尾部 name） */
export function toAgentList(
  configs: PAgentConfig[],
  running: Array<{ agentId: string; conversationId: string }> = [],
  conversations: PConvTail[] = [],
): { agents: AgentInfo[] } {
  const runningAgents = new Set(running.map((r) => r.agentId));
  // 对桶 → 名册键（viewer 对桶取另一端；旧 agentId 桶直存兜底）
  //（M29 P1-1：VIEWER_ID 收敛 runtime 单源——ref 形态，比较用点取 .value）
  const viewer = VIEWER_ID.value;
  const convOf = new Map<string, PConvTail>();
  for (const c of conversations) {
    const s = parseKey(c.conversationId);
    if (s.shape === 'pair' && (s.left === viewer || s.right === viewer)) {
      const other = s.left === viewer ? s.right : s.left;
      const prev = convOf.get(other);
      if (!prev || (c.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) convOf.set(other, c);
    } else if (s.shape !== 'pair') {
      convOf.set(c.conversationId, c);
    }
  }
  return {
    agents: configs.map((c) => {
      const conv = convOf.get(c.id);
      const last = conv?.last;
      return {
        id: c.id,
        // 显示名：name 单源（description 回退 = 存量档未物化前的兼容）
        name: c.name ?? c.description ?? c.id,
        description: c.description ?? '',
        // 头像 URL 只在真有头像时产生（hasAvatar 由 agents/list 注入；
        // 无头像 → null → 消费端 plainFallback 纯 icon 占位，零 404 探测。
        // 版本化 URL（cr-82）：v=avatarVersion（size:mtimeMs）→ 路由侧恒回
        // immutable 长缓存，浏览器/WebView 磁盘缓存直接命中零请求；头像变更
        // → 版本变 → URL 变 → 自动失效重取。旧后端无 avatarVersion：回退
        // 无参 URL（no-cache + ETag 验证），行为同旧版——与 avatarUrl 的
        // 缓存破坏回退（?t=）语义不同，不并源。
        avatar: c.hasAvatar === false ? null : rosterAvatarUrl(c.id, c.avatarVersion),
        virtual: c.virtual,
        hasActiveSession: runningAgents.has(c.id),
        ...(c.model ? { model: c.model, ...(c.provider ? { provider: c.provider } : {}) } : {}),
        ...(c.toolMode !== undefined ? { toolMode: c.toolMode } : {}),
        ...(c.levels !== undefined ? { levels: c.levels } : {}),
        ...(conv?.updatedAt ? { lastActivity: conv.updatedAt } : {}),
        ...(last
          ? {
              lastMessage: {
                // 中性格式（D13）：归属优先 agent_id，旧 baked 行回落 name；
                // 气泡侧 = 说话人是否 viewer（旧 user 行视作 viewer 侧）
                role:
                  last.role === 'user' ||
                  (last.agent_id ?? last.name) === viewer
                    ? 'user'
                    : 'agent',
                content: last.text.slice(0, 80),
                timestamp: last.ts,
                agent_id: last.agent_id ?? last.name ?? (last.role === 'user' ? 'user' : c.id),
              },
            }
          : {}),
      };
    }),
  };
}

/** 名册行 → PConvTail 投影（session/roster 行 → toAgentList 既有合成管线）
 *  · updatedAt（lastActivity 排序键）= 发言口径时标回落活动口径（roster
 *    双口径都有——比 snapshot 的 stat mtime 更准）；
 *  · last 身份 = lastAgent（账本原形：入站用户行 agent_id 'user'）——
 *    toAgentList 端归一 role（cr-1142 同判）。 */
function rosterToTails(rows: PRosterRow[]): PConvTail[] {
  const at = (r: PRosterRow): number => {
    const t = Date.parse(r.lastSpeechAt ?? r.lastAt ?? '');
    return Number.isFinite(t) ? t : 0;
  };
  return rows
    .filter((r) => r.kind === 'pair' && (r.lastSpeechAt !== null || r.lastAt !== null))
    .map((r) => ({
      conversationId: r.key,
      updatedAt: at(r),
      ...(r.lastSpeechAt !== null
        ? {
          last: {
            role: r.lastAgent === 'user' ? 'user' : 'assistant',
            text: r.lastText ?? '',
            ts: r.lastSpeechAt,
            ...(r.lastAgent !== null && r.lastAgent !== 'user' ? { agent_id: r.lastAgent } : {}),
          },
        }
        : {}),
    }));
}

/** Agent 名册（cr-1185：名册活动面单源 = session/roster——脱离 runs/snapshot；
 *  RPC 失败静默降级旧形态〔空活动面〕。纯读——冷启动子集由宿主
 *  warm-up 分片填充 + session/roster-warmed 帧通知重拉） */
export async function fetchAgents(rpc: Pick<RpcClientFace, 'call'>): Promise<{ agents: AgentInfo[] }> {
  const [agentsR, statsR, rosterR] = await Promise.all([
    rpc.call<{ agents: PAgentConfig[] }>('agents/list'),
    rpc.call<{ running: Array<{ agentId: string; conversationId: string }> }>('conversation/stats'),
    rpc
      .call<{ rows?: PRosterRow[] }>('session/roster')
      .catch(() => undefined),
  ]);
  return toAgentList(agentsR.agents, statsR.running, rosterToTails(rosterR?.rows ?? []));
}

/** agents/presets wire 条目（宿主 face-ops registerIdentity——头像字段与 agents/list 同口径，cr-1739） */
interface PAgentPreset extends AgentPresetInfo {
  hasAvatar?: boolean;
}

export async function fetchAgentPresets(rpc: Pick<RpcClientFace, 'call'>): Promise<{ presets: AgentPresetInfo[] }> {
  const r = await rpc.call<{ presets?: PAgentPreset[] }>('agents/presets');
  return {
    presets: (r.presets ?? []).map(({ hasAvatar, avatarVersion, ...preset }) => ({
      ...preset,
      // 头像严格口径（cr-1739；与名册的乐观回退不同）：hasAvatar=true 才合成——
      // 预设此前从无头像 URL，旧宿主无字段 = 无头像，不盲打 404
      avatar: hasAvatar === true ? rosterAvatarUrl(preset.id, avatarVersion) : null,
      ...(avatarVersion !== undefined ? { avatarVersion } : {}),
    })),
  };
}

/** 名册侧头像 URL（cr-82 版本化 v=——无版本 = 无参 URL；与 avatarUrl 的时间戳
 *  回退〔?t=〕语义不同，不并源）。名册与预设清单共用（cr-1739） */
function rosterAvatarUrl(id: string, version?: string): string {
  return `/api/agents/${encodeURIComponent(id)}/avatar${version ? `?v=${encodeURIComponent(version)}` : ''}`;
}

// ---- 名册核心 + 服务面 ----

/** 名册核心（纯 reactive；零 cordis——门面独立模式复用） */
export class RosterCore {
  readonly agents: Ref<AgentInfo[]> = ref([]);
  readonly activeAgentId: Ref<string> = ref('');
  /** 预设 Agent 目录（agents/presets RPC——ac-agent-presets 物化；拉取失败回退空，defaultPresetId 落 '__standard__' 字面量） */
  readonly presets: Ref<AgentPresetInfo[]> = ref([]);

  private lastActiveAgent = '';
  private rpc: Pick<RpcClientFace, 'call'> | null = null;

  /** RPC 面注入（RosterService 构造器调用口 + conversation 集成测试 rpc 桩
   *  注入口——保持公有；门面独立模式 = null → 拉取静默跳过） */
  bindRpc(rpc: Pick<RpcClientFace, 'call'>): void {
    this.rpc = rpc;
  }

  /** 名册在途共享（cr-1776）：首屏 SessionList / AgentList / RunTrackingPanel /
   *  chat-core 启动链多路同拍 requestAgents——共享同一趟 agents/list +
   *  conversation/stats + session/roster 三帧（宿主逐帧串行分发，重复帧直接
   *  叠加首屏阻塞）。setAgents 随航班落一次；每个调用方的 onLoaded 都随航班
   *  落定触发（各自收口刷新指示 / 恢复选中链）。共享的是 Promise 不是结果
   *  缓存：落定即释放，下一拍重算新鲜度（singleBoard.refreshFlight 同手法）。 */
  private agentsFlight: Promise<AgentInfo[]> | null = null;

  /** 名册刷新（Port B）：fetchAgents 汇聚 → setAgents；可选回调承接
   *  恢复选中链（chat store 的 tryRestore 逻辑在响应后执行）。
   *  返回拉取 Promise（失败静默——调用方 await 收口刷新指示；无 rpc = 立即落定）。 */
  requestAgents(onLoaded?: (agents: AgentInfo[]) => void): Promise<void> {
    if (!this.rpc) return Promise.resolve();
    void this.fetchPresets();
    this.agentsFlight ??= fetchAgents(this.rpc)
      .then((d) => { this.setAgents(d.agents); return d.agents; })
      .finally(() => { this.agentsFlight = null; });
    return this.agentsFlight.then((agents) => { onLoaded?.(agents); }).catch(() => undefined);
  }

  /** 预设目录在途共享（cr-1776）：随 requestAgents 各路并发只发一趟 agents/presets */
  private presetsFlight: Promise<void> | null = null;

  private fetchPresets(): Promise<void> {
    if (!this.rpc) return Promise.resolve();
    this.presetsFlight ??= fetchAgentPresets(this.rpc)
      .then((d) => { this.presets.value = d.presets; })
      .catch(() => undefined) // 预设目录拉取失败：保持空（Session 下拉退化为普通 Agent 列表）
      .finally(() => { this.presetsFlight = null; });
    return this.presetsFlight;
  }


  /** 默认预设（空 Agent 会话的路由目标；未拉到时回退 __standard__） */
  readonly defaultPreset: ComputedRef<AgentPresetInfo | null> = computed(() =>
    this.presets.value.find(p => p.default) ?? this.presets.value.at(0) ?? null,
  );
  readonly defaultPresetId: ComputedRef<string> = computed(() => this.defaultPreset.value?.id ?? '__standard__');

  selectAgent(agentId: string): void {
    traceSwitch('active-id', agentId || '(反选为空)');
    // Toggle: 点击已选中的 Agent 取消选择
    if (this.activeAgentId.value === agentId) {
      this.activeAgentId.value = '';
      clearLastContextIf('agent');
      return;
    }
    this.activeAgentId.value = agentId;
    saveLastContext({ kind: 'agent', id: agentId });
  }

  /** 清空选中（groups/singles 域互斥用——不写 lastContext，与直写 ref 旧行为等价） */
  clearSelection(): void {
    this.activeAgentId.value = '';
  }

  setAgents(list: AgentInfo[]): void {
    this.agents.value = list.sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  }

  bumpAgent(role: string, content: string): void {
    this.bumpAgentById(this.activeAgentId.value, role, content);
  }

  bumpAgentById(agentId: string, role: string, content: string): void {
    if (!agentId || !content) return;
    const idx = this.agents.value.findIndex(a => a.id === agentId);
    if (idx === -1) return;
    this.agents.value[idx] = {
      ...this.agents.value[idx],
      lastMessage: { role, agent_id: role === 'user' ? VIEWER_ID.value : agentId, content: content.slice(0, 80), timestamp: new Date().toISOString() },
      lastActivity: Date.now(),
    };
    this.agents.value.sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  }

  /** 面板入口策略落点（cr-1896）：上次 Agent 可恢复则恢复（tryRestoreLastAgent——
   *  lastContext=agent 且名册在场），否则名册首位（最近活跃——与列表同序）；名册空
   *  → null 不动。调用前提 = 主区不在本域（Agent / 群均未选中且不在独立会话）——
   *  selectAgent 是 toggle，已选中同一 Agent 再调会反选，判据由调用方
   *  （panelEntry.enterAgentsPanel）持。 */
  enterDefaultAgent(): string | null {
    const restored = this.tryRestoreLastAgent();
    if (restored) return restored;
    const first = this.agents.value.at(0);
    if (first === undefined) return null;
    this.selectAgent(first.id);
    return first.id;
  }

  /** 刷新恢复：上次上下文是 agent pair 时恢复选中（single/group 上下文不在此恢复） */
  tryRestoreLastAgent(): string | null {
    const ctx = loadLastContext();
    if (ctx?.kind === 'agent' && !this.activeAgentId.value) {
      this.lastActiveAgent = ctx.id;
      const found = this.agents.value.find(a => a.id === this.lastActiveAgent);
      if (found) {
        this.selectAgent(this.lastActiveAgent);
        this.lastActiveAgent = '';
        return ctx.id;
      }
    }
    return null;
  }

  /** 根据 agent_id 获取头像 URL：名册 → 预设目录（cr-1739：预设头像随模板
   *  自带、预设不进名册——预设清单是第二读面）；均未命中（已删 Agent/user
   *  视角 ID/无头像预设）→ null——消费端用 plainFallback 纯 icon 占位，杜绝
   *  盲打 404 的头像探测 */
  getAgentAvatar(id: string): string | null {
    return this.agents.value.find(a => a.id === id)?.avatar
      ?? this.presets.value.find(p => p.id === id)?.avatar
      ?? null;
  }

  /** 头像变更（上传/删除成功）后同步名册：上传 → 换版本化 URL（v=size:mtimeMs，
   *  cr-82）强制各视图 <img> 重取（常量 URL 浏览器不会对同 src 重新请求）；
   *  删除 → 置 null 回退首字。无 avatarVersion 的旧后端退回时间戳。 */
  refreshAvatar(agentId: string, present: boolean, version?: string): void {
    const idx = this.agents.value.findIndex(a => a.id === agentId);
    if (idx === -1) return;
    this.agents.value[idx] = {
      ...this.agents.value[idx],
      ...(present ? { avatarVersion: version } : { avatarVersion: undefined, avatar: null }),
      ...(present ? { avatar: avatarUrl(agentId, version) } : {}),
    };
  }

  /** 根据 agent_id 获取显示名称（Agent 列表 → 预设目录 → id 兜底） */
  getAgentName(id: string): string {
    const agent = this.agents.value.find(a => a.id === id);
    if (agent?.name) return agent.name;
    const preset = this.presets.value.find(p => p.id === id);
    return preset?.name || id;
  }

  /** 是否预设 Agent（插件内置预设；无实体配置，设置面板不适用） */
  isPreset(id: string): boolean {
    return this.presets.value.some(p => p.id === id);
  }
}

/** roster 服务面：Core 的透传（读面 + 写面；§0.3 层 2 身份面） */
export class RosterService extends Service {
  readonly core = new RosterCore();

  // ── 读面（身份面：名册/预设/显示名/头像；defaultPreset 为 Core 内部
  //  派生——消费面一律 defaultPresetId，透传行 cr-329 死口清理）──
  readonly agents = this.core.agents;
  readonly presets = this.core.presets;
  readonly activeAgentId = this.core.activeAgentId;
  readonly defaultPresetId = this.core.defaultPresetId;

  constructor(ctx: Context) {
    super(ctx, 'roster');
    this.core.bindRpc((ctx as ClientContext).rpc);
  }

  getAgentAvatar(id: string) { return this.core.getAgentAvatar(id); }
  getAgentName(id: string) { return this.core.getAgentName(id); }
  isPreset(id: string) { return this.core.isPreset(id); }

  // ── 写面（名册刷新/选中/活跃提升/头像同步）──
  requestAgents(onLoaded?: (agents: AgentInfo[]) => void) { return this.core.requestAgents(onLoaded); }
  selectAgent(agentId: string) { this.core.selectAgent(agentId); }
  clearSelection() { this.core.clearSelection(); }
  setAgents(list: AgentInfo[]) { this.core.setAgents(list); }
  bumpAgent(role: string, content: string) { this.core.bumpAgent(role, content); }
  bumpAgentById(agentId: string, role: string, content: string) { this.core.bumpAgentById(agentId, role, content); }
  tryRestoreLastAgent() { return this.core.tryRestoreLastAgent(); }
  refreshAvatar(agentId: string, present: boolean, version?: string) { this.core.refreshAvatar(agentId, present, version); }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** roster 身份面（层 2 对象层 + agents 域写面）：名册/预设/选择 + 显示名/头像解析 */
    roster: RosterService;
  }
}

/** roster 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const rosterClientPlugin = clientPlugin({
  name: 'ac-client-ui-agents.client',
  inject: ['rpc', 'slots'],
  async apply(ctx: ClientContext) {
    await ctx.plugin(RosterService);
    // agents 名册面板（M28 P2：原 sidebar ListPanelsHost 内联面板迁入；
    // list-panel:domain 选举席贡献——壳按 ui.primaryPanel × meta.panel 选举；
    // meta.enter = 入口策略 cr-1896：进面板落 Agent 直聊，落点逻辑住 panelEntry.ts
    // ——跨域服务可选探测（壳在启动链之后调用、调前先收覆盖层））
    ctx.slots.inject('primary-sidebar:domain', () =>
      ctx.slots.register('primary-sidebar:domain', {
        id: 'webui-domain-agents.panel',
        component: defineAsyncComponent(() => import('./AgentListHost.vue')),
        meta: {
          panel: 'agents',
          enter: () => enterAgentsPanel({ roster: ctx.get('roster')?.core, groups: ctx.get('groups'), singles: ctx.get('singleBoard') }),
        } satisfies PrimaryPanelMeta,
      }),
    );
    // Agent 设置节（M28 P2 settings 退化：原 SettingsPanel 内联 agents 节
    // 迁入——列表/编辑双态 Host；settings:section 选举席贡献。左树数据化：
    // meta.label 叶词条 + 顶层 order 叶序——壳按席位条目派生树叶）
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-domain-agents.settings',
        component: defineAsyncComponent(() => import('./AgentSettingsHost.vue')),
        order: 10,
        meta: { section: 'agents', label: 'Agent 设置', group: 'main' }, // 常用区首叶（cr-1771）
      }),
    );
    // 会话头 Agent 动作族（会话区重构自 ConversationView 内联迁域归位：
    // conversation:header-widget 贡献 order 30——direct 形态「Agent 配置」
    // 按钮 + 更多菜单（删除 Agent，确认弹窗随件内迁））
    ctx.slots.inject('conversation:header-widget', () =>
      ctx.slots.register('conversation:header-widget', {
        id: 'agent-actions',
        component: defineAsyncComponent(() => import('./AgentHeaderActions.vue')),
        order: 30,
      }),
    );
    // 窄屏溢出菜单项（cr-1799：conversation:header-menu 数据席——与 header-widget
    // 同一份 owner 上下文按形态自 gate〔direct + 有目标 Agent〕；onClick 经
    // headerActionsBus 转交挂载中的 AgentHeaderActions 执行〔配置面板 / 删除
    // 确认弹窗住那里〕；预设 Agent 无实体配置 → 配置项不供，与按钮 showSettings
    // 同判据。效应须返回撤销函数——inject 效应「已执行」的判据是返回值
    // （ac-client-runtime slots.ts runInjectEffects），空返回会被 seats-audit
    // 记作挂起）
    ctx.slots.inject('conversation:header-menu', () => {
      const offs = [
        ctx.slots.register('conversation:header-menu', {
          id: 'agent-settings',
          order: 30,
          meta: {
            def: (data: unknown) => {
              const d = data as HeaderWidgetOwnerData;
              // roster 经 ctx.get 软取（cr-1997）：本插件 fiber 只 inject rpc / slots，
              // 直接属性访问 ctx.roster 撞 cordis inject 检查（cannot get property
              // without inject）——def 在渲染期求值，异常上抛 = perspective-host
              // entry 退位（主区崩）。roster 由本插件自提供，use-time 软取恒在场
              //（同款：上方 primary-sidebar enter 的 ctx.get('roster')）。
              return d.form === 'direct' && d.agentId && ctx.get('roster')?.isPreset(d.agentId) !== true
                ? { id: 'agent-settings', label: 'Agent 配置', icon: 'settings', onClick: () => requestAgentHeaderAction('settings') }
                : null;
            },
          },
        }),
        ctx.slots.register('conversation:header-menu', {
          id: 'agent-delete',
          order: 31,
          meta: {
            def: (data: unknown) => {
              const d = data as HeaderWidgetOwnerData;
              return d.form === 'direct' && d.agentId
                ? { id: 'agent-delete', label: '删除 Agent', icon: 'trash', danger: true, onClick: () => requestAgentHeaderAction('delete') }
                : null;
            },
          },
        }),
      ];
      return () => { for (const off of offs) off(); };
    });
  },
});

export default rosterClientPlugin;
