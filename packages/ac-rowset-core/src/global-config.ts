// ============================================================
// global-config.ts —— 全局配置声明聚合（cr-1684 2026-12-10）
//
// 实例级全局配置键（config.json 点路径——不随 Agent / 行实例变化）的
// 元数据单源 = 各 owning 包的声明模块：package.json ac.globalConfig
// { module } 指向包内模块（约定 ./src/global-config.ts，导出
// globalConfig: GlobalConfigGroup[]——契约类型住 ac-extension-core）。
// 「读面在哪，声明就归谁」——设置面板按本目录泛化渲染（「通用」节），任何
// 一处不写死键清单（cr-1097 GeneralSection devMode 硬编码即本面要消的双源）。
//
// 形态同 config-chain（cr-1037）：缺省值要引用实现侧兜底常量——值进
// 不了 package.json JSON，模块路径声明是发现面单源；构建期 dynamic
// import（gen-row-catalog），产物 = row-catalog.json 顶层 globalConfig
// 投影，运行时零扫描（宿主 config/schema 直吐目录段）。
//
// 节声明（cr-1757 2026-12-15）：声明模块可选导出 globalConfigSections:
// GlobalConfigSection[]——组级 section 路由的目标节（设置面板左树叶词条 /
// 节头说明 / 叶序），多包共享一节须声明同一份（深相等闸）；投影 = 顶层
// globalConfigSections。
//
// fail-loud（gen 即红）：坏声明 / 坏模块 / 跨包撞组 id 或字段键 / 缺省值
// 与类型不自洽 / 声明键首段不在可写域（configDomains——「声明了却写不
// 进去」是 cr-1168 同类缺口，构建期拦）/ 组指向未声明节 / 节声明跨包不一致。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  GlobalConfigEntry, GlobalConfigField, GlobalConfigGroup, GlobalConfigSection, GlobalConfigSectionEntry,
} from 'ac-extension-core';
import { aggregateConfigDomains } from './config-domains.ts';

/** 聚合产物（row-catalog.json 顶层 globalConfig / globalConfigSections 两段） */
export interface GlobalConfigCatalog {
  groups: GlobalConfigEntry[];
  sections: GlobalConfigSectionEntry[];
}

/** 包声明（package.json ac.globalConfig 词汇） */
export interface PackageGlobalConfigDecl {
  /** 声明模块路径（包内约定位 src/global-config.ts） */
  module: string;
}

/** 声明词汇白名单（fail-closed：未知字段拒绝——拼错键名 gen 即红） */
const DECL_KEYS: readonly string[] = ['module'];
const GROUP_KEYS: readonly string[] = ['id', 'label', 'description', 'order', 'section', 'fields'];
const SECTION_KEYS: readonly string[] = ['id', 'label', 'description', 'order'];
const FIELD_KEYS: readonly string[] = [
  'key', 'label', 'description', 'type', 'enum', 'enumLabels', 'min', 'max', 'step', 'default', 'effect', 'pattern',
];
const FIELD_TYPES: readonly string[] = ['string', 'text', 'number', 'boolean', 'list', 'json', 'file'];
const EFFECTS: readonly string[] = ['immediate', 'new-shell', 'restart'];

/** 组 id（单段词）；字段键（点路径 ≥2 段——首段 = 顶层可写域） */
const GROUP_ID_RE = /^[A-Za-z0-9_-]+$/;
const KEY_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
/** 面板排序缺省档（声明 order 缺席时） */
const DEFAULT_ORDER = 100;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fail(where: string, message: string): never {
  throw new Error('ac.globalConfig 声明非法（' + where + '）：' + message);
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(where, '含白名单外字段 ' + key + '（词汇 = ' + allowed.join('/') + '）');
  }
}

/** 包声明解析（ac.globalConfig：坏形/白名单外 = throw；缺席 = null） */
export function parseGlobalConfigDecl(raw: unknown, pkgFile: string): PackageGlobalConfigDecl | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) fail(pkgFile, '须为映射 { module }');
  rejectUnknownKeys(raw, DECL_KEYS, pkgFile);
  const module = raw.module;
  if (typeof module !== 'string' || module === '') fail(pkgFile, 'module 必须是非空字符串（包内声明模块路径）');
  return { module };
}

/** 声明模块路径白名单（包内 src/ 下单文件 .ts——防路径逃逸） */
export function assertGlobalConfigModulePath(modulePath: string, pkgDir: string): void {
  if (!/^\.\/src\/[\w.-]+\.ts$/.test(modulePath)) {
    fail(pkgDir, 'module 路径非法（须为包内 ./src/<file>.ts）：' + modulePath);
  }
}

