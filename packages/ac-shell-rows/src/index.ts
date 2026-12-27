// ============================================================
// ac-shell-rows —— 壳行导入装配
//
// 主线「沿用」行从 src/ 导入 preview 壳树：
//   id → cordis Plugin 映射（import 行包 namespace）+ 数据根行 options。
// 接缝纪律：壳内无活注册表——沿用行消费的 ctx.agents / ctx.agentStore /
// ctx.credentials 服务由垫片行提供（数据根直读，零注册态），主线行代码零改动。
//
// 形态要点：
//   · web-tools / browser 各指各的插件，行在菜单即装配、不在即不装；
//   · fs-tools 行集跨两包（ac-fs-tools + ac-file-snapshots）——装配 = 主行 +
//     fileSnapshots 服务行，指纹 path 数组盖全（catalog）；
//   · 行集闭包（catalog requires + rowset 派生并入）保证点名子集依赖完备，
//     boot 装配终检（ACTIVE 断言）兜底倒序瞬态与闭包缺口；
//   · conversation / session 均为组合可选（行未装 = 降级不阻断，主线
//     组合可选惯例），零改动导入。
// ============================================================
import * as path from 'node:path';
import type { Plugin } from '@agentchat/cordis';
import ConsoleExporter from '@agentchat/cordis-logger';
import * as configRow from 'ac-config';
import * as toolsRow from 'ac-tools';
import * as permissionGateRow from 'ac-permission-gate';
import * as datetimeRow from 'ac-datetime';
import * as envPulseRow from 'ac-env-pulse';
import * as personaRow from 'ac-persona';
import * as conductRow from 'ac-conduct';
import * as submitRow from 'ac-submit'; // 投递槽载体（能力行，ac.rows 声明）
import * as helpRow from 'ac-help'; // 按需披露（能力行——投影轴的槽）
import * as invokeRow from 'ac-invoke'; // 渐进调用（能力行——渐进暴露轴的执行通道）
import { makeHostFaceToolsRow } from 'ac-host-face-client'; // 宿主契约代理工具能力行（同包管道行的配套能力行）
import * as memoryRow from 'ac-memory';
import * as skillRow from 'ac-skill';
import * as goalRow from 'ac-goal';
import * as todoRow from 'ac-todo';
// 模型编排
import * as llmRow from 'ac-llm';
import * as llmPoolRow from 'ac-llm-pool';
import * as netMonitorRow from 'ac-net-monitor'; // 网络监控（离线闸）
import * as agentLoopRow from 'ac-agent-loop';
// 工具面行
import * as fsToolsRow from 'ac-fs-tools';
import * as fileSnapshotsRow from 'ac-file-snapshots';
import * as fsSearchRow from 'ac-fs-search';
import * as sreRow from 'ac-str-replace-editor';
import * as runCodeRow from 'ac-run-code';
import * as mathRow from 'ac-math';
import * as webToolsRow from 'ac-web-tools';
import * as browserRow from 'ac-browser';
import * as computerRow from 'ac-computer-use'; // computer use（截屏 + 鼠标键盘；执行器住子进程）
import * as mcpRow from 'ac-mcp';
// 依赖链行（jobs 零依赖；shell-tools/harness-tools 依赖之。conv-settings
// 住宿主——壳侧经垫片只读直取，harness-tools 的 registerKey 面在同源垫片实现）
import * as jobsRow from 'ac-jobs';
import * as shellToolsRow from 'ac-shell-tools';
import * as harnessToolsRow from 'ac-harness-tools';
// 交互承重与评测（conversation/session 均组合可选——主线行零改动导入）
import * as durableInteractionRow from 'ac-durable-interaction';
import * as askQuestionsRow from 'ac-ask-questions';
import * as panelRow from 'ac-panel';
import * as benchRow from 'ac-bench';
// 协作工具（inject conversation）
import * as collabToolsRow from 'ac-messaging-tools';
import { makeToolsGateRow } from './gate.ts';
import { makeShimsRow } from './shims.ts';

