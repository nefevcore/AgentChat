// ============================================================
// progress.test.ts —— subagent 进度四数（cr-1489）+ runEnded（cr-2027：账本最新 run 已收束——看门狗不拿旧 run 尾巴判停滞）
//
// 三条硬约束：
//   ① 四数同源（步投影）——步计量挂在末相位行 = tool-call 时也不丢；
//   ② tokens 是**末步口径**（= run-end.usage.total），不跨步求和
//      （步 usage.prompt 是上下文长度，每步递增；求和会得 838 万里级的假数）；
//   ③ 0 与「读不到」分离：无计量 → null + reason，永不写 0。
// ============================================================
import { describe, it, expect } from 'vitest';
import { domainFactsOf, type LedgerRow } from 'ac-ledger';
import { deriveProgress } from '../src/progress.ts';

const factsOf = (rows: Array<Record<string, unknown>>) => domainFactsOf('a', 2, rows as unknown as LedgerRow[], [], []);

describe('deriveProgress（cr-1489）', () => {
  it('步计量挂 tool-call 行也计入：三数自洽、tokens 取末步而非 Σ', () => {
    const facts = factsOf([
      { type: 'step/tool-call', run: 'r1', step: 0, toolCallId: 't1', name: 'x', arguments: '{}', timestamp: 1000, seq: 1, usage: { prompt: 3, completion: 5, total: 8 }, elapsedMs: 120 },
      { type: 'step/content', run: 'r1', step: 1, text: '答', timestamp: 1100, seq: 2, usage: { prompt: 10, completion: 2, total: 12 } },
      { type: 'run-end', run: 'r1', finish: 'completed', usage: { prompt: 10, completion: 7, total: 12, steps: 2 }, timestamp: 1200, seq: 3 },
    ]);
    const d = deriveProgress(facts, 2000);
    expect(d.available).toBe(true);
    if (!d.available) return;
    expect(d.value.steps).toBe(2); // 旧实现 meters 只收 content → 1
    expect(d.value.total_steps).toBe(2);
    expect(d.value.tool_calls).toBe(1);
    expect(d.value.tokens).toBe(12); // Σ 会得 20——末步口径才是 run-end 同口径
    expect(d.value.tokens).toBe(facts.runs.get('r1')!.end!.usage!.total); // 自洽断言
    expect(d.value.total_tokens).toBe(12);
    expect(d.value.last_step_at).toBe(1100); // 末条相位行 ts（run-end 不是步）
    expect(d.value.since_last_step_ms).toBe(900);
    expect(d.runEnded).toBe(true); // run-end 在场
  });

  it('无计量 → tokens:null + 原因（不是 0）', () => {
    const facts = factsOf([
      { type: 'step/tool-call', run: 'r1', step: 0, toolCallId: 't1', name: 'x', arguments: '{}', timestamp: 1000, seq: 1 },
    ]);
    const d = deriveProgress(facts);
    expect(d.available).toBe(true);
    if (!d.available) return;
    expect(d.value.steps).toBe(1);
    expect(d.value.tokens).toBeNull();
    expect(d.value.total_tokens).toBeNull();
    expect(d.value.tokens_unavailable_reason).toContain('未知');
  });

  it('末步无计量但 run 已收束 → 回落 run 级聚合（择一，不双计）', () => {
    const facts = factsOf([
      { type: 'step/tool-call', run: 'r1', step: 0, toolCallId: 't1', name: 'x', arguments: '{}', timestamp: 1000, seq: 1 },
      { type: 'run-end', run: 'r1', finish: 'completed', usage: { prompt: 100, completion: 20, total: 100, steps: 1 }, timestamp: 2000, seq: 2 },
    ]);
    const d = deriveProgress(facts);
    if (!d.available) throw new Error('unexpected');
    expect(d.value.tokens).toBe(100);
    expect(d.value.total_tokens).toBe(100);
  });

  it('无 run 事实 → 整体不可得（读不到 ≠ 0）', () => {
    const d = deriveProgress(factsOf([]));
    expect(d.available).toBe(false);
    if (d.available) return;
    expect(d.reason).toContain('未知');
  });

  it('多 run：累计 Σ 各 run 末步口径，当前 run = 文件序末位', () => {
    const facts = factsOf([
      { type: 'step/content', run: 'r1', step: 0, text: 'a', timestamp: 1000, seq: 1, usage: { prompt: 5, completion: 5, total: 10 } },
      { type: 'run-end', run: 'r1', finish: 'completed', usage: { prompt: 5, completion: 5, total: 10, steps: 1 }, timestamp: 1100, seq: 2 },
      { type: 'step/content', run: 'r2', step: 0, text: 'b', timestamp: 2000, seq: 3, usage: { prompt: 30, completion: 4, total: 34 } },
    ]);
    const d = deriveProgress(facts, 2500);
    if (!d.available) throw new Error('unexpected');
    expect(d.value.steps).toBe(1); // 当前 run（r2）
    expect(d.value.tokens).toBe(34);
    expect(d.value.total_steps).toBe(2);
    expect(d.value.total_tokens).toBe(44); // 10 + 34
    expect(d.runEnded).toBe(false); // 当前 run（r2）未收束
  });
});
