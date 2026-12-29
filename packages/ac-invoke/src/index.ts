// ============================================================
// ac-invoke/src/index.ts —— invoke 工具行：延迟面的执行通道
//
// 问题：tc-base 面的 tools 数组在 system / history 之前序列化，是 KV cache 前缀的一部分。
// run 事实门控的载体（discover 读 meta.deliverable.via：契约指名的 submit；session_digest 恒在
// 基线面，不经此轴）进面 = tools 多一项 = 整段前缀失效——整理轮恰在上下文最满时发生，是最贵
// 的一次 miss。
//
// 机制归机制、工具归工具（run-level-slots §5.1）：面拆两层——request.tools（与无 run 事实的
// 基线逐字节一致）+ 延迟面（conversation.llmToolFace 经 ac-agents splitDeferredFace 拆出，
// invoke ∈ 面才拆；loop 透传 ToolCall.deferred）。本行按名调用 call.deferred 内的工具，身份 /
// 契约 meta / 面上下文原样继承宿主调用（与 run_code 子调用桥同形——载体守卫读 call.meta 可达），
// submit 键冒泡并先盖子调用名（loop 见 via 已在不覆盖，消费方按 deliverable.via 校验对得上）。
// 可见性归机制自己的入站指令（请求行正文写明载体名与调用方式）+ help 目录态（helpFace 含延迟面）。
// 声明式延迟面（cr-2182）：deferred:true 的工具（browser / computer / ui_*——schema 体量大、
// 调用呈多轮簇）与 run 事实载体同走延迟面；模型经 help 目录 / SDK 面包屑知道它们存在，首次
// help 取参数的成本被后续多轮调用摊平。程序化面不经本行（SDK 桥 tools.<name> 按名直调）。
//
// 可见性 = discover tc-base only（与 help 同口径：tc-programmatic 的 SDK 桥 tools.<name> 本就是
// 按名调用，注册 invoke 进索引只会双轨；tc-none 恒空面）。可达集 = call.deferred（唯一权威——
// 不自算发现步）；常驻面工具不经本行（拒绝并指路直接调）。
// 摘除本行的降级：延迟面不拆、载体照旧进 tools 数组——前缀失效一次，不丢功能。
// ============================================================
import type { Context } from '@agentchat/cordis';
import type { ExtensionMeta } from 'ac-extension-core';
import type { ToolCall, ToolFaceContext, ToolResult } from 'ac-tools';
import { INVOKE_NAME } from 'ac-agents';
import { nearestName } from 'ac-tool-disclosure';

export const name = 'ac-invoke';

export const extension: ExtensionMeta = {
  name: 'invoke',
  label: '渐进调用',
  description: 'invoke 工具：tc-base 面按名调用本轮解锁的延迟面工具（run 事实进面的载体不进 tools 数组，KV cache 前缀稳定）',
};

export const inject = ['tools'];

/** 可见性：tc-base only（tc-programmatic 由 SDK 桥 tools.<name> 覆盖；tc-none 恒空面） */
function invokeVisible(f: ToolFaceContext): boolean {
  return f.toolMode === 'tc-base';
}

const INVOKE_PARAMETERS = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '要调用的工具名——本轮机制指令点名的解锁工具（无参 help 列目录）' },
    args: { type: 'object', description: '该工具的参数对象（形状按机制指令；不确定时先 help({ names: [name] }) 取用法全文）' },
  },
  required: ['name'],
  additionalProperties: false,
} as const;

