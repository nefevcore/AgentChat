// ============================================================
// ac-client-ui-plugin-registry/client/pluginApi.ts —— 插件域数据面
//（M29 P1-3a 自 settings/api.ts 归域迁入——T3「数据面跟域走」兑现：
// 视图已随行（M28 P2），数据面随视图归位）
//
// 形态：rpc 必传（RpcClientFace 契约面——消费组件经
// useClientContext()?.rpc 取用 + 早退守卫，M27.2 先例形态；不再复制
// settings 的 defaultRpc 缺省包装层）。
// 类型词汇（PluginCatalog/StagingRecord 等）仍 type-import 自
// settings/types.ts（弱依赖——契约词汇型面，运行时零依赖）。
// 留守 settings 的域外函数：get/setEventPolicy（全局治理配置——
// M29 开工裁决定留守）、get/setGlobalSetting（全局默认层 = config 域）。
//
// cr-1681：插件库视图收窄为 发现 / 已安装 / 待审——行偏好（rows/*）、反依赖
// 图、事件链（events/*）、市场（market/*）、会话装载各面在此无视图消费方，
// 但契约保留（契约锁见 tests/plugin-registry-data.test.ts）：基座装配视图
// 回归时直连，勿当死代码清除。
// cr-1682：基座装配视图落地——新增 ⑪ 基座装配面（base/catalog 行目录 +
// base/layer-get|set 用户层 + webui/rows 界面行 + agents 名册 / 装配视图）。
// getCatalog / getLibrary / getPluginCatalog 的宿主 RPC（plugin/loaded ·
// plugin/extension-catalog · plugin/dev-scan）已不在宿主注册面——调用即
// 抛；其消费视图（ExtToolsPane 插件视图）随 cr-1682 退役，函数与契约锁
// 暂留（会话装载面 registerSessionPlugin 等仍由壳侧行使用）。
// ============================================================
import type {
  PluginCatalog,
  PluginLibrary,
  PluginInfo,
  StagingRecord,
  StagingFileInfo,
  StagingFileContent,
  EventChainEntry,
  EventDescriptionEntry,
} from 'ac-client-ui-settings/client/api';
import { highRiskOf } from 'ac-client-ui-settings/client/api';

type Rpc = { call<T>(method: string, params?: Record<string, unknown>): Promise<T> };

