// ============================================================
// ac-run-code-core —— run_code SDK 投影纯库（零 cordis 依赖）
//
// 程序化模式（PTC）的定义性构件之一：把「本次 run 的生效工具集」
// 投影成一段可擦除 TS 声明文本，让模型在 run_code 程序里以
// `tools.read({...})` 的类型化姿势编排工具调用。
// cr-1801 渐进披露：投影 = 索引（一行摘要 + 类型签名），用法全文按需——
// buildToolDocs 产全文表经 init 注入、worker 内置 tools.help(name) 同步查表；
// 参数校验失败即内联该工具全文（报错即文档，cr-1284 §3.5）。调用面不变。
//
// 同源纪律（research §六.2）：投影源 = resolveToolNames 解析后的
// 生效工具集（与 loop 送 LLM 的 normalizeToolSpecs 同入参口径）——
// 由工具行（ac-run-code）按调用身份现算后传入本库；本库只做
// 纯转换，不知道 cordis/ctx 为何物。
//
// KV cache（M2a 语义）：输出按工具名字典序稳定、内容确定——
// 工具集不变则字节不变，声明块可安全进系统提示前缀。
// ============================================================

/** 投影输入的极小工具形状（ToolDefinition 的子集——纯库不依赖契约包运行时） */
export interface ProjectedToolDef {
  name: string;
  description?: string;
  /** JSON Schema 参数表 */
  parameters?: Record<string, unknown>;
}

/** 投影选项 */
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
  parseVarsText,
  snippetAt,
  HASH_HINT,
} from './normalize.ts';

export interface ProjectionOptions {
  /** 头部附加指引（程序书写纪律；缺省用内置文案） */
  guidance?: string;
}

/**
 * 投影剔除名单（cr-276；cr-432 校验端兑现同源）：递归防护（run_code——
 * 程序内再造程序无意义且套计费）+ 纯回显面（list_tools——mode 形态下
 * SDK 投影即工具面清单，调它只会回显投影已有的内容）。注入（prompt.ts
 * 投影）与前置校验（tool.ts invoke 桥）双端同源消费：注入端经
 * buildSdkProjection 过滤、校验端经 validateInvoke 过滤（能力面含不挂
 * injection:'mode' 的 list_tools——只靠 mode 过滤挡不住，名单是校验端
 * 唯一闸）。名单改一处两端齐动。
 */
export const PROJECTION_EXCLUDE = ['run_code', 'list_tools'];

