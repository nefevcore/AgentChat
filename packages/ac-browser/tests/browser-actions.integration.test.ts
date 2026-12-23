// ============================================================
// cr-1813 感知-动作环行为锁（真实浏览器）：修复前——scroll 方向反（页顶 down
// 是 no-op）、elements 视口过滤用文档坐标（首屏以下整体不可达）、selector 点击
// 离屏元素假成功、type 追加不清空、async IIFE 静默 {}、confirm 被静默取消、
// 新标签页不跟随。无 Chromium 系浏览器的环境（CI 无头 runner）整件跳过。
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-actions-'));
  tmps.push(dir);
  return dir;
}

async function bootShellLike(dataRoot: string, extra: Record<string, unknown> = {}): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined], [llmRow, undefined], [loopRow, undefined],
    [browserRow, { dataRoot, ephemeral: true, ...extra }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts));
  }
  await Promise.all(fibers);
  booted.push({ fibers, home: dataRoot });
  return ctx;
}

/** 夹具站：page1（长页 + 全部交互夹具）、page2、pop（弹窗目标） */
function site(): { root: string; page1: string; page2: string } {
  const root = tmpRoot();
  fs.writeFileSync(path.join(root, 'page1.html'), "<!doctype html><html><head><title>actions</title>\n<style>\nbody{margin:0;font:16px sans-serif}\n#spacer{height:3000px}\n#top{position:absolute;top:10px;left:10px}\n#mid{position:absolute;top:1500px;left:100px;width:200px;height:60px}\n#far{position:absolute;top:2950px;left:10px;width:700px}\n#far button,#far input,#far a,#far div,#covered{display:inline-block;margin:6px;vertical-align:top}\n#covered{position:relative}\n#cover{position:absolute;left:0;top:0;width:100%;height:100%;background:rgba(0,0,0,.25)}\n</style></head><body>\n<button id=\"top\" onclick=\"document.title='TOP'\">TOPBTN</button>\n<button id=\"mid\" onclick=\"document.title='MID'\">MIDBTN</button>\n<div id=\"spacer\"></div>\n<div id=\"far\">\n<input id=\"inp\" value=\"OLD\" placeholder=\"ph\">\n<button id=\"cf\" onclick=\"document.title=confirm('sure?')?'CONFIRMED':'CANCELLED'\">CFBTN</button>\n<button id=\"late\" onclick=\"document.title='LATE'\"><span> LATEBTN </span></button>\n<li style=\"display:none\">LATEBTN</li>\n<button id=\"dis\" disabled onclick=\"document.title='DIS'\">DISBTN</button>\n<span id=\"covered\"><button id=\"covbtn\" onclick=\"document.title='COV'\">COVBTN</button><span id=\"cover\"></span></span>\n<div role=\"button\" id=\"divbtn\" onclick=\"document.title='DIV'\">DivBtn</div>\n<a id=\"pop\" href=\"pop.html\" target=\"_blank\">POPLINK</a>\n<button id=\"wopen\" onclick=\"window.open('pop.html','w','width=500,height=600')\">WOPEN</button>\n<a id=\"nav\" href=\"page2.html\">NAVLINK</a>\n<span id=\"lateSpan\" style=\"display:none\">LATEMARK</span>\n</div>\n<h1>Head</h1>\n<p id=\"p1\">Para one para one para one para one para one para one para one para one para one para one.</p>\n<p id=\"p2\">Para two para two para two para two para two para two para two para two para two para two.</p>\n<p id=\"p3\">Para three para three para three para three para three para three para three para three three.</p>\n<script>setTimeout(function(){document.getElementById('lateSpan').style.display='inline'},600)</script>\n</body></html>");
  fs.writeFileSync(path.join(root, 'page2.html'), "<!doctype html><html><head><title>page2</title></head><body><h1>Page Two</h1><a id=\"back\" href=\"page1.html\">BackLink</a></body></html>");
  fs.writeFileSync(path.join(root, 'pop.html'), '<!doctype html><html><head><title>pop</title></head><body><h1>Popup</h1></body></html>');
  return { root, page1: pathToFileURL(path.join(root, 'page1.html')).href, page2: pathToFileURL(path.join(root, 'page2.html')).href };
}

const evalOf = async (ctx: Context, js: string, cid?: string) => (await ctx.browser.run('eval', { js }, cid)).output?.result;
const linesOf = async (ctx: Context, args: Record<string, unknown>, cid?: string) =>
  (await ctx.browser.run('elements', args, cid)).output!.elements as string[];
