// ============================================================
// ac-computer-use：执行器 fork 选项锁（cr-2185）
//   · windowsHide:true —— 壳由宿主 detached 拉起无控制台，缺此选项 robotjs
//     子进程（node，控制台子系统）首调即弹一个可见控制台窗口
// ============================================================
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import { fork, type ForkOptions } from 'node:child_process';
import { RobotExecutor } from '../src/executor.ts';

vi.mock('node:child_process', { spy: true });

const HOST = path.resolve(import.meta.dirname, 'support/fake-host.mjs');
const silent = { warn: () => {} };

afterEach(() => {
  vi.mocked(fork).mockClear();
});

describe('RobotExecutor spawn 选项', () => {
  it('fork 带 windowsHide:true（壳 detached 无控制台 → 不弹窗）', async () => {
    const e = new RobotExecutor({ hostScript: HOST, logger: silent });
    try {
      await e.call({ action: 'screen' });
      const opts = vi.mocked(fork).mock.calls.at(-1)?.[2] as (ForkOptions & { windowsHide?: boolean }) | undefined;
      expect(opts?.windowsHide).toBe(true);
      expect(opts?.stdio).toEqual(['ignore', 'ignore', 'pipe', 'ipc']);
    } finally {
      await e.dispose();
    }
  });
});
