// ============================================================
// ac-client-ui-conversation/client/index.ts —— conversation 基础件
// client 半边
//
// 职责：
//   · 内置 final 消息视图出厂批次（message:final-view keyed seat）；
//   · **会话服务 ctx.sessions**：统一信息流核心（FeedCore：per-dialog
//     分区 = scope 键、流式 ingest 状态机、历史分页投影管线）+ 会话动作
//     核心（ChatCore：发送/中断/排队/交互/预览/压缩反馈）——「域投影 +
//     服务面」的 conversation 形态。rpc 传输经 ctx.rpc 契约面注入。
// 双模门面（webui stores/feed.ts / stores/chat.ts）回落独立实例供既有
// 测试族（传 wireRpc）。服务名 'sessions' 与服务端 'session' 单数占名
// 无碰撞。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent, reactive, watch } from 'vue';
import { createFeedCore, type FeedCore, type FeedView } from './feed-core.ts';
import { parseDialogId, bucketKey } from './feed.ts';
import { createUnreadStore, type UnreadStore } from './unreadStore.ts';
import type { DialogId } from './feed.ts';
import { createChatCore, type ChatCore } from './chat-core.ts';
import { createQueuedDockStore } from './useQueuedMessages.ts';
import { chatPresence } from './chatOps.ts';
import { HEADER_MENU_SLOT } from './header/headerMenu.ts';
import { VIEWER_ID } from './viewer.ts';

// talk 视角组件（异步：node 环境消费本模块〔portb-e2e 等〕不求值 .vue
// 视图链——useMarkdown 模块级触 document；浏览器首渲染时才装载）。
const ConversationViewAsync = defineAsyncComponent(() => import('./ConversationView.vue'));
// Token 仪表（conversation:header-widget 出厂贡献 order 20——direct/single
// 上下文占用仪表；异步同上）
const TokenGaugeAsync = defineAsyncComponent(() => import('./header/TokenGauge.vue'));
// System Prompt aux 选区宿主（宽屏对照阅读面板 + 意图消费面）
const SystemPromptPanelHostAsync = defineAsyncComponent(() => import('./SystemPromptPanelHost.vue'));
// 文件编辑追踪选区宿主（会话文件编辑纵览：逐文件统计 + 初版↔终版 diff）
const FileEditsPanelHostAsync = defineAsyncComponent(() => import('./FileEditsPanelHost.vue'));
// 设置「默认会话设置」节宿主（settings:section 出厂贡献 order 12；异步同上）
const SessionDefaultsSectionAsync = defineAsyncComponent(() => import('./SessionDefaultsSection.vue'));
// 设置「通知」节宿主（cr-2160 / R9：通知总开关 + 锁屏隐藏内容）
const NotifyPrefsSectionAsync = defineAsyncComponent(() => import('./NotifyPrefsSection.vue'));
// 设置「只读会话模式」节宿主（cr-2161 / S1）
const ReadOnlySectionAsync = defineAsyncComponent(() => import('./ReadOnlySection.vue'));
// 自定义面板 dock 卡（conversation:dock-widget 出厂贡献 order 13；异步同上）
const PanelDockAsync = defineAsyncComponent(() => import('./PanelDock.vue'));

// ------------------------------------------------------------
// message:final-view 契约词表（SLOT_KEY/MessageViewDef 单源住
// messageViews.ts 解析面；解析面 = resolveMessageView/registerMessageView）
// ------------------------------------------------------------

import { SLOT_KEY, type MessageViewDef } from './messageViews.ts';
import { useUiStore, mobileFace } from 'ac-client-ui-layout/client/api';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';

/** 内置 final 消息视图出厂清单（user/assistant——内置 id 无 renderer，
 * 走 TurnDisplayItem 内建分支；与 webui messageViews BUILTIN 同源） */
const BUILTIN_MESSAGE_VIEWS: MessageViewDef[] = [
  { id: 'user', match: (turn) => turn.agent_id === VIEWER_ID.value },
  { id: 'assistant', match: () => true }, // 兜底：其他一律 assistant 视图
];

