// ============================================================
// cr-1731 readTailLines：追加日志尾读原语（readLedgerTail 的文件级半边）。
// 数据根恒 sandbox 独立目录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readTailLines } from '../src/index.ts';

const ROOT = path.join('sandbox', 'test-coreutils-tail-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const FILE = path.join(ROOT, 'flow.jsonl');

describe('readTailLines（cr-1731 追加日志尾读）', () => {
  it('窗 ≥ 文件：回全部非空行（含首行）；空行不入；文件缺席 = 空', () => {
    fs.writeFileSync(FILE, '一\n二\n\n三\n', 'utf-8');
    expect(readTailLines(FILE, 1 << 20)).toEqual(['一', '二', '三']);
    expect(readTailLines(path.join(ROOT, 'nope.jsonl'), 1 << 20)).toEqual([]);
  });

  it('窗 < 文件：只回末尾窗内的完整行——被截断的首行丢弃；末尾未换行的在写行照常回', () => {
    // 字节：一×2000 = 6000B（0..5999）｜\n（6000）｜二 3B（6001..6003）｜\n（6004）｜三 3B（6005..6007）；文件 6008B
    fs.writeFileSync(FILE, '一'.repeat(2000) + '\n二\n三', 'utf-8');
    expect(readTailLines(FILE, 5)).toEqual(['三']); // 窗落在首行（长行）内 + 换行前：首行丢弃，只剩末行
    expect(readTailLines(FILE, 7)).toEqual(['三']); // 窗恰为「二\n三」但起点仍在首行内：首行（二）照样丢弃
    expect(readTailLines(FILE, 8)).toEqual(['二', '三']); // 窗起点落在换行上：后两行完整回
  });

  it('UTF-8 多字节被字节窗截断在首行内消化：后续行完整', () => {
    fs.writeFileSync(FILE, '喵'.repeat(600) + '\n二\n', 'utf-8'); // 600 个喵 = 1800 字节
    expect(readTailLines(FILE, 1200)).toEqual(['二']);
  });
});