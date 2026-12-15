// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（组 section 路由到域节 / 缺省通用；
// 面板不写死键清单）。本模块的组落「文件」节——节声明 globalConfigSections
// 随组同居（cr-1757）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { SNAPSHOT_MAX_AGE_DAYS, SNAPSHOT_MAX_BYTES } from './store.ts';
import { DEFAULT_VERSIONING, VERSION_MAX_BYTES } from './versions.ts';

/** 面板落点节（cr-1757）：文件——快照 / 版本链 / 采集源的域节；ac-source-core 声明同一份（共享一节须一致，聚合闸深相等） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'files', label: '文件', order: 15, description: '写工具的文件存底（快照 / 版本链）与外部目录采集源的实例级配置。' },
];

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'fileSnapshots',
    label: '文件快照',
    section: 'files',
    fields: [
      {
        key: 'settings.fileSnapshots.maxBytes',
        label: '单文件快照上限（字节）',
        type: 'number',
        min: 0,
        step: 1048576,
        default: SNAPSHOT_MAX_BYTES,
        description: '写工具首见磁盘内容存底的单文件上限；超过只落跳过标记不复制内容。0 = 关闭上限。改后即时生效，只影响后续首见快照。',
      },
      {
        key: 'settings.fileSnapshots.maxAgeDays',
        label: '快照保留天数',
        type: 'number',
        min: 0,
        step: 1,
        default: SNAPSHOT_MAX_AGE_DAYS,
        description: '按时间清理超龄会话快照目录（每小时一轮）。0 = 关闭时间清理。',
      },
    ],
  },
  {
    id: 'fileVersions',
    label: '文件版本链',
    section: 'files',
    fields: [
      {
        key: 'settings.fileVersions.maxBytes',
        label: '版本准入上限（字节）',
        type: 'number',
        min: 0,
        step: 1048576,
        default: VERSION_MAX_BYTES,
        description: '版本全文 blob 的单文件上限；超过只记哈希不存全文。0 = 关闭上限。',
      },
      {
        key: 'settings.fileVersions.versioning',
        label: '陈旧写保护档位',
        type: 'string',
        enum: ['off', 'foreign', 'strict'],
        default: DEFAULT_VERSIONING,
        description: '全壳兜底档位（Agent 设置可单独覆盖）：strict = 读后被任何人改过即拒绝写入；foreign = 只拦外部改动；off = 关闭检测。',
      },
    ],
  },
];