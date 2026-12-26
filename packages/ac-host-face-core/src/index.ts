// ============================================================
// ac-host-face-core —— 宿主能力面契约纯库
//
// 零 cordis 依赖：宿主行与壳 client 行共同消费的协议词汇 + client 实现。
// server 侧监听复用 ac-envelope-core listenIpc（每帧处理即回，无并发分发
// 需求）。契约内容 = 宿主注册面聚合 + 壳侧契约缓存——本包不承载
// 工具 / 段常量（由宿主贡献行自报）。
// ============================================================
export const name = 'ac-host-face-core';

export * from './contract.ts';
export { HostFaceClient } from './client.ts';
export { SlotArbiter } from './slot-arbiter.ts';
