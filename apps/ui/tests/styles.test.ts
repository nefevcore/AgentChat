// ============================================================
// styles.test.ts —— UI 入口 L0 样式导入面对账（cr-673）
//
// 症状史：cr-577 只补 tokens.css，badge.css 当时按「零消费」不补——实际有 9 个
// 行包在用 .ui-badge 族（状态/标签/类型徽记三族 + .ui-avatar-badge + tt-* 色相），
// 浏览器里整族没有任何规则。根因不是漏了一行 import，而是入口手工维护「kit css
// 子集」——kit 加层、消费面变化都无人对账，于是同一处漏导复发两次。
// 本用例把口径改成全集等式：kit package.json 导出的每个 css 子路径都必须在入口
// 导入。新增 L0 层（或新 css 子路径）未进入口即红，不再靠人记得。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = join(here, '..');
const repoRoot = join(uiRoot, '..', '..');

const kitPkg = JSON.parse(readFileSync(join(repoRoot, 'packages/ac-webui-kit/package.json'), 'utf-8')) as { exports: Record<string, string> };
const cssSubpaths = Object.keys(kitPkg.exports).filter((k) => k.endsWith('.css'));
const entry = readFileSync(join(uiRoot, 'client/main.ts'), 'utf-8');
const imported = new Set([...entry.matchAll(/import\s+['"](@agentchat\/webui-kit\/[^'"]+\.css)['"]/g)].map((m) => m[1]));

describe('cr-673 · UI 入口 L0 样式导入面', () => {
  it('kit 导出的每个 css 子路径都在入口导入（新增层不许静默缺席）', () => {
    expect(cssSubpaths.length).toBe(4);
    for (const sub of cssSubpaths) {
      const spec = '@agentchat/webui-kit/' + sub.replace(/^\.\//, '');
      expect(imported.has(spec), '入口未导入 kit L0 层：' + spec).toBe(true);
    }
  });
});

// cr-1773：Chromium 121+ 元素上 scrollbar-width / scrollbar-color 取非 auto 值即弃用
// ::-webkit-scrollbar 伪元素定制、改画系统标准滚动条——各组件为 Firefox 写的回退若裸写
// 在通用规则里，Chromium 下自写的细条配方静默失效（零报错、typecheck 全绿），只有肉眼
// 能发现。口径：这两个属性只许出现在 @supports not selector(::-webkit-scrollbar) 块内。
// 扫描面 = apps/ui/src + packages 下全部 .vue / .css（前端行住 client/、kit 住 src/base/），
// 只排 node_modules / dist。
const styleRoots = [join(uiRoot, 'src'), join(repoRoot, 'packages')];
const styleFiles: string[] = [];
const walk = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (/\.(vue|css)$/.test(name)) styleFiles.push(p);
  }
};
for (const root of styleRoots) walk(root);

describe('cr-1773 · 滚动条标准属性只在无伪元素引擎生效', () => {
  it('scrollbar-width / scrollbar-color 只出现在 @supports not selector(::-webkit-scrollbar) 块内', () => {
    expect(styleFiles.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const file of styleFiles) {
      const src = readFileSync(file, 'utf-8');
      // 逐段剥离 @supports 块后，剩余文本里不得再有这两个属性
      const stripped = src.replace(/@supports\s+not\s+selector\(\s*::-webkit-scrollbar\s*\)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
      const m = stripped.match(/scrollbar-(?:width|color)\s*:/);
      if (m) {
        const line = stripped.slice(0, m.index).split('\n').length;
        offenders.push(relative(repoRoot, file) + ':' + line);
      }
    }
    expect(offenders, '裸写 scrollbar-width/color（Chromium 下会让 ::-webkit-scrollbar 细条失效，收进 @supports not selector(::-webkit-scrollbar) 块）：\n' + offenders.join('\n')).toEqual([]);
  });
});
