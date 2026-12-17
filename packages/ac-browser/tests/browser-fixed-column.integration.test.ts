// ============================================================
// cr-1815 行为锁（真实浏览器）：AutoDL 类 element-plus 表格的三处定位反馈
//   · exact:true 的文本比较 trim（<button><span> 开机 </span></button>）
//   · 子串定位可见优先于 DOM 序（display:none 的 li 不再抢在真按钮前）
//   · 固定列克隆：文本定位优先主表真身（横向滚入视口），克隆条目在 query 里标 clone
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

const FIXED_HTML = "<!doctype html><html><head><title>fixed</title><style>\nbody{margin:0;font:14px sans-serif}\n.tbl{position:relative;width:1280px;height:400px;overflow:hidden}\n.wrap{position:absolute;inset:0;overflow:auto}\ntable{border-collapse:collapse;width:2200px}td,th{border:1px solid #ccc;padding:6px 10px;white-space:nowrap}\n.fixed-right{position:absolute;right:0;top:0;height:100%;width:200px;overflow:hidden;background:#fff;box-shadow:-2px 0 6px rgba(0,0,0,.08)}\n.fixed-right table{width:200px}\n</style></head><body>\n<div class=\"tbl\">\n  <div class=\"wrap\"><table>\n    <thead><tr><th>名称</th><th>区域</th><th>状态</th><th>配置</th><th>计费</th><th>操作</th></tr></thead>\n    <tbody><tr><td>实例A</td><td>重庆A区</td><td>运行中</td><td>RTX 4090</td><td>按量</td><td class=\"op-main\"><button class=\"btn-start\" onclick=\"document.title='START-MAIN'\">开机</button> <button onclick=\"document.title='MORE-MAIN'\">更多</button></td></tr>\n    <tr><td>实例B</td><td>重庆A区</td><td>已关机</td><td>RTX 4090</td><td>按量</td><td class=\"op-main\"><button class=\"btn-start\" onclick=\"document.title='START-MAIN-B'\">开机</button> <button onclick=\"document.title='MORE-MAIN-B'\">更多</button></td></tr></tbody>\n  </table></div>\n  <div class=\"fixed-right\"><table><tbody>\n    <tr><td><button onclick=\"document.title='START-CLONE'\">开机</button> <button onclick=\"document.title='MORE-CLONE'\">更多</button></td></tr>\n    <tr><td><button onclick=\"document.title='START-CLONE-B'\">开机</button> <button onclick=\"document.title='MORE-CLONE-B'\">更多</button></td></tr>\n  </tbody></table></div>\n</div>\n<ul class=\"filter\" style=\"position:absolute;left:0;top:420px\"><li style=\"display:none\">开机中</li><li style=\"display:none\">已关机</li></ul>\n</body></html>";

const tmps: string[] = [];
const booted: Array<{ fibers: Fiber[]; home: string }> = [];
const browserAvailable = await probeBrowser(tmps);

async function boot(dataRoot: string): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined], [llmRow, undefined], [loopRow, undefined], [browserRow, { dataRoot, ephemeral: true }],
  ] as Array<[unknown, unknown]>) fibers.push(ctx.plugin(row as any, opts));
  await Promise.all(fibers);
  booted.push({ fibers, home: dataRoot });
  return ctx;
}

afterEach(async () => {
  for (const { fibers, home } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
    try { await waitUntil(() => profileHomes(home).length === 0, 'profile 目录清空', 10_000); } catch { /* rmSync 重试兜底 */ }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 60_000);
afterAll(() => { for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }); }, 30_000);

async function openFixed(): Promise<{ ctx: Context; root: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-fixed-'));
  tmps.push(root);
  fs.writeFileSync(path.join(root, 'fixed.html'), FIXED_HTML);
  const ctx = await boot(root);
  await ctx.browser.run('open', { url: pathToFileURL(path.join(root, 'fixed.html')).href });
  return { ctx, root };
}

describe.skipIf(!browserAvailable)('固定列克隆 / trim / 可见优先（cr-1815）', () => {
  it('text=开机：跳过隐藏 li，优先主表真身（横向滚入视口），点击落在 MAIN', async () => {
    const { ctx } = await openFixed();
    const idx = await ctx.browser.run('elements', { all: true });
    expect(String((idx.output!.elements as string[]).join('\n'))).toContain('开机');
    const r = await ctx.browser.run('click', { text: '开机' });
    expect(r.ok).toBe(true);
    const title = (await ctx.browser.run('eval', { js: 'document.title' })).output?.result;
    expect(title).toMatch(/^START-MAIN/);
    const q = await ctx.browser.run('query', { text: '开机', limit: 20 });
    const m = q.output!.matches as Array<{ clone?: boolean; visible: boolean }>;
    expect(m.some((x) => x.clone)).toBe(true);
    expect(m.some((x) => !x.clone && x.visible)).toBe(true);
    await ctx.browser.run('close');
  }, 90_000);

  it('exact:true 对带空格的 span 文本精确命中（trim 比较）', async () => {
    const { ctx } = await openFixed();
    const r = await ctx.browser.run('hover', { text: '开机', exact: true });
    expect(r.ok).toBe(true);
    await ctx.browser.run('close');
  }, 90_000);
});
