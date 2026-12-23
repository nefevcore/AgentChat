// ============================================================
// client/uiStore.ts —— 布局与面板状态（2026-09-11 自 ac-client-ui-sidebar 行归并壳件——布局状态归位壳件）
//（原 webui stores/ui.ts 原样迁入——M27.2-2 随 sidebar 件出包；
// 旧路径门面已随 M28 §4.2/cr-331 门面清退退役——消费方一律
// 本包深路径直连）
//
// 职责：
//   · 面板可见性：列表 / aside（右侧区域）/ 设置 / Token 用量 / 版本 / 文件预览
//   · 面板宽度（列表 / aside）+ 拖拽 resize 逻辑
//   · 移动端侧边栏
// ============================================================

import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { auxSidebarPanelDefs, type AuxSidebarPanelDef } from './auxSidebarViews.ts';

/** 窄屏断点单源（cr-29）：CSS @media 768 与 JS narrow 同值——matchMedia 响应式，
 *  跨界瞬间 UI 态与 CSS 断点同步翻转（旧 isNarrow() 即时读 innerWidth 的漂移退役）。 */
const NARROW_QUERY = '(max-width: 768px)';

/** narrow 响应式单源（模块级单实例——多组件订阅同一 matchMedia；
 *  node 测试环境无 window → 恒 false，用例直写 store.narrow 模拟窄屏） */
const narrowRef = ref(false);
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  const mql = window.matchMedia(NARROW_QUERY);
  narrowRef.value = mql.matches;
  mql.addEventListener('change', (e) => { narrowRef.value = e.matches; });
}

const MIN_PRIMARY = 160;
const MIN_CHAT = 320;
const MIN_AUX = 180;
/** 主/辅侧边栏默认宽度（双击把手还原值——导出供测试断言同一常量，防漂移） */
export const DEFAULT_PRIMARY = 260;
export const DEFAULT_AUX = 280;

/** 半屏宽（preview 舒适宽——代码/文档对照的横向空间；受 maxAux 钳制 + 主区保底） */
function halfScreenWidth(): number {
  const bars = 48 + 40;
  const primary = 0; // 让位场景主栏通常已收；在场时 maxAux 钳制兜底
  return Math.floor((window.innerWidth - bars - primary) / 2);
}

/** aux 拖动上限：视口 70%，且不超过「视口 - 88px 双活动栏 - 320 主区保底」
 *  （窄屏〔≤768 抽屉形态〕退回静态上限）。70% 场景拖动必先经过 30% 让位
 *  （主栏已收），主区实际软下限由第二项钳制保证 ≥ MIN_CHAT——1360px 以下
 *  视口上限随主区保底自动回落（如 1280 屏实际 872px/68%）。主区
 *  flex:1+min-width:0（AppFrame/MainViewHost）不被侧栏挤压出滚动条。 */
function maxAux(): number {
  if (window.innerWidth <= 768) return 480;
  return Math.max(480, Math.min(
    Math.floor(window.innerWidth * 0.7),
    window.innerWidth - 88 - MIN_CHAT,
  ));
}

/** aux 超宽让位阈：aux 拖过视口 30% → 主侧边栏自动收起（主区让位——
 *  半屏预览/监视场景主栏是空间冗余）。让位可逆（cr-1705）：让位因消失
 *  （区域收起 / 选区切回窄形态）即恢复，见 restoreYieldedPrimary；唯拖拽
 *  手势内只收不展——把手在阈值附近来回会把主栏抖着开关，拖回窄宽由用户
 *  显式展开（活动栏图标点击 = togglePrimary/openPrimaryPanel）。
 *  窄屏（≤768 抽屉形态）不适用。 */
const AUX_YIELD_RATIO = 0.3;
function auxYieldAt(): number {
  return Math.floor(window.innerWidth * AUX_YIELD_RATIO);
}

