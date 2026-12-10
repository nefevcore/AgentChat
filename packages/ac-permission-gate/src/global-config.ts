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

/**
 * 持久层 onAsk 值域（会话 / Agent / 全局三层同词；会话层另有 allow-sandbox /
 * allow-full 档——full 仅会话键合法，cr-1261）。声明序由宽到严，与会话档位
 * 下拉同序（cr-1686）。
 */
export const ON_ASK_VALUES = ['allow', 'ask', 'deny'] as const;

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
        // 面板文案与会话档位同词根（allow ≡ 会话 allow-sandbox）——值词不变，只补可读文案（cr-1686）
        enumLabels: { allow: '沙箱内自动放行', ask: '每次询问（缺省）', deny: '一律拒绝' },
        default: DEFAULT_ON_ASK,
        description: '工具自评需审批、且会话键与 Agent 设置均未配置时的全局兜底：allow = 沙箱内自动放行（预授权免弹卡，保留沙箱检查）；ask = 弹审批卡问人（无人会话 fail-closed 拒绝）；deny = 直接拒绝。会话级 approval 与 Agent 设置优先于本项；「全权放行」仅会话级可选（持久预授权不含越沙箱全权）。',
      },
    ],
  },
];