/** 内置程序书写纪律（程序化互斥形态注入用；并存形态不注入投影块） */
export const DEFAULT_GUIDANCE = [
  '工具调用纪律：',
  '- 只读工具（read/glob/grep/web_search 等）可用 Promise.all 并行（上限 5）；',
  '- 写路径（write/edit/str_replace_editor）与命令（pwsh/bash）按提交序串行执行；',
  '- 工具用法按需披露（cr-1801）：SDK 块常驻摘要 + 签名（参数名/类型/必填/枚举齐全）——常规工具按签名直接调；要调用不熟的工具（多参数 / 带 action 枚举 / 参数语义不明）先 tools.help(\'name\') 取全文（同步、不计子调用，可与其他调用同程序）；参数校验失败时错误自带该工具用法全文，按它改参即可；',
  '- 返回结论的两种方式（按任务形态自选）：① return——程序末尾一次合成压缩后的结论（读文件/搜索结果取摘要，不回传全文；技能正文等指令全文已由注入机制进入上下文，无需也不应搬运；超限会被截断）；② console.log——沿途按序打印结论，程序无 return 值（undefined/null 均视为无值）时各行按序合成返回；',
  '- return 适合在信息完备时一次合成完整结论；console.log 适合边执行边给结论、失败时留下过程现场——同一程序内不要混用两通道给结论；console 是本环境唯一输出通道（直接写 process.stdout/stderr 不进结果）；',
  '- 结果解包后再 return/console.log：用 r.output?.xxx 取值，勿透传 {ok, output} 信封或整个结果对象；子调用失败返回 {ok:false, error}（无 output）——取值链用 ?.，需判成败看 ok；',
  '- 程序体不做类型检查（可擦除语法）——类型标注可自由省略，访问属性直接写 r.output?.total，无需 as any；',
  '- 语法限可擦除 TS（类型标注/接口可用，enum/命名空间/参数属性不可用）；',
  '- 注释一律 // 或 /* */——# 不是 TS 注释符（#x 是 class 私有字段语法，shell/Python 语感的 # 注释会导致校验失败）；',
  '- 注释只写代码事实（为什么这样做/非显然边界）；思考过程（计划、猜测、备选分析）不写入注释——结论经 return/console.log 回上下文，注释不是草稿纸；',
  '- 预算耗尽或中止时程序按 interrupted 收束，已完成的子调用如实计数；',
  '- 内容书写纪律（cr-1670——防擦除失败）：多行或含引号/反斜杠/反引号/${ 的大段内容（HTML、Markdown 正文、代码片段、JSON 文本）一律经 vars 参数传入，代码里只写名字——不要塞进字符串字面量（引号、反引号、${、Windows 路径反斜杠都是擦除失败源，程序越大失败率越高：≥8k 字符的程序约 1/4 失败，主因即此）；单行无特殊字符的短串仍可内联。',
  '- vars 是纯文本字符串（cr-1673 起不收 JSON 对象）：每个常量一段——段头行「=== 名字 ===」顶格，名字即程序内常量名（单个标识符，不是保留字/全局名/tools/lib），其后直到下一段头的全部行逐字即该常量的字符串值（不写引号、不写 JSON 结构；值要以换行结尾就在下一段头前留一空行）。示例：vars = "=== page ===\\n<!DOCTYPE html>\\n<p>It\'s `raw` ${x}</p>\\n\\n=== title ===\\n你好" → 程序里 page / title 直接可用（结构化数据在程序体里 JSON.parse(文本) 或就地写小字面量）。',
  '- edit 锚点纪律（防 old_string 失配）：old_string 从 read 输出原样复制（缩进/Tab/Unicode 全保真），须在文件中唯一——精确唯一即可，仅当 old_string 自身重复时才扩大上下文；替换文本 new_string 经 vars 传入，不进字符串字面量。连续编辑同一文件时，上一次编辑的产物 ≠ 记忆中的文本——old_string 须按 readback 或重新 read 获取。',
  '- 大文件改写纪律（防 read 截断 → write 回写半文）：read 大文件可能截断（size/total_lines 远超所读行数时警惕），把读到的片段当全文 write 回去会静默毁文件——同一文件禁用「read 全文 → 内存拼改 → write 整写」链路；改用 edit（old_string 精确替换，不触碰未读区段）或 pwsh 原生读改写，写前核对 total_lines 与预期一致。',
  '临时库（lib）：',
  '- 注册：lib.define(\'名\', 函数或源码串)——本程序起生效，同会话后续程序可用；源码串推荐具名 async function 名(...) {...} 或箭头 fn => …（匿名 function 表达式串不可用），程序体字符串按同步求值（可含 return 取预计算值，不能含 await——要调 tools 用 async 函数形态）；value 须为源码字符串或函数（对象/数组等数据本体无法注册——跨程序经序列化传递），resolve 取到的是调用即执行的结果，不是缓存数据。',
  '- 取用：const clip = lib.resolve(\'clip\') 返回库本体直接调用，或直调糖 lib.clip(...)（两形态等价——Proxy 代理已注册名到同一求值通道）；对单名结果解构得 undefined 是头号误用；lib.resolve() 无参返回清单摘要 { 名: { kind, size, preview } }（纯静态不执行任何库源码——查看有什么库用，用哪个库还是 resolve(名) 取本体）。最小示例：lib.define(\'clip\', (s, n = 80) => (s.length > n ? s.slice(0, n) + \'…\' : s)) 注册 → const clip = lib.resolve(\'clip\') 取用。',
  '- 库函数必须自包含——引用外部变量会在调用时报 ReferenceError（外部值经参数或内联常量进入；define 返回值带 warning 即此警告）。',
  '- 容量：lib 存小型工具函数（建议 ≤ 数 KB；容量闸 64KB/32 条，超容即拒），勿存大结果数据——跨程序传递大数据的正解：把「读取+加工」逻辑包成 lib 函数，后续程序调用它现算，不缓存数据本体。',
  '- 典型场景：同一对象会被多个程序反复读/改（如大文件源码多次取用）——注册 readXxx()/patchXxx(args) 一类函数，省去每程序重写取数与加工步骤；跨程序只需传递键名/参数等小值。',
  '结果语义：',
  '- pwsh/bash 退出码非 0 ≠ 工具错误：output.failure_class 区分两类——command-feedback（命令按预期运行后的非零退出：测试红灯/断言失败/grep 无命中——输出在 output 字段，ok=true）与 invocation-error（命令未跑起来/语法失败——ok=false + error）。判断测试结果看 exit_code 与 output，不要因非零退出码误判链路故障绕路重试；',
  '- 前台命令超时 ≠ 命令死亡：超时处置缺省 handoff——命令自动转后台 job 继续执行（结果带 timeout_action:handoff + job_id/log_file + 已收集输出快照），用 job 工具（logs/kill）接力跟进即可，不要原样重跑长命令；timeout 单位是毫秒（300000 = 5 分钟，30 不是 30 秒）；可预期的长任务（构建/测试/远程/CI 等待）优先 background:true 显式后台——前台 timeout 会被本 Agent 的 maxTimeout 上限静默截断，调大参数可能无效；确需前台完整结果时增大 timeout 参数；',
  '- load_skill 是注入型工具：返回值只有 name/scope/baseDir/status 回执，正文不进返回值（由注入机制随后进入上下文）——程序内判定成功看 status==="injected"，不要把返回值当数据处理；',
  '- 并行子任务：独立、可并行的调研/验证类子任务用 tools.subagent({action:"spawn"}) 派出（不带 wait_time 即转后台，完成终稿自动回投发起会话）——task 须完整自包含（子 Agent 看不到你的会话），人设/输出约束进 system 参数；tools.subagent({action:"await", subagent_id}) 用小 timeout_s 短查取结果（拿到 pending 即收手转做其他工作，勿长阻塞干等——长任务占墙钟预算）；先派一个看质量与进度，确有需要再补派，勿一次铺开；后续步骤依赖其输出的任务不适合派出（程序内直接编排）；',
].join('\n');

