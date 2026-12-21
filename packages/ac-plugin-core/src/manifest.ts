// ============================================================
// ac-plugin-core/src/manifest.ts —— 插件 manifest 类型与校验
//
// src core/agent-config/manifest.ts 的 preview 适配：
//   · provides 收敛为 { tools }（preview 无 hooks 配置域；M25 P2 扩展
//     events 为 Array<string | {name, description}>）
//   · ui.slots 词汇 = 旧 8 UISlotId 永久集（M27 D13/S3——安装期
//     fail-closed；席位级 public 子集裁可在前端 bridge slotCatalog）
//   · permissions 词汇 = fs/network/process/shell/ui + risk（cr-1074 批3
//     D11 信任位——词表见 KNOWN_PERMISSIONS）
// ============================================================
import { isValidContractsRange } from './contracts.ts';

/** manifest.ui 的声明形状 */
export interface PluginUiManifest {
  entry?: string;
  styles?: string[];
  slots?: string[];
  isolated?: boolean;
}

export interface PluginManifest {
  name: string;
  version: string;
  /** 入口文件（相对插件目录；缺省 index.ts） */
  entry: string;
  /** 依赖的 ctx 服务名（装载前检查可满足性） */
  inject?: string[];
  /** 兼容的宿主契约范围（semver range，如 "^1"） */
  contracts?: string;
  /** 行配置（激活时传入 apply） */
  config?: Record<string, unknown>;
  /** 声明的权限（装载边界：超出授予即拒绝 import） */
  permissions?: PluginPermission[];
  /**
   * 供给面声明（M23 E3/G4 对象形状；兼容存量 {tools}——tools 键恒收编为
   * 数组）。用途：① 装载后对账（tools/llmProviders/inboundAdapters 到名字级；
   * events 规约级 warn 不阻断）② 注册制目录行元数据 ③ 可视化分组 ④ 保留字
   * 护栏（F13/G1：tools/llmProviders/inboundAdapters/agents 四面比对内置名
   * 常量表，冲突拒绝）。
   */
  provides?: {
    /** 工具名清单（装载后对账到名字级） */
    tools?: string[];
    /** provider 名清单（对账 ctx.llm 注册面） */
    llmProviders?: string[];
    /**
     * 入向通道适配器 id 清单（cr-1913：对账 ctx.inbound.registerAdapter 注册面）。
     * 声明它的插件代码必须住宿主进程（inbound 行是宿主行）——须同时声明
     * `host` 权限并经人审授予；未授予 = 插件行不进宿主菜单（assembly-governance §二）。
     */
    inboundAdapters?: string[];
    /**
     * 订阅事件名（规约级对账：warn 不阻断）。M25 P2 扩展：
     * `string[]` | `Array<{ name, description? }>`（M23 对账语义兼容——
     * 描述进事件视图声明目录）。
     */
    events?: Array<string | { name: string; description?: string }>;
    /** 携带 UI 扩展（对账 manifest.ui 挂载） */
    ui?: boolean;
    /** 注册的预设 Agent id 清单（保留字护栏 + 对账；G1 agents 面） */
    agents?: string[];
  };
  ui?: PluginUiManifest;
  description?: string;
  author?: string;
}

/** 市场安装的来源锚定（本地发布缺省 local） */
export interface PluginSource {
  kind: 'github' | 'local' | 'tarball';
  repo?: string;
  ref?: string;
  commit?: string;
  /** 原始定位串（如 github:acme/hello#v1） */
  spec?: string;
}

export interface InstalledPluginRecord {
  manifest: PluginManifest;
  /** 相对 plugins 根的目录名（= manifest.name） */
  dir: string;
  owner: string;
  permissions: PluginPermission[];
  hash: string;
  installedAt: string;
  source?: PluginSource;
}

export interface PluginRegistryDoc {
  version: 1;
  plugins: Partial<Record<string, InstalledPluginRecord>>;
}

export interface PluginStagingRecord {
  id: string;
  manifest: PluginManifest;
  sourceDir: string;
  stagedDir: string;
  hash: string;
  owner: string;
  createdAt: string;
  requiredGrants: PluginPermission[];
  source?: PluginSource;
}

