// ============================================================
// ac-fs-search/tests/rg-core.test.ts —— ripgrep 引擎纯库用例
//
// 行层（glob/grep 工具）用例住 ac-fs-tools/tests/fs-tools.test.ts；这里直接打
// rg-core 的超长行行为（cr-1740：截断预览钉住父串曾致壳 OOM）与输出流字节预算。
// rg 二进制缺席（平台子包未装）的 spawn 用例按 skip——行层另有 Node 回退路径。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { previewOf, resolveRgPath, runRg } from '../src/rg-core.ts';

const ELLIPSIS = '…(line truncated)';
const rgAvailable = (await resolveRgPath()) !== undefined;

// 显式 GC（内存回落断言用）：无 --expose_gc 环境下该断言跳过
v8.setFlagsFromString('--expose_gc');
const gc: (() => void) | undefined = vm.runInNewContext('gc');

const tmps: string[] = [];
function tmpFile(name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-rg-'));
  tmps.push(dir);
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}
/** 超长单行文件：内容串不出函数作用域——之后可回收，不干扰堆断言 */
function bigLineFile(marker: string, mb: number): string {
  return tmpFile('big.json', marker + ' ' + 'x'.repeat(mb * 1024 * 1024) + '\n');
}
afterEach(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function heapUsedMB(): Promise<number> {
  if (gc === undefined) return -1;
  gc();
  await new Promise((r) => setTimeout(r, 50));
  gc();
  return v8.getHeapStatistics().used_heap_size / 1048576;
}

function search(file: string, pattern: string, extra: { maxStreamBytes?: number; maxLineChars?: number } = {}) {
  return runRg({
    pattern,
    fixed: false,
    targetAbs: file,
    excludeGlobs: [],
    hardCap: 2000,
    maxLineChars: extra.maxLineChars ?? 2000,
    toPosixRel: (abs) => abs,
    ...(extra.maxStreamBytes !== undefined ? { maxStreamBytes: extra.maxStreamBytes } : {}),
  });
}

describe('ac-fs-search rg-core', () => {
  describe('previewOf（rg 与 Node 回退两路单源）', () => {
    it('短行原样；CRLF 行尾 \\r 剥掉（cr-1000 口径）', () => {
      expect(previewOf('hello', 2000)).toBe('hello');
      expect(previewOf('hello\r', 2000)).toBe('hello');
    });

    it('超长行截到 maxChars + 省略标记', () => {
      const p = previewOf('x'.repeat(5000), 2000);
      expect(p).toHaveLength(2000 + ELLIPSIS.length);
      expect(p.endsWith(ELLIPSIS)).toBe(true);
    });
  });

  describe('runRg', () => {
    it.skipIf(!rgAvailable)('普通文件：逐行分帧与按文件分组不变', async () => {
      const file = tmpFile('a.txt', 'NEEDLE one\r\nplain\nNEEDLE two\n');
      const r = await search(file, 'NEEDLE');
      expect(r.total).toBe(2);
      expect(r.truncated).toBe(false);
      expect(r.overBudget).toBe(false);
      expect(r.groups).toHaveLength(1);
      expect(r.groups[0]!.matches.map((m) => m.line)).toEqual([1, 3]);
      expect(r.groups[0]!.matches[0]!.preview).toBe('NEEDLE one'); // CRLF 不带 \r
    });

    it.skipIf(!rgAvailable)('跨块多字节字符：字节层分帧不切成替换符', async () => {
      const line = 'NEEDLE ' + '中'.repeat(30_000); // 90KB——必跨 64KB 块边界
      const r = await search(tmpFile('cjk.txt', line + '\n'), 'NEEDLE', { maxLineChars: 100_000 });
      expect(r.groups[0]!.matches[0]!.preview).toBe(line);
    });

    it.skipIf(!rgAvailable)('16MB 单行命中：预览有界、结果完整、不截断', async () => {
      const r = await search(bigLineFile('NEEDLE', 16), 'NEEDLE');
      expect(r.total).toBe(1);
      expect(r.truncated).toBe(false);
      expect(r.overBudget).toBe(false);
      expect(r.groups[0]!.matches[0]!.preview).toHaveLength(2000 + ELLIPSIS.length);
    });

    it.skipIf(!rgAvailable)('截断预览不钉住原行：结果持有时堆回落（SlicedString 引用父串的回归门）', async () => {
      const file = bigLineFile('NEEDLE', 16);
      const before = await heapUsedMB();
      if (before < 0) return;
      const r = await search(file, 'NEEDLE');
      expect(r.total).toBe(1);
      const after = await heapUsedMB();
      // 预览若仍是父串切片，16MB 原行随 r 存活；独立成串则只剩 2KB
      expect(after - before).toBeLessThan(8);
    });

    it.skipIf(!rgAvailable)('输出流超字节预算：kill 止损，truncated + overBudget，快速返回', async () => {
      const t0 = Date.now();
      const r = await search(bigLineFile('NEEDLE', 16), 'NEEDLE', { maxStreamBytes: 256 * 1024 });
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(r.truncated).toBe(true);
      expect(r.overBudget).toBe(true);
      expect(r.total).toBe(0); // 预算远小于单行：任何完整事件行都没到即 kill
    });
  });
});
