<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount, onUnmounted } from 'vue';
import { useChatStore } from './chatStore.ts';
import { useRosterCore } from 'ac-client-ui-agents/client/api';
import { useClientContext } from 'ac-client-runtime';
import { useFeedStore, offlineRpc } from './feedStore.ts';
import { fetchPools } from 'ac-client-ui-agents/client/api';
// 池模型归一化经 ui-llm-pool（2026-09-11 语义归位：池域词汇——模型菜单
// 消费；base→domain 契约词汇边，白名单显式裁决）
import { discoverPoolModels, poolModelEntries, poolModelGroups, poolModelReachable } from 'ac-client-ui-llm-pool/client/api';
import { VIEWER_ID } from './viewer.ts';
import type { FileAttachment } from './types.ts';
import type { SingleSession } from 'ac-client-ui-singles/client';
import type { ComposerHintOwnerData } from './useConversationIdentity.ts';

// cr-1058 草稿哨兵：字面量内联（本体住 singles/client/pending.ts）。跨包值导入
// 会造 bundle 模块环 conversation → singles → conversation——模块系统 CJS 环
// fail-loud；对拍防线住 singles 侧 draft-single.test.ts（静态读源对拍内联副本）。
const PENDING_SINGLE_ID = '__pending__';
import { singleDialog } from './feed.ts';
import { Avatar, BusyRing, Chip, Icon, Tooltip, toastError, toastWarn, hostZIndex } from '@agentchat/webui-kit';
import { uploadFile, browseDirs, type BrowseDirsResult } from './fileApi.ts';
import { chatPresence } from './chatOps.ts';
import { parkDraft, takeDraft } from './draftParking.ts';
import { ensurePasteName } from './clipboardFile.ts';
import { isImageRef, filePreviewUrl, contentHash12, maybeCompressImage } from './media.ts';
import { fetchSkills, type SkillsResult } from 'ac-client-ui-skill/client/api';
import { detectMention, replaceMentionToken, mentionMatches, formatFileMention, buildSessionMentionCandidates, type MentionTrigger } from './mention.ts';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import { SlotOutlet } from 'ac-client-ui-renderer/client/api';
import { loadSessionDefaults } from './sessionDefaults.ts';
import { BROWSER_TIER_OPTIONS, EFFORT_OPTIONS, TOOL_MODE_OPTIONS as TOOL_MODE_BASE, type ComposeEffort, type ComposeBrowserTier, type ComposeToolMode } from './composeOptions.ts';

import InputMention, { type MentionItem, type MentionGroup } from './InputMention.vue';
import PromptEditor from './PromptEditor.vue';

const props = defineProps<{
  /** 禁用输入 */
  disabled?: boolean;
  /** 新会话开场模式（single 空会话）：顶部"工作区 | 预设模式"选择行 +
   *  输入卡整体由父视图居中；发送后父视图切回常规布局（本组件随之
   *  重挂载为常规形态）。 */
  fresh?: boolean;
  /** 占位文本 */
  placeholder?: string;
  /** 自定义发送回调（提供则替代 store.sendMessage） */
  onSend?: (text: string, files?: import('./types.ts').FileAttachment[]) => void;
  /** 独立会话（非空 = 工具栏显示 Agent/模型选择） */
  single?: SingleSession | null;
  /** 排队消息数（忙态 Cmd/Ctrl+Enter 整队列插话手势的可用性与 placeholder 提示） */
  queuedCount?: number;
  /** 整队列插话（DSH 手势：空草稿 + Cmd/Ctrl+Enter → FIFO 全部插话进运行中轮次） */
  onSteerAllQueued?: () => void;
}>();

const emit = defineEmits<{
  /** 发送完成——消息已上屏/交出（默认 store.sendMessage 或自定义 onSend
   *  返回后触发；忙态 Enter 排队不上屏则不触发）：宿主据此让消息区立即
   *  贴底（cr-1536：发送 = 「我要看最新」的显式意图） */
  (e: 'sent'): void;
}>();

const store = useChatStore();
const roster = useRosterCore();
const singlesBoard = useClientContext()?.singleBoard;
// rpc 契约面（宿主 'rpc' 服务——模型发现/会话设置/技能目录/目录浏览经此）
const rpc = useClientContext()?.rpc ?? null;
const singlesLoaded = computed(() => singlesBoard?.loaded.value ?? false);
const activeSingles = computed(() => singlesBoard?.activeSingles.value ?? []);
const wsBoard = useClientContext()?.workspaceBoard;
const wsList = computed(() => wsBoard?.workspaces.value ?? []);
const wsLoaded = computed(() => wsBoard?.loaded.value ?? false);
const feed = useFeedStore();
const uiStore = useUiStore();
const inputText = ref('');
/** 输入卡根元素（cr-789：本件是多根 fragment 组件——fresh 顶行 + 输入卡
 *  两根，$el 是占位文本节点而非元素；父视图测输入卡上缘（ConversationView
 *  composer 测高）经 defineExpose 显式取，不走 $el） */
const cardEl = ref<HTMLElement | null>(null);
defineExpose({ cardEl });
/** 思考强度：初值取默认会话设置（effortDefault；''=关闭思考；P4：取代独立"深度思考" toggle） */
const reasoningEffort = ref<ComposeEffort>(effortDefault());
//（cr-1082：快捷提权选档随 access 轴退役——持久授权正路 = 会话键
// approval=allow（「实验性 → 工具审批」档）或 Agent settings onAsk）
/** 工具调用模式（2026-09-17 tc-* 标签轴统一重构：与提权档位同构——
 *  Agent tags 定默认档、conv-settings.toolMode 会话覆盖）：'' = 跟随
 *  Agent（tags 档，缺省 tc-base）；'tc-base' | 'tc-programmatic' |
 *  'tc-none' = 会话覆盖。cr-1093 起**选择只改表单**——发送边界一次 patch
 *  落盘（消息边界生效，进行中的 run 不受干扰）；持久程序化 = 给 Agent 配
 *  tc-programmatic 标签。退役预设防御见 presetRetired。 */
const toolMode = ref<'' | 'tc-base' | 'tc-programmatic' | 'tc-none'>('');
/** 浏览器能力档（2026-09-26 CDP 化收尾——「实验性 → 浏览器」档位钮）：'' =
 *  跟随 Agent tags（browser-tier 抉择组，全关 = browser 不可见）；
 *  'observe'|'manipulate'|'inject' = 会话级临时授权（只升不降）；
 *  'disabled' = 本会话禁用 browser 工具。cr-1093 起选择只改表单，发送
 *  边界一次 patch 落盘（browserTier 键——web-tools 分层门禁消费，全形态
 *  会话含 singles sid 生效）。 */
const browserTier = ref<'' | 'observe' | 'manipulate' | 'inject' | 'disabled'>('');
const attachedFiles = ref<FileAttachment[]>([]);
const uploading = ref(false);

// ══ 会话模型选择（P6）：独立会话 = singles 覆盖；1v1 直答 = conv-settings ══
const agentMenuOpen = ref(false);
const modelMenuOpen = ref(false);
const toolModeMenuOpen = ref(false);
const experimentalMenuOpen = ref(false);
/** 实验性菜单下钻面板（root = 实验项入口列表；键名 = 该键档位二级——browserTier 内置 + 注册扩展键） */
const experimentalPanel = ref<string>('root');
/** 组合菜单下钻面板（root = 一级设置项列表；点某项下钻二级选项） */
const agentPanel = ref<'root' | 'ws' | 'agent'>('root');
const modelPanel = ref<'root' | 'model' | 'effort'>('root');
/* 执行组拆分（2026-09-18：提权与工具调用模式分立两钮——组合菜单项过多，
 * 且「程序化调用模式」需要用户先单独熟悉）。单项菜单直开选项列表
 * （无下钻）：打开即档位，选择即生效，菜单保持开可连续调整。 */
/** 模型选项源：池连接（models 发现缓存）——连接池 = 唯一事实源
 *  （种子已移除：未配置即不在池、不注册、不出现在选项里） */
const llmPools = ref<Record<string, Record<string, unknown>>>({});
/** 池数据已装载（首载完成前"未配置"判定不生效——防误报） */
const poolsLoaded = ref(false);
/** 本地选择态（cr-1093：model/agent 侧仍是表单；1v1 model 发送边界写、
 *  singles model 走 session.json 即时写——见 selectModel 注释） */
const selWorkspace = ref('');
const selAgent = ref('');
const selModel = ref('');

/** 可选 Agent（排除虚拟 Agent） */
const selectableAgents = computed(() => roster.agents.value.filter(a => !a.virtual));

/**
 * 会话是否已有消息：lastActivity（消息文件 mtime）或 feed 分区非空
 * （首轮流式期间文件未落盘，feed 先看到）。
 * 规则 1（src 同款）：已有消息的会话禁止更换预设/Agent——历史消息身份与
 * 投递目标绑定（未选 Agent 的会话消息经默认预设路由，同样锁定）。
 */
const sessionLocked = computed(() => {
  if (!props.single) return false;
  if (props.single.lastActivity) return true;
  return feed.getRaw(singleDialog(props.single.id)).length > 0;
});

/**
 * 退役预设防御（research §十 迁移裁决）：会话登记 Agent 为
 * __programmatic__（存量实测会话以该预设身份运行）且预设目录已不含
 * 该 id → 该会话无可用 Agent 身份，续聊将 404/落空——输入框禁用 +
 * 迁移提示（历史只读保留）。
 */
const presetRetired = computed(() =>
  props.single?.agentId === '__programmatic__'
  && !roster.presets.value.some(p => p.id === '__programmatic__'));

/** 输入禁用 = 调用方禁用 ∪ 退役预设防御 ∪ fresh 工作区门禁（cr-1058） */
const inputDisabled = computed(() => props.disabled || presetRetired.value || freshWsGate.value);

/** fresh 工作区门禁（cr-1058）：新会话草稿位尚未选择工作区 → 锁输入，
 *  点编辑区直开工作区下拉（工作区是开场身份——开始会话即固化，先选后写）。
 *  判据 = 草稿 workspaceId 三态中的 undefined（未选择）：从工作区 + 号或
 *  带工作区上下文进入的草稿天然解锁；显式选「未分组」（''）或指定工作区
 *  均解锁。挂载时序：草稿身份在 ChatInput 挂载前就位（startDraft 即写
 *  pending），首帧 selWorkspace 即终值，门禁无闪锁。 */
const freshWsGate = computed(() => {
  // s 可能 undefined（prop 可选）—— != null 同除两空态（cr-1058 首发漏了
  // undefined 分支，vue-tsc 18048）
  const s = props.single;
  return s != null
    && s.id === PENDING_SINGLE_ID
    && props.fresh === true
    && singlesBoard?.isPending() === true
    && s.workspaceId === undefined
    && !sessionLocked.value
    && !presetRetired.value;
});

async function loadPools() {
  // 已有可选模型即短路；空态保持重取（新配置连接后下次打开即出现）
  if (poolsLoaded.value && modelGroups.value.length > 0) return;
  const poolsR = await fetchPools(rpc ?? offlineRpc).then((r) => r.llmProviders).catch(() => ({}));
  llmPools.value = poolsR as Record<string, Record<string, unknown>>;
  poolsLoaded.value = true;
}

/**
 * 打开菜单/挂载时对「已配置但尚无发现缓存」的连接自动补拉一次 /models
 * （llm/models 非刷新调用：缓存缺失即真拉取并回写 config）。无凭据/
 * 调不通的连接静默失败 → 保持无清单 → 不出现在选项里（选了也没意义）。
 * 每会话每 provider 只尝试一次（attempted 集）。
 */
const discoveryAttempted = new Set<string>();
function ensureDiscovered(): void {
  if (!rpc) return;
  discoverPoolModels(
    llmPools.value,
    discoveryAttempted,
    (name) => rpc.call<{ models?: string[] }>('llm/models', { name }),
    // 本地联动（服务端已回写 config 缓存——下次 fetchPools 自然带出）
    (name, models) => {
      llmPools.value = {
        ...llmPools.value,
        [name]: { ...((llmPools.value[name] ?? {}) as Record<string, unknown>), models },
      };
    },
  );
}

/** 会话元数据 → 本地选择态（PATCH 刷新后校准）。会话内切换工作区/
 *  Agent/模型不再清空输入草稿——草稿跟随会话而非路由配置（2026-09-11
 *  体验修复：切模型/工作区丢半截输入）。 */
function syncDraft() {
  selWorkspace.value = props.single?.workspaceId ?? '';
  selAgent.value = props.single?.agentId ?? '';
  selModel.value = typeof props.single?.model === 'string' ? props.single.model : '';
}

// ── 草稿转场（draft parking）：切会话时暂存/恢复未发送草稿 ──
// 暂存位 = 模块级单例（draftParking.ts）——ChatInput 随视角切换重挂载
// （PerspectiveHost <component :is> 换 async wrapper），实例内状态不可
// 依赖；卸载兜底暂存（onUnmounted——离开视角时草稿不丢）。附件不跟随：
// hash 按 Agent 目录上传，跨会话/跨 Agent 无法解析（见 uploadAndAttach），
// 转场即弃。
const lastDraftKey = ref<string | null>(null);

/** 转场：暂存当前草稿（若有键），恢复目标键草稿（无草稿 = 空） */
function parkAndRestoreDraft(from: string | null, to: string | null): void {
  if (from === to) return;
  if (from) parkDraft(from, inputText.value);
  inputText.value = to ? takeDraft(to) : '';
  attachedFiles.value = []; // 附件不跨会话（路径按原会话 Agent 目录解析）
}

/** 当前草稿位键：single = singleDialog(id)；direct/群 = 活跃 dialog 键 */
function currentDraftKey(): string | null {
  return props.single ? singleDialog(props.single.id) : (feed.activeDialogId ?? null);
}

// 会话身份 + 选择态校准源。草稿只在身份变化（single.id）时转场；
// PATCH 回流（会话内切工作区/Agent/模型）不再触碰草稿——输入不丢。
watch(() => [props.single?.id, props.single?.agentId], ([id, agent], old) => {
  // immediate 首调 old = undefined（首次无前值：prevId 取哨兵让 id 分支必胜）
  const [prevId, prevAgent] = old ?? [];
  if (id !== prevId) {
    const to = currentDraftKey();
    parkAndRestoreDraft(lastDraftKey.value, to);
    lastDraftKey.value = to;
    reasoningEffort.value = effortDefault(); // 换会话回默认会话设置（cr-1689：不继承上一个会话的档位）
  } else if (agent !== prevAgent) {
    // 会话内换 Agent：草稿保留，附件弃（上传路径按旧 Agent 目录解析）
    attachedFiles.value = [];
  }
  syncDraft();
}, { immediate: true });

// direct（pair）模式：feed.activeDialogId 变化即切换会话 → 草稿转场
// （切 Agent / 群 ↔ 直答互切都走这里；single 模式由上面的 watch 覆盖）。
// immediate：视角切换重挂载后 dialog 已是当前值（无变化可观察）——
// 首调即恢复暂存草稿（from=null → 只恢复不误存）。
watch(() => feed.activeDialogId, (dialog) => {
  if (props.single) return;
  const to = dialog ?? null;
  parkAndRestoreDraft(lastDraftKey.value, to);
  lastDraftKey.value = to;
  reasoningEffort.value = effortDefault(); // 换会话回默认会话设置（同 single 分支）
}, { immediate: true });

