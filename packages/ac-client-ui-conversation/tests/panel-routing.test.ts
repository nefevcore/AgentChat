// ============================================================
// ac-client-ui-conversation/tests/panel-routing.test.ts —— 自定义面板
//（durable kind panel:<type>，cr-2120 P3）的 chat-core 路由与窄化桥
//
// · opened 帧 kind=panel:checklist（payload { title, props, actions }）→ panels[0]
//   即当前会话首张卡；kind 归一 'panel' + panelType；payload.type 缺席用 kind 切片；
// · 同会话双面板先发起先答；panelOf(type) 按 type 取卡；ask / form 视图不受牵连；
// · panelApi(state).reply → interaction/reply 绑卡 id；replied 帧出列；
// · panelApi.act → interaction/act { id, action, actionId@rev, expectedRev }；
//   callTool → panel/tool-call { interactionId, panelType, name, args }；
//   followUp → conversation/deliver（sendMessage 同路径，以用户身份）；
// · updated / acted 帧同 id 原位换身（rev / props 刷新，不点亮忙态）；
// · 刷新恢复：interaction/list 的 panel 记录同形入列（pickPending 白名单）。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';
import { VIEWER_ID } from '../client/viewer.ts';
import { bucketKey } from '../client/feed.ts';
import { pickPanel, pickPending } from '../client/chatOps.ts';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
});

const convKey = () => bucketKey(VIEWER_ID.value, 'alpha');
const PROPS = { items: [{ text: '跑测试' }, { text: '写日志', done: true }] };
const ACTIONS = [{ key: 'pause', label: '暂停' }];

interface RecordedCall { method: string; params?: Record<string, unknown> }

function recordingRpc(listPayload: unknown[] = []) {
  const calls: RecordedCall[] = [];
  const eventHandlers: Array<(type: string, args: unknown[]) => void> = [];
  return {
    calls,
    eventHandlers,
    call(method: string, params?: Record<string, unknown>) {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      if (method === 'agents/list') return Promise.resolve({ agents: [{ id: 'alpha' }] });
      if (method === 'conversation/stats') return Promise.resolve({ running: [] });
      if (method === 'interaction/list') return Promise.resolve({ interactions: listPayload });
      if (method === 'panel/tool-call') return Promise.resolve({ ok: true, output: { jobs: [] } });
      return Promise.resolve({});
    },
    onEvent(handler: (type: string, args: unknown[]) => void) {
      eventHandlers.push(handler);
      return () => undefined;
    },
    onOpen() { return () => undefined; },
    onAck() { return () => undefined; },
  };
}

/** panel 记录（live opened 帧 = 原 record；恢复记录同形——props 在 payload 根） */
function panelRecord(id: string, createdAt: number, extra: Record<string, unknown> = {}) {
  return {
    id, kind: 'panel:checklist', key: convKey(), owner: 'alpha', createdAt,
    payload: { type: 'checklist', title: '发布清单', props: PROPS, actions: ACTIONS },
    writes: ['update', 'act'],
    ...extra,
  };
}

async function setup(listPayload: unknown[] = []) {
  const rpc = recordingRpc(listPayload);
  const roster = new RosterCore();
  roster.bindRpc(rpc as never);
  const feed = feedCore.createFeedCore(rpc as never, () => roster);
  const core = chatCore.createChatCore(reactive(feed) as never, rpc as never, () => roster);
  core.init();
  roster.selectAgent('alpha');
  await new Promise((r) => setTimeout(r, 30));
  return { rpc, core };
}

async function fire(rpc: ReturnType<typeof recordingRpc>, type: string, record: unknown) {
  for (const h of rpc.eventHandlers) h(type, [record]);
  await new Promise((r) => setTimeout(r, 10));
}

