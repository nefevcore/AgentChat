// ============================================================
// ac-host-rows —— 宿主行导入装配（8.8 第一批 cr-537；usage 行 cr-538；
// 身份编辑面 cr-540）
//
// 主线「沿用」宿主行从 src/ 导入 preview 宿主树（行集清单 R1）：
//   id → cordis Plugin 映射（import 行包 namespace）+ 数据根行 options。
// 与壳侧 ac-shell-rows 同款接缝纪律：宿主无主线服务面（agents/
// agentStore/session 等注册表），改造行后续批按依赖落地情况导入。
//
// 第一批形态（零改动导入——七行全无主线宿主服务硬依赖）：
//   · logger-console / timer = vendor 基座行（cordis-logger/timer）
//   · config / event-policy = 零 inject 基座与治理行
//   · remote-link / ws-bridge = 仅 inject ['webServer'] 传输行
//   · backup = 纯库 owning 行（root options 锚数据根）
// ============================================================
import type { Plugin, Context } from '@agentchat/cordis';
import ConsoleExporter from '@agentchat/cordis-logger';
import { TimerService } from '@agentchat/cordis-timer';
import * as configRow from 'ac-config';
import * as convSettingsRow from 'ac-conv-settings';
import * as eventPolicyRow from 'ac-event-policy';
import * as remoteLinkRow from 'ac-remote-link';
import * as backupRow from 'ac-backup';
import * as wsBridgeRow from 'ac-ws-bridge';
import * as pluginMarketRow from 'ac-plugin-market';
import type { ConfigRowOptions } from 'ac-config';
import type { BackupRowOptions } from 'ac-backup';
import type { WsBridgeRowOptions } from 'ac-ws-bridge';

/** 可导入行 id → cordis Plugin（宿主树零改动行） */
export const IMPORTED_ROWS: Record<string, Plugin> = {
  'logger-console': ConsoleExporter as unknown as Plugin,
  'timer': { name: 'cordis-timer', apply(ctx: Context) { ctx.plugin(TimerService); } },
  'config': configRow as unknown as Plugin,
  // 会话级覆盖（cr-565 改树入宿主）：写面单源 = 宿主 web RPC（设置面板/
  // 输入框模型菜单），壳经 convSettings 垫片只读直取（harness-tools 注册面）
  'conv-settings': convSettingsRow as unknown as Plugin,
  'event-policy': eventPolicyRow as unknown as Plugin,
  'remote-link': remoteLinkRow as unknown as Plugin,
  'backup': backupRow as unknown as Plugin,
  'ws-bridge': wsBridgeRow as unknown as Plugin,
  // plugin-market 沿用（cr-543）：inject ['webServer','pluginRegistry'] ——
  // 两服务同树（宿主单树装配）才激活；市场安装流 = staging 人审入口，
  // 装载裁决归 plugin-registry 行（本行零改动导入）
  'plugin-market': pluginMarketRow as unknown as Plugin,
};

/** 数据根锚定的行 options（宿主 boot 组装——数据根隔离红线：显式注入不走环境缺省） */
export interface HostRowOptions {
  dataRoot: string;
  /** 邮局（usage 等宿主自有形态行的事件信收信面——cr-538） */
  postOffice?: unknown;
  /** 内置模板目录（preset-builtin 行在集时注入——agents 编辑面模板面；cr-540） */
  templatesDir?: string;
  /** 行集目录（plugin-registry 行偏好视图 + 插件行撞名对账；cr-543） */
  catalogFile?: string;
  /** 宿主服务台（cr-1175：svc 帧受理面——usage/plugin/auth/singles 行共用） */
  desk?: HostServiceDesk;
  /** user 桩（cr-1547）：group 行群账本写面——user 群发出站行落 user 域
   *  （桩 = user 域唯一写者；宿主 boot 先建后传，装配序在 web 表面之前） */
  user?: unknown;
  /** agents 编辑面（timers 行 entries 单写者收口注入——cr-551） */
  agentsEdit?: EntriesEditFace;
  /**
   * 壳编排面惰性端口（cr-1600：inbound 取消协作对活壳发 queue-remove / interrupt——只取句柄池
   * 活壳，不拉起；编排面未就绪 = null）
   */
  shellPort?: () => { handles(): Map<string, { control(frame: Record<string, unknown>): Promise<unknown> }> } | null;
  /**
   * 壳状态镜像读端口（cr-1613：inbound 看护按相位判定——会话活动桶的结构子集；宿主以 poller
   * 快照满足，编排面缺席 / 本拍无数据 = null）
   */
  pollerSnapshot?: () => Map<string, { conversations: ReadonlyArray<CustodyBucket> }> | null;
}

