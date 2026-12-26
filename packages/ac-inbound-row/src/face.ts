// ============================================================
// face.ts —— 宿主能力面贡献行：dispatch / conversations（cr-1404 P2）
//
// 判定 Agent 的通道工具（§5.3），在宿主执行（HostToolIdentity 带 runId /
// meta——dispatch 读 meta.inboundRequestId 锚定本条入站的配对条目）。
// executor 不带工具名（registry 按贡献行的 tools[] 命中），故两工具各
// 注册一条贡献行（注册即归属，卸载自动回收）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import type { HostToolIdentity } from 'ac-host-face-core';
import type { OutboundMedia } from 'ac-inbound-core';
import type { InboundService } from './service.ts';
import { parseInboundConfig } from './config.ts';
import {
  lastRunOf,
  lastWriteOf,
  listConversations,
  probePath,
  projectHistory,
  readConversationFile,
  readWorkspaces,
  resolveConversationDirs,
  searchConversations,
  titleOf,
} from './history.ts';

const PREVIEW_CHARS = 400;
const LIST_LIMIT = 40;
/**
 * 总输出预算（cr-1418，§5.3「token 预算硬上限」）：字符数上限，约 15k token
 * 的对齐口径（对齐 Claude Code subagent descriptions 15k 预算纪律）。
 * 单会话预览截断 ≠ 总量受控——20 会话 × 400 字符仍可撑到 8k 字符。
 */
const TOTAL_CHARS_BUDGET = 40_000;

export interface InboundFaceOptions { dataRoot: string; }

const err = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });

/** 可用工作区清单（cr-1448：单源 meta/workspaces.json——解析归 history.readWorkspaces） */
export function workspacesView(dataRoot: string): Array<{ id: string; name: string }> {
  return readWorkspaces(dataRoot).map((w) => ({ id: w.id, name: w.name }));
}

/**
 * 会话近况读面（判定输入；roster + 各会话最近一条正文预览）。
 * cr-1453 两处修正：
 *  · 性能——原实现 fs.readFileSync 全文件再取末行（实测全库 860MB/1500
 *    会话，单次 tools 调用读数百 MB）；改 history.listConversations 尾部
 *    64KB 读取 + mtime 排序。
 *  · 可用性——带 title（meta/sessions 的会话标题，用户说「那个会话」时
 *    判定者靠它对齐）。
 */
export function conversationsView(dataRoot: string, agentFilter?: string, limit = 20): Array<Record<string, unknown>> {
  const all = listConversations(dataRoot, {
    ...(agentFilter !== undefined ? { agent: agentFilter } : {}),
    limit: Math.min(limit, LIST_LIMIT),
    previewChars: PREVIEW_CHARS,
  });
  // 总量预算（cr-1418）：按时间序取，累计超出即停（宁可少给也不撑爆上下文）
  const picked: Array<Record<string, unknown>> = [];
  let used = 0;
  for (const item of all) {
    const row = {
      agent: item.agent,
      conversationId: item.conversationId,
      ...(item.title !== undefined ? { title: item.title } : {}),
      preview: item.preview,
      lastAt: item.lastAt,
    };
    const cost = JSON.stringify(row).length;
    if (used + cost > TOTAL_CHARS_BUDGET) break;
    picked.push(row);
    used += cost;
  }
  return picked;
}

/**
 * Agent 名册 + 忙闲（cr-1453 次要项）：判定者盲派问题的直接解——「谁在跑、
 * 闲不闲」由配对表的在飞条目统计得出（宿主侧事实，非猜测）。
 */
export function rosterView(dataRoot: string, pairings: Array<{ status: string; conversationId: string; source: { channel: string } }>): Array<Record<string, unknown>> {
  let agents: string[] = [];
  try {
    agents = fs.readdirSync(path.join(dataRoot, 'agents')).filter((a) => !a.startsWith('.'));
  } catch { /* 无 agents 域 */ }
  // 会话所属 agent：agents/<agent>/sessions/<conv>
  const ownerOf = new Map<string, string>();
  for (const agent of agents) {
    let sessions: string[] = [];
    try { sessions = fs.readdirSync(path.join(dataRoot, 'agents', agent, 'sessions')); } catch { continue; }
    for (const sid of sessions) ownerOf.set(sid, agent);
  }
  const busy = new Map<string, number>();
  for (const p of pairings) {
    if (p.status !== 'pending' && p.status !== 'awaiting_answer') continue;
    const owner = ownerOf.get(p.conversationId);
    if (owner !== undefined) busy.set(owner, (busy.get(owner) ?? 0) + 1);
  }
  return agents
    .map((agent) => ({
      agent,
      active: busy.get(agent) ?? 0,
      sessions: [...ownerOf.values()].filter((a) => a === agent).length,
    }))
    .sort((a, b) => b.active - a.active || b.sessions - a.sessions);
}

