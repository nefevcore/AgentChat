// ============================================================
// admin-frame.ts —— 壳内管理面控制帧
//
// 背景：goal / todo / 工具目录 / 队列这类**会话桶状态与壳内服务**住壳进程
//（只有壳内 agent-loop 与行服务才知道它们的真实态），宿主 RPC 面只能经
// 控制帧往返。帧形 = { ctrl: 'admin', op, agentId, ... }——
// 与 preview 帧同一通道（stdin 行协议 → control() → ctrl.done）。
//
// 桶键语义与主线一致：conversationId ?? agentId（目标/清单随会话桶走）。
// ============================================================
import type { Context } from '@agentchat/cordis';

/** admin 帧的 op 词表（宿主 RPC 面的壳内半边）。
 *  goal-get / todo-get / interaction-list 的宿主侧读面直接读盘（truth 在
 *  盘上），宿主不发这三个帧——词表保留（兼容壳侧回执 + 路由测试在验），
 *  交互 / reply 写面照走帧。 */
export type AdminOp =
  | 'goal-get' | 'goal-update' | 'goal-delete' | 'todo-get'
  | 'interaction-reply' | 'interaction-act' | 'interaction-list' | 'jobs-list' | 'jobs-kill' | 'session-archive' | 'subagents-stop' | 'subagents-list'
  | 'panel-presence' | 'panel-call'
  | 'run-state' | 'queue-list' | 'queue-remove' | 'queue-steer'
  | 'tool-defs' | 'tools-catalog';

