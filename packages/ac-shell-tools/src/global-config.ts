// ============================================================
// global-config.ts —— per-Agent 单元字段声明（cr-1760 2026-12-15）
// package.json ac.globalConfig 指向本模块 → 构建期 aggregateGlobalConfig 聚合进
// row-catalog.json（agentConfig + 派生全局组）→ Agent 设置「行配置」分区（scope=agent）
// 与全局设置「命令与执行」节（scope=global）同一份声明两处渲染。
// 纪律：只做 type 导入与引实现侧常量（被引模块须纯数据 / 纯库）；缺省值即实现兜底常量本体。
// ============================================================
import type { AgentConfigGroup, GlobalConfigSection } from 'ac-extension-core';
import { DEFAULT_DEFAULT_TIMEOUT, DEFAULT_MAX_TIMEOUT, DEFAULT_OUTPUT_MAX_LEN, DEFAULT_TIMEOUT_ACTION } from './defaults.ts';

/** 面板落点节（cr-1763 2026-12-15：原「Agent 行为」目录派生节退役——参数按域各归）：
 *  命令与执行——命令执行（pwsh/bash）与程序化执行（run_code）两行的超时 / 输出预算域节。
 *  节声明由本包出，ac-run-code 只指 section。 */
export const globalConfigSections: GlobalConfigSection[] = [
  { id: 'execution', label: '命令与执行', order: 13, description: '命令执行与程序化执行的超时、输出预算——Agent 设置「行配置」分区可按 Agent 覆盖，此处是全局默认层（不写 = 行内置缺省）。' },
];

export const agentConfig: AgentConfigGroup[] = [
  {
    unit: 'shell-tools',
    label: '命令执行',
    section: 'execution',
    description: 'pwsh（Windows）/ bash（Unix）命令工具的超时与输出预算；取值序：本 Agent 覆盖 > 全局默认 > 行缺省。',
    fields: [
      { name: 'defaultTimeout', label: '命令缺省超时（毫秒）', type: 'number', min: 0, step: 1000, default: DEFAULT_DEFAULT_TIMEOUT, description: '命令未传 timeout 时的缺省超时；0 = 不限。覆盖后本 Agent 长任务免逐次传参。' },
      { name: 'maxTimeout', label: '命令超时上限（毫秒）', type: 'number', min: 0, step: 1000, default: DEFAULT_MAX_TIMEOUT, description: 'timeout 参数按本 Agent 生效值 clamp；0 = 不设上限。defaultTimeout 收敛不超过它（两者同为 0 即全不限）。' },
      { name: 'outputMaxLen', label: '输出保留上限（字符）', type: 'number', min: 0, step: 1000, default: DEFAULT_OUTPUT_MAX_LEN, description: '单次命令输出最大保留字符数（超出中段截断并标注）。' },
      { name: 'timeoutAction', label: '超时处置', type: 'string', enum: ['handoff', 'kill'], enumLabels: { handoff: '转后台继续（推荐）', kill: '终止进程' }, default: DEFAULT_TIMEOUT_ACTION, description: 'handoff = 超时自动转后台 job 继续执行（前台返回已收集输出 + job_id，不杀进程）；kill = 树杀 + timed_out 报告（旧行为）。' },
      { name: 'extraLowRisk', label: '额外低风险命令', type: 'list', description: '按命令首部匹配 → risk 自评 allow（不弹审批卡，沙箱轴照拦），可后随参数。供运营者声明仓库自有只读命令；解释器直调静态白名单一律 ask。含管道 / 重定向 / 变量 / 复合命令不收。每行一条。' },
    ],
  },
];