// ── 插件/工具目录（plugin/rows + extension-catalog + loaded + installed
//    + tools/list 五源合成；M22 P2：扩展目录归后端）。行组合制：内置能力
//    全是装配行（不经 pluginRegistry）。按名去重：
//    · 同名 loaded + installed → 合并为一条 source 'installed'（installed 信息优先）
//    · rows 与动态插件撞名 → 动态插件信息优先，rows 只补缺 ──
export async function getCatalog(rpc: Rpc): Promise<PluginCatalog> {
  const [loadedR, installedR, rowsR, toolsR, extR] = await Promise.all([
    rpc.call<{
      loaded?: Array<Record<string, any>>;
      failed?: Array<{ name: string; error: string }>;
      /** 熔断跳过（M23 G9 第四态徽章） */
      skipped?: Array<{ name: string; reason: string; count: number }>;
      /** 安全模式（M23 L8 横幅） */
      safeMode?: boolean;
    }>('plugin/loaded'),
    rpc.call<{ installed?: Array<Record<string, any>> }>('plugin/installed'),
    // 装配行清单（旧后端无此面 → 容忍为空，退回旧两源合成）
    rpc.call<{ rows?: Array<Record<string, any>> }>('plugin/rows').catch(() => ({ rows: [] })),
    rpc.call<{ tools?: Array<{ name: string; description?: string; requiredTags?: string[]; owner?: string; parameters?: Record<string, unknown> }> }>('tools/list'),
    // 扩展目录（M22 D4①；旧后端无此面 → 容忍为空）
    rpc.call<{ extensions?: Array<Record<string, any>> }>('plugin/extension-catalog').catch(() => ({ extensions: [] })),
  ]);
  const byName = new Map<string, PluginInfo>();
  // ① cordis 装配行（内置基线；后续动态源同名覆盖）。描述取行包
  //  package.json（后端 plugin/rows 解析）；origin==='internal' 的进程
  //  内部行（loader/include/内联回调）不是可辨识能力，过滤不进目录。
  //  origin==='dynamic'（M23 F11）在这里不进目录——动态行在「Agent 开发行」
  //  区单独呈现，plugins 合成由下方 loaded/installed 源覆盖。
  for (const r of rowsR.rows ?? []) {
    const name = String(r.name ?? '');
    if (!name || name === '(anonymous)') continue;
    if (r.origin === 'internal' || r.origin === 'dynamic') continue;
    const description = typeof r.description === 'string' && r.description
      ? r.description
      : '装配行（行组合制内置能力）';
    byName.set(name, {
      name,
      label: name,
      description,
      source: 'builtin',
      ...(typeof r.version === 'string' && r.version ? { version: r.version } : {}),
    });
  }
  // ② 动态装载行（manifest 映射；sessionOnly → session 源）
  for (const l of loadedR.loaded ?? []) {
    const m = (l.manifest ?? {}) as Record<string, any>;
    const name = String(l.name ?? m.name ?? '');
    if (!name) continue;
    byName.set(name, {
      name, label: name,
      source: l.sessionOnly === true ? 'session' : 'builtin',
      ...(m.description ?? l.description ? { description: String(m.description ?? l.description) } : {}),
      ...(m.version ? { version: String(m.version) } : {}),
      ...(Array.isArray(m.permissions) ? { permissions: m.permissions as PluginInfo['permissions'] } : {}),
      ...(Array.isArray(l.allowedPermissions) ? { grantedPermissions: l.allowedPermissions as PluginInfo['grantedPermissions'] } : {}),
      ...(l.dir ? { dir: String(l.dir) } : {}),
      // 供给面透传（M23 G4 修复的一半：manifest.provides → PluginInfo）
      ...(m.provides && typeof m.provides === 'object' ? { provides: m.provides as PluginInfo['provides'] } : {}),
      // 非隔离 UI 透传（M23 F7/F8：manifest.ui.isolated === false → 徽章）
      ...(m.ui?.isolated === false ? { uiNonIsolated: true } : {}),
      // 高危 UI 席位透传（M27 D13：⚠ 名单——安装确认面明示）
      ...(highRiskOf(m.ui?.slots).length > 0 ? { uiHighRiskSlots: highRiskOf(m.ui?.slots) } : {}),
    });
  }
  // ③ 已安装（manifest 映射；与 loaded 撞名 → 合并为一条 source 'installed'）
  for (const l of installedR.installed ?? []) {
    const m = (l.manifest ?? {}) as Record<string, any>;
    const name = String(m.name ?? l.name ?? '');
    if (!name) continue;
    const prev = byName.get(name);
    byName.set(name, {
      ...(prev ?? { name, label: name }),
      name, label: name, source: 'installed',
      ...(m.description ?? l.description ? { description: String(m.description ?? l.description) } : {}),
      ...(m.version ?? l.version ? { version: String(m.version ?? l.version) } : {}),
      ...(Array.isArray(l.permissions) ? { permissions: l.permissions as PluginInfo['permissions'] } : {}),
      ...(l.owner ? { owner: String(l.owner) } : {}),
      ...(l.installedAt ? { installedAt: String(l.installedAt) } : {}),
      // 供给面透传（M23 G4 修复的一半：manifest.provides → PluginInfo）
      ...(m.provides && typeof m.provides === 'object' ? { provides: m.provides as PluginInfo['provides'] } : {}),
      // 非隔离 UI 透传（M23 F7/F8：installed 的 manifest 同样可能带 ui）
      ...(m.ui?.isolated === false ? { uiNonIsolated: true } : {}),
      // 高危 UI 席位透传（M27 D13：同 loaded 组）
      ...(highRiskOf(m.ui?.slots).length > 0 ? { uiHighRiskSlots: highRiskOf(m.ui?.slots) } : {}),
    });
  }
  return {
    plugins: [...byName.values()],
    rows: (rowsR.rows ?? []).map((r) => ({
      name: String(r.name ?? ''),
      fibers: Number(r.fibers ?? 0),
      active: r.active === true,
      // origin 三值直传（M23 F11：'dynamic' = Agent 开发行；缺省/未知 → package）
      origin: (r.origin === 'internal' || r.origin === 'dynamic' ? r.origin : 'package') as PluginCatalog['rows'][number]['origin'],
      ...(typeof r.description === 'string' && r.description ? { description: r.description } : {}),
      ...(typeof r.version === 'string' && r.version ? { version: r.version } : {}),
      ...(typeof r.owner === 'string' && r.owner ? { owner: r.owner } : {}),
      // yml/include 树行 id（M24 P4：行偏好层开关锚点）
      ...(typeof r.entryId === 'string' && r.entryId ? { entryId: r.entryId } : {}),
    })),
    extensions: (extR.extensions ?? []) as PluginCatalog['extensions'],
    tools: (toolsR.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description ?? '',
      requiredTags: t.requiredTags ?? [],
      // 注册方行名（注册即归属；工具目录按来源行分组折叠的锚点）
      ...(t.owner ? { owner: t.owner } : {}),
      ...(t as any).parameters ? { parameters: (t as any).parameters } : {},
    })),
    // 装载状态（安装卡片三态徽章——M22 D6；G9 起扩第四态 + 安全模式）
    loaded: (loadedR.loaded ?? []).map((l) => String(l.name ?? '')),
    failed: loadedR.failed ?? [],
    skipped: loadedR.skipped ?? [],
    safeMode: loadedR.safeMode === true,
  };
}

