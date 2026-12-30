// ============================================================
// system-status.ts —— 系统状态自查能力行（不含会话历史检索：要分析历史写脚本更快）
//
// 分区（section）：runtime（壳进程 + 基座版本戳 + 数据根）/ assembly（注册面 +
// 行装载状态 + 本 run 面）/ sessions（本域账本规模）/ context（当前会话活跃上下文
// 估算——回放口径、与归档触发同源）/ host（实例级 pull 读：开卷告警 / 本 Agent
// 定时器 / MCP server / 在跑 job）。
//
// 口径：数据全部壳内现成源——process / ctx.tools / 数据根文件 / 软取服务（use-time
// ctx.get，缺席即省略该项），零远程依赖，宿主缺席也照常回答；只读本域账本与公共
// meta，不露 process.env / 他 Agent 域 / 凭据。host 分区是 pull 形态（调用时现读），
// 不走注入式消息。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import { readDomainFacts, readLedger } from 'ac-ledger';
import { replayTokensOfDir } from './estimate.ts';

/** 会话键词法闸（对桶键 a~b / uuid / 群 gid；禁路径分隔与遍历） */
const CONVERSATION_KEY = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
/** 告警账折叠只看尾部（append-only 账：同 alertId 末行胜出，尾部覆盖全部在卷 id） */
const ALERTS_TAIL_LINES = 2000;
/** 清单类分区的条目上限 */
const ITEM_LIMIT = 20;
/** 标签 / 现场文案截断（字符） */
const LABEL_CLIP = 80;

/** 行配置：本 agent 账本域 + 投影身份 + 数据根 */
export interface SystemStatusRowOptions {
  /** 账本域根（agents/<id>/ 或影子物化域 children/<cid>/） */
  agentDir: string;
  /** 投影身份（viewer——账本行的 agent_id 判定基准） */
  agentId: string;
  /** 数据根（profile 版本戳 / meta 告警账 / 本 Agent 定时器 / boot 状态文件） */
  dataRoot: string;
}

type ToolCall = { conversationId?: string; agentId?: string; face?: string[] };

/**
 * 本域会话上下文估算（只读直读本域——空间不变式：读面不越域）：回放口径与归档
 * 触发同源（estimate.ts）——v2 步事件伪行（含 tool-call-result）与机制行皆计，
 * 不是只数发言（cr-2178：此前只计 role=agent 行，20 万 token 的会话报 1.5 千）。
 * 目录/文件缺席 → undefined（调用方转 fail-loud 工具错误）。
 */
function contextEstimateOf(dir: string, agentId: string): { ledgerRows: number; activeTokens: number; totalTokens: number } | undefined {
  if (!fs.existsSync(path.join(dir, 'messages.jsonl'))) return undefined;
  const rows = readLedger(dir).rows;
  const facts = readDomainFacts(dir, agentId);
  return {
    ledgerRows: rows.length,
    activeTokens: replayTokensOfDir(dir, agentId, { activeOnly: true, rows, facts }),
    totalTokens: replayTokensOfDir(dir, agentId, { rows, facts }),
  };
}

