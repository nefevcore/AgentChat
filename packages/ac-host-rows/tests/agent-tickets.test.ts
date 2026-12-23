// ============================================================
// agent-tickets.test.ts —— lead 票宿主侧只读面纯函数（cr-1976 通用任务账第二批 B）
//   · ticketFilesOf：by leadId / 全局；跳过 .anchors.json 与 .tmp 与子目录；目录缺席 = 空；leadId 含路径组件 fail-loud
//   · listAgentTickets：TaskView 形状；conversation / status / waiting / active 过滤；等人置顶 + 盘面时刻新→旧；
//     limit + omitted；计数按截断前；坏文件跳过不殃及；指纹缓存（同指纹不重读 / 变即重读 / 全局扫清未见键）；digest
//   · readAgentTicket：全 id / 末段唯一 / 多义报错列 id / 不存在 / 空 id
//   · isTicketActive / isTicketWaiting / ticketStatusOf 谓词与入参归一
// 数据根自指 sandbox/，每用例独立根（模块级指纹缓存按路径键——路径不复用即无串扰；数据根隔离红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  digestOf,
  isTicketActive,
  isTicketWaiting,
  listAgentTickets,
  readAgentTicket,
  readTicketAt,
  ticketFilesOf,
  ticketStatusOf,
  type TaskView,
} from '../src/agent-tickets.ts';
import type { Ticket } from 'ac-ticket-core';

let seq = 0;
let ROOT = '';
const ticketsDir = (lead: string): string => path.join(ROOT, 'agents', lead, 'tickets');
/** 盘面时刻（epoch ms；utimesSync 取秒） */
const T1 = 1_700_000_400_000;
const T2 = 1_700_000_100_000;
const T3 = 1_700_000_200_000;
const T4 = 1_700_000_500_000;
const at = (ms: number): number => ms / 1000;

beforeEach(() => { ROOT = path.join('sandbox', 'test-agent-tickets-' + process.pid + '-' + (++seq)); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

/** 票文件夹具（壳 TicketStore 落盘形：一票一文件；parseTicket 合法最小形 + 覆盖）；mtimeMs 定值——排序键可控 */
function seedTicket(lead: string, id: string, patch: Record<string, unknown> = {}, mtimeMs?: number): string {
  const file = path.join(ticketsDir(lead), id + '.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    ticketId: id, scope: { channel: 'agent', openid: lead }, status: 'working', round: 1, origin: ['spawn-' + id],
    decision: '任务：' + id,
    dispatches: [{ requestId: 'spawn-' + id, conversationId: 'conv-' + id, delivery: 'queue', round: 1 }],
    blockers: [], interventions: [], createdAt: 1000,
    ...patch,
  }, null, 2) + '\n', 'utf-8');
  if (mtimeMs !== undefined) fs.utimesSync(file, at(mtimeMs), at(mtimeMs));
  return file;
}

const ids = (tasks: TaskView[]): string[] => tasks.map((t) => t.ticketId);

describe('ticketFilesOf（cr-1976）：枚举 / 跳过 / 缺席 / 词形', () => {
  it('by leadId 只扫一域；全局枚举 agents/<id>/tickets/；跳过 .anchors.json / .tmp / 子目录；目录缺席 = 空', () => {
    seedTicket('alpha', 'a-1');
    seedTicket('beta', 'b-1');
    fs.writeFileSync(path.join(ticketsDir('alpha'), '.anchors.json'), '{}');
    fs.writeFileSync(path.join(ticketsDir('alpha'), 'a-2.json.tmp'), '{}');
    fs.mkdirSync(path.join(ticketsDir('alpha'), 'sub.json'), { recursive: true });
    const rel = (list: ReturnType<typeof ticketFilesOf>) => list.map((f) => f.leadId + ':' + path.basename(f.file));
    expect(rel(ticketFilesOf(ROOT, 'alpha'))).toEqual(['alpha:a-1.json']);
    expect(rel(ticketFilesOf(ROOT))).toEqual(['alpha:a-1.json', 'beta:b-1.json']);
    expect(ticketFilesOf(ROOT, 'nobody')).toEqual([]);
    expect(ticketFilesOf(path.join(ROOT, 'no-such-root'))).toEqual([]);
  });

  it('leadId 含路径组件 → agentDir fail-loud（不拿入参拼路径）', () => {
    expect(() => ticketFilesOf(ROOT, '../x')).toThrow('路径组件');
  });
});

