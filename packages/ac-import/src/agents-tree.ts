// ============================================================
// agents-tree.ts —— agents 树域迁移：旧扁平 agents/<id>/ → 新布局
//
// 旧形态（ac-agent-store）：agents/<id>/ 扁平混居——config.json /
// todo.json / timer.json …（机制 entries）与 AGENTS.md / avatar.*（身份
// 文档）同层。新形态：机制 entries 归拢 entries/<key>.json，身份文件留树根。
//
// tags → tools 换轨（行装载信号归行集派生）：旧 tags 是装载词 + 档位词 +
// 行内档位词混居的 AND 门禁词表；新词形 = tools: [行引用 ∨ 工具名]。
// 换轨规则：
//   · 装载词 → 行引用（数据驱动：TAG_TO_ROWS 快照表——旧 requiredTags
//     实况扫描 + 真实数据根词频对账，无未映射词）
//   · 档位词 full-access/sandbox-access → 丢弃（权限语义归 permission-gate
//     onAsk）；tc-* → toolMode（toolModeOf 消费面在）
//   · 行内档位词（web observe/manipulate/inject、collab admin、dev）
//     → settings 行内档位——browser 行档位走 settings.browser，
//     collab admin 走 settings.collab
//   · model/provider 原样保留（null = 显式无模型——不物化默认连接）
//
// 迁移性质：旧根只读；目标已存在 = 幂等跳过（不静默覆盖）；身份文档与
// 头像逐字节 copyFile。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeAgentConfig, type AgentConfig } from 'ac-agents-core';
import { pathSegment } from './writer.ts';

/** 身份文件（树根留驻——非机制 entries）：文档双名 + 头像扩展名族 */
const IDENTITY_FILES = [/^AGENTS?\.md$/i, /^avatar\.(svg|png|jpe?g)$/i];

/** 机制 entries 键（新布局 entries/<key>.json 的 key 全集——旧扁平文件白名单） */
const ENTRY_KEYS = ['todo', 'timer', 'goal', 'timer-archive'];

/**
 * 旧 tags 装载词 → shell 行引用（数据驱动快照——旧 requiredTags 实况扫描 +
 * 真实数据根词频对账）。词不在表 = 非装载词。
 */
const TAG_TO_ROWS = new Map<string, readonly string[]>([
  ['shell', ['shell-tools']],
  ['delegation', ['harness-tools']],
  ['sap-adt', ['sap-adt']],
  ['fs', ['fs-tools', 'fs-search']],
  ['memory', ['memory']],
  ['collab', ['messaging-tools']],
  ['infra', ['math', 'skill', 'todo', 'goal', 'datetime', 'ask-questions']],
  ['web', ['web-tools']],
  ['fs_minimal', ['str-replace-editor']],
  // issue-report：无对应行（功能不在）——吞掉不映射，存量数据导入不 fail-loud
  ['issue-report', []],
  ['harness', ['harness-tools']],
]);

/** 丢弃的 access 档位词（权限语义归 permission-gate onAsk）；tc-* 换轨 toolMode */
const ACCESS_TAGS = new Set(['full-access', 'sandbox-access']);
const MODE_TAGS = new Map([['tc-none', 'tc-none'], ['tc-programmatic', 'tc-programmatic']]);

/** 行内档位词 → levels 键（levels 是行内档位唯一载体） */
const ROW_LEVEL_TAGS = new Map<string, string>([
  ['observe', 'browser'],
  ['manipulate', 'browser'],
  ['inject', 'browser'],
  ['dev', 'dev-tools'],
  ['admin', 'collab'],
]);

/**
 * 单 agent config 换轨（纯函数——tags→rows + 档位→结构化 + 行内档位→levels）。
 * tags 装载词展开为行引用并入 rows（旧 tools/rows 均缺席 = 行集全集语义 →
 * 换轨后 rows = 装载行集）；档位词换轨 toolMode 字段（access 档位词丢弃）；
 * tags 键输出恒删；未知词 fail-loud（映射表漂移即中止）。
 */
