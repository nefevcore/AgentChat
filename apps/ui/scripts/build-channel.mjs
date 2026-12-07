// ============================================================
// build-channel.mjs —— 通道模块唯一构建器（cr-927 webui-v3 切片① v3 形态；
// cr-1642 单遍化：消费生成的宿主模块表，__deep 合成 / 两遍构建 /
// shared-externalize 相对归一 / 动态 import 改写一并退役——
// docs/design/webui/webui-channel-split.md §3.1）
//
// 产物（<pkg>/client/dist/）：factory 注册 bundle（window.__ModuleLoader__.
// load({id, factory})，模块体副作用全延迟到首物化）+ revision 清单
// manifest.json（rev = 内容哈希；宿主只读不算）。
// isolated:true 自含档（不外部化种子——bundle 自带 vue 等依赖，§4.6 裁决八）；
// 缺省外部化宿主模块表（纯度门：产物剩余 require ⊆ 宿主模块表，违例 fail-loud）。
//
// 包发现（cr-1642）：--root <dir> 指定包根（缺省 <repo>/packages）——第三方
// 插件目录（数据根 files/<id>/<name>/ 的父目录）同一构建器可达；判据 =
// ac.faces.web 声明在场，不再按包名前缀筛（前缀是仓库约定不是装载语义）。
// ============================================================
// cr-1642（cr-1488 完整根因）：本脚本是【生产】构建器——dev 与发版同一脚本
// 同一产物（webui-v3 原则 2）。@vue/compiler-core 按【加载时】的 NODE_ENV 选
// prod/dev 构建：vitest 进程的 NODE_ENV=test 经 execFile 泄漏进本子进程 →
// Vue 走 dev 编译 → 产物字节不同于生产 → revision 漂（宿主内存清单与盘面
// 脱节，「构建了但不生效」）。cr-1567 只对齐了 comments 一个点；此处进程级
// 锚定 production，且必须先于 vite/plugin-vue 加载（ESM 静态 import 会提升
// 到模块顶——故三者改动态 import）。
process.env.NODE_ENV = 'production';
const { build } = await import('vite');
const { default: vue } = await import('@vitejs/plugin-vue');
const { default: Icons } = await import('unplugin-icons/vite');
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { HOST_MODULE_SPECS } from './host-module-table.ts';

// cr-1567：Vue 模板编译剥注释。@vue/compiler-core 按「加载时」的 NODE_ENV 选构建
//（未设 → dev 构建：保留模板注释，且「单元素根 + 根级注释」的模板编译成带
// DEV_ROOT_FRAGMENT 的片段根）；通道 bundle 却跑在 prod 运行时上——该标记只有
// dev 运行时才拆包回单根，prod 下 Fragment 根静默丢 attrs 透传（Token 用量面板
// 丢 :style 宽度 → 侧栏把手拖动无效）。NODE_ENV 已在顶部锚定 production（根因
// 面），comments:false 保留为显式声明（不依赖编译器缺省随环境变）。
const vuePlugin = () => vue({ template: { compilerOptions: { comments: false } } });

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
// 包根：--root 可指第三方插件目录（ac plugin build 传入）；缺省仓库 packages/
const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const pkgRoot = rootIdx >= 0 ? args[rootIdx + 1] : fileURLToPath(new URL('../../../packages', import.meta.url));
const repoUiDir = fileURLToPath(new URL('..', import.meta.url)); // apps/ui（壳）

const webFaceOf = (dir) => {
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')); } catch { return null; }
  const web = pkg.ac?.faces?.web;
  // v3 两形态（cr-936）：entry 行（factory bundle）或 theme 行（纯样式——
  // theme id + styles 声明，无 entry）
  const hasFace = web !== undefined && web !== null && typeof web === 'object'
    && ((typeof web.entry === 'string' && web.entry !== '') || typeof web.theme === 'string');
  return hasFace ? { pkg, web } : null;
};

// 包发现：--root 下每个子目录是一个候选包（按声明筛，不按前缀）
// 位置参数 = 包过滤（接受全名 ac-client-ui-xxx 或去前缀短名 xxx；--root 的值不算）
const only = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--root'));
const modules = readdirSync(pkgRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => {
    const dir = join(pkgRoot, e.name);
    const face = webFaceOf(dir);
    if (face === null) return null;
    return { short: e.name, dir, pkg: face.pkg, web: face.web, pureStyle: face.web.theme !== undefined && face.web.entry === undefined };
  })
  .filter((m) => m !== null && (only.length === 0 || only.includes(m.pkg.name)
    || only.includes(m.pkg.name.replace(/^ac-client-(ui|theme)-/, ''))));

const builtModules = modules.filter((m) => !m.pureStyle);