/** 声明模块导出面：groups = globalConfig（必需；缺席 = undefined，由 validateGlobalConfigGroups fail-loud）；sections = globalConfigSections（可选） */
export interface GlobalConfigModule {
  groups: unknown;
  sections: unknown;
}

/** 读取声明模块导出（动态 import——构建期 gen 链；校验归 validate* / 聚合） */
export async function importGlobalConfig(pkgDir: string, decl: PackageGlobalConfigDecl): Promise<GlobalConfigModule> {
  assertGlobalConfigModulePath(decl.module, pkgDir);
  const mod = await import(pathToFileURL(path.join(pkgDir, decl.module)).href) as { globalConfig?: unknown; globalConfigSections?: unknown };
  return { groups: mod.globalConfig, sections: mod.globalConfigSections };
}

/** 缺省值与字段类型自洽性（渲染提示的形状闸——错形缺省面板会画错控件初值） */
function checkDefault(field: GlobalConfigField, where: string): void {
  const d = field.default;
  if (d === undefined) return;
  // 函数声明形态（非 const 箭头）：never 返回的调用点收窄依赖显式声明的函数名
  function bad(expect: string): never {
    return fail(where, 'default 须为' + expect + '（type ' + field.type + '）：' + JSON.stringify(d));
  }
  switch (field.type) {
    case 'boolean':
      if (typeof d !== 'boolean') bad('布尔');
      break;
    case 'number':
      if (typeof d !== 'number' || !Number.isFinite(d)
        || (field.min !== undefined && d < field.min) || (field.max !== undefined && d > field.max)) {
        bad('min/max 内的有限数');
      }
      break;
    case 'list':
      if (!Array.isArray(d) || !d.every((x) => typeof x === 'string')) bad('字符串数组');
      break;
    case 'json': {
      // JSON 可序列化：undefined / 函数 / 非普通对象（Date 等）落盘即变形
      const walk = (v: unknown): void => {
        if (v === undefined || typeof v === 'function') bad('JSON 可序列化值');
        if (Array.isArray(v)) v.forEach(walk);
        else if (isPlainObject(v)) Object.values(v).forEach(walk);
        else if (v !== null && typeof v === 'object') bad('JSON 可序列化值');
      };
      walk(d);
      break;
    }
    default: {
      // string / text / file
      if (typeof d !== 'string') bad('字符串');
      if (field.enum !== undefined && !field.enum.includes(d)) bad('enum 候选之一');
      if (field.pattern !== undefined && d !== '' && !new RegExp(field.pattern).test(d)) bad('匹配 pattern 的值');
    }
  }
}

/** 单字段校验（词汇白名单 + 形状闸；返回归一副本） */
function validateField(raw: unknown, where: string): GlobalConfigField {
  if (!isPlainObject(raw)) fail(where, '字段须为对象');
  rejectUnknownKeys(raw, FIELD_KEYS, where);
  const key = raw.key;
  if (typeof key !== 'string' || !KEY_RE.test(key)) fail(where, 'key 须为点路径（≥2 段，首段 = 顶层可写域）');
  const label = raw.label;
  if (typeof label !== 'string' || label.trim() === '') fail(where + ' ' + key, 'label 须为非空字符串');
  const type = raw.type;
  if (typeof type !== 'string' || !FIELD_TYPES.includes(type)) {
    fail(where + ' ' + key, 'type 须为 ' + FIELD_TYPES.join('/') + ' 之一');
  }
  const field: GlobalConfigField = { key, label, type: type as GlobalConfigField['type'] };
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') fail(where + ' ' + key, 'description 须为字符串');
    field.description = raw.description;
  }
  if (raw.enum !== undefined) {
    const e = raw.enum;
    if (type !== 'string' || !Array.isArray(e) || e.length === 0
      || !e.every((x) => typeof x === 'string' && x !== '') || new Set(e).size !== e.length) {
      fail(where + ' ' + key, 'enum 须为 type string 上的非空去重字符串数组');
    }
    field.enum = e as string[];
  }
  if (raw.enumLabels !== undefined) {
    const m = raw.enumLabels;
    if (type !== 'string' || field.enum === undefined || !isPlainObject(m)) {
      fail(where + ' ' + key, 'enumLabels 须为带 enum 的 type string 字段上的 { 值: 文案 } 映射');
    }
    for (const [v, text] of Object.entries(m)) {
      if (!field.enum.includes(v)) fail(where + ' ' + key, 'enumLabels 含 enum 之外的值：' + v);
      if (typeof text !== 'string' || text.trim() === '') fail(where + ' ' + key, 'enumLabels[' + v + '] 须为非空字符串');
    }
    field.enumLabels = m as Record<string, string>;
  }
  for (const name of ['min', 'max', 'step'] as const) {
    const v = raw[name];
    if (v === undefined) continue;
    if (type !== 'number' || typeof v !== 'number' || !Number.isFinite(v)) {
      fail(where + ' ' + key, name + ' 须为 type number 上的有限数');
    }
    field[name] = v as number;
  }
  if (raw.effect !== undefined) {
    if (typeof raw.effect !== 'string' || !EFFECTS.includes(raw.effect)) {
      fail(where + ' ' + key, 'effect 须为 ' + EFFECTS.join('/') + ' 之一');
    }
    field.effect = raw.effect as GlobalConfigField['effect'];
  }
  if (raw.pattern !== undefined) {
    if (typeof raw.pattern !== 'string') fail(where + ' ' + key, 'pattern 须为正则源串');
    try { new RegExp(raw.pattern); } catch (err) { fail(where + ' ' + key, 'pattern 非合法正则：' + String(err)); }
    field.pattern = raw.pattern;
  }
  // 缺省自洽闸置于全部约束就位之后——enum / min-max / pattern 都参与缺省值判定
  if (raw.default !== undefined) {
    field.default = raw.default;
    checkDefault(field, where + ' ' + key);
  }
  return field;
}

