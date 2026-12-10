// ============================================================
// ac-shell-conversation/src/group-rhythm.ts —— 壳侧 CONVERSATION 段 + 群节奏引导
//
// cr-1676：本壳会话行 = ac-shell-conversation（boot rowAssemblers），主线
// ac-conversation 从未装进壳——cr-944 P3 把群身份「单源住 CONVERSATION(900)」
// 的前提在壳侧一直不成立：`[当前对话对象]/[当前群聊]/[群聊成员]/[群聊简介]`
// 对壳内 run 从未渲染，GROUP_CONTRACT 段注释里的「群身份双写」只剩它自己。
// cr-1650/cr-1657 把群块修正与节奏注入挂在 ac-conversation 上同样零生效
//（成员流零落账）。本文件是壳侧的承载面，由 makeConversationRow.apply 挂载。
//
// 两件事分开落位（cr-1657 用户裁决）：
//   · CONVERSATION 段（900 区）只渲染**会话内稳定**的群身份——群名 / 成员表 /
//     简介 / 称呼引导（改名、加减成员才变）。此前成员流键 gid~self 直传
//     group.get（垫片只认 gid，assertGid 拒 ~）恒查不中，还把 gid 当 1v1 对端。
//   · 群节奏引导走 loop/before-run 注入（消息数组尾部，触发消息之后）：每 run
//     变化的量进 900 区会让其后 DATETIME 与整段历史的 KV 前缀全失效。落账后
//     按原位 wrapper 回放——字节 = 模型 run 内所见（与日期锚同构）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-agent-loop'; // loop/before-run 事件类型增强（type-only）
import { displayNameOf } from 'ac-agents';
import type { AgentConfig } from 'ac-agents-core';
import { parseKey } from 'ac-conv-keys';

/** 群信息简化形状（ctx.group 可选能力解析） */
export interface ConversationGroupInput {
  name: string;
  members: string[];
  description?: string;
}

/** 群节奏面（GroupShim.recentPosts 返回形）：近窗计数 + 本次唤醒面的提及统计 */
export interface GroupPulse {
  total: number;
  mine: number;
  wake: { count: number; mentioned: number };
  /** viewer 末位发言后有用户发言（本轮多半由用户触发——cr-1678） */
  userWake?: boolean;
}

/** ctx.group 消费面（可选能力：get 必在；recentPosts 垫片独有——缺席则不注引导） */
interface GroupFace {
  get(id: string): ConversationGroupInput | undefined;
  recentPosts?(groupId: string, viewer: string, sinceMs: number): GroupPulse;
}

/** 注入来源词（cr-1104 注册制「包名:语义」；回放档 wrapper——缺省即可） */
export const GROUP_RHYTHM_SOURCE = 'ac-shell-conversation:group-rhythm';

/** 群节奏窗——行文「近 1 小时」由此派生 */
const RHYTHM_WINDOW_MS = 60 * 60 * 1000;
/** 群节奏告警阈值缺省（窗内群帖数；settings.group.rhythmThreshold 覆盖）——
 *  实测：四人群正常热聊 ≤ 51 帖/时，对账风暴 100–260 帖/时 */
const RHYTHM_THRESHOLD_DEFAULT = 60;

/** 对话信息块装配输入 */
interface ConversationBlockInput {
  agentId?: string;
  conversationId?: string;
  labelOf: (id: string) => string;
  group?: ConversationGroupInput | null;
}

