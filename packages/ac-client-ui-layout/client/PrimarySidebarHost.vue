<script setup lang="ts">
// ============================================================
// client/PrimarySidebarHost.vue —— 主侧边栏面板壳
//（2026-09-11 命名对齐区域席 primary-sidebar；前身 ListPanelsHost，
// M28 P2 退化终态：零内联面板）
//
// 面板全部 = 域行 primary-sidebar:domain 选举席贡献：agents ←
// ui-agents、sessions ← ui-singles、tracking ← ui-runview、reception ←
// ui-tickets（cr-1890 前台树；meta.badge 供活动栏钮徽章——求值住
// activityBarActions.usePrimaryPanelBadges）（M28 P1-3/P2）。
// 壳职责：① 按 ui.primaryPanel 匹配贡献 meta.panel 选举渲染；② 域数据链
// 启动（groupSvc.init / singles 刷新恢复——P3 stores 退役时随行收口）；
// ③ 面板入口策略执行（cr-1896）：面板贡献在场 → run(panel, meta.enter)
// ——执行器（activityBarActions.createPanelEntryRunner）管「等启动链 / 进面板
// 才收覆盖层（同面板重挂载只重跑落点）/ 各轮串行」，域行只管落点。DOM 结构不变
// 〔D23-A〕；无匹配贡献 = 空面板区（行卸载即面板消失）。
// ============================================================
import { computed, onMounted, ref, onBeforeUnmount, watch } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import type { SlotEntry } from 'ac-client-slots';
import { useUiStore } from './uiStore.ts';
import { traceSwitch } from 'ac-client-runtime';
import { createPanelEntryRunner } from './activityBarActions.ts';

const ui = useUiStore();
const clientCtx = useClientContext();

// group 域投影（数据链启动：init 幂等——帧订阅随 group 域 fiber）
const groupSvc = clientCtx?.groups;

// singles 域投影（刷新恢复链：上次在独立会话 → 拉完列表后恢复选中）
const singlesBoard = clientCtx?.singleBoard;

// ── primary-sidebar:domain 选举席（P0-3/P2）：贡献携带 meta.panel = 面板
//    id，壳按 ui.primaryPanel 选举。响应式 = 席位版本计数轴（D14）。 ──
const panelVersion = ref(clientCtx?.slots.version('primary-sidebar:domain') ?? 0);
const offPanelSlot = clientCtx?.on('slots/changed', (key: string) => {
  if (key === 'primary-sidebar:domain') panelVersion.value++;
});
onBeforeUnmount(() => offPanelSlot?.());
const domainPanel = computed<SlotEntry | null>(() => {
  void panelVersion.value; // 依赖锚
  const entries = clientCtx?.slots.entries('primary-sidebar:domain') ?? [];
  return entries.find((e) => e.meta?.panel === ui.primaryPanel) ?? null;
});

// ── 入口策略（cr-1896）：执行器等壳启动链落定再落（singles 恢复链会把主区顶回
//    lastContext——cr-1893 用 setTimeout 猜时序，此处显式化为 after 承接）；切换
//    面板 = domainPanel 换条目即调；开页首进 / 主栏收起再展开的重挂载在启动链
//    起跑后调（见 onMounted——重挂载只重跑落点：刷新挤掉前缀外会话后的空态由此
//    修复，用户打开的覆盖层不动）。链不得拒绝——执行器各轮串行挂在同一 chain 上，
//    拒绝即后续入口全哑。 ──
let bootChain: Promise<void> = Promise.resolve();
const runEntry = createPanelEntryRunner(ui, () => bootChain);
watch(domainPanel, (e) => {
  if (e) runEntry(ui.primaryPanel, e.meta?.enter);
});

onMounted(() => {
  groupSvc?.init(); // group 域件未装载 → 跳过（群消费面消失，可摘除性）
  // 启动进入 single 会话：拉完列表后由域策略定落点（恢复上次选中 /
  // 首启无记录 → 最近会话或新建空白会话；历史由 ConversationView 的
  // single watch 加载）。openDefaultSingle 每 board 只跑一次——重挂载的
  // 刷新仍发（列表新鲜），恢复链不重跑（重跑会把用户顶离前缀外的会话）
  const board = singlesBoard;
  if (board) {
    const t0 = Date.now();
    bootChain = board.refresh()
      .then(async () => {
        traceSwitch('singles-boot', `refresh ${Date.now() - t0}ms → 恢复选中`);
        await board.openDefaultSingle();
      })
      .catch((err: unknown) => {
        console.warn('[primary-sidebar] singles 启动恢复链异常——面板入口策略照常执行', err);
      });
  } else {
    traceSwitch('singles-boot', 'singleBoard 缺席（骨架挂载早于 ui-singles 行——恢复链未启动）');
  }
  const e = domainPanel.value;
  if (e) runEntry(ui.primaryPanel, e.meta?.enter);
});
</script>

<template>
  <!-- 域贡献面板（meta.panel 选举——agents=ui-agents / sessions=ui-singles /
       tracking=ui-runview / reception=ui-tickets；无匹配贡献 = 空面板区） -->
  <component
    :is="domainPanel?.component"
    v-if="domainPanel"
  />
</template>