/** 声明模块导出校验（须为 globalConfig: GlobalConfigGroup[]；归一为剥离未知键的副本） */
export function validateGlobalConfigGroups(raw: unknown, where: string): GlobalConfigGroup[] {
  if (!Array.isArray(raw)) fail(where, '声明模块须导出 globalConfig: GlobalConfigGroup[]（数组）');
  return raw.map((g, i) => {
    const at = where + ' 第 ' + (i + 1) + ' 组';
    if (!isPlainObject(g)) fail(at, '须为对象');
    rejectUnknownKeys(g, GROUP_KEYS, at);
    const id = g.id;
    if (typeof id !== 'string' || !GROUP_ID_RE.test(id)) fail(at, 'id 须为单段词（字母/数字/_/-）');
    const label = g.label;
    if (typeof label !== 'string' || label.trim() === '') fail(at + ' ' + String(id), 'label 须为非空字符串');
    const group: GlobalConfigGroup = { id, label, fields: [] };
    if (g.description !== undefined) {
      if (typeof g.description !== 'string') fail(at + ' ' + id, 'description 须为字符串');
      group.description = g.description;
    }
    if (g.order !== undefined) {
      if (typeof g.order !== 'number' || !Number.isFinite(g.order)) fail(at + ' ' + id, 'order 须为有限数');
      group.order = g.order;
    }
    // 组级 section 路由（cr-1757）：词形闸在此，引用闸（节须有声明）归聚合——
    // 节声明可住他包，单模块校验面看不到全集
    if (g.section !== undefined) {
      if (typeof g.section !== 'string' || !GROUP_ID_RE.test(g.section)) fail(at + ' ' + id, 'section 须为节 id（单段词：字母/数字/_/-）');
      group.section = g.section;
    }
    if (!Array.isArray(g.fields) || g.fields.length === 0) fail(at + ' ' + id, 'fields 须为非空数组');
    group.fields = g.fields.map((f, j) => validateField(f, at + ' ' + id + ' 第 ' + (j + 1) + ' 字段'));
    return group;
  });
}

/** 节声明导出校验（可选导出 globalConfigSections；缺席 = []；归一为剥离未知键的副本——键序固定，供跨包深相等比对） */
export function validateGlobalConfigSections(raw: unknown, where: string): GlobalConfigSection[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(where, 'globalConfigSections 须为 GlobalConfigSection[]（数组）');
  return raw.map((s, i) => {
    const at = where + ' 第 ' + (i + 1) + ' 节';
    if (!isPlainObject(s)) fail(at, '须为对象');
    rejectUnknownKeys(s, SECTION_KEYS, at);
    const id = s.id;
    if (typeof id !== 'string' || !GROUP_ID_RE.test(id)) fail(at, 'id 须为单段词（字母/数字/_/-）');
    const label = s.label;
    if (typeof label !== 'string' || label.trim() === '') fail(at + ' ' + id, 'label 须为非空字符串');
    const section: GlobalConfigSection = { id, label };
    if (s.description !== undefined) {
      if (typeof s.description !== 'string') fail(at + ' ' + id, 'description 须为字符串');
      section.description = s.description;
    }
    if (s.order !== undefined) {
      if (typeof s.order !== 'number' || !Number.isFinite(s.order)) fail(at + ' ' + id, 'order 须为有限数');
      section.order = s.order;
    }
    return section;
  });
}

