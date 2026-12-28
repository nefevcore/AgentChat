// ============================================================
// client/monitorApi.ts —— 进程监控面板数据面与格式化纯函数
//
// 契约镜像：宿主 ac-host-webui/src/monitor-face.ts 的 monitor/snapshot 回执。
// 跨进程载荷形状在此复刻（不跨包 import 宿主实现）；状态词表与徽章类一一对应。
// ============================================================
/** rpc 最小面（ac-client-runtime 注入的 ctx.rpc 结构子集） */
export interface MonitorRpcLike {
  call<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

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

export const STATUS_LABEL: Record<MonitorStatus, string> = {
  up: '运行中',
  degraded: '降级',
  down: '异常',
  off: '未运行',
};

/** kit .ui-badge 语义类（ok / warn / err / dim） */
export const STATUS_BADGE_CLASS: Record<MonitorStatus, string> = {
  up: 'ok',
  degraded: 'warn',
  down: 'err',
  off: 'dim',
};

export const KIND_LABEL: Record<MonitorItemKind, string> = {
  host: '宿主',
  system: '监护',
  shell: '壳',
  service: '服务',
};

/** detail 键 → 中文标签（缺省回退原键） */
export const DETAIL_LABEL: Record<string, string> = {
  node: 'Node',
  platform: '平台',
  arch: '架构',
  port: '端口',
  connections: 'WS 连接',
  dataRoot: '数据根',
  baseVersion: '基座版本',
  mode: '形态',
  lockPresent: '锁文件',
  lockPidAlive: '锁 pid 存活',
  heartbeatFresh: '心跳新鲜',
  agentId: 'Agent',
  bootId: 'bootId',
  probe: '探测',
  probeError: '探测错误',
  rowsLoaded: '装载行数',
  loadFailures: '装载失败',
  adoptedCount: '接管次数',
  net: '网络监控',
  jobs: '后台任务',
  mcp: 'MCP',
  enabled: '启用',
  connected: '已建连',
  toolCount: '工具数',
  note: '说明',
  running: '运行中',
  total: '总数',
  phase: '阶段',
  adapter: '适配器',
  egress: '出口',
  pending: '在飞',
  receptionAgentId: '判定 Agent',
  receptionConversationId: '判定会话',
  online: '在线',
  since: '翻转时刻',
  interfaces: '网卡',
  virtualInterfaces: '已排除虚拟网卡',
  dnsDisabled: 'DNS 兜底停用',
};

export async function fetchMonitorSnapshot(rpc: MonitorRpcLike): Promise<MonitorSnapshot> {
  return rpc.call<MonitorSnapshot>('monitor/snapshot');
}

export function fmtUptime(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ' + (m % 60) + 'm';
  const d = Math.floor(h / 24);
  return d + 'd ' + (h % 24) + 'h';
}

export function fmtMemory(mb: number | undefined): string {
  if (mb === undefined || !Number.isFinite(mb)) return '—';
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return mb.toFixed(1) + ' MB';
}

export function fmtCpu(pct: number | undefined): string {
  if (pct === undefined || !Number.isFinite(pct)) return '—';
  return pct.toFixed(1) + '%';
}

export function fmtAge(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60_000) return Math.round(ms / 1000) + 's';
  if (ms < 3_600_000) return Math.floor(ms / 60_000) + 'm';
  return Math.floor(ms / 3_600_000) + 'h';
}

/** 时刻戳 → 本地 HH:mm:ss（统计卡 / 事件时间轴共用） */
export function fmtTime(at: number | string | undefined): string {
  if (at === undefined) return '—';
  const d = typeof at === 'number' ? new Date(at) : new Date(Date.parse(at));
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/** detail 值 → 单行展示串（对象走 JSON 紧凑形，截断由调用方样式兜底） */
export function fmtDetailValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 进程内存合计（host + shell 行 rssMb 求和；无数据 = undefined） */
export function totalMemoryMb(items: MonitorItem[], kinds: ReadonlyArray<MonitorItemKind>): number | undefined {
  let sum = 0;
  let seen = false;
  for (const it of items) {
    if (!kinds.includes(it.kind)) continue;
    const rss = it.memory?.rssMb;
    if (typeof rss === 'number') {
      sum += rss;
      seen = true;
    }
  }
  return seen ? Math.round(sum * 10) / 10 : undefined;
}

export interface MonitorRestartResult {
  accepted: boolean;
  target: string;
  kind?: 'host' | 'shell';
  mode?: 'graceful-restart' | 'shutdown-respawn' | 'start';
  note?: string;
}

/** 进程项是否可面板重启：host / shell（拉起中的壳排除）；system 由外部 supervisor 管理 */
export function canRestartItem(item: Pick<MonitorItem, 'kind' | 'detail'>): boolean {
  if (item.kind === 'host') return true;
  if (item.kind !== 'shell') return false;
  return item.detail?.phase !== 'spawning';
}

/** 重启受监控进程（host / shell:<agentId>）——宿主 RPC monitor/restart */
export async function restartMonitorTarget(rpc: MonitorRpcLike, target: string): Promise<MonitorRestartResult> {
  return rpc.call<MonitorRestartResult>('monitor/restart', { target });
}
