// ============================================================
// tail-lines.ts —— 追加日志尾读（cr-1731）
//
// 只读文件末尾至多 maxBytes 字节里的完整行——近窗统计类读面的原语（会话账本
// 按窗数帖 / usage 审计流水按窗累加 token）：窗外的行无需物化，整文件读在
// MB 级日志上是纯浪费。首行被字节窗截断即丢弃（UTF-8 多字节截断同在首行内
// 消化；文件短于窗时首行完整保留）。原住 ac-ledger reader（readLedgerTail，
// cr-1650），usage 流水的消费方在壳垫片——两行共享，下沉纯库。
// ============================================================
import * as fs from 'node:fs';

/** 尾读完整非空行（文件缺席 / 不可读 = 空） */
export function readTailLines(file: string, maxBytes: number): string[] {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return [];
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - Math.max(0, maxBytes));
    const buf = Buffer.allocUnsafe(size - start);
    if (buf.length > 0) fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl === -1 ? '' : text.slice(nl + 1);
    }
    const lines: string[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() !== '') lines.push(line);
    }
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}