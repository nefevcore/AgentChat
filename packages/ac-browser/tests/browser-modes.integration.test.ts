// ============================================================
// ac-browser 连接模式集成行为锁——真实浏览器：
//   · launch（缺省）：登录目录 browser-profile/login-<agentId>/，close 后目录留存
//     （登录态所在——拥有进程不拥有数据），不产生 p-* 一次性目录；再次启动
//     复用同一目录；
//   · per-Agent 设置 settings.browser.mode 优先于行 options 基线；
//   · endpoint 模式：外接浏览器在 close 后仍存活（只拥有连接）。
// 无 Chromium 系浏览器的环境（CI 无头 runner）整件跳过。
// ============================================================
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Context, type Fiber } from '@agentchat/cordis';
import { CdpClient, browserPidOf, closeBrowserSettled, launchBrowser, loginProfileDir, removeProfileSettled } from 'ac-cdp-core';
import * as browserRow from '../src/index.ts';
import * as agentsRow from 'ac-agents';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { headfulAvailable, profileHomes, probeBrowser, sleep, waitUntil } from './support/shell-harness.ts';

const tmps: string[] = [];
const booted: Array<{ fibers: Fiber[] }> = [];
/** 本文件经手过的浏览器主进程 pid（用例中途失败时由 afterEach 兜底等待 / 强杀） */
const browserPids = new Set<number>();

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-modes-'));
  tmps.push(dir);
  return dir;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function killPid(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch { /* 已亡 */ }
  }
}

/** 本代浏览器主进程 pid（服务私有字段，仅测试观察；endpoint 模式 / 未启动 = undefined） */
function pidOf(ctx: Context): number | undefined {
  return (ctx.browser as unknown as { browserPid?: number }).browserPid;
}

/** 装配一个「壳」：独立的行树（browserRow 的 browser 服务随之实例化）；withAgents 时带 agents 行（设置读取面） */
async function bootShellLike(dataRoot: string, browserOpts: Record<string, unknown>, withAgents = false): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [[toolsRow, undefined], [llmRow, undefined], [loopRow, undefined]];
  if (withAgents) rows.push([agentsRow, { root: dataRoot }]);
  rows.push([browserRow, { dataRoot, ...browserOpts }]);
  for (const [row, opts] of rows) fibers.push(ctx.plugin(row as any, opts));
  await Promise.all(fibers);
  booted.push({ fibers });
  return ctx;
}

/**
 * close 只发起收尾（返回时浏览器可能仍在退出——Edge 主进程收到 Browser.close
 * 后滞留十余秒，其间仍持有 profile 目录；closeBrowserSettled 宽限后树杀）。
 * 等主进程真正退出再开下一代，否则同目录再 spawn 会撞上 Chrome 单例。
 */
async function closeAndWait(ctx: Context): Promise<void> {
  const pid = pidOf(ctx);
  if (pid !== undefined) browserPids.add(pid);
  await ctx.browser.run('close', {});
  if (pid !== undefined) await waitUntil(() => !pidAlive(pid), '浏览器主进程退出', 20_000);
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const pid of browserPids) {
    try { await waitUntil(() => !pidAlive(pid), '兜底：浏览器退出', 15_000); } catch { killPid(pid); }
  }
  browserPids.clear();
  await sleep(500); // 句柄释放（Windows 删目录前）
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 90_000);

