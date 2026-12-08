// ============================================================
// ac-conversation/src/conversation-block.ts —— CONVERSATION 段（cr-881，
// 自 ac-system-prompt 尾档对话信息块整体迁移；群成员表（user 隐式成员首位
// 并入）、自会话对角线标注、群场景不渲染 1v1 对话对象行（M26））。
// 尾档 prepend 收敛式随段注册制退役，次序由 CONVERSATION 具名位（900）
// 承载——system 的绝对收尾段（日期行 DATETIME 910 位已随 cr-1182 退役，走消息流）。
//
// cr-1520 A6（用户裁决）：会话对象只从**会话键**推导，不读 request.sender /
// request.source——「和谁说话」是会话键的事实，「谁触发本轮」是另一维；
// 此前按 sender 渲染让机制信的凑合 sender 污染对话对象行（正是信封分形
// 要分离的两维）。pair 形取 ≠agent 一侧；a~a 对角线标注自会话；uuid /
// group / 裸 id 形走 [当前会话]。
//
// cr-1650 群节奏引导：群成员 run 的 before-run 注入一行 `[引导 群聊节奏]`
//（近窗群帖数 / 本 Agent 发言数 / 超阈值告警 / 本次唤醒的帖里几条 @你）——
// **不进 system prompt**：900 区是 system 尾段，一变即整段历史的 KV 前缀全
// 失效，而节奏数字每 run 都变；注入落消息数组尾部（触发消息之后），落账后
// 按原位 wrapper 回放（与日期锚同构，回放字节 = 模型 run 内所见）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-agent-loop'; // loop/before-run 事件类型增强（type-only）
import { displayNameOf } from 'ac-agents';
import { parseKey } from 'ac-conv-keys';

/** 群信息简化形状（ctx.group 可选能力解析） */
export interface ConversationGroupInput {
  name: string;
  members: string[];
  description?: string;
}

/** 群节奏面（cr-1650——GroupShim.recentPosts 返回形）：近窗计数 + 本次唤醒面
 *  （viewer 末位发言之后的成员帖）的提及统计 */
export interface GroupPulse {
  total: number;
  mine: number;
  wake: { count: number; mentioned: number };
}

/** ctx.group 消费面（可选能力：get 必在；recentPosts 垫片独有——缺席则不注引导） */
interface GroupFace {
  get(id: string): ConversationGroupInput | undefined;
  recentPosts?(groupId: string, viewer: string, sinceMs: number): GroupPulse;
}

/** 注入来源词（cr-1104 注册制「包名:语义」；回放档 wrapper——缺省即可） */
export const GROUP_RHYTHM_SOURCE = 'ac-conversation:group-rhythm';

/** 群节奏窗（cr-1650）——行文「近 1 小时」由此派生 */
const RHYTHM_WINDOW_MS = 60 * 60 * 1000;
/** 群节奏告警阈值缺省（窗内群帖数；settings.group.rhythmThreshold 覆盖）——
 *  实测：四人群正常热聊 ≤ 51 帖/时，对账风暴 100–260 帖/时 */
const RHYTHM_THRESHOLD_DEFAULT = 60;

/** 对话信息块装配输入 */
interface ConversationBlockInput {
  /** 本 Agent id（pair 键形反演对端的锚；缺席 = 无法反演，走 [当前会话]） */
  agentId?: string;
  conversationId?: string;
  labelOf: (id: string) => string;
  group?: ConversationGroupInput | null;
}

/**
 * 群键解析（cr-1650）：成员流键 gid~self 取左段查册（与 GROUP_CONTRACT 的
 * `cid === gid + '~' + agent` 同判据），群本体键 g-<gid> 用原键（parseKey
 * 剥前缀仅为判形）。此前直把会话键传给 get——垫片 get 只认 gid（assertGid
 * 拒 ~），成员流恒 undefined：群块对群成员 run 从未渲染，且 1v1 对象行把 gid
 * 当对端。查册不中 = undefined（非群会话，走原分支）。
 */
