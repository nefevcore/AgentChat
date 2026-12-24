// @vitest-environment jsdom
// ============================================================
// ac-client-ui-agents/tests/agent-settings-panel.test.ts —— Agent 设置面板
// 渲染验收（cr-1687 建立；cr-1700 改「清单 + 表单」单屏双栏）
//
// 清单列 / 新建弹窗 / 表单列真 vue 渲染（项目惯例 createApp 直 mount——
// @vue/test-utils 不可用）+ 宿主编排（选中 / 守护 / 撤销 / 删除 / 新建；
// runtime 经 setClientRuntime 注入 rpc 桩，布局 store 以模块桩代——不引 pinia）。
// 锁定 cr-1700 的形态契约：清单行只陈述身份；表单分区同屏纵排、无页签；
// 撤销 / 保存常驻表单头；定时任务并入统一保存（本区无保存钮）。
// cr-1720：名称与头像并入表单头（名称是标题样式的输入框，头像带换图徽章）；
// 字段行左右布局（短控件行装紧凑组）；模型区收敛为「模型」+「思考强度」两行
// （其余字段仅存量覆盖保显）；删除入口在清单行（表单无页脚）。
// cr-1721：表单头不出「移除头像」钮；cr-1722：模型行 = 单下拉按连接分组
// （连接 × 模型双下拉合并）；cr-1723：两处新建弹窗的模型选择同样合并单下拉。
// cr-1725：新建弹窗改平铺表单（FieldGroup flat——组不自框；字段说明不常驻，提示进
// 标签 / 占位符）。
// cr-1726：新建弹窗是两处入口的唯一实现并自管提交（agents/create / 忙态守卫 / 失败
// 不关窗）——聊天名册（AgentList）内联表单退役，经源码对拍锁定。
// cr-1730：「基本信息」+「模型」合并为「默认会话设置」分区（行序同全局同名节），补
//「工具审批」行；cr-1760：审批行改按声明渲染（raw.units['permission-gate']）+ 增「行配置」
// 分区（已装备行的声明单元字段——草稿通道 raw.units，与全局设置同一份声明）。
// cr-1732：增「沙箱」分区（允许路径——raw.security.allowedPaths 的胶囊清单编辑：添加 /
// 移除 / 恢复默认；多行控件不并排）。
// cr-1734：定时任务分区的条目清单改 kit 扁平行（名称 + 摘要，不装字段组）+ 分区尾注。
// cr-1777：分区序改为 人格 → 默认会话设置 → 沙箱 → 定时任务 → 行配置 → 插件分区
//（静态在前、随装备 / 安装变化的动态分区殿后）。

// 承 cr-1687：抉择组写回结构化字段（toolMode / levels.browser）且保留其余
// levels 键；browser 行未装备时层级抉择置灰。
// ============================================================
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { resetClientRuntime, setClientRuntime } from 'ac-client-runtime';
import { initSettingsTabs, registerModelRefSource } from 'ac-client-ui-settings/client/api';
import AgentSettingsHost from '../client/AgentSettingsHost.vue';
import AgentListPane from '../client/AgentListPane.vue';
// cr-1803：清单列 / 搜索 / 开合归 ui-settings 双栏节壳——本组用例挂「壳 + Agent 行插槽」
import { SettingsListFormLayout } from 'ac-client-ui-settings/client/api';
import AgentCreateDialog from '../client/AgentCreateDialog.vue';
import AgentPane from '../client/AgentPane.vue';
import type { ModelPools } from '../client/modelSummary.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

/** 布局 store 桩：宿主经 uiStore 读面板可见性 / 定位目标、发布 dirty——本包不
 *  依赖 pinia，用模块桩代之（用例直接改字段模拟入口定位） */
const ui = vi.hoisted(() => ({ globalSettingsVisible: false, settingsAgentTarget: '', agentEditorDirty: false }));
vi.mock('ac-client-ui-layout/client/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useUiStore: () => ui,
}));

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const off of unmounts.splice(0)) off();
  resetClientRuntime();
  ui.globalSettingsVisible = false;
  ui.settingsAgentTarget = '';
  ui.agentEditorDirty = false;
});

async function tick(n = 4): Promise<void> { for (let i = 0; i < n; i++) await nextTick(); }
/** 等异步编排落定（RPC 桩在微任务内落定；跨多拍） */
async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) { await new Promise<void>((r) => setTimeout(r, 10)); await tick(); }
}

type Handler = (type: string, args: unknown[]) => void;

/** runtime 桩：rpc 按 method 路由到预置载荷（未知方法回空载荷——元数据类调用
 *  容忍；函数形态接 params），slots 供插件分区解析（agent-pane:tab） */
function installRuntime(opts: { routes?: Record<string, unknown>; tabs?: unknown[] } = {}) {
  const log: Array<{ method: string; params: unknown }> = [];
  const handlers: Handler[] = [];
  const routes = opts.routes ?? {};
  const rpc = {
    call: async (method: string, params?: Record<string, unknown>) => {
      log.push({ method, params });
      const hit = routes[method];
      if (hit === undefined) return {};
      if (hit instanceof Error) throw hit;
      return typeof hit === 'function' ? (hit as (p: Record<string, unknown>) => unknown)(params ?? {}) : hit;
    },
    onEvent: (h: Handler) => { handlers.push(h); return () => undefined; },
    onOpen: () => () => undefined,
    onClose: () => () => undefined,
    onEpoch: () => () => undefined,
  };
  const slots = {
    entries: (key: string) => (key === 'agent-pane:tab' ? opts.tabs ?? [] : []),
    version: () => 0,
  };
  // 页签解析面（extensionTabs）的缓存失效轴 = slots/changed 版本计数——安装后
  // bump 一次，computed 重读桩（同 use-agent-settings.test）
  const slotHandlers: Array<(key: string) => void> = [];
  const ctx = { rpc, slots, on: (_event: 'slots/changed', cb: (key: string) => void) => { slotHandlers.push(cb); return () => undefined; } };
  setClientRuntime(ctx as never);
  initSettingsTabs(ctx as never);
  for (const h of slotHandlers) h('agent-pane:tab');
  return { log, calls: () => log.map((l) => l.method), routes };
}