describe('listAgentTickets（cr-1976）：视图 / 过滤 / 排序 / 截断 / 计数', () => {
  it('TaskView = Ticket 原字段 + leadId / updatedAt(= mtimeMs) / waiting；by leadId / 全局；conversation 过滤按派活会话键', () => {
    seedTicket('alpha', 'a-1', {}, T1);
    seedTicket('alpha', 'a-2', { dispatches: [{ requestId: 'r', conversationId: 'conv-other', delivery: 'queue', round: 1 }] }, T2);
    seedTicket('beta', 'b-1', {}, T3);
    const all = listAgentTickets(ROOT);
    expect(all.tasks.map((t) => t.leadId + '/' + t.ticketId)).toEqual(['alpha/a-1', 'beta/b-1', 'alpha/a-2']); // 盘面时刻新→旧
    expect(all.tasks[0]).toEqual({
      ticketId: 'a-1', scope: { channel: 'agent', openid: 'alpha' }, status: 'working', round: 1, origin: ['spawn-a-1'],
      decision: '任务：a-1',
      dispatches: [{ requestId: 'spawn-a-1', conversationId: 'conv-a-1', delivery: 'queue', round: 1 }],
      blockers: [], interventions: [], createdAt: 1000,
      leadId: 'alpha', updatedAt: T1, waiting: false,
    });
    expect(all).toMatchObject({ total: 3, activeCount: 3, waitingCount: 0, omitted: 0 });
    expect(all.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(listAgentTickets(ROOT, { leadId: 'alpha' }).tasks.map((t) => t.leadId + '/' + t.ticketId)).toEqual(['alpha/a-1', 'alpha/a-2']);
    expect(ids(listAgentTickets(ROOT, { conversation: 'conv-other' }).tasks)).toEqual(['a-2']);
    expect(ids(listAgentTickets(ROOT, { conversation: 'nobody' }).tasks)).toEqual([]);
  });

  it('status / waiting / active 过滤与计数：等人票置顶（done 也算）；cancelled 恒不等人、不活跃；recoverable 活跃', () => {
    seedTicket('alpha', 'w-done', { status: 'done', blockers: [{ interactionId: 'dur-1', requestId: 'r' }] }, T2);
    seedTicket('alpha', 'k-cancel', { status: 'cancelled', blockers: [{ interactionId: 'dur-2', requestId: 'r' }] }, T1);
    seedTicket('alpha', 'r-rec', { status: 'recoverable' }, T3);
    seedTicket('alpha', 'd-done', { status: 'done' }, T4);
    const all = listAgentTickets(ROOT);
    expect(ids(all.tasks)).toEqual(['w-done', 'd-done', 'k-cancel', 'r-rec']); // 等人置顶，其余 T4 > T1 > T3 > T2
    expect(all.tasks.find((t) => t.ticketId === 'w-done')?.waiting).toBe(true);
    expect(all.tasks.find((t) => t.ticketId === 'k-cancel')?.waiting).toBe(false);
    expect(all).toMatchObject({ total: 4, activeCount: 2, waitingCount: 1 });
    expect(ids(listAgentTickets(ROOT, { status: 'done' }).tasks)).toEqual(['w-done', 'd-done']);
    expect(ids(listAgentTickets(ROOT, { status: 'cancelled' }).tasks)).toEqual(['k-cancel']);
    expect(ids(listAgentTickets(ROOT, { waiting: true }).tasks)).toEqual(['w-done']);
    expect(ids(listAgentTickets(ROOT, { waiting: false }).tasks)).toEqual(['d-done', 'k-cancel', 'r-rec']);
    expect(ids(listAgentTickets(ROOT, { active: true }).tasks)).toEqual(['w-done', 'r-rec']);
    expect(ids(listAgentTickets(ROOT, { active: false }).tasks)).toEqual(['d-done', 'k-cancel']);
    expect(listAgentTickets(ROOT, { waiting: true })).toMatchObject({ total: 1, activeCount: 1, waitingCount: 1 }); // 计数按过滤后（截断前）
  });

  it('limit + omitted：缺省 50 / 上限 100 / 非正按缺省；total 按截断前；tasks 为截断页', () => {
    for (let i = 0; i < 120; i++) seedTicket('alpha', 't-' + String(i).padStart(3, '0'), {}, T1 + i);
    const d = listAgentTickets(ROOT);
    expect(d.tasks).toHaveLength(50);
    expect(d.omitted).toBe(70);
    expect(d.total).toBe(120);
    expect(d.tasks[0]!.ticketId).toBe('t-119');
    const capped = listAgentTickets(ROOT, { limit: 1000 });
    expect(capped.tasks).toHaveLength(100);
    expect(capped.omitted).toBe(20);
    expect(listAgentTickets(ROOT, { limit: 7 }).tasks).toHaveLength(7);
    expect(listAgentTickets(ROOT, { limit: 0 }).tasks).toHaveLength(50);
    expect(listAgentTickets(ROOT, { limit: Number.NaN }).tasks).toHaveLength(50);
    expect(listAgentTickets(ROOT, { limit: -1 }).tasks).toHaveLength(50); // 负值按缺省（验收 Low-1：此前 slice 负截断）
  });

  it('坏文件跳过不殃及（JSON 撕裂 / 形状不对 / 非对象）；readTicketAt 对坏文件 / 不可达 = null', () => {
    const good = seedTicket('alpha', 'a-1');
    const torn = path.join(ticketsDir('alpha'), 'a-torn.json');
    fs.writeFileSync(torn, '{"ticketId":');
    const bad = path.join(ticketsDir('alpha'), 'a-bad.json');
    fs.writeFileSync(bad, JSON.stringify({ ticketId: 'a-bad', status: 'paused' }));
    fs.writeFileSync(path.join(ticketsDir('alpha'), 'a-arr.json'), '[]');
    expect(readTicketAt(torn)).toBeNull();
    expect(readTicketAt(bad)).toBeNull();
    expect(readTicketAt(path.join(ticketsDir('alpha'), 'missing.json'))).toBeNull();
    expect(readTicketAt(good)?.ticket.ticketId).toBe('a-1');
    expect(ids(listAgentTickets(ROOT).tasks)).toEqual(['a-1']);
    expect(listAgentTickets(ROOT).total).toBe(1);
  });

  it('指纹缓存 (size, mtimeMs)：同指纹不重读（盘面已坏仍回缓存值）；指纹变即重读；全局扫清未见键——文件删除后不再列出', () => {
    const file = seedTicket('alpha', 'a-1', {}, T1);
    expect(listAgentTickets(ROOT).tasks[0]!.status).toBe('working');
    // 同字节长（UTF-8 字节数——票面含中文）+ 同 mtime 的坏内容：指纹未变 → 不重读
    const good = fs.readFileSync(file, 'utf-8');
    fs.writeFileSync(file, 'x'.repeat(Buffer.byteLength(good)));
    fs.utimesSync(file, at(T1), at(T1));
    expect(readTicketAt(file)?.ticket.status).toBe('working');
    // 指纹变（mtime 前移）→ 重读 → 坏文件
    fs.utimesSync(file, at(T1 + 1000), at(T1 + 1000));
    expect(readTicketAt(file)).toBeNull();
    expect(listAgentTickets(ROOT).tasks).toEqual([]);
    // 重写回好票（新 mtime）→ 又可见，updatedAt 前移
    fs.writeFileSync(file, good);
    fs.utimesSync(file, at(T1 + 2000), at(T1 + 2000));
    const back = listAgentTickets(ROOT).tasks[0]!;
    expect(back.status).toBe('working');
    expect(back.updatedAt).toBe(T1 + 2000);
    // 删除后：全局扫清缓存键 → 不再列出
    fs.rmSync(file);
    expect(listAgentTickets(ROOT).tasks).toEqual([]);
  });

  it('digest 稳定（同盘面同指纹）且随票面 / 盘面时刻 / 计数变化；digestOf 纯函数', () => {
    seedTicket('alpha', 'a-1', {}, T1);
    const first = listAgentTickets(ROOT);
    expect(listAgentTickets(ROOT).digest).toBe(first.digest);
    seedTicket('alpha', 'a-2', {}, T2);
    const second = listAgentTickets(ROOT);
    expect(second.digest).not.toBe(first.digest);
    seedTicket('alpha', 'a-1', { status: 'done' }, T1 + 5000); // 票面改 → 变
    expect(listAgentTickets(ROOT).digest).not.toBe(second.digest);
    const empty = { total: 0, activeCount: 0, waitingCount: 0 };
    expect(digestOf([], empty)).toBe(digestOf([], empty));
    expect(digestOf([], empty)).not.toBe(digestOf([], { total: 1, activeCount: 0, waitingCount: 0 }));
  });
});

describe('readAgentTicket（cr-1976）：tasks/get 口径', () => {
  it('全 id 精确 / 末段唯一命中（限本 lead 域）；多义报错列 id（要全 id）；不存在 / 空 id 报错；leadId 含路径组件 fail-loud', () => {
    const file = seedTicket('alpha', 'aaaa-1111-xxxx', {}, T1);
    seedTicket('alpha', 'bbbb-2222-xxxx');
    seedTicket('beta', 'cccc-1111-yyyy');
    const hit = readAgentTicket(ROOT, 'alpha', 'aaaa-1111-xxxx');
    expect(hit.leadId).toBe('alpha');
    expect(hit.updatedAt).toBe(T1);
    expect(hit.waiting).toBe(false);
    expect(readAgentTicket(ROOT, 'alpha', '1111-xxxx').ticketId).toBe('aaaa-1111-xxxx'); // 末段唯一（限本 lead 域）
    expect(readAgentTicket(ROOT, 'beta', '1111-yyyy').ticketId).toBe('cccc-1111-yyyy');
    expect(() => readAgentTicket(ROOT, 'alpha', '1111-yyyy')).toThrow('票不存在'); // beta 的票不在 alpha 域
    expect(() => readAgentTicket(ROOT, 'alpha', '1111')).toThrow('票不存在'); // 中段不是末段（壳 resolve 同口径）
    expect(() => readAgentTicket(ROOT, 'alpha', 'xxxx')).toThrow('末段 xxxx 匹配多张票：aaaa-1111-xxxx、bbbb-2222-xxxx——给全 id');
    expect(() => readAgentTicket(ROOT, 'alpha', 'zzzz')).toThrow('票不存在（alpha）：zzzz');
    expect(() => readAgentTicket(ROOT, 'nobody', 'aaaa-1111-xxxx')).toThrow('票不存在');
    expect(() => readAgentTicket(ROOT, 'alpha', '')).toThrow('不得为空');
    expect(() => readAgentTicket(ROOT, '../x', 'aaaa-1111-xxxx')).toThrow('路径组件');
    fs.writeFileSync(file, '{');
    expect(() => readAgentTicket(ROOT, 'alpha', 'aaaa-1111-xxxx')).toThrow('票不存在'); // 坏文件按缺席
  });
});

describe('isTicketActive / isTicketWaiting / ticketStatusOf（cr-1976）：壳 active() 同谓词 + status 入参归一', () => {
  const ticket = (status: string, blockers: number): Ticket => ({
    ticketId: 't', scope: { channel: 'agent', openid: 'a' }, status: status as Ticket['status'], round: 1, origin: [], decision: 'x',
    dispatches: [], blockers: Array.from({ length: blockers }, () => ({ interactionId: 'd', requestId: 'r' })), interventions: [], createdAt: 1,
  });
  it('working / recoverable 活跃；done 仅等人时活跃；observed 不活跃；cancelled 恒不活跃、恒不等人', () => {
    expect(isTicketActive(ticket('working', 0))).toBe(true);
    expect(isTicketActive(ticket('recoverable', 0))).toBe(true);
    expect(isTicketActive(ticket('done', 1))).toBe(true);
    expect(isTicketActive(ticket('done', 0))).toBe(false);
    expect(isTicketActive(ticket('observed', 0))).toBe(false);
    expect(isTicketActive(ticket('cancelled', 1))).toBe(false);
    expect(isTicketWaiting(ticket('done', 1))).toBe(true);
    expect(isTicketWaiting(ticket('working', 0))).toBe(false);
    expect(isTicketWaiting(ticket('cancelled', 1))).toBe(false);
  });
  it('缺席 / null → undefined；五态放行；词表外 / 非串 → 抛错', () => {
    expect(ticketStatusOf(undefined)).toBeUndefined();
    expect(ticketStatusOf(null)).toBeUndefined();
    for (const s of ['observed', 'working', 'recoverable', 'done', 'cancelled']) expect(ticketStatusOf(s)).toBe(s);
    expect(() => ticketStatusOf('paused')).toThrow('不在词表');
    expect(() => ticketStatusOf(1)).toThrow('不在词表');
  });
});