/** 基座版本戳（profile/<proc>.yml 首行 `# ac-base-version: N`；缺席 undefined） */
function baseVersionOf(file: string): number | undefined {
  try {
    const m = /# ac-base-version:\s*(\d+)/.exec(fs.readFileSync(file, 'utf-8').slice(0, 256));
    return m ? Number(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * 开卷告警 + 聚合统计（meta/alerts.jsonl 尾部折叠：同 alertId 末行胜出，resolved 闭卷）。
 * cr-2227：条目带 severity / origin / sig / convs 计数；另给开卷 by_severity / by_origin
 * 与近 24h 事件统计（按 origin / provider 聚合）——持久观测面（不新增写盘文件）。
 */
function alertsOpen(dataRoot: string): {
  open: number;
  by_severity: Record<string, number>;
  by_origin: Record<string, number>;
  recent_24h: { events: number; by_origin: Record<string, number>; by_provider: Record<string, number> };
  items: unknown[];
} {
  const empty = (): {
    open: number; by_severity: Record<string, number>; by_origin: Record<string, number>;
    recent_24h: { events: number; by_origin: Record<string, number>; by_provider: Record<string, number> }; items: unknown[];
  } => ({ open: 0, by_severity: {}, by_origin: {}, recent_24h: { events: 0, by_origin: {}, by_provider: {} }, items: [] });
  let lines: string[];
  try {
    lines = fs.readFileSync(path.join(dataRoot, 'meta', 'alerts.jsonl'), 'utf-8').split('\n').filter(Boolean);
  } catch {
    return empty();
  }
  const latest = new Map<string, Record<string, unknown>>();
  const since = Date.now() - 24 * 3600_000;
  const recentByOrigin: Record<string, number> = {};
  const recentByProvider: Record<string, number> = {};
  let recentEvents = 0;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - ALERTS_TAIL_LINES); i--) {
    try {
      const rec = JSON.parse(lines[i]) as Record<string, unknown>;
      if (typeof rec.ts === 'number' && rec.ts >= since && typeof rec.event === 'string'
        && rec.event !== 'resolved' && rec.event !== 'degraded') {
        recentEvents += 1;
        const origin = typeof rec.origin === 'string' ? rec.origin : 'other';
        recentByOrigin[origin] = (recentByOrigin[origin] ?? 0) + 1;
        const provider = typeof rec.provider === 'string' ? rec.provider : (rec.provider === undefined ? '-' : String(rec.provider));
        recentByProvider[provider] = (recentByProvider[provider] ?? 0) + 1;
      }
      if (typeof rec.alertId === 'string' && !latest.has(rec.alertId)) latest.set(rec.alertId, rec);
    } catch { /* 坏行跳过 */ }
  }
  const open = [...latest.values()].filter((r) => r.event !== 'resolved');
  const bySeverity: Record<string, number> = {};
  const byOrigin: Record<string, number> = {};
  for (const r of open) {
    const sev = typeof r.severity === 'string' ? r.severity : 'unknown';
    bySeverity[sev] = (bySeverity[sev] ?? 0) + 1;
    const origin = typeof r.origin === 'string' ? r.origin : 'unknown';
    byOrigin[origin] = (byOrigin[origin] ?? 0) + 1;
  }
  const items = open.slice(0, ITEM_LIMIT).map((r) => ({
    alert_id: r.alertId,
    kind: r.kind,
    subject: r.subject,
    severity: r.severity,
    origin: r.origin,
    sig: r.sig,
    route: r.route,
    level: r.level,
    count: r.count,
    convs: Array.isArray(r.convs) ? r.convs.length : undefined,
    last_at: typeof r.lastAt === 'number' ? new Date(r.lastAt).toISOString() : undefined,
    ...(typeof r.agentId === 'string' ? { agent_id: r.agentId } : {}),
    ...(typeof r.detail === 'string' ? { detail: r.detail.slice(0, LABEL_CLIP * 2) } : {}),
  }));
  return {
    open: open.length,
    by_severity: bySeverity,
    by_origin: byOrigin,
    recent_24h: { events: recentEvents, by_origin: recentByOrigin, by_provider: recentByProvider },
    items,
  };
}

/** 本 Agent 定时器（agents/<id>/entries/timer.json v3 整表；nextAt 由宿主现算，不落盘） */
function timersOf(dataRoot: string, agentId: string): { count: number; enabled: number; items: unknown[] } {
  const doc = readJson(path.join(dataRoot, 'agents', agentId, 'entries', 'timer.json')) as { entries?: unknown } | undefined;
  const entries = Array.isArray(doc?.entries) ? (doc.entries as Array<Record<string, unknown>>) : [];
  return {
    count: entries.length,
    enabled: entries.filter((e) => e.enabled !== false).length,
    items: entries.slice(0, ITEM_LIMIT).map((e) => ({
      id: e.id,
      enabled: e.enabled !== false,
      label: typeof e.label === 'string' ? e.label.slice(0, LABEL_CLIP) : undefined,
    })),
  };
}

/**
 * 系统状态自查能力行（inject ['tools']——工具基座行在集才激活；requires 闭包在目录层保证）。
 */
export function makeSystemStatusRow(options: SystemStatusRowOptions): Plugin {
  const agentDir = path.resolve(options.agentDir);
  const dataRoot = path.resolve(options.dataRoot);
  return {
    name: 'ac-shell-rows/system-status',
    inject: ['tools'],
    apply(ctx: Context) {
      /** 目标会话解析：call.conversationId 正典；缺省回退 call.agentId（1v1 对角） */
      const conversationOf = (call: ToolCall): string | undefined => {
        const id = call.conversationId ?? call.agentId;
        return typeof id === 'string' && id !== '' ? id : undefined;
      };
      ctx.tools.register({
        name: 'system_status',
        description:
          '查询 AgentChat 系统运行时状态（平台开发诊断面）：runtime（壳进程 pid/uptime/内存 + 基座版本戳 + 数据根）、'
          + 'assembly（注册工具面 + 行装载状态 + 本 run 面）、sessions（本 agent 会话清单与规模）、'
          + 'context（当前会话活跃上下文 token 估算——与归档触发同口径）、host（开卷告警 / 本 Agent 定时器 / MCP server / 在跑 job——pull 现读）。'
          + 'section 可选：all（缺省）/ runtime / assembly / sessions / context / host。'
          + 'token 估算为回放口径近似值（CJK 0.6/其他 0.3 启发式，不含 system prompt 与工具 schema 注入面），非精确计费数。',
        parameters: {
          type: 'object',
          properties: {
            section: { type: 'string', enum: ['all', 'runtime', 'assembly', 'sessions', 'context', 'host'], description: '查询分区（缺省 all）' },
            conversation_id: { type: 'string', description: 'context 分区目标会话（缺省 = 当前会话）' },
          },
        },
        async execute(args, call) {
          try {
            const section = typeof args.section === 'string' && args.section !== '' ? args.section : 'all';
            const runtime = () => {
              const mem = process.memoryUsage();
              return {
                pid: process.pid,
                node: process.version,
                platform: process.platform,
                arch: process.arch,
                uptime_seconds: Math.round(process.uptime()),
                memory: {
                  rss_mb: Math.round(mem.rss / 1048576),
                  heap_used_mb: Math.round(mem.heapUsed / 1048576),
                  heap_total_mb: Math.round(mem.heapTotal / 1048576),
                },
                base_version: {
                  shell: baseVersionOf(path.join(dataRoot, 'profile', 'shell.yml')),
                  host: baseVersionOf(path.join(dataRoot, 'profile', 'host.yml')),
                },
                data_root: dataRoot,
                cwd: process.cwd(),
              };
            };
            // 注册面口径（设计 run-level-slots §六）：注册面全量——有意区别于本 run 面
            // （llmToolFace 经 discover / 行集 / 模式收窄）。自省「我此刻能调什么」走 help 无参目录态
            // （读 call.face）；两口径并排暴露时显式标注，防模型把差异读成「SDK 漏了」。
            const assembly = () => {
              const names = ctx.tools.list().map((t: { name: string }) => t.name).sort();
              const agentHome = path.join(dataRoot, 'agents', options.agentId);
              const graph = readJson(path.join(agentHome, 'boot-graph.json')) as { rows?: unknown; at?: unknown } | undefined;
              const progress = readJson(path.join(agentHome, 'boot-progress.json')) as { pluginLoadFailures?: unknown; writtenAt?: unknown } | undefined;
              const rows = Array.isArray(graph?.rows) ? (graph.rows as string[]) : [];
              return {
                tool_count: names.length,
                tools: names,
                scope: 'registered',
                note: '注册面（本 Agent 进程已注册的全部工具），非本 run 工具面——本 run 可调集见 run_face / help 无参目录态',
                rows: {
                  count: rows.length,
                  loaded: rows,
                  boot_at: progress?.writtenAt ?? graph?.at,
                  load_failures: progress?.pluginLoadFailures ?? [],
                },
                run_face: Array.isArray(call.face)
                  ? { count: call.face.length, tools: call.face, note: '本 run 工具面（discover 收窄后实际投影；help 无参目录态同源）' }
                  : { note: '本 run 面未知（call.face 缺席）' },
              };
            };
            const sessionsOf = () => {
              const dir = path.join(agentDir, 'sessions');
              let entries: Array<{ name: string }>;
              try {
                entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ name: d.name }));
              } catch {
                return { count: 0, sessions: [] as unknown[] };
              }
              const rows = entries.map((e) => {
                const msgFile = path.join(dir, e.name, 'messages.jsonl');
                let lines = 0;
                let bytes = 0;
                let mtimeMs = 0;
                try {
                  const st = fs.statSync(msgFile);
                  bytes = st.size;
                  mtimeMs = st.mtimeMs;
                  lines = fs.readFileSync(msgFile, 'utf8').split('\n').filter(Boolean).length;
                } catch { /* 无账本文件 = 空会话目录 */ }
                return {
                  conversation_id: e.name,
                  ledger_lines: lines,
                  bytes,
                  last_activity: mtimeMs > 0 ? new Date(mtimeMs).toISOString() : undefined,
                };
              });
              rows.sort((a, b) => (b.last_activity ?? '').localeCompare(a.last_activity ?? ''));
              return { count: rows.length, sessions: rows.slice(0, 50) };
            };
            const contextOf = (conversationId: string | undefined) => {
              if (!conversationId) return { error: '缺少会话上下文（conversation_id 参数或当前会话身份）' };
              if (!CONVERSATION_KEY.test(conversationId)) {
                return { error: '会话键非法：' + JSON.stringify(conversationId) };
              }
              const est = contextEstimateOf(path.join(agentDir, 'sessions', conversationId), options.agentId);
              if (est === undefined) {
                return { error: '本 agent 账本无该会话：' + conversationId + '（本行只读本域账本，不越域）' };
              }
              return {
                conversation_id: conversationId,
                ledger_rows: est.ledgerRows,
                estimated_tokens: {
                  active: est.activeTokens,
                  total: est.totalTokens,
                  note: '回放口径近似估算（CJK 0.6/其他 0.3），与归档触发同口径：active = 压缩代边界后仍进模型回放的行面 + 步伪行（含工具结果）；不含 system prompt 与工具 schema 注入面',
                },
              };
            };
            // host 分区：实例级事实 pull 现读（数据根文件 + 壳内软取服务）；undefined = 该服务行未装
            const host = () => {
              const mcp = ctx.get('mcp', false) as { listServers?: () => unknown[] } | undefined;
              const jobs = ctx.get('jobs', false) as { list?: (owner?: string) => Array<Record<string, unknown>> } | undefined;
              const jobRows = typeof jobs?.list === 'function' ? jobs.list(options.agentId) : undefined;
              const running = (jobRows ?? []).filter((j) => j.status === 'running' || j.status === 'stopping');
              return {
                alerts: alertsOpen(dataRoot),
                timers: timersOf(dataRoot, options.agentId),
                mcp_servers: typeof mcp?.listServers === 'function' ? mcp.listServers() : undefined,
                jobs: jobRows === undefined ? undefined : {
                  running: running.length,
                  items: running.slice(0, ITEM_LIMIT).map((j) => ({ id: j.id, kind: j.kind })),
                },
                note: 'pull 形态现读；undefined = 对应服务行未装',
              };
            };
            if (section === 'runtime') return { ok: true, output: { section, runtime: runtime() } };
            if (section === 'assembly') return { ok: true, output: { section, assembly: assembly() } };
            if (section === 'host') return { ok: true, output: { section, host: host() } };
            if (section === 'sessions') return { ok: true, output: { section, agent_dir: agentDir, ...sessionsOf() } };
            if (section === 'context') {
              const ctxInfo = contextOf((args.conversation_id as string | undefined) ?? conversationOf(call));
              if ('error' in ctxInfo) return { ok: false, error: String(ctxInfo.error) };
              return { ok: true, output: { section, ...ctxInfo } };
            }
            const ctxInfo = contextOf(conversationOf(call));
            return {
              ok: true,
              output: {
                section: 'all',
                runtime: runtime(),
                assembly: assembly(),
                agent_dir: agentDir,
                ...sessionsOf(),
                context: 'error' in ctxInfo ? { note: String(ctxInfo.error) } : ctxInfo,
                host: host(),
              },
            };
          } catch (err: unknown) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        },
      });
    },
  };
}