/**
 * 行 id → options 工厂（数据根锚定行）。基座行（logger/timer/event-policy/
 * remote-link/ws-bridge）无数据根语义，缺省条目缺席。
 */
// —— 宿主自有形态行（options 工厂装配——cr-538 usage 首行；cr-539 timers）——

import { makeUsageHostRow } from './usage-row.ts';
export { makeUsageHostRow };
export type { UsageHostRowOptions } from './usage-row.ts';

import { makeTimersHostRow, HostTimersService } from './timers-row.ts';
import type { EntriesEditFace } from './timers-row.ts';
// validateTimerEntries 已 cr-886 下沉 ac-timer-core（宿主能力面消费成环解法）
export { makeTimersHostRow, HostTimersService };
export type { TimersHostRowOptions, EntriesEditFace } from './timers-row.ts';

// —— fs-source 行（cr-1165 采集层）：ac-source-core 万能适配器的宿主装配 ——
import { FsSourceService, type FsSourceRowOptions } from 'ac-source-core';
export { FsSourceService };
export type { FsSourceRowOptions };

// —— 身份编辑面（cr-540）：agents 编辑面行（写口）+ preset-builtin 模板读面 ——
import { makeAgentsHostRow, AgentsEditService } from './agents-row.ts';
export { makeAgentsHostRow, AgentsEditService };
export { avatarPathOf, effectiveAvatarPathOf, avatarFieldsOf, avatarContentType } from './agents-row.ts';
export type { AvatarFields } from './agents-row.ts';
export type { AgentsHostRowOptions } from './agents-row.ts';
export { TEMPLATE_DIR, DOC_NAME, listTemplates, readTemplate, materializeConfigOf, agentSkillsRoot, materializeTemplateSkills, readAgentSkills } from './preset-builtin.ts';
export type { AgentTemplate, TemplateDoc, TemplateSkill } from './preset-builtin.ts';
// —— 预设模板升级通路（cr-812 copy-on-write；cr-879 skills 纳入；cr-1995 configHash 读面口径）：origin 指纹 + reconcile 纯库 ——
export {
  templateFingerprint, configFingerprintOf, presetLiveConfigOf, originOf, recordOriginOf, readOrigin, writeOrigin, reconcilePresetOrigin,
} from './preset-origin.ts';
export type { PresetOrigin, ReconcileResult, TemplateCorpus } from './preset-origin.ts';

// —— 写侧 RPC 编排（cr-542）：agent-admin 行（inject ['webServer','agents']——
// web 表面装配时随宿主单树 ctx 装；行集含 agent-admin 才挂，摘行 = 管理面下线）——
import { makeAgentAdminRow } from './agent-admin-row.ts';
export { makeAgentAdminRow };
export type { AgentsEditFace, AdminPreviewFace, AgentAdminRowOptions } from './agent-admin-row.ts';
// agent 删除会话面级联纯库（cr-1209）
export { collectAgentTraces, cleanupAgentTraces } from './agent-cascade.ts';
export type { AgentTraces, AgentCascadeStats, AgentCascadeResult } from './agent-cascade.ts';

// —— 授权注册表写者（cr-545；cr-1175 起经 grant.apply 服务帧）：auth-registry 行 ——
import { makeAuthRegistryRow } from './auth-registry-row.ts';
export { makeAuthRegistryRow };
// —— 宿主服务台（cr-1175）：svc 帧受理面（服务动词注册——D4 不进可达表）。
//    HostInbox 旧协议转发 shim 已随批 3b 退役（全树新代码代后无旧信封发送方）——
export { HostServiceDesk } from './service-desk.ts';
export type { ServiceHandler, DeskLog } from './service-desk.ts';
export type { AuthRegistryRowOptions } from './auth-registry-row.ts';

