// ============================================================
// conversation-context-menu.test.ts —— 会话页右键菜单 + 刷新钮接线（cr-1869）
//
// 顶栏控件跨 conversation / agents / singles 行，右键菜单与窄屏溢出菜单又是
// 两套锚定（指针 / 触发器）——三段接线任何一处走散，表现都是「右键没菜单」
// 「窄屏刷新点不到」这类肉眼才发现的回归。本测试锁源码面：
//   · 入口：ConversationView 页面根 @contextmenu，可编辑目标 / 选中文本让位原生菜单；
//   · 转交：会话头 expose openContextMenu → 右键菜单件 open（kit useContextMenu）；
//   · 清单并源：两菜单都渲染 HeaderMenuItems（刷新 / 视图组 / header-menu 项），
//     数据席解析单源 useHeaderMenuItems；
//   · 刷新钮：宽屏图标钮（cr-1792 规格）+ 窄屏让位溢出菜单项，三入口同一
//     emit('refresh') → ConversationView.refreshPage（cr-1996：首屏收敛 +
//     名册重取 + 页内全量对账——范围锁见末段）。
// node 环境（fs 直读，零组件渲染）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8');

const view = read('../client/ConversationView.vue');
const header = read('../client/header/ConversationHeader.vue');
const ctxMenu = read('../client/header/ConversationContextMenu.vue');
const overflow = read('../client/header/HeaderOverflowMenu.vue');
const items = read('../client/header/HeaderMenuItems.vue');
const headerMenu = read('../client/header/headerMenu.ts');
const history = read('../client/useConversationHistory.ts');
const chatCore = read('../client/chat-core.ts');
const jobsClient = read('../../ac-client-ui-jobs/client/index.ts');
const groupClient = read('../../ac-client-ui-group/client/index.ts');

describe('会话页右键菜单（cr-1869）', () => {
  it('入口：页面根 @contextmenu → 会话头 expose openContextMenu 转交', () => {
    expect(view).toMatch(/<div v-if="dialogId" class="chat-view" @contextmenu="onContextMenu">/);
    expect(view).toContain('const headerRef = ref<{ openContextMenu: (e: MouseEvent) => void }>();');
    expect(view).toContain('headerRef.value?.openContextMenu(e);');
    expect(header).toContain('defineExpose({ openContextMenu });');
    expect(header).toMatch(/<ConversationContextMenu\s+ref="contextMenuRef"/);
    expect(header).toContain('contextMenuRef.value?.open(e);');
    expect(ctxMenu).toContain('defineExpose({ open: show });');
    // closeOnScroll:false——消息区流式贴底 / 回填补挂的程序性滚动不得关菜单（cr-1927）
    expect(ctxMenu).toContain('useContextMenu({ width: 220, estHeight: 320, menuRef, closeOnScroll: false })');
  });

  it('原生菜单让位：可编辑目标（输入框 / contenteditable）与选中文本不接', () => {
    expect(view).toContain("t.isContentEditable || t.closest('input, textarea')");
    expect(view).toContain('if (sel && !sel.isCollapsed) return;');
  });

  it('清单并源：两菜单渲染同一 HeaderMenuItems，数据席解析单源 useHeaderMenuItems', () => {
    for (const src of [ctxMenu, overflow]) {
      expect(src).toContain("import HeaderMenuItems from './HeaderMenuItems.vue';");
      expect(src).toContain('<HeaderMenuItems');
      expect(src).toContain('useHeaderMenuItems(() => props.ownerData)');
      expect(src).not.toContain('resolveHeaderMenuItems('); // 解析面不再各持一份
    }
    expect(headerMenu).toContain('export function useHeaderMenuItems(ownerData: () => unknown)');
    expect(items).toContain("name=\"refresh-cw\"");
    expect(items).toContain("emit('refresh')");
    expect(items).toContain("emit('select', opt.value)");
    expect(items).toContain("emit('action', item)");
    expect(ctxMenu).toContain('useClickOutside(visible, close');
  });

  it('派发后关层：两菜单都经 run(close → action) 包装', () => {
    for (const src of [ctxMenu, overflow]) {
      expect(src).toContain('@refresh="run(() => emit(\'refresh\'))"');
      expect(src).toContain('@action="(item) => run(item.onClick)"');
    }
  });
});

