// ============================================================
// ac-browser/tests/support/shell-harness.ts —— 真实浏览器集成件共用
// 支撑（browser-profile / browser-open-file 两件）：浏览器可用性探测、
// profile 目录观察、轮询等待。行装配（bootShellLike）绑定各文件自己的清理
// 登记，仍住各测试文件。仅测试支撑，不入装载面。
// ============================================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CdpClient, launchBrowser } from 'ac-cdp-core';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 数据根下现存的 profile 专属目录名（p-<pid>-<序号>） */
export function profileHomes(dataRoot: string): string[] {
  try {
    return fs.readdirSync(path.join(dataRoot, 'browser-profile')).filter((n) => /^p-\d+-\d+$/.test(n));
  } catch {
    return [];
  }
}

export async function waitUntil(pred: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('等待超时：' + what);
    await sleep(100);
  }
}

/**
 * 浏览器可用性探测（调用方文件顶层一次性）：拉不起浏览器（未安装 / CI
 * runner）→ false，调用方据此整件跳过。探测用的临时根登记进 tmps，随
 * 文件收尾清理。
 */
export async function probeBrowser(tmps: string[]): Promise<boolean> {
  try {
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-probe-'));
    tmps.push(probe);
    const launched = await launchBrowser({ userDataDir: path.join(probe, 'p'), bootTimeoutMs: 20_000 });
    const client = await CdpClient.connect(launched.webSocketDebuggerUrl, { connectTimeoutMs: 10_000 });
    await client.send('Browser.close', {}, undefined, 3_000).catch(() => undefined);
    client.close();
    return true;
  } catch {
    return false;
  }
}
