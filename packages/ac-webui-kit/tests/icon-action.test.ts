// @vitest-environment jsdom
// ============================================================
// ac-webui-kit/tests/icon-action.test.ts —— 小图标动作钮 IconAction 的禁用
// 契约（cr-1735）
//
// 真渲染（createApp 直 mount——项目惯例）。锁定：disabled 是原生 button 的
// 禁用态（点击不发 emit——此前靠属性透传才有此行为，且没有禁用视觉）；
// 可达名（aria-label / title）在两态恒在。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h } from 'vue';
import IconAction from '../src/base/IconAction.vue';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); });

function mountAction(disabled: boolean) {
  const clicks: number[] = [];
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(IconAction, { icon: 'trash', label: '删除', disabled, onClick: () => clicks.push(1) }) });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return { button: root.querySelector<HTMLButtonElement>('button.ui-icon-action')!, clicks };
}

describe('cr-1735 · IconAction disabled', () => {
  it('禁用 = 原生 button 禁用态：点击不发 emit；可达名保留', () => {
    const { button, clicks } = mountAction(true);
    expect(button.disabled).toBe(true);
    button.click();
    expect(clicks).toHaveLength(0);
    expect(button.getAttribute('aria-label')).toBe('删除');
    expect(button.getAttribute('title')).toBe('删除');
  });

  it('未禁用：点击发 emit', () => {
    const { button, clicks } = mountAction(false);
    expect(button.disabled).toBe(false);
    button.click();
    expect(clicks).toHaveLength(1);
  });
});