// —— 独立会话面（cr-566）：singles 行（session.json 元数据单写者 +
// singles/* RPC 六方法 + singles/updated 帧广播；模型覆盖仍走 conv-settings）——
import { makeSinglesHostRow } from './singles-row.ts';
export { makeSinglesHostRow };
export { migrateLegacyPrefixSnapshots } from './singles-row.ts';
// —— 会话指针索引行（cr-973 / cr-972 第一刀）：SQLite WAL 纯缓存索引
//（读面指纹 + subcall 定位 seek；行摘除 = 读面回落全扫投影，方案 §1.3）——
import { makeSessionIndexRow } from 'ac-session-index';
export { makeSessionIndexRow };
export type { SessionIndexRowOptions } from 'ac-session-index';
export { auditDataRootLayers } from './data-root-audit.ts';
// 全局配置声明（cr-1684）：宿主侧实例级配置键的元数据单源——拉壳链读键
//（apps/host boot devModeOf）与设置「通用」面板声明同引本常量
export { DEV_MODE_CONFIG_KEY } from './global-config.ts';
export type { SinglesHostRowOptions, SingleMeta, SingleView } from './singles-row.ts';

// —— 群存储行（cr-576）：groups 行（groups/<gid>/group.json 成员表单写者 +
// group/* RPC 九方法 + 信封扇出 + 成员流合并读面）——
import { makeGroupsHostRow } from './groups-row.ts';
export { makeGroupsHostRow };
// 群读词汇（cr-712 下沉 ac-core-utils 单源）——转发出口保消费面 import 路径不变
export { listGroupConfigs } from 'ac-core-utils';
// —— 宿主 workspace 薄面行（cr-1803）：设置分层工作区层的宿主读口（与壳 WorkspaceShim 同形）——
import { makeWorkspaceHostRow, WorkspaceHostService } from './workspace-row.ts';
export { makeWorkspaceHostRow, WorkspaceHostService };
export type { WorkspaceHostRowOptions } from './workspace-row.ts';
// 工作区登记表（cr-583）：纯函数直读直写（REST 编排住 web-api 行）
export { listWorkspaces, registerWorkspace, updateWorkspace, removeWorkspace, workspacePathOf, workspaceOf, workspaceUnitOf, workspaceSettingsOf } from './workspaces.ts';
export type { WorkspaceRegistration } from './workspaces.ts';
// 工作区文件面（cr-676）：树/预览/直链/上传纯函数（主线 ac-workspace 同语义；
// HTTP 四端点编排住 web-api 行）
export {
  MAX_PREVIEW_BYTES,
  agentWorkdirOf,
  conversationAgentId,
  conversationWorkspaceRoot,
  guessContentType,
  readWorkspaceFile,
  resolveWorkspaceFile,
  saveWorkspaceUpload,
  workspaceTree,
  workspaceTreeBase,
} from './workspace-files.ts';
// lead 票宿主侧只读面（cr-1976）：agents/<leadId>/tickets/ 盘直读纯函数（解析经 ac-ticket-core parseTicket 单源；
// RPC 编排住 ac-host-webui face-shell——不立行；未来立 ctx.tasks 行时零搬运）
export { listAgentTickets, readAgentTicket, ticketStatusOf } from './agent-tickets.ts';
export type { TaskListFilter, TaskListResult, TaskView } from './agent-tickets.ts';
export type {
  WorkspaceContext,
  WorkspaceFileResult,
  WorkspaceNode,
  WorkspaceTreeResult,
  WorkspaceUploadResult,
} from './workspace-files.ts';
export type { GroupsHostRowOptions, GroupMessageView } from './groups-row.ts';

// —— 插件治理面（cr-543）：plugin-registry 行（装载裁决 + 熔断闸门 +
// 行集偏好急救 RPC + client manifest 注入——第三方代码零宿主驻留）——
import { makePluginRegistryRow, PluginRegistryHostService } from './plugin-registry-row.ts';
import type { HostServiceDesk } from './service-desk.ts';
export { makePluginRegistryRow, PluginRegistryHostService };
export type { PluginRegistryHostRowOptions, PluginRowsView, HostRowsView, InstalledView } from './plugin-registry-row.ts';

// —— 宿主能力面行（cr-886）：ipc 契约端点——cr-1121 真动态化：契约 = 注册面
//    聚合（贡献行 timer-face / profile-face 向 hostFaceRegistry 自报），
//    host-face 行不再持有工具清单 ——
import { makeHostFaceRow, makeTimerFaceRow, makeProfileFaceRow } from 'ac-host-face';
import { makeInboundHostRow, makeInboundFaceHostRow, type CustodyBucket } from 'ac-inbound-row';
import { makeAlertsHostRow, makeAlertsFaceHostRow } from 'ac-alerts';
export type { HostFaceRowOptions, HostFaceContribution } from 'ac-host-face';
export { makeTimerFaceRow, makeProfileFaceRow };

