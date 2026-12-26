// ============================================================
// tokens.ts —— token 估算（前端展示口径）
//
// 与后端 ac-text-budget estimateTokens 同款启发式：CJK 0.6 / 其他 0.3，
// 逐字符串向上取整。用于 Token 详情弹层的固定开销拆分（系统提示/工具
// 定义）——展示口径与后端归档估算一致，仅提示"≈"（与 provider 实际
// 计费 token 有偏差）。KV 缓存走势（cr-231）的 rpc 拉取薄壳同住本域。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';
import type { ChatMessage } from './types.ts';
import { directDialog, singleDialog, type DialogId } from './feed.ts';

const CJK = /[\u4e00-\u9fff]/;

/** 估算文本 token 数（CJK 0.6 / 其他 0.3，近似值用于展示） */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let tokens = 0;
  for (const ch of text) {
    tokens += CJK.test(ch) ? 0.6 : 0.3;
  }
  return Math.ceil(tokens);
}

/** 仪表视图键（cr-1162）：Token 占用仪表所属的会话视图标识——开销面归属
 *  判定用。归一口径：senior 形态优先级 group(gid) → single(sid) → direct(agentId，
 *  前缀 direct: 避免与 sid 撞键)。null = 无视图（未选 Agent——不并入开销）。 */
export interface GaugeViewShape {
  form?: 'direct' | 'group' | 'single' | 'pair';
  agentId?: string | null;
  conversationId?: string | null;
  single?: { id: string } | null;
}

export function gaugeViewKeyOf(data: GaugeViewShape): string | null {
  if (data.form === 'group') return data.conversationId ?? null;
  if (data.single) return data.single.id;
  return data.agentId ? 'direct:' + data.agentId : null;
}

/** 仪表所在分区（cr-1838）：single = 独立会话分区；direct = viewer 对桶 pair
 *  分区；群（暂隐）/ 未选 Agent = null（与 applicable gate 同判）。 */
export function gaugeDialogIdOf(data: GaugeViewShape): DialogId | null {
  if (data.single) return singleDialog(data.single.id);
  return data.agentId && data.form !== 'group' ? directDialog(data.agentId) : null;
}

/** 单条工具调用的（名, 参数文本）——两形态归一（cr-1856）：直播行是平铺形态
 *  {id, name, arguments}（feed-core 预备卡 / 子调用登记），历史行是契约的
 *  OpenAI 形态 {function:{name, arguments}}。此前只按 OpenAI 形态取
 *  c.function.name，run 进工具步即 TypeError → 仪表席位崩溃退位、控件消失
 *  且不自动复位。坏条目（两者皆缺）按 0 计——估算面不得炸渲染。 */
