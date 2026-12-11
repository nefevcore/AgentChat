// ============================================================
// ac-cdp-core 启动探活（cr-1708）行为锁：/json/version 走 node:http。
// 调试口由 OS 随机分配，恰落 Fetch 规范的禁用端口（如 6666）时全局 fetch
// 恒报 bad port——浏览器已就绪却被判启动超时（2026-12-11 集成测试现场：
// Edge 正常监听 127.0.0.1:6666，fetch failed / cause: bad port）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getJsonVersion } from '../src/launch.ts';

const servers: http.Server[] = [];

async function serve(port: number, handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

const json = (status: number, body: unknown): http.RequestListener => (_req, res) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

describe('getJsonVersion（cr-1708：探活走 node:http，不受 Fetch 禁用端口限制）', () => {
  it('禁用端口（6666）上照常取到应答——同一端口全局 fetch 恒报 bad port', async (ctx) => {
    const url = { Browser: 'x', webSocketDebuggerUrl: 'ws://127.0.0.1:6666/devtools/browser/abc' };
    try {
      await serve(6666, json(200, url));
    } catch {
      ctx.skip(); // 6666 被本机其他程序占用——本用例无话可说
      return;
    }
    // 前提自证（否则本用例锁不住任何东西）：fetch 对禁用端口直接拒绝。
    // 若某天此断言变红 = Node 放宽了禁用端口，cr-1708 的前提随之消失。
    let fetchError = '';
    try {
      await fetch('http://127.0.0.1:6666/json/version');
    } catch (err) {
      fetchError = String((err as { cause?: { message?: string } }).cause?.message ?? err);
    }
    expect(fetchError).toContain('bad port');
    expect(await getJsonVersion(6666, 2_000)).toEqual(url);
  });

  it('非 200 应答与不应答（超时）如实拒绝', async () => {
    const p503 = await serve(0, json(503, {}));
    await expect(getJsonVersion(p503, 2_000)).rejects.toThrow(/HTTP 503/);
    const pHang = await serve(0, () => undefined); // 收下连接、永不应答
    await expect(getJsonVersion(pHang, 300)).rejects.toThrow(/超时/);
  });
});
