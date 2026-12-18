// ============================================================
// cr1838-gauge-live.test.ts —— TokenGauge run 中在途估算与分区键（cr-1838）
//
// 实时占用 = 末步真实 prompt（usage-step 帧）+ 其后在途行的本地估算——
// P+delta（cr-1194）的前端同构。本测锁定估算口径：只计采样点之后的行、
// 工具调用计名 + 参数、工具结果行只计 content（工具行 arguments 是同一调用
// 的渲染副本，不计防双计）、注入体计 contextContent；以及分区键三形态。
// ============================================================
import { describe, it, expect } from 'vitest';
import { estimateTokens, gaugeDialogIdOf, inflightTokensSince } from '../client/tokens.ts';
import { directDialog } from '../client/feed.ts';
import type { ChatMessage } from '../client/types.ts';

const row = (p: Partial<ChatMessage>): ChatMessage => ({ id: 'x', role: 'agent', content: '', timestamp: 0, ...p });

describe('inflightTokensSince（cr-1838 run 中在途行估算）', () => {
  it('只计 from 之后的行：正文 + 思考 + 工具调用（名 + 参数）+ 工具结果 content + 注入体；工具行 arguments 不双计', () => {
    const rows = [
      row({ id: '1', content: '旧' }),
      row({ id: '2', content: '新正文', thinking: '思考' }),
      row({ id: '3', content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"file_path":"a.ts"}' } }] }),
      row({ id: '4', role: 'tool', content: '结果', tool_call_id: 'c1', arguments: '{"file_path":"a.ts"}' }),
      row({ id: '5', role: 'event', content: 'label', contextContent: '<system-reminder>x</system-reminder>' }),
    ];
    const want = estimateTokens('新正文') + estimateTokens('思考')
      + estimateTokens('read') + estimateTokens('{"file_path":"a.ts"}')
      + estimateTokens('结果')
      + estimateTokens('label') + estimateTokens('<system-reminder>x</system-reminder>');
    expect(inflightTokensSince(rows, 1)).toBe(want);
    expect(inflightTokensSince(rows, 0)).toBe(want + estimateTokens('旧'));
  });

  it('cr-1856：直播行平铺 toolCall（{id,name,arguments}）与历史 OpenAI 形态同计；坏条目 / 坏行不炸（席位退位根因锁）', () => {
    const live = row({ id: 'L', content: '', toolCalls: [
      { id: 'p1', name: 'read', arguments: {}, result: '', preparing: true, running: true } as never,
      { id: 'c2', type: 'function', function: { name: 'grep', arguments: '{"pattern":"x"}' } },
    ] });
    const hist = row({ id: 'H', content: '', toolCalls: [{ id: 'c3', type: 'function', function: { name: 'ls', arguments: '{}' } }] });
    const want = estimateTokens('read') + estimateTokens('{}') + estimateTokens('grep') + estimateTokens('{"pattern":"x"}')
      + estimateTokens('ls') + estimateTokens('{}');
    expect(inflightTokensSince([live, hist], 0)).toBe(want);
    // 坏条目：null / 非对象 / 两者皆缺 / 不可序列化 arguments —— 按 0 计不抛
    const bad = row({ id: 'B', content: '', toolCalls: [null, 42, {}, { name: 'ok', arguments: { a: 1 } }] as never });
    expect(inflightTokensSince([bad], 0)).toBe(estimateTokens('ok') + estimateTokens('{"a":1}'));
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(() => inflightTokensSince([row({ id: 'C', content: '', toolCalls: [{ name: 'x', arguments: cyclic }] as never })], 0)).not.toThrow();
    // 坏行：null / 非对象条目跳过
    expect(inflightTokensSince([null as never, row({ id: 'D', content: '正文' })], 0)).toBe(estimateTokens('正文'));
  });

  it('from 越界 / 行集缺席 → 0（行数回缩不外推）', () => {
    expect(inflightTokensSince(undefined, 0)).toBe(0);
    expect(inflightTokensSince([row({ content: 'a' })], 1)).toBe(0);
    expect(inflightTokensSince([], 0)).toBe(0);
  });
});

describe('gaugeDialogIdOf（cr-1838 仪表分区键）', () => {
  it('single → single:<sid>；direct → viewer 对桶 pair 分区；群 / 无 Agent → null', () => {
    expect(gaugeDialogIdOf({ form: 'single', single: { id: 'sid-1' }, agentId: 'a1' })).toBe('single:sid-1');
    expect(gaugeDialogIdOf({ form: 'direct', agentId: 'a1' })).toBe(directDialog('a1'));
    expect(gaugeDialogIdOf({ form: 'group', conversationId: 'g1', agentId: 'a1' })).toBeNull();
    expect(gaugeDialogIdOf({ form: 'direct', agentId: null })).toBeNull();
  });
});
