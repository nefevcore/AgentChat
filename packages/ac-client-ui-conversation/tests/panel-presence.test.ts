// ============================================================
// ac-client-ui-conversation/tests/panel-presence.test.ts —— 面板在场回报
//（panel/presence 单向帧，cr-2120 P3）
//
// · presenceKeyOfDialog：活跃分区 → 会话键（single = sid / 直答 = 对桶键；
//   群 / 只读 pair / 无活跃 = null，不报在场）；
// · 激活即报 { key, types } 并按周期重报；切走 → 旧键空 types 撤场 + 新键在场
//   （同帧两条）；账本清空 → 当前键空 types 一次并停表；账本回来 → 重报；
//   重连（onOpen）即重报；stop 停表；rpc 无 notify 面 → 静默。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { nextTick, ref } from 'vue';
import { VIEWER_ID } from '../client/viewer.ts';
import { bucketKey } from '../client/feed.ts';
import { createPanelPresence, presenceKeyOfDialog, PANEL_PRESENCE_FRAME } from '../client/panelPresence.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('面板在场回报（panel/presence）', () => {
  it('presenceKeyOfDialog：single = sid；直答 pair = 对桶键；群 / 只读 pair / 无活跃 = null', () => {
    expect(presenceKeyOfDialog('single:sid-1')).toBe('sid-1');
    const direct = `pair:${[VIEWER_ID.value, 'alpha'].sort().join('|')}`;
    expect(presenceKeyOfDialog(direct as never)).toBe(bucketKey(VIEWER_ID.value, 'alpha'));
    expect(presenceKeyOfDialog('group:g1' as never)).toBeNull();
    expect(presenceKeyOfDialog('pair:a|b' as never)).toBeNull();
    expect(presenceKeyOfDialog(null)).toBeNull();
  });

  it('激活即报并周期重报；切走撤旧键 + 报新键；账本清空撤场一次并停表；账本回来 / 重连即重报；stop 停表', async () => {
    vi.useFakeTimers();
    const key = ref<string | null>('user~alpha');
    const types = ref<Array<{ type: string; uses?: string[] }>>([{ type: 'checklist', uses: [] }]);
    const sent: Array<[string, unknown[]]> = [];
    const openHandlers: Array<() => void> = [];
    const stop = createPanelPresence({
      rpc: {
        notify: (t, a) => { sent.push([t, a]); },
        onOpen: (h) => { openHandlers.push(h); return () => undefined; },
      },
      keyOf: () => key.value,
      typesOf: () => types.value,
      intervalMs: 30_000,
    });
    const CHECK = [{ type: 'checklist', uses: [] }];
    expect(sent).toEqual([[PANEL_PRESENCE_FRAME, [{ key: 'user~alpha', types: CHECK }]]]);
    vi.advanceTimersByTime(29_999);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(2);
    // 切走：同帧先替旧键撤场、再报新键
    key.value = 'sid-9';
    await nextTick();
    expect(sent[2]).toEqual([PANEL_PRESENCE_FRAME, [{ key: 'user~alpha', types: [] }, { key: 'sid-9', types: CHECK }]]);
    // 账本清空（面板行卸载）：当前键空 types 一次并停表
    types.value = [];
    await nextTick();
    expect(sent[3]).toEqual([PANEL_PRESENCE_FRAME, [{ key: 'sid-9', types: [] }]]);
    vi.advanceTimersByTime(120_000);
    expect(sent).toHaveLength(4);
    // 账本回来 → 重报 + 重启周期
    types.value = [{ type: 'job', uses: ['job_list'] }];
    await nextTick();
    expect(sent[4]).toEqual([PANEL_PRESENCE_FRAME, [{ key: 'sid-9', types: [{ type: 'job', uses: ['job_list'] }] }]]);
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(6);
    // 重连 → 立即重报（不等周期）
    openHandlers[0]();
    expect(sent).toHaveLength(7);
    // 停表：之后周期与重连都不再发
    stop();
    vi.advanceTimersByTime(120_000);
    openHandlers[0]();
    key.value = null;
    await nextTick();
    expect(sent).toHaveLength(7);
  });

  it('从未在场（无类型 / 无活跃会话）不发言；rpc 无 notify 面 → 静默不抛', async () => {
    const key = ref<string | null>(null);
    const types = ref<Array<{ type: string }>>([]);
    let notified = 0;
    const stop = createPanelPresence({
      rpc: { notify: () => { notified++; } },
      keyOf: () => key.value,
      typesOf: () => types.value,
    });
    key.value = 'user~alpha';
    await nextTick();
    expect(notified).toBe(0);
    stop();
    // 无 notify 的桩（旧宿主 / 测试 rpcStub）
    const stop2 = createPanelPresence({ rpc: {}, keyOf: () => 'user~alpha', typesOf: () => [{ type: 'x' }] });
    expect(() => stop2()).not.toThrow();
  });
});
