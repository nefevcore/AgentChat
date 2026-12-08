// ============================================================
// ac-run-code/src/index.ts —— run_code 工具行（程序化模式 PTC 内核）
//
// 单工具 run_code + 模式词 tc-programmatic 双注册（cr-1049 模式注册制
// 狗粮验收：模式注册表纯元数据、入口关联活在 discover 谓词——工具对
// 模式机制的感知仅剩「自己的谓词」一处；前形态 injection:'mode' 标记
// 已退役）。档位随父 Agent，子调用逐个走全安全面，故本工具不挂
// needPermission：粗信任由子调用细信任实现，裁决 #2。
//
// 激活形态（cr-1049 两步投影）：
//   · tc-base：discover 谓词 false → run_code 不进常规面（传统工具
//     面照常）；SDK 投影块不注入；
//   · tc-programmatic：发现步保留 run_code，处理步排除未声明者 →
//     LLM 面 = ['run_code']（投影源 = 能力面直取，见 tool.ts scope
//     口径；SDK 投影块注入）。
// worker = containment 非 boundary：执行全在主线程 ctx.tools.execute。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { executeRunCode, type RunCodeRowOptions } from './tool.ts';
import { registerProjectionInjection } from './prompt.ts';

export type { RunCodeRowOptions } from './tool.ts';
export { __runCodeTestHooks } from './tool.ts';

export const name = 'ac-run-code';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明）──
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'run-code',
  label: '程序化执行',
  description: 'run_code 工具（程序化模式 PTC 内核）：模型写一段可擦除 TS 程序编排成批工具调用，只有最终返回值回上下文——大幅降低 token 消耗。子调用逐个走 ctx.tools.execute（能力轴/档位/黑名单/扫描/脱敏全自动生效）；worker 只做资源约束（maxWallMs/maxOutputBytes——2026-09-23 compute 轴退役，墙钟唯一时间防线，宿主单源不进参数表）。程序化 = 会话工具调用模式选择（tc-programmatic 词随本行注册，无需预配标签）',
  automatic: true,
  fields: [
    { name: 'defaultMaxWallMs', type: 'number', min: 0, step: 1000, default: 720_000, description: '墙钟预算毫秒（缺省 720000 = 实战自然完成 MAX×3；durable 用户应答等待冻结豁免；0 = 不限）——超限中止程序。宿主侧单源防线，程序参数不可见不可改' },
    { name: 'defaultMaxOutputBytes', type: 'number', min: 0, step: 1024, default: 65_536, description: '输出字节上限（return 值与单条 log 共用口径；缺省 64KB；0 = 不限）——超出中段截断并标注' },
  ],
};

// agentLoop/agents 进 inject（cr-881 起 SDK 投影 = PTC_SDK 段；cr-1049
// 起模式词注册进 ctx.agents——start-time 注册面需要服务在场；run_code
// 的 run 通道本就经 agentLoop，loop/agents 缺席时本行无法工作）。
export const inject = ['tools', 'agentLoop', 'agents'];

export function apply(ctx: Context, options: RunCodeRowOptions = {}) {
  // 模式词注册（cr-1049 注册制狗粮）：纯元数据——词面与扩展档判定；
  // 入口关联在下方 discover 谓词。随本行 fiber 卸载自动回收。
  ctx.agents.registerToolMode({
    id: 'tc-programmatic',
    label: '程序化',
    description: '程序化档：LLM 面收窄为 run_code 单入口（写一段程序编排成批工具调用，控制流进代码——token 消耗大幅降低）',
  });
  // SDK 投影 + 程序书写纪律注入（实测复盘 #A1/#A2：投影必须进模型
  // 可见面——发送即丢弃 = 盲调 API；KV cache 前缀稳定靠投影字典序）
  registerProjectionInjection(ctx);
  ctx.tools.register({
    name: 'run_code',
    discover: (face) => face.toolMode === 'tc-programmatic',
    // 外层执行超时不限（cr-1504 / ISSUE-41）：本工具体自带墙钟——worker
    // maxWallMs（缺省 720s，行级 defaultMaxWallMs 可配）看门狗 + abort。
    // 不声明则 ac-tools 缺省 120s（cr-1384）先到，720s 预算被架空：长编排
    // 在 120s 被砍断、context 全额重发（每例 ~20 万 token）。硬编码 720s+
    // 缓冲不如置 0：defaultMaxWallMs 调大时硬编码值会再次架空，且外层
    // 计时对自带墙钟的工具纯属冗余。调用方 signal（loop abort / 用户中止）
    // 经 timeoutMs:0 路径原样透传，不受影响。
    timeoutMs: 0,
    description:
      '以代码编排成批工具调用，大幅降低 token 消耗：写一段 TypeScript 程序（限可擦除语法），经 tools.<name>(args) 组合多步操作，控制流（循环/条件/并行）进代码，最终结论经 return 或 log 回上下文'
      + '（return 末端一次合成 / log 沿途收集——无 return 值〔含 return null / undefined〕时 log 各行按序合成返回，按任务形态自选）。'
      + '跨程序复用的函数经 lib.define(名, 函数) 注册（须自包含；存小型函数而非大结果数据——大数据跨程序传递 = 把读取/加工逻辑包成 lib 函数调用时现算），后续程序 lib.resolve(名) 取用（同会话有效；resolve() 无参返回纯静态清单摘要，不执行任何库）。'
      + '确定性多步编排用本工具；探索性研究用 subagent。调用时带 description 参数写明本次程序意图（工具卡 Label）。只读工具可 Promise.all 并行；写路径（write/edit/str_replace_editor）与命令（pwsh/bash）自动按提交序串行。墙钟预算耗尽或中止时程序被杀并返回失败结果（error 含原因）——拆分程序或换策略续跑即可，已完成子调用的轨迹随 output.summary 保留。前台命令超时自动转后台 job 继续执行（结果带 job_id + 输出快照，job 工具接力）。',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: '本次程序的一句话意图（做什么/要什么结论）——工具卡 Label 用；程序内不必重复书写' },
        code: { type: 'string', description: '可擦除 TS 程序体（类型标注可用；enum/命名空间/参数属性不可用；不允许 import）——tools.<name>(args) 调用工具，最终结论经 return 或 log("…") 给出（无 return 值〔含 return null / undefined〕时 log 各行按序合成返回）' },
        vars: { type: 'string', description: '常量入参（纯文本字符串，cr-1673 起不收 JSON 对象）：每个常量一段——段头行「=== 名字 ===」顶格（名字 = 程序内常量名，单个标识符，不是保留字/全局名/tools/lib/log），其后直到下一段头的全部行逐字即该常量的字符串值（不写引号、不写 JSON 结构；值要以换行结尾就在下一段头前留一空行）。多行或含引号/反斜杠/反引号/${ 的大段内容（文件正文等）经此传入、代码里只写名字——不进字符串字面量、不套 JSON 结构。示例："=== page ===\\n<!DOCTYPE html>\\n<p>hi</p>\\n\\n=== title ===\\n你好" → 程序里 page、title 直接可用' },
        max_output_bytes: { type: 'number', minimum: 0, description: '输出字节上限（return 值与单条 log 共用口径；缺省 64KB；0 = 不限）' },
      },
      required: ['code'],
    },
    async execute(args, call) {
      return executeRunCode(ctx, options, args, call);
    },
  });
}