// 输入实时暂存（cr-847 草稿留存）：打字即存——刷新/崩溃任意时刻草稿都在
// （切换/卸载 park 已有；此 watch 补「正在打字时」的窗口）。空文本同样
// park（清位）——发送后草稿位即清。
watch([inputText, lastDraftKey], ([text, key]) => {
  if (key) parkDraft(key, text);
});

// 卸载兜底：视角切换重挂载（instance 内 inputText 随之销毁）前把当前
// 草稿存回暂存位——切回该会话（或同视角重建）时可恢复。
// onBeforeUnmount + 读编辑器现势（cr-867）：onUnmounted 时子组件已卸载，
// 编辑器已销毁（takeText 短路空串）；组合期 v-model 又是被组合门拦滞的
// 旧值——两者都会把草稿存成空，组合中打了一半的字丢失（fresh 首条发送
// 后重挂载即触发）。beforeUnmount 先于子组件卸载，编辑器仍活，flush
// 在途组合变异（endComposition 语义：终结组合、定稿上账）后读 doc 现势。
onBeforeUnmount(() => {
  const key = lastDraftKey.value;
  if (key) parkDraft(key, promptFace.takeText());
});

/** 单开原则：任一下拉打开时关闭其余 */
function closeMenus(except?: 'agent' | 'model' | 'toolmode' | 'experimental') {
  if (except !== 'agent') { agentMenuOpen.value = false; agentPanel.value = 'root'; }
  if (except !== 'model') { modelMenuOpen.value = false; modelPanel.value = 'root'; }
  if (except !== 'toolmode') toolModeMenuOpen.value = false;
  if (except !== 'experimental') { experimentalMenuOpen.value = false; experimentalPanel.value = 'root'; }
}

// ── composer 下拉浮层（cr-1539）：Teleport 到 body + fixed 视口锚定 ──
// absolute 形态坐在 .composer-stack（z-index:10）里向上弹进消息区——同层
// 内 z-index 60..300 只在 composer 栈内比序，消息区的「回到底部」按钮（z-50）
// / 吸顶思维链栏（z-5 以下）等任何定位元素都能压住它；栈自身又有 overflow
// 裁剪链。与 kit Select（cr-175/184）同款裁决：浮层脱离裁剪上下文，在 body
// 层按宿主 z + 1 比序。定位由触发按钮 rect 决定：向上弹（composer 区菜单
// 恒向上——向下越屏底），下方空间不足翻向下；左右夹紧视口。
const menuFloat = ref<{ x: number; y: number; down: boolean; z: number } | null>(null);

/** fresh 顶行根（多根 fragment 之一——与 cardEl 是兄弟，触发器查询须覆盖两根） */
const freshRowEl = ref<HTMLElement>();

/** 当前打开的菜单对应的触发按钮（open 态钮 = 唯一；fresh 顶行与工具栏同规则） */
function activeMenuTrigger(): HTMLElement | null {
  return freshRowEl.value?.querySelector<HTMLElement>('.select-btn.open')
    ?? cardEl.value?.querySelector<HTMLElement>('.select-btn.open')
    ?? null;
}

function placeMenuFloat(): void {
  const tr = activeMenuTrigger()?.getBoundingClientRect();
  if (!tr) { menuFloat.value = null; return; }
  // composer 区菜单恒向上弹（原 .up 语义：向下越屏底）；仅当上方连最小高度都
  // 放不下且下方更宽裕时才翻向下（窄屏/fresh 居中卡顶部贴边的极端情形）
  const est = Math.min(420, window.innerHeight - 16);
  const above = tr.top - 8, below = window.innerHeight - tr.bottom - 8;
  const down = above < 160 && below > above;
  const left = Math.max(8, Math.min(tr.left, window.innerWidth - 260 - 8));
  const zHost = freshRowEl.value?.querySelector('.select-btn.open') ? freshRowEl.value : cardEl.value;
  menuFloat.value = { x: left, y: down ? tr.bottom + 6 : tr.top - 6, down, z: hostZIndex(zHost) };
}

/** 浮层 fixed 定位样式（down 用 top 锚、up 用 bottom 锚距视口底换算——Select 同款） */
const menuFloatStyle = computed(() => {
  const p = menuFloat.value;
  if (!p) return { visibility: 'hidden' as const };
  const z = { zIndex: String(p.z) };
  // 向上：底缘钉在触发器上方（bottom 锚——菜单向上生长，maxHeight 限幅不越视口顶）。
  // 两向都显式写 top/bottom：kit .ui-dd-menu:not(.up) 配方给 top:calc(100%+6px)
  // ——不压掉会与 bottom 同设过约束（菜单被拉成 10px 高、选项溢出不可点）。
  const maxH = p.down ? window.innerHeight - p.y - 8 : p.y - 8;
  // 宽同款夹紧（cr-1999）：placeMenuFloat 的 x 夹紧按 260 底宽估，菜单实际按内容收缩到
  // 324px+ 时右缘越过视口——末行模型名被视口切掉（非 ellipsis）。内联 maxWidth 夹到视口
  // 右缘留 8px，kit 配方上限（100vw-32 / 420）取最小；窄下来后省略由分段名承接。
  const maxW = Math.min(420, window.innerWidth - Math.max(p.x + 8, 32));
  const common = { position: 'fixed' as const, ...z, left: p.x + 'px', maxWidth: maxW + 'px', maxHeight: Math.max(160, maxH) + 'px' };
  return p.down
    ? { ...common, top: p.y + 'px', bottom: 'auto' }
    : { ...common, top: 'auto', bottom: (window.innerHeight - p.y) + 'px' };
});

/** 菜单开合后定位（open 态变化 → nextTick 实测触发器） */
watch([agentMenuOpen, modelMenuOpen, toolModeMenuOpen, experimentalMenuOpen], async () => {
  const open = agentMenuOpen.value || modelMenuOpen.value || toolModeMenuOpen.value || experimentalMenuOpen.value;
  if (!open) { menuFloat.value = null; return; }
  await nextTick();
  placeMenuFloat();
}, { flush: 'post' });

/** fresh 顶行菜单开合（工作区/预设直开对应二级；单开原则经 closeMenus） */
function openFreshMenu(panel: 'ws' | 'agent') {
  const target = panel === 'ws' ? 'agent' : 'ws';
  const same = agentMenuOpen.value && agentPanel.value === panel;
  closeMenus();
  if (same) return; // 再点同钮 = 关
  agentMenuOpen.value = true;
  agentPanel.value = panel;
  if (panel === 'ws' && !wsLoaded.value) void wsBoard?.refresh();
}

/** 工作区显示名（'' = 未分组） */
const wsLabel = computed(() =>
  wsList.value.find(w => w.id === selWorkspace.value)?.name ?? '未分组');

/** 选择工作区：即时 PATCH（''=移入未分组；随时可换，不随消息锁定）。
 *  回滚校验当前值：快速连选时旧请求的迟到失败不得覆盖新选择。
 *  fresh 门禁同值穿透（cr-1058）：草稿未选择期本地回落值与「未分组」同为
 *  ''——同值短路会让显式选「未分组」永远写不进草稿（门禁无法解除），门禁
 *  期放行穿透照常 PATCH。 */
function selectWorkspace(id: string) {
  agentMenuOpen.value = false; // 身份类选择即关整组
  agentPanel.value = 'root';
  const prev = selWorkspace.value;
  if (id === prev && !freshWsGate.value) return;
  selWorkspace.value = id;
  if (!props.single) return;
  void singlesBoard?.updateSession(props.single.id, { workspaceId: id }).catch((err: any) => {
    toastError('工作区切换未保存：' + (err?.message ?? err));
    if (selWorkspace.value === id) selWorkspace.value = prev; // 失败回滚（仅当未被更新选择覆盖）
  });
}

// toggleAgentMenu 退役（2026-09-18 身份组收口）：常规工具栏不再放身份入口，
// fresh 顶行经 openFreshMenu 开合（单开原则同走 closeMenus）。
function toggleModelMenu() {
  const next = !modelMenuOpen.value;
  closeMenus('model');
  modelMenuOpen.value = next;
  modelPanel.value = 'root'; // 重开回一级
  // 打开即装数据 + 对无发现缓存的已注册连接补拉一次 /models（静默失败）
  if (next) void loadPools().then(() => ensureDiscovered());
}
function toggleToolModeMenu() {
  const next = !toolModeMenuOpen.value;
  closeMenus('toolmode');
  toolModeMenuOpen.value = next;
}
function toggleExperimentalMenu() {
  const next = !experimentalMenuOpen.value;
  closeMenus('experimental');
  experimentalMenuOpen.value = next;
  experimentalPanel.value = 'root'; // 重开回一级
  if (next) void loadExperimentalKeys(); // 打开即拉目录（首开兜底）
}

/** 选择 Agent：即时 PATCH（''=清空待选；空会话发送前必须选；已有消息锁定禁选）。
 *  只改本会话——不写回默认会话设置（cr-1689：新会话不继承上次会话的选择）。 */
function selectAgent(id: string) {
  agentMenuOpen.value = false; // 身份类选择即关整组
  agentPanel.value = 'root';
  if (sessionLocked.value) return;
  const prev = selAgent.value;
  if (id === prev) return;
  selAgent.value = id;
  if (!props.single) return;
  void singlesBoard?.updateSession(props.single.id, { agentId: id }).catch((err: any) => {
    toastError('预设切换未保存：' + (err?.message ?? err));
    if (selAgent.value === id) selAgent.value = prev; // 失败回滚（仅当未被更新选择覆盖）
  });
}

/** 分组模型选项（poolModelGroups——与设置「默认会话设置」节同源）：只列真实
 *  存在的模型（池条目的发现缓存），值 = name@model 单值引用；徽章元数据
 *  （默认 / 视觉）与 provider 品牌图标随行。 */
const modelGroups = computed(() => poolModelGroups(llmPools.value));

/** 选择模型（'' = 清除覆盖）。两域分流（contract.ts 既有裁决，cr-1093 复核）：
 *  · singles → session.json 域（updateSession）**即时写**：单条消息的信封模型
 *    取自会话上下文（chat-core deliver 带 ctx.model），延迟写会让信封与会话
 *    元数据双源（模型分流例外）。
 *  · 1v1 直答 → conv-settings 域，**只改表单**：发送边界一次 patch 落盘
 *    （deliver 侧 storedModelOf 读盘合并——写必须赶在消息出门前，发送链 await）。
 *  只改本会话——不写回默认会话设置（cr-1689）。 */
function selectModel(value: string) {
  modelPanel.value = 'root'; // 参数类选择回一级（可连续调整）
  const prev = selModel.value;
  if (value === prev) return;
  selModel.value = value;
  if (props.single) {
    void singlesBoard?.updateSession(props.single.id, { model: value || null }).catch((err: any) => {
      toastError('模型切换未保存：' + (err?.message ?? err));
      if (selModel.value === value) selModel.value = prev; // 失败回滚（仅当未被更新选择覆盖）
    });
    return;
  }
  // 1v1 直答：覆盖键 = pairKey(viewer, agent)——表单态，发送边界写
}

/** 1v1 直答：激活 Agent 切换 → 回读该会话的模型覆盖（conv-settings） */
watch(() => roster.activeAgentId.value, async (id) => {
  if (props.single || !id) return;
  const conversationId = [VIEWER_ID.value, id].sort().join('~');
  if (!rpc) { selModel.value = ''; convBaseline.model = ''; return; }
  try {
    const r = await rpc.call<{ settings?: { model?: string } }>('conv-settings/get', { conversationId });
    const stored = r.settings?.model ?? '';
    convBaseline.model = stored;
    selModel.value = stored;
  } catch {
    selModel.value = ''; // 行未装/会话设置面不可用 → 无覆盖语义
    convBaseline.model = '';
  }
}, { immediate: true });

/** 会话覆盖键（工具调用模式）：single = sid；1v1 = pairKey(viewer, agent)
 *  （与后端 deliver 同口径；模型覆盖键的同款双形态） */
const toolModeConvKey = computed(() => {
  if (props.single) return props.single.id;
  const agentId = roster.activeAgentId.value;
  return agentId ? [VIEWER_ID.value, agentId].sort().join('~') : null;
});

/** 草稿位判定（cr-1084/cr-1093）：新会话未发送——真实 sid 尚未签发。
 *  草稿位无服务端读面（哨兵键上可能有存量脏值，不得回显）：表单初值 =
 *  默认会话设置、基线全空；发送边界连同表单脏值一次 patch 写到签发后的真实 sid
 *  （不再有草稿暂存面与物化搬运）。 */
const onDraft = computed(() => props.single?.id === PENDING_SINGLE_ID && singlesBoard?.isPending() === true);

/** 会话键基线（读面已存值快照——'' = 无显式键）：发送边界据此 diff 出脏值 */
const convBaseline = reactive<Record<string, string>>({});

/** 表单当前值（会话键视图——发送边界写盘的唯一数据源） */
function formConvValue(key: string): string {
  if (key === 'toolMode') return toolMode.value;
  if (key === 'browserTier') return browserTier.value;
  if (key === 'model') return selModel.value;
  return extKeyValues[key] ?? '';
}

/** 脏值 patch（表单 vs 基线）：有变化的键 → 新值 / null（删键回跟随态）；
 *  无变化 = null（零写）。键面 = 内置两会话键 + 实验目录键 + 基线里出现过的键。 */
