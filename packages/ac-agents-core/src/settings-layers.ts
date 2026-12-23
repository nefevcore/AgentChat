// ============================================================
// ac-agents-core/src/settings-layers.ts —— 设置分层解析单源（cr-1561）
//
// 「会话 → 工作区 → Agent → 全局 → 缺省」取值链的词汇与解析口（工作区层
// cr-1803：会话挂载工作区的设置层——条目内嵌 settings，经 ctx.workspace 软取；
// 未挂载 / 服务缺席 = 该层空，链不断）。此前四层链在
// ~20 个包里各写一份（ctx.get 软取样板 + 首见判定 + 回落缺省 + 归因
// 文案），全局层读取口三次走散（cr-1202 timers / cr-1203 workspace-files
// / cr-1290 壳垫片无全局层）。本文件收口为两件事：
//   · pickLayered：候选序列上取首个合法值 + 命中层归因（纯函数）；
//   · settingLayers：从运行环境（Context.get 同形）读各层原值的统一
//     读取器——宿主服务与壳侧垫片同软取同降级（服务缺席 = 该层空）。
// 合成语义分三类，消费方按需选：
//   · 标量键（approval / timezone / archive 档键…）：chain + pickLayered
//     逐层首见合法值——非法值跳层继续向下（cr-1091 落盘即真相，垃圾值
//     由消费方天然回落）；
//   · 单元原值整体首见（二元组，cr-1981 auto-title）：chain + pickLayered 但
//     accept 判「model 非空」，取首个合法候选所在层的整份原值（model +
//     provider 一起）——不跨层拼接（provider 限定它那层登记的 model）；
//   · 单元对象（settingsOf 口径）：全局层打底、工作区层覆盖、Agent 层覆盖
//     （deepMerge，unit()）——逐字段回落缺省由消费方自持（shell-tools
//     limitsOf 形态）；agents 面的 settingsOf 口（壳垫片 / 主线服务）同序，
//     工作区层取法同源 workspaceSettingsOf（cr-1811）。
// 零 cordis 依赖：SettingEnv 用结构类型。设计正本 docs/design/platform/
// settings-layers.md。
// ============================================================

import { deepMerge, settingsOf } from './config.ts';

/** 候选：层名（归因文案——veto / 诊断直出）+ 该层读到的原值（undefined = 本层无值） */
export interface SettingCandidate {
  layer: string;
  value: unknown;
}

/** 解析结果：生效值 + 命中层名 */
export interface SettingHit<T> {
  value: T;
  layer: string;
}

/** 全不命中时的层名 */
export const DEFAULT_LAYER = '缺省';

/**
 * 首见合法值：按特异性自外向内遍历候选，accept 返回非 undefined 即采用；
 * 全不命中回落 fallback（layer = defaultLayer，缺省 DEFAULT_LAYER——消费方
 * 需描述自己的缺省来源时传入）。accept 缺省 = 非 undefined 即合法（候选值已由
 * 消费方归一为类型化值或 undefined 的形态——各层值域不同时归一在候选构造处
 *〔经 chain 的 normalize〕，accept 只做类型化判定）。0 / false / '' 是合法值，
 * 不按 falsy 判。
 */
export function pickLayered<T>(
  candidates: readonly SettingCandidate[],
  accept: (v: unknown) => T | undefined = (v) => v as T | undefined,
  fallback: T,
  defaultLayer: string = DEFAULT_LAYER,
): SettingHit<T> {
  for (const c of candidates) {
    const hit = accept(c.value);
    if (hit !== undefined) return { value: hit, layer: c.layer };
  }
  return { value: fallback, layer: defaultLayer };
}

/** 运行环境最小面（cordis Context.get 同形——宿主 / 壳通用；零 cordis 依赖） */
export interface SettingEnv {
  get(name: string, strict?: boolean): unknown;
}

/** 解析作用域：执行身份（Agent 层）+ 会话键（会话层）；缺省 = 对应层空 */
export interface SettingScope {
  agentId?: string;
  conversationId?: string;
}

