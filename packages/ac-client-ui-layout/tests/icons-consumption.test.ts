// ============================================================
// ac-client-ui-layout/tests/icons-consumption.test.ts —— 图标消费面
// 源码锁：ActivityBar / MobileMoreSheet 的图标一律走 kit Icon，源码面
// 不得出现内联 SVG；「检查更新」图标名单源 badge-check。
//
// 图标名解析有效性由 webui 测试天然守卫（挂载即解析 ~icons 虚拟模块，
// 未注册名当场炸）；kit icons.ts 不进包入口，深路径 import 违包边界。
// node 环境（fs 直读，零组件渲染）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('图标消费 · 源码面锁', () => {
  it('ActivityBar/MobileMoreSheet 无内联 <svg（图标一律走 kit Icon）', () => {
    for (const f of ['ActivityBar.vue', 'MobileMoreSheet.vue'] as const) {
      const p = fileURLToPath(new URL(`../client/${f}`, import.meta.url));
      const src = readFileSync(p, 'utf8');
      expect(src.includes('<svg'), f).toBe(false);
    }
  });

  it('「检查更新」图标名单源 badge-check（两组件一致，防再走散）', () => {
    const bar = readFileSync(fileURLToPath(new URL('../client/ActivityBar.vue', import.meta.url)), 'utf8');
    const sheet = readFileSync(fileURLToPath(new URL('../client/MobileMoreSheet.vue', import.meta.url)), 'utf8');
    expect(bar).toContain('badge-check');
    expect(sheet).toContain('badge-check');
    expect(bar).not.toContain('refresh-cw');
    expect(sheet).not.toContain("name=\"info\"");
  });
});
