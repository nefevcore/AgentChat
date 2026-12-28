// ============================================================
// ac-schedule-row/tests —— 服务行全链 + 能力面贡献行
// 裸 Context 装 ScheduleService（数据根 sandbox 独立目录——红线）：declare 原子
// 落盘 + 事件帧 / clear latest / status 门效果 / 坏文件 fail-soft；贡献行向注册面
// 自报单工具（needPermission）+ GUIDELINES 段；服务缺席 = 调用报未装配。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import { readSystemEventsSince } from 'ac-system-events';
import { ScheduleService, SCHEDULE_TOOL, makeScheduleFaceRow, makeScheduleHostRow } from '../src/index.ts';
import { scheduleFile } from 'ac-schedule-core';

const ROOT = path.join('sandbox', 'test-schedule-row-' + process.pid);
const TZ = 'Asia/Shanghai';
const iso = (s: string): number => new Date(s).getTime();

async function boot(opts: { service?: boolean } = {}): Promise<{ ctx: Context; svc?: ScheduleService; exec: HostFaceContribution['executor']; tool: HostFaceContribution['tools'][number]; sections: HostFaceContribution['sections']; dispose(): Promise<void> }> {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  const ctx = new Context();
  const fibers: Array<{ dispose(): Promise<void> }> = [];
  let svc: ScheduleService | undefined;
  if (opts.service !== false) {
    const f = ctx.plugin(makeScheduleHostRow({ dataRoot: ROOT, timezone: TZ }));
    await f;
    fibers.push(f);
    svc = ctx.get('schedule') as ScheduleService;
  }
  const contributions = new Map<string, HostFaceContribution>();
  const registry = { contribute(_c: unknown, key: string, x: HostFaceContribution): void { contributions.set(key, x); } };
  const faceCtx = {
    get: (k: string) => (k === 'hostFaceRegistry' ? registry : k === 'schedule' ? svc : undefined),
  };
  (makeScheduleFaceRow().apply as (c: unknown) => void)(faceCtx as unknown as Context);
  const contribution = [...contributions.values()][0]!;
  return {
    ctx, svc, exec: contribution.executor, tool: contribution.tools[0]!, sections: contribution.sections,
    dispose: async () => { for (const f of fibers) await f.dispose(); },
  };
}

