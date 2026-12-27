// ============================================================
// ac-durable-interaction/src/relay.ts —— 作答回投链（kind 无关）
//
// 「等人」是会话事实：replied 到达时 run 可能活着、也可能已收束——两态分流
// 单点在此：run 活着 → agentLoop.steer 步边界即时注入（对齐用户插话语义）；
// 已收束 → conversation.deliver 唤醒新 run（late-reply）。注入成功即
// close('consumed')：answered 悬置会让 boot 重放面每次重启重投同一条 notice。
// kind owner（ask / form / …）只做 kind 过滤 + 格式化（正文 + 展示数据面）。
//
// 活性判定 = agentLoop.steer 的返回值（该地址无活跃 run / 已封口 = false）——
// 不设「本 run 未消费交互」登记表：steer 落空本身就是「run 已死」的权威信号；
// 且等人归属会话而非发起它的那个 run——同会话若有新 run 在跑，迟到的回答
// 照样步边界注入。
// ============================================================
import type { Context } from '@agentchat/cordis';
import { runAddress } from 'ac-core-utils';
import type { DurableInteraction } from './types.ts';

/** agentLoop 可选能力面（窄类型，软依赖）：steer 步边界注入。返回 false = 该地址无活跃 run / 已封口 */
export interface RelayAgentLoopLike {
  steer(handle: string, message: { role: 'user'; content: string }, meta?: { sender?: string; source?: string }, injectMeta?: { injectSource: string; label?: string; payload?: unknown }): boolean;
}

/** conversation 可选能力面（窄类型，软依赖）：late-reply 回投唤起新 run */
export interface RelayConversationLike {
  deliver(agentId: string, message: string | Record<string, unknown>, options?: {
    sender?: string; source?: string; origin?: string; conversationId?: string;
    /** 事件投递的展示数据面（卡片 kind / 文案 / 结构化载荷——随行落盘） */
    display?: { injectSource: string; label?: string; payload?: Record<string, unknown> };
  }): Promise<unknown>;
}

/** 作答行展示数据面：steer 与 late-reply 两路同一份（injectSource = 注入卡 kind 决策词） */
export interface ReplyDisplay {
  injectSource: string;
  label?: string;
  payload?: Record<string, unknown>;
}

export type RelayOutcome = 'steered' | 'delivered' | 'dropped';

/**
 * 作答回投：run 活着 steer 步边界注入 / 已收束 late-reply deliver；注入成功即
 * close('consumed')（幂等）。dropped = 无执行身份（旧记录）/ 注入通道与会话行皆缺席 /
 * deliver 失败——记录保持 answered，由 boot 重放面接管。
 */
export async function relayReply(
  ctx: Context,
  record: DurableInteraction,
  reply: { content: string; display: ReplyDisplay },
  options: { consume?: boolean } = {},
): Promise<RelayOutcome> {
  const owner = record.owner;
  const convKey = record.key;
  if (!owner || !convKey) return 'dropped'; // 旧记录缺执行身份——无处回投
  const handle = runAddress(owner, convKey);
  const agentLoop = ctx.get('agentLoop', false) as RelayAgentLoopLike | undefined;
  // meta 随队列 item 走——步边界消费点统一落账（账本文件序 = 模型消息序），作答行跨 run 存活
  const steered =
    handle !== undefined &&
    agentLoop !== undefined &&
    agentLoop.steer(handle, { role: 'user', content: reply.content }, { sender: owner, source: 'event' }, reply.display);
  // consume:false（cr-2119 act 写口）：记录保持 pending——表单仍开着，用户可继续填
  if (steered) {
    if (options.consume !== false) consume(ctx, record.id);
    return 'steered';
  }
  // steer 落空（run 已收束 / 收束竞态封口后 / 注入通道缺席）→ late-reply 回投：
  // 一次不丢不重——deliver 的 next-run 等待与入账由 ac-shell-conversation 承担。
  const conversation = ctx.get('conversation', false) as RelayConversationLike | undefined;
  if (!conversation) return 'dropped';
  try {
    // origin:'interaction'——run 已死、作答迟到，机器重开 run 闭环
    await conversation.deliver(owner, reply.content, { origin: 'interaction', conversationId: convKey, display: reply.display });
    if (options.consume !== false) consume(ctx, record.id);
    return 'delivered';
  } catch (err: unknown) {
    ctx.logger.warn(`[durable-interaction] late-reply 唤醒 ${owner}（${convKey}）失败: ${String(err)}`);
    return 'dropped';
  }
}

/** 消费对账：答案一旦注入任何路径即 close('consumed')；close 幂等（已 closed 返回 false） */
function consume(ctx: Context, id: string): void {
  try { ctx.durableInteraction.close(id, 'consumed'); } catch { /* 尽力对账——重放面比对兜底 */ }
}
