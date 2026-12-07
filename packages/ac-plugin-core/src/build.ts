// ============================================================
// build.ts —— 插件 web 面构建入口（cr-1642；docs/design/webui/
// webui-channel-split.md §3.3 第三方通路）
//
// 第三方 UI 插件的可插拔前提：作者（含 Agent）只写 TS/Vue 源码，产物由
// 统一构建器生成——与第一方同一脚本同一产物形态（factory 注册 bundle +
// revision 清单），零特权路径（cr-474）在构建面兑现。
//
// 调用链：installPackage（stage 前）→ buildWebFace(sourceDir) →
// apps/ui/scripts/build-channel.mjs --root <父目录> <包名>。
// 定位：从本模块上溯找 apps/ui/scripts/build-channel.mjs（仓库 dev 态）；
// 发布态（dist 安装根）随 build-bundle 分发——缺席即「不可构建」回执
//（不静默：entry 在场而无产物 = 装载期 warnings 跳过，错误后移难诊）。
// ============================================================
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 包声明了 web 面 factory bundle（ac.faces.web.entry 指产物）→ 需要构建 */
export function needsWebBuild(dir: string): boolean {
  let pkg: Record<string, unknown>;
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>; } catch { return false; }
  const ac = pkg.ac as { faces?: { web?: unknown } } | undefined;
  const web = ac?.faces?.web;
  if (web === undefined || web === null || typeof web !== 'object') return false;
  const face = web as { entry?: unknown; theme?: unknown };
  // theme 纯样式行（无 entry）走拷贝档——同样由构建器产 revision 清单
  return typeof face.entry === 'string' || typeof face.theme === 'string';
}

/** 定位 build-channel.mjs（仓库 dev 态；发布态缺席 = null） */
function findBuildChannel(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, 'apps', 'ui', 'scripts', 'build-channel.mjs');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface WebBuildResult {
  ok: boolean;
  /** 产物位（ok 时） */
  dist?: string;
  /** 失败原因（门禁 / 构建器缺席 / 构建报错） */
  reasons: string[];
}

/**
 * 构建一个插件目录的 web 面（幂等：产物已是最新字节则 rev 不变）。
 * 不需要构建（无 web 声明）→ ok:true 直通。
 */
export async function buildWebFace(dir: string): Promise<WebBuildResult> {
  if (!needsWebBuild(dir)) return { ok: true, reasons: [] };
  const script = findBuildChannel();
  if (script === null) {
    return { ok: false, reasons: ['web 面需构建但构建器不可达（仓库 dev 态外需随发布包分发 apps/ui/scripts——cr-1642 后继项）'] };
  }
  // 包过滤按 package.json name（目录名可与包名不同——数据根物化目录 / 作者工作目录皆然）
  const name = String((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown }).name ?? '');
  if (name === '') return { ok: false, reasons: ['package.json 缺 name——构建器无法定位包'] };
  try {
    await execFileAsync(process.execPath, [script, '--root', dirname(dir), name], {
      cwd: dirname(script),
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr ?? e.stdout ?? e.message ?? String(err)).trim().split(/\r?\n/).slice(-8).join('；');
    return { ok: false, reasons: ['web 面构建失败：' + detail] };
  }
  const dist = join(dir, 'client', 'dist');
  if (!existsSync(join(dist, 'manifest.json'))) {
    return { ok: false, reasons: ['web 面构建后产物清单缺席：' + dist] };
  }
  return { ok: true, dist, reasons: [] };
}
