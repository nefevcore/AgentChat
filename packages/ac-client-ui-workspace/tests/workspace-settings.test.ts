// ============================================================
// ac-client-ui-workspace/tests/workspace-settings.test.ts —— 「工作区设置」节
//   · 纯函数：草稿对象单元视图 / 改键 / 按单元 diff → PATCH 载荷
//   · 接线对拍（纯源码——节宿主是 .vue，按 session-defaults-section 同款锁定）：
//     席位贡献形态 / 数据面契约 / 渲染器 scope / 写口单实现 / seats 声明
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { objectUnitsOf, setUnitKey, settingsPatchOf } from '../client/workspaceSettings.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string): string => readFileSync(join(here, '..', rel), 'utf-8');
const index = read('client/index.ts');
const host = read('client/WorkspaceSettingsHost.vue');
const pkg = JSON.parse(read('package.json')) as { ac: { faces: { web: { seats: string[] } } } };
const renderer = read('../ac-client-ui-settings/client/components/DeclaredUnitFields.vue');

describe('工作区设置草稿纯函数', () => {
  it('objectUnitsOf：只收对象单元（非对象 / 数组 / null 剔除）并拷贝', () => {
    const src = { 'shell-tools': { a: 1 }, persona: 'text', bad: [1], n: null };
    const d = objectUnitsOf(src);
    expect(d).toEqual({ 'shell-tools': { a: 1 } });
    d['shell-tools']!.a = 2;
    expect((src['shell-tools'] as { a: number }).a).toBe(1); // 拷贝——不串改
    expect(objectUnitsOf(undefined)).toEqual({});
  });

  it('setUnitKey：设键 / 删键 / 单元删空消失；不改入参', () => {
    const d0 = {};
    const d1 = setUnitKey(d0, 'shell-tools', 'defaultTimeout', 5000);
    expect(d1).toEqual({ 'shell-tools': { defaultTimeout: 5000 } });
    expect(d0).toEqual({});
    const d2 = setUnitKey(d1, 'shell-tools', 'outputMaxLen', 100);
    expect(d2['shell-tools']).toEqual({ defaultTimeout: 5000, outputMaxLen: 100 });
    const d3 = setUnitKey(d2, 'shell-tools', 'defaultTimeout', undefined);
    expect(d3['shell-tools']).toEqual({ outputMaxLen: 100 });
    const d4 = setUnitKey(d3, 'shell-tools', 'outputMaxLen', undefined);
    expect(d4).toEqual({});
  });

  it('settingsPatchOf：按单元 diff——改了 = 对象整体替换、新增 = 对象、删尽 = null、未动 = 不入', () => {
    const saved = { 'shell-tools': { a: 1 }, memory: { enabled: true }, fs: { x: 1 } };
    const draft = { 'shell-tools': { a: 2 }, 'run-code': { y: 1 }, fs: { x: 1 } };
    expect(settingsPatchOf(draft, saved)).toEqual({
      'shell-tools': { a: 2 }, 'run-code': { y: 1 }, memory: null,
    });
    expect(settingsPatchOf(saved, saved)).toEqual({});
  });
});

