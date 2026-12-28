// ============================================================
// ac-schedule-row/src/events.ts —— schedule/* 事件目录（emit，host 域）
//
// 谁 emit 谁声明：schedule/changed 的分发方是本包 ScheduleService（persist
// 落盘后）；消费方 import type {} from 'ac-schedule-row' 即获得事件类型增强。
// 纯通知（观察归 after/emit）——订阅方：inbound notify 攒批（提前恢复可达 →
// 即时 flush 攒批摘要）。快照读面仍是弱耦合契约（消费方 ctx.get('schedule')
// 取谓词），本事件只做「变更已发生」的唤醒。
// ============================================================
import type {} from '@agentchat/cordis';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 日程快照变更（declare / clear 落盘后）。
     * @mode emit @scope host
     * 载荷：变更后事件总数。
     */
    'schedule/changed'(payload: { events: number }): void;
  }
}
