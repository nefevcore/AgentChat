// cr-1642 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。视图模型与数据面供别包消费（如设置页摘要 / 会话头胶囊）。
export * from './quotaApi.ts';
