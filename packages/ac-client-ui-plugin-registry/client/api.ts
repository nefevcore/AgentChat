// 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是【提供方声明】，可手改。
// 公开面 = 基座装配纯函数模型（行分类 / 值格式化——壳与其他域可复用）；Agent 装配
// 走基座装配视图（BaseAssemblyHost 树上的 Agent 子节点）。
export { categoryOf, CATEGORY_LABELS, CATEGORY_ICONS, fmtVal } from './baseAssemblyModel.ts';
