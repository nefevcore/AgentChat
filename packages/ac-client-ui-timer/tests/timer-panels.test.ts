// @vitest-environment jsdom
// ============================================================
// ac-client-ui-timer/tests/timer-panels.test.ts —— 侧栏定时任务面板的
// 渲染与数据面验收（cr-1735 行式归一；cr-1860 2×2 行布局 + 即时保存 + 归属回落；
// cr-1861 全局任务段退役——面板只有当前 Agent 的定时器）
//
// 真渲染（createApp 直 mount——项目惯例）；rpc 以 ctx 桩代（经
// CLIENT_CONTEXT_KEY 注入——两个组件都从 useClientContext 取 rpc），名册
// 取用口以模块桩代（本包不依赖 pinia）。锁定：
//   · 条目行结构 = TimerRow（2×2：名称行通栏 + 副行摘要 / 状态徽章 / 动作槽，
//     开关槽右上）；
//   · 读写走 timer/entries、timer/save 且必带 agentId；
//   · 编辑弹窗：选停机策略写回字符串；校验失败就地报错不关窗；
//   · 聚合面板：改动即 timer/save 整表写回（无保存钮），写失败就地反馈并
//     重取；归属回落活跃 single 会话的 Agent；未选 Agent 只在段体提示一次；
//     段头计数徽章；面板无全局任务段。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { TimerEntry } from 'ac-timer-core';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import TimerRow from '../client/TimerRow.vue';
import TimerPane from '../client/TimerPane.vue';
import TimersPanel from '../client/TimersPanel.vue';

const stub = vi.hoisted(() => ({
  active: null as { value: string } | null,
  agent: [] as unknown[],
  log: [] as Array<{ method: string; params: Record<string, unknown> }>,
  failEntries: false,
  failSave: false,
}));
vi.mock('ac-client-ui-agents/client/api', async () => {
  const { computed, ref } = await import('vue');
  const active = ref('');
  stub.active = active;
  return { useRosterCore: () => ({ activeAgentId: computed(() => active.value), getAgentName: (id: string) => `名-${id}` }) };
});

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  document.body.innerHTML = '';
  if (stub.active !== null) stub.active.value = '';
  stub.agent = [];
  stub.log = [];
  stub.failEntries = false;
  stub.failSave = false;
});

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }
/** 等异步编排落定（rpc 桩在微任务内落定；Teleport + Transition 离场跨动画帧） */
async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) { await new Promise<void>((r) => setTimeout(r, 10)); await tick(); }
}

function mount(component: unknown, props: Record<string, unknown> = {}, slots: Record<string, () => unknown> = {}, ctx?: unknown): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(component as never, { ...props } as never, slots) });
  if (ctx !== undefined) app.provide(CLIENT_CONTEXT_KEY, ctx as never);
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

/** rpc 桩：timer/entries 回 Agent 条目表；timer/save 记录并回写桩表 */
function installRpc(extra: Record<string, unknown> = {}): unknown {
  return {
    ...extra,
    rpc: {
      call: async (method: string, params: Record<string, unknown> = {}) => {
        stub.log.push({ method, params });
        if (method === 'timer/entries') {
          if (stub.failEntries) throw new Error('timers 服务未装配');
          return { entries: stub.agent };
        }
        if (method === 'timer/save') {
          if (stub.failSave) throw new Error('宿主拒绝');
          stub.agent = params.entries as unknown[];
          return { saved: true };
        }
        return {};
      },
      onEvent: () => () => undefined, onOpen: () => () => undefined, onClose: () => () => undefined, onEpoch: () => () => undefined,
    },
  };
}

