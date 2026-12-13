// ============================================================
// events.ts —— 会话域事件目录（声明合并，零运行时；cr-578 → cr-591 泛化
// → cr-976 收束通知退役：conversation/run-settled 的唯一消费方〔壳 boot
// 旁带发射面——前端收敛信号〕随 B 案删除，前端收敛改由 run-end 行 durable
// 落盘投影（run/settled 帧，owning = ac-ledger/ledger/event-appended）。
// cr-1527 重新启用 conversation/run-settled——语义收窄为「会话门已收口」的
// 壳内触发点（归档触发检测消费），不再是前端收敛信号（两者 durable 源
// 仍是 run-end 行，勿再接旁带发射）。
import type {} from '@agentchat/cordis';
import type { ConversationQueuedItem } from './state.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 上下文注入可见性（emit；主线 owning 声明 = ac-session/src/events.ts
     * 同签名——preview 壳树不装 ac-session，此处按同形声明，两包不同树
     * 不冲突。cr-625：ask_questions 作答注入等 context 材料的前端直播行
     *（session/context-injected 前端帧）唯一驱动源）。cr-1565：meta 加
     * origin（事件行成因词——卡语义图标）+ delivery（steer 忙路径注入 /
     * silent 便签——前端渲染归位判据）。
     * @mode emit
     * @scope session
     */
    'session/context-injected'(
      conversationId: string,
      agentId: string,
      meta: { source: string; injectionId?: string; run?: string; label?: string; bytes?: number; origin?: string; delivery?: 'steer' | 'queue' | 'silent'; payload?: { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout'; interactionId?: string } },
    ): void;
    /**
     * 安全重启就绪（emit；cr-629 restart_shell / cr-658 自然收束语义）：
     * 在途 run 已自然收束（终稿/回信恰好一次，无回队面）——boot 收到即
     * 以重启码 42 优雅退出；conversationIds（发起方键集，cr-1159 多会话
     * 并发各记各的——此前单槽被后收束会话顶替）随 marker 落盘，新壳
     * boot 兑现后逐键注入「已重启」通知开续跑轮。空闲时请求则立即发出
     * （无发起方 = 无 conversationIds 字段）。
     * @mode emit
     * @scope run
     */
    'conversation/restart-ready'(payload: { agentId: string; conversationIds?: string[] }): void;
    /**
     * 会话门收口（emit；cr-1527）：driveRun 收束尾——finally 已清门
     * （releaseGate + activeRuns.delete）、链跑已 break，此刻该会话无在途
     * run。与 run-end 行 durable 落盘（ledger/event-appended）的差异：那个
     * emit 在 settleRun 内部、driveRun 尚未走到 runSettled（中间隔着
     * postReply 等 await）——彼时投递的机制信恒撞 busy 门排队。消费方：
     * 归档触发检测（ac-shell-rows archive 行——机制信此刻直达 run）。
     * restart 兑现轮不发（壳即将退 42，归档交新壳 boot 自愈）；整理轮自身
     * 收束照发（消费方按 run 前缀自判）。
     * @mode emit
     * @scope run
     */
    'conversation/run-settled'(payload: { agentId: string; conversationId: string; run: string }): void;
    /**
     * 队列发生变更后的权威全量快照（排队 UI 数据面；boot 旁带桥接成前端
     * queue-changed 帧，cr-579）。cr-1680 起由本包声明（谁 emit 谁声明——
     * service.ts emitQueueChanged）：原声明住主线 ac-conversation（未装进壳，
     * 仅经根 tsconfig 全包扫描带进类型面），该包同批退役删除。
     * @mode emit
     * @scope run
     */
    'conversation/queue-changed'(
      agentId: string,
      conversationId: string,
      handle: string,
      items: ConversationQueuedItem[],
    ): void;
  }
}
