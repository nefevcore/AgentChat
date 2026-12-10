// ============================================================
// global-config.test.ts —— 全局配置声明聚合（cr-1684）
// 链路：package.json ac.globalConfig { module } → 声明模块
// globalConfig 导出（形状/缺省自洽闸）→ aggregateGlobalConfig
// （可写域闸 / 撞名闸）→ row-catalog.json 顶层 globalConfig（gen 携带）。
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  parseGlobalConfigDecl,
  assertGlobalConfigModulePath,
  importGlobalConfig,
  validateGlobalConfigGroups,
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
      .then((raw) => validateGlobalConfigGroups(raw, 'x'));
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
      .then((raw) => validateGlobalConfigGroups(raw, 'x'))).rejects.toThrow('须导出 globalConfig');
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

  it('section 面板路由（cr-1690）：单段词通过并归一保留；缺省不带键；非字符串 / 多段 / 空串 fail-loud', async () => {
    const field = (body: string) => 'export const globalConfig = [{ id: "g", label: "G", fields: [{ key: "a.b", label: "x", type: "string", ' + body + ' }] }];';
    await expect(validate(field('section: "sessionDefaults"'))).resolves.toMatchObject([{ fields: [{ section: 'sessionDefaults' }] }]);
    const plain = await validate(field('default: "a"'));
    expect(plain[0].fields[0]).not.toHaveProperty('section'); // 缺省 = 通用节，不落键
    await expect(validate(field('section: 7'))).rejects.toThrow('section 须为单段词');
    await expect(validate(field('section: "a.b"'))).rejects.toThrow('section 须为单段词');
    await expect(validate(field('section: ""'))).rejects.toThrow('section 须为单段词');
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
    expect(out.map((g) => [g.id, g.owner])).toEqual([['dev', 'pkg-alpha'], ['src', 'pkg-alpha2'], ['z', 'pkg-zeta']]);
    expect(out[0]).toEqual({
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
    expect(await aggregateGlobalConfig(ROOT)).toEqual([]);
  });
});
