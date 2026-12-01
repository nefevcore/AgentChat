// ============================================================
// steps-lazy.test.ts —— cr-1511：步懒加载换身（session/steps → 摘要行换全量）
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
beforeAll(async () => { feedCore = await import('../client/feed-core.ts'); });

const DIALOG = 'pair:alpha|user';

describe('cr-1511 loadRunSteps：摘要行按 run 拉全量换身', () => {
  it('assistant 行换 content/thinking/arguments，tool 行换 content；清 stepsLazy；无摘要行时零请求', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const rpc = {
      call(method: string, params: Record<string, unknown>) {
        calls.push({ method, params });
        if (method === 'session/steps') {
          return Promise.resolve({ run: 'run-1', steps: [{
            stepId: 'run-1:0', content: '全文正文', reasoning: '全文思考'.repeat(50),
            toolCalls: [{ id: 'tc-1', name: 'read', arguments: '{"path":"src/main.ts"}', result: { ok: true, output: { text: 'x'.repeat(5000) } } }],
          }] });
        }
        return Promise.resolve({});
      },
      onEvent() { return () => undefined; },
    };
    const feed = feedCore.createFeedCore(rpc as never, () => new RosterCore());
    feed.init();
    // 摘要形历史行（toHistoryMessages 对 stepsSummary 行的展开产物）
    feed.append(DIALOG as never, { id: 'u1', role: 'agent', content: '问', timestamp: 1, agent_id: 'user' });
    feed.append(DIALOG as never, {
      id: 'a-s0', role: 'agent', content: '全文正…', thinking: '全文思考…', reasoning_content: '全文思考…',
      stepId: 'run-1:0', runId: 'run-1', stepsLazy: true, timestamp: 2, agent_id: 'alpha',
      toolCalls: [{ id: 'tc-1', type: 'function', function: { name: 'read', arguments: '{"path":"src/ma' } }],
    });
    feed.append(DIALOG as never, {
      id: 't-tc-1', role: 'tool', content: '{"ok":true,"output":{"truncated":true,"bytes":9000}}', tool_call_id: 'tc-1',
      arguments: { path: 'src/ma' }, stepsLazy: true, runId: 'run-1', timestamp: 2, agent_id: 'alpha', name: 'read',
    });
    await feed.loadRunSteps('run-1');
    // 请求参数：对桶键 + run
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('session/steps');
    expect(calls[0]!.params).toEqual({ conversationId: 'alpha~user', run: 'run-1' });
    const raw = feed.getRaw(DIALOG as never);
    const a = raw.find((m) => m.id === 'a-s0')!;
    const t = raw.find((m) => m.id === 't-tc-1')!;
    expect(a.stepsLazy).toBeUndefined();
    expect(a.content).toBe('全文正文');
    expect(a.thinking).toBe('全文思考'.repeat(50));
    expect((a.toolCalls![0] as any).function.arguments).toBe('{"path":"src/main.ts"}');
    expect(t.stepsLazy).toBeUndefined();
    expect(t.content).toContain('xxxx'); // 全量 result JSON 化
    expect(t.arguments).toEqual({ path: 'src/main.ts' });
    // 同 run 再次展开：无摘要行 → 零请求
    await feed.loadRunSteps('run-1');
    expect(calls).toHaveLength(1);
    // 未知 run：零请求
    await feed.loadRunSteps('run-nope');
    expect(calls).toHaveLength(1);
  });
});