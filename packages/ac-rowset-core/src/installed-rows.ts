// ============================================================
// installed-rows.ts —— installed.yml 登记簿 → 反向适配分析（cr-908 /
// cr-1001 菜单合流 / cr-1004 §三：基座分析包，非包投影基座）
//
// 登记的是事实，适配是求值：installed.yml 只记 id/name/owner/disabled
//（无 scope 投影——双源漂移面消灭）；每个基座求值器反向分析包声明
// 命中自己的 face（ac.faces.<face> / manifest.rows 声明）：
//   fit(installed.yml, base) = { row | p ∈ installed ∧ p 未 disabled
//     ∧ p 的包声明命中本基座 face ∧ owner 锚放行 }
// 不适配 = 自然跳过 + 警告（降级语义，同「点名缺席」口径）。
// face 词表随基座泛化（processes.json 注册新进程种类零改动）；
// host 面（cr-1913 开放裁决，assembly-governance.md §二）：声明 `host` 权限的包
// 是 host face；fit 判据 = registry 授予快照含 `host` 位（人审真授予过——免审
// 安装对该位恒拒，见 ac-plugin-core installer）。未授予 = 跳过 + 警告（可见）。

//
// owner 锚（§4.3）：行仅进 owner Agent 候选集（非 owner 壳不解析
// 不装载）。词形分轨（§4.2）：name = link:<目录>（目录形态）∨ 裸包名
//（npm 形态 → <dataRoot>/profile/node_modules/<name>）。物化缺席 =
// 警告 + 跳过 + 上报（降级语义——禁止阻断 boot）。
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { readPluginRowDeclarations } from './plugin-rows.ts';
import type { RowDescriptor } from './rowset.ts';

/** 宿主面信任位词（ac-plugin-core HOST_FACE_PERMISSION 同词——纯库不 import 插件域） */
const HOST_FACE_PERMISSION = 'host';

/** installed.yml 条目（装载菜单消费面子集——写侧全形状见

 * ac-plugin-core/src/installed.ts；replace 消费复用同形） */
export interface InstalledMenuEntry {
  id: string;
  name: string;
  owner?: string;
  disabled?: boolean;
}

/** 基座 → face 键（cr-1004 §三：各基座求值器独立查自己的键，零干扰；
 * host 面 cr-1913 开放——face 键 'host'，判据 = 声明 host 权限且 registry 已授予） */
const PROC_FACE: Record<string, string | null> = { shell: 'node', webui: 'web', host: 'host' };

function readInstalledMenu(dataRoot: string): InstalledMenuEntry[] {
  const profile = path.join(dataRoot, 'profile');
  // installed.yml 单源；旧名 installed.patch.yml 只读兼容（安装器单写者
  // 首次写新名即消亡——cr-1004 文件族改名窗口）
  let file = path.join(profile, 'installed.yml');
  if (!fs.existsSync(file)) file = path.join(profile, 'installed.patch.yml');
  try {
    const data = yaml.load(fs.readFileSync(file, 'utf-8')) as unknown;
    if (!Array.isArray(data)) return []; // 缺席/坏形 = 空菜单（安装器读路径已 fail-loud）
    return data.filter((e): e is InstalledMenuEntry =>
      e !== null && typeof e === 'object' && typeof (e as InstalledMenuEntry).id === 'string');
  } catch {
    return [];
  }
}

/** 条目 → 物化目录（词形分轨单源：link: 目录形态 / 裸名 npm 形态；
 * shell.patch.yml replace 词形同源消费） */
export function materializedDirOf(dataRoot: string, name: string): string {
  if (name.startsWith('link:')) return name.slice('link:'.length);
  return path.join(dataRoot, 'profile', 'node_modules', name);
}

/** 包声明是否命中 face（反向适配判据单源：ac.faces.<face> 在场 ∨
 * manifest.rows 声明〔行集面声明的包即 node face〕；package 形态的
 * ac.provides.tools 投影同认——历史容忍面；host face = 声明 host 权限）。
 *
 * host 与 node 可多声明（设计稿 §三「一个包可贡献多进程行」）：但**仅凭
 * manifest.json 在场**的历史容忍面不用于 host 包——否则每个适配器插件都
 * 被壳多 import 一次（壳里没有 ctx.inbound，apply 只能软取空转）。host 包
 * 要进壳菜单须显式声明 faces.node / provides.tools（cr-1913）。 */
