// ============================================================
// ac-web-tools/tests/support/browser-holder.mjs —— 集成测试支撑：
// 模拟「另一个壳」的浏览器（cr-1707 / ISSUE-47）：在自己的专属 profile
// 目录 browser-profile/p-<本进程 pid>-1 下拉起浏览器并常驻。
//   · stdout 首行 JSON：{ pid: 浏览器主进程 pid, home: 目录名 }
//   · stdin 收到任意一行 → 优雅退出（Browser.close + 删自己的目录）
//   · 被父进程硬杀（child.kill）= 壳硬死：浏览器成孤儿、目录残留
// 仅测试支撑，不入装载面。
// ============================================================
import * as path from 'node:path';
import { launchBrowser, CdpClient, removeProfileSettled } from 'ac-cdp-core';

const root = process.env.HOLDER_HOME;
if (!root) throw new Error('HOLDER_HOME 未设');
const home = path.join(root, 'browser-profile', 'p-' + process.pid + '-1');
const launched = await launchBrowser({ userDataDir: home, bootTimeoutMs: 30000 });
const client = await CdpClient.connect(launched.webSocketDebuggerUrl, { connectTimeoutMs: 10000 });
const info = await client.send('SystemInfo.getProcessInfo');
const browserPid = (info.processInfo ?? []).find((p) => p.type === 'browser')?.id ?? null;
process.stdout.write(JSON.stringify({ pid: browserPid, home: path.basename(home) }) + '\n');

process.stdin.setEncoding('utf-8');
process.stdin.on('data', () => {
  process.stdin.pause();
  void (async () => {
    try { await client.send('Browser.close', {}, undefined, 3000); } catch { /* 已亡 */ }
    client.close();
    // 等浏览器退出、句柄释放后再删目录（等同线上 teardown 的落定）
    await new Promise((r) => setTimeout(r, 1500));
    await removeProfileSettled(home, 5_000);
    process.exit(0);
  })();
});
setInterval(() => {}, 1000);