/** 可导入行 id → cordis Plugin（行集目录 shell 树「沿用」行） */
export const IMPORTED_ROWS: Record<string, Plugin> = {
  'logger-console': ConsoleExporter as unknown as Plugin,
  'config': configRow as unknown as Plugin,
  'tools': toolsRow as unknown as Plugin,
  'permission-gate': permissionGateRow as unknown as Plugin,
  'datetime': datetimeRow as unknown as Plugin,
  'env-pulse': envPulseRow as unknown as Plugin,
  'persona': personaRow as unknown as Plugin,
  // system-prompt 不在静态导入面：分块装配拆散至各 owner 包的 PromptSection 段
  'conduct': conductRow as unknown as Plugin,
  'submit': submitRow as unknown as Plugin, // 能力行：可见性经 discover 读会话身份 / run meta，Agent 装备答「有没有」
  'help': helpRow as unknown as Plugin, // 能力行：discover tc-base only；在场 ⇔ 其他工具描述可压缩（disclosureFor）
  'invoke': invokeRow as unknown as Plugin, // 能力行：discover tc-base only；在场 ⇔ run 事实进面的载体拆延迟面经它可达
  'host-face-tools': makeHostFaceToolsRow(), // 能力行：宿主契约代理工具，经 ctx.hostFace 管道注册
  'memory': memoryRow as unknown as Plugin,
  'skill': skillRow as unknown as Plugin,
  'goal': goalRow as unknown as Plugin,
  'todo': todoRow as unknown as Plugin,
  // 模型编排
  'llm': llmRow as unknown as Plugin,
  'llm-pool': llmPoolRow as unknown as Plugin,
  'net-monitor': netMonitorRow as unknown as Plugin,
  'agent-loop': agentLoopRow as unknown as Plugin,
  // 工具面
  'fs-tools': fsToolsRow as unknown as Plugin,
  'file-snapshots': fileSnapshotsRow as unknown as Plugin, // 骨架行
  'fs-search': fsSearchRow as unknown as Plugin,
  'str-replace-editor': sreRow as unknown as Plugin,
  'run-code': runCodeRow as unknown as Plugin,
  'math': mathRow as unknown as Plugin,
  'web-tools': webToolsRow as unknown as Plugin,
  'browser': browserRow as unknown as Plugin,
  'computer': computerRow as unknown as Plugin,
  // sap-adt 不在静态导入面——按需装载，见 assembleSapAdtRow
  'mcp': mcpRow as unknown as Plugin,
  // 依赖链行
  'jobs': jobsRow as unknown as Plugin,
  'shell-tools': shellToolsRow as unknown as Plugin,
  'harness-tools': harnessToolsRow as unknown as Plugin,
  // 交互承重与评测
  'durable-interaction': durableInteractionRow as unknown as Plugin,
  'ask-questions': askQuestionsRow as unknown as Plugin,
  'panel': panelRow as unknown as Plugin, // 能力行：show_form 表单面板（kind=form）——交互式面板 P1
  'bench': benchRow as unknown as Plugin,
  // 协作工具
  'messaging-tools': collabToolsRow as unknown as Plugin,
};

/**
 * 行集内先行装配的伴生服务行（不在行集清单、随主行生效）：
 *   主行 id → { plugin, optionsKey }——optionsKey = 伴生行在 rowOptionsFor
 *   的键（= catalog 内并入件行名）。
 *   · fs-tools → file-snapshots：快照服务（catalog tools 数组声明并入，
 *     行不单列；fs 写路径可选探测消费，缺席不阻断）。
 *
 * tools 授权门不在此面——门需要 boot 语境（agentId / 行集清单 / 影子域），
 * boot.ts 装配行集后直接挂 makeToolsGateRow（无门禁壳非合法降级）。
 */
/**
 * 按需装载的沿用行：行 id → 模块加载器。入列判据 = 行包依赖闭包含大体积
 * 第三方引擎（sap-adt 的依赖闭包拖 @abaplint/core，1500+ 模块，占壳启动模块
 * 装载的 2/3，静态导入会让每个壳都背上它）。boot 在装配循环**开始前**对点名
 * 的行预取（循环内不留宏任务间隙——行 apply 期挂的定时器不得在装配未完时
 * 触发），非点名壳零装载成本。
 */
export const ON_DEMAND_ROWS: Record<string, () => Promise<Plugin>> = {
  'sap-adt': () => import('ac-sap-adt') as unknown as Promise<Plugin>,
};

