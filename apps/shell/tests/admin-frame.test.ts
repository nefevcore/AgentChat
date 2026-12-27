// ============================================================
// admin-frame.test.ts —— 壳内管理面控制帧
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import { handleAdminFrame, type AdminFrame } from '../admin-frame.ts';

/** 假 ctx：get(key) 返回注入的服务面 */
function fakeCtx(services: Record<string, unknown>): Context {
  return { get: (key: string) => services[key] } as unknown as Context;
}

describe('admin 控制帧路由（goal / todo）', () => {
  it('goal-get/update/delete 走 goals 服务，桶键 = conversationId ?? agentId', () => {
    const calls: string[] = [];
    const ctx = fakeCtx({
      goals: {
        snapshot: (agentId: string, key: string) => { calls.push('snapshot:' + agentId + ':' + key); return { id: 'g1' }; },
        update: (agentId: string, key: string, patch: Record<string, unknown>) => { calls.push('update:' + key + ':' + JSON.stringify(patch)); return { id: 'g1' }; },
        remove: (agentId: string, key: string) => { calls.push('remove:' + key); return { id: 'g1' }; },
      },
    });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'goal-get', agentId: 'a1', conversationId: 'c1' }))
      .toEqual({ goal: { id: 'g1' } });
    // 补丁字段名映射：blocked_reason → blockedReason、max_rounds → maxRounds；未给字段不出现
    expect(handleAdminFrame(ctx, {
      ctrl: 'admin', op: 'goal-update', agentId: 'a1', conversationId: 'c1',
      patch: { status: 'active', blocked_reason: 'r', max_rounds: 3, jUnk: 1 },
    })).toEqual({ goal: { id: 'g1' } });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'goal-delete', agentId: 'a1' }))
      .toEqual({ goal: { id: 'g1' }, deleted: true });
    expect(calls).toEqual([
      'snapshot:a1:c1',
      'update:c1:{"status":"active","blockedReason":"r","maxRounds":3}',
      'remove:a1', // 无 conversationId → 桶键回落 agentId
    ]);
  });

  it('todo-get 走 todos 服务（同桶键语义）；未登记 op fail-loud（不落 todo 兜底）', () => {
    const ctx = fakeCtx({ todos: { list: (agentId: string, key: string) => [{ id: 't1', key }] } });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'todo-get', agentId: 'a1', conversationId: 'c1' }))
      .toEqual({ todos: [{ id: 't1', key: 'c1' }] });
    // 上一代壳把未知 op 落到 todo 兜底 → 宿主枚举面误当命中；现在必须抛
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'panel-call-v2' as never, agentId: 'a1' })).toThrow(/未知 admin op/);
  });

  it('interaction / jobs / archive：路由到壳内 owning 服务（帧只带 id/answer）', () => {
    const seen: string[] = [];
    const ctx = fakeCtx({
      durableInteraction: { reply: (id: string, answer: unknown) => { seen.push('reply:' + id + ':' + JSON.stringify(answer)); return { status: 'ok' }; } },
      jobs: {
        list: () => [{ id: 'j1', status: 'running' }],
        kill: (id: string) => { seen.push('kill:' + id); return { outcome: 'cancellation-requested' }; },
      },
      archive: { requestArchive: async (uuid: string) => { seen.push('archive:' + uuid); } },
    });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'interaction-reply', agentId: 'a1', id: 'i1', answer: { answers: ['A'] } }))
      .toEqual({ status: 'ok' });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'jobs-list', agentId: 'a1' }))
      .toEqual({ jobs: [{ id: 'j1', status: 'running' }] });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'jobs-kill', agentId: 'a1', id: 'j1' }))
      .toEqual({ outcome: 'cancellation-requested' });
    expect(seen).toEqual(['reply:i1:{"answers":["A"]}', 'kill:j1']);
  });

  it('interaction-act（cr-2119）：路由到 durableInteraction.act（action / actionId / expectedRev 透传，缺省不带）', () => {
    const seen: string[] = [];
    const ctx = fakeCtx({
      durableInteraction: { act: (id: string, input: Record<string, unknown>) => { seen.push('act:' + id + ':' + JSON.stringify(input)); return { status: 'ok', rev: 2 }; } },
    });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'interaction-act', agentId: 'a1', id: 'i1', action: 'pause', actionId: 'x1', expectedRev: 1 }))
      .toEqual({ status: 'ok', rev: 2 });
    handleAdminFrame(ctx, { ctrl: 'admin', op: 'interaction-act', agentId: 'a1', id: 'i2' });
    expect(seen).toEqual(['act:i1:{"action":"pause","actionId":"x1","expectedRev":1}', 'act:i2:{"action":null}']);
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'interaction-act', agentId: 'a1' })).toThrow(/缺 id/);
  });

  it('panel-presence（cr-2120）：路由到 ctx.panelPresence.apply（会话键 / types / ttlMs 透传；types 缺省空 = 离场；行缺席静默忽略）', () => {
    const seen: Array<Record<string, unknown>> = [];
    const ctx = fakeCtx({ panelPresence: { apply: (f: Record<string, unknown>) => { seen.push(f); } } });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'panel-presence', agentId: 'a1', conversationId: 'c1', types: [{ type: 'chart', uses: ['read'] }], ttlMs: 5000 }))
      .toEqual({ ok: true });
    // 离场：types 空；无 conversationId 时登记表按 agentId 落键
    handleAdminFrame(ctx, { ctrl: 'admin', op: 'panel-presence', agentId: 'a1' });
    expect(seen).toEqual([
      { agentId: 'a1', conversationId: 'c1', types: [{ type: 'chart', uses: ['read'] }], ttlMs: 5000 },
      { agentId: 'a1', types: [] },
    ]);
    // 行缺席（ac-panel 未装）：没有读者，不 fail-loud
    expect(handleAdminFrame(fakeCtx({}), { ctrl: 'admin', op: 'panel-presence', agentId: 'a1', types: [{ type: 'x' }] })).toEqual({ ok: true });
  });

  it('panel-call（cr-2120）：L3 机制载体拒 + uses 白名单约束 + 其余交 tools.execute（panelCall 标记 / 身份透传 / 缺字段 fail-loud）', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const execute = async (call: Record<string, unknown>) => { seen.push(call); return { ok: true, output: { echo: call.args } }; };
    // 归属核验的假账本：只有 dur-1 是本壳持有的 board 面板（其余 id / 非 panel kind → not-found）
    type FakeRec = { kind: string; payload: { type?: string } };
    const ledger: Record<string, FakeRec> = { 'dur-1': { kind: 'panel:board', payload: { type: 'board' } } };
    const durableOf = (extra: Record<string, FakeRec> = {}) => ({ get: (id: string): FakeRec | undefined => ({ ...ledger, ...extra })[id] });
    const ctx = fakeCtx({
      tools: { execute },
      durableInteraction: durableOf(),
      panelPresence: { lookup: (key: string, type: string) => (key === 'c1' && type === 'board' ? { type, uses: ['read', 'grep'] } : undefined) },
    });
    const base = { ctrl: 'admin' as const, op: 'panel-call' as const, agentId: 'a1', conversationId: 'c1', id: 'dur-1', panelType: 'board' };
    // 归属核验先于一切：未知 id / 非 panel kind / type 不符 / 账本缺席 → not-found（宿主换壳），不进 execute
    expect(await handleAdminFrame(ctx, { ...base, id: 'dur-x', name: 'read' })).toEqual({ status: 'not-found' });
    const ctxF = fakeCtx({ tools: { execute }, durableInteraction: durableOf({ 'dur-2': { kind: 'form', payload: {} }, 'dur-3': { kind: 'panel:chart', payload: { type: 'chart' } } }) });
    expect(await handleAdminFrame(ctxF, { ...base, id: 'dur-2', name: 'read' })).toEqual({ status: 'not-found' });
    expect(await handleAdminFrame(ctxF, { ...base, id: 'dur-3', name: 'read' })).toEqual({ status: 'not-found' });
    expect(await handleAdminFrame(fakeCtx({ tools: { execute } }), { ...base, name: 'read' })).toEqual({ status: 'not-found' });
    expect(seen).toHaveLength(0);
    await expect(handleAdminFrame(ctx, { ...base, name: 'read', args: { file_path: 'x.ts' } })).resolves.toEqual({ ok: true, output: { echo: { file_path: 'x.ts' } } });
    expect(seen[0]).toEqual({ name: 'read', args: { file_path: 'x.ts' }, agentId: 'a1', conversationId: 'c1', panelCall: true, panelInteraction: 'dur-1', panelType: 'board' });
    // uses 白名单外 → 拒（不进 execute）
    expect(() => handleAdminFrame(ctx, { ...base, name: 'write' })).toThrow(/uses 白名单/);
    expect(seen).toHaveLength(1);
    // L3：机制载体 / 模型级动作即使登记进 uses 也拒——白名单不能放宽硬闸
    const ctx2 = fakeCtx({ tools: { execute }, durableInteraction: durableOf(), panelPresence: { lookup: () => ({ type: 'board', uses: ['run_code', 'write', 'spawn_subagent'] }) } });
    expect(() => handleAdminFrame(ctx2, { ...base, name: 'run_code' })).toThrow(/模型级动作.*followUp/);
    expect(() => handleAdminFrame(ctx2, { ...base, name: 'spawn_subagent' })).toThrow(/模型级动作/);
    // 写文件 / 命令不在黑名单：交 tools.execute（L2 由权限门 panelCall 臂弹卡）
    await expect(handleAdminFrame(ctx2, { ...base, name: 'write' })).resolves.toEqual({ ok: true, output: { echo: {} } });
    // 登记表缺席 / 会话键未报该 type：不约束；无 conversationId 不传键
    const ctx3 = fakeCtx({ tools: { execute }, durableInteraction: durableOf() });
    await expect(handleAdminFrame(ctx3, { ctrl: 'admin', op: 'panel-call', agentId: 'a1', id: 'dur-1', panelType: 'board', name: 'grep' })).resolves.toEqual({ ok: true, output: { echo: {} } });
    expect(seen[2]).not.toHaveProperty('conversationId');
    // 缺字段 fail-loud
    expect(() => handleAdminFrame(ctx, { ...base, id: '', name: 'read' })).toThrow(/缺 id/);
    expect(() => handleAdminFrame(ctx, { ...base, panelType: '', name: 'read' })).toThrow(/panelType/);
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'panel-call', agentId: 'a1', id: 'dur-1', panelType: 'board' })).toThrow(/缺 name/);
  });

  it('subagents-stop 走 subagents.stopOp（实体保留可续聊）', async () => {
    const ctx = fakeCtx({ subagents: { stopOp: async (childId: string) => ({ stopped: childId === 'kid1' }) } });
    await expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'subagents-stop', agentId: 'a1', id: 'kid1' }))
      .resolves.toEqual({ stopped: true });
    await expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'subagents-stop', agentId: 'a1', id: 'kid2' }))
      .resolves.toEqual({ stopped: false });
  });

  it('subagents-list 走 subagents.listOp（busy/exited 进程内态出口）', () => {
    const ctx = fakeCtx({ subagents: { listOp: () => [{ childId: 'kid1', status: 'ready', pid: 1, busy: true }] } });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'subagents-list', agentId: 'a1' }))
      .toEqual({ agents: [{ childId: 'kid1', status: 'ready', pid: 1, busy: true }] });
  });

  it('session-archive 受理即回帧：requestArchive 后台执行——帧不等分钟级整理 run，不撞宿主 ipc 15s 超时', async () => {
    let started = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const ctx = fakeCtx({
      archive: { requestArchive: async () => { started = true; await gate; } },
      // ctx.logger——admin-frame catch 路径消费（fakeCtx 只装 get，补最小面）
    }, ) as unknown as Context;
    // fakeCtx 无 logger——直接注入（catch 分支 err→logger.warn）
    (ctx as unknown as { logger?: unknown }).logger = { warn: () => {} };
    // 未 resolve 的 gate 悬着——回帧必须先于后台完成
    const reply = await handleAdminFrame(ctx, { ctrl: 'admin', op: 'session-archive', agentId: 'a1', conversationId: 'c1' });
    expect(reply).toEqual({ triggered: true, conversationId: 'c1' });
    expect(started).toBe(true); // 已启动（受理语义）
    release(); // 放后台走完（不漏 unhandled rejection）
    await new Promise((r) => setTimeout(r, 0));
    expect(() => handleAdminFrame(fakeCtx({ archive: { requestArchive: async () => {} } }), { ctrl: 'admin', op: 'session-archive', agentId: 'a1' })).toThrow(/conversationId/);
  });

  it('queue 三 op 走 conversation 队列面（帧带 conversationId / id）', async () => {
    const seen: string[] = [];
    const ctx = fakeCtx({
      conversation: {
        queue: (conversationId?: string) => { seen.push('queue:' + conversationId); return [{ id: 'r1', preview: '甲', sender: 'user', queuedAt: 1 }]; },
        removeQueued: (id: string) => { seen.push('remove:' + id); return true; },
        steerQueued: async (id: string) => { seen.push('steer:' + id); return id === 'r1' ? 'steered' : 'requeued'; },
      },
    });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'queue-list', agentId: 'a1', conversationId: 'c1' }))
      .toEqual({ items: [{ id: 'r1', preview: '甲', sender: 'user', queuedAt: 1 }] });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'queue-remove', agentId: 'a1', conversationId: 'c1', id: 'r1' }))
      .toEqual({ removed: true });
    await expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'queue-steer', agentId: 'a1', conversationId: 'c1', id: 'r1' }))
      .resolves.toEqual({ outcome: 'steered' });
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'queue-remove', agentId: 'a1', id: '' })).toThrow(/缺 id/);
    expect(seen).toEqual(['queue:c1', 'remove:r1', 'steer:r1']);
  });

  it('run-state 走 conversation.runState（runs/snapshot 活跃集数据源）', () => {
    const ctx = fakeCtx({ conversation: { runState: () => ({ busy: true, conversationId: 'c1', runId: 'r1', startedAt: 5, queuedTurns: 1 }) } });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'run-state', agentId: 'a1' }))
      .toEqual({ busy: true, conversationId: 'c1', runId: 'r1', startedAt: 5, queuedTurns: 1 });
    expect(() => handleAdminFrame(fakeCtx({}), { ctrl: 'admin', op: 'run-state', agentId: 'a1' })).toThrow(/conversation 服务缺席/);
  });

  it('行缺席 fail-loud（不静默空态）', () => {
    const ctx = fakeCtx({});
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'goal-get', agentId: 'a1' })).toThrow(/goals 服务缺席/);
    expect(() => handleAdminFrame(ctx, { ctrl: 'admin', op: 'todo-get', agentId: 'a1' })).toThrow(/todos 服务缺席/);
  });

  // 工具面：估算面（agents/tool-defs）与目录（tools/list）路由到 conversation 服务
  it('tool-defs / tools-catalog：路由到壳内 conversation 服务', () => {
    const seen: string[] = [];
    const ctx = fakeCtx({
      conversation: {
        toolDefs: (conversationId?: string) => { seen.push('tool-defs:' + (conversationId ?? '')); return { names: ['read'], defs: [] }; },
        toolsCatalog: () => { seen.push('tools-catalog'); return [{ name: 'read', owner: 'fs-tools' }]; },
      },
    });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'tool-defs', agentId: 'a1', conversationId: 'c1' }))
      .toEqual({ names: ['read'], defs: [] });
    expect(handleAdminFrame(ctx, { ctrl: 'admin', op: 'tools-catalog', agentId: 'a1' }))
      .toEqual({ tools: [{ name: 'read', owner: 'fs-tools' }] });
    expect(seen).toEqual(['tool-defs:c1', 'tools-catalog']);
  });
});

