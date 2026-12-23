// ============================================================
// face-tasks.test.ts —— 宿主 RPC tasks/list | tasks/get 契约（cr-1976 通用任务账第二批 B）
//
// 只验 RPC 面（face-shell.test.ts 同款 handlers.get 模式）：盘直读零控制帧（壳不在场 / 无编排面
// 都 100% 可答——读操作不拉起壳，cr-824 判定式）、参数归一（status 词表外 fail-loud、limit、
// 布尔开关非布尔忽略）、digest 短路 unchanged 轻载荷、tasks/get 报错形与缺参。
// 读函数语义（过滤 / 排序 / 缓存 / 末段解析）见 ac-host-rows/tests/agent-tickets.test.ts。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import { registerShellFace, type ShellAdminPort } from '../src/face-shell.ts';

const ctx = { get: () => undefined } as unknown as Context;
const ROOT = path.join('sandbox', 'test-face-tasks-' + process.pid);
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

type Handler = (params: unknown) => unknown;
function collect(): { web: { registerRpc(m: string, h: Handler): void }; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  return { web: { registerRpc: (m, h) => { handlers.set(m, h); } }, handlers };
}

/** 控制帧记录端口（断言读面零控制帧——有编排面也不碰壳） */
function recordingPort(): { port: ShellAdminPort; frames: Array<Record<string, unknown>>; ensured: string[] } {
  const frames: Array<Record<string, unknown>> = [];
  const ensured: string[] = [];
  return {
    frames,
    ensured,
    port: {
      async ensureAgent(agentId: string) {
        ensured.push(agentId);
        return { control: async (frame: Record<string, unknown>) => { frames.push(frame); return {}; } };
      },
    },
  };
}

/** 票文件夹具（壳 TicketStore 落盘形）；mtimeMs 定值——排序键可控 */
function seedTicket(lead: string, id: string, patch: Record<string, unknown>, mtimeMs: number): void {
  const file = path.join(ROOT, 'agents', lead, 'tickets', id + '.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    ticketId: id, scope: { channel: 'agent', openid: lead }, status: 'working', round: 1, origin: [],
    decision: '任务：' + id,
    dispatches: [{ requestId: 'spawn-' + id, conversationId: 'conv-' + id, delivery: 'queue', round: 1 }],
    blockers: [], interventions: [], createdAt: 1000,
    ...patch,
  }, null, 2) + '\n', 'utf-8');
  fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

interface ListReply {
  tasks: Array<{ ticketId: string; leadId: string; waiting: boolean; status: string }>;
  total: number;
  activeCount: number;
  waitingCount: number;
  omitted: number;
  digest: string;
  generatedAt?: number;
  unchanged?: boolean;
}

const at = 1_700_000_000_000;
const keys = (r: ListReply) => r.tasks.map((t) => t.leadId + '/' + t.ticketId);

