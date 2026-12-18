// ============================================================
// cr-1813 行为锁（fake ws，不依赖真实浏览器）：
//   · 登录态跨源检查点（risk 自评）：profile / endpoint 模式下 open 到与当前页
//     不同 origin 的非本机地址 → ask；本机 / 同源 / launch 模式 → allow
//   · tabs select 附着既有标签页（外接浏览器里用户已开的页）；resize 不动它（cr-1831）
//   · wait 条件等待（text / selector）Node 侧轮询：命中即返、超时如实 found:false
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { FakeCdpServer } from 'ac-cdp-core/fake-cdp';
import * as browserRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const booted: Array<{ fibers: Fiber[] }> = [];
const cleanup: Array<() => Promise<void>> = [];
const tmps: string[] = [];

async function boot(opts: Record<string, unknown>): Promise<Context> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-origin-'));
  tmps.push(root);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, o] of [
    [toolsRow, undefined], [llmRow, undefined], [loopRow, undefined],
    [browserRow, { dataRoot: root, ...opts }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, o));
  }
  await Promise.all(fibers);
  booted.push({ fibers });
  return ctx;
}

/** 最小 fake CDP：开标签页 + evaluate 按表达式应答（href/title / 条件 true|false） */
async function fake(opts: Partial<{ href: string; condition: boolean }> = {}): Promise<FakeCdpServer> {
  opts = { href: 'https://a.example/x', condition: true, ...opts };
  const s = new FakeCdpServer();
  await s.listen();
  cleanup.push(() => s.close());
  s.handlers.set('Target.createTarget', () => ({ targetId: 't-agent' }));
  s.handlers.set('Target.attachToTarget', () => ({ sessionId: 'sess-1' }));
  s.handlers.set('Target.getTargets', () => ({ targetInfos: [
    { targetId: 't-agent', type: 'page', title: '', url: opts.href, attached: true },
    { targetId: 't-user', type: 'page', title: 'User tab', url: 'https://user.example/', attached: false },
  ] }));
  s.handlers.set('Runtime.evaluate', (p) => {
    const e = String(p.expression);
    const value = e.includes('location.href') ? opts.href : e.includes('document.title') ? 'T' : e.includes('navigator.platform') ? 'Win32' : opts.condition;
    return { result: { value } };
  });
  return s;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const fn of cleanup.splice(0)) await fn();
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('登录态跨源检查点（cr-1813）', () => {
  it('ephemeral（一次性 profile，无登录态）：任何 open 都 allow（不设卡）', async () => {
    const ctx = await boot({ ephemeral: true });
    const b = ctx.tools.get('browser')!;
    expect(b.risk?.({ action: 'open', url: 'https://bank.example/' })).toBe('allow');
    expect(ctx.browser.carriesIdentity()).toBe(false);
  });

  it('标准模式（缺省持久登录目录）：首个非本机目的地 ask；本机地址 allow；本地文件仍 ask；steps 内 open 步同样生效', async () => {
    const ctx = await boot({});
    const b = ctx.tools.get('browser')!;
    expect(ctx.browser.carriesIdentity()).toBe(true);
    expect(ctx.browser.currentOrigin()).toBe('');
    expect(b.risk?.({ action: 'open', url: 'https://bank.example/' })).toBe('ask');
    expect(b.risk?.({ action: 'open', url: 'http://localhost:5173/' })).toBe('allow');
    expect(b.risk?.({ action: 'open', url: 'http://127.0.0.1:3830/x' })).toBe('allow');
    expect(b.risk?.({ action: 'open', url: 'file:///C:/x.html' })).toBe('ask');
    expect(b.risk?.({ steps: [{ action: 'open', url: 'http://localhost:5173/' }, { action: 'read' }] })).toBe('allow');
    expect(b.risk?.({ steps: [{ action: 'read' }, { action: 'open', url: 'bank.example' }] })).toBe('ask');
  });

  it('endpoint 模式（fake ws）：当前页 origin 已知后，同源 open allow / 异源 ask', async () => {
    const s = await fake({ href: 'https://a.example/x', condition: true });
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url(), timeoutMs: 300 });
    const b = ctx.tools.get('browser')!;
    const opened = await ctx.browser.run('open', { url: 'https://a.example/x' });
    expect(opened.ok).toBe(true);
    expect(ctx.browser.currentOrigin()).toBe('https://a.example');
    expect(b.risk?.({ action: 'open', url: 'https://a.example/other' })).toBe('allow');
    expect(b.risk?.({ action: 'open', url: 'https://b.example/' })).toBe('ask');
    expect(b.risk?.({ action: 'read' })).toBe('allow');
  });
});

describe('tabs select：附着既有标签页（cr-1813）', () => {
  it('select:n → Target.attachToTarget 该 target 并切为活动页；tabs 列表 active 随之', async () => {
    const s = await fake();
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    const r = await ctx.browser.run('tabs', { select: 1 });
    expect(r.output).toMatchObject({ selected: 1, url: 'https://user.example/' });
    const attach = s.calls.filter((c) => c.method === 'Target.attachToTarget');
    expect(attach.at(-1)!.params).toEqual({ targetId: 't-user', flatten: true });
    const list = await ctx.browser.run('tabs', {});
    const tabs = list.output!.tabs as Array<{ index: number; active: boolean; attached: boolean }>;
    expect(tabs.find((t) => t.index === 1)).toMatchObject({ active: true, attached: true });
  });

  it('resize 不动用户标签页（attach 时 viewport:null 的同一裁决，cr-1831）：拒绝、零设备度量命令', async () => {
    const s = await fake();
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    await ctx.browser.run('tabs', { select: 1 });
    // 自建页（boot 时 openPage）已发过一次设备度量；resize 用户页不得再发
    const metrics = () => s.calls.filter((c) => c.method === 'Emulation.setDeviceMetricsOverride').length;
    const before = metrics();
    expect(before).toBeGreaterThan(0);
    await expect(ctx.browser.run('resize', { width: 375, height: 812 })).rejects.toThrow(/自建的标签页/);
    expect(metrics()).toBe(before);
  });
});

describe('wait 条件等待（Node 侧轮询，cr-1813）', () => {
  it('selector 命中即返 found:true；text 超时如实 found:false 且等待时长到位', async () => {
    const s = await fake({ condition: true });
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    const hit = await ctx.browser.run('wait', { selector: '#x', ms: 2000 });
    expect(hit.output).toMatchObject({ found: true, selector: '#x' });
    expect((hit.output!.waitedMs as number) < 1000).toBe(true);
    s.handlers.set('Runtime.evaluate', () => ({ result: { value: false } }));
    const miss = await ctx.browser.run('wait', { text: 'nope', ms: 400 });
    expect(miss.output!.found).toBe(false);
    expect((miss.output!.waitedMs as number) >= 350).toBe(true);
  });
});