import { INJECT_VIEW_SLOT, bindInjectCardViews } from './injectCardViews.ts';
import { PANEL_VIEW_SLOT, bindPanelViews, panelViewTypes } from './panelViews.ts';
import { createPanelPresence, presenceKeyOfDialog } from './panelPresence.ts';

// ------------------------------------------------------------
// SlotMap 类型化声明：composer 上方任务追踪 dock 卡列席位
//（conversation:dock-widget——第一段 = 宿主件）。owner props = 会话桶
// 归属（ComposerDock 传入）。message:final-view 席位由 message 域
// owning 件（conversation）声明。
// ------------------------------------------------------------
declare module 'ac-client-slots' {
  interface SlotMap {
    /** 任务追踪 dock 卡列（composer 上方；三态契约：undefined=不可用静默 / null|空=不渲染）。
     *  scope:'session'——store 座位实例轴按 conversationId 实例化（排队
     *  dock 核心态 per-conversation 驻轴）。键名第一段 = 席位宿主 owning 件
     *  ——与声明归属同源；内容域 tracking 不入键，域归属由本件 SlotMap 承载。
     *  宿主件 ComposerDock 取位置语义——不预设列内容 */
    'conversation:dock-widget': {
      kind: 'list';
      scope: 'session';
      props: { agentId?: string | null; conversationId?: string | null };
    };
    /** 会话头动作区（list，order 序——jobs chip（jobs 行 order 10）/ Token
     *  仪表（本行 order 20）/ Agent·single 动作（agents·singles 行 order 30）
     *  等贡献；
     *  ownerProps = 会话形态与目标 Agent，贡献按 form 自取自gate——群/pair
     *  形态全部自隐。与 conversation:dock-widget 同构的头部姿势） */
    'conversation:header-widget': {
      kind: 'list';
      props: {
        form: 'direct' | 'group' | 'single' | 'pair';
        agentId?: string | null;
        conversationId?: string | null;
        single?: unknown;
      };
    };
    /** 会话头溢出菜单项位（窄屏动作折叠：数据席——HeaderOverflowMenu
     *  渲染按钮、贡献只供 meta.def〔HeaderMenuDef：静态描述子 | owner 上下文
     *  求值函数，与 header-widget 同一份 { form, agentId, conversationId,
     *  single } 按形态自 gate〕，order 升序稳定；activity-bar:more-menu 同构） */
    'conversation:header-menu': { kind: 'list'; data: true; public: true };
    /** 输入上下文提示位：ChatInput 工具栏左段 chip 位——域行按会话身份
     *  供「发这句话意味着什么」的上下文 chip（如前台判定会话「介入 · 不经判定」/
     *  任务会话「→ tk-xxx · steer」）；三态契约同 dock：null/空 = 不渲染。
     *  ownerProps = { form, conversationId, single }（贡献按形态自取自gate） */
    'conversation:composer-hint': {
      kind: 'list';
      props: {
        form: 'direct' | 'group' | 'single';
        conversationId?: string | null;
        single?: unknown;
      };
    };
    /** final 消息整卡视图（keyed final-view——match/priority 选举在解析面） */
    'message:final-view': { kind: 'list'; elect: true };
    /** 注入卡视图（keyed by kind——conversation 出厂通用卡兜底，域行注册
     *  专用卡（如 ac-client-ui-ask 注册的 durable-interaction）。未命中回落
     *  通用 ContextInjectCard）。 */
    'inject-card:view': { kind: 'list'; elect: true };
    /** 自定义组件面板视图（keyed by panel type——durable kind panel:<type> 切片；
     *  域行按 show_panel 的 type 注册组件 props { interaction, api }；未命中
     *  PanelDock 回落降级说明卡。账本同时是 panel/presence 在场回报的 types 源） */
    'panel:view': { kind: 'list'; elect: true };
  }
}

