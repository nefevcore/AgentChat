// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（组 section 路由到域节 / 缺省通用；
// 面板不写死键清单）。本模块的组落「入向通道」节——节声明 globalConfigSections
// 随组同居（cr-1757）。判定职位块 inbound.reception（cr-1899）独立一字段：
// 判定者 / 工具面 / 工作区 / 时区全局一份，通道清单只带入口属性。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1757）：入向通道——外部 IM 接入的域节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'inbound', label: '入向通道', order: 22, description: '外部 IM 通道接入的总开关与通道清单。' },
];

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'inbound',
    label: '入向通道',
    section: 'inbound',
    fields: [
      {
        key: 'settings.inbound.enabled',
        label: '启用入向通道',
        type: 'boolean',
        default: true,
        description: '总开关：关闭后全部外部 IM 通道停止启动（热生效）。关闭期间到达的消息按通道配置丢弃。',
      },
      {
        key: 'inbound.reception',
        label: '判定职位',
        type: 'json',
        default: {},
        description: 'JSON 对象（cr-1899 判定会话全局一条——判定者是职位不是 Agent）：agentId（判定 Agent，必填；缺席 / 不存在 / 含工作类行 → 全部通道拒启）/ tools?（判定会话工具面，缺省前台工具族）/ workspace?（判定会话挂靠工作区——手册 skill 与沙箱根跟它走）/ timezone?（判定读面时区，缺省沿 settings〔timers〕.timezone）。保存后热生效（判定者变更重校验 + 重登记，通过即切换）。通道级 receptionAgentId / receptionTools / receptionWorkspace / timezone / userIsolation 已退役（配了告警不生效）。',
      },
      {
        key: 'inbound.channels',
        label: '通道清单',
        type: 'json',
        default: [],
        description: 'JSON 数组，每项一个通道（入口属性）：id / adapter / allowFrom（白名单，空 = 全拒）/ credentialsRef / route 等。凭据一律走凭据引用（env: 前缀或凭据服务），勿在此写明文。保存后热重载。',
      },
    ],
  },
];