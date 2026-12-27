// ============================================================
// ac-client-ui-conversation/tests/form-routing.test.ts —— 表单待填条目的
// chat-core 路由（按 kind 单列 pendingByKind 的 form 消费面）
//
// · opened 帧（kind=form，规格在 payload.form）→ core.form 即当前会话待填卡；
// · 同会话多张先发起先填（FIFO）；ask 专属视图不受牵连；
// · respondForm 显式绑定卡 id → interaction/reply 携三态 answer；replied / closed 出列；
// · 刷新恢复：interaction/list 的 form 记录（payload.form）同形入列。
// ============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { reactive } from 'vue';
import { RosterCore } from 'ac-client-ui-agents/client';
import { VIEWER_ID } from '../client/viewer.ts';
import { bucketKey } from '../client/feed.ts';

let feedCore: typeof import('../client/feed-core.ts');
let chatCore: typeof import('../client/chat-core.ts');

beforeAll(async () => {
  feedCore = await import('../client/feed-core.ts');
  chatCore = await import('../client/chat-core.ts');
});

const convKey = () => bucketKey(VIEWER_ID.value, 'alpha');
const FORM = { title: '收集', fields: [{ key: 'name', label: '姓名', type: 'text', required: true }] };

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

/** form 记录（live opened 帧 = 原 record；恢复记录同形——规格在 payload.form） */
function formRecord(id: string, createdAt: number) {
  return { id, kind: 'form', key: convKey(), owner: 'alpha', createdAt, payload: { form: FORM } };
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

describe('表单待填条目路由（chat-core form 消费面）', () => {
  it('opened 帧 kind=form → form 即当前卡；ask 专属视图不受牵连', async () => {
    const { rpc, core } = await setup();
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-1', 1000)]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toMatchObject({ kind: 'form', interaction_id: 'dur-1', agent_id: 'alpha', form: FORM });
    expect(core.pendingOf('form')).toHaveLength(1);
    expect(core.pendingInteractions.value).toHaveLength(0);
    expect(core.interaction.value).toBeNull();
    expect(core.approval.value).toBeNull();
  });

  it('同会话双表单：先发起先填（form 恒为较早一张），排队计数可见', async () => {
    const { rpc, core } = await setup();
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-1', 1000)]);
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-2', 2000)]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value?.interaction_id).toBe('dur-1');
    expect(core.pendingOf('form').map((p) => p.interaction_id)).toEqual(['dur-1', 'dur-2']);
  });

  it('respondForm 绑定卡 id → interaction/reply 携三态 answer；成功后出列，下一张接棒', async () => {
    const { rpc, core } = await setup();
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-1', 1000)]);
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-2', 2000)]);
    await new Promise((r) => setTimeout(r, 10));
    core.respondForm('dur-1', { outcome: 'submitted', values: { name: '张三' } });
    await new Promise((r) => setTimeout(r, 10));
    const reply = rpc.calls.find((c) => c.method === 'interaction/reply');
    expect(reply?.params).toEqual({ id: 'dur-1', answer: { outcome: 'submitted', values: { name: '张三' } } });
    expect(core.form.value?.interaction_id).toBe('dur-2');
    core.respondForm('dur-2', { outcome: 'declined' });
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toBeNull();
  });

  it('多轮（cr-2119）：updated / acted 帧同 id 原位换身（规格 / rev 刷新，不点亮忙态）；actInteraction → interaction/act 携幂等键与 expectedRev', async () => {
    const { rpc, core } = await setup();
    const opened = { ...formRecord('dur-m', 1000), rev: 1, writes: ['update', 'act'], payload: { form: { ...FORM, actions: [{ key: 'more', label: '需要更多选项' }] } } };
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [opened]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toMatchObject({ interaction_id: 'dur-m', rev: 1, writes: ['update', 'act'] });
    expect(core.form.value?.form.actions).toEqual([{ key: 'more', label: '需要更多选项' }]);
    core.turnInProgress.value = false;
    // Agent 补丁：同 id、rev 2、字段多一项——卡仍在、位置不变、忙态不被点亮
    const updated = { ...opened, rev: 2, payload: { form: { ...opened.payload.form, fields: [...FORM.fields, { key: 'note', label: '备注', type: 'textarea' }] } } };
    for (const h of rpc.eventHandlers) h('durable-interaction/updated', [updated]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toMatchObject({ interaction_id: 'dur-m', rev: 2 });
    expect(core.form.value?.form.fields).toHaveLength(2);
    expect(core.pendingOf('form')).toHaveLength(1);
    expect(core.turnInProgress.value).toBe(false);
    // 用户动作：act RPC 携 action / actionId / expectedRev；acted 帧回刷 rev
    rpc.call = ((method: string, params?: Record<string, unknown>) => {
      rpc.calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return Promise.resolve(method === 'interaction/act' ? { status: 'ok', rev: 3 } : {});
    }) as typeof rpc.call;
    await core.actInteraction('dur-m', { key: 'more' }, 'more@2', 2);
    expect(rpc.calls.find((c) => c.method === 'interaction/act')?.params).toEqual({ id: 'dur-m', action: { key: 'more' }, actionId: 'more@2', expectedRev: 2 });
    for (const h of rpc.eventHandlers) h('durable-interaction/acted', [{ ...updated, rev: 3 }]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toMatchObject({ interaction_id: 'dur-m', rev: 3 });
    expect(core.pendingOf('form')).toHaveLength(1);
  });

  it('别处已答 / 后端关闭（replied / closed 帧）→ 按 id 出列', async () => {
    const { rpc, core } = await setup();
    for (const h of rpc.eventHandlers) h('durable-interaction/opened', [formRecord('dur-1', 1000)]);
    await new Promise((r) => setTimeout(r, 10));
    for (const h of rpc.eventHandlers) h('durable-interaction/replied', [{ id: 'dur-1' }]);
    await new Promise((r) => setTimeout(r, 10));
    expect(core.form.value).toBeNull();
  });

  it('刷新恢复：interaction/list 的 form 记录（payload.form）同形入列', async () => {
    const { core } = await setup([formRecord('dur-r', 500)]);
    await new Promise((r) => setTimeout(r, 20));
    expect(core.form.value).toMatchObject({ interaction_id: 'dur-r', form: FORM });
  });
});