/**
 * 群键解析：成员流键 gid~self 取左段查册（与 GROUP_CONTRACT 的
 * `cid === gid + '~' + agent` 同判据），群本体键 g-<gid> 用原键（parseKey
 * 剥前缀仅为判形）。查册不中 = undefined（非群会话，走 1v1 / [当前会话] 分支）。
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
 * 节奏引导行：`[引导 群聊节奏] 近 1 小时群内 N 条，你发了 M 条` + 超阈值
 * `，活跃度已失控，请注意`；唤醒面另起一句，**只有计数，计数之后不接解释**：
 *   · 本轮由用户发言唤醒（userWake）：「本轮由用户发言唤醒」——用户对全群说的
 *     话（感谢 / 收尾 / 裁决）没有「没被点名」可言；
 *   · 否则成员帖面：「本次唤醒 K 条成员帖：A 条 @你，B 条未提及你」。
 *
 * 计数之后为什么什么都不接（cr-1650 → cr-1678 → cr-1691 → cr-1693 四轮）：本行
 * 手里只有计数，破折号后能写的只有两类——关于帖内容的断言（「通常是成员间对账」
 * 是风暴特写，科普 / 例行简报 / 不 @ 却在回你的帖都被误标），或许可与指令（「不是
 * 叫你」「保持沉默」「不必逐条接」）。模型要么花推理推翻它，要么照着它把自己该
 * 接的帖判成沉默。「没被 @」这个事实由计数本身给出；「不必回应每条消息」群契约
 *（GROUP_CONTRACT_TEXT）已经写了，本行不重复。回不回，归模型与群契约。
 */
export function rhythmGuideLine(pulse: GroupPulse, threshold: number): string {
  const warning = pulse.total > threshold ? '，活跃度已失控，请注意' : '';
  let line = `[引导 群聊节奏] 近 ${rhythmWindowLabel()}群内 ${pulse.total} 条，你发了 ${pulse.mine} 条${warning}`;
  if (pulse.userWake === true) {
    line += '。本轮由用户发言唤醒';
    if (pulse.wake.count > 0) line += `（另有 ${pulse.wake.count} 条成员帖未回应）`;
  } else if (pulse.wake.count > 0) {
    const unmentioned = pulse.wake.count - pulse.wake.mentioned;
    line += `。本次唤醒 ${pulse.wake.count} 条成员帖：${pulse.wake.mentioned} 条 @你，${unmentioned} 条未提及你`;
  }
  return line + '。';
}

function buildConversationBlock(input: ConversationBlockInput): string {
  const lines: string[] = [];
  const key = input.conversationId;
  const shape = key !== undefined && key !== '' ? parseKey(key) : undefined;
  // cr-1520 A6：会话对象只从会话键推导（不读 sender / source——「和谁说话」是
  // 会话键的事实，「谁触发本轮」是另一维）
  if (input.group) {
    // 群场景不渲染 1v1 对象行（M26）：群内逐消息发言人 ≠ 对话对象
  } else if (shape?.shape === 'pair' && input.agentId !== undefined
    && (shape.left === input.agentId || shape.right === input.agentId)) {
    const peer = shape.left === input.agentId ? shape.right : shape.left;
    if (peer === input.agentId) {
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

/**
 * 壳侧 CONVERSATION 段（900）+ 群节奏引导（before-run）——makeConversationRow.apply
 * 挂载。段：信封全空（子 Agent / loop 直连）不贡献；ctx.group 可选能力缺席
 *（群垫片未装）→ 1v1 / 自会话 / uuid 形照常，群形落 [当前会话]。
 */
export function registerConversationSections(ctx: Context): void {
  ctx.agentLoop.registerPromptSection({
    name: 'CONVERSATION',
    text: (request) => {
      const convId = request.conversationId;
      const groupSvc = ctx.get('group', false) as GroupFace | undefined;
      const gid = groupKeyOf(groupSvc, convId, request.agent);
      const groupInfo = gid !== undefined ? groupSvc?.get(gid) : undefined;
      if (convId === undefined && !groupInfo) return '';
      const agents = ctx.get('agents', false) as { get(id: string): AgentConfig | undefined } | undefined;
      const labelOf = agents !== undefined
        ? (id: string) => displayNameOf(agents.get(id)) ?? id
        : (id: string) => id;
      return buildConversationBlock({
        agentId: request.agent,
        conversationId: convId,
        labelOf,
        group: groupInfo ?? null,
      });
    },
  }, 'ac-shell-conversation');

  // 回放档声明（cr-1104 注册制，先例 ac-skill / ac-memory 同款）：wrapper 为缺省档，
  // 声明只为诊断面可见；ledger 行未装 / 未就位 = 缺省等价，无行为差
  ;(ctx.get('ledger', false) as { registerReplayPolicy?(d: { source: string; replay: 'wrapper' }): unknown } | undefined)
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
  }, { description: '群成员 run 注入节奏引导（近窗帖数 / 本次唤醒提及面——cr-1650/cr-1676）' });
}