/** 挂载组件（props + 监听器合并成 h 的第二参）；返回根节点 */
// 监听器 = 任意签名的回调（cr-1907）：参数位 never[] 会把回调入参钉成 never——内部转发
// id 时类型不过；unknown[] 则反过来要求回调接受任意参数（具名签名不兼容）
function mount(component: unknown, props: Record<string, unknown>, listeners: Record<string, (...a: any[]) => any> = {}): HTMLElement {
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

describe('cr-1700 · 清单列（SettingsListFormLayout 壳 + AgentListPane 行渲染；cr-1803 上移）', () => {
  const agents = [
    { id: 'abap-dev', name: 'ABAP 开发顾问', toolMode: 'tc-programmatic', model: 'glm-4.6', provider: 'zai', levels: { browser: 'manipulate' } },
    { id: 'plain', name: '普通助手' },
  ];

  /** 壳 + 行插槽挂载（宿主 AgentSettingsHost 的形态——此处不带表单体，只验清单列） */
  // pools 按组件 prop 的真实类型（ModelPools）标注——不借用 const POOLS 的推导窄类型
  //（`{ zai: … }` 形状把连接清单钉死：传空池 / 增连接的用例类型不过，cr-1907）
  function mountList(listAgents: typeof agents, pools: ModelPools, activeId: string, listeners: Record<string, (...a: any[]) => any> = {}): HTMLElement {
    const wrap = {
      render: () => h(SettingsListFormLayout as never, {
        items: listAgents.map((a) => ({ id: a.id, searchText: `${a.name || a.id} ${a.id}`, pickerLabel: `${a.name || a.id} · ${a.id}` })),
        activeId,
        searchPlaceholder: '搜索 Agent',
        itemNoun: 'Agent',
        hasSelection: true,
        onSelect: (id: string) => listeners.onSelect?.(id),
      }, {
        row: ({ item, active }: { item: { id: string }; active: boolean }) => h(AgentListPane as never, {
          agent: listAgents.find((a) => a.id === item.id)!,
          pools,
          active,
          onSelect: (id: string) => listeners.onSelect?.(id),
          onDelete: (id: string) => listeners.onDelete?.(id),
        }),
      }),
    };
    return mount(wrap, {});
  }

  it('行只陈述身份（名称 / ID）：档位徽章 / 模型摘要随列表页形态退役；选中位高亮', async () => {
    const selects: string[] = [];
    const root = mountList(agents, POOLS, 'abap-dev', { onSelect: (id: string) => selects.push(id) });
    await tick();
    const text = root.textContent ?? '';
    expect(text).toContain('ABAP 开发顾问');
    expect(text).toContain('abap-dev');
    expect(text).toContain('2 个 Agent');
    for (const gone of ['程序化', '浏览器 · 交互', 'glm-4.6', '标签']) expect(text).not.toContain(gone);
    const rows = root.querySelectorAll<HTMLButtonElement>('.as-row-main');
    expect(rows).toHaveLength(2);
    // 选中态落在行底座（底色 + 删除钮常显），主区持 aria-current
    expect(rows[0]!.closest('.slf-row')?.classList.contains('is-selected')).toBe(true); // 底座归壳（cr-1803）
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
    expect(rows[1]!.getAttribute('aria-current')).toBeNull();
    rows[1]!.click();
    expect(selects).toEqual(['plain']);
  });

  it('行内删除（cr-1720）：删除钮在主区外——点击 emit delete 且不触发选中；只有选中行的钮进 Tab 序', async () => {
    const selects: string[] = [];
    const deletes: string[] = [];
    const root = mountList(agents, POOLS, 'abap-dev', {
      onSelect: (id: string) => selects.push(id),
      onDelete: (id: string) => deletes.push(id),
    });
    await tick();
    const dels = root.querySelectorAll<HTMLButtonElement>('.as-row-del');
    expect(dels).toHaveLength(2);
    expect(dels[0]!.getAttribute('aria-label')).toBe('删除「ABAP 开发顾问」');
    expect(dels[0]!.hasAttribute('tabindex')).toBe(false); // 选中行：键盘可达
    expect(dels[1]!.getAttribute('tabindex')).toBe('-1'); // 未选中行：悬停可点，不占 Tab 序
    dels[1]!.click();
    expect(deletes).toEqual(['plain']);
    expect(selects).toEqual([]);
    // 主区仍是 button（键盘可达）；删除钮不在其内（button 不可嵌套）
    expect(dels[0]!.closest('.as-row-main')).toBeNull();
  });

  it('搜索按名称 / ID 过滤，脚注出计数；无匹配有提示', async () => {
    const root = mountList(agents, POOLS, '');
    await tick();
    typeInto(root.querySelector<HTMLInputElement>('input')!, 'abap');
    await tick();
    expect(root.querySelectorAll('.slf-row')).toHaveLength(1);
    expect(root.textContent).toContain('1 / 2 个');
    typeInto(root.querySelector<HTMLInputElement>('input')!, 'zzz');
    await tick();
    expect(root.querySelectorAll('.slf-row')).toHaveLength(0);
    expect(root.textContent).toContain('无匹配的 Agent');
  });

  it('滚动条显隐归 kit 全站委托（cr-1773）：面板不再自接线（cr-1720 的本地 scrollReveal 退役）', async () => {
    const root = mountList(agents, POOLS, '');
    await tick();
    const scroller = root.querySelector<HTMLElement>('.slf-list-rows')!;
    scroller.dispatchEvent(new MouseEvent('mouseenter'));
    await tick();
    expect(scroller.classList.contains('sb-on')).toBe(false);
    // 滚动条槽位（cr-1808）：表单体（滚动面）右内边距 = kit 细滚动条槽 6 + 留白 6——卡片描边不与条重叠
    expect(readFileSync(join(here, '../client/../../ac-client-ui-settings/client/settingsForm.css'), 'utf8')).toContain('overflow-y: auto; padding-right: 12px;');
    for (const f of ['AgentListPane.vue', 'AgentPane.vue', 'AgentList.vue', '../../ac-client-ui-settings/client/settingsListForm.css', '../../ac-client-ui-settings/client/settingsForm.css']) {
      expect(readFileSync(join(here, '../client', f), 'utf8'), f).not.toMatch(/scrollReveal|classList\.\w+\(['"]is-on|scroll-visible|sb-reveal|scrollbar-(width|color)\s*:/);
    }
  });

  it('未配置模型提示：无模型且池无连接出 warn 徽章；虚拟身份不判', async () => {

    const root = mountList([{ id: 'x', name: '甲' }, { id: 'user', name: '我', virtual: true }] as typeof agents, { llmProviders: {} }, '');
    await tick();
    expect(root.querySelectorAll('.ui-badge.warn')).toHaveLength(1);
    expect(root.textContent).toContain('未配置模型');
  });
});

describe('cr-1700 · 新建弹窗（AgentCreateDialog）', () => {
  it('名称与 ID 至少填一项（拦截在前不发请求）；提交走 agents/create，成功 emit created（服务端派生 id）并关闭（Modal 传送 body）', async () => {
    const rt = installRuntime({ routes: { 'agents/create': { config: { id: 'server-derived' } } } });
    const created: string[] = [];
    let closed = 0;
    mount(AgentCreateDialog, { visible: true }, { onCreated: (id: string) => created.push(id), onClose: () => { closed++; } });
    await tick();
    // cr-1725：平铺表单——组不自框；字段说明不常驻，「留空自动生成」进占位符（空值态可见）
    expect(document.body.querySelector('.ui-field-group')?.classList.contains('is-flat')).toBe(true);
    expect(document.body.querySelector('.ui-field-label-desc')).toBeNull();
    expect(document.body.querySelector('input[placeholder="留空则按名称自动生成"]')).not.toBeNull();

    btn('创建')!.click();
    await tick();
    expect(document.body.textContent).toContain('名称与 ID 至少填一项'); // cr-1727：字段皆可省，但至少一项
    expect(rt.calls()).not.toContain('agents/create'); // 校验拦截在前，不发请求
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!, '新同学');
    await tick();
    btn('创建')!.click();
    await settle();
    expect(rt.log.filter((l) => l.method === 'agents/create').map((l) => l.params)).toEqual([{ config: { name: '新同学' } }]);
    expect(created).toEqual(['server-derived']);
    expect(closed).toBe(1);
  });

  it('名称可省（cr-1727）：只填 ID → 载荷只带 id（服务端不派生），回执照常', async () => {
    const rt = installRuntime({ routes: { 'agents/create': { config: { id: 'manual-id' } } } });
    const created: string[] = [];
    mount(AgentCreateDialog, { visible: true }, { onCreated: (id: string) => created.push(id) });
    await tick();
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="留空则按名称自动生成"]')!, 'manual-id');
    await tick();
    btn('创建')!.click();
    await settle();
    expect(rt.log.filter((l) => l.method === 'agents/create').map((l) => l.params)).toEqual([{ config: { id: 'manual-id' } }]);
    expect(created).toEqual(['manual-id']);
  });

  it('提交自管（cr-1726）：在途重复提交只发一次 agents/create（回车路径不经创建钮的禁用态）', async () => {
    let release: () => void = () => undefined;
    const rt = installRuntime({ routes: {
      'agents/create': () => new Promise<unknown>((resolve) => { release = () => resolve({ config: { id: 'async-id' } }); }),
    } });
    const created: string[] = [];
    let closed = 0;
    mount(AgentCreateDialog, { visible: true }, { onCreated: (id: string) => created.push(id), onClose: () => { closed++; } });
    await tick();
    const name = document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!;
    typeInto(name, '新同学');
    await tick();
    const enter = () => name.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    enter();
    await tick();
    expect(btn('创建')!.disabled).toBe(true); // 在途：创建钮忙态
    enter(); // 在途再提交
    await tick();
    expect(rt.calls().filter((m) => m === 'agents/create')).toHaveLength(1);
    expect(closed).toBe(0);
    release();
    await settle();
    expect(created).toEqual(['async-id']);
    expect(closed).toBe(1);
  });

  it('失败不关窗（cr-1726）：agents/create 被拒（如重名）→ 错误就地呈现、输入保留、不 emit created、忙态回落可重试', async () => {
    // cr-1727：重名由服务端写面闸裁决（单源）——弹窗只负责就地呈现
    installRuntime({ routes: { 'agents/create': new Error('名称「新同学」已被 Agent「old」使用——名称须唯一') } });
    const created: string[] = [];
    let closed = 0;
    mount(AgentCreateDialog, { visible: true }, { onCreated: (id: string) => created.push(id), onClose: () => { closed++; } });
    await tick();
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="留空则按名称自动生成"]')!, 'dup');
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!, '新同学');
    await tick();
    btn('创建')!.click();
    await settle();
    expect(document.body.textContent).toContain('创建失败: 名称「新同学」已被 Agent「old」使用——名称须唯一');
    expect(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!.value).toBe('新同学');
    expect(created).toEqual([]);
    expect(closed).toBe(0);
    expect(btn('创建')!.hasAttribute('aria-busy')).toBe(false);
  });

  it('模型单下拉（cr-1723）：只有「模型」一行、按连接分组；选择写进创建载荷的三种形态', async () => {
    const rt = installRuntime({ routes: {
      'config/get': { config: { llmProviders: {
        zai: { defaultModel: 'glm-4.6', models: ['glm-4.6', 'glm-5'] },
        gw: { models: ['g-1'] },
      } } },
    } });
    mount(AgentCreateDialog, { visible: true });
    await settle();
    expect(Array.from(document.body.querySelectorAll('.ui-field-label-name'), (t) => t.textContent?.trim())).toEqual(['名称', 'ID（可选）', '模型']);
    expect(document.body.querySelectorAll('.ui-sel')).toHaveLength(1); // 无「连接」下拉
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!, '新同学');
    /** 弹层 Teleport 到 body：开（已开则复用）/ 关；选中即关 */
    const menuOf = () => document.body.querySelector<HTMLElement>('.ui-sel-menu');
    const toggle = async () => { document.body.querySelector<HTMLButtonElement>('.ui-sel-trigger')!.click(); await settle(); };
    const open = async () => { if (!menuOf()) await toggle(); return menuOf()!; };
    const menu = await open();
    expect(Array.from(menu.querySelectorAll('.ui-dd-group'), (g) => g.textContent?.trim())).toEqual(['zai', 'gw']);
    // 选项全文读 body（cr-1999：池模型选项 prefix 连接@ 与模型名分段，.ui-dd-opt-name 只含主段）
    expect(Array.from(menu.querySelectorAll('.ui-dd-opt-body'), (b) => b.textContent?.trim())).toEqual([
      '默认（全局默认模型）', 'zai@glm-4.6（连接默认）', 'zai@glm-4.6', 'zai@glm-5', 'gw@g-1（连接默认）', 'gw@g-1',
    ]);
    await toggle(); // 关（未选）
    const picks = [
      ['zai@glm-4.6（连接默认）', { name: '新同学', provider: 'zai' }], // 跟随该连接默认模型（引用）
      ['zai@glm-5', { name: '新同学', provider: 'zai', model: 'glm-5' }], // 钉死
      ['默认（全局默认模型）', { name: '新同学' }], // 不指定
    ] as const;
    for (const [label, expected] of picks) {
      const m = await open();
      Array.from(m.querySelectorAll<HTMLButtonElement>('.ui-dd-opt')).find((b) => b.textContent?.trim() === label)!.click();
      await settle();
      expect(menuOf()).toBeNull(); // 选中即关
      btn('创建')!.click();
      await settle();
      // 载荷经 rosterApi.createAgent 落成 agents/create 的 config（provider / model 双字段）
      expect(rt.log.filter((l) => l.method === 'agents/create').map((l) => (l.params as { config: unknown }).config).at(-1)).toEqual(expected);
    }
  });

  it('两处入口共用一件（cr-1726）：聊天名册（AgentList）不再内联新建表单——挂 AgentCreateDialog，创建成功重拉名册（源码对拍——该件依赖五个 store，不整挂）', () => {
    const src = readFileSync(join(here, '../client/AgentList.vue'), 'utf-8');
    expect(src).toContain("import AgentCreateDialog from './AgentCreateDialog.vue';");
    expect(src).toContain('<AgentCreateDialog :visible="showAddDialog" @close="showAddDialog = false" @created="onAgentCreated" />');
    expect(src).toContain('function onAgentCreated() { roster.requestAgents(); }');
    for (const gone of ['<Modal', '<FieldRow', 'newAgentId', 'newAgentName', 'selModel', 'dialogModelOptions', 'apiCreateAgent', 'modelPickerPayload', 'useModelPicker', 'loadPoolModelCache']) {
      expect(src).not.toContain(gone);
    }
  });
});