function dirtyConvPatch(): Record<string, string | null> | null {
  const keys = new Set<string>(['toolMode', 'browserTier', ...Object.keys(convBaseline)]);
  for (const def of experimentalKeys.value) keys.add(def.key);
  // singles 的 model 归 session.json 域（防双源）——不进 conv-settings patch
  if (props.single) keys.delete('model');
  // cr-1259 immediate 键选择即写（基线已同步）——不进发送边界 patch
  for (const def of experimentalKeys.value) if (def.immediate) keys.delete(def.key);
  const patch: Record<string, string | null> = {};
  for (const key of keys) {
    const current = formConvValue(key);
    if (current === (convBaseline[key] ?? '')) continue;
    patch[key] = current === '' ? null : current;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * 发送边界单次写（cr-1093 消息边界生效模型）：表单脏值一次 patch 落到真实
 *  会话键——首条消息（草稿物化拿到签发 sid 后）与续聊同一条链。写失败不阻断
 *  发送：不回滚表单、不弹 toast（表单即真相，下次发送重试；消费方天然回落
 *  兜底）。成功 = 基线追平 + bump 装配面快照（预览/估算面重取）。
 */
async function flushConvSettings(conversationId: string | null, draftKey?: string): Promise<void> {
  if (!conversationId || !rpc) return;
  let patch = dirtyConvPatch();
  // 草稿位暂存的 immediate 键合入（cr-1263）：dirtyConvPatch 排除了 immediate
  // 键，草稿期的值（显式选择 / cr-1692 默认播种）只活在暂存里——此处是其
  // 唯一落盘出口（覆盖合入：暂存是用户最新选择，优先于任何迟到重置）。
  // cr-1692 属主闸：草稿物化的那次发送（draftKey = 哨兵 id）认领草稿暂存并
  // 把属主改签为真实 sid（首写失败重试仍认）；此外只合入属主 = 本会话的
  // 暂存——此前无属主判定，草稿里选 / 播种的档位会串写进切去后发送的别的会话。
  if (draftKey !== undefined && pendingImmediateFor === draftKey) pendingImmediateFor = conversationId;
  if (pendingImmediateFor === conversationId) {
    for (const [key, value] of Object.entries(pendingImmediate)) {
      (patch ??= {})[key] = value === '' ? null : value;
    }
  }
  if (patch === null) return;
  try {
    await rpc.call('conv-settings/set', { conversationId, patch });
  } catch (err: unknown) {
    console.warn('[ChatInput] 会话设置写入失败（下次发送重试）:', (err as { message?: string }).message ?? String(err));
    return;
  }
  for (const [key, value] of Object.entries(patch)) {
    convBaseline[key] = value ?? '';
    delete pendingImmediate[key]; // 已落盘，暂存清位（失败保留重试）
  }
  store.setConvToolMode(toolMode.value);
  store.setConvBrowserTier(browserTier.value);
}

/** 目标 Agent 的工具调用模式档（cr-953 结构化——toolMode 字段直读；
 *  single = 会话登记 Agent/默认预设；1v1 = 激活 Agent/默认预设）。
 *  名册无数据 = 视为 tc-base（缺席宽容——不误伤旧后端）。 */
const agentToolMode = computed<'tc-base' | 'tc-programmatic' | 'tc-none'>(() => {
  const targetId = props.single
    ? (selAgent.value || roster.defaultPresetId.value)
    : (roster.activeAgentId.value || roster.defaultPresetId.value);
  if (!targetId) return 'tc-base';
  const mode = roster.agents.value.find(a => a.id === targetId)?.toolMode;
  if (mode === 'tc-none' || mode === 'tc-programmatic') return mode;
  return 'tc-base';
});
/** 程序化可用性（cr-953：行装载单闸——前端不再按 infra 标签推演，恒可
 *  选：形态是选择非授权门槛；行未装时覆盖由 router 惰性 warn 兜底）。 */
const programmaticAvailable = computed(() => agentToolMode.value !== 'tc-none');

/** 工具调用模式初值（默认会话设置；Agent 无可选档时程序化不预置——跟随态兜底） */
function defaultToolMode(): ComposeToolMode {
  const pref = loadSessionDefaults().toolMode ?? '';
  return pref === 'tc-programmatic' && !programmaticAvailable.value ? '' : pref;
}

/** 挂载/会话切换：回读会话工具调用模式覆盖（conv-settings toolMode）填表单，
 *  并把已存值记为基线。会话无显式键（含草稿位）= **表单初值取默认会话设置**
 *  （cr-1093：初值不落写——发送边界才写该会话）。Agent 不支持
 *  目标档（如程序化无行）时不预置：跟随态兜底（防「假象继承」）。 */
watch(toolModeConvKey, async (conversationId) => {
  convBaseline.toolMode = '';
  if (!conversationId || !rpc) { toolMode.value = ''; return; }
  // 草稿位（cr-1084）：无服务端读面（哨兵键存量脏值不回显）——表单 = 默认会话设置
  if (onDraft.value) {
    const pref = defaultToolMode();
    toolMode.value = pref;
    store.setConvToolMode(pref);
    return;
  }
  try {
    const r = await rpc.call<{ settings?: { toolMode?: string } }>('conv-settings/get', { conversationId });
    if (conversationId !== toolModeConvKey.value) return; // 快速连切：迟到响应不覆盖当前会话
    const stored = r.settings?.toolMode;
    if (stored === 'tc-base' || stored === 'tc-programmatic' || stored === 'tc-none') {
      convBaseline.toolMode = stored;
      toolMode.value = stored;
      store.setConvToolMode(stored); // 会话切换回读也同步快照（预览面 watch）
      return;
    }
    // 无显式键：表单初值 = 默认会话设置（基线留空 → 发送边界写这条初值）
    const pref = defaultToolMode();
    toolMode.value = pref;
    store.setConvToolMode(pref);
  } catch {
    toolMode.value = ''; // 行未装/面不可用 → 无覆盖语义（跟随态）
  }
}, { immediate: true });

function selectEffort(v: ComposeEffort) {
  reasoningEffort.value = v;
  modelPanel.value = 'root'; // 参数类选择回一级（可连续调整）
}

//（cr-1082：快捷提权档位 ELEV_OPTIONS/selectAccess 随 access 轴退役——
// 会话级预授权正路 = 实验性菜单「工具审批」approval 键）

// ── 工具调用模式（2026-09-17 tc-* 标签轴统一重构）──
// 与 ELEV 同族的 dd 下拉（跟随 Agent + 三值覆盖）；选择只改表单，发送边界
// 写会话 conv-settings.toolMode（router 按「覆盖 ?? toolModeOf(agent)」收窄）。
// cr-1093：消息边界生效——进行中的 run 不受干扰。覆盖键见 toolModeConvKey。

/** 选择工具调用模式：**只改表单**（cr-1093 消息边界生效——发送时一次 patch
 *  落盘，进行中的 run 不受干扰；'' = 删键回跟随态）。快照 bump 在写入成功后
 *  由发送链做（预览/估算面重取）——表单值即未生效态，不提前改快照。 */
function selectToolMode(v: ComposeToolMode) {
  // 菜单保持开——扁平选项列表可连续调整
  if (toolMode.value === v) return;
  if (v === 'tc-programmatic' && !programmaticAvailable.value) return; // 无标签禁选（惰性对齐）
  toolMode.value = v;
}

// ── 浏览器能力档（2026-09-26「实验性 → 浏览器」——会话键复用 toolModeConvKey：
//    single = sid / 1v1 = pairKey，与后端 conv-settings 同口径）──

/** 选择浏览器档位：**只改表单**（cr-1093 消息边界生效；'' = 删键回跟随态
 *  ——Agent tags browser-tier 抉择组）。快照 bump 由发送链在写入成功后做。 */
function selectBrowserTier(v: ComposeBrowserTier) {
  if (browserTier.value === v) return;
  browserTier.value = v;
}

/** Agent 的 browser 档（跟随态实际生效档显示——cr-953 结构化 levels.browser；
 *  缺席 = browser 行未配层级〔不可用〕）。 */
const agentBrowserTier = computed<'' | 'observe' | 'manipulate' | 'inject'>(() => {
  const targetId = props.single
    ? (selAgent.value || roster.defaultPresetId.value)
    : (roster.activeAgentId.value || roster.defaultPresetId.value);
  const level = roster.agents.value.find(a => a.id === targetId)?.levels?.browser;
  if (level === 'observe' || level === 'manipulate' || level === 'inject') return level;
  return '';
});
const agentBrowserTierLabel = computed(() =>
  agentBrowserTier.value ? ({ observe: 'observe', manipulate: 'manipulate', inject: 'inject' } as const)[agentBrowserTier.value] : '不可用（未授权）');

const browserTierBtn = computed(() => {
  const opt = BROWSER_TIER_OPTIONS.find(o => o.value === browserTier.value);
  return { icon: opt?.icon ?? 'flask-conical', label: opt?.label ?? '默认浏览器档' };
});

/** 实验性键目录（conv-settings/keys——服务面注册制目录驱动；前端不再
 * 写死选项组。browserTier 也在目录里（BUILTIN_KEYS group:'experimental'）。
 * 插件 registerKey 注册的新实验键自动出现在一级菜单。） */
interface ExpKeyDef { key: string; enum?: string[]; description?: string; label?: string; order?: number; options?: Record<string, string>; immediate?: boolean }
const experimentalKeys = ref<ExpKeyDef[]>([]);
const experimentalLoaded = ref(false);
async function loadExperimentalKeys(): Promise<void> {
  if (experimentalLoaded.value || !rpc) return;
  try {
    const r = await rpc.call<{ keys?: ExpKeyDef[] }>('conv-settings/keys', {});
    experimentalKeys.value = [...(r.keys ?? [])].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  } catch { experimentalKeys.value = []; }
  experimentalLoaded.value = true; // 失败也放行——重开菜单即重试（rpc 暂时性失败不空到刷新）
}

/** 扩展实验键当前值（browserTier 之外的注册键——泛读泛写） */
const extKeyValues = reactive<Record<string, string>>({});
/** 草稿位 immediate 键暂存（cr-1263）：选择时无真实会话键写不了，且
 *  dirtyConvPatch 排除 immediate 键（防脏值重写）——两头都不写则值悬空，
 *  物化后 watch 回读会把它重置回默认。暂存独立于表单/基线（不受会话
 *  切换 watch 重置影响——物化瞬间 toolModeConvKey 变化可能先于 flush
 *  清空表单，竞态免疫），flush 成功后清位。 */
const pendingImmediate = reactive<Record<string, string>>({});
/** 暂存属主会话键（cr-1692）：草稿位 = 哨兵 id，物化后改签真实 sid——flush 只
 *  合入属主 = 本会话的暂存（无属主时草稿里的档位会串写别的会话） */
let pendingImmediateFor: string | null = null;
/** 草稿位暂存一笔（属主 = 草稿）；'' = 显式选回跟随（落盘 = 删键） */
function stashImmediate(key: string, value: string): void {
  pendingImmediateFor = PENDING_SINGLE_ID;
  pendingImmediate[key] = value;
}
/** 草稿位 immediate 键初值（cr-1692）：内置 approval 取默认会话设置（'' = 跟随
 *  ——不落会话键，审批落模式 / Agent 设置 > 实例级缺省 > 每次询问链）；其余键
 *  无初值。只作新会话初值：已有会话走服务端回读，不被默认改写 */
function draftImmediateDefault(key: string): string {
  return key === 'approval' ? (loadSessionDefaults().approval ?? '') : '';
}
function extKeyOf(key: string): ExpKeyDef | undefined {
  return experimentalKeys.value.find(k => k.key === key);
}
/**
 * 选择扩展键值（registerKey 注册的新键经此泛写口自动接线，零改动）：
 * · 缺省 = **只改表单**（cr-1093 消息边界生效；'' = 删键回跟随态）；
 * · def.immediate = **选择即写**（cr-1259 per-step 生效——消费方逐调用
 *   读取的键落盘即被下一次消费看见；进行中 run 的下一 step 即生效）。
 *   仅非草稿位：真实会话键在场才写（草稿位无服务端读面，仍走发送边界）。
 *   写失败回滚表单 + toast（immediate 键的真相 = 落盘值——静默吞会留下
 *   「显示已改、实际未改」的假象，与 cr-1093「表单即真相」不同）。
 */
async function selectExtKey(key: string, value: string) {
  extKeyValues[key] = value;
  const def = extKeyOf(key);
  if (!def?.immediate) return;
  const conversationId = toolModeConvKey.value;
  // 草稿位/无键：写不了 → 暂存随发送边界落盘（cr-1263——immediate 键被
  // dirtyConvPatch 排除，不暂存则值悬空、物化回读后回落默认）
  if (!conversationId || onDraft.value || !rpc) {
    if (onDraft.value) stashImmediate(key, value);
    return;
  }
  const patch: Record<string, string | null> = { [key]: value === '' ? null : value };
  try {
    await rpc.call('conv-settings/set', { conversationId, patch });
    convBaseline[key] = value;
  } catch (err: unknown) {
    extKeyValues[key] = convBaseline[key] ?? ''; // 回滚到落盘值
    toastError('会话设置写入失败：' + ((err as { message?: string }).message ?? String(err)));
  }
}

/** 挂载/会话切换：回读会话实验键（browserTier 内置 + 注册扩展键）+ 拉目录填
 *  表单，并把已存值记为基线。无显式键（含草稿位）= 表单初值取默认会话设置
 *  （cr-1093：初值不落写；'' = 跟随态）。 */
watch(toolModeConvKey, async (conversationId) => {
  await loadExperimentalKeys(); // 先汇合目录——扩展键值回填依赖 experimentalKeys 就位
  convBaseline.browserTier = '';
  for (const k of experimentalKeys.value) if (k.key !== 'browserTier') convBaseline[k.key] = '';
  if (!conversationId || !rpc) { browserTier.value = ''; return; }
  const applyPrefs = (): void => {
    // 无显式键：表单初值 = 默认会话设置（基线留空 → 发送边界写这条初值）
    const pref = loadSessionDefaults().browserTier ?? '';
    browserTier.value = pref;
    store.setConvBrowserTier(pref);
  };
  // 草稿位（cr-1084）：无服务端读面（哨兵键存量脏值不回显）。cr-1263：
  // immediate 键回填暂存——草稿期选的档位没有服务端可读面，清空表单会让
  // 菜单「回落未选」（切走再切回尤甚），而发送时仍按暂存落盘；回填使显示
  // 与将落盘的值一致。
  if (onDraft.value) {
    applyPrefs();
    for (const k of experimentalKeys.value) {
      if (k.key === 'browserTier') continue;
      if (!k.immediate) { extKeyValues[k.key] = ''; continue; }
      // cr-1692：immediate 键初值 = 默认会话设置；草稿暂存（属主 = 草稿）里
      // 有的以暂存为准（显式选择优先）。非空初值播种暂存——随首条消息落到
      // 签发后的真实会话键（新会话才写；已有会话走下方回读，不被默认改写）
      const stashed = pendingImmediateFor === PENDING_SINGLE_ID ? pendingImmediate[k.key] : undefined;
      const v = stashed ?? draftImmediateDefault(k.key);
      extKeyValues[k.key] = v;
      if (stashed === undefined && v !== '') stashImmediate(k.key, v);
    }
    return;
  }
  try {
    const r = await rpc.call<{ settings?: Record<string, string> }>('conv-settings/get', { conversationId });
    if (conversationId !== toolModeConvKey.value) return; // 快速连切：迟到响应不覆盖
    const stored = r.settings?.browserTier as typeof browserTier.value | undefined;
    if (stored !== undefined) {
      convBaseline.browserTier = stored;
      browserTier.value = stored;
      store.setConvBrowserTier(stored); // 会话切换回读同步快照（同 toolMode 口径）
    } else {
      applyPrefs();
    }
    for (const k of experimentalKeys.value) {
      if (k.key === 'browserTier') continue;
      const v = r.settings?.[k.key] ?? '';
      extKeyValues[k.key] = v;
      convBaseline[k.key] = v;
    }
  } catch {
    browserTier.value = ''; // 行未装/面不可用 → 跟随态
  }
}, { immediate: true });

/** 思考强度初值（默认会话设置；未设置 = high）：消息级参数不随会话落盘——
 *  每次进入会话 / 草稿重建都从这里取，不继承上一个会话里改过的档位。 */
function effortDefault(): ComposeEffort {
  return loadSessionDefaults().effort ?? 'high';
}

/** 草稿身份就地重建（cr-1689：board.startDraft 对空壳草稿按默认会话设置重建）：
 *  哨兵 id 不变、本件不重挂——组合表单须同步回到默认会话设置初值，否则
 *  「新增」之后工具栏还留着上一份草稿里改过的档位与身份回显。 */
watch(() => (onDraft.value ? props.single?.draftEpoch : undefined), (epoch, prev) => {
  if (epoch === undefined || epoch === prev) return;
  reasoningEffort.value = effortDefault();
  syncDraft();
  toolMode.value = defaultToolMode();
  store.setConvToolMode(toolMode.value);
  browserTier.value = loadSessionDefaults().browserTier ?? '';
  store.setConvBrowserTier(browserTier.value);
  // cr-1692：工具审批同回默认初值——上一份空壳草稿里的显式选择不带入新草稿
  const approval = draftImmediateDefault('approval');
  extKeyValues.approval = approval;
  if (approval !== '') stashImmediate('approval', approval);
  else delete pendingImmediate.approval;
});

/** 工具调用模式档位（静态词表 composeOptions.ts；跟随项 detail 按 Agent tags *  档分流显示，程序化覆盖项在 Agent 无 tc-programmatic 标签时禁选） */
const TOOL_MODE_OPTIONS = computed<Array<{ value: ComposeToolMode; label: string; icon: string; detail: string; title: string; disabled?: boolean }>>(() => [
  { ...TOOL_MODE_BASE[0], detail: agentToolModeLabel.value, title: `按 Agent tags 决定的模式执行（当前：${agentToolModeLabel.value}）——程序化持久生效请给 Agent 配 tc-programmatic 标签` },
  TOOL_MODE_BASE[1],
  programmaticAvailable.value
    ? TOOL_MODE_BASE[2]
    : { ...TOOL_MODE_BASE[2], detail: '需 infra 标签', title: '当前 Agent（含预设）未授予 infra 能力标签（run_code 不可见）——程序化对其惰性（勾选不生效，后端 warn 并回落）。请到 Agent 设置添加该标签，或换用已授权的 Agent', disabled: true },
  TOOL_MODE_BASE[3],
]);

/** Agent tags 档显示词（跟随态的实际生效档） */
const AGENT_TOOL_MODE_LABEL: Record<'tc-base' | 'tc-programmatic' | 'tc-none', string> = {
  'tc-base': '标准',
  'tc-programmatic': '程序化',
  'tc-none': '无工具',
};
const agentToolModeLabel = computed(() => AGENT_TOOL_MODE_LABEL[agentToolMode.value]);

/** 档位显示词（与后端 tierOf 同词表：full > sandbox > 缺省 base） */
//（cr-1082：Agent 档位显示（TIER_LABEL/agentTier）随 access 轴退役——
// 档位语义迁 permission-gate onAsk，非展示面词汇）

/** 未选 Agent = 默认预设（后端路由目标）；其余预设可选（agentId = 预设 id） */
const otherPresets = computed(() =>
  roster.presets.value.filter(p => p.id !== roster.defaultPreset.value?.id));
/** 默认预设头像（cr-1739：预设头像随模板自带——开场身份钮未选 Agent 时显示默认预设头像；无头像 = null → sparkles 图标） */
const defaultPresetAvatar = computed(() => roster.getAgentAvatar(roster.defaultPresetId.value));

const agentName = computed(() =>
  selAgent.value ? roster.getAgentName(selAgent.value) || selAgent.value
    : (roster.defaultPreset.value?.name ?? '标准'));

/** 未配置任何可用模型（警示态）：无发现清单、无默认连接模型、且本会话
 *  路由目标的 model 不可达（发送即失败）。首载完成前不判定（防误报）。
 *  可达（连接池 = 唯一事实源，判定只看池）：
 *  target 的 provider 不在池 → 不可达；在池且有发现缓存 → 可达；
 *  在池但无缓存 → 探测结算（失败）即不可达，未结算暂按可用（防闪警）。 */
function cachedModelsOf(name: string): string[] {
  const entry = llmPools.value[name] as { models?: unknown } | undefined;
  // 可达性判定看全量清单（含 hidden——隐藏是显示语义，不代表模型不可用）
  return poolModelEntries(entry?.models).map((e) => e.model);
}
const routeTargetHasModel = computed(() => {
  // singles：显式选了 Agent → 看其 model 可达性；未选 = 默认预设
  // （服务端物化默认连接——无 defaultModel 即无 model，视作无）。
  // 1v1：激活 Agent。
  const targetId = props.single
    ? (selAgent.value || '')
    : roster.activeAgentId.value;
  if (!targetId) return false;
  const target = roster.agents.value.find((a) => a.id === targetId);
  const model = target?.model;
  if (typeof model !== 'string' || !model) return false;
  // 解析目标 provider：name@model 左段 > 显式 provider > 裸名命中发现缓存
  const at = model.indexOf('@');
  const providerName = at > 0 && at < model.length - 1
    ? model.slice(0, at)
    : (target.provider
        ? target.provider
        : Object.keys(llmPools.value).find((n) => !n.startsWith('$') && cachedModelsOf(n).includes(model)));
  if (!providerName) return false;
  if (!(providerName in llmPools.value)) return false; // 不在池 = 未配置
  if (cachedModelsOf(providerName).length > 0) return true; // 有发现缓存 = 拉得通
  // 在池无缓存：探测已结算（失败）→ 不可达；未结算 → 暂按可用（不闪警）
  return !discoveryAttempted.has(providerName);
});
const noModels = computed(() => {
  if (!poolsLoaded.value) return false;
  if (modelGroups.value.length > 0) return false;
  if (routeTargetHasModel.value) return false;
  // 有显式连接默认模型（defaultModel）→ 默认预设可物化 → 可发
  return !Object.entries(llmPools.value).some(
    ([name, entry]) => !name.startsWith('$') && typeof (entry as { defaultModel?: unknown }).defaultModel === 'string' && (entry as { defaultModel?: string }).defaultModel,
  );
});

/** 模型标签：name@model 完整引用显示（title 提示覆盖语义）；未配置 → 警示文案 */
const modelLabel = computed(() => {
  if (!selModel.value) return noModels.value ? '未配置模型' : '默认模型';
  return selModel.value;
});
const modelTitle = computed(() => {
  if (selModel.value) return `模型覆盖：${selModel.value}`;
  return noModels.value
    ? '未配置任何模型——直接发送会失败。请到 设置 → 模型管理 配置连接（API Key）并「读取模型」'
    : '模型：Agent 原配置';
});
const effortLabel = computed(() => EFFORT_OPTIONS.find(o => o.value === reasoningEffort.value)?.label ?? '思考·关');
/** 工具调用模式按钮显示：图标+文案直接取当前档选项（跟随态 = 默认工具调用，
 *  实际生效档见 title 与菜单项 detail——Agent tags 档） */
const toolModeBtn = computed(() => {
  const opt = TOOL_MODE_OPTIONS.value.find(o => o.value === toolMode.value);
  return { icon: opt?.icon ?? 'wrench', label: opt?.label ?? '默认工具调用' };
});
const toolModeTitle = computed(() => {
  if (toolMode.value === 'tc-programmatic' && !programmaticAvailable.value) {
    return '工具调用模式：当前 Agent（含预设）未授予 infra 能力标签（run_code 不可见）——程序化对其惰性（不生效）。请到 Agent 设置添加该标签，或换用已授权的 Agent';
  }
  const opt = TOOL_MODE_OPTIONS.value.find(o => o.value === toolMode.value);
  return opt?.title ?? '工具调用模式（tc-* 标签轴）';
});

function onDocClick() {
  closeMenus();
  closeMention(); // 快捷输入弹层同规则：点击外部即关（弹层内部 @click.stop）
}

/** 忙态判定（DSH primaryStops）：运行中主按钮退化为纯"停止"。
 *  自定义 onSend（群聊等）不参与——保持原发送语义。 */
const busySend = computed(() => !props.onSend && store.contextBusy);

/** 忙态 placeholder（DSH placeholder.steerQueue 同款分流）：空草稿 + 有排队
 *  → 提示整队列插话手势；否则提示排队/插话手势对。 */
const busyPlaceholder = computed(() => {
  if (!inputText.value.trim() && attachedFiles.value.length === 0
    && (props.queuedCount ?? 0) > 0 && props.onSteerAllQueued) {
    return 'Cmd/Ctrl+Enter 插话发送全部排队消息';
  }
  return '运行中——Enter 排队发送，Cmd/Ctrl+Enter 立即插话';
});

/** 输入区 placeholder 单源（双编辑面共用；textarea 面经 :placeholder 直取）。
 *  窄屏置短（cr-33）：桌面默认提示含 Enter/Shift+Enter///@/# 等键盘与命令
 *  词汇——触屏无键盘快捷键、命令语法是桌面工作流；忙态手势提示同理
 *  （Cmd/Ctrl+Enter 在手机上不存在）。保留功能性提示（归档进行中——
 *  它说明的是 Agent 状态而非操作方式）。 */
const placeholderText = computed(() => {
  // fresh 工作区门禁（cr-1058）：锁定期引导——点击即开工作区下拉
  if (freshWsGate.value) {
    return uiStore.narrow ? '请先选择工作区' : '开始前请选择工作区——点击此处选择';
  }
  if (presetRetired.value) {
    return uiStore.narrow ? '预设已退役——请新建会话' : '程序化模式预设已退役——请开新会话并从工具栏选择「程序化」模式';
  }
  if (store.archivePending) return '当前 Agent 正在归档整理记忆，稍后处理您的回复…';
  // 窄屏彻底置空（cr-34 二轮）：无自定义占位 = 不显示——现代输入框无需
  // 『输入消息…』教学；功能性提示（归档/预设退役）仍保留
  if (uiStore.narrow) return props.placeholder || '';
  return busySend.value ? busyPlaceholder.value : (props.placeholder || '输入消息… (Enter 发送, Shift+Enter 换行；/ 命令与技能、@ 文件与Agent、# 历史会话；可直接粘贴图片/文件)');
});

/** 粘贴适配（PromptEditor.onPasteFiles 契约：返回 true = 已消费抑制默认
 *  插入；纯文本粘贴不拦截——PM schema 归一，富文本自动降级为纯文本） */
function onPaste(e: ClipboardEvent): boolean {
  const files = Array.from(e.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((f): f is File => f !== null);
  if (files.length === 0) return false;
  void uploadAndAttach(files);
  return true;
}

/** 显示期滚动/resize：浮层跟随触发器重定位（单帧合并；触发器离场即关层） */
let menuFloatRaf = 0;
function onMenuViewportChange() {
  if (menuFloatRaf !== 0) return;
  menuFloatRaf = requestAnimationFrame(() => {
    menuFloatRaf = 0;
    if (mention.value) placeMention();
    if (!menuFloat.value) return;
    const tr = activeMenuTrigger()?.getBoundingClientRect();
    if (!tr || (tr.width === 0 && tr.height === 0)) { closeMenus(); return; }
    placeMenuFloat();
  });
}

/** 草稿位模型覆盖失效回落（cr-1689）：默认会话设置的模型、或留存草稿的模型，
 *  其连接已删 / 模型已下架 → 清掉草稿身份的覆盖，回落 Agent 原配置模型——
 *  否则每个新会话都带着一个发送必败的覆盖。拿不准（池未装载 / 连接未探测）
 *  不动；只在草稿位上做（已物化会话的覆盖是用户对该会话的显式设置）。 */
function dropUnreachableDraftModel(): void {
  if (!onDraft.value || !selModel.value || !poolsLoaded.value) return;
  if (poolModelReachable(llmPools.value, selModel.value)) return;
  const board = singlesBoard;
  const id = props.single?.id;
  if (!board || !id) return;
  void board.updateSession(id, { model: null }).then(() => {
    toastWarn('模型覆盖已不可用（连接已删除或模型已下架），本会话回落为默认模型');
  }).catch(() => undefined);
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
  window.addEventListener('scroll', onMenuViewportChange, true);
  window.addEventListener('resize', onMenuViewportChange);
  // 预载池数据 + 探测无缓存连接：未配置警示态挂载即可见且自动结算
  // （删除连接后无需打开菜单即翻警示；失败静默——不可选不显示）
  void loadPools().then(() => {
    ensureDiscovered();
    dropUnreachableDraftModel();
  });
});
onUnmounted(() => {
  document.removeEventListener('click', onDocClick);
  window.removeEventListener('scroll', onMenuViewportChange, true);
  window.removeEventListener('resize', onMenuViewportChange);
  if (menuFloatRaf !== 0) cancelAnimationFrame(menuFloatRaf);
});

/**
 * 发送前置（cr-1093 消息边界生效）：草稿物化拿真实会话键 → 表单脏值一次
 *  patch 落盘。返回 false = 物化失败（消息不出门，草稿保留）。续聊位同样
 *  await——设置不得抢在消息之后生效（1v1 model 的 deliver 合并读盘同理）。
 */
async function prepareSend(): Promise<boolean> {
  let conversationId = toolModeConvKey.value;
  let draftKey: string | undefined;
  // 判据同 cr-1060：只在草稿位上派发（全局草稿态不牵连其他会话的发送）
  if (props.single?.id === PENDING_SINGLE_ID && singlesBoard?.isPending()) {
    let session: { id: string } | null = null;
    try { session = await singlesBoard.dispatchDraft(); } catch { return false; }
    conversationId = session?.id ?? conversationId;
    draftKey = PENDING_SINGLE_ID; // 本次发送 = 草稿物化：认领草稿暂存（cr-1692）
  }
  await flushConvSettings(conversationId, draftKey);
  return true;
}

// ---- 发送消息（DSH 忙态语义）----
// 运行中 Enter 发送 → 排队（lane next-turn，本轮结束后独立投递）；
// 发送不再隐式打断在途 run——停止是停止按钮的唯一职责。
async function send() {
  const text = promptFace.takeText().trim(); // 直读编辑器现势（cr-850：组合定稿未 emit 时 v-model 滞后，读旧值会丢字/遗留）
  if (!text && attachedFiles.value.length === 0) return;
  // 发送前置（cr-894 草稿落盘 + cr-1093 会话键一次落盘）：失败 = 消息不出门
  //（草稿保留）——比「发出去了但会话没建」更可恢复。草稿判据 = 正站在草稿位
  // 上（cr-1060：isPending 是全局单例草稿态，用户切去别的会话后它仍为真，
  // 只看「single 形态 + 有草稿」会把发送误派发成新会话）。
  if (!(await prepareSend())) return;

  if (props.onSend) {
    props.onSend(text, attachedFiles.value);
  } else {
    // 思考强度 ''=关闭思考；非空 = 开启并覆写档位
    const effort = reasoningEffort.value;
    store.sendMessage(text, undefined, {
      deepThink: effort !== '',
      ...(effort ? { reasoningEffort: effort } : {}),
      files: attachedFiles.value,
    });
  }

  promptFace.clear();
  attachedFiles.value = [];
  // 忙态 Enter = 排队（消息住 QueueDock 不上屏，视口不该无内容跳底）
  if (!busySend.value) emit('sent');
}

/** 立即发送（忙态 Cmd/Ctrl+Enter）：steer 注入活跃 run 下一步（DSH next-step）；
 *  空闲时等价普通发送。无按钮——点击位在 QueueDock 行级"立即发送"（DSH 同款）。 */
async function sendNow() {
  const text = promptFace.takeText().trim(); // 与 send 同款（cr-850）
  if (!text && attachedFiles.value.length === 0) return;
  // 发送前置（与 send 同款：草稿落盘 + 会话键一次落盘）
  if (!(await prepareSend())) return;

  if (props.onSend) {
    props.onSend(text, attachedFiles.value);
  } else {
    const effort = reasoningEffort.value;
    store.sendMessage(text, undefined, {
      deepThink: effort !== '',
      ...(effort ? { reasoningEffort: effort } : {}),
      files: attachedFiles.value,
      mode: 'steer',
    });
  }

  promptFace.clear();
  attachedFiles.value = [];
  emit('sent'); // steer 立即注入 → 本地气泡上屏
}

/** 主按钮动作：忙态 = 纯停止（DSH input.stop——无复合处理） */
function onPrimary() {
  if (busySend.value) {
    store.interruptGeneration();
    return;
  }
  send();
}

function onKeydown(e: KeyboardEvent) {
  // ── 快捷输入弹层键盘协议（DSH 同款）：↑↓ 移动、Enter/Tab 确认、Esc 关闭。
  //    IME 组合输入期（选字/翻页）不拦截——确认候选的 Enter 不是"选中条目"。
  if (mention.value && !e.isComposing) {
    const items = flatMentionItems.value;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const idx = items.findIndex((i) => i.key === mentionActiveKey.value);
      const next = e.key === 'ArrowDown'
        ? (idx + 1) % items.length
        : idx <= 0 ? items.length - 1 : idx - 1;
      mentionActiveKey.value = items[next]!.key;
      return;
    }
    // Shift+Enter 不拦截（换行意图——修饰键存在时不是"确认条目"）
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      const item = items.find((i) => i.key === mentionActiveKey.value) ?? items[0];
      if (item) {
        e.preventDefault();
        // Enter = 主操作（目录进入/条目插入）；Tab = 引用（目录也走插入）
        applyMentionItem(item, e.key === 'Tab' ? 'insert' : 'primary');
        return;
      }
      // 无可选项：按普通文本处理（发送原文）——关闭弹层继续常规 Enter 流程
      closeMention();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMention();
      return;
    }
  }
  // IME 组合期的 Enter = 确认候选/原样提交（如输入无候选的 'ceu_tsex' 后回车）——
  // 不是发送意图：不拦截，让 IME 消费（拦截会让 v-model 错过组合文本，发送丢失输入）
  if (e.isComposing) return;
  if (e.key !== 'Enter' || e.shiftKey) return;
  // 窄屏（cr-84）：软键盘 Enter = 换行，发送只走发送按钮——物理键盘手势
  // （Shift/Ctrl 修饰）在触屏上不存在，拦截换行反成发送误触。宽屏行为不变。
  if (uiStore.narrow) return;
  e.preventDefault();
  // Cmd/Ctrl+Enter（DSH busy 手势对）：忙态 = 另一种行为——有草稿 = 插话
  // 发送草稿；空草稿 + 有排队 = 整队列 FIFO 插话。空闲 = 等同普通发送。
  if ((e.ctrlKey || e.metaKey) && busySend.value) {
    if (promptFace.takeText().trim() || attachedFiles.value.length > 0) { // 判空同取现势（cr-850：组合中 v-model 滞后被误判空）
      sendNow();
      return;
    }
    if ((props.queuedCount ?? 0) > 0 && props.onSteerAllQueued) props.onSteerAllQueued();
    return;
  }
  // 普通 Enter：忙态排队（lane next-turn），空闲普通发送
  send();
}

