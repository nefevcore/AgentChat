// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1684 立模块；cr-1760 改 agentConfig 驱动）
//
// settings.mcp.* 一个单元键住两个层（Agent 差异层 agents/<id>/mcp.json / 全局默认层
// config.json settings.mcp）——同一份字段声明服务两个 scope：本模块导出 agentConfig
//（Agent 设置「行配置」分区 scope=agent 渲染），聚合器据每组派生一份全局组并入
// groups（设置面板 scope=global 渲染——此前此处手写的那份 globalConfig 组退役，同键
// 不双手写）。节声明 globalConfigSections 随组同居（cr-1757）——派生组经 section 路由
// 到「MCP 服务器」节。
// 纪律：本模块只做 type 导入与引实现侧常量（构建期 gen 链直接 import
// ——被引模块须纯数据/纯库、无装载副作用）；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';

/** 面板落点节（cr-1757）：MCP 服务器——MCP 暴露与清单载体的域节 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'mcp', label: 'MCP 服务器', order: 21, description: 'MCP 暴露开关与服务器清单载体。' },
];

/** 缺省服务器清单文件名（相对路径锚定工作区根 / 数据根；存在即整体替换行基线） */
export const DEFAULT_SERVERS_FILE = 'mcp.json';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'mcp',
    label: 'MCP 服务器',
    section: 'mcp',
    fields: [
      {
        name: 'enabled',
        label: '启用 MCP 暴露',
        type: 'boolean',
        default: true,
        description: 'false = 软停用（本层生效范围收敛 MCP 工具暴露为空；定义保留——Agent 差异层 true 可复活重挂）。保存后热生效。',
      },
      {
        name: 'file',
        label: '服务器清单文件',
        type: 'file',
        default: DEFAULT_SERVERS_FILE,
        description: '清单载体 JSON（{ "servers": [...] } 或裸数组）；相对路径锚定工作区根（无工作区 = 数据根）。文件存在即整体替换行基线；下一 run 生效。Agent 差异层指向自己的清单即覆盖（可含池外服务器）。',
      },
    ],
  },
];