export function apply(ctx: Context) {
  const tools = ctx.tools;
  tools.register({
    name: INVOKE_NAME,
    discover: invokeVisible,
    description: [
      '按名调用不在常驻工具列表里的工具，两类：① 延迟面工具（如 browser / computer——schema 体量大、不常驻列表；先 help({ names: [name] }) 取用法全文再调）；② 本轮按机制指令解锁的载体（如契约指名的 submit——参数形状以机制指令为准）。',
      'name = 工具名，args = 该工具的参数对象（填错时错误自带用法全文）。',
      '常驻工具列表里已有的工具直接调，不经本工具；不在本轮可调用集的工具调用会明确告知并列出可调用的。',
    ].join(''),
    summary: '按名调用不在常驻列表的工具：延迟面工具（browser / computer 等，先 help 取用法）或本轮机制指令解锁的载体（如 submit）；常驻工具直接调',
    parameters: INVOKE_PARAMETERS as unknown as Record<string, unknown>,
    // 外层不套缺省超时：内层按被调工具自身 timeoutMs 计（ctx.tools.execute runWithTimeout），
    // 外层再套更小缺省只会把载体自身预算架空（run_code 同款先例）
    timeoutMs: 0,
    execute: async (args, call): Promise<ToolResult> => {
      const deferred = Array.isArray(call.deferred) ? call.deferred : [];
      const name = typeof args.name === 'string' ? args.name : '';
      if (name === '') {
        return { ok: false, error: '缺少 name——写要调用的工具名（本轮解锁的工具见机制指令；help 无参可列目录）' };
      }
      if (!deferred.includes(name)) {
        const inFace = Array.isArray(call.face) && call.face.includes(name);
        const near = nearestName(deferred, name);
        return {
          ok: false,
          error: inFace
            ? name + ' 在常驻工具列表里——直接调用，不经 invoke。'
            : name + ' 不在本轮可调用集' + (near !== undefined ? '（最近名：' + near + '）' : '')
              + '。本轮经 invoke 可调用的工具：' + (deferred.length > 0 ? deferred.join(',') : '无') + '。',
        };
      }
      const def = tools.get(name);
      if (def === undefined) {
        return { ok: false, error: name + ' 已不在注册面（run 期间被卸载）——按机制指令改在回复正文给出结论。' };
      }
      // 宿主桥接子调用（与 run_code 子调用同形）：身份 / 因果链 / 契约 meta / 面上下文原样继承——
      // 载体守卫（session_digest / submit 读 call.meta）与权限门（sessionOrigin / source 可达判定）
      // 必须与宿主同判；子调用标记 + <宿主id>#1 落账（账本子调用档案 / UI 挂宿主卡）
      const result = await tools.execute({
        name,
        args: (args.args !== null && typeof args.args === 'object' && !Array.isArray(args.args) ? args.args : {}) as Record<string, unknown>,
        ...(call.agentId !== undefined ? { agentId: call.agentId } : {}),
        ...(call.conversationId !== undefined ? { conversationId: call.conversationId } : {}),
        toolCallId: (call.toolCallId ?? 'invoke-' + Date.now().toString(36)) + '#1',
        ...(call.runId !== undefined ? { runId: call.runId } : {}),
        ...(call.step !== undefined ? { step: call.step } : {}),
        ...(call.origin !== undefined ? { origin: call.origin } : {}),
        ...(call.sessionOrigin !== undefined ? { sessionOrigin: call.sessionOrigin } : {}),
        ...(call.source !== undefined ? { source: call.source } : {}),
        ...(call.meta !== undefined ? { meta: call.meta } : {}),
        ...(call.face !== undefined ? { face: call.face } : {}),
        ...(deferred.length > 0 ? { deferred } : {}),
        ...(call.signal !== undefined ? { signal: call.signal } : {}),
        ...(call.access !== undefined ? { access: call.access } : {}),
        runCodeSubcall: true,
      });
      // 提交冒泡：载体只返 submit 键、不知道谁在要——宿主先盖子调用名，
      // loop 见 via 已在不覆盖（否则盖成 invoke，消费方按 deliverable.via 校验就对不上）
      if (result.ok && result.submit !== undefined && result.submit.via === undefined) {
        return { ...result, submit: { ...result.submit, via: name } };
      }
      return result;
    },
  });
}