/** 行 id → options 形工厂（宿主 boot 按 rowOptionsFor 产物分流装配；fs-source = ac-source-core 直装 cr-1165） */
export const HOST_ROW_FACTORIES: Record<string, ((options: never) => Plugin) | undefined> = {
  usage: makeUsageHostRow as unknown as (options: never) => Plugin,
  timers: makeTimersHostRow as unknown as (options: never) => Plugin,
  'fs-source': ((o: FsSourceRowOptions) => ({ name: 'ac-source-core', apply(c: Context) { c.plugin(FsSourceService, o); } })) as unknown as (options: never) => Plugin,
  'host-face': makeHostFaceRow as unknown as (options: never) => Plugin,
  // cr-1121 真动态化贡献行：boot 面对齐（timer-face 先于 timers 装配——executor
  // use-time 软取 timers，注册面无激活序依赖）
  'timer-face': () => makeTimerFaceRow(),
  'profile-face': makeProfileFaceRow as unknown as (options: never) => Plugin,
  agents: makeAgentsHostRow as unknown as (options: never) => Plugin,
  'plugin-registry': makePluginRegistryRow as unknown as (options: never) => Plugin,
  'auth-registry': makeAuthRegistryRow as unknown as (options: never) => Plugin,
  'agent-admin': makeAgentAdminRow as unknown as (options: never) => Plugin,
  'singles': makeSinglesHostRow as unknown as (options: never) => Plugin,
  'workspace': makeWorkspaceHostRow as unknown as (options: never) => Plugin,
  'session-index': makeSessionIndexRow as unknown as (options: never) => Plugin,
  'group': makeGroupsHostRow as unknown as (options: never) => Plugin,
  // 入向通道（cr-1404 P2）：服务行 + 能力面贡献行（dispatch/conversations）
  'inbound': makeInboundHostRow as unknown as (options: never) => Plugin,
  'inbound-face': makeInboundFaceHostRow as unknown as (options: never) => Plugin,
  // 内部告警枢轴（cr-1984）：服务行 + 能力面贡献行（alert_resolve）
  alerts: makeAlertsHostRow as unknown as (options: never) => Plugin,
  'alerts-face': (() => makeAlertsFaceHostRow()) as unknown as (options: never) => Plugin,
} satisfies Record<string, ((options: never) => Plugin) | undefined>;

