// ============================================================
// declared-field-write.test.ts —— 声明字段写入与落点的全仓对账门
//
// 声明字段（ac.globalConfig）的面板写入只有一份实现（DeclaredConfigField），
// 实例级配置项按组 section 路由到设置节（通用 / 域节，cr-1757；字段级路由
// cr-1698 退役），本门把回流拦在测试期：
//   ① 设置节组件不得各自直连声明键写 API（两处各写一份迟早走散；既有域节的
//      内联编辑器随 cr-1757 退役——ui-remote 不再直连 config/set）；
//   ② 字段级 section 仍退役；组级 section 必指向节目录内的节（缺叶 = 该组不可达）；
//      落点分布锁（用户裁决 cr-1757）；
//   ③ 「默认会话设置」节只有新会话初值，不消费声明目录。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GlobalConfigEntry, GlobalConfigSectionEntry } from 'ac-extension-core';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

const projection = JSON.parse(read('apps/catalog/row-catalog.json')) as { globalConfig: GlobalConfigEntry[]; globalConfigSections: GlobalConfigSectionEntry[] };
const catalog = projection.globalConfig;
const sections = projection.globalConfigSections;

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
    // 既有域节的内联编辑器随 cr-1757 退役：声明键 settings.remoteLink.* 只经共用件写
    expect(read('packages/ac-client-ui-remote/client/RemoteDevices.vue')).not.toContain("'config/set'");
  });

  it('② 字段级 section 仍退役（cr-1698）；组级 section 必指向节目录内的节 + 落点分布锁（cr-1757）', () => {
    const routedFields = catalog.flatMap((g) => g.fields).filter((f) => 'section' in f).map((f) => f.key);
    expect(routedFields, '字段仍带 section：' + routedFields.join('；')).toEqual([]);
    const sectionIds = new Set(sections.map((s) => s.id));
    const orphans = catalog.filter((g) => g.section !== undefined && !sectionIds.has(g.section)).map((g) => g.id + ' → ' + g.section);
    expect(orphans, '组指向未声明节：' + orphans.join('；')).toEqual([]);
    // 落点分布 = 用户裁决：通用只留开发者模式 + 时区（跨域项）；域组各归其节
    expect(catalog.filter((g) => g.section === undefined).map((g) => g.id).sort()).toEqual(['devMode', 'timers']);
    expect(Object.fromEntries(catalog.filter((g) => g.section !== undefined).map((g) => [g.id, g.section]))).toEqual({
      permissionGate: 'permission', fileSnapshots: 'files', fileVersions: 'files', fsSource: 'files',
      archive: 'archive', inbound: 'inbound', mcp: 'mcp', remoteLink: 'remote',
    });
    expect(sections.map((s) => [s.id, s.label])).toEqual([
      ['permission', '权限审批'], ['files', '文件'], ['archive', '记忆归档'], ['inbound', '入向通道'], ['mcp', 'MCP 服务器'], ['remote', '远程设备'],
    ]);
  });

  it('③ 「默认会话设置」节只有新会话初值：不消费声明目录（实例级配置项按 section 路由到通用 / 域节，cr-1757）', () => {
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    expect(session).not.toContain('DeclaredConfigField');
    expect(session).not.toContain('getGlobalConfigSchema');
    expect(session).toContain("import { loadSessionDefaults, saveSessionDefaults, type SessionDefaults } from './sessionDefaults.ts';");
  });
});