/** 标准候选链的可选项 */
export interface ChainOptions {
  /** 会话层键名（conv-settings 键空间扁平，与单元键不同名——approval ↔ permission-gate.onAsk）；不传 = 无会话层 */
  sessionKey?: string;
  /**
   * 候选归一（cr-1688；cr-1759 收成单函数——各层值域分叉已消解，唯一消费方
   * 两层同一函数）：入参 = 该层原值，返回 undefined = 本层不认该值（跳层
   * 继续向下）。对链上每个候选同款应用；归一函数无层知识，层名仍由本读取器产出。
   */
  normalize?: (value: unknown) => unknown;
}

/** 五层原值读取器（settingLayers 返回面） */
export interface SettingReader {
  /** 工作区层单元原值（会话挂载工作区条目 settings[unit]；未挂载 / 缺席 undefined） */
  workspaceUnit(unit: string): unknown;
  /** 会话层（conv-settings 决策面 effective：无人桶 / 服务缺席 = {}） */
  session(): Record<string, string>;
  /** Agent 差异层单元原值（agents/<id>/<unit>.json 本体；缺席 undefined） */
  agentUnit(unit: string): unknown;
  /** 全局层单元原值（config.json settings[unit]；缺席 undefined） */
  globalUnit(unit: string): unknown;
  /** 全局层点路径值（settings.<a>.<b>——与 ConfigService.get 点路径同语义） */
  globalPath(path: string): unknown;
  /** 单元合成（全局层 ∪ 工作区层 ∪ Agent 层——纯函数 settingsOf 两两合成：全局层打底、工作区层覆盖、Agent 层覆盖；非对象单元值 → undefined） */
  unit(unit: string): Record<string, unknown> | undefined;
  /** 标准候选链：会话键（sessionKey 给定且有会话键时）> Agent 单元键 > 全局单元键 */
  chain(unit: string, key: string, opts?: ChainOptions): SettingCandidate[];
}

/**
 * ctx.agents 消费面——只要求 get：宿主 AgentsEditService 与壳 AgentsShim 的
 * 同形交集。cr-1586：此前还要求 settingsOf，而宿主编辑面没有该方法——
 * 读取器在宿主进程里取 Agent 层即 TypeError（首条 QQ 消息掀翻宿主）。
 */
interface AgentsFace {
  get(id: string): { settings?: Record<string, unknown> } | undefined;
}

/** ctx.config 消费面（ac-config ConfigService） */
interface ConfigFace {
  get<T>(key: string, fallback?: T): T | undefined;
}

/** ctx.workspace 消费面（cr-1803：工作区层读口——壳 WorkspaceShim / 宿主薄面同形，只要 unit 读口） */
interface WorkspaceFace {
  conversationSettings?(conversationId: string): Record<string, unknown> | undefined;
}

/** ctx.convSettings 消费面（主线服务与壳 ConvSettingsShim 同形） */
interface ConvSettingsFace {
  effective(conversationId: string): Record<string, string>;
}

