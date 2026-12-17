// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1798 2026-12-17）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「浏览器」节（scope=global，节声明随组同居——cr-1757）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量（被引模块须纯数据 / 纯库）；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { BROWSER_SETTINGS_UNIT, CONNECTION_MODES, DEFAULT_CONNECTION_MODE } from './defaults.ts';

/**
 * 面板落点节（cr-1798）：「浏览器」——能力与行为区（缺省分区），order 18 落在
 * 技能 17 与协作与委派 19 之间（cr-1771：新节避开同区已占用的 order）。通用节
 * 只留跨域项（落点分布锁 declared-field-write.test.ts ②），连接模式是浏览器域参数。
 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'browser', label: '浏览器', order: 18, description: 'browser 工具的连接模式与外接端点——Agent 设置「行配置」分区可按 Agent 覆盖，此处是全局默认层。' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: BROWSER_SETTINGS_UNIT,
    label: '浏览器',
    section: 'browser',
    description: 'browser 工具如何连上浏览器——决定 Agent 能否带着登录态操作网页、是否在后台运行。取值序：本 Agent 覆盖 > 全局默认 > 行缺省（标准）。',
    fields: [
      {
        name: 'mode',
        label: '连接模式',
        type: 'string',
        enum: [...CONNECTION_MODES],
        enumLabels: {
          launch: '标准（缺省：后台运行，登录态持久 profile login-<agentId>/）',
          endpoint: '外接浏览器（连接已开调试端口的浏览器）',
        },
        default: DEFAULT_CONNECTION_MODE,
        description: '标准模式下登录态持久住 browser-profile/login-<agentId>/（跨会话、跨重启复用，直到站点要求重新登录）：Agent 需要登录时经 login 动作打开有界面窗口请你登录，之后回后台运行；一旦有登录态，Agent 的操作即以该身份进行（inject 层级下尤其如此）。外接模式连接你自己开着调试端口的浏览器。设置在下次浏览器启动时生效。',
        agentDescription: '对本 Agent 的全部会话生效。登录态按 Agent 隔离——别的 Agent 拿不到这份 profile。设置在下次浏览器启动时生效。',
      },
      {
        name: 'headless',
        label: '后台运行',
        type: 'boolean',
        description: '浏览器窗口不显示、在后台运行（缺省开）。关闭 = 调试时看着 Agent 操作（login 动作不受此项约束，恒有界面）。外接模式下无意义。设置在下次浏览器启动时生效。',
        agentDescription: '对本 Agent 的全部会话生效。缺省后台运行；关闭后可看到 Agent 的操作过程（登录态不受影响）。设置在下次浏览器启动时生效。',
      },
      {
        name: 'endpoint',
        label: '外接浏览器地址',
        type: 'string',
        description: '外接模式的浏览器级 ws 地址（取自该浏览器 /json/version 的 webSocketDebuggerUrl，如 ws://127.0.0.1:9222/devtools/browser/<id>）。浏览器需以 --remote-debugging-port 与自定义 --user-data-dir 启动（Chrome 136+ 默认目录静默忽略调试端口）。留空 = 未设置。',
        pattern: '^wss?://\\S+$',
      },
    ],
  },
];
