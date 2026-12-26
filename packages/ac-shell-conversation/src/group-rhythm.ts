// ============================================================
// ac-shell-conversation/src/group-rhythm.ts —— 壳侧 CONVERSATION 段 + 群聊面板注入 + 失控档唤醒熔断
//
// 本壳会话行 = ac-shell-conversation（boot rowAssemblers），群身份渲染由本文件承载，
// 由 makeConversationRow.apply 挂载。两件事分开落位：
//   · CONVERSATION 段（900 区）只渲染**会话内稳定**的群身份——群名 / 成员表 /
//     简介 / 称呼引导（改名、加减成员才变）。每 run 变化的量进 900 区会让其后
//     DATETIME 与整段历史的 KV 前缀全失效。
//   · 群聊面板走 loop/before-run 注入（消息数组尾部，触发消息之后），落账后按原位
//     wrapper 回放——字节 = 模型 run 内所见（与时间行同构）。
//
// 节奏刻度 = 窗内群 token 消耗等效量（宿主 usage 审计流水，档位词法单源 ac-core-utils；
// 帖数数不出花了多少钱）。刻度只判档位与熔断，不进面板行文：数字对模型没有可操作性，
// 闸归会话机。窗内刻度超失控线即 storm 档——成员帖对本成员流降为只落账（不占门、
// 不进 inbox、不起 run）。一帖扇出的唤醒是风暴的燃料，燃料切断后至多一代在途 run
// 落地即收束。用户发言不熔断（对用户的话恒相关）；显式 @ 不豁免（风暴靠「认错 +
// 新发现 + @ 两个人」自持）；窗内刻度回线即解除，无补跑：熔断期的帖已在成员流账本，
// 下一轮 run 的 history 自带。
//
// 面板只陈述事实、不设闸（改措辞压不住风暴，闸归会话机）。条件注入——storm 档恒注，
// 线内档有显式 @ 或用户发言才注，线内档无 @ 不注；判据与熔断闸同源（同一 pulse + tier）。
// 不用时间闸（与熔断闸不同源）；当前时间不进面板——ac-datetime 行按需注入 [当前时间]
//（小时桶幂等），再写即双时间源。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-agent-loop'; // loop/before-run 事件类型增强（type-only）
import { displayNameOf } from 'ac-agents';
import type { AgentConfig } from 'ac-agents-core';
import { GROUP_RHYTHM_WINDOW_MS, groupRhythmTokenThresholdOf, groupRhythmTierOf, type GroupRhythmTier } from 'ac-core-utils'; // 群节奏档位词法（群垫片 send 回执同判；计费加权在垫片 recentSpend 内完成，刻度到此已是等效量）；GROUP_RHYTHM_WINDOW_MS 只用于取数窗，不进行文
import { parseKey } from 'ac-conv-keys';

/** 群信息简化形状（ctx.group 可选能力解析） */
export interface ConversationGroupInput {
  name: string;
  members: string[];
  description?: string;
}

/**
 * 群节奏面：近窗计费等效量（GroupShim.recentSpend）+ 唤醒面的提及统计
 *（GroupShim.recentPosts）。
 */
export interface GroupPulse {
  /** 窗内群计费等效量（全体成员的 run；以缓存未命中输入价为 1——命中 × 0.02、输出 × 4）——只判档位，不进引导行文 */
  cost: number;
  wake: { count: number; mentioned: number };
  /** viewer 末位发言后有用户发言（本轮多半由用户触发） */
  userWake?: boolean;
}

/**
 * ctx.group 消费面（可选能力：get 必在；recentSpend / recentPosts 垫片独有——
 * 计量面缺席则不注引导、不熔断）
 */
interface GroupFace {
  get(id: string): ConversationGroupInput | undefined;
  recentSpend?(groupId: string, viewer: string, sinceMs: number): Pick<GroupPulse, 'cost'>;
  recentPosts?(groupId: string, viewer: string, sinceMs: number): Pick<GroupPulse, 'wake' | 'userWake'>;
}

