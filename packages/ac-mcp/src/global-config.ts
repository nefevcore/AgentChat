// ============================================================
// global-config.ts —— 全局配置声明（cr-1684 2026-12-10）
//
// 实例级配置键的元数据单源：package.json ac.globalConfig 指向本模块 →
// 构建期 ac-rowset-core aggregateGlobalConfig 聚合进 row-catalog.json →
// 宿主 config/schema RPC → 设置面板泛化渲染（组 section 路由到域节 / 缺省通用；
// 面板不写死键清单）。本模块的组落「MCP 服务器」节——节声明 globalConfigSections
// 随组同居（cr-1757）。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { GlobalConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1757）：MCP 服务器——MCP 暴露与清单载体的域节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'mcp', label: 'MCP 服务器', order: 18, description: 'MCP 暴露开关与服务器清单载体。' },
];

/** 缺省服务器清单文件名（相对路径锚定工作区根 / 数据根；存在即整体替换行基线） */
export const DEFAULT_SERVERS_FILE = 'mcp.json';

export const globalConfig: GlobalConfigGroup[] = [
  {
    id: 'mcp',
    label: 'MCP 服务器',
    section: 'mcp',
    fields: [
      {
        key: 'settings.mcp.enabled',
        label: '启用 MCP 暴露',
        type: 'boolean',
        default: true,
        description: 'false = 全局软停用（撤挂池内全部服务器；定义保留，Agent 差异层可复活重挂）。保存后热生效。',
      },
      {
        key: 'settings.mcp.file',
        label: '服务器清单文件',
        type: 'file',
        default: DEFAULT_SERVERS_FILE,
        description: '清单载体 JSON（{ "servers": [...] } 或裸数组）；相对路径锚定工作区根（无工作区 = 数据根）。文件存在即整体替换行基线；下一 run 生效。',
      },
    ],
  },
];
