// ============================================================
// ac-tool-disclosure/src/index.ts —— 工具面渐进披露词法纯库
//
// 三面分离的纯函数单源：注册面（ToolDefinition 原文）→ 模型面（摘要 +
// 参数结构，常驻 provider tools[] / SDK 索引）+ 用法面（全文，按需 help 取）。
// 四个消费面同一份实现，防走散：① ac-agent-loop 真面（normalizeToolSpecs）
// ② ac-shell-conversation toolDefs() / ac-host-webui staticToolDefs 估算面
//    （Token 仪表须与真 run 同口径）③ ac-run-code-core SDK 块（本包零依赖——
//    worker 镜像零传递膨胀；走 ac-core-utils 入口会拖入 js-yaml，深路径 import
//    又触依赖卫生规则，故独立成包）④ ac-tools help 工具 /
//    执行入口报错即文档。
//
// 压缩规则（只动 description 文本，type/required/enum/additionalProperties/
// 嵌套结构逐字节不变——「结构移不走」）：
//   · 工具描述 → summary（authored ≤AUTHORED_SUMMARY_MAX）?? 首句派生
//     （deriveSummary：括号 / 引号内不断句——朴素首句切分会断在未闭合括号内）；
//   · 参数描述 → 首分句 ≤PARAM_DESC_MAX；「[a/b] 释义」形态的映射型描述恒不截
//     （action↔参数的对应关系只住在描述里，截了 = 毁掉「哪个 action 配哪个
//     参数」——判据是规则而非手写白名单）。
// 报错即文档：validateToolArgs 的三项形状校验（与 run_code 子调用前置校验
// 同一实现）失败时经 withToolDoc 内联用法全文——模型下一步直接可修，零额外轮次。
// ============================================================

/** 投影输入的极小工具形状（ToolDefinition 的子集——纯库不依赖契约包运行时） */
export interface ToolSpecSource {
  name: string;
  description?: string;
  /** 模型常驻面摘要覆盖值（authored）；缺省由 description 首句派生 */
  summary?: string;
  /** JSON Schema 参数表 */
  parameters?: Record<string, unknown>;
  /** 用法面（按需）：示例 / 踩坑 / action↔参数映射等；缺省 = 描述全文 + 参数表 */
  help?: () => string;
}

/**
 * 面投影压缩的前置条件（正本：docs/design/platform/run-level-slots-and-row-placement.md「投影轴」）：
 * 压缩 ⇔ 该面有全文取回通道——模型只见摘要时，必须能按需拿到用法全文，否则「摘要
 * 形态出现、全文为功能」的契约断裂（面里没有 help 工具时只见摘要无通道）。三面同判：
 *   · tc-programmatic：SDK 内置 `tools.help`（worker 镜像内置、不依赖注册工具）→ 压；
 *   · tc-base ∧ help ∈ 面：注册的 help 工具 → 压；
 *   · 其余（help ∉ 面）：**全文**——fail-safe 到正确，多付 token 不丢功能。
 * 故「要不要给判定会话加 help」是运营者的 token 取舍，不影响正确性。
 */
export function disclosureFor(face: readonly string[] | undefined, toolMode: string, allNames?: readonly string[]): ToolDisclosure {
  if (toolMode === 'tc-programmatic') return {};
  const hasHelp = face !== undefined
    ? face.includes('help')
    : allNames?.includes('help') === true; // face 缺省 = 全部注册面（LoopRunRequest.tools 同义）
  return hasHelp ? {} : { description: 'full', paramDesc: 'full' };
}

/** 披露档位（两档独立开关——回滚粒度小） */
export interface ToolDisclosure {
  /** 工具描述档：'summary'（缺省）摘要 | 'full' 原文 */
  description?: 'full' | 'summary';
  /** 参数描述档：'first-clause'（缺省）首分句 ≤PARAM_DESC_MAX（映射型不截）| 'full' 原文 */
  paramDesc?: 'full' | 'first-clause';
}

/** 派生摘要上限（字符）——选型信息（是什么 / 何时用）够用即可；用法全文按需取 */
export const SUMMARY_MAX = 100;
/** authored summary 上限（字符，注册期守卫）——比派生多留一句硬约束的余地 */
export const AUTHORED_SUMMARY_MAX = 110;
/** 参数描述首分句上限（字符） */
export const PARAM_DESC_MAX = 80;

const OPENERS = '([{（「『“‘《【〈';
const CLOSERS = ')]}）」』”’》】〈';

/**
 * 括号 / 引号感知的顶层可切位表：top[i] = 位置 i 之前深度归零（i 处可切）。
 * deriveSummary 与首分句切分共用。
 */