/** 列表页签持久化键（agents / sessions / tracking / reception；刷新后保持上次所在列表页） */
const PRIMARY_PANEL_KEY = 'agentchat.primaryPanel'; // 2026-09-11 键名随主侧边栏改名（旧键 agentchat.listPanel 弃用——面板选中一次性回落默认）

/** aux 选区持久化键（选区 id；刷新后恢复上次选区。展开状态不持久化——
 *  刷新后收起是保守选择（监视面板一键重开），避免「刷新后突然被占半屏」） */
const AUX_PANEL_KEY = 'agentchat.auxPanel';

/** aux 宽度持久化键（用户拖调/铺开过的宽度；刷新保持分屏比例） */
const AUX_WIDTH_KEY = 'agentchat.auxWidth';

/** 列表槽位页面：agents = Agent/群组列表，sessions = 会话列表，tracking = 运行跟踪（清单面板），
 *  reception = 前台（通道 → 判定会话 + 票叶树，cr-1890——面板由 ui-tickets 行经
 *  primary-sidebar:domain 贡献，壳零域知识） */
export type ListPanelId = 'agents' | 'sessions' | 'tracking' | 'reception';
const PRIMARY_PANEL_IDS: ReadonlySet<string> = new Set<ListPanelId>(['agents', 'sessions', 'tracking', 'reception']);

/** 窄屏底部 tab 栏占位的主面板（cr-1890 开放项裁决：前台等新主面板不占 tab——进
 *  MobileMoreSheet「面板」区；本常量是两侧的唯一分界源） */
export const MOBILE_TAB_PANELS: ReadonlySet<string> = new Set<string>(['sessions', 'agents', 'tracking']);

/** 缺省面板：sessions（独立会话）——首次启动无记录时默认进入独立会话页
 *  （2026-09-21 首启体验：开箱即会话页；已写过偏好的用户不受影响）。 */
const DEFAULT_PRIMARY_PANEL: ListPanelId = 'sessions';

function loadPrimaryPanel(): ListPanelId {
  try {
    const v = localStorage.getItem(PRIMARY_PANEL_KEY);
    return v !== null && PRIMARY_PANEL_IDS.has(v) ? v as ListPanelId : DEFAULT_PRIMARY_PANEL;
  } catch { return DEFAULT_PRIMARY_PANEL; }
}

/** 持久化 aux 选区（null 清除——回落谓词选举也记下，刷新一致） */
function persistAuxPanel(id: string | null): void {
  try {
    if (id) localStorage.setItem(AUX_PANEL_KEY, id);
    else localStorage.removeItem(AUX_PANEL_KEY);
  } catch { /* ignore */ }
}

/** 恢复 aux 选区（刷新保持；无记录 = null 走谓词选举） */
function loadAuxPanel(): string | null {
  try { return localStorage.getItem(AUX_PANEL_KEY); } catch { return null; }
}

/** 恢复 aux 宽度（用户拖调/铺开过的值；无效/缺省回落 DEFAULT_AUX） */
function loadAuxWidth(): number {
  try {
    const v = Number(localStorage.getItem(AUX_WIDTH_KEY));
    return Number.isFinite(v) && v >= MIN_AUX && v <= Math.max(480, Math.floor(window.innerWidth * 0.7))
      ? Math.floor(v) : DEFAULT_AUX;
  } catch { return DEFAULT_AUX; }
}

/** 持久化 aux 宽度（去抖内联在写点——拖动 mousemove 高频不写盘，仅终值写） */
function persistAuxWidth(w: number): void {
  try { localStorage.setItem(AUX_WIDTH_KEY, String(Math.round(w))); } catch { /* ignore */ }
}

/** pair 只读视角状态（cr-1750 导出：会话头视图选择器读下钻上下文） */
export interface PairView {
  a: string;
  b: string;
  /** a 端非 Agent（群成员下钻的 gid）时的展示名——读面不裸露内部 id */
  label?: string;
  /** 下钻群的成员清单（群成员下钻在场；真实 agent 对缺席）——只读头的视图
   *  选择器据此沿用群选项集：返回群聊 / 换成员原地可达 */
  members?: string[];
}

