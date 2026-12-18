// ============================================================
// ac-shell-conversation/src/group-rhythm.ts —— 壳侧 CONVERSATION 段 + 群节奏引导 + 失控档唤醒熔断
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
//     按原位 wrapper 回放——字节 = 模型 run 内所见（与时间行同构）。
//
// cr-1728 档位化 + 失控档熔断：引导行「只陈述事实」改了五轮措辞，风暴照发
//（2026-12-12 取证：窗内 634 帖；带失控告警的 run nana 264 / neko 304 / news 60，
// 发言 153 / 122 / 55——reasoning 普遍承认告警后以「有实质增量，简短一条」继续
// 发）。陈述不设闸，闸归会话机：窗内刻度超失控线即 storm 档——成员帖对本成员
// 流降为只落账（不占门、不进 inbox、不起 run）。一帖扇出的唤醒是风暴的燃料，
// 燃料切断后至多一代在途 run 落地即收束。用户发言不熔断（对用户的话恒相关，
// cr-1678）；显式 @ 不豁免（早期风暴即靠「认错 + 新发现 + @ 两个人」自持——
// cr-1650）。窗内刻度回线即解除，无补跑：熔断期的帖已在成员流账本，下一轮
// run 的 history 自带。
//
// cr-1731 刻度改 token（用户裁决：帖数数不出花了多少钱）：刻度 = 窗内群 token
// 消耗总量，数据面 = 宿主 usage 行的审计流水（与用量看板同一笔账），档位词法
// 单源 ac-core-utils。帖数只数「说了几句」：风暴期单 run 上下文越滚越大，同样
// 的帖数花的钱差数倍（2026-12-08 06 时 236 run / 214 帖 = 296M；2026-12-12
// 21 时 1099 run / 634 帖 = 361M——单 run 成本差 5 倍）。帖数只剩唤醒面
//（几条成员帖 / 几条 @）还在数。
//
// cr-1742 引导行去掉刻度数字（用户裁决：计费等效量 / 折合总量 / 本人占比对模型
// 没有可操作性，闸归会话机）：行文只剩档位词 + storm 档冷却句 + 唤醒面；刻度
// 仍算（判档位 / 熔断同判）但不进文。GroupPulse 的 mineCost / raw 随之删——
// 引导行是它们唯一的消费方。
//
// cr-1847 引导行改「群聊面板」+ 条件注入（用户裁决）：2026-12-15 → 12-18 取证
//（163 run 全平静档，97 条 reasoning）：零次把行当权威引述，但 9 次提及里 6 次
// 是「档位 → 我该说多短」——「档位」是设置词，模型读成「用户设了这个档，我在
// 这个档里行动」（因果反转：本该行动反映刻度，变成刻度指导行动），标签「引导」
// 又明说是给它用的。改法：① 标签 [群聊面板]；② 「档位」→「活跃度」（测量词）；
// ③ 三字段面板（活跃度 / 冷却 / 本轮唤醒），去时间窗与统计来源；④ 条件注入
//——storm 档恒注，线内档有显式 @ 或用户发言才注，线内档无 @ 不注（尾部零系统
// 注入）。判据与熔断闸同源（同一 pulse + tier），面板说什么与会话机做什么恒一致。
// 时间闸被否：按「距上次注入」判与熔断闸不同源——帖已被静默落账、面板却仍显
// 「冷却：无」；且「上次注入时刻」是新会话态。当前时间不进面板（ac-datetime
// 行按需在尾部注入 [当前时间]——小时桶幂等，非每 run；面板再写即双时间源）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-agent-loop'; // loop/before-run 事件类型增强（type-only）
import { displayNameOf } from 'ac-agents';
import type { AgentConfig } from 'ac-agents-core';
import { GROUP_RHYTHM_WINDOW_MS, groupRhythmTokenThresholdOf, groupRhythmTierOf, type GroupRhythmTier } from 'ac-core-utils'; // 群节奏档位词法（cr-1728 / cr-1731 / cr-1733——群垫片 send 回执同判；计费加权在垫片 recentSpend 内完成，刻度到此已是等效量）；GROUP_RHYTHM_WINDOW_MS 只用于取数窗（cr-1847 起不进行文）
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
  /** 窗内群计费等效量（全体成员的 run；以缓存未命中输入价为 1——命中 × 0.02、输出 × 4，cr-1733）——只判档位，不进引导行文（cr-1742） */
  cost: number;
  wake: { count: number; mentioned: number };
  /** viewer 末位发言后有用户发言（本轮多半由用户触发——cr-1678） */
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

/** 注入来源词（cr-1104 注册制「包名:语义」；回放档 wrapper——缺省即可） */
export const GROUP_RHYTHM_SOURCE = 'ac-shell-conversation:group-rhythm';

