// ============================================================
// ac-glob-core：glob→RegExp + 有界 walk
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { globToRegExp, literalDirPrefix, normalizeGlobPattern, walkFiles, toPosix, SKIP_DIRS, SKIP_BASE } from '../src/index.ts';

const tmps: string[] = [];
function tree(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-glob-'));
  tmps.push(dir);
  fs.mkdirSync(path.join(dir, 'src', 'deep', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.ts'), '1');
  fs.writeFileSync(path.join(dir, 'b.test.ts'), '2');
  fs.writeFileSync(path.join(dir, 'src', 'c.ts'), '3');
  fs.writeFileSync(path.join(dir, 'src', 'deep', 'd.tsx'), '4');
  fs.writeFileSync(path.join(dir, 'src', 'deep', 'deeper', 'e.md'), '5');
  fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'y.js'), 'skip');
  return dir;
}

afterEach(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('glob → RegExp', () => {
  it('* 单段 / ** 跨层级（含零段）', () => {
    expect(globToRegExp('*.ts').test('a.ts')).toBe(true);
    expect(globToRegExp('*.ts').test('src/a.ts')).toBe(false); // * 不含 /
    expect(globToRegExp('src/**').test('src/a/b/c.ts')).toBe(true);
    expect(globToRegExp('a/**/b').test('a/b')).toBe(true); // ** 匹配零段
    expect(globToRegExp('a/**/b').test('a/x/y/b')).toBe(true);
    expect(globToRegExp('a/**/b').test('x/a/b')).toBe(false);
  });

  it('? 单字符；{a,b} 交替（嵌套）；[...] 字符类与取反', () => {
    expect(globToRegExp('a?c').test('abc')).toBe(true);
    expect(globToRegExp('a?c').test('ac')).toBe(false);
    expect(globToRegExp('*.{ts,tsx}').test('x.tsx')).toBe(true);
    expect(globToRegExp('*.{ts,tsx}').test('x.js')).toBe(false);
    expect(globToRegExp('src/{a,b/{c,d}}').test('src/b/d')).toBe(true);
    expect(globToRegExp('x[0-9].ts').test('x7.ts')).toBe(true);
    expect(globToRegExp('x[!0-9].ts').test('x7.ts')).toBe(false);
    expect(globToRegExp('x[!0-9].ts').test('xa.ts')).toBe(true);
  });

  it('正则元字符按字面量转义；未闭合括号字面量', () => {
    expect(globToRegExp('a.b+c.ts').test('a.b+c.ts')).toBe(true);
    expect(globToRegExp('a.b.ts').test('axb.ts')).toBe(false); // . 是字面量
    expect(globToRegExp('a[b.ts').test('a[b.ts')).toBe(true);
  });

  it('normalizeGlobPattern：反斜杠/前导 ./ 尾部 /', () => {
    expect(normalizeGlobPattern('.\\src\\*.ts/')).toBe('src/*.ts');
  });
});

describe('walkFiles', () => {
  it('递归收集常规文件；跳过 SKIP_DIRS；隐藏文件包含；名称排序', async () => {
    const root = tree();
    fs.writeFileSync(path.join(root, '.hidden'), 'h');
    const { entries, capped } = await walkFiles(root);
    expect(capped).toBe(false);
    const rels = entries.map((e) => e.rel);
    expect(rels).toContain('.hidden');
    expect(rels).toContain('src/deep/deeper/e.md');
    expect(rels.some((r) => r.includes('node_modules'))).toBe(false);
    expect(rels).toEqual([...rels].sort()); // 确定序
    expect(SKIP_DIRS.has('node_modules')).toBe(true);
  });

  it('base 相对化 rel；isDenied 过滤；基准外回退', async () => {
    const root = tree();
    const sub = path.join(root, 'src');
    const r1 = await walkFiles(sub, { base: root });
    expect(r1.entries.map((e) => e.rel)).toContain('src/deep/d.tsx');
    const r2 = await walkFiles(sub, { isDenied: (abs) => abs.endsWith('d.tsx') });
    expect(r2.entries.map((e) => e.rel)).not.toContain('d.tsx');
    // base 在 root 外 → rel 相对 root 自身
    expect(r1.entries.length).toBeGreaterThan(0);
  });

  it('SKIP_DIRS 含构建产物目录；SKIP_BASE 不含（分层缺省口径）', () => {
    expect(SKIP_DIRS.has('dist')).toBe(true);
    expect(SKIP_DIRS.has('release')).toBe(true);
    expect(SKIP_DIRS.has('file-snapshots')).toBe(true); // 快照镜像树（cr-1205）
  expect(SKIP_DIRS.has('file-versions')).toBe(true); // 版本 blob 镜像树（cr-1653）
    expect(SKIP_BASE.has('dist')).toBe(false);
    expect(SKIP_BASE.has('node_modules')).toBe(true); // 基础层与用户意图无关
  });

  it('skipDirs 整表覆盖：缺省跳过 dist；传 SKIP_BASE 时 dist 进入结果', async () => {
    const root = tree();
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'bundle.js'), 'built');
    const def = (await walkFiles(root)).entries.map((e) => e.rel);
    expect(def).not.toContain('dist/bundle.js'); // 缺省 SKIP_DIRS：产物跳过
    const withSkipBase = (await walkFiles(root, { skipDirs: SKIP_BASE })).entries.map((e) => e.rel);
    expect(withSkipBase).toContain('dist/bundle.js'); // 覆盖为基础层：产物可搜
    expect(withSkipBase).not.toContain('node_modules/x/y.js'); // 基础层仍拦依赖
  });

  it('skippedRoots：只记根层跳过段（深层重复段不记录——fs-search note 透出的口径）', async () => {
    const root = tree();
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'b.js'), 'built');
    fs.mkdirSync(path.join(root, 'src', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'node_modules', 'z.js'), 'dep');
    const { skippedRoots } = await walkFiles(root);
    expect(skippedRoots).toContain('dist'); // 根层产物段记录（note 告知被跳过了什么）
    expect(skippedRoots).toContain('node_modules'); // 根层依赖段同记
    expect(skippedRoots).not.toContain('src/node_modules'); // 深层重复段：已知目录内部结构，不记
  });

  it('toPosix：平台分隔归一', () => {
    expect(toPosix(path.join('a', 'b'))).toBe('a/b');
  });

  it('literalDirPrefix：字面量目录段提取（通配/`**` 前截断；matchBase 无 / 返回 null）', () => {
    expect(literalDirPrefix('packages/ac-fs-search/**/*.ts')).toEqual(['packages', 'ac-fs-search']);
    expect(literalDirPrefix('packages/ac-*/**/*.ts')).toEqual(['packages']);
    expect(literalDirPrefix('src/a.ts')).toEqual(['src']); // 全字面量：末段是文件名
    expect(literalDirPrefix('**/*.ts')).toBeNull(); // 首段通配：无可剪
    expect(literalDirPrefix('*.ts')).toBeNull(); // matchBase：任意深度
    expect(literalDirPrefix('src/*/x.ts')).toEqual(['src']);
  });

  it('pruneDir：返回 true 的目录子树不进入（fs-search glob 剪枝的库侧行为）', async () => {
    const root = tree();
    fs.mkdirSync(path.join(root, 'other'), { recursive: true }); // 应被剪的旁支目录
    fs.writeFileSync(path.join(root, 'other', 'z.ts'), '6');
    const lit = literalDirPrefix('src/**/*.ts')!; // ['src']
    const pruned = await walkFiles(root, {
      pruneDir: (name, rel) => {
        const d = rel.lastIndexOf('/') + 1;
        return d < lit.length && name !== lit[d];
      },
    });
    const rels = pruned.entries.map((e) => e.rel);
    expect(rels).toContain('src/c.ts'); // 前缀子树保留
    expect(rels).not.toContain('other/z.ts'); // 旁支目录整树剪掉
    expect(rels).toContain('a.ts'); // 根级文件不属目录剪枝（正则层过滤）
  });
});
