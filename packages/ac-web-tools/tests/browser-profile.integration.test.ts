// ============================================================
// ac-web-tools browser profile 隔离（cr-1707 / ISSUE-47）集成行为锁——
// 真实浏览器、同一数据根、另一个「壳」（browser-holder 子进程）在役：
//   · 对方浏览器持有自己的 profile 时本壳照常 boot——互不删除，对方
//     退出不影响本壳，收尾后家目录无残留；
//   · 对方硬死留下的孤儿浏览器 + profile 目录，被本壳下一次 boot 回收。
// 无 Chromium 系浏览器的环境（CI 无头 runner）整件跳过。
// ============================================================
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { Context, type Fiber } from '@agentchat/cordis';
import { CdpClient, launchBrowser } from 'ac-cdp-core';
import * as webToolsRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tmps: string[] = [];
const booted: Array<{ fibers: Fiber[]; home: string }> = [];
const holders: ChildProcess[] = [];
/** 兜底清理用：本文件经手过的浏览器 pid（用例中途失败时由 afterEach 树杀） */
const browserPids = new Set<number>();

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-webtools-profile-'));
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

/** 数据根下现存的 profile 专属目录名（p-<pid>-<序号>） */
function profileHomes(dataRoot: string): string[] {
  try {
    return fs.readdirSync(path.join(dataRoot, 'browser-profile')).filter((n) => /^p-\d+-\d+$/.test(n));
  } catch {
    return [];
  }
}

async function waitUntil(pred: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('等待超时：' + what);
    await sleep(100);
  }
}

/** 装配一个「壳」：独立的行树（webToolsRow 的 browser 服务随之实例化） */
async function bootShellLike(dataRoot: string): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [webToolsRow, { dataRoot }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts)); // 同 browser-gate.test.ts 的行装配写法
  }
  await Promise.all(fibers);
  booted.push({ fibers, home: dataRoot });
  return ctx;
}

/** 起另一个「壳」：在自己的专属目录下拉起浏览器并常驻 */
async function startHolder(dataRoot: string): Promise<{ child: ChildProcess; browserPid: number; homeName: string }> {
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, 'support/browser-holder.mjs')], {
    env: { ...process.env, HOLDER_HOME: dataRoot },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  holders.push(child);
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => { stderr += d.toString(); });
  const first = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('holder 40s 未就绪：' + (buf + stderr).slice(0, 300))), 40_000);
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      const i = buf.indexOf('\n');
      if (i >= 0) { clearTimeout(timer); resolve(buf.slice(0, i)); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('holder 提前退出 code=' + code + '：' + (buf + stderr).slice(0, 300))); });
  });
  const info = JSON.parse(first) as { pid: number; home: string };
  browserPids.add(info.pid);
  return { child, browserPid: info.pid, homeName: info.home };
}

afterEach(async () => {
  // 先优雅收面（行卸载 → teardown：Browser.close + 删自己的目录），等家目录
  // 清空再强杀兜底——profile 句柄未释放时 rmSync 会 EPERM
  for (const { fibers, home } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
    try { await waitUntil(() => profileHomes(home).length === 0, 'profile 目录清空', 10_000); } catch { /* 兜底强杀 */ }
  }
  for (const h of holders.splice(0)) if (h.exitCode === null) h.kill();
  await sleep(500);
  for (const pid of browserPids) if (pidAlive(pid)) killPid(pid);
  browserPids.clear();
  await sleep(500);
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 90_000);

afterAll(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

// 可用性探测（顶层一次性）：拉不起浏览器（未安装 / CI runner）→ 整件跳过
let browserAvailable = false;
try {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-webtools-probe-'));
  tmps.push(probe);
  const launched = await launchBrowser({ userDataDir: path.join(probe, 'p'), bootTimeoutMs: 20_000 });
  const client = await CdpClient.connect(launched.webSocketDebuggerUrl, { connectTimeoutMs: 10_000 });
  await client.send('Browser.close', {}, undefined, 3_000).catch(() => undefined);
  client.close();
  browserAvailable = true;
} catch {
  browserAvailable = false;
}

describe.skipIf(!browserAvailable)('browser profile 隔离（cr-1707 / ISSUE-47）', () => {
  it('另一壳的浏览器在役时本壳 boot：互不删除，对方退出不影响本壳，收尾无残留', async () => {
    const root = tmpRoot();
    const holder = await startHolder(root);
    const ctx = await bootShellLike(root);

    const r = await ctx.browser.run('tabs', {});
    expect(r.ok).toBe(true);
    // 两个专属目录并存：对方的 + 本壳这一代的
    const homes = profileHomes(root);
    expect(homes).toHaveLength(2);
    expect(homes).toContain(holder.homeName);
    expect(homes.filter((n) => n !== holder.homeName)).toEqual([expect.stringMatching(/^p-\d+-\d+$/)]);
    expect(pidAlive(holder.browserPid)).toBe(true); // 对方的浏览器没被本壳关掉

    holder.child.stdin!.write('exit\n'); // 对方优雅退出：只收它自己的目录
    await new Promise<void>((resolve) => holder.child.once('exit', () => resolve()));
    await waitUntil(() => !profileHomes(root).includes(holder.homeName), '对方目录回收');
    expect(ctx.browser.running).toBe(true);
    const still = await ctx.browser.run('eval', { js: '6*7' });
    expect(still.ok).toBe(true);
    expect(still.output?.result).toBe(42);

    await ctx.browser.run('close', {});
    await waitUntil(() => profileHomes(root).length === 0, '家目录清空');
  }, 90_000);

  it('另一壳硬死留下的孤儿浏览器与 profile 目录 → 本壳 boot 时回收', async () => {
    const root = tmpRoot();
    const holder = await startHolder(root);
    holder.child.kill(); // 硬死：不走 teardown
    await new Promise<void>((resolve) => holder.child.once('exit', () => resolve()));
    await sleep(1500);
    expect(pidAlive(holder.browserPid)).toBe(true); // 浏览器成孤儿：持有者已死，自己不退

    const ctx = await bootShellLike(root);
    const r = await ctx.browser.run('tabs', {});
    expect(r.ok).toBe(true);
    await waitUntil(() => !pidAlive(holder.browserPid), '孤儿浏览器被优雅关', 5_000);
    expect(profileHomes(root).includes(holder.homeName)).toBe(false);
    expect(profileHomes(root)).toHaveLength(1); // 只剩本壳这一代

    await ctx.browser.run('close', {});
    await waitUntil(() => profileHomes(root).length === 0, '家目录清空');
  }, 90_000);
});
