// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置「通用」节泛化渲染（面板不写死键清单）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup } from 'ac-extension-core';

/** 全局层设置单元名（settings 域键——历史键不带 ac- 前缀；veto 归因文案同词） */
export const PERMISSION_GATE_UNIT = 'permission-gate';

/** 持久层 onAsk 值域（会话 / Agent / 全局三层同词；会话层另有 allow-sandbox / allow-full 档） */
export const ON_ASK_VALUES = ['ask', 'allow', 'deny'] as const;

/** 四层设置链均未配置时的终值（决策序第四层，cr-1256——问人；无人桶由 fail-closed 格承担） */
export const DEFAULT_ON_ASK = 'ask';

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'permissionGate',
    label: '权限审批',
    fields: [
      {
        key: 'settings.' + PERMISSION_GATE_UNIT + '.onAsk',
        label: '工具需审批时的缺省处置',
        type: 'string',
        enum: [...ON_ASK_VALUES],
        default: DEFAULT_ON_ASK,
        description: '工具自评需审批、且会话键与 Agent 设置均未配置时的全局兜底：ask = 弹审批卡问人（无人会话 fail-closed 拒绝）；allow = 预授权放行（保留沙箱检查）；deny = 直接拒绝。会话级 approval 与 Agent 设置优先于本项。',
      },
    ],
  },
];