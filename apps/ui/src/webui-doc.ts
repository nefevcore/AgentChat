// ============================================================
// webui-doc.ts —— webui 基座文档 → loader 行名单（cr-928 切片①；webui-v3 §4.2）
//
// 分层求值语义与旧链（ac-webui-core webui-layer.ts）同源：
//   基座(profile/webui.yml) − custom 停用 ∪ installed(scope:webui)
// 区别：求值产物不是 boot graph 而是 **loader 行名单**（装配态锚——
// v3 裁决一）；点名缺席降级（装载失败/物化缺席 = 警告 + 跳过）发生在
// entry 创建与 flush 层，不再做目录扫描对账。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';

/** 装配文档内条目（id 定位 + name 模块说明符 + disable 面） */
interface DocEntry {
  id: string;
  name?: string;
  disabled?: boolean;
  [key: string]: unknown;
}

/** installed.yml 条目词形子集（cr-1004：scope 退役——face 反向适配） */
interface InstalledEntry {
  id: string;
  name?: string;
  disabled?: boolean;
}

function readDoc(file: string): DocEntry[] | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch {
    return null; // 缺席 = 无该层
  }
  const data = yaml.load(text) as unknown;
  if (!Array.isArray(data)) {
    throw new Error('webui 装配文档顶层必须是条目数组：' + file);
  }
  return data.filter((e): e is DocEntry =>
    e !== null && typeof e === 'object' && !Array.isArray(e) && typeof (e as DocEntry).id === 'string');
}

/** 求值产物：行名单（模块说明符 + 出厂标记） */
export interface WebuiDocRow {
  /** 行 id（装配文档 id——寻址键，非模块名） */
  id: string;
  /** loader entry 模块说明符（link:<rel> → './<rel>/src/index.ts'；裸名原样） */
  spec: string;
  /** 出厂行（基座点名）——fail-loud 分类输入（§4.2） */
  factory: boolean;
}

/** 行清单条目（cr-1682 基座装配「界面」视图——含被停用行；停用态合成） */
export interface WebuiRowListing {
  id: string;
  /** 包目录（link: 去 link: 的仓库相对路径；裸名 = 模块名原样） */
  pkg: string;
  /** 出厂行（基座点名） */
  factory: boolean;
  /** 被用户层 / installed 登记 disabled（不进 wire） */
  disabled: boolean;
  /** installed.yml 登记的第三方 web 行 */
  installed: boolean;
}

/**
 * 行清单（cr-1682 设置 UI 基座装配「界面」视图的取数面）：基座点名 ∪
 * installed 登记（不看 face——装载入口判定，与 deriveWebuiRows 同口径），
 * 附停用态。只读派生，不改求值语义。
 */
export function listWebuiRows(profileDir: string): { rows: WebuiRowListing[]; warnings: string[] } {
  const warnings: string[] = [];
  const base = readDoc(path.join(profileDir, 'webui.yml'));
  if (base === null) return { rows: [], warnings: ['webui 基座文档缺席（部署链未跑？）'] };
  const customAll = [...(readDoc(path.join(profileDir, 'webui.patch.yml')) ?? []), ...(readDoc(path.join(profileDir, 'webui-custom.patch.yml')) ?? [])];
  let installed: InstalledEntry[] = [];
  try {
    const installedFile = fs.existsSync(path.join(profileDir, 'installed.yml'))
      ? path.join(profileDir, 'installed.yml')
      : path.join(profileDir, 'installed.patch.yml');
    const raw = yaml.load(fs.readFileSync(installedFile, 'utf-8')) as unknown;
    if (Array.isArray(raw)) installed = raw as InstalledEntry[];
  } catch {
    // installed 缺席 = 无第三方 web 面
  }
  const disabled = new Set([
    ...customAll.filter((e) => e.disabled === true).map((e) => e.id),
    ...installed.filter((e) => e.disabled === true).map((e) => e.id),
  ]);
  const rows: WebuiRowListing[] = base.map((e) => ({
    id: e.id,
    pkg: (e.name ?? e.id).replace(/^link:/, ''),
    factory: true,
    disabled: disabled.has(e.id),
    installed: false,
  }));
  const seen = new Set(rows.map((r) => r.id));
  for (const e of installed) {
    if (seen.has(e.id)) continue; // 撞名：基座行优先
    rows.push({
      id: e.id,
      pkg: (e.name ?? e.id).replace(/^link:/, ''),
      factory: false,
      disabled: disabled.has(e.id),
      installed: true,
    });
  }
  return { rows, warnings };
}

export interface WebuiDocResult {
  rows: WebuiDocRow[];
  warnings: string[];
}

/**
 * link: 词形 → 模块说明符：link:packages/x → './packages/x/src/index.ts'
 *（node 半源约定 = src/index.ts；baseUrl 解析锚由 Loader config 承担）。
 */
export function specOfDocName(name: string): string {
  if (name.startsWith('link:')) {
    const rel = name.slice('link:'.length).replace(/\\/g, '/').replace(/\/+$/, '');
    return './' + rel + '/src/index.ts';
  }
  return name;
}

/** webui 分层求值（纯函数 + fs）：文档意志 → loader 行名单 */
export function deriveWebuiRows(profileDir: string): WebuiDocResult {
  const warnings: string[] = [];
  // 基座 webui.yml（cr-1004 改名）；用户差量层 = webui.patch.yml，旧 custom
  // 名兼容
  const base = readDoc(path.join(profileDir, 'webui.yml'));
  if (base === null) return { rows: [], warnings: ['webui 基座文档缺席（部署链未跑？）'] };
  const customAll = [...(readDoc(path.join(profileDir, 'webui.patch.yml')) ?? []), ...(readDoc(path.join(profileDir, 'webui-custom.patch.yml')) ?? [])];
  let installed: InstalledEntry[] = [];
  try {
    const installedFile = fs.existsSync(path.join(profileDir, 'installed.yml'))
      ? path.join(profileDir, 'installed.yml')
      : path.join(profileDir, 'installed.patch.yml');
    const raw = yaml.load(fs.readFileSync(installedFile, 'utf-8')) as unknown;
    if (Array.isArray(raw)) installed = raw as InstalledEntry[];
  } catch {
    // installed 缺席 = 无第三方 web 面（坏文件在安装器读路径 fail-loud）
  }
  const disabled = new Set([
    ...customAll.filter((e) => e.disabled === true).map((e) => e.id),
    ...installed.filter((e) => e.disabled === true).map((e) => e.id),
  ]);
  const rows: WebuiDocRow[] = [];
  for (const e of base) {
    if (disabled.has(e.id)) continue;
    rows.push({ id: e.id, spec: specOfDocName(e.name ?? e.id), factory: true });
  }
  const seen = new Set(rows.map((r) => r.id));
  for (const e of installed) {
    // cr-1004：scope 退役——已安装条目按 face 声明在装载入口判定；此处
    // 文档求值只看登记事实（disabled/撞名），face 过滤归 loader 装载面
    if (disabled.has(e.id) || seen.has(e.id)) continue;
    rows.push({ id: e.id, spec: specOfDocName(e.name ?? e.id), factory: false });
  }
  return { rows, warnings };
}
