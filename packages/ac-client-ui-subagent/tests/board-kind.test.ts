// ============================================================
// board-kind.test.ts —— cr-1369 B5 清单同面两类映射
//
// 宿主 subagents/list 现在同时返回存量子 Agent（kind='child'）与任务会话
// （kind='task'，D1 target 形态开的 uuid session）——前端投影必须区分，
// 且老宿主（不带 kind）按存量子兼容。
// ============================================================
import { describe, it, expect } from 'vitest';
import { fetchSubagents } from '../client/board.ts';
import { subagentMeta } from 'ac-client-ui-jobs/client/index.ts';

const rpcOf = (subs: Array<Record<string, unknown>>) => ({
  call: async <T,>() => ({ subs }) as unknown as T,
});

describe('fetchSubagents kind 映射（cr-1369）', () => {
  it('kind=task → kind/sessionId 落位；child 与老宿主（无 kind）→ kind=child 且无 sessionId', async () => {
    const out = await fetchSubagents(rpcOf([
      { id: 'sub-abc', kind: 'child', name: '调研员', displayStatus: 'running' },
      { id: '0198b2c1-7a2e-7d1e-9f0a-c9e000000001', kind: 'task', name: '查证任务', displayStatus: 'idle' },
      { id: 'sub-legacy', name: '存量子', displayStatus: 'done' }, // 老宿主无 kind
    ]));
    expect(out).toHaveLength(3);
    expect(out![0]).toMatchObject({ subId: 'sub-abc', kind: 'child' });
    expect(out![0]!.sessionId).toBeUndefined();
    expect(out![1]).toMatchObject({ kind: 'task', sessionId: '0198b2c1-7a2e-7d1e-9f0a-c9e000000001' });
    expect(out![2]).toMatchObject({ subId: 'sub-legacy', kind: 'child' }); // 兼容：按存量子
  });
});

describe('subagentMeta kind/sessionId 同形透传（cr-1369）', () => {
  it('meta 带 kind/sessionId → 透传；缺席 → 零键（存量子）', () => {
    expect(subagentMeta({ meta: { kind: 'task', sessionId: 'u1', name: 'x' } } as never))
      .toEqual({ kind: 'task', sessionId: 'u1', name: 'x' });
    expect(subagentMeta({ meta: { name: 'y' } } as never)).toEqual({ name: 'y' });
    expect(subagentMeta({ meta: { kind: 'bogus' } } as never)).toEqual({});
  });
});
