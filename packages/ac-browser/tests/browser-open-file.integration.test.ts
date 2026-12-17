// ============================================================
// cr-1712 行为锁（真实浏览器）：browser open 打开本地页面——file:// 与
// Windows 盘符路径都落到 file 页面，正文可读回，回执 url 未被改写。
// 修复前：file:// 被加 https 前缀 → https://file:///… → 主机 file 解析
// 失败落 DNS 错误页。无 Chromium 系浏览器的环境（CI 无头 runner）整件跳过。
// ============================================================
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context, type Fiber } from '@agentchat/cordis';
import * as browserRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { profileHomes, probeBrowser, waitUntil } from './support/shell-harness.ts';

const tmps: string[] = [];
const booted: Array<{ fibers: Fiber[]; home: string }> = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-openfile-'));
  tmps.push(dir);
  return dir;
}

/** 装配一个「壳」：独立的行树（browserRow 的 browser 服务随之实例化） */
async function bootShellLike(dataRoot: string): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [browserRow, { dataRoot, ephemeral: true }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts));
  }
  await Promise.all(fibers);
  booted.push({ fibers, home: dataRoot });
  return ctx;
}

/** 造一个本地页面，返回其绝对路径 */
function writePage(root: string, title: string, body: string): string {
  const file = path.join(root, 'report.html');
  fs.writeFileSync(file, '<!doctype html><html><head><title>' + title + '</title></head><body>' + body + '</body></html>');
  return file;
}

afterEach(async () => {
  // 行卸载 → teardown（Browser.close + 删自己的目录）是异步的：profile 句柄
  // 未释放时 rmSync 会 EPERM——先等家目录清空再清根
  for (const { fibers, home } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
    try {
      await waitUntil(() => profileHomes(home).length === 0, 'profile 目录清空', 10_000);
    } catch { /* rmSync 重试兜底 */ }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

afterAll(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

// 可用性探测（顶层一次性）：拉不起浏览器（未安装 / CI runner）→ 整件跳过
const browserAvailable = await probeBrowser(tmps);

describe.skipIf(!browserAvailable)('browser open 打开本地页面（cr-1712）', () => {
  it('file:// 原样导航、正文可读回——不再被改写成 https://file:///…', async () => {
    const root = tmpRoot();
    const file = writePage(root, '本地报告', '<h1>CR1712 本地页面标记</h1>');
    const ctx = await bootShellLike(root);

    const opened = await ctx.browser.run('open', { url: pathToFileURL(file).href });
    expect(opened.output?.url).toMatch(/^file:\/\/\/.*\/report\.html$/);
    expect(opened.output?.title).toBe('本地报告');
    const read = await ctx.browser.run('read', {});
    expect(String(read.output?.text)).toContain('CR1712 本地页面标记');
    await ctx.browser.run('close', {});
  }, 60_000);

  it.skipIf(process.platform !== 'win32')('Windows 盘符路径同样落到 file 页面', async () => {
    const root = tmpRoot();
    const file = writePage(root, '盘符路径', '盘符路径正文');
    const ctx = await bootShellLike(root);

    const opened = await ctx.browser.run('open', { url: file });
    expect(opened.output?.url).toMatch(/^file:\/\/\/.*\/report\.html$/);
    expect(opened.output?.title).toBe('盘符路径');
    await ctx.browser.run('close', {});
  }, 60_000);
});
