// @vitest-environment jsdom
// ============================================================
// ac-client-ui-timer/tests/timer-panels.test.ts —— 侧栏定时任务聚合面板的
// 渲染与数据面验收（cr-1735 行式归一；cr-1736 全局任务数据面根修）
//
// 真渲染（createApp 直 mount——项目惯例）；rpc 以 ctx 桩代（经
// CLIENT_CONTEXT_KEY 注入——两个组件都从 useClientContext 取 rpc），名册
// 取用口以模块桩代（本包不依赖 pinia）。锁定：
//   · 条目行结构 = TimerRow（名称 + 摘要两行、状态徽章、行尾图标动作——
//     Agent 定时器与全局任务同一件）；
//   · 全局任务读写走 timer/entries、timer/save 且不带 agentId（= 宿主全局
//     owner）——此前借 settings 的共享配置状态，读不到、不落盘；
//   · 编辑只动时刻 / 类型 / 目标：条目的启停 / 标签 / 门 / 终结 / 其余
//     触发器 / 投递字段原样保留（此前简化形状整表写回即丢）；
//   · 校验失败与宿主拒绝就地报错不关窗；非每日触发的时刻不可编辑；
//   · 聚合面板的未选 Agent 空态、段头添加钮、脏态保存钮。
// ============================================================
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import type { TimerEntry } from 'ac-timer-core';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import TimerRow from '../client/TimerRow.vue';
import GlobalTimerHost from '../client/GlobalTimerHost.vue';
import TimersPanel from '../client/TimersPanel.vue';