beforeEach(() => { fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('ScheduleService（服务行）', () => {
  it('缺席文件 = 空日程；门谓词 available=false / busy=false（直通基线）', async () => {
    const h = await boot();
    expect(h.svc!.events()).toEqual([]);
    expect(h.svc!.isAvailableAt(Date.now())).toBe(false);
    expect(h.svc!.isBusyAt(Date.now())).toBe(false);
    await h.dispose();
  });

  it('declare：校验 → 原子落盘 {version:1,events} → 内存快照 → schedule 事件帧；同 id 覆盖', async () => {
    const h = await boot();
    const r = h.svc!.declare({ from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, expectReachable: false, note: '在呼市' });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('unreachable');
    expect(r.replaced).toBe(false);
    expect(r.event.id).toMatch(/^s-[a-z0-9]{6}$/);
    const onDisk = JSON.parse(fs.readFileSync(scheduleFile(ROOT), 'utf8')) as { version: number; events: unknown[] };
    expect(onDisk).toEqual({ version: 1, events: [r.event] });
    expect(fs.readdirSync(path.join(ROOT, 'meta')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    // 事件帧（全局公告——无 agentId）
    const evs = readSystemEventsSince(ROOT, 0);
    expect(evs.map((e) => e.kind)).toEqual(['schedule']);
    expect(evs[0]!.agentId).toBeUndefined();
    expect(evs[0]!.payload).toMatchObject({ op: 'declare', id: r.event.id, text: '差旅 2026-11-27~2026-11-30 在呼市（机器关·人不可达）' });
    // 覆盖：同 id 再 declare
    const r2 = h.svc!.declare({ id: r.event.id, from: '2026-11-28', until: '2026-11-29', kind: 'travel', expectOnline: false });
    expect(r2).toMatchObject({ ok: true, replaced: true });
    expect(h.svc!.events()).toHaveLength(1);
    expect(h.svc!.events()[0]!.from).toBe('2026-11-28');
    expect(readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'schedule')).toHaveLength(2);
    await h.dispose();
  });

  it('declare 非法：窗序颠倒 / 非法 kind → 整条拒，盘上无文件、无事件帧', async () => {
    const h = await boot();
    expect(h.svc!.declare({ from: '2026-11-27T10:00', until: '2026-11-27T09:00' })).toMatchObject({ ok: false, error: expect.stringContaining('窗序') });
    expect(h.svc!.declare({ from: '2026-11-27', until: '2026-11-30', kind: 'trip' })).toMatchObject({ ok: false });
    expect(fs.existsSync(scheduleFile(ROOT))).toBe(false);
    expect(readSystemEventsSince(ROOT, 0)).toEqual([]);
    await h.dispose();
  });

  it('门谓词：窗内 busy / 窗外不 busy；expectOnline=true 窗内 available（重叠窗独立取值）', async () => {
    const h = await boot();
    h.svc!.declare({ id: 't1', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false });
    h.svc!.declare({ id: 'w1', from: '2026-11-28', until: '2026-11-29', kind: 'work-away' });
    expect(h.svc!.isBusyAt(iso('2026-11-27T12:00:00+08:00'))).toBe(true);
    expect(h.svc!.isAvailableAt(iso('2026-11-27T12:00:00+08:00'))).toBe(false);
    expect(h.svc!.isAvailableAt(iso('2026-11-28T12:00:00+08:00'))).toBe(true);
    expect(h.svc!.isBusyAt(iso('2026-11-28T12:00:00+08:00'))).toBe(true);
    expect(h.svc!.isBusyAt(iso('2026-12-02T00:00:00+08:00'))).toBe(false);
    await h.dispose();
  });

  it('可达谓词 + schedule/changed：declare / clear 落盘后各 emit 一次；不可达窗内 isReachableAt=false、恢复点 = 窗 until', async () => {
    const h = await boot();
    const seen: number[] = [];
    h.ctx.on('schedule/changed', (p) => seen.push(p.events));
    const now = Date.now();
    const day = (off: number): string => new Date(now + off * 86_400_000).toISOString().slice(0, 10);
    h.svc!.declare({ id: 'fly', from: day(-1), until: day(1), kind: 'travel', expectReachable: false, note: '飞行' });
    expect(seen).toEqual([1]);
    expect(h.svc!.isReachableAt(now)).toBe(false);
    expect(h.svc!.unreachableWindowAt(now)!.event.id).toBe('fly');
    expect(h.svc!.unreachableWindowAt(now)!.untilMs).toBeGreaterThan(now);
    expect(h.svc!.view(now).gates.reachable).toBe(false);
    h.svc!.clear('fly');
    expect(seen).toEqual([1, 0]);
    expect(h.svc!.isReachableAt(now)).toBe(true);
    expect(h.svc!.unreachableWindowAt(now)).toBeUndefined();
    await h.dispose();
  });

  it('盘上恢复：重装服务行从 meta/schedule.json 读回事件与谓词', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(scheduleFile(ROOT), JSON.stringify({ version: 1, events: [
      { id: 't1', from: '2026-11-27', until: '2026-11-30', kind: 'travel', expectOnline: false, expectReachable: false },
    ] }), 'utf8');
    const ctx = new Context();
    const f = ctx.plugin(makeScheduleHostRow({ dataRoot: ROOT, timezone: TZ }));
    await f;
    const svc = ctx.get('schedule') as ScheduleService;
    expect(svc.events().map((e) => e.id)).toEqual(['t1']);
    expect(svc.isBusyAt(iso('2026-11-29T00:00:00+08:00'))).toBe(true);
    await f.dispose();
  });

  it('坏文件 fail-soft：清空 + 不抛（写口保证合法，坏 = 手编）', async () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(scheduleFile(ROOT), '{ not json', 'utf8');
    const ctx = new Context();
    const f = ctx.plugin(makeScheduleHostRow({ dataRoot: ROOT, timezone: TZ }));
    await f;
    expect((ctx.get('schedule') as ScheduleService).events()).toEqual([]);
    await f.dispose();
  });

  it('clear：按 id；latest = 当前进行中优先、否则 until 最晚；不存在 → 报错', async () => {
    const h = await boot();
    const past = h.svc!.declare({ id: 'old', from: '2020-01-01', until: '2020-01-03', kind: 'travel', expectOnline: false });
    const future = h.svc!.declare({ id: 'new', from: '2999-01-01', until: '2999-01-05', kind: 'travel', expectOnline: false });
    const nearer = h.svc!.declare({ id: 'near', from: '2998-01-01', until: '2998-01-02', kind: 'rest' });
    expect(past.ok && future.ok && nearer.ok).toBe(true);
    expect(h.svc!.clear('nope')).toMatchObject({ ok: false, error: expect.stringContaining('日程不存在') });
    expect(h.svc!.clear('latest')).toMatchObject({ ok: true, removed: { id: 'new' } }); // 无进行中 → until 最晚
    expect(h.svc!.clear('old')).toMatchObject({ ok: true, removed: { id: 'old' } });
    expect(h.svc!.events().map((e) => e.id)).toEqual(['near']);
    const evs = readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'schedule');
    expect(evs.map((e) => e.payload?.['op'])).toEqual(['declare', 'declare', 'declare', 'clear', 'clear']);
    expect(evs[3]!.payload).toMatchObject({ op: 'clear', id: 'new' });
    await h.dispose();
  });
});

