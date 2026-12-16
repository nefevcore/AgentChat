// ============================================================
// global-config.test.ts —— 全局配置声明聚合（cr-1684）
// 链路：package.json ac.globalConfig { module } → 声明模块
// globalConfig 导出（形状/缺省自洽闸）+ globalConfigSections 节声明（cr-1757）
// → aggregateGlobalConfig（可写域闸 / 撞名闸 / 节引用闸 / 共享节一致闸）
// → row-catalog.json 顶层 globalConfig / globalConfigSections（gen 携带）。
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  parseGlobalConfigDecl,
  assertGlobalConfigModulePath,
  importGlobalConfig,
  validateGlobalConfigGroups,
  validateGlobalConfigSections,
  aggregateGlobalConfig,
} from '../src/global-config.ts';

const ROOT = path.join('sandbox', 'test-global-config-' + process.pid);
// 聚合用例各自独立包集（readdir 序不保证——前序用例的坏包不得混入后序判定）
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

/** 写一个声明包：package.json ac（configDomains + globalConfig）+ 声明模块 */
function writePkg(dir: string, moduleSrc: string, domains: string[] = ['settings'], declared = true): string {
  const pkgDir = path.join(ROOT, 'packages', dir, '');
  fs.mkdirSync(path.join(pkgDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
    name: dir,
    ac: { configDomains: domains, ...(declared ? { globalConfig: { module: './src/global-config.ts' } } : {}) },
  }));
  fs.writeFileSync(path.join(pkgDir, 'src', 'global-config.ts'), moduleSrc);
  return pkgDir;
}

const GOOD = [
  "{ id: 'snaps', label: '快照', order: 10, fields: [",
  "  { key: 'settings.snaps.maxBytes', label: '上限', type: 'number', min: 0, step: 1048576, default: 2097152 },",
  "  { key: 'settings.snaps.mode', label: '档位', type: 'string', enum: ['off', 'strict'], enumLabels: { strict: '严格' }, default: 'strict', effect: 'new-shell' },",
  "  { key: 'settings.snaps.enabled', label: '启用', type: 'boolean', default: true },",
  "  { key: 'settings.snaps.url', label: '地址', type: 'string', pattern: '^wss?://', description: '留空 = 清除' },",
  "  { key: 'settings.snaps.paths', label: '清单', type: 'list', default: [] },",
  "  { key: 'settings.snaps.block', label: '结构化', type: 'json', default: { a: [1, 'x'] } },",
  "  { key: 'settings.snaps.cfg', label: '配置文件', type: 'file' },",
  "  { key: 'settings.snaps.note', label: '多行', type: 'text' },",
  "] }",
].join('\n');

describe('cr-1684 声明面', () => {
  it('decl 解析：缺席 null / 正常 / 白名单外与坏形 fail-loud', () => {
    expect(parseGlobalConfigDecl(undefined, 'p.json')).toBeNull();
    expect(parseGlobalConfigDecl(null, 'p.json')).toBeNull();
    expect(parseGlobalConfigDecl({ module: './src/global-config.ts' }, 'p.json'))
      .toEqual({ module: './src/global-config.ts' });
    expect(() => parseGlobalConfigDecl({ module: './src/x.ts', extra: 1 }, 'p.json')).toThrow('白名单外字段');
    expect(() => parseGlobalConfigDecl({ module: 42 }, 'p.json')).toThrow('非空字符串');
    expect(() => parseGlobalConfigDecl('./src/x.ts', 'p.json')).toThrow('须为映射');
  });

  it('模块路径白名单：包内 src/ 单文件 .ts；逃逸拒绝', () => {
    assertGlobalConfigModulePath('./src/global-config.ts', 'p');
    expect(() => assertGlobalConfigModulePath('../evil.ts', 'p')).toThrow('路径非法');
    expect(() => assertGlobalConfigModulePath('./src/a/b.ts', 'p')).toThrow('路径非法');
    expect(() => assertGlobalConfigModulePath('./dist/x.js', 'p')).toThrow('路径非法');
  });
});

