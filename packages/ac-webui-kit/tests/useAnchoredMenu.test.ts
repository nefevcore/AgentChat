// ============================================================
// useAnchoredMenu.test.ts —— 锚定菜单定位组合式契约（cr-1540）
// 纯源码对拍 + 定位数学单测：Teleport 菜单的三个硬约束（两向显式 top/bottom 压掉
// kit 配方过约束 / 右缘对齐夹紧视口 / z 随宿主层非常量）。布局量不到浏览器，
// 断了就是肉眼才发现的回归。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '../src/base/useAnchoredMenu.ts'), 'utf8');
const pkgs = join(here, '..', '..');
const single = readFileSync(join(pkgs, 'ac-client-ui-singles/client/SingleHeaderActions.vue'), 'utf8');
const agent = readFileSync(join(pkgs, 'ac-client-ui-agents/client/AgentHeaderActions.vue'), 'utf8');

describe('useAnchoredMenu（cr-1540）', () => {
  it('两向都显式写 top/bottom（另一向 auto）——压掉 kit .ui-dd-menu 配方防过约束', () => {
    expect(src).toMatch(/top: p\.y \+ 'px', bottom: 'auto'/);
    expect(src).toMatch(/top: 'auto', bottom: \(window\.innerHeight - p\.y\) \+ 'px'/);
  });

  it('z 经 hostZIndex（宿主层 + 1），非常量', () => {
    expect(src).toContain("import { hostZIndex } from './float.ts';");
    expect(src).toMatch(/z: hostZIndex\(triggerRef\.value\)/);
    expect(src).not.toMatch(/zIndex: '\d+'/);
  });

  it('右缘对齐：x = tr.right − w 并夹紧视口左缘（贴右缘触发器不出屏）', () => {
    expect(src).toMatch(/Math\.max\(margin, Math\.min\(tr\.right - w, window\.innerWidth - w - margin\)\)/);
  });

  it('显示期滚动/resize 跟随重定位（rAF 单帧），触发器离场即 onClose', () => {
    expect(src).toContain("window.addEventListener('scroll', onViewportChange, true)");
    expect(src).toContain('requestAnimationFrame(');
    expect(src).toMatch(/if \(open\.value && !place\(\)\) onClose\(\);/);
    expect(src).toMatch(/if \(!place\(\)\) onClose\(\);/);
  });

  it('关层即摘监听 + 清 pos（防残留 visibility:hidden 以外的坐标复用）', () => {
    expect(src).toContain('pos.value = null;');
    expect(src).toContain("window.removeEventListener('scroll', onViewportChange, true)");
  });

  it('两个头部动作件：菜单 Teleport body + 消费组合式，不再有 absolute 右锚定残留', () => {
    for (const f of [single, agent]) {
      expect(f).toContain('<Teleport to="body">');
      expect(f).toContain(':style="moreMenuStyle"');
      // 解构取 style——组合式返回 { style }；曾误把返回对象当样式绑（normalizeStyle 静默丢弃 → 菜单无定位）
      expect(f).toMatch(/const \{ style: moreMenuStyle \} = useAnchoredMenu\(showMoreMenu, moreTriggerRef, closeMoreMenu, \{ width: 180, align: 'right'/);
      expect(f).not.toMatch(/left: auto/);
      expect(f).not.toMatch(/right: 0/);
    }
  });
});