/** 注入来源词（注册制「包名:语义」；回放档 wrapper——缺省即可） */
export const GROUP_RHYTHM_SOURCE = 'ac-shell-conversation:group-rhythm';

// 群节奏窗 / 失控线缺省 / 档位判定归 ac-core-utils（群垫片 send 回执同判
// 一个档位——两处各写一份必走散）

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

/** 群节奏失控线（settingsOf 合成；缺席 / 非正数 → 缺省） */
function rhythmTokenThresholdOf(ctx: Context, agentId: string): number {
  const agents = ctx.get('agents', false) as { settingsOf?(id: string, name?: string): unknown } | undefined;
  return groupRhythmTokenThresholdOf(agents?.settingsOf?.(agentId, 'group'));
}

/** 活跃度人读词（「活跃度」是测量词，不是设置词）：线内三档只标位置，storm 档另附熔断事实 */
const RHYTHM_TIER_LABEL: Record<GroupRhythmTier, string> = { calm: '平静', lively: '活跃', heated: '热烈', storm: '已失控' };

/** storm 档冷却字段正文（含「轨迹不丢」——防模型把「发了没人接」读成消息丢了而重发） */
const COOLING_TEXT = '进行中：成员发言不再唤醒其他成员，回落到线内后恢复；冷却期的发言留在会话记录里，下次被唤醒时读到';


/**
 * 群聊面板：三字段——
 *   · 群内活跃度：窗内刻度在标尺上的位置（平静 / 活跃 / 热烈 / 已失控）。它是成员
 *     发言的**产出**，不是给模型的目标：行动反映刻度，不是刻度指导行动。
 *   · 冷却：storm 档陈述会话机正在做的事 + 解除条件 + 轨迹不丢；其余档「无」。
 *   · 本轮唤醒：用户发言 → 「用户发言」（用户对全群说的话没有「没被点名」可言）；
 *     否则**有显式 @ 才写**「K 条成员帖，其中 A 条 @你」——没有 @ 时写「无」而非
 *     「0 条 @你」（「没被点名」摆到眼前即现成的沉默理由）。
 *
 * 刻度只判档位不进行文：数字对模型没有可操作性，闸在会话机（groupWakeMuted）。
 * 时间窗与统计来源不进行文；当前时间也不进面板——ac-datetime 行按需在尾部注入
 * [当前时间]（小时桶幂等），再写即双时间源。
 *
 * 措辞本身也是引导：命令、内容断言、许可都不中立；「档位」是设置词，模型据此读出
 *「用户设了这个档」而把它当运行模式执行，故称「活跃度」。本行不设闸，闸归会话机。
 */
export function rhythmGuideLine(pulse: GroupPulse, tokenThreshold: number): string {
  const tier = groupRhythmTierOf(pulse.cost, tokenThreshold);
  const cooling = tier === 'storm' ? COOLING_TEXT : '无';
  const wake = pulse.userWake === true
    ? '用户发言'
    : pulse.wake.mentioned > 0
      ? `${pulse.wake.count} 条成员帖，其中 ${pulse.wake.mentioned} 条 @你`
      : '无';
  return `[群聊面板]\n群内活跃度：${RHYTHM_TIER_LABEL[tier]}\n冷却：${cooling}\n本轮唤醒：${wake}`;
}

/**
 * 面板注入判据——与熔断闸 groupWakeMuted 同源（同一 pulse + tier），面板在场即与
 * 会话机的行为一致：
 *   · storm 档恒注：冷却期每一轮都要知道「成员帖不再唤醒」——不管本轮由用户
 *     发言 / 定时 / 事件唤醒；
 *   · 线内档有显式 @ 或用户发言才注（唤醒面有信息）；
 *   · 线内档无 @ 且非用户唤醒 → 不注：没有冷却在跑、没人叫你，面板无事可说——
 *     尾部零系统注入（面板独占尾位时易被读成「当前指示」）。
 * 不用时间闸：按「距上次注入」判与熔断闸不同源（帖已静默落账、面板仍显「冷却：无」），
 * 且「上次注入时刻」是新会话态。
 */
