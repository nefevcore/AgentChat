// ============================================================
// webui-kit/src/icons/icons.ts —— 图标集中注册表
// 使用 unplugin-icons 自动导入（~icons/lucide/xxx）
// 新增图标：在 iconMap 加一行即可，组件统一 <Icon name="..." />
// ============================================================

import type { Component } from 'vue';

// lucide 图标（https://lucide.dev）
import IconMessageCircle from '~icons/lucide/message-circle';
import IconUsers from '~icons/lucide/users';
import IconFolder from '~icons/lucide/folder';
import IconColumns2 from '~icons/lucide/columns-2';
import IconPanelLeftClose from '~icons/lucide/panel-left-close';
import IconPanelLeftOpen from '~icons/lucide/panel-left-open';
import IconActivity from '~icons/lucide/activity';
import IconSettings from '~icons/lucide/settings';
import IconMoreHorizontal from '~icons/lucide/more-horizontal';
import IconSearch from '~icons/lucide/search';
import IconPlus from '~icons/lucide/plus';
import IconSend from '~icons/lucide/send';
import IconPaperclip from '~icons/lucide/paperclip';
import IconSparkles from '~icons/lucide/sparkles';
import IconCopy from '~icons/lucide/copy';
import IconPencil from '~icons/lucide/pencil';
import IconTrash from '~icons/lucide/trash';
import IconRefresh from '~icons/lucide/refresh-cw';
import IconTerminal from '~icons/lucide/terminal';
import IconFile from '~icons/lucide/file';
import IconFileText from '~icons/lucide/file-text';
import IconCode from '~icons/lucide/code';
import IconDownload from '~icons/lucide/download';
import IconCalendar from '~icons/lucide/calendar';
import IconChevronDown from '~icons/lucide/chevron-down';
import IconChevronUp from '~icons/lucide/chevron-up';
import IconChevronLeft from '~icons/lucide/chevron-left';
import IconChevronRight from '~icons/lucide/chevron-right';
import IconArrowLeft from '~icons/lucide/arrow-left';
import IconArrowRight from '~icons/lucide/arrow-right';
import IconArrowUp from '~icons/lucide/arrow-up';
import IconMousePointerClick from '~icons/lucide/mouse-pointer-click';
import IconKeyboard from '~icons/lucide/keyboard';
import IconCornerDownLeft from '~icons/lucide/corner-down-left';
// 前台（reception）象形：铃铛 = 活动栏入口 / 空态；票根 = 票叶；
// 收件盘 = 入站消息卡；扩音器 = 运营者介入；右下折角 = 多派活钻取
import IconBell from '~icons/lucide/bell';
import IconTicket from '~icons/lucide/ticket';
import IconInbox from '~icons/lucide/inbox';
import IconMegaphone from '~icons/lucide/megaphone';
import IconCornerDownRight from '~icons/lucide/corner-down-right';
import IconGlobe from '~icons/lucide/globe';
import IconCheck from '~icons/lucide/check';
import IconPlay from '~icons/lucide/play';
import IconSettings2 from '~icons/lucide/settings-2';
import IconX from '~icons/lucide/x';
import IconSun from '~icons/lucide/sun';
import IconMoon from '~icons/lucide/moon';
import IconAlertCircle from '~icons/lucide/alert-circle';
import IconCheckCircle from '~icons/lucide/check-circle';
import IconClock from '~icons/lucide/clock';
import IconZap from '~icons/lucide/zap';
import IconStop from '~icons/lucide/octagon';
import IconPause from '~icons/lucide/pause';
import IconLink from '~icons/lucide/link';
import IconBan from '~icons/lucide/ban';
import IconRotateCcw from '~icons/lucide/rotate-ccw';
import IconExternalLink from '~icons/lucide/external-link';
import IconBookOpen from '~icons/lucide/book-open';
import IconStar from '~icons/lucide/star';
import IconInfo from '~icons/lucide/info';
import IconWrench from '~icons/lucide/wrench';
import IconGitBranch from '~icons/lucide/git-branch';
import IconImage from '~icons/lucide/image';
import IconFileJson from '~icons/lucide/file-json';
import IconFileArchive from '~icons/lucide/file-archive';
import IconCpu from '~icons/lucide/cpu';
import IconLock from '~icons/lucide/lock';
import IconFolderPlus from '~icons/lucide/folder-plus';
import IconFolderOpen from '~icons/lucide/folder-open';
import IconBot from '~icons/lucide/bot';
import IconTarget from '~icons/lucide/target';
import IconLoaderCircle from '~icons/lucide/loader-circle';
// 工具图标集（utils/toolIcon.ts 引用）——按工具语义分配特有象形
import IconFilePen from '~icons/lucide/file-pen';
import IconFileDiff from '~icons/lucide/file-diff';
import IconFileSearch from '~icons/lucide/file-search';
import IconFolderSearch from '~icons/lucide/folder-search';
import IconCalculator from '~icons/lucide/calculator';
import IconHelpCircle from '~icons/lucide/help-circle';
import IconTimer from '~icons/lucide/timer';
import IconClipboardList from '~icons/lucide/clipboard-list';
import IconIdCard from '~icons/lucide/id-card';
import IconUserCog from '~icons/lucide/user-cog';
import IconHistory from '~icons/lucide/history';
import IconMessagesSquare from '~icons/lucide/messages-square';
import IconMonitor from '~icons/lucide/monitor';
// 端「面」开关象形（MobileMoreSheet「切换到手机界面」；桌面面复用 monitor）
import IconSmartphone from '~icons/lucide/smartphone';
import IconSquareTerminal from '~icons/lucide/square-terminal';
import IconUsersRound from '~icons/lucide/users-round';
import IconFolderTree from '~icons/lucide/folder-tree';
import IconEdit3 from '~icons/lucide/edit-3';
// 工作区树文件类型图标集（WorkspaceTreeNode getFileIcon 引用）——按文件语义分配象形
import IconFileAudio from '~icons/lucide/file-audio';
import IconFilm from '~icons/lucide/film';
import IconFileSpreadsheet from '~icons/lucide/file-spreadsheet';
import IconPresentation from '~icons/lucide/presentation';
import IconFileCog from '~icons/lucide/file-cog';
import IconFileLock from '~icons/lucide/file-lock';
import IconBinary from '~icons/lucide/binary';
import IconDatabase from '~icons/lucide/database';
import IconType from '~icons/lucide/type';
// 安全/提权象形（ChatInput 快捷提权按钮等）
import IconShield from '~icons/lucide/shield';
import IconShieldHalf from '~icons/lucide/shield-half';
import IconShieldOff from '~icons/lucide/shield-off';
// 自动换行象形（文件预览代码视图 wrap 开关）
import IconWrapText from '~icons/lucide/wrap-text';
// 用量统计象形（aux usage 选区 rail 按钮）
import IconChartPie from '~icons/lucide/chart-pie';
// 定时任务象形（aux timers 选区 rail 按钮）
import IconAlarmClock from '~icons/lucide/alarm-clock';
// 模型额度象形（aux quota 选区 rail 按钮）
import IconGauge from '~icons/lucide/gauge';
// System Prompt 象形（会话头按钮 + aux prompt 选区 rail——两入口统一；
// 卷轴文书 = 行为准则/设定的经典隐喻，与 file-* 文件族拉开区分）
import IconScrollText from '~icons/lucide/scroll-text';
// run_code 程序卡象形（工具图标集引用）：花括号 = 代码块的本体象形，
// 与 file-code（文件代码）/terminal（命令）语义区分——run_code 是
// 「模型写程序编排工具」的容器，不是文件也不是命令
import IconBraces from '~icons/lucide/braces';
// 运行矩阵象形（RunTrackingPanel 运行矩阵入口）：九宫格 = N×N 会话热力
// 矩阵的本体象形，与 rail「运行跟踪」的 activity（心电图=监控）拉开区分
import IconGrid3x3 from '~icons/lucide/grid-3x3';
// 实验性菜单/browser 工具卡象形（ChatInput 实验性按钮/ToolResultBrowser 动作元信息）
import IconFlaskConical from '~icons/lucide/flask-conical';
// 插件库页头 / 包卡象形（设置 · 插件库 发现 / 已安装 / 待审）
import IconStore from '~icons/lucide/store';
import IconPackage from '~icons/lucide/package';
import IconLayers from '~icons/lucide/layers';
import IconPuzzle from '~icons/lucide/puzzle';
import IconCircleDot from '~icons/lucide/circle-dot';
import IconEye from '~icons/lucide/eye';
import IconList from '~icons/lucide/list';
import IconMousePointer2 from '~icons/lucide/mouse-pointer-2';
import IconArrowDown from '~icons/lucide/arrow-down';
import IconAppWindow from '~icons/lucide/app-window';
import IconMaximize2 from '~icons/lucide/maximize-2';
// 辅助侧边栏占满 / 还原 / 收起象形（AuxActivityBar 区域动作簇）：
// maximize-2 / minimize-2 一对 = 占满 ⇄ 还原；panel-right-close = 收起右侧列
import IconMinimize2 from '~icons/lucide/minimize-2';
import IconPanelRightClose from '~icons/lucide/panel-right-close';
// 图片查看器（ac-client-ui-workspace ImageViewer）：放大 / 缩小 / 右旋 /
// 适应窗口——左旋复用 rotate-ccw；maximize（单 maximize）= 适应窗口象形
import IconZoomIn from '~icons/lucide/zoom-in';
import IconZoomOut from '~icons/lucide/zoom-out';
import IconRotateCw from '~icons/lucide/rotate-cw';
import IconMaximize from '~icons/lucide/maximize';
import IconCircle from '~icons/lucide/circle';
// 问答卡选项空框（AskCard 选项行）
import IconSquare from '~icons/lucide/square';
// 会话空态气泡（TranscriptList 空态）
import IconMessageSquare from '~icons/lucide/message-square';
// 检查更新象形（ActivityBar 更多菜单 + MobileMoreSheet 常用项）：
// 盾形勾选 = 「待确认的版本信息」（不用 refresh-cw——与「刷新」语义混用）
import IconBadgeCheck from '~icons/lucide/badge-check';
// subagent 工具卡 spawn 头图：引线分享 = 任务分发象形
import IconShare from '~icons/lucide/share';

