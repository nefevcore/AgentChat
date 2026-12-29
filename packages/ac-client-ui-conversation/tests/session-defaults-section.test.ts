// ============================================================
// ac-client-ui-conversation/tests/session-defaults-section.test.ts ——
// 设置「默认会话设置」节接线对拍
//
// 席位贡献形态（settings:section：section 选举键 / 叶词条 / order）与节组件
// 的数据面接线。纯源码对拍——节宿主是 .vue（无整挂先例，按 draft-conv-settings
// 同款锁定）；席位声明与注册键的一致性另由 apps/ui/tests/seats-gate 锁定。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const index = readFileSync(join(here, '..', 'client', 'index.ts'), 'utf-8');
const section = readFileSync(join(here, '..', 'client', 'SessionDefaultsSection.vue'), 'utf-8');

describe('默认会话设置节', () => {
  it('settings:section 贡献：section 选举键 + 叶词条 + order 12（通用 / Agent 设置之后、模型管理之前）', () => {
    expect(index).toContain("ctx.slots.inject('settings:section', () =>");
    expect(index).toContain("id: 'webui-base-conversation.session-defaults',");
    expect(index).toContain('order: 12,');
    // 移动面不进（cr-2201）：注册受 mobileFace 守卫——手机设置左树只留精简节
    expect(index).toContain("if (!mobileFace.value) ctx.slots.inject('settings:section', () =>");
    expect(index).toContain("import { useUiStore, mobileFace } from 'ac-client-ui-layout/client/api';");
    // meta 四键（选举键 / 叶词条 / 分区 / 节头说明）：源码是多行写法——压平空白后对拍
    const squash = (s: string): string => s.replace(/\s+/g, ' ');
    expect(squash(index)).toContain(squash(`meta: {
      section: 'sessionDefaults',
      label: '默认会话设置',
      group: 'main',
      description: '新会话的初始设置——新增会话从这里取初值，不再继承上一个会话里的选择（会话内的调整只属于该会话）。',    }`));
  });

  it('节组件是默认会话设置的唯一写方：整份写回 saveSessionDefaults；选项面与输入栏同源（名册 + poolModelGroups + composeOptions）', () => {
    expect(section.match(/saveSessionDefaults\(/g)).toHaveLength(1);
    expect(section).toContain("toastOk('已保存 · 对新会话生效', { key: 'session-defaults' });");
    expect(section).toContain("import { loadSessionDefaults, saveSessionDefaults, type SessionDefaults } from './sessionDefaults.ts';");
    expect(section).toContain("} from './composeOptions.ts';");
    expect(section).toContain('const modelGroups = computed(() => poolModelGroups(pools.value));');
    expect(section).toContain('discoverPoolModels(');
    expect(section).toContain('!poolModelReachable(pools.value, defaults.value.model)');
    expect(section).toContain("set('workspaceId', v === WS_UNSPECIFIED ? undefined : v);");
    // 默认模型行 = 单下拉按连接分组：选项平铺与引用文案同 Agent 设置共用池域单源（不用两级 pickPool 双下拉）
    expect(section).toContain('...poolModelSelectOptions(modelGroups.value),');
    expect(section).toContain("set('model', value || undefined);");
    expect(section).not.toContain('pickPool');
  });

  it('失效就地提示：Agent / 模型 / 工作区三项判据都在（对应清单已装载才判定）', () => {
    expect(section).toContain('rosterLoaded.value && defaults.value.agentId');
    expect(section).toContain('poolsLoaded.value && defaults.value.model');
    expect(section).toContain("wsBoard?.loaded.value && defaults.value.workspaceId");
    expect(section).toContain('tone="error"');
  });

  it('工具审批初值行：选项来自 composeOptions（APPROVAL_OPTIONS）、选择即整份写回、恢复缺省删键——本节唯一的审批项（实例级兜底「工具需审批时的缺省处置」住「通用」节）', () => {
    expect(section).toContain('const approvalOptions = APPROVAL_OPTIONS.map((o) => ({ value: o.value, label: o.label }));');
    expect(section).toContain('<FieldRow label="工具审批"');
    expect(section).toContain(`:model-value="defaults.approval ?? ''" @update:model-value="set('approval', ($event || undefined) as ComposeApproval | undefined)"`);
    expect(section).toContain(`label="恢复缺省" @click="set('approval', undefined)"`);
  });

  it('组合初值词汇单源：四组选项均来自 composeOptions（APPROVAL_OPTIONS 在列）', () => {
    for (const name of ['EFFORT_OPTIONS', 'TOOL_MODE_OPTIONS', 'BROWSER_TIER_OPTIONS', 'APPROVAL_OPTIONS']) {
      expect(section).toContain(name);
    }
  });

  it('本节只有新会话初值：不承载实例级配置项——无声明字段分块、不依赖 settings 公开面', () => {
    expect(section).not.toContain('DeclaredConfigField');
    expect(section).not.toContain('groupsForSection');
    expect(section).not.toContain('sd-group-title'); // 无「实例级缺省项」分块标题
    expect(section).not.toContain("from 'ac-client-ui-settings/client/api'");
    expect(section).not.toContain('getGlobalConfig');
    // 本节全部数据面 = sessionDefaults（浏览器本地）的唯一写方
    expect(section.match(/saveSessionDefaults\(/g)).toHaveLength(1);
  });
});
