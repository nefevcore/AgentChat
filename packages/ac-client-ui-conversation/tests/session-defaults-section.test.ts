// ============================================================
// ac-client-ui-conversation/tests/session-defaults-section.test.ts ——
// 设置「默认会话设置」节接线对拍（cr-1689）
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

describe('默认会话设置节（cr-1689）', () => {
  it('settings:section 贡献：section 选举键 + 叶词条 + order 12（通用 / Agent 设置之后、模型管理之前）', () => {
    expect(index).toContain("ctx.slots.inject('settings:section', () =>");
    expect(index).toContain("id: 'webui-base-conversation.session-defaults',");
    expect(index).toContain('order: 12,');
    expect(index).toContain("meta: { section: 'sessionDefaults', label: '默认会话设置' },");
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
  });

  it('失效就地提示：Agent / 模型 / 工作区三项判据都在（对应清单已装载才判定）', () => {
    expect(section).toContain('rosterLoaded.value && defaults.value.agentId');
    expect(section).toContain('poolsLoaded.value && defaults.value.model');
    expect(section).toContain("wsBoard?.loaded.value && defaults.value.workspaceId");
    expect(section).toContain('tone="error"');
  });
});