// 群节奏窗 / 失控线缺省 / 档位判定归 ac-core-utils（cr-1728 / cr-1731：群垫片
// send 回执同判一个档位——两处各写一份必走散）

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

/** 活跃度人读词（cr-1728 定四档词；cr-1847 「档位」改称「活跃度」——测量词，不是设置词）：线内三档只标位置，storm 档另附熔断事实 */
const RHYTHM_TIER_LABEL: Record<GroupRhythmTier, string> = { calm: '平静', lively: '活跃', heated: '热烈', storm: '已失控' };

/** storm 档冷却字段正文（cr-1733 补「轨迹不丢」；cr-1847 改字段形态、去时间窗） */
const COOLING_TEXT = '进行中：成员发言不再唤醒其他成员，回落到线内后恢复；冷却期的发言留在会话记录里，下次被唤醒时读到';


/**
 * 群聊面板（cr-1847 起；前身 = 节奏引导行 cr-1650 → cr-1742）：三字段——
 *   · 群内活跃度：窗内刻度在标尺上的位置（平静 / 活跃 / 热烈 / 已失控）。它是成员
 *     发言的**产出**，不是给模型的目标：行动反映刻度，不是刻度指导行动。
 *   · 冷却：storm 档「进行中：成员发言不再唤醒其他成员……」陈述会话机正在做的事
 *     + 解除条件 + 轨迹不丢（cr-1733：防模型把「发了没人接」读成消息丢了而重发）；
 *     其余档「无」。
 *   · 本轮唤醒：用户发言 → 「用户发言」（用户对全群说的话没有「没被点名」可言，
 *     cr-1678）；否则**有显式 @ 才写**「K 条成员帖，其中 A 条 @你」——没有 @ 时写
 *     「无」而非「0 条 @你」（cr-1713：「没被点名」摆到眼前即现成的沉默理由）。
 *
 * 刻度只判档位不进行文（cr-1742）：数字对模型没有可操作性，闸在会话机
 *（groupWakeMuted）。时间窗与统计来源不进行文（cr-1847 用户裁决）；当前时间也不进
 * 面板——ac-datetime 行按需在尾部注入 [当前时间]（小时桶幂等），再写即双时间源。
 *
 * 沿革（cr-1650 → cr-1678 → cr-1691 → cr-1693 → cr-1713 → cr-1714）：前几轮在计数
 * 之后找一句「合适的话」——命令、内容断言、许可，都不中立，逐轮删净。「陈述什么本身
 * 就是引导」是这一串的结论；cr-1847 再进一层：**词性的选择也是引导**——「档位」是
 * 设置词（旋钮 / 挡位），模型据此读出「用户设了这个档」，把它当运行模式执行。
 *
 * cr-1728：措辞改了五轮，风暴照发——本行不设闸，闸归会话机（groupWakeMuted）。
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
 * 面板注入判据（cr-1847 条件注入）——与熔断闸 groupWakeMuted 同源（同一 pulse +
 * tier），面板在场即与会话机的行为一致：
 *   · storm 档恒注：冷却期每一轮都要知道「成员帖不再唤醒」——不管本轮由用户
 *     发言 / 定时 / 事件唤醒；
 *   · 线内档有显式 @ 或用户发言才注（唤醒面有信息）；
 *   · 线内档无 @ 且非用户唤醒 → 不注：没有冷却在跑、没人叫你，面板无事可说——
 *     尾部零系统注入（被读成「当前指示」的那 9 次，都是面板独占尾位的场景）。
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
 * 群节奏面取数（引导行与熔断闸共用）：非群会话 / 群服务无 token 计量面 →
 * undefined（与 cr-1650「群服务无计数面不注」同降级——usage 流水读面缺席即
 * 不注不熔断，闸偏松不失灵）。唤醒面取不到（垫片无 recentPosts）= 零唤醒面。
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
 * 失控档唤醒熔断（cr-1728）：群成员帖（broadcast 信封、sender 为成员）命中 storm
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
    const pulse = groupPulseOf(ctx, convId, agentId);
    if (pulse === undefined) return next();
    const threshold = rhythmTokenThresholdOf(ctx, agentId);
    // cr-1847 条件注入：线内档无 @ 且非用户唤醒不注（判据与熔断闸同源）
    if (!shouldInjectPanel(pulse, threshold)) return next();

    call.inject({ role: 'user', content: rhythmGuideLine(pulse, threshold) }, { injectSource: GROUP_RHYTHM_SOURCE, label: '群聊面板' });
    return next();
  }, { description: '群成员 run 注入群聊面板（活跃度 / 冷却 / 本轮唤醒——条件注入：storm 档恒注，线内档有 @ 或用户发言才注——cr-1847）' });

}
