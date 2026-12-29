// ============================================================
// session-digest.ts —— 归档整理轮的投递载体行 + 自主压缩载体
// （设计 run-level-slots §四 / §七-4、7）
//
// 机制归机制、工具归工具：archive 行（骨架）只做编排——阈值检测、请求整理轮、
// 消费 run-end submission、落边界；「模型经哪个工具交总结」是载体，归能力行
// （工具随本行注册：受限面 reception / 子 Agent 丢载体、普通会话不背 schema）。
//
// 投递槽：整理轮信封带 meta.deliverable{kind:'summary', via:'session_digest',
// stop:true}；execute 守卫读它分流——命中 = 整理轮形态，只返 ToolResult.submit
// （与 submit 同形），loop 据此收束、run-end 行落 submission + deliverable 回声
// ——archive 读行消费。
// 自主压缩：discover 不读 via——恒可见进基线面（run 事实不进 tools 数组；
// 整理轮里它在基线 → splitDeferredFace 不拆、零额外前缀失效）。
// 非整理轮调用 = 自主形态：archive.compactNow 当场落边界（与整理轮收束点同一条
// archiveAndRebuild 路径），返普通 output 回执——**不带 submit 键**（无契约 run 带
// submit 键 = 提交即收束，ac-agent-loop stopsOnSubmit），本 run 继续跑完；下一 run
// 起回放 = 新摘要 + keep 尾部 + 本 run 在压缩点之后的步骤（步级出清：之前的
// 整步出清、不拆工具对——整轮回放会让长 run 的自主压缩对上下文零效果）。整理轮形态不受自主闸限制（授权随
// run 生灭：重启时 run 与授权同灭，天然对称；run_code 子调用继承宿主 meta）。
//
// 体量不引导：描述不写篇幅建议值 / 精炼提示——总结的体量
// 靠请求指令的取舍规则约束。只设失控护栏：超 maxDigestChars 拒收，拒收理由
// 带上限值与取舍指令——模型写超了才知道线在哪。上限值归 archive 预算（模型窗口派生），
// 经 ctx.get 软取（use-time；行未装 / 服务缺席 = 不设护栏）。
// 摘除本行的降级：archive precheck 跳过整理轮直接落边界（不白发一轮 token）；自主压缩不可用。
// 指引归段（cr-2175）：压缩时机 / 压前落盘 / 单 run 只压一次是行为纪律（主语是 Agent），
// 住 GUIDELINES_DIGEST 段（按载体在场门控，restart 行范式）；description 只留调用语义
//（两形态 / 压缩后回放形态 / 闸与前置）+ 指路——两处不复写。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import type { ToolCall, ToolFaceContext, ToolResult } from 'ac-tools';
import { widenToolsForGating } from 'ac-agents';
import { deliverableOf } from 'ac-agent-loop';
import type { CompactNowResult } from './archive.ts';

/** archive 行暴露给载体的读面：摘要字数护栏+ 自主压缩（闸与冷却锚都归 archive） */
interface DigestArchiveFace {
  digestCharCapOf(uuid: string): number | undefined;
  compactNow(uuid: string, runId: string, text: string): Promise<CompactNowResult>;
}

/**
 * 载体名唯一落点：archive 行的缺席预检 / 整理轮契约声明 / digestOf 校验同取此——
 * 改名只动这一处（保留字表 BUILTIN_TOOL_NAMES 是另一回事：防动态插件抢注）。
 */
export const SESSION_DIGEST_NAME = 'session_digest';

/** 整理轮契约判定（execute 分流源）：run meta 的 deliverable.via 指名本载体（词形归一走 deliverableOf，单源） */
function requestedBy(f: { meta?: Record<string, unknown> }): boolean {
  return deliverableOf(f.meta?.deliverable)?.via === SESSION_DIGEST_NAME;
}

/** 自主形态回执：数字给模型，取舍句点明在途 / 下一轮的信息边界 */
function selfReceipt(r: CompactNowResult): Record<string, unknown> {
  return {
    compacted: true,
    archived: r.archived,
    tokensBefore: r.tokensBefore,
    tokensAfter: r.tokensAfter,
    note: '已压缩：出清 ' + r.archived + ' 行，活跃估算 ' + r.tokensBefore + ' → ' + r.tokensAfter + ' token。'
      + '本轮剩余步骤仍跑在全量上下文里；从下一轮起回放 = 这份总结 + 本 run 在压缩点之后的步骤 + 最近消息。'
      + '被出清的细节不可回读——下次压缩前先把要留的内容写进 todo / 文件 / 记忆。',
  };
}