export function groupKeyOf(group: GroupFace | undefined, key: string | undefined, agentId: string | undefined): string | undefined {
  if (group === undefined || key === undefined || key === '') return undefined;
  const shape = parseKey(key);
  const candidate = shape.shape === 'pair' && shape.right === agentId
    ? shape.left
    : shape.shape === 'group' ? key : undefined;
  return candidate !== undefined && group.get(candidate) !== undefined ? candidate : undefined;
}

/** 群节奏阈值（settingsOf 合成；缺席 / 非正数 → 缺省） */
function rhythmThresholdOf(ctx: Context, agentId: string): number {
  const agents = ctx.get('agents', false) as { settingsOf?(id: string, name?: string): unknown } | undefined;
  const settings = agents?.settingsOf?.(agentId, 'group') as { rhythmThreshold?: unknown } | undefined;
  return typeof settings?.rhythmThreshold === 'number' && settings.rhythmThreshold > 0
    ? settings.rhythmThreshold
    : RHYTHM_THRESHOLD_DEFAULT;
}

/** 群节奏窗人读（整小时 → 小时，否则分钟） */
function rhythmWindowLabel(): string {
  return RHYTHM_WINDOW_MS % 3_600_000 === 0
    ? `${RHYTHM_WINDOW_MS / 3_600_000} 小时`
    : `${Math.round(RHYTHM_WINDOW_MS / 60_000)} 分钟`;
}

/**
 * 节奏引导行（cr-1650）：`[引导 群聊节奏] 近 1 小时群内 N 条，你发了 M 条`
 * + 超阈值 `，活跃度已失控，请注意`；有未回应的成员帖再接 `本次唤醒 K 条成员帖：
 * A 条 @你，B 条未提及你`，存在未提及时的沉默引导句。只陈述事实，回不回仍归
 * 群契约——引导句在全部 @你 / 无唤醒面时不出现（点名就得回，不该劝沉默）。
 */
export function rhythmGuideLine(pulse: GroupPulse, threshold: number): string {
  const warning = pulse.total > threshold ? '，活跃度已失控，请注意' : '';
  let line = `[引导 群聊节奏] 近 ${rhythmWindowLabel()}群内 ${pulse.total} 条，你发了 ${pulse.mine} 条${warning}`;
  if (pulse.wake.count > 0) {
    const unmentioned = pulse.wake.count - pulse.wake.mentioned;
    line += `。本次唤醒 ${pulse.wake.count} 条成员帖：${pulse.wake.mentioned} 条 @你，${unmentioned} 条未提及你`;
    if (unmentioned > 0) line += '——未提及你的不是叫你，无话可说保持沉默';
  }
  return line + '。';
}

function buildConversationBlock(input: ConversationBlockInput): string {
  const lines: string[] = [];
  const key = input.conversationId;
  const shape = key !== undefined && key !== '' ? parseKey(key) : undefined;
  // 对话对象（方向句：`[当前对话对象] 你正在与 <显示名>（<id>）对话`——
  // cr-808 方向句锚定「你」= 本 Agent，对端只剩一个实体）
  if (input.group) {
    // 群场景不渲染 1v1 对象行（M26）：群内逐消息发言人 ≠ 对话对象；
    // 发言人由 <msg> 包装承载，群块给全貌
  } else if (shape?.shape === 'pair' && input.agentId !== undefined
    && (shape.left === input.agentId || shape.right === input.agentId)) {
    const peer = shape.left === input.agentId ? shape.right : shape.left;
    if (peer === input.agentId) {
      // 自会话对角线 a~a：无对端——输入来自机制触发与系统注入
      lines.push(`[当前对话对象] 自会话（${input.agentId}）——没有对端，本会话输入来自机制触发与系统注入`);
    } else {
      lines.push(`[当前对话对象] 你正在与 ${input.labelOf(peer)}（${peer}）对话`);
    }
  } else if (key !== undefined && key !== '') {
    lines.push(`[当前会话] ${key}`);
  }

  const group = input.group;
  if (group) {
    lines.push(`[当前群聊] ${group.name}（${input.conversationId ?? ''}）`);
    // user 是隐式成员（永不入册）：成员表首位并入，展示面与发言面一致
    const members = group.members.includes('user') ? group.members : ['user', ...group.members];
    lines.push(`[群聊成员] ${members.map((m) => {
      const label = input.labelOf(m);
      return label !== m ? `${label} (${m})` : m;
    }).join('、')}`);
    if (group.description) lines.push(`[群聊简介] ${group.description}`);
    // 称呼引导：明示用名字称呼可抵消模型默认拿 id 指代成员的习惯
    lines.push('[群聊称呼] 与成员交流或提及成员时使用其显示名（成员表中的名字），不要用成员 id 指代。');
  }

  return lines.join('\n');
}