function topLevelCutPoints(text: string): boolean[] {
  const top: boolean[] = [true];
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (OPENERS.includes(ch)) depth++;
    else if (CLOSERS.includes(ch) && depth > 0) depth--;
    top.push(depth === 0 && !quoted);
  }
  return top;
}

/** 软换行归一为空格（多行描述 → 单行摘要源文本） */
function flatten(description: string | undefined): string {
  return (description ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(' ');
}

/**
 * 描述 → 摘要。整体 ≤ 上限原样返回；否则切
 * 首个顶层句读（。；！？——括号 / 引号内不算）；首句仍超限 → 上限处回退到顶层、
 * 再退到最近的顶层分隔（、，：）截断加「…」——绝不在括号 / 引号内断开。
 * 参数描述首分句（compactParameters）以更小上限复用同一切法。
 */
export function deriveSummary(description: string | undefined, max: number = SUMMARY_MAX): string {
  const text = flatten(description);
  if (text.length <= max) return text;
  const top = topLevelCutPoints(text);
  for (let i = 0; i < max; i++) {
    if (top[i] && '。；;！？'.includes(text[i])) return text.slice(0, i + 1).replace(/[。；;！？\s]+$/, '');
  }
  let cut = max;
  while (cut > 0 && !top[cut]) cut--;
  const floor = Math.floor(max * 0.4);
  if (cut < floor) cut = max;
  else {
    for (let i = cut - 1; i >= floor; i--) {
      if (top[i] && '、，,：'.includes(text[i])) { cut = i; break; }
    }
  }
  return text.slice(0, cut).replace(/[\s、，,：]+$/, '') + '…';
}

/** 映射型参数描述判定：「[a/b] 释义」——动作到参数的对应关系只住在描述里，恒不截 */
export function isActionMappedDesc(description: string): boolean {
  return /^\[[^\]]+\]/.test(description.trim());
}

/**
 * 参数描述压缩（first-clause 档）：顶层 properties 逐参数——映射型不截、无描述
 * 不动、嵌套不递归（浅层口径与 validateToolArgs 一致）。不触碰入参（注册面
 * 原文零改写——UI 目录 / 门禁 / help 全文面都读它）；无可压缩项时原引用返回。
 */
export function compactParameters(
  parameters: Record<string, unknown>,
  max: number = PARAM_DESC_MAX,
): Record<string, unknown> {
  const props = parameters.properties;
  if (props === undefined || typeof props !== 'object' || props === null) return parameters;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, sub] of Object.entries(props as Record<string, unknown>)) {
    const d = sub !== null && typeof sub === 'object' ? (sub as Record<string, unknown>).description : undefined;
    if (typeof d !== 'string' || d.trim() === '' || isActionMappedDesc(d)) { out[key] = sub; continue; }
    const compact = deriveSummary(d, max);
    if (compact === d) { out[key] = sub; continue; }
    changed = true;
    out[key] = { ...(sub as Record<string, unknown>), description: compact };
  }
  return changed ? { ...parameters, properties: out } : parameters;
}

/** 模型常驻面选型摘要：authored summary ?? 首句派生（SDK 索引条目与 projectToolSpec 同口径） */
export function resolveSummary(def: ToolSpecSource): string {
  return def.summary ?? deriveSummary(def.description);
}

/**
 * 全文档的描述正文（cr-2183）：description + 契约 help 增量。full 档的存在理由是
 * 「面里没有取回通道，摘要形态出现、全文为功能的契约断裂」——增量同样只在按需
 * 披露时返回，没有通道时若只回描述原文，住 help 的用法纪律就静默丢失（browser /
 * computer 的指引段下沉 help 后即此形态）。须纯函数（help 契约同款），前缀快照稳定。
 */
function fullDescription(def: ToolSpecSource): string {
  const base = def.description ?? '';
  const extra = def.help !== undefined ? def.help().trim() : '';
  if (extra === '') return base;
  return base === '' ? extra : base + '\n\n' + extra;
}

/** 单工具模型面投影（normalizeToolSpecs 的函数体；估算面 / 前缀快照同口径消费） */
export function projectToolSpec(
  def: ToolSpecSource,
  disclosure: ToolDisclosure = {},
): { name: string; description?: string; parameters?: Record<string, unknown> } {
  const description = disclosure.description === 'full' ? fullDescription(def) : resolveSummary(def);
  const parameters = disclosure.paramDesc === 'full' || def.parameters === undefined
    ? def.parameters
    : compactParameters(def.parameters);
  return {
    name: def.name,
    ...(description !== '' ? { description } : {}),
    ...(parameters !== undefined ? { parameters } : {}),
  };
}

