// @vitest-environment jsdom
// ============================================================
// header-chip-reactive.test.ts —— 会话头子Agent chip 渲染响应性回归（cr-1857）
//
// 根因形态：chip 内持有会话域 ref 的变量曾是普通变量（非 ref）——computed
// 读它没有响应式依赖；watch 把 ref 赋进去若发生在 computed 首次求值之后
//（真机 reload 时序），computed 永远缓存 []，chip 按_total > 0 自隐、间歇性
// 不出现（board 里会话域 ref 已就位 2 行，DOM 仍无 .conv-subs）。源码契约锁
// 不住「变量是否响应式」——本测试真挂载组件，断言数据**延后就位**后 DOM 出现。
// 第二例锁角标口径：有运行中显活跃数（无 is-idle），全部收束显总数（is-idle）。
// 真 vue 渲染（项目惯例 createApp 直 mount——@vue/test-utils 不可用）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime/src/vue.ts';
import ConversationSubagentChip from '../client/ConversationSubagentChip.vue';
import type { SubBoardEntry, SubagentBoardService } from '../client/board.ts';

const entry = (subId: string, displayStatus: string): SubBoardEntry => ({
  subId, kind: 'task', task: '调研 X', displayStatus, runs: 1, createdAt: 1, updatedAt: 2, deleted: false,
});

/** board 桩：forConversation 返回**延迟填充**的 ref（模拟首拉 RPC 在途） */
function boardStub(): { board: SubagentBoardService; fill: (rows: SubBoardEntry[]) => void; released: string[] } {
  const scoped = new Map<string, ReturnType<typeof ref<SubBoardEntry[] | null>>>();
  const released: string[] = [];
  const board = {
    subs: ref([]),
    stopping: ref(new Set<string>()),
    ensureStarted: () => {},
    refresh: async () => {},
    stop: async () => {},
    forConversation: (id: string) => {
      let r = scoped.get(id);
      if (!r) { r = ref<SubBoardEntry[] | null>(null); scoped.set(id, r); }
      return r;
    },
    releaseConversation: (id: string) => { released.push(id); scoped.delete(id); },
  } as unknown as SubagentBoardService;
  return {
    board, released,
    fill: (rows) => { for (const r of scoped.values()) r.value = rows; },
  };
}

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); document.body.innerHTML = ''; });

function mountChip(board: SubagentBoardService, dataDelay = false): { setData: (d: { conversationId: string | null }) => void } {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const data = ref<{ conversationId: string | null }>({ conversationId: dataDelay ? null : 'conv-1' });
  const app = createApp({ render: () => h(ConversationSubagentChip, { data: data.value }) });
  app.use(createPinia());
  app.provide(CLIENT_CONTEXT_KEY, { rpc: { call: async () => ({}) }, subagentBoard: board } as never);
  app.mount(el);
  unmounts.push(() => { app.unmount(); el.remove(); });
  return { setData: (d: { conversationId: string | null }) => { data.value = d; } };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const badge = (): { text: string; idle: boolean } | null => {
  const b = document.querySelector('.conv-subs .cs-count');
  return b ? { text: b.textContent?.trim() ?? '', idle: b.classList.contains('is-idle') } : null;
};

describe('cr-1857 · 会话头子Agent chip 响应性 + 角标口径', () => {
  it('owner data 延后就位（slotRender 首帧 data 为空 → 下一帧才带 conversationId，真机时序）：键到达后建 ref 并回填，chip 必须出现', async () => {
    const { board, fill } = boardStub();
    const { setData } = mountChip(board, true);
    await settle();
    expect(document.querySelector('.conv-subs')).toBeNull(); // 无会话键：自隐
    setData({ conversationId: 'conv-1' });
    await nextTick();
    await settle();
    expect(document.querySelector('.conv-subs')).toBeNull(); // ref 已建但首拉在途（null）
    fill([entry('u1', 'done'), entry('u2', 'done')]); // 首拉回填
    await nextTick();
    await settle();
    expect(document.querySelector('.conv-subs')).not.toBeNull();
    expect(badge()).toEqual({ text: '2', idle: true });
  });

  it('会话域 ref 延后就位（首拉在途）→ 填充后 chip 必须出现（普通变量持 ref 时永不出现）', async () => {

    const { board, fill } = boardStub();
    mountChip(board);
    await settle();
    expect(document.querySelector('.conv-subs')).toBeNull(); // 在途：null → total 0 自隐
    fill([entry('u1', 'done'), entry('u2', 'done')]);
    await nextTick();
    await settle();
    expect(document.querySelector('.conv-subs')).not.toBeNull();
    expect(badge()).toEqual({ text: '2', idle: true }); // 无活跃 → 总数 + 中性档
  });

  it('角标活跃数优先：有运行中显活跃数（无 is-idle）；全部收束显总数（is-idle）', async () => {
    const { board, fill } = boardStub();
    mountChip(board);
    await settle();
    fill([entry('u1', 'running'), entry('u2', 'done'), entry('u3', 'done')]);
    await nextTick();
    await settle();
    expect(badge()).toEqual({ text: '1', idle: false }); // 1 在跑 → 显活跃数
    fill([entry('u1', 'done'), entry('u2', 'done'), entry('u3', 'done')]);
    await nextTick();
    await settle();
    expect(badge()).toEqual({ text: '3', idle: true }); // 无活跃 → 显总数
    // title 始终给完整拆分读数
    expect(document.querySelector('.conv-subs')?.getAttribute('title')).toBe('本会话子Agent 调用（运行中 0 · 终态 3）');
  });
});
