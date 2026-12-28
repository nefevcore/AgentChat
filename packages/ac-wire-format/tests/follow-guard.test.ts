// ============================================================
// ac-wire-format/tests/follow-guard.test.ts —— follow/resync 不变量（cr-2151）
//   generation 世代 / 首帧 snapshot / seq 严格连续 / revision 连续性 /
//   历史分页补齐 / 连续 resync 上限 / 结构化信号解析。
// ============================================================
import { describe, it, expect } from 'vitest';
import { FollowGuard, MAX_CONSECUTIVE_RESYNCS, parseResyncSignal } from '../src/follow-guard.ts';

describe('parseResyncSignal', () => {
  it('空载荷 / 非对象 → legacy 兼容', () => {
    expect(parseResyncSignal(undefined)).toEqual({ legacy: true, generation: 0, issuedAt: 0 });
    expect(parseResyncSignal(null)).toMatchObject({ legacy: true });
    expect(parseResyncSignal({})).toMatchObject({ legacy: true });
  });

  it('结构化载荷解析 generation/issuedAt/snapshot/reason', () => {
    const s = parseResyncSignal({
      generation: 3,
      issuedAt: 123,
      reason: 'rehandshake',
      snapshot: { cursor: 10, latestSeq: 12, pending: ['i1', 2, 'i2'] },
    });
    expect(s).toEqual({
      legacy: false,
      generation: 3,
      issuedAt: 123,
      reason: 'rehandshake',
      snapshot: { cursor: 10, latestSeq: 12, pending: ['i1', 'i2'] },
    });
  });
});

describe('FollowGuard：generation + snapshot', () => {
  it('新世代首帧 snapshot 落定游标；旧世代事件丢弃；缺 snapshot 报 needs-snapshot', () => {
    const g = new FollowGuard();
    expect(g.beginGeneration(1)).toBe('needs-snapshot');
    expect(g.beginGeneration(1, { latestSeq: 5, cursor: 5 })).toBe('apply');
    expect(g.state().lastSeq).toBe(5);
    // 旧世代事件丢弃
    expect(g.acceptEvent({ generation: 0, seq: 6 })).toBe('stale-generation');
    // 未来世代必须先换世代（不得跳过 snapshot）
    expect(g.acceptEvent({ generation: 2, seq: 6 })).toBe('needs-snapshot');
    // 换新世代（无 snapshot）要求快照；带 snapshot 重置基线
    expect(g.beginGeneration(2, { cursor: 20, latestSeq: 20 })).toBe('apply');
    expect(g.state()).toMatchObject({ generation: 2, lastSeq: 20, cursor: 20 });
    // 同世代重复 begin 无 snapshot = duplicate；旧世代 begin = stale
    expect(g.beginGeneration(2)).toBe('duplicate');
    expect(g.beginGeneration(1, { latestSeq: 99 })).toBe('stale-generation');
  });
});

describe('FollowGuard：seq 严格连续', () => {
  it('seq == last+1 应用；<= last 丢弃；> last+1 报 needs-history 且不推进', () => {
    const g = new FollowGuard();
    g.beginGeneration(1, { latestSeq: 10 });
    expect(g.acceptEvent({ generation: 1, seq: 11 })).toBe('apply');
    expect(g.state().lastSeq).toBe(11);
    expect(g.acceptEvent({ generation: 1, seq: 11 })).toBe('duplicate');
    expect(g.acceptEvent({ generation: 1, seq: 9 })).toBe('duplicate');
    // 缺口 13：拒绝推进，等历史补齐
    expect(g.acceptEvent({ generation: 1, seq: 13 })).toBe('needs-history');
    expect(g.state().lastSeq).toBe(11);
    // 历史页补齐 12 → 应用；13 仍缺需再补；乱序/重复过滤
    const applied = g.acceptHistoryPage([
      { seq: 13 }, { seq: 12 }, { seq: 12 }, { seq: 9 }, { seq: 15 },
    ]);
    expect(applied.map((e) => e.seq)).toEqual([12, 13]);
    expect(g.state().lastSeq).toBe(13);
    expect(g.acceptEvent({ generation: 1, seq: 14 })).toBe('apply');
  });

  it('无基线时首事件建立基线', () => {
    const g = new FollowGuard();
    expect(g.acceptEvent({ seq: 42 })).toBe('apply');
    expect(g.state().lastSeq).toBe(42);
  });
});

describe('FollowGuard：assistant revision 连续性', () => {
  it('连续 +1 应用；跳号 needs-resync；旧 revision duplicate', () => {
    const g = new FollowGuard();
    g.beginGeneration(1, { latestSeq: 0 });
    expect(g.acceptAssistantRevision(1, 1)).toBe('apply');
    expect(g.acceptAssistantRevision(2, 1)).toBe('apply');
    expect(g.acceptAssistantRevision(2, 1)).toBe('duplicate');
    expect(g.acceptAssistantRevision(4, 1)).toBe('needs-resync');
    expect(g.acceptAssistantRevision(3, 1)).toBe('apply');
    expect(g.acceptAssistantRevision(5, 0)).toBe('stale-generation');
  });
});

describe('FollowGuard：连续 resync 上限', () => {
  it('超过上限返回 resync-limit；resetResyncBudget 复位；旧世代信令丢弃', () => {
    const g = new FollowGuard(2);
    expect(MAX_CONSECUTIVE_RESYNCS).toBe(6);
    expect(g.onResync(parseResyncSignal({ generation: 2, issuedAt: 1 })).decision).toBe('apply');
    expect(g.onResync(parseResyncSignal({ generation: 1, issuedAt: 2 })).decision).toBe('stale-generation');
    expect(g.onResync(parseResyncSignal({ generation: 3, issuedAt: 3 })).decision).toBe('apply');
    expect(g.onResync(parseResyncSignal({ generation: 4, issuedAt: 4 })).decision).toBe('resync-limit');
    g.resetResyncBudget();
    expect(g.onResync(parseResyncSignal({ generation: 4, issuedAt: 5 })).decision).toBe('apply');
  });

  it('legacy 空载荷永不过期判定', () => {
    const g = new FollowGuard();
    g.beginGeneration(1, { latestSeq: 0 });
    expect(g.onResync(parseResyncSignal({})).decision).toBe('apply');
  });
});
