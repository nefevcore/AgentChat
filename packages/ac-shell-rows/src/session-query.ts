// ============================================================
// session-query.ts —— 会话查询工具行（cr-544；行集清单 R2 工具面
// 「会话查询」改造落地：D10 收敛为 agent 只搜自己）
// + system_status（cr-1353）：壳内自足系统状态聚合（运行时/装配面/
// 会话清单/上下文估算——AgentChat 开发的自查面）
//
// D10 裁决（2026-10-19，用户裁决，cr-544）：跨 agent 查询收敛为
// **agent 只搜自己**——本行只读本 agent 域账本
// （agents/<id>/sessions/<uuid>/，影子 = 物化域），不碰任何其他 agent
// 或 user 账本（D4：读面也不越域，写权=所有权在读取面的对称句）。
//
// 树归属：host → shell（R0a 判据 1）。理由：grep_history / read_history
// 是**工具**，工具只能由壳内 agent-loop 执行——宿主进程无 loop，注册的
// ctx.tools 永不被调用（旧 R1 记「数据服务·多根只读搜索」与判据 1 冲突，
// 本批按判据收口：行集总数 81 不变，宿主 47→46 / 壳 34→35）。
//
// 投影语义与主线 session.history 恒等（replay 面）：
//   · summary.md 概要头部以 system 消息置首（主线同款——历史工具可见概要）
//   · viewer 投影：agent_id === 本 agent → assistant，其余 → user
//     （对端行带 name = 对端端点 id，人际身份可见；只搜自己 ≠ 只见自己
//      的发言——本域账本里对端的话也是本会话事实）
//   · context/event 机制行不入回放（账本台账面，非会话发言）
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import { readLedger } from 'ac-ledger';
import { estimateTokens, safeClipByTokens } from 'ac-text-budget';

/** read_history 单页上限（主线同值） */
const HISTORY_PAGE_MAX = 500;
/** grep_history 命中上限（主线同值） */
const GREP_LIMIT_MAX = 250;
/** 单条命中截断预算（主线同值：166 tokens ≈ 原实字 500，UTF-16 安全截断） */
const GREP_CLIP_TOKENS = 166;

/** 行配置：本 agent 账本域（只读面单源）+ 投影身份 */
export interface SessionQueryRowOptions {
  /** 账本域根（agents/<id>/ 或影子物化域 children/<cid>/） */
  agentDir: string;
  /** 投影身份（viewer——账本行的 agent_id 判定基准） */
  agentId: string;
}

/** 会话键词法闸（对桶键 a~b / uuid / 群 gid；禁路径分隔与遍历） */
const CONVERSATION_KEY = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;

/** 回放消息（本行对外形状——index 1 基，与工具返回恒等） */
interface ReplayLine {
  index: number;
  role: 'system' | 'assistant' | 'user';
  name?: string;
  content: string;
}

/**
 * 本 agent 会话回放（只读直读本域——D4 空间不变式：读面不越域）。
 * 目录/文件缺席 → undefined（调用方转 fail-loud 工具错误）。
 */
function replayConversation(
  agentDir: string,
  agentId: string,
  conversationId: string,
): ReplayLine[] | undefined {
  const dir = path.join(agentDir, 'sessions', conversationId);
  if (!fs.existsSync(path.join(dir, 'messages.jsonl'))) return undefined;
  const lines: ReplayLine[] = [];
  const summaryFile = path.join(dir, 'summary.md');
  if (fs.existsSync(summaryFile)) {
    const summary = fs.readFileSync(summaryFile, 'utf-8').trim();
    if (summary !== '') lines.push({ index: 1, role: 'system', content: summary });
  }
  for (const row of readLedger(dir).rows) {
    // 机制材料（context/event）是台账面——回放只取真实发言（主线 history 同义）
    if (row.role !== 'agent') continue;
    const mine = row.agent_id === agentId;
    lines.push({
      index: lines.length + 1,
      role: mine ? 'assistant' : 'user',
      ...(mine ? {} : { name: row.agent_id }),
      content: row.content,
    });
  }
  return lines;
}

/** 截断（UTF-16 安全——lone surrogate 防线，cr-415 同族） */
function clip(content: string): string {
  const clipped = safeClipByTokens(content, GREP_CLIP_TOKENS, false);
  return clipped === content ? content : clipped + '…(truncated)';
}

/**
 * 会话查询工具行（inject ['tools']——工具基座行在集才激活；
 * requires 闭包在目录层保证）。
 */
