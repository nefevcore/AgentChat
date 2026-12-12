// ============================================================
// groups.ts —— 群配置纯读面（cr-712 从 ac-host-rows/groups-row 下沉）
//
// 收录判据（index 头同款）：groups/<gid>/group.json 的读侧词汇现由
// 宿主 groups 行与壳侧 group 垫片（ac-shell-rows shims）两处消费——
// 垫片若 import 宿主行包即壳→宿主反向依赖，随 owning 行导出必成环，
// 故下沉纯库（memberStreamKey/GROUP_HINT_META 先例；cr-1562 成员流键
// 判定 memberStreamGroupOf 同入）。写面（writeConfig/扇出/RPC）仍归宿主
// groups 行——本库只收「会成环的那一小块」。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 群聊行为契约（M26 主线验证有效——cr-712 自退役 src/ac-group 单源
 * 复活，文案冻结：修改需过真实群沉默率/回复质量验收）。经 loop/
 * before-run 注入群会话 run 的决策点：成员被群消息唤起后，回复走
 * send_group 主动发言；回声由本契约调控（无话可说保持沉默、不刷屏）。
 * per-Agent 覆盖：settings['group'].contractText（消费方 messaging-tools
 * contractFor 同主线语义）。
 *
 * cr-1550 重申（文案解冻）：「直接输出文本不会发送到群聊」在 M26 为真、
 * cr-712 终稿回投+成员流合并期间为假（终稿直答在群里可见——模型轨迹
 * 习得「直答有效」）、cr-1547 终稿不进群账本后复真。
 *
 * cr-1557 通讯系统视角（用户裁决）：实测 cr-1550 文案对 news/neko 仍直答
 * ——归档清空上下文后依旧，说明「终稿 ≠ 群消息」是实现细节视角，模型
 * 不按实现思考。改为先锚定「当前处于群聊通讯系统」（通讯介质认知），
 * 再讲通道（send_group 发给群成员：Agent 与用户）与静默许可，不提终稿 /
 * 工作总结 / run 等平台内部词。
 */
export const GROUP_CONTRACT_TEXT =
  '当前处于群聊：成员包括其他 Agent 和用户。发言只能调用工具 send_group（送达全体成员）；不经工具调用的输出不会发进群聊，无人看到。'
  + '无话可说则调用 send_group 并设 silent=true 保持静默（不必回应每条消息，不刷屏），之后直接结束、不要再输出文本。'
  + '工作任务先在群内定分工再动手，避免重复劳动。';

/** 群配置（group.json 形态——宿主 groups 行写面同形） */
export interface GroupConfig {
  id: string;
  name: string;
  members: string[];
  description?: string;
  createdAt: number;
}

export function assertGid(gid: string): void {
  // 主线同规：禁 ~（成员流键分隔）/ 路径分隔 / .. / 空白——与对键桶隔离
  if (gid === '' || gid.includes('~') || gid.includes('/') || gid.includes('\\') || gid.includes('..') || /\s/.test(gid)) {
    throw new Error('群 id "' + gid + '" 非法（非空，禁 ~ / 路径分隔 / .. / 空白）');
  }
}

export function readGroupConfig(dataRoot: string, gid: string): GroupConfig | null {
  assertGid(gid);
  // 数据分层第二层：meta/groups/<gid>/group.json（写侧恒新位置）；
  // 兼容窗读旧位置 groups/<gid>/group.json（寄居期文件不迁移）
  const parse = (file: string): GroupConfig | null => {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const g = raw as Partial<GroupConfig>;
    if (typeof g.id !== 'string' || typeof g.name !== 'string' || !Array.isArray(g.members)) return null;
    return {
      id: g.id,
      name: g.name,
      members: g.members.filter((m): m is string => typeof m === 'string'),
      ...(typeof g.description === 'string' ? { description: g.description } : {}),
      createdAt: typeof g.createdAt === 'number' ? g.createdAt : 0,
    };
  };
  try {
    return parse(path.join(dataRoot, 'meta', 'groups', gid, 'group.json'));
  } catch { /* 新位置缺席 → 回落旧位置 */ }
  try {
    return parse(path.join(dataRoot, 'groups', gid, 'group.json'));
  } catch {
    return null;
  }
}

