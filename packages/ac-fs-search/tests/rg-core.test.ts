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
import { spawn } from 'node:child_process';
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

  describe('退出码 2 = 遍历途中文件 IO 出错（cr-1807）', () => {
    /** 目录内 a.txt 含命中、b.txt 以独占共享模式锁住（rg 读到即 os error 32 → exit 2） */
    function lockedDir(): { dir: string; unlock: () => Promise<void>; ready: Promise<void> } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-rg-lock-'));
      tmps.push(dir);
      fs.writeFileSync(path.join(dir, 'a.txt'), 'NEEDLE here\n');
      fs.writeFileSync(path.join(dir, 'b.txt'), 'NEEDLE locked\n');
      // Windows 独占：ShareMode None——Node 不暴露共享模式，经 PowerShell 持锁进程实现。
      // 就位信号 = 子进程 stdout 打出 'locked'（文件已打开后再打）——不靠固定 sleep 猜启动耗时。
      const ps = spawn('powershell', ['-NoProfile', '-Command',
        `$h=[System.IO.File]::Open('${path.join(dir, 'b.txt').replaceAll('/', '\\')}', 'Open', 'Read', 'None'); [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); Start-Sleep -Seconds 30; $h.Close()`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const ready = new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('持锁进程 10s 内未就位')), 10_000);
        ps.stdout.on('data', (d: Buffer) => { if (d.toString().includes('locked')) { clearTimeout(t); resolve(); } });
        ps.on('exit', () => { clearTimeout(t); reject(new Error('持锁进程提前退出')); });
      });
      const unlock = () => new Promise<void>((resolve) => { ps.once('close', () => resolve()); ps.kill(); });
      return { dir, unlock, ready };
    }

    function searchDir(dir: string, diags: string[]) {
      return runRg({
        pattern: 'NEEDLE',
        fixed: false,
        targetAbs: dir,
        excludeGlobs: [],
        hardCap: 2000,
        maxLineChars: 2000,
        toPosixRel: (abs) => abs,
        onDiagnostic: (m) => diags.push(m),
      });
    }

    it.skipIf(!rgAvailable || process.platform !== 'win32')('有命中 + 个别文件不可读 → partial 交付已读结果，不 reject', async () => {
      const { dir, unlock, ready } = lockedDir();
      await ready;
      const diags: string[] = [];
      let r: Awaited<ReturnType<typeof runRg>> | undefined;
      try {
        r = await searchDir(dir, diags);
      } finally {
        await unlock(); // 等持锁进程 close（句柄释放）——否则 afterEach rmSync 撞 EPERM
      }
      expect(r).toBeDefined();
      expect(r!.total).toBeGreaterThanOrEqual(1); // a.txt 的命中必须交付
      expect(r!.partial).toBe(true);
      expect(r!.truncated).toBe(true);
      expect(r!.overBudget).toBe(false);
      expect(r!.stderrSample.length).toBeGreaterThan(0);
      expect(r!.stderrSample.join('\n')).toMatch(/b\.txt/);
      expect(diags.some((m) => /退出码 2/.test(m))).toBe(true); // 降级经诊断出口透出
    });

    it.skipIf(!rgAvailable)('零命中 + 正常退出 → partial=false（回归门：普通无命中不受影响）', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-rg-nolock-'));
      tmps.push(dir);
      fs.writeFileSync(path.join(dir, 'a.txt'), 'nothing here\n');
      const r = await searchDir(dir, []);
      expect(r.total).toBe(0);
      expect(r.partial).toBe(false);
      expect(r.truncated).toBe(false);
    });
  });
});