describe('cr-1700 / cr-1687 · 表单列（AgentPane）', () => {
  const base = {
    agentId: 'a1',
    agents: [{ id: 'a1', name: '甲', avatar: null }, { id: 'a2', name: '乙', avatar: null }],
    rows: ['browser', 'fs-tools', 'shell-tools'],
    raw: { name: '甲', toolMode: 'tc-programmatic', levels: { browser: 'observe', collab: 'admin' } },
    effective: { name: '甲' },
    sysContent: '', sysEnabled: false, agentContent: '', agentEnabled: false,
    timers: [],
    llmSchemas: {
      zai: [
        { key: 'model', label: '模型 ID', type: 'string', description: '' },
        { key: 'reasoning_effort', label: '推理力度', type: 'string', description: '' },
        { key: 'temperature', label: '温度', type: 'number', description: '' },
      ],
    },
    pools: { llmProviders: {} },
    // 声明单元组（cr-1760）：审批行 + 「行配置」分区（shell-tools 在 rows 内 → 列出）
    schemaUnits: [
      { unit: 'permission-gate', label: '权限审批', owner: 'ac-permission-gate', fields: [{ name: 'onAsk', label: '工具审批', type: 'string', enum: ['allow', 'allow-full', 'ask', 'deny'], enumLabels: { allow: '沙箱内自动放行', 'allow-full': '全权放行（慎用）', ask: '每次询问', deny: '一律拒绝' }, default: 'ask', description: '审批处置', agentDescription: '对本 Agent 的处置。' }] },
      { unit: 'shell-tools', label: '命令执行', owner: 'ac-shell-tools', fields: [
        { name: 'defaultTimeout', label: '命令缺省超时（毫秒）', type: 'number', min: 0, step: 1000, default: 30000, description: '未传 timeout 时的缺省' },
        { name: 'enabled', label: '启用命令执行', type: 'boolean', default: true, description: '行为门控' },
        { name: 'timeoutAction', label: '超时处置', type: 'string', enum: ['handoff', 'kill'], enumLabels: { handoff: '转后台继续（推荐）', kill: '终止进程' }, default: 'handoff', description: '超时后的处置' },
      ] },
      { unit: 'memory', label: '记忆时间线', owner: 'ac-memory', fields: [{ name: 'maxTokens', label: '注入 token 预算', type: 'number', min: 0, step: 1000, default: 2000 }] },
    ],
    globalSettings: { 'permission-gate': { onAsk: 'allow' } },
  };

  function mountEditor(overrides: Record<string, unknown> = {}, listeners: Record<string, (...a: any[]) => any> = {}) {
    const updates: Array<Record<string, unknown>> = [];
    const root = mount(AgentPane, { ...base, ...overrides }, {
      'onUpdate:raw': (v: Record<string, unknown>) => { updates.push(v); },
      ...listeners,
    });
    return { root, updates };
  }
  /** 表单头的名称输入（cr-1720：标题样式的输入框；value = 草稿名，空 = 回落显示 ID） */
  const nameField = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.as-form-name')!;
  /** 分区的字段行（按行标文字找——模型 / 思考强度等） */
  const rowOf = (root: HTMLElement, label: string) => Array.from(root.querySelectorAll('.ui-field'))
    .find((r) => r.querySelector('.ui-field-label-name')?.textContent?.trim() === label)!;
  /** 「默认会话设置」分区（cr-1730：基本信息 + 模型合并）内的行标，按渲染序 */
  const sectionLabels = (root: HTMLElement) => {
    const section = Array.from(root.querySelectorAll('.as-sec'))
      .find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '默认会话设置')!;
    return Array.from(section.querySelectorAll('.ui-field-label-name'), (t) => t.textContent?.trim());
  };
  /** 打开某字段行里的下拉（kit Select 弹层 Teleport 到 body） */
  async function openSelect(root: HTMLElement, label: string): Promise<HTMLElement> {
    rowOf(root, label).querySelector<HTMLButtonElement>('.ui-sel-trigger')!.click();
    await settle();
    return document.body.querySelector<HTMLElement>('.ui-sel-menu')!;
  }
  const optionNamed = (menu: HTMLElement, name: string) => Array.from(menu.querySelectorAll<HTMLButtonElement>('.ui-dd-opt'))
    .find((b) => b.textContent?.trim() === name)!;
  // 选项全文（cr-1999：池模型选项分段——prefix 连接@ 与模型名是两个 span，.ui-dd-opt-name 只含主段；读 body 得全文）
  const optionNames = (menu: HTMLElement) => Array.from(menu.querySelectorAll('.ui-dd-opt-body'), (b) => b.textContent?.trim());

  it('分区单页纵排、无页签；表单头出身份（名称可编辑 + 换图入口）与常驻撤销 / 保存（无未保存更改时禁用）；表单无删除入口', async () => {
    const events: string[] = [];
    const { root } = mountEditor({}, { onRevert: () => events.push('revert'), onSave: () => events.push('save') });
    await tick();
    expect(root.querySelectorAll('.ui-tab')).toHaveLength(0);
    // 分区序（cr-1777）：人格置顶；静态分区在前，声明单元（cr-1760，在场 = rows 含 shell-tools；
    // cr-1862 一单元一分区）随装备变化 → 宿主自有分区的末位
    expect(Array.from(root.querySelectorAll('.as-sec-title'), (t) => t.textContent?.trim())).toEqual(['人格', '默认会话设置', '沙箱', '定时任务', '命令执行']);
    // 顶部锚点索引（cr-1785；cr-1786 扁平化）：清单 = 在场分区 + 行配置各单元（子级项紧随「行配置」）；
    // 顶部 = 首项高亮
    expect(Array.from(root.querySelectorAll('.ap-sec-index .ap-sec-tab'), (c) => c.textContent?.trim()))
      .toEqual(['人格', '默认会话设置', '沙箱', '定时任务', '命令执行']);
    // 声明单元与手写分区平级（cr-1787）：无子级类；首个单元前一道竖线（以下来自装备行）
    expect(root.querySelector('.ap-sec-index .is-sub')).toBeNull();
    const sep = root.querySelector('.ap-sec-index .ap-sec-index-sep')!;
    expect(sep.nextElementSibling?.textContent?.trim()).toBe('命令执行');
    expect(root.querySelector('.ap-sec-index .ap-sec-tab.is-active')?.textContent?.trim()).toBe('人格');
    expect(nameField(root)?.value).toBe('甲');
    expect(root.querySelector('.as-form-sub')?.textContent).toContain('a1');
    expect(root.querySelector('button[aria-label="更换头像"]')).not.toBeNull(); // 头像 = 换图入口（编辑徽章引导）
    expect(root.querySelector('.as-form-foot, .as-row-del')).toBeNull(); // 删除入口不在此（在清单行）
    // 上下切换 / 返回随切页形态退役
    expect(root.querySelector('button[aria-label="上一个 Agent"]')).toBeNull();
    expect(btn('返回', root)).toBeUndefined();
    const revert = btn('撤销更改', root)!;
    const save = btn('保存配置', root)!;
    expect(revert.disabled).toBe(true);
    expect(save.disabled).toBe(true);
    revert.click();
    save.click();
    expect(events).toEqual([]);
  });

  it('有未保存更改：撤销 / 保存启用并 emit', async () => {
    const events: string[] = [];
    const { root } = mountEditor({ dirty: true }, { onRevert: () => events.push('revert'), onSave: () => events.push('save') });
    await tick();
    btn('撤销更改', root)!.click();
    btn('保存配置', root)!.click();
    expect(events).toEqual(['revert', 'save']);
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

  it('browser 行未装备：收成单行提示，不出层级抉择组（cr-1719——行未装备 = 无 browser 工具）', async () => {
    const { root, updates } = mountEditor({ rows: ['fs-tools'] });
    await tick();
    expect(root.textContent).toContain('未装备 browser 行');
    expect(btn('注入', root)).toBeUndefined();
    expect(root.textContent).not.toContain('browser 行未装备');
    expect(updates).toHaveLength(0);
  });

  it('人格分区（cr-1779）：开关行 + 入口条——未启用无入口条、无代码域；开启即 emit 并出入口条；点入口条开弹窗（Teleport 到 body），弹窗内编辑写回草稿、关闭保留草稿', async () => {
    const enabled: boolean[] = [];
    const contents: string[] = [];
    const { root } = mountEditor({}, { 'onUpdate:agentEnabled': (v: boolean) => enabled.push(v), 'onUpdate:agentContent': (v: string) => contents.push(v) });
    await tick();
    expect(root.textContent).toContain('AGENTS.md');
    expect(root.textContent).toContain('SYSTEM.md');
    expect(root.querySelector('textarea')).toBeNull(); // 就地代码域退役
    expect(root.querySelector('.ap-doc-entry')).toBeNull(); // 未启用无入口
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await tick();
    expect(enabled).toEqual([true]);
    // props 未变（emit 只记录）——入口条随 props.agentEnabled 出现，另挂一个启用态实例
    //（卸载归 afterEach 的 unmounts 清单）
    const r2 = mountEditor({ agentEnabled: true, agentContent: '# 人格设定\n资深 SAP ABAP 开发工程师' }, { 'onUpdate:agentContent': (v: string) => contents.push(v) });
    const root2 = r2.root;
    await tick();
    const entry = root2.querySelector<HTMLButtonElement>('.ap-doc-entry')!;
    expect(entry.textContent).toContain('人格设定'); // 预览 = 首个非空行（去标题井号）
    expect(entry.textContent).toContain('2 行');
    // 入口条在所属行内（cr-1783）：AGENTS.md 的入口条在 AGENTS.md 行里、SYSTEM.md 行之前——不被另一文档隔开
    const agentsRow = rowOf(root2, 'AGENTS.md');
    expect(agentsRow.contains(entry)).toBe(true);
    const rows = Array.from(root2.querySelectorAll('.ui-field'));
    expect(rows.indexOf(agentsRow)).toBeLessThan(rows.findIndex((r) => r.querySelector('.ui-field-label-name')?.textContent?.trim() === 'SYSTEM.md'));
    expect(root2.querySelector('textarea')).toBeNull(); // 分区内不出代码域
    entry.click();
    await tick();
    const area = document.body.querySelector<HTMLTextAreaElement>('.ui-modal textarea')!;
    expect(area).not.toBeNull();
    expect(area.value).toContain('资深 SAP ABAP 开发工程师');
    area.value = '# 人格设定\n改过的内容';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    expect(contents.at(-1)).toBe('# 人格设定\n改过的内容');
    document.body.querySelector<HTMLButtonElement>('.ui-modal-close')!.click();
    await settle(); // 关闭走 Transition 离场——等 DOM 真正移除
    expect(document.body.querySelector('.ui-modal')).toBeNull();
  });


  it('名称在表单头：输入写回 raw.name（其余字段原样随行）；清空时回落显示 ID（占位）', async () => {
    const { root, updates } = mountEditor();
    await tick();
    const field = nameField(root);
    expect(field.getAttribute('aria-label')).toBe('Agent 名称');
    expect(field.placeholder).toBe('a1');
    typeInto(field, '新名字');
    expect(updates.at(-1)).toMatchObject({ name: '新名字', toolMode: 'tc-programmatic' });
  });


  it('字段行左右布局（cr-1720）：短控件行标 short-control 且装紧凑组；多行文本行不并排；声明单元分区内字段同规格（cr-1779）', async () => {
    const { root } = mountEditor();
    await tick();
    expect(root.querySelector('.ui-field-group.is-compact')).not.toBeNull();
    const sectionOf = (title: string) => Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === title) as HTMLElement;
    const shortLabels = (scope: HTMLElement) => Array.from(scope.querySelectorAll('.ui-field.is-short .ui-field-label-name'), (t) => t.textContent?.trim());
    // 默认会话设置分区的短控件行序（同全局同名节）
    expect(shortLabels(sectionOf('默认会话设置'))).toEqual(['模型', '思考强度', '工具调用模式', '浏览器层级', '工具审批']);
    // 声明单元分区（cr-1779 字段恒展开；cr-1862 单元各成分区）：同 short-control 规格，装在渲染器
    // 自框的紧凑组内（非 flat——卡片在节头下），一节一组
    const unit = sectionOf('命令执行');
    expect(unit.querySelectorAll('.ui-field-group')).toHaveLength(1);
    const unitGroup = unit.querySelector('.ui-field-group')!;
    expect(unitGroup.classList.contains('is-compact')).toBe(true);
    expect(unitGroup.classList.contains('is-flat')).toBe(false);
    expect(shortLabels(unit)).toEqual(['命令缺省超时（毫秒）', '超时处置']);
    // 人格开关行：复选框不是短控件，不在紧凑组内
    for (const label of ['AGENTS.md', 'SYSTEM.md']) {
      const row = Array.from(root.querySelectorAll('.ui-field')).find((r) => r.querySelector('.ui-field-label-name')?.textContent?.trim() === label)!;
      expect(row.classList.contains('is-short')).toBe(false);
      expect(row.closest('.ui-field-group')?.classList.contains('is-compact')).toBe(false);
    }
  });


  it('默认会话设置（cr-1730）：基本信息与模型合并为一个分区，行序同全局「默认会话设置」；尾注说明与全局同名节的分工', async () => {
    const { root } = mountEditor();
    await tick();
    expect(sectionLabels(root)).toEqual(['模型', '思考强度', '工具调用模式', '浏览器层级', '工具审批']);
    const section = Array.from(root.querySelectorAll('.as-sec'))
      .find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '默认会话设置')!;
    expect(section.querySelectorAll('.ui-field-group')).toHaveLength(1); // 同一个紧凑组（模型行不再单独成区）
    expect(section.querySelector('.as-anno')?.textContent).toContain('新会话的初值在全局设置的「默认会话设置」另设');
    // browser 行未装备：层级行仍在（收成单行提示），不影响其余行
    const bare = mountEditor({ rows: ['fs-tools'] });
    await tick();
    expect(sectionLabels(bare.root)).toEqual(['模型', '思考强度', '工具调用模式', '浏览器层级', '工具审批']);
  });

  it('工具审批（cr-1730 立行；cr-1760 声明渲染）：未设置 = 跟随全局（无恢复钮、不点左条）+ 说明位读出全局层当前值；选项 = 继承 + 声明四档；选择写回 raw.units[permission-gate].onAsk，其余字段随行', async () => {
    const { root, updates } = mountEditor();
    await tick();
    const row = rowOf(root, '工具审批');
    expect(row.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('跟随全局设置');
    expect(row.classList.contains('is-non-default')).toBe(false);
    expect(row.querySelector('button[aria-label^="恢复继承"]')).toBeNull();
    expect(row.textContent).toContain('跟随全局设置——未设置时按「权限审批」节的全局缺省处置（当前：沙箱内自动放行）'); // 全局层 onAsk=allow 的文案
    const menu = await openSelect(root, '工具审批');
    expect(optionNames(menu)).toEqual(['跟随全局设置', '沙箱内自动放行', '全权放行（慎用）', '每次询问', '一律拒绝']);
    optionNamed(menu, '沙箱内自动放行').click();
    expect(updates.at(-1)?.units).toEqual({ 'permission-gate': { onAsk: 'allow' } });
    expect(updates.at(-1)).toMatchObject({ toolMode: 'tc-programmatic', levels: { browser: 'observe', collab: 'admin' } });
  });

  it('工具审批覆盖态：点亮非默认左条 + 说明位出声明 Agent 说明 + 恢复继承钮；恢复继承 = 从 raw.units 删单元（保存时 diff 成单元级 null）', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', units: { 'permission-gate': { onAsk: 'ask' } } } });
    await tick();
    const row = rowOf(root, '工具审批');
    expect(row.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('每次询问');
    expect(row.classList.contains('is-non-default')).toBe(true);
    expect(row.textContent).toContain('对本 Agent 的处置'); // 声明 agentDescription
    row.querySelector<HTMLButtonElement>('button[aria-label^="恢复继承（删除本 Agent 的审批设置"]')!.click();
    expect('units' in (updates.at(-1) ?? {})).toBe(false);
  });

  it('声明单元分区（cr-1760 立 / cr-1779 平铺 / cr-1862 单元各成分区）：只列已装备行（shell-tools 在 rows；memory 不在 → 不列）；节头出单元名 / 弱化单元 id 徽章 / 继承态或覆盖数，卡片 = 渲染器自框（节的直系子项，标题在卡片外）；不套伞形组；字段直接展开按声明渲染（无折叠），说明位读出继承值；改值写回 raw.units', async () => {
    const { root, updates } = mountEditor();
    await tick();
    const section = Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '命令执行')!;
    const head = section.querySelector('.as-sec-head')!;
    expect(head.textContent?.replace(/\s+/g, ' ').trim()).toBe('命令执行shell-tools继承全局'); // 文本节点无空格（三段 span）
    expect(head.querySelector('.ui-badge.dim')?.textContent?.trim()).toBe('shell-tools');
    expect(section.querySelector('.as-sec-desc')).toBeNull(); // 默认声明无组说明 → 不出节
    expect(Array.from(section.children).some((c) => c.classList.contains('auf'))).toBe(true); // 卡片 = 节的直系子项
    expect(root.querySelector('.ap-units, .ap-unit, .ap-unit-head, .ap-unit-index')).toBeNull(); // 伞形组退役；单元级索引 cr-1786 已并入顶部
    const row = rowOf(section as HTMLElement, '命令缺省超时（毫秒）');
    expect(row.textContent).toContain('缺省：30000'); // 继承态：全局层无该键 → 读出声明缺省
    expect(row.classList.contains('is-non-default')).toBe(false);
    const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
    input.value = '45000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await tick();
    expect(updates.at(-1)?.units).toEqual({ 'shell-tools': { defaultTimeout: 45000 } });
  });

  it('声明单元分区的节头与组说明（cr-1862）：声明的组说明渲染在卡片外（.as-sec-desc）；「继承全局」是节头末项', async () => {
    const { root } = mountEditor({ schemaUnits: [
      { unit: 'shell-tools', label: '命令执行', owner: 'ac-shell-tools', description: '命令执行的缺省参数。', fields: [{ name: 'defaultTimeout', label: '命令缺省超时（毫秒）', type: 'number', default: 30000 }] },
    ] });
    await tick();
    const section = Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '命令执行') as HTMLElement;
    expect(section.querySelector('.as-sec-desc')?.textContent).toBe('命令执行的缺省参数。');
    const head = section.querySelector('.as-sec-head')!;
    expect(head.lastElementChild?.classList.contains('ap-unit-inherit')).toBe(true);
    expect(head.lastElementChild?.textContent?.trim()).toBe('继承全局');
  });
  it('行配置字段类型（评审 T1）：布尔继承态按全局层 / 声明缺省显示（整单元缺席 ≠ 关）；枚举下拉「继承」首项带 enumLabels 文案；布尔改值写草稿', async () => {
    const { root, updates } = mountEditor({ globalSettings: { 'permission-gate': { onAsk: 'allow' }, 'shell-tools': { timeoutAction: 'kill' } } });
    await tick();
    const section = Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '命令执行') as HTMLElement;
    // 布尔：草稿整单元缺席（draft undefined）→ 继承态读声明缺省 true → 开关为开（开关行 .auf-row，非 FieldRow）
    const boolRow = Array.from(section.querySelectorAll('.auf-row')).find((r) => r.textContent?.includes('启用命令执行'))!;
    expect(boolRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(boolRow.classList.contains('is-non-default')).toBe(false);
    expect(boolRow.textContent).toContain('缺省：true');
    boolRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await tick();
    expect(updates.at(-1)?.units).toEqual({ 'shell-tools': { enabled: false } });
    // 枚举：全局层 timeoutAction=kill → 继承首项文案用 enumLabels「终止进程」
    const menu = await openSelect(section as HTMLElement, '超时处置');
    expect(optionNames(menu)[0]).toBe('继承（终止进程）');
    expect(optionNames(menu)).toEqual(['继承（终止进程）', '转后台继续（推荐）', '终止进程']);
    const enumRow = rowOf(section, '超时处置');
    expect(enumRow.textContent).toContain('继承全局：kill');
  });

  it('池模型字段（cr-1987）：type model 有选项源 → kit Select 按连接分组、选项 name@model 全形、「继承」首项；选择写草稿；覆盖态首项读出继承来源', async () => {
    registerModelRefSource({
      ensure: () => undefined,
      options: (d) => [{ value: '', label: d }, { value: 'zai@glm-4.6', label: 'zai@glm-4.6', group: 'zai' }, { value: 'gw@g-1', label: 'gw@g-1', group: 'gw' }],
    });
    const { root, updates } = mountEditor({
      rows: ['browser', 'fs-tools', 'shell-tools', 'auto-title'],
      schemaUnits: [
        { unit: 'auto-title', label: '自动标题', owner: 'ac-shell-rows', fields: [{ name: 'model', label: '自动标题', type: 'model', placeholder: '会话模型（与对话同一路由）' }] },
      ],
      globalSettings: {},
    });
    await tick();
    const section = Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '自动标题') as HTMLElement;
    const menu = await openSelect(section, '自动标题');
    expect(Array.from(menu.querySelectorAll('.ui-dd-group'), (g) => g.textContent?.trim())).toEqual(['zai', 'gw']);
    expect(optionNames(menu)).toEqual(['继承', 'zai@glm-4.6', 'gw@g-1']); // 源的「未设置」首项被「继承」取代
    optionNamed(menu, 'zai@glm-4.6').click();
    await tick();
    expect(updates.at(-1)?.units).toEqual({ 'auto-title': { model: 'zai@glm-4.6' } });
    // Agent 层已覆盖 → 左条 + 恢复继承钮；触发器显选项文案
    const { root: root2 } = mountEditor({
      rows: ['auto-title'], schemaUnits: [
        { unit: 'auto-title', label: '自动标题', owner: 'ac-shell-rows', fields: [{ name: 'model', label: '自动标题', type: 'model' }] },
      ], raw: { name: '甲', units: { 'auto-title': { model: 'zai@glm-4.6' } } }, globalSettings: {},
    });
    await tick();
    const row = rowOf(root2, '自动标题');
    expect(row.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('zai@glm-4.6');
    expect(row.classList.contains('is-non-default')).toBe(true);
    expect(row.querySelector('button[aria-label^="恢复继承"]')).not.toBeNull();
    // 全局层有值、Agent 未覆盖 → 首项读出继承来源
    const { root: root3 } = mountEditor({
      rows: ['auto-title'], schemaUnits: [
        { unit: 'auto-title', label: '自动标题', owner: 'ac-shell-rows', fields: [{ name: 'model', label: '自动标题', type: 'model' }] },
      ], globalSettings: { 'auto-title': { model: 'gw@g-1' } },
    });
    await tick();
    const menu3 = await openSelect(root3, '自动标题');
    expect(optionNames(menu3)[0]).toBe('继承（gw@g-1）');
  });

  it('行配置覆盖态：raw.units 有该单元 → 节头「覆盖 N」+ 字段行左条 + 恢复继承钮；恢复继承删键，单元删空即从 raw.units 删单元', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', units: { 'shell-tools': { defaultTimeout: 45000 } } } });
    await tick();
    const section = Array.from(root.querySelectorAll('.as-sec')).find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '命令执行')!;
    expect(section.querySelector('.as-sec-head')?.textContent).toContain('覆盖 1');
    const row = rowOf(section as HTMLElement, '命令缺省超时（毫秒）');
    expect(row.classList.contains('is-non-default')).toBe(true);
    expect(row.textContent).not.toContain('缺省：'); // 覆盖态说明不出继承值
    row.querySelector<HTMLButtonElement>('button[aria-label^="恢复继承"]')!.click();
    expect('units' in (updates.at(-1) ?? {})).toBe(false);
  });

  it('沙箱允许路径（cr-1732）：未配置 = 空态提示、无左条无恢复钮、多行控件不并排；回车写回 raw.security.allowedPaths（首尾空白去除，写后清空输入）', async () => {
    const { root, updates } = mountEditor();
    await tick();
    const row = rowOf(root, '允许路径');
    expect(row.textContent).toContain('未配置');
    expect(row.classList.contains('is-non-default')).toBe(false);
    expect(row.classList.contains('is-short')).toBe(false);
    expect(row.querySelector('button[aria-label^="恢复默认"]')).toBeNull();
    const input = row.querySelector<HTMLInputElement>('input[aria-label="新增允许路径"]')!;
    const add = Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === '添加路径')!;
    expect(add.disabled).toBe(true); // 空输入
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(updates).toHaveLength(0);
    typeInto(input, '  D:\\proj  ');
    await tick();
    expect(add.disabled).toBe(false);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(updates.at(-1)?.security).toEqual({ allowedPaths: ['D:\\proj'] });
    await tick(); // 输入框回空随下一次渲染落地
    expect(input.value).toBe('');
  });

  it('沙箱允许路径：已配置 = 胶囊清单 + 非默认左条 + 恢复默认；重复条目不可添加；单元内其余键如实列出且随编辑保留', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', security: { allowedPaths: ['/a', '/b'], workdir: '/w' } } });
    await tick();
    const row = rowOf(root, '允许路径');
    expect(row.classList.contains('is-non-default')).toBe(true);
    expect(Array.from(row.querySelectorAll('.ui-chip-label'), (c) => c.textContent?.trim())).toEqual(['/a', '/b']);
    expect(row.textContent).toContain('workdir'); // 不在此编辑的键如实列出
    const input = row.querySelector<HTMLInputElement>('input[aria-label="新增允许路径"]')!;
    const add = Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === '添加路径')!;
    typeInto(input, '/a');
    await tick();
    expect(add.disabled).toBe(true); // 重复条目
    row.querySelectorAll<HTMLButtonElement>('.ui-chip-x')[0]!.click();
    expect(updates.at(-1)?.security).toEqual({ allowedPaths: ['/b'], workdir: '/w' });
    row.querySelector<HTMLButtonElement>('button[aria-label="恢复默认（清空允许路径）"]')!.click();
    expect(updates.at(-1)?.security).toEqual({ allowedPaths: [], workdir: '/w' });
  });
  it('模型区 = 模型 + 思考强度两行（当前生效读出 / 来源徽章 / 字段平铺退役）；其余字段无覆盖不渲染', async () => {
    const { root } = mountEditor();
    await tick();
    expect(root.querySelector('.ap-llm-effective')).toBeNull();
    expect(root.textContent).not.toContain('当前生效');
    expect(root.textContent).not.toContain('温度');
    // 模型行 = 单下拉按连接分组（cr-1722：连接 × 模型双下拉合并，同「默认会话设置」的模型行）
    expect(rowOf(root, '模型').querySelectorAll('.ui-sel')).toHaveLength(1);
    expect(root.textContent).not.toContain('推理力度');
  });

  it('模型单下拉（cr-1722）：按连接分组——默认 / 连接默认 / 逐个模型；选择写回对应 raw.llm 形态', async () => {
    const pools = { llmProviders: {
      zai: { defaultModel: 'glm-4.6', models: ['glm-4.6', 'glm-5'] },
      gw: { models: ['g-1'] },
    } };
    const { root, updates } = mountEditor({ pools });
    await tick();
    const row = rowOf(root, '模型');
    expect(row.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('默认（全局默认模型）');
    expect(row.textContent).toContain('当前默认：glm-4.6 · zai'); // 说明位读出默认解析（zai = 缺省首条连接）
    const menu = await openSelect(root, '模型');
    expect(Array.from(menu.querySelectorAll('.ui-dd-group'), (g) => g.textContent?.trim())).toEqual(['zai', 'gw']);
    expect(optionNames(menu)).toEqual([
      '默认（全局默认模型）', 'zai@glm-4.6（连接默认）', 'zai@glm-4.6', 'zai@glm-5', 'gw@g-1（连接默认）', 'gw@g-1',
    ]);
    optionNamed(menu, 'zai@glm-4.6（连接默认）').click(); // 组首项 = 跟随该连接的默认模型（引用）
    expect(updates.at(-1)?.llm).toEqual({ provider: 'zai', model: '' });
    optionNamed(await openSelect(root, '模型'), 'zai@glm-5').click(); // 逐个模型 = 钉死
    expect(updates.at(-1)?.llm).toEqual({ provider: 'zai', model: 'glm-5' });
    optionNamed(await openSelect(root, '模型'), '默认（全局默认模型）').click();
    expect(updates.at(-1)?.llm).toEqual({ provider: '', model: '' }); // 继承全局（保存时转 null）
  });

  it('模型单下拉选中值（cr-1722 / cr-1987）：触发器只显选项文案（name@model 全形）；不可达引用与存量裸名保显', async () => {
    const pools = { llmProviders: { zai: { defaultModel: 'glm-4.6', models: ['glm-4.6'] } } };
    const valueText = async (llm: Record<string, unknown>) => {
      const { root } = mountEditor({ pools, raw: { name: '甲', llm } });
      await tick();
      return rowOf(root, '模型').querySelector('.ui-sel-value')?.textContent?.trim();
    };
    expect(await valueText({ provider: 'zai', model: 'glm-4.6' })).toBe('zai@glm-4.6');
    expect(await valueText({ provider: 'zai', model: '' })).toBe('zai@glm-4.6（连接默认）');
    expect(await valueText({ provider: 'zai', model: 'gone' })).toBe('已不可用 · zai@gone'); // 模型不在清单
    // 存量裸名（连接未指定）：全部连接清单都不含 = 确证不可达；有连接清单未出 = 拿不准按可达，不标「不可用」
    expect(await valueText({ model: 'bare-model' })).toBe('已不可用 · bare-model');
    const { root } = mountEditor({
      pools: { llmProviders: { zai: { models: ['glm-4.6'] }, other: {} } },
      raw: { name: '甲', llm: { model: 'bare-model' } },
    });
    await tick();
    expect(rowOf(root, '模型').querySelector('.ui-sel-value')?.textContent?.trim()).toBe('bare-model');
  });

  it('模型池无可选模型：下拉出禁选的说明项（点击不写回）', async () => {
    const { root, updates } = mountEditor({ pools: { llmProviders: { zai: { defaultModel: 'glm-4.6' } } } });
    await tick();
    const menu = await openSelect(root, '模型');
    expect(optionNames(menu)).toEqual(['默认（全局默认模型）', '暂无可选模型（连接未配置或未发现清单——到「模型管理」读取）']);
    expect(menu.querySelectorAll('.ui-dd-opt')[1]!.getAttribute('aria-disabled')).toBe('true');
    menu.querySelectorAll<HTMLButtonElement>('.ui-dd-opt')[1]!.click();
    expect(updates).toHaveLength(0);
  });

  it('跟随连接默认态（连接显式 + 模型空）也点亮非默认左条；恢复默认双清', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', llm: { provider: 'zai', model: '' } } });
    await tick();
    const reset = root.querySelector<HTMLButtonElement>('button[aria-label="恢复为默认（跟随该连接的默认模型）"]')!;
    expect(reset.closest('.ui-field')?.classList.contains('is-non-default')).toBe(true);
    reset.click();
    expect(updates.at(-1)?.llm).toEqual({ provider: '', model: '' });
  });

  it('其余字段的存量覆盖保显可复位（不制造看不见的覆盖）', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', llm: { temperature: 0.3, reasoning_effort: 'high' } } });
    await tick();
    expect(root.textContent).toContain('温度');
    const resets = Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-label^="恢复为"]'));
    expect(resets).toHaveLength(2); // 思考强度 + 温度（模型未覆盖，无钮）
    resets[1]!.click();
    // 缺键只是「未提及 = 不动」——服务端深合并清不掉存量覆盖，须显式 null（cr-1720）
    expect(updates.at(-1)?.llm).toEqual({ temperature: null, reasoning_effort: 'high' });
  });

  it('清除标记（null）视同未覆盖：不出行、无恢复钮，思考强度读回继承的有效档位', async () => {
    const { root, updates } = mountEditor({
      raw: { name: '甲', llm: { temperature: null, reasoning_effort: null } },
      effective: { llm: { reasoning_effort: 'max' } },
    });
    await tick();
    expect(root.textContent).not.toContain('温度');
    expect(root.querySelector('button[aria-label^="恢复为"]')).toBeNull();
    const row = Array.from(root.querySelectorAll('.ui-field')).find((r) => r.querySelector('.ui-field-label-name')?.textContent?.trim() === '思考强度')!;
    expect(row.querySelector('.ui-sel-value')?.textContent?.trim()).toBe('max');
    expect(updates).toHaveLength(0);
  });

  it('思考强度选「默认」= 恢复继承（null 清除词形）', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', llm: { reasoning_effort: 'high' } } });
    await tick();
    root.querySelector<HTMLButtonElement>('button[aria-label^="恢复为继承"]')!.click();
    expect(updates.at(-1)?.llm).toEqual({ reasoning_effort: null });
  });

  it('模型覆盖 → 恢复默认清连接与模型；覆盖态行点亮非默认左条', async () => {
    const { root, updates } = mountEditor({ raw: { name: '甲', llm: { provider: 'zai', model: 'glm-4.6' } } });
    await tick();
    const reset = root.querySelector<HTMLButtonElement>('button[aria-label="恢复为默认（跟随该连接的默认模型）"]')!;
    expect(reset.closest('.ui-field')?.classList.contains('is-non-default')).toBe(true);
    reset.click();
    expect(updates.at(-1)?.llm).toEqual({ provider: '', model: '' });
  });

  it('定时任务并入统一保存：本区无保存钮；分区头「添加」打开编辑弹窗', async () => {
    const { root } = mountEditor({
      timers: [{ id: 't1', enabled: true, label: '晨间简报', when: [{ kind: 'daily', at: '09:00' }], action: { text: '汇总昨日动态' } }],
    });
    await tick();
    expect(root.querySelector('.timer-item')).not.toBeNull();
    expect(root.textContent).toContain('晨间简报');
    expect(btn('保存定时配置', root)).toBeUndefined();
    btn('添加', root)!.click();
    await tick();
    expect(document.body.textContent).toContain('新增定时任务');
  });

  /** 「定时任务」分区（条目行结构断言用） */
  const timerSection = (root: HTMLElement) => Array.from(root.querySelectorAll('.as-sec'))
    .find((s) => s.querySelector('.as-sec-title')?.textContent?.trim() === '定时任务')!;

  it('cr-1734 · 定时任务条目行：kit 扁平行（名称 + 摘要两行，不装字段组）+ 分区尾注；停用态文字与颜色双通道', async () => {
    const { root } = mountEditor({
      timers: [
        { id: 't1', enabled: true, label: '晨间简报', when: [{ kind: 'daily', at: '09:00' }], gates: [{ kind: 'workday' }], action: { text: '汇总昨日动态' } },
        { id: 't2', enabled: false, label: '周报', when: [{ kind: 'weekly', dow: 1, at: '08:30' }], until: { count: 5 }, action: { text: '出周报' } },
      ],
    });
    await tick();
    const section = timerSection(root);
    // 条目行不是字段行：不出成框的字段组（此前框里套行）；分区带尾注
    expect(section.querySelector('.ui-field-group')).toBeNull();
    expect(section.querySelector('.as-anno')?.textContent).toContain('保存配置');
    const rows = section.querySelectorAll('.timer-item.ui-row');
    expect(rows).toHaveLength(2);
    // 主行 = 名称；副行 = 触发摘要 · 时间门（· 终结）· 唤醒文本（有标签时殿后）——徽章不再堆在行里
    expect(rows[0]!.querySelector('.timer-name-text')?.textContent?.trim()).toBe('晨间简报');
    expect(rows[0]!.querySelector('.timer-meta-text')?.textContent).toBe('每天 09:00 · 仅工作日 · 汇总昨日动态');
    expect(rows[0]!.querySelector('.ui-badge')).toBeNull();
    // 停用条目：行级停用类（名称弱化）+「已停用」徽章
    expect(rows[1]!.classList.contains('is-paused')).toBe(true);
    expect(rows[1]!.querySelector('.ui-badge')?.textContent?.trim()).toBe('已停用');
    expect(rows[1]!.querySelector('.timer-meta-text')?.textContent).toBe('每周一 08:30 · 共 5 次 · 出周报');
    // 行尾 = 启停开关 + 图标动作（带名称的可达名）
    expect(rows[1]!.querySelector('.ui-switch input')?.getAttribute('aria-label')).toBe('周报：启用');
    expect(section.querySelector('button[aria-label="编辑「周报」"]')).not.toBeNull();
    expect(section.querySelector('button[aria-label="删除「周报」"]')).not.toBeNull();
  });

  it('cr-1734 · 行尾开关与删除写草稿（update:timers），不直接落盘', async () => {
    const seen: unknown[] = [];
    const { root } = mountEditor({
      timers: [
        { id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '甲' } },
        { id: 't2', enabled: false, when: [{ kind: 'daily', at: '10:00' }], action: { text: '乙' } },
      ],
    }, { 'onUpdate:timers': (v: unknown) => seen.push(v) });
    await tick();
    const rows = timerSection(root).querySelectorAll('.timer-item');
    rows[1]!.querySelector<HTMLInputElement>('.ui-switch input')!.click(); // 停用 → 启用
    expect(seen.at(-1)).toMatchObject([{ id: 't1', enabled: true }, { id: 't2', enabled: true }]);
    rows[0]!.querySelector<HTMLButtonElement>('button[aria-label="删除「甲」"]')!.click();
    expect(seen.at(-1)).toMatchObject([{ id: 't2' }]);
  });

  it('cr-1734 · 定时任务空态：不出字段组，文案指向分区头的「添加」', async () => {
    const { root } = mountEditor(); // base.timers = []
    await tick();
    const section = timerSection(root);
    expect(section.querySelector('.ui-field-group')).toBeNull();
    expect(section.querySelector('.timer-empty')?.textContent).toContain('暂无定时任务');
    expect(section.querySelector('.timer-empty')?.textContent).toContain('添加');
  });

  it('cr-1734 · 编辑弹窗：FieldGroup flat 标准表单（行标 / kit 复选框）；校验失败就地报错不关窗；源触发条目的触发行收成说明位', async () => {
    const { root } = mountEditor({
      timers: [{ id: 't1', enabled: true, label: '源条目', when: [{ kind: 'source', source: 'fs', view: 'v', on: 'rows-added' }], action: { text: '醒' } }],
    });
    await tick();
    btn('添加', root)!.click();
    await tick();
    const form = document.body.querySelector('.timer-form')!;
    const group = form.querySelector('.ui-field-group')!;
    expect(group.classList.contains('is-flat')).toBe(true); // 弹窗面板自身已成框——组不自框
    expect(Array.from(group.querySelectorAll('.ui-field-label-name'), (t) => t.textContent?.trim()))
      .toEqual(['标签', '触发', '时间门', '终结与停机策略', '唤醒文本']);
    expect(group.querySelectorAll('.ui-check input[type="checkbox"]')).toHaveLength(3); // 时间门 = kit Checkbox
    // 唤醒文本为空：确认 → 就地报错，不关窗
    Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === '确认')!.click();
    await tick();
    expect(form.querySelector('.timer-error')?.textContent).toContain('唤醒文本不能为空');
    expect(form.isConnected).toBe(true);
    // 关窗后编辑源触发条目：触发行只剩说明位（无控件），错误态不残留
    document.body.querySelector<HTMLButtonElement>('.ui-modal-close')!.click();
    await settle(4); // Teleport + Transition 离场——跨动画帧卸载
    expect(document.body.querySelector('.timer-form')).toBeNull();

    timerSection(root).querySelector<HTMLButtonElement>('button[aria-label="编辑「源条目」"]')!.click();
    await tick();
    const srcForm = document.body.querySelector('.timer-form')!;
    const triggerRow = Array.from(srcForm.querySelectorAll('.ui-field')).find((r) => r.querySelector('.ui-field-label-name')?.textContent?.trim() === '触发')!;
    expect(triggerRow.querySelector('.ui-field-ctrl')?.children.length).toBe(0);
    expect(triggerRow.textContent).toContain('源触发');
    expect(srcForm.querySelector('.timer-error')).toBeNull();
  });

  it('cr-1734 · 触发格随类型 / 基准切换：间隔 + 显式锚出锚时刻，链式收锚时刻与抖动（抖动不与链式组合）', async () => {
    const { root } = mountEditor();
    await tick();
    btn('添加', root)!.click();
    await settle();
    const form = () => document.body.querySelector('.timer-form')!;
    /** 开第 idx 个下拉并选 name（kit Select 弹层 Teleport 到 body） */
    const pick = async (idx: number, name: string) => {
      form().querySelectorAll<HTMLButtonElement>('.ui-sel-trigger')[idx]!.click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-dd-opt')).find((b) => b.textContent?.trim() === name)!.click();
      await settle();
    };
    await pick(0, '间隔');
    expect(form().querySelector('input[aria-label="间隔"]')).not.toBeNull();
    expect(form().querySelector('input[aria-label="锚时刻"]')).toBeNull(); // 墙钟网格：无锚时刻
    expect(form().querySelector('input[aria-label="抖动"]')).not.toBeNull();
    await pick(1, '显式锚时刻'); // 触发格内第 2 个下拉 = 基准
    expect(form().querySelector('input[aria-label="锚时刻"]')).not.toBeNull();
    await pick(1, '链式（上次投递起算）');
    expect(form().querySelector('input[aria-label="锚时刻"]')).toBeNull();
    expect(form().querySelector('input[aria-label="抖动"]')).toBeNull();
  });




  it('顶部索引滚动跟随（cr-1786）：几何按清单序——滚到某声明单元分区时高亮该单元项（cr-1862 起单元即分区，清单序 = 分区序）', async () => {
    const { root } = mountEditor({ rows: ['shell-tools', 'fs-tools', 'memory'], schemaUnits: [
      { unit: 'permission-gate', label: '权限审批', owner: 'x', fields: [{ name: 'onAsk', label: '工具审批', type: 'string', enum: ['ask'], default: 'ask' }] },
      { unit: 'shell-tools', label: '命令执行', owner: 'x', fields: [{ name: 'defaultTimeout', label: '超时', type: 'number', default: 30000 }] },
      { unit: 'fs-tools', label: '文件工具', owner: 'x', fields: [{ name: 'versioning', label: '版本', type: 'boolean', default: true }] },
      { unit: 'memory', label: '记忆', owner: 'x', fields: [{ name: 'maxTokens', label: '预算', type: 'number', default: 2000 }] },
    ] });
    await tick();
    // 几何桩：目标按清单序给递增 top（每项 100px），表单体顶缘 0、高 500；索引条高 40
    const body = root.querySelector<HTMLElement>('.as-form-body')!;
    const targets = Array.from(body.querySelectorAll<HTMLElement>('.as-sec'));
    body.getBoundingClientRect = () => ({ top: 0, height: 500, bottom: 500, left: 0, right: 500, width: 500, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const bar = body.querySelector<HTMLElement>('.ap-sec-index')!;
    Object.defineProperty(bar, 'offsetHeight', { value: 40, configurable: true });
    // 表单体滚动几何（jsdom 全 0——「到底」判定 0+0>=0-1 会恒成立）：固定视口高，scrollHeight 按需桩
    Object.defineProperty(body, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(body, 'scrollHeight', { value: 5000, configurable: true });
    const tops = new Map<Element, number>();
    targets.forEach((el, i) => { tops.set(el, i * 100); });
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const t = tops.get(this);
      if (t === undefined) return orig.call(this);
      const top = t - body.scrollTop;
      return { top, height: 80, bottom: top + 80, left: 0, right: 500, width: 500, x: 0, y: top, toJSON() {} } as DOMRect;
    };
    try {
      const tabs = () => Array.from(root.querySelectorAll('.ap-sec-index .ap-sec-tab'), (c) => c.textContent?.trim());
      expect(tabs()).toEqual(['人格', '默认会话设置', '沙箱', '定时任务', '命令执行', '文件工具', '记忆']);
      // 滚到「记忆」单元分区（第 7 项，top 600）落在判定线下：scrollTop 600 - 40 - 4
      body.scrollTop = 556;
      body.dispatchEvent(new Event('scroll'));
      await tick();
      expect(root.querySelector('.ap-sec-index .ap-sec-tab.is-active')?.textContent?.trim()).toBe('记忆');
      // 首个单元分区头在判定线下方（top 400 - 330 - 吸顶 40 = 30 > 24）→ 高亮停在上一分区「定时任务」
      body.scrollTop = 330;
      body.dispatchEvent(new Event('scroll'));
      await tick();
      expect(root.querySelector('.ap-sec-index .ap-sec-tab.is-active')?.textContent?.trim()).toBe('定时任务');
      // 单元分区头越线（top 400 - 380 - 吸顶 40 = -20 ≤ 24）→ 高亮它
      body.scrollTop = 380;
      body.dispatchEvent(new Event('scroll'));
      await tick();
      expect(root.querySelector('.ap-sec-index .ap-sec-tab.is-active')?.textContent?.trim()).toBe('命令执行');
      // 滚到底 = 在看末目标（末段常比视口剩余短，顶不到判定线——cr-1788）：末项高亮，即便其几何未越线
      Object.defineProperty(body, 'scrollHeight', { value: 2000, configurable: true });
      body.scrollTop = 1500; // 1500 + clientHeight 500 = 2000 = scrollHeight
      body.dispatchEvent(new Event('scroll'));
      await tick();
      expect(root.querySelector('.ap-sec-index .ap-sec-tab.is-active')?.textContent?.trim()).toBe('记忆');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = orig;
    }
  });

  it('插件分区：settings-tab:agent 条目成独立分区（标题 + 组件 + base props）', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const Plug = {
      inheritAttrs: false,
      props: ['agentId', 'raw', 'effective'],
      setup: (p: Record<string, unknown>) => { seen.push({ ...p }); return () => h('div', { class: 'plug-body' }, 'X 分区内容'); },
    };
    installRuntime({ tabs: [{ meta: { def: { id: 'x', label: 'X 分区', component: Plug } } }] });
    const { root } = mountEditor();
    await tick();
    // 动态分区殿后（cr-1777）：声明单元分区（随装备）在前，第三方分区（随安装）最后
    expect(Array.from(root.querySelectorAll('.as-sec-title'), (t) => t.textContent?.trim()).slice(-2)).toEqual(['命令执行', 'X 分区']);
    // 顶部索引也带上第三方分区（cr-1785）
    expect(Array.from(root.querySelectorAll('.ap-sec-index .ap-sec-tab'), (c) => c.textContent?.trim()).at(-1)).toBe('X 分区');
    expect(root.querySelector('.plug-body')?.textContent).toBe('X 分区内容');
    expect(seen.at(-1)).toMatchObject({ agentId: 'a1' });
  });
});