/** ③ 插件库：已安装 + 待审暂存 + 开发扫描（M22 D7：dev = plugin/dev-scan） */
export async function getLibrary(rpc: Rpc): Promise<PluginLibrary> {
  const [installedR, stagingR, devR] = await Promise.all([
    rpc.call<{ installed?: Array<Record<string, any>> }>('plugin/installed'),
    rpc.call<{ staging?: Array<Record<string, any>> }>('plugin/staging-list'),
    // dev 扫描 + 数据根（旧后端无此面 → 容忍为空）
    rpc.call<{ root?: string; dev?: Array<Record<string, any>> }>('plugin/dev-scan').catch(() => ({}) as { root?: string; dev?: Array<Record<string, any>> }),
  ]);
  return {
    installed: (installedR.installed ?? []).map((l) => {
      const m = (l.manifest ?? {}) as Record<string, any>;
      const name = String(m.name ?? l.name ?? '');
      return {
        name,
        label: name,
        source: 'installed' as const,
        ...(m.version ?? l.version ? { version: String(m.version ?? l.version) } : {}),
        ...(m.description ?? l.description ? { description: String(m.description ?? l.description) } : {}),
        ...(Array.isArray(l.permissions) ? { permissions: l.permissions as PluginInfo['permissions'] } : {}),
        ...(l.owner ? { owner: String(l.owner) } : {}),
        ...(l.dir ? { dir: String(l.dir) } : {}),
        ...(l.installedAt ? { installedAt: String(l.installedAt) } : {}),
        // 供给面透传（M23 G4：已安装卡片"提供 N 工具/M provider/K 事件"行）
        ...(m.provides && typeof m.provides === 'object' ? { provides: m.provides as PluginInfo['provides'] } : {}),
        // 非隔离 UI 透传（M23 F7/F8：已安装卡片徽章数据源 = 本映射）
        ...(m.ui?.isolated === false ? { uiNonIsolated: true } : {}),
        // 高危 UI 席位透传（M27 D13：已安装卡片徽章）
        ...(highRiskOf(m.ui?.slots).length > 0 ? { uiHighRiskSlots: highRiskOf(m.ui?.slots) } : {}),
      };
    }),
    staging: (stagingR.staging ?? []) as unknown as StagingRecord[],
    dev: (devR.dev ?? []) as PluginLibrary['dev'],
    ...(devR.root ? { root: devR.root } : {}),
  };
}

// ── ③a' 包面直连（cr-1681：插件库「已安装 / 待审」页签数据源）——安装记录与
//    暂存记录走 plugin/installed · plugin/staging-list 原形直传（哈希 / 来源
//    锚定 / 权限 / 供给面齐全——包卡与详情抽屉同源）；健康徽章走
//    plugin/healthz（熔断 / 登记断裂 / 物化缺席对账） ──

/** 包来源锚定（市场安装 = PluginSource 原形；本地免审定型可缺省） */
export interface PkgSource {
  kind: 'github' | 'local' | 'tarball';
  repo?: string;
  ref?: string;
  commit?: string;
  /** 原始定位串（npm:<name>@<ver> / github:<owner/repo>#<ref>） */
  spec?: string;
}

/** 供给面声明（manifest.provides 原形——包卡「工具 N / 事件 N / 界面」摘要源） */
export interface PkgProvides {
  tools?: string[];
  llmProviders?: string[];
  /** 入向通道适配器 id（cr-1913——宿主面扩展，须配 host 权限） */
  inboundAdapters?: string[];
  events?: Array<string | { name: string }>;

  ui?: boolean;
  agents?: string[];
}

