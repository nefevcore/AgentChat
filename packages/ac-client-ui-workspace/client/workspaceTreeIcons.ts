// ============================================================
// client/workspaceTreeIcons.ts —— 工作区树图标前端半边（cr-833）
//
// 纯函数模块（零组件依赖）：ext 提取 / 树快照扩展名收集（增量差分用）/
// 文件类型静态图标表（原生关联图标缺席时的回落）；数据面（extIcons 状态 +
// RPC 往返）住 workspaceTreeStore——组件经 store 消费。行为面由单测锁定。
// ============================================================

import type { TreeNode } from './workspaceTreeStore.ts';

/** 文件名 → 扩展名（小写；无扩展名 = null——dotfile 归 null：.gitignore 的
 *  lastIndexOf('.') 取到 'gitignore' 但语义是整名点文件，树节点归静态表） */
export function extOf(name: string): string | null {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return null;
  return name.slice(idx + 1).toLowerCase();
}

/**
 * 树快照 → 扩展名集合（当前已加载层——根层 + 已展开层；file 节点全收）。
 * store 增量拉取的差分源：与已请求集合做差得新增 ext。
 */
export function collectFileExts(root: readonly TreeNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: readonly TreeNode[]): void => {
    for (const n of nodes) {
      if (n.type === 'file') {
        const ext = extOf(n.name);
        if (ext !== null) out.add(ext);
      } else if (n.type === 'dir' && n.children) walk(n.children);
    }
  };
  walk(root);
  return out;
}

// ── 文件类型静态图标表（cr-1867 自 WorkspaceTreeNode 迁入：表与 Set 住模块级——
// 此前在组件内每次渲染调用新建 18 个 Set）──
// 图标色 = 分类色板（图标身份色：不随主题切换、不进语义令牌族——cr-1867 归一时
// 裁决保留：文件树按类型着色是通用惯例，目录与多数行仍是中性；新增/调整色相属
// 图标族设计变更，不属 hex 清零范围）。
const CODE_EXTS = new Set(['ts','tsx','js','jsx','mjs','cjs','vue','svelte','py','go','rs','java','c','cpp','cc','h','hpp','cs','php','rb','swift','kt','scala','css','scss','sass','less','html','htm','sql','graphql','gql']);
const TERM_EXTS = new Set(['sh','bash','zsh','fish','ps1','bat','cmd']);
const IMG_EXTS = new Set(['png','jpg','jpeg','gif','svg','webp','ico','bmp']);
const ARCHIVE_EXTS = new Set(['zip','tar','gz','tgz','rar','7z','bz2','xz']);
const MD_EXTS = new Set(['md','markdown']);
const SHEET_EXTS = new Set(['xls','xlsx','ods','csv','tsv']);
const SLIDE_EXTS = new Set(['ppt','pptx','odp','key']);
const DOC_EXTS = new Set(['doc','docx','odt','rtf']);
const AUDIO_EXTS = new Set(['mp3','wav','flac','ogg','m4a','aac','wma']);
const VIDEO_EXTS = new Set(['mp4','mkv','mov','avi','webm','flv','wmv','m4v']);
const FONT_EXTS = new Set(['ttf','otf','woff','woff2','eot']);
const DB_EXTS = new Set(['db','sqlite','sqlite3','mdb','accdb']);
const CONFIG_EXTS = new Set(['yaml','yml','toml','ini','conf','config','properties','env','lock','editorconfig']);
const KEY_EXTS = new Set(['pem','key','crt','cer','p12','pfx','pub']);
const BIN_EXTS = new Set(['exe','dll','so','dylib','bin','wasm','o','a','class','iso','img','dmg']);
// git 点文件（.gitignore 等）：lastIndexOf('.') 取到点后缀 → gitignore
const GIT_EXTS = new Set(['gitignore','gitattributes','gitmodules','gitkeep']);
const TEXT_EXTS = new Set(['txt','log','xml']);

/** 文件名 → 静态图标（lucide 图标名，kit icons.ts 注册表）+ 分类色（'' = 中性继承）。
 *  扩展名取法与 extOf 不同：点文件取点后缀（.gitignore → gitignore 进 GIT_EXTS——
 *  静态表里它有专属图标；原生关联图标查询仍按 extOf 归无扩展名）。 */
export function fileIconOf(name: string): { icon: string; color: string } {
  const idx = name.lastIndexOf('.');
  const ext = idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
  if (CODE_EXTS.has(ext)) return { icon: 'code', color: '#4a90d9' };
  if (TERM_EXTS.has(ext)) return { icon: 'terminal', color: '#2ea44f' };
  if (IMG_EXTS.has(ext)) return { icon: 'image', color: '#a855f7' };
  if (ARCHIVE_EXTS.has(ext)) return { icon: 'file-archive', color: '#d97706' };
  if (ext === 'json' || ext === 'json5') return { icon: 'file-json', color: '#e6a817' };
  if (MD_EXTS.has(ext)) return { icon: 'book-open', color: '#0ea5e9' };
  if (ext === 'pdf') return { icon: 'file-text', color: '#dc2626' };
  if (SHEET_EXTS.has(ext)) return { icon: 'file-spreadsheet', color: '#16a34a' };
  if (SLIDE_EXTS.has(ext)) return { icon: 'presentation', color: '#ea580c' };
  if (DOC_EXTS.has(ext)) return { icon: 'file-text', color: '#2563eb' };
  if (AUDIO_EXTS.has(ext)) return { icon: 'file-audio', color: '#d946ef' };
  if (VIDEO_EXTS.has(ext)) return { icon: 'film', color: '#f43f5e' };
  if (FONT_EXTS.has(ext)) return { icon: 'type', color: '#14b8a6' };
  if (DB_EXTS.has(ext)) return { icon: 'database', color: '#ca8a04' };
  if (CONFIG_EXTS.has(ext)) return { icon: 'file-cog', color: '#64748b' };
  if (KEY_EXTS.has(ext)) return { icon: 'file-lock', color: '#ef4444' };
  if (BIN_EXTS.has(ext)) return { icon: 'binary', color: '#6b7280' };
  if (GIT_EXTS.has(ext)) return { icon: 'git-branch', color: '#f05033' };
  if (TEXT_EXTS.has(ext)) return { icon: 'file-text', color: '' };
  return { icon: 'file', color: '' };
}
