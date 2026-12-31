// ============================================================
// monitor-face.test.ts —— monitor/snapshot 数据面
// 覆盖：host/system/shell 三态、probe 失配降级、锁残留 down、spawning degraded、
// 服务子项（web-server / inbound / net / mcp / jobs）、系统事件尾读、
// 快照缓存单飞、RPC 注册。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import {
  collectMonitorSnapshot,
  registerMonitorFace,
  resetMonitorFaceStateForTests,
  type MonitorSnapshot,
} from '../src/monitor-face.ts';

const ROOT = path.resolve('sandbox/test-monitor-face-' + process.pid);
const DATA_ROOT = path.join(ROOT, 'data');
const REPO_ROOT = path.join(ROOT, 'repo');
const NOW = Date.now();

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf-8');
}

function writeLock(agentId: string, info: Record<string, unknown>, mtimeMs = NOW): void {
  const file = path.join(DATA_ROOT, 'agents', agentId, 'activation.lock');
  write(file, JSON.stringify(info));
  const at = new Date(mtimeMs);
  fs.utimesSync(file, at, at);
}

function seed(): void {
  fs.rmSync(ROOT, { recursive: true, force: true });
  // 宿主事实 + 基座版本
  write(path.join(DATA_ROOT, '.runtime', 'host-facts.json'), JSON.stringify({
    pid: process.pid, port: 3830, bootAt: new Date(NOW - 120_000).toISOString(),
  }));
  write(path.join(DATA_ROOT, 'profile', 'host.yml'), '# ac-base-version: 12\n');
  write(path.join(DATA_ROOT, 'profile', 'shell.yml'), '# ac-base-version: 20\n');
  // supervisor 双证据（锁 pid 活 + 心跳 mtime 新鲜）
  write(path.join(REPO_ROOT, '.runtime'), JSON.stringify({ pid: process.pid }));
  const hb = path.join(DATA_ROOT, '.runtime', 'system-heartbeat');
  write(hb, new Date(NOW - 30_000).toISOString() + '\n');
  const hbAt = new Date(NOW);
  fs.utimesSync(hb, hbAt, hbAt);
  // 活壳 alpha
  write(path.join(DATA_ROOT, 'agents', 'alpha', 'agent.json'), JSON.stringify({ name: 'Alpha' }));
  write(path.join(DATA_ROOT, 'agents', 'alpha', 'boot-graph.json'), JSON.stringify({ rows: ['a', 'b', 'c'], at: 'T' }));
  writeLock('alpha', {
    pid: process.pid, bootId: 'boot-a',
    acquiredAt: new Date(NOW - 60_000).toISOString(), transportHint: 'pipe://alpha',
  });
  // 锁残留 stale（pid 不存在）
  writeLock('stale', {
    pid: 999_999, bootId: 'boot-s',
    acquiredAt: new Date(NOW - 60_000).toISOString(), transportHint: 'pipe://stale',
  });
  // 系统事件
  write(path.join(DATA_ROOT, 'meta', 'system-events.jsonl'), [
    JSON.stringify({ seq: 1, ts: NOW - 1000, kind: 'host-boot', payload: { pid: 123 } }),
    JSON.stringify({ seq: 2, ts: NOW - 500, kind: 'shell-start', agentId: 'alpha', payload: { pid: process.pid } }),
    'not-json-line',
  ].join('\n') + '\n');
}

function stubCtx(): Context {
  return {
    get: (key: string) => {
      if (key === 'webServer') return { listConnections: () => [{ connId: 'c1' }, { connId: 'c2' }] };
      if (key === 'inbound') return { status: () => [{ id: 'webui', adapter: 'webui', pending: 0 }] };
      return undefined;
    },
  } as unknown as Context;
}

const probeOk = async (lock: { bootId: string; pid: number }) => ({
  bootId: lock.bootId,
  pid: lock.pid,
  node: 'v22.18.0',
  uptimeSeconds: 61,
  memory: { rssMb: 42.5, heapUsedMb: 10, heapTotalMb: 20 },
  cpu: { userMs: 100, systemMs: 50 },
  detail: {
    net: { online: true, interfaces: ['eth0'], since: NOW },
    mcp: [
      { name: 'fs', enabled: true, connected: true, toolCount: 2 },
      { name: 'lazy', enabled: true, connected: false },
      { name: 'off', enabled: false, connected: false },
    ],
    jobs: { running: 1, total: 2 },
  },
});