describe('cr-1684 形状与缺省自洽闸（validateGlobalConfigGroups）', () => {

  const validate = (src: string) => {
    // 同包同路径跨用例不复用（ESM 模块缓存）——每条用例独立包目录
    const dir = writePkg('pkg-shape-' + Math.random().toString(36).slice(2, 8), src);
    return importGlobalConfig(dir, { module: './src/global-config.ts' })
      .then((mod) => validateGlobalConfigGroups(mod.groups, 'x'));
  };

  it('全类型声明通过 + 归一副本保留声明序', async () => {
    const groups = await validate('export const globalConfig = [' + GOOD + '];');
    expect(groups).toHaveLength(1);
    expect(groups[0].fields.map((f) => f.key)).toEqual([
      'settings.snaps.maxBytes', 'settings.snaps.mode', 'settings.snaps.enabled', 'settings.snaps.url',
      'settings.snaps.paths', 'settings.snaps.block', 'settings.snaps.cfg', 'settings.snaps.note',
    ]);
    expect(groups[0].fields[1]).toEqual({
      key: 'settings.snaps.mode', label: '档位', type: 'string', enum: ['off', 'strict'],
      enumLabels: { strict: '严格' }, default: 'strict', effect: 'new-shell',
    });
  });

  it('非数组导出 fail-loud', async () => {
    await expect(validate('export const globalConfig = { id: "x" };')).rejects.toThrow('须导出 globalConfig');
  });

  it('导出缺席 fail-loud', async () => {
    const dir = writePkg('pkg-noexport', 'export const other = 1;');
    await expect(importGlobalConfig(dir, { module: './src/global-config.ts' })
      .then((mod) => validateGlobalConfigGroups(mod.groups, 'x'))).rejects.toThrow('须导出 globalConfig');
  });

  it('组/字段白名单外字段 fail-loud', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [], extra: 1 }];'))
      .rejects.toThrow('白名单外字段 extra');
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", efect: 1 }] }];'))
      .rejects.toThrow('白名单外字段 efect');
  });

  it('字段键须点路径 ≥2 段（首段 = 顶层域）', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "settings", label: "x", type: "string" }] }];'))
      .rejects.toThrow('key 须为点路径');
  });

  it('enum 须在 string 上 / 候选非空去重', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "number", enum: ["1"] }] }];'))
      .rejects.toThrow('enum 须为 type string');
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", enum: ["a", "a"] }] }];'))
      .rejects.toThrow('enum 须为 type string');
  });

  it('enumLabels：带 enum 的 string 上的 { 值: 文案 }——enum 外的值 / 空文案 / 无 enum fail-loud（cr-1686）', async () => {
    const field = (body: string) => 'export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", ' + body + ' }] }];';
    await expect(validate(field('enum: ["a", "b"], enumLabels: { a: "甲" }')))
      .resolves.toMatchObject([{ fields: [{ enumLabels: { a: '甲' } }] }]);
    await expect(validate(field('enum: ["a"], enumLabels: { c: "丙" }'))).rejects.toThrow('enumLabels 含 enum 之外的值：c');
    await expect(validate(field('enum: ["a"], enumLabels: { a: " " }'))).rejects.toThrow('enumLabels[a] 须为非空字符串');
    await expect(validate(field('enumLabels: { a: "甲" }'))).rejects.toThrow('enumLabels 须为');
  });

  it('min/max/step 须在 number 上', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", min: 1 }] }];'))
      .rejects.toThrow('min 须为 type number');
  });

  it('缺省值与类型自洽：布尔/数值范围/enum 候选/pattern/JSON 可序列化', async () => {
    const field = (body: string) => 'export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", ' + body + ' }] }];';
    await expect(validate(field('type: "boolean", default: "yes"'))).rejects.toThrow('default 须为布尔');
    await expect(validate(field('type: "number", min: 0, max: 10, default: 11'))).rejects.toThrow('min/max 内的有限数');
    await expect(validate(field('type: "string", enum: ["a", "b"], default: "c"'))).rejects.toThrow('enum 候选之一');
    await expect(validate(field('type: "string", pattern: "^wss?://", default: "http://x"'))).rejects.toThrow('匹配 pattern');
    await expect(validate(field('type: "string", pattern: "^wss?://", default: ""'))).resolves.toHaveLength(1); // 空串 = 清除，不受 pattern 约束
    await expect(validate(field('type: "json", default: { f: () => 1 }'))).rejects.toThrow('JSON 可序列化值');
    await expect(validate(field('type: "list", default: [1]'))).rejects.toThrow('字符串数组');
  });

  it('effect / pattern 词形闸', async () => {
    const field = (body: string) => 'export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", ' + body + ' }] }];';
    await expect(validate(field('effect: "later"'))).rejects.toThrow('effect 须为');
    await expect(validate(field('pattern: "("'))).rejects.toThrow('pattern 非合法正则');
  });

  it('字段 section 仍退役（cr-1698）：字段级声明 = 白名单外字段 fail-loud；组级 section 路由合法（cr-1757）', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", section: "sessionDefaults" }] }];'))
      .rejects.toThrow('白名单外字段 section');
    const groups = await validate('export const globalConfig = [{ id: "g", label: "G", section: "files", fields: [{ key: "a.b", label: "x", type: "string" }] }];');
    expect(groups[0].section).toBe('files');
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", section: "a.b", fields: [{ key: "a.b", label: "x", type: "string" }] }];'))
      .rejects.toThrow('section 须为节 id');
  });

  it('节声明（cr-1757）：缺席 = []；非数组 / 词形 / 白名单外字段 fail-loud；归一键序固定', () => {
    expect(validateGlobalConfigSections(undefined, 'x')).toEqual([]);
    expect(validateGlobalConfigSections([{ id: 'files', label: '文件', description: 'd', order: 21 }], 'x'))
      .toEqual([{ id: 'files', label: '文件', description: 'd', order: 21 }]);
    expect(() => validateGlobalConfigSections({ id: 'files' }, 'x')).toThrow('须为 GlobalConfigSection[]');
    expect(() => validateGlobalConfigSections([{ id: 'a.b', label: 'x' }], 'x')).toThrow('id 须为单段词');
    expect(() => validateGlobalConfigSections([{ id: 's', label: ' ' }], 'x')).toThrow('label 须为非空字符串');
    expect(() => validateGlobalConfigSections([{ id: 's', label: 'S', oder: 1 }], 'x')).toThrow('白名单外字段 oder');
    expect(() => validateGlobalConfigSections([{ id: 's', label: 'S', order: '1' }], 'x')).toThrow('order 须为有限数');
  });

  it('空字段清单 / 空 label fail-loud', async () => {
    await expect(validate('export const globalConfig = [{ id: "g", label: "G", fields: [] }];')).rejects.toThrow('fields 须为非空数组');
    await expect(validate('export const globalConfig = [{ id: "g", label: " ", fields: [{ key: "a.b", label: "x", type: "string" }] }];'))
      .rejects.toThrow('label 须为非空字符串');
  });

  it('文档形态可用：type-only 导入 + 类型标注（strip-only 直载——import type 整句擦除）', async () => {
    const src = [
      "import type { GlobalConfigGroup } from 'ac-extension-core';",
      'const LIMIT = 4096;',
      'export const globalConfig: GlobalConfigGroup[] = [',
      "  { id: 'typed', label: 'T', fields: [{ key: 'settings.typed.limit', label: '上限', type: 'number', default: LIMIT }] },",
      '];',
    ].join('\n');
    const groups = await validate(src);
    expect(groups[0].fields[0].default).toBe(4096); // 缺省值引用实现常量（单源）
  });
});

