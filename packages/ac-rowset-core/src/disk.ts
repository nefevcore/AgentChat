// ============================================================
// disk.ts —— 目录与偏好文件直读（数据根纪律同族）
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RowsetCatalog, HostRowPreference } from './rowset.ts';
import { readBaseCatalog, baseDocFile } from './base-docs.ts';

/** 目录文件缺省位（数据根内）；boot 显式传完整路径（仓库静态资产位） */
export function defaultCatalogFile(dataRoot: string): string {
  return dataRoot + '/row-catalog.json';
}

/**
 * 目录双读 → 合并（cr-1033 B2 定义归包换轨）：基座文档在场 → 骨架/宿主
 * 行以基座为准（版本戳对账语义保留），能力行以 JSON 投影为准（事实源
 * = 各包 ac.rows，构建期聚合携带——基座不再自持能力定义）；基座缺席 →
 * 回退 JSON 整档（缺席 = 空目录——fixture 容错语义原样保留）。
 */
export function readCatalog(catalogFile: string): RowsetCatalog {
  const key = path.resolve(catalogFile);
  const profileDir = path.join(path.dirname(catalogFile), 'profile');
  const stamps = [baseDocFile(profileDir, 'host'), baseDocFile(profileDir, 'shell'), catalogFile]
    .map((f) => { try { const st = fs.statSync(f); return st.size + ':' + st.mtimeMs; } catch { return '-'; } })
    .join('|');
  const hit = catalogCache.get(key);
  if (hit !== undefined && hit.stamps === stamps) return hit.catalog;
  const catalog = loadCatalog(catalogFile, profileDir);
  // 有界：按插入序淘汰（生产恒 1-2 个键——仓库目录 + 数据根；测试多临时根不累积）
  if (catalogCache.size >= CATALOG_CACHE_MAX) catalogCache.delete(catalogCache.keys().next().value as string);
  catalogCache.set(key, { stamps, catalog });
  return catalog;
}

/** 目录读缓存上限（cr-1772） */
const CATALOG_CACHE_MAX = 16;
/** 目录读缓存（cr-1772）：catalogFile → { stamps, catalog }。指纹 = 三份源文件
 *  （基座 host.yml / shell.yml + JSON 投影）的 (size, mtimeMs)，缺席记 '-'。
 *  此前每次 readCatalog 都重读 + 重解析（2 份 YAML + 47KB JSON ≈ 3ms）——
 *  agents/list 对名册每个 Agent 各调一次 readAgentConfig（各读一遍目录），14 个
 *  Agent ≈ 40ms 同步段；首屏突发里与其它盘读串行叠加。纯缓存：源文件一变即失配
 *  重读；loadCatalog 抛出（基座残缺 fail-loud）不入缓存。 */
const catalogCache = new Map<string, { stamps: string; catalog: RowsetCatalog }>();

function loadCatalog(catalogFile: string, profileDir: string): RowsetCatalog {
  const base = readBaseCatalog(profileDir);
  const json = readJsonCatalog(catalogFile);
  if (base !== null) {
    return {
      rows: [
        ...base.rows.filter((r) => r.tree !== 'shell' || r.zone !== 'capability'),
        ...json.rows.filter((r) => r.tree === 'shell' && r.zone === 'capability'),
      ],
      // configDomains（cr-1199）只住 JSON 投影（gen 产物）——基座缺席回退
      // 分支同样透传
      ...(json.configDomains !== undefined ? { configDomains: json.configDomains } : {}),
      ...(json.globalConfig !== undefined ? { globalConfig: json.globalConfig } : {}),
      ...(json.globalConfigSections !== undefined ? { globalConfigSections: json.globalConfigSections } : {}),
      ...(json.agentConfig !== undefined ? { agentConfig: json.agentConfig } : {}),
    };
  }
  return json;
}

/** JSON 投影直读（坏/缺席 = 空目录——不阻断，双读窗口容错语义） */
function readJsonCatalog(catalogFile: string): RowsetCatalog {
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogFile, 'utf-8')) as Partial<RowsetCatalog>;
    if (Array.isArray(parsed.rows)) {
      return {
        rows: parsed.rows as RowsetCatalog['rows'],
        ...(parsed.configDomains !== undefined ? { configDomains: parsed.configDomains } : {}),
        ...(parsed.globalConfig !== undefined ? { globalConfig: parsed.globalConfig } : {}),
        ...(parsed.globalConfigSections !== undefined ? { globalConfigSections: parsed.globalConfigSections } : {}),
        ...(parsed.agentConfig !== undefined ? { agentConfig: parsed.agentConfig } : {}),
      };
    }
  } catch {
    // 缺席 = 空目录
  }
  return { rows: [] };
}

/** 宿主行集偏好文件（数据根 host-rows.json——写者 = plugin-registry 急救 RPC） */
export function hostPreferenceFile(dataRoot: string): string {
  return dataRoot + '/host-rows.json';
}

/** 写偏好文件（原子换名；写者 = plugin-registry 行急救 RPC——空数组 = 恢复全装） */
export function writeHostPreferences(dataRoot: string, preferences: HostRowPreference[]): void {
  const file = hostPreferenceFile(dataRoot);
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(preferences, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

export function readHostPreferences(dataRoot: string): HostRowPreference[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(hostPreferenceFile(dataRoot), 'utf-8')) as unknown;
    if (Array.isArray(parsed)) return parsed as HostRowPreference[];
  } catch {
    // 缺席 = 无偏好（全装载）
  }
  return [];
}