export function makeSessionDigestRow(): Plugin {
  return {
    name: 'shell-session-digest-row',
    // agentLoop：GUIDELINES_DIGEST 段注册（start-time 读依赖必须 inject——cr-282）
    inject: ['tools', 'agentLoop'],
    apply(ctx: Context) {
      // ---- GUIDELINES_DIGEST 段：压缩时机与压前落盘是行为纪律，须进系统提示而非只写在工具
      //      description（模型面只见摘要，纪律只在 help 全文面出现）；门控 = 载体在场
      //      （程序化形态经 widenToolsForGating 展开；tc-none 面恒无 → 不出段）----
      ctx.agentLoop.registerPromptSection({
        name: 'GUIDELINES_DIGEST',
        text: (request) => {
          const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools, request.deferred));
          if (!names.has(SESSION_DIGEST_NAME)) return '';
          return "阶段收口即压缩：完成一个大阶段（里程碑交付、子任务链收束）后，或开大任务前，主动 session_digest 写一份接续总结并当场生效；上下文还小就不必压（无收益，留给收束点自动归档）——值不值按任务实际判断。压前先落盘：要留的细节（进行中的工作、待议、用户裁决、环境坐标）写进 todo / 文件 / 记忆，被出清的细节不可回读。每次都是整体重写：新总结整体取代上一份，已收口的只留一行结论 + 去处，进行中的写到可照着接续的粒度。压缩只对下一轮起效——本轮剩余步骤仍跑在全量上下文里，所以压完就收束本轮，下一阶段开新 run 才真正吃到压缩；同一 run 内重复压缩不减压（冷却会拒，通过了也只是让上一份作废——只有最后一份进下一轮回放），多阶段任务按阶段分 run。收束不等于停工：收束前确认下一阶段有驱动——跨会话长任务用 goal 登记（宿主逐轮自动推进），定时 / 条件跟进用 timer，等后台任务结果靠完成通知唤醒；没有驱动就收束，没人替你开下一轮。被拒 = 闸没过，不是故障；冷却内重试只会再被拒。";
        },
      }, 'shell-session-digest-row');

      const capOf = (uuid: string): number | undefined =>
        (ctx.get('archive', false) as DigestArchiveFace | undefined)?.digestCharCapOf(uuid);
      ctx.tools.register({
        name: SESSION_DIGEST_NAME,
        // 恒可见进基线面（tc-none 恒空面）——不读 deliverable.via（那会只在整理轮进面）
        discover: (f: ToolFaceContext) => f.toolMode !== 'tc-none',
        description: "会话压缩：把到此为止的会话写成一份接续用的总结并当场生效。压缩后：本轮剩余步骤仍跑在全量上下文里；从下一轮起回放 = 这份总结 + 本 run 在压缩点之后的步骤 + 最近消息，被出清的细节不可回读。归档整理轮内调用 = 提交整理结果（按归档整理请求的指令写）。会被拒绝：归档编排在途 / 10 分钟冷却内 / 会话账本为空（总结无处落）/ text 为空或超长。时机、压前落盘与收束节奏见系统提示「阶段收口即压缩」段。",
        parameters: {
          type: 'object',
          properties: { text: { type: 'string', description: '总结全文——写给之后的自己的交接快照（重写而非续写，按之后是否还需要取舍）：进行中的工作写到可照着接续的粒度，已收口的只留一行结论 + 去处。整理轮内按归档整理请求的指令取舍' } },
          required: ['text'],
        },
        execute: async (args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> => {
          const uuid = call.conversationId ?? '';
          if (uuid === '') return { ok: false, error: 'session_digest 需要会话上下文（conversationId 缺席）——宿主直调面不可用。' };
          const text = typeof args.text === 'string' ? args.text : '';
          if (text.trim() === '') return { ok: false, error: 'text 不能为空——把总结全文作为参数提交。' };
          const cap = capOf(uuid);
          if (cap !== undefined && text.length > cap) {
            ctx.logger.warn('[session-digest] 超长拒收（' + uuid + ' ' + text.length + '/' + cap + ' 字）');
            return {
              ok: false,
              error: '总结过长，已拒收：' + text.length + ' 字，上限 ' + cap + ' 字（这是失控护栏，不是目标值）。请按「重写而非续写」取舍后重新提交：已收口的工作只留一行结论（做了什么、结果在哪），重复的例行轮次并成一句，稳定不变的流程步骤 / 文件路径清单 / 口径原文指向所在文件而不复述，同一件事只保留最新状态。',
            };
          }
          // 整理轮形态（投递槽）：只返 submit，loop 按 stop:true 收束
          if (requestedBy(call)) return { ok: true, submit: { result: text, status: 'completed' } };
          // 自主形态：archive 行软取（use-time；骨架行可摘）——缺席 = 明确拒绝、无副作用
          const archive = ctx.get('archive', false) as DigestArchiveFace | undefined;
          if (archive === undefined) {
            return { ok: false, error: 'archive 行未装——自主压缩不可用。如需压缩上下文，请等归档整理轮；要留的结论直接写进回复正文 / memory。' };
          }
          const r = await archive.compactNow(uuid, call.runId ?? '', text);
          return r.ok ? { ok: true, output: selfReceipt(r) } : { ok: false, error: r.error };
        },
      });
    },
  };
}
