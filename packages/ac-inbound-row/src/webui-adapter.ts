// ============================================================
// webui-adapter.ts —— WebUI 运营者前台的通道适配器（cr-1898）
//
// 运营者坐在电脑前时主要经 WebUI 下达任务：把它建成一条虚拟通道（channel:webui），与 QQ
// 等 IM 通道平权——运营者的发言经 inbound 行既有入站链（白名单 / 幂等 / 配对登记 /
// 判定信带入站锚）进判定会话，判定者 dispatch 即登记（票 scope = 本通道 × 运营者）。
// 「进账恒经 reception：源 → 判定 → dispatch → 登记」不变量原样成立，dispatch 核心路径零改动。
//
// 适配器契约（ac-inbound-core ChannelAdapter）里它只占位：
//   · start / stop 无连接——入站由 web-api 对本通道判定会话的 conversation/deliver 经
//     InboundService.deliverInbound 直送 onInbound（不经过本适配器的 onMessage 回调）
//   · send 恒 ok——出向（终稿 / reply / 结束通知产出）不发任何 IM：事实由行侧
//     recordChannelOutbound 落判定会话通信卷（reception/delegations/<uuid>，im-outbound 回声
//     不重投——cr-1890 I2），运营者在 WebUI 该会话里读
//   · sendMedia 不支持（附件降级为文本指引，fail-soft 契约）
// 与 ac-event-source 同形态：纯库、零 cordis 依赖，经 adapterFactories 挂载点接入。
// ============================================================
import type { ChannelAdapter, ChannelStartOptions, Recipient, SendResult } from 'ac-inbound-core';

/** webui 适配器的通道 id（config.json inbound.channels[].adapter 的取值） */
export const WEBUI_ADAPTER_ID = 'webui';

export function createWebuiAdapter(): ChannelAdapter {
  return {
    id: WEBUI_ADAPTER_ID,
    async start(_opts: ChannelStartOptions): Promise<void> {
      /* 无连接可建——入站经 InboundService.deliverInbound 直送 */
    },
    stop(): void {
      /* 无连接可断 */
    },
    async send(_to: Recipient, _text: string, _msgRef?: string): Promise<SendResult> {
      return { ok: true }; // 通信事实由行侧落卷，这里没有 IM 要发
    },
  };
}
