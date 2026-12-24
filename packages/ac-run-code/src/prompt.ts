// ============================================================
// ac-run-code/src/prompt.ts —— SDK 投影注入（实测复盘 #A1/#A2 修复）
//
// P0 首版投影「发送即丢弃」：工具体算了 projection 发给 worker，
// worker 存下不用——模型可见面为空，等于盲调 API（实测第一轮即
// 因 read 目录返回类型猜错失败）；返回值压缩纪律也没送达（第二轮
// 12.7KB 原样包回）。
//
// 修复：PTC_SDK 段注入 system 块（cr-881 段注册制）：
//   · SDK 投影声明（buildSdkProjection——字典序稳定，工具集不变则
//     字节不变，KV cache 前缀友好；cr-1801 起为索引形态：摘要 + 签名，
//     用法全文经 worker 内置 tools.help 按需取——全文表由 tool.ts 随
//     init 注入，与投影同一快照）；
//   · 程序书写纪律（GUIDELINES_PTC 段，cr-1992）：此前是 PTC_SDK 代码块后的
//     一段正文（ac-run-code-core DEFAULT_GUIDANCE），与十余 KB 的代码块同段
//     不可分——预览面无法单独审阅 / 算占比；且约半数是跨工具纪律（edit 锚点 /
//     pwsh 退出码 / 超时 handoff / 并行子任务），与 GUIDELINES_FS / SHELL /
//     JOBS / SUBAGENT 段双写。引导归位（cr-1992）：跨工具半删除（各段经
//     widenToolsForGating 在程序化形态本就注入），run_code 自有半独立成段。
// 注入条件（cr-1049 两步投影）：请求面恰等于模式入口集
// （modeEntry 声明者——router 程序化档合成；与 narrowToolsByMode 同源，cr-1930）
// 即注入。并存形态已随注入轴退役（入口工具不进常规面，请求面不含
// 它们）。每次注入前按 request 现算生效面（与 run_code 工具体同源
// resolveEffectiveTools——不缓存，防装卸窗口漂移）。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-agent-loop'; // ctx.agentLoop 段注册面类型（type-only）
import type { LoopRunRequest } from 'ac-agent-loop';
import { buildSdkProjection } from 'ac-run-code-core';
import { isModeToolFace, resolveEffectiveTools } from 'ac-agents';

/** 注入块首行标记（幂等判定 + UI 可识别） */
const MARKER = '# run_code 工具 SDK（程序化模式）';

/** 互斥形态引导语（程序化调用：tools.* 是本模式唯一的工具 API）——纪律正文见 GUIDELINES_PTC 段 */
const INTRO = '本会话为程序化模式：一切工具操作经 run_code 编写 TypeScript 程序完成（限可擦除语法，不允许 import）——下方 tools.* 是本模式唯一的工具 API（索引形态：每工具一行摘要 + 类型签名，描述全文与参数语义按需 tools.help(name) 同步取，参数校验失败时错误自带该工具用法全文）。书写纪律见「程序化纪律」段。';

/**
 * 程序书写纪律正文（GUIDELINES_PTC 段，cr-1992）——只含 run_code 自有语义：子调用
 * 并行 / 串行、help 披露、return / console 出口、结果解包、可擦除 TS、vars、临时库、
 * 预算收束。跨工具纪律（edit 锚点 / pwsh 退出码 / 子 Agent 派发…）不在此——归各
 * 能力行的 GUIDELINES_* 段（程序化形态经 widenToolsForGating 同样注入）。静态文本，
 * KV 前缀稳定。
 */
