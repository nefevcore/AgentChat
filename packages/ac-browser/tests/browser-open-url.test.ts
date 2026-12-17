// ============================================================
// cr-1712：browser open 的地址归一（resolveOpenUrl）行为锁 + 打开本地文件
// 的 risk 自评接线。
//
// 现场：open 只认 http(s)、其余一律加 https 前缀——file:///C:/x.html 被
// 改写成 https://file:///C:/x.html，主机 file 解析失败落 DNS 错误页。
// 真实浏览器端的落页验证在 browser-open-file.integration.test.ts。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { resolveOpenUrl } from '../src/browser.ts';
import * as browserRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const booted: Array<{ fibers: Fiber[] }> = [];
const tmps: string[] = [];

/** 装配行树（不拉起浏览器——risk 自评是纯函数面，不经 CDP） */
async function boot(): Promise<Context> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-open-'));
  tmps.push(root);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [browserRow, { dataRoot: root, ephemeral: true }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts));
  }
  await Promise.all(fibers);
  booted.push({ fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('resolveOpenUrl：open 地址归一（cr-1712）', () => {
  it('file:// 原样透传——不再被加 https 前缀', () => {
    expect(resolveOpenUrl('file:///C:/work/report.html')).toBe('file:///C:/work/report.html');
    expect(resolveOpenUrl('FILE:///C:/work/report.html')).toBe('FILE:///C:/work/report.html');
  });

  it('http/https 原样；裸主机与主机:端口补 https；首尾空白裁剪', () => {
    expect(resolveOpenUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(resolveOpenUrl('http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(resolveOpenUrl('example.com')).toBe('https://example.com');
    expect(resolveOpenUrl('localhost:3000')).toBe('https://localhost:3000');
    expect(resolveOpenUrl('127.0.0.1:8080/x')).toBe('https://127.0.0.1:8080/x');
    expect(resolveOpenUrl('  example.com/path  ')).toBe('https://example.com/path');
  });

  it.skipIf(process.platform !== 'win32')('Windows 盘符路径不是协议——转 file URL', () => {
    expect(resolveOpenUrl('C:\\work\\report.html')).toBe('file:///C:/work/report.html');
    expect(resolveOpenUrl('C:/work/report.html')).toBe('file:///C:/work/report.html');
  });

  it('白名单外协议拒绝（data:/javascript: 可在 observe 档执行脚本——不透传）', () => {
    expect(() => resolveOpenUrl('data:text/html,<script>1</script>')).toThrow(/不支持 data: 协议/);
    expect(() => resolveOpenUrl('javascript:alert(1)')).toThrow(/不支持 javascript: 协议/);
    expect(() => resolveOpenUrl('about:blank')).toThrow(/不支持 about: 协议/);
  });
});

describe('browser risk 自评：打开本地文件上抛审批链（cr-1712）', () => {
  it('file:// open → ask；web 面（https open / read / eval）→ allow', async () => {
    const ctx = await boot();
    const b = ctx.tools.get('browser')!;
    expect(b.risk?.({ action: 'open', url: 'file:///C:/work/report.html' })).toBe('ask');
    expect(b.risk?.({ action: 'open', url: 'https://example.com' })).toBe('allow');
    expect(b.risk?.({ action: 'read' })).toBe('allow');
    expect(b.risk?.({ action: 'eval', js: '1' })).toBe('allow'); // 层级门禁归 tags 面，risk 不变
    expect(b.risk?.({ action: 'login', url: 'https://example.com' })).toBe('ask'); // cr-1816：开可见窗口 = 请用户介入
    expect(b.risk?.({ action: 'background' })).toBe('allow');
  });

  it('steps 批量：含本地文件 open 步 → ask；全 web 步 → allow', async () => {
    const ctx = await boot();
    const b = ctx.tools.get('browser')!;
    expect(b.risk?.({
      steps: [{ action: 'open', url: 'https://example.com' }, { action: 'open', url: 'file:///C:/x.html' }, { action: 'read' }],
    })).toBe('ask');
    expect(b.risk?.({ steps: [{ action: 'open', url: 'example.com' }, { action: 'read' }] })).toBe('allow');
  });

  it('非 open 携带的 url、白名单外协议不触发（执行面如实报错，无需审批）', async () => {
    const ctx = await boot();
    const b = ctx.tools.get('browser')!;
    expect(b.risk?.({ action: 'read', url: 'file:///C:/x.html' })).toBe('allow');
    expect(b.risk?.({ action: 'open', url: 'data:text/html,x' })).toBe('allow');
  });

  it.skipIf(process.platform !== 'win32')('Windows 盘符路径形态同样上抛', async () => {
    const ctx = await boot();
    expect(ctx.tools.get('browser')!.risk?.({ action: 'open', url: 'C:\\work\\report.html' })).toBe('ask');
  });

  it('白名单外协议：归一先于 boot——不拉起浏览器即报错', async () => {
    const ctx = await boot();
    await expect(ctx.browser.run('open', { url: 'data:text/html,x' })).rejects.toThrow(/不支持 data: 协议/);
    expect(ctx.browser.running).toBe(false);
  });
});
