// @vitest-environment jsdom
// ============================================================
// ac-client-ui-agents/tests/agent-settings-panel.test.ts —— Agent 设置面板
// 渲染验收（cr-1687）
//
// 列表页 / 编辑器页真 vue 渲染（项目惯例 createApp 直 mount——@vue/test-utils
// 不可用）。锁定 tag 退役后的呈现契约：行卡出人话档位徽章（不出原词
// tc-programmatic）与带来源的模型摘要；抉择组写回结构化字段（toolMode /
// levels.browser）且保留其余 levels 键；browser 行未装备时层级抉择置灰。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import AgentListPane from '../client/AgentListPane.vue';
import AgentPane from '../client/AgentPane.vue';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); });

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }

/** 挂载组件（props + 监听器合并成 h 的第二参）；返回根节点 */
function mount(component: unknown, props: Record<string, unknown>, listeners: Record<string, (...a: never[]) => void> = {}): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(component as never, { ...props, ...listeners } as never) });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

function buttons(root: ParentNode = document.body): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll('button'));
}
function btn(text: string, root: ParentNode = document.body): HTMLButtonElement | undefined {
  return buttons(root).find((b) => b.textContent?.trim() === text);
}
function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const POOLS = { llmProviders: { zai: { defaultModel: 'glm-4.6' } } };

describe('cr-1687 · 列表页（AgentListPane）', () => {
  const agents = [
    { id: 'abap-dev', name: 'ABAP 开发顾问', toolMode: 'tc-programmatic', model: 'glm-4.6', provider: 'zai', levels: { browser: 'manipulate' } },
    { id: 'plain', name: '普通助手' },
  ];

  it('行卡：人话档位徽章 + 浏览器层级 + 带来源的模型摘要；不出原词 tc-programmatic', async () => {
    const root = mount(AgentListPane, { agents, pools: POOLS });
    await tick();
    const text = root.textContent ?? '';
    expect(text).toContain('Agent 设置');
    expect(text).toContain('ABAP 开发顾问');
    expect(text).toContain('程序化');
    expect(text).toContain('浏览器 · 交互');
    expect(text).toContain('zai / glm-4.6');
    // 跟随全局默认（plain）与显式钉定（abap-dev）是两件事——来源词可辨
    expect(text).toContain('全局默认 zai / glm-4.6');
    expect(text).not.toContain('tc-programmatic');
    expect(text).not.toContain('标签'); // 搜索占位不再承诺按标签搜
  });

  it('点行卡主区进入配置（emit edit）；搜索按名称 / ID 过滤并出计数', async () => {
    const edits: string[] = [];
    const root = mount(AgentListPane, { agents, pools: POOLS }, { onEdit: (id: string) => edits.push(id) });
    await tick();
    const mains = root.querySelectorAll<HTMLButtonElement>('.as-row-main');
    expect(mains).toHaveLength(2);
    mains[0]!.click();
    expect(edits).toEqual(['abap-dev']);
    typeInto(root.querySelector<HTMLInputElement>('input')!, 'abap');
    await tick();
    expect(root.querySelectorAll('.as-row-main')).toHaveLength(1);
    expect(root.textContent).toContain('1 / 2');
  });

  it('未配置模型警示：无模型且池无连接出 warn 徽章；虚拟身份不判', async () => {
    const root = mount(AgentListPane, {
      agents: [{ id: 'x', name: '甲' }, { id: 'user', name: '我', virtual: true }],
      pools: { llmProviders: {} },
    });
    await tick();
    expect(root.querySelectorAll('.ui-badge.warn')).toHaveLength(1);
    expect(root.textContent).toContain('未配置模型');
    expect(root.textContent).toContain('虚拟');
  });

  it('装载态：首载空表不闪「暂无 Agent」的误导空态', async () => {
    const root = mount(AgentListPane, { agents: [], pools: POOLS, loading: true });
    await tick();
    expect(root.textContent).not.toContain('暂无 Agent');
    expect(root.querySelector('[role="status"]')).not.toBeNull();
  });

  it('新建：名称必填校验；提交 emit create 载荷（Modal 传送 body）', async () => {
    const created: unknown[] = [];
    const root = mount(AgentListPane, { agents, pools: POOLS }, { onCreate: (p: unknown) => created.push(p) });
    await tick();
    btn('新建 Agent', root)!.click();
    await tick();
    expect(document.body.textContent).toContain('留空则按名称自动生成');
    btn('创建')!.click();
    await tick();
    expect(document.body.textContent).toContain('请输入 Agent 名称');
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!, '新同学');
    await tick();
    btn('创建')!.click();
    await tick();
    expect(created).toEqual([{ name: '新同学' }]);
  });
});

