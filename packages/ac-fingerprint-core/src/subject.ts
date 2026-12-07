// ============================================================
// subject.ts —— 主体指纹组合（R-7：主体 = boot 单元的生效行集内容）
//
// 入指纹 = 参与行集推导的一切（出身不问，内容寻址只看生效面）：
//   · identity —— AgentConfig（行集推导输入）
//   · catalog —— 行集目录（同上）
//   · 每行实现文件内容（行包目录盘面）
// 不入 = 运行时结构态 / 记忆 / 账本（数据归 D6 快照与数据轴）。
// 两侧同算法同参同根：宿主 verify 与壳 boot 自报共用本函数——
// 「两形态同源」（D3）从声明变为可检验断言。
// ============================================================

import { collectFiles } from './disk.ts';
import { contentDigestLines, entryDigest, entryDigestOf, subjectRoot } from './merkle.ts';
import type { EntryFingerprint, SubjectFingerprint } from './merkle.ts';

/** 主体身份件（虚拟行——config.json / row-catalog.json 的盘面形态） */
export interface SubjectInput {
  /** AgentConfig.json 内容 */
  configJson: string;
  /** row-catalog.json 内容 */
  catalogJson: string;
  /** 装配行 id → 行包目录绝对路径（盘面） */
  rows: Array<{ id: string; root: string }>;
  /** git 注释性伴随（缺席不失效） */
  gitNote?: string;
}

const CONFIG_ENTRY = 'agent-config';
const CATALOG_ENTRY = 'row-catalog';

/** 主体指纹（纯函数——盘上读行内容；两侧同调用） */
export function subjectFingerprint(input: SubjectInput): SubjectFingerprint {
  const entries: EntryFingerprint[] = [
    entryDigest(CONFIG_ENTRY, [{ path: './config.json', content: input.configJson }]),
    entryDigest(CATALOG_ENTRY, [{ path: './row-catalog.json', content: input.catalogJson }]),
  ];
  // cr-1629 2026-12-07：同包根多 entry（依赖闭包共享叶——每行闭包都带
  // rowset-core / agents-core 等纯库，实测 75 根被访问 528 次）共享一次
  // 读盘 + 逐文件哈希：内容面与 entry id 无关，entry 指纹值与逐根重算一致
  const contentByRoot = new Map<string, string[]>();
  for (const row of input.rows) {
    let lines = contentByRoot.get(row.root);
    if (lines === undefined) {
      lines = contentDigestLines(collectFiles(row.root));
      contentByRoot.set(row.root, lines);
    }
    entries.push(entryDigestOf(row.id, lines));
  }
  return subjectRoot(entries, input.gitNote);
}
