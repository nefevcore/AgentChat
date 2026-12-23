// ============================================================
// events.ts —— 告警域事件目录（声明合并，零运行时；cr-1984）
//
// alert/raised——枢轴每次处置 / 降级通知时发出（ws-bridge 目录项恒等直转成前端帧
// `{ type:'alert/raised', data:{ args:[AlertRecord] } }`，ac-wire-format bridge-events
// 已登记；前端本期不消费）。载荷 = 账行视图（seq / event / alertId / kind / subject /
// count / route / detail …）——帧是账的视图，不是第二事实。
// ============================================================
import type {} from '@agentchat/cordis';
import type { AlertRecord } from './contract.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 告警通知行（emit，宿主侧）：raised / escalated / degraded 三类通知时刻随
     * system-events 同步发出；订阅方 = ws-bridge（直转前端帧）及后续面板 / 生态行。
     * 载荷 = alerts.jsonl 同序账行（append-only 事实的视图）。
     * @mode emit
     * @scope host
     */
    'alert/raised'(record: AlertRecord): void;
  }
}