export const useUiStore = defineStore('ui', () => {
  // ── 列表面板 ──
  const primaryVisible = ref(true);
  const primaryWidth = ref(DEFAULT_PRIMARY);
  /** 列表槽位当前展示的页面：agents = Agent/群组列表，sessions = 会话列表（独立会话页），
   *  tracking = 运行跟踪清单面板，reception = 前台树；初始化自 localStorage（刷新保持），切换时写回。
   *  主区落点由面板入口策略决定（cr-1896）：声明 meta.enter 的域面板（agents / sessions /
   *  reception）进入即落本域上下文，壳 PrimarySidebarHost 执行；未声明的（tracking）
   *  只换侧边栏、不动主区 */
  const primaryPanel = ref<ListPanelId>(loadPrimaryPanel());
  /** 入口策略最近进入的面板（cr-1896）：执行器据此区分进面板（切换 / 开页首进——
   *  收主区覆盖层 + 落点）与同面板重挂载（主栏收起再展开 / 域行重装——只重跑落点，
   *  修复刷新挤掉前缀外会话后的空态，不动用户打开的覆盖层）；不持久化（开页 = 首进） */
  const primaryEnteredPanel = ref('');
  // ── 主区「运行矩阵」视图（大画布）：由清单面板入口打开；选中 Agent/群/会话时让位回聊天 ──
  const trackingViewVisible = ref(false);
  // ── 主区「Agent 会话对」只读视角（pair）：矩阵格子/面板运行中行点击进入，
  //    两端点都非 viewer。注册在 talk 之前的视角，active 期间覆盖聊天视角；
  //    进入即收矩阵（openPairView 单点互斥），选中别处让位（exitOverlays）──
  //    cr-1328 P4a：label = a 端非 Agent（群成员下钻的 gid）时的展示名——
  //    读面不裸露内部 id（pair 视角标题回落 a 原文；label 在场优先）。
  //    cr-1750：members = 下钻群成员清单（形状见 PairView）。
  const pairView = ref<PairView | null>(null);
  // ── 主区「子 Agent 会话」只读视角（subagent）：运行跟踪面板子Agent 行点击
  //    进入（subagent-session-view-plan R7）——与 pair 同款让位协议：选中
  //    Agent/群/独立会话即回退；与 pairView 互斥（open 时互清）。
  const subagentView = ref<{ subId: string; name?: string; parentId?: string } | null>(null);
  // ── 移动端导航（cr-29：root/push 双层——抽屉全链退役）──
  /** 移动端主区推入态：true = 会话页整页覆盖 root 列表页（返回键/返回钮收起）。
   *  桌面恒 false（无 push 概念）；chat 视角 keepAlive——push/pop 只切显示，DOM 保活。 */
  const mobileMainOpen = ref(false);
  // ── 右侧区域（aside 席位——第四层；区域级状态，面板内容经选举条目供） ──
  const auxVisible = ref(false);
  const auxWidth = ref(loadAuxWidth());
  /** aux 显式选区（会话区重构·切换条交互）：切换条按钮点击置位——
   *  当选举区以此为准（显式选择优先于谓词选举回落）；null = 未显式
   *  选择（沿 active() 谓词选举，如 workspace 恒真兜底）。与 auxVisible
   *  分立：选区记忆 + 区域开合正交（活动栏同款交互语义） */
  const auxPanel = ref<string | null>(loadAuxPanel());
  /** aux 占满态（cr-1869）：true = 辅助侧边栏铺满主区（主区由 AppFrame v-show
   *  隐藏，选区面板 100% 宽；左活动栏 / 主栏留任——主栏本就可收起）。纯呈现态：
   *  不碰 auxWidth /
   *  让位 / primaryVisible，还原即回分屏原状；不持久化（刷新回分屏——与
   *  auxVisible 同一保守选择）。区域收起即复位（auxVisible watch）。 */
  const auxMaximized = ref(false);
  // ── 全局面板 ──
  const globalSettingsVisible = ref(false);
  /** 打开设置面板时定位到的 Agent（空=不定位） */
  const settingsAgentTarget = ref('');
  /** 打开设置面板时定位到的设置页签 id（空=不定位；如 sys.timer——/timer 快捷命令入口） */
  const settingsSectionTarget = ref('');
  /** 设置节编辑器内有未保存编辑（M29 P1-3b 收口余留：发布方 = ui-agents
   *  AgentSettingsHost〔编辑编排已归域，壳不引编辑态〕+ ui-workspace
   *  WorkspaceSettingsHost〔cr-1803——同一通道，节互斥挂载〕；消费方 = 设置壳
   *  关闭/切节守护——节宿主卸载即弃置编辑，需在卸载前拦截确认） */
  const agentEditorDirty = ref(false);
  const versionVisible = ref(false);
  // ── 文件预览（cr-30：窄屏 Modal 退役——宽窄统一走 aux 意图通道，
  //    窄屏由 AuxSidebarHost 全屏 Sheet 呈现同一多 tab 面板）──
  const previewFilePath = ref('');
  /** 预览意图载体：路径 + fallback 随帧（意图 seq 住通用 auxIntent；
   *  FilePreviewHost watch 消费——开 tab + 切 'preview' 选区） */
  const previewIntentFallback = ref('');
  /** 意图帧会话键（同 previewIntentFallback——FilePreviewHost 消费） */
  const previewIntentConversationId = ref('');

  /** 窄屏判定（单源 narrowRef——响应式，跨界即翻转） */
  function isNarrow(): boolean { return narrowRef.value; }

  /** 切换主侧边栏开合（窄屏 no-op——tab 栏语义走 openPrimaryPanel，抽屉已退役）。
   *  openPrimaryPanel「点当前页 = 收起/展开」路径的内部分支，无独立外部入口。 */
  function togglePrimary() {
    if (isNarrow()) return;
    primaryVisible.value = !primaryVisible.value;
    if (primaryVisible.value) {
      primaryYielded.value = false; // 显式展开 = 让位态复位
      shrinkAuxForPrimary(); // 展开护距：aux 超宽时收缩（防两栏总宽溢出视口）
    }
  }

  /** 展开主栏的 aux 护距：primary + aux + 88 双活动栏 + MIN_CHAT 主区
   *  超出视口时收缩 aux（让位期 aux 常停在 70% 上限，展开若不收则
   *  aux 被推出屏幕/主区压没——「展开占位空白」的一种形态）。收缩保
   *  aux ≥ MIN_AUX；空间仍不足由主区 min-width:0 兜底（不溢出）。 */
  function shrinkAuxForPrimary() {
    if (!auxVisible.value) return;
    const budget = window.innerWidth - 88 - MIN_CHAT - primaryWidth.value;
    const cap = Math.max(MIN_AUX, budget);
    if (auxWidth.value > cap) auxWidth.value = cap;
  }

  /** 活动栏入口：切换列表槽位页面（点当前页 = 收起/展开，点另一页 = 切换并展开）；页签写回持久化。
   *  主区不在此处动：面板带入口策略（meta.enter）时由 PrimarySidebarHost 随 domainPanel
   *  换条目执行落点（cr-1896），壳零域知识 */
  function openPrimaryPanel(panel: ListPanelId) {
    if (primaryPanel.value === panel) {
      togglePrimary();
      return;
    }
    primaryPanel.value = panel;
    try { localStorage.setItem(PRIMARY_PANEL_KEY, panel); } catch { /* ignore */ }
    primaryVisible.value = true;
    primaryYielded.value = false; // 显式展开 = 让位态复位
    shrinkAuxForPrimary(); // 展开护距（同 togglePrimary）
    // 窄屏 root/push：tab 切面板停在 root 层（若正处 push 态，切 tab = 回列表）
    if (narrowRef.value) mobileMainOpen.value = false;
  }

  /** 主区「矩阵快照」视图：由运行面板「矩阵快照」入口打开（大画布需
   *  主区宽度）。显式导航互斥：进矩阵清 pair/subagent 视角（会话态与
   *  矩阵态不叠——视角由进入路径拥有，非当选即静默） */
  function openTrackingView() {
    pairView.value = null;
    subagentView.value = null;
    trackingViewVisible.value = true;
    pushMainIfNarrow(); // 窄屏：覆盖层也是 push 页（返回键可退）
  }
  /** 定时任务 aux 选区入口（/timer 快捷命令等——settings sys.timer 节
   *  已撤，本动作是唯一全局任务入口；TimersPanelHost 消费展开） */
  function openTimers() {
    sendAuxIntent('timers');
  }
  /** 关闭矩阵视图（不连带清视角——各 open* 单点互斥，见下） */
  function closeTrackingView() {
    trackingViewVisible.value = false;
  }

  /** 进入会话的完整导航意图（列表/矩阵/面板入口统一）：收矩阵 + 清
   *  pair/subagent 视角。覆盖同值重选边界——选中三元组不变时让位
   *  watch 不触发，须显式收口全部覆盖层（返回按钮已退役，无其他
   *  退出路径）。 */
  function exitOverlays() {
    trackingViewVisible.value = false;
    pairView.value = null;
    subagentView.value = null;
    // 覆盖层全收 = 回选中会话（窄屏）：会话页保持 push（选中动作即将接管导航）
  }

  /** 主区「Agent 会话对」只读视角（矩阵格子/面板运行中行进入）：a/b 为
   *  两端点 id（排序与否均可）。显式导航互斥：进入会话即收起矩阵——
   *  不做「返回回矩阵」联动（返回按钮已退役）。opts = 下钻展示上下文
   *  （群成员下钻：label 群名 + members 成员清单，cr-1750）；真实 agent
   *  对不传。 */
  function openPairView(a: string, b: string, opts?: { label?: string; members?: string[] }) {
    subagentView.value = null; // 反向互斥（subagent 视角让位给 pair）
    trackingViewVisible.value = false; // 进会话收矩阵（显式导航互斥）
    pairView.value = { a, b, ...(opts ?? {}) };
    pushMainIfNarrow();
  }

  /** 主区「子 Agent 会话」只读视角（运行跟踪面板子Agent 行进入）：
   *  与 pairView 互斥；显式导航互斥同 pair——进会话收矩阵（无返回联动）。
   *  关闭即回到此前选中上下文（选中三元组未变）。 */
  function openSubagentView(subId: string, name?: string, parentId?: string) {
    pairView.value = null;
    trackingViewVisible.value = false;
    subagentView.value = { subId, ...(name ? { name } : {}), ...(parentId ? { parentId } : {}) };
    pushMainIfNarrow();
  }
  function closeSubagentView() { subagentView.value = null; }
  /** 窄屏导航单点（cr-29）：列表行选中后调——push 会话页；
   *  兼容宽屏 no-op（选中语义照旧，不动桌面布局）。 */
  function pushMainIfNarrow() { if (narrowRef.value) mobileMainOpen.value = true; }
  function closeMobileMain() { mobileMainOpen.value = false; }

  /** 切换右侧区域（aside 席位开合；与会话共存，不影响 Agent 列表） */
  function toggleAux() {
    if (auxVisible.value) {
      auxVisible.value = false;
    } else {
      openAux();
    }
  }
  /** 展开右侧区域——区域展开的唯一写点（openAuxPanel / toggleAux 展开支 /
   *  aux 意图消费宿主均经此；不换选区、不动宽度——选区切换与宽度重整走
   *  selectAuxPanel/applyAuxPanelWidth 单点）。展开即按当前宽度判让位：区域
   *  收起时让位已复位，直开沿用的残留超宽（此前拖宽/铺开值）须重新让位，
   *  否则主栏 + 超宽把主区压没。 */
  function openAux() {
    auxVisible.value = true;
    yieldPrimaryIfWide();
  }
  /** 显式选择 aux 选区（切换条按钮点击；null = 回落谓词选举）——写回持久化（刷新保持） */
  function selectAuxPanel(id: string | null) {
    auxPanel.value = id;
    persistAuxPanel(id);
  }

  /** 打开 aux 选区（"打开某面板"语义单点——辅助活动栏与移动端更多面板共用）：
   *  域侧激活（rail.activate，如 group 的 drawerOpen 置真）→ 显式置位 →
   *  宽度重整 → 区域展开。 */
  function openAuxPanel(def: AuxSidebarPanelDef) {
    def.rail?.activate?.();
    selectAuxPanel(def.id);
    applyAuxPanelWidth(def.id);
    openAux();
  }
  /** 收起辅助区域（移动端全屏 Sheet 关闭/返回键消费/AuxActivityBar「收起」钮共用） */
  function closeAux() { auxVisible.value = false; }
  /** 占满 ⇄ 还原（AuxActivityBar「占满（含主区）/ 还原」钮——仅展开态可见，\n   *  cr-1956：收起态隐式展开退役）。收起态下 no-op：入口不可见 = 操作\n   *  无意义；若收起态仍翻标志，closeAux 走不到 auxVisible 下降沿、标志\n   *  悬空成不可达态，下次 rail 直开会意外铺满。 */
  function toggleAuxMaximized() {
    if (!auxVisible.value) return;
    auxMaximized.value = !auxMaximized.value;
  }

  /** aux 选区宿主宽度样式单源（cr-30）：窄屏 = 全屏（100%——固定舒适宽会
   *  撑破全屏 Sheet），宽屏 = 用户拖调宽，占满态（cr-1869）= 铺满主区宽。九个
   *  选区宿主统一消费，不再各自拼 `ui.auxWidth + 'px'`。 */
  const auxPaneStyle = computed<Record<string, string>>(() =>
    (narrowRef.value || auxMaximized.value) ? { width: '100%' } : { width: auxWidth.value + 'px' },
  );

  // ── 通用 aux 意图通道（宽屏直达选区的统一机制；C1 收敛——取代
  //    previewIntent/usageIntent 双轨）：seq 计数 + 目标选区。消费面 =
  //    各域行常驻 overlay 宿主组件 watch 此意图（不能住行插件——插件级
  //    watch 绑死建立时的 active pinia 实例，踩坑锚见 usage 行注释）。
  //    宽度形态单源住 def.comfyWidth（注册处声明）——意图消费统一走
  //    applyAuxPanelWidth(panelId) 解析：'half' 半屏 / number 固定宽 /
  //    缺省窄面板 280。 **/
  const auxIntent = ref(0);
  const auxIntentPanel = ref('');
  function sendAuxIntent(panel: string) {
    auxIntentPanel.value = panel;
    auxIntent.value += 1;
  }

  /** 超宽让位（拖拽与铺开共用的唯一规则，cr-1567）：aux 超过视口 30% →
   *  收起主栏——半屏预览 / 监视场景主栏是空间冗余。不抽此函数则铺开路径
   *  绕过视口保底（840 铺开 + 主栏 260 在 1280 屏把主区压到 88px）。 */
  function yieldPrimaryIfWide() {
    if (isNarrow() || auxWidth.value <= auxYieldAt()) return;
    if (!primaryVisible.value) return;
    primaryVisible.value = false;
    primaryYielded.value = true;
  }

  /** 让位恢复（yieldPrimaryIfWide 的另一半，cr-1705）：让位是替 aux 超宽
   *  腾位的隐式收起，让位因消失即回展开——此前只收不展且 primaryYielded
   *  无消费方，关掉半屏预览后主栏一直收着。只恢复让位收起的：手动收起
   *  （标志为假）不动；显式展开已自行复位标志，不会二次翻转。 */
  function restoreYieldedPrimary() {
    if (!primaryYielded.value) return;
    primaryYielded.value = false;
    primaryVisible.value = true;
  }

  // 让位因消失①：区域收起。在状态所有者处按 auxVisible 迁移守恒，不依赖
  // 调用方走 closeAux——域面板关闭钮直写 ui.auxVisible = false（预览/搜索/
  // 文件编辑/工作区）。sync：收起与恢复同一拍完成（同 tick 直读即恢复态）。
  watch(auxVisible, (visible, was) => {
    if (was && !visible) {
      restoreYieldedPrimary();
      auxMaximized.value = false; // 占满随区域收起复位（三路收起同口径）
    }
  }, { flush: 'sync' });

  /** 按选区 id 重整宽度（选区切换路径统一入口——壳 togglePanel 与意图
   *  消费共用）：查该选区的 comfyWidth 声明（auxSidebarViews def）铺开
   *  对应形态；无声明 = 窄面板回缺省 280。消除了「全局 auxWidth 沿用
   *  上一选区铺开值」的串宽（preview 半屏被 tasks 沿用的事故）。 */
  function applyAuxPanelWidth(panelId: string) {
    let comfy: number | 'half' | undefined;
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      const def = auxSidebarPanelDefs().find((d) => d.id === panelId);
      comfy = def?.comfyWidth;
    } catch { /* runtime 缺席（测试）——按窄面板处理 */ }
    if (comfy === 'half') {
      auxWidth.value = Math.max(MIN_AUX, Math.min(halfScreenWidth(), maxAux()));
    } else if (typeof comfy === 'number') {
      auxWidth.value = Math.max(MIN_AUX, Math.min(comfy, maxAux()));
    } else {
      auxWidth.value = DEFAULT_AUX;
    }
    persistAuxWidth(auxWidth.value);
    // 让位因消失②：选区切回窄形态（离散动作，非拖拽手势——拖拽回窄仍只
    // 收不展）。两侧对称：铺开超宽让位 / 切回窄形态恢复。
    if (auxWidth.value > auxYieldAt()) yieldPrimaryIfWide();
    else restoreYieldedPrimary();
  }

  function openAgentSettings(agentId: string) {
    settingsAgentTarget.value = agentId;
    globalSettingsVisible.value = true;
  }
  /** 打开全局设置（可选定位到某页签，如 'sys.timer'——/timer 快捷命令） */
  function openGlobalSettings(section?: string) {
    settingsAgentTarget.value = '';
    settingsSectionTarget.value = section ?? '';
    globalSettingsVisible.value = true;
  }
  function closeSettings() { globalSettingsVisible.value = false; }

  /** Token 用量入口（cr-30：宽窄统一）——写通用 aux 意图；窄屏由
   *  AuxSidebarHost 以全屏 Sheet 呈现同一选区面板。舒适宽住
   *  def.comfyWidth（840），宽度由 applyAuxPanelWidth 单源解析。 */
  function openTokenUsage() {
    sendAuxIntent('usage');
  }

  function openVersion() { versionVisible.value = true; }
  function closeVersion() { versionVisible.value = false; }

  /** 打开文件预览（cr-30：宽窄统一 aux 'preview' 选区——舒适宽 'half'
   *  住 def，applyAuxPanelWidth 单源解析；窄屏由全屏 Sheet 呈现） */
  function openPreview(filePath: string, fallbackAgentId = '', conversationId = '') {
    previewFilePath.value = filePath;
    previewIntentFallback.value = fallbackAgentId;
    previewIntentConversationId.value = conversationId;
    sendAuxIntent('preview');
  }

  // ── 拖拽 resize（列表 / aside 方向相反）──
  const resizing = ref(false);
  let resizeKind: 'primary' | 'aux' = 'primary';
  let resizeStartX = 0;
  let resizeStartW = 0;
  /** 主栏让位标志：aux 超宽收起主栏时置真——区分「让位收起」与「用户手动
   *  收起」：让位收起在让位因消失时自动恢复（restoreYieldedPrimary），手动
   *  收起不动；显式展开（togglePrimary/openPrimaryPanel）即复位。 */
  const primaryYielded = ref(false);

  /** 双击把手：还原默认宽度（primary 260 / aux 280——与初始缺省同源常量） */
  function resetWidth(kind: 'primary' | 'aux') {
    if (kind === 'primary') {
      const maxWidth = window.innerWidth - 48 - MIN_CHAT;
      primaryWidth.value = Math.min(DEFAULT_PRIMARY, maxWidth);
    } else {
      auxWidth.value = DEFAULT_AUX;
    }
  }

  function onResizeMove(e: MouseEvent) {
    if (!resizing.value) return;
    // 兜底：鼠标移出窗口后松开时 document 收不到 mouseup（无 pointer capture），
    // 拖拽态会永久悬挂（col-resize 光标 + userSelect:none 残留，未按键的移动
    // 仍持续改宽度）。检测 buttons 归零即视为释放。
    if (!e.buttons) {
      onResizeEnd();
      return;
    }
    const delta = e.clientX - resizeStartX;
    if (resizeKind === 'primary') {
      const maxWidth = window.innerWidth - 48 - MIN_CHAT;
      primaryWidth.value = Math.max(MIN_PRIMARY, Math.min(resizeStartW + delta, maxWidth));
    } else {
      // handle 在 aside 区域左缘：右移 = 区域变窄（上限随视口走——maxAux）
      auxWidth.value = Math.max(MIN_AUX, Math.min(resizeStartW - delta, maxAux()));
      // 超宽让位（规则单源 yieldPrimaryIfWide——与铺开路径同一判据）
      yieldPrimaryIfWide();
    }
  }
  function onResizeEnd() {
    resizing.value = false;
    document.removeEventListener('mousemove', onResizeMove);
    document.removeEventListener('mouseup', onResizeEnd);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
  function startResize(kind: 'primary' | 'aux', e: MouseEvent) {
    e.preventDefault();
    resizeKind = kind;
    resizeStartX = e.clientX;
    resizeStartW = kind === 'primary' ? primaryWidth.value : auxWidth.value;
    resizing.value = true;
    document.addEventListener('mousemove', onResizeMove);
    document.addEventListener('mouseup', onResizeEnd);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  return {
    // 面板
    primaryVisible, primaryWidth, primaryPanel, primaryEnteredPanel,
    narrow: narrowRef, mobileMainOpen, pushMainIfNarrow, closeMobileMain,
    trackingViewVisible, pairView, subagentView,
    auxVisible, auxWidth, auxPanel, auxPaneStyle, openAuxPanel, closeAux,
    auxMaximized, toggleAuxMaximized,
    globalSettingsVisible, settingsAgentTarget, settingsSectionTarget, agentEditorDirty,
    versionVisible,
    auxIntent, auxIntentPanel, applyAuxPanelWidth,
    previewFilePath,
    previewIntentFallback, previewIntentConversationId,
    // 动作（togglePrimary/closePairView 无独立外部入口，不入导出面——cr-332）
    isNarrow, openPrimaryPanel, openTrackingView, closeTrackingView, openTimers,
    openPairView, openSubagentView, closeSubagentView, exitOverlays,
    toggleAux, openAux, selectAuxPanel,
    openAgentSettings, openGlobalSettings, closeSettings,
    openTokenUsage,
    openVersion, closeVersion,
    openPreview,
    // resize
    resizing, startResize, resetWidth, primaryYielded,
  };
});