export function convertConfig(agentId: string, old: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...old };
  const tags = Array.isArray(old.tags) ? old.tags as string[] : [];
  const rows: string[] = [];
  const unknown: string[] = [];
  let toolMode: string | undefined;
  const levels: Record<string, string | boolean> = {};
  for (const t of tags) {
    const rowList = TAG_TO_ROWS.get(t);
    if (rowList !== undefined) { for (const r of rowList) if (!rows.includes(r)) rows.push(r); continue; }
    if (ACCESS_TAGS.has(t)) { continue; } // access 档位词丢弃
    if (MODE_TAGS.has(t)) { if (toolMode !== 'tc-none') toolMode = MODE_TAGS.get(t); continue; }
    const levelKey = ROW_LEVEL_TAGS.get(t);
    if (levelKey !== undefined) {
      // 'dev' 能力词无消费面：不产出 levels 键
      if (levelKey === 'browser') levels.browser = t;
      else if (levelKey === 'collab') levels.collab = 'admin';
      continue;
    }
    unknown.push(t);
  }
  if (unknown.length > 0) throw new Error('tags 装载词换轨失败 [' + agentId + ']：未知词 ' + unknown.join(',') + '——映射表须扩（fail-loud）');
  // 旧 tools/rows 均缺席 = 全集语义；换轨后 rows = 装载行集（点名单）。
  // 旧 tools 在场（legacy 主线形态）= 与装载行并集后落 rows 键。
  if (old.tools === undefined && old.rows === undefined) {
    if (rows.length > 0) out.rows = rows;
  } else {
    const prior = Array.isArray(old.rows) ? old.rows : Array.isArray(old.tools) ? (old.tools as string[]) : [];
    if (rows.length > 0 || prior.length > 0) out.rows = [...new Set([...prior, ...rows])];
    else delete out.rows;
  }
  delete out.tags; // tags 键输出恒删（结构化字段已承载全部语义）
  delete out.tools;
  if (toolMode !== undefined) out.toolMode = toolMode;
  if (Object.keys(levels).length > 0) {
    // 与既有 levels 合并（旧值优先——用户配置）
    out.levels = { ...levels, ...((old.levels ?? {}) as Record<string, string | boolean>) };
  }
  return out;
}

/** 单 agent 树迁移结果 */
export interface AgentTreeResult {
  agentId: string;
  configConverted: boolean;
  entriesMoved: number;
  identityFilesCopied: number;
}

/**
 * 单 agent 树迁移：旧 agents/<id>/ 扁平混居 → 新 config.json +
 * entries/<key>.json + 身份文件树根留驻。旧根只读（copyFile）；目标
 * config 已存在 = 幂等跳过（reimport 不改写——用户后续编辑优先）。
 */
export function importAgentTree(legacyAgentDir: string, targetRoot: string): AgentTreeResult {
  const dirName = path.basename(legacyAgentDir);
  const targetDir = path.join(targetRoot, 'agents', pathSegment(dirName));
  const result: AgentTreeResult = { agentId: dirName, configConverted: false, entriesMoved: 0, identityFilesCopied: 0 };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(legacyAgentDir, { withFileTypes: true });
  } catch {
    return result; // 空目录/不可读——无迁移面
  }
  // ① config 换轨（目标已存在 = 幂等跳过；写 v3 形态 agent.patch.yml，
  // 不产出 config.json）
  const configFile = path.join(legacyAgentDir, 'config.json');
  if (fs.existsSync(configFile)) {
    if (!fs.existsSync(path.join(targetDir, 'agent.patch.yml'))) {
      const old = JSON.parse(fs.readFileSync(configFile, 'utf-8')) as Record<string, unknown>;
      const converted = convertConfig(dirName, old);
      fs.mkdirSync(targetDir, { recursive: true });
      writeAgentConfig(targetRoot, converted as unknown as AgentConfig);
      result.configConverted = true;
    }
  }
  // ② 机制 entries 归拢（旧扁平 <key>.json → entries/<key>.json；幂等跳过）
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = e.name.match(/^(.+)\.json$/);
    if (m === null) continue;
    const key = m[1];
    if (!ENTRY_KEYS.includes(key)) continue;
    const target = path.join(targetDir, 'entries', key + '.json');
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(legacyAgentDir, e.name), target);
    result.entriesMoved++;
  }
  // ③ 身份文件恒等拷贝（文档双名 + 头像——树根留驻；幂等跳过）
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!IDENTITY_FILES.some((re) => re.test(e.name))) continue;
    const target = path.join(targetDir, e.name);
    if (fs.existsSync(target)) continue;
    fs.copyFileSync(path.join(legacyAgentDir, e.name), target);
    result.identityFilesCopied++;
  }
  return result;
}

/**
 * agents 树域全量迁移（旧 <legacyRoot>/agents/ → 新 <targetRoot>/agents/）。
 * 无 config.json 的目录（会话-only 域）不建 config——壳 boot 读 config 失败
 * = 未注册语义，会话账本照常回放（历史 agent 保留账本不保留身份是既定
 * 语义：账本身份键 = 端点，与 config 在场无关）。
 */
export function importAgentsTree(legacyRoot: string, targetRoot: string): AgentTreeResult[] {
  const legacyAgents = path.join(legacyRoot, 'agents');
  if (!fs.existsSync(legacyAgents)) return [];
  const out: AgentTreeResult[] = [];
  for (const e of fs.readdirSync(legacyAgents, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    out.push(importAgentTree(path.join(legacyAgents, e.name), targetRoot));
  }
  return out;
}