interface ManifestValidation {
  ok: boolean;
  errors: string[];
  manifest?: PluginManifest;
}

/**
 * 插件可声明的权限词汇表。`host`（cr-1913）：宿主面信任位——声明它的插件行
 * 装进**宿主进程**（进程内、沙箱外、影响全体 Agent），与 ui/risk 同级人审显式
 * 授予；对话免审安装路径对它恒拒绝（只能经 staging 人审 plugin/approve 勾选）。
 */
export const KNOWN_PERMISSIONS = ['fs', 'network', 'process', 'shell', 'ui', 'risk', 'host'] as const;
export type PluginPermission = (typeof KNOWN_PERMISSIONS)[number];

// ------------------------------------------------------------
// M27 D13（S3）：manifest.ui.slots 可声明词汇 = 旧 8 UISlotId 永久集
//（双读归一——slot-tree §6 收编表；前端归一位 webui slotCatalog.ts，
// 席位级 public 子集裁可在前端账本）。高危替换 seat 门槛：manifest
// 显式声明 + 安装确认面明示（highRiskSlotsOf 供评审载荷）。
// ------------------------------------------------------------

/** manifest.ui.slots 可声明的永久词汇（旧 8 UISlotId） */
export const UI_SLOT_IDS = [
  'perspective',
  'tool-result',
  'message-view',
  'ws-event',
  'settings-tab:global',
  'settings-tab:agent',
  'sidebar-action',
  'global-style',
] as const;
export type UISlotId = (typeof UI_SLOT_IDS)[number];

/** 高危替换 seat（⚠ 名单：整面板/composer 类替换） */
export const HIGH_RISK_UI_SLOTS: readonly UISlotId[] = ['perspective'];

/** manifest.ui 声明中的高危席位清单（安装评审载荷 uiHighRiskSlots 数据源） */
function highRiskSlotsOf(ui: PluginUiManifest | undefined): UISlotId[] {
  return (ui?.slots ?? []).filter((s): s is UISlotId =>
    (HIGH_RISK_UI_SLOTS as readonly string[]).includes(s));
}

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

// ------------------------------------------------------------
// 官方命名空间保留（cr-1075）：插件名不得占官方标识。
// 单源理由：一条规则两个消费面——安装期失败早（validatePluginManifest，
// 用户当场看到可诊断错误）+ 装载期硬闸（壳 plugin-guard，ctx.plugin 之前
// 再拦一次——manifest 被事后改写/绕过安装器时仍 fail-closed）。
// 覆盖面（全仓核实）：93 个官方能力包导出名全 ac-*；壳内工厂行全 shell-*；
// 无名 fiber 的兜底名 root。
// ------------------------------------------------------------

/** 官方命名空间前缀（插件不得占用） */
export const RESERVED_PLUGIN_NAME_PREFIXES: readonly string[] = ['ac-', 'shell-'];

/** 官方保留名（插件不得占用） */
export const RESERVED_PLUGIN_NAMES: readonly string[] = ['root'];

/** 插件名是否占用官方命名空间 */
export function isReservedPluginName(name: string): boolean {
  if (RESERVED_PLUGIN_NAMES.includes(name)) return true;
  return RESERVED_PLUGIN_NAME_PREFIXES.some((p) => name.startsWith(p));
}

/** 占用官方命名空间的拒绝文案（安装期两臂共用单源——manifest 校验
 * errors 与 package 形态门禁 throw 同字面，见 pkg.ts readPluginPackage）
 * cr-1207 */
export function reservedPluginNameError(name: string): string {
  return (
    `name "${name}" 占用官方命名空间（保留前缀：${RESERVED_PLUGIN_NAME_PREFIXES.join(' / ')}；保留名：${RESERVED_PLUGIN_NAMES.join(' / ')}）`
    + '——请改用 <你的id>-<名> 形式'
  );
}
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
// param-case + 可选单冒号段（'settings-tab:global' 旧 8 id 词汇含两枚
// 冒号形——M27 D13 前格式校验实际拒收，属历史漏洞）
const SLOT_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*(:[a-z0-9]+(-[a-z0-9]+)*)?$/;