// ---- 快捷输入（/ 命令与技能、@ 引用文件/Agent/会话） ----

// ── 编辑面（PromptEditor——tiptap 单层渲染，2026-09-21 转正）──────
// 旧 textarea+overlay 双层面已退役（同度量镜像的两条排版管线存在引擎级
// 错位，只能逼近无法归零；归档见 Note/AgentChat/backups/2026-09-21-
// chatinput-overlay-retired/）。编辑器本体与 token 药丸渲染同 DOM——
// 错位在结构上不可能；文本模型 = 纯文本段落，getText 口径与旧 v-model
// 逐字节一致（send/草稿/mention 数据面零变化）。
const promptFaceRef = ref<InstanceType<typeof PromptEditor> | null>(null);

/** 编辑面统一门面：mention 检测/替换/光标操作经此，与组件实例解耦 */
const promptFace = {
  isReady: computed(() => promptFaceRef.value !== null),
  caret: () => promptFaceRef.value?.caret() ?? 0,
  /** 现势文本（flush 在途组合变异后直读 doc——cr-850：IME 组合期 v-model 滞后，发送取真值） */
  takeText: (): string => promptFaceRef.value?.takeText() ?? inputText.value,
  /** 发送出口同步清 doc（cr-867：v-model 清空赋值在组合滞后下空转，watch 不触发 doc 不清） */
  clear: () => { promptFaceRef.value?.clear(); inputText.value = ''; },
  focus: () => promptFaceRef.value?.focus(),
  setCaret: (pos: number) => promptFaceRef.value?.setCaret(pos),
  replaceRange: (start: number, end: number, insert: string) =>
    promptFaceRef.value?.replaceRange(start, end, insert),
};
/** 当前活跃触发态（null = 弹层关闭）；随输入/光标移动重算 */
const mention = ref<MentionTrigger | null>(null);
/** 键盘 active 条目（跨分组扁平序；hover 同步到这里） */
const mentionActiveKey = ref<string | null>(null);

