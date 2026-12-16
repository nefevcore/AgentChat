// ============================================================
// ac-cdp-core launchBrowser reuse（cr-1798）集成行为锁——真实浏览器：
//   · 同目录在役浏览器 → 直连复用（child null、同一 ws endpoint），不 spawn；
//   · 浏览器关闭后 reuse → 重新 spawn（child 非 null）；
//   · 硬退遗留的 DevToolsActivePort（指向无人监听的端口）不卡探活。
// 无 Chromium 系浏览器的环境（CI 无头 runner）整件跳过。
// ============================================================
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CdpClient } from '../src/client.ts';
import { browserPidOf, closeBrowserSettled, launchBrowser, removeProfileSettled } from '../src/launch.ts';

const tmps: string[] = [];
const dirs: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cdp-reuse-'));
  tmps.push(dir);
  return dir;
}

/** 关掉 dir 上的在役浏览器并删目录（用例收尾 / 阶段切换） */
async function retire(dir: string, wsUrl: string): Promise<void> {
  const client = await CdpClient.connect(wsUrl, { connectTimeoutMs: 5_000 });
  await closeBrowserSettled(client, { pid: await browserPidOf(client), profileDir: dir });
  await removeProfileSettled(dir, 5_000);
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeProfileSettled(dir, 5_000);
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 60_000);
afterAll(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
}, 30_000);

const browserAvailable = await (async () => {
  try {
    const probe = tmpRoot();
    const dir = path.join(probe, 'p');
    const launched = await launchBrowser({ userDataDir: dir, bootTimeoutMs: 20_000 });
    await retire(dir, launched.webSocketDebuggerUrl);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!browserAvailable)('launchBrowser reuse（cr-1798：在役即复用）', () => {
  it('在役 → 直连不 spawn；关闭后 → 重新 spawn；陈旧端口文件不卡探活', async () => {
    const dir = path.join(tmpRoot(), 'login-x');
    dirs.push(dir);
    const first = await launchBrowser({ userDataDir: dir, bootTimeoutMs: 20_000 });
    expect(first.child).not.toBeNull();

    const reused = await launchBrowser({ userDataDir: dir, reuse: true, bootTimeoutMs: 20_000 });
    expect(reused.child).toBeNull();
    expect(reused.webSocketDebuggerUrl).toBe(first.webSocketDebuggerUrl);
    await retire(dir, first.webSocketDebuggerUrl);
    expect(fs.existsSync(dir)).toBe(false);

    // 硬退遗留：端口文件指向无人监听的端口——reuse 探测失败后清文件再 spawn
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), '1\n/devtools/browser/dead\n');
    const fresh = await launchBrowser({ userDataDir: dir, reuse: true, bootTimeoutMs: 20_000 });
    expect(fresh.child).not.toBeNull();
    expect(new URL(fresh.webSocketDebuggerUrl).pathname).not.toBe('/devtools/browser/dead');
    await retire(dir, fresh.webSocketDebuggerUrl);
  }, 120_000);
});