function toolCallText(c: unknown): { name: string; args: string } {
  const tc = (c !== null && typeof c === 'object' ? c : {}) as Record<string, unknown>;
  const fn = (tc.function !== null && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>;
  const flatName = tc.name;
  const nestedName = fn.name;
  const name = typeof flatName === 'string' ? flatName : typeof nestedName === 'string' ? nestedName : '';
  const raw = fn.arguments !== undefined ? fn.arguments : tc.arguments;
  let args = '';
  try {
    const text = typeof raw === 'string' ? raw : raw === undefined ? '' : JSON.stringify(raw);
    args = typeof text === 'string' ? text : '';
  } catch { args = ''; }
  return { name, args };
}

/** run 中在途增量估算（cr-1838——P+delta 的 delta 搬到前端）：末步真实 prompt
 *  覆盖到该步请求为止，其后新落的行（步输出正文 / 思考 / 工具调用参数 /
 *  在途流式 / 注入体）按与后端同款启发式估算。工具结果行只计 content（结果
 *  正文）；工具调用参数只计 agent 行的 toolCalls（工具行的 arguments 是同一
 *  调用的渲染副本，不计防双计）。from = 上次 prompt 采样时的行数（当时存量
 *  行均已被该 prompt 覆盖）；行数回缩（截断 / 删除）→ 0。
 *  防御式（cr-1856）：本函数在 computed 内跑，任一坏行抛错 = 席位退位
 *  （控件消失不自动复位）——单行估算异常按 0 计并继续。 */
export function inflightTokensSince(rows: ChatMessage[] | undefined, from: number): number {
  // Array.isArray 而非 truthy：feed 的 rawMessages 以 reactive 代理出现，且本函数
  // 在席位 computed 内跑——入参形状不可信（真机数据面防御，非类型面）
  const list = rows as unknown;
  if (!Array.isArray(list) || from >= list.length) return 0;
  let n = 0;
  for (let i = Math.max(0, from); i < list.length; i++) {
    const m = list[i] as ChatMessage | null | undefined;
    if (m === null || typeof m !== 'object') continue;
    try {
      n += estimateTokens(m.content) + estimateTokens(m.thinking ?? m.reasoning_content) + estimateTokens(m.contextContent);
      if (m.role !== 'tool' && Array.isArray(m.toolCalls)) {
        for (const c of m.toolCalls) {
          const { name, args } = toolCallText(c);
          n += estimateTokens(name) + estimateTokens(args);
        }
      }
    } catch { /* 单行估算异常不影响其余行 */ }
  }
  return n;
}

/**
 * token 数 K/M 级约化（展示）：≥999.5K 进 M 档（一位小数、≥100M 取整）、
 * ≥1K 进 K 档（一位小数、≥100K 取整）、<1K 原样（未命中明细等小值
 * 约化反而失真）。示例：313 → '313'；12,345 → '12.3K'；196,025 → '196K'；
 * 1,000,000 → '1M'；1,500,000 → '1.5M'。
 */
export function fmtTokenCount(n: number): string {
  if (n >= 999_500) {
    // K 档舍入会到 1000K——直接进 M 档
    const m = n / 1_000_000;
    return `${m >= 100 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
}

/** 间隔约化（KV 弹窗 hover「距上一步」，cr-2042）：< 60 秒按秒（原按分取整把秒级间隔
 *  显示成「0 分」）、< 60 分按分、其余「H 小时 M 分」（整点省分）。无效 / 负 → 空串。 */
export function fmtGapShort(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm === 0 ? `${h} 小时` : `${h} 小时 ${rm} 分`;
}

/** KV 缓存走势点（session/kv-timeline 返回形；cr-232 步粒度：每点 = 一次
 *  有计量的 LLM 调用——hit+miss=0 的步无计量不入序列） */
export interface KvTimelinePoint {
  /** 步收束时刻（epoch ms；旧形态 run 合计回退点 = run 时间戳） */
  ts: number;
  hit: number;
  miss: number;
  /** 本步请求真实上下文 token（cr-761 上下文占用实时驱动；旧宿主/无计量步缺席） */
  prompt?: number;
  /** 所属 run 在本会话时间线内的序号（cr-1991 宿主随点附——run 分界 / 每轮首请求识别；旧宿主缺席） */
  run?: number;
}

/** 会话步级 KV 缓存序列（全量；弹层打开时懒加载）。points 缺席时回落
 *  entries 兼容键（cr-714 前旧宿主 stub 形态——session/kv-timeline 曾返回
 *  { entries: [] }）。 */
export async function fetchKvTimeline(
  conversationId: string,
  rpc: RpcClientFace,
): Promise<KvTimelinePoint[]> {
  const r = await rpc.call<{ points?: KvTimelinePoint[]; entries?: unknown[] }>('session/kv-timeline', { conversationId });
  if (Array.isArray(r.points)) return r.points;
  if (Array.isArray(r.entries)) {
    return r.entries.filter((e): e is KvTimelinePoint =>
      e !== null && typeof e === 'object'
      && typeof (e as KvTimelinePoint).ts === 'number'
      && typeof (e as KvTimelinePoint).hit === 'number'
      && typeof (e as KvTimelinePoint).miss === 'number');
  }
  return [];
}

/** KV 走势代表点（cr-311 降采样产物）：i = 原始步号（定位/hover 显示），
 *  empty = 无计量占位（断线语义，hit/miss 无效） */
export interface KvSample {
  i: number;
  ts: number;
  hit: number;
  miss: number;
  empty: boolean;
}

/** KV 走势 min-max 降采样（cr-311）：步数 ≤ maxSamples 原样直通；超限按
 *  桶取命中率极值两点为代表（顺序保持）——桶内深谷（骤降）不因取均值/抽稀
 *  而消失。全桶无计量 → 一个 empty 占位（维持 null 断线）。x 定位用原始步号 i，
 *  走势横向比例与全量绘制一致。 */
export function downsampleKvSteps(points: KvTimelinePoint[], maxSamples = 440): KvSample[] {
  const asSample = (i: number): KvSample => {
    const p = points[i];
    return { i, ts: p.ts, hit: p.hit, miss: p.miss, empty: p.hit + p.miss <= 0 };
  };
  if (points.length <= maxSamples) {
    return points.map((_, i) => asSample(i));
  }
  // 桶数 = maxSamples/2：每桶最多 min+max 两代表点，总点数 ≤ maxSamples
  const buckets = Math.max(1, Math.floor(maxSamples / 2));
  const bucketSize = points.length / buckets;
  const out: KvSample[] = [];
  for (let b = 0; b < buckets; b++) {
    // 桶界共享一条边（本桶 hi ≡ 下桶 lo）：floor/ceil 各算会出现小数边界重叠，
    // 同一步在相邻两桶重复当选
    const lo = Math.floor(b * bucketSize);
    const hi = b === buckets - 1 ? points.length : Math.floor((b + 1) * bucketSize);
    let minR = Infinity, maxR = -Infinity, minI = -1, maxI = -1;
    for (let k = lo; k < hi; k++) {
      const t = points[k].hit + points[k].miss;
      if (t <= 0) continue;
      const r = points[k].hit / t;
      if (r < minR) { minR = r; minI = k; }
      if (r > maxR) { maxR = r; maxI = k; }
    }
    if (minI < 0) { out.push({ i: lo, ts: points[lo].ts, hit: 0, miss: 0, empty: true }); continue; }
    const first = Math.min(minI, maxI);
    const last = Math.max(minI, maxI);
    out.push(asSample(first));
    if (last !== first) out.push(asSample(last));
  }
  return out;
}

// ── KV 摘要 / 冷启动归因（cr-1991）──
// 依据：缓存报告交叉验证（2026-12-24）——run 内步 1+ 命中率常态 ≥99%，未命中
// 几乎全在每轮首请求（step 0）：开发期改前缀 49% / 空闲过期 18% / 压缩后
// 新前缀 3%；例外是跨首个 16K 边界的清零（run 内第二步，cr-1998）。所以
//「逐步命中率走势」信息量低（一条 99% 直线偶有深谷），有意义的是：冷启动
// 次数（看事件数而非平均）、未命中总量（按全价付的 token）、以及每次冷启动的
// 推测原因（按间隔 / 前缀大小 / 压缩时刻归因——报告同款规则，推测非事实）。

/** 冷启动判定：一步命中率低于本值（报告口径 <50%；任何步，run 内第二步也会因跨首个
 *  16K 边界清零——cr-1998）；会话首请求不计（cr-1994） */
export const KV_COLD_RATE = 0.5;
/** 与上一步间隔 ≥ 本分钟数 → 推测「空闲过期」（实测保留 51–78 分，取下界内） */
export const KV_IDLE_GAP_MIN = 50;
/** 压缩收束后本窗口内的首请求 → 推测「压缩后新前缀」 */
export const KV_COMPACTION_WINDOW_MS = 3 * 60_000;
/** 无 run 序号（旧宿主）时的 run 分界回落判据：间隔 ≥ 本分钟数视为新轮 */
export const KV_RUN_GAP_FALLBACK_MIN = 5;
/** 首次跨界阈值（token）：前缀从不足本值涨过本值的那一步，缓存归零（glm 实测 2026-12-24：
 *  9.7K→25.7K hit 0 / 8K→22K hit 0，上一步还命中的短前缀一并归零；≥16K 后的 32K / 48K… 边界
 *  不触发——大会话 80 次跨界 79 次命中正常。典型场景：小会话里 load_skill 一步注入十几 K）。
 *  成因未明（cr-2013 修正，原记「16K 缓存块 → 整段重算」不成立）：命中非块对齐、16K 以下
 *  照常命中 → 非缓存块；旧前缀 KV 不随总长失效 → 非整段重算。疑提供商按长度分桶路由 /
 *  缓存分层在此阈值切换，旧前缀缓存对 ≥16K 请求不可达——推测非事实 */
export const KV_FIRST_BLOCK = 16 * 1024;

export type KvColdCause = 'idle' | 'boundary' | 'compaction' | 'other';
export interface KvColdStart {
  /** 步序号（0 起，原始步域） */
  i: number;
  /** run 序号（时间线内第几轮；旧宿主 = 按回落分界计） */
  run: number;
  ts: number;
  hit: number;
  miss: number;
  rate: number;
  /** 距上一步的间隔（分）；首步 = null */
  gapMin: number | null;
  cause: KvColdCause;
  causeText: string;
}
export interface KvSummary {
  steps: number;
  runs: number;
  hit: number;
  miss: number;
  /** 总命中率（无计量 = null） */
  hitRate: number | null;
  coldStarts: KvColdStart[];
  /** 每轮首请求的步序号（升序；画 run 分界用） */
  runStarts: number[];
}

/** 每轮首请求的步序号：有 run 序号按序号变判；无（旧宿主）按间隔回落 */
export function kvRunStartsOf(points: KvTimelinePoint[]): number[] {
  const hasRun = points.length > 0 && typeof points[0].run === 'number';
  const out: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (i === 0) { out.push(0); continue; }
    if (hasRun) {
      if (points[i].run !== points[i - 1].run) out.push(i);
    } else if (points[i].ts - points[i - 1].ts >= KV_RUN_GAP_FALLBACK_MIN * 60_000) {
      out.push(i);
    }
  }
  return out;
}

function kvColdCauseOf(
  ts: number, gapMin: number | null, compactions: Array<{ endTs: number }>, prevSize: number | null, size: number,
): { cause: KvColdCause; causeText: string } {
  if (gapMin !== null && gapMin >= KV_IDLE_GAP_MIN) {
    return { cause: 'idle', causeText: `空闲 ${Math.round(gapMin)} 分——缓存已过期（实测保留 51–78 分）` };
  }
  if (prevSize !== null && prevSize < KV_FIRST_BLOCK && size >= KV_FIRST_BLOCK) {
    return {
      cause: 'boundary',
      causeText: `跨首个 16K 边界（${Math.round(prevSize / 1024)}K→${Math.round(size / 1024)}K）——前缀自不足 16K 涨过 16K，缓存归零（仅首次跨界触发；提供商侧成因未明）`,
    };
  }
  if (compactions.some((c) => ts - c.endTs >= 0 && ts - c.endTs <= KV_COMPACTION_WINDOW_MS)) {
    return { cause: 'compaction', causeText: '压缩后首请求——新前缀必然未命中' };
  }
  return { cause: 'other', causeText: '前缀变化（改配置 / 人格 / 工具面）或缓存未及生效' };
}

/** 会话 KV 摘要：累计命中 / 未命中、冷启动清单（含推测原因）、run 分界 */
export function kvSummaryOf(points: KvTimelinePoint[], compactions: Array<{ endTs: number }> = []): KvSummary {
  let hit = 0, miss = 0;
  for (const p of points) { hit += p.hit; miss += p.miss; }
  const runStarts = kvRunStartsOf(points);
  const coldStarts: KvColdStart[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const size = p.prompt ?? (p.hit + p.miss);
    if (size <= 0) continue;
    const rate = p.hit / size;
    if (rate >= KV_COLD_RATE) continue;
    // cr-1994：会话首请求不算——新会话第一个请求前面没有任何东西可命中，是「必然」
    // 不是冷启动（计入会让每个新会话一开场就报一次红字）
    if (i === 0) continue;
    // cr-1998：任何命中率 <50% 的步都是冷启动事件（原只认每轮首请求——跨 16K 边界的
    // 清零发生在 run 内第二步〔load_skill 注入后〕，首请求口径漏判）
    const prev = points[i - 1];
    const prevSize = prev.prompt ?? (prev.hit + prev.miss);
    const gapMin = (p.ts - prev.ts) / 60_000;
    const { cause, causeText } = kvColdCauseOf(p.ts, gapMin, compactions, prevSize > 0 ? prevSize : null, size);
    coldStarts.push({
      i, run: typeof p.run === 'number' ? p.run : runStarts.filter((x) => x <= i).length - 1, ts: p.ts,
      hit: p.hit, miss: p.miss, rate, gapMin, cause, causeText,
    });
  }
  return {
    steps: points.length, runs: runStarts.length, hit, miss,
    hitRate: hit + miss > 0 ? hit / (hit + miss) : null, coldStarts, runStarts,
  };
}

/** 时刻短格式 MM-DD HH:mm（无效 ts = 空串） */
export function fmtClockShort(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