/** 安装记录（plugin/installed.installed——ac-plugin-core InstalledPluginRecord 原形） */
export interface InstalledPkg {
  manifest: {
    name: string;
    version: string;
    description?: string;
    provides?: PkgProvides;
    ui?: { isolated?: boolean; slots?: string[] };
  };
  /** 相对插件库根的目录名（= manifest.name） */
  dir: string;
  owner: string;
  /** 已授予的权限 */
  permissions: string[];
  hash: string;
  installedAt: string;
  source?: PkgSource;
  /** 非隔离 UI（manifest.ui.isolated === false——可读会话流 / 以用户身份调 RPC） */
  uiNonIsolated?: boolean;
  /** 高危 UI 席位（M27 D13 ⚠ 名单：整面板替换） */
  uiHighRiskSlots?: string[];
}

/** 暂存记录（plugin/staging-list——StagingRecord 超集：后端另带描述 / 供给面 / 来源锚定） */
export type StagingPkg = StagingRecord & {
  manifest: { description?: string; provides?: PkgProvides };
  source?: PkgSource;
};

/** 安装态健康项（plugin/healthz——registry.json × plugins/ 物化 × installed.yml 三方对账） */
export interface PkgHealth {
  name: string;
  version: string;
  /** registry.json 记录在场 */
  registered: boolean;
  /** plugins/<name>/ 物化在场 */
  materialized: boolean;
  /** installed.yml 登记在场 */
  documented: boolean;
  /** 备份口径恢复钩子命中（物化缺席） */
  needsReinstall: boolean;
  /** 熔断（load-health 连败停用） */
  loadDisabled: boolean;
  /** 异常态汇总（空 = 健康） */
  issues: string[];
}

export async function getInstalled(rpc: Rpc): Promise<{ installed: InstalledPkg[]; warnings: string[] }> {
  const r = await rpc.call<{ installed?: InstalledPkg[]; warnings?: string[] }>('plugin/installed');
  const slotsOf = (p: InstalledPkg): string[] => highRiskOf(p.manifest.ui?.slots);
  return {
    installed: (r.installed ?? []).map((p) => ({
      ...p,
      ...(p.manifest.ui?.isolated === false ? { uiNonIsolated: true } : {}),
      ...(slotsOf(p).length > 0 ? { uiHighRiskSlots: slotsOf(p) } : {}),
    })),
    warnings: r.warnings ?? [],
  };
}

export async function getStaging(rpc: Rpc): Promise<{ staging: StagingPkg[] }> {
  const r = await rpc.call<{ staging?: StagingPkg[] }>('plugin/staging-list');
  return { staging: r.staging ?? [] };
}

/** 健康对账缺面容忍（旧后端无此面 → 空清单：包卡不出健康徽章，不阻断） */
export async function getHealth(rpc: Rpc): Promise<{ entries: PkgHealth[]; warnings: string[] }> {
  const r = await rpc
    .call<{ entries?: PkgHealth[]; warnings?: string[] }>('plugin/healthz')
    .catch(() => ({}) as { entries?: PkgHealth[]; warnings?: string[] });
  return { entries: r.entries ?? [], warnings: r.warnings ?? [] };
}

// ── ③b 目录信息架构（M24 P3/P4：plugin/catalog 两分组 + 待审并入） ──

/** 内置组行（包源清单；装配状态与 cordis registry 交叉） */
export interface CatalogBuiltinRow {
  name: string;
  version?: string;
  description?: string;
  assembled: boolean;
  fibers: number;
  /** yml 裸行 id（含未装配/强制停用行——插件库「插件目录」页签停用开关的锚点） */
  entryId?: string;
}

/** 本地组行（registry ∪ devScan ∪ 会话装载；state 含待审外的六态） */
export interface CatalogLocalRow {
  name: string;
  version?: string;
  description?: string;
  owner?: string;
  dir?: string;
  state: 'loaded' | 'installed' | 'failed' | 'skipped' | 'dev' | 'pending';
  error?: string;
  reason?: string;
  sessionOnly?: boolean;
  uiNonIsolated?: boolean;
  /** 高危 UI 席位（M27 D13 ⚠ 名单：perspective 整面板替换——确认面明示） */
  uiHighRiskSlots?: string[];
  provides?: Record<string, unknown>;
  permissions?: string[];
}

/** 待审暂存（并入本地组徽章态） */
export interface CatalogPendingRow {
  pendingId: string;
  name: string;
  version: string;
  owner: string;
  requiredGrants: string[];
  createdAt: string;
}