describe('schedule-face（能力面贡献行）', () => {
  it('自报单工具 schedule（needPermission）+ GUIDELINES_SCHEDULE 段（gate toolsAny）', async () => {
    const h = await boot();
    expect(h.tool.name).toBe(SCHEDULE_TOOL);
    expect(h.tool.needPermission).toBe(true);
    expect(h.tool.allowWhen).toEqual({ arg: 'action', values: ['status'] }); // 读面免卡（壳侧合成 risk）
    expect((h.tool.parameters as { properties: Record<string, { enum?: string[] }>; required: string[] }).properties.action.enum).toEqual(['declare', 'clear', 'status']);
    expect(h.sections.map((s) => s.name)).toEqual(['GUIDELINES_SCHEDULE']);
    expect(h.sections[0]!.gate).toEqual({ toolsAny: [SCHEDULE_TOOL] });
    expect(h.sections[0]!.promise).toBe(true);
    await h.dispose();
  });

  it('executor：declare 回执带 summary；status 带门效果；clear latest；服务缺席 = 报未装配', async () => {
    const h = await boot();
    // 窗取相对今天的 ±3 天（确定性：此刻恒在窗内）
    const day = (off: number): string => new Date(Date.now() + off * 86_400_000).toISOString().slice(0, 10);
    const d = await h.exec(h.ctx, { action: 'declare', from: day(-3), until: day(3), kind: 'travel', expectOnline: false, note: '在呼市' }, { agentId: 'a1' });
    expect(d).toMatchObject({ ok: true, result: { replaced: false, total: 1, summary: '差旅 ' + day(-3) + '~' + day(3) + ' 在呼市（机器关·人可达）' } });
    const s = await h.exec(h.ctx, { action: 'status' }, {});
    expect(s.ok).toBe(true);
    const res = s.result as { events: Array<{ ongoing: boolean; fromMs: number; summary: string }>; gates: { available: boolean; busy: boolean; reachable: boolean } };
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({ ongoing: true, summary: '差旅 ' + day(-3) + '~' + day(3) + ' 在呼市（机器关·人可达）' });
    expect(res.gates).toEqual({ available: false, busy: true, reachable: true }); // 此刻在 expectOnline=false 窗内；expectReachable 缺省 true
    const c = await h.exec(h.ctx, { action: 'clear', id: 'latest' }, {});
    expect(c).toMatchObject({ ok: true, result: { remaining: 0 } });
    const bad = await h.exec(h.ctx, { action: 'clear' }, {});
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('clear 需要 id') });
    const unknown = await h.exec(h.ctx, { action: 'zap' }, {});
    expect(unknown).toMatchObject({ ok: false, error: expect.stringContaining('未知 action') });
    await h.dispose();
    const h2 = await boot({ service: false });
    expect(await h2.exec(h2.ctx, { action: 'status' }, {})).toMatchObject({ ok: false, error: expect.stringContaining('未装配') });
  });
});