describe('工作区设置节接线', () => {
  it('settings:section 贡献：section 选举键 + 叶词条 + 分区 + order 11（Agent 设置 10 之后、默认会话设置 12 之前）；不贡献 meta.description（自带头部双栏节——壳层画节头即节根 100% 溢出，整面板跟滚）；seats 声明含 settings:section', () => {
    expect(index).toContain("ctx.slots.inject('settings:section', () =>");
    expect(index).toContain("id: 'webui-domain-workspace.settings',");
    expect(index).toContain('order: 11,');
    // 移动面不进（cr-2201）：工作区设置 = 桌面管理面，注册受 mobileFace 守卫
    expect(index).toContain("if (!mobileFace.value) ctx.slots.inject('settings:section', () =>");
    expect(index).toContain("import { mobileFace, type AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';");
    const squash = (s: string): string => s.replace(/\s+/g, ' ');
    expect(squash(index)).toContain(squash(`meta: { section: 'workspaceSettings', label: '工作区设置', group: 'main' },`));
    expect(index).not.toContain("description: '挂载工作区的设置层");
    expect(pkg.ac.faces.web.seats).toContain('settings:section');
  });


  it('数据面：Workspace.settings 契约随行；updateWorkspace 载荷扩 settings（对象 | null）；board.updateSettings 写口单实现', () => {
    expect(index).toContain('settings?: Record<string, unknown>;');
    expect(index).toContain('payload: { name?: string; path?: string; settings?: Record<string, unknown | null> }');
    expect(index.match(/async updateSettings\(/g)).toHaveLength(1);
    expect(index).toContain('await updateWorkspace(id, { settings });');
  });

  it('节宿主：声明目录 + 全局层经 ui-settings 公开面取；渲染 scope=workspace；写口只有 board.updateSettings（不直连 REST）；dirty 发布壳层守护通道', () => {
    expect(host).toContain('getGlobalConfigSchema()');
    expect(host).toContain('getGlobalConfig()');
    expect(host).toContain('scope="workspace"');
    expect(host.match(/board\?\.updateSettings\(/g)).toHaveLength(1);
    expect(host).not.toContain('/api/workspaces');
    expect(host).toContain('settingsPatchOf(draft.value, savedUnits.value)');
    expect(host).toContain('ui.agentEditorDirty = v;');
    expect(host).toContain('<ConfirmDialog ref="confirmRef" />');
    // 清单列 / 搜索 / 开合归 ui-settings 双栏节壳（不另造一套 UI）——
    // 本节不得自持 ws-root / ws-list 类与节样式文件
    expect(host).toContain('<SettingsListFormLayout');
    expect(host).toContain("import { ConfirmDialog, DeclaredUnitFields, getGlobalConfig, getGlobalConfigSchema, SettingsListFormLayout, type AgentConfigEntry } from 'ac-client-ui-settings/client/api';");
    expect(host).not.toContain('class="ws-root"');
    expect(host).not.toContain('class="ws-list');
    expect(host).not.toContain('workspaceSettings.css');
    // 壳的头行 flex:none 包裹 SearchInput（kit .ui-search 根元素自带 flex:1——裸放 column 容器会与清单区对半分高）
    const layout = read('../ac-client-ui-settings/client/components/SettingsListFormLayout.vue');
    expect(layout).toContain('<slot name="list-head-suffix" />');
    expect(read('../ac-client-ui-settings/client/settingsListForm.css')).toContain('.slf-list-head { display: flex; align-items: center; gap: var(--space-1); flex: none; }');
    // 滚动条槽位：表单体（滚动面）右内边距 = kit 细滚动条槽 6 + 留白 6——成框卡片描边不与条重叠
    expect(read('../ac-client-ui-settings/client/settingsForm.css')).toContain('flex: 1; min-height: 0; overflow-y: auto; padding-right: 12px;');
    // 壳不贡献 meta.description 的约定在 index 侧（见上一用例）；表单体语义样式随壳引入
    expect(layout).toContain("import '../settingsForm.css';");
  });


  it('表单列内容包裹 .ap 的样式住共享 settingsForm.css（只在 AgentPane scoped 则本节表单体缺样式、被节根 overflow:hidden 整段裁掉不可滚）；AgentPane 不另持；路径文本尾部优先省略', () => {
    const form = read('../ac-client-ui-settings/client/settingsForm.css');
    expect(form).toContain('.ap { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); }');
    expect(host).toContain('<div class="ap">');
    expect(read('../ac-client-ui-agents/client/AgentPane.vue')).not.toMatch(/\n\.ap \{/);
    // 路径前缀（盘符 / 用户目录）条条相同、区分度在尾部——清单行与表单头副标两处
    expect(form).toContain('.as-path { direction: rtl; text-align: left;');
    expect(host.match(/as-mono as-path/g)).toHaveLength(2);
    // 空态忙指示读清单装载（声明的装载是另一条链）
    expect(host).toContain('<BusyRing v-if="!listLoaded" :size="16" label="加载工作区清单" />');
  });

  it('单元各成分区：一单元一节、标题在卡片外、渲染器自框——不套「能力配置」伞形组（一个框塞十个单元段 = 组中组，观感与其他节不同）；分区头末项贴右、组说明同「通用」节规格', () => {
    expect(host).toContain('<section v-for="u in units" :key="u.unit" class="as-sec">');
    expect(host).not.toContain('能力配置</h4>');
    expect(host).not.toContain('ap-units');
    expect(host).not.toContain('ap-unit-head');
    expect(host).not.toMatch(/\n\s+flat\n/);
    expect(host).toContain('<p v-if="u.description" class="as-sec-desc">{{ u.description }}</p>');
    const form = read('../ac-client-ui-settings/client/settingsForm.css');
    expect(form).toContain('.as-sec-head > :last-child { margin-left: auto; }');
    expect(form).not.toContain('.as-sec-head > .as-sec-title { flex: 1; }');
    expect(form).toContain('.as-sec-desc { margin: 0; font-size: var(--fs-sm); line-height: 1.6; color: var(--text-3); }');
    // 表单体直系尾注与末卡片留出间距（否则贴 0px）
    expect(form).toContain('.as-sec + .as-anno { margin-top: var(--space-3); }');
  });

  it('渲染器作用域无关：agent / workspace 两 scope 只分叉文案，控件与草稿语义同款；ui-settings 公开面导出', () => {

    expect(renderer).toContain("scope?: 'agent' | 'workspace';");
    expect(renderer).toContain("const base = isWorkspace.value ? (f.description ?? '') : (f.agentDescription ?? f.description ?? '');");
    // 继承首项文案：workspace scope 中点分隔（枚举词条自带括号说明——不外套双括号）；agent scope 维持「继承（X）」
    expect(renderer).toContain(": isWorkspace.value ? inheritWord + ' · ' + text");
    expect(renderer).toContain(": inheritWord + '（' + text + '）';");
    expect(read('../ac-client-ui-settings/client/api.ts')).toContain("export { default as DeclaredUnitFields } from './components/DeclaredUnitFields.vue';");
  });
});