/** singles 会话键词汇锁：键库单源（isUuidKey，不在本地复写正则） */
import { isUuidKey } from 'ac-conv-keys';

interface ConversationClientOptions {
  /** 预留（对齐 cordis Service 构造签名形态） */
}

export class ConversationService extends Service {
  /** 统一信息流核心（per-dialog 分区 + 流式状态机 + 历史管线） */
  readonly feed: FeedCore;
  /** 会话动作核心（reactive 视图：feed 属性访问同 pinia store 解包语义） */
  readonly chat: ChatCore;

  static inject = ['rpc'];

  /** 未读徽章状态（计数器方案：take 对齐 + live bump + 点开即清） */
  readonly unread: UnreadStore;

  constructor(ctx: Context, options: ConversationClientOptions = {}) {
    super(ctx, 'sessions');
    void options;
    const rpc = (ctx as ClientContext).rpc;
    // 未读态纯本地、不持久化（无 localStorage 快照）——生产/测试同构
    this.feed = createFeedCore(rpc);
    this.chat = createChatCore(reactive(this.feed) as unknown as FeedView, rpc);
    // uuid 轴用户会话门控：子 Agent / Agent 间任务会话同住 uuid 键，
    // 其收束不亮会话徽章（无处可消）。判据 = singles 清单 presence（宿主 list
    // 已按账本名册分向）；清单未就绪（冷启动窗口）/ 域件缺席 = 放行照计
    // ——拿不准时放行，宿主计数器才是权威，下一次 take 归一。
    this.unread = createUnreadStore(rpc, {
      isUserSession: (uuid) => {
        // 域件可选探测（ctx.get——声明面非可选但运行期可摘，singles 行同款探测）
        const board = ctx.get('singleBoard') as { loaded: { value: boolean } } | undefined;
        return board === undefined || !board.loaded.value || chatPresence.knownSingles.has(uuid);
      },
    });
    // DialogId → host 计数器轴键（进入即清与活跃轴判定共用的单源映射）
    const axisOf = (id: DialogId | null): string | undefined => {
      if (id === null) return undefined;
      const { kind, key } = parseDialogId(id);
      if (kind === 'group' || kind === 'single') return key;
      // pair：轴键 = bucketKey(两端)——a|b → a~b（host 计数器键词法）
      const [a, b] = key.split('|');
      return a && b ? bucketKey(a, b) : undefined;
    };
    // 正在看的会话不计数（live 已可见）
    this.unread.setActiveAxis(() => axisOf(this.feed.activeDialogId.value));
    // 进入/离开会话即清（activeDialogId 变化 = 用户切换分区）：新轴清（进入
    // 即读）+ 旧轴定向清——「正在看」门控只拦前端 live bump，host 侧在观看期
    // 照累积（host 无「正在看」消费面）；不补清则 restart_host 后 take 水合
    // 回放会让已消徽章复活。
    watch(() => this.feed.activeDialogId.value, (id, prev) => {
      const axis = axisOf(id);
      if (axis !== undefined) this.unread.markRead(axis);
      const prevAxis = axisOf(prev);
      if (prevAxis !== undefined && prevAxis !== axis) this.unread.markRead(prevAxis);
    });
  }

  /** 生命周期（幂等）：wire 订阅 + 名册启动链（装配序列显式发起——
   *  chat 核心名册链经 roster 取用口 useRosterCore → ctx.roster.core） */
  init(): void {
    this.chat.init();
    this.unread.init();
  }

  // ---- 域行 client 协调面（跨域写走服务方法——行 client 不 import webui
  //      内部 registry，经本面同步帧路由判别集合）----

  /** groups 域：重建群 presence 集（fetchGroups 后调用——帧路由 group 会话键判别） */
  setKnownGroups(ids: string[]): void {
    chatPresence.knownGroups.clear();
    for (const id of ids) chatPresence.knownGroups.add(id);
  }

