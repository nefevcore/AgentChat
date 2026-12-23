// ============================================================
// ac-executor-core/src/index.ts —— 执行者角色库纯库（cr-1968 2026-12-23）
//
// 角色模板 = files/<agentId>/executors/<name>.md：YAML frontmatter（name /
// description / tools? / model? / skills?）+ 正文（system prompt）。解析 /
// 校验 / 序列化 / 目录扫描 / 清单渲染与指纹在此（零 cordis 依赖，单测零
// IO 除 discover）；扫描缓存 / 原子写 / before-run 注入住 ac-shell-subagent 行。
//
// frontmatter 用 js-yaml 解析（仓库既有依赖——ac-agents-core / ac-rowset-core
// 的 YAML 文档同款）：tools 字段含数组与 {include, exclude} 嵌套对象，
// ac-skill 只取两个标量的正则解法不覆盖。
// ============================================================
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';

/**
 * 工具面词法（与 spawn_subagent.tools / ac-shell-subagent SpawnToolSpec 同形）：
 * 数组 = 点名清单；{include, exclude} = 加减法；缺省 = 继承派活方面。
 * 纯库不 import 行包——结构兼容即可互赋。
 */
export interface ExecutorToolSpec {
  include?: string[];
  exclude?: string[];
}

export interface ExecutorManifest {
  /** 角色名（kebab-case，与文件名同） */
  name: string;
  /** 一两句：什么任务该派它（清单行只显示这一句；≤ EXECUTOR_DESCRIPTION_MAX） */
  description: string;
  tools?: string[] | ExecutorToolSpec;
  model?: string;
  /** 本期只存不用（cr-1968 范围外：skills 预载） */
  skills?: string[];
  /** 正文 = 子 Agent 的 system prompt */
  system: string;
  /** 正文指纹（sha256 前 16 hex；目录扫描时顺带算——目录指纹的比对键） */
  bodyHash?: string;
}

export type ExecutorParseResult = { ok: true; manifest: ExecutorManifest } | { ok: false; error: string };

/** description 上限（字符）——清单行与 <available_executors> 注入行的体量护栏 */
export const EXECUTOR_DESCRIPTION_MAX = 200;

/** 角色目录名（Agent 私有文件区 files/<agentId>/ 下） */
export const EXECUTORS_DIR = 'executors';

/** 角色名合法性：kebab-case（文件名即角色名；与技能名同词形） */
export function isExecutorName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

export function executorFileName(name: string): string {
  return name + '.md';
}

/** sha256 前 16 hex */
export function hash16(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** tools 词法校验：缺席 → undefined（继承）；数组 / {include, exclude} 只收非空字符串词 */
function toolsOf(raw: unknown): { ok: true; tools?: string[] | ExecutorToolSpec } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true };
  const words = (v: unknown): string[] | undefined =>
    Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '') ? (v as string[]).map((x) => x.trim()) : undefined;
  if (Array.isArray(raw)) {
    const include = words(raw);
    return include === undefined ? { ok: false, error: 'tools 数组只收非空字符串（行 id 或工具名）' } : { ok: true, tools: include };
  }
  if (typeof raw !== 'object') return { ok: false, error: 'tools 须为 string[] 或 {include, exclude}' };
  const r = raw as Record<string, unknown>;
  const include = r.include === undefined ? undefined : words(r.include);
  const exclude = r.exclude === undefined ? undefined : words(r.exclude);
  if ((r.include !== undefined && include === undefined) || (r.exclude !== undefined && exclude === undefined)) {
    return { ok: false, error: 'tools.include / exclude 只收非空字符串数组' };
  }
  return { ok: true, tools: { ...(include !== undefined ? { include } : {}), ...(exclude !== undefined ? { exclude } : {}) } };
}

/**
 * 角色定义校验（工具参数面与文件解析面同一入口）：name 合法、description 必填
 * 且 ≤ EXECUTOR_DESCRIPTION_MAX、正文非空、tools 词法合法；model / skills 形状。
 * 不校验工具词是否在父面内——那是 spawn 时 filterSpawnTools 的职责（⊆ 父面）。
 */