const refOf = (lines: string[], name: string): number => {
  const i = lines.findIndex((l) => l.includes(name));
  expect(i).toBeGreaterThanOrEqual(0);
  return i + 1;
};
type Tab = { index: number; title: string; url: string; active: boolean };
const tabsOf = async (ctx: Context, cid?: string) => (await ctx.browser.run('tabs', {}, cid)).output!.tabs as Tab[];

afterEach(async () => {
  for (const { fibers, home } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
    try {
      await waitUntil(() => profileHomes(home).length === 0, 'profile 目录清空', 10_000);
    } catch { /* rmSync 重试兜底 */ }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 60_000);

afterAll(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

const browserAvailable = await probeBrowser(tmps);

describe.skipIf(!browserAvailable)('browser 感知-动作环（cr-1813）', () => {
  it('scroll 方向 / elements 视口坐标 / ref 点击当帧重解析（首屏以下可达）', async () => {
    const { root, page1 } = site();
    const ctx = await bootShellLike(root);
    const opened = await ctx.browser.run('open', { url: page1 });
    expect(opened.output).toMatchObject({ title: 'actions' });
    expect(String(opened.output!.excerpt)).toContain('Head');

    // 首屏：只有 TOPBTN；coords 行尾带视口坐标
    const top = await linesOf(ctx, { coords: true });
    expect(top.some((l) => l.includes('TOPBTN') && /@\d+,\d+$/.test(l))).toBe(true);
    expect(top.some((l) => l.includes('MIDBTN'))).toBe(false);
    // all 模式：离屏元素带 [offscreen]
    const all = await linesOf(ctx, { all: true });
    expect(all.some((l) => l.includes('LATEBTN') && l.includes('[offscreen]'))).toBe(true);
    // role=button 的 div 进索引（交互性扩展）
    expect(all.some((l) => l.includes('DivBtn') && l.includes('role=button'))).toBe(true);

    // scroll down 真的向下（修复前：页顶 no-op）
    const down = await ctx.browser.run('scroll', { direction: 'down', amount: 1200 });
    expect(down.output).toMatchObject({ scrollY: 1200, scrolled: true });
    const view = await linesOf(ctx, {});
    expect(view.some((l) => l.includes('MIDBTN'))).toBe(true);
    expect(view.some((l) => l.includes('TOPBTN'))).toBe(false);
    // ref 点击：按 backendNodeId 当帧重解析 → 视口坐标
    const mid = await ctx.browser.run('click', { ref: refOf(view, 'MIDBTN') });
    expect(mid.output!.title).toBe('MID');
    // up 向上
    const up = await ctx.browser.run('scroll', { direction: 'up', amount: 300 });
    expect(up.output!.scrollY).toBe(900);
    // 页底再 down：如实报未滚动
    for (let i = 0; i < 4; i++) await ctx.browser.run('scroll', { direction: 'down', amount: 5000 });
    const stuck = await ctx.browser.run('scroll', { direction: 'down', amount: 1000 });
    expect(stuck.output).toMatchObject({ scrolled: false });
    expect(String(stuck.output!.note)).toMatch(/页底/);
    // ref 越界
    await expect(ctx.browser.run('click', { ref: 999 })).rejects.toThrow(/不在当前索引/);
    // ref 点击离屏元素：自动滚入视口
    const all2 = await linesOf(ctx, { all: true });
    const late = await ctx.browser.run('click', { ref: refOf(all2, 'LATEBTN') });
    expect(late.output!.title).toBe('LATE');
  }, 90_000);

  it('resize：视口真实生效 / mobile 模式尊重 viewport meta / 旧索引失效 / 缺省恢复（cr-1831）', async () => {
    const { root, page1 } = site();
    const mobilePage = pathToFileURL(path.join(root, 'mobile.html')).href;
    fs.writeFileSync(path.join(root, 'mobile.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>mobile</title></head><body><button onclick="document.title=\'MB\'">MBTN</button></body></html>');
    const ctx = await bootShellLike(root);
    await ctx.browser.run('open', { url: page1 });
    expect(await evalOf(ctx, '[innerWidth, innerHeight]')).toEqual([1280, 720]);
    // 桌面模式只改尺寸：页面真实重排
    const r = await ctx.browser.run('resize', { width: 375, height: 812 });
    expect(r.output).toMatchObject({ width: 375, height: 812, mobile: false, innerWidth: 375, innerHeight: 812 });
    expect(await evalOf(ctx, '[innerWidth, innerHeight]')).toEqual([375, 812]);
    // 旧索引坐标失效：ref 点击报不在当前索引
    await linesOf(ctx, {});
    await ctx.browser.run('resize', { width: 414, height: 896 });
    await expect(ctx.browser.run('click', { ref: 1 })).rejects.toThrow(/不在当前索引/);
    // mobile:true：带 viewport meta 的页按 device-width 排版；withElements 带回新索引
    await ctx.browser.run('open', { url: mobilePage });
    const m = await ctx.browser.run('resize', { width: 375, height: 812, mobile: true, withElements: true });
    expect(m.output).toMatchObject({ mobile: true, innerWidth: 375, innerHeight: 812 });
    expect((m.output!.elements as string[]).some((l) => l.includes('MBTN'))).toBe(true);
    // mobile:true 下无 meta 的桌面页：布局视口回落 ≈980（真机的布局半边；Chrome 按 375/980
    // 最小缩放取整，实测 innerWidth=981）——桌面模式同尺寸只会排成 375
    await ctx.browser.run('open', { url: page1 });
    const legacy = await ctx.browser.run('resize', { width: 375, height: 812, mobile: true });
    expect(legacy.output!.innerWidth).toBeGreaterThan(900);
    // 不带参数恢复缺省
    const reset = await ctx.browser.run('resize', {});
    expect(reset.output).toMatchObject({ width: 1280, height: 720, mobile: false, innerWidth: 1280, innerHeight: 720 });
  }, 90_000);

  it('text 定位 / 自动滚入视口 / 禁用与遮挡判定 / query', async () => {
    const { root, page1 } = site();
    const ctx = await bootShellLike(root);
    await ctx.browser.run('open', { url: page1 });
    // 精确匹配优先于子串：'LATEBTN' 不落 'LATEMARK'... 按钮离屏自动滚入
    await ctx.browser.run('click', { text: 'LATEBTN' });
    expect(await evalOf(ctx, 'document.title')).toBe('LATE');
    // role=button 的 div（addEventListener 类目标）按文本可点
    await ctx.browser.run('click', { text: 'DivBtn' });
    expect(await evalOf(ctx, 'document.title')).toBe('DIV');
    // 禁用 / 遮挡 / 无匹配：报错不假成功
    await expect(ctx.browser.run('click', { text: 'DISBTN' })).rejects.toThrow(/已禁用/);
    await expect(ctx.browser.run('click', { text: 'COVBTN' })).rejects.toThrow(/被遮挡/);
    await expect(ctx.browser.run('click', { text: 'NOPE' })).rejects.toThrow(/没有文本/);
    await expect(ctx.browser.run('click', { text: 'latebtn', exact: true })).rejects.toThrow(/没有文本/);
    // force 跳过遮挡校验：按坐标点（点到遮罩上，页面无变化但不报错）
    const forced = await ctx.browser.run('click', { text: 'COVBTN', force: true });
    expect(forced.ok).toBe(true);
    // 精确匹配 trim 比较（<button><span> 开机 </span></button> 的 textContent 是 " 开机 "）；可见优先于 DOM 序
    await ctx.browser.run('click', { text: 'LATEBTN', exact: true });
    expect(await evalOf(ctx, 'document.title')).toBe('LATE');
    // query：文本 / selector
    const q = await ctx.browser.run('query', { text: 'BTN', limit: 20 });
    expect((q.output!.matches as unknown[]).length).toBeGreaterThanOrEqual(5);
    expect((q.output!.matches as Array<{ rect: { w: number } }>)[0]!.rect.w).toBeGreaterThan(0);
    const q2 = await ctx.browser.run('query', { selector: '#inp' });
    expect(q2.output).toMatchObject({ total: 1 });
    expect((q2.output!.matches as Array<{ tag: string }>)[0]!.tag).toBe('input');
  }, 90_000);

  it('type 替换/追加、press 组合、eval async、confirm 自动取消入 logs', async () => {
    const { root, page1 } = site();
    const ctx = await bootShellLike(root);
    await ctx.browser.run('open', { url: page1 });
    const typed = await ctx.browser.run('type', { selector: '#inp', text: 'NEW' });
    expect(typed.output).toMatchObject({ typed: 'NEW', replaced: true });
    expect(await evalOf(ctx, "document.querySelector('#inp').value")).toBe('NEW');
    await ctx.browser.run('type', { selector: '#inp', text: 'X', append: true });
    expect(await evalOf(ctx, "document.querySelector('#inp').value")).toBe('NEWX');
    await ctx.browser.run('press', { key: 'Control+a' });
    await ctx.browser.run('press', { key: 'Backspace' });
    expect(await evalOf(ctx, "document.querySelector('#inp').value")).toBe('');
    // eval：async IIFE 被等待；未调用函数报可读错误
    expect(await evalOf(ctx, '(async () => { await new Promise((r) => setTimeout(r, 50)); return 42; })()')).toBe(42);
    await expect(ctx.browser.run('eval', { js: '(() => 1)' })).rejects.toThrow(/function 本体/);
    // confirm：自动取消不再静默——dialog 条目入 console
    await ctx.browser.run('click', { selector: '#cf' });
    expect(await evalOf(ctx, 'document.title')).toBe('CANCELLED');
    const logs = await ctx.browser.run('logs', { kind: 'console' });
    const dialogs = (logs.output!.console as Array<{ kind: string; text: string }>).filter((e) => e.kind === 'dialog');
    expect(dialogs.length).toBe(1);
    expect(dialogs[0]!.text).toContain('sure?');
    // network 条目带 requestId
    const net = await ctx.browser.run('logs', { kind: 'network' });
    expect((net.output!.network as Array<{ requestId: string }>)[0]!.requestId).toBeTruthy();
  }, 90_000);

  it('wait 条件 / read 分页 / back·forward / 弹窗跟随 + tabs select·closeTab / annotate / 会话隔离', async () => {
    const { root, page1, page2 } = site();
    const ctx = await bootShellLike(root);
    await ctx.browser.run('open', { url: page1 });
    // wait selector（600ms 后显示）→ found；text 超时 → found:false
    const w1 = await ctx.browser.run('wait', { selector: '#lateSpan', ms: 5000 });
    expect(w1.output!.found).toBe(true);
    const w2 = await ctx.browser.run('wait', { text: 'never-appears', ms: 400 });
    expect(w2.output!.found).toBe(false);
    expect(w2.output!.waitedMs as number).toBeGreaterThanOrEqual(350);
    // read 分页
    const r1 = await ctx.browser.run('read', { maxLen: 60 });
    expect(r1.output!.total as number).toBeGreaterThan(60);
    expect(r1.output!.nextOffset).toBe(60);
    const r2 = await ctx.browser.run('read', { maxLen: 60, offset: 60 });
    expect(r2.output!.text).not.toBe(r1.output!.text);
    // 历史导航
    await ctx.browser.run('click', { selector: '#nav' });
    expect(await evalOf(ctx, 'location.href')).toBe(page2);
    const back = await ctx.browser.run('back', {});
    expect(back.output).toMatchObject({ moved: true, url: page1 });
    const fwd = await ctx.browser.run('forward', {});
    expect(fwd.output).toMatchObject({ moved: true, url: page2 });
    const edge = await ctx.browser.run('forward', {});
    expect(edge.output!.moved).toBe(false);
    await ctx.browser.run('back', {});
    // 弹窗跟随：target=_blank → 新页成为活动页
    await ctx.browser.run('click', { selector: '#pop' });
    let tabs: Tab[] = [];
    for (let i = 0; i < 30 && !tabs.some((t) => t.active && t.url.endsWith('pop.html')); i++) {
      await new Promise((r) => setTimeout(r, 100));
      tabs = await tabsOf(ctx);
    }
    expect(tabs.some((t) => t.active && t.url.endsWith('pop.html'))).toBe(true);
    expect(await evalOf(ctx, 'location.href')).toContain('pop.html');
    // cr-1954：window.open 弹窗——修复前停在 about:blank（弹窗空白）且 opener 的同步 window.open
    // 永不返回；放行后弹窗真导航、opener 可继续动作
    await ctx.browser.run('tabs', { select: tabs.find((t) => t.url.startsWith(page1))!.index });
    await ctx.browser.run('click', { selector: '#wopen' });
    tabs = [];
    for (let i = 0; i < 30 && !tabs.some((t) => t.active && t.url.endsWith('pop.html')); i++) {
      await new Promise((r) => setTimeout(r, 100));
      tabs = await tabsOf(ctx);
    }
    expect(tabs.filter((t) => t.url.endsWith('pop.html')).length).toBe(2);
    expect(await evalOf(ctx, 'document.title')).toBe('pop');
    expect(await evalOf(ctx, '1+1')).toBe(2);
    // tabs select 切回原页；closeTab 收掉弹窗
    const home = tabs.find((t) => t.url.startsWith(page1))!;
    await ctx.browser.run('tabs', { select: home.index });
    expect(await evalOf(ctx, 'location.href')).toBe(page1);
    for (const t of (await tabsOf(ctx)).filter((x) => x.url.endsWith('pop.html')).reverse()) {
      await ctx.browser.run('tabs', { closeTab: t.index });
    }
    await new Promise((r) => setTimeout(r, 300));
    expect((await tabsOf(ctx)).some((t) => t.url.endsWith('pop.html'))).toBe(false);
    // 标注截图
    await ctx.browser.run('elements', {});
    const shot = await ctx.browser.run('screenshot', { name: 'annotated', annotate: true });
    expect(shot.output!.annotated as number).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(root, 'screenshots', 'annotated.png'))).toBe(true);
    // 会话隔离：缺省会话 '_' 与 'c2' 各有活动页（同壳并行会话互不抢页）
    await ctx.browser.run('open', { url: page2 }, 'c2');
    expect(await evalOf(ctx, 'location.href')).toBe(page1);
    expect(await evalOf(ctx, 'location.href', 'c2')).toBe(page2);
    const t1 = await tabsOf(ctx);
    const t2 = await tabsOf(ctx, 'c2');
    expect(t1.find((t) => t.active)!.url.startsWith(page1)).toBe(true);
    expect(t2.find((t) => t.active)!.url).toBe(page2);
    await ctx.browser.run('close', {});
  }, 120_000);

  // cr-1954：有界面窗口（login 交接形态）——页面跟随窗口尺寸（此前恒 1280×720 仿真视口，窗口
  // 拉大缩小页面不动）；window.open 弹窗跟随为活动页且 opener 不冻结；resize 显式尺寸仍可
  // 仿真、不带参数回到跟随窗口
  it('有界面：视口跟随窗口 / window.open 弹窗跟随且 opener 不冻 / resize 缺省回跟随（cr-1954）', async () => {
    const { root, page1 } = site();
    const ctx = await bootShellLike(root, { headful: true });
    await ctx.browser.run('open', { url: page1 });
    // 私有 client 仅测试观察：按窗口 id 改窗口尺寸，看视口是否跟着变
    const client = (ctx.browser as unknown as { client: { send: (m: string, p?: Record<string, unknown>) => Promise<any> } }).client;
    const { targetInfos } = await client.send('Target.getTargets');
    const mine = targetInfos.find((t: { targetId: string; url: string }) => t.url.startsWith(page1));
    const { windowId } = await client.send('Browser.getWindowForTarget', { targetId: mine.targetId });
    const setBounds = async (width: number, height: number) => {
      await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await client.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
      await new Promise((r) => setTimeout(r, 400));
      return (await evalOf(ctx, '[innerWidth, innerHeight]')) as number[];
    };
    const [w1, h1] = await setBounds(900, 600);
    const [w2, h2] = await setBounds(1100, 700);
    // 窗口宽 +200 / 高 +100 → 视口同幅变化（跟随窗口；仿真视口下恒 1280×720 不动）
    expect(w2 - w1).toBe(200);
    expect(h2 - h1).toBe(100);
    // window.open 弹窗：跟随为活动页、真的导航了（修复前停在 about:blank 且 opener 冻结）
    await ctx.browser.run('click', { selector: '#wopen' });
    for (let i = 0; i < 30 && !(await evalOf(ctx, 'document.title')); i++) await new Promise((r) => setTimeout(r, 100));
    expect(await evalOf(ctx, 'document.title')).toBe('pop');
    expect(await evalOf(ctx, '1+1')).toBe(2);
    // resize：显式尺寸照常仿真；不带参数回到跟随窗口（在主窗口页上验——弹窗窗口本身可能只有几百宽）
    await ctx.browser.run('tabs', { select: (await tabsOf(ctx)).find((t) => t.url.startsWith(page1))!.index });
    const fixed = await ctx.browser.run('resize', { width: 375, height: 812 });
    expect(fixed.output).toMatchObject({ innerWidth: 375, innerHeight: 812 });
    const reset = await ctx.browser.run('resize', {});
    expect(reset.output).toMatchObject({ followsWindow: true });
    // 清除仿真后渲染进程重排是异步的：满载下回显可能仍是旧值，轮询到落定再断言
    expect(reset.output!.innerWidth as number).toBeGreaterThan(800);
    // background 回后台：重拉后会话活动页按快照恢复。修复前旧 ws 的 close 事件迟到，
    // 把刚 boot 的新一代 teardown 掉——background 报「会话不可用」
    const back = await ctx.browser.run('background', {});
    expect(back.ok).toBe(true);
    expect(back.output!.restored as Array<{ url: string }>).toEqual([expect.objectContaining({ url: expect.stringContaining('page1') })]);
    expect(await evalOf(ctx, '[innerWidth, document.title]')).toEqual([1280, 'actions']);
    await ctx.browser.run('close', {});
  }, 120_000);
});