export interface AdminFrame {
  ctrl: 'admin';
  op: AdminOp;
  agentId: string;
  conversationId?: string;
  /** goal-update 的补丁（字段语义与主线同：undefined = 不动） */
  patch?: Record<string, unknown>;
  /** interaction-reply / interaction-act 的目标 id */
  id?: string;
  answer?: unknown;
  /** interaction-act（cr-2119 用户侧中途动作）：动作载荷 + 幂等键 + 观看端 rev */
  action?: unknown;
  actionId?: string;
  expectedRev?: number;
  /** interaction-list 的过滤（主线 DurableInteractionFilter 子集——state/key/owner） */
  filter?: { state?: 'pending' | 'answered' | 'closed'; key?: string; owner?: string };
  /** panel-presence（P3 能力面回传）：该会话在场观看端注册的 panel types（空 = 离场）；uses = 该 type 允许反向调的工具白名单 */
  types?: Array<{ type: string; uses?: string[] }>;
  /** panel-presence 的在场 TTL（毫秒；缺省由登记表定 120s——短 TTL 容忍重连） */
  ttlMs?: number;
  /** panel-call（P3 反向调工具）：来源面板 type + 目标工具与参数（id = 来源 interaction id） */
  panelType?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/**
 * panel-call 的 L3 黑名单（设计 §3.5 反向调工具三级）：机制载体与模型级动作
 * 不对面板组件开直调——组件发 followUp 落 user 消息，Agent 自己调工具走正常门。
 * 写文件 / 命令不在表内：它们走 L2（权限门 panelCall 臂恒弹卡）。
 */
const PANEL_CALL_FORBIDDEN: ReadonlySet<string> = new Set([
  'run_code', 'invoke', 'submit', 'ask_questions', 'show_form', 'show_panel', 'update_form',
  'spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent', 'define_executor', 'forget_executor',
  'restart_shell', 'restart_host', 'install_plugin', 'unregister_plugin', 'register_plugin',
  'timer', 'goal', 'todo',
]);

/** ctx.panelPresence 窄面（ac-panel 行的在场登记表；行缺席 = 软取 undefined） */
interface PanelPresenceLike {
  apply(frame: { agentId: string; conversationId?: string; types: Array<{ type: string; uses?: string[] }>; ttlMs?: number }): void;
  lookup(key: string, panelType: string): { type: string; uses?: string[] } | undefined;
}

/** 桶键（会话级优先——与主线 goal/todo 服务同口径） */
function bucketKeyOf(frame: AdminFrame): string {
  return frame.conversationId ?? frame.agentId;
}

function requireService<T>(ctx: Context, key: string, label: string): T {
  const service = ctx.get(key, false) as T | undefined;
  if (service === undefined) throw new Error(label + ' 服务缺席——行集不含该行');
  return service;
}

/** 帧执行（纯路由——域规则全在 owning 服务；异常经 ctrl.error 回执） */
export function handleAdminFrame(ctx: Context, frame: AdminFrame): unknown {
  const key = bucketKeyOf(frame);
  if (frame.op === 'goal-get') {
    const goals = requireService<{ snapshot(agentId: string, key: string): unknown }>(ctx, 'goals', 'goals');
    return { goal: goals.snapshot(frame.agentId, key) };
  }
  if (frame.op === 'goal-update') {
    const goals = requireService<{ update(agentId: string, key: string, patch: Record<string, unknown>): unknown }>(ctx, 'goals', 'goals');
    const raw = frame.patch ?? {};
    const patch = {
      ...(typeof raw.objective === 'string' ? { objective: raw.objective } : {}),
      ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
      ...(typeof raw.status === 'string' && raw.status !== '' ? { status: raw.status } : {}),
      ...(typeof raw.blocked_reason === 'string' && raw.blocked_reason !== '' ? { blockedReason: raw.blocked_reason } : {}),
      ...(typeof raw.max_rounds === 'number' && Number.isFinite(raw.max_rounds) ? { maxRounds: raw.max_rounds } : {}),
    };
    return { goal: goals.update(frame.agentId, key, patch) };
  }
  if (frame.op === 'goal-delete') {
    const goals = requireService<{ remove(agentId: string, key: string): unknown }>(ctx, 'goals', 'goals');
    return { goal: goals.remove(frame.agentId, key), deleted: true };
  }
  if (frame.op === 'interaction-reply') {
    const durable = requireService<{ reply(id: string, answer: unknown): unknown }>(ctx, 'durableInteraction', 'durableInteraction');
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（interaction-reply）');
    return durable.reply(frame.id, frame.answer ?? null);
  }
  if (frame.op === 'interaction-act') {
    // 用户侧中途动作（cr-2119）：kind 须声明 'act'；不改 state；acted 事件由
    // 行服务 emit（ac-panel 据此 relayReply 回投）
    const durable = requireService<{ act(id: string, input: { action: unknown; actionId?: string; expectedRev?: number }): unknown }>(ctx, 'durableInteraction', 'durableInteraction');
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（interaction-act）');
    return durable.act(frame.id, {
      action: frame.action ?? null,
      ...(frame.actionId !== undefined ? { actionId: frame.actionId } : {}),
      ...(frame.expectedRev !== undefined ? { expectedRev: frame.expectedRev } : {}),
    });
  }
  if (frame.op === 'interaction-list') {
    const durable = requireService<{ list(filter?: { state?: 'pending' | 'answered' | 'closed'; key?: string; owner?: string }): unknown[] }>(ctx, 'durableInteraction', 'durableInteraction');
    return { interactions: durable.list(frame.filter) };
  }
  if (frame.op === 'panel-presence') {
    // P3 能力面回传（cr-2120）：前端注册的 panel types 随会话 ws 订阅报给宿主，
    // 宿主广播到全部活壳——壳按会话键存登记表（show_panel 的 discover / execute
    // 与 panel-call 的 uses 约束读它）。行缺席（ac-panel 未装）= 静默忽略：没有读者。
    const presence = ctx.get('panelPresence', false) as PanelPresenceLike | undefined;
    presence?.apply({
      agentId: frame.agentId,
      ...(frame.conversationId !== undefined ? { conversationId: frame.conversationId } : {}),
      types: Array.isArray(frame.types) ? frame.types : [],
      ...(frame.ttlMs !== undefined ? { ttlMs: frame.ttlMs } : {}),
    });
    return { ok: true };
  }
  if (frame.op === 'panel-call') {
    // P3 反向调工具（cr-2120）：面板组件 api.callTool → 宿主 RPC panel/tool-call
    //（活壳枚举 / 盘上定位拉起照 interaction/reply）→ 本帧。三级门控的壳内半边：
    // L3 机制载体 / 模型级动作不开直调；uses 约束 = 登记时该 type 声明的白名单
    //（缺席 / 未声明不约束）；其余 L1 / L2 交 tools.execute——门视野外放行，
    // 有 risk / needPermission 的交权限门（panelCall 臂：ask 恒弹卡）。
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（panel-call）');
    if (typeof frame.panelType !== 'string' || frame.panelType === '') throw new Error('admin 帧缺 panelType（panel-call）');
    if (typeof frame.name !== 'string' || frame.name === '') throw new Error('admin 帧缺 name（panel-call）');
    // 归属核验（宿主枚举面协议）：本壳不持此交互 / 它不是该 type 的面板 →
    // not-found，宿主据此换下一壳（与 interaction/reply 同协议）。没有这一步，
    // 伪造的 id 会落到枚举序首个活壳执行——面板反向调用的身份根是「本壳持有
    // 这张卡」，不是帧里自报的 agentId。
    const durable = ctx.get('durableInteraction', false) as
      | { get(id: string): { kind?: unknown; payload?: { type?: unknown } } | undefined }
      | undefined;
    const rec = durable?.get(frame.id);
    if (durable === undefined || rec === undefined
      || typeof rec.kind !== 'string' || !rec.kind.startsWith('panel:')
      || rec.payload?.type !== frame.panelType) {
      return { status: 'not-found' };
    }
    if (PANEL_CALL_FORBIDDEN.has(frame.name)) {
      throw new Error(`工具 ${frame.name} 是机制载体 / 模型级动作，不对面板组件开直调——组件发 followUp（落 user 消息），由 Agent 自己调用`);
    }
    const presence = ctx.get('panelPresence', false) as PanelPresenceLike | undefined;
    const uses = presence?.lookup(key, frame.panelType)?.uses;
    if (uses !== undefined && !uses.includes(frame.name)) {
      throw new Error(`工具 ${frame.name} 不在面板 ${frame.panelType} 登记的 uses 白名单内（${uses.join(', ')}）——组件只能调登记时声明的工具`);
    }
    const tools = requireService<{ execute(call: Record<string, unknown>): Promise<unknown> }>(ctx, 'tools', 'tools');
    return tools.execute({
      name: frame.name,
      args: frame.args ?? {},
      agentId: frame.agentId,
      ...(frame.conversationId !== undefined && frame.conversationId !== '' ? { conversationId: frame.conversationId } : {}),
      panelCall: true,
      panelInteraction: frame.id,
      panelType: frame.panelType,
    });
  }
  if (frame.op === 'jobs-list') {
    const jobs = requireService<{ list(ownerAgentId?: string): unknown[] }>(ctx, 'jobs', 'jobs');
    return { jobs: jobs.list() };
  }
  if (frame.op === 'jobs-kill') {
    const jobs = requireService<{ kill(id: string, ownerAgentId?: string, reason?: string): unknown }>(ctx, 'jobs', 'jobs');
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（jobs-kill）');
    return jobs.kill(frame.id);
  }
  if (frame.op === 'subagents-stop') {
    const subs = requireService<{ stopOp(childId: string): Promise<{ stopped: boolean }> }>(ctx, 'subagents', 'subagents');
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（subagents-stop）');
    return subs.stopOp(frame.id);
  }
  if (frame.op === 'subagents-list') {
    // 在场清单（含 busy/exited 进程内态——宿主 subagents/list 盘读面叠加
    // 活态的来源；纯路由同上，域规则在 ShellSubagentService.listOp）
    const subs = requireService<{ listOp(): unknown[] }>(ctx, 'subagents', 'subagents');
    return { agents: subs.listOp() };
  }
  if (frame.op === 'session-archive') {
    const archive = requireService<{ requestArchive(uuid: string): Promise<void> }>(ctx, 'archive', 'archive');
    if (frame.conversationId === undefined || frame.conversationId === '') throw new Error('admin 帧缺 conversationId（session-archive）');
    // 受理语义：归档编排（整理 run 分钟级 + 重建）壳内后台执行，帧立即
    // 返回——await 全流程会撞宿主 ipc 15s 回帧超时（用户侧「归档触发失败:
    // ipc回帧超时」）；执行结果由 archive/completed 广播面呈报，失败仅落日志。
    void archive.requestArchive(frame.conversationId).catch((err: unknown) => {
      ctx.logger.warn('[archive] 归档请求失败（' + frame.conversationId + '）: ' + String(err));
    });
    return { triggered: true, conversationId: frame.conversationId };
  }
  if (frame.op === 'tool-defs') {
    // 生效工具集（agents/tool-defs 估算面——Token 仪表固定开销）
    const conversation = requireService<{ toolDefs(conversationId?: string): unknown }>(ctx, 'conversation', 'conversation');
    return conversation.toolDefs(frame.conversationId);
  }
  if (frame.op === 'tools-catalog') {
    // 全量工具目录（tools/list 的壳内半边——注册面 + owner 分组锚点）
    const conversation = requireService<{ toolsCatalog(): unknown[] }>(ctx, 'conversation', 'conversation');
    return { tools: conversation.toolsCatalog() };
  }
  if (frame.op === 'run-state') {
    // 串行化门快照（宿主 runs/snapshot 活跃集——只读，不拉起 run）
    const conversation = requireService<{ runState(): unknown }>(ctx, 'conversation', 'conversation');
    return conversation.runState();
  }
  if (frame.op === 'queue-list' || frame.op === 'queue-remove' || frame.op === 'queue-steer') {
    // next-turn 排队面（排队 UI 数据面——读写都在壳内 ConversationMachine）
    const conversation = requireService<{
      queue(conversationId?: string): unknown[];
      removeQueued(id: string): boolean;
      steerQueued(id: string): Promise<'steered' | 'requeued' | 'not-found'>;
    }>(ctx, 'conversation', 'conversation');
    if (frame.op === 'queue-list') return { items: conversation.queue(frame.conversationId) };
    if (frame.id === undefined || frame.id === '') throw new Error('admin 帧缺 id（' + frame.op + '）');
    if (frame.op === 'queue-remove') return { removed: conversation.removeQueued(frame.id) };
    return conversation.steerQueued(frame.id).then((outcome) => ({ outcome }));
  }
  // op 在类型层已被上面的分支穷尽，但运行时可能收到更新版宿主的新 op——按 string 再判一次
  const op: string = frame.op;
  if (op === 'todo-get') {
    const todos = requireService<{ list(agentId: string, key: string): unknown[] }>(ctx, 'todos', 'todos');
    return { todos: todos.list(frame.agentId, key) };
  }
  // 未登记的 op 必须 fail-loud：旧版壳对新 op 曾落到「todo 清单」兜底，宿主枚举面
  // 会把这份无关回执当作命中（cr-2120 运行时实测：伪造 interaction id 的
  // panel-call 被上一代壳以 { todos: [] } 应答）——换代窗口里错答比不应答更坏。
  throw new Error('未知 admin op：' + op);
}