const stub = vi.hoisted(() => ({
  active: null as { value: string } | null,
  global: [] as unknown[],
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
  stub.global = [];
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

/** rpc 桩：timer/entries 按 agentId 有无分流（无 = 宿主全局 owner）；timer/save 记录并回写桩表 */
function installRpc(): unknown {
  return {
    rpc: {
      call: async (method: string, params: Record<string, unknown> = {}) => {
        stub.log.push({ method, params });
        if (method === 'timer/entries') {
          if (stub.failEntries) throw new Error('timers 服务未装配');
          return { entries: params.agentId !== undefined ? stub.agent : stub.global };
        }
        if (method === 'timer/save') {
          if (stub.failSave) throw new Error('宿主拒绝');
          if (params.agentId !== undefined) stub.agent = params.entries as unknown[];
          else stub.global = params.entries as unknown[];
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
const fieldLabels = (form: ParentNode) => Array.from(form.querySelectorAll('.ui-field-label-name'), (t) => t.textContent?.trim());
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
const savedEntries = () => stub.log.filter((l) => l.method === 'timer/save').at(-1)?.params;

describe('cr-1735 · 条目行 TimerRow', () => {
  it('主行 = 名称 + 状态徽章，副行 = 摘要；停用弱化名称；hint 进悬停提示；动作区渲染插槽', () => {
    const root = mount(TimerRow, { title: '晨间简报', meta: '每天 09:00', badge: '已停用', paused: true, hint: '完整唤醒文本' }, { default: () => h('button', { class: 'act' }, '动') });
    const row = root.querySelector('.timer-item.ui-row')!;
    expect(row.classList.contains('is-paused')).toBe(true);
    expect(row.querySelector('.timer-name-text')?.textContent?.trim()).toBe('晨间简报');
    expect(row.querySelector('.ui-badge.dim')?.textContent?.trim()).toBe('已停用');
    expect(row.querySelector('.timer-meta-text')?.textContent).toBe('每天 09:00');
    expect(row.querySelector<HTMLElement>('.timer-info')?.getAttribute('title')).toBe('完整唤醒文本');
    expect(row.querySelector('.timer-actions .act')).not.toBeNull();
  });

  it('无徽章 / 未停用：不出徽章与停用类；主色徽章给系统任务；无 hint 不出空 title', () => {
    const root = mount(TimerRow, { title: '数据备份', meta: '03:00 · → 全部', badge: '系统', badgeTone: 'info' }, { default: () => h('button', '动') });
    const row = root.querySelector('.timer-item.ui-row')!;
    expect(row.classList.contains('is-paused')).toBe(false);
    expect(row.querySelector('.ui-badge.info')?.textContent?.trim()).toBe('系统');
    expect(root.querySelector('.timer-info')?.getAttribute('title')).toBeNull();
  });
});

describe('cr-1736 · 全局任务段 GlobalTimerHost', () => {
  const SYS: TimerEntry = { id: 'g-archive', enabled: true, when: [{ kind: 'daily', at: '03:00' }], action: { text: '__archive_all__', task: 'archive-all' } };
  /** 覆盖「编辑面不动」的全部字段：启停 / 标签 / 多触发器 / 门 / 终结 / 投递字段 */
  const OWN: TimerEntry = {
    id: 'g-own', enabled: false, label: '巡检',
    when: [{ kind: 'daily', at: '08:30' }, { kind: 'source', source: 'fs', view: 'v', on: 'stale' }],
    gates: [{ kind: 'workday' }], until: { count: 5 },
    action: { text: '巡检提醒', target: 'a,b', conversationId: 'c1' },
  };

  it('装载走 timer/entries（不带 agentId）；行 = TimerRow：机制任务取机制标签 +「系统」徽章，副行 = 触发 · 门 · 终结 · 目标', async () => {
    stub.global = [SYS, OWN];
    mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    expect(stub.log).toEqual([{ method: 'timer/entries', params: {} }]);
    const rows = document.querySelectorAll('.timer-item.ui-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.timer-name-text')?.textContent?.trim()).toBe('全局归档');
    expect(rows[0]!.querySelector('.ui-badge.info')?.textContent?.trim()).toBe('系统');
    expect(rows[0]!.querySelector('.timer-meta-text')?.textContent).toBe('每天 03:00 · → 全部');
    expect(rows[0]!.querySelector<HTMLElement>('.timer-info')?.getAttribute('title')).toContain('批量归档');
    // 停用的自定义条目：标签即名称；名称弱化 +「已停用」徽章；摘要不重复标签
    expect(rows[1]!.querySelector('.timer-name-text')?.textContent?.trim()).toBe('巡检');
    expect(rows[1]!.classList.contains('is-paused')).toBe(true);
    expect(rows[1]!.querySelector('.ui-badge.dim')?.textContent?.trim()).toBe('已停用');
    expect(rows[1]!.querySelector('.timer-meta-text')?.textContent).toBe('每天 08:30 · 仅工作日 · 共 5 次 · 另 1 个触发器 · → a, b');
    expect(rows[1]!.querySelector<HTMLElement>('.timer-info')?.getAttribute('title')).toBe('巡检提醒');
  });

  it('空态 / 无 rpc：空态且「添加」不开弹窗', async () => {
    const root = mount(GlobalTimerHost);
    await settle(1);
    expect(root.querySelector('.timer-empty')?.textContent?.trim()).toBe('暂无全局任务');
  });

  it('读取失败：就地反馈错误（不静默成空清单）', async () => {
    stub.failEntries = true;
    const root = mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    expect(root.querySelector('.timer-empty')).toBeNull();
    expect(root.querySelector('.g-timer-notice')?.textContent).toContain('全局任务读取失败：timers 服务未装配');
  });

  it('编辑只动时刻：整表写回 timer/save（不带 agentId），条目的启停 / 标签 / 门 / 终结 / 其余触发器 / 投递字段原样保留', async () => {
    stub.global = [SYS, OWN];
    const root = mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    buttonNamed(root, '编辑「巡检」')!.click();
    await settle();
    expect(modalTitle()).toBe('编辑全局任务');
    const form = document.body.querySelector('.g-timer-form')!;
    expect(form.querySelector('.ui-field-group.is-flat')).not.toBeNull();
    expect(fieldLabels(form)).toEqual(['时间', '任务类型', '提示内容', '目标 Agent']);
    const inputs = form.querySelectorAll<HTMLInputElement>('input.ui-input');
    expect(inputs[0]!.value).toBe('08:30');
    expect(form.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('自定义报时');
    const areas = form.querySelectorAll<HTMLTextAreaElement>('textarea.ui-textarea');
    expect(areas[0]!.value).toBe('巡检提醒');
    expect(areas[1]!.value).toBe('a\nb');
    setValue(inputs[0]!, '09:15');
    await tick();
    buttonText(document.body, '保存')!.click();
    await settle();
    expect(modalTitle()).toBeUndefined(); // 关窗
    expect(stub.log.at(-1)).toMatchObject({ method: 'timer/save' });
    expect(savedEntries()).not.toHaveProperty('agentId');
    const entries = savedEntries()!.entries as TimerEntry[];
    expect(entries[0]).toEqual(SYS);
    expect(entries[1]).toEqual({ ...OWN, when: [{ kind: 'daily', at: '09:15' }, OWN.when[1]] });
    expect(document.querySelectorAll('.timer-item .timer-meta-text')[1]!.textContent).toContain('每天 09:15');
  });

  it('校验与宿主拒绝：时间格式 / 提示内容为空在本地拦；宿主拒绝就地报错不关窗、清单不变', async () => {
    stub.global = [SYS];
    const root = mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    buttonNamed(root, '编辑「全局归档」')!.click();
    await settle();
    setValue(document.body.querySelector<HTMLInputElement>('.g-timer-form input.ui-input')!, '3:00');
    await tick();
    buttonText(document.body, '保存')!.click();
    await tick();
    expect(document.body.querySelector('.g-timer-error')?.textContent).toContain('时间格式需为 HH:mm');
    expect(stub.log.filter((l) => l.method === 'timer/save')).toHaveLength(0);

    stub.failSave = true;
    setValue(document.body.querySelector<HTMLInputElement>('.g-timer-form input.ui-input')!, '04:00');
    await tick();
    buttonText(document.body, '保存')!.click();
    await settle();
    expect(document.body.querySelector('.g-timer-error')?.textContent).toBe('保存失败：宿主拒绝');
    expect(modalTitle()).toBe('编辑全局任务');
    expect(root.querySelector('.timer-name-text')?.textContent?.trim()).toBe('全局归档');
    expect(stub.global).toEqual([SYS]);
  });

  it('段内无自带头部与添加钮（入口在聚合面板段头）；startAddTask 经模板 ref 开新建弹窗', async () => {
    let inst: { startAddTask: () => void } | null = null;
    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = createApp({ render: () => h(GlobalTimerHost, { ref: (el: unknown) => { inst = el as never; } }) });
    app.provide(CLIENT_CONTEXT_KEY, installRpc() as never);
    app.mount(root);
    unmounts.push(() => { app.unmount(); root.remove(); });
    await settle(2);
    expect(root.querySelector('button')).toBeNull();
    expect(modalTitle()).toBeUndefined();
    inst!.startAddTask();
    await settle();
    expect(modalTitle()).toBe('新建全局任务');
  });


  it('非每日触发的条目：时间行收成说明位（不可编辑），保存只动目标——触发词汇原样保留', async () => {
    const WEEKLY: TimerEntry = { id: 'g-weekly', enabled: true, when: [{ kind: 'weekly', dow: 1, at: '08:30' }], action: { text: '周报' } };
    stub.global = [WEEKLY];
    const root = mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    expect(root.querySelector('.timer-meta-text')?.textContent).toBe('每周一 08:30 · → 全部');
    buttonNamed(root, '编辑「周报」')!.click();
    await settle();
    const form = document.body.querySelector('.g-timer-form')!;
    expect(form.querySelectorAll('input.ui-input')).toHaveLength(0); // 无时间控件
    expect(form.textContent).toContain('触发为「每周一 08:30」');
    expect(form.querySelectorAll<HTMLTextAreaElement>('textarea.ui-textarea')[0]!.value).toBe('周报'); // 提示内容回填
    setValue(form.querySelectorAll<HTMLTextAreaElement>('textarea.ui-textarea')[1]!, 'alpha\nbeta'); // 目标
    await tick();
    buttonText(document.body, '保存')!.click();
    await settle();
    expect((savedEntries()!.entries as TimerEntry[])[0]).toEqual({ ...WEEKLY, action: { text: '周报', target: 'alpha,beta' } });
  });

  it('删除：整表写回（余下条目）；宿主拒绝时就地报错、清单不变', async () => {
    stub.global = [SYS, OWN];
    const root = mount(GlobalTimerHost, {}, {}, installRpc());
    await settle(2);
    buttonNamed(root, '删除「全局归档」')!.click();
    await settle();
    expect(savedEntries()).not.toHaveProperty('agentId');
    expect(savedEntries()!.entries).toEqual([OWN]);
    expect(root.querySelectorAll('.timer-item')).toHaveLength(1);

    stub.failSave = true;
    buttonNamed(root, '删除「巡检」')!.click();
    await settle();
    expect(root.querySelector('.g-timer-notice')?.textContent).toBe('删除失败：宿主拒绝');
    expect(root.querySelectorAll('.timer-item')).toHaveLength(1);
  });
});

describe('cr-1735 · 聚合面板 TimersPanel', () => {
  it('未选 Agent：Agent 段空态 + 添加钮禁用，头部「未选 Agent」；全局段添加钮可用并开弹窗', async () => {
    const root = mount(TimersPanel, {}, {}, installRpc());
    await settle(2);
    expect(root.querySelector('.tmp-section .timer-empty')?.textContent).toContain('在主侧边栏选择一个 Agent');
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(true);
    expect(root.querySelector('.tmp-count')?.textContent?.trim()).toBe('未选 Agent');
    expect(root.querySelectorAll('.timer-empty')[1]?.textContent).toContain('暂无全局任务'); // 全局段空态
    buttonNamed(root, '添加全局定时任务')!.click();
    await settle();
    expect(modalTitle()).toBe('新建全局任务');
    buttonText(document.body, '取消')!.click();
    await settle();
  });

  it('无 rpc：两段添加钮都禁用', async () => {
    const root = mount(TimersPanel);
    await settle(1);
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(true);
    expect(buttonNamed(root, '添加全局定时任务')!.disabled).toBe(true);
  });

  it('选中 Agent：装载条目并出统计；段头添加钮开 Agent 定时弹窗；行开关 → 脏态出保存钮（不落盘）', async () => {
    stub.agent = [{ id: 't1', enabled: true, label: '晨间简报', when: [{ kind: 'daily', at: '09:00' }], action: { text: '汇总' } }];
    const root = mount(TimersPanel, {}, {}, installRpc());
    stub.active!.value = 'a1';
    await settle();
    // 同一 RPC 面：全局段挂载即读（不带 agentId = 宿主全局 owner）；Agent 段在选中
    // Agent 后读（带 agentId）
    expect(stub.log.filter((l) => l.method === 'timer/entries').map((l) => l.params)).toEqual([{}, { agentId: 'a1' }]);
    expect(root.querySelector('.tmp-section-sub')?.textContent?.trim()).toBe('名-a1');
    expect(root.querySelector('.timer-item .timer-name-text')?.textContent?.trim()).toBe('晨间简报');
    expect(root.querySelector('.tmp-count')?.textContent?.trim()).toBe('1/1 启用');
    expect(buttonNamed(root, '添加 Agent 定时任务')!.disabled).toBe(false);
    expect(root.querySelectorAll('.tmp-section')[0]!.querySelector('.timer-empty')).toBeNull(); // Agent 段空态让位给条目
    expect(buttonText(root, '保存')).toBeUndefined(); // 无改动不出保存钮

    buttonNamed(root, '添加 Agent 定时任务')!.click();
    await settle();
    expect(modalTitle()).toBe('新增定时任务');
    buttonText(document.body, '取消')!.click();
    await settle();

    root.querySelector<HTMLInputElement>('.timer-item .ui-switch input')!.click(); // 停用 → 草稿脏
    await tick();
    expect(root.querySelector('.tmp-count')?.textContent?.trim()).toBe('0/1 启用');
    expect(buttonText(root, '保存')).not.toBeNull();
    expect(stub.log.filter((l) => l.method === 'timer/save')).toHaveLength(0); // 开关只写草稿
  });

  it('面板保存：timer/save 带 agentId 与整表草稿；保存后脏态清除', async () => {
    stub.agent = [{ id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }];
    const root = mount(TimersPanel, {}, {}, installRpc());
    stub.active!.value = 'a1';
    await settle();
    root.querySelector<HTMLInputElement>('.timer-item .ui-switch input')!.click();
    await tick();
    buttonText(root, '保存')!.click();
    await settle();
    expect(stub.log.at(-1)).toEqual({ method: 'timer/save', params: { agentId: 'a1', entries: [{ id: 't1', enabled: false, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } }] } });
    expect(buttonText(root, '保存')).toBeUndefined();
  });

  it('新建全局任务全链：必填校验 → 系统类型切换 → 保存走 timer/save（不带 agentId）', async () => {
    const root = mount(TimersPanel, {}, {}, installRpc());
    await settle(2);
    buttonNamed(root, '添加全局定时任务')!.click();
    await settle();
    expect(modalTitle()).toBe('新建全局任务');
    const form = () => document.body.querySelector('.g-timer-form')!;
    buttonText(document.body, '保存')!.click();
    await tick();
    expect(form().querySelector('.g-timer-error')?.textContent).toContain('时间格式需为 HH:mm');
    setValue(form().querySelector<HTMLInputElement>('input.ui-input')!, '02:00');
    await tick();
    buttonText(document.body, '保存')!.click();
    await tick();
    expect(form().querySelector('.g-timer-error')?.textContent).toContain('提示内容不能为空');
    expect(stub.log.filter((l) => l.method === 'timer/save')).toHaveLength(0);

    await pick(0, '数据备份（系统）'); // 类型下拉
    expect(fieldLabels(form())).toEqual(['时间', '任务类型', '机制说明', '目标 Agent']);
    expect(form().textContent).toContain('自动打包备份全部数据');
    buttonText(document.body, '保存')!.click();
    await settle();
    expect(modalTitle()).toBeUndefined();
    expect(savedEntries()).not.toHaveProperty('agentId');
    const created = (savedEntries()!.entries as TimerEntry[])[0]!;
    expect(created).toMatchObject({ enabled: true, when: [{ kind: 'daily', at: '02:00' }], action: { text: '__backup_all__', task: 'backup-all' } });
    expect(created.id).toMatch(/^g-/);
    expect(created.action).not.toHaveProperty('target');
    expect(root.querySelectorAll('.timer-item .timer-name-text')[0]!.textContent?.trim()).toBe('数据备份');

    // 新建自定义：目标多行 → 逗号拼接
    buttonNamed(root, '添加全局定时任务')!.click();
    await settle();
    setValue(form().querySelector<HTMLInputElement>('input.ui-input')!, '12:00');
    setValue(form().querySelectorAll<HTMLTextAreaElement>('textarea.ui-textarea')[0]!, '午间提醒');
    setValue(form().querySelectorAll<HTMLTextAreaElement>('textarea.ui-textarea')[1]!, 'alpha，beta\ngamma');
    await tick();
    buttonText(document.body, '保存')!.click();
    await settle();
    expect((savedEntries()!.entries as TimerEntry[])[1]!.action).toEqual({ text: '午间提醒', target: 'alpha,beta,gamma' });
  });
});