/** 目录（M24 P3：plugin/catalog RPC 直连）。
 *  不再吞错（2026-08-30 事故：旧后端容忍 .catch(()=>({})) 把「RPC 面下线」
 *  也吞成空清单——降级态必须上抛，宿主记 pluginCatalogError、UI 呈现
 *  错误横幅 + 急救区，而非误导性"内置目录为空"） */
export async function getPluginCatalog(rpc: Rpc): Promise<{
  builtin: CatalogBuiltinRow[];
  note?: string;
  local: CatalogLocalRow[];
  pending: CatalogPendingRow[];
}> {
  const r = await rpc.call<{ builtin?: any[]; note?: string; local?: any[]; pending?: any[] }>('plugin/catalog');
  return {
    builtin: (r.builtin ?? []) as CatalogBuiltinRow[],
    ...(r.note ? { note: r.note } : {}),
    local: (r.local ?? []) as CatalogLocalRow[],
    pending: (r.pending ?? []) as CatalogPendingRow[],
  };
}

// ── ③c 插件市场（M24 P5：market/search + market/stage） ──

/** 市场搜索结果条目 */
export interface MarketResult {
  source: 'npm' | 'github';
  name: string;
  version?: string;
  description?: string;
  downloads?: number;
  stars?: number;
  url?: string;
  spec: string;
}

export async function marketSearch(query: string, rpc: Rpc): Promise<{ results: MarketResult[] }> {
  const r = await rpc.call<{ results?: MarketResult[] }>('market/search', { query });
  return { results: r.results ?? [] };
}

/** 市场安装 → 暂存待人审（来源锚定随行返回） */
export async function marketStage(
  spec: string,
  owner: string,
  rpc: Rpc,
): Promise<{ staging: StagingRecord; source: Record<string, unknown> }> {
  const r = await rpc.call<{ staging?: Record<string, any>; source?: Record<string, unknown> }>('market/stage', { spec, owner });
  return { staging: r.staging as unknown as StagingRecord, source: r.source ?? {} };
}

/** ③ 发布第一阶段：暂存待审 */
export async function stagePlugin(dir: string, owner: string, rpc: Rpc): Promise<{ staging: StagingRecord }> {
  const r = await rpc.call<{ staging?: Record<string, any> }>('plugin/stage', { dir, owner });
  return { staging: r.staging as unknown as StagingRecord };
}

/** ③ 人审通过后安装（grants 为 UI 勾选结果） */
export async function approvePlugin(id: string, grants: string[], rpc: Rpc): Promise<{ installed: PluginInfo }> {
  const r = await rpc.call<{ installed?: Record<string, any> }>('plugin/approve', { id, grants });
  return { installed: { name: String(r.installed?.name ?? ''), label: String(r.installed?.name ?? ''), source: 'installed' } };
}

/** ③ 拒绝暂存 */
export async function rejectPlugin(id: string, rpc: Rpc): Promise<{ success: true }> {
  await rpc.call('plugin/reject', { id });
  return { success: true };
}

/** ③ 卸载已安装插件 */
export async function uninstallPlugin(name: string, rpc: Rpc): Promise<{ success: true; backupDir?: string }> {
  const r = await rpc.call<{ uninstalled?: { backupDir?: string } }>('plugin/uninstall', { name });
  return { success: true, ...(r.uninstalled?.backupDir ? { backupDir: r.uninstalled.backupDir } : {}) };
}

// ── ④ 会话级插件（preview plugin/load sessionOnly + reload/unload） ──

export async function getSessionPlugins(rpc: Rpc): Promise<{ plugins: PluginInfo[] }> {
  const r = await rpc.call<{ loaded?: Array<Record<string, any>> }>('plugin/loaded');
  return {
    // 只取会话级装载（sessionOnly===true）——已安装插件的 boot 装载不是
    // "会话插件"（B3：混入会让 dev 卡片的 loaded 徽章与卸载语义错位）
    plugins: (r.loaded ?? [])
      .filter((l) => l.sessionOnly === true)
      .map((l) => ({
        name: String(l.name ?? l.id ?? ''),
        label: String(l.name ?? ''),
        source: 'session' as const,
        ...(l.dir ? { dir: String(l.dir) } : {}),
        ...(l.agentId ? { owner: String(l.agentId) } : {}),
      })),
  };
}