/**
 * 群成员流键判定（cr-1562）：pair 形键的左段是在册群、右段是其成员 → 该群；
 * 其余一律 null。键面不可辨公理（a~b 与 gid~member 同形）——语义问名册，
 * 不问键面。消费方：壳 GroupShim.isMemberStream（群档登记面）、ledger
 * historyMessagesFor（群成员流回放补说话人标注）。
 */
export function memberStreamGroupOf(dataRoot: string, key: string): GroupConfig | null {
  const idx = key.indexOf('~');
  if (idx <= 0 || idx === key.length - 1) return null;
  const group = readGroupConfig(dataRoot, key.slice(0, idx));
  if (group === null) return null;
  return group.members.includes(key.slice(idx + 1)) ? group : null;
}

/**
 * 群成员流回放的说话人标注（cr-1562 / cr-1563）：`[成员 <显示名> (<id>)] `
 * ——显示名缺席回落 `[成员 <id>] `；user 端点同款（用户也是群成员，
 * 其显示名住 agents/user/agent.json，与成员同一读面）。标注是回放投影层
 * 的知识（账本行落裸正文——IM 视图 / 轨迹视图不受影响）；词形与
 * send_group 回执的「显示名 (id)」对照同形——模型在回放与工具结果里
 * 看到同一套称呼。
 */
export function groupSpeakerLabelOf(agentId: string, displayName?: string): string {
  const name = displayName !== undefined && displayName.trim() !== '' ? displayName.trim() : '';
  return '[成员 ' + (name !== '' && name !== agentId ? name + ' (' + agentId + ')' : agentId) + '] ';
}

/**
 * 帖文是否 `@` 了给定名字之一（cr-1650 群节奏引导的提及判定；@ 紧贴全名，
 * id 与显示名皆可——群内称呼约定用显示名）。群广播把每条帖扇给全体成员
 * （被唤醒 ≠ 被点名）——判出「这几条里几条真的在叫我」归群域消费方。
 */
export function groupPostMentions(content: string, names: string[]): boolean {
  return names.some((n) => n !== '' && content.includes('@' + n));
}

// ============================================================
// 群节奏档位（cr-1728；cr-1731 刻度改 token；cr-1733 刻度改计费口径）——刻度 =
// 窗内群 token 的**计费等效量**（以缓存未命中输入价为 1）。
// 帖数只数「说了几句」，数不出上下文大小：风暴期单 run 上下文越滚越大，同样
// 的帖数花的钱差数倍。token 总量又数不出钱：群内缓存命中 97–99%，命中价是
// 未命中价的 1/50、输出价是 4 倍——2026-11-24 至 2026-12-12 群累计 16 亿 token
// 里计费等效只有 1.9 亿（12%）。档位词汇现由壳侧会话行（失控档唤醒熔断 + 引导
// 行分档）与群垫片（send_group 回执的冷却说明）两处消费：垫片 import 会话行包
// 会多出一条行间依赖，故与群配置读面同册下沉纯库。
// ============================================================

/** 群节奏窗（近窗群 token 消耗的统计窗）——行文「近 1 小时」由此派生 */
export const GROUP_RHYTHM_WINDOW_MS = 60 * 60 * 1000;

/**
 * 计费权重缺省（以缓存未命中输入价为 1）：命中输入 / 输出。依据 deepseek-flash
 * 官方价（闲时 ¥0.02 / ¥1 / ¥4 每百万；高峰同比例 ×2——权重只看比例，不随
 * 时段变）：命中 0.02、输出 4。其他模型比例不同（settings.group.rhythmWeights
 * 覆盖）——刻度量的是「花掉多少个未命中输入价」，不是金额。
 */
export const GROUP_RHYTHM_WEIGHTS_DEFAULT = { cacheHit: 0.02, completion: 4 } as const;

