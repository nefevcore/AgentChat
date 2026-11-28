// ============================================================
// tree.ts —— agents/<id>/ 树直读（R-6 直读第四层：CLI 形态无 RPC 对端，
// 直读数据根即身份——宿主缺席不失忆）+ children 嵌套解析（R-5：物化即
// 快照，子身份重读不依赖父目录）
//
// agents/<id>/ 树布局（D4.1 + 授权草稿 A 节）：
//   agent.patch.yml  装配 overlay 主写面（cr-906/918）；config.json = 存量旧读窗口
//   auth.json        per-agent 授权层（M2.2 消费，此处只透传路径）
//   sessions/<uuid>/ 账本（D4）
//   children/<cid>/  子树（物化快照——同构嵌套，不回溯父目录）
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentConfig } from './config.ts';
import { normalizeLegacyTags, toolModeOf } from './config.ts';
import { readCatalog, defaultCatalogFile, type AssemblyEntry } from 'ac-rowset-core';
export {
  RESERVED_ENDPOINT_IDS, isReservedEndpointId, isMechanismEndpointId, isAgentIdentity,
} from 'ac-conv-keys'; // 端点保留字谓词本体已迁 ac-conv-keys（cr-1238 D3）——兼容 re-export，收官清零
import { readAgentPatch, patchToConfig, readPluginConfigs, readPluginConfigsAt, writePluginConfig, readAgentPatchV3At, readAgentProfileAt, writeAgentProfileAt, writeAgentPatchV3At, rowsToMenuDefs, levelsOfEntries, mergeLevelsIntoEntries, writePluginConfigAt as writePluginConfigAt2, PATCH_FILE, type AgentProfile } from './patch-doc.ts';

/** 树内文件名常量（读写双面共用单源） */
export const CONFIG_FILE = 'config.json';

/** 子域归档标识文件名（cr-712 delete 收割改归档——在场 = 已收割） */
export const ARCHIVED_FILE = 'archived.json';

/** 子域是否已归档收割（cr-712：归档保留子域账本供回放审计，list/看板按此隐去） */
export function childIsArchived(dataRoot: string, parentId: string, childId: string): boolean {
  return fs.existsSync(path.join(agentDir(dataRoot, parentId), 'children', childId, ARCHIVED_FILE));
}

/** agents/<id>/ 目录（数据根下） */
export function agentDir(dataRoot: string, agentId: string): string {
  assertAgentId(agentId);
  return path.join(dataRoot, 'agents', agentId);
}

/** fail-loud：agentId 不得含路径组件（防穿越） */
export function assertAgentId(id: string): void {
  if (id.length === 0) throw new Error('agentId 不得为空');
  if (/[/\\]/.test(id) || id === '.' || id === '..') {
    throw new Error(`agentId 含路径组件（${id}）——拒绝`);
  }
}

// 端点保留字/身份谓词本体已迁 ac-conv-keys（cr-1238 D3）；语义注释见键库
// keys.ts（保留字拒斥归创建闸三处、isAgentIdentity 词形单义不拒 user）。

/** v3 菜单组合（cr-1022 批2/批3——唯一组合读面）：agent.json 档案 + 菜单
 * 片段定义 → AgentConfig 投影（rows = 骨架 ∪ 定义清单——正清单直读） */
function profileToMenuConfig(agentId: string, profile: AgentProfile, defs: import("ac-rowset-core").MenuEntry[], skeletonIds: readonly string[]): AgentConfig {
  const lv = levelsOfEntries(defs, profile.levels);
  return normalizeLegacyTags({
    id: agentId,
    ...(profile.model !== undefined ? { model: profile.model } : {}),
    ...(profile.provider !== undefined ? { provider: profile.provider } : {}),
    ...(profile["llm-params"] !== undefined ? { llmParams: profile["llm-params"] } : {}),
    ...(profile["max-steps"] !== undefined ? { maxSteps: profile["max-steps"] } : {}),
    ...(profile["tool-mode"] !== undefined ? { toolMode: profile["tool-mode"] } : {}),
    ...(profile.name !== undefined ? { name: profile.name } : {}),
    ...(profile.description !== undefined ? { description: profile.description } : {}),
    ...(profile.virtual === true ? { virtual: true } : {}),
    ...(lv !== undefined ? { levels: lv } : {}),
    rows: { include: [...new Set([...skeletonIds, ...defs.map((d) => d.id)])] },
  });
}
/**
 * 直读 Agent 定义（cr-1022 批3 v3 唯一装配读面 + cr-1036 批3 读窗退役）：
 * v3 菜单片段在场即组合读（档案 + 定义 + 单元文件）；旧形态在场 =
 * fail-loud 指路迁移（shell boot 惰性走链后活文件清零，此处兜底防绕过）。
 */