export function validateExecutor(raw: unknown): ExecutorParseResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '角色定义须为对象（name / description / system / tools? / model?）' };
  }
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!isExecutorName(name)) return { ok: false, error: 'name 非法（须 kebab-case，如 code-reviewer；与文件名同）：' + JSON.stringify(r.name) };
  // 不做 String() 强转：YAML 默认 schema 会把 2024-01-01 / 123 / true 转成 Date / number / boolean——
  // 数字当描述多半是写错，按类型报而非误报「缺少」
  if (r.description !== undefined && typeof r.description !== 'string') {
    return { ok: false, error: '角色 ' + name + ' 的 description 须为字符串（当前 ' + (r.description instanceof Date ? 'Date' : typeof r.description) + '——YAML 把日期 / 数字形自动转型，加引号可保字符串）' };
  }
  const description = typeof r.description === 'string' ? r.description.trim() : '';
  if (description === '') return { ok: false, error: '角色 ' + name + ' 缺少 description（一两句：什么任务该派它——编排者据此委派）' };
  if (description.length > EXECUTOR_DESCRIPTION_MAX) {
    return { ok: false, error: '角色 ' + name + ' 的 description 超长（' + description.length + ' > ' + EXECUTOR_DESCRIPTION_MAX + ' 字）' };
  }
  const system = typeof r.system === 'string' ? r.system.trim() : '';
  if (system === '') return { ok: false, error: '角色 ' + name + ' 缺少正文（system prompt——frontmatter 之后）' };
  const t = toolsOf(r.tools);
  if (!t.ok) return { ok: false, error: '角色 ' + name + ' 的 tools 词法非法：' + t.error };
  // 可选键悬空（YAML 空值 = null）统一视为缺席：tools: / model: / skills: 三者同语义
  const model = typeof r.model === 'string' && r.model.trim() !== '' ? r.model.trim() : undefined;
  if (r.model !== undefined && r.model !== null && model === undefined) {
    return { ok: false, error: '角色 ' + name + ' 的 model 须为非空字符串' };
  }
  const skills = Array.isArray(r.skills) && r.skills.every((s) => typeof s === 'string') ? r.skills as string[] : undefined;
  if (r.skills !== undefined && r.skills !== null && skills === undefined) {
    return { ok: false, error: '角色 ' + name + ' 的 skills 须为 string[]' };
  }
  return {
    ok: true,
    manifest: {
      name,
      description,
      system,
      ...(t.tools !== undefined ? { tools: t.tools } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(skills !== undefined ? { skills } : {}),
    },
  };
}

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** 文件全文 → 角色：frontmatter 解析 + 校验，正文 = frontmatter 之后的非空文本 */
export function parseExecutor(content: string): ExecutorParseResult {
  const m = content.replace(/^\uFEFF/, '').match(FRONTMATTER); // Windows 编辑器常带 UTF-8 BOM——读时剥
  if (!m) return { ok: false, error: '缺少 YAML frontmatter（--- name / description … ---）' };
  let raw: unknown;
  try {
    raw = yaml.load(m[1]!);
  } catch (err) {
    return { ok: false, error: 'frontmatter 解析失败：' + (err instanceof Error ? err.message : String(err)) };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'frontmatter 须为键值映射（name / description …）' };
  }
  const parsed = validateExecutor({ ...(raw as Record<string, unknown>), system: content.slice(m[0].length) });
  if (!parsed.ok) return parsed;
  return { ok: true, manifest: { ...parsed.manifest, bodyHash: hash16(parsed.manifest.system) } };
}

/** 角色 → 文件全文（往返：parseExecutor(serializeExecutor(m)) ≡ m） */
export function serializeExecutor(m: ExecutorManifest): string {
  const fm = yaml.dump({
    name: m.name,
    description: m.description,
    ...(m.tools !== undefined ? { tools: m.tools } : {}),
    ...(m.model !== undefined ? { model: m.model } : {}),
    ...(m.skills !== undefined ? { skills: m.skills } : {}),
  }, { lineWidth: -1, sortKeys: false });
  return '---\n' + fm + '---\n' + m.system + '\n';
}

export interface ExecutorDiscovery {
  executors: ExecutorManifest[];
  /** 跳过的坏文件（非 kebab 文件名 / 解析失败 / name 与文件名不一致）——调用方计数或回报 */
  skipped: Array<{ file: string; error: string }>;
}

/** 扫描角色目录：只认 <kebab>.md（点文件与非 .md 忽略——锚等内部文件）；目录不存在 = 空 */
export function discoverExecutors(dir: string): ExecutorDiscovery {
  const out: ExecutorDiscovery = { executors: [], skipped: [] };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue;
    const stem = e.name.slice(0, -3);
    if (!isExecutorName(stem)) {
      out.skipped.push({ file: e.name, error: '文件名非法（须 kebab-case）' });
      continue;
    }
    let content: string;
    try {
      content = fs.readFileSync(path.join(dir, e.name), 'utf-8');
    } catch (err) {
      out.skipped.push({ file: e.name, error: '读取失败：' + String(err) });
      continue;
    }
    const parsed = parseExecutor(content);
    if (!parsed.ok) {
      out.skipped.push({ file: e.name, error: parsed.error });
      continue;
    }
    if (parsed.manifest.name !== stem) {
      out.skipped.push({ file: e.name, error: 'name 与文件名不一致（' + parsed.manifest.name + ' ≠ ' + stem + '）' });
      continue;
    }
    out.executors.push(parsed.manifest);
  }
  out.executors.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

/** 目录指纹（sha256 前 16 hex）= 注入块本身的指纹：清单行变（增删 / 改名 / 改首行描述 / 换目录）才变——
 *  正文与 description 非首行不进清单，改了不触发重注（正文只在 spawn 时读文件；cr-1968 L1 验收）。
 *  空清单 = 空串（无角色不注入，调用方先判空） */
export function executorsFingerprint(block: string): string {
  return hash16(block);
}

/**
 * <available_executors> 注入块：一行 lead-in（文件位置——正文可 read 回看；委派与固化
 * 动作）+ 信封内每角色一行「name：description 首行」。空清单 = 空串（无角色不注入）。
 * description 未转义——同主体自写自读（define_executor 校验 ≤ 200 字，文件可手改），
 * 含 </available_executors> 会提前闭合信封（记档不改：非外部注入面）。
 */
export function buildExecutorsBlock(list: readonly ExecutorManifest[], dir: string): string {
  if (list.length === 0) return '';
  const location = dir.replace(/\\/g, '/') + '/<name>.md';
  return [
    '执行者角色库 ' + location + '（正文 = system prompt，可 read 回看）：派活时 spawn_subagent 的 executor 参数按名委派；同类任务手写 system ≥ 2 次可 define_executor 固化为角色，不再需要的 forget_executor 删除。',
    '<available_executors>',
    ...list.map((e) => '- ' + e.name + '：' + e.description.split(/\r?\n/)[0]!.trim()),
    '</available_executors>',
  ].join('\n');
}