/** CONVERSATION 段注册（信封全空 = 子 Agent / loop 直连：无信息可报，不贡献） */
export function registerConversationSection(ctx: Context): void {
  ctx.agentLoop.registerPromptSection({
    name: 'CONVERSATION',
    text: (request) => {
      const convId = request.conversationId;
      // 可选能力：群信息（成员流键 gid~self / 本体键 → 查册 → 群成员表）
      const groupSvc = ctx.get('group', false) as GroupFace | undefined;
      const gid = groupKeyOf(groupSvc, convId, request.agent);
      const groupInfo = gid !== undefined ? groupSvc?.get(gid) : undefined;
      if (convId === undefined && !groupInfo) return '';
      // 显示名单源 = 注册表（name ?? description——ac-agents 导出；回退端点 id）
      const agents = ctx.get('agents');
      const labelOf = agents
        ? (id: string) => displayNameOf(agents.get(id)) ?? id
        : (id: string) => id;
      return buildConversationBlock({
        agentId: request.agent,
        conversationId: convId,
        labelOf,
        group: groupInfo ?? null,
      });
    },
  }, 'ac-conversation');
}

/**
 * 群节奏引导注入（cr-1650）：群成员流 / 本体键 run 的 before-run 注入一行。
 * 干跑（previewSystemPrompt）不注；群服务无计数面 / 非群会话不注。注入面单写
 *（cr-1251）——消息进数组尾部 + 消费点落账由 loop 统一承担。
 */
export function registerGroupRhythmGuide(ctx: Context): void {
  // 回放档声明（cr-1104 注册制，先例 ac-skill / ac-memory 同款）：wrapper 为缺省档，
  // 声明只为诊断面可见；ledger 行未装 / 未就位 = 缺省等价，无行为差
  (ctx.get('ledger', false) as { registerReplayPolicy?(d: { source: string; replay: 'wrapper' }): unknown } | undefined)
    ?.registerReplayPolicy?.({ source: GROUP_RHYTHM_SOURCE, replay: 'wrapper' });
  ctx.on('loop/before-run', (call, next) => {
    const req = call.request;
    if (req.dryRun === true || call.inject === undefined) return next();
    const agentId = req.agent;
    const convId = req.conversationId;
    if (agentId === undefined || convId === undefined) return next();
    const group = ctx.get('group', false) as GroupFace | undefined;
    const gid = groupKeyOf(group, convId, agentId);
    if (gid === undefined || group?.recentPosts === undefined) return next();
    const pulse = group.recentPosts(gid, agentId, Date.now() - RHYTHM_WINDOW_MS);
    call.inject({ role: 'user', content: rhythmGuideLine(pulse, rhythmThresholdOf(ctx, agentId)) }, { injectSource: GROUP_RHYTHM_SOURCE, label: '群聊节奏' });
    return next();
  }, { description: '群成员 run 注入节奏引导（近窗帖数 / 本次唤醒提及面——cr-1650）' });
}