describe('cr-1687 · 编辑器（AgentPane）', () => {
  const base = {
    agentId: 'a1',
    agents: [{ id: 'a1', name: '甲', avatar: null }, { id: 'a2', name: '乙', avatar: null }],
    rows: ['browser', 'fs-tools'],
    raw: { name: '甲', toolMode: 'tc-programmatic', levels: { browser: 'observe', collab: 'admin' } },
    effective: { name: '甲' },
    sysContent: '', sysEnabled: false, agentContent: '', agentEnabled: false,
    timers: [],
    llmSchemas: {},
    pools: { llmProviders: {} },
  };

  function mountEditor(overrides: Record<string, unknown> = {}, listeners: Record<string, (...a: never[]) => void> = {}) {
    const updates: Array<Record<string, unknown>> = [];
    const root = mount(AgentPane, { ...base, ...overrides }, {
      'onUpdate:raw': (v: Record<string, unknown>) => { updates.push(v); },
      ...listeners,
    });
    return { root, updates };
  }

  it('页头身份 + 四页签；基本信息出抉择组与选中档说明；上下切换启闭正确', async () => {
    const { root } = mountEditor();
    await tick();
    const text = root.textContent ?? '';
    expect(text).toContain('a1');
    for (const t of ['基本信息', '人格', '模型', '定时任务']) expect(btn(t, root), t).toBeDefined();
    expect(text).toContain('工具调用模式');
    expect(text).toContain('run_code');
    expect(text).toContain('浏览器层级');
    expect(root.querySelectorAll('.ui-seg-btn.on')).toHaveLength(2);
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="上一个 Agent"]')!.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="下一个 Agent"]')!.disabled).toBe(false);
  });

  it('工具调用模式抉择写回 toolMode；缺省档写 null（清键）', async () => {
    const { root, updates } = mountEditor();
    await tick();
    btn('无工具', root)!.click();
    expect(updates.at(-1)).toMatchObject({ toolMode: 'tc-none' });
    btn('标准', root)!.click();
    expect(updates.at(-1)).toMatchObject({ toolMode: null });
  });

  it('浏览器层级写回 levels.browser 并保留其余档位键；关闭删键（无余键 = null）', async () => {
    const first = mountEditor();
    await tick();
    btn('注入', first.root)!.click();
    expect(first.updates.at(-1)?.levels).toEqual({ browser: 'inject', collab: 'admin' });
    btn('关闭', first.root)!.click();
    expect(first.updates.at(-1)?.levels).toEqual({ collab: 'admin' });
    const bare = mountEditor({ raw: { name: '甲', levels: { browser: 'observe' } } });
    await tick();
    btn('关闭', bare.root)!.click();
    expect(bare.updates.at(-1)?.levels).toBeNull();
  });

  it('browser 行未装备：层级抉择置灰 + 去向说明（不给选了不生效的空操作）', async () => {
    const { root, updates } = mountEditor({ rows: ['fs-tools'] });
    await tick();
    expect(root.textContent).toContain('browser 行未装备');
    expect(Array.from(root.querySelectorAll<HTMLButtonElement>('.ui-seg-btn')).filter((b) => b.disabled)).toHaveLength(4);
    btn('注入', root)!.click();
    expect(updates).toHaveLength(0);
  });

  it('人格页签：双文档开关（未启用不出代码域；开启即 emit）', async () => {
    const enabled: boolean[] = [];
    const { root } = mountEditor({}, { 'onUpdate:agentEnabled': (v: boolean) => enabled.push(v) });
    await tick();
    btn('人格', root)!.click();
    await tick();
    expect(root.textContent).toContain('AGENTS.md');
    expect(root.textContent).toContain('SYSTEM.md');
    expect(root.querySelector('textarea')).toBeNull();
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await tick();
    expect(enabled).toEqual([true]);
  });

  it('名称输入写回 raw.name（其余字段原样随行）', async () => {
    const { root, updates } = mountEditor();
    await tick();
    typeInto(root.querySelector<HTMLInputElement>('input[placeholder="输入 Agent 名称"]')!, '新名字');
    expect(updates.at(-1)).toMatchObject({ name: '新名字', toolMode: 'tc-programmatic' });
  });
});