describe('cr-1700 · 宿主编排（AgentSettingsHost）', () => {
  let agents: Array<Record<string, unknown>>;
  let rt: ReturnType<typeof installRuntime>;

  beforeEach(() => {
    agents = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }];
    rt = installRuntime({
      routes: {
        'agents/list': () => ({ agents: agents.map((a) => ({ ...a, hasAvatar: false })) }),
        'agents/get-config': (p: { agentId: string }) => {
          const a = agents.find((x) => x.id === p.agentId);
          if (!a) throw new Error('unknown agent: ' + p.agentId);
          return { config: { ...a, rows: { include: ['browser'] } } };
        },
        'agents/create': () => {
          agents = [...agents, { id: 'new-id', name: '新同学' }];
          return { config: { id: 'new-id' } };
        },
        'agents/delete': (p: { agentId: string }) => {
          agents = agents.filter((a) => a.id !== p.agentId);
          return {};
        },
      },
    });
  });

  /** 清单行主区（button——.as-row 是行底座，删除钮在主区外） */
  const rowsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLButtonElement>('.as-row-main'));
  /** 表单头名称输入的草稿值（cr-1720：名称是标题样式的输入框；空 = 清空后回落显示 ID） */
  const formName = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.as-form-name')?.value ?? '';
  const nameInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[aria-label="Agent 名称"]')!;
  /** 清单行的行内删除钮（入口在清单行——表单无页脚） */
  const delBtn = (root: HTMLElement, idx = 0) => root.querySelectorAll<HTMLButtonElement>('.as-row-del')[idx]!;

  it('进入即自动选中清单首位；清单与表单同屏（单屏双栏，无页签）', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    expect(rowsOf(root)).toHaveLength(2);
    expect(rowsOf(root)[0]!.closest('.slf-row')?.classList.contains('is-selected')).toBe(true); // 底座归壳（cr-1803）
    expect(formName(root)).toContain('甲');

    expect(root.querySelectorAll('.ui-tab')).toHaveLength(0);
    expect(rt.calls()).toContain('agents/get-config');
    expect(btn('保存配置', root)!.disabled).toBe(true);
  });

  it('外部定位（settingsAgentTarget）：直达目标 Agent，不选首位', async () => {
    ui.globalSettingsVisible = true;
    ui.settingsAgentTarget = 'b';
    const root = mount(AgentSettingsHost, {});
    await settle();
    expect(formName(root)).toContain('乙');
    expect(rt.calls().filter((c) => c === 'agents/get-config')).toHaveLength(1);
  });

  it('点选即高亮（装载中）且上一位的数据留到新数据到达，装载后表单换人', async () => {
    // 乙的配置读取挂起：复现「已点选、新数据未到」的装载窗口
    let release: () => void = () => undefined;
    rt.routes['agents/get-config'] = async (p: { agentId: string }) => {
      if (p.agentId === 'b') await new Promise<void>((r) => { release = r; });
      return { config: { id: p.agentId, name: p.agentId === 'b' ? '乙' : '甲', rows: { include: ['browser'] } } };
    };
    const root = mount(AgentSettingsHost, {});
    await settle();
    const second = rowsOf(root)[1]!;
    second.click();
    await tick();
    expect(second.getAttribute('aria-current')).toBe('true'); // 装载中即高亮
    expect(formName(root)).toContain('甲'); // 上一位的数据留到新数据到达
    release();
    await settle();
    expect(formName(root)).toContain('乙');
    expect(rowsOf(root)[0]!.getAttribute('aria-current')).toBeNull();
  });


  it('未保存守护：换选先确认——取消留在原位（编辑保留），确认则丢弃并换选', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    rowsOf(root)[1]!.click();
    await settle();
    typeInto(nameInput(root), '乙改名');
    await tick();
    expect(btn('保存配置', root)!.disabled).toBe(false);
    expect(ui.agentEditorDirty).toBe(true);
    rowsOf(root)[0]!.click();
    await settle(1);
    expect(document.body.querySelector('.cd-msg')).not.toBeNull();
    btn('取消')!.click();
    await settle(1);
    expect(formName(root)).toContain('乙');
    expect(nameInput(root).value).toBe('乙改名');
    rowsOf(root)[0]!.click();
    await settle(1);
    btn('放弃更改并离开')!.click();
    await settle();
    expect(formName(root)).toContain('甲');
    expect(nameInput(root).value).toBe('甲');
    expect(ui.agentEditorDirty).toBe(false);
  });

  it('撤销：草稿回到保存基线（不发保存请求），保存钮回禁用', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    typeInto(nameInput(root), '甲改名');
    await tick();
    btn('撤销更改', root)!.click();
    await tick();
    expect(nameInput(root).value).toBe('甲');
    expect(btn('保存配置', root)!.disabled).toBe(true);
    expect(rt.calls()).not.toContain('agents/update-config');
  });

  it('删除（清单行）：取消不动；确认后删除，选中位让给邻居；表单无页脚，窄容器选择条留删除入口', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    expect(root.querySelector('.as-form-foot')).toBeNull();
    expect(root.querySelector('button[aria-label="删除所选 Agent"]')).not.toBeNull(); // 清单列收起时的入口
    delBtn(root).click();
    await settle(1);
    btn('取消')!.click();
    await settle(1);
    expect(rowsOf(root)).toHaveLength(2);
    expect(rt.calls()).not.toContain('agents/delete');
    delBtn(root).click();
    await settle(1);
    btn('永久删除')!.click();
    await settle();
    expect(rt.log.filter((l) => l.method === 'agents/delete').map((l) => l.params)).toEqual([{ agentId: 'a' }]);
    expect(rowsOf(root)).toHaveLength(1);
    expect(formName(root)).toContain('乙');
  });

  it('删除非选中位：确认后删，选中位与其未保存编辑不动', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    typeInto(nameInput(root), '甲改名');
    await tick();
    delBtn(root, 1).click(); // 乙（未选中）
    await settle(1);
    expect(document.body.querySelector('.cd-msg')?.textContent).toContain('「乙」');
    btn('永久删除')!.click();
    await settle();
    expect(rt.log.filter((l) => l.method === 'agents/delete').map((l) => l.params)).toEqual([{ agentId: 'b' }]);
    expect(rowsOf(root)).toHaveLength(1);
    expect(rowsOf(root)[0]!.getAttribute('aria-current')).toBe('true');
    expect(nameInput(root).value).toBe('甲改名');
    expect(btn('保存配置', root)!.disabled).toBe(false);
  });


  it('新建：弹窗提交 → 服务端派生 id → 清单刷新并选中新 Agent', async () => {
    const root = mount(AgentSettingsHost, {});
    await settle();
    root.querySelector<HTMLButtonElement>('button[aria-label="新建 Agent"]')!.click();
    await tick();
    typeInto(document.body.querySelector<HTMLInputElement>('input[placeholder="如：ABAP 开发顾问"]')!, '新同学');
    btn('创建')!.click();
    await settle();
    expect(rt.calls()).toContain('agents/create');
    expect(rowsOf(root)).toHaveLength(3);
    expect(formName(root)).toContain('新同学');
  });
});