/** 在飞/已结算判定的可读视图（cr-1453：dispatch_status 单一投影口） */
interface DispatchRecordLike {
  requestId: string;
  source: { channel: string };
  conversationId: string;
  runId?: string;
  status: string;
  createdAt: number;
  settledAt?: number;
  sentAt?: number;
  expiredAt?: number;
  dispatchNote?: string;
  digest?: boolean;
  /** 所属任务票（cr-1600）：dispatch_status 任务维度的过滤键 */
  ticketId?: string;
}

/** 卡住判据：在跑但账本 10 分钟无写入（长任务也会写步进行——静默即异常） */
const STALL_MS = 10 * 60_000;

function dispatchRecordView(dataRoot: string, rec: DispatchRecordLike): Record<string, unknown> {
  const dirs = resolveConversationDirs(dataRoot, rec.conversationId);
  let lastWrite = 0;
  for (const dir of dirs) lastWrite = Math.max(lastWrite, lastWriteOf(dir));
  const run = dirs.length > 0 ? (lastRunOf(readConversationFile(dirs[0]).rows) ?? null) : null;
  let verdict: 'running' | 'stalled' | 'done' | 'failed' | 'not_started' | 'settled_unrecorded' | 'expired' | 'cancelled';
  if (rec.status === 'expired') {
    verdict = 'expired';
  } else if (rec.status === 'cancelled') {
    // 人撤回（cr-1600 任务账 stop 的配对侧协作）：run 可能仍在收尾，终稿不再回发
    verdict = 'cancelled';
  } else if (rec.status === 'sent' || rec.status === 'settled') { // 配对状态词 settled（cr-1620 自 completed 改名——与下一行 run 收束词 completed 分开）
    verdict = run !== null && run.finish !== 'completed' ? 'failed' : 'done';
  } else if (rec.runId === undefined) {
    // 分派已受理但目标 run 从未起（权限门拦下 / 壳未拉起 / 通道投递失败）
    verdict = 'not_started';
  } else if (run !== null && run.run === rec.runId) {
    // run 已收束但配对未结算（settle 帧丢失的边界态）
    verdict = 'settled_unrecorded';
  } else if (lastWrite > 0 && Date.now() - lastWrite > STALL_MS) {
    verdict = 'stalled';
  } else {
    verdict = 'running';
  }
  return {
    request_id: rec.requestId,
    conversation_id: rec.conversationId,
    channel: rec.source.channel,
    status: rec.status,
    verdict,
    ...(rec.runId !== undefined ? { run_id: rec.runId } : {}),
    ...(rec.dispatchNote !== undefined ? { note: rec.dispatchNote } : {}),
    ...(rec.digest === true ? { digest: true } : {}),
    ...(rec.ticketId !== undefined ? { ticket_id: rec.ticketId } : {}),
    created_at: new Date(rec.createdAt).toISOString(),
    age_min: Math.round((Date.now() - rec.createdAt) / 60000),
    ...(rec.settledAt !== undefined ? { settled_at: new Date(rec.settledAt).toISOString() } : {}),
    ...(rec.sentAt !== undefined ? { sent_at: new Date(rec.sentAt).toISOString() } : {}),
    ...(lastWrite > 0 ? { last_write_at: new Date(lastWrite).toISOString() } : {}),
    run,
  };
}

/**
 * 从配置读出判定 Agent id（cr-1438：工具/段按此门控；cr-1899：判定者住全局块
 * inbound.reception——一个职位一个 id，通道级 receptionAgentId 已退役不读）。
 * 解析归一走 parseInboundConfig（与行侧同一口径——块非法即空门控，工具不下发）。
 */
function receptionAgentsOf(ctx: Context): string[] {
  try {
    const cfgSvc = ctx.get('config', false) as { get<T>(k: string, f?: T): T | undefined } | undefined;
    const agentId = parseInboundConfig(cfgSvc?.get('inbound')).reception?.agentId;
    return agentId === undefined ? [] : [agentId];
  } catch { return []; }
}

