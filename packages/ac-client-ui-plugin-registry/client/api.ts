// cr-1642 共享面声明（webui-channel-split §3）：本包愿意被别包/壳引用的模块。
// 跨包唯一入口 = package.json exports["./client/api"] → 本文件；加项 = 扩公开面，
// 删项 = 破坏性（须按版本走）。本文件是【提供方声明】，可手改。
// cr-1682：ExtToolsPane（Agent 编辑器「插件配置」页签）退役——Agent 装配改经
// 基座装配视图（BaseAssemblyHost 树上的 Agent 子节点）；公开面改为导出基座
// 装配纯函数模型（行分类 / 值格式化——壳与其他域可复用）。
export { categoryOf, CATEGORY_LABELS, CATEGORY_ICONS, fmtVal } from './baseAssemblyModel.ts';
