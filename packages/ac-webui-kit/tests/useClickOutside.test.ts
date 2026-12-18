// @vitest-environment jsdom
// ============================================================
// useClickOutside.test.ts —— 「点外关闭」+ 弹层互斥组合式契约（cr-1859）
//
// 锁的是真事件时序（源码对拍锁不住）：
//   ① 开层时同一 tick 的触发点击不算点外（延后挂监听）；
//   ② 点自身区域不关、点外关；
//   ③ 互斥：A 开着，再开 B → A 的 onClose 被调（开新即关旧）——且不依赖 B 的
//      点击冒泡到 document（B 触发器带 @click.stop 的形态：dispatch 时 stopPropagation）；
//   ④ 调用方自行置 false（切会话）让出登记、不回调；再开别的层不误关；
//   ⑤ 卸载让出登记。
// 挂载姿势：createApp + 一个极简组件（组合式须在 setup 内调用）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { useClickOutside } from '../src/base/useClickOutside.ts';

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); document.body.innerHTML = ''; });

/** 极简弹层宿主：触发器按钮 + 面板 div；trigger 点击可 stopPropagation（模拟 @click.stop） */
function mountPopover(name: string, opts: { stopOnTrigger?: boolean } = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const open = ref(false);
  let closed = 0;
  const panel = ref<HTMLElement | null>(null);
  const trigger = ref<HTMLElement | null>(null);
  const Comp = defineComponent({
    setup() {
      useClickOutside(open, () => { closed += 1; open.value = false; }, (t) => {
        const p = panel.value; const tr = trigger.value;
        return !!((p && p.contains(t)) || (tr && tr.contains(t)));
      });
      return () => h('div', { 'data-pop': name }, [
        h('button', { ref: trigger, class: 'trigger', onClick: (e: Event) => { if (opts.stopOnTrigger) e.stopPropagation(); open.value = !open.value; } }),
        open.value ? h('div', { ref: panel, class: 'panel' }) : null,
      ]);
    },
  });
  const app = createApp(Comp);
  app.mount(host);
  unmounts.push(() => { app.unmount(); host.remove(); });
  return { open, name, host, closedCount: () => closed, trigger: () => host.querySelector('.trigger')!, panel: () => host.querySelector('.panel') };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
/** 真实点击：bubbles 到 document；stopPropagation 由组件的 onClick 处理器调（mountPopover 的
 *  stopOnTrigger——与 Vue @click.stop 同一时机：目标阶段），不在 dispatch 之外补调（那是无效的） */
const click = (el: Element) => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};

describe('useClickOutside（cr-1859）', () => {
  it('① 开层时同一 tick 的触发点击不算点外；点自身区域不关；点外关', async () => {
    const a = mountPopover('a');
    click(a.trigger());          // 开层（监听延后挂，此点击不算点外）
    await nextTick(); await tick();
    expect(a.open.value).toBe(true);
    expect(a.panel()).not.toBeNull();
    click(a.panel());            // 点面板内：不关
    await nextTick(); await tick();
    expect(a.open.value).toBe(true);
    document.body.click();       // 点外：关
    await nextTick(); await tick();
    expect(a.open.value).toBe(false);
    expect(a.closedCount()).toBe(1);
  });

  // 回退验证：监听退回冒泡（旧配方）+ 去互斥 → 本例红——B 触发器的 stopPropagation 挡住 A 的
  // 冒泡监听，A 关不掉（真机症状：两弹层重叠）。捕获监听 + 互斥登记任一在位即可过。
  it('③ 互斥：A 开着再开 B（B 触发器 @click.stop 形态）→ A 被关、B 开', async () => {
    const a = mountPopover('a');
    const b = mountPopover('b', { stopOnTrigger: true });
    click(a.trigger()); await nextTick(); await tick();
    expect(a.open.value).toBe(true);
    click(b.trigger()); await nextTick(); await tick();

    expect(b.open.value).toBe(true);
    expect(a.open.value).toBe(false); // 开新即关旧——不依赖 B 的点击冒泡
    expect(a.closedCount()).toBe(1);
    // 再点外：只关 B（A 已关，不重复回调）
    document.body.click(); await nextTick(); await tick();
    expect(b.open.value).toBe(false);
    expect(a.closedCount()).toBe(1);
  });

  it('④ 调用方自行置 false（切会话）让出登记、不回调；此后开别的层不误关它', async () => {
    const a = mountPopover('a');
    const b = mountPopover('b');
    click(a.trigger()); await nextTick(); await tick();
    a.open.value = false;        // 调用方自关
    await nextTick(); await tick();
    expect(a.closedCount()).toBe(0);
    click(b.trigger()); await nextTick(); await tick();
    expect(b.open.value).toBe(true);
    expect(a.closedCount()).toBe(0); // A 已让出，不被 B 的开层误关
  });

  it('⑤ 卸载让出登记：A 开着被卸载，再开 B 不调 A 的 onClose（已卸载的组件不再被写）', async () => {
    const a = mountPopover('a');
    const b = mountPopover('b');
    click(a.trigger()); await nextTick(); await tick();
    const offA = unmounts.shift()!;
    offA();                      // 卸载 A
    click(b.trigger()); await nextTick(); await tick();
    expect(b.open.value).toBe(true);
    expect(a.closedCount()).toBe(0);
  });
});
