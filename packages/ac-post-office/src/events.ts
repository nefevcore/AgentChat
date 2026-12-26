// ============================================================
// events.ts —— 邮局域事件目录（声明合并，零运行时）
//
// post-office/frame-projected——stream-bridge 投影后通知（emit 语义）。
// 发射点 = 宿主侧装配面（ac-host-webui host-web.ts tapAgent 的 send 出口）；
// 载荷 = { agentId, frame }——frame 是 FrontendFrame 投影终值（广播同值同序）。
// ============================================================
import type {} from '@agentchat/cordis';
import type { FrontendFrame } from './stream-bridge.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 旁带帧投影后通知（emit，宿主侧）——inbound 通道行的宿主观察面
     * （run/settled / run-started 帧的唯一宿主可见点）。
     * @mode emit
     * @scope post-office
     */
    'post-office/frame-projected'(payload: { agentId: string; frame: FrontendFrame }): void;
  }
}
