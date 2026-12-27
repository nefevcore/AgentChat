// ============================================================
// scroll-clamp.test.ts —— 内容收缩钳制不误判上翻（几何判据）
// 序列复现：贴底 → 历史合并/组件重建（scrollHeight 塌缩，scrollTop 被钳到新
// 最大值）→ scroll 事件不得判为用户上翻（否则自动跟随被杀 + 上翻分帧把视口钉
// 在会话中部）；同高真上滚仍正常置位。控制器只记「最近写入值」：钳制恰落新
// 最大值 = 距底 0 = 跟随，无需跟踪 scrollHeight 做「塌缩豁免」。
// jsdom 无布局且 scrollTop 不保值：三项几何 defineProperty 覆写模拟（赋值按
// 最大滚动值钳制，与浏览器一致）。
// ============================================================
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createApp, h, ref, defineComponent, onMounted } from 'vue';
import { useViewportController } from '../client/viewportController.ts';

describe('视口控制器：内容收缩钳制不误判上翻（几何判据，无塌缩豁免）', () => {
  it('scrollHeight 变化帧（DOM 重建钳制）→ 不置 isUserScrolledUp；同高上滚 → 正常置位', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let shell!: ReturnType<typeof useViewportController>;
    let box!: HTMLElement;
    const Host = defineComponent({
      setup() {
        const container = ref<HTMLElement>();
        shell = useViewportController({
          container,
          onTopThreshold: () => {},
          signal: () => [0, 0] as const,
        });
        onMounted(() => { box = container.value!; });
        return () => h('div', { ref: container, style: 'height:100px;overflow:auto' });
      },
    });
    const app = createApp(Host);
    app.mount(root);

    let height = 2000;
    let top = 0;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(box, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => { top = Math.max(0, Math.min(v, height - 100)); },
    });
    const setHeight = (v: number) => {
      height = v;
      top = Math.max(0, Math.min(top, height - 100)); // 内容收缩 → 浏览器钳制
    };
    // 帧1：用户滚到底（高 2000 → max 1900）
    box.scrollTop = 1900;
    shell.onScroll();
    expect(shell.isUserScrolledUp.value).toBe(false);
    // 帧2：内容塌缩（历史重建）——scrollHeight 500，scrollTop 被钳到 400（新 max）
    setHeight(500);
    shell.onScroll();
    expect(shell.isUserScrolledUp.value).toBe(false);
    // 帧3：同高（500）真用户上滚 400 → 100
    box.scrollTop = 100;
    shell.onScroll();
    expect(shell.isUserScrolledUp.value).toBe(true); // 真上翻仍正确识别

    app.unmount();
    root.remove();
  });
});
