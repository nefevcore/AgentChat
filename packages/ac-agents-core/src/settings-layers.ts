// ============================================================
// ac-agents-core/src/settings-layers.ts —— 设置分层解析单源（cr-1561）
//
// 「会话 → Agent → 全局 → 缺省」取值链的词汇与解析口。此前四层链在
// ~20 个包里各写一份（ctx.get 软取样板 + 首见判定 + 回落缺省 + 归因
// 文案），全局层读取口三次走散（cr-1202 timers / cr-1203 workspace-files
// / cr-1290 壳垫片无全局层）。本文件收口为两件事：
//   · pickLayered：候选序列上取首个合法值 + 命中层归因（纯函数）；
//   · settingLayers：从运行环境（Context.get 同形）读各层原值的统一
//     读取器——宿主服务与壳侧垫片同软取同降级（服务缺席 = 该层空）。
// 合成语义分两类，消费方按需选：
//   · 标量键（approval / timezone / archive 档键…）：chain + pickLayered
//     逐层首见合法值——非法值跳层继续向下（cr-1091 落盘即真相，垃圾值
//     由消费方天然回落）；
//   · 单元对象（settingsOf 口径）：全局层打底、Agent 层覆盖（deepMerge，
//     unit()）——逐字段回落缺省由消费方自持（shell-tools limitsOf 形态）。
// 零 cordis 依赖：SettingEnv 用结构类型。设计正本 docs/design/platform/
// settings-layers.md。
// ============================================================

import { settingsOf } from './config.ts';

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
 * 消费方归一为类型化值或 undefined 的形态——各层值域不同时用这个口，
 * 归一放候选构造处，不放 accept）。0 / false / '' 是合法值，不按 falsy 判。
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
   * 逐层归一（cr-1688）：各层值域不同时在候选构造处归一——入参 = 该层
   * 原值，返回 undefined = 本层不认该值（跳层继续向下）。按层分给，归一
   * 函数无须知道自己在哪一层；未给的层原值透传。
   */
  normalize?: {
    session?: (value: unknown) => unknown;
    agent?: (value: unknown) => unknown;
    global?: (value: unknown) => unknown;
  };
}

/** 四层原值读取器（settingLayers 返回面） */
export interface SettingReader {
  /** 会话层（conv-settings 决策面 effective：无人桶 / 服务缺席 = {}） */
  session(): Record<string, string>;
  /** Agent 差异层单元原值（agents/<id>/<unit>.json 本体；缺席 undefined） */
  agentUnit(unit: string): unknown;
  /** 全局层单元原值（config.json settings[unit]；缺席 undefined） */
  globalUnit(unit: string): unknown;
  /** 全局层点路径值（settings.<a>.<b>——与 ConfigService.get 点路径同语义） */
  globalPath(path: string): unknown;
  /** 单元合成（全局层 ∪ Agent 层——纯函数 settingsOf：全局层打底、Agent 层覆盖；非对象单元值 → undefined） */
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
  const unit = (unitName: string): Record<string, unknown> | undefined =>
    recordOf(scope.agentId !== undefined
      ? settingsOf(globalSettings(), agents()?.get(scope.agentId)?.settings, unitName)
      : undefined);
  /** 标准候选链（层名全仓同形——veto 归因文案单源） */
  const chain = (unitName: string, key: string, opts: ChainOptions = {}): SettingCandidate[] => {
    const norm = opts.normalize;
    /** 逐层归一应用（未给该层归一 = 原值透传） */
    const via = (f: ((v: unknown) => unknown) | undefined, v: unknown): unknown => (f !== undefined ? f(v) : v);
    const out: SettingCandidate[] = [];
    if (opts.sessionKey !== undefined && scope.conversationId !== undefined) {
      out.push({ layer: `会话键 ${opts.sessionKey}（${scope.conversationId}）`, value: via(norm?.session, session()[opts.sessionKey]) });
    }
    out.push({ layer: `Agent 设置（agents/${scope.agentId ?? '?'}/${unitName}.json）`, value: via(norm?.agent, keyOf(agentUnit(unitName), key)) });
    out.push({ layer: `全局 config（config.json settings.${unitName}.${key}）`, value: via(norm?.global, keyOf(globalUnit(unitName), key)) });
    return out;
  };
  return { session, agentUnit, globalUnit, globalPath, unit, chain };
}