export async function registerSessionPlugin(
  dir: string,
  agentId: string | undefined,
  grants: string[] | undefined,
  rpc: Rpc,
): Promise<{ status: 'loaded' | 'replaced'; plugin: PluginInfo }> {
  // 后端 plugin/load 读 agentId（会话装载归属 Agent；B2：此前发 owner 字段名错配）
  const r = await rpc.call<{ status?: string; name?: string }>('plugin/load', { dir, sessionOnly: true, ...(agentId ? { agentId } : {}), ...(grants ? { grants } : {}), watch: true });
  return { status: r.status === 'replaced' ? 'replaced' : 'loaded', plugin: { name: String(r.name ?? ''), label: String(r.name ?? ''), source: 'session' } };
}

export async function unloadSessionPlugin(name: string, rpc: Rpc): Promise<{ success: true }> {
  await rpc.call('plugin/unload', { name });
  return { success: true };
}

/** ⑤ 权限词汇表（plugin/permissions → PluginPermissionsView） */
export async function getPermissions(rpc: Rpc): Promise<import('ac-client-ui-settings/client/api').PluginPermissionsView> {
  const r = await rpc.call<{
    permissions?: string[];
    defaultGrants?: string[];
    executionExplicitRequired?: string[];
    reviewExplicitRequired?: string[];
  }>('plugin/permissions');
  return {
    vocabulary: (r.permissions ?? []) as import('ac-client-ui-settings/client/api').PluginPermissionsView['vocabulary'],
    defaultGranted: (r.defaultGrants ?? []) as import('ac-client-ui-settings/client/api').PluginPermissionsView['defaultGranted'],
    explicitRequired: [...(r.executionExplicitRequired ?? []), ...(r.reviewExplicitRequired ?? [])] as import('ac-client-ui-settings/client/api').PluginPermissionsView['explicitRequired'],
  };
}

/** ⑥ 暂存目录文件树（人审） */
export async function getStagingTree(id: string, rpc: Rpc): Promise<{ files: StagingFileInfo[] }> {
  const r = await rpc.call<{ files?: Array<Record<string, any>> }>('plugin/staging-files', { id });
  return { files: (r.files ?? []) as unknown as StagingFileInfo[] };
}

/** ⑥ 暂存文件内容（人审只读） */
export async function getStagingFile(id: string, path: string, rpc: Rpc): Promise<StagingFileContent> {
  const r = await rpc.call<{ content?: string }>('plugin/staging-file', { id, path });
  return { path, content: String(r.content ?? '') };
}

// ── ⑩ 反依赖图（M25 P3：停用承重行级联警告 + 保护行标记） ──

/** 反依赖图行节点（plugin/dep-graph；旧后端无此面 → 容忍为空） */
export async function getDepGraph(
  rpc: Rpc,
): Promise<{
  rows: Array<{ name: string; deps: string[]; rowDeps: string[]; dependents: string[]; protected: boolean }>;
  note?: string;
}> {
  const r = await rpc
    .call<{ rows?: Array<{ name: string; deps: string[]; rowDeps: string[]; dependents: string[]; protected: boolean }>; note?: string }>('plugin/dep-graph')
    .catch(() => ({}) as { rows?: never[]; note?: string });
  return { rows: r.rows ?? [], ...(r.note ? { note: r.note } : {}) };
}

// ── ⑦ 行集偏好层（rows/list | rows/set | rows/reset——cr-1116 重接：
//    plugin/patch-* 后端 cr-485 起恒 throw；偏好文件 = host-rows.json，
//    恒冷生效（无热通道，重启宿主后装载）） ──

/** 行集偏好视图行（rows/list 的 rows 条目——host 行全集 × 偏好合成） */
export interface RowPrefEntry {
  id: string;
  disabled: boolean;
  description?: string;
}

/** 行集偏好清单（只读；warnings = 派生告警透出给前端呈现） */
export async function getRowPrefs(rpc: Rpc): Promise<{ rows: RowPrefEntry[]; file: string; warnings: string[] }> {
  const r = await rpc.call<{ rows?: RowPrefEntry[]; file?: string; warnings?: string[] }>('rows/list');
  return {
    rows: Array.isArray(r.rows) ? r.rows : [],
    file: typeof r.file === 'string' ? r.file : '',
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
  };
}