afterAll(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

const browserAvailable = await probeBrowser(tmps);

describe.skipIf(!browserAvailable)('browser 连接模式', () => {
  // launch 缺省即持久 login-<agentId>/（profile 归一为别名）——跨代留存、不产生一次性目录
  it('launch 模式（缺省）：login-<agentId> 目录跨代留存（close 不删），不产生一次性目录；下一代复用', async () => {
    const root = tmpRoot();
    const dir = loginProfileDir(path.join(root, 'browser-profile'), 'alice');
    const ctx = await bootShellLike(root, { agentId: 'alice' });
    const r = await ctx.browser.run('eval', { js: '1+1' });
    expect(r.ok).toBe(true);
    expect(r.output?.result).toBe(2);
    expect(fs.existsSync(dir)).toBe(true);
    expect(profileHomes(root)).toHaveLength(0); // 持久模式不产生 p-* 目录

    await closeAndWait(ctx);
    expect(fs.existsSync(dir)).toBe(true); // 拥有进程不拥有数据：浏览器已退，目录仍在

    // 下一代复用同一目录（关闭后重开落同一目录；在役复用见 launch-reuse 集成件）
    const again = await bootShellLike(root, { agentId: 'alice' });
    const r2 = await again.browser.run('eval', { js: '2+2' });
    expect(r2.ok).toBe(true);
    expect(r2.output?.result).toBe(4);
    await closeAndWait(again);
    expect(fs.readdirSync(path.join(root, 'browser-profile'))).toEqual(['login-alice']);
  }, 90_000);

  it('per-Agent 设置 settings.browser.mode 优先于行 options 基线（缺省 launch）', async () => {
    const root = tmpRoot();
    const ctx = await bootShellLike(root, { agentId: 'bob', headful: false }, true);
    ctx.agents.register({ id: 'bob', model: 'm', settings: { browser: { mode: 'profile' } } });
    const r = await ctx.browser.run('eval', { js: '3*3' });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(loginProfileDir(path.join(root, 'browser-profile'), 'bob'))).toBe(true);
    expect(profileHomes(root)).toHaveLength(0);
    await closeAndWait(ctx);
  }, 90_000);

  it('存量设置 profile 读到即归一为 launch（warn）——目录同落 login-<agentId>', async () => {
    const root = tmpRoot();
    const ctx = await bootShellLike(root, { agentId: 'bob' }, true);
    ctx.agents.register({ id: 'bob', model: 'm', settings: { browser: { mode: 'profile' } } });
    const r = await ctx.browser.run('eval', { js: '3*3' });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(loginProfileDir(path.join(root, 'browser-profile'), 'bob'))).toBe(true);
    expect(profileHomes(root)).toHaveLength(0);
    await closeAndWait(ctx);
  }, 90_000);

  it.skipIf(!headfulAvailable)('settings.browser.headless=false → 有界面拉起（调试）；目录照常持久', async () => {
    const root = tmpRoot();
    const ctx = await bootShellLike(root, { agentId: 'carol' }, true);
    ctx.agents.register({ id: 'carol', model: 'm', settings: { browser: { headless: false } } });
    const r = await ctx.browser.run('eval', { js: '8*8' });
    expect(r.ok).toBe(true);
    expect(r.output?.result).toBe(64);
    expect(fs.existsSync(loginProfileDir(path.join(root, 'browser-profile'), 'carol'))).toBe(true);
    await closeAndWait(ctx);
  }, 90_000);

  // login → background 全流程——login 有界面重拉 + 交接态挂起回收；
  // background 落盘确认 + 无界面重拉 + 恢复页面；登录态目录全程不变。
  // 动作前即 arm exclusive：open / 恢复页在途不被空闲回收（idleTimeoutMs=200）撕断
  it.skipIf(!headfulAvailable)('login / background：有界面开窗 → 交接态不回收 → 回后台恢复页面', async () => {
    const root = tmpRoot();
    const page = path.join(root, 'site.html');
    fs.writeFileSync(page, '<!doctype html><html><head><title>site</title></head><body><h1>Site</h1></body></html>');
    const url = pathToFileURL(page).href;
    const ctx = await bootShellLike(root, { agentId: 'dave', idleTimeoutMs: 200 }, false);
    const opened = await ctx.browser.run('open', { url });
    expect(opened.ok).toBe(true);
    const pidBefore = pidOf(ctx);
    const login = await ctx.browser.run('login', { url });
    expect(login.output).toMatchObject({ shown: true, title: 'site' });
    expect(pidOf(ctx)).not.toBe(pidBefore); // 重拉一代
    await sleep(600);
    expect(pidAlive(pidOf(ctx)!)).toBe(true); // 交接态：空闲回收不触发
    expect(ctx.browser.running).toBe(true);
    // 已有界面时再 login 不重拉——pid 不变、页面不重新加载（window 变量还在）；
    // url 可省略沿用当前页
    const pidLogin = pidOf(ctx);
    await ctx.browser.run('eval', { js: 'window.__keep = 1' });
    const again = await ctx.browser.run('login', {});
    expect(again.output).toMatchObject({ shown: true, title: 'site' });
    expect(pidOf(ctx)).toBe(pidLogin);
    expect((await ctx.browser.run('eval', { js: 'window.__keep' })).output?.result).toBe(1);
    const back = await ctx.browser.run('background', {});
    expect(back.output?.background).toBe(true);
    expect((back.output!.restored as Array<{ url: string }>)[0]!.url).toContain('site.html');
    expect(fs.existsSync(loginProfileDir(path.join(root, 'browser-profile'), 'dave'))).toBe(true);
    // 回后台后空闲回收恢复生效（idleTimeoutMs=200）：轮询到落定，不拿固定 sleep 与计时器赛跑
    await waitUntil(() => !ctx.browser.running, '回后台后空闲回收', 5_000);
  }, 120_000);


  // login 省略 url 且当前会话尚无页面 → 如实报错（不拉起浏览器）
  it('login 无 url 且无当前页：fail-loud 不拉起', async () => {
    const root = tmpRoot();
    const ctx = await bootShellLike(root, { agentId: 'erin' });
    await expect(ctx.browser.run('login', {})).rejects.toThrow(/login 需要 url/);
    expect(pidOf(ctx)).toBeUndefined();
  });

  // 起始页接管——launch 拉起的浏览器自带 about:blank 起始页，boot 末接管为预备页，
  // 首个会话页消费它而非再 createTarget：open 后 page target 只有会话页；
  // login 重拉的新一代同样（有界面窗口不多一个空白页签）
  it.skipIf(!headfulAvailable)('起始页接管：open 与 login 重拉后 page target 都只有会话页', async () => {
    const root = tmpRoot();
    const page = path.join(root, 'site.html');
    fs.writeFileSync(page, '<!doctype html><html><head><title>site</title></head><body><h1>Site</h1></body></html>');
    const url = pathToFileURL(page).href;
    const ctx = await bootShellLike(root, { agentId: 'frank' });
    expect((await ctx.browser.run('open', { url })).ok).toBe(true);
    const urls = async () => ((await ctx.browser.run('tabs', {})).output!.tabs as Array<{ url: string }>).map((t) => t.url);
    expect(await urls()).toEqual([expect.stringContaining('site.html')]);
    const login = await ctx.browser.run('login', { url });
    expect(login.output).toMatchObject({ shown: true, title: 'site' });
    expect(await urls()).toHaveLength(1);
    await closeAndWait(ctx);
  }, 120_000);

  it('endpoint 模式：外接浏览器在 close 后仍存活——只拥有连接', async () => {
    const root = tmpRoot();
    const extDir = path.join(tmpRoot(), 'ext-profile');
    const ext = await launchBrowser({ userDataDir: extDir, bootTimeoutMs: 20_000 });
    const probeClient = await CdpClient.connect(ext.webSocketDebuggerUrl, { connectTimeoutMs: 10_000 });
    const extPid = await browserPidOf(probeClient);
    probeClient.close();
    expect(extPid).toBeDefined();
    browserPids.add(extPid!);

    const ctx = await bootShellLike(root, { mode: 'endpoint', cdpEndpoint: ext.webSocketDebuggerUrl });
    const r = await ctx.browser.run('eval', { js: '5*5' });
    expect(r.ok).toBe(true);
    expect(r.output?.result).toBe(25);
    expect(pidOf(ctx)).toBeUndefined(); // 外接：不认领进程
    await ctx.browser.run('close', {});
    await sleep(800);
    expect(pidAlive(extPid!)).toBe(true); // 外接浏览器不是我们的——没被关掉

    // 用例收尾：关掉外接浏览器 + 删它的 profile
    const fin = await CdpClient.connect(ext.webSocketDebuggerUrl, { connectTimeoutMs: 5_000 });
    await closeBrowserSettled(fin, { pid: extPid, profileDir: extDir });
    await removeProfileSettled(extDir, 5_000);
  }, 90_000);
});