function closeMention(): void {
  mention.value = null;
  mentionActiveKey.value = null;
}

/** @ 提及弹层 fixed 坐标（cr-1539 Teleport）：以输入卡为锚——左缘对齐、顶缘上方
 *  8px；卡片上方放不下时翻到下方。宽度随卡（fresh 居中卡亦然），上限视口。 */
const mentionPos = ref<{ left: number; anchorY: number; width: number; down: boolean; z: number } | null>(null);

function placeMention(): void {
  const card = cardEl.value;
  if (!card || !mention.value) { mentionPos.value = null; return; }
  const cr = card.getBoundingClientRect();
  const est = 320; // 弹层估高（max-height 随下方可用空间收缩）
  const below = window.innerHeight - cr.bottom;
  const down = cr.top - 8 < est && below >= est;
  mentionPos.value = {
    left: Math.max(8, cr.left),
    width: Math.min(cr.width, window.innerWidth - 16),
    // anchorY = 锚边：向上 = 卡顶；向下 = 卡底
    anchorY: down ? cr.bottom : cr.top,
    down,
    z: hostZIndex(card),
  };
}

const mentionStyle = computed(() => {
  const p = mentionPos.value;
  if (!p) return { visibility: 'hidden' as const };
  // 向上：底缘钉在输入卡顶上方（bottom 锚，向上生长）；向下：top 锚。
  // 两向显式写 top/bottom——防与 kit/旧配方的 top 同设过约束。
  const room = p.down ? window.innerHeight - p.anchorY - 8 : p.anchorY - 8;
  const common = {
    position: 'fixed' as const,
    left: p.left + 'px',
    width: p.width + 'px',
    zIndex: String(p.z),
    maxHeight: 'min(' + Math.max(160, room) + 'px, 50vh)',
  };
  return p.down
    ? { ...common, top: (p.anchorY + 8) + 'px', bottom: 'auto' }
    : { ...common, top: 'auto', bottom: (window.innerHeight - p.anchorY + 8) + 'px' };
});

watch(mention, async (m) => {
  if (!m) { mentionPos.value = null; return; }
  await nextTick();
  placeMention();
}, { flush: 'post' });

/** 输入/点击/方向键后重算触发态（v-model 已同步 inputText；caret 从元素读）。
 *  IME 组合输入期（选字）跳过重算——中间态拼音不参与触发判定。 */
function updateMention(e?: Event): void {
  // IME 组合输入期（选字）跳过重算——PromptEditor 组合期不派发 activity
  if ((e as KeyboardEvent | undefined)?.isComposing) return;
  if (!promptFace.isReady.value || props.disabled) {
    closeMention();
    return;
  }
  mention.value = detectMention(inputText.value, promptFace.caret());
  if (mention.value) ensureMentionData(mention.value.kind);
}

/** 弹层数据懒加载：/ → 技能目录（per-Agent 缓存）；@ → 本机目录；# → 会话清单。
 *  # 的过期重拉（stale-while-open）：快照只在 singles/updated（元数据事件）
 *  时刷新，消息活动不触发——弹层每次触发时轻校准一次，保证新会话/新近
 *  活动即时可引用（另一端创建、事件帧丢失等场景兜底）。 */
const singlesRefreshAt = ref(0);
function ensureMentionData(kind: 'slash' | 'at' | 'hash'): void {
  if (kind === 'slash') {
    ensureSkills();
    return;
  }
  if (kind === 'hash') {
    const now = Date.now();
    if (!singlesLoaded.value || now - singlesRefreshAt.value > 30_000) {
      singlesRefreshAt.value = now;
      void singlesBoard?.refresh();
    }
    return;
  }
  ensureFileBrowse();
}

// ── 技能目录（skills/list RPC；键 = 技能视角 Agent × 会话键——换目标或
//    换会话重拉；singles 会话挂载工作区时带出约定目录技能组） ──
const skillsCache = ref<{ cacheKey: string; data: SkillsResult | null } | null>(null);
const skillsLoading = ref(false);
/** 技能视角 Agent：single = 会话登记 Agent；1v1 = 激活 Agent；空 = 默认预设 */
const skillAgentKey = computed(() =>
  props.single ? (props.single.agentId || roster.defaultPresetId.value) : (roster.activeAgentId.value || roster.defaultPresetId.value));
/** 技能视角会话键：singles sid（工作区技能组解析锚点；1v1/群无） */
const skillConversationKey = computed(() => props.single?.id ?? '');
const skillsCacheKey = computed(() => `${skillAgentKey.value}|${skillConversationKey.value}`);

function ensureSkills(): void {
  if (skillsCache.value?.cacheKey === skillsCacheKey.value) return;
  const key = skillsCacheKey.value;
  skillsLoading.value = true;
  void fetchSkills(skillAgentKey.value, skillConversationKey.value || undefined, rpc ?? offlineRpc).then((data) => {
    skillsCache.value = { cacheKey: key, data };
    skillsLoading.value = false;
  });
}

const currentSkills = computed<SkillsResult | null>(() =>
  skillsCache.value?.cacheKey === skillsCacheKey.value ? skillsCache.value.data : null);

// ── 本机目录（workspace/browse-dirs RPC；files:true 附带文件清单）──
const fileBrowse = ref<BrowseDirsResult | null>(null);
const fileLoading = ref(false);
const browseRootsList = ref<Array<{ name: string; path: string }>>([]);
const HOME_PREFIX = '家目录';

/** 浏览目录：path 空 = 快捷根清单（首开自动进入家目录——用户最常用的起点） */
async function navigateFiles(path: string): Promise<void> {
  fileLoading.value = true;
  try {
    let res = await browseDirs(path, { files: true }, rpc ?? offlineRpc);
    if (res.roots) {
      browseRootsList.value = res.roots;
      const home = res.roots.find((r) => r.name.startsWith(HOME_PREFIX));
      if (home && path === '') res = await browseDirs(home.path, { files: true }, rpc ?? offlineRpc);
    }
    fileBrowse.value = res;
  } catch {
    fileBrowse.value = { path, dirs: [], files: [], error: '目录读取失败' };
  } finally {
    fileLoading.value = false;
  }
}

function ensureFileBrowse(): void {
  if (fileBrowse.value) return;
  void navigateFiles('');
}

// ── 分组构造（过滤词 = 触发符到光标的原文；大小写不敏感包含匹配） ──

/** 群聊上下文（自定义 onSend）：会话域本地命令不适用（interrupt/archive
 *  均按 pair/single 会话键路由），只保留 /goal 脚手架与 /timer 入口 */
const isGroupCtx = computed(() => !!props.onSend);
/** composer-hint 席位 owner 上下文（conversation:composer-hint SlotOutlet data）：
 *  贡献按形态自取自gate；single 携注册表身份（origin——会话身份派生源） */
const hintData = computed<ComposerHintOwnerData>(() => ({
  form: isGroupCtx.value ? 'group' : props.single ? 'single' : 'direct',
  conversationId: props.single?.id ?? null,
  single: props.single ?? null,
}));

const slashGroups = computed<MentionGroup[]>(() => {
  if (mention.value?.kind !== 'slash') return [];
  const q = mention.value.query;
  const groups: MentionGroup[] = [];
  const allCommands: MentionItem[] = [
    { key: 'cmd:stop', icon: 'stop', label: '/stop', hint: '停止当前生成', command: 'stop', danger: true },
    { key: 'cmd:archive', icon: 'file-archive', label: '/archive', hint: '整理记忆并归档当前会话', command: 'archive' },
    { key: 'cmd:goal', icon: 'target', label: '/goal', hint: '建立长期目标（经 Agent goal 工具流转）', insert: '请建立并跟踪一个长期目标：' },
    { key: 'cmd:timer', icon: 'clock', label: '/timer', hint: '打开定时任务设置', command: 'timer' },
  ];
  const commands = allCommands.filter((c) => !isGroupCtx.value || (c.command !== 'stop' && c.command !== 'archive'));
  const matchedCmds = commands.filter((c) => mentionMatches(c.label.slice(1), q));
  if (matchedCmds.length > 0) groups.push({ key: 'commands', label: '命令', items: matchedCmds });
  const skills = currentSkills.value;
  if (skills) {
    const items: MentionItem[] = [
      // 会话工作区技能（挂载工作区的约定目录——.claude/skills 等；随会话
      // 挂载的项目资产，不受 Agent 技能门控约束）置顶：当前会话最相关
      ...skills.workspace.map((s) => ({
        key: `skill:w:${s.dir ?? ''}:${s.name}`, icon: 'folder-open', label: `/${s.name}`, hint: s.description,
        detail: s.dir, insert: `/${s.name} `,
      })),
      ...skills.global.map((s) => ({
        key: `skill:g:${s.name}`, icon: 'book-open', label: `/${s.name}`, hint: s.description, insert: `/${s.name} `,
      })),
      ...skills.own.map((s) => ({
        key: `skill:o:${s.name}`, icon: 'sparkles', label: `/${s.name}`, hint: s.description, detail: '专属', insert: `/${s.name} `,
      })),
    ].filter((i) => mentionMatches(i.label.slice(1), q));
    if (items.length > 0) groups.push({ key: 'skills', label: '技能（选中插入 /技能名，Agent 经 load_skill 加载）', items });
  } else if (skillsLoading.value && q === '') {
    groups.push({ key: 'skills-loading', label: '技能', items: [{ key: 'skill:loading', icon: 'book-open', label: '技能目录加载中…' }] });
  }
  return groups;
});

