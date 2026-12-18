// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1760 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「命令与执行」节（scope=global；节声明由 ac-shell-tools 出）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup } from 'ac-extension-core';
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_MAX_WALL_MS } from './defaults.ts';

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'run-code',
    label: '程序化执行',
    section: 'execution',
    fields: [
      { name: 'defaultMaxWallMs', label: '墙钟预算（毫秒）', type: 'number', min: 0, step: 1000, default: DEFAULT_MAX_WALL_MS, description: 'run_code 程序的墙钟预算；durable 用户应答等待冻结豁免；0 = 不限——超限中止程序。' },
      { name: 'defaultMaxOutputBytes', label: '输出上限（字节）', type: 'number', min: 0, step: 1024, default: DEFAULT_MAX_OUTPUT_BYTES, description: 'return 值与单条 console 条目共用口径；0 = 不限——超出中段截断并标注。' },
    ],
  },
];