let probeCalls = 0;

function depsWithPort() {
  return {
    dataRoot: DATA_ROOT,
    repoRoot: REPO_ROOT,
    shellPort: () => ({
      spawningIds: () => ['beta'],
      handles: () => new Map([
        ['alpha', { isBroken: () => false, superviseEvents: [{ type: 'adopted' }, { type: 'adopted' }] }],
      ]),
    }) as never,
  };
}

beforeEach(() => {
  resetMonitorFaceStateForTests();
  seed();
  probeCalls = 0;
});

afterEach(() => {
  resetMonitorFaceStateForTests();
});

describe('monitor/snapshot 采集', () => {
  it('宿主 / supervisor / 活壳 / 锁残留 / 拉起中 / 挂载服务 / 事件全景', async () => {
    const snap: MonitorSnapshot = await collectMonitorSnapshot(stubCtx(), depsWithPort(), {
      now: () => NOW, cacheTtlMs: 0,
      probeShell: async (lock) => { probeCalls += 1; return probeOk(lock); },
    });
    const byId = new Map(snap.items.map((i) => [i.id, i]));
    expect(byId.has('host')).toBe(true);
    expect(byId.get('host')).toMatchObject({
      kind: 'host', status: 'up', pid: process.pid,
      detail: { port: 3830, connections: 2, baseVersion: { host: 12, shell: 20 } },
    });
    expect(byId.get('host')!.memory!.rssMb).toBeGreaterThan(0);
    expect(byId.get('system')).toMatchObject({
      kind: 'system', status: 'up', pid: process.pid,
      detail: { mode: 'supervised', lockPresent: true, lockPidAlive: true, heartbeatFresh: true },
    });

    const alpha = byId.get('shell:alpha')!;
    expect(alpha).toMatchObject({
      kind: 'shell', label: 'Alpha · alpha', status: 'up', pid: process.pid,
      memory: { rssMb: 42.5, heapUsedMb: 10, heapTotalMb: 20 },
      detail: { bootId: 'boot-a', probe: 'ok', rowsLoaded: 3, adoptedCount: 2, node: 'v22.18.0' },
    });
    expect(alpha.uptimeMs).toBe(60_000);
    expect(alpha.heartbeatAgeMs).toBe(0);

    // 锁残留 = down，且不 probe
    expect(byId.get('shell:stale')).toMatchObject({ status: 'down' });
    expect(byId.get('shell:stale')!.error).toMatch(/activation\.lock 残留/);
    // 拉起中（无锁）= degraded
    expect(byId.get('shell:beta')).toMatchObject({
      status: 'degraded', detail: { phase: 'spawning' },
    });
    expect(byId.get('shell:beta')!.error).toMatch(/拉起中/);

    // 挂载服务
    expect(byId.get('service:web-server')).toMatchObject({ kind: 'service', parent: 'host', status: 'up', detail: { port: 3830, connections: 2 } });
    expect(byId.get('service:inbound:webui')).toMatchObject({ parent: 'host', status: 'up', detail: { adapter: 'webui' } });
    expect(byId.get('service:net:alpha')).toMatchObject({ parent: 'shell:alpha', status: 'up', detail: { online: true } });
    expect(byId.get('service:jobs:alpha')).toMatchObject({ parent: 'shell:alpha', status: 'up', detail: { running: 1, total: 2 } });
    expect(byId.get('service:mcp:alpha:fs')).toMatchObject({ status: 'up', detail: { connected: true, toolCount: 2 } });
    expect(byId.get('service:mcp:alpha:lazy')).toMatchObject({ status: 'off' });
    expect(byId.get('service:mcp:alpha:off')).toMatchObject({ status: 'off' });

    // summary 与 items 一致
    expect(snap.summary.total).toBe(snap.items.length);
    expect(snap.summary.up + snap.summary.degraded + snap.summary.down + snap.summary.off).toBe(snap.items.length);
    expect(snap.summary.down).toBe(1); // stale

    // 事件尾读（坏行跳过；人读句渲染）
    expect(snap.events.map((e) => e.kind)).toEqual(['host-boot', 'shell-start']);
    expect(snap.events[0]!.text).toMatch(/宿主重启完成/);
    expect(snap.events[1]!.agentId).toBe('alpha');
    expect(probeCalls).toBe(1); // 只探测活 pid 的 alpha（stale 不探）
  });

  it('probe 无应答 / bootId 失配 → 活壳降级但保留锁信息', async () => {
    const failed = await collectMonitorSnapshot(stubCtx(), depsWithPort(), {
      now: () => NOW, cacheTtlMs: 0,
      probeShell: async () => { throw new Error('timeout'); },
    });
    const alpha1 = failed.items.find((i) => i.id === 'shell:alpha')!;
    expect(alpha1.status).toBe('degraded');
    expect(alpha1.error).toMatch(/控制通道无应答.*timeout/);
    expect(alpha1.detail).toMatchObject({ probe: 'failed', probeError: 'timeout' });
    // 无 probe.detail → 无壳侧服务子项
    expect(failed.items.some((i) => i.id.startsWith('service:net:alpha'))).toBe(false);

    const mismatch = await collectMonitorSnapshot(stubCtx(), depsWithPort(), {
      now: () => NOW, cacheTtlMs: 0,
      probeShell: async (lock) => ({ bootId: 'other', pid: lock.pid }),
    });
    const alpha2 = mismatch.items.find((i) => i.id === 'shell:alpha')!;
    expect(alpha2.status).toBe('degraded');
    expect(alpha2.detail).toMatchObject({ probe: 'failed', probeError: 'bootId 不匹配' });
  });

  it('supervisor 缺席 → off；仅一项证据 → degraded', async () => {
    fs.rmSync(path.join(REPO_ROOT, '.runtime'));
    fs.rmSync(path.join(DATA_ROOT, '.runtime', 'system-heartbeat'));
    const off = await collectMonitorSnapshot(stubCtx(), depsWithPort(), {
      now: () => NOW + 1000, cacheTtlMs: 0, probeShell: probeOk,
    });
    expect(off.items.find((i) => i.id === 'system')!.status).toBe('off');

    // 仅心跳在场（无锁）→ degraded
    const hb = path.join(DATA_ROOT, '.runtime', 'system-heartbeat');
    write(hb, new Date(NOW).toISOString() + '\n');
    const at = new Date(NOW + 1000);
    fs.utimesSync(hb, at, at);
    const degraded = await collectMonitorSnapshot(stubCtx(), depsWithPort(), {
      now: () => NOW + 1000, cacheTtlMs: 0, probeShell: probeOk,
    });
    const sys = degraded.items.find((i) => i.id === 'system')!;
    expect(sys.status).toBe('degraded');
    expect(sys.error).toMatch(/证据不全/);
  });

  it('熔断壳 → down；锁心跳超时 → degraded', async () => {
    writeLock('alpha', {
      pid: process.pid, bootId: 'boot-a',
      acquiredAt: new Date(NOW - 60_000).toISOString(), transportHint: 'pipe://alpha',
    }, NOW - 200_000); // 租约超限
    const snap = await collectMonitorSnapshot(stubCtx(), {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
      shellPort: () => ({
        spawningIds: () => [],
        handles: () => new Map([['alpha', { isBroken: () => true, superviseEvents: [] }]]),
      }) as never,
    }, { now: () => NOW, cacheTtlMs: 0, probeShell: probeOk });
    const alpha = snap.items.find((i) => i.id === 'shell:alpha')!;
    expect(alpha.status).toBe('down');
    expect(alpha.error).toMatch(/熔断/);
  });

  it('host 事实与 webServer 单拍只读一次（service:web-server 派生自 host detail）', async () => {
    let webServerGets = 0;
    const ctx = {
      get: (key: string) => {
        if (key === 'webServer') { webServerGets += 1; return { listConnections: () => [] }; }
        return undefined;
      },
    } as unknown as Context;
    const snap = await collectMonitorSnapshot(ctx, depsWithPort(), { now: () => NOW, cacheTtlMs: 0, probeShell: probeOk });
    expect(webServerGets).toBe(1);
    expect(snap.items.find((i) => i.id === 'service:web-server')?.detail).toEqual({ port: 3830, connections: 0 });
  });

  it('CPU 增量记忆随壳离场清理：回场重新起算（首拍缺省，不算跨代大增量）', async () => {
    let cpuMs = 100;
    const probe = async (lock: { bootId: string; pid: number }) => ({ ...await probeOk(lock), cpu: { userMs: cpuMs, systemMs: 0 } });
    const base = { cacheTtlMs: 0, probeShell: probe };
    const noShell = {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
      shellPort: () => ({ spawningIds: () => [], handles: () => new Map() }) as never,
    };
    await collectMonitorSnapshot(stubCtx(), depsWithPort(), { ...base, now: () => NOW });
    cpuMs = 200;
    const second = await collectMonitorSnapshot(stubCtx(), depsWithPort(), { ...base, now: () => NOW + 1000 });
    expect(second.items.find((i) => i.id === 'shell:alpha')!.cpuPercent).toBe(10);
    // 离场一拍（锁释放、无拉起 / 无 handle）→ 增量记忆应随之清掉
    fs.rmSync(path.join(DATA_ROOT, 'agents', 'alpha', 'activation.lock'), { force: true });
    await collectMonitorSnapshot(stubCtx(), noShell, { ...base, now: () => NOW + 2000 });
    // 回场：跨代 CPU 累计跳变——记忆已清则首拍缺省
    writeLock('alpha', {
      pid: process.pid, bootId: 'boot-a2',
      acquiredAt: new Date(NOW).toISOString(), transportHint: 'pipe://alpha',
    });
    cpuMs = 5_000_000;
    const back = await collectMonitorSnapshot(stubCtx(), depsWithPort(), { ...base, now: () => NOW + 3000 });
    expect(back.items.find((i) => i.id === 'shell:alpha')!.cpuPercent).toBeUndefined();
  });

  it('快照缓存单飞：TTL 内复用，过期重采', async () => {
    let now = NOW;
    let calls = 0;
    const opts = { now: () => now, cacheTtlMs: 500, probeShell: async (lock: { bootId: string; pid: number }) => { calls += 1; return probeOk(lock); } };
    const a = await collectMonitorSnapshot(stubCtx(), depsWithPort(), opts);
    const b = await collectMonitorSnapshot(stubCtx(), depsWithPort(), opts);
    expect(b).toBe(a);
    expect(calls).toBe(1);
    now += 800;
    const c = await collectMonitorSnapshot(stubCtx(), depsWithPort(), opts);
    expect(c).not.toBe(a);
    expect(calls).toBe(2);
  });

  it('RPC 注册：monitor/snapshot 可调', async () => {
    const handlers = new Map<string, (p: unknown) => unknown>();
    registerMonitorFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, stubCtx(), {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
      shellPort: () => ({ spawningIds: () => [], handles: () => new Map() }) as never,
    });
    expect(typeof handlers.get('monitor/snapshot')).toBe('function');
    const snap = await handlers.get('monitor/snapshot')!({}) as MonitorSnapshot;
    expect(snap.dataRoot).toBe(path.resolve(DATA_ROOT));
    expect(snap.items.some((i) => i.id === 'host')).toBe(true);
  });

  it('RPC 注册：monitor/alerts 只读统计（行在场 → available:true + 统计；行缺席 → available:false）', async () => {
    const handlers = new Map<string, (p: unknown) => unknown>();
    registerMonitorFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, stubCtx(), {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
    });
    expect(typeof handlers.get('monitor/alerts')).toBe('function');
    expect(handlers.get('monitor/alerts')!({})).toMatchObject({ available: false });

    const statsCtx = {
      get: (key: string) => (key === 'alerts'
        ? { stats: () => ({ open: { count: 1 }, last_24h: { events: 2 } }) }
        : undefined),
    } as unknown as Context;
    registerMonitorFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, statsCtx, {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
    });
    expect(handlers.get('monitor/alerts')!({})).toMatchObject({
      available: true, open: { count: 1 }, last_24h: { events: 2 },
    });

    const badCtx = {
      get: (key: string) => (key === 'alerts' ? { stats: () => { throw new Error('boom'); } } : undefined),
    } as unknown as Context;
    registerMonitorFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, badCtx, {
      dataRoot: DATA_ROOT, repoRoot: REPO_ROOT,
    });
    expect(handlers.get('monitor/alerts')!({})).toMatchObject({ available: false, error: 'boom' });
  });
});
