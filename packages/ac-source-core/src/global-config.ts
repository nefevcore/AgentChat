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

/** 面板落点节（cr-1757）：文件——快照 / 版本链 / 采集源的域节；ac-file-snapshots 声明同一份（共享一节须一致，聚合闸深相等） */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'files', label: '文件', order: 15, description: '写工具的文件存底（快照 / 版本链）与外部目录采集源的实例级配置。' },
];

/** 缺省采集节奏（区间词——parseInterval 解析；source.fs.cadence 缺席时的兜底） */
export const DEFAULT_CADENCE = '30s';

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'fsSource',
    label: '文件采集源',
    section: 'files',
    description: '按节奏扫描目录、物化快照并发出 source/updated 事件——外部工具写目录即可触发定时任务。',
    fields: [
      {
        key: 'source.fs.roots',
        label: '采集根目录',
        type: 'json',
        default: [],
        description: 'JSON 数组，每项 { id, root, glob? }：id = 视图名（物化到 exports/fs/<id>/），root = 目录绝对路径，glob = 后缀过滤（如 "*.md"）。空数组 = 不采集。保存后热重载（增删源不重启）。',
      },
      {
        key: 'source.fs.cadence',
        label: '采集节奏',
        type: 'string',
        default: DEFAULT_CADENCE,
        description: '扫描间隔（区间词：30s / 5m / 1h）。',
      },
    ],
  },
];