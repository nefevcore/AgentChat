// ============================================================
// ac-webui-extensions —— 第三方 UI 插件声明词汇表（纯数据面）
//
// 服务端 slot 注册表不在此包（生产链路零消费）：第三方 UI 的实际链路 =
// manifest.ui → ctx.webui.addEntry（ac-plugin-registry）→ 浏览器
// /api/ui/extensions → bridge install（浏览器侧自持 15s 超时，
// webui core/extensions/host.ts）→ SlotRegistry 注册 +
// assertDeclarableSlot 账本派生校验（ac-client-ui-settings/
// client/slotCatalog.ts——公开子集由浏览器声明账本 public 标记派生）。
//
// 本包唯一职责 = LEGACY_SLOT_CATALOG 永久别名归一目录的单源锚点：
//   · ac-plugin-core 安装期词汇校验（UI_SLOT_IDS 镜像，同源约定）；
//   · 浏览器校验面 re-export（ac-client-ui-settings/client/slotCatalog.ts
//     沿用该路径）。
// 纯库形态：零 cordis 依赖、不进 cordis.yml/TREE、无 agentchat
// plugin 标记（插件目录内置组判据——纯库不加，fail-closed）。
// ============================================================

// 纯数据面出口
export * from './slotCatalog.ts';
