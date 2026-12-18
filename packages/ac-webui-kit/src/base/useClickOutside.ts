// ============================================================
// webui-kit/src/base/useClickOutside.ts —— 「点外关闭」+ 弹层互斥组合式（cr-1859）
//
// 头部 chip / Token 面板 / 更多菜单 / 溢出菜单此前各自手写同一份配方：
//   toggle() 开层时 setTimeout(() => document.addEventListener('click', close, { once: true }))
// 两个缺陷（cr-1859 真机：连续点两个控件，两弹层重叠）：
//   ① 触发器带 @click.stop——点第二个控件时事件不冒泡到 document，先开者的
//      once 监听器收不到关闭信号，两弹层同时在屏；
//   ② 各管各的 open ref，没有「同时只能开一个」的约束。
// 本组合式：
//   · 模块级「当前打开的弹层」登记（active）——open 变 true 时若已有别的弹层打开，
//     先调它的 onClose 关掉再登记自己（开新即关旧）；
//   · document 监听挂**捕获阶段**（capture: true）——@click.stop 只挡冒泡，挡不住
//     捕获，任何处的点击先开者都能收到；
//   · 自身触发器 / 面板内的点击不算「点外」（isInside 谓词判定）；
//   · 关层 / 卸载即摘监听并让出登记（登记不等于监听：登记随 open 走，监听随 open 走）。
// 消费方约定：toggle 时只需 open.value = !open.value；关闭一律经 onClose 回调
//（组合式不直接写调用方的 ref——与 useAnchoredMenu 同款「调用方持有开合态」纪律）。
// ============================================================
import { watch, onBeforeUnmount, type Ref } from 'vue';

/** 当前打开的弹层（模块级——跨组件实例互斥；null = 无） */
let active: { close: () => void } | null = null;

/**
 * @param open 开合态 ref（调用方持有；组合式只读）
 * @param onClose 关层回调（组合式不直写 ref——调用方在回调里置 false 并做自己的收尾）
 * @param isInside 点击是否落在「自身区域」（触发器 + 面板）；缺省 = 一律算点外
 */
export function useClickOutside(
  open: Ref<boolean>,
  onClose: () => void,
  isInside: (target: Node) => boolean = () => false,
): void {
  let listening = false;

  /** 统一关层：让出登记 + 摘监听 + 回调（回调幂等性归调用方） */
  function close(): void {
    if (active?.close === close) active = null;
    if (listening) {
      document.removeEventListener('click', onDocClick, true);
      listening = false;
    }
    onClose();
  }

  function onDocClick(e: Event): void {
    const t = e.target;
    if (t instanceof Node && isInside(t)) return; // 自身区域：不算点外
    close();
  }

  watch(open, (on) => {
    if (on) {
      // 开新即关旧：别的弹层正开着，先关它（它的 once 监听靠冒泡、被本控件的
      // @click.stop 挡住——所以由开新方主动关，不等它自己收信号）
      if (active !== null && active.close !== close) active.close();
      active = { close };
      if (!listening) {
        // 同一 tick 内的触发点击不应当作点外：延后到下一个宏任务再挂
        setTimeout(() => {
          if (active?.close !== close) return; // 延后窗内已关 / 已被顶替
          document.addEventListener('click', onDocClick, true);
          listening = true;
        }, 0);
      }
    } else {
      // 调用方自行置 false（如切换会话）：让出登记、摘监听，不回调（避免重入）
      if (active?.close === close) active = null;
      if (listening) {
        document.removeEventListener('click', onDocClick, true);
        listening = false;
      }
    }
  }, { flush: 'sync' });

  onBeforeUnmount(() => {
    if (active?.close === close) active = null;
    if (listening) document.removeEventListener('click', onDocClick, true);
  });
}
