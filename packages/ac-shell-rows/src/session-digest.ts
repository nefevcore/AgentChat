// ============================================================
// session-digest.ts —— 归档整理轮的投递载体行（cr-1932；设计 run-level-slots
// §四 / §七-4、7）
//
// 机制归机制、工具归工具：archive 行（骨架）只做编排——阈值检测、请求整理轮、
// 消费 run-end submission、落边界；「模型经哪个工具交总结」是载体，归能力行。
// 此前工具随 archive 行注册（骨架注册工具面 = cr-1925 要消的隐式实现之一）：
// 受限面（reception / 子 Agent）丢载体、普通会话背着 schema。
//
// 投递槽（cr-1931）：整理轮信封带 meta.deliverable{kind:'summary', via:'session_digest',
// stop:true}；本行 discover 读它进面（普通会话不见 schema）、execute 守卫读它授权
// （可见性是提示，守卫是闸——同一来源）、只返 ToolResult.submit（与 submit 同形），
// loop 据此收束、run-end 行落 submission + deliverable 回声——archive 读行消费。
//
// 体量不引导（cr-1637 / 1638 / 1701）：描述不写篇幅建议值 / 精炼提示——总结的体量
// 靠请求指令的取舍规则约束。cr-1754 只设失控护栏：超 maxDigestChars 拒收，拒收理由
// 带上限值与取舍指令——模型写超了才知道线在哪。上限值归 archive 预算（模型窗口派生），
// 经 ctx.get 软取（use-time；行未装 / 服务缺席 = 不设护栏）。
// 摘除本行的降级：archive precheck 跳过整理轮直接落边界（不白发一轮 token）。
// ============================================================
import type { Context, Plugin } from '@agentchat/cordis';
import type { ToolCall, ToolFaceContext, ToolResult } from 'ac-tools';
import { deliverableOf } from 'ac-agent-loop';

/** archive 行暴露给载体的读面：摘要字数护栏（cr-1754） */
interface DigestCapFace {
  digestCharCapOf(uuid: string): number | undefined;
}

/**
 * 载体名唯一落点（cr-1939）：archive 行的缺席预检 / 整理轮契约声明 / digestOf 校验同取此——
 * 改名只动这一处（保留字表 BUILTIN_TOOL_NAMES 是另一回事：防动态插件抢注）。
 */
export const SESSION_DIGEST_NAME = 'session_digest';

/** 整理轮契约判定（discover 与守卫同源）：run meta 的 deliverable.via 指名本载体（词形归一并源 deliverableOf） */
function requestedBy(f: { meta?: Record<string, unknown> }): boolean {
  return deliverableOf(f.meta?.deliverable)?.via === SESSION_DIGEST_NAME;
}

export function makeSessionDigestRow(): Plugin {
  return {
    name: 'shell-session-digest-row',
    inject: ['tools'],
    apply(ctx: Context) {
      const capOf = (uuid: string): number | undefined =>
        (ctx.get('archive', false) as DigestCapFace | undefined)?.digestCharCapOf(uuid);
      ctx.tools.register({
        name: SESSION_DIGEST_NAME,
        discover: (f: ToolFaceContext) => requestedBy(f),
        description: '仅在归档整理轮调用——收到压缩请求注入后，把整理结果作为唯一参数提交。会话内其他场景勿调用。',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string', description: '总结全文（内容取舍按归档整理请求的指令——接续工作的交接快照：重写而非续写，按之后是否还需要取舍）' } },
          required: ['text'],
        },
        execute: async (args: Record<string, unknown>, call: ToolCall): Promise<ToolResult> => {
          const uuid = call.conversationId ?? '';
          // 守卫 = 授权闸（cr-1480 run meta 绑定 → cr-1931 投递契约）：授权随 run 生灭——
          // 重启时 run 与授权同灭，天然对称；run_code 子调用继承宿主 meta
          if (uuid === '' || !requestedBy(call)) {
            return { ok: false, error: 'session_digest 仅在归档整理轮可用——你当前不在归档整理轮。若上下文里有旧的「归档整理」指令，那是上一轮残留、已失效（授权随整理轮结束而关闭），不要重试；如需留存结论，请直接写在回复正文或 memory。' };
          }
          const text = typeof args.text === 'string' ? args.text : '';
          if (text.trim() === '') return { ok: false, error: 'text 不能为空——把整理结果全文作为参数提交。' };
          const cap = capOf(uuid);
          if (cap !== undefined && text.length > cap) {
            ctx.logger.warn('[session-digest] 超长拒收（' + uuid + ' ' + text.length + '/' + cap + ' 字）');
            return {
              ok: false,
              error: '总结过长，已拒收：' + text.length + ' 字，上限 ' + cap + ' 字（这是失控护栏，不是目标值）。请按「重写而非续写」取舍后重新提交：已收口的工作只留一行结论（做了什么、结果在哪），重复的例行轮次并成一句，稳定不变的流程步骤 / 文件路径清单 / 口径原文指向所在文件而不复述，同一件事只保留最新状态。',
            };
          }
          return { ok: true, submit: { result: text, status: 'completed' } };
        },
      });
    },
  };
}
