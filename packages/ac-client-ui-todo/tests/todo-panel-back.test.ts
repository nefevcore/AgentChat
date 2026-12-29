// @vitest-environment jsdom
// ============================================================
// ac-client-ui-todo/tests/todo-panel-back.test.ts —— dock 展开态消费返回键（cr-2192）
// 展开态：BACK 只收起（消费）；收起态：不消费，交壳判定 push 页 / root 层。
// createApp 直 mount（项目惯例）；registerBackConsumer 由 AppFrame provide——此处注入桩。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import TodoPanel from '../client/TodoPanel.vue';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); });

function mountPanel(consumer: { fn: (() => boolean) | null }) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(TodoPanel as never, { todos: [{ content: '第一步', status: 'pending' }] } as never) });
  app.provide('registerBackConsumer', (fn: () => boolean) => { consumer.fn = fn; return () => { consumer.fn = null; }; });
  app.mount(root);
  unmounts.push(() => { app.unmount(); root.remove(); });
  return root;
}

describe('TodoPanel · 返回键消费', () => {
  it('收起态不消费；展开后消费并收起；再按交壳', async () => {
    const consumer = { fn: null as (() => boolean) | null };
    const root = mountPanel(consumer);
    await nextTick();
    const dock = root.querySelector<HTMLElement>('.dock')!;
    expect(dock.classList.contains('min')).toBe(true); // 缺省折叠
    expect(consumer.fn).not.toBeNull();
    expect(consumer.fn!()).toBe(false); // 折叠态：不消费
    root.querySelector<HTMLElement>('.dock-toggle')!.click();
    await nextTick();
    expect(dock.classList.contains('min')).toBe(false); // 展开
    expect(consumer.fn!()).toBe(true); // 消费 = 先收起
    await nextTick();
    expect(dock.classList.contains('min')).toBe(true);
    expect(consumer.fn!()).toBe(false); // 已收起：下一次返回交壳
  });

  it('无注入通道（宽屏 / 无 AppFrame）：照常挂载，不注册', async () => {
    const root = mountPanel({ fn: null });
    await nextTick();
    expect(root.querySelector('.dock')).not.toBeNull();
  });

  it('卸载注销消费者', async () => {
    const consumer = { fn: null as (() => boolean) | null };
    const root = mountPanel(consumer);
    await nextTick();
    expect(consumer.fn).not.toBeNull();
    unmounts.splice(0).forEach((off) => off());
    expect(consumer.fn).toBeNull();
  });
});