/**
 * 群节奏失控线缺省（窗内群计费等效 token；settings.group.rhythmTokenThreshold
 * 覆盖）。实测（四成员群 2026-11-24 至 2026-12-12 的 11 个活动段，按真实读面
 * GroupShim.recentSpend 逐 run 收束时刻回放）：非风暴段窗内峰值 ≤ 0.914M，
 * 风暴段 ≥ 1.424M——1M 恰分开两类。
 */
export const GROUP_RHYTHM_TOKEN_THRESHOLD_DEFAULT = 1_000_000;

/** 群节奏档位：storm = 超失控线（唤醒熔断）；其下三档只报刻度 */
export type GroupRhythmTier = 'calm' | 'lively' | 'heated' | 'storm';

/** 失控线取值（settings.group 节；缺席 / 非正数 → 缺省） */
export function groupRhythmTokenThresholdOf(groupSettings: unknown): number {
  const value = (groupSettings as { rhythmTokenThreshold?: unknown } | undefined)?.rhythmTokenThreshold;
  return typeof value === 'number' && value > 0 ? value : GROUP_RHYTHM_TOKEN_THRESHOLD_DEFAULT;
}

/** 计费权重取值（settings.group 节；逐键非负有限数覆盖，其余回落缺省） */
export function groupRhythmWeightsOf(groupSettings: unknown): { cacheHit: number; completion: number } {
  const w = (groupSettings as { rhythmWeights?: unknown } | undefined)?.rhythmWeights;
  const pick = (key: 'cacheHit' | 'completion'): number => {
    const v = (w as Record<string, unknown> | null | undefined)?.[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : GROUP_RHYTHM_WEIGHTS_DEFAULT[key];
  };
  return { cacheHit: pick('cacheHit'), completion: pick('completion') };
}

/** token 三桶（一次 run 的 usage 累加轨；缺省 0） */
export interface TokenBuckets {
  /** 缓存命中的输入 token */
  cacheHit: number;
  /** 缓存未命中的输入 token */
  cacheMiss: number;
  /** 输出 token */
  completion: number;
}

/** 计费等效量 = 未命中输入 + 命中输入 × 命中权重 + 输出 × 输出权重 */
export function billingEquivalentOf(b: TokenBuckets, weights: { cacheHit: number; completion: number } = GROUP_RHYTHM_WEIGHTS_DEFAULT): number {
  return b.cacheMiss + b.cacheHit * weights.cacheHit + b.completion * weights.completion;
}

/**
 * 档位判定：超线 = storm；线内按线的 1/3、2/3 等分三档。比较式两侧同乘 3——
 * 计费等效量是小数（命中 × 0.02），不用整数乘法。
 */
export function groupRhythmTierOf(cost: number, threshold: number): GroupRhythmTier {
  if (cost > threshold) return 'storm';
  if (cost * 3 > threshold * 2) return 'heated';
  if (cost * 3 > threshold) return 'lively';
  return 'calm';
}

/**
 * 群配置写口（原子写 meta/groups/<gid>/group.json——写侧恒新位置）。
 * cr-1209 下沉：宿主 groups 行（create/join/leave/rename 等写点）与 agent 删除
 * 级联（成员移出名册）两处共用——各写一份原子写序必走散。
 */
export function writeGroupConfig(dataRoot: string, group: GroupConfig): void {
  assertGid(group.id);
  const dir = path.join(dataRoot, 'meta', 'groups', group.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'group.json');
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(group, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

/** 全群配置扫描（meta/groups/ 新位置 ∪ 兼容窗旧 groups/，gid 冲突新位置胜出；
 *  坏文件跳过）——宿主 runs/snapshot 与壳侧 list_groups 共用数据源 */
export function listGroupConfigs(dataRoot: string): GroupConfig[] {
  const byId = new Map<string, GroupConfig>();
  // 兼容窗旧位置先入表（新位置同 gid 覆盖）
  for (const base of [path.join(dataRoot, 'groups'), path.join(dataRoot, 'meta', 'groups')]) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const e of entries.filter((d) => d.isDirectory())) {
      const g = readGroupConfig(dataRoot, e.name); // 双位置读面（新优先）
      if (g !== null) byId.set(g.id, g);
    }
  }
  return [...byId.values()];
}