/** schema 单值 → 可读类型标签（用法面参数表渲染） */
function typeLabelOf(schema: unknown): string {
  if (schema === true || schema === undefined) return 'unknown';
  if (typeof schema !== 'object' || schema === null) return 'unknown';
  const s = schema as Record<string, unknown>;
  const union = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : undefined;
  if (union !== undefined) return union.map((x) => typeLabelOf(x)).join(' | ');
  switch (s.type) {
    case 'string': {
      const en = Array.isArray(s.enum) ? s.enum.filter((x): x is string => typeof x === 'string') : [];
      return en.length > 0 ? en.map((v) => JSON.stringify(v)).join(' | ') : 'string';
    }
    case 'number':
    case 'integer': return 'number';
    case 'boolean': return 'boolean';
    case 'array': return `array<${typeLabelOf(s.items)}>`;
    case 'object': return 'object';
    default: return typeof s.type === 'string' ? s.type : 'unknown';
  }
}

/**
 * 工具用法全文（按需披露体，tc-base 面形态）：description 全文 + 参数表（名 /
 * 类型 / 必填 / 枚举 / 描述全文）+ def.help()。help 工具的返回值与参数校验
 * 失败内联的文档是同一份。
 */
export function renderToolHelp(def: ToolSpecSource): string {
  const lines: string[] = [`## ${def.name}`];
  if (def.description !== undefined && def.description !== '') {
    for (const l of def.description.split('\n').map((x) => x.trimEnd())) lines.push(l);
  }
  const props = def.parameters?.properties;
  if (props !== undefined && typeof props === 'object' && props !== null) {
    const required = new Set(Array.isArray(def.parameters?.required) ? (def.parameters!.required as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    const rows = Object.entries(props as Record<string, unknown>);
    if (rows.length > 0) {
      lines.push('', '参数（★ = 必填）：');
      for (const [key, sub] of rows) {
        const s = sub !== null && typeof sub === 'object' ? sub as Record<string, unknown> : {};
        const d = typeof s.description === 'string' ? flatten(s.description) : '';
        lines.push(`- ${key}${required.has(key) ? '★' : ''}: ${typeLabelOf(sub)}${d !== '' ? ' —— ' + d : ''}`);
      }
    }
  }
  const extra = def.help !== undefined ? def.help().trim() : '';
  if (extra !== '') lines.push('', ...extra.split('\n'));
  return lines.join('\n');
}

/** 报错即文档：形状类失败消息内联该工具用法全文 */
export function withToolDoc(def: ToolSpecSource, message: string): string {
  return `${message}。\n${def.name} 用法全文：\n${renderToolHelp(def)}`;
}

/**
 * 参数形状校验（run_code 子调用前置校验 validateInvoke 与 ac-tools 执行入口
 * 共用同一实现）。拒绝项（错误面向模型自修）：
 *   · 缺 required 参数（undefined 值视同缺参）；
 *   · enum 参数值不在字面量联合内（附合法值集；非字符串值缺省跳过——数字 enum 场景不误伤）；
 *   · additionalProperties:false 的 schema 传未知键（开放 schema 缺省放行——
 *     JSON Schema 缺省语义即开放世界，防第三方工具误伤）。
 * 深度：顶层参数级。args 非对象一律按空参面校验（零参调用 args 为 undefined，
 * 不归一化则 Object.entries(undefined) 同步抛错，逃逸成整壳退出）。
 * 返回 undefined = 放行。
 */
export function validateToolArgs(def: ToolSpecSource, args: unknown): string | undefined {
  const safeArgs: Record<string, unknown> = args !== null && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown>
    : {};
  const p = def.parameters;
  const schema = p !== undefined && typeof p === 'object' && (p as { type?: unknown }).type === 'object'
    ? (p as { properties?: unknown; required?: unknown; additionalProperties?: unknown })
    : undefined;
  if (schema === undefined) return undefined; // 无 schema = 开放参数面，放行
  const props = schema.properties !== undefined && typeof schema.properties === 'object'
    ? schema.properties as Record<string, unknown>
    : undefined;
  const required = Array.isArray(schema.required)
    ? schema.required.filter((x): x is string => typeof x === 'string')
    : [];
  for (const key of required) {
    if (!(key in safeArgs) || safeArgs[key] === undefined) {
      return `工具 "${def.name}" 缺必填参数 ${key}（schema required）——补参后重试`;
    }
  }
  for (const [key, value] of Object.entries(safeArgs)) {
    const sub = props?.[key];
    if (sub === undefined) {
      if (schema.additionalProperties === false) {
        return `工具 "${def.name}" 无参数 ${key}（schema additionalProperties:false）——已知参数：${props !== undefined ? Object.keys(props).join('、') : '无'}；去参后重试`;
      }
      continue; // 开放 schema：未知键放行
    }
    const en = sub !== null && typeof sub === 'object' && Array.isArray((sub as { enum?: unknown }).enum)
      ? (sub as { enum: unknown[] }).enum.filter((x): x is string => typeof x === 'string')
      : undefined;
    if (en !== undefined && en.length > 0 && typeof value === 'string' && !en.includes(value)) {
      return `工具 "${def.name}" 参数 ${key}="${String(value).slice(0, 40)}" 不在合法值集——合法值：${en.map((v) => JSON.stringify(v)).join(' | ')}；改值后重试`;
    }
  }
  return undefined;
}

/**
 * 编辑距离最近名（typo 自纠建议；并列取字典序首个——输出确定）。
 * 阈值闸：仅当 dist ≤ max(2, ⌊len/3⌋) 才值得建议——无阈值时
 * memory_write（与 write 距离 7）这类语义无关名也被推荐，把调用引向不等价的
 * 近形名。超阈返 undefined（调用方文案回落「（无可用工具）」——不误导优于有建议）。
 *
 * 合取闸 dist ≤ ⌊len/2⌋：上式在 len ≤ 6 时 ⌊len/3⌋ ≤ 2 ⟹ max 恒取 2，短名的
 * 判据退化为「距离 ≤ 2 一律建议」——foo(3) → job 距离 2 仍被推荐，语义毫无关系。
 * 两闸取下限后 len≤6 的上限为 ⌊len/2⌋（3→1 / 4→2 / 5→2 / 6→3）：raed→read
 * （距离 2、len 4）仍建议，foo→job（距离 2、len 3）不再建议。长名不受影响
 * （len≥7 时 ⌊len/2⌋ > max(2,⌊len/3⌋)，取小后仍是原式）。
 */
export function nearestName(names: readonly string[], target: string): string | undefined {
  let best: string | undefined;
  let bestDist = Infinity;
  for (const n of names) {
    const dist = editDistance(target, n);
    if (dist < bestDist || (dist === bestDist && best !== undefined && n < best)) {
      best = n;
      bestDist = dist;
    }
  }
  if (best === undefined) return undefined;
  const len = target.length;
  // 合取闸：⌊len/2⌋ 防短名退化成「距离 ≤2 一律建议」
  return bestDist <= Math.max(2, Math.floor(len / 3)) && bestDist <= Math.floor(len / 2)
    ? best
    : undefined;
}

/** Levenshtein 编辑距离（小写归一——大小写 typo 同样命中） */
function editDistance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i, ...Array(t.length).fill(0)]);
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[s.length][t.length];
}

