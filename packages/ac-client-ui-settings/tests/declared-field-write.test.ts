// ============================================================
// declared-field-write.test.ts —— 声明字段写入与落点的全仓对账门
//
// 声明字段（ac.globalConfig）的面板写入只有一份实现（DeclaredConfigField），
// 且实例级配置项一律渲染在「通用」节——字段 section 路由机制 cr-1698 退役，
// 本门把回流拦在测试期：
//   ① 设置节组件不得各自直连声明键写 API（两处各写一份迟早走散）；
//   ② 目录内任何字段不得声明 section（聚合闸亦 fail-loud——投影旧档兜底）；
//   ③ 「默认会话设置」节只有新会话初值，不消费声明目录。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GlobalConfigEntry } from 'ac-extension-core';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

const catalog = (JSON.parse(read('apps/catalog/row-catalog.json')) as { globalConfig: GlobalConfigEntry[] }).globalConfig;

describe('声明字段写入与落点对账门', () => {
  it('① 声明字段写入只有共用件一份实现：设置节组件不得直连声明键写 API', () => {
    const general = read('packages/ac-client-ui-settings/client/components/GeneralSection.vue');
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    const row = read('packages/ac-client-ui-settings/client/components/DeclaredConfigField.vue');
    for (const [name, src] of [['GeneralSection', general], ['SessionDefaultsSection', session]] as const) {
      expect(src, name + ' 不得直连声明键写 API').not.toContain('setConfigKey(');
      expect(src, name + ' 不得直连声明键删 API').not.toContain('deleteConfigKey(');
    }
    expect(row.match(/setConfigKey\(/g)).toHaveLength(2);
    expect(row.match(/deleteConfigKey\(/g)).toHaveLength(2);
    expect(general).toContain('<DeclaredConfigField');
  });

  it('② 目录内字段不得声明 section（面板路由 cr-1698 退役；投影旧档兜底）', () => {
    const routed = catalog.flatMap((g) => g.fields).filter((f) => 'section' in f).map((f) => f.key);
    expect(routed, '字段仍带 section：' + routed.join('；')).toEqual([]);
  });

  it('③ 「默认会话设置」节只有新会话初值：不消费声明目录（实例级配置项一律住通用节）', () => {
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    expect(session).not.toContain('DeclaredConfigField');
    expect(session).not.toContain('getGlobalConfigSchema');
    expect(session).toContain("import { loadSessionDefaults, saveSessionDefaults, type SessionDefaults } from './sessionDefaults.ts';");
  });
});