/** 对象守卫：普通对象原样、其余（null / 数组 / 标量 / 旧 string 形状）→ undefined */
export function recordOf(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/** 对象守卫取键：非对象单元值不拆字符 */
function keyOf(obj: unknown, key: string): unknown {
  return recordOf(obj)?.[key];
}

/**
 * 工作区层整表（cr-1803 立、cr-1811 自读取器内联收出——agents 面 settingsOf
 * 口〔壳垫片 / 主线服务〕同用，三层合成序单源）：会话挂载工作区的登记条目
 * settings，经 ctx.workspace 软取；无会话键 / 未挂载 / 未登记 / 服务缺席 /
 * 面无该方法 / 非对象 = {}（该层空，合成零影响）。
 */
export function workspaceSettingsOf(env: SettingEnv, conversationId: string | undefined): Record<string, unknown> {
  if (conversationId === undefined) return {};
  const ws = env.get('workspace', false) as WorkspaceFace | undefined;
  return recordOf(ws?.conversationSettings?.(conversationId)) ?? {};
}

/**
 * 统一读取器：按作用域读会话 / Agent / 全局各层原值。软取全部服务
 * （strict=false）——任一服务缺席 = 该层空、链继续向下（壳最小单测树
 * 与宿主直调面同降级）。每次调用现取不缓存：配置轴 = 文件 / config 服务，
 * 与 settingsOf 直读同源。
 */
export function settingLayers(env: SettingEnv, scope: SettingScope = {}): SettingReader {
  const agents = () => env.get('agents', false) as AgentsFace | undefined;
  const config = () => env.get('config', false) as ConfigFace | undefined;
  const convSettings = () => env.get('convSettings', false) as ConvSettingsFace | undefined;
  const globalSettings = (): Record<string, unknown> => recordOf(config()?.get<unknown>('settings')) ?? {};
  const session = (): Record<string, string> => {
    const cid = scope.conversationId;
    return cid !== undefined ? (convSettings()?.effective(cid) ?? {}) : {};
  };
  const agentUnit = (unit: string): unknown =>
    scope.agentId !== undefined ? agents()?.get(scope.agentId)?.settings?.[unit] : undefined;
  const workspaceSettings = (): Record<string, unknown> => workspaceSettingsOf(env, scope.conversationId);
  const workspaceUnit = (unit: string): unknown => workspaceSettings()[unit];
  const globalUnit = (unit: string): unknown => globalSettings()[unit];
  // 点路径在 settings 对象上走（与 ConfigService.get 同序：中途非对象 → undefined）；
  // 与 globalUnit 同源同一份 settings——含点的单元名（tool.web_search）整体键取用走 globalUnit
  const globalPath = (path: string): unknown =>
    path.split('.').reduce<unknown>(
      (acc, part) => (acc !== null && typeof acc === 'object' && !Array.isArray(acc) ? (acc as Record<string, unknown>)[part] : undefined),
      globalSettings(),
    );
  // 各层原值由本读取器自取再合成——不经服务 settingsOf 口（cr-1586：宿主
  // agents 面无该方法；与壳 AgentsShim.settingsOf 具名分支同一纯函数，语义同）
  // 合成序 = 链序（工作区 cr-1803）：全局层打底 → 工作区层覆盖 → Agent 层覆盖。
  // 各层经 settingsOf 两两合成（工作区层以单单元对象为「全局」侧传入——同一纯
  // 函数，不另写合并）；无 agentId = 不取 Agent 层（与 agentUnit 同款缺席降级）
  const unit = (unitName: string): Record<string, unknown> | undefined => {
    const w = recordOf(workspaceUnit(unitName));
    const base = w !== undefined
      ? deepMerge(recordOf(globalUnit(unitName)) ?? {}, w)
      : globalUnit(unitName);
    return recordOf(scope.agentId !== undefined
      ? settingsOf({ [unitName]: base } as Record<string, unknown>, agents()?.get(scope.agentId)?.settings, unitName)
      : base);
  };
  /** 标准候选链（层名全仓同形——veto 归因文案单源） */
  const chain = (unitName: string, key: string, opts: ChainOptions = {}): SettingCandidate[] => {
    const norm = opts.normalize;
    const via = (v: unknown): unknown => (norm !== undefined ? norm(v) : v);
    const out: SettingCandidate[] = [];
    if (opts.sessionKey !== undefined && scope.conversationId !== undefined) {
      out.push({ layer: `会话键 ${opts.sessionKey}（${scope.conversationId}）`, value: via(session()[opts.sessionKey]) });
    }
    out.push({ layer: `工作区设置（${scope.conversationId ?? '?'} 挂载工作区 settings.${unitName}.${key}）`, value: via(keyOf(workspaceUnit(unitName), key)) });
    out.push({ layer: `Agent 设置（agents/${scope.agentId ?? '?'}/${unitName}.json）`, value: via(keyOf(agentUnit(unitName), key)) });
    out.push({ layer: `全局 config（config.json settings.${unitName}.${key}）`, value: via(keyOf(globalUnit(unitName), key)) });
    return out;
  };
  return { workspaceUnit, session, agentUnit, globalUnit, globalPath, unit, chain };
}