// 伴生机制无其余用例、不保留空表：唯一例外 fs-tools × file-snapshots 归位
// 为骨架行（shell.yml file-snapshots），「一行 = 一包 = 一插件」——再有
// 伴生需求时按骨架行或能力行归位，不重开例外。

/**
 * 数据根行 options 工厂：行 id → config（构造参数注入——root 显式传，
 * 不走 AGENTCHAT_DATA_ROOT 环境变量缺省，preview 数据根隔离红线）。
 * agentDir = 本壳 agent 域目录（影子 = 物化域；per-agent 域行锚定用——
 * durable-interaction 的 jsonl 落 agents/<id>/interactions.jsonl，单写者
 * 不变式：每实例只写自己域，多壳不共写数据根根）。
 * agentId：fs/shell 族的沙箱基准不走行 options 注入——shims 行
 * WorkspaceShim 恒在场且优先（createAgentSandboxCache 先取
 * workspace.sandboxWorkdir），行 options 的 workdir 恒被遮蔽。基准单源 =
 * 垫片 files/<agentId>（懒建，主线 ensureAgentWorkdir 同构）。
 */
export function rowOptionsFor(dataRoot: string, agentDir?: string, agentId?: string): Record<string, unknown> {
  return {
    config: { root: dataRoot },
    memory: { root: dataRoot },
    datetime: { root: dataRoot },
    'env-pulse': { root: dataRoot },
    skill: { root: dataRoot },
    'file-snapshots': { root: path.join(dataRoot, 'file-snapshots') },
    // browser：agentId = 本壳身份——per-Agent 设置 settings.browser 读取
    // 与持久登录 profile 目录锚（login-<agentId>）
    browser: { dataRoot, ...(agentId !== undefined ? { agentId } : {}) },
    'durable-interaction': { root: agentDir ?? path.join(dataRoot, 'agents', '_shell') },
    // 任务日志锚数据根：%TEMP% 被杀软/沙箱拒写的环境下后台
    // 任务恒不可用——落点与 .runtime/logs 同域
    'shell-tools': { logDir: path.join(dataRoot, '.runtime', 'tmp') },
    // 后台任务持久登记：agents/<agentId>/jobs/<jobId>.json——壳
    // 重启后 ac-jobs rehydrate 续接的真相源（本壳单写者，与 durable-
    // interaction 同锚 agentDir；路径注入同 logDir 先例）
    jobs: { persist: jobsRow.fileJobPersist(path.join(agentDir ?? path.join(dataRoot, 'agents', '_shell'), 'jobs')) },
  };
}

export { makeShimsRow };
export { makeToolsGateRow } from './gate.ts';
// 会话查询工具行（agent 只搜自己——宿主行改树入壳工具面）
export { makeSystemStatusRow } from './system-status.ts';
export type { SystemStatusRowOptions } from './system-status.ts';
// 归档编排行（全壳内——主线 ac-archive 编排半边的壳内形态）
export { makeArchiveRow, ArchiveShellService } from './archive.ts';
export { makeSessionDigestRow } from './session-digest.ts'; // 整理轮提交载体（能力行，archive 行零工具面）；兼自主压缩载体
export type { ArchiveRowOptions, ArchiveOutcome, CompactNowResult } from './archive.ts';
// 插件开发行（creator 模板装卸三件套——register 壳内会话级装载 /
// install·uninstall 永久档信封请求宿主受理并即时执行）
export { makePluginDevRow } from './plugin-dev.ts';
export type { PluginDevRowOptions } from './plugin-dev.ts';
// 动态插件装载边界守卫：官方命名空间硬闸 + fiber 名钉死
export { guardPluginModule, isOfficialFiberName } from './plugin-guard.ts';
// 安全重启行：restart_shell（中止回队续跑）/ restart_host（信封
// 请求宿主 graceful 重启）
export { makeRestartRow } from './restart.ts';
export type { RestartRowOptions } from './restart.ts';
// 会话自动命名行：首步后 LLM 一句概括 → 信封请求宿主 singles 行落盘
export { makeAutoTitleRow } from './auto-title.ts';
export type { AutoTitleRowOptions } from './auto-title.ts';