if (modules.length === 0) { console.error('[build-channel] 无匹配通道包（ac.faces.web 声明缺席）'); process.exit(1); }

// 外部化 = 宿主模块表（生成的键集：库 ∪ 骨架插件面 ∪ 各包 client/api 公开面）。
// 前缀规则：表内 <pkg>/client/api 命中则其下子路径同样外部化（exports 单键
// 无子路径——保留 startsWith 以兼容键形）；骨架包 <pkg>/client 入表 → 该包
// 任何深词也外部化（壳 in-bundle 持有整包，深词在运行时经模块系统归一）。
const isExternal = (id) => HOST_MODULE_SPECS.some((x) => id === x || id.startsWith(x + '/'));

// cr-1642：行 bundle 不再导出深路径面——跨行引用一律经 <pkg>/client/api 种子。
// 模块系统 rowsOf 归一（<pkg>/client... → <pkg>）退役；wire 行只按 id 物化。
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** 通道行包判定（有 ac.faces.web 的包——wire 行而非种子；深词不作种子版本对拍） */
function isChannelPkg(root) {
  try {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, root, 'package.json'), 'utf-8'));
    return pkg.ac?.faces?.web !== undefined;
  } catch {
    return false;
  }
}

/** 产物 require 说明符（cjs 形）——纯度门与 seeds 记录的输入 */
function requireSpecs(text) {
  const specs = new Set();
  for (const m of text.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]);
  for (const m of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]);
  return [...specs].filter((s) => !s.startsWith('.') && !s.startsWith('/'));
}

/** 说明符根包名（@scope/name 或 name；子路径归包） */
const rootSpec = (s) => s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0];

/** 种子词版本区间：壳（apps/ui）在位版本 ^major.minor（§4.4 主版本对拍轴） */
function seedRange(shellDir, spec) {
  try {
    const req = createRequire(join(shellDir, 'package.json'));
    let pkgPath;
    try {
      pkgPath = req.resolve(spec + '/package.json');
    } catch {
      let dir = req.resolve(spec);
      for (;;) {
        const candidate = join(dir, 'package.json');
        if (existsSync(candidate)) { pkgPath = candidate; break; }
        const parent = dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
      }
    }
    const pkgJson = JSON.parse(readFileSync(pkgPath, 'utf-8'));
    const v = String(pkgJson.version ?? '');
    const m = /^(\d+)\.(\d+)/.exec(v);
    return m === null ? '^' + v : '^' + m[1] + '.' + m[2];
  } catch {
    return undefined;
  }
}