const atGroups = computed<MentionGroup[]>(() => {
  if (mention.value?.kind !== 'at') return [];
  const q = mention.value.query;
  const groups: MentionGroup[] = [];
  const fb = fileBrowse.value;
  if (fb && !fb.error) {
    // 目录行双出口：主操作 = 进入（nav），次操作 = 引用（insert，经
    // formatFileMention 目录形态——尾斜杠；Agent 侧 read 目录即列表）
    const dirItems: MentionItem[] = fb.dirs
      .map((d): MentionItem | null => {
        const token = formatFileMention({ path: d.path, kind: 'directory' });
        if (token === null) return null;
        return { key: `dir:${d.path}`, icon: 'folder', label: d.name, nav: d.path, insert: `${token} ` };
      })
      .filter((i): i is MentionItem => i !== null)
      .filter((i) => mentionMatches(i.label, q));
    const fileItems: MentionItem[] = (fb.files ?? [])
      .map((f): MentionItem | null => {
        // [引用约定] 同语法插入：含空格路径走 @"…" 引号形态（裸形态会在
        // 空格断裂）；无法安全表示（控制字符/内嵌引号）不提供插入项
        const token = formatFileMention({ path: f.path, kind: 'file' });
        if (token === null) return null;
        return { key: `file:${f.path}`, icon: 'file', label: f.name, insert: `${token} ` };
      })
      .filter((i): i is MentionItem => i !== null)
      .filter((i) => mentionMatches(i.label, q));
    const items = [...dirItems, ...fileItems];
    if (items.length > 0) groups.push({ key: 'files', label: '文件与目录（目录 = 进入或引用；文件 = 插入路径引用）', items });
  }
  const agents: MentionItem[] = roster.agents.value
    .filter((a) => !a.virtual && mentionMatches(a.name || a.id, q))
    .map((a) => ({
      key: `agent:${a.id}`, icon: 'bot', label: a.name || a.id,
      hint: a.id === roster.activeAgentId.value ? '当前会话 Agent' : undefined,
      detail: a.id, insert: `@${a.name || a.id} `,
    }));
  if (agents.length > 0) groups.push({ key: 'agents', label: 'Agent（选中插入 @名称，Agent 侧经 list_agents 解析）', items: agents.slice(0, 8) });
  return groups;
});

/** # 模式分组：历史会话（引用内联 sid——纯标题是死引用；read_history / grep_history
 *  已随 cr-2031 退役，Agent 侧按 agents/<agentId>/sessions/<sid>/messages.jsonl 直读账本）。
 *  候选构造经 buildSessionMentionCandidates（过滤+排序+截断纯函数）：
 *  按最近活动降序在截断前——singles 快照只在元数据事件时重拉，消息
 *  活动不触发，按快照序截断会把新聊会话挡在弹层外（"要刷新页面才
 *  能 # 引用新会话"根因）。 */
const hashGroups = computed<MentionGroup[]>(() => {
  if (mention.value?.kind !== 'hash') return [];
  const sessions: MentionItem[] = buildSessionMentionCandidates(activeSingles.value, {
    query: mention.value.query,
    excludeId: props.single?.id,
    titleOf: (s) => singlesBoard?.titleOf(s, (id) => roster.getAgentName(id)) ?? s.title ?? s.id,
  }).map(({ source, title }) => ({
    key: `session:${source.id}`, icon: 'message-circle', label: title,
    hint: source.agentId ? roster.getAgentName(source.agentId) : '默认预设',
    insert: `#` + title + '(' + source.id + ') ',
  }));
  return sessions.length > 0 ? [{ key: 'sessions', label: '会话（选中插入 #标题(会话 id)——账本在 agents/<id>/sessions/<会话 id>/）', items: sessions }] : [];
});

const mentionGroups = computed<MentionGroup[]>(() => {
  if (!mention.value) return [];
  if (mention.value.kind === 'slash') return slashGroups.value;
  if (mention.value.kind === 'hash') return hashGroups.value;
  return atGroups.value;
});

const flatMentionItems = computed<MentionItem[]>(() =>
  mentionGroups.value.flatMap((g) => g.items));

/** 列表变化后校准 active（过滤/导航后原条目可能消失） */
watch(flatMentionItems, (items) => {
  if (!items.some((i) => i.key === mentionActiveKey.value)) {
    mentionActiveKey.value = items[0]?.key ?? null;
  }
}, { immediate: true });

/**
 * 选中条目：via='primary'（行点击/Enter）——目录 = 导航（弹层保持）、
 * 其余 = 执行本地动作或替换 token 插入；via='insert'（目录行"引用"按钮/
 * Tab）——目录也走插入（@路径/ 引用，read 目录即列表）。
 */
function applyMentionItem(item: MentionItem, via: 'primary' | 'insert' = 'primary'): void {
  const trig = mention.value;
  if (item.nav !== undefined && via === 'primary') {
    void navigateFiles(item.nav);
    return; // 弹层保持（浏览中）
  }
  closeMention();
  if (item.command) {
    // 命令不论文本面：先摘除 /token 再执行
    if (trig && promptFace.isReady.value) {
      inputText.value = replaceMentionToken(inputText.value, trig.start, promptFace.caret(), '');
    }
    runMentionCommand(item.command);
    return;
  }
  if (item.insert !== undefined && trig) {
    const insert = item.insert;
    if (promptFace.isReady.value) {
      inputText.value = replaceMentionToken(inputText.value, trig.start, promptFace.caret(), insert);
      void nextTick(() => {
        promptFace.focus();
        promptFace.setCaret(trig.start + insert.length);
        // Tab（via=insert）不重检测：所有 insert 均带尾随空格，重检测结果
        // 本就是 null；但 tiptap 面程序性写回的 dispatch 回声时序不定，
        // 显式关层（Enter 已在 applyMentionItem 头部 closeMention 覆盖）。
        if (via === 'primary') updateMention();
      });
    }
  }
}

function runMentionCommand(cmd: NonNullable<MentionItem['command']>): void {
  if (cmd === 'stop') {
    if (busySend.value) store.interruptGeneration();
    return;
  }
  if (cmd === 'archive') {
    store.archiveSession();
    return;
  }
  if (cmd === 'timer') {
    uiStore.openTimers(); // 直达 aux timers 选区（settings sys.timer 节已撤——单一入口）
  }
}

// 清空草稿（切会话/发送后）即关弹层
watch(inputText, (v) => {
  if (v === '') closeMention();
});



// ---- 附件上传（文件选择器与剪贴板粘贴共用） ----

/**
 * 上传并挂附件（文件选择器 / 剪贴板粘贴共用）。上传目标在进入循环前
 * 固定（循环 await 期间用户切目标不漂移）：single = 会话承载 Agent；
 * 1v1/群 = 激活 Agent。无扩展名的剪贴板文件按 MIME 补名
 * （ensurePasteName——图片识别/物化依赖扩展名）。无激活 Agent 时
 * agentId 置空，后端经 conversationId（single sid）推导承载 Agent。
 * 【内容寻址去重】上传前算 sha1-12（与服务端同算法）：当前 compose 已
 * 挂同内容 → 跳过（不重复 chip）；本会话曾上传过（chatPresence.
 * uploadPaths 登记）→ 复用路径零上传零落盘。
 */
async function uploadAndAttach(rawFiles: File[]): Promise<void> {
  if (rawFiles.length === 0) return;
  uploading.value = true;
  // 上传桶键（进循环前固定）：single = 会话承载 Agent ?? 后端按 sid 推导；
  // 其余形态 = 激活 Agent（缺席交后端 shared/推导兜底）
  const curAgent = props.single
    ? (props.single.agentId || undefined)
    : (roster.activeAgentId.value || undefined);
  const curConv = props.single?.id;
  for (const raw0 of rawFiles) {
    try {
      // 大图先压缩（cr-280）：拍照原图兆级在远程链路（base64 单帧过 relay）
      // 大概率超时/超限；本地网络下无损——小图/非图片原样返回
      const raw = await maybeCompressImage(raw0);
      // 去重（内容哈希——与服务端 saveUpload 同算法，命中登记即复用）
      const hash = await contentHash12(raw);
      if (attachedFiles.value.some((f) => f.hash === hash)) continue; // 已挂同内容
      const knownPath = chatPresence.uploadPaths.get(hash);
      if (knownPath) {
        attachedFiles.value.push({
          hash,
          filename: raw.name || 'file',
          filesize: raw.size,
          text: knownPath,
        });
        continue;
      }
      const formData = new FormData();
      formData.append('file', ensurePasteName(raw));
      const data = await uploadFile(formData, curAgent, curConv);
      attachedFiles.value.push({
        hash: data.hash ?? hash,
        // 显示名优先原始名（粘贴补名/用户文件名），storedName 哈希名只作
        // 兜底——hash 字段 + uploadPaths 登记保证路径合成不受显示名影响
        filename: data.originalName || data.storedName || 'file',
        filesize: data.size ?? 0,
        // 绝对路径主形态（cr-22：read 工具跨锚点可达）；旧后端降级相对 path
        text: data.absPath ?? data.path,
      });
    } catch (err: any) {
      console.error('[ChatInput] Upload failed:', err);
      // 失败可见化（cr-280）：远程链路上传失败此前只有 console——用户看到的是
      // 「附件没挂上」却无从知道原因（超时/超限/断链排查方向完全不同）
      toastError(`附件上传失败：${raw0.name || '未命名文件'}（${err?.message ?? err}）`, { duration: 6000 });
    }
  }
  uploading.value = false;
}

function triggerFileUpload() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => {
    const files = input.files;
    if (!files || files.length === 0) return;
    void uploadAndAttach(Array.from(files));
  };
  input.click();
}

function removeFile(index: number) {
  attachedFiles.value.splice(index, 1);
}

// ---- 预览栏图片缩略图（与 UserMessage 气泡同源：/api/file 直链，
//      加载失败回退文件名 chip）----
const thumbFailed = ref(new Set<number>());

function onThumbError(i: number) {
  thumbFailed.value.add(i);
  thumbFailed.value = new Set(thumbFailed.value);
}
</script>

