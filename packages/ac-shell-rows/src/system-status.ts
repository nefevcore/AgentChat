// ============================================================
// system-status.ts —— 系统状态自查能力行（cr-2031 自 session-query 行拆出独立成行；
// 该行同时退役 grep_history / read_history——全账本 114 次 / 0.1% / 近两月归零，
// 用户裁决移除：预设要分析会话历史通常自己写脚本更快）。
//
// 分区（section）：runtime（壳进程 + 基座版本戳 + 数据根）/ assembly（注册面 +
// 行装载状态 + 本 run 面）/ sessions（本域账本规模）/ context（当前会话回放 token
// 估算）/ host（实例级 pull 读：开卷告警 / 本 Agent 定时器 / MCP server / 在跑 job）。
//
// 口径：数据全部壳内现成源——process / ctx.tools / 数据根文件 / 软取服务（use-time
// ctx.get，缺席即省略该项），零远程依赖，宿主缺席也照常回答；只读本域账本与公共
// meta，不露 process.env / 他 Agent 域 / 凭据。host 分区是 pull 形态（调用时现读），
// 不是 cr-2015 撤掉的 [系统状态] 注入路。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import { readLedger } from 'ac-ledger';
import { estimateTokens } from 'ac-text-budget';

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
 * 本 agent 会话回放文本（只读直读本域——D4 空间不变式：读面不越域）：
 * summary.md 概要置首 + 真实发言（机制材料 context/event 是台账面，不入回放）。
 * 目录/文件缺席 → undefined（调用方转 fail-loud 工具错误）。
 */
function replayConversation(agentDir: string, conversationId: string): string[] | undefined {
  const dir = path.join(agentDir, 'sessions', conversationId);
  if (!fs.existsSync(path.join(dir, 'messages.jsonl'))) return undefined;
  const texts: string[] = [];
  const summaryFile = path.join(dir, 'summary.md');
  if (fs.existsSync(summaryFile)) {
    const summary = fs.readFileSync(summaryFile, 'utf-8').trim();
    if (summary !== '') texts.push(summary);
  }
  for (const row of readLedger(dir).rows) {
    if (row.role !== 'agent') continue;
    texts.push(row.content);
  }
  return texts;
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

/** 开卷告警（meta/alerts.jsonl 尾部折叠：同 alertId 末行胜出，resolved 闭卷） */
function alertsOpen(dataRoot: string): { open: number; items: unknown[] } {
  let lines: string[];
  try {
    lines = fs.readFileSync(path.join(dataRoot, 'meta', 'alerts.jsonl'), 'utf-8').split('\n').filter(Boolean);
  } catch {
    return { open: 0, items: [] };
  }
  const latest = new Map<string, Record<string, unknown>>();
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - ALERTS_TAIL_LINES); i--) {
    try {
      const rec = JSON.parse(lines[i]) as Record<string, unknown>;
      if (typeof rec.alertId === 'string' && !latest.has(rec.alertId)) latest.set(rec.alertId, rec);
    } catch { /* 坏行跳过 */ }
  }
  const open = [...latest.values()].filter((r) => r.event !== 'resolved');
  const items = open.slice(0, ITEM_LIMIT).map((r) => ({
    kind: r.kind,
    subject: r.subject,
    level: r.level,
    count: r.count,
    last_at: typeof r.lastAt === 'number' ? new Date(r.lastAt).toISOString() : undefined,
    ...(typeof r.agentId === 'string' ? { agent_id: r.agentId } : {}),
    ...(typeof r.detail === 'string' ? { detail: r.detail.slice(0, LABEL_CLIP * 2) } : {}),
  }));
  return { open: open.length, items };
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
      /** 本域回放文本（越界/缺席 = fail-loud，不静默空集） */
      const textsOf = (conversationId: string): string[] | { error: string } => {
        if (!CONVERSATION_KEY.test(conversationId)) {
          return { error: '会话键非法：' + JSON.stringify(conversationId) };
        }
        const texts = replayConversation(agentDir, conversationId);
        if (texts === undefined) {
          return { error: '本 agent 账本无该会话：' + conversationId + '（本行只读本域账本，不越域，D10 收敛）' };
        }
        return texts;
      };

      ctx.tools.register({
        name: 'system_status',
        description:
          '查询 AgentChat 系统运行时状态（平台开发诊断面）：runtime（壳进程 pid/uptime/内存 + 基座版本戳 + 数据根）、'
          + 'assembly（注册工具面 + 行装载状态 + 本 run 面）、sessions（本 agent 会话清单与规模）、'
          + 'context（当前会话回放 token 估算）、host（开卷告警 / 本 Agent 定时器 / MCP server / 在跑 job——pull 现读）。'
          + 'section 可选：all（缺省）/ runtime / assembly / sessions / context / host。'
          + '上下文估算为近似值（CJK 0.6/其他 0.3 启发式），非精确计费数。',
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
            // 注册面口径（cr-1934；设计 run-level-slots §六）：注册面全量——有意区别于本 run 面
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
              const texts = textsOf(conversationId);
              if (!Array.isArray(texts)) return { error: texts.error };
              const totalTokens = texts.reduce((sum, t) => sum + estimateTokens(t), 0);
              const recentTokens = texts.slice(-10).reduce((sum, t) => sum + estimateTokens(t), 0);
              return {
                conversation_id: conversationId,
                replay_lines: texts.length,
                estimated_tokens: {
                  total: totalTokens,
                  note: '近似估算（CJK 0.6/其他 0.3）——不含 system prompt 与工具 schema 注入面',
                  recent_10_messages: recentTokens,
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
