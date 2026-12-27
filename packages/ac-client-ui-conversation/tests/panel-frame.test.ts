// ============================================================
// panel-frame.test.ts —— 工具结构化面板帧（cr-2118）
//
// · mergePanelFrame：snapshot 全量替换 / delta JSON Patch（add · replace · remove ·
//   /arr/- 追加）/ rev 门控（迟到旧帧原样返回）；
// · feed-core 'tool/panel' 帧：按 tool_call_id 定位工具行合并到 panel 字段；
//   行未建 / IM 档 / 缺 rev → 不落。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { RosterCore } from 'ac-client-ui-agents/client';
import { mergePanelFrame, applyJsonPatch } from '../client/panelFrame.ts';
import { buildTurns } from '../client/feed.ts';

let feedCore: typeof import('../client/feed-core.ts');
beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
});

function spyRpc() {
  return {
    call: async (method: string) => (method === 'session/history' ? { records: [] } : {}),
    onEvent: () => undefined,
    onOpen: undefined,
  };
}
function newFeed(rpc: unknown) {
  return feedCore.createFeedCore(rpc as never, () => new RosterCore());
}

const DIRECT = 'pair:alpha|user';
const CONV = 'alpha~user';

describe('mergePanelFrame', () => {
  it('snapshot 全量替换并盖 rev；delta 打补丁；同帧 snapshot 优先', () => {
    const a = mergePanelFrame(undefined, { rev: 1, snapshot: { phase: 'running', steps: [] as string[] } });
    expect(a).toEqual({ phase: 'running', steps: [], rev: 1 });
    const b = mergePanelFrame(a, { rev: 2, delta: [{ op: 'add', path: '/steps/-', value: '编译' }] });
    expect(b).toEqual({ phase: 'running', steps: ['编译'], rev: 2 });
    const c = mergePanelFrame(b, { rev: 3, snapshot: { phase: 'done' }, delta: [{ op: 'add', path: '/x', value: 1 }] });
    expect(c).toEqual({ phase: 'done', rev: 3 });
  });

  it('rev 门控：迟到旧帧 / 同 rev 重放原样返回 prev（rev 自 1 起——中央接线先加再 emit）', () => {
    const cur = { phase: 'running', rev: 5 };
    expect(mergePanelFrame(cur, { rev: 4, snapshot: { phase: 'done' } })).toBe(cur);
    expect(mergePanelFrame(cur, { rev: 5, snapshot: { phase: 'done' } })).toBe(cur);
    expect(mergePanelFrame(undefined, { rev: 0, snapshot: { a: 1 } })).toEqual({});
  });

  it('applyJsonPatch：replace / remove / 嵌套路径 / 根路径替换', () => {
    const base = { a: { b: 1, c: 2 }, list: [1, 2, 3] };
    const out = applyJsonPatch(base, [
      { op: 'replace', path: '/a/b', value: 9 },
      { op: 'remove', path: '/a/c' },
      { op: 'remove', path: '/list/0' },
    ]);
    expect(out).toEqual({ a: { b: 9 }, list: [2, 3] });
    expect(base).toEqual({ a: { b: 1, c: 2 }, list: [1, 2, 3] }); // 入参不动
    expect(applyJsonPatch({ x: 1 }, [{ op: 'replace', path: '', value: { y: 2 } }])).toEqual({ y: 2 });
  });
});

describe("feed-core 'tool/panel' 帧", () => {
  it('按 tool_call_id 合并到工具行 panel：snapshot → delta；迟到旧帧不动', () => {
    const feed = newFeed(spyRpc());
    feed.ensureById(DIRECT as never);
    feed.append(DIRECT as never, { id: 't1', role: 'tool', tool_call_id: 'tc1', content: '', timestamp: 100, agent_id: 'alpha' } as never);
    const call = { agentId: 'alpha', conversationId: CONV, toolCallId: 'tc1' };
    feed.ingestFrame('tool/panel', [call, { rev: 1, snapshot: { phase: 'running', steps: [] } }]);
    const panelOf = () => feed.getRaw(DIRECT as never).find((m) => m.id === 't1')!.panel;
    expect(panelOf()).toEqual({ phase: 'running', steps: [], rev: 1 });
    feed.ingestFrame('tool/panel', [call, { rev: 2, delta: [{ op: 'add', path: '/steps/-', value: '安装依赖' }] }]);
    expect(panelOf()).toEqual({ phase: 'running', steps: ['安装依赖'], rev: 2 });
    feed.ingestFrame('tool/panel', [call, { rev: 1, snapshot: { phase: 'done' } }]);
    expect(panelOf()).toEqual({ phase: 'running', steps: ['安装依赖'], rev: 2 });
  });

  it('派生链：工具行 / toolCalls 条目的 panel 透传到 step.tools[]（ToolMessage 读 message.panel）', () => {
    const panel = { phase: 'running', startedAt: 1, outputBytes: 0, rev: 1 };
    const turns = buildTurns([
      { id: 'a1', role: 'agent', content: '', isStreaming: true, timestamp: 1, agent_id: 'alpha', toolCalls: [{ id: 'tc1', name: 'pwsh', arguments: { command: 'x' }, result: '', subcall: true, running: true, panel }] } as never,
      { id: 'tool-tc1', role: 'tool', content: '', name: 'pwsh', tool_call_id: 'tc1', subcall: true, isStreaming: true, panel, timestamp: 2 } as never,
    ], true);
    const tool = turns[0]!.steps[0]!.tools[0]!;
    expect(tool.subcall).toBe(true);
    expect(tool.isStreaming).toBe(true);
    expect(tool.panel).toEqual(panel);
  });

  it('工具行未建（帧早于占位）/ 缺 rev → 不落、不建行', () => {
    const feed = newFeed(spyRpc());
    feed.ensureById(DIRECT as never);
    feed.ingestFrame('tool/panel', [{ agentId: 'alpha', conversationId: CONV, toolCallId: 'tc-x' }, { rev: 1, snapshot: { phase: 'running' } }]);
    feed.ingestFrame('tool/panel', [{ agentId: 'alpha', conversationId: CONV, toolCallId: 'tc-y' }, { snapshot: { phase: 'running' } } as never]);
    expect(feed.getRaw(DIRECT as never)).toHaveLength(0);
  });
});
