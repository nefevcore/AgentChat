// ============================================================
// monitor-face.ts —— 进程监控面宿主 RPC（monitor/snapshot）
//
// 只读运行时观测面：host / system(supervisor) / 每 Agent 的 shell 进程 /
// 挂载服务（web-server · 入站通道 · 壳侧 net-monitor / mcp / jobs）+
// 系统事件尾部。口径：
//   · 绝不拉起壳——壳探测只连盘上活锁的 transportHint（manage 通道 probe 帧）；
//   · OS 无关——壳内存 / CPU 由壳进程 probe 自报（process.memoryUsage / cpuUsage）；
//   · 短缓存 + 单飞——多客户端轮询不放大探测；
//   · 摘除行 = 面板不可用（前端就地报错），不动宿主 / 壳功能。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@agentchat/cordis';
import { agentDir } from 'ac-agents-core';
import { LOCK_DEADLINE_MS, manageRoundTrip, readActivationLock, type ActivationLockInfo } from 'ac-envelope-core';
import { probeSystemAlive, runtimeLockPath, systemHeartbeatPath } from 'ac-supervisor-core';
import { renderSystemEvent, type SystemEvent } from 'ac-system-events';
import type { ShellAdminPort } from './face-shell.ts';

export type MonitorStatus = 'up' | 'degraded' | 'down' | 'off';
export type MonitorItemKind = 'host' | 'system' | 'shell' | 'service';

export interface MonitorMemory {
  rssMb?: number;
  heapUsedMb?: number;
  heapTotalMb?: number;
}

export interface MonitorItem {
  id: string;
  kind: MonitorItemKind;
  label: string;
  status: MonitorStatus;
  /** 挂载服务归属的进程 id（'host' | 'shell:<agentId>'） */
  parent?: string;
  pid?: number;
  startedAt?: string;
  uptimeMs?: number;
  heartbeatAt?: string;
  heartbeatAgeMs?: number;
  memory?: MonitorMemory;
  cpuPercent?: number;
  detail?: Record<string, unknown>;
  error?: string;
}

export interface MonitorEvent {
  seq: number;
  ts: number;
  kind: string;
  agentId?: string;
  /** 人读句（ac-system-events renderSystemEvent） */
  text: string;
}

export interface MonitorSummary {
  total: number;
  up: number;
  degraded: number;
  down: number;
  off: number;
}

export interface MonitorSnapshot {
  generatedAt: string;
  dataRoot: string;
  summary: MonitorSummary;
  items: MonitorItem[];
  events: MonitorEvent[];
}

export interface MonitorDeps {
  dataRoot: string;
  repoRoot?: string;
  shellPort?: () => ShellAdminPort | null;
  /** 宿主重启入口（apps/host boot 注入——面板 host 重启走 graceful exit 42） */
  requestHostRestart?: () => void;
}

export interface MonitorCollectOptions {
  now?: () => number;
  /** 壳探测注入口（测试替身；缺省 = manage 通道 probe 帧） */
  probeShell?: (lock: ActivationLockInfo) => Promise<unknown>;
  /** 快照缓存 TTL（ms；缺省 600，0 = 关闭——测试用） */
  cacheTtlMs?: number;
  /** 探针超时（ms；缺省 700） */
  probeTimeoutMs?: number;
}

export interface MonitorWebFace {
  registerRpc(method: string, handler: (params: unknown) => unknown): void;
}