// 厂商品牌 logo（simple-icons 集，模型菜单 provider 图标）——
// 单色 path 由 currentColor 染色，色值随消费方（菜单里 text-3 同语言）
import IconSiOpenai from '~icons/simple-icons/openai';
import IconSiAnthropic from '~icons/simple-icons/anthropic';
import IconSiAws from '~icons/simple-icons/amazonwebservices';
import IconSiAzure from '~icons/simple-icons/microsoftazure';
import IconSiDeepseek from '~icons/simple-icons/deepseek';
import IconSiGemini from '~icons/simple-icons/googlegemini';
import IconSiGithubCopilot from '~icons/simple-icons/githubcopilot';
import IconSiHuggingface from '~icons/simple-icons/huggingface';
import IconSiMinimax from '~icons/simple-icons/minimax';
import IconSiMistral from '~icons/simple-icons/mistralai';
import IconSiMoonshot from '~icons/simple-icons/moonshotai';
import IconSiNvidia from '~icons/simple-icons/nvidia';
import IconSiOpencode from '~icons/simple-icons/opencode';
import IconSiOpenrouter from '~icons/simple-icons/openrouter';
import IconSiVercel from '~icons/simple-icons/vercel';
import IconSiXiaomi from '~icons/simple-icons/xiaomi';
import IconSiKimi from '~icons/simple-icons/kimi';
import IconSiQwen from '~icons/simple-icons/qwen';
import IconSiX from '~icons/simple-icons/x';