export function makeSessionQueryRow(options: SessionQueryRowOptions): Plugin {
  const agentDir = path.resolve(options.agentDir);
  return {
    name: 'ac-shell-rows/session-query',
    inject: ['tools'],
    apply(ctx: Context) {
      /** 目标会话解析：call.conversationId 正典；缺省回退 call.agentId（1v1 对角） */
      const conversationOf = (call: { conversationId?: string; agentId?: string }): string | undefined => {
        const id = call.conversationId ?? call.agentId;
        return typeof id === 'string' && id !== '' ? id : undefined;
      };

      /** 读本域账本（越界/缺席 = fail-loud 工具错误，不静默空集） */
      const readOf = (conversationId: string): ReplayLine[] | { error: string } => {
        if (!CONVERSATION_KEY.test(conversationId)) {
          return { error: '会话键非法：' + JSON.stringify(conversationId) };
        }
        const lines = replayConversation(agentDir, options.agentId, conversationId);
        if (lines === undefined) {
          return {
            error: '本 agent 账本无该会话：' + conversationId
              + '（本行只搜自己——跨 agent 账本不在读取面，D10 收敛）',
          };
        }
        return lines;
      };

      // ---- grep_history：本会话/本 agent 名下其他会话的正则检索 ----
      ctx.tools.register({
        name: 'grep_history',
        description:
          '按正则表达式检索本 agent 自己的会话历史（回放层，含概要）。缺省查当前会话；'
          + '传 conversation_id 可查本 agent 名下的其他会话。只读本 agent 账本——'
          + '其他 agent / user 的账本不在能力面（跨 Agent 历史请直接读文件）。',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: '正则表达式（JS RegExp 语法）' },
            conversation_id: { type: 'string', description: '目标会话键（缺省 = 当前会话；须在本 agent 账本内）' },
            limit: { type: 'number', description: '返回条数上限（默认 50，最大 250）', minimum: 1, maximum: 250 },
          },
          required: ['pattern'],
        },
        async execute(args, call) {
          const conversationId = (args.conversation_id as string | undefined) ?? conversationOf(call);
          if (!conversationId) {
            return { ok: false, error: '缺少会话上下文（conversation_id 参数或当前会话身份）' };
          }
          const pattern = String(args.pattern ?? '');
          if (!pattern.trim()) return { ok: false, error: '缺少 pattern 参数（不能为空）' };
          let regex: RegExp;
          try {
            regex = new RegExp(pattern);
          } catch (err: unknown) {
            return { ok: false, error: '无效的正则表达式 "' + pattern + '": ' + String(err) };
          }
          const history = readOf(conversationId);
          if (!Array.isArray(history)) return { ok: false, error: history.error };
          const limit = Math.min(GREP_LIMIT_MAX, Math.max(1, Number(args.limit) || 50));
          const matches: Array<{ index: number; role: string; name?: string; content: string }> = [];
          for (const line of history) {
            if (matches.length >= limit) break;
            if (!regex.test(line.content)) continue;
            matches.push({
              index: line.index,
              role: line.role,
              ...(line.name !== undefined ? { name: line.name } : {}),
              content: clip(line.content),
            });
          }
          return {
            ok: true,
            output: {
              conversation_id: conversationId,
              total: history.length,
              count: matches.length,
              ...(matches.length >= limit ? { note: '已达返回上限 ' + limit + ' 条（收窄 pattern）' } : {}),
              matches,
            },
          };
        },
      });

      // ---- read_history：本会话分页回放 ----
      ctx.tools.register({
        name: 'read_history',
        description:
          '分页读取本 agent 自己的会话历史（回放层，含概要头部）。缺省读当前会话；'
          + '传 conversation_id 可读本 agent 名下的其他会话（#<标题>(<会话 id>) 引用里括号内的 id）。'
          + '只读本 agent 账本——其他 agent / user 的账本不在能力面。',
        parameters: {
          type: 'object',
          properties: {
            conversation_id: { type: 'string', description: '目标会话键（缺省 = 当前会话；须在本 agent 账本内）' },
            offset: { type: 'number', description: '起始序号（1 基，默认 1）', minimum: 1 },
            limit: {
              type: 'number',
              description: '返回条数（默认 100，最大 ' + HISTORY_PAGE_MAX + '）',
              minimum: 1,
              maximum: HISTORY_PAGE_MAX,
            },
          },
        },
        async execute(args, call) {
          const conversationId = (args.conversation_id as string | undefined) ?? conversationOf(call);
          if (!conversationId) {
            return { ok: false, error: '缺少会话上下文（conversation_id 参数或当前会话身份）' };
          }
          const history = readOf(conversationId);
          if (!Array.isArray(history)) return { ok: false, error: history.error };
          const start = Math.max(1, Math.floor(Number(args.offset) || 1));
          const limit = Math.min(HISTORY_PAGE_MAX, Math.max(1, Math.floor(Number(args.limit) || 100)));
          const slice = history.slice(start - 1, start - 1 + limit);
          const truncated = start - 1 + limit < history.length;
          return {
            ok: true,
            output: {
              conversation_id: conversationId,
              total: history.length,
              count: slice.length,
              messages: slice.map((line) => ({
                index: line.index,
                role: line.role,
                ...(line.name !== undefined ? { name: line.name } : {}),
                content: line.content,
              })),
              ...(truncated ? { truncated: true, next_offset: start + limit } : {}),
            },
          };
        },
      });

      // ---- system_status（cr-1353）：系统运行时状态自查（壳内自足聚合） ----
      // 面向 AgentChat 平台开发的诊断面：进程运行时、装配面、本 agent 会话
      // 规模、当前会话上下文占用估算。数据全部壳内现成源（process / ctx.tools
      // / sessions 目录 / 回放投影），零远程依赖——宿主缺席也照常回答。
      ctx.tools.register({
        name: 'system_status',
        description:
          '查询 AgentChat 系统运行时状态（平台开发诊断面）：进程运行时（pid/uptime/内存）、当前装配面（在册工具清单）、'
          + '本 agent 会话清单与规模（行数/字节/最后活动）、当前会话上下文占用估算（回放 token 近似）、数据根路径。'
          + 'section 可选：all（缺省）/ runtime / sessions / context。上下文估算为近似值（CJK 0.6/其他 0.3 启发式），非精确计费数。',
        parameters: {
          type: 'object',
          properties: {
            section: { type: 'string', enum: ['all', 'runtime', 'sessions', 'context'], description: '查询分区（缺省 all）' },
            conversation_id: { type: 'string', description: 'context 分区目标会话（缺省 = 当前会话）' },
          },
        },
        async execute(args, call) {
          try {
            const section = args.section === 'runtime' || args.section === 'sessions' || args.section === 'context'
              ? args.section : 'all';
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
              };
            };
            // 管理面口径（cr-1934；设计 run-level-slots §六）：注册面全量——有意区别于
            // 本 run 面（llmToolFace 经 discover / 行集 / 模式收窄）。自省「我此刻能调什么」
            // 走 help 无参目录态（读 call.face）；注册面 / 面两口径并排暴露时模型会把差异
            // 读成「SDK 漏了」（editor 12-19 现场），故显式标注口径。
            const assembly = () => {
              const names = ctx.tools.list().map((t: { name: string }) => t.name).sort();
              return { tool_count: names.length, tools: names, scope: 'registered', note: '注册面（本 Agent 进程已注册的全部工具），非本 run 工具面——本 run 可调集经菜单 / discover / 模式收窄，见 help 无参目录态' };
            };
            const sessionsOf = () => {
              const dir = path.join(agentDir, 'sessions');
              let entries: Array<{ name: string; mtimeMs: number }>;
              try {
                entries = fs.readdirSync(dir, { withFileTypes: true })
                  .filter((d) => d.isDirectory())
                  .map((d) => ({ name: d.name, mtimeMs: 0 }));
              } catch {
                return { count: 0, sessions: [] as unknown[] };
              }
              const rows = entries.map((e) => {
                const msgFile = path.join(dir, e.name, 'messages.jsonl');
                let lines = 0;
                let bytes = 0;
                let mtimeMs = e.mtimeMs;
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
              rows.sort((a, b) => (b.last_activity ?? '') .localeCompare(a.last_activity ?? ''));
              return { count: rows.length, sessions: rows.slice(0, 50) };
            };
            const contextOf = () => {
              const conversationId = (args.conversation_id as string | undefined) ?? conversationOf(call);
              if (!conversationId) return { error: '缺少会话上下文（conversation_id 参数或当前会话身份）' };
              const history = readOf(conversationId);
              if (!Array.isArray(history)) return { error: history.error };
              const totalTokens = history.reduce((sum, line) => sum + estimateTokens(line.content), 0);
              // 末 10 条（近端活跃窗口）
              const recent = history.slice(-10);
              const recentTokens = recent.reduce((sum, line) => sum + estimateTokens(line.content), 0);
              return {
                conversation_id: conversationId,
                replay_lines: history.length,
                estimated_tokens: {
                  total: totalTokens,
                  note: '近似估算（CJK 0.6/其他 0.3）——不含 system prompt 与工具 schema 注入面',
                  recent_10_messages: recentTokens,
                },
              };
            };
            if (section === 'runtime') return { ok: true, output: { section, runtime: runtime() } };
            if (section === 'sessions') return { ok: true, output: { section, agent_dir: agentDir, ...sessionsOf() } };
            if (section === 'context') {
              const ctxInfo = contextOf();
              if ('error' in ctxInfo) return { ok: false, error: String(ctxInfo.error) };
              return { ok: true, output: { section, ...ctxInfo } };
            }
            const ctxInfo = contextOf();
            return {
              ok: true,
              output: {
                section: 'all',
                runtime: runtime(),
                assembly: assembly(),
                agent_dir: agentDir,
                ...sessionsOf(),
                context: 'error' in ctxInfo ? { note: String(ctxInfo.error) } : ctxInfo,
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
