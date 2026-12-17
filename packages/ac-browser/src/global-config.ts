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
    description: 'browser 工具如何连上浏览器——决定 Agent 能否带着登录态操作网页、是否在后台运行。取值序：本 Agent 覆盖 > 全局默认 > 行缺省（一次性）。',
    fields: [
      {
        name: 'mode',
        label: '连接模式',
        type: 'string',
        enum: [...CONNECTION_MODES],
        enumLabels: {
          launch: '一次性（缺省：每次全新 profile，关闭即销毁）',
          profile: '持久登录 profile（有界面窗口，登录一次长期复用）',
          endpoint: '外接浏览器（连接已开调试端口的浏览器）',
        },
        default: DEFAULT_CONNECTION_MODE,
        description: '持久登录 / 外接模式下浏览器携带登录态，Agent 的操作即以该登录身份进行（inject 层级下尤其如此）——请只对信任的 Agent 显式开启。设置在下次浏览器启动时生效（close 或空闲回收后）。',
        agentDescription: '对本 Agent 的全部会话生效。持久登录 profile 的数据住数据根 browser-profile/login-<agentId>/；外接模式只收自己开的标签页、不关闭你的浏览器。设置在下次浏览器启动时生效（close 或空闲回收后）。',
      },
      {
        name: 'headless',
        label: '后台运行',
        type: 'boolean',
        description: '浏览器窗口不显示、在后台运行。持久登录模式下典型用法：先在有界面窗口登录目标站点，再打开此项——之后 Agent 带着登录态在后台操作，不弹窗打扰。留空 = 按模式缺省（持久登录有界面，其余无界面）；外接模式下无意义（浏览器由你保持打开）。设置在下次浏览器启动时生效（close 或空闲回收后）。若后台运行时页面要求重新登录：暂时关闭此项、在窗口里登录后关回。',
        agentDescription: '对本 Agent 的全部会话生效。打开后 Agent 的浏览器调用不再弹窗（登录态仍住 browser-profile/login-<agentId>/，不受影响）。设置在下次浏览器启动时生效。',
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
