// ============================================================
// ac-client-ui-plugin-registry/tests/base-assembly-config-scope.test.ts —— 基座视图
// 配置编辑面范围对账锁（cr-1762 写读分离修复）
//
// 锁定三面：
//   ① 声明单元只读：进声明面的行（config/schema units）参数配置归设置面板——Shell /
//      Agent 基座视图与行抽屉均以 declaredUnits 判据隐藏编辑入口（源码文本锁——本包
//      无组件渲染测试基建，锁声明即锁行为）；
//   ② 载体正名：shell.patch.yml 行条目 config 是「行装载 config」，不是设置分层读取器
//      读的「全局默认层」（config.json settings.<unit>）——视图 / 抽屉文案不得再把它叫
//      「全局默认」（写读分离事故的根因是错名诱导用户在错的载体上改）；
//   ③ Agent 基座视图内联编辑只认 configKeys 声明（不按两层现值并集推断控件——声明之外
//      的键不编辑）。
// node 环境。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const client = (name: string): string => readFileSync(fileURLToPath(new URL('../client/' + name, import.meta.url)), 'utf8');

describe('cr-1762 · 基座视图配置编辑面范围（写读分离修复）', () => {
  it('① 声明单元只读：三处视图 / 抽屉均含 declaredUnits 判据，且编辑入口对其隐藏', () => {
    const shell = client('ShellBaseView.vue');
    const agent = client('AgentBaseView.vue');
    const drawer = client('RowDrawer.vue');
    for (const [name, src] of [['ShellBaseView', shell], ['AgentBaseView', agent], ['RowDrawer', drawer]] as const) {
      expect(src, name + ' 缺声明单元判据').toContain('declaredUnits');
    }
    expect(shell).toMatch(/v-if="isDeclared\(r\)"[^>]*>查看<\/Button>/); // 声明单元 → 只读「查看」
    expect(shell).toMatch(/v-else-if="hasCfg\(r\)"[^>]*>配置<\/Button>/); // 未声明 → 保留装配 config 编辑
    expect(agent).toMatch(/v-if="isDeclared\(r\) && isEquipped\(r\)"[^>]*>设置面板<\/span>/);
    expect(agent).toMatch(/v-else-if="hasCfg\(r\) && isEquipped\(r\)"[^>]*icon="settings"/);
    expect(drawer).toMatch(/v-if="!editing && declared"[^>]*>参数配置在设置面板/);
    expect(drawer).toMatch(/v-else-if="!editing && keys\.length > 0/);
    // 壳宿主取数：config/schema units 进 declaredUnits 并下传两视图
    const host = client('BaseAssemblyHost.vue');
    expect(host).toContain('getGlobalConfigSchema()');
    expect(host).toContain('declaredUnits.value = new Set(');
    expect(host.match(/:declared-units="declaredUnits"/g)).toHaveLength(2);
  });

  it('② 载体正名：shell.patch.yml 行条目 config 不再叫「全局默认」——编辑钮文案 = 行装载 config', () => {
    const shell = client('ShellBaseView.vue');
    expect(shell).not.toMatch(/>\s*全局默认\s*<\/Button>/); // 骨架行钮不再是「全局默认」
    const drawer = client('RowDrawer.vue');
    expect(drawer).toContain("'编辑 shell 行装载 config'");
    expect(drawer).toContain("'编辑本 Agent 装配 config'");
    expect(drawer).not.toContain("'编辑 shell 全局默认'");
    expect(drawer).not.toContain("'编辑本 Agent 配置'");
    // 抽屉横幅点明两个载体的分界（用户不再把行装载 config 当全局默认层）
    expect(drawer).toContain('这不是设置面板的「全局默认层」');
  });

  it('③ Agent 基座内联编辑只认 configKeys 声明：不按两层现值并集推断', () => {
    const agent = client('AgentBaseView.vue');
    expect(agent).toContain("function editableKeys(r: RichRow): string[] { return r.configKeys ?? []; }");
    expect(agent.match(/v-for="k in editableKeys\(r\)"/g)).toHaveLength(1); // 内联编辑展开的键面
    expect(agent).not.toMatch(/import \{[^}]*configKeysOf[^}]*\} from '\.\/baseAssemblyModel\.ts'/); // 并集推断不再被 Agent 视图消费
    // 声明单元 chips 只读展示两层现值并集（归因表性质，不是编辑面）
    expect(agent).toContain("isDeclared(r) ? Object.keys({ ...globalUnitOf(r), ...agentUnitOf(r) }) : editableKeys(r)");
  });
});