const buttonNamed = (scope: ParentNode, name: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  .find((b) => (b.getAttribute('aria-label') ?? '') === name)!;
const buttonText = (scope: ParentNode, text: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  .find((b) => b.textContent?.trim() === text)!;
const modalTitle = () => document.body.querySelector('.ui-modal-title')?.textContent?.trim();
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
/** 开弹窗里第 idx 个下拉并选 name（kit Select 弹层 Teleport 到 body） */
async function pick(idx: number, name: string): Promise<void> {
  document.body.querySelectorAll<HTMLButtonElement>('.ui-modal .ui-sel-trigger')[idx]!.click();
  await settle(2);
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ui-dd-opt')).find((b) => b.textContent?.trim() === name)!.click();
  await settle(2);
}
const entriesCalls = () => stub.log.filter((l) => l.method === 'timer/entries').map((l) => l.params);
const agentSection = (root: ParentNode) => root.querySelector('.tmp-section')!;

describe('cr-1735 / cr-1860 · 条目行 TimerRow', () => {
  it('2×2：主行 = 名称（通栏）；副行 = 摘要 + 状态徽章 + 动作槽；开关槽在右上；停用弱化名称；hint 进悬停提示', () => {
    const root = mount(TimerRow, { title: '晨间简报', meta: '每天 09:00', badge: '已停用', paused: true, hint: '完整唤醒文本' }, {
      switch: () => h('input', { class: 'sw', type: 'checkbox' }),
      actions: () => h('button', { class: 'act' }, '动'),
    });
    const row = root.querySelector('.timer-item.ui-row')!;
    expect(row.classList.contains('is-paused')).toBe(true);
    expect(row.querySelector('.timer-name-text')?.textContent?.trim()).toBe('晨间简报');
    expect(row.querySelector('.timer-name .ui-badge')).toBeNull(); // 徽章不挤名称行
    expect(row.querySelector('.timer-meta .ui-badge.dim')?.textContent?.trim()).toBe('已停用');
    expect(row.querySelector('.timer-meta-text')?.textContent).toBe('每天 09:00');
    expect(row.querySelector('.timer-switch .sw')).not.toBeNull();
    expect(row.querySelector('.timer-meta .timer-act .act')).not.toBeNull();
    expect(row.querySelector<HTMLElement>('.timer-info')?.getAttribute('title')).toBe('完整唤醒文本');
  });

  it('无徽章 / 未停用 / 空槽：不出徽章与停用类、不出空槽容器；无 hint 不出空 title', () => {
    const root = mount(TimerRow, { title: '晨间简报', meta: '每天 09:00' });
    const row = root.querySelector('.timer-item.ui-row')!;
    expect(row.classList.contains('is-paused')).toBe(false);
    expect(row.querySelector('.ui-badge')).toBeNull();
    expect(row.querySelector('.timer-switch')).toBeNull();
    expect(row.querySelector('.timer-act')).toBeNull();
    expect(root.querySelector('.timer-info')?.getAttribute('title')).toBeNull();
  });
});

describe('cr-1860 · Agent 定时器清单 TimerPane（受控草稿件）', () => {
  it('无自带头部 / 保存钮；编辑条目选停机策略 → update:entries 的 missed 是字符串（原写成 Ref 本体，宿主校验拒收）', async () => {
    const e: TimerEntry = { id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } };
    const updates: TimerEntry[][] = [];
    const root = mount(TimerPane, { entries: [e], 'onUpdate:entries': (v: TimerEntry[]) => updates.push(v) });
    await tick();
    expect(root.querySelector('.timer-head')).toBeNull();
    expect(buttonText(root, '保存定时配置')).toBeUndefined();
    expect(root.querySelector('.timer-item .timer-switch .ui-switch input')).not.toBeNull();
    buttonNamed(root, '编辑「甲」')!.click();
    await settle();
    expect(modalTitle()).toBe('编辑定时任务');
    await pick(2, '错过跳过'); // 弹窗下拉序：触发类型 / 终结 / 停机策略
    buttonText(document.body, '确认')!.click();
    await settle();
    expect(modalTitle()).toBeUndefined();
    expect(updates).toEqual([[{ ...e, missed: 'skip' }]]);
  });
});

describe('cr-1735 / cr-1860 / cr-1861 · 定时任务面板 TimersPanel', () => {
  it('未选 Agent：段体一句提示（头部 / 段头不再重复「未选」）、添加钮禁用、无计数徽章、不发 RPC；面板无全局任务段', async () => {
    const root = mount(TimersPanel, {}, {}, installRpc());
    await settle(2);
    expect(root.querySelector('.timer-empty')?.textContent).toContain('选择 Agent 或会话');
    expect(root.textContent).not.toContain('未选');
    expect(root.textContent).not.toContain('全局任务');
    expect(root.querySelectorAll('.tmp-section')).toHaveLength(1);
    expect(root.querySelector('.tmp-badge')).toBeNull();
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(true);
    expect(stub.log).toEqual([]);
  });

  it('无 rpc：添加钮禁用', async () => {
    const root = mount(TimersPanel);
    await settle(1);
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(true);
  });

  it('选中 Agent：装载条目（timer/entries 带 agentId）+ 段头计数徽章 + 段头添加钮开弹窗；无保存钮（改动即写回）', async () => {
    stub.agent = [{ id: 't1', enabled: true, label: '晨间简报', when: [{ kind: 'daily', at: '09:00' }], action: { text: '汇总' } }];
    const root = mount(TimersPanel, {}, {}, installRpc());
    stub.active!.value = 'a1';
    await settle();
    expect(entriesCalls()).toEqual([{ agentId: 'a1' }]);
    expect(agentSection(root).querySelector('.tmp-section-sub')?.textContent?.trim()).toBe('名-a1');
    expect(root.querySelector('.timer-item .timer-name-text')?.textContent?.trim()).toBe('晨间简报');
    expect(agentSection(root).querySelector('.tmp-badge.info')?.textContent?.trim()).toBe('1');
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(false);
    expect(root.querySelector('.timer-empty')).toBeNull(); // 空态让位给条目
    expect(buttonText(root, '保存')).toBeUndefined();

    buttonNamed(root, '添加 Agent 定时任务')!.click();
    await settle();
    expect(modalTitle()).toBe('新增定时任务');
    buttonText(document.body, '取消')!.click();
    await settle();
  });

  it('行开关 → timer/save 带 agentId 整表即时写回（无保存钮）；计数徽章转「启用/总数」；读失败就地反馈', async () => {
    stub.agent = [{ id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }];
    const root = mount(TimersPanel, {}, {}, installRpc());
    stub.active!.value = 'a1';
    await settle();
    root.querySelector<HTMLInputElement>('.timer-item .ui-switch input')!.click(); // 停用
    await settle();
    expect(stub.log.at(-1)).toEqual({ method: 'timer/save', params: { agentId: 'a1', entries: [{ id: 't1', enabled: false, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }] } });
    expect(agentSection(root).querySelector('.tmp-badge.info')?.textContent?.trim()).toBe('0/1');
    expect(root.querySelector('.timer-item .ui-badge.dim')?.textContent?.trim()).toBe('已停用');
    expect(buttonText(root, '保存')).toBeUndefined();

    stub.failEntries = true;
    stub.active!.value = 'a2'; // 切 Agent 触发重读
    await settle();
    expect(agentSection(root).querySelector('.timer-notice')?.textContent).toContain('定时任务读取失败：timers 服务未装配');
  });

  it('写回失败：就地反馈并重取宿主现值（本地清单不悬空）', async () => {
    stub.agent = [{ id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }];
    const root = mount(TimersPanel, {}, {}, installRpc());
    stub.active!.value = 'a1';
    await settle();
    stub.failSave = true;
    root.querySelector<HTMLInputElement>('.timer-item .ui-switch input')!.click();
    await settle();
    expect(agentSection(root).querySelector('.timer-notice')?.textContent).toBe('保存失败：宿主拒绝');
    expect(root.querySelector<HTMLInputElement>('.timer-item .ui-switch input')!.checked).toBe(true); // 回宿主现值
    expect(stub.log.at(-1)).toEqual({ method: 'timer/entries', params: { agentId: 'a1' } });
  });

  it('归属回落（cr-1860）：名册无选中时取活跃 single 会话的 Agent；Agent 聊天选中优先', async () => {
    stub.agent = [{ id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }];
    const single = ref<{ agentId: string } | null>({ agentId: 's1' });
    const root = mount(TimersPanel, {}, {}, installRpc({ singleBoard: { activeSingle: single } }));
    await settle(2);
    expect(entriesCalls()).toEqual([{ agentId: 's1' }]);
    expect(agentSection(root).querySelector('.tmp-section-sub')?.textContent?.trim()).toBe('名-s1');
    expect(root.querySelector('.timer-item .timer-name-text')?.textContent?.trim()).toBe('甲');

    stub.active!.value = 'a1';
    await settle();
    expect(entriesCalls().at(-1)).toEqual({ agentId: 'a1' });
    expect(agentSection(root).querySelector('.tmp-section-sub')?.textContent?.trim()).toBe('名-a1');

    stub.active!.value = '';
    single.value = null; // 无 single 会话（草稿未选 Agent / 群 / 矩阵）
    await settle();
    expect(root.querySelector('.timer-empty')?.textContent).toContain('选择 Agent 或会话');
  });
});

