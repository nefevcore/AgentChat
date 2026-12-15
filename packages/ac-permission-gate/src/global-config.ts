// ============================================================
// global-config.ts —— 审批单元字段声明（cr-1684 2026-12-10 立模块；cr-1760 改 agentConfig 驱动）
//
// settings['permission-gate'].onAsk 一个单元键住两个层（Agent 差异层 agents/<id>/
// permission-gate.json / 全局默认层 config.json settings['permission-gate']）——同一份
// 字段声明服务两个 scope（cr-1759 两层同值域后分叉消解）：本模块导出 agentConfig
//（Agent 设置「默认会话设置 → 工具审批」行按 scope=agent 渲染——「跟随全局」= 键
// 缺席），聚合器据其派生一份全局组并入 groups（设置面板「权限审批」节 scope=global
// 渲染——此前手写的 globalConfig 组退役）。
//
// 节声明随组同居（cr-1757——自「通用」节拆出；cr-1690 曾按字段路由到「默认会话
// 设置」节、cr-1694 迁回、cr-1698 退役字段级路由——该节只有新会话初值「工具审批」
// 行，实例级项不与之并列）。

// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1757）：权限审批——工具审批全局兜底的域节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'permission', label: '权限审批', order: 14, description: '工具需审批时的全局兜底——会话级 approval 与 Agent 级审批设置优先于此；新会话的初始档位另见「默认会话设置」。' },
];

/** 全局层设置单元名（settings 域键——历史键不带 ac- 前缀；veto 归因文案同词） */
export const PERMISSION_GATE_UNIT = 'permission-gate';

/** 全权档词（与会话键 approval 同词：会话层 cr-1261 首创，全局层 cr-1688 / Agent 层 cr-1759 开放） */
export const ON_ASK_FULL_VALUE = 'allow-full';

/**
 * 持久两层 onAsk 值域（四档）：allow = 沙箱内自动放行 / allow-full = 全权
 * 放行 / ask / deny。声明序同会话档位下拉（沙箱档在前、全权档紧随，cr-1686）。全局层
 * cr-1688 开放 full 档（推翻 cr-1261「持久层无 full 档」的全局层部分）；
 * Agent 层（agents/<id>/permission-gate.json）cr-1759 并入同值域——分叉
 * 消解，门侧归一函数并源（unitOnAsk）。本组声明的是全局层写口；Agent 层
 * 编辑面（Agent 设置「工具审批」行）词面与之同源。
 */
export const ON_ASK_VALUES = ['allow', ON_ASK_FULL_VALUE, 'ask', 'deny'] as const;

/** 四层设置链均未配置时的终值（决策序第四层，cr-1256——问人；无人桶由 fail-closed 格承担） */
export const DEFAULT_ON_ASK = 'ask';

/** onAsk 说明——两个 scope 共用一份字段说明，差异（谁压过谁 / 对谁生效）在尾部按 scope 分述 */
const ON_ASK_DESCRIPTION = {
  global: '工具自评需审批、且会话键与 Agent 设置均未配置时的全局兜底：allow = 沙箱内自动放行（免弹卡，保留沙箱检查）；allow-full = 全权放行（免弹卡且越过沙箱——含沙箱外路径与机密文件；对未单独配置审批单元的全体 Agent 生效，含自会话 / Agent 间 / 群成员流等无人会话，慎用）；ask = 弹审批卡问人（无人会话 fail-closed 拒绝）；deny = 直接拒绝。会话级 approval 与 Agent 设置优先于本项（新会话的初始 approval 档位在「默认会话设置 → 工具审批」另设）；委派子任务只认发起会话的 approval、不继承本项；修改后对现有会话同样即时生效。防自杀、授权工件与控制面写等恒拦闸不随全权放行跳过。',
  agent: '需审批的调用对本 Agent 的处置（审批链第二层：会话键 > 本项 > 全局层 > 缺省 ask）：allow = 沙箱内自动放行（免弹卡，保留沙箱检查）；allow-full = 全权放行（免弹卡且越过沙箱——对本 Agent 的全部会话生效，含自会话 / Agent 间 / 群成员流等无人会话，慎用）；ask = 弹审批卡问人（无人会话问不出即拒绝）；deny = 直接拒绝。会话的「工具审批」压过本项；委派子任务只认发起会话的 approval、不继承本项；修改后对现有会话同样即时生效。防自杀、授权工件等恒拦闸照拦。',
};

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: PERMISSION_GATE_UNIT,
    label: '权限审批',
    section: 'permission',
    fields: [
      {
        name: 'onAsk',
        label: '工具需审批时的处置',
        type: 'string',
        enum: [...ON_ASK_VALUES],
        // 面板文案与会话档位同词根（allow ≡ 会话 allow-sandbox）——值词不变，只补可读
        // 文案（cr-1686 / cr-1688）；候选短文案受下拉宽度约束，细则在 description
        enumLabels: { allow: '沙箱内自动放行', [ON_ASK_FULL_VALUE]: '全权放行（慎用）', ask: '每次询问', deny: '一律拒绝' },
        default: DEFAULT_ON_ASK,
        description: ON_ASK_DESCRIPTION.global,
        /** Agent scope 的说明（可选——同一字段在两个面板的措辞可按 scope 分述；缺省同 description） */
        agentDescription: ON_ASK_DESCRIPTION.agent,
      },
    ],
  },
];