/**
 * JSON Schema 单值 → 可擦除 TS 类型标注（宽松：不强校验 additionalProperties）。
 * 可选性只由属性名的 `?` 表达（cr-1801 索引瘦身：`?: T | undefined` 里的
 * `| undefined` 与 `?` 语义重复——30 工具面重复 ~80 次，纯体积）。
 */
function schemaTypeToTs(schema: unknown): string {
  let base: string;
  if (schema === true || schema === undefined) base = 'unknown';
  else if (typeof schema !== 'object' || schema === null) base = 'unknown';
  else {
    const s = schema as Record<string, unknown>;
    const anyOf = Array.isArray(s.anyOf) ? s.anyOf : undefined;
    const oneOf = Array.isArray(s.oneOf) ? s.oneOf : undefined;
    if (anyOf && anyOf.length > 0) return anyOf.map((x) => schemaTypeToTs(x)).join(' | ');
    if (oneOf && oneOf.length > 0) return oneOf.map((x) => schemaTypeToTs(x)).join(' | ');
    switch (s.type) {
      // string enum → 字面量联合（cr-268 参数语义保真：传统形态枚举值
      // 经 schema 直达模型，投影只给 string 会丢参数级语义）
      case 'string': {
        const en = Array.isArray(s.enum) ? s.enum.filter((x): x is string => typeof x === 'string') : [];
        base = en.length > 0 ? en.map((v) => JSON.stringify(v)).join(' | ') : 'string';
        break;
      }
      case 'number':
      case 'integer': base = 'number'; break;
      case 'boolean': base = 'boolean'; break;
      case 'array': base = `Array<${schemaTypeToTs(s.items)}>`; break;
      case 'object': {
        const props = s.properties;
        if (props === undefined || typeof props !== 'object' || props === null) { base = 'Record<string, unknown>'; break; }
        const inner: string[] = [];
        const req = new Set(Array.isArray(s.required) ? (s.required as unknown[]) .filter((x): x is string => typeof x === 'string') : []);
        for (const [key, sub] of Object.entries(props as Record<string, unknown>)) {
          inner.push(`${safePropName(key)}${req.has(key) ? '' : '?'}: ${schemaTypeToTs(sub)};`);
        }
        base = inner.length > 0 ? `{ ${inner.join(' ')} }` : 'Record<string, unknown>';
        break;
      }
      default: base = 'unknown';
    }
  }
  return base;
}