/** 写一条行偏好（upsert 原子写；disabled=false = 删条目）。恒冷生效——重启宿主后装载。 */
export async function setRowPref(
  id: string,
  disabled: boolean,
  rpc: Rpc,
): Promise<{ rows: RowPrefEntry[]; file: string }> {
  const r = await rpc.call<{ rows?: RowPrefEntry[]; file?: string }>('rows/set', { id, disabled });
  return { rows: Array.isArray(r.rows) ? r.rows : [], file: typeof r.file === 'string' ? r.file : '' };
}

/** 清空偏好文件（恢复出厂全量装配；恒冷生效——重启宿主后装载） */
export async function resetRowPrefs(rpc: Rpc): Promise<{ rows: RowPrefEntry[]; file: string }> {
  const r = await rpc.call<{ rows?: RowPrefEntry[]; file?: string }>('rows/reset');
  return { rows: Array.isArray(r.rows) ? r.rows : [], file: typeof r.file === 'string' ? r.file : '' };
}

// ── ⑧ 事件执行链（M23 P4：events/listeners 静态读出） ──

/** 事件执行链（按事件名排序；listeners 数组序 = waterfall 执行序；owner = 裸 fiber 名） */
export async function getEventListeners(rpc: Rpc): Promise<{ events: EventChainEntry[] }> {
  const r = await rpc.call<{ events?: EventChainEntry[] }>('events/listeners');
  return { events: Array.isArray(r.events) ? r.events : [] };
}

// ── ⑨ 事件描述声明（M25 P2） ──

/** 事件描述声明 × 执行链交叉（events/descriptions；旧后端无此面 → 容忍为空） */
export async function getEventDescriptions(
  rpc: Rpc,
): Promise<{ descriptions: EventDescriptionEntry[]; chains: Record<string, EventChainEntry['listeners']> }> {
  const r = await rpc
    .call<{ descriptions?: EventDescriptionEntry[]; chains?: Record<string, EventChainEntry['listeners']> }>('events/descriptions')
    .catch(() => ({}) as { descriptions?: EventDescriptionEntry[]; chains?: Record<string, EventChainEntry['listeners']> });
  return {
    descriptions: Array.isArray(r.descriptions) ? r.descriptions : [],
    chains: r.chains ?? {},
  };
}

// ── ⑪ 基座装配面（cr-1682：设置 → 插件与装配 的四基座视图——行目录 /
//    用户层 / 界面行 / Agent 装配。宿主侧注册面：ac-host-rows plugin-registry
//    行的 base/* + apps/ui webui-v3 行的 webui/rows + agent-admin 行的
//    agents/assembly|update） ──

/** 基座种类（host = 宿主进程 / shell = Agent 壳 / webui = 界面） */
export type BaseProc = 'host' | 'shell' | 'webui';

/** 行目录条目（base/catalog——出厂行 ∪ 第三方行；zone/requires/path 透传） */
export interface BaseRow {
  id: string;
  tree: 'host' | 'shell';
  /** 分区（仅壳行）：skeleton = 骨架恒装 / capability = 能力可装备 */
  zone?: 'skeleton' | 'capability';
  /** 包路径（去 link: 的仓库相对路径） */
  path?: string;
  requires?: string[];
  description?: string;
  /** 行内 config 键面自述（缺席 = 行未自述——配置面按键名推断） */
  configKeys?: string[];
  /** 第三方行 = 来源插件包名 */
  plugin?: string;
}

export async function getBaseCatalog(rpc: Rpc): Promise<{ rows: BaseRow[]; warnings: string[] }> {
  const r = await rpc.call<{ rows?: BaseRow[]; warnings?: string[] }>('base/catalog');
  return { rows: Array.isArray(r.rows) ? r.rows : [], warnings: Array.isArray(r.warnings) ? r.warnings : [] };
}

/** 用户层条目（<proc>.patch.yml——停用 / 豁免 / 行内 config 三词形） */
export interface LayerEntry {
  id: string;
  disabled?: boolean;
  /** 停用豁免的 Agent id（仅 shell 层有意义——宿主 / 界面无 Agent 维度） */
  except?: string[];
  config?: Record<string, unknown>;
  /** 实现替换（读面透出；本视图不开编辑——写回时原样保留） */
  replace?: string;
}

export interface LayerView {
  entries: LayerEntry[];
  file: string;
  warnings: string[];
}

export async function getLayer(rpc: Rpc, proc: BaseProc): Promise<LayerView> {
  const r = await rpc.call<{ entries?: LayerEntry[]; file?: string; warnings?: string[] }>('base/layer-get', { proc });
  return {
    entries: Array.isArray(r.entries) ? r.entries : [],
    file: typeof r.file === 'string' ? r.file : '',
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
  };
}