export function packageDeclaresFace(dir: string, face: string): boolean {
  let pkg: { ac?: { faces?: Record<string, unknown>; permissions?: string[]; provides?: { tools?: string[] } } } | null = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
  } catch {
    pkg = null; // 无 package.json（纯 manifest 形态）——继续走 manifest 判据
  }
  let manifestPermissions: string[] | null = null;
  if (pkg === null || face === 'host') {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8')) as { permissions?: unknown };
      manifestPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    } catch {
      manifestPermissions = null;
    }
  }
  if (face === 'host') {
    if (pkg !== null) return (pkg.ac?.permissions ?? []).includes(HOST_FACE_PERMISSION);
    return (manifestPermissions ?? []).includes(HOST_FACE_PERMISSION);
  }
  if (pkg?.ac?.faces?.[face] !== undefined) return true;
  if (face === 'node' && (pkg?.ac?.provides?.tools ?? []).length > 0) return true;
  if (face !== 'node') return false;
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return false;
  // 历史容忍面：manifest.json 在场即 node face——host 包除外（见头注）
  return !((manifestPermissions ?? []).includes(HOST_FACE_PERMISSION));
}


/**
 * registry 授予快照是否含某权限（cr-1913：host face 的 fit 第二判据——声明
 * 只是意图，授予是事实；<dataRoot>/plugins/registry.json 的 permissions 数组）。
 * registry 缺席 / 坏形 = 未授予（fail-closed）。
 */
export function registryGrantsPermission(dataRoot: string, pluginName: string, permission: string): boolean {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(dataRoot, 'plugins', 'registry.json'), 'utf-8')) as {
      plugins?: Record<string, { permissions?: unknown }>;
    };
    const rec = doc.plugins?.[pluginName];
    return rec !== undefined && Array.isArray(rec.permissions) && rec.permissions.includes(permission);
  } catch {
    return false;
  }
}

/** 目录 → 行描述符投影（manifest.rows 声明优先；package 形态经
 * provides.tools 投影——ac.faces.node.entry 为装载面，行集面词形同源；
 * shell.patch.yml replace 消费同款投影；tree 随基座——cr-1913 起 host face 行进宿主树） */
export function rowDescriptorsOfDir(entry: InstalledMenuEntry, dir: string, warnings: string[], tree: 'host' | 'shell' = 'shell'): RowDescriptor[] {
  const manifestPath = path.join(dir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      const { decls, warnings: w } = readPluginRowDeclarations(raw);
      warnings.push(...w);
      return decls.map((d) => ({ ...d, tree, path: dir }));
    } catch {
      warnings.push(entry.id + '：manifest.json 坏 JSON——跳过');
      return [];
    }
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')) as {
      ac?: { provides?: { tools?: string[] }; faces?: { node?: { entry?: string } } };
    };
    return [{ id: entry.id, tree, path: dir }];
  } catch {
    warnings.push(entry.id + '：manifest/package 声明均缺席——跳过');
    return [];
  }
}

/** installed.yml → fit(installed × 本基座 face) 行集（owner 锚过滤 +
 * 反向适配分析 + 降级语义；host 面 cr-1913：声明 host 权限 ∧ registry 已授予） */
export function fitInstalledRows(dataRoot: string, proc: string, agentId: string): { rows: RowDescriptor[]; warnings: string[] } {
  const face = PROC_FACE[proc] ?? null;
  const warnings: string[] = [];
  const rows: RowDescriptor[] = [];
  if (face === null) return { rows, warnings };
  for (const entry of readInstalledMenu(dataRoot)) {
    if (entry.disabled === true) continue; // custom 层停用
    if (entry.owner !== undefined && entry.owner !== agentId) continue; // owner 锚
    const dir = materializedDirOf(dataRoot, entry.name);
    if (!fs.existsSync(dir)) {
      warnings.push('installed 登记而物化缺席（跳过 + 上报）：' + entry.id + '（' + entry.name + '）');
      continue;
    }
    if (!packageDeclaresFace(dir, face)) continue; // 不适配本基座 = 自然跳过（零干扰）
    if (face === 'host' && !registryGrantsPermission(dataRoot, entry.id, HOST_FACE_PERMISSION)) {
      // 声明了 host 位但未经人审授予（免审装进来的 / 授予被撤）：装了但进不了宿主——可见
      warnings.push('插件 ' + entry.id + ' 声明 host 权限但未经人审授予——不进宿主菜单（在插件面板 staging 审批卡人签勾选 host）');
      continue;
    }
    rows.push(...rowDescriptorsOfDir(entry, dir, warnings, face === 'host' ? 'host' : 'shell'));
  }
  return { rows, warnings };
}
