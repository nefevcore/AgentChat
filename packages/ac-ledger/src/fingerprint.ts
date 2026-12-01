// ============================================================
// fingerprint.ts —— 会话视图指纹（cr-768 fingerprint 短路判据的公式单源，
// cr-1509 抽出：historyView（view.ts）与 foldSessionCached（fold.ts）共用——
// 两处若各写一份公式，stat 口径走散即缓存失效判据失真）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { conversationDirs } from './manage.ts';

export const SESSION_SOURCE_FILES = ['messages.jsonl', path.join('journal', 'partials.jsonl'), 'subcalls.jsonl'];

/**
 * 会话源文件复合指纹：全部域账本/journal/subcalls 文件的 size:mtimeMs
 * 复合串（域序排序归一——跨平台 readdir 顺序不定）。append-only 下文件
 * 未变 = 读面输入未变；任何变化（新行/收束/compact 重写）必变 mtime 或 size。
 * viewer 域文件也进指纹（replay 的输入——终稿层变化必须使短路失效）。
 * 归档段文件进指纹（cr-1512——展示口径 fold 并入段行；新段落盘 = 主日志
 * 同时重写，mtime 已变，但显式纳入让指纹自洽于「读面输入」定义）。
 */
export function conversationFingerprint(dataRoot: string, conversationId: string): string {
  const parts: string[] = [];
  for (const dir of conversationDirs(dataRoot, conversationId, { includeJournalOnly: true })) {
    for (const file of SESSION_SOURCE_FILES) {
      try {
        const st = fs.statSync(path.join(dir, file));
        parts.push(path.join(dir, file) + ':' + st.size + ':' + st.mtimeMs);
      } catch { /* 缺席文件不参与 */ }
    }
    try {
      for (const seg of fs.readdirSync(path.join(dir, 'archive'))) {
        if (!/^history_\d+\.jsonl(\.gz)?$/.test(seg)) continue;
        const st = fs.statSync(path.join(dir, 'archive', seg));
        parts.push(path.join(dir, 'archive', seg) + ':' + st.size + ':' + st.mtimeMs);
      }
    } catch { /* 无归档目录 */ }
  }
  return parts.sort().join('|');
}