/** 写用户层（整写——entries 即层全文；恒冷生效：宿主 / 界面 = 重启宿主，壳 = 重启受影响 Agent 壳） */
export async function setLayer(rpc: Rpc, proc: BaseProc, entries: LayerEntry[]): Promise<LayerView> {
  const r = await rpc.call<{ entries?: LayerEntry[]; file?: string; warnings?: string[] }>('base/layer-set', { proc, entries });
  return {
    entries: Array.isArray(r.entries) ? r.entries : [],
    file: typeof r.file === 'string' ? r.file : '',
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
  };
}

/** 界面行（webui/rows——基座点名 ∪ installed 登记 + 停用态） */
export interface WebuiRow {
  id: string;
  pkg: string;
  /** 出厂行（基座点名） */
  factory: boolean;
  /** 被用户层 / installed 登记 disabled——不进 wire */
  disabled: boolean;
  /** installed.yml 登记的第三方 web 行 */
  installed: boolean;
}

export async function getWebuiRows(rpc: Rpc): Promise<{ rows: WebuiRow[]; warnings: string[] }> {
  const r = await rpc.call<{ rows?: WebuiRow[]; warnings?: string[] }>('webui/rows');
  return { rows: Array.isArray(r.rows) ? r.rows : [], warnings: Array.isArray(r.warnings) ? r.warnings : [] };
}

/** Agent 名册条目（agents/list——基座左树 Agent 子节点） */
export interface AgentBriefInfo {
  id: string;
  name?: string;
  virtual?: boolean;
  hasAvatar?: boolean;
  avatarVersion?: string;
}

export async function listAgents(rpc: Rpc): Promise<{ agents: AgentBriefInfo[] }> {
  const r = await rpc.call<{ agents?: AgentBriefInfo[] }>('agents/list');
  return { agents: Array.isArray(r.agents) ? r.agents : [] };
}

/** Agent 装配视图（agents/assembly——tools.include 即菜单行 id 清单；settings = 行内 config 差异层） */
export interface AgentAssembly {
  agentId: string;
  /** 装备的行 id（含骨架行——由后端投影：骨架 ∪ 菜单片段） */
  rows: string[];
  /** 本 Agent 的行内 config（单元名 → 对象；只存差异项） */
  settings: Record<string, unknown>;
  /** 生效工具名（活壳注册面——不可知时为空） */
  enabledTools: string[];
  /** 工具目录（名称 → 注册方行 owner） */
  tools: Array<{ name: string; owner?: string }>;
}

export async function getAgentAssembly(rpc: Rpc, agentId: string): Promise<AgentAssembly> {
  const r = await rpc.call<{ assembly?: Record<string, unknown> }>('agents/assembly', { agentId });
  const a = (r.assembly ?? {}) as {
    tools?: { include?: unknown; enabled?: unknown; catalog?: unknown };
    settings?: { configs?: unknown };
  };
  const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    agentId,
    rows: strArray(a.tools?.include),
    settings: a.settings?.configs && typeof a.settings.configs === 'object' && !Array.isArray(a.settings.configs)
      ? { ...(a.settings.configs as Record<string, unknown>) }
      : {},
    enabledTools: strArray(a.tools?.enabled),
    tools: (Array.isArray(a.tools?.catalog) ? a.tools!.catalog as Array<Record<string, unknown>> : [])
      .map((t) => ({ name: String(t.name ?? ''), ...(typeof t.owner === 'string' && t.owner ? { owner: t.owner } : {}) })),
  };
}

/** 写 Agent 装配（agents/assembly/update——rows 全量意图 + settings 单元补丁；null = 删单元） */
export async function setAgentAssembly(
  rpc: Rpc,
  agentId: string,
  patch: { rows?: { include?: string[]; exclude?: string[] }; settings?: Record<string, Record<string, unknown> | null> },
): Promise<AgentAssembly> {
  await rpc.call('agents/assembly/update', { agentId, patch });
  return getAgentAssembly(rpc, agentId);
}

/** 全局默认层（config/get → settings；行内 config 的「全局默认」归因源——沿用 config 域通道） */
export async function getGlobalSettings(rpc: Rpc): Promise<Record<string, unknown>> {
  const r = await rpc.call<{ config?: Record<string, unknown> }>('config/get');
  const s = r.config?.settings;
  return s && typeof s === 'object' && !Array.isArray(s) ? { ...(s as Record<string, unknown>) } : {};
}