<template>
  <!-- 新会话开场选择行（fresh，多根 fragment 第一根）：移出输入卡——
       独立成行、靠左对齐（输入卡保持自身布局不受影响）。两项均为开场
       身份设定（开始会话即固化：工作区不可再改、预设显示在会话头） -->
  <div v-if="fresh && single" ref="freshRowEl" class="fresh-setup-row">
    <!-- 工作区选择（开场身份之一：开始会话即固化，不可再改）。菜单直开
         工作区二级列表（复用 agentMenuOpen/agentPanel 状态——fresh 模式
         下常规身份组隐藏，单开不冲突；选择即 PATCH 生效） -->
    <div class="ui-dd">
        <button
          type="button"
          class="select-btn"
          :class="{ open: agentMenuOpen && agentPanel === 'ws', warn: freshWsGate }"
          @click.stop="openFreshMenu('ws')"
          title="工作区（开始会话后固化，不可再改——先选择才能开始输入）"
        >
          <Icon name="folder" :size="15" />
          <span class="select-text">{{ wsLabel }}</span>
          <Icon name="chevron-down" :size="14" class="chevron" :class="{ open: agentMenuOpen && agentPanel === 'ws' }" />
        </button>
        <Teleport to="body">
        <Transition name="menu-fade">
          <div v-if="agentMenuOpen && agentPanel === 'ws'" class="ui-dd-menu composer-menu" :style="menuFloatStyle" @click.stop>
            <button type="button" class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': !selWorkspace }" @click="selectWorkspace('')" title="会话不挂任何工作区">
              <span class="ui-dd-opt-icon"><Icon name="folder-open" :size="16" /></span>
              <span class="ui-dd-opt-body">
                <span class="ui-dd-opt-name">未分组</span>
                <span class="ui-dd-opt-desc">会话不挂任何工作区</span>
              </span>
              <Icon v-if="!selWorkspace" name="check" :size="15" class="ui-dd-opt-check" />
            </button>
            <button
              v-for="w in wsList" :key="w.id" type="button"
              class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': selWorkspace === w.id }"
              :title="w.path" @click="selectWorkspace(w.id)"
            >
              <span class="ui-dd-opt-icon"><Icon name="folder" :size="16" /></span>
              <span class="ui-dd-opt-body">
                <span class="ui-dd-opt-name">{{ w.name }}</span>
                <span class="ui-dd-opt-desc">{{ w.path }}</span>
              </span>
              <Icon v-if="selWorkspace === w.id" name="check" :size="15" class="ui-dd-opt-check" />
            </button>
          </div>
        </Transition>
        </Teleport>
      </div>
      <!-- 预设模式选择（开场身份之二：首条消息后锁定，身份显示在会话头） -->
      <div class="ui-dd">
        <button
          type="button"
          class="select-btn"
          :class="{ open: agentMenuOpen && agentPanel === 'agent' }"
          @click.stop="openFreshMenu('agent')"
          :title="selAgent ? '预设/Agent：' + agentName : (roster.defaultPreset.value?.description || '默认预设（无人物设定，仅基础工具）')"
        >
          <Avatar v-if="selAgent" :src="roster.getAgentAvatar(selAgent)" :name="agentName" :size="18" fallback-icon="bot" plain-fallback />
          <Avatar v-else-if="defaultPresetAvatar" :src="defaultPresetAvatar" :name="agentName" :size="18" />
          <Icon v-else name="sparkles" :size="15" />
          <span class="select-text">{{ agentName }}</span>
          <Icon name="chevron-down" :size="14" class="chevron" :class="{ open: agentMenuOpen && agentPanel === 'agent' }" />
        </button>
        <Teleport to="body">
        <Transition name="menu-fade">
          <div v-if="agentMenuOpen && agentPanel === 'agent'" class="ui-dd-menu composer-menu" :style="menuFloatStyle" @click.stop>
            <button
              type="button" class="ui-dd-opt ui-dd-opt--2line"
              :class="{ 'is-selected': !selAgent, 'is-disabled': sessionLocked }"
              :disabled="sessionLocked"
              @click="selectAgent('')"
              :title="roster.defaultPreset.value?.description || '无人物设定，仅基础工具预设'"
            >
              <span class="ui-dd-opt-icon"><Avatar v-if="defaultPresetAvatar" :src="defaultPresetAvatar" :name="agentName" :size="18" /><Icon v-else name="sparkles" :size="16" /></span>
              <span class="ui-dd-opt-body">
                <span class="ui-dd-opt-name">{{ roster.defaultPreset.value?.label || '标准' }}（预设）</span>
                <span class="ui-dd-opt-desc">{{ roster.defaultPreset.value?.description || '无人物设定，仅基础工具' }}</span>
              </span>
              <Icon v-if="!selAgent" name="check" :size="15" class="ui-dd-opt-check" />
            </button>
            <button
              v-for="p in otherPresets" :key="p.id" type="button"
              class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': selAgent === p.id, 'is-disabled': sessionLocked }"
              :disabled="sessionLocked"
              :title="p.description" @click="selectAgent(p.id)"
            >
              <span class="ui-dd-opt-icon"><Avatar v-if="roster.getAgentAvatar(p.id)" :src="roster.getAgentAvatar(p.id)" :name="p.label || p.name" :size="18" /><Icon v-else name="sparkles" :size="16" /></span>
              <span class="ui-dd-opt-body">
                <span class="ui-dd-opt-name">{{ p.label || p.name }}（预设）</span>
                <span class="ui-dd-opt-desc">{{ p.description }}</span>
              </span>
              <Icon v-if="selAgent === p.id" name="check" :size="15" class="ui-dd-opt-check" />
            </button>
            <div v-if="selectableAgents.length > 0" class="ui-dd-div"></div>
            <button
              v-for="a in selectableAgents" :key="a.id" type="button"
              class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': selAgent === a.id, 'is-disabled': sessionLocked }"
              :disabled="sessionLocked"
              @click="selectAgent(a.id)"
            >
              <span class="ui-dd-opt-icon"><Avatar :src="roster.getAgentAvatar(a.id)" :name="a.name || a.id" :size="18" fallback-icon="bot" plain-fallback /></span>
              <span class="ui-dd-opt-body">
                <span class="ui-dd-opt-name">{{ a.name || a.id }}</span>
                <span class="ui-dd-opt-desc">{{ a.description }}</span>
              </span>
              <Icon v-if="selAgent === a.id" name="check" :size="15" class="ui-dd-opt-check" />
            </button>
          </div>
        </Transition>
        </Teleport>
      </div>
    </div>

  <!-- 输入卡（fresh 缺席期本根仍渲染——常规会话的唯一根；fresh 态
       加 fresh-card：限宽 + 水平居中——居中画面下拉满全宽观感失衡） -->
  <div ref="cardEl" class="chat-input" :class="{ 'fresh-card': fresh && single }">
    <!-- 附件预览（图片附件只显缩略图——文件名退 hover 提示；加载失败回退文件名 chip） -->
    <div v-if="attachedFiles.length > 0" class="file-preview-bar">
      <template v-for="(file, i) in attachedFiles" :key="`${i}-${file.hash}`">
        <div
          v-if="isImageRef(file.text, file.filename) && !thumbFailed.has(i) && file.text"
          class="file-chip--image"
          :title="file.filename"
        >
          <img class="file-chip-thumb" :src="filePreviewUrl(file.text)" :alt="file.filename" @error="onThumbError(i)" />
          <button class="file-chip-remove" @click="removeFile(i)" title="移除"><Icon name="x" :size="10" /></button>
        </div>
        <Chip v-else removable @remove="removeFile(i)">{{ file.filename }}</Chip>
      </template>
    </div>

    <!-- ask_questions 决策卡片已上移至 ConversationView composer 列（ComposerDock/
         QueueDock 同族的输入框上方 dock 卡，不再内联在输入卡内） -->

    <!-- 退役预设迁移提示（research §十）：存量 __programmatic__ 会话禁止
         续聊（预设已退役，续聊将 404）——历史只读保留 -->
    <div v-if="presetRetired" class="retire-banner" role="note">
      <Icon name="alert-circle" :size="14" />
      <span>程序化模式预设已退役，本会话无法续聊（历史保留只读）。请开新会话，并在输入框下方工具栏选择「程序化」工具使用模式。</span>
    </div>

    <!-- 快捷输入弹层（/ 命令与技能、@ 引用；触发检测见 utils/mention.ts）。
         cr-1539：Teleport body + fixed 视口锚定（原 absolute 坐在 composer 栈
         内向上弹，被消息区 z-50 元素压住且受裁剪链约束） -->
    <Teleport to="body">
    <InputMention
      v-if="mention"
      :style="mentionStyle"
      :groups="mentionGroups"
      :active-key="mentionActiveKey"
      :cwd="mention.kind === 'at' ? (fileBrowse?.path || '') : undefined"
      :parent="mention.kind === 'at' ? fileBrowse?.parent : undefined"
      :roots="mention.kind === 'at' ? browseRootsList : undefined"
      :loading="mention.kind === 'at' && fileLoading"
      :error="mention.kind === 'at' ? fileBrowse?.error : undefined"
      @select="applyMentionItem"
      @hover="(key: string) => (mentionActiveKey = key)"
      @navigate="(path: string) => void navigateFiles(path)"
    />
    </Teleport>

    <!-- 输入区：PromptEditor（tiptap 单层渲染——文字与 token 药丸同 DOM，
         错位在结构上不可能；键盘协议/文件粘贴/mention 活动经 props 委托）。
         fresh 工作区门禁（cr-1058）：锁定期编辑区盖透明点击层——点击直开
         工作区下拉；引导文案单源在 placeholder（此处只做点击路由，不重叠） -->
    <div :class="freshWsGate ? 'ws-gate-zone' : undefined">
      <div
        v-if="freshWsGate"
        class="ws-gate-cover"
        role="button"
        tabindex="0"
        title="选择工作区（未分组或指定工作区均可）"
        @click.stop="openFreshMenu('ws')"
        @keydown.enter.prevent="openFreshMenu('ws')"
        @keydown.space.prevent="openFreshMenu('ws')"
      ></div>
      <PromptEditor
        ref="promptFaceRef"
        v-model="inputText"
        :placeholder="placeholderText"
        :disabled="inputDisabled"
        :on-keydown="onKeydown"
        :on-paste-files="onPaste"
        :on-activity="updateMention"
      />
    </div>

    <!-- 底部工具栏：模型（模型+思考）- 工具模式 - 权限 ⋯ 附件 - 发送
         （身份组退役 2026-09-18：开场身份在 fresh 顶行设定，开始会话后
         预设固化到会话头、工作区不可再改——工具栏不再放身份入口；
         composer 区菜单一律向上弹 .up——kit Dropdown 同缺省，向下会越屏底） -->
    <div class="input-toolbar">
      <div class="toolbar-left">
        <!-- 模型组：模型 + 思考强度（同为推理参数语义域）——一级 = 设置项
             列表（右显当前值），点行下钻二级选项；选择回一级可连续调整 -->
        <div v-if="!isGroupCtx" class="ui-dd">
          <button type="button" class="select-btn" :class="{ open: modelMenuOpen, warn: noModels && !selModel }" @click.stop="toggleModelMenu" :title="modelTitle">
            <Icon :name="noModels && !selModel ? 'alert-circle' : 'cpu'" :size="15" />
            <span class="select-text">{{ selModel || (noModels ? '未配置模型' : '模型') }}</span>
            <Icon name="chevron-down" :size="14" class="chevron" :class="{ open: modelMenuOpen }" />
          </button>
          <Teleport to="body">
          <Transition name="menu-fade">
            <div v-if="modelMenuOpen" class="ui-dd-menu composer-menu" :style="menuFloatStyle" @click.stop>
              <!-- 一级：设置项列表 -->
              <template v-if="modelPanel === 'root'">
                <button
                  type="button" class="ui-dd-opt"
                  :class="{ selected: !!selModel }"
                  @click="modelPanel = 'model'"
                  :title="modelTitle"
                >
                  <span class="ui-dd-opt-icon"><Icon name="cpu" :size="16" /></span>
                  <span class="ui-dd-opt-name">模型</span>
                  <span class="ui-dd-value" :class="{ 'is-warn': noModels }">
                    {{ modelLabel }}
                    <Icon name="chevron-right" :size="14" class="ui-dd-arrow" />
                  </span>
                </button>
                <button
                  type="button" class="ui-dd-opt"
                  :class="{ selected: !!reasoningEffort }"
                  @click="modelPanel = 'effort'"
                  :title="reasoningEffort ? `思考强度：${reasoningEffort}` : '思考：关闭'"
                >
                  <span class="ui-dd-opt-icon"><Icon name="clock" :size="16" /></span>
                  <span class="ui-dd-opt-name">思考强度</span>
                  <span class="ui-dd-value">
                    {{ effortLabel }}
                    <Icon name="chevron-right" :size="14" class="ui-dd-arrow" />
                  </span>
                </button>
              </template>
              <!-- 二级：模型选项 -->
              <template v-else-if="modelPanel === 'model'">
                <button type="button" class="ui-dd-opt ui-dd-back" @click="modelPanel = 'root'" title="返回">
                  <span class="ui-dd-opt-icon"><Icon name="chevron-left" :size="16" /></span>
                  <span class="ui-dd-opt-name">模型</span>
                </button>
                <div class="ui-dd-div"></div>
              <button type="button" class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': !selModel, 'is-warn': noModels }" :title="noModels ? '当前未配置任何模型——选择默认直接发送会失败' : '回落 Agent 原配置'" @click="selectModel('')">
                <span class="ui-dd-opt-icon">
                  <Icon v-if="noModels" name="alert-circle" :size="16" class="dd-warn-icon" />
                  <Icon v-else name="cpu" :size="16" />
                </span>
                <span class="ui-dd-opt-body">
                  <span class="ui-dd-opt-name">
                    默认模型<template v-if="noModels">（未配置）</template>
                  </span>
                  <span class="ui-dd-opt-desc" :class="{ 'is-warn': noModels }">{{ noModels ? '发送将失败——请到设置 → 模型管理配置连接' : '使用 Agent 原配置的模型' }}</span>
                </span>
                <Icon v-if="!selModel" name="check" :size="15" class="ui-dd-opt-check" />
              </button>
              <template v-for="g in modelGroups" :key="g.name">
                <div class="ui-dd-div"></div>
                <div class="ui-dd-group">{{ g.name }}</div>
                <button
                  v-for="m in g.models" :key="g.name + '@' + m.model" type="button"
                  class="ui-dd-opt" :class="{ 'is-selected': selModel === g.name + '@' + m.model }"
                  :title="g.name + '@' + m.model"
                  @click="selectModel(g.name + '@' + m.model)"
                >
                  <span class="ui-dd-opt-icon" :style="g.iconColor ? { color: g.iconColor } : undefined"><Icon :name="g.icon ?? (m.vision ? 'eye' : 'cpu')" :size="16" /></span>
                  <!-- 分段名（cr-1999）：连接段弱化可缩、模型名不缩——窄菜单下省略只吃连接段 -->
                  <span class="ui-dd-opt-body is-split">
                    <span class="ui-dd-opt-prefix">{{ g.name }}@</span>
                    <span class="ui-dd-opt-name is-tail">{{ m.model }}</span>
                  </span>
                  <!-- 元数据徽：默认（池 defaultModel）/ 视觉（能力探测收图）——
                       复用 .ui-dd-value 位（text-3 弱化语言，不抢主信息） -->
                  <span v-if="m.isDefault" class="ui-dd-value">默认</span>
                  <span v-else-if="m.vision" class="ui-dd-value">视觉</span>
                  <Icon v-if="selModel === g.name + '@' + m.model" name="check" :size="15" class="ui-dd-opt-check" />
                </button>
              </template>
                <div v-if="modelGroups.length === 0" class="ui-dd-group">暂无可选模型（连接未配置或未发现清单——设置 → 模型管理「读取模型」）</div>
              </template>
              <!-- 二级：思考强度选项 -->
              <template v-else>
                <button type="button" class="ui-dd-opt ui-dd-back" @click="modelPanel = 'root'" title="返回">
                  <span class="ui-dd-opt-icon"><Icon name="chevron-left" :size="16" /></span>
                  <span class="ui-dd-opt-name">思考强度</span>
                </button>
                <div class="ui-dd-div"></div>
                <button
                  v-for="opt in EFFORT_OPTIONS" :key="opt.value" type="button"
                  class="ui-dd-opt" :class="{ selected: reasoningEffort === opt.value }"
                  @click="selectEffort(opt.value)"
                >
                  <span>{{ opt.label }}</span>
                </button>
              </template>
            </div>
          </Transition>
          </Teleport>
        </div>

        <!--（cr-1082：快捷提权选档按钮随 access 轴退役——会话级预授权
             正路 = 实验性菜单「工具审批」approval 键；工具栏序：模型 →
             工具模式 → 实验性）-->

        <!-- 工具调用模式（独立按钮）：与提权分立——程序化调用模式需要
             用户先单独熟悉。单项菜单直开档位列表（无下钻）：选择只改表单，
             发送时写入会话 conv-settings，菜单保持开可连续调整 -->
        <div v-if="!isGroupCtx" class="ui-dd">
          <button
            type="button"
            class="select-btn"
            :class="{ open: toolModeMenuOpen, prog: toolMode === 'tc-programmatic' }"
            @click.stop="toggleToolModeMenu"
            :title="toolModeTitle"
          >
            <Icon :name="toolModeBtn.icon" :size="15" />
            <span class="select-text">{{ toolModeBtn.label }}</span>
            <Icon name="chevron-down" :size="14" class="chevron" :class="{ open: toolModeMenuOpen }" />
          </button>
          <Teleport to="body">
          <Transition name="menu-fade">
            <div v-if="toolModeMenuOpen" class="ui-dd-menu composer-menu" :style="menuFloatStyle" @click.stop>
              <button
                v-for="opt in TOOL_MODE_OPTIONS" :key="String(opt.value)" type="button"
                class="ui-dd-opt ui-dd-opt--2line" :class="{ 'is-selected': toolMode === opt.value, 'is-disabled': opt.disabled }"
                :title="opt.title"
                :disabled="opt.disabled"
                @click="selectToolMode(opt.value)"
              >
                <span class="ui-dd-opt-icon"><Icon :name="opt.icon" :size="16" /></span>
                <span class="ui-dd-opt-body">
                  <span class="ui-dd-opt-name">{{ opt.label }}</span>
                  <span class="ui-dd-opt-desc" :class="{ 'is-warn': opt.disabled }">{{ opt.detail }}</span>
                </span>
                <Icon v-if="toolMode === opt.value" name="check" :size="15" class="ui-dd-opt-check" />
              </button>
            </div>
          </Transition>
          </Teleport>
        </div>

        <!-- 实验性功能（两级菜单）：一级 = 实验项入口列表（内置「浏览器使用」
             + conv-settings 注册扩展键），二级 =
             该项档位列表（选择只改表单、发送时落盘，菜单保持开可连续调整）。
             disabled 态警示色常显（与提权武装同款语言） -->
        <div v-if="!isGroupCtx" class="ui-dd">
          <button
            type="button"
            class="select-btn"
            :class="{ open: experimentalMenuOpen, 'browser-armed': browserTier === 'observe' || browserTier === 'manipulate' || browserTier === 'inject', 'browser-disabled': browserTier === 'disabled' }"
            @click.stop="toggleExperimentalMenu"
            title="实验性功能（提前预留扩展位——当前：浏览器使用）"
          >
            <Icon name="flask-conical" :size="15" />
            <span class="select-text">实验性{{ browserTier === 'disabled' ? '·浏览器已禁用' : '' }}</span>
            <Icon name="chevron-down" :size="14" class="chevron" :class="{ open: experimentalMenuOpen }" />
          </button>
          <Teleport to="body">
          <Transition name="menu-fade">
            <div v-if="experimentalMenuOpen" class="ui-dd-menu composer-menu" :style="menuFloatStyle" @click.stop>
              <!-- 一级：实验项入口（目录驱动——browserTier 内置 + 注册扩展键） -->
              <template v-if="experimentalPanel === 'root'">
                <button type="button" class="ui-dd-opt ui-dd-opt--2line" @click="experimentalPanel = 'browserTier'">
                  <span class="ui-dd-opt-icon"><Icon name="globe" :size="16" /></span>
                  <span class="ui-dd-opt-body">
                    <span class="ui-dd-opt-name">浏览器使用</span>
                    <span class="ui-dd-opt-desc">{{ browserTier === '' ? ('会话档位：' + agentBrowserTierLabel) : ('已覆盖：' + browserTierBtn.label) }}</span>
                  </span>
                  <Icon name="chevron-right" :size="15" class="ui-dd-opt-check" />
                </button>
                <button
                  v-for="k in experimentalKeys.filter(x => x.key !== 'browserTier')" :key="k.key" type="button"
                  class="ui-dd-opt ui-dd-opt--2line" @click="experimentalPanel = k.key"
                >
                  <span class="ui-dd-opt-icon"><Icon name="puzzle" :size="16" /></span>
                  <span class="ui-dd-opt-body">
                    <span class="ui-dd-opt-name">{{ k.label || k.key }}</span>
                    <span class="ui-dd-opt-desc">{{ extKeyValues[k.key] ? ('已覆盖：' + (k.options?.[extKeyValues[k.key]] || extKeyValues[k.key])) : (k.description || '未覆盖——点击配置') }}</span>
                  </span>
                  <Icon name="chevron-right" :size="15" class="ui-dd-opt-check" />
                </button>
              </template>
              <!-- 二级：browserTier（返回 + 五档；detail 联动 Agent tags） -->
              <template v-else-if="experimentalPanel === 'browserTier'">
                <button type="button" class="ui-dd-opt ui-dd-back" @click="experimentalPanel = 'root'" title="返回">
                  <span class="ui-dd-opt-icon"><Icon name="chevron-left" :size="16" /></span>
                  <span class="ui-dd-opt-name">浏览器使用</span>
                </button>
                <div class="ui-dd-div"></div>
                <button
                  v-for="opt in BROWSER_TIER_OPTIONS" :key="String(opt.value)" type="button"
                  class="ui-dd-opt ui-dd-opt--2line" :class="{ selected: browserTier === opt.value }"
                  :title="opt.title"
                  @click="selectBrowserTier(opt.value)"
                >
                  <span class="ui-dd-opt-icon"><Icon :name="opt.icon" :size="16" /></span>
                  <span class="ui-dd-opt-body">
                    <span class="ui-dd-opt-name">{{ opt.label }}</span>
                    <span class="ui-dd-opt-desc" :class="{ 'is-warn': opt.value === 'disabled' }">{{ opt.value === '' ? agentBrowserTierLabel : opt.detail }}</span>
                  </span>
                  <Icon v-if="browserTier === opt.value" name="check" :size="15" class="ui-dd-opt-check" />
                </button>
              </template>
              <!-- 二级：注册扩展键（通用形态——返回 + 跟随项 + enum 档位） -->
              <template v-else-if="extKeyOf(experimentalPanel)">
                <button type="button" class="ui-dd-opt ui-dd-back" @click="experimentalPanel = 'root'" title="返回">
                  <span class="ui-dd-opt-icon"><Icon name="chevron-left" :size="16" /></span>
                  <span class="ui-dd-opt-name">{{ extKeyOf(experimentalPanel)?.label || experimentalPanel }}</span>
                </button>
                <div class="ui-dd-div"></div>
                <button type="button" class="ui-dd-opt ui-dd-opt--2line" :class="{ selected: !extKeyValues[experimentalPanel] }" @click="selectExtKey(experimentalPanel, '')">
                  <span class="ui-dd-opt-icon"><Icon name="settings-2" :size="16" /></span>
                  <span class="ui-dd-opt-body">
                    <span class="ui-dd-opt-name">默认（跟随）</span>
                    <span class="ui-dd-opt-desc">{{ extKeyOf(experimentalPanel)?.description || '清除本会话覆盖' }}</span>
                  </span>
                  <Icon v-if="!extKeyValues[experimentalPanel]" name="check" :size="15" class="ui-dd-opt-check" />
                </button>
                <button
                  v-for="v in extKeyOf(experimentalPanel)?.enum || []" :key="v" type="button"
                  class="ui-dd-opt ui-dd-opt--2line" :class="{ selected: extKeyValues[experimentalPanel] === v }"
                  @click="selectExtKey(experimentalPanel, v)"
                >
                  <span class="ui-dd-opt-icon"><Icon name="circle-dot" :size="16" /></span>
                  <span class="ui-dd-opt-body">
                    <span class="ui-dd-opt-name">{{ extKeyOf(experimentalPanel)?.options?.[v] || v }}</span>
                  </span>
                  <Icon v-if="extKeyValues[experimentalPanel] === v" name="check" :size="15" class="ui-dd-opt-check" />
                </button>
              </template>
            </div>
          </Transition>
          </Teleport>
        </div>

        <!-- 输入上下文提示位（conversation:composer-hint，cr-1890）：域行按会话身份
             供 chip——运营者前台「运营者前台 · 直达判定者 · 派活进账」/ IM 判定会话「介入 · 不经判定 · 不进账」/ 任务会话
             「→ tk-xxx · steer」「作答 = 替用户答复」；三态契约同 dock（null/空 = 不渲染） -->
        <SlotOutlet name="conversation:composer-hint" :data="hintData" />
      </div>

      <div class="toolbar-right">
        <Tooltip text="附件上传（也可直接在输入框 Ctrl+V 粘贴图片/文件）" placement="top">
          <button type="button" class="icon-btn" :disabled="uploading" aria-label="附件上传（也可直接在输入框 Ctrl+V 粘贴图片/文件）" @click="triggerFileUpload">
            <Icon name="paperclip" :size="17" />
            <BusyRing v-if="uploading" :size="13" class="uploading-spinner" />
          </button>
        </Tooltip>

        <!-- 输入框不设"立即发送"按钮（DSH 同款）：插话的点击位在 QueueDock
             排队行的行级操作；键盘 = Cmd/Ctrl+Enter（有草稿插话草稿、空草稿
             插话整队列） -->

        <!-- 主按钮：忙态退化为纯"停止"（DSH input.stop——危险操作，红色
             示意会中止在途 run）；空闲 = 发送 -->
        <Tooltip :text="busySend ? '停止生成' : '发送'" placement="top">
          <button
            type="button"
            class="icon-btn send-btn"
            :class="{ stopping: busySend }"
            :disabled="inputDisabled || (!busySend && !inputText.trim() && attachedFiles.length === 0)"
            :aria-label="busySend ? '停止生成' : '发送'"
            @click="onPrimary"
          >
            <Icon :name="busySend ? 'stop' : 'send'" :size="16" />
          </button>
        </Tooltip>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 输入区样式在 PromptEditor 内（scoped + :deep）；此处仅卡片骨架 */
