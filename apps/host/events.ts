// ============================================================
// events.ts —— 宿主 app 事件目录（声明合并，零运行时；packages/ac-*/src/events.ts 同形）
//
// cr-1984：host/supervise-event——编排面监护事件（supervise.ts SuperviseEvent）
// 的进程内广播。发射点 = apps/host/boot.ts 编排面装配处（OrchestratorOptions.
// onSuperviseEvent → ctx.emit）；订阅方 = 宿主行 ac-alerts（壳崩溃 / 判死告警源）。
// 载荷 = SuperviseEvent 原样（宿主内进程内传递，不过线——wire 整形归消费面）。
// ============================================================
import type {} from '@agentchat/cordis';
import type { SuperviseEvent } from './supervise.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 监护编排事件（emit，宿主侧）：adopted / respawned / shell-exit / declared-dead /
     * circuit-broken 逐条同步发出；订阅方 = ac-alerts 告警枢轴（判死 / 崩溃 → 告警）。
     * 观察通知——监听器异常由事件总线隔离，不影响监护链。
     * @mode emit
     * @scope host
     */
    'host/supervise-event'(event: SuperviseEvent): void;
  }
}
