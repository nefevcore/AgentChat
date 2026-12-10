// ============================================================
// declared-field-routing.test.ts —— 声明字段面板路由的全仓对账门（cr-1690）
//
// 声明 section 是开放词汇（聚合闸只锁词形）：路由目标写错 = 字段在两端都
// 不渲染——设置项静默消失。运行时由通用节「目标节缺席回落」兜底（行卸载
// 不丢设置）；本门把漂移拦在测试期：
//   ① 路由目标必须是某前端行在 settings:section 席位注册过的节键；
//   ② 权限审批缺省处置落「默认会话设置」节（产品裁决的回归锁）；
//   ③ 声明字段行的写入只有一份实现（DeclaredConfigField）——两个设置节
//      不得各自直连 config/set。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GlobalConfigEntry } from 'ac-extension-core';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const PKGS = path.join(REPO, 'packages');

const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

/** 前端行在 settings:section 席位注册的节键（静态扫描 client 面 register 的 meta.section） */
function registeredSections(): Set<string> {
  const keys = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|vue)$/.test(e.name)) {
        for (const m of fs.readFileSync(full, 'utf-8').matchAll(/meta:\s*\{\s*section:\s*'([^']+)'/g)) keys.add(m[1]!);
      }
    }
  };
  for (const ent of fs.readdirSync(PKGS, { withFileTypes: true })) {
    const dir = path.join(PKGS, ent.name, 'client');
    if (ent.isDirectory() && ent.name.startsWith('ac-client-ui-') && fs.existsSync(dir)) walk(dir);
  }
  return keys;
}

const catalog = (JSON.parse(read('apps/catalog/row-catalog.json')) as { globalConfig: GlobalConfigEntry[] }).globalConfig;

describe('cr-1690 · 声明字段面板路由对账门', () => {
  it('① 路由目标全部是已注册的设置节键', () => {
    const registered = registeredSections();
    expect(registered.has('general')).toBe(true); // 扫描面自检：通用节在册
    const routed = catalog.flatMap((g) => g.fields)
      .filter((f) => f.section !== undefined)
      .map((f) => ({ key: f.key, section: f.section as string }));
    expect(routed.length).toBeGreaterThan(0);
    const lost = routed.filter((r) => !registered.has(r.section));
    expect(lost, '路由目标未注册（字段在两端都不渲染）：' + lost.map((r) => r.key + ' → ' + r.section).join('；')).toEqual([]);
  });

  it('② 权限审批缺省处置落「默认会话设置」节', () => {
    const onAsk = catalog.flatMap((g) => g.fields).find((f) => f.key === 'settings.permission-gate.onAsk');
    expect(onAsk?.section).toBe('sessionDefaults');
  });

  it('③ 声明字段写入只有共用件一份实现；两节经 DeclaredConfigField，通用节带回退分流', () => {
    const general = read('packages/ac-client-ui-settings/client/components/GeneralSection.vue');
    const session = read('packages/ac-client-ui-conversation/client/SessionDefaultsSection.vue');
    const row = read('packages/ac-client-ui-settings/client/components/DeclaredConfigField.vue');
    for (const [name, src] of [['GeneralSection', general], ['SessionDefaultsSection', session]] as const) {
      expect(src, name + ' 不得直连声明键写 API').not.toContain('setConfigKey(');
      expect(src, name + ' 不得直连声明键删 API').not.toContain('deleteConfigKey(');
      expect(src).toContain('<DeclaredConfigField');
    }
    expect(row.match(/setConfigKey\(/g)).toHaveLength(2);
    expect(row.match(/deleteConfigKey\(/g)).toHaveLength(2);
    expect(general).toContain('groupsForSection(entries.value, GENERAL_SECTION, presentSections.value)');
    expect(general).toContain("clientRuntime()?.slots.entries('settings:section')");
    expect(session).toContain("groupsForSection(declaredEntries.value, 'sessionDefaults')");
  });
});