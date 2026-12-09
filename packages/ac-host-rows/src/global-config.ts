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
import { DEFAULT_TZ } from 'ac-core-utils';

/**
 * 开发者模式全局开关（cr-1097 第二轮）：config.json 点路径键。读面 =
 * 宿主拉壳链（apps/host boot devModeOf——同引本常量，键名单源）：开关开
 * → 新拉壳注入 AGENTCHAT_DEV_MODE=1（壳侧 ac-sandbox-core DEV_MODE 解除
 * 系统域默认表）。声明归本包 = 宿主侧配置声明的包级落点（apps/host 非包）。
 */
export const DEV_MODE_CONFIG_KEY = 'settings.devMode';

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'devMode',
    label: '开发者模式',
    order: 10,
    fields: [
      {
        key: DEV_MODE_CONFIG_KEY,
        label: '开发者模式',
        type: 'boolean',
        default: false,
        effect: 'new-shell',
        description: '解锁系统域访问（会话/账本/配置等路径可读写，便于开发迭代调试）。凭据与密钥文件仍受保护。',
      },
    ],
  },
  {
    id: 'timers',
    label: '定时任务',
    fields: [
      {
        key: 'settings.timers.timezone',
        label: '时区',
        type: 'string',
        default: DEFAULT_TZ,
        description: '定时触发与时间展示使用的 IANA 时区（如 Asia/Shanghai、UTC）。Agent 设置可单独覆盖。',
      },
    ],
  },
];