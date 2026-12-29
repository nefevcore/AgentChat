// ============================================================
// ac-run-code-core —— run_code SDK 投影纯库（零 cordis 依赖）
//
// 程序化模式（PTC）的定义性构件之一：把「本次 run 的生效工具集」
// 投影成一段可擦除 TS 声明文本，让模型在 run_code 程序里以
// `tools.read({...})` 的类型化姿势编排工具调用。
// 渐进披露：投影 = 索引（一行摘要 + 折叠签名：参数名 / 必填 / 短枚举——嵌套对象→Record、
// >8 值联合→string，cr-2180），用法全文（含完整嵌套形状）按需——
// buildToolDocs 产 help 索引经 init 注入、worker 内置 tools.help(name | names) 同步查表
// （入口逻辑住 ac-tool-disclosure，注册面与 SDK 面同源）；
// 参数校验失败即内联该工具全文（报错即文档）。调用面不变。
// 派生摘要 / 用法全文渲染 / 形状校验 / 最近名 词法上移纯包
// ac-tool-disclosure（tc-base 面与 SDK 块同源——零依赖，worker 镜像零传递
// 膨胀），re-export 保既有导入面。
//
// 同源纪律：投影源 = resolveToolNames 解析后的
// 生效工具集（与 loop 送 LLM 的 normalizeToolSpecs 同入参口径）——
// 由工具行（ac-run-code）按调用身份现算后传入本库；本库只做
// 纯转换，不知道 cordis/ctx 为何物。
//
// KV cache：输出按工具名字典序稳定、内容确定——
// 工具集不变则字节不变，声明块可安全进系统提示前缀。
// ============================================================
import { buildHelpIndex, compactParameters, deriveSummary, formatHelp, HELP_MAX_NAMES, nearestName, resolveSummary, SUMMARY_MAX, validateToolArgs, type HelpIndex } from 'ac-tool-disclosure';

// 兼容 re-export（既有导入面：ac-run-code 测试 / 下游取 deriveSummary 调参；compactParameters
// 供 ac-run-code 测试锁模型面参数描述原文不变，cr-2138）；HelpIndex 是 buildToolDocs 的
// 返回形状，ac-run-code 协议类型经此引用、不另开 ac-tool-disclosure 依赖边
export { deriveSummary, compactParameters, SUMMARY_MAX };
export type { HelpIndex } from 'ac-tool-disclosure';

/** 投影输入的极小工具形状（ToolDefinition 的子集——纯库不依赖契约包运行时） */
export interface ProjectedToolDef {
  name: string;
  description?: string;
  /** 模型常驻面摘要覆盖值（契约 summary）——索引条目优先采用 */
  summary?: string;
  /** JSON Schema 参数表 */
  parameters?: Record<string, unknown>;
  /** 用法面（契约 help）：示例 / 踩坑；toolDoc 追加到描述之后 */
  help?: () => string;
  /** 声明式延迟面（cr-2182）：true = 不进索引条目——面包屑列名、help 全文照常
   *  （校验面仍含：tools.<name> 直调与 help 后调用同样可达） */
  deferred?: boolean;
}

/** 词法 / vars 解析面再导出（实现住 ./normalize.ts——ac-run-code 行包与测试经本入口取用） */
export {
  normalizeSource,
  normalizeStringNewlines,
  normalizeHashComments,
  normalizeKeyTrailingQuote,
  lexicalRegionEnd,
  regexLiteralEnd,
  isRegexStartPosition,
  indexCodeHash,
  findBannedModuleSyntax,
  scanFreeVariables,
  LEXER_KEYWORDS,
  isVarsKeySafe,
  parseVarsObject,
  snippetAt,
  HASH_HINT,
} from './normalize.ts';

// 投影可见性由调用方判定，不设名字剔除名单：resolveEffectiveTools 按 modeEntry 排入口、
// 过 discoverTools（help 的 discover 限 tc-base，tc-programmatic 不进投影；submit 按会话身份 /
// run meta 进出；session_digest 恒可见）——递归防护（run_code）/ 回显面 / 双轨 help 都由
// 发现步兜住；list_tools 面由 help 目录态承载。校验面 = 投影面：validateInvoke 只认传入的
// defs（调用方恒传 resolveEffectiveTools 产物），不在 defs 里即未知名拦截。