export function makeInboundFaceRows(options: InboundFaceOptions): Plugin {
  return {
    name: 'ac-inbound-row/inbound-face',
    inject: ['hostFaceRegistry', 'inbound'],
    apply(ctx: Context) {
      const registry = ctx.get('hostFaceRegistry') as {
        contribute(c: Context, key: string, x: HostFaceContribution): void;
        resync?(): void;
      };
      const svc = ctx.get('inbound') as InboundService;
      // 判定 Agent 全集（cr-1438）：工具与段都挂这个门控——否则 host-face-client
      // 在骨架行 → 全系统每个 Agent 都会看到 dispatch/reply/notify 并被注入判定者提示
      const gate: { agents: string[] } = { agents: receptionAgentsOf(ctx) };
      // 判定者热切换 → 契约需跟着变（工具 gate 与段 gate 都依赖它）
      ctx.on('config/changed', () => {
        const next = receptionAgentsOf(ctx);
        if (next.length === gate.agents.length && next.every((a) => gate.agents.includes(a))) return;
        // 共享 gate 对象被工具/段持有——就地改字段即生效，再让 registry 重写契约
        gate.agents = next;
        (registry as { resync?(): void }).resync?.();
        ctx.logger.info('[inbound] 判定者变更 → 契约重同步（新判定者：' + (next.join(',') || '无') + '）');
      });

      // ---- dispatch ----
      const dispatch: HostFaceContribution = {
        tools: [{
          name: 'dispatch',
          gate,
          description:
            '把外部 IM 用户的任务分派到目标会话（入向通道判定专用）。{continue: conversationId} 继续既有会话（delivery：补充材料=steer 注入活跃 run；同目标新任务=queue 排队，缺省 queue）；{new: agentId, template?} / {pair: agentId} 向该 Agent 开新会话（独立任务）。template 是**完整派活契约**：可携带默认 workspace / agent / digest / outputLimit / approval / model（model = 该新会话的模型覆写——运营者按模板指定，判定者只能选模板 id）——显式参数优先、模板补缺；模板字段非法或目标不存在/无权时 fail-closed 拒绝派发，不静默降级。任务账（ticket / summary）：同一件事的后续派活带 ticket=<票 id>（续投同票，票 id 见判定输入 [任务账] 段或 dispatch_status{ticket_id}；已撤回的票拒派），铸新任务给 summary（一句话任务描述，缺省取 text 首行）。回执 = 受理凭据 {requestId, conversationId, ticketId?, workspaceId, ...}（非阻塞——终稿会经通道自动回发给用户，勿在此等待）。text 为投递正文。',
          parameters: {
            type: 'object',
            properties: {
              continue: { type: 'string', description: '[continue] 目标会话 conversationId（继续既有会话；不可与 template 同用）' },
              new: { type: 'string', description: '[new] 目标 Agent id（开新会话——独立任务；可省，由模板 agent 补缺）' },
              pair: { type: 'string', description: '[pair] 目标 Agent id（同 new；保留词形）' },
              template: { type: 'string', description: '[new/pair] 路由模板 id（运营者预定义的完整派活契约；取值见 conversations 返回的 templates 清单——含 approval/workspace/agent/digest/outputLimit/model。授权键只从模板取，不收权限参数）' },
              workspace: { type: 'string', description: '[new/pair] 挂靠工作区 id（可选；取值见 conversations 返回的 workspaces 清单；缺省先取模板 workspace，模板也没有才不挂靠——开发/文件类任务必须挂靠，否则产物静默错位。模板/显式 workspace 不在可用清单 → fail-closed 拒绝派发）' },
              digest: { type: 'boolean', description: '[new/pair] 摘要出口（可选；显式值优先于模板 digest）：预期 worker 终稿为长报告/长清单时置 true——终稿先回判定会话由你产出 ≤300 字 IM 摘要（含全文指引）再 reply。缺省取模板 digest，再无则 false。注意（cr-1491）：digestMode=always（缺省）时收束都会回到你这里分流，置 true 仅在 explicit 模式下起开关作用' },
              outputLimit: { type: 'number', description: '[new/pair] 终稿字数约束（可选；显式值优先于模板 outputLimit）：正整数。会确定性地追加到投递正文的【输出约束】行（文本级约束，不是强制截断）——省得每次手写输出要求。' },
              delivery: { type: 'string', enum: ['steer', 'queue'], description: '[continue] 投递方式：steer = 补充材料，注入活跃 run 的下一步；queue = 同目标新任务，排队到本轮收束后独立 run（缺省 queue）' },
              ticket: { type: 'string', description: '[continue/new/pair] 续投到该票的 ticketId（任务账——同一件事的后续 / 补充 / 重试）。缺省 = 铸新票。已撤回（cancelled）或非本用户范围的票拒派——要重新开始请不带 ticket' },
              summary: { type: 'string', description: '一句话任务描述（任务账 decision——你理解「这件事是什么」的摘要，后续判定与重试信靠它认任务）。铸新票缺省取 text 首行；续投给则覆写票面' },
              text: { type: 'string', description: '投递给目标会话的正文' },
            },
            required: ['text'],
          },
        }],
        sections: [{
          name: 'GUIDELINES_INBOUND',
          // cr-1952：非 SECTION_ORDER 惯例名——壳侧段位解析不回落表值，动态段必须自报 order
          //（缺省 = warn 拒装，cr-1404 起即如此）。358：IM 直答契约（356）后、GUIDELINES_TIMER（360）前
          order: 358,
          text: '你是入向通道判定者：外部 IM 消息经你判定落点。可选动作——① 补充材料（对在飞任务的追加说明）→ dispatch{continue, delivery:"steer"}；② 同目标新任务 → dispatch{continue, delivery:"queue"}；③ 异目标新任务 → dispatch{new}（目标 Agent 取 conversations 的 agents 名册）；④ 闲聊/ack/元指令 → 直接文字回复（你的终稿自动回发给用户）。判据 = 投递正文自带的 pending 表 + [任务账] 段 + conversations 读近况。conversationId 只取 pending 表出现过的值，不要臆造。任务账：[任务账] 段列出本通道的任务票（等人置顶）——同一件事的后续 / 补充 / 重试 → dispatch 带 ticket=<票 id>（续投同票，不铸新）；标「不可续投」的票有在飞派活，续投会排在其后；标「等人中」的票在等用户答复，用户的下一条消息可能就是答案（交互回投自动处理，不要重复 dispatch）；铸新任务给 summary（一句话任务描述）。【结束通知】带「任务账」行时按它决定：票面 recoverable → 续投（带 ticket）或 reply 告知用户失败与下一步；done → 等用户下一步，用户要补充 / 重做时带 ticket 续投。派新任务时优先用 conversations.templates 里的路由模板（完整派活契约：workspace/agent/digest/outputLimit/approval/model；显式参数优先、模板补缺）——不要凭空猜模板名；模板字段非法或目标不存在/无权会 fail-closed 拒绝，不会静默降级。你分派的 worker 任务收束后会收到【结束通知】（含会话 id）：用 read_conversation 读该会话终稿，短终稿（≤600 字且完整）reply 原样转发，长终稿 reply 摘要 ≤300 字 + 全文/文件指引；用户视角口吻、不暴露内部细节。收到【摘要任务】信封时按其指令执行。运营者介入（cr-1890）：本轮输入若来自 WebUI 运营者——运营者在本判定会话里直接发言，不经 IM、不带入向消息头——按指令执行（查询 / 核对 / 给建议），不要再次判定意图、不要 reply 回 IM 用户；本轮无入站来源，dispatch / reply 不可用：需要派活或回信时给出建议指令由运营者决定（运营者自己的任务请在 WebUI 前台通道的判定会话下达，cr-1898——那里派活进任务账），可用的读面（conversations / read_conversation / dispatch_status）照常。',
          gate: { toolsAny: ['dispatch'], agents: gate.agents },
        }],
        executor: (_c, args, identity: HostToolIdentity) => executeDispatch(svc, args, identity),
      };
      registry.contribute(ctx, 'inbound-dispatch', dispatch);

      // ---- conversations ----
      const conversations: HostFaceContribution = {
        tools: [{
          name: 'conversations',
          gate,
          description: '读面：roster 摘要（在场 Agent）+ 各会话近况预览（判定「这条消息落哪个会话」用）+ 可用工作区清单（dispatch new 的 workspace 参数取值）+ 可用路由模板清单与字段（dispatch 的 template 参数取值——含 approval/workspace/agent/digest/outputLimit/model 与 problem 诊断）。只读。',
          parameters: {
            type: 'object',
            properties: {
              agent: { type: 'string', description: '只看某 Agent 的会话（缺省全部）' },
              limit: { type: 'number', description: '最多返回会话数（缺省 20）' },
            },
          },
        }],
        sections: [],
        executor: (_c, args, identity: HostToolIdentity) => {
          const inboundRequestId = identity.meta?.inboundRequestId;
          return {
            ok: true,
            result: {
              conversations: conversationsView(
                options.dataRoot,
                typeof args.agent === 'string' ? args.agent : undefined,
                typeof args.limit === 'number' ? args.limit : 20,
              ),
              // cr-1448：dispatch new 的 workspace 取值面（单源 workspaces.json，
              // 逐 run 现读——工作区增删即刻反映，无需重启；通道配 workspaceMenu
              // 时按白名单收窄）
              workspaces: typeof inboundRequestId === 'string' && inboundRequestId !== ''
                ? svc.workspacesOf(inboundRequestId)
                : workspacesView(options.dataRoot),
              // cr-1453：Agent 名册 + 忙闲（在飞条目归属统计——盲派问题的解）
              agents: rosterView(options.dataRoot, typeof svc.pairings === 'function' ? svc.pairings() : []),
              // cr-1499：可用路由模板清单与字段（判定者不猜模板名/字段；
              // problem 诊断在场的模板 dispatch 必拒，读面先暴露）
              templates: typeof inboundRequestId === 'string' && inboundRequestId !== ''
                ? svc.templatesOf(inboundRequestId)
                : [],
            },
          };
        },
      };
      registry.contribute(ctx, 'inbound-conversations', conversations);

      // ---- read_conversation（cr-1453：判定者的会话历史读面） ----
      // 判定者的核心痛点：只见每个会话最后一条预览 → 用户说「我和 X 上次那个
      // 会话」时只能猜。本工具读完整历史（分页）+ 标题 + 最近 run 收束态。
      // 权限：只读，跨 agent 域（判定者职责需要——D10 的「agent 只搜自己」
      // 约束的是壳内工具，宿主行读面按通道契约走）。
      const readConversation: HostFaceContribution = {
        tools: [{
          name: 'read_conversation',
          gate,
          description: '读某个会话的完整历史（分页，按时间正序）：返回 title / agent / 最近一次 run 收束态（finish，判断跑完没有；delivery——worker 投递态五词：submitted 已显式提交 / unsubmitted 有契约但未调 submit〔completed 也算未确认产出，按草稿对待并向用户如实说明〕/ carrier-absent worker 会话无提交面〔目标 Agent 未装 submit 行，产出按普通终稿对待——不是 worker 没交〕/ blocked 受阻提交〔result 写卡点〕/ none 无契约的普通会话；submitted 布尔是旧简写，判读以 delivery 为准）/ 消息列表。'
            + '用于「用户指的那个会话」对齐、提炼前情、核对任务结果。只读。缺省读最近消息段；offset/limit 翻页。',
          parameters: {
            type: 'object',
            properties: {
              conversation_id: { type: 'string', description: '目标会话 id（conversations 工具返回的 conversationId，或 dispatch 回执里的）' },
              offset: { type: 'number', description: '起始序号（1 基；缺省 = 从最新一页开始）' },
              limit: { type: 'number', description: '返回条数（缺省 40，最大 200）' },
              include_meta: { type: 'boolean', description: 'false = 只返回会话发言（message 行）。缺省 true：同时返回 context/inject（派活正文 / 注入的技能与系统事件）与 content（worker 在工具步旁说的话——提交后的补充说明住这里）' },
            },
            required: ['conversation_id'],
          },
        }],
        sections: [],
        executor: (_c, args) => {
          const conversationId = typeof args.conversation_id === 'string' ? args.conversation_id : '';
          if (conversationId === '') return err('read_conversation 需要 conversation_id');
          const dirs = resolveConversationDirs(options.dataRoot, conversationId);
          if (dirs.length === 0) {
            return err('会话不存在或账本缺席：' + conversationId + '（先用 conversations 确认会话 id）');
          }
          const includeMeta = args.include_meta !== false; // cr-1950：缺省开

          // 多域同键（同一会话在多个 agent 域有账本）：取最大文件 = 最全视角
          const files = dirs.map((dir) => readConversationFile(dir));
          files.sort((a, b) => b.rows.length - a.rows.length);
          const main = files[0];
          const history = projectHistory(main.rows, includeMeta);
          const limit = Math.min(200, Math.max(1, Number(args.limit) || 40));
          // 缺省从最新一页开始（「上次聊到哪」的自然读法）
          const explicitOffset = typeof args.offset === 'number' && Number.isFinite(args.offset);
          const start = explicitOffset
            ? Math.max(1, Math.floor(args.offset as number))
            : Math.max(1, history.length - limit + 1);
          const slice = history.slice(start - 1, start - 1 + limit);
          const nextOffset = start - 1 + limit < history.length ? start + limit : undefined;
          const prevOffset = start > 1 ? Math.max(1, start - limit) : undefined;
          const run = lastRunOf(main.rows);
          return {
            ok: true,
            result: {
              conversation_id: conversationId,
              title: titleOf(options.dataRoot, conversationId),
              domains: files.map((f) => path.relative(options.dataRoot, f.dir).replace(/\\/g, '/')),
              total: history.length,
              count: slice.length,
              offset: start,
              ...(nextOffset !== undefined ? { next_offset: nextOffset } : {}),
              ...(prevOffset !== undefined ? { prev_offset: prevOffset } : {}),
              last_write_at: new Date(Math.max(...dirs.map(lastWriteOf))).toISOString(),
              run: run ?? null,
              messages: slice,
            },
          };
        },
      };
      registry.contribute(ctx, 'inbound-read-conversation', readConversation);

      // ---- search_history（cr-1453：跨会话检索） ----
      const searchHistory: HostFaceContribution = {
        tools: [{
          name: 'search_history',
          gate,
          description: '跨会话正则检索历史发言（按会话最近写入新→旧扫描，缺省 30 个候选会话、最大 60）。'
            + '用于在全库里找「用户提过的那件事」。只读。给 conversation_id 则只搜该会话。',
          parameters: {
            type: 'object',
            properties: {
              pattern: { type: 'string', description: '正则表达式（JS RegExp 语法）' },
              conversation_id: { type: 'string', description: '只搜该会话（可选）' },
              agent: { type: 'string', description: '只搜该 Agent 的会话（可选，agent 名册见 conversations）' },
              limit: { type: 'number', description: '命中上限（缺省 100，最大 250）' },
              max_conversations: { type: 'number', description: '最多扫描会话数（缺省 30，最大 60）' },
            },
            required: ['pattern'],
          },
        }],
        sections: [],
        executor: (_c, args) => {
          const pattern = String(args.pattern ?? '');
          if (pattern.trim() === '') return err('search_history 需要 pattern');
          let regex: RegExp;
          try { regex = new RegExp(pattern); } catch (e: unknown) {
            return err('无效正则：' + (e instanceof Error ? e.message : String(e)));
          }
          const out = searchConversations(options.dataRoot, regex, {
            ...(typeof args.conversation_id === 'string' && args.conversation_id !== '' ? { conversationId: args.conversation_id } : {}),
            ...(typeof args.agent === 'string' && args.agent !== '' ? { agent: args.agent } : {}),
            limit: typeof args.limit === 'number' ? args.limit : 100,
            maxConversations: typeof args.max_conversations === 'number' ? args.max_conversations : 30,
          });
          return { ok: true, result: out };
        },
      };
      registry.contribute(ctx, 'inbound-search-history', searchHistory);

      // ---- dispatch_status（cr-1453：在飞状态可见） ----
      const dispatchStatus: HostFaceContribution = {
        tools: [{
          name: 'dispatch_status',
          gate,
          description: '查分派/任务状态（跑完没有、失败没有、卡住没有）：按 requestId 或 conversationId 精确查；按 ticket_id 查一张任务票的全部派活并附票面（状态 / 轮次 / 判定摘要 / 等人——任务账）；都不给则返回在飞 + 最近分派。'
            + '返回 status（pending/sent/expired/cancelled…）+ verdict（running/done/failed/not_started/expired/cancelled）+ 最近一次 run 的 finish（completed/error/interrupted/max-steps）。只读。',
          parameters: {
            type: 'object',
            properties: {
              request_id: { type: 'string', description: 'dispatch 回执里的 requestId（精确查）' },
              conversation_id: { type: 'string', description: '按目标会话查其分派记录' },
              ticket_id: { type: 'string', description: '按任务票查其全部派活（含已撤回）+ 票面（dispatch 回执或判定输入 [任务账] 段里的 ticketId）' },
              limit: { type: 'number', description: '最近列表条数（缺省 10，最大 50）' },
            },
          },
        }],
        sections: [],
        executor: (_c, args) => {
          const all = svc.pairings();
          const rid = typeof args.request_id === 'string' ? args.request_id : '';
          const cid = typeof args.conversation_id === 'string' ? args.conversation_id : '';
          const tid = typeof args.ticket_id === 'string' ? args.ticket_id : '';
          const limit = Math.min(50, Math.max(1, Number(args.limit) || 10));
          let records = all;
          if (rid !== '') {
            records = all.filter((r) => r.requestId === rid);
            if (records.length === 0) return err('无该 requestId 的分派记录：' + rid);
          } else if (tid !== '') {
            // 任务维度（cr-1600）：按票查其全部派活（含已撤回）；任务账在场则附票面
            const view = typeof svc.ticketView === 'function' ? svc.ticketView(tid) : undefined;
            records = all.filter((r) => r.ticketId === tid);
            if (records.length === 0 && view === undefined) {
              return err('无该票的分派记录：' + tid);
            }
            // cr-2032：票在账上但派活未登记 / 已裁剪 → 不报错，返回票面 + 空记录 + 说明
            //（判定账本实证：ticket_id 查询 7 次里 2 次票存在却报错）
            const note = records.length === 0 ? '票在账上，但派活未登记到配对表 / 已裁剪' : undefined;
            return {
              ok: true,
              result: {
                ...(view !== undefined ? { ticket: view } : {}),
                ...(note !== undefined ? { note } : {}),
                records: records.slice(0, limit).map((r) => dispatchRecordView(options.dataRoot, r)),
              },
            };
          } else if (cid !== '') {
            records = all.filter((r) => r.conversationId === cid);
            if (records.length === 0) return err('无该会话的分派记录：' + cid);
          } else {
            records = [...all]
              .filter((r) => r.status === 'pending' || r.status === 'awaiting_answer')
              .sort((a, b) => b.createdAt - a.createdAt)
              .slice(0, limit);
            const recent = [...all]
              .filter((r) => r.status !== 'pending' && r.status !== 'awaiting_answer')
              .sort((a, b) => (b.sentAt ?? b.expiredAt ?? b.settledAt ?? b.createdAt) - (a.sentAt ?? a.expiredAt ?? a.settledAt ?? a.createdAt))
              .slice(0, limit);
            return {
              ok: true,
              result: {
                active: records.map((r) => dispatchRecordView(options.dataRoot, r)),
                recent: recent.map((r) => dispatchRecordView(options.dataRoot, r)),
              },
            };
          }
          return { ok: true, result: { records: records.slice(0, limit).map((r) => dispatchRecordView(options.dataRoot, r)) } };
        },
      };
      registry.contribute(ctx, 'inbound-dispatch-status', dispatchStatus);

      // ---- workspace_stat（cr-1453 次要项：轻量核对，只读侦察） ----
      const workspaceStat: HostFaceContribution = {
        tools: [{
          name: 'workspace_stat',
          gate,
          description: '核对路径是否存在（只读侦察，限定已登记工作区内）：区分「文件真的不在」与「派过去也读不到」。'
            + '返回 exists / type（file|dir）/ sizeBytes / 所属工作区。不给内容。',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '绝对路径，或相对某个已登记工作区根的路径' },
            },
            required: ['path'],
          },
        }],
        sections: [],
        executor: (_c, args) => {
          const p = typeof args.path === 'string' ? args.path : '';
          if (p.trim() === '') return err('workspace_stat 需要 path');
          return { ok: true, result: probePath(options.dataRoot, p) };
        },
      };
      registry.contribute(ctx, 'inbound-workspace-stat', workspaceStat);

      // ---- reply（§5.3：锚定触发本 run 的入站来源；无源拒绝 fail-closed） ----
      const reply: HostFaceContribution = {
        tools: [{
          name: 'reply',
          gate,
          description: '向触发本 run 的外部 IM 用户主动发一条消息（长任务期间的进度汇报/中间结果）——锚定本源，无需指定收件人。本 run 无入站来源时拒绝（fail-closed）。终稿会自动回发，故只用于中间过程汇报。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '要发送的文本' },
              attachment: { type: 'object', description: '富媒体附件（可选，cr-1492）：正文短摘要 + 文件卡片的中间态。对象 {kind, url}——kind=image/video/voice/file，url 须可公开访问（平台拉取转存，上限 100MB）。适配器不支持时附件降级，正文照发' },
            },
            required: ['text'],
          },
        }],
        sections: [],
        executor: (_c, args, identity: HostToolIdentity) => executeReply(svc, args, identity),
      };
      registry.contribute(ctx, 'inbound-reply', reply);

      // ---- notify（显式通道收件人；无入站 run 的主动推送） ----
      const notify: HostFaceContribution = {
        tools: [{
          name: 'notify',
          gate,
          description: '向外部 IM 推送一条消息（显式指定 channel 与 openid，或 channel 缺省取该会话最近入站来源）。用于无入站 run 的主动提醒（定时唤醒后的结果通知、跨端提醒）。收件人恒须白名单成员。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '要推送的文本' },
              channel: { type: 'string', description: '通道 id（缺省 = 该会话最近入站来源的通道）' },
              openid: { type: 'string', description: '收件 openid（缺省 = 该会话最近入站来源）' },
              attachment: { type: 'object', description: '富媒体附件（可选，cr-1492）：{kind, url}——kind=image/video/voice/file，url 须可公开访问' },
            },
            required: ['text'],
          },
        }],
        sections: [],
        executor: (_c, args, identity: HostToolIdentity) => executeNotify(svc, args, identity),
      };
      registry.contribute(ctx, 'inbound-notify', notify);
    },
  } satisfies Plugin;
}