describe('tasks/list | tasks/get（cr-1976）：lead 票宿主侧读面 RPC', () => {
  it('壳不在场 100% 可答、零控制帧：全局 / by leadId / conversation / waiting；回执形 { tasks, total, activeCount, waitingCount, omitted, digest, generatedAt }', async () => {
    seedTicket('alpha', 'a-1', { blockers: [{ interactionId: 'dur-1', requestId: 'spawn-a-1' }] }, at + 100);
    seedTicket('alpha', 'a-2', {}, at + 300);
    seedTicket('beta', 'b-1', { status: 'done' }, at + 200);
    const { web, handlers } = collect();
    const { port, frames, ensured } = recordingPort();
    registerShellFace(web, ctx, { dataRoot: ROOT, port: () => port });
    const all = await handlers.get('tasks/list')!({}) as ListReply;
    expect(keys(all)).toEqual(['alpha/a-1', 'alpha/a-2', 'beta/b-1']); // 等人置顶，其余盘面时刻新→旧
    expect(all.tasks[0]).toMatchObject({ ticketId: 'a-1', leadId: 'alpha', waiting: true, updatedAt: at + 100 });
    expect(all).toMatchObject({ total: 3, activeCount: 2, waitingCount: 1, omitted: 0 });
    expect(all.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(typeof all.generatedAt).toBe('number');
    expect(all).not.toHaveProperty('unchanged');
    expect(keys(await handlers.get('tasks/list')!({ leadId: 'beta' }) as ListReply)).toEqual(['beta/b-1']);
    expect(keys(await handlers.get('tasks/list')!({ conversation: 'conv-a-2' }) as ListReply)).toEqual(['alpha/a-2']);
    expect(keys(await handlers.get('tasks/list')!({ waiting: true }) as ListReply)).toEqual(['alpha/a-1']);
    expect(keys(await handlers.get('tasks/list')!({ active: true }) as ListReply)).toEqual(['alpha/a-1', 'alpha/a-2']);
    // tasks/get 同为盘直读
    const one = await handlers.get('tasks/get')!({ leadId: 'alpha', ticketId: 'a-2' }) as { task: { ticketId: string; leadId: string } };
    expect(one).toEqual({ task: expect.objectContaining({ ticketId: 'a-2', leadId: 'alpha' }) });
    expect(frames).toEqual([]);
    expect(ensured).toEqual([]);
  });

  it('无编排面（port null）同样可答；无票 = 空清单零计数', async () => {
    seedTicket('alpha', 'a-1', {}, at);
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: ROOT, port: () => null });
    expect(keys(await handlers.get('tasks/list')!({ leadId: 'nobody' }) as ListReply)).toEqual([]);
    expect(await handlers.get('tasks/list')!({ leadId: 'nobody' }) as ListReply).toMatchObject({ total: 0, activeCount: 0, waitingCount: 0, omitted: 0 });
    expect(keys(await handlers.get('tasks/list')!({ leadId: 'alpha' }) as ListReply)).toEqual(['alpha/a-1']);
  });

  it('digest 短路（runs/snapshot 同款）：带上一轮 digest 且盘面未变 → { unchanged: true, digest, generatedAt }；盘面变 → 新快照', async () => {
    seedTicket('alpha', 'a-1', {}, at);
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: ROOT, port: () => null });
    const first = await handlers.get('tasks/list')!({}) as ListReply;
    expect(await handlers.get('tasks/list')!({ digest: first.digest })).toEqual({ unchanged: true, digest: first.digest, generatedAt: expect.any(Number) });
    // 旧 digest 不短路
    expect(await handlers.get('tasks/list')!({ digest: 'stale' })).not.toHaveProperty('unchanged');
    // 票面变（重写票文件）→ 指纹变 → 不短路
    seedTicket('alpha', 'a-1', { status: 'done' }, at + 5000);
    const second = await handlers.get('tasks/list')!({ digest: first.digest }) as ListReply;
    expect(second).not.toHaveProperty('unchanged');
    expect(second.digest).not.toBe(first.digest);
    expect(await handlers.get('tasks/list')!({ digest: second.digest })).toMatchObject({ unchanged: true, digest: second.digest });
  });

  it('参数归一：status 词表外 → 抛错（词表单源 ac-ticket-core）；limit 截断 + omitted（非数 / 非正按缺省）；非布尔 waiting / active 忽略', async () => {
    for (let i = 0; i < 60; i++) seedTicket('alpha', 't-' + String(i).padStart(2, '0'), { status: i < 10 ? 'done' : 'working' }, at + i);
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: ROOT, port: () => null });
    await expect(handlers.get('tasks/list')!({ status: 'paused' })).rejects.toThrow('不在词表');
    await expect(handlers.get('tasks/list')!({ status: 1 })).rejects.toThrow('不在词表');
    expect((await handlers.get('tasks/list')!({ status: 'done' }) as ListReply).total).toBe(10);
    const five = await handlers.get('tasks/list')!({ limit: 5 }) as ListReply;
    expect(five.tasks).toHaveLength(5);
    expect(five).toMatchObject({ total: 60, omitted: 55 });
    expect((await handlers.get('tasks/list')!({ limit: 'x' }) as ListReply).tasks).toHaveLength(50);
    expect((await handlers.get('tasks/list')!({ limit: 0 }) as ListReply).tasks).toHaveLength(50);
    expect((await handlers.get('tasks/list')!({ limit: 1000 }) as ListReply).tasks).toHaveLength(60);
    expect((await handlers.get('tasks/list')!({ waiting: 'yes', active: 1 }) as ListReply).total).toBe(60);
    await expect(handlers.get('tasks/list')!({ leadId: '../x' })).rejects.toThrow('路径组件');
  });

  it('tasks/get：末段唯一命中 / 多义报错列 id / 不存在 / 缺参 fail-loud；leadId 含路径组件拒绝', async () => {
    seedTicket('alpha', 'aaaa-1111-xxxx', {}, at);
    seedTicket('alpha', 'bbbb-2222-xxxx', {}, at + 1);
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: ROOT, port: () => null });
    expect(await handlers.get('tasks/get')!({ leadId: 'alpha', ticketId: '1111-xxxx' })).toEqual({ task: expect.objectContaining({ ticketId: 'aaaa-1111-xxxx' }) });
    await expect(handlers.get('tasks/get')!({ leadId: 'alpha', ticketId: 'xxxx' })).rejects.toThrow('匹配多张票：aaaa-1111-xxxx、bbbb-2222-xxxx——给全 id');
    await expect(handlers.get('tasks/get')!({ leadId: 'alpha', ticketId: 'zzzz' })).rejects.toThrow('票不存在');
    await expect(handlers.get('tasks/get')!({ leadId: 'alpha' })).rejects.toThrow('ticketId');
    await expect(handlers.get('tasks/get')!({ ticketId: 'aaaa-1111-xxxx' })).rejects.toThrow('leadId');
    await expect(handlers.get('tasks/get')!({ leadId: '../x', ticketId: 'aaaa-1111-xxxx' })).rejects.toThrow('路径组件');
  });
});