/** 索引面字面量联合上限：超过即折成 string——枚举值全文住 toolDoc（help /
 *  报错即文档）；8 恰容 job.action / subagents.mode 一类短枚举，browser.action
 *  （26 值 ≈300 字符）折掉 */
const COMPACT_ENUM_MAX = 8;

/** 类型渲染上下文：compact = 索引常驻面（嵌套对象 / 长枚举折叠，cr-2180）；
 *  depth = 距顶层参数对象的层数（0 = 顶层展开；数组元素与属性值各进一层，联合分支透传） */
interface TypeCtx { compact: boolean; depth: number }

/**
 * JSON Schema 单值 → 可擦除 TS 类型标注（宽松：不强校验 additionalProperties）。
 * 可选性只由属性名的 `?` 表达（`?: T | undefined` 里的
 * `| undefined` 与 `?` 语义重复——30 工具面重复 ~80 次，纯体积）。
 * 两档折叠由 ctx.compact 切换：索引面（常驻系统提示）顶层参数对象之外的对象形
 * 一律 Record<string, unknown>、超长字面量联合折 string——常驻面只保参数名 /
 * 必填 / 短枚举；全文面（toolDoc：help / 校验失败内联）完整展开嵌套形状。
 */
function schemaTypeToTs(schema: unknown, ctx: TypeCtx): string {
  let base: string;
  if (schema === true || schema === undefined) base = 'unknown';
  else if (typeof schema !== 'object' || schema === null) base = 'unknown';
  else {
    const s = schema as Record<string, unknown>;
    const anyOf = Array.isArray(s.anyOf) ? s.anyOf : undefined;
    const oneOf = Array.isArray(s.oneOf) ? s.oneOf : undefined;
    if (anyOf && anyOf.length > 0) return anyOf.map((x) => schemaTypeToTs(x, ctx)).join(' | ');
    if (oneOf && oneOf.length > 0) return oneOf.map((x) => schemaTypeToTs(x, ctx)).join(' | ');
    const child: TypeCtx = { compact: ctx.compact, depth: ctx.depth + 1 };
    switch (s.type) {
      // string enum → 字面量联合（枚举值经 schema 直达模型，投影只给
      // string 会丢参数级语义）；索引面超长联合折 string
      case 'string': {
        const en = Array.isArray(s.enum) ? s.enum.filter((x): x is string => typeof x === 'string') : [];
        base = en.length > 0 && !(ctx.compact && en.length > COMPACT_ENUM_MAX)
          ? en.map((v) => JSON.stringify(v)).join(' | ')
          : 'string';
        break;
      }
      case 'number':
      case 'integer': base = 'number'; break;
      case 'boolean': base = 'boolean'; break;
      case 'array': base = `Array<${schemaTypeToTs(s.items, child)}>`; break;
      case 'object': {
        const props = s.properties;
        if (props === undefined || typeof props !== 'object' || props === null) {
          // 映射型对象：additionalProperties 为 schema 时投影其值类型
          // （run_code.vars → Record<string, string>）；true / 缺省 = 开放世界，仍 unknown
          const ap = s.additionalProperties;
          base = ap !== null && typeof ap === 'object' ? `Record<string, ${schemaTypeToTs(ap, child)}>` : 'Record<string, unknown>';
          break;
        }
        // 索引面嵌套对象折叠：顶层参数对象之外的对象形（fields / when·gates / brief /
        // steps…）不再展开——常驻面体积的大头（cr-2180：签名 8.2K → 4.6K 字符）
        if (ctx.compact && ctx.depth >= 1) {
          base = 'Record<string, unknown>';
          break;
        }
        const propObj = props as Record<string, unknown>;
        const req = requiredKeysOf(s);
        const inner: string[] = [];
        for (const [key, sub] of Object.entries(propObj)) {
          inner.push(`${safePropName(key)}${req.has(key) ? '' : '?'}: ${schemaTypeToTs(sub, child)};`);
        }
        // 显式开放对象（additionalProperties:true）→ 索引签名：模型才能「在声明的
        // 键之外」直接平铺传参（如 execute_mcp_tool 的 server/tool + 该 MCP 工具自身
        // 参数）；缺省 / false 不投影（防所有工具都长出未知键）
        if (s.additionalProperties === true) inner.push('[key: string]: unknown;');
        base = inner.length > 0 ? `{ ${inner.join(' ')} }` : 'Record<string, unknown>';
        break;
      }
      default: base = 'unknown';
    }
  }
  return base;
}

