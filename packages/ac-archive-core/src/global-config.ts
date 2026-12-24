// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（组 section 路由到域节 / 缺省通用；
// 面板不写死键清单）。本模块的组落「记忆归档」节——节声明 globalConfigSections
// 随组同居（cr-1757）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { ASSUMED_MODEL_WINDOW_TOKENS, BUCKET_DEFAULTS, BUCKET_SETTING_KEYS, DEFAULT_ARCHIVE_BUDGETS } from './index.ts';
import { DEFAULT_IDLE_COMPACT } from './idle-compact.ts'; // cr-1989：空闲压缩缺省（纯常量，经 index 再导出亦可——直引避免 gen 链多走一跳）

/** 面板落点节（cr-1757）：记忆归档——实例级预算归域节，通用只留跨域项 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'archive', label: '记忆归档', order: 16, description: '会话上下文超限时自动归档为摘要的预算——全体 Agent 的全局打底值，Agent 设置可单独覆盖。' },
];

/** 归档预算数值字段公共面（上限 = token 数 / 比例 = 0~1；说明逐字段给） */
const budget = (key: string, label: string, value: number, ratio: boolean, step?: number) => ({
  key: 'settings.archive.' + key,
  label,
  type: 'number' as const,
  min: 0,
  ...(ratio ? { max: 1, step: 0.05 } : { step: step ?? 10_000 }),
  default: value,
});

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'archive',
    label: '记忆归档预算',
    section: 'archive',
    description: '会话上下文超过阈值时自动归档为摘要——此处为全体 Agent 的全局打底值（Agent 设置可单独覆盖）。',
    fields: [
      {
        ...budget('maxContextTokens', '上下文上限（token）', DEFAULT_ARCHIVE_BUDGETS.maxContextTokens, false),
        description: '会话上下文 token 上限；估算超过「上限 × 触发比例」即触发归档。实际生效 = 本值与模型上下文窗口两者的较小值——窗口来自连接池模型条目的 contextWindow 声明（config.json llmProviders → models），或 run 撞「上下文超限」400 后自动学习并持久化（agents/<id>/archive-model-windows.json）；两者皆无时按 '
          + (ASSUMED_MODEL_WINDOW_TOKENS / 1000) + 'K 计。大窗口模型请声明 contextWindow，否则按假定值提前归档。普通对话适用（自会话 / 群成员流 / 接待会话另见下方机制桶，同样受窗口钳位）。',
      },
      { ...budget('archiveTokenRatio', '归档触发比例', DEFAULT_ARCHIVE_BUDGETS.archiveTokenRatio, true),
        description: '估算 token 超过「上下文上限 × 本比例」即触发归档。' },
      { ...budget('keepRecentRatio', '归档后保留比例', DEFAULT_ARCHIVE_BUDGETS.keepRecentRatio, true),
        description: '归档后近期消息的保留量（≤ 上限 × 触发比例 × 本比例的消息留在会话流）。' },
      { ...budget('maxDigestChars', '归档总结长度上限（字）', DEFAULT_ARCHIVE_BUDGETS.maxDigestChars, false, 1_000),
        description: '归档整理轮提交的总结超过本字数即拒收（模型会收到上限与取舍指令后重写）。这是失控护栏不是目标值——总结体量由整理指令的取舍规则约束。' },
      { ...budget(BUCKET_SETTING_KEYS.self, '自会话上下文上限（token）', BUCKET_DEFAULTS.self, false),
        description: '机制桶：Agent 自会话（运行日志）的上下文上限——不随普通对话上限，缺省即收紧。' },
      { ...budget(BUCKET_SETTING_KEYS.group, '群成员流上下文上限（token）', BUCKET_DEFAULTS.group, false),
        description: '机制桶：群聊内每个成员流的上下文上限——群消息 ×N 成员各自 run，纯机制成本。' },
      { ...budget(BUCKET_SETTING_KEYS.reception, '接待会话上下文上限（token）', BUCKET_DEFAULTS.reception, false),
        description: '机制桶：入向通道判定会话的上下文上限。' },
      // cr-1989：空闲压缩四参数——窗口 [afterMin, afterMin + windowMin) 有界；只在缓存仍热时整理才省
      {
        key: 'settings.archive.idleCompactEnabled',
        label: '空闲时趁缓存未过期压缩',
        type: 'boolean',
        default: DEFAULT_IDLE_COMPACT.enabled,
        description: '大会话空闲到「空闲多少分钟后压缩」时自动发起一次归档整理——此时供应商的前缀缓存（实测空闲保留 51–78 分钟）仍热，整理轮的全文读取按缓存价计；整理后下一次对话只付新前缀的未命中，而不是整段会话。关闭 = 只在上下文超阈值时归档。',
      },
      { ...budget('idleCompactAfterMin', '空闲多少分钟后压缩（分）', DEFAULT_IDLE_COMPACT.afterMin, false, 1),
        description: '会话最近一次收束后空闲满本分钟数即发起整理（缺省 45——实测保留下界 51 分，45 起探、6 分窗在 51 前收口，cr-1990）。只在随后的「压缩窗口」内触发，出窗不再补做（缓存已过期，整理不再省钱）。' },
      { ...budget('idleCompactWindowMin', '压缩窗口（分）', DEFAULT_IDLE_COMPACT.windowMin, false, 1), min: 1,
        description: '空闲满起始分钟后的触发窗口长度：窗口 [起始, 起始 + 窗口) 内每分钟检查一次、至多发起一次整理；超过窗口的会话不再触发，等下一次对话收束重新计时。' },
      { ...budget('idleCompactMinTokens', '空闲压缩的会话大小门槛（token）', DEFAULT_IDLE_COMPACT.minTokens, false, 1_000),
        description: '活跃估算（上下文 token）达到本值的会话才值得空闲压缩——小会话的缓存未命中代价低，不为它多跑一轮整理。' },
    ],
  },
];