function isValidRelativePath(p: string): boolean {
  return p.trim() !== '' && !p.includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p);
}

/** 校验并规范化插件 manifest（纯函数；未知字段丢弃） */
export function validatePluginManifest(raw: unknown): ManifestValidation {
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['manifest 必须是 JSON 对象'] };
  }
  const obj = raw as Record<string, unknown>;

  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) errors.push('name 必填');
  else if (!NAME_RE.test(name)) errors.push(`name "${name}" 非法（仅小写字母/数字/连字符，字母数字开头）`);
  else if (isReservedPluginName(name)) {
    errors.push(reservedPluginNameError(name));
  }

  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!version) errors.push('version 必填');
  else if (!VERSION_RE.test(version)) errors.push(`version "${version}" 非法（semver，如 1.0.0）`);

  const entry = obj.entry === undefined ? 'index.ts' : obj.entry;
  if (typeof entry !== 'string' || entry.trim() === '') errors.push('entry 必须是非空字符串');
  else if (!isValidRelativePath(entry)) errors.push('entry 必须是插件目录内的相对路径');

  let inject: string[] | undefined;
  if (obj.inject !== undefined) {
    if (!Array.isArray(obj.inject) || obj.inject.some((d) => typeof d !== 'string')) {
      errors.push('inject 必须是字符串数组');
    } else {
      inject = obj.inject as string[];
    }
  }

  let config: Record<string, unknown> | undefined;
  if (obj.config !== undefined) {
    if (obj.config === null || typeof obj.config !== 'object' || Array.isArray(obj.config)) {
      errors.push('config 必须是对象');
    } else {
      config = obj.config as Record<string, unknown>;
    }
  }

  let permissions: PluginPermission[] | undefined;
  if (obj.permissions !== undefined) {
    if (!Array.isArray(obj.permissions) || obj.permissions.some((p) => typeof p !== 'string')) {
      errors.push('permissions 必须是字符串数组');
    } else {
      for (const p of obj.permissions as string[]) {
        if (!KNOWN_PERMISSIONS.includes(p as PluginPermission)) {
          errors.push(`permissions 含未知权限 "${p}"（可选：${KNOWN_PERMISSIONS.join('/')}）`);
        }
      }
      permissions = obj.permissions as PluginPermission[];
    }
  }

  let contracts: string | undefined;
  if (obj.contracts !== undefined) {
    if (typeof obj.contracts !== 'string') {
      errors.push('contracts 必须是字符串（semver range，如 "^1"）');
    } else if (!isValidContractsRange(obj.contracts)) {
      errors.push(`contracts "${obj.contracts}" 非法（semver range，如 "^1" / ">=1 <2" / "*"）`);
    } else {
      contracts = obj.contracts.trim();
    }
  }

  let ui: PluginUiManifest | undefined;
  const uiDeclared = obj.ui !== undefined;
  if (uiDeclared) {
    if (obj.ui === null || typeof obj.ui !== 'object' || Array.isArray(obj.ui)) {
      errors.push('ui 必须是对象');
    } else {
      const candidate = obj.ui as Record<string, unknown>;
      let uiEntry: string | undefined;
      if (candidate.entry !== undefined) {
        if (typeof candidate.entry !== 'string' || candidate.entry.trim() === '') {
          errors.push('ui.entry 必须是非空字符串');
        } else if (!isValidRelativePath(candidate.entry)) {
          errors.push('ui.entry 必须是插件目录内的相对路径');
        } else {
          uiEntry = candidate.entry;
        }
      }

      let uiStyles: string[] | undefined;
      if (candidate.styles !== undefined) {
        if (!Array.isArray(candidate.styles) || candidate.styles.some((s) => typeof s !== 'string')) {
          errors.push('ui.styles 必须是字符串数组');
        } else {
          for (const s of candidate.styles as string[]) {
            if (!isValidRelativePath(s)) errors.push(`ui.styles 含非法路径 "${s}"（必须是插件目录内的相对路径）`);
          }
          uiStyles = [...new Set(candidate.styles as string[])];
        }
      }

      let uiSlots: string[] | undefined;
      if (candidate.slots !== undefined) {
        if (!Array.isArray(candidate.slots) || candidate.slots.some((s) => typeof s !== 'string')) {
          errors.push('ui.slots 必须是字符串数组');
        } else {
          for (const s of candidate.slots as string[]) {
            if (!SLOT_ID_RE.test(s)) {
              errors.push(`ui.slots 含非法 slot id "${s}"（param-case）`);
            } else if (!UI_SLOT_IDS.includes(s as UISlotId)) {
              // M27 D13 开口策略（S3）：可声明集 = 旧 8 id 永久词汇（安装期
              // fail-closed 更早失败；公开子集的席位级裁可在前端 bridge）
              errors.push(
                `ui.slots 含未公开 slot id "${s}"（可声明：${UI_SLOT_IDS.join('/')}——slot-tree §6 收编表）`,
              );
            }
          }
          uiSlots = [...new Set(candidate.slots as string[])];
        }
      }

      if (candidate.isolated !== undefined && typeof candidate.isolated !== 'boolean') {
        errors.push('ui.isolated 必须是 boolean');
      }

      ui = {
        ...(uiEntry !== undefined ? { entry: uiEntry } : {}),
        ...(uiStyles !== undefined ? { styles: uiStyles } : {}),
        ...(uiSlots !== undefined ? { slots: uiSlots } : {}),
        ...(candidate.isolated !== undefined ? { isolated: candidate.isolated as boolean } : {}),
      };
    }
  }

  // manifest.ui 存在时 ui 权限必须声明（整包原子装载）
  if (uiDeclared && !(permissions ?? []).includes('ui')) {
    errors.push('manifest.ui 存在时 permissions 必须包含 "ui"');
  }

  let provides: PluginManifest['provides'];
  if (obj.provides !== undefined) {
    const value = obj.provides;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push('provides 必须是 { tools, llmProviders, inboundAdapters, events, ui, agents } 对象');
    } else {
      const candidate = value as Record<string, unknown>;
      // 各清单键：字符串数组 → 去重保序；ui → boolean；全部可缺省。
      // events（M25 P2）：string | {name, description?} 混排 → 收编保序。
      const listOf = (key: string): string[] | undefined => {
        const v = candidate[key];
        if (v === undefined) return undefined;
        if (!Array.isArray(v) || v.some((n) => typeof n !== 'string')) {
          errors.push(`provides.${key} 必须是字符串数组`);
          return undefined;
        }
        return [...new Set(v as string[])];
      };
      const tools = listOf('tools');
      const llmProviders = listOf('llmProviders');
      const inboundAdapters = listOf('inboundAdapters');
      const agents = listOf('agents');
      let events: NonNullable<PluginManifest['provides']>['events'];
      {
        const v = candidate.events;
        if (v !== undefined) {
          if (!Array.isArray(v)) {
            errors.push('provides.events 必须是数组（string | {name, description?}）');
          } else {
            const out: Array<string | { name: string; description?: string }> = [];
            for (const item of v) {
              if (typeof item === 'string') {
                out.push(item);
              } else if (item !== null && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
                const desc = (item as { description?: unknown }).description;
                out.push({
                  name: (item as { name: string }).name,
                  ...(typeof desc === 'string' && desc ? { description: desc } : {}),
                });
              } else {
                errors.push('provides.events 条目必须是 string 或 { name, description? }');
              }
            }
            events = out;
          }
        }
      }
      let ui: boolean | undefined;
      if (candidate.ui !== undefined) {
        if (typeof candidate.ui !== 'boolean') errors.push('provides.ui 必须是 boolean');
        else ui = candidate.ui;
      }
      if (tools !== undefined || llmProviders !== undefined || inboundAdapters !== undefined || events !== undefined || agents !== undefined || ui !== undefined) {
        provides = {
          ...(tools !== undefined ? { tools } : {}),
          ...(llmProviders !== undefined ? { llmProviders } : {}),
          ...(inboundAdapters !== undefined ? { inboundAdapters } : {}),
          ...(events !== undefined ? { events } : {}),
          ...(ui !== undefined ? { ui } : {}),
          ...(agents !== undefined ? { agents } : {}),
        };
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const manifest: PluginManifest = {
    name: name as string,
    version: version as string,
    entry: entry as string,
    ...(inject ? { inject } : {}),
    ...(contracts ? { contracts } : {}),
    ...(config ? { config } : {}),
    ...(permissions ? { permissions } : {}),
    ...(provides ? { provides } : {}),
    ...(ui ? { ui } : {}),
    ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
    ...(typeof obj.author === 'string' ? { author: obj.author } : {}),
  };
  return { ok: true, errors: [], manifest };
}

// ============================================================
// 权限授予策略（src plugins/permissions.ts 原样搬运）
// ============================================================

/** 默认授予（无需人工审批） */
export const DEFAULT_GRANTED_PERMISSIONS: readonly PluginPermission[] = ['fs', 'network'];

/** 执行期强制显式授予的权限（可执行任意进程/命令；host = 宿主面信任位，cr-1913） */
export const EXECUTION_EXPLICIT_REQUIRED: readonly PluginPermission[] = ['process', 'shell', 'host'];

/** 人审层需要宿主显式勾选的权限（含 ui——与 process/shell 同级强制；
 * risk = cr-1074 批3 D11——risk 自评被环境采信（allow 直通）的信任位，
 * 人审显式授予，未授予即不可信（建议被覆盖为恒 ask，还能用）；
 * host = cr-1913——宿主面信任位：代码进程内、沙箱外、影响全体 Agent） */
export const REVIEW_EXPLICIT_REQUIRED: readonly PluginPermission[] = ['process', 'shell', 'ui', 'risk', 'host'];

/**
 * 宿主面信任位（cr-1913）：声明它的插件行住宿主进程。装载侧判据单源——
 * installed 行 fit 宿主菜单（ac-rowset-core fitInstalledRows）读 registry
 * 授予快照含本位才放行；对话免审安装路径见 installer 对它恒拒。
 */
export const HOST_FACE_PERMISSION: PluginPermission = 'host';


/** manifest 声明的权限中需要宿主显式授予/审查的集合（去重、保序） */
export function requiredGrants(manifest: PluginManifest): PluginPermission[] {
  const declared = new Set(manifest.permissions ?? []);
  return REVIEW_EXPLICIT_REQUIRED.filter((p) => declared.has(p));
}

/** 默认权限 + 显式 grants 的组合（去重；未知权限抛错） */
export function grantPermissions(grants: unknown): PluginPermission[] {
  const extra = Array.isArray(grants) ? grants : [];
  const out = new Set<PluginPermission>(DEFAULT_GRANTED_PERMISSIONS);
  for (const g of extra) {
    if (typeof g !== 'string') continue;
    if (!KNOWN_PERMISSIONS.includes(g as PluginPermission)) {
      throw new Error(`未知权限 "${g}"（可选：${KNOWN_PERMISSIONS.join('/')}）`);
    }
    out.add(g as PluginPermission);
  }
  return [...out];
}

/** manifest 声明了但未被授予的执行期强制权限（空数组 = 全部满足） */
export function missingPermissions(manifest: PluginManifest, allowed: Iterable<PluginPermission> | undefined): PluginPermission[] {
  const granted = new Set(allowed ?? []);
  const missing = (manifest.permissions ?? []).filter(
    (p) => EXECUTION_EXPLICIT_REQUIRED.includes(p) && !granted.has(p),
  );
  if (manifest.ui && !granted.has('ui')) {
    missing.push('ui');
  }
  return missing;
}

/** 装载前权限检查；未通过抛错（列出缺失项） */
export function assertPermissionsGranted(manifest: PluginManifest, allowed: Iterable<PluginPermission> | undefined): void {
  const missing = missingPermissions(manifest, allowed);
  if (missing.length > 0) {
    throw new Error(`插件 "${manifest.name}" 声明了未授予的权限：${missing.join('/')}（请在注册的 grants / 发布 approve 的授予环节中显式授予）`);
  }
}
