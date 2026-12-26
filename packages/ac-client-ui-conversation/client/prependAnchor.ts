// ============================================================
// ac-client-ui-conversation/client/prependAnchor.ts —— 上翻前插锚定
//（cr-2052 2026-12-26）
//
// 续拉更早历史 / 窗口化补挂把条目前插到滚动内容顶部时，「用户正在看的内容」
// 必须原位不动。此前按 scrollHeight 差值补偿（scrollTop += ΔH），前提是
// 「等待期间的高度变化全部来自视口上方的前插」——真机实测不成立：
//   · 顶部加载指示器随请求出现 / 落地即消失，各推内容一次（~53px）；
//   · .turn-item 用 content-visibility:auto + 占位 220px 跳过屏外布局，
//     用户滚到顶时视口附近的占位项逐帧展开成自然高度（视口下方增长，不动
//     锚点）——差值公式把它一并当前插补偿，视口被推离锚点 1.8k～3.4k px
//     （cr-2052 实测：锚点视口偏移 16 → -1770 / -3368）；
//   · 前插项落地的下一帧才进入 c-v 判定：视口边距内的占位项展开 → 锚点
//     再漂移（合成实验：补偿精确落地后首帧锚点 +1400）。
// 现改为锚点校正：锚 = 首个底边越过视口顶的条目元素 + 其视口偏移；
// 前插落地（DOM 更新后、绘制前）按锚点位移校正 scrollTop；随后开沉降窗
// ——ResizeObserver 盯锚点之前的全部同级条目，尺寸再变即再校正（RO 回调
// 在布局后、绘制前，校正不可见）。用户滚动 = 重基线（目标偏移改为当前值
// ——校正只吸收锚点上方的变化，绝不回滚用户滚动）；静默超时收窗。
// 校正写入经 useChatShell.writeScrollTop（记账），scroll 回声不被方向判定
// 误读、也不会误触发顶部阈值回调。
// ============================================================

/** 沉降窗：最后一次尺寸变化后静默多久收窗 */
const QUIET_MS = 800;
/** 沉降窗硬上限（异步内容持续变化时不无限观察） */
const MAX_MS = 4000;

export interface PrependAnchorHold {
  /** 前插落地后调用（await nextTick 之后、绘制之前）：按锚点位移校正一次
   *  + 开沉降窗。重复调用 = 再校正一次（幂等）。 */
  settle(): void;
  /** 放弃（会话切换 / 未落地 / 组件卸载）——幂等 */
  release(): void;
}

type Timer = ReturnType<typeof setTimeout>;

/** 持有上翻前插锚：捕获首个可见条目为锚并挂用户滚动重基线监听。
 *  writeScrollTop = 宿主的程序滚动写入口（须带对账记账）。
 *  无可见条目（空列表 / 容器隐藏）返回 null → 调用方回落高度差补偿。 */
export function holdPrependAnchor(
  container: HTMLElement,
  writeScrollTop: (y: number) => void,
): PrependAnchorHold | null {
  const found = firstVisibleItem(container);
  if (found === null) return null;
  const el: HTMLElement = found; // 闭包内不依赖控制流收窄
  /** 目标视口偏移（锚点顶 − 容器顶）；用户滚动时重基线 */
  let offset = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  /** 最近一次程序写入后的 scrollTop（scroll 事件异步派发——按值对账区分回声与用户滚动） */
  let expected = container.scrollTop;
  // 可变状态挂对象：released / ro 只在 release() / startWindow() 内赋值，裸 let
  // 会被控制流分析在闭包里折叠成字面量常量（no-unnecessary-condition 误报）
  const st: { released: boolean; ro: ResizeObserver | null; quiet?: Timer; max?: Timer } = {
    released: false,
    ro: null,
  };

  function anchorTop(): number {
    return el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  }
  /** 锚点位移校正：位移 < 1px 视为静止。返回 false = 已释放 / 锚离场即释放
   *  （调用方据此停手——控制流分析看不见 apply 内部的释放，不靠再读标志） */
  function apply(): boolean {
    if (st.released) return false;
    if (!el.isConnected) { release(); return false; }
    const d = anchorTop() - offset;
    if (Math.abs(d) >= 1) {
      writeScrollTop(container.scrollTop + d);
      expected = container.scrollTop; // 浏览器可能钳制——按实际值记账
    }
    return true;
  }
  function onScroll(): void {
    if (st.released) return;
    // 非回声 = 用户 / 浏览器滚动：目标偏移改为锚点当前值（后续校正只吸收
    // 锚点上方的变化，不回滚这次滚动）
    if (Math.abs(container.scrollTop - expected) > 0.5) offset = anchorTop();
  }
  function release(): void {
    if (st.released) return;
    st.released = true;
    st.ro?.disconnect();
    st.ro = null;
    clearTimeout(st.quiet);
    clearTimeout(st.max);
    container.removeEventListener('scroll', onScroll);
  }
  function arm(): void {
    clearTimeout(st.quiet);
    st.quiet = setTimeout(release, QUIET_MS);
  }
  /** 沉降窗：盯锚点之前的全部同级条目（前插段），尺寸再变即再校正 */
  function startWindow(first: Element): void {
    const observer = new ResizeObserver(() => {
      if (apply()) arm();
    });
    st.ro = observer;
    for (let s: Element | null = first; s !== null; s = s.previousElementSibling) observer.observe(s);
    st.max = setTimeout(release, MAX_MS);
  }
  container.addEventListener('scroll', onScroll);
  return {
    settle() {
      if (st.released) return;
      if (!apply()) return;
      if (st.ro === null) {
        // 无 ResizeObserver（jsdom）或锚已居首（无前插段可盯）：只校正一次
        const prev: Element | null = el.previousElementSibling;
        if (typeof ResizeObserver === 'undefined' || prev === null) { release(); return; }
        startWindow(prev);
      }
      arm();
    },
    release,
  };
}

/** 首个可见条目（底边越过视口顶；窗口化渲染下可见者必在已挂窗口内） */
function firstVisibleItem(container: HTMLElement): HTMLElement | null {
  const top = container.getBoundingClientRect().top + 1;
  for (const el of Array.from(container.querySelectorAll<HTMLElement>('[data-item-key]'))) {
    if (el.getBoundingClientRect().bottom > top) return el;
  }
  return null;
}
