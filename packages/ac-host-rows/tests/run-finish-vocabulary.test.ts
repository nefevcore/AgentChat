// ============================================================
// run-finish-vocabulary.test.ts —— run 收束词表对拍（cr-1616）：
// 循环结果（ac-agent-loop）/ 账本 run-end 行（ac-ledger-core）/ 收束帧投影
//（ac-wire-format）三处字面量受依赖方向限制并存，本用例锁三者同集——
// 任一处增删词而另一处没跟上即红。契约：docs/design/session/run-finish-vocabulary.md
// ============================================================
import { describe, it, expect } from 'vitest';
import type { LoopFinish } from 'ac-agent-loop';
import { RUN_FINISH_WORDS as LEDGER, type RunFinish } from 'ac-ledger-core';
import { RUN_FINISH_WORDS as WIRE } from 'ac-wire-format';

describe('run 收束词表（cr-1616 全链同拼写）', () => {
  it('账本 run-end 行 ≡ 收束帧投影（运行时词集），且恰为契约五词', () => {
    expect([...WIRE].sort()).toEqual([...LEDGER].sort());
    expect([...LEDGER].sort()).toEqual(['completed', 'error', 'interrupted', 'max-steps', 'veto']);
  });

  it('账本 ≡ 循环结果（类型集——编译期互可赋值，词集不等即类型错误）', () => {
    type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
    const same: Mutual<LoopFinish, RunFinish> = true;
    expect(same).toBe(true);
  });
});
