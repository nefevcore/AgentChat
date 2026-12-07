// ============================================================
// gen-webui-module-table.mjs —— 宿主模块表 / 壳种子表生成器（cr-1642；
// docs/design/webui/webui-channel-split.md §3.1）
//
// 判据：共享面由提供方在 package.json exports["./client/api"] 声明——
// 不由消费方的深引定义。本脚本扫 packages/ 下全部 ac-client-ui-* /
// ac-client-theme-* 包：
//   · exports["./client/api"] 在场 → 该包是共享面提供方，键 = <pkg>/client/api
//   · 骨架 3 件（theme/renderer/layout）插件面 <pkg>/client 入键（壳 in-bundle
//     直载的协议持有者——没有 wire 行，必须经种子可达）
//   · 库种子：vue / pinia / cordis / protocol / runtime / slots / webui-kit
// 产出两张表（同源生成，禁手改）：
//   · apps/ui/scripts/host-module-table.ts —— 键集（构建面 external + 纯度门）
//   · apps/ui/client/shared-modules.ts   —— 键 → 壳实例（运行时种子 ① 支）
// 用法：node scripts/gen-webui-module-table.mjs [--check]（check = 只对账不写）
// ============================================================
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 仓库根：file: 形态按模块 URL；jsdom 形态（http:）从 cwd 上溯找 pnpm-workspace.yaml（同 e2e-v3 findRepoRoot 口径） */
function findRepoRoot() {
  try { return fileURLToPath(new URL('..', import.meta.url)); } catch { /* jsdom */ }
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('仓库根未定位（pnpm-workspace.yaml）');
    dir = parent;
  }
}
const repoRoot = findRepoRoot();
const pkgRoot = join(repoRoot, 'packages');

/** 骨架 3 件（ui-tree §2 协议持有者；phase 与此对齐） */
export const SKELETON = Object.freeze(['ac-client-ui-theme', 'ac-client-ui-renderer', 'ac-client-ui-layout']);
/** 库种子（壳 in-bundle；第三方可引的最小面——不含任何 ac-client-ui-* 词） */
export const LIBRARY_SEEDS = Object.freeze([
  '@agentchat/cordis', '@agentchat/protocol', '@agentchat/webui-kit',
  'ac-client-runtime', 'ac-client-slots', 'pinia', 'vue',
]);

/**
 * 扫描（纯函数——check 与写两用）：
 *   apiKeys     = 共享面提供方键（<pkg>/client/api），按包名排序
 *   skeletonKeys = 骨架 3 件插件面键（<pkg>/client）
 */