describe('自定义面板路由（chat-core panels 消费面）', () => {
  it('opened 帧 kind=panel:checklist → panels[0] 即当前卡（kind 归一 panel + panelType）；ask / form 视图不受牵连', async () => {
    const { rpc, core } = await setup();
    await fire(rpc, 'durable-interaction/opened', panelRecord('p-1', 1000));
    expect(core.panels.value).toHaveLength(1);
    expect(core.panels.value[0]).toMatchObject({
      kind: 'panel', panelType: 'checklist', interaction_id: 'p-1', agent_id: 'alpha', key: convKey(),
      title: '发布清单', props: PROPS, actions: ACTIONS, writes: ['update', 'act'], timeout_ms: 0,
    });
    expect(core.pendingOf('panel')).toHaveLength(1);
    expect(core.panelOf('checklist')?.interaction_id).toBe('p-1');
    expect(core.panelOf('job')).toBeNull();
    expect(core.form.value).toBeNull();
    expect(core.interaction.value).toBeNull();
    expect(core.approval.value).toBeNull();
    expect(core.pendingInteractions.value).toHaveLength(0);
  });

  it('pickPending 归一：payload.type 缺席用 kind 切片；title 缺省 = 类型；非 panel kind / 空切片 → null', () => {
    const r = pickPanel({ id: 'p-j', kind: 'panel:job', owner: 'a', createdAt: 1, payload: { props: { x: 1 } }, rev: 3 });
    expect(r).toMatchObject({ kind: 'panel', panelType: 'job', title: 'job', props: { x: 1 }, rev: 3, actions: [] });
    expect(pickPanel({ id: 'p-x', kind: 'panel:', payload: {} })).toBeNull();
    expect(pickPanel({ id: 'p-y', kind: 'form', payload: {} })).toBeNull();
    // 动作钮归一：无 key 项丢弃、label 缺省 = key
    expect(pickPanel({ id: 'p-a', kind: 'panel:t', payload: { actions: [{ key: 'go' }, { label: 'nokey' }, 'junk'] } })?.actions).toEqual([{ key: 'go', label: 'go' }]);
  });

  it('同会话双面板：先发起先答（panels 升序）；panelApi.reply 绑卡 id → interaction/reply；replied 帧出列下一张接棒', async () => {
    const { rpc, core } = await setup();
    await fire(rpc, 'durable-interaction/opened', panelRecord('p-1', 1000));
    await fire(rpc, 'durable-interaction/opened', panelRecord('p-2', 2000));
    expect(core.panels.value.map((p) => p.interaction_id)).toEqual(['p-1', 'p-2']);
    const api = core.panelApi(core.panels.value[0]!);
    api.reply({ outcome: 'submitted', done: [1], undone: [0] });
    await new Promise((r) => setTimeout(r, 10));
    const reply = rpc.calls.find((c) => c.method === 'interaction/reply');
    expect(reply?.params).toEqual({ id: 'p-1', answer: { outcome: 'submitted', done: [1], undone: [0] } });
    expect(core.panels.value[0]?.interaction_id).toBe('p-2');
    // 别处已答 / 关闭帧 → 出列
    await fire(rpc, 'durable-interaction/replied', { id: 'p-2' });
    expect(core.panels.value).toEqual([]);
  });

  it('窄化桥 RPC 形状：act → interaction/act 携幂等键 @rev 与 expectedRev；callTool → panel/tool-call；followUp → conversation/deliver', async () => {
    const { rpc, core } = await setup();
    await fire(rpc, 'durable-interaction/opened', panelRecord('p-1', 1000, { rev: 2 }));
    const state = core.panels.value[0]!;
    const api = core.panelApi(state);
    await api.act({ key: 'pause' });
    expect(rpc.calls.find((c) => c.method === 'interaction/act')?.params).toEqual({
      id: 'p-1', action: { key: 'pause' }, actionId: 'pause@2', expectedRev: 2,
    });
    // 显式 actionId 透传
    await api.act('pause', 'custom-id');
    expect(rpc.calls.filter((c) => c.method === 'interaction/act')[1]?.params).toMatchObject({ actionId: 'custom-id' });
    await expect(api.callTool('job_list', { limit: 5 })).resolves.toEqual({ ok: true, output: { jobs: [] } });
    expect(rpc.calls.find((c) => c.method === 'panel/tool-call')?.params).toEqual({
      interactionId: 'p-1', panelType: 'checklist', name: 'job_list', args: { limit: 5 },
    });
    api.followUp('继续');
    await new Promise((r) => setTimeout(r, 10));
    const deliver = rpc.calls.find((c) => c.method === 'conversation/deliver');
    expect(deliver?.params).toMatchObject({ agentId: 'alpha', message: '继续' });
  });

  it('多轮：updated / acted 帧同 id 原位换身（props / rev 刷新，不点亮忙态）', async () => {
    const { rpc, core } = await setup();
    const opened = panelRecord('p-m', 1000, { rev: 1 });
    await fire(rpc, 'durable-interaction/opened', opened);
    core.turnInProgress.value = false;
    await fire(rpc, 'durable-interaction/updated', { ...opened, rev: 2, payload: { ...opened.payload, props: { items: [{ text: '新项' }] } } });
    expect(core.panels.value[0]).toMatchObject({ interaction_id: 'p-m', rev: 2, last_event: 'updated', props: { items: [{ text: '新项' }] } });
    expect(core.pendingOf('panel')).toHaveLength(1);
    expect(core.turnInProgress.value).toBe(false);
    await fire(rpc, 'durable-interaction/acted', { ...opened, rev: 3 });
    expect(core.panels.value[0]).toMatchObject({ interaction_id: 'p-m', rev: 3, last_event: 'acted' });
  });

  it('刷新恢复：interaction/list 的 panel 记录同形入列（pickPending 白名单已含 panel:*）', async () => {
    const { core } = await setup([panelRecord('p-r', 500)]);
    await new Promise((r) => setTimeout(r, 20));
    expect(core.panels.value[0]).toMatchObject({ interaction_id: 'p-r', panelType: 'checklist', props: PROPS });
    expect(pickPending(panelRecord('p-z', 1))).toMatchObject({ kind: 'panel', panelType: 'checklist' });
  });
});
