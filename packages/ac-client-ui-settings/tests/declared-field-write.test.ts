// ============================================================
// declared-field-write.test.ts —— 声明字段写入与落点的全仓对账门
//
// 声明字段（ac.globalConfig）的面板写入只有一份实现（DeclaredConfigField），
// 实例级配置项按组 section 路由到设置节（通用 / 域节；字段级路由不设），
// 本门把回流拦在测试期：
//   ① 设置节组件不得各自直连声明键写 API（两处各写一份迟早走散；ui-remote 不直连 config/set）；
//   ② 字段级 section 不得出现；组级 section 必指向节目录内的节（缺叶 = 该组不可达）；落点分布锁；
//   ③ 「默认会话设置」节只有新会话初值，不消费声明目录。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfigEntry, GlobalConfigEntry, GlobalConfigSectionEntry } from 'ac-extension-core';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

const projection = JSON.parse(read('apps/catalog/row-catalog.json')) as {
  globalConfig: GlobalConfigEntry[]; globalConfigSections: GlobalConfigSectionEntry[]; agentConfig: AgentConfigEntry[];
};
const catalog = projection.globalConfig;
const sections = projection.globalConfigSections;
const units = projection.agentConfig;

describe('声明字段写入与落点对账门', () => {
  it('① 声明字段写入只有共用件一份实现：设置节组件不得直连声明键写 API', () => {
    const section = read('packages/ac-client-ui-settings/client/components/DeclaredGroupsSection.vue');
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    const row = read('packages/ac-client-ui-settings/client/components/DeclaredConfigField.vue');
    for (const [name, src] of [['DeclaredGroupsSection', section], ['SessionDefaultsSection', session]] as const) {
      expect(src, name + ' 不得直连声明键写 API').not.toContain('setConfigKey(');
      expect(src, name + ' 不得直连声明键删 API').not.toContain('deleteConfigKey(');
    }
    expect(row.match(/setConfigKey\(/g)).toHaveLength(2);
    expect(row.match(/deleteConfigKey\(/g)).toHaveLength(2);
    expect(section).toContain('<DeclaredConfigField');
    // 声明键 settings.remoteLink.* 只经共用件写，域节不得内联编辑
    expect(read('packages/ac-client-ui-remote/client/RemoteDevices.vue')).not.toContain("'config/set'");
  });

  it('② 字段级 section 不得出现；组级 section 必指向节目录内的节 + 落点分布锁 + 派生组 ↔ 单元组一一对应', () => {
    const routedFields = catalog.flatMap((g) => g.fields).filter((f) => 'section' in f).map((f) => f.key);
    expect(routedFields, '字段仍带 section：' + routedFields.join('；')).toEqual([]);
    const sectionIds = new Set(sections.map((s) => s.id));
    const orphans = catalog.filter((g) => g.section !== undefined && !sectionIds.has(g.section)).map((g) => g.id + ' → ' + g.section);
    expect(orphans, '组指向未声明节：' + orphans.join('；')).toEqual([]);
    // 落点分布：通用只留开发者模式 + 时区（跨域项）；域组各归其节；单元字段派生组
    // 按单元组 section 路由（命令执行 / 程序化执行 → 命令与执行；记忆 → 记忆归档；技能 → 技能）
    const unitIds = new Set(units.map((u) => u.unit));
    expect(catalog.filter((g) => g.section === undefined).map((g) => g.id).sort()).toEqual(['devMode', 'timers']);
    expect(Object.fromEntries(catalog.filter((g) => g.section !== undefined && !unitIds.has(g.id)).map((g) => [g.id, g.section]))).toEqual({
      fileSnapshots: 'files', fileVersions: 'files', fsSource: 'files',
      archive: 'archive', inbound: 'inbound', 'inbound-reception': 'inbound', remoteLink: 'remote',
      alerts: 'alerts', // 内部告警组
      sessionGc: 'sessions', // 会话自动清理（cr-2232：opt-in，缺省关闭）
    });
    // 入向通道节三分（cr-2168 / cr-2169）：总开关 + 判定职位两键是声明键（共用件写；tools / workspace
    // 由系统指定、不进声明面）；通道清单是领域对象清单——不进声明面，专属编辑器
    // ac-client-ui-inbound 经 config/set 整值写（同 searchProviders）
    expect(catalog.find((g) => g.id === 'inbound')!.fields.map((f) => f.key)).toEqual(['settings.inbound.enabled']);
    expect(catalog.find((g) => g.id === 'inbound-reception')!.fields.map((f) => f.key)).toEqual([
      'inbound.reception.agentId', 'inbound.reception.timezone',
    ]);
    expect(catalog.flatMap((g) => g.fields).map((f) => f.key)).not.toContain('inbound.channels');
    expect(read('packages/ac-client-ui-inbound/client/inboundApi.ts')).toContain("key: 'inbound.channels'");
    expect(Object.fromEntries(units.map((u) => [u.unit, u.section]))).toEqual({
      'permission-gate': 'permission', mcp: 'mcp',
      'shell-tools': 'execution', memory: 'archive', skill: 'skill', 'run-code': 'execution',
      group: 'collab', subagent: 'collab', 'fs-tools': 'files',
      browser: 'browser', // 连接模式
      'auto-title': 'auxModels', // 会话命名模型 → 独立「辅助模型」节（model 型字段 + 池模型下拉）
    });

    // 陈旧写档位全局层住 fileVersions 组、Agent 层住 fs-tools 派生组：两处键名不得分叉
    expect(catalog.find((g) => g.id === 'fileVersions')!.fields.map((f) => f.key)).toEqual(['settings.fileVersions.maxBytes']);
    expect(catalog.find((g) => g.id === 'fs-tools')!.fields.map((f) => f.key)).toEqual(['settings.fs-tools.versioning']);
    // 声明跟随名字锚：fs-tools 声明住 ac-fs-tools、缺省常量本地声明（不跨包引 ac-file-snapshots
    // ——伴生装配不入 deps）；与消费方兜底常量的相等在此对账，防两处走散
    expect(catalog.find((g) => g.id === 'fs-tools')!.owner).toBe('ac-fs-tools');
    expect(read('packages/ac-fs-tools/src/defaults.ts')).toContain("DEFAULT_VERSIONING = 'strict'");
    expect(read('packages/ac-file-snapshots/src/versions.ts')).toMatch(/export const DEFAULT_VERSIONING: VersioningMode = 'strict'/);
    // web-tools 无 per-Agent 读取面：settingsOf(…, 'web-tools') 与形状接口不得存在
    const web = read('packages/ac-web-tools/src/index.ts');
    expect(web).not.toContain("settingsOf(call.agentId, 'web-tools')");
    expect(web).not.toContain('WebToolsSettings');
    // 派生组 ↔ 单元组一一对应：每个单元组在 groups 内恰有一个同 id 带 unit 标记的派生组，键位 = settings.<unit>.<name>
    for (const u of units) {
      const derived = catalog.filter((g) => g.unit === u.unit);
      expect(derived).toHaveLength(1);
      expect(derived[0]!.fields.map((f) => f.key)).toEqual(u.fields.map((f) => 'settings.' + u.unit + '.' + f.name));
      expect(derived[0]!.fields.every((f) => !('agentDescription' in f) && !('name' in f))).toBe(true); // 派生副本剥 Agent 专属字段
      expect(derived[0]!.section).toBe(u.section);
    }
    expect(catalog.filter((g) => g.unit !== undefined).map((g) => g.id).sort()).toEqual([...unitIds].sort());
    expect(sections.map((s) => [s.id, s.label])).toEqual([
      ['sessions', '会话'], // cr-2232：会话自动清理组（opt-in）——新会话初值另在前端「默认会话设置」节（main 区）
      ['execution', '命令与执行'], ['auxModels', '辅助模型'], ['permission', '权限审批'], ['files', '文件'], ['archive', '记忆归档'],
      ['skill', '技能'], ['browser', '浏览器'], ['collab', '协作与委派'], ['mcp', 'MCP 服务器'], ['inbound', '入向通道'], ['alerts', '内部告警'], ['remote', '远程设备'],

    ]); // inbound 取 22 避模型管理叶撞值——排 mcp(21) 之后是接受的代价；auxModels 节只为 auto-title 派生组而立（模型管理叶由域行派生）
    expect(sections.find((s) => s.id === 'execution')!.owners).toEqual(['ac-shell-tools']); // 节声明由一包出，其余单元组只指 section
    expect(sections.find((s) => s.id === 'collab')!.owners).toEqual(['ac-messaging-tools']);
    expect(catalog.filter((g) => g.section === 'archive').map((g) => g.id)).toEqual(['archive', 'memory']); // 记忆时间线并入记忆归档节
  });

  it('③ 单元字段写入只有共用件一份实现：Agent 面板组件不得直连 agents/update-config 写声明单元键；agentConfig 组内 onAsk 值域与门声明同源', () => {
    const pane = read('packages/ac-client-ui-agents/client/AgentPane.vue');
    // 审批行由声明目录渲染：AgentPane 不得自持审批词面（词面单源在 agentConfig 声明）
    expect(pane).not.toContain('AGENT_APPROVALS');
    expect(pane).not.toContain('approvalSelectOptions');
    // Agent scope 是草稿模型：声明单元键的唯一读口 = rosterApi getAgentConfig 物化 raw.units、唯一写口 =
    // saveAgentConfig 的 units diff → patch.settings——面板组件只改草稿（setUnitKey），不直连写 RPC
    expect(pane).not.toContain("'agents/update-config'");
    // 渲染器在 ui-settings（DeclaredUnitFields——agent / workspace 两个 scope 共用），同样不得直连写 RPC
    expect(read('packages/ac-client-ui-settings/client/components/DeclaredUnitFields.vue')).not.toContain("'agents/update-config'");
    expect(read('packages/ac-client-ui-settings/client/components/DeclaredUnitFields.vue')).not.toContain("'/api/workspaces'");
    const roster = read('packages/ac-client-ui-agents/client/rosterApi.ts');
    expect(roster.match(/rpc\.call\('agents\/update-config'/g)).toHaveLength(1); // 写口单实现
    expect(roster).not.toContain("units['permission-gate']"); // 审批无专属单元映射（security 走 raw.security 专属行，不在声明面）
    expect(roster).not.toContain('bodyCfg.approval');
    expect(roster).toContain('unitsSaved'); // diff 基线
    const vocab = read('packages/ac-client-ui-agents/client/agentVocab.ts');
    expect(vocab).not.toContain('AGENT_APPROVALS');
  });

  it('④ 「默认会话设置」节只有新会话初值：不消费声明目录（实例级配置项按 section 路由到通用 / 域节）', () => {
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    expect(session).not.toContain('DeclaredConfigField');
    expect(session).not.toContain('getGlobalConfigSchema');
    expect(session).toContain("import { loadSessionDefaults, saveSessionDefaults, type SessionDefaults } from './sessionDefaults.ts';");
  });
});