// ---- 纯样式档（cr-936 主题包）----
for (const { short, dir, web } of modules.filter((m) => m.pureStyle)) {
  const distDir = join(dir, 'client', 'dist');
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  console.log('[build-channel] ' + short + ' → client/dist（纯样式拷贝档）');
  const styleNames = [];
  for (const declared of web.styles ?? []) {
    const name = String(declared).replace(/^\.\/client\/dist\//, '');
    if (!existsSync(join(dir, 'client', name))) {
      console.error('[build-channel] ' + short + ' 样式源缺席：client/' + name);
      process.exit(1);
    }
    copyFileSync(join(dir, 'client', name), join(distDir, name));
    styleNames.push(name);
  }
  const files = {};
  for (const name of readdirSync(distDir).sort()) {
    if (!statSync(join(distDir, name)).isFile()) continue;
    const buf = readFileSync(join(distDir, name));
    files[name] = { hash: sha256(buf).slice(0, 16), size: buf.length };
  }
  const hash = createHash('sha256').update(String(web.pkg?.name ?? short));
  for (const [name, meta] of Object.entries(files)) {
    hash.update(String(meta.size) + ':' + name + ':' + meta.hash);
  }
  writeFileSync(join(distDir, 'manifest.json'), JSON.stringify({
    rev: hash.digest('hex').slice(0, 16),
    builtAt: Date.now(),
    ...(styleNames.length > 0 ? { styles: styleNames } : {}),
    files,
  }, null, 2) + String.fromCharCode(10), 'utf-8');
  const now = new Date();
  try { utimesSync(distDir, now, now); } catch { /* 首建由 mkdir 落 mtime */ }
}

// ---- 单遍构建：factory 注册 bundle + revision 清单 ----
for (const { short, dir, pkg, web } of builtModules) {
  const distDir = join(dir, 'client', 'dist');
  const srcEntry = join(dir, 'client', 'index.ts');
  if (!existsSync(srcEntry)) { console.error('[build-channel] ' + dir + '：client/index.ts 源入口缺席'); process.exit(1); }
  const selfContained = web.isolated === true;
  console.log('[build-channel] ' + short + ' → client/dist（' + (selfContained ? 'isolated 自含档' : '外部化宿主模块表 ' + HOST_MODULE_SPECS.length + ' 键') + '）');
  await build({
    configFile: false,
    // publicDir:false（cr-938）：vite 缺省从 CWD 拷 public/ 壳资产进包 dist
    //（从 apps/ui 跑即污染 + revision 清单 EISDIR 崩）——库构建零公共资产
    publicDir: false,
    plugins: [vuePlugin(), Icons({ compiler: 'vue3' })],
    resolve: { alias: { '@agentchat/protocol': fileURLToPath(new URL('../src/shims/@agentchat/protocol.ts', import.meta.url)) } },
    build: {
      outDir: distDir, emptyOutDir: true, target: 'esnext', minify: false,
      lib: { entry: srcEntry, formats: ['cjs'], fileName: () => 'index.js' },
      rollupOptions: { ...(selfContained ? {} : { external: isExternal }), output: { inlineDynamicImports: true, interop: 'auto' } },
    },
  });
  // factory 注册包裹
  let raw = readFileSync(join(distDir, 'index.js'), 'utf-8');
  // 外部化说明符的动态 import 改写为 require 的 Promise 面（经典 script 无
  // importmap——裸说明符 native import 必炸；模块系统 require 是唯一解析面）
  raw = raw.replace(
    /import\(\s*(["'])([^"'\n]+)\1\s*\)/g,
    (all, _q, spec) => (spec.startsWith('.') || spec.startsWith('/')) ? all
      : isExternal(spec)
        ? 'Promise.resolve().then(function () { return require(' + JSON.stringify(spec) + '); })'
        : all,
  );
  const wrapped = 'window.__ModuleLoader__.load({' + String.fromCharCode(10)
    + '  id: ' + JSON.stringify(pkg.name) + ',' + String.fromCharCode(10)
    + '  factory: (require) => {' + String.fromCharCode(10)
    + '    const module = { exports: {} };' + String.fromCharCode(10)
    + '    (function (module, exports, require) {' + String.fromCharCode(10)
    + raw
    + String.fromCharCode(10) + '    })(module, module.exports, require);' + String.fromCharCode(10)
    + '    return module.exports && typeof module.exports === ' + JSON.stringify('object') + ' && ' + JSON.stringify('default') + ' in module.exports' + String.fromCharCode(10)
    + '      ? module.exports : { default: module.exports };' + String.fromCharCode(10)
    + '  },' + String.fromCharCode(10)
    + '});' + String.fromCharCode(10);
  const writePath = join(distDir, 'index.js');
  writeFileSync(writePath, wrapped, 'utf-8');
  const specs = requireSpecs(wrapped);
  const nativeImports = [...wrapped.matchAll(/import\(\s*(["'])([^"'\n]+)\1\s*\)/g)].map((m) => m[2]).filter((x) => !x.startsWith('.') && !x.startsWith('/'));
  const offenders = selfContained
    ? [...specs.filter((x) => !x.startsWith('node:')), ...nativeImports]
    : [...specs.filter((x) => !isExternal(x)), ...nativeImports];
  if (offenders.length > 0) {
    console.error('[build-channel] ' + short + ' 外部化门违例（宿主模块表未覆盖）：' + String.fromCharCode(10) + '  ' + offenders.join(String.fromCharCode(10) + '  '));
    process.exit(1);
  }
  const files = {};
  for (const name of readdirSync(distDir).sort()) {
    if (!statSync(join(distDir, name)).isFile()) continue;
    const buf = readFileSync(join(distDir, name));
    files[name] = { hash: sha256(buf).slice(0, 16), size: buf.length };
  }
  const hash = createHash('sha256').update(pkg.name);
  for (const [name, meta] of Object.entries(files)) {
    hash.update(String(meta.size) + ':' + name + ':' + meta.hash);
  }
  const seeds = {};
  for (const spec of new Set(specs.map(rootSpec))) {
    if (isChannelPkg(spec)) continue;
    const range = seedRange(repoUiDir, spec);
    if (range !== undefined) seeds[spec] = range;
  }
  const manifest = {
    rev: hash.digest('hex').slice(0, 16),
    builtAt: Date.now(),
    entry: 'index.js',
    ...(existsSync(join(distDir, 'style.css')) ? { styles: ['style.css'] } : []),
    ...(Object.keys(seeds).length > 0 ? { seeds } : {}),
    files,
  };
  writeFileSync(join(distDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + String.fromCharCode(10), 'utf-8');
  const now = new Date();
  try { utimesSync(distDir, now, now); } catch { /* 首建由 mkdir 落 mtime */ }
}
console.log('[build-channel] 完成（v3 形态：factory ' + builtModules.length + ' + 纯样式 ' + (modules.length - builtModules.length) + '）→ 各包 client/dist');