export const PTC_GUIDANCE = [
  '程序化纪律：',
  '- 并行 / 串行：只读工具（read/glob/grep/web_search 等）可用 Promise.all 并行（上限 5）；写路径（write/edit/str_replace_editor）与命令（pwsh/bash）按提交序自动串行——代码里怎么排都安全，不必手动排队。',
  '- 工具用法按需披露（cr-1801）：SDK 块常驻摘要 + 签名（参数名/类型/必填/枚举齐全）——常规工具按签名直接调；要调用不熟的工具（多参数 / 带 action 枚举 / 参数语义不明）先 tools.help(\'name\') 取全文（同步、不计子调用，可与其他调用同程序）；参数校验失败时错误自带该工具用法全文，按它改参即可。',
  '- 结论出口二选一，同一程序内不混用：① return——程序末尾一次合成压缩后的结论（读文件/搜索结果取摘要，不回传全文；超限会被截断），适合信息完备时一次给全；② console.log——沿途按序打印，程序无 return 值（undefined/null 均视为无值）时各行按序合成返回，适合边执行边给结论、失败时留下过程现场。console 是本环境唯一输出通道（直接写 process.stdout/stderr 不进结果）。',
  '- 结果解包：子调用返回 { ok, output?, error? }——用 r.output?.xxx 取值，勿透传 {ok, output} 信封或整个结果对象；失败为 {ok:false, error}（无 output），取值链用 ?.，判成败看 ok。注入型工具（load_skill）返回值只有回执——程序内判定成功看 r.output?.status === "injected"，正文随后进上下文，不要把返回值当数据处理。',
  '- 程序体是可擦除 TS（不做类型检查）：类型标注可自由省略，访问属性直接写 r.output?.total，无需 as any；enum / 命名空间 / 类参数属性不可用；不允许 import。',
  '- 注释只写代码事实（为什么这样做 / 非显然边界），用 // 或 /* */——# 不是 TS 注释符（#x 是 class 私有字段语法，shell/Python 语感的 # 注释会导致校验失败）；思考过程（计划、猜测、备选分析）不写注释——结论经 return / console.log 回上下文，注释不是草稿纸。',
  '- 大段内容经 vars 传入（防擦除失败）：多行或含引号 / 反斜杠 / 反引号 / ${ 的大段内容（HTML、Markdown 正文、代码片段、JSON 文本）一律走 vars、代码里只写名字——这些字符是擦除失败源，程序越大失败率越高（≥8k 字符的程序约 1/4 失败）；edit 的 new_string / write 的 content 同理。单行无特殊字符的短串仍可内联。',
  '- vars 是纯文本字符串（不收 JSON 对象）：每个常量一段——段头行「=== 名字 ===」顶格，名字即程序内常量名（单个标识符，不是保留字/全局名/tools/lib），其后直到下一段头的全部行逐字即该常量的字符串值（不写引号、不写 JSON 结构；值要以换行结尾就在下一段头前留一空行）。示例：vars = "=== page ===\n<!DOCTYPE html>\n<p>It\'s `raw` ${x}</p>\n\n=== title ===\n你好" → 程序里 page / title 直接可用；结构化数据在程序体里 JSON.parse(文本) 或就地写小字面量。',
  '- 临时库（lib）：跨程序复用的函数经 lib.define(\'名\', 函数或源码串) 注册（本程序起生效，同会话后续程序可用；源码串推荐具名 async function 名(...) {...} 或箭头 fn => …，匿名 function 表达式串不可用；程序体字符串按同步求值——要调 tools 用 async 函数形态；value 须为源码字符串或函数，对象 / 数组等数据本体无法注册）。取用：lib.resolve(\'名\') 返回库本体直接调用，或直调糖 lib.clip(...)（两形态等价）；对单名结果解构得 undefined 是头号误用；lib.resolve() 无参返回纯静态清单摘要 { 名: { kind, size, preview } }。库函数必须自包含——引用外部变量会在调用时报 ReferenceError（外部值经参数或内联常量进入；define 返回值带 warning 即此警告）。容量：只存小型工具函数（≤ 数 KB；容量闸 64KB / 32 条，超容即拒），勿存大结果数据——跨程序传递大数据的正解是把「读取+加工」逻辑包成 lib 函数，后续程序调用它现算。典型场景：同一对象会被多个程序反复读 / 改（如大文件源码多次取用）——注册 readXxx() / patchXxx(args) 一类函数，跨程序只传键名 / 参数。',
  '- 预算耗尽或中止时程序按 interrupted 收束，已完成的子调用如实计数——拆分程序或换策略续跑即可。',
].join('\n');

/**
 * 程序化互斥形态判定（两段同一门控）：LLM 面判定（run 级请求面优先）——request.tools 是
 * router 合成后的终值（含程序化开关收窄）。「请求面恰等于模式入口集」一处定义
 * （cr-1930：入口集 = modeEntry 声明者）；isModeToolFace 与 fs-tools 等门控行同源。
 */
function isProgrammaticRequest(ctx: Context, request: LoopRunRequest): boolean {
  const modeToolNames = ctx.tools.list().filter((d) => d.modeEntry !== undefined).map((d) => d.name);
  const requested = Array.isArray(request.tools) ? request.tools : null;
  return requested !== null && isModeToolFace(requested, modeToolNames);
}

/**
 * PTC_SDK + GUIDELINES_PTC 两段注册（cr-881 段注册制；ac-run-code/src/index.ts apply 调用）。
 * 非程序化调用（LLM 面非单 run_code）→ 两段皆空串不贡献。
 */
export function registerProjectionInjection(ctx: Context): void {
  ctx.agentLoop.registerPromptSection({
    name: 'PTC_SDK',
    text: (request) => {
      if (!isProgrammaticRequest(ctx, request)) return '';
      // 投影源（scope='projection'——能力面直取，不受 include/exclude/开关
      // 收窄；互斥形态的投影要涵盖全部已授权工具，否则程序里除了 run_code
      // 什么都调不了）
      const projectionFace = resolveEffectiveTools(ctx, request.agent, request.conversationId, { sessionOrigin: request.sessionOrigin, meta: request.meta });
      // 代码块只含 API 类型签名（help / console / lib 的签名语义住 JSDoc）——纪律
      // 不嵌块内（2026-09-21 裁决：块外一份），cr-1992 起块外那份独立成 GUIDELINES_PTC 段
      return [MARKER, '', INTRO, '', '```ts', buildSdkProjection(projectionFace), '```'].join('\n');
    },
  }, 'ac-run-code');
  ctx.agentLoop.registerPromptSection({
    name: 'GUIDELINES_PTC',
    text: (request) => (isProgrammaticRequest(ctx, request) ? PTC_GUIDANCE : ''),
  }, 'ac-run-code');
}
