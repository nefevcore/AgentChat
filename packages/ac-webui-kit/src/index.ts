// ============================================================
// webui-kit/src/index.ts —— @agentchat/webui-kit 出口
//
// 目录分层（与 L 层对应）：
//   base/     L0 设计令牌 tokens/row/badge/dropdown 四 css + L1 原语与标准件
//             （Icon/Button/Avatar/Modal + 表单件 + 结构件；cr-327 死件清理后
//             无 Dropdown/Label/PickTag——配方在 css，容器件零消费不设）
//   feedback/ 语义反馈 FeedbackNotice + 全局 Toast（toast.ts 单例 + ToastHost 渲染半件）
//   star/     L2 组合件 StarAvatar（StarCard/PulseTrace cr-116 判零消费、cr-327 补执行）
//   icons/    图标族 ThoughtIcon（涟漪）+ icons.ts 注册表（ThinkingIcon 住注册表
//             chain 名内部消费——cr-1338 头部开关退役后无独立导出面；注册表
//             不进本入口，见尾注）
//   根级      纯函数 format.ts / starColor.ts
//
// 风格规范与逐组件对照表：.dsh/skills/agentchat-dev/references/webui-style.md
// ============================================================

export { default as Icon } from './base/Icon.vue';
export { default as Button } from './base/Button.vue';
export { default as Chip } from './base/Chip.vue';
export { default as IconAction } from './base/IconAction.vue';
export { default as Progress } from './base/Progress.vue';
export { default as Breadcrumb } from './base/Breadcrumb.vue';
export { default as ConfirmBody } from './base/ConfirmBody.vue';
export { default as Select } from './base/Select.vue';
export { default as DatePicker } from './base/DatePicker.vue';
export { default as Input } from './base/Input.vue';
export { default as Textarea } from './base/Textarea.vue';
export { default as Checkbox } from './base/Checkbox.vue';
export { default as Slider } from './base/Slider.vue';
export { default as FieldRow } from './base/FieldRow.vue';
export { default as FieldGroup } from './base/FieldGroup.vue';
export { default as SearchInput } from './base/SearchInput.vue';
export { default as PasswordInput } from './base/PasswordInput.vue';
export { default as OptionRow } from './base/OptionRow.vue';
export { default as Segmented } from './base/Segmented.vue';
export { default as Tabs } from './base/Tabs.vue';
export { default as DocTabs } from './base/DocTabs.vue';
export { default as BusyRing } from './base/BusyRing.vue';
// CardFrame（cr-765 批次A，cr-955 收口）：icon/tone/canExpand/controls 契约扩展
export { default as CardFrame } from './base/CardFrame.vue';
// 折叠行 label / 展开体两原语（cr-1985）：CardFrame 与链栏 / 工具卡 / 思考行同配方收口
export { default as CollapseLabel } from './base/CollapseLabel.vue';
export { default as CollapseBody } from './base/CollapseBody.vue';
// 基准卡（cr-765 批次A §1.3）：纯展示内容渲染体——kit 两个无 markdown 依赖
//（JsonCard 已删：测试反馈 #5——树状展开效果一般且数组不可点，兜底分支改
//  CodeCard json 高亮直渲，renderer 侧单源）
export { default as RawCard } from './base/RawCard.vue';
export { default as DockCard } from './base/DockCard.vue';
export { default as Avatar } from './base/Avatar.vue';
export { default as Modal } from './base/Modal.vue';
export { default as Sheet } from './base/Sheet.vue';
export { default as PullToRefresh } from './base/PullToRefresh.vue';
export { default as StatusDot } from './base/StatusDot.vue';
export { default as Tooltip } from './base/Tooltip.vue';

export { default as FeedbackNotice } from './feedback/FeedbackNotice.vue';
export { default as ToastHost } from './feedback/ToastHost.vue';
export {
  toast, toastOk, toastError, toastWarn, toastBusy,
  dismissToast, pauseToast, resumeToast, toasts,
  type ToastTone, type ToastOptions, type ToastItem,
} from './feedback/toast.ts';

export { default as StarAvatar } from './star/StarAvatar.vue';
// ThoughtIcon（涟漪）：思考行图标位专用——与 ThinkingIcon（chain 名经
// icons.ts 注册表消费，cr-1338 起不独立导出）分工见该文件头注
//（cr-327 曾误判重复归并，cr-333 恢复）
export { default as ThoughtIcon } from './icons/ThoughtIcon.vue';

// icons/icons.ts（iconMap/resolveIcon）不进本入口：~icons/* 是 unplugin-icons
// 虚拟模块，仅 webui/vite 工具链有类型源；根 tsc 经包入口跟进会把
// icons.ts 拉进无该虚拟模块的程序（M29 P0-2 实录）。零外部消费者，
// Icon.vue 内部相对引用。

// ---- 纯函数工具（M28 P3 自域行下沉——跨域消费面经 kit 直连） ----
export { formatFileSize, formatDurationMs, formatRelativeTime } from './format.ts';
export { starColor, type ThemeMode } from './starColor.ts';
// Teleport 浮层定位（Select/DatePicker 内部消费；跨包弹层如 OpenWithButton 经此直连）
export { hostZIndex } from './base/float.ts';
// 锚定菜单定位组合式（cr-1540：头部动作件等「触发器 + Teleport 菜单」形态的统一定位）
export { useAnchoredMenu, type AnchoredMenuOptions } from './base/useAnchoredMenu.ts';
// 点外关闭 + 弹层互斥组合式（cr-1859：头部 chip / Token 面板 / 更多菜单等「触发器 + 弹层」
// 形态的统一点外关闭——捕获阶段监听绕过 @click.stop，模块级登记开新即关旧）
export { useClickOutside } from './base/useClickOutside.ts';
// 右键菜单定位组合式（cr-1869：指针落点锚定——视口夹紧 / 滚动·resize·ESC 即关；
// 与 useAnchoredMenu 同一套 Teleport+fixed 约束，锚点从触发器 rect 换成 contextmenu 落点）
export { useContextMenu, type ContextMenuOptions } from './base/useContextMenu.ts';

export { installAutoHideScrollbars } from './base/autoHideScrollbar.ts';