describe('刷新钮 / 刷新项（cr-1869）', () => {
  it('宽屏图标钮（cr-1792 规格：--ctl-h-md / --r-sm / --bg-hover）+ BusyRing 忙指示 + 禁用', () => {
    expect(header).toMatch(/<Tooltip v-if="!ui\.narrow" text="刷新" placement="bottom">\s*<button\s+type="button"\s+class="refresh-btn"/);
    expect(header).toContain(':disabled="firstPageBusy"');
    expect(header).toContain('<BusyRing v-if="firstPageBusy" :size="14" />');
    expect(header).toContain('@click="emit(\'refresh\')"');
    expect(header).toMatch(/\.hamburger-btn, \.back-btn, \.refresh-btn \{[^}]*var\(--ctl-h-md\)[^}]*var\(--r-sm\)/s);
  });

  it('窄屏让位溢出菜单（cr-1799）：同一 refresh emit + refreshing 供菜单项禁用；三入口同一执行面', () => {
    expect(header).toMatch(/<HeaderOverflowMenu\s+v-if="ui\.narrow"[^>]*:refreshing="firstPageBusy"[^>]*@refresh="emit\('refresh'\)"/);
    expect(header).toMatch(/<ConversationContextMenu\s+ref="contextMenuRef"[^>]*:refreshing="firstPageBusy"[^>]*@refresh="emit\('refresh'\)"/);
    expect(view).toContain('@refresh="refreshPage"');
    expect(view).toContain('firstPageBusy, refreshHistory } = useConversationHistory(');
    // 头部动作区不再按形态整体退场（刷新对 pair 只读形态同样适用）
    expect(header).toContain('<div class="header-actions">');
    expect(header).not.toContain('v-if="viewSelector || !isPair"');
  });

  it('执行面：direct/single 走 convergeDialog(force)，pair / group 直接重拉首屏；在途互斥', () => {
    expect(history).toContain('feed.convergeDialog(id, true);');
    expect(history).toContain('void loadPairFirstPage().then(settle);');
    expect(history).toContain('feed.loadGroupHistory(groupDialog(gid), gid).then(settle)');
    expect(history).toMatch(/function refreshHistory\(\): void \{\s*if \(firstPageBusy\.value\) return;/);
    expect(history).toContain('isInitialHistoryLoad.value = true;'); // 收口走首载姿势（滚底 / 自动续拉）
  });
});

describe('刷新范围（cr-1996：首屏收敛 + 页内全量对账）', () => {
  it('三入口 → ConversationView.refreshPage：首屏收敛 + 名册重取 + rpc.reconcile 广播', () => {
    expect(view).toContain('@refresh="refreshPage"');
    expect(view).toMatch(/function refreshPage\(\): void \{[^}]*refreshHistory\(\);[^}]*roster\.requestAgents\(\);[^}]*rpc\.reconcile\?\.\(\);/);
  });

  it('各域接入对账面（onEpoch 订阅——与宿主换代同一条恢复链）', () => {
    // pending 交互恢复：刷新后关闭过的问卡入口重挂（与 F5 同义）
    expect(chatCore).toContain('rpc.onEpoch?.(() => { void restorePending(); });');
    // jobs / 群列表此前无重连 / 换代恢复位——断连窗口帧丢失即陈旧
    expect(jobsClient).toContain('this.own.rpc.onEpoch?.(() => { void this.refresh(); })');
    expect(groupClient).toContain('this.own.rpc.onEpoch?.(() => { void this.fetchGroups(); })');
  });
});

