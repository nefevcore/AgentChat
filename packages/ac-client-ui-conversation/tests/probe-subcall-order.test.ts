// 探针（cr-1530）：直播期 run_code 子调用卡的渲染序——宿主 tool 行后紧跟其
// 子调用行（与历史账本落序同形，TurnDisplayItem 按 step.tools 顺序平铺），
// 流式轮不分段（shownSteps 取全量）。经 buildTurns + chainSteps 断言。
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';

let feedCore: typeof import('../client/feed-core.ts');
let offlineRpc: typeof import('../client/feedStore.ts').offlineRpc;
let feed: typeof import('../client/feed.ts');
beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  offlineRpc = (await import('../client/feedStore.ts')).offlineRpc;
  feed = await import('../client/feed.ts');
});

const CONV = 'alpha~user';
const DIALOG = 'pair:alpha|user';
const meta = { agent: 'alpha', conversationId: CONV, sender: 'user', source: 'user' };

describe('直播期子调用卡序（cr-1530）', () => {
  it('宿主 → 子调用 1（running）→ 子调用 2（终值）按序紧跟宿主；流式轮 chainSteps 全量', () => {
    const f = feedCore.createFeedCore(offlineRpc as never, () => new RosterCore());
    f.init();
    f.append(DIALOG as never, { id: 'u1', role: 'agent', content: '跑程序', timestamp: Date.now(), agent_id: 'user' });
    f.ensureById(DIALOG as never).streaming = true;
    f.ingestFrame('loop/run-started', [meta]);
    f.ingestFrame('llm/delta', [{ model: 'm', meta: { ...meta, runId: 'r1', stepId: 'r1:0' } }, { toolCalls: [{ id: 'host', name: 'run_code', arguments: '{"code":"…"}' }] }]);
    f.ingestFrame('step/journaled', [{ agent: 'alpha', conversationId: CONV, run: 'r1', step: 0, stepId: 'r1:0', seq: 100, rows: [
      { type: 'step/tool-call', toolCallId: 'host', name: 'run_code', arguments: '{"code":"…"}' },
    ] }]);
    // 子调用 1 开始（running 占位）
    f.ingestFrame('tool/started', [{ agentId: 'alpha', conversationId: CONV, toolCallId: 'host#1', name: 'read', runCodeSubcall: true, runId: 'r1', args: { file_path: 'a.ts' } }]);
    // 子调用 2 开始 + 终值
    f.ingestFrame('tool/started', [{ agentId: 'alpha', conversationId: CONV, toolCallId: 'host#2', name: 'grep', runCodeSubcall: true, runId: 'r1', args: { pattern: 'x' } }]);
    f.ingestFrame('tool/result', [{ agent: 'alpha', conversationId: CONV, run: 'r1', toolCallId: 'host#2', result: { ok: true, output: { total: 3 } }, subcall: true, name: 'grep', arguments: '{"pattern":"x"}' }]);

    const raw = f.getRaw(DIALOG as never);
    const toolRows = raw.filter((m: any) => m.role === 'tool');
    expect(toolRows.map((m: any) => m.tool_call_id)).toEqual(['host', 'host#1', 'host#2']); // 文件序 = 宿主 → 子调用
    const rowOf = (id: string) => toolRows.find((m: any) => m.tool_call_id === id)!;
    expect(rowOf('host#1').isStreaming).toBe(true); // 未返回 = running 占位
    expect(rowOf('host#2').isStreaming).toBe(false);

    // 渲染管线（TurnDisplayItem 消费面）：步内 tools 顺序 + 全量（流式）
    const turns = feed.buildTurns(raw, true);
    const agentTurn = turns.find((t: any) => t.agent_id === 'alpha')!;
    expect(agentTurn).toBeDefined();
    const steps = feed.chainSteps(agentTurn.steps);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.tools.map((t: any) => t.tool_call_id)).toEqual(['host', 'host#1', 'host#2']);
    expect(steps[0]!.tools.map((t: any) => t.subcall === true)).toEqual([false, true, true]);
    // 宿主 toolCalls 亦含子调用（fileEdits 追踪层扫此处）；running 态由 tool 行承载
    const hostTcs = steps[0]!.assistant.toolCalls ?? [];
    expect(hostTcs.map((t: any) => t.id)).toEqual(['host', 'host#1', 'host#2']);
    const stepToolOf = (id: string) => steps[0]!.tools.find((t: any) => t.tool_call_id === id)!;
    expect(stepToolOf('host#1').isStreaming).toBe(true);
    expect(stepToolOf('host#2').isStreaming).toBe(false);
  });
});