describe('cr-1684 聚合（aggregateGlobalConfig）', () => {
  it('并集聚合 + owner 溯源 + 排序（order 升序 → owner → id）', async () => {
    writePkg('pkg-zeta', "export const globalConfig = [{ id: 'z', label: 'Z', fields: [{ key: 'settings.z.k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-alpha', "export const globalConfig = [{ id: 'dev', label: 'D', order: 10, fields: [{ key: 'settings.dev.on', label: 'on', type: 'boolean' }] }];", ['settings', 'source']);
    writePkg('pkg-alpha2', "export const globalConfig = [{ id: 'src', label: 'S', fields: [{ key: 'source.fs.cadence', label: 'c', type: 'string' }] }];", ['source']);
    writePkg('pkg-none', 'export const other = 1;', ['settings'], false); // 不声明 → 不参与
    const out = await aggregateGlobalConfig(ROOT);
    expect(out.groups.map((g) => [g.id, g.owner])).toEqual([['dev', 'pkg-alpha'], ['src', 'pkg-alpha2'], ['z', 'pkg-zeta']]);
    expect(out.sections).toEqual([]);
    expect(out.groups[0]).toEqual({
      id: 'dev', label: 'D', order: 10, owner: 'pkg-alpha',
      fields: [{ key: 'settings.dev.on', label: 'on', type: 'boolean' }],
    });
  });

  it('声明键首段不在可写域 → fail-loud（声明了却写不进去的构建期闸）', async () => {
    writePkg('pkg-domain', "export const globalConfig = [{ id: 'd', label: 'D', fields: [{ key: 'nowhere.k', label: 'k', type: 'boolean' }] }];", ['settings']);
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('不在可写域（nowhere.k');
  });

  it('跨包撞组 id / 撞字段键 → fail-loud', async () => {
    writePkg('pkg-dup-a', "export const globalConfig = [{ id: 'same', label: 'A', fields: [{ key: 'settings.a.k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-dup-b', "export const globalConfig = [{ id: 'same', label: 'B', fields: [{ key: 'settings.b.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('撞组 id：same（pkg-dup-a 与 pkg-dup-b）');
    writePkg('pkg-dup-c', "export const globalConfig = [{ id: 'other', label: 'C', fields: [{ key: 'settings.a.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('撞组 id'); // 组撞先于键撞（b 在场）
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-dup-b'), { recursive: true, force: true });
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('撞字段键：settings.a.k（pkg-dup-a 与 pkg-dup-c）');
  });

  it('无包声明 = 合法零态（空 packages 目录——目录缺席与 configDomains 聚合同款 fail-loud）', async () => {
    fs.mkdirSync(path.join(ROOT, 'packages'), { recursive: true });
    expect(await aggregateGlobalConfig(ROOT)).toEqual({ groups: [], sections: [], units: [] });
  });

  it('节聚合（cr-1757）：共享节 owners 并集 + 引用组保留 section；节按 order → id 排序；声明包序在引用包之后亦通过（两遍）', async () => {
    // 引用包先于声明包入册（readdir 序）——引用闸在全包收集之后
    writePkg('pkg-a-ref', "export const globalConfig = [{ id: 'snap', label: 'S', section: 'files', fields: [{ key: 'settings.snap.k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-b-decl', "export const globalConfigSections = [{ id: 'files', label: '文件', order: 21 }, { id: 'mcp', label: 'M', order: 24 }];\nexport const globalConfig = [{ id: 'fs', label: 'F', section: 'files', fields: [{ key: 'settings.fs.k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-c-dup', "export const globalConfigSections = [{ id: 'files', label: '文件', order: 21 }];\nexport const globalConfig = [{ id: 'm', label: 'M', section: 'mcp', fields: [{ key: 'settings.m.k', label: 'k', type: 'boolean' }] }];");
    const out = await aggregateGlobalConfig(ROOT);
    expect(out.groups.filter((g) => g.section === 'files').map((g) => g.id)).toEqual(['snap', 'fs']); // 组序 order → owner → id
    expect(out.sections).toEqual([
      { id: 'files', label: '文件', order: 21, owners: ['pkg-b-decl', 'pkg-c-dup'] },
      { id: 'mcp', label: 'M', order: 24, owners: ['pkg-b-decl'] },
    ]);
  });

  it('共享节声明走散 → fail-loud（词条 / 说明 / 叶序任一不同）；同包重复声明幂等', async () => {
    writePkg('pkg-x', "export const globalConfigSections = [{ id: 'files', label: '文件' }];\nexport const globalConfig = [{ id: 'x', label: 'X', section: 'files', fields: [{ key: 'settings.x.k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-y', "export const globalConfigSections = [{ id: 'files', label: '文件', description: '多了一句' }];\nexport const globalConfig = [{ id: 'y', label: 'Y', section: 'files', fields: [{ key: 'settings.y.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('节声明跨包不一致：files（pkg-x 与 pkg-y）');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-y'), { recursive: true, force: true });
    const out = await aggregateGlobalConfig(ROOT);
    expect(out.sections).toEqual([{ id: 'files', label: '文件', owners: ['pkg-x'] }]);
  });

  it('组指向未声明节 → fail-loud（拼错 / 漏导出——否则该组在面板上不可达）', async () => {
    writePkg('pkg-orphan', "export const globalConfigSections = [{ id: 'file', label: '文件' }];\nexport const globalConfig = [{ id: 'o', label: 'O', section: 'files', fields: [{ key: 'settings.o.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('组指向未声明节：o → files（pkg-orphan');
  });

  it('节 group（cr-1771）：归一保留、缺席不带键（节序仍 order → id）；共享节一方带 group = 走散；词表外 fail-loud', async () => {
    writePkg('pkg-sec', "export const globalConfigSections = [{ id: 'files', label: '文件', order: 21, group: 'system' }, { id: 'mcp', label: 'M' }];\nexport const globalConfig = [{ id: 'sec-fs', label: 'F', section: 'files', fields: [{ key: 'settings.secFs.k', label: 'k', type: 'boolean' }] }];");
    const out = await aggregateGlobalConfig(ROOT);
    expect(out.sections).toEqual([
      { id: 'files', label: '文件', order: 21, group: 'system', owners: ['pkg-sec'] },
      { id: 'mcp', label: 'M', owners: ['pkg-sec'] }, // 缺席不带键——落次级区由前端缺省承担
    ]);
    writePkg('pkg-sec-2', "export const globalConfigSections = [{ id: 'files', label: '文件', order: 21 }];\nexport const globalConfig = [{ id: 'sec-fs-2', label: 'F2', section: 'files', fields: [{ key: 'settings.secFs2.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('节声明跨包不一致：files（pkg-sec 与 pkg-sec-2）');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-sec-2'), { recursive: true, force: true });
    writePkg('pkg-sec-bad', "export const globalConfigSections = [{ id: 'x', label: 'X', group: 'advanced' }];\nexport const globalConfig = [{ id: 'sec-bad', label: 'B', fields: [{ key: 'settings.secBad.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('group 须为 main/capability/system 之一');
  });
  // ── cr-1760：per-Agent 单元字段（agentConfig）──
  it('单元字段：校验复用字段闸（键位合成 settings.<unit>.<name>）+ 派生全局组（id = unit、带 unit 标记、agentDescription 剥除）', async () => {
    writePkg('pkg-unit', [
      "export const agentConfig = [{ unit: 'shell-tools', label: '命令执行', order: 30, section: 'general-x', fields: [",
      "  { name: 'defaultTimeout', label: '超时', type: 'number', min: 0, step: 1000, default: 30000, agentDescription: 'Agent 面板说明' },",
      "  { name: 'action', label: '处置', type: 'string', enum: ['handoff', 'kill'], enumLabels: { kill: '终止' }, default: 'handoff' },",
      "] }];",
      "export const globalConfigSections = [{ id: 'general-x', label: 'X' }];",
    ].join('\n'));
    const out = await aggregateGlobalConfig(ROOT);
    expect(out.units).toEqual([{
      unit: 'shell-tools', label: '命令执行', order: 30, section: 'general-x', owner: 'pkg-unit',
      fields: [
        { name: 'defaultTimeout', label: '超时', type: 'number', min: 0, step: 1000, default: 30000, agentDescription: 'Agent 面板说明' },
        { name: 'action', label: '处置', type: 'string', enum: ['handoff', 'kill'], enumLabels: { kill: '终止' }, default: 'handoff' },
      ],
    }]);
    expect(out.groups).toEqual([{
      id: 'shell-tools', label: '命令执行', owner: 'pkg-unit', unit: 'shell-tools', order: 30, section: 'general-x',
      fields: [
        { key: 'settings.shell-tools.defaultTimeout', label: '超时', type: 'number', min: 0, step: 1000, default: 30000 },
        // 派生副本不含 name（全局组按 key 取）
        { key: 'settings.shell-tools.action', label: '处置', type: 'string', enum: ['handoff', 'kill'], enumLabels: { kill: '终止' }, default: 'handoff' },
      ],
    }]);
  });

  it('单元字段坏形 fail-loud：unit 非单段词 / 字段 name 非单段词 / 组内重名 / 字段约束经同一字段闸（enum 在 number 上拒）', async () => {
    writePkg('pkg-bad-unit', "export const agentConfig = [{ unit: 'a.b', label: 'X', fields: [{ name: 'k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('unit 须为单段词');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-bad-unit'), { recursive: true, force: true });
    writePkg('pkg-bad-name', "export const agentConfig = [{ unit: 'u', label: 'X', fields: [{ name: 'a.b', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('name 须为单段词');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-bad-name'), { recursive: true, force: true });
    writePkg('pkg-dup-name', "export const agentConfig = [{ unit: 'u', label: 'X', fields: [{ name: 'k', label: 'k', type: 'boolean' }, { name: 'k', label: 'k2', type: 'number' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('组内字段重名：k');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-dup-name'), { recursive: true, force: true });
    writePkg('pkg-bad-enum', "export const agentConfig = [{ unit: 'u', label: 'X', fields: [{ name: 'k', label: 'k', type: 'number', enum: ['a'] }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('enum 须为 type string');
  });

  it('撞名闸：跨包撞单元名 / 派生组撞手写组 id / 同键双手写（派生 + globalConfig）→ fail-loud 并指路', async () => {
    writePkg('pkg-u1', "export const agentConfig = [{ unit: 'same', label: 'A', fields: [{ name: 'k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-u2', "export const agentConfig = [{ unit: 'same', label: 'B', fields: [{ name: 'k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('撞单元名：same（pkg-u1 与 pkg-u2）');
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-u2'), { recursive: true, force: true });
    writePkg('pkg-hand', "export const globalConfig = [{ id: 'same', label: 'H', fields: [{ key: 'settings.other.k', label: 'k', type: 'boolean' }] }];");
    const err: unknown = await aggregateGlobalConfig(ROOT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toMatch(/撞组 id：same（pkg-(u1|hand) 与 pkg-(hand|u1)）/);
    expect(msg).toContain('单元字段派生的全局组以单元名为 id'); // 指路文案（同单元不要再手写 globalConfig 组）
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-hand'), { recursive: true, force: true });
    writePkg('pkg-hand2', "export const globalConfig = [{ id: 'other', label: 'H', fields: [{ key: 'settings.same.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow(/撞字段键：settings\.same\.k（pkg-(u1|hand2) 与 pkg-(hand2|u1)）/);
  });

  it('字段词汇按形状分闸（评审 M2）：全局字段误写 agentDescription → 拒；单元字段误写 key → 拒（键位由聚合器合成）', async () => {
    writePkg('pkg-g-ad', "export const globalConfig = [{ id: 'g', label: 'G', fields: [{ key: 'settings.g.k', label: 'k', type: 'boolean', agentDescription: 'x' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow(/agentDescription/); // 白名单外字段即红
    fs.rmSync(path.join(ROOT, 'packages', 'pkg-g-ad'), { recursive: true, force: true });
    writePkg('pkg-a-key', "export const agentConfig = [{ unit: 'u', label: 'U', fields: [{ name: 'k', key: 'settings.u.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow(/key/);
  });

  it('派生组 section 指向未声明节 → fail-loud（同池引用闸；评审 T3）', async () => {
    writePkg('pkg-u-sec', "export const agentConfig = [{ unit: 'u', label: 'U', section: 'nope', fields: [{ name: 'k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('组指向未声明节：u → nope（pkg-u-sec');
  });

  it('撞名指路不依赖入池序（评审 M1）：手写包名字母序在单元包之前（pkg-a 先于 pkg-u）仍出指路文案', async () => {
    writePkg('pkg-u1', "export const agentConfig = [{ unit: 'same', label: 'A', fields: [{ name: 'k', label: 'k', type: 'boolean' }] }];");
    writePkg('pkg-a-hand', "export const globalConfig = [{ id: 'same', label: 'H', fields: [{ key: 'settings.other.k', label: 'k', type: 'boolean' }] }];");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow(/撞组 id：same（pkg-(u1|a-hand) 与 pkg-(a-hand|u1)）——单元字段派生的全局组以单元名为 id/);
  });

  it('声明模块须导出 globalConfig 或 agentConfig 至少其一', async () => {
    writePkg('pkg-empty', "export const nothing = 1;");
    await expect(aggregateGlobalConfig(ROOT)).rejects.toThrow('须导出 globalConfig 或 agentConfig 至少其一：pkg-empty');
  });
});
