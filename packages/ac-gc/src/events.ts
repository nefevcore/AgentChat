// ============================================================
// events.ts —— GC 域事件目录（声明合并，零运行时）
//
// gc/ran——每轮 runAll 收束发出（含 dryRun）。载荷 = 一轮报告（逐收集器
// removed / bytes / kept / error）。订阅方 = 日志与后续运维面板；无消费方
// 时无人听，不影响回收本身。
// ============================================================
import type {} from '@agentchat/cordis';
import type { GcRunReport } from './contract.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * GC 一轮收束（emit，宿主侧）：boot 延迟首轮 / 周期 / 手动 runAll 结束时发出。
     * @mode emit
     * @scope host
     */
    'gc/ran'(report: GcRunReport): void;
  }
}