const MB = 1048576;
/** 单次快照最多返回的系统事件条数 */
const EVENTS_LIMIT = 40;
/** 事件文件尾读窗（字节） */
const EVENTS_TAIL_BYTES = 64 * 1024;
/** 默认快照缓存（ms） */
const DEFAULT_CACHE_TTL_MS = 600;
/** 单壳 probe 超时（ms） */
const DEFAULT_PROBE_TIMEOUT_MS = 700;

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
  } catch {
    return undefined;
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mbOf(bytes: number): number {
  return round1(bytes / MB);
}

function memoryOf(mem: { rss?: number; heapUsed?: number; heapTotal?: number }): MonitorMemory {
  const out: MonitorMemory = {};
  if (typeof mem.rss === 'number') out.rssMb = mbOf(mem.rss);
  if (typeof mem.heapUsed === 'number') out.heapUsedMb = mbOf(mem.heapUsed);
  if (typeof mem.heapTotal === 'number') out.heapTotalMb = mbOf(mem.heapTotal);
  return out;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseVersionOf(file: string): number | undefined {
  try {
    const m = /# ac-base-version:\s*(\d+)/.exec(fs.readFileSync(file, 'utf-8').slice(0, 256));
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** 仓库根解析：deps 显式 > AGENTCHAT_VERSION_JSON（bundle 形态）> 包相对缺省 */
export function monitorRepoRoot(deps: Pick<MonitorDeps, 'repoRoot'>): string {
  if (deps.repoRoot !== undefined) return deps.repoRoot;
  const anchor = process.env.AGENTCHAT_VERSION_JSON ?? fileURLToPath(new URL('../../../package.json', import.meta.url));
  return path.dirname(anchor);
}

// ---- CPU 增量采样（跨快照记忆：首拍缺省，其后报占比）----

interface CpuSample {
  cpuMs: number;
  at: number;
}

const cpuPrev = new Map<string, CpuSample>();

function cpuPercentOf(id: string, cpuMs: number, now: number): number | undefined {
  const prev = cpuPrev.get(id);
  cpuPrev.set(id, { cpuMs, at: now });
  if (prev === undefined) return undefined;
  const dt = now - prev.at;
  const dc = cpuMs - prev.cpuMs;
  if (dt <= 0 || dc < 0) return undefined;
  return round1((dc / dt) * 100);
}

/** 进程已死 / 无样本 → 清增量记忆（下拍重新起算，避免跨代大增量） */
function resetCpuSample(id: string): void {
  cpuPrev.delete(id);
}

/** 本拍不在清单的 shell 清增量记忆——壳正常退出后不再进 collectShells，probe 失败分支够不着它（cr-2139） */
function pruneCpuSamples(liveIds: ReadonlySet<string>): void {
  for (const id of cpuPrev.keys()) {
    if (id.startsWith('shell:') && !liveIds.has(id)) cpuPrev.delete(id);
  }
}

// ---- host ----

function collectHost(ctx: Context, deps: MonitorDeps, now: number): MonitorItem {
  const dataRoot = path.resolve(deps.dataRoot);
  const facts = readJson(path.join(dataRoot, '.runtime', 'host-facts.json')) as { pid?: unknown; port?: unknown; bootAt?: unknown } | undefined;
  const factsPid = facts?.pid;
  const factsPort = facts?.port;
  const factsBootAt = facts?.bootAt;
  const samePid = typeof factsPid === 'number' && factsPid === process.pid;
  const bootAt = samePid && typeof factsBootAt === 'string' && !Number.isNaN(Date.parse(factsBootAt))
    ? factsBootAt
    : new Date(now - process.uptime() * 1000).toISOString();
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const cpuMs = (cpu.user + cpu.system) / 1000;
  const webServer = ctx.get('webServer', false) as { listConnections?: () => unknown[] } | undefined;
  let connections: number | undefined;
  if (typeof webServer?.listConnections === 'function') {
    try { connections = webServer.listConnections().length; } catch { /* 观测失败不击穿 */ }
  }
  const port = samePid && typeof factsPort === 'number' ? factsPort : undefined;
  const item: MonitorItem = {
    id: 'host',
    kind: 'host',
    label: '宿主 · host',
    status: 'up',
    pid: process.pid,
    startedAt: bootAt,
    uptimeMs: Math.max(0, now - Date.parse(bootAt)),
    memory: memoryOf(mem),
    detail: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ...(port !== undefined ? { port } : {}),
      ...(connections !== undefined ? { connections } : {}),
      dataRoot,
      baseVersion: {
        host: baseVersionOf(path.join(dataRoot, 'profile', 'host.yml')),
        shell: baseVersionOf(path.join(dataRoot, 'profile', 'shell.yml')),
      },
    },
  };
  const cpuPercent = cpuPercentOf('host', cpuMs, now);
  if (cpuPercent !== undefined) item.cpuPercent = cpuPercent;
  return item;
}

// ---- system（supervisor：双证据存活）----

function collectSystem(repoRoot: string, dataRoot: string, now: number): MonitorItem {
  const lockFile = runtimeLockPath(repoRoot);
  const probe = probeSystemAlive(lockFile, dataRoot, now);
  let pid: number | undefined;
  const lockRaw = readJson(lockFile) as { pid?: unknown } | undefined;
  if (typeof lockRaw?.pid === 'number' && Number.isInteger(lockRaw.pid) && lockRaw.pid > 0) pid = lockRaw.pid;
  const hbFile = systemHeartbeatPath(dataRoot);
  let heartbeatAt: string | undefined;
  let heartbeatAgeMs: number | undefined;
  let startedAt: string | undefined;
  try {
    const st = fs.statSync(hbFile);
    heartbeatAt = new Date(st.mtimeMs).toISOString();
    heartbeatAgeMs = Math.max(0, now - st.mtimeMs);
  } catch { /* 心跳文件缺席 */ }
  try {
    const first = fs.readFileSync(hbFile, 'utf-8').split('\n')[0]?.trim() ?? '';
    if (first !== '' && !Number.isNaN(Date.parse(first))) startedAt = new Date(first).toISOString();
  } catch { /* 同上 */ }
  const status: MonitorStatus = probe.alive ? 'up' : (probe.lockPresent || probe.heartbeatFresh ? 'degraded' : 'off');
  const item: MonitorItem = {
    id: 'system',
    kind: 'system',
    label: '进程监护 · supervisor',
    status,
    ...(pid !== undefined ? { pid } : {}),
    ...(startedAt !== undefined ? { startedAt, uptimeMs: Math.max(0, now - Date.parse(startedAt)) } : {}),
    ...(heartbeatAt !== undefined ? { heartbeatAt, heartbeatAgeMs } : {}),
    detail: {
      mode: probe.alive ? 'supervised' : 'standalone',
      lockPresent: probe.lockPresent,
      lockPidAlive: probe.lockPidAlive,
      heartbeatFresh: probe.heartbeatFresh,
    },
  };
  if (status === 'degraded') item.error = 'system 存活证据不全（锁 pid / 心跳 mtime 仅一项在场）';
  return item;
}

// ---- shells ----

interface ShellHandleProbe {
  isBroken?: () => boolean;
  superviseEvents?: Array<Record<string, unknown>>;
}

interface ShellPortProbe {
  handles?: () => Map<string, ShellHandleProbe>;
  spawningIds?: () => string[];
}

interface ShellProbeOk {
  ok: true;
  memory?: MonitorMemory;
  cpuMs?: number;
  uptimeSeconds?: number;
  node?: string;
  net?: Record<string, unknown>;
  mcp?: Array<Record<string, unknown>>;
  jobs?: { running?: number; total?: number };
}

interface ShellProbeFail {
  ok: false;
  reason: string;
}

function parseShellProbe(reply: unknown, lock: ActivationLockInfo): ShellProbeOk | ShellProbeFail {
  if (reply === null || typeof reply !== 'object') return { ok: false, reason: '非法响应' };
  const r = reply as Record<string, unknown>;
  if (typeof r.bootId === 'string' && r.bootId !== lock.bootId) return { ok: false, reason: 'bootId 不匹配' };
  if (typeof r.pid === 'number' && r.pid !== lock.pid) return { ok: false, reason: 'pid 不匹配' };
  const out: ShellProbeOk = { ok: true };
  if (r.memory !== null && typeof r.memory === 'object') {
    const m = r.memory as Record<string, unknown>;
    const memory: MonitorMemory = {};
    if (typeof m.rssMb === 'number') memory.rssMb = m.rssMb;
    if (typeof m.heapUsedMb === 'number') memory.heapUsedMb = m.heapUsedMb;
    if (typeof m.heapTotalMb === 'number') memory.heapTotalMb = m.heapTotalMb;
    if (Object.keys(memory).length > 0) out.memory = memory;
  }
  if (r.cpu !== null && typeof r.cpu === 'object') {
    const c = r.cpu as Record<string, unknown>;
    if (typeof c.userMs === 'number' || typeof c.systemMs === 'number') {
      out.cpuMs = (typeof c.userMs === 'number' ? c.userMs : 0) + (typeof c.systemMs === 'number' ? c.systemMs : 0);
    }
  }
  if (typeof r.uptimeSeconds === 'number') out.uptimeSeconds = r.uptimeSeconds;
  if (typeof r.node === 'string') out.node = r.node;
  if (r.detail !== null && typeof r.detail === 'object') {
    const d = r.detail as Record<string, unknown>;
    if (d.net !== null && typeof d.net === 'object') out.net = d.net as Record<string, unknown>;
    if (Array.isArray(d.mcp)) {
      out.mcp = (d.mcp as unknown[]).filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object');
    }
    if (d.jobs !== null && typeof d.jobs === 'object') {
      const j = d.jobs as Record<string, unknown>;
      out.jobs = {
        ...(typeof j.running === 'number' ? { running: j.running } : {}),
        ...(typeof j.total === 'number' ? { total: j.total } : {}),
      };
    }
  }
  return out;
}

function agentDisplayOf(agentDir: string, agentId: string): string {
  const doc = readJson(path.join(agentDir, 'agent.json')) as { name?: unknown } | undefined;
  const name = typeof doc?.name === 'string' && doc.name.trim() !== '' ? doc.name.trim() : agentId;
  return name === agentId ? agentId : name + ' · ' + agentId;
}

async function collectShells(
  deps: MonitorDeps,
  now: number,
  probeShell: (lock: ActivationLockInfo) => Promise<unknown>,
): Promise<MonitorItem[]> {
  const dataRoot = path.resolve(deps.dataRoot);
  const port = (deps.shellPort?.() ?? null) as unknown as ShellPortProbe | null;
  const spawning = new Set(port?.spawningIds?.() ?? []);
  let handles = new Map<string, ShellHandleProbe>();
  try { handles = port?.handles?.() ?? new Map(); } catch { /* 端口观测失败 → 按盘上锁 */ }
  const ids = new Set<string>();
  let dirs: fs.Dirent[] = [];
  try { dirs = fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true }); } catch { /* 无 agents 域 */ }
  for (const d of dirs) if (d.isDirectory()) ids.add(d.name);
  for (const id of spawning) ids.add(id);
  for (const id of handles.keys()) ids.add(id);

  const items: MonitorItem[] = [];
  await Promise.all([...ids].sort().map(async (agentId) => {
    const agentDir = path.join(dataRoot, 'agents', agentId);
    const lock = readActivationLock(agentDir);
    const handle = handles.get(agentId);
    const broken = handle?.isBroken?.() === true;
    const isSpawning = spawning.has(agentId);
    if (lock === null && !isSpawning && !broken) return; // 未运行壳静默不列（避免全量名册噪声）
    const label = agentDisplayOf(agentDir, agentId);
    const bootGraph = readJson(path.join(agentDir, 'boot-graph.json')) as { rows?: unknown; at?: unknown } | undefined;
    const progress = readJson(path.join(agentDir, 'boot-progress.json')) as { pluginLoadFailures?: unknown; writtenAt?: unknown } | undefined;
    const rowsLoaded = Array.isArray(bootGraph?.rows) ? bootGraph.rows.length : undefined;
    const failures = Array.isArray(progress?.pluginLoadFailures) ? progress.pluginLoadFailures : [];
    const adoptedCount = (handle?.superviseEvents ?? []).filter((e) => e.type === 'adopted').length;

    if (lock === null) {
      const item: MonitorItem = {
        id: 'shell:' + agentId,
        kind: 'shell',
        label,
        status: broken ? 'down' : 'degraded',
        error: broken ? '连续崩溃熔断（宿主已停止自动拉起）' : '壳拉起中（spawn → boot.ready）',
        detail: {
          agentId,
          phase: broken ? 'broken' : 'spawning',
          ...(rowsLoaded !== undefined ? { rowsLoaded } : {}),
          ...(failures.length > 0 ? { loadFailures: failures } : {}),
        },
      };
      items.push(item);
      return;
    }

    let lockMtimeMs: number | undefined;
    try { lockMtimeMs = fs.statSync(path.join(agentDir, 'activation.lock')).mtimeMs; } catch { /* 释放竞态 */ }
    const alive = pidAlive(lock.pid);
    const heartbeatAgeMs = lockMtimeMs !== undefined ? Math.max(0, now - lockMtimeMs) : undefined;
    const leaseFresh = heartbeatAgeMs !== undefined && heartbeatAgeMs <= LOCK_DEADLINE_MS;
    let status: MonitorStatus = alive ? (leaseFresh ? 'up' : 'degraded') : 'down';
    let error: string | undefined;
    if (!alive) error = 'activation.lock 残留：pid ' + lock.pid + ' 已不在本机';
    else if (!leaseFresh) error = '锁心跳超时（' + Math.round((heartbeatAgeMs ?? 0) / 1000) + 's 未 touch）';
    if (broken) {
      status = 'down';
      error = '连续崩溃熔断（宿主已停止自动拉起）';
    } else if (failures.length > 0 && status === 'up') {
      status = 'degraded';
      error = '插件装载失败 ' + failures.length + ' 项';
    }

    let probe: ShellProbeOk | ShellProbeFail = { ok: false, reason: '进程不存活' };
    if (alive) {
      try {
        probe = parseShellProbe(await probeShell(lock), lock);
      } catch (err) {
        probe = { ok: false, reason: errMessage(err) };
      }
    }
    if (alive && !probe.ok) {
      resetCpuSample('shell:' + agentId);
      if (status === 'up') {
        status = 'degraded';
        error = '控制通道无应答：' + probe.reason;
      }
    }
    const acquiredMs = Date.parse(lock.acquiredAt);
    const uptimeMs = !Number.isNaN(acquiredMs)
      ? Math.max(0, now - acquiredMs)
      : (probe.ok && probe.uptimeSeconds !== undefined ? probe.uptimeSeconds * 1000 : undefined);
    const item: MonitorItem = {
      id: 'shell:' + agentId,
      kind: 'shell',
      label,
      status,
      pid: lock.pid,
      ...(Number.isNaN(acquiredMs) ? {} : { startedAt: new Date(acquiredMs).toISOString() }),
      ...(uptimeMs !== undefined ? { uptimeMs } : {}),
      ...(lockMtimeMs !== undefined
        ? { heartbeatAt: new Date(lockMtimeMs).toISOString(), heartbeatAgeMs }
        : {}),
      ...(probe.ok && probe.memory !== undefined ? { memory: probe.memory } : {}),
      ...(error !== undefined ? { error } : {}),
      detail: {
        agentId,
        bootId: lock.bootId,
        ...(probe.ok ? { probe: 'ok' } : { probe: 'failed', probeError: probe.reason }),
        ...(rowsLoaded !== undefined ? { rowsLoaded } : {}),
        ...(failures.length > 0 ? { loadFailures: failures } : {}),
        ...(adoptedCount > 0 ? { adoptedCount } : {}),
        ...(probe.ok && probe.node !== undefined ? { node: probe.node } : {}),
        ...(probe.ok && probe.net !== undefined ? { net: probe.net } : {}),
        ...(probe.ok && probe.jobs !== undefined ? { jobs: probe.jobs } : {}),
        ...(probe.ok && probe.mcp !== undefined ? { mcp: probe.mcp } : {}),
      },
    };
    if (probe.ok && probe.cpuMs !== undefined) {
      const pct = cpuPercentOf('shell:' + agentId, probe.cpuMs, now);
      if (pct !== undefined) item.cpuPercent = pct;
    }
    items.push(item);

    // 壳侧挂载服务（probe.detail 上报；老壳无 detail 即无这些子项）
    if (probe.ok && probe.net !== undefined) {
      const online = typeof probe.net.online === 'boolean' ? probe.net.online : true;
      items.push({
        id: 'service:net:' + agentId,
        kind: 'service',
        parent: 'shell:' + agentId,
        label: '网络监控',
        status: online ? 'up' : 'degraded',
        detail: probe.net,
        ...(online ? {} : { error: '本机网络不可达' }),
      });
    }
    if (probe.ok && probe.jobs !== undefined) {
      const running = probe.jobs.running ?? 0;
      const total = probe.jobs.total ?? running;
      if (running > 0 || total > 0) {
        items.push({
          id: 'service:jobs:' + agentId,
          kind: 'service',
          parent: 'shell:' + agentId,
          label: '后台任务',
          status: running > 0 ? 'up' : 'off',
          detail: { running, total },
        });
      }
    }
    if (probe.ok && probe.mcp !== undefined) {
      for (const srv of probe.mcp) {
        if (typeof srv.name !== 'string' || srv.name === '') continue;
        const enabled = srv.enabled !== false;
        const connected = srv.connected === true;
        items.push({
          id: 'service:mcp:' + agentId + ':' + srv.name,
          kind: 'service',
          parent: 'shell:' + agentId,
          label: 'MCP · ' + srv.name,
          status: !enabled ? 'off' : (connected ? 'up' : 'off'),
          detail: {
            enabled,
            connected,
            ...(typeof srv.toolCount === 'number' ? { toolCount: srv.toolCount } : {}),
            note: !enabled ? '已停用' : (connected ? '已建连' : '未建连（懒建连）'),
          },
        });
      }
    }
  }));
  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return items;
}

// ---- host services（web-server / 入站通道）----

/** host 侧挂载服务——端口 / 连接数取 collectHost 已算好的 detail（单拍只读一遍 host-facts 与 webServer，cr-2139） */
function collectHostServices(ctx: Context, hostItem: MonitorItem): MonitorItem[] {
  const out: MonitorItem[] = [];
  const port = hostItem.detail?.port;
  const connections = hostItem.detail?.connections;
  out.push({
    id: 'service:web-server',
    kind: 'service',
    parent: hostItem.id,
    label: 'Web 服务',
    status: 'up',
    ...(hostItem.uptimeMs !== undefined ? { uptimeMs: hostItem.uptimeMs } : {}),
    detail: {
      ...(typeof port === 'number' ? { port } : {}),
      ...(typeof connections === 'number' ? { connections } : {}),
    },
  });
  const inbound = ctx.get('inbound', false) as { status?: () => unknown } | undefined;
  if (typeof inbound?.status === 'function') {
    try {
      const channels = inbound.status();
      if (Array.isArray(channels)) {
        for (const ch of channels) {
          if (ch === null || typeof ch !== 'object') continue;
          const c = ch as Record<string, unknown>;
          if (typeof c.id !== 'string' || c.id === '') continue;
          out.push({
            id: 'service:inbound:' + c.id,
            kind: 'service',
            parent: hostItem.id,
            label: '入站通道 · ' + c.id,
            status: 'up',
            detail: c,
          });
        }
      }
    } catch { /* 观测失败不击穿 */ }
  }
  return out;
}

// ---- 系统事件尾读 ----

function readRecentEvents(dataRoot: string, limit: number): MonitorEvent[] {
  const file = path.join(path.resolve(dataRoot), 'meta', 'system-events.jsonl');
  let text: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const st = fs.fstatSync(fd);
      const size = st.size;
      const start = Math.max(0, size - EVENTS_TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf-8');
      // 尾读窗从中间切入时首行不完整：丢弃第一行（除非从 0 读）
      if (start > 0) {
        const nl = text.indexOf('\n');
        text = nl >= 0 ? text.slice(nl + 1) : '';
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const out: MonitorEvent[] = [];
  for (const line of lines.slice(-limit)) {
    try {
      const raw = JSON.parse(line) as Record<string, unknown>;
      if (typeof raw.seq !== 'number' || typeof raw.ts !== 'number' || typeof raw.kind !== 'string') continue;
      const payload = raw.payload !== null && typeof raw.payload === 'object'
        ? raw.payload as Record<string, unknown>
        : undefined;
      const ev: SystemEvent = {
        seq: raw.seq,
        ts: raw.ts,
        kind: raw.kind,
        ...(typeof raw.agentId === 'string' && raw.agentId !== '' ? { agentId: raw.agentId } : {}),
        ...(payload !== undefined ? { payload } : {}),
      };
      out.push({
        seq: ev.seq,
        ts: ev.ts,
        kind: ev.kind,
        ...(ev.agentId !== undefined ? { agentId: ev.agentId } : {}),
        text: renderSystemEvent(ev),
      });
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

// ---- 快照组装 + 短缓存 / 单飞 ----

function summarize(items: MonitorItem[]): MonitorSummary {
  const summary: MonitorSummary = { total: items.length, up: 0, degraded: 0, down: 0, off: 0 };
  for (const item of items) summary[item.status] += 1;
  return summary;
}

/**
 * 默认壳探针：manage 通道 probe 帧。外层计时与 manageRoundTrip 内层同 ms 但不是重复兜底——
 * 内层竞速只包 request 往返（connect 在 try 之外），慢管道上 connect 挂住时内层计时根本不启动；
 * 外层覆盖 connect 段，整拍快照才不被一只壳拖住（cr-2139）。
 */
function probeWithTimeout(lock: ActivationLockInfo, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('probe 超时（' + timeoutMs + 'ms）')), timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    manageRoundTrip(lock.transportHint, { ctrl: 'probe', detail: true }, timeoutMs).then(
      (reply) => { clearTimeout(timer); resolve(reply); },
      (err: unknown) => { clearTimeout(timer); reject(err instanceof Error ? err : new Error(String(err))); },
    );
  });
}

async function buildSnapshot(ctx: Context, deps: MonitorDeps, options: MonitorCollectOptions): Promise<MonitorSnapshot> {
  const now = (options.now ?? Date.now)();
  const dataRoot = path.resolve(deps.dataRoot);
  const repoRoot = monitorRepoRoot(deps);
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const probeShell = options.probeShell ?? ((lock: ActivationLockInfo) => probeWithTimeout(lock, timeoutMs));
  const hostItem = collectHost(ctx, deps, now);
  const systemItem = collectSystem(repoRoot, dataRoot, now);
  const shellItems = await collectShells(deps, now, probeShell);
  pruneCpuSamples(new Set(shellItems.filter((i) => i.kind === 'shell').map((i) => i.id)));
  const serviceItems = [...collectHostServices(ctx, hostItem), ...shellItems.filter((i) => i.kind === 'service')];
  const processItems = [hostItem, systemItem, ...shellItems.filter((i) => i.kind !== 'service')];
  serviceItems.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const items = [...processItems, ...serviceItems];
  return {
    generatedAt: new Date(now).toISOString(),
    dataRoot,
    summary: summarize(items),
    items,
    events: readRecentEvents(dataRoot, EVENTS_LIMIT),
  };
}

let cachedSnapshot: { key: string; at: number; snap: MonitorSnapshot } | null = null;
let inflightSnapshot: { key: string; promise: Promise<MonitorSnapshot> } | null = null;

/**
 * 采集监控快照（唯一入口）。cacheTtlMs > 0 时同一数据根缓存在 TTL 内复用，
 * 并发调用共用同一个在飞 Promise（单飞）。
 */
export async function collectMonitorSnapshot(
  ctx: Context,
  deps: MonitorDeps,
  options: MonitorCollectOptions = {},
): Promise<MonitorSnapshot> {
  const now = options.now ?? Date.now;
  const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const key = path.resolve(deps.dataRoot) + '|' + (deps.repoRoot ?? '');
  const at = now();
  if (ttl > 0) {
    if (cachedSnapshot !== null && cachedSnapshot.key === key && at - cachedSnapshot.at < ttl) {
      return cachedSnapshot.snap;
    }
    if (inflightSnapshot !== null && inflightSnapshot.key === key) return inflightSnapshot.promise;
  }
  const promise = buildSnapshot(ctx, deps, options).then((snap) => {
    if (ttl > 0) cachedSnapshot = { key, at: now(), snap };
    return snap;
  });
  if (ttl > 0) {
    inflightSnapshot = { key, promise };
    void promise.then(
      () => { if (inflightSnapshot?.promise === promise) inflightSnapshot = null; },
      () => { if (inflightSnapshot?.promise === promise) inflightSnapshot = null; },
    );
  }
  return promise;
}

// ---- 重启面（monitor/restart）----

export interface MonitorRestartResult {
  accepted: boolean;
  target: string;
  kind?: 'host' | 'shell';
  mode?: 'graceful-restart' | 'shutdown-respawn' | 'start';
  note?: string;
}

export interface MonitorRestartOptions {
  /** 宿主重启调度注入（测试替身；缺省 setTimeout 250ms——先让 RPC 回执冲出） */
  defer?: (fn: () => void) => void;
  /** manage 控制帧往返注入（测试替身；缺省 manageRoundTrip） */
  frameCall?: (hint: string, frame: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  probeTimeoutMs?: number;
  frameTimeoutMs?: number;
  respawnPollMs?: number;
  respawnTimeoutMs?: number;
}

/**
 * 等旧壳释放锁（pid 死 / 锁消失）后回调 onDead——旧壳兜底重拉用。
 * 到 deadline 锁仍在：不重拉（旧壳未退，重拉必撞单例锁），落 warn 留痕（cr-2139）。
 */
function waitForLockDead(agentDir: string, timeoutMs: number, pollMs: number, onDead: () => void): void {
  const deadline = Date.now() + timeoutMs;
  const tick = (): void => {
    const lock = readActivationLock(agentDir);
    if (lock === null || !pidAlive(lock.pid)) {
      onDead();
      return;
    }
    if (Date.now() >= deadline) {
      console.warn('[monitor] 旧壳 ' + Math.round(timeoutMs / 1000) + 's 内未释放锁，放弃重拉（' + path.basename(agentDir) + ' pid ' + lock.pid + '）');
      return;
    }
    const t = setTimeout(tick, pollMs);
    (t as unknown as { unref?: () => void }).unref?.();
  };
  const t = setTimeout(tick, pollMs);
  (t as unknown as { unref?: () => void }).unref?.();
}

/**
 * 重启一个受监控的进程（target = 'host' 或 'shell:<agentId>'）：
 *   · host：经 boot 注入的 requestHostRestart 触发 graceful exit 42（保壳保 run），
 *     延迟 250ms 让 RPC 回执冲出；返回到包后 WebUI 短暂断连再恢复。
 *   · shell 活壳：先 probe 核对能力位——新壳发 { ctrl: 'restart' }（安全重启链：
 *     requestRestart → exit 42 → 宿主立即重拉）；旧壳兜底发 system/shutdown（exit 0），
 *     等锁释放后 ensureAgent 重拉。
 *   · shell 不在运行（锁残留 / 死态）：直接 ensureAgent 拉起（熔断态原样报错）。
 * system（supervisor）由外部监护进程管理——不支持面板重启（fail-loud 说明）。
 */
export async function restartMonitorTarget(
  deps: MonitorDeps,
  target: unknown,
  options: MonitorRestartOptions = {},
): Promise<MonitorRestartResult> {
  if (typeof target !== 'string' || target === '') throw new Error('参数 target 缺失或非字符串');
  const dataRoot = path.resolve(deps.dataRoot);
  if (target === 'host') {
    if (deps.requestHostRestart === undefined) {
      throw new Error('宿主重启入口未接入（非标准宿主 CLI 形态）——无法重启宿主');
    }
    const defer = options.defer ?? ((fn: () => void) => { setTimeout(fn, 250); });
    const requestHostRestart = deps.requestHostRestart;
    defer(() => {
      try { requestHostRestart(); } catch (err) {
        console.warn('[monitor] 宿主重启请求未触发（RPC 已回执 accepted）：' + errMessage(err));
      }
    });
    return {
      accepted: true, target, kind: 'host', mode: 'graceful-restart',
      note: '宿主将优雅重启（exit 42，保壳保 run）——WebUI 短暂断连后恢复',
    };
  }
  if (target === 'system') {
    throw new Error('supervisor 由外部监护进程管理——不支持面板重启');
  }
  if (!target.startsWith('shell:')) {
    throw new Error('未知重启目标：' + target + '（支持 host / shell:<agentId>）');
  }
  const agentId = target.slice('shell:'.length);
  // cr-2173：词法防线走 agents-core agentDir 单源——预设 id（__<key>__）合法，路径组件 / `.` / `..` 拒
  const dir = agentDir(dataRoot, agentId);
  if (!fs.existsSync(dir)) throw new Error('Agent 目录不存在：' + agentId);
  const port = deps.shellPort?.() ?? null;
  if (port === null) throw new Error('壳编排面缺席——无法重启 Agent 壳');
  const frameCall = options.frameCall
    ?? ((hint: string, frame: Record<string, unknown>, ms: number) => manageRoundTrip(hint, frame, ms));
  const lock = readActivationLock(dir);
  const alive = lock !== null && pidAlive(lock.pid);
  if (!alive) {
    // 死态 / 锁残留：走宿主拉起面（熔断态 ensureAgent/restart 会抛错——宿主重启才是解）
    try {
      await port.ensureAgent(agentId);
    } catch (err) {
      throw new Error('壳拉起失败：' + errMessage(err));
    }
    return {
      accepted: true, target, kind: 'shell', mode: 'start',
      note: '壳未在运行——已由宿主重新拉起',
    };
  }
  // 活壳：先探能力位（旧壳不认 restart 帧）
  let probe: unknown;
  try {
    probe = await frameCall(lock.transportHint, { ctrl: 'probe' }, options.probeTimeoutMs ?? 2000);
  } catch (err) {
    throw new Error('壳控制通道不可达：' + errMessage(err));
  }
  const p = probe !== null && typeof probe === 'object' ? probe as Record<string, unknown> : undefined;
  if (p !== undefined && typeof p.bootId === 'string' && p.bootId !== lock.bootId) {
    throw new Error('壳探针 bootId 不匹配——锁与进程可能处于换代中，请稍后重试');
  }
  if (p?.capRestart === true) {
    try {
      await frameCall(lock.transportHint, { ctrl: 'restart' }, options.frameTimeoutMs ?? 5000);
    } catch (err) {
      throw new Error('重启帧失败：' + errMessage(err));
    }
    return {
      accepted: true, target, kind: 'shell', mode: 'graceful-restart',
      note: '壳将优雅重启（退出 42，宿主立即重拉；busy 时本轮 run 自然收束后执行）',
    };
  }
  // 旧壳兜底：shutdown 帧优雅退出（exit 0）→ 等锁释放 → 宿主 ensureAgent 重拉
  try {
    await frameCall(lock.transportHint, { ctrl: 'system', op: 'shutdown' }, options.frameTimeoutMs ?? 5000);
  } catch (err) {
    throw new Error('旧壳 shutdown 帧失败：' + errMessage(err));
  }
  waitForLockDead(dir, options.respawnTimeoutMs ?? 10_000, options.respawnPollMs ?? 300, () => {
    void port.ensureAgent(agentId).catch((err: unknown) => {
      console.warn('[monitor] 旧壳重启后重拉失败（' + agentId + '）：' + errMessage(err));
    });
  });
  return {
    accepted: true, target, kind: 'shell', mode: 'shutdown-respawn',
    note: '壳代码较旧（不支持 restart 帧）——已请求优雅退出，宿主将在锁释放后重拉',
  };
}

/**
 * 告警统计面（只读派生；cr-2228）：ac-alerts 行在场时取实时统计（meta/alerts.jsonl 现算），
 * 行缺席 → { available:false }（面板就地提示该行未装载，摘行不影响监控面）。
 */
export function alertsStatsOf(ctx: Context): unknown {
  const svc = ctx.get('alerts', false) as { stats?: () => unknown } | undefined;
  if (svc === undefined || typeof svc.stats !== 'function') {
    return { available: false, note: '告警行（ac-alerts）未装载' };
  }
  try {
    return { available: true, ...(svc.stats() as Record<string, unknown>) };
  } catch (err) {
    return { available: false, error: errMessage(err) };
  }
}

/** 注册监控面 RPC（registerOpsFace 末尾调用） */
export function registerMonitorFace(
  web: MonitorWebFace,
  ctx: Context,
  deps: Pick<MonitorDeps, 'dataRoot' | 'repoRoot' | 'shellPort' | 'requestHostRestart'>,
): void {
  web.registerRpc('monitor/alerts', () => alertsStatsOf(ctx));
  web.registerRpc('monitor/snapshot', () => collectMonitorSnapshot(ctx, {
    dataRoot: deps.dataRoot,
    ...(deps.repoRoot !== undefined ? { repoRoot: deps.repoRoot } : {}),
    ...(deps.shellPort !== undefined ? { shellPort: deps.shellPort } : {}),
  }));
  web.registerRpc('monitor/restart', (params) => {
    const p = params !== null && typeof params === 'object' ? params as Record<string, unknown> : {};
    return restartMonitorTarget({
      dataRoot: deps.dataRoot,
      ...(deps.repoRoot !== undefined ? { repoRoot: deps.repoRoot } : {}),
      ...(deps.shellPort !== undefined ? { shellPort: deps.shellPort } : {}),
      ...(deps.requestHostRestart !== undefined ? { requestHostRestart: deps.requestHostRestart } : {}),
    }, p.target);
  });
}

/** 测试面复位（清缓存 + CPU 采样记忆） */
export function resetMonitorFaceStateForTests(): void {
  cachedSnapshot = null;
  inflightSnapshot = null;
  cpuPrev.clear();
}