/** object schema 的 required 名集（非字符串项忽略） */
function requiredKeysOf(schema: Record<string, unknown>): Set<string> {
  return new Set(Array.isArray(schema.required) ? (schema.required as unknown[]).filter((x): x is string => typeof x === 'string') : []);
}

/** 属性名非标识符安全时加引号 */
function safePropName(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

/**
 * description 按「[a/b/c] 释义」尾注段切分。
 * 形状：以 [动作/动作/...] 开头，段间以「；」或「。」分隔且后续段同样以
 * [xxx] 开头——多段皆带前缀才切（半带半不带 = 普通描述，不切防误拆；
 * 段中文内再出现 [xx] 不构成切分点，只认分隔符后的 [）。
 * 返回 [{ actions, text }]；首段无 [xxx] 前缀 → 单段 actions=undefined。
 */
function segByActionPrefix(d: string): Array<{ actions: string[] | undefined; text: string }> {
  const flattened = d.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join('；');
  const segs = flattened.split(/[；。]\s*(?=\[)/);
  if (segs.length < 2) return [{ actions: undefined, text: flattened }];
  const out: Array<{ actions: string[] | undefined; text: string }> = [];
  for (const seg of segs) {
    const m = /^\[([^\]]+)\]\s*(.*?)\s*[；;。]?\s*$/s.exec(seg);
    if (m === null) return [{ actions: undefined, text: flattened }];
    if (m[2] === '') continue;
    out.push({ actions: m[1].split('/').map((x) => x.trim()).filter(Boolean), text: m[2] });
  }
  return out.length > 0 ? out : [{ actions: undefined, text: flattened }];
}

/** JSDoc 块内文本的「块尾定界符」转义（防提前闭合块注释） */
function escJsdoc(s: string): string {
  return s.replace(/\*\//g, '*\\/');
}

/**
 * @param 行：schema 参数 description 是参数用法（如 subagent 的 wait_time/mode 语义）
 * 的承载，不随类型丢弃。用标准 @param 标签（LLM 对 .d.ts 语料的 @param 先验远强于
 * 自造约定）；「[a/b/c] …」前缀段拆为多条，动作到释义映射一目了然。
 */
function paramDocLines(def: ProjectedToolDef): string[] {
  const paramLines: string[] = [];
  const p = def.parameters;
  const props = p !== undefined && typeof p === 'object' ? p.properties : undefined;
  if (props !== undefined && typeof props === 'object' && props !== null) {
    for (const [key, sub] of Object.entries(props as Record<string, unknown>)) {
      const d = sub !== null && typeof sub === 'object' ? (sub as Record<string, unknown>).description : undefined;
      if (typeof d !== 'string' || d.trim() === '') continue;
      for (const seg of segByActionPrefix(d)) {
        const flat = seg.text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join('；');
        const head = seg.actions !== undefined ? `[${seg.actions.join('/')}] ` : '';
        paramLines.push(`@param ${safePropName(key)} - ${head}${flat.length > 220 - head.length ? flat.slice(0, 220 - head.length) + '…' : flat}`);
      }
    }
  }
  return paramLines;
}

/**
 * 签名行（索引与全文共用同一渲染器，按 compact 切折叠档——两面同构不同粒度）。
 * 参数对象 { type:'object', properties:{...} } 由 object 分支展开；非对象形状由
 * schemaTypeToTs 退回宽松类型（模型自由传参，运行时按 schema 由工具行校验）。
 */
function signatureLine(def: ProjectedToolDef, compact: boolean): string {
  const argsType = def.parameters !== undefined && typeof def.parameters === 'object'
    ? schemaTypeToTs(def.parameters, { compact, depth: 0 })
    : 'Record<string, unknown>';
  return `  ${safePropName(def.name)}(args: ${argsType}): Promise<ToolResult>;`;
}

/**
 * 工具用法全文（按需披露体）：描述全文 + 契约 help + @param + 签名——
 * tools.help(name) 的返回值与参数校验失败内联的文档是同一份（报错即文档）。
 */
export function toolDoc(def: ProjectedToolDef): string {
  const lines: string[] = [];
  const doc = (def.description ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  // 契约 help：工具自定义用法面（示例 / 踩坑）接在描述之后、@param 之前
  const extra = def.help !== undefined ? def.help().split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const params = paramDocLines(def);
  if (doc.length > 0 || extra.length > 0 || params.length > 0) {
    lines.push(`  /**`);
    for (const l of doc) lines.push(`   * ${escJsdoc(l)}`);
    for (const l of extra) lines.push(`   * ${escJsdoc(l)}`);
    for (const pl of params) lines.push(`   * ${escJsdoc(pl)}`);
    lines.push(`   */`);
  }
  lines.push(signatureLine(def, false));
  return lines.join('\n');
}

/** 索引条目（常驻面）：一行摘要 + 折叠签名——选型 + 参数名 / 必填 / 短枚举够直接调用；
 *  嵌套形状与长枚举全文按需取 */
function indexEntry(def: ProjectedToolDef): string {
  // authored summary 优先（契约字段）——与 tc-base 模型面同一派生口径
  const summary = resolveSummary(def);
  return (summary !== '' ? `  /** ${escJsdoc(summary)} */\n` : '') + signatureLine(def, true);
}

/**
 * 子调用参数可克隆预检：postMessage 边界的参数侧守卫。
 * 参数含结构化克隆不可传值（BigInt / 循环引用 / 函数 / Symbol）时，
 * worker → 主线程 postMessage 同步抛 Node 原文（"… could not be cloned"）
 * 且无工具名/字段名，收束为程序级失败、模型无从自修。发送前逐字段探测，
 * 检出即以明确错误（工具名 + 字段路径 + 值类型 + 转换指引）本地拒绝。
 * 与 return 面 serializeValue 降级链的分工：return 是只读出口，降级标注
 * 保主体；参数是调用输入（常涉写路径），静默改写值有非预期副作用风险
 * ——拒绝优于降级，修正权交给模型。
 * 探测口径与 postMessage 序列化同向：JSON.stringify 不可（BigInt/循环引用）
 * 或值为 function/Symbol → 拒；Map/Set 与对象同规则递归；循环判定用栈式
 * seen（进出成对，菱形共享引用不误报——与 JSON.stringify 抛错口径一致）。
 * 深度上限 10：防病态深嵌套下探索成本失控（克隆本身可传的放过）。
 * 残差面（getter 抛错、Symbol 键被静默丢弃等）不归本函数——由 worker
 * 侧 postMessage 兜底捕获收束（预检求常见形态全覆盖，不求全集）。
 */
export function precheckInvokeArgs(name: string, args: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(args)) {
    const bad = findUnclonable(value, 0, new WeakSet<object>());
    if (bad !== undefined) {
      const fix = bad.kind === 'bigint'
        ? 'BigInt 不能跨线程传，改传 String(v) 或 Number(v)'
        : bad.kind === 'function'
          ? '函数不能跨线程传，改传其源码串 String(v)（lib.define 正是此形态）'
          : bad.kind === 'symbol'
            ? 'Symbol 不能跨线程传，改传 String(v) 或 v.description'
            : '对象含循环引用，改传可序列化子集或标识字段';
      return `tools.${name} 参数 ${key}${bad.path} 无法传给主线程（${describeValue(bad.value)}）——${fix}`;
    }
  }
  return undefined;
}

/** 值的一句话类型描述（预检错误面可读性——报类型不报内容，防误泄） */
function describeValue(v: unknown): string {
  if (typeof v === 'bigint') return `BigInt ${v}n`;
  if (typeof v === 'function') return `函数 ${v.name || '(匿名)'}`;
  if (typeof v === 'symbol') return `Symbol ${String(v)}`;
  if (v === null || typeof v !== 'object') return `${typeof v} 类型值`;
  return `${v instanceof Map ? 'Map' : v instanceof Set ? 'Set' : Array.isArray(v) ? 'Array' : 'object'} 内含值`;
}

/** 递归探测首个不可克隆值（值 + 相对路径尾巴）；干净返回 undefined */
function findUnclonable(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): { kind: 'bigint' | 'function' | 'symbol' | 'circular'; value: unknown; path: string } | undefined {
  if (typeof value === 'bigint') return { kind: 'bigint', value, path: '' };
  if (typeof value === 'function') return { kind: 'function', value, path: '' };
  if (typeof value === 'symbol') return { kind: 'symbol', value, path: '' };
  if (value === null || typeof value !== 'object') return undefined;
  if (depth >= 10) return undefined;
  // 循环检测先于一切容器分支（自循环 Map/Set 也是对象——否则 Map 分支
  // 递归自身永不到达 seen 检查，靠深度上限静默放行）
  if (seen.has(value)) return { kind: 'circular', value, path: '' };
  seen.add(value);
  const next = depth + 1;
  try {
    if (value instanceof Map) {
      for (const [k, v] of value) {
        const badK = findUnclonable(k, next, seen);
        if (badK !== undefined) return { ...badK, path: `.keys[${describeValue(k)}]${badK.path}` };
        const badV = findUnclonable(v, next, seen);
        if (badV !== undefined) return { ...badV, path: `.get(${describeValue(k)})${badV.path}` };
      }
      return undefined;
    }
    // 数组与 Set 同构遍历（下标即序）；下标渲染 [i]（Object.entries
    // 对数组的形态是 .0/.1——可读性差）
    if (Array.isArray(value) || value instanceof Set) {
      let i = 0;
      for (const v of value) {
        const bad = findUnclonable(v, next, seen);
        if (bad !== undefined) return { ...bad, path: `[${i}]${bad.path}` };
        i++;
      }
      return undefined;
    }
    for (const [k, v] of Object.entries(value)) {
      const bad = findUnclonable(v, next, seen);
      if (bad !== undefined) return { ...bad, path: `.${k}${bad.path}` };
    }
    return undefined;
  } finally {
    seen.delete(value); // 栈式进出成对——只标记祖先链，菱形共享不误报
  }
}

/**
 * 子调用前置校验：把 SDK 投影类型签名的「软约束」补成「硬拦截」。
 * 校验面与投影面同源（同一份 defs）——投影里有的工具/参数/枚举值才是合法
 * 调用面。拒绝项（错误信息面向模型自修，含最近名建议）：
 *   · 未知工具名（附编辑距离最近的名字——typo 自纠线索）；
 *   · 缺 required 参数；
 *   · enum 参数值不在字面量联合内（附合法值集）；
 *   · additionalProperties:false 的 schema 传未知键（开放 schema 缺省
 *     放行——JSON Schema 缺省语义即开放世界，防第三方工具误伤）。
 *   （后三项 = validateToolArgs，与 ac-tools 执行入口同一实现）
 * 深度：顶层参数级（嵌套对象内层不递归——浅校验拦截绝大多数 typo，深度
 * 校验的复杂度/误伤比不划算）。校验失败 = 子调用在 postMessage 回程前
 * 拒绝，模型在程序内当场拿到可修错误（省一轮往返）。
 */
export function validateInvoke(
  defs: readonly ProjectedToolDef[],
  name: string,
  // 输入面按 unknown 收：args 来自 worker 结构化克隆透传（零参调用 `tools.x()`
  // 即 undefined），形状校验内自守契约（非对象一律按空参面校验，不抛错）
  args: unknown,
): string | undefined {
  // 校验面 = 投影面（「投影里有的才是合法调用面」）：调用方恒传 resolveEffectiveTools
  // 产物（入口 / 不可发现 / 交互裁剪已在投影层排除），不在 defs 里即未知名拦截
  const def = defs.find((d) => d.name === name);
  if (def === undefined) {
    // 未知名文案与 tools.help 的未知名形态同源（两种写法并存会让非空面也打出
    // 「最近名：（无可用工具）」的误导形）
    const near = nearestName(defs.map((d) => d.name), name);
    return `未知工具：${name}（${near !== undefined ? '最近名：' + near : '无可用工具'}）；修正工具名后重试`;
  }
  // 形状三项（缺 required / enum 错值 / additionalProperties:false 未知键）与
  // ac-tools 执行入口同一实现——本函数只多出名单与未知名两闸
  const invalid = validateToolArgs(def, args);
  return invalid === undefined ? undefined : withDoc(def, invalid);
}

/**
 * 报错即文档：参数形状类失败（缺必填 / 未知键 / enum 错值）内联该工具用法全文——
 * 索引面不带参数语义，这是它的兜底：错误文本本身进结果，模型下一步直接可修，
 * 零额外轮次。未知名不内联（没有可内联的文档——最近名建议已够）。
 */
function withDoc(def: ProjectedToolDef, message: string): string {
  return `${message}。\n${def.name} 用法全文：\n${toolDoc(def)}`;
}

/** help 内置成员声明（常驻块首位——披露入口先于工具清单可见） */
const HELP_DECL = [
  "  /** 取工具用法全文（描述 + 参数语义 + 签名）；同步、不计子调用。不熟 / 带 action 枚举的工具先调用：tools.help('browser')。无参 = 面内目录（名 + 摘要），数组 = 多名同取（最多 ${HELP_MAX_NAMES} 个） */",
  `  help(name?: string | string[]): string;`,
].join('\n');

/** 子调用返回类型别名（索引签名共用——30 工具面省 ~1K 字符的重复字面量） */
const RESULT_TYPE = 'type ToolResult = { ok: boolean; output?: unknown; error?: string };';

/**
 * 投影可见面：有效名 + 字典序（与 buildHelpIndex 同口径——可见性由调用方 resolveEffectiveTools 判定）
 */
function visibleDefs(defs: readonly ProjectedToolDef[]): ProjectedToolDef[] {
  return defs
    .filter((d) => typeof d.name === 'string' && d.name !== '')
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * 生效工具集 → SDK 索引声明文本（可擦除 TS；渐进披露形态）。
 * 常驻面 = help 内置成员 + 每工具「一行摘要 + 折叠签名」（参数名 / 必填 / 短枚举——
 * 可直接调用；嵌套对象 → Record、>COMPACT_ENUM_MAX 值联合 → string，cr-2180）；用法全文
 * （完整嵌套形状 + @param 语义）住 buildToolDocs（worker 内置 tools.help 同步查表）。
 * 字典序稳定输出；可见性由调用方 resolveEffectiveTools 判定
 * （入口 run_code 经 modeEntry 排除——递归防护；help 经 discover 不进 tc-programmatic 投影）。
 *
 * 代码块只含 API 声明，不嵌书写纪律：纪律是行为指令，住 ac-run-code
 * 的 GUIDELINES_PTC 段（与 PTC_SDK 参考块分离——预览面可单独审阅 / 算占比）；
 * console / lib 的 JSDoc 只留签名语义，书写纪律（出口二选一 / 自包含 / 勿解构）
 * 不在此复述（cr-2181 去双写）。
 * 输出字节确定（KV cache 前缀不变量保持）。
 */
export function buildSdkProjection(defs: readonly ProjectedToolDef[]): string {
  const visible = visibleDefs(defs);
  // 延迟面（cr-2182）：deferred:true 不进索引条目（schema 体量大、调用呈多轮簇——一次
  // help 的成本被后续轮次摊平）；面包屑列名让模型知道它们存在，help 目录 / 全文面照常
  //（buildToolDocs 传同一 defs）。校验面不变：tools.<name> 直调与 invoke 同样可达。
  const deferredNames = visible.filter((d) => d.deferred === true).map((d) => d.name);
  const body = visible.filter((d) => d.deferred !== true).map(indexEntry).join('\n');
  return [
    "// tools SDK —— 本次 run 生效工具索引（字典序；与运行时桥接同名同构）。常驻 = 摘要 + 折叠签名（参数名 / 必填 / 短枚举，可直接调用）；嵌套形状与描述全文按需 tools.help(name)",
    `declare const tools: {`,
    HELP_DECL,
    body,
    `};`,
    ...(deferredNames.length > 0
      ? [`// 延迟面（已授权、不在上方索引——按名可达）：${deferredNames.join(', ')}。先 tools.help(name) 取参数，再 tools.<name>(args) 调用`]
      : []),
    RESULT_TYPE,
    // console：输出收集通道（复合返回协议——不用闭包参数 log：log 是领域高频
    // 数据名，顶层 const log = 子调用结果会静默遮蔽输出通道）：worker 内 globalThis.console
    // 已替换为收集器，Node 全套方法可用——程序无 return 值（undefined/null）时按序合成返回
    `declare const console: {  // 输出收集实例：log/info/debug 同通道，warn/error 前缀 [warn]/[error]；一次一条目（%s/%d/%j 占位替换，对象 inspect 单行紧凑）；程序无 return 值（undefined/null）时各行按序合成返回值`,
    `  log(...args: unknown[]): void;`,
    `  info(...args: unknown[]): void;`,
    `  debug(...args: unknown[]): void;`,
    `  warn(...args: unknown[]): void;`,
    `  error(...args: unknown[]): void;`,
    `  /** 标量数组 → index/value 两列；对象数组 → 键并集为列；单元格内 | 与换行已转义 */`,
    `  table(data: unknown, properties?: readonly unknown[]): void;`,
    `  /** 其余 Node 标准方法按原生语义（time/timeEnd/count/group/dir/assert/trace 等） */`,
    `};`,
    `declare const lib: {  // 已注册库名可直调（Proxy 糖）：lib.<名>(...) 等价 lib.resolve('<名>')(...)；注册 / 取用纪律见「程序化纪律」段`,
    `  /** 注册库（函数或源码串）；本程序起生效，同会话后续程序可用 */`,
    `  define(name: string, value: unknown): { ok: boolean; registered: string; sizeBytes: number };`,
    `  /** 取库本体；无参 = 清单摘要 { 名: { kind, size, preview } } */`,
    `  resolve(name?: string): unknown;`,
    `};`,
    ``,
    `export {};`,
  ].join('\n');
}

/**
 * 按需披露索引：键 = 可调集（与投影同源，字典序），值 = 名 + 摘要 + 用法全文（toolDoc）；
 * 主线程 init 注入 worker，程序内 tools.help 同步查表。入口逻辑（目录 / 查找 / 上限 /
 * 最近名）住 ac-tool-disclosure。
 */
export function buildToolDocs(defs: readonly ProjectedToolDef[]): HelpIndex {
  return buildHelpIndex(defs, toolDoc); // 有效名 + 字典序由 buildHelpIndex 自守（与索引同口径）
}

/**
 * tools.help(name) 返回文本：缺席 → 目录态（名 + 摘要，与注册 help 无参目录态
 * 同派生口径 resolveSummary）；单名 / 多名 → 全文以空行连接，未知名附最近名、
 * 超上限部分跳过点名（注册 help 的 docs 段同拼法——两入口同源）。
 */
export function renderHelp(docs: HelpIndex, name?: string | string[]): string {
  return formatHelp(docs, name === undefined ? undefined : Array.isArray(name) ? name : [name]);
}
