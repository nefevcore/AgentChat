// ============================================================
// rolling-log.ts —— 滚动追加日志（host/shell 双端运维日志共用）
//
// 宿主 stderr 日志与壳侧 runbeat 直写共用一份实现（单实现单源，两侧同
// 语义落盘）。语义：超 capBytes 滚成 .1（旧 .1 覆弃）；日志面自身失败
// （磁盘满/权限）静默——诊断写不得反噬监护链。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 滚动追加一行：超 capBytes 即滚成 .1（旧 .1 覆弃） */
export function appendRollingLine(file: string, line: string, capBytes: number): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > capBytes) fs.renameSync(file, file + '.1');
    } catch { /* 文件尚不存在——直接追加 */ }
    fs.appendFileSync(file, line + '\n', 'utf-8');
  } catch { /* 诊断面失败不反噬 */ }
}