  /** singles 域：登记/摘除单个会话 presence（list/create/update 登记、delete 摘除）。
   *  只收 uuid 形键——knownSingles 是 routeDialog 的第一优先级路由表，
   *  混入对桶键 'a~b'/子 Agent id 会把对桶帧误路由进 single 分区（unread
   *  命中幻影分区不可清除）。服务端已按同谓词收口，此处为帧面第二道闸
   *  （幂等，双保险）。 */
  trackKnownSingle(id: string, removed = false): void {
    if (removed) chatPresence.knownSingles.delete(id);
    else if (isUuidKey(id)) chatPresence.knownSingles.add(id);
  }

}

// ctx.sessions 契约面归 ac-client-runtime（SessionsClientFace——行
// client 消费子集）；本服务结构满足契约，富类型经门面侧 cast 取回
//（webui stores/feed·chat）。不在此重复 declare（同键双声明 TS2717）。
import type { SessionsClientFace } from 'ac-client-runtime';

// 契约满足静态断言（ConversationService → SessionsClientFace 结构子集：
// 缺成员在此编译期显形，而非行 client 运行期才炸）
const _sessionsFace: SessionsClientFace = null as unknown as ConversationService;
void _sessionsFace;

/** conversation 基础件 client 半边插件（boot graph base 阶段装载；宿主半边见 src/index.ts） */
export const conversationClientPlugin = clientPlugin({
  name: 'ac-client-ui-conversation.client',
  inject: ['slots', 'rpc'],
  async apply(ctx: ClientContext) {
    await ctx.plugin(ConversationService);
    // 面板在场回报（cr-2120 P3）：活跃分区 → 会话键（single = sid / 直答 = 对桶
    // 键），types = panel:view 账本；激活期间周期重报、切走 / 账本清空发空 types
    // 撤场。随本行 fiber 回收（effect 返回停表函数）；宿主 show_panel 的 execute
    // 据此对无观看者的会话关门
    // sessions 由本 apply 内的 ConversationService 提供——插件自身不 inject 自己
    // 提供的服务（会死等），活跃分区经 ctx.get 取用（use-time 软取，与 groups /
    // singleBoard 探测同款；服务未就绪的窗口 = null 不报）
    ctx.effect(() => createPanelPresence({
      rpc: (ctx as ClientContext).rpc,
      keyOf: () => {
        const svc = ctx.get('sessions') as unknown as ConversationService | undefined;
        return svc ? presenceKeyOfDialog(svc.feed.activeDialogId.value) : null;
      },
      typesOf: panelViewTypes,
    }));
    // 任务追踪 dock 卡列席位声明（ComposerDock 渲染 outlet；todo 卡由
    // ac-todo 行 client 贡献、goal 条为宿主内置。三态契约见 SlotMap 声明）
    ctx.slots.declare({
      key: 'conversation:dock-widget',
      kind: 'list',
      scope: 'session',
      description: 'composer 上方任务追踪 dock 卡列（order 序：状态(5) → 决策(10) → 表单(12) → 面板(13) → 审批(20) → 排队(30) → 任务(40) → 目标(50)；store 座位实例轴 scope=session）',
      ownerProps: {
        // 刷新时机契约：贡献卡自理数据——会话切换 + tool/result ·
        // run/settled 事件模式
        refreshPattern: 'tool/result · run/settled',
        // 三态契约：undefined = 能力不可用静默 / null|空 = 不渲染（不占位）
        triState: true,
      },
    });
    // final 消息视图席位（keyed final-view seat）
    ctx.slots.declare({
      key: SLOT_KEY,
      kind: 'list',
      elect: true,
      public: true,
      description: 'final 消息整卡视图（keyed seat——match/priority 选举在解析面）',
      ownerProps: {
        // 四态回落：替换型未填充回落宿主默认渲染；loading/error/empty/
        // content 四态为对应替换型插口的天然子插口
        fourStateFallback: true,
      },
    });
    // 注入卡视图席位（conversation 出厂通用卡兜底，域行按 kind 注册专用卡）
    ctx.slots.declare({
      key: INJECT_VIEW_SLOT,
      kind: 'list',
      elect: true,
      public: true,
      description: '注入卡专用视图（keyed by kind——注入行 UI 决策词；未命中回落通用 ContextInjectCard）',
    });
    bindInjectCardViews();
    // 自定义面板视图席位（cr-2120 P3：keyed by panel type——域行按 show_panel 的
    // type 注册组件，PanelDock 选举渲染；未命中回落降级说明卡。公开席位：第三方
    // 面板行可贡献）
    ctx.slots.declare({
      key: PANEL_VIEW_SLOT,
      kind: 'list',
      elect: true,
      public: true,
      description: '自定义组件面板视图（keyed by panel type——durable kind panel:<type> 切片；贡献组件 props { interaction, api }〔api = reply / act / callTool / followUp 窄化桥〕，未命中回落 PanelDock 降级说明卡；账本同时是 panel/presence 在场回报的 types 源）',
    });
    bindPanelViews();
    // 会话头动作区席位（头部按钮族域行贡献化。ownerProps = { form, agentId,
    // conversationId, single }——贡献按形态自取自gate；三态契约同 dock：
    // null/空 = 不渲染）
    ctx.slots.declare({
      key: 'conversation:header-widget',
      kind: 'list',
      description: '会话头动作区（ConversationView 头部右侧 chip/按钮族：后台任务 chip·子Agent chip〔jobs 行〕/ Token 仪表〔本行〕/ Agent·single 动作〔agents·singles 行〕——order 序；ownerProps = 会话形态与目标 Agent，贡献自gate；窄屏动作钮自隐让位 conversation:header-menu，状态 chip 留任）',
    });
    // 会话头溢出菜单项位（窄屏下视图选择器 + 各域动作钮收进唯一「更多」
    // 菜单——数据席，HeaderOverflowMenu 渲染、贡献供 meta.def；契约与
    // 归位见 header/headerMenu.ts）
    ctx.slots.declare({
      key: HEADER_MENU_SLOT,
      kind: 'list',
      data: true,
      public: true,
      description: '会话头溢出菜单项位（窄屏：视图组之后按 order 升序追加——宿主渲染按钮，贡献供 meta.def {id,label,icon?,danger?,onClick} 或 owner 上下文求值函数〔null = 本形态不画〕；确认弹窗等有态面仍住贡献行组件）',
    });
    // 输入上下文提示位（前台会话入口）：ChatInput 工具栏左段——域行按会话
    // 身份供 chip（ownerProps = { form, conversationId, single }，贡献按形态
    // 自取自gate；三态契约同 dock：null/空 = 不渲染）
    ctx.slots.declare({
      key: 'conversation:composer-hint',
      kind: 'list',
      description: '输入上下文提示位（composer 工具栏左段 chip：域行按会话身份供「发这句话意味着什么」——前台判定会话「介入 · 不经判定」/ 任务会话「→ tk-xxx · steer」）',
    });
    // 内置 final 消息视图出厂批次（message:final-view keyed seat）
    for (const def of BUILTIN_MESSAGE_VIEWS) {
      const entry: MessageViewDef = { ...def };
      ctx.slots.register(SLOT_KEY, {
        id: entry.id,
        component: { name: 'MessageViewStub', render: () => null }, // 内置 id 走 TurnDisplayItem 内建分支
        priority: entry.priority,
        meta: { def: entry },
      });
    }
    // queue/ask dock 出厂贡献：排队 per-conversation 核心态上 store 座位
    // 实例轴〔entry.store 工厂 × scopeKey=conversationId〕，ConversationView/
    // QueueDockHost 同轴同实例。dock 序：状态(5) → 决策(10) → 审批(20) →
    // 排队(30) → 任务(40) → 目标(50)——待办行动卡置顶，环境追踪卡下沉
    // （todo/goal 域行 order 与此对齐）
    ctx.slots.register('conversation:dock-widget', {
      id: 'queue',
      component: defineAsyncComponent(() => import('./QueueDockHost.vue')),
      order: 30,
      store: (handle) => createQueuedDockStore(handle.scopeKey, (ctx as ClientContext).rpc),
    });
    // 会话状态卡：发送→首输出静默空窗可视化——connecting/
    // thinking/streaming 三态 + 错误收敛；order 5 置顶（先于决策卡 10）
    ctx.slots.register('conversation:dock-widget', {
      id: 'run-status',
      component: defineAsyncComponent(() => import('./RunStatusDockHost.vue')),
      order: 5,
    });
    ctx.slots.register('conversation:dock-widget', {
      id: 'interaction',
      component: defineAsyncComponent(() => import('./InteractionBar.vue')),
      order: 10,
    });
    // 表单面板 dock 卡（show_form 待填；order 12 = 决策卡之后、审批卡之前——
    // 待办行动卡族；数据面 = chat-core form 路由 + 三态作答）
    ctx.slots.register('conversation:dock-widget', {
      id: 'form',
      component: defineAsyncComponent(() => import('./FormPanel.vue')),
      order: 12,
    });
    // 自定义面板 dock 卡（show_panel 开的 panel:<type> 卡；order 13 = 表单卡之后、
    // 审批卡之前——待办行动卡族；视图经 panel:view 席位选举，无贡献降级说明卡；
    // 数据面 = chat-core panels 路由 + 窄化桥 panelApi）
    ctx.slots.register('conversation:dock-widget', {
      id: 'panel',
      component: PanelDockAsync,
      order: 13,
    });
    // 提权审批 dock 卡（access-tier 的消费面：base+有人桶的询问提权
    // 审批——批准 = 本次按 full-access 执行；order 20 = 决策卡之后）
    ctx.slots.register('conversation:dock-widget', {
      id: 'approval',
      component: defineAsyncComponent(() => import('./ApprovalBar.vue')),
      order: 20,
    });
    // Token 仪表头部贡献（conversation:header-widget 出厂 order 20——
    // direct/single 上下文占用仪表 + 详情弹层 + 归档入口；群/pair 形态组件内
    // 自隐——群形态 KV 走势按 gid 聚合多 agent 步流，展示口径待定）
    ctx.slots.register('conversation:header-widget', {
      id: 'token-gauge',
      component: TokenGaugeAsync,
      order: 20,
    });
    // System Prompt aux 选区（对照阅读；入口 = 辅助活动栏 rail；active =
    // 显式选区；rail 恒可见〔prompt 是通用阅读工具〕；意图消费住
    // SystemPromptPanelHost〔常驻组件 setup——插件级 watch 绑死 pinia 实例的
    // 踩坑锚见 usage 行〕）。宽窄统一走 auxIntent → 'prompt' 选区，窄屏由
    // AuxSidebarHost 全屏 Sheet 呈现，不开 Modal
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-base-conversation.prompt',
        component: SystemPromptPanelHostAsync,
        meta: {
          def: {
            id: 'prompt',
            order: 14, // rail 序：会话运行时组末位——本会话装配的提示词（运行跟踪 / 文件编辑之后）
            comfyWidth: 520, // 舒适宽：提示词是密集长文——fs-sm 等宽下 ~64 个中文字/行，再窄段内折行过碎、再宽（half）读行累眼且挤主列
            keepAlive: true, // 内容常驻（切换会话由入口按钮重新请求）
            active: () => {
              try { return useUiStore().auxPanel === 'prompt'; } catch { return false; }
            },
            component: SystemPromptPanelHostAsync,
            rail: {
              icon: 'scroll-text',
              title: 'System Prompt',
              activate: () => { /* 意图通道路径自理；rail 点击只置显式选区 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
    // 文件编辑 aux 选区（文件版本优先：层级 1 = 本会话触及的文件清单
    // 〔fileSnapshots/list ∪ 消息流编辑路径〕，层级 2 = 单文件版本链〔宿主
    // fileVersions/*〕+ diff）。active = 显式选区；rail 恒可见；意图消费住
    // FileEditsPanelHost（常驻组件 setup，同 prompt 选区姿势）
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-base-conversation.file-edits',
        component: FileEditsPanelHostAsync,
        meta: {
          def: {
            id: 'file-edits',
            order: 12, // rail 序：会话运行时组——运行跟踪(10)之后：本会话产出的文件改动
            comfyWidth: 880, // 双栏（版本列表 236 + diff）需横向空间——half 在 1280 视口仅 ~596；720 时 diff 列 ~450 仍偏窄，880 → diff 列 ~610；1280 视口受 maxAux 钳到 872（视口 − 88 − 320 主区保底）
            keepAlive: true, // 展开态/滚动位置跨让位保留
            active: () => {
              try { return useUiStore().auxPanel === 'file-edits'; } catch { return false; }
            },
            component: FileEditsPanelHostAsync,
            rail: {
              icon: 'file-diff',
              title: '文件编辑',
              activate: () => { /* rail 点击置显式选区；内容 feed 驱动自理 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
    // 设置「默认会话设置」节：新会话身份与组合初值的显式缺省——
    // 数据面 sessionDefaults（浏览器本地），节宿主随行装卸（settings:section
    // 选举席贡献，order 12：通用 / Agent 设置之后、模型管理之前）。本节只有
    // 新会话初值，实例级配置项一律住「通用」节。meta.description = 内容区
    // 节头说明（壳画节头）。移动面不进（cr-2201）：手机设置左树只留精简节——
    // 新会话初值归桌面管理面；通知 / 只读两节照常。
    if (!mobileFace.value) ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-base-conversation.session-defaults',
        component: SessionDefaultsSectionAsync,
        order: 12,
        meta: {
          section: 'sessionDefaults',
          label: '默认会话设置',
          group: 'main',
          description: '新会话的初始设置——新增会话从这里取初值，不再继承上一个会话里的选择（会话内的调整只属于该会话）。',
        },
      }),
    );
    // 设置「通知」节（cr-2160 / R9）：通知偏好（总开关/锁屏隐藏内容）
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-base-conversation.notify-prefs',
        component: NotifyPrefsSectionAsync,
        order: 13,
        meta: {
          section: 'notifyPrefs',
          label: '通知',
          group: 'main',
          description: '后台/锁屏时的系统通知行为；偏好随宿主保存在本机。',
        },
      }),
    );
    // 设置「只读会话模式」节（cr-2161 / S1）
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-base-conversation.readonly-mode',
        component: ReadOnlySectionAsync,
        order: 14,
        meta: {
          section: 'readonlyMode',
          label: '只读会话模式',
          group: 'main',
          description: '开启后会话输入栏禁用（只看不写）；适合旁观或防止误操作。',
        },
      }),
    );
    // talk 视角出厂（域核心视图留本行 tier 0）。席位 'main:perspective' 由
    // layout 基础件声明——base 批次名序（ui-conversation < ui-layout）本行
    // 先装载，故经 slots.inject 声明存活期效应落位：声明在场即注册、声明
    // 塌缩/本行卸载即回收
    //（注册撤销双路径幂等——SlotCore disposer active 旗）。
    ctx.slots.inject('main:perspective', () =>
      ctx.slots.register('main:perspective', {
        id: 'talk',
        component: ConversationViewAsync,
        order: 20,
        meta: {
          def: {
            id: 'talk', label: '会话', icon: 'message-circle', order: 20,
            active: () =>
              !ctx.get('groups')?.activeGroupId.value &&
              !ctx.get('singleBoard')?.activeSingleId.value,
            component: ConversationViewAsync,
            props: () => ({ group: null, single: null }),
          },
        },
      }),
    );
  },
});

export default conversationClientPlugin;