/** reply：按本 run 投递链的 inboundRequestId 反查来源三元组 → 通道发送 */
async function executeReply(
  svc: InboundService,
  args: Record<string, unknown>,
  identity: HostToolIdentity,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const reqId = identity.meta?.inboundRequestId;
  if (typeof reqId !== 'string' || reqId === '') {
    return err('reply 仅在入向 run 内可用（本 run 无入站来源——fail-closed）');
  }
  const text = typeof args.text === 'string' ? args.text : '';
  if (text.trim() === '') return err('reply 缺少 text');
  return svc.replyToSource(reqId, text, parseAttachment(args.attachment));
}

/** notify：显式 channel/openid，或按本 run 入站来源兜底 */
async function executeNotify(
  svc: InboundService,
  args: Record<string, unknown>,
  identity: HostToolIdentity,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const text = typeof args.text === 'string' ? args.text : '';
  if (text.trim() === '') return err('notify 缺少 text');
  const channel = typeof args.channel === 'string' && args.channel !== '' ? args.channel : undefined;
  const openid = typeof args.openid === 'string' && args.openid !== '' ? args.openid : undefined;
  return svc.notifySend({ text, channel, openid, attachment: parseAttachment(args.attachment), inboundRequestId: typeof identity.meta?.inboundRequestId === 'string' ? identity.meta.inboundRequestId : undefined });
}

