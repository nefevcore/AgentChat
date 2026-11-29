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
import type { InboundService } from './service.ts';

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

/** 可用工作区清单（cr-1448：单源 meta/workspaces.json——与 WebUI 同一份） */
export function workspacesView(dataRoot: string): Array<{ id: string; name: string }> {
  let raw: unknown = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'workspaces.json'), 'utf8'));
  } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: Array<{ id: string; name: string }> = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const id = typeof w.id === 'string' ? w.id : '';
    if (id === '') continue;
    out.push({ id, name: typeof w.name === 'string' && w.name !== '' ? w.name : id });
  }
  return out;
}

/** 会话近况读面（判定输入；roster + 各会话最近一条正文预览） */
export function conversationsView(dataRoot: string, agentFilter?: string, limit = 20): Array<Record<string, unknown>> {
  const root = path.join(dataRoot, 'agents');
  let agents: string[] = [];
  try { agents = fs.readdirSync(root); } catch { return []; }
  const out: Array<Record<string, unknown>> = [];
  for (const agent of agents) {
    if (agentFilter !== undefined && agent !== agentFilter) continue;
    let sessions: string[] = [];
    try { sessions = fs.readdirSync(path.join(root, agent, 'sessions')); } catch { continue; }
    for (const sid of sessions) {
      const file = path.join(root, agent, 'sessions', sid, 'messages.jsonl');
      let preview = '';
      let lastAt = 0;
      try {
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');
        for (let i = lines.length - 1; i >= 0; i--) {
          const row = JSON.parse(lines[i]) as { type?: string; content?: unknown; ts?: number; timestamp?: string };
          if (row.type === 'message' && typeof row.content === 'string' && row.content !== '') {
            preview = row.content.slice(0, PREVIEW_CHARS);
            lastAt = typeof row.ts === 'number' ? row.ts : (typeof row.timestamp === 'string' ? Date.parse(row.timestamp) || 0 : 0);
            break;
          }
        }
      } catch { /* 账本缺席/坏行跳过 */ }
      out.push({ agent, conversationId: sid, preview, lastAt });
    }
  }
  out.sort((a, b) => Number(b.lastAt ?? 0) - Number(a.lastAt ?? 0));
  // 总量预算（cr-1418）：按时间序取，累计超出即停（宁可少给也不撑爆上下文）
  const picked: Array<Record<string, unknown>> = [];
  let used = 0;
  for (const item of out.slice(0, Math.min(limit, LIST_LIMIT))) {
    const cost = JSON.stringify(item).length;
    if (used + cost > TOTAL_CHARS_BUDGET) break;
    picked.push(item);
    used += cost;
  }
  return picked;
}