/** 规范化工具规格（与 ac-llm LlmToolSpec 结构同形——纯库不 import 契约包，结构兼容即可赋值） */
export interface ToolFaceSpec {
  type: 'function';
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

/**
 * 工具名清单 → 规范化 ToolFaceSpec[]（缺省 = 全部已注册工具；空清单 = 空集）。
 * 顺序规范化：按工具名**字典序**——与注册顺序 / 插件装卸时序解耦（注册顺序是
 * 插件加载时序的产物，HMR / 装卸即变 → 前缀抖动）。排序变更即前缀缓存全量失效，
 * 一次性成本可接受。
 * 导出供 ac-singles 前缀快照同口径计算 specs 哈希——唯一规范化点，防两处漂移。
 * 函数体经 projectToolSpec 压缩（缺省摘要 + 参数首分句）——模型面常驻瘦身；
 * 传 { description: 'full', paramDesc: 'full' } 回到原文（回滚开关）。
 */
export function normalizeToolSpecs(
  defs: ReadonlyArray<ToolSpecSource>,
  names: string[] | undefined,
  disclosure: ToolDisclosure = {},
): ToolFaceSpec[] {
  const selected = (names ? defs.filter((d) => names.includes(d.name)) : defs)
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return selected.map((d) => ({ type: 'function' as const, function: projectToolSpec(d, disclosure) }));
}

// ── help 入口层 ──────────────────────────────────────────────
// 注册 help（ac-help，tc-base）与 SDK 内置 tools.help（ac-run-code-core → worker）
// 共用这里的入口逻辑（目录 / 查找 / 上限 / 最近名 / 文本拼接）：面解析各归各
// （注册面 = call.face ∩ 注册面；SDK 面 = projectionFace 快照），全文渲染器经参数
// 注入——两面全文词法本就不同（tc-base「## name + 参数表」；SDK「JSDoc 块 + 签名
// 行」，与索引共用签名渲染器）。共用的是入口而非全文词法。

/** 单次全文上限（工具数）——超出部分跳过并在回执点名（防一次拉半个面的全文进历史） */
export const HELP_MAX_NAMES = 8;

/** help 索引条目：名 + 选型摘要（resolveSummary 同口径）+ 用法全文（渲染器注入） */
export interface HelpEntry {
  name: string;
  summary: string;
  doc: string;
}

/** help 索引：Record<工具名, HelpEntry>，键序字典序（目录态 / 跳过判定 / 最近名候选集同源） */
export type HelpIndex = Record<string, HelpEntry>;

/**
 * 面定义 → help 索引（字典序；无有效名的条目剔除）。render = 全文渲染器
 * （tc-base 注 renderToolHelp；SDK 注 toolDoc）——两面只差这一个函数。
 */
export function buildHelpIndex(
  defs: ReadonlyArray<ToolSpecSource>,
  render: (def: ToolSpecSource) => string,
): HelpIndex {
  const index: HelpIndex = {};
  const sorted = defs
    .filter((d) => typeof d.name === 'string' && d.name !== '')
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const d of sorted) index[d.name] = { name: d.name, summary: resolveSummary(d), doc: render(d) };
  return index;
}