export function shouldInjectPanel(pulse: GroupPulse, tokenThreshold: number): boolean {
  if (groupRhythmTierOf(pulse.cost, tokenThreshold) === 'storm') return true;
  return pulse.userWake === true || pulse.wake.mentioned > 0;
}

function buildConversationBlock(input: ConversationBlockInput): string {
  const lines: string[] = [];
  const key = input.conversationId;
  const shape = key !== undefined && key !== '' ? parseKey(key) : undefined;
  // 会话对象只从会话键推导（不读 sender / source——「和谁说话」是
  // 会话键的事实，「谁触发本轮」是另一维）
  if (input.group) {
    // 群场景不渲染 1v1 对象行：群内逐消息发言人 ≠ 对话对象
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
 * 群节奏面取数（引导行与熔断闸共用）：非群会话 / 群服务无 token 计量面 →
 * undefined（usage 流水读面缺席即不注不熔断，闸偏松不失灵）。唤醒面取不到
 *（垫片无 recentPosts）= 零唤醒面。
 */
function groupPulseOf(ctx: Context, key: string | undefined, agentId: string): GroupPulse | undefined {
  const group = ctx.get('group', false) as GroupFace | undefined;
  const gid = groupKeyOf(group, key, agentId);
  if (gid === undefined || group?.recentSpend === undefined) return undefined;
  const sinceMs = Date.now() - GROUP_RHYTHM_WINDOW_MS;
  const spend = group.recentSpend(gid, agentId, sinceMs);
  const posts = group.recentPosts?.(gid, agentId, sinceMs);
  return {
    cost: spend.cost,
    wake: posts?.wake ?? { count: 0, mentioned: 0 },
    ...(posts?.userWake === true ? { userWake: true } : {}),
  };
}

/**
 * 失控档唤醒熔断：群成员帖（broadcast 信封、sender 为成员）命中 storm
 * 档 → true。调用方（receiveEnvelope 决策点）把投递方式降为 silent——只落账不唤醒，
 * 复用既有 delivery 语义，不新增投递方式。豁免：用户发言（sender 'user'——对用户
 * 的话恒相关）；非 broadcast 信封（任务 / 回执 / 事件）不经本闸。
 */
export function groupWakeMuted(ctx: Context, key: string | undefined, agentId: string, env: { sender: string; payload?: unknown }): boolean {
  const payload = (env.payload ?? null) as { broadcast?: unknown } | null;
  if (payload?.broadcast !== true || env.sender === 'user') return false;
  const pulse = groupPulseOf(ctx, key, agentId);
  return pulse !== undefined && groupRhythmTierOf(pulse.cost, rhythmTokenThresholdOf(ctx, agentId)) === 'storm';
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

  // 回放档声明（注册制，先例 ac-skill / ac-memory 同款）：wrapper 为缺省档，
  // 声明只为诊断面可见；ledger 行未装 / 未就位 = 缺省等价，无行为差
  ;(ctx.get('ledger', false) as { registerReplayPolicy?(d: { source: string; replay: 'wrapper' }): unknown } | undefined)
    ?.registerReplayPolicy?.({ source: GROUP_RHYTHM_SOURCE, replay: 'wrapper' });
  ctx.on('loop/before-run', (call, next) => {
    const req = call.request;
    if (req.dryRun === true || call.inject === undefined) return next();
    const agentId = req.agent;
    const convId = req.conversationId;
    if (agentId === undefined || convId === undefined) return next();
    const pulse = groupPulseOf(ctx, convId, agentId);
    if (pulse === undefined) return next();
    const threshold = rhythmTokenThresholdOf(ctx, agentId);
    // 条件注入：线内档无 @ 且非用户唤醒不注（判据与熔断闸同源）
    if (!shouldInjectPanel(pulse, threshold)) return next();

    call.inject({ role: 'user', content: rhythmGuideLine(pulse, threshold) }, { injectSource: GROUP_RHYTHM_SOURCE, label: '群聊面板' });
    return next();
  }, { description: '群成员 run 注入群聊面板（活跃度 / 冷却 / 本轮唤醒——条件注入：storm 档恒注，线内档有 @ 或用户发言才注）' });

}
