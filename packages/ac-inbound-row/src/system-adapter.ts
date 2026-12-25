// ============================================================
// system-adapter.ts —— 系统内部源的通道适配器（cr-2015）
//
// 内部告警枢轴（ac-alerts）是「无人在场的触发源」——按架构档分界线必经判定
// （superagent-architecture：无人在场的触发源必经判定）：建成虚拟通道
// （adapter: system），告警信经 inbound 行既有入站链（白名单 / 幂等 / 配对登记 /
// 判定信带入站锚）进判定会话，由判定者 dispatch 决定哪个会话处理。
//
// 适配器契约（ac-inbound-core ChannelAdapter）里它与 webui 同形——只占位：
//   · start / stop 无连接——入站由 InboundService.deliverSystem 直送 onInbound
//     （不经过本适配器的 onMessage 回调）
//   · 无 send：出口按通道配置（缺省 none——出向只落判定会话通信卷；要通知到 IM 配
//     egress: { channel, openid }）
// 与 cr-1984 形态的差别：告警不再直投独立判定会话、不写 [系统状态] 注入——判定者
// 与 IM / WebUI 源同一会话、同一套分派闸面。
// ============================================================
import type { ChannelAdapter, ChannelStartOptions } from 'ac-inbound-core';

/** system 适配器的通道 id（config.json inbound.channels[].adapter 的取值） */
export const SYSTEM_ADAPTER_ID = 'system';

/** 系统源的 openid 词（配对条目 source.openid / 白名单缺省成员）——入口封闭：只有宿主内部源会从它进来 */
export const SYSTEM_SENDER_ID = 'system';

export function createSystemAdapter(): ChannelAdapter {
  return {
    id: SYSTEM_ADAPTER_ID,
    async start(_opts: ChannelStartOptions): Promise<void> {
      /* 无连接可建——入站经 InboundService.deliverSystem 直送 */
    },
    stop(): void {
      /* 无连接可断 */
    },
  };
}
