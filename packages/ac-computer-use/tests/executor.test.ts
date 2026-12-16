// ============================================================
// ac-computer-use：执行器 RPC 行为锁（cr-1791，假宿主走真 fork/IPC）
//   · 惰性启动 + hello 握手 + 请求配对
//   · 子进程崩溃 → 在途拒绝、下次调用重新拉起
//   · 调用超时 / 后端不可用 → 可读错误
//   · dispose 杀子进程
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as path from 'node:path';
import { RobotExecutor } from '../src/executor.ts';

const HOST = path.resolve(import.meta.dirname, 'support/fake-host.mjs');
const silent = { warn: () => {} };
const executors: RobotExecutor[] = [];
function make(options: Record<string, unknown> = {}): RobotExecutor {
  const e = new RobotExecutor({ hostScript: HOST, logger: silent, ...options });
  executors.push(e);
  return e;
}

afterEach(async () => {
  delete process.env.FAKE_HOST_MODE;
  for (const e of executors.splice(0)) await e.dispose();
});

describe('RobotExecutor（fork IPC）', () => {
  it('惰性启动 + 握手 + 调用配对', async () => {
    const e = make();
    expect(e.pid).toBeUndefined();
    const r = await e.call({ action: 'screen' });
    expect(r.width).toBe(2000);
    expect(r.height).toBe(1000);
    expect(typeof r.pid).toBe('number');
    expect(e.pid).toBe(r.pid);
    const echo = await e.call({ action: 'left_click', point: { x: 1, y: 2 } });
    expect(echo.echo).toEqual({ action: 'left_click', point: { x: 1, y: 2 } });
    // 并发调用各自配对
    const many = await Promise.all([1, 2, 3].map((i) => e.call({ action: 'type', text: 't' + i })));
    expect(many.map((m) => (m.echo as { text: string }).text)).toEqual(['t1', 't2', 't3']);
  });

  it('子进程崩溃：在途请求拒绝，下次调用重新拉起新进程', async () => {
    const e = make();
    const first = await e.call({ action: 'screen' });
    await expect(e.call({ action: 'crash' })).rejects.toThrow(/执行器进程已退出（code=3/);
    const second = await e.call({ action: 'screen' });
    expect(second.pid).not.toBe(first.pid);
  });

  it('调用超时 → 可读错误（宿主继续存活）', async () => {
    const e = make({ callTimeoutMs: 200 });
    await expect(e.call({ action: 'slow', ms: 5000 })).rejects.toThrow(/超时/);
    expect((await e.call({ action: 'screen' })).width).toBe(2000);
  });

  it('后端不可用：hello ok:false → 可读错误，再次调用同样报错', async () => {
    process.env.FAKE_HOST_MODE = 'unavailable';
    const e = make();
    await expect(e.call({ action: 'screen' })).rejects.toThrow(/桌面执行器不可用/);
    await expect(e.call({ action: 'screen' })).rejects.toThrow(/桌面执行器不可用/);
  });

  it('dispose 杀子进程（幂等）', async () => {
    const e = make();
    const { pid } = (await e.call({ action: 'screen' })) as { pid: number };
    await e.dispose();
    await e.dispose();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(e.pid).toBeUndefined();
  });
});
