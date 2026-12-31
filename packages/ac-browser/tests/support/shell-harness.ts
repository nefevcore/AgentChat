// ============================================================
// ac-browser/tests/support/shell-harness.ts —— 真实浏览器集成件共用
// 支撑（browser-profile / browser-open-file 两件）：浏览器可用性探测、
// profile 目录观察、轮询等待。行装配（bootShellLike）绑定各文件自己的清理
// 登记，仍住各测试文件。仅测试支撑，不入装载面。
// ============================================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CdpClient, browserPidOf, closeBrowserSettled, launchBrowser, removeProfileSettled } from 'ac-cdp-core';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 有界面（headful）用例可用性（cr-2247）：Linux 无显示器时 Chrome 有界面拉起即退
 * （code=1）——GitHub runner 正是「有 /usr/bin/google-chrome、无 DISPLAY」的形态，
 * probeBrowser 的 headless 探针在那里照样通过，只有有界面用例会炸。win32 / darwin
 * 桌面恒有显示服务，不设门。
 */
export const headfulAvailable: boolean =
  process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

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
 * 文件收尾清理。探测自己的浏览器当场收干净（关闭协议 + 删 profile）：把还
 * 活着的浏览器留给用例收尾去 rmSync 即 EPERM（Edge 159 收
 * Browser.close 后主进程滞留约 14.5s，滞留期内目录删不掉）。
 */
export async function probeBrowser(tmps: string[]): Promise<boolean> {
  try {
    const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-probe-'));
    tmps.push(probe);
    const profileDir = path.join(probe, 'p');
    const launched = await launchBrowser({ userDataDir: profileDir, bootTimeoutMs: 20_000 });
    const client = await CdpClient.connect(launched.webSocketDebuggerUrl, { connectTimeoutMs: 10_000 });
    await closeBrowserSettled(client, { pid: await browserPidOf(client), profileDir });
    await removeProfileSettled(profileDir, 5_000);
    return true;
  } catch {
    return false;
  }
}