/**
 * 扫 repoRoot 下各包 package.json 的 ac.globalConfig → import 声明模块 →
 * 校验 → 目录条目（owner = 声明包目录名——溯源锚）。fail-loud：坏声明 /
 * 坏模块 / 跨包撞组 id 或字段键 / 键首段不在可写域 / 组指向未声明节 /
 * 节声明跨包不一致。排序稳定：组 order 升序（缺席 100）→ owner → id；节
 * order → id。空聚合（无包声明）= 合法零态。
 *
 * 两遍：节声明可住任意包（readdir 序不保证声明先于引用），组的引用闸置于
 * 全包收集之后。
 */
export async function aggregateGlobalConfig(repoRoot: string): Promise<GlobalConfigCatalog> {
  const packagesDir = path.join(repoRoot, 'packages');
  const domains = new Set(Object.keys(aggregateConfigDomains(repoRoot)));
  const groups: GlobalConfigEntry[] = [];
  const groupOwners = new Map<string, string>();
  const fieldOwners = new Map<string, string>();
  const sectionDecls = new Map<string, { decl: GlobalConfigSection; owners: string[] }>();
  for (const name of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const pkgDir = path.join(packagesDir, name.name);
    const pkgFile = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgFile)) continue;
    let pkg: { ac?: { globalConfig?: unknown } };
    try {
      pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf-8')) as { ac?: { globalConfig?: unknown } };
    } catch (err: unknown) {
      throw new Error('包 package.json 坏 JSON（全局配置声明聚合）：' + pkgFile + '——' + String(err));
    }
    const decl = parseGlobalConfigDecl(pkg.ac?.globalConfig, pkgFile);
    if (decl === null) continue;
    const mod = await importGlobalConfig(pkgDir, decl);
    // 节声明先入册：共享一节的包须声明同一份（走散即两套叶——归一副本键序固定，深相等可比）
    for (const s of validateGlobalConfigSections(mod.sections, name.name)) {
      const prev = sectionDecls.get(s.id);
      if (prev === undefined) {
        sectionDecls.set(s.id, { decl: s, owners: [name.name] });
        continue;
      }
      if (JSON.stringify(prev.decl) !== JSON.stringify(s)) {
        throw new Error('全局配置节声明跨包不一致：' + s.id + '（' + prev.owners.join('/') + ' 与 ' + name.name + '）——共享一节须声明同一份词条 / 说明 / 叶序');
      }
      if (!prev.owners.includes(name.name)) prev.owners.push(name.name);
    }
    for (const g of validateGlobalConfigGroups(mod.groups, name.name)) {
      const prevGroup = groupOwners.get(g.id);
      if (prevGroup !== undefined) {
        throw new Error('全局配置声明跨包撞组 id：' + g.id + '（' + prevGroup + ' 与 ' + name.name + '）');
      }
      groupOwners.set(g.id, name.name);
      for (const f of g.fields) {
        const domain = f.key.split('.')[0];
        if (!domains.has(domain)) {
          throw new Error('全局配置声明键不在可写域（' + f.key + '——域 ' + domain
            + ' 未经 ac.configDomains 注册，面板写不进去；cr-1168 同类缺口）：' + name.name);
        }
        const prevField = fieldOwners.get(f.key);
        if (prevField !== undefined) {
          throw new Error('全局配置声明跨包撞字段键：' + f.key + '（' + prevField + ' 与 ' + name.name + '）');
        }
        fieldOwners.set(f.key, name.name);
      }
      groups.push({ ...g, owner: name.name });
    }
  }
  // 引用闸：组的落点节必须有节声明——拼错 / 漏导出即红（否则该组在面板上不可达，静默丢功能）
  for (const g of groups) {
    if (g.section !== undefined && !sectionDecls.has(g.section)) {
      throw new Error('全局配置声明组指向未声明节：' + g.id + ' → ' + g.section
        + '（' + g.owner + '——在声明模块导出 globalConfigSections 补该节）');
    }
  }
  const orderOf = (x: { order?: number }): number => x.order ?? DEFAULT_ORDER;
  groups.sort((a, b) => (orderOf(a) - orderOf(b))
    || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sections: GlobalConfigSectionEntry[] = [...sectionDecls]
    .map(([id, { decl, owners }]) => ({ ...decl, id, owners: [...owners].sort() }))
    .sort((a, b) => (orderOf(a) - orderOf(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { groups, sections };
}
