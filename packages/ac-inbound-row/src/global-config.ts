// ============================================================
// global-config.ts —— 全局配置声明
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（组 section 路由到域节 / 缺省通用；
// 面板不写死键清单）。本模块的组落「入向通道」节——节声明 globalConfigSections
// 随组同居。
// 形态（cr-2168）：总开关 + 判定职位四键是实例级配置键，按键声明（面板字段行
// 渲染）；通道清单 inbound.channels 是领域对象清单（每项约二十个键、嵌套路由 /
// 看护），与 llmProviders / searchProviders 同类——不按键声明，专属编辑器 =
// 前端行 ac-client-ui-inbound（清单 + 表单，经 config/set 整值写）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import——被引模块
// 须纯数据 / 纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { DEFAULT_RECEPTION_TOOLS } from './config.ts';

/** 面板落点节：入向通道——外部 IM 接入的域节（前端行在场时叶由域行派生，本声明是摘掉域行后的兜底叶） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'inbound', label: '入向通道', order: 22, description: '外部 IM 通道接入：通道清单、判定职位与总开关。' },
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
    ],
  },
  {
    id: 'inbound-reception',
    label: '判定职位',
    description: '全部通道共用的前台判定职位：外部消息先交判定 Agent 分派到会话（一个职位一份）。保存后热生效——判定者变更重校验 + 重登记，通过即切换。',
    section: 'inbound',
    fields: [
      {
        key: 'inbound.reception.agentId',
        label: '判定 Agent',
        type: 'string',
        description: '判定 Agent 的 id（必填）。缺席 / 不存在 / 低权校验不过 → 全部通道拒启。低权要求二选一：Agent 行集不含工作类行（fs-tools / shell-tools / browser / subagent 等），或在「判定工具面」显式配置不含工作类工具的清单。',
      },
      {
        key: 'inbound.reception.tools',
        label: '判定工具面',
        type: 'list',
        default: DEFAULT_RECEPTION_TOOLS,
        description: '每行一个工具名。判定会话的工具面恒为此清单（与判定 Agent 行集无关，高权 Agent 入住即受限形态）；留空 = 缺省前台工具族（dispatch_task / list_conversations / send_reply / load_skill / 读面 / 记忆 / session_digest / resolve_alert）。清单含工作类工具 = 低权豁免失效。',
      },
      {
        key: 'inbound.reception.workspace',
        label: '判定工作区',
        type: 'string',
        description: '判定会话挂靠的工作区 id：手册 skill 与沙箱允许根跟它走（换判定 Agent 不丢手册）。留空 = 不挂靠。',
      },
      {
        key: 'inbound.reception.timezone',
        label: '判定读面时区',
        type: 'string',
        description: '判定输入时间戳的格式化时区（IANA 名，如 Asia/Shanghai）。留空 = 沿通用设置的时区，再缺省 Asia/Shanghai。',
      },
    ],
  },
];