/** 属性名非标识符安全时加引号 */
function safePropName(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

/**
 * description 按「[a/b/c] 释义」段切分（cr-272 尾注规范）。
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

/** JSDoc 块内文本的「块尾定界符」转义（防提前闭合块注释——cr-268 前工具级描述已同口径处理） */
function escJsdoc(s: string): string {
  return s.replace(/\*\//g, '*\\/');
}

/**
 * @param 行（cr-268 参数语义保真：schema 参数 description 不随类型丢弃——全文面
 * 它是参数用法（如 subagent 的 wait_time/mode 语义）的承载；cr-273 迁 JSDoc
 * @param 标签：LLM 对 .d.ts 语料的标准 @param 先验远强于自造约定；cr-272 前缀
 * 抽取保留：「[a/b/c] …」段拆为多条，动作到释义映射一目了然）。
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
 * 签名行（索引与全文共用同一渲染器——两面同构）。参数对象
 * { type:'object', properties:{...} } 由 object 分支展开；非对象形状由
 * schemaTypeToTs 退回宽松类型（模型自由传参，运行时按 schema 由工具行校验）。
 */
function signatureLine(def: ProjectedToolDef): string {
  const argsType = def.parameters !== undefined && typeof def.parameters === 'object'
    ? schemaTypeToTs(def.parameters)
    : 'Record<string, unknown>';
  return `  ${safePropName(def.name)}(args: ${argsType}): Promise<ToolResult>;`;
}

/**
 * 工具用法全文（cr-1801 按需披露体）：描述全文 + @param + 签名——tools.help(name)
 * 的返回值与参数校验失败内联的文档是同一份（报错即文档，cr-1284 §3.5）。
 */
export function toolDoc(def: ProjectedToolDef): string {
  const lines: string[] = [];
  const doc = (def.description ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const params = paramDocLines(def);
  if (doc.length > 0 || params.length > 0) {
    lines.push(`  /**`);
    for (const l of doc) lines.push(`   * ${escJsdoc(l)}`);
    for (const pl of params) lines.push(`   * ${escJsdoc(pl)}`);
    lines.push(`   */`);
  }
  lines.push(signatureLine(def));
  return lines.join('\n');
}

/** 索引条目（常驻面，cr-1801）：一行摘要 + 签名——选型信息够用、结构齐全可直接调用；用法全文按需取 */
function indexEntry(def: ProjectedToolDef): string {
  const summary = deriveSummary(def.description);
  return (summary !== '' ? `  /** ${escJsdoc(summary)} */\n` : '') + signatureLine(def);
}

/** 索引摘要上限（字符）——选型信息（是什么 / 何时用）够用即可；用法全文经 tools.help 按需取 */
export const SUMMARY_MAX = 100;

const OPENERS = '([{（「『“‘《【〈';
const CLOSERS = ')]}）」』”’》】〉';

/**
 * 工具描述 → 索引摘要（cr-1801）。软换行归一为空格；整体 ≤ 上限原样返回；
 * 否则切首个顶层句读（。；！？——括号 / 引号内不算：cr-1284 §2.7.1 实测朴素
 * 首句切分 68 工具里 9 个断在未闭合括号内）；首句仍超限 → 上限处回退到顶层、
 * 再退到最近的顶层分隔（、，：）截断加「…」——绝不在括号 / 引号内断开。
 */
export function deriveSummary(description: string | undefined, max: number = SUMMARY_MAX): string {
  const text = (description ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(' ');
  if (text.length <= max) return text;
  // top[i] = 位置 i 之前深度归零（i 处可切）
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

/**
 * 子调用参数可克隆预检（cr-1216）：postMessage 边界的参数侧守卫。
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
 * 子调用前置校验（cr-276）：把 SDK 投影类型签名的「软约束」补成「硬拦截」。
 * 校验面与投影面同源（同一份 defs）——投影里有的工具/参数/枚举值才是合法
 * 调用面。拒绝项（错误信息面向模型自修，含最近名建议）：
 *   · 未知工具名（附编辑距离最近的名字——typo 自纠线索）；
 *   · 缺 required 参数；
 *   · enum 参数值不在字面量联合内（附合法值集）；
 *   · additionalProperties:false 的 schema 传未知键（开放 schema 缺省
 *     放行——JSON Schema 缺省语义即开放世界，防第三方工具误伤）。
 * 深度：顶层参数级（嵌套对象内层不递归——浅校验拦截绝大多数 typo，深度
 * 校验的复杂度/误伤比不划算）。校验失败 = 子调用在 postMessage 回程前
 * 拒绝，模型在程序内当场拿到可修错误（省一轮往返）。
 */
export function validateInvoke(
  defs: readonly ProjectedToolDef[],
  name: string,
  // 输入面按 unknown 收：args 来自 worker 结构化克隆透传（零参调用 `tools.x()`
  // 即 undefined），本库自守契约——不信任上游形态（cr-1577）
  args: unknown,
): string | undefined {
  // cr-1577：零参调用 `tools.x()` 的 args 为 undefined——程序化模式里是合法
  // 写法（无必填参数的工具不传参很自然）。此前 Object.entries(undefined) 同步
  // 抛错，在桥接监听器里逃逸成 uncaughtException → 整壳退出（在途 run 全丢）。
  // 非对象一律按空参面校验（必填检查照走，缺则给出可修错误）。
  const safeArgs: Record<string, unknown> = args !== null && typeof args === 'object' && !Array.isArray(args)
    ? args as Record<string, unknown>
    : {};
  // 剔除名单同源消费：校验面 = 投影面（「投影里有的才是合法调用面」）——
  // 名单内工具（run_code/list_tools）即便在 defs 里（能力面含非 mode 注册的
  // list_tools）也按未知名拦截，防投影外入口静默放行
  if (PROJECTION_EXCLUDE.includes(name)) {
    return `工具 "${name}" 不在程序化调用面（投影剔除名单——递归防护/回显冗余）——改用投影内工具；最近名：${nearestName(defs.filter((d) => !PROJECTION_EXCLUDE.includes(d.name)), name) ?? '（无可用工具）'}`;
  }
  const def = defs.find((d) => d.name === name);
  if (def === undefined) {
    return `未知工具 "${name}"——最近名：${nearestName(defs, name) ?? '（无可用工具）'}；修正工具名后重试`;
  }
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
      return withDoc(def, `工具 "${name}" 缺必填参数 ${key}（schema required）——补参后重试`);
    }
  }
  for (const [key, value] of Object.entries(safeArgs)) {
    const sub = props?.[key];
    if (sub === undefined) {
      if (schema.additionalProperties === false) {
        return withDoc(def, `工具 "${name}" 无参数 ${key}（schema additionalProperties:false）——已知参数：${props !== undefined ? Object.keys(props).join('、') : '无'}；去参后重试`);
      }
      continue; // 开放 schema：未知键放行
    }
    const en = sub !== null && typeof sub === 'object' && Array.isArray((sub as { enum?: unknown }).enum)
      ? (sub as { enum: unknown[] }).enum.filter((x): x is string => typeof x === 'string')
      : undefined;
    if (en !== undefined && en.length > 0 && typeof value === 'string' && !en.includes(value)) {
      return withDoc(def, `工具 "${name}" 参数 ${key}="${String(value).slice(0, 40)}" 不在合法值集——合法值：${en.map((v) => JSON.stringify(v)).join(' | ')}；改值后重试`);
    }
  }
  return undefined;
}

/**
 * 报错即文档（cr-1801 / cr-1284 §3.5）：参数形状类失败（缺必填 / 未知键 /
 * enum 错值）内联该工具用法全文——索引面不带参数语义，这是它的兜底：错误文本
 * 本身进结果，模型下一步直接可修，零额外轮次。未知名不内联（没有可内联的
 * 文档——最近名建议已够）。
 */
function withDoc(def: ProjectedToolDef, message: string): string {
  return `${message}。\n${def.name} 用法全文：\n${toolDoc(def)}`;
}

/**
 * 编辑距离最近名（typo 自纠建议；并列取字典序首个——输出确定）。
 * cr-1222 阈值闸：仅当 dist ≤ max(2, ⌊len/3⌋) 才值得建议——无阈值时
 * memory_write（与 write 距离 7）这类语义无关名也被推荐，ISSUE-15 曾把
 * 停用期的 memory_write 引向不等价的 write。超阈返 undefined（调用方
 * 文案回落「（无可用工具）」——不误导优于有建议）。
 *
 * cr-1508 / ISSUE-29 加合取闸 dist ≤ ⌊len/2⌋：上式在 len ≤ 6 时
 * ⌊len/3⌋ ≤ 2 ⟹ max 恒取 2，短名的判据退化为「距离 ≤ 2 一律建议」——
 * foo(3) → job 距离 2 仍被推荐，语义毫无关系。加闸后 len≤6 的上限收紧为
 * ⌊len/2⌋（3→1 / 4→2 / 5→2 / 6→3 再与上式取小）：raed→read（距离 2、len 4）
 * 仍建议，foo→job（距离 2、len 3）不再建议。长名不受影响（len≥7 时
 * ⌊len/2⌋ > max(2,⌊len/3⌋)，取小后仍是原式）。
 */
function nearestName(defs: readonly ProjectedToolDef[], target: string): string | undefined {
  let best: string | undefined;
  let bestDist = Infinity;
  for (const d of defs) {
    const dist = editDistance(target, d.name);
    if (dist < bestDist || (dist === bestDist && best !== undefined && d.name < best)) {
      best = d.name;
      bestDist = dist;
    }
  }
  if (best === undefined) return undefined;
  const len = target.length;
  // 合取闸（cr-1508）：⌊len/2⌋ 防短名退化成「距离 ≤2 一律建议」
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

/** help 内置成员声明（cr-1801：常驻块首位——披露入口先于工具清单可见） */
const HELP_DECL = [
  `  /** 按需披露（cr-1801）：返回指定工具的用法全文（描述 + 各参数语义 + 签名），同步返回字符串、不计子调用——要调用不熟的工具（多参数 / 带 action 枚举 / 参数语义不明）前取一次：log(tools.help('browser'))；常规工具（read/glob/grep/write/edit/pwsh）按签名直接调，不必先查 */`,
  `  help(name: string): string;`,
].join('\n');

/** 子调用返回类型别名（索引签名共用——30 工具面省 ~1K 字符的重复字面量） */
const RESULT_TYPE = 'type ToolResult = { ok: boolean; output?: unknown; error?: string };';

/** 投影可见面：有效名 + 剔除名单 + 字典序（索引 / 全文表 / help 候选三处同源） */
function visibleDefs(defs: readonly ProjectedToolDef[]): ProjectedToolDef[] {
  return defs
    .filter((d) => typeof d.name === 'string' && d.name !== '' && !PROJECTION_EXCLUDE.includes(d.name))
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * 生效工具集 → SDK 索引声明文本（可擦除 TS；cr-1801 渐进披露形态）。
 * 常驻面 = help 内置成员 + 每工具「一行摘要 + 类型签名」（结构齐全：参数名 /
 * 类型 / 必填 / 枚举——可直接调用）；用法全文住 buildToolDocs（worker 内置
 * tools.help 同步查表）。字典序稳定输出；排除 exclude 名单（run_code——递归
 * 防护：程序内不能再 spawn run_code 程序；list_tools——回显冗余）。
 *
 * guidance 传空串 '' = 不嵌注释（系统提示注入方的纪律经代码块外的
 * 纯文本走一份——块内双份是纯重复，2026-09-21 裁决）；undefined = 内置
 * DEFAULT_GUIDANCE。两形态输出都字节确定（KV cache 前缀不变量保持）。
 */
export function buildSdkProjection(
  defs: readonly ProjectedToolDef[],
  options: ProjectionOptions = {},
): string {
  const guidance = options.guidance ?? DEFAULT_GUIDANCE;
  const body = visibleDefs(defs).map(indexEntry).join('\n');
  return [
    `// tools SDK —— 本次 run 生效工具的索引（字典序；声明与运行时桥接同名同构）。cr-1801 渐进披露：常驻面 = 摘要 + 类型签名（可直接调用）；描述全文与参数语义按需 tools.help(name) 同步取`,
    ...(guidance !== '' ? [`// ${guidance.split('\n').join('\n// ')}`] : []),
    `declare const tools: {`,
    HELP_DECL,
    body,
    `};`,
    RESULT_TYPE,
    // console：输出收集通道（复合返回协议；cr-1818 取代闭包参数 log——log 是领域高频
    // 数据名，顶层 const log = 子调用结果会静默遮蔽输出通道）：worker 内 globalThis.console
    // 已替换为收集器，Node 全套方法可用——程序无 return 值（undefined/null）时按序合成返回
    `declare const console: {  // 收集器实例：log/info/debug 同通道；warn/error 行首加 [warn]/[error] 标签；table 出 Markdown 表`,
    `  /** 输出收集：一次调用一条目（%s/%d/%j 占位符真替换；对象 inspect 单行紧凑形态，嵌套不截深）——程序无 return 值（undefined/null 均视为无值）时各行按序合成返回值，有 return 值时不回流 */`,
    `  log(...args: unknown[]): void;`,
    `  info(...args: unknown[]): void;`,
    `  debug(...args: unknown[]): void;`,
    `  warn(...args: unknown[]): void;`,
    `  error(...args: unknown[]): void;`,
    `  /** 标量数组 → index/value 两列；对象数组 → 键并集为列；单元格内 | 与换行已转义 */`,
    `  table(data: unknown, properties?: readonly unknown[]): void;`,
    `  /** 其余 Node 标准方法按原生语义（time/timeEnd/timeLog/count/countReset/group/groupCollapsed/groupEnd/dir/dirxml/assert/trace；clear 非 TTY 为 no-op；profile 族已补 no-op） */`,
    `};`,
    `declare const lib: {  // 已注册库名可直调（Proxy 糖）：lib.<名>(...) 等价 lib.resolve('<名>')(...)`,
    `  /** 注册库（value = 函数源码或含 return 的程序体字符串）；本程序起生效，同会话后续程序可用 */`,
    `  define(name: string, value: unknown): { ok: boolean; registered: string; sizeBytes: number };`,
    `  /** 取用已注册库——传名单名返回该库本体（直接调用，勿解构！解构 undefined 是头号误用）；无参 = 清单摘要 { 名: { kind, size, preview } }（纯静态，不执行任何库源码）；未注册报错并附可用名单 */`,
    `  resolve(name: string): unknown;`,
    `  resolve(): Record<string, unknown>;`,
    `  resolve(name?: string): unknown;`,
    `};`,
    ``,
    `export {};`,
  ].join('\n');
}

/**
 * 按需披露全文表（cr-1801）：name → 用法全文；可见面与投影同源（剔除名单同滤）
 * ——主线程 init 注入 worker，程序内 tools.help(name) 同步查表。
 */
export function buildToolDocs(defs: readonly ProjectedToolDef[]): Record<string, string> {
  return Object.fromEntries(visibleDefs(defs).map((d) => [d.name, toolDoc(d)]));
}

/**
 * tools.help(name) 返回文本：已知名 → 用法全文；未知名 → 可修错误（最近名
 * 建议与 validateInvoke 同口径——同一 nearestName 闸）。
 */
export function renderHelp(docs: Record<string, string>, name: string): string {
  if (Object.hasOwn(docs, name)) return docs[name];
  const names = Object.keys(docs).map((n) => ({ name: n }));
  return `未知工具 "${name}"——最近名：${nearestName(names, name) ?? '（无可用工具）'}；可用工具见 SDK 索引（tools.* 成员名）`;
}