export function rowOptionsFor(opts: HostRowOptions): Record<string, unknown> {
  const configOptions: ConfigRowOptions = { root: opts.dataRoot };
  const backupOptions: BackupRowOptions = { root: opts.dataRoot };
  const wsBridgeOptions: WsBridgeRowOptions = {};
  // remote-link（cr-542 单树装配起 Active）：缺省 root = './data'——数据根隔离红线
  // 要求显式锚定（relay 静默待机，不连接）
  const out: Record<string, unknown> = {
    config: configOptions,
    // logger-console 档位（cr-742 控制台格式化）：label 定宽对齐（长名截断
    // 不换行）。颜色不显式声明——Node exporter 缺省按 supports-color 检测：
    // 终端直跑有色、supervisor tee（管道）无色，ANSI 码不落 host-*.log。
    'logger-console': { label: { width: 20, align: 'left' } },
    // 会话级覆盖目录（conv-settings/<conversationId>.json——宿主单写）
    'conv-settings': { root: opts.dataRoot },
    // 独立会话元数据（viewer/sessions/<sid>/session.json——宿主单写）
    // + 标题落盘受理面（cr-672 信封 → cr-1175 批 2 起迁 title.set 服务帧）
    singles: { dataRoot: opts.dataRoot, ...(opts.desk !== undefined ? { desk: opts.desk } : {}) },
    // 宿主 workspace 薄面（cr-1803）：设置分层工作区层读口
    workspace: { dataRoot: opts.dataRoot },
    // 会话指针索引（cr-973）：DB 落 <dataRoot>/index/session-index.db
    'session-index': { dataRoot: opts.dataRoot },
    backup: backupOptions,
    'ws-bridge': wsBridgeOptions,
    'remote-link': { root: opts.dataRoot },
    // 宿主能力面（cr-886）：数据根锚定（ipc 端点 + 契约缓存落点）
    'host-face': { dataRoot: opts.dataRoot },
    // 档案写口贡献行（cr-1121）：数据根锚定（agents 树读改写）
    'profile-face': { dataRoot: opts.dataRoot },
    // fs-source 行（cr-1165）：数据根锚定（物化落 exports/fs/）——配置面
    // source.fs.roots 在 config（行内热重载，改源不重启）
    'fs-source': { dataRoot: opts.dataRoot },
  };
  // usage 行（cr-538 宿主自有形态）：UsageHostRowOptions = 数据根 + 服务台
  //（cr-1175 批 2 起收 usage.report 服务帧）
  if (opts.desk !== undefined) {
    out.usage = { root: opts.dataRoot, desk: opts.desk };
  }
  if (opts.postOffice !== undefined) {
    // timers 行（cr-539）：数据根 + 邮局（唤醒信投递面）+ agents 编辑面
    //（cr-551 单写者收口——entries 写口单源；行集无 agents 行时缺省自带直读写）
    out.timers = opts.agentsEdit !== undefined
      ? { dataRoot: opts.dataRoot, postOffice: opts.postOffice, agentsEdit: opts.agentsEdit }
      : { dataRoot: opts.dataRoot, postOffice: opts.postOffice };
    // group 行（cr-576）：数据根 + 邮局（group/send 扇出 + 成员流预登记）
    // + user 桩（cr-1547：user 群发出站行落 user 域群账本）
    out.group = { dataRoot: opts.dataRoot, postOffice: opts.postOffice, ...(opts.user !== undefined ? { user: opts.user } : {}) };
  }
  // 入向通道行（cr-1404 P2/P3）：数据根 + 邮局（判定投递/分派/终稿回发）+ 服务台（dispatch new 的 session.register）
  // + 壳控制面（cr-1600 取消协作：只取句柄池活壳——含换代后接管的 socket-only 句柄；不走编排面
  // control() 的「按需拉起」兜底：队列随壳生灭，拉起空壳去删队列没有意义）
  if (opts.postOffice !== undefined) {
    const shellPort = opts.shellPort;
    out.inbound = {
      dataRoot: opts.dataRoot, postOffice: opts.postOffice,
      ...(opts.desk !== undefined ? { desk: opts.desk } : {}),
      ...(opts.catalogFile !== undefined ? { catalogFile: opts.catalogFile } : {}),
      ...(shellPort !== undefined ? {
        shellControl: async (agentId: string, frame: Record<string, unknown>) => {
          const handle = shellPort()?.handles().get(agentId);
          return handle === undefined ? null : handle.control(frame);
        },
      } : {}),
      // cr-1613：看护读壳状态镜像（与 shellControl 同一接线口；镜像由 poller 订阅养活，行只读）
      ...(opts.pollerSnapshot !== undefined ? { runStateSnapshot: opts.pollerSnapshot } : {}),
    };
    out['inbound-face'] = { dataRoot: opts.dataRoot };
    // 内部告警枢轴（cr-1984）：数据根 + 邮局（判定信投递）+ 服务台（判定会话 session.register）
    out.alerts = {
      dataRoot: opts.dataRoot, postOffice: opts.postOffice,
      ...(opts.desk !== undefined ? { desk: opts.desk } : {}),
    };
  }
  // auth-registry 行（cr-545；cr-1175 批 2 起经 grant.apply 服务帧）：数据根
  // + 服务台（cr-1520 批 E：回执随 response 返回，不再经邮局投递）
  if (opts.desk !== undefined) {
    out['auth-registry'] = { dataRoot: opts.dataRoot, desk: opts.desk };
  }
  // agents 编辑面行（cr-540）：数据根 + 模板目录（preset-builtin 行在集才注入——
  // 缺席 = 模板面不可用，编辑面按良定义降级）
  // plugin-registry 行（cr-543）：数据根 + 行集目录（偏好视图/撞名对账）
  // + 装卸请求受理面（cr-553；cr-1175 起 desk + 邮局回执/续跑投递）
  out['plugin-registry'] = {
    dataRoot: opts.dataRoot,
    ...(opts.catalogFile !== undefined ? { catalogFile: opts.catalogFile } : {}),
    ...(opts.desk !== undefined ? { desk: opts.desk } : {}),
    ...(opts.postOffice !== undefined ? { postOffice: opts.postOffice } : {}),
  };
  out.agents = opts.templatesDir !== undefined
    ? { dataRoot: opts.dataRoot, templatesDir: opts.templatesDir }
    : { dataRoot: opts.dataRoot };
  return out;
}