/** attachment 参数归一（cr-1492）：{kind, url} 对象校验，非法 → undefined + 报错由调用方给出 */
function parseAttachment(v: unknown): OutboundMedia | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const kind = typeof o.kind === 'string' ? o.kind : '';
  const url = typeof o.url === 'string' ? o.url.trim() : '';
  if (url === '') return undefined;
  const kinds = new Set(['image', 'video', 'voice', 'file']);
  return { kind: kinds.has(kind) ? (kind as OutboundMedia['kind']) : 'file', url };
}

async function executeDispatch(
  svc: InboundService,
  args: Record<string, unknown>,
  identity: HostToolIdentity,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const inboundRequestId = identity.meta?.inboundRequestId;
  if (typeof inboundRequestId !== 'string' || inboundRequestId === '') {
    return err('dispatch 仅在入向判定 run 内可用（本 run 无入站来源——meta.inboundRequestId 缺席）');
  }
  const text = typeof args.text === 'string' ? args.text : '';
  if (text.trim() === '') return err('dispatch 缺少 text');
  // cr-1600 任务账：ticket = 续投到该票（缺省铸新）；summary = 判定摘要（票面 decision）
  const ticketId = typeof args.ticket === 'string' && args.ticket !== '' ? args.ticket : undefined;
  const summary = typeof args.summary === 'string' && args.summary.trim() !== '' ? args.summary : undefined;
  const ticketOpts = {
    ...(ticketId !== undefined ? { ticketId } : {}),
    ...(summary !== undefined ? { summary } : {}),
  };
  // cr-1499 模板契约：模板只作用于 new/pair（continue 目标会话已有自身
  // 配置）——显式带 template 却走 continue 属误用，fail-loud 而非静默忽略。
  const templateId = typeof args.template === 'string' && args.template !== '' ? args.template : undefined;
  const continueId = typeof args.continue === 'string' && args.continue !== '' ? args.continue : undefined;
  if (continueId !== undefined && templateId !== undefined) {
    return err('template 仅适用于 new/pair 形态（continue 目标会话已有自身配置）——fail-closed');
  }
  // new / pair 形态（§5.3）：向既有端点开新 uuid 会话（pair 与 new 同链——
  // 宿主侧无 per-openid 命名对桶语义，pair 视作 new 的同义形态）
  const explicitNew = typeof args.new === 'string' && args.new !== ''
    ? args.new
    : (typeof args.pair === 'string' && args.pair !== '' ? args.pair : undefined);
  const shared = {
    inboundRequestId,
    text,
    ...ticketOpts,
    ...(templateId !== undefined ? { templateId } : {}),
    // cr-1448 工作区挂靠：判定者按用户意图选（与 WebUI 发起会话同链）；
    // cr-1499 缺省由模板 workspace 补——校验与降级拒绝统一在服务层。
    ...(typeof args.workspace === 'string' && args.workspace !== '' ? { workspaceId: args.workspace } : {}),
    // cr-1450 摘要出口；cr-1499 显式 false 也透传（可覆盖模板 digest=true）
    ...(typeof args.digest === 'boolean' ? { digest: args.digest } : {}),
    // cr-1499 输出约束（文本级；显式优先于模板 outputLimit）
    ...(typeof args.outputLimit === 'number' ? { outputLimit: args.outputLimit } : {}),
  };
  if (explicitNew !== undefined) {
    return svc.dispatchNew({ ...shared, targetAgent: explicitNew });
  }
  if (continueId !== undefined) {
    const delivery = args.delivery === 'steer' ? 'steer' : 'queue';
    return svc.dispatchContinue({ inboundRequestId, conversationId: continueId, text, delivery, ...ticketOpts });
  }
  // 既无 continue 也无显式 new/pair：仅当模板声明了 agent 才允许——模板
  // 是完整派活契约（agent 缺省），但不得在模板未声明目标时凭模板开盲会话。
  if (templateId !== undefined) {
    const tplRes = svc.routeTemplateOf(inboundRequestId, templateId);
    if (!tplRes.ok) return err(tplRes.error);
    if (tplRes.template?.agent === undefined) {
      return err('dispatch 需要 continue 或 new/pair（模板 ' + templateId + ' 未声明 agent——不能仅凭模板开新会话）');
    }
    return svc.dispatchNew({ ...shared });
  }
  return err('dispatch 需要 continue（目标会话 conversationId）或 new/pair');
}