.chat-input {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  background: var(--bg-base);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  flex-shrink: 0;
  margin: 0 10px 10px;
  /* 双层浅影（贴边 + 4px/12px 柔光；原硬编码 0 1px 3px rgba(0,0,0,.05) 在深色底上不可见）——
     双主题值见 webui-kit tokens.css --shadow-input。
     cr-130（P6）：删除亮色回退字面量——令牌随 tokens.css 无层加载恒在场，
     fallback 只会留下绕过 L0 的硬编码阴影。 */
  box-shadow: var(--shadow-input);
  position: relative;
}

/* ── 新会话开场（fresh）：限宽 + 水平居中——开场画面是居中构图，
   拉满全宽会失衡；960px 为实测最舒适宽度（F12 调试值），留出两侧呼吸 ── */
.chat-input.fresh-card {
  width: min(960px, calc(100% - 20px));
  align-self: center;
}

/* ---- 附件预览栏 ---- */
.file-preview-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  padding-bottom: 0;
}

/* 图片附件 chip（粘贴/选择即显缩略图；只显图——文件名退 hover 提示，
 * 移除按钮悬浮图右上角 hover 显）。文本附件已迁 kit Chip（cr-157）。 */
.file-chip--image {
  position: relative;
  display: inline-flex;
  padding: 0;
  border: none;
  background: none;
}

.file-chip-thumb {
  display: block;
  width: 72px;
  height: 54px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--primary);
  background: var(--bg-surface);
}

.file-chip--image .file-chip-remove {
  position: absolute;
  top: -5px;
  right: -5px;
  width: 16px;
  height: 16px;
  justify-content: center;
  border-radius: 50%;
  background: var(--primary);
  color: var(--on-primary);
  opacity: 0;
  transition: opacity 0.12s;
}

.file-chip--image:hover .file-chip-remove {
  opacity: 1;
}

.file-chip-remove {
  border: none;
  cursor: pointer;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* ---- fresh 工作区门禁（cr-1058）：zone = 编辑区定位壳；cover = 透明
     点击层（cursor 引导，文案单源在 placeholder——不在此重复）；门禁期
     placeholder 警示色（经 zone :deep 选中——PromptEditor 内 scoped 样式
     只认灰，警示语义属门禁层不进编辑器） ---- */
.ws-gate-zone { position: relative; }
.ws-gate-cover {
  position: absolute;
  inset: 0;
  z-index: 1;
  cursor: pointer;
  border-radius: var(--radius-sm);
}
.ws-gate-cover:hover { background: rgba(var(--warn-rgb), 0.06); }
.ws-gate-zone :deep(.pe-placeholder) { color: var(--warn); }

/* ---- 新会话开场顶行（fresh，输入卡外独立行）：工作区 | 预设模式
     （开场身份设定——开始会话即固化）。靠左，但与限宽居中的输入卡
     对齐——同样的 min(960px) 宽度容器内左对齐，随窗口缩放跟随 ---- */
.fresh-setup-row {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  width: min(960px, calc(100% - 20px));
  margin: 0 auto 8px;
}

/* ---- 工具栏 ---- */
.input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-wrap: wrap;
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* 窄屏纯图标（cr-33）：select-text 隐藏——六个下拉钮（模型/思考/提权/工具
   模式/实验性/工作区/Agent）只留图标+chevron；完整名与语义在点开的菜单里。
   长名按钮（实验性·浏览器已禁用/未配置模型）同时收掉 padding。 */
@media (max-width: 768px) {
  .select-btn .select-text { display: none; }
  .select-btn { padding: 0 6px; }
}

/* 下拉按钮通用（Agent / 模型 / 思考强度：同一视觉密度） */
.select-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  background: transparent;
  border: 0;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
  white-space: nowrap;
}

.select-btn:hover { background: var(--bg-hover); color: var(--text-1); }
.select-btn.open { background: var(--bg-hover); color: var(--role-selected-text); }
html.dark .select-btn.open { background: var(--role-selected-bg); }

/* 快捷提权武装态（持续生效直到改回）：警示色常显——防"忘记已武装"；
 * full 档用危险色（不受限的执行档，视觉重量最高） */
.select-btn.armed { color: var(--warn); font-weight: 600; }
.select-btn.armed:hover { color: var(--warn); background: rgba(var(--warn-rgb), 0.1); }
.select-btn.armed-full { color: var(--err); }
/* 浏览器档态（实验性 → 浏览器）：授权 = 强调色（可用），禁用 = 灰暗（不可用） */
.select-btn.browser-armed { color: var(--primary-strong); font-weight: 600; }
.select-btn.browser-disabled { color: var(--text-3); text-decoration: line-through; }
.select-btn.browser-disabled .select-text { text-decoration: line-through; }
.select-btn.armed-full:hover { color: var(--err); background: rgba(var(--err-rgb), 0.1); }

/* 程序化模式激活态（工具使用模式 = 程序化）：主色微亮——模式在场的持续提示 */
.select-btn.prog { color: var(--primary); font-weight: 600; }
.select-btn.prog:hover { color: var(--primary); background: var(--primary-light); }
/* 档位不可选（Agent 无 tc-programmatic 标签——覆盖惰性对齐）——
   is-disabled 配方由 kit dropdown.css 提供（cr-157），此处不再重复 */

/* 退役预设迁移提示条（research §十防御）：警示色整行——存量会话只读 */
.retire-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid rgba(var(--warn-rgb), 0.45);
  /* cr-130（P6）：保活引用退役——legacy 别名 --color-warning-rgb 的最后一处消费
     改回本源三元组 --warn-rgb，tokens.css 侧死条目同批删除（视觉零差）。 */
  background: rgba(var(--warn-rgb), 0.08);
  border-radius: var(--radius-md);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.5;
}

/* 未配置任何模型警示态（默认模型发不出去——防用户误以为可直接会话） */
.select-btn.warn { color: var(--warn); }
.select-btn.warn:hover { color: var(--warn); background: rgba(var(--warn-rgb), 0.1); }
.dd-warn-icon { vertical-align: -2px; margin-right: 3px; color: var(--warn-status); }

.select-text {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chevron { flex-shrink: 0; color: var(--text-3); transition: transform .15s ease; }
.chevron.open { transform: rotate(180deg); }


.menu-fade-enter-active, .menu-fade-leave-active { transition: opacity .12s ease, transform .12s ease; }
.menu-fade-enter-from, .menu-fade-leave-to { opacity: 0; transform: translateY(4px); }

/* composer 工具栏菜单宽（cr-202）：旧 dd-menu 迁 kit 配方后为内容收缩宽
   （提权菜单实测 160px 下限、模型二级 192px），同排菜单宽窄跳变且装不下
   provider@model 长名。统一底宽 260px、上限随视口（kit 配方 420px 上限保持）。
   cr-1539：菜单 Teleport 到 body 后不再是 .chat-input 后代，经 .composer-menu
   类名定位（teleport 内的根元素仍带本组件 scopeId，scoped 规则照常命中；
   失效的只是祖先选择器）。 */
.composer-menu.ui-dd-menu { min-width: 260px; }

/* ---- 图标按钮（附件 / 发送）---- */
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
  position: relative;
  flex-shrink: 0;
}

.icon-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-1); }
.icon-btn:disabled { opacity: .5; cursor: not-allowed; }

.send-btn {
  background: var(--primary);
  color: var(--on-primary);
  box-shadow: var(--shadow-pop);
}

.send-btn:hover:not(:disabled) {
  background: var(--primary-strong);
  color: var(--on-primary);
  box-shadow: var(--shadow-primary-hover);
}

.send-btn:active:not(:disabled) { transform: scale(0.95); }

.send-btn:disabled { opacity: 0.4; cursor: not-allowed; box-shadow: none; }

/* 忙态停止（DSH input.stop）：危险操作红底方停止键——停止是它唯一的职责，
   点击即中止在途 run（红色 = 破坏性动作的视觉预告） */
.send-btn.stopping {
  background: var(--err);
  color: var(--on-primary);
  box-shadow: none;
  animation: pulse-stop 1.5s ease-in-out infinite;
}

.send-btn.stopping:hover { background: var(--err); /* 回退（cr-32）：本色（混黑为加深一档的 hover 微调） */ background: color-mix(in srgb, var(--err) 85%, #000); /* #000 = 混色加深常量（非调色板色值，无对应令牌；WebView 92 走上一行回退） */ color: var(--on-primary); }

@keyframes pulse-stop {
  0%, 100% { box-shadow: 0 0 0 0 rgba(var(--err-rgb), 0.35); }
  50% { box-shadow: 0 0 0 6px transparent; }
}

/* 上传中忙指示（形状轴统一走 kit BusyRing，本处只留定位/遮底） */
.uploading-spinner {
  position: absolute;
  inset: 0;
  margin: auto;
  background: var(--bg-base);
}
</style>
