// ============================================================
// global-config.ts —— 全局配置声明
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（无 section 的组落「通用」节，面板不写死键清单）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { DEFAULT_TZ } from 'ac-core-utils';
import { SESSION_GC_DEFAULTS } from './session-gc.ts';

/** 面板落点节：会话——独立会话的实例级设置（保留 / 自动清理）；新会话初值另在前端「默认会话设置」节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'sessions', label: '会话', order: 12, description: '独立会话的实例级设置：保留与自动清理。新会话的初值在「默认会话设置」节。' },
];

/**
 * 开发者模式全局开关：config.json 点路径键。读面 =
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
  {
    id: 'sessionGc',
    label: '会话自动清理',
    section: 'sessions',
    description: '按最近活动自动删除超龄的用户会话（含已归档）。删除不可恢复，与手动删除同一路径：账本 / 元数据 / 会话设置 / 文件快照一并清，附件孤儿随后由数据根 GC 回收。',
    fields: [
      {
        key: 'settings.sessionGc.enabled',
        label: '自动清理超龄会话',
        type: 'boolean',
        default: SESSION_GC_DEFAULTS.enabled,
        description: '缺省关闭：会话是用户的历史记录，清不清由用户决定。打开后随数据根 GC 每轮（启动后约 2 分钟 + 每 24 小时）扫描一次；只动用户发起的独立会话——任务会话 / 判定会话 / 群成员流不在此列，指向已删会话的定时任务按「会话消亡」跳过。',
      },
      {
        key: 'settings.sessionGc.maxIdleDays',
        label: '会话保留天数',
        type: 'number',
        min: 1,
        step: 1,
        default: SESSION_GC_DEFAULTS.maxIdleDays,
        description: '最近活动（最后一条消息时刻；空会话取元数据改写时刻）距今超过本天数的会话被删除。',
      },
    ],
  },
];