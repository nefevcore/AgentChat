// ============================================================
// ac-cdp-core profile 家目录生命周期（cr-1707 / ISSUE-47）行为锁：
// 每代浏览器一个专属目录；boot 前回收已无拥有者的遗留目录——拥有者仍
// 在役的不碰，孤儿浏览器经 CDP 优雅关后再删，端口已被别的浏览器复用
// 时绝不关错人。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { profileHomeDir, sweepStaleProfiles } from '../src/launch.ts';
import { FakeCdpServer } from '../src/fake-cdp.ts';

const tmps: string[] = [];
const servers: FakeCdpServer[] = [];

function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cdp-profile-'));
  tmps.push(dir);
  return dir;
}

/** 造一个遗留 profile 目录；带 active 时写端口文件（模拟浏览器仍持有） */
function legacy(root: string, name: string, active?: { port: number; browserPath: string }): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Default'), '');
  if (active) fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), active.port + '\n' + active.browserPath + '\n');
  return dir;
}

const alive = (...pids: number[]) => (pid: number) => pids.includes(pid);
const exists = (dir: string) => fs.existsSync(dir);
const methods = (s: FakeCdpServer) => s.calls.map((c) => c.method);

async function up() {
  const s = new FakeCdpServer();
  await s.listen();
  servers.push(s);
  return s;
}

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('profileHomeDir（每代专属目录）', () => {
  it('落在 <root>/p-<pid>-<序号>，同 pid 连续取号不重名', () => {
    const root = home();
    const a = profileHomeDir(root, 4242);
    const b = profileHomeDir(root, 4242);
    expect(path.dirname(a)).toBe(root);
    expect(path.basename(a)).toMatch(/^p-4242-\d+$/);
    expect(a).not.toBe(b);
  });
});

describe('sweepStaleProfiles（boot 前回收无拥有者的遗留目录）', () => {
  it('家目录不存在 → 不抛、不建', async () => {
    const root = path.join(home(), 'browser-profile');
    await sweepStaleProfiles(root, { isAlive: () => false });
    expect(exists(root)).toBe(false);
  });

  it('拥有者 pid 存活的目录与非本机制产物一律不碰；拥有者已死且无浏览器持有 → 删除', async () => {
    const root = home();
    const mine = legacy(root, 'p-4242-7');
    const dead = legacy(root, 'p-9999-3');
    const notOurs = legacy(root, 'Default');
    const oddName = legacy(root, 'p-x-1');
    const looseFile = path.join(root, 'stray');
    fs.writeFileSync(looseFile, '');
    await sweepStaleProfiles(root, { isAlive: alive(4242) });
    expect(exists(mine)).toBe(true);
    expect(exists(notOurs)).toBe(true);
    expect(exists(oddName)).toBe(true);
    expect(exists(looseFile)).toBe(true);
    expect(exists(dead)).toBe(false);
  });

  it('本进程 pid 名下的前代残留 → 回收（不受 pid 存活影响）', async () => {
    const root = home();
    const stale = legacy(root, 'p-' + process.pid + '-1');
    await sweepStaleProfiles(root, { isAlive: () => true });
    expect(exists(stale)).toBe(false);
  });

  it('孤儿浏览器（拥有者已死）→ 经 CDP 发 Browser.close 后删目录', async () => {
    const root = home();
    const s = await up();
    // 优雅关后调试端口随之关闭（浏览器退出的最小模拟）
    s.handlers.set('Browser.close', () => { setTimeout(() => void s.close(), 50); return {}; });
    const orphan = legacy(root, 'p-9999-5', { port: s.port, browserPath: '/devtools/browser/abc' });
    const logs: string[] = [];
    await sweepStaleProfiles(root, {
      isAlive: () => false,
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    });
    expect(methods(s)).toContain('Browser.close');
    expect(exists(orphan)).toBe(false);
    expect(logs.some((m) => m.includes('p-9999-5'))).toBe(true);
  });

  it('端口已被别的浏览器复用（ws 路径 ≠ 端口文件记录）→ 不连不关，残留目录照删', async () => {
    const root = home();
    const s = await up(); // 应答的 ws 路径是 /devtools/browser/abc
    const stale = legacy(root, 'p-9999-6', { port: s.port, browserPath: '/devtools/browser/other' });
    await sweepStaleProfiles(root, { isAlive: () => false });
    expect(methods(s)).not.toContain('Browser.close');
    expect(exists(stale)).toBe(false);
    expect(s.wss.clients.size).toBe(0);
  });

  it('名下 pid 存活但目录已老化：浏览器仍应答 → 不碰；无浏览器持有 → 删除', async () => {
    const root = home();
    const s = await up();
    const aged = (name: string, active?: { port: number; browserPath: string }) => {
      const dir = legacy(root, name, active);
      const past = new Date(Date.now() - 2 * 24 * 60 * 60_000);
      fs.utimesSync(dir, past, past);
      return dir;
    };
    const held = aged('p-4242-8', { port: s.port, browserPath: '/devtools/browser/abc' });
    const idle = aged('p-4242-9');
    await sweepStaleProfiles(root, { isAlive: alive(4242) });
    expect(exists(held)).toBe(true);
    expect(exists(idle)).toBe(false);
    expect(methods(s)).not.toContain('Browser.close');
  });
});