export function readAgentConfig(dataRoot: string, agentId: string, opts: { catalogFile?: string } = {}): AgentConfig | null {
  const dir = agentDir(dataRoot, agentId);
  const v3 = readAgentPatchV3At(dir);
  if (v3 !== null) {
    const profile = readAgentProfileAt(dir) ?? {};
    const skeletonIds = readCatalog(opts.catalogFile ?? defaultCatalogFile(dataRoot)).rows
      .filter((r) => r.tree === 'shell' && r.zone === 'skeleton').map((r) => r.id);
    const config = profileToMenuConfig(agentId, profile, v3.defs, skeletonIds);
    const unitFiles = readPluginConfigs(dataRoot, agentId);
    if (Object.keys(unitFiles).length === 0) return config;
    return { ...config, settings: { ...(config.settings ?? {}), ...unitFiles } };
  }
  // 旧形态在场 = 身份缺席语义（读窗退役——cr-1036 批3：活数据根内旧形态
  // 已由 shell boot 惰性迁移收编清零；此处读到 = 残留死文件，视同缺席。
  // v3 缺席而档案在场（手删 patch）= 同缺席——与 cr-1022 批3 同语义）
  return null;
}

/** 写 Agent 定义（cr-1004 批2：档案 → agent.json；装配 → agent.patch.yml
 * v3 菜单片段；settings 拆单元文件）。数组白名单 rows 需 shell 行目录
 *（B−T 确定性转换）——opts.shellRows 注入。 */
export function writeAgentConfig(
  dataRoot: string,
  config: AgentConfig,
  opts: { shellRows?: import('ac-rowset-core').RowDescriptor[] } = {},
): void {
  assertAgentId(config.id);
  const dir = agentDir(dataRoot, config.id);
  fs.mkdirSync(dir, { recursive: true });
  // origin 保真：档案在读（agent.json）→ 旧映射 patch → 丢弃（身份层主写面在
 // preset-origin reconcile，本函数不产 origin）
  let prevOrigin: import('./patch-doc.ts').PatchOrigin | undefined;
  const profile0 = readAgentProfileAt(dir);
  if (profile0?.origin !== undefined) prevOrigin = profile0.origin;
  else {
    try { prevOrigin = readAgentPatch(dataRoot, config.id)?.origin; } catch { /* 损坏 = 无可保真 */ }
  }
  // 插件配置拆分（cr-906 切片二）：settings → agents/<id>/<unit>.json
  for (const [unit, value] of Object.entries(config.settings ?? {})) {
    writePluginConfig(dataRoot, config.id, unit, value);
  }
  const toolMode = toolModeOf(config);
  const profile: import('./patch-doc.ts').AgentProfile = {
    ...(config.model !== undefined ? { model: config.model } : {}),
    ...(config.provider !== undefined ? { provider: config.provider } : {}),
    ...(config.llmParams !== undefined ? { 'llm-params': config.llmParams } : {}),
    ...(config.maxSteps !== undefined ? { 'max-steps': config.maxSteps } : {}),
    ...(toolMode !== 'tc-base' ? { 'tool-mode': toolMode } : {}),
    ...(config.name !== undefined ? { name: config.name } : {}),
    ...(config.description !== undefined ? { description: config.description } : {}),
    ...(config.virtual === true ? { virtual: true } : {}),
    ...(prevOrigin !== undefined ? { origin: prevOrigin } : {}),
  };
  writeAgentProfileAt(dir, profile);
  // shell 能力目录（定义拷贝面）：显式注入赢；缺省自动解析数据根目录
  //（profile/shell.yml 基座投影 ∨ row-catalog.json——宿主 boot 物化后恒在场）
  const shellRows = opts.shellRows !== undefined
    ? opts.shellRows
    : readCatalog(defaultCatalogFile(dataRoot)).rows.filter((r) => r.tree === 'shell');
  const capability = shellRows
    .filter((r) => r.zone !== 'skeleton')
    .map((r) => ({
      id: r.id,
      ...(r.path !== undefined ? { name: 'link:' + r.path } : {}),
      ...(r.requires !== undefined ? { requires: r.requires } : {}),
    }));
  // v3 菜单片段（cr-1022 批2）：正清单定义拷贝 + src-fingerprint + levels
  // 归 config（cr-1067：基线戳已退役——基座/安装态演化经 boot 定义面校准传导）
  const { defs, fingerprints } = rowsToMenuDefs(config.rows, capability);
  mergeLevelsIntoEntries(defs, config.levels);
  writeAgentPatchV3At(dir, defs, fingerprints);
}

/** 列 agents/ 下全部 agent id（缺席 = 空数组） */
export function listAgentIds(dataRoot: string): string[] {
  const dir = path.join(dataRoot, 'agents');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}


/** 列某 agent 的 children id（物化子树清单；缺席 = 空数组） */
export function listChildIds(dataRoot: string, parentId: string): string[] {
  const dir = path.join(agentDir(dataRoot, parentId), 'children');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/**
 * 全场派生身份集合（children 树的逆查面）：任一顶层身份的 children/<cid>/
 * 在场者 = 子身份，不是独立身份。名册与计数须排除——子身份运行期会在顶层
 * 留兜底目录（supervise 预置 config 只含 id），只按「config 在场」判身份
 * 会把它误当名册条目（cr-674：sub-* 混入 agents/list）。
 */
export function materializedChildIds(dataRoot: string): Set<string> {
  const ids = new Set<string>();
  for (const parentId of listAgentIds(dataRoot)) {
    for (const childId of listChildIds(dataRoot, parentId)) ids.add(childId);
  }
  return ids;
}