/** 从配置读出全部判定 Agent id（cr-1438：工具/段按此门控） */
function receptionAgentsOf(ctx: Context): string[] {
  try {
    const cfgSvc = ctx.get('config', false) as { get<T>(k: string, f?: T): T | undefined } | undefined;
    const raw = cfgSvc?.get('inbound') as { channels?: Array<{ receptionAgentId?: unknown; enabled?: unknown }> } | undefined;
    const out = new Set<string>();
    for (const c of raw?.channels ?? []) {
      if (c.enabled === false) continue;
      if (typeof c.receptionAgentId === 'string' && c.receptionAgentId !== '') out.add(c.receptionAgentId);
    }
    return [...out];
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
            '把外部 IM 用户的任务分派到目标会话（入向通道判定专用）。{continue: conversationId} 继续既有会话（lane/placement：补充材料=next-step/steer 注入活跃 run；同目标新任务=next-turn 排队）；{new: agentId, template?} / {pair: agentId} 向该 Agent 开新会话（独立任务）。回执 = 受理凭据 {requestId, conversationId}（非阻塞——终稿会经通道自动回发给用户，勿在此等待）。text 为投递正文。',
          parameters: {
            type: 'object',
            properties: {
              continue: { type: 'string', description: '[continue] 目标会话 conversationId（继续既有会话）' },
              new: { type: 'string', description: '[new] 目标 Agent id（开新会话——独立任务）' },
              pair: { type: 'string', description: '[pair] 目标 Agent id（同 new；保留词形）' },
              template: { type: 'string', description: '[new/pair] 路由模板 id（授权键从模板取，不收权限参数）' },
        workspace: { type: 'string', description: '[new/pair] 挂靠工作区 id（可选；取值见 conversations 工具返回的 workspaces 清单——用户提到「在工作区 X 里做」时按名称对应到 id；缺省不挂靠，任务落在无工作区上下文）' },
        digest: { type: 'boolean', description: '[new/pair] 摘要出口（可选）：预期 worker 终稿为长报告/长清单时置 true——终稿不直接回发用户，先回判定会话由你产出 ≤300 字 IM 摘要（含全文指引）再 reply 发送。防碎片轰炸与平台 5 条被动上限。缺省 false（原样回发）' },
              lane: { type: 'string', enum: ['next-step', 'next-turn'], description: '[continue] 投递档（缺省 next-turn）' },
              placement: { type: 'string', enum: ['steer', 'next-run'], description: '[continue] 投递方式（缺省由 lane 推导）' },
              text: { type: 'string', description: '投递给目标会话的正文' },
            },
            required: ['text'],
          },
        }],
        sections: [{
          name: 'GUIDELINES_INBOUND',
          text: '你是入向通道判定者：外部 IM 消息经你判定落点。可选动作——① 补充材料（对在飞任务的追加说明）→ dispatch{continue, lane:"next-step"}；② 同目标新任务 → dispatch{continue, lane:"next-turn"}；③ 异目标新任务 → dispatch{new}（暂未接入，遇到时告知用户稍后支持）；④ 闲聊/ack/元指令 → 直接文字回复（你的终稿自动回发给用户）。判据 = 投递正文自带的 pending 表 + conversations 读近况。conversationId 只取 pending 表出现过的值，不要臆造。预期产出长报告/长清单的任务（整理、汇总、分析类）→ dispatch{new, digest: true}：worker 终稿会先回到你这里，产出 ≤300 字摘要（带全文/文件指引）再 reply 发给用户。收到【摘要任务】信封时按其指令执行。',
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
          description: '读面：roster 摘要（在场 Agent）+ 各会话近况预览（判定「这条消息落哪个会话」用）+ 可用工作区清单（dispatch new 的 workspace 参数取值）。只读。',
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
            },
          };
        },
      };
      registry.contribute(ctx, 'inbound-conversations', conversations);

      // ---- reply（§5.3：锚定触发本 run 的入站来源；无源拒绝 fail-closed） ----
      const reply: HostFaceContribution = {
        tools: [{
          name: 'reply',
          gate,
          description: '向触发本 run 的外部 IM 用户主动发一条消息（长任务期间的进度汇报/中间结果）——锚定本源，无需指定收件人。本 run 无入站来源时拒绝（fail-closed）。终稿会自动回发，故只用于中间过程汇报。',
          parameters: {
            type: 'object',
            properties: { text: { type: 'string', description: '要发送的文本' } },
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
  return svc.replyToSource(reqId, text);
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
  return svc.notifySend({ text, channel, openid, inboundRequestId: typeof identity.meta?.inboundRequestId === 'string' ? identity.meta.inboundRequestId : undefined });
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
  // new / pair 形态（§5.3）：向既有端点开新 uuid 会话（pair 与 new 同链——
  // 宿主侧无 per-openid 命名对桶语义，pair 视作 new 的同义形态）
  const newTarget = typeof args.new === 'string' ? args.new : (typeof args.pair === 'string' ? args.pair : undefined);
  if (newTarget !== undefined) {
    // cr-1448 工作区校验：单源 meta/workspaces.json（可选 workspaceMenu 白名单收窄）
    if (typeof args.workspace === 'string' && args.workspace !== '') {
      const list = svc.workspacesOf(inboundRequestId);
      if (!list.some((w) => w.id === args.workspace)) {
        return err('workspace 不在可用工作区清单内：' + args.workspace
          + (list.length > 0 ? '（可选：' + list.map((w) => w.id + '=' + w.name).join(' / ') + '）' : '（本机无工作区登记）'));
      }
    }
    return svc.dispatchNew({
      inboundRequestId,
      targetAgent: newTarget,
      text,
      ...(typeof args.template === 'string' && args.template !== '' ? { templateId: args.template } : {}),
      // cr-1448 工作区挂靠：判定者按用户意图选（与 WebUI 发起会话同链）
      ...(typeof args.workspace === 'string' && args.workspace !== '' ? { workspaceId: args.workspace } : {}),
      // cr-1450 摘要出口
      ...(args.digest === true ? { digest: true } : {}),
    });
  }
  const target = typeof args.continue === 'string' ? args.continue : '';
  if (target === '') return err('dispatch 需要 continue（目标会话 conversationId）或 new/pair');
  const lane = args.lane === 'next-step' ? 'next-step' : 'next-turn';
  const placement = args.placement === 'steer' || args.placement === 'next-run'
    ? args.placement
    : (lane === 'next-step' ? 'steer' : 'next-run');
  return svc.dispatchContinue({ inboundRequestId, conversationId: target, text, lane, placement });
}