/** 目录态（无参）：面内全部工具名 + 摘要（顺序 = 索引键序 = 字典序） */
export function helpDirectory(index: HelpIndex): { count: number; tools: Array<{ name: string; summary: string }> } {
  const tools = Object.values(index).map((e) => ({ name: e.name, summary: e.summary }));
  return { count: tools.length, tools };
}

/** 查找态结果：docs = 已知名全文（按入参序）；unknown = 未知名（附最近名）；skipped = 超上限部分；max = 本次上限（提示文案读它） */
export interface HelpLookup {
  docs: string[];
  unknown: string[];
  skipped: string[];
  max: number;
}

/**
 * 全文查找：names 按入参序逐名查索引；未知名经 nearestName 附「最近名」（与
 * validateInvoke 同闸）；超出 max 的尾段整体跳过（不查、不记 unknown）。
 */
export function helpLookup(index: HelpIndex, rawNames: readonly string[], max: number = HELP_MAX_NAMES): HelpLookup {
  const names = rawNames.map((x) => String(x));
  const docs: string[] = [];
  const unknown: string[] = [];
  const skipped = names.slice(max);
  for (const n of names.slice(0, max)) {
    const entry = Object.hasOwn(index, n) ? index[n] : undefined;
    if (entry === undefined) {
      const near = nearestName(Object.keys(index), n);
      unknown.push(near !== undefined ? `${n}（最近名：${near}）` : n);
      continue;
    }
    docs.push(entry.doc);
  }
  return { docs, unknown, skipped, max };
}

/** 查找态文本：docs 以空行连接 + 未知名 / 跳过提示（注册 help 的 docs 字段与 SDK 字符串同一拼法）；空面上任何未知名附「（无可用工具）」——不误导优于有建议 */
export function formatHelpLookup(index: HelpIndex, result: HelpLookup): string {
  const parts = [...result.docs];
  if (result.unknown.length > 0) {
    parts.push(`未知工具：${result.unknown.join('、')}${Object.keys(index).length === 0 ? '（无可用工具）' : ''}`);
  }
  if (result.skipped.length > 0) parts.push(`一次最多 ${result.max} 个，已跳过：${result.skipped.join('、')}——其余请另起一次调用`);
  return parts.join('\n\n');
}

/** 目录态文本：每行「- 名 —— 摘要」；空面如实空 */
export function formatHelpDirectory(index: HelpIndex): string {
  const entries = Object.values(index);
  if (entries.length === 0) return '（本 run 无可调工具）';
  return entries.map((e) => (e.summary !== '' ? `- ${e.name} —— ${e.summary}` : `- ${e.name}`)).join('\n');
}

/** SDK 单文本入口：names 缺席 / 空 = 目录态文本；否则查找态文本（docs 段与注册 help 的 docs 字段同拼法） */
export function formatHelp(index: HelpIndex, names?: readonly string[]): string {
  return names === undefined || names.length === 0
    ? formatHelpDirectory(index)
    : formatHelpLookup(index, helpLookup(index, names));
}