export function scanModuleTable(pkgRootDir = pkgRoot) {
  const apiKeys = [];
  for (const e of readdirSync(pkgRootDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const theme = e.name.startsWith('ac-client-theme-');
    if (!theme && !e.name.startsWith('ac-client-ui-')) continue;
    const pkgFile = join(pkgRootDir, e.name, 'package.json');
    if (!existsSync(pkgFile)) continue;
    let pkg;
    try { pkg = JSON.parse(readFileSync(pkgFile, 'utf8')); } catch { continue; }
    const api = pkg?.exports?.['./client/api'];
    if (typeof api === 'string' && api !== '') apiKeys.push(e.name + '/client/api');
  }
  return { apiKeys: apiKeys.sort(), skeletonKeys: [...SKELETON].map((s) => s + '/client') };
}

/** 宿主模块表键集（构建面）：库 ∪ 骨架 ∪ 共享面 */
export function hostModuleSpecs(scan = scanModuleTable()) {
  return [...new Set([...LIBRARY_SEEDS, ...scan.skeletonKeys, ...scan.apiKeys])].sort();
}

const ident = (key) => key
  .replace(/^@agentchat\//, 'ac_')
  .replace(/[^A-Za-z0-9_]/g, '_')
  .replace(/_(ts|vue)$/, '')
  + '_ns';

/** 生成 shared-modules.ts 源码（键 → 壳实例） */
export function sharedModulesSource(scan) {
  const lines = [];
  const entries = [];
  for (const key of [...scan.apiKeys, ...scan.skeletonKeys]) {
    const ns = ident(key);
    lines.push("import * as " + ns + " from '" + key + "';");
    entries.push("    '" + key + "': " + ns + ",");
  }
  const header = [
    '// ============================================================',
    '// shared-modules.ts —— 壳种子表：共享面键 → 壳活实例（cr-1642 生成物，禁手改）',
    '//',
    '// 单源 = 各包 package.json exports["./client/api"] 声明 + 骨架 3 件插件面。',
    '// 生成器：scripts/gen-webui-module-table.mjs；漂移由 apps/ui/tests/',
    '// host-module-table.test.ts 的 --check 对账锁定。',
    '//',
    '// 键 = 说明符原词：require("<pkg>/client/api") ① 种子命中 → 本表实例；',
    '// 行 bundle 侧由 build-channel 按宿主模块表 external，同一词闭环。',
    '// ============================================================',
  ].join('\n');
  return [
    header, '',
    ...lines, '',
    '/** 共享面键 → 壳活实例（骨架 3 件插件面 + 各包 client/api 公开面） */',
    'export function sharedModules(): Record<string, unknown> {',
    '  return {',
    ...entries,
    '  };',
    '}',
    '',
  ].join('\n');
}

/** 生成 host-module-table.ts 源码（键集） */
export function hostTableSource(specs) {
  return [
    '// ============================================================',
    '// host-module-table.ts —— 宿主模块表（cr-1642 生成物，禁手改）',
    '//',
    '// 键集 = 库种子 ∪ 骨架 3 件插件面 ∪ 各包 exports["./client/api"] 声明的',
    '// 共享面。生成器：scripts/gen-webui-module-table.mjs；对账锁 =',
    '// apps/ui/tests/host-module-table.test.ts（--check 模式）。',
    '// 破坏面：新增键安全；删键/改名 = 破坏性（须升 webui 基座版本戳 +',
    '// 全量重建通道产物 + 重跑本生成器）。',
    '// ============================================================',
    'export const HOST_MODULE_SPECS: readonly string[] = Object.freeze([',
    ...specs.map((s) => '  ' + JSON.stringify(s) + ','),
    ']);',
    '',
  ].join('\n');
}

// ---- CLI（import 时不执行——测试面 import 纯函数）----
const isMain = (() => {
  if (process.argv[1] === undefined) return false;
  try { return fileURLToPath(import.meta.url) === resolve(process.argv[1]); } catch { return false; } // jsdom 下非 CLI
})();
const args = isMain ? process.argv.slice(2) : ['--check'];
const checkOnly = args.includes('--check');
const scan = scanModuleTable();
const specs = hostModuleSpecs(scan);
const targets = [
  { file: join(repoRoot, 'apps/ui/scripts/host-module-table.ts'), body: hostTableSource(specs) },
  { file: join(repoRoot, 'apps/ui/client/shared-modules.ts'), body: sharedModulesSource(scan) },
];
const norm = (s) => s.replace(/\r\n/g, '\n');
const drift = [];
for (const t of targets) {
  const cur = existsSync(t.file) ? norm(readFileSync(t.file, 'utf8')) : '';
  if (cur === t.body) continue;
  if (checkOnly) { drift.push(t.file); continue; }
  writeFileSync(t.file, t.body, 'utf8');
  console.log('[gen-webui-module-table] 写入 ' + relative(repoRoot, t.file));
}
if (checkOnly && drift.length > 0) {
  console.error('[gen-webui-module-table] 生成物漂移（跑 node scripts/gen-webui-module-table.mjs 同步）：\n  ' + drift.map((f) => relative(repoRoot, f)).join('\n  '));
  process.exit(1);
}
if (isMain && !checkOnly) console.log('[gen-webui-module-table] 完成：库 ' + LIBRARY_SEEDS.length + ' + 骨架 ' + scan.skeletonKeys.length + ' + 共享面 ' + scan.apiKeys.length + ' 键');
