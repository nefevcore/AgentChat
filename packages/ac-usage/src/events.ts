// ============================================================
// events.ts —— usage 域事件目录（声明合并，零运行时；cr-677 先例形态）
//
// cr-1838：usage/reported——计量入账通知（emit，观察类）。发射点 = 本服务
// 两个运行时入账口（reportMeter / reportStepPending——宿主进程的事件信
// 形态）；载荷带会话键，前端 TokenGauge 按「数据拥有者的变化」重取 / 更新
// 读数，取代按 UI 信号（步终值 / 收束帧）猜测计量是否已落账的旧链（信经
// 邮局异步入账、收束帧先到——cr-1135 / cr-1194 的收束竞态与 800ms 双拍由此
// 消失）。整理轮（origin=archive）覆盖轨不变、对账回填是历史补录，均不发。
// 宿主 ws-bridge 经 ac-wire-format 桥接目录转发为前端帧（args = [payload]）。
// ============================================================
import type {} from '@agentchat/cordis';

/** usage/reported 载荷 */
export interface UsageReportedEvent {
  /** 计量形态：usage-run = run 收束聚合（覆盖轨已更新）；usage-step = 运行中步级（本步真实 prompt） */
  subject: 'usage-run' | 'usage-step';
  /** 会话键（事件信原样——对桶 / 群 gid / 独立会话 sid） */
  conversationId: string;
  /** 记账 Agent（步级帧缺席） */
  agent?: string;
  /** 当次上下文 token（usage-run = 末步 prompt；usage-step = 本步 prompt） */
  prompt?: number;
  /** 计量时刻（epoch ms） */
  ts: number;
}

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 计量入账通知（emit）——数据拥有者的变化信号，前端派生面据此重取。
     * @mode emit
     * @scope usage
     */
    'usage/reported'(payload: UsageReportedEvent): void;
  }
}