import IconThinkingIcon from './ThinkingIcon.vue';
import IconThoughtIcon from './ThoughtIcon.vue';
import IconZai from './ZaiIcon.vue';

/** 图标注册表：name → 组件 */
export const iconMap: Record<string, Component> = {
  'message-circle': IconMessageCircle,
  users: IconUsers,
  folder: IconFolder,
  activity: IconActivity,
  settings: IconSettings,
  'more-horizontal': IconMoreHorizontal,
  search: IconSearch,
  plus: IconPlus,
  send: IconSend,
  paperclip: IconPaperclip,
  sparkles: IconSparkles,
  copy: IconCopy,
  pencil: IconPencil,
  trash: IconTrash,
  'refresh-cw': IconRefresh,
  terminal: IconTerminal,
  file: IconFile,
  'file-text': IconFileText,
  code: IconCode,
  download: IconDownload,
  calendar: IconCalendar,
  'chevron-down': IconChevronDown,
  'chevron-up': IconChevronUp,
  'chevron-left': IconChevronLeft,
  'chevron-right': IconChevronRight,
  'arrow-left': IconArrowLeft,
  'arrow-right': IconArrowRight,
  'arrow-up': IconArrowUp,
  'mouse-pointer-click': IconMousePointerClick,
  keyboard: IconKeyboard,
  'corner-down-left': IconCornerDownLeft,
  'corner-down-right': IconCornerDownRight, // 多派活票钻取（前台树）
  bell: IconBell,
  ticket: IconTicket,
  inbox: IconInbox,
  megaphone: IconMegaphone,
  globe: IconGlobe,
  check: IconCheck,
  play: IconPlay,
  'settings-2': IconSettings2,
  x: IconX,
  sun: IconSun,
  moon: IconMoon,
  'alert-circle': IconAlertCircle,
  'check-circle': IconCheckCircle,
  clock: IconClock,
  zap: IconZap,
  stop: IconStop,
  pause: IconPause,
  link: IconLink,
  ban: IconBan,
  'rotate-ccw': IconRotateCcw,
  'rotate-cw': IconRotateCw,
  'zoom-in': IconZoomIn,
  'zoom-out': IconZoomOut,
  maximize: IconMaximize,
  'external-link': IconExternalLink,
  'book-open': IconBookOpen,
  'columns-2': IconColumns2, // 单栏 / 双栏对照切换
  'panel-left-close': IconPanelLeftClose, // 收起左侧列（文件编辑面板版本列表）
  'panel-left-open': IconPanelLeftOpen, // 展开左侧列（同上）
  star: IconStar,
  info: IconInfo,
  wrench: IconWrench,
  'git-branch': IconGitBranch,
  image: IconImage,
  'file-json': IconFileJson,
  'file-archive': IconFileArchive,
  cpu: IconCpu,
  lock: IconLock,
  'folder-plus': IconFolderPlus,
  'folder-open': IconFolderOpen,
  bot: IconBot,
  target: IconTarget,
  'loader-circle': IconLoaderCircle,
  // 工具图标集（utils/toolIcon.ts 引用）
  'file-pen': IconFilePen,
  'file-diff': IconFileDiff,
  'file-search': IconFileSearch,
  'folder-search': IconFolderSearch,
  calculator: IconCalculator,
  'help-circle': IconHelpCircle,
  timer: IconTimer,
  'clipboard-list': IconClipboardList,
  'id-card': IconIdCard,
  'user-cog': IconUserCog,
  history: IconHistory,
  'messages-square': IconMessagesSquare,
  monitor: IconMonitor,
  'square-terminal': IconSquareTerminal,
  'users-round': IconUsersRound,
  'folder-tree': IconFolderTree,
  // 独立会话活动栏钮（ac-client-ui-singles）——lucide edit-3
  'edit-3': IconEdit3,
  // 工作区树文件类型图标集（WorkspaceTreeNode getFileIcon 引用）
  'file-audio': IconFileAudio,
  film: IconFilm,
  'file-spreadsheet': IconFileSpreadsheet,
  presentation: IconPresentation,
  'file-cog': IconFileCog,
  'file-lock': IconFileLock,
  binary: IconBinary,
  database: IconDatabase,
  type: IconType,
  // 安全/提权象形（ChatInput 快捷提权按钮等）
  shield: IconShield,
  'shield-half': IconShieldHalf,
  'shield-off': IconShieldOff,
  // 自动换行象形（文件预览代码视图 wrap 开关）
  'wrap-text': IconWrapText,
  // 用量统计象形（aux usage 选区 rail 按钮）
  'chart-pie': IconChartPie,
  // 定时任务象形（aux timers 选区 rail 按钮）
  'alarm-clock': IconAlarmClock,
  // 模型额度象形（aux quota 选区 rail 按钮）
  'gauge': IconGauge,
  // System Prompt 象形（会话头按钮 + aux prompt 选区 rail）
  'scroll-text': IconScrollText,
  // run_code 程序卡象形（toolIcon.ts 引用）
  braces: IconBraces,
  // 运行矩阵象形（RunTrackingPanel 运行矩阵入口）
  'grid-3x3': IconGrid3x3,
  // 实验性菜单/browser 工具卡象形（ChatInput 实验性按钮/ToolResultBrowser）
  'flask-conical': IconFlaskConical,
  puzzle: IconPuzzle,
  // 插件库页头 / 包卡象形（见顶部 import 注释）
  store: IconStore,
  package: IconPackage,
  'circle-dot': IconCircleDot,
  eye: IconEye,
  list: IconList,
  'mouse-pointer-2': IconMousePointer2,
  'arrow-down': IconArrowDown,
  'app-window': IconAppWindow,
  'maximize-2': IconMaximize2,
  'minimize-2': IconMinimize2, // 还原（占满态的逆动作）
  'panel-right-close': IconPanelRightClose, // 收起右侧列（辅助侧边栏收起）
  circle: IconCircle,
  square: IconSquare,
  'message-square': IconMessageSquare,
  // 检查更新象形（见顶部 import 注释）
  'badge-check': IconBadgeCheck,
  // 端「面」开关象形（见顶部 import 注释）
  smartphone: IconSmartphone,
  // 组成透视象形（System Prompt 面板段清单开关）
  layers: IconLayers,
  // subagent spawn 卡头图（见顶部 import 注释）
  share: IconShare,
  // 自绘专属象形（两图分工系设计意图，非重复）：
  // 'chain' = 思维链脑电波节点链（TurnDisplayItem 链栏——整链「思考过程」）；
  // 'thought' = 思考涟漪（AssistantMessage 思考行——单步「已思考」，
  //   中心焦点 + 扩散弧 = 单个思考的展开，见 ThoughtIcon.vue 头注）。
  // hover 时均由 chevron 接管。
  chain: IconThinkingIcon,
  thought: IconThoughtIcon,
  // 厂商品牌 logo（simple-icons）：si- 前缀防与 lucide 撞名。
  // 消费：模型菜单 provider 图标（poolApi providerIconOf 映射，未命中回退 cpu）
  'si-openai': IconSiOpenai,
  'si-anthropic': IconSiAnthropic,
  'si-aws': IconSiAws,
  'si-azure': IconSiAzure,
  'si-deepseek': IconSiDeepseek,
  'si-gemini': IconSiGemini,
  'si-github-copilot': IconSiGithubCopilot,
  'si-huggingface': IconSiHuggingface,
  'si-minimax': IconSiMinimax,
  'si-mistral': IconSiMistral,
  'si-moonshot': IconSiMoonshot,
  'si-nvidia': IconSiNvidia,
  'si-opencode': IconSiOpencode,
  'si-openrouter': IconSiOpenrouter,
  'si-vercel': IconSiVercel,
  'si-xiaomi': IconSiXiaomi,
  'si-kimi': IconSiKimi,
  'si-qwen': IconSiQwen,
  'si-x': IconSiX,
  // 智谱品牌（simple-icons 未收录，ZaiIcon.vue 自绘——cdn.bigmodel.cn logo.svg）
  'si-zai': IconZai,
};

/** 未注册图标的兜底 */
export const fallbackIcon = IconInfo;

export function resolveIcon(name: string): Component {
  return iconMap[name] ?? fallbackIcon;
}
