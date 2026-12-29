// ============================================================
// monitor-restart.test.ts —— monitor/restart 数据面
// 覆盖：host graceful（注入 defer）、system 拒绝、活壳新协议（probe capRestart → restart 帧）、
// 旧壳兜底（shutdown → 等锁释放 → ensureAgent）、死态拉起、熔断/路径校验、
// RPC 注册。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import {
  registerMonitorFace, resetMonitorFaceStateForTests, restartMonitorTarget, type MonitorRestartResult,
} from '../src/monitor-face.ts';

const ROOT = path.resolve('sandbox/test-monitor-restart-' + process.pid);
const DATA_ROOT = path.join(ROOT, 'data');
const NOW = Date.now();

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf-8');
}

function writeLock(agentId: string, pid: number, bootId = 'boot-' + agentId): void {
  write(path.join(DATA_ROOT, 'agents', agentId, 'activation.lock'), JSON.stringify({
    pid, bootId,
    acquiredAt: new Date(NOW - 60_000).toISOString(),
    transportHint: 'pipe://' + agentId,
  }));
}

function seed(): void {
  fs.rmSync(ROOT, { recursive: true, force: true });
  writeLock('alpha', process.pid);
  writeLock('stale', 999_999);
}

const stubCtx = { get: () => undefined } as unknown as Context;

beforeEach(() => {
  resetMonitorFaceStateForTests();
  seed();
});

afterEach(() => {
  resetMonitorFaceStateForTests();
});

describe('restartMonitorTarget', () => {
  it('host：注入 defer 触发 requestHostRestart → graceful-restart；缺钩子 fail-loud', async () => {
    let fired = 0;
    const res = await restartMonitorTarget(
      { dataRoot: DATA_ROOT, requestHostRestart: () => { fired += 1; } },
      'host',
      { defer: (fn) => fn() },
    );
    expect(res).toMatchObject({ accepted: true, target: 'host', kind: 'host', mode: 'graceful-restart' });
    expect(fired).toBe(1);
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'host')).rejects.toThrow(/宿主重启入口未接入/);
  });

  it('延迟动作失败必落日志：host 钩子抛错不吞；锁等待超时 warn 且不重拉', async () => {
    const warns: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((m: unknown) => { warns.push(String(m)); });
    try {
      const res = await restartMonitorTarget(
        { dataRoot: DATA_ROOT, requestHostRestart: () => { throw new Error('exit 钩子已拆'); } },
        'host',
        { defer: (fn) => fn() },
      );
      expect(res.accepted).toBe(true);
      expect(warns.some((w) => /宿主重启请求未触发.*exit 钩子已拆/.test(w))).toBe(true);

      const ensured: string[] = [];
      const port = { ensureAgent: async (id: string) => { ensured.push(id); return { control: async () => ({}) }; } };
      await restartMonitorTarget(
        { dataRoot: DATA_ROOT, shellPort: () => port as never },
        'shell:alpha',
        {
          frameCall: async (_h, frame) => (frame.ctrl === 'probe' ? { bootId: 'boot-alpha', pid: process.pid } : {}),
          respawnPollMs: 5,
          respawnTimeoutMs: 30,
        },
      );
      await new Promise((r) => setTimeout(r, 120));
      expect(ensured).toEqual([]);
      expect(warns.some((w) => /未释放锁.*alpha pid \d+/.test(w))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('system / 非法目标 / 路径遍历 / 不存在 Agent → fail-loud', async () => {
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'system')).rejects.toThrow(/supervisor/);
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'foo')).rejects.toThrow(/未知重启目标/);
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, '')).rejects.toThrow(/参数 target/);
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'shell:../evil')).rejects.toThrow(/路径组件/);
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'shell:.')).rejects.toThrow(/路径组件/);
    const port = { ensureAgent: async () => ({}) };
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT, shellPort: () => port as never }, 'shell:nobody'))
      .rejects.toThrow(/Agent 目录不存在/);
  });

  it('预设 Agent（__<key>__ 词形）：id 闸不拒下划线开头——活壳照走 restart 帧（cr-2173）', async () => {
    writeLock('__abap_dev__', process.pid);
    const frames: Array<Record<string, unknown>> = [];
    const res: MonitorRestartResult = await restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => ({ ensureAgent: async () => ({}) }) as never },
      'shell:__abap_dev__',
      {
        frameCall: async (_hint, frame) => {
          frames.push(frame);
          if (frame.ctrl === 'probe') return { bootId: 'boot-__abap_dev__', pid: process.pid, capRestart: true };
          return {};
        },
      },
    );
    expect(res).toMatchObject({ accepted: true, target: 'shell:__abap_dev__', kind: 'shell', mode: 'graceful-restart' });
    expect(frames.map((f) => f.ctrl)).toEqual(['probe', 'restart']);
  });

  it('活壳（新协议）：probe capRestart → restart 帧；不动 ensureAgent', async () => {
    const frames: Array<Record<string, unknown>> = [];
    const ensured: string[] = [];
    const port = { ensureAgent: async (id: string) => { ensured.push(id); return { control: async () => ({}) }; } };
    const res: MonitorRestartResult = await restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => port as never },
      'shell:alpha',
      {
        frameCall: async (_hint, frame) => {
          frames.push(frame);
          if (frame.ctrl === 'probe') return { bootId: 'boot-alpha', pid: process.pid, capRestart: true };
          if (frame.ctrl === 'restart') return { accepted: true };
          return {};
        },
      },
    );
    expect(res).toMatchObject({ accepted: true, target: 'shell:alpha', kind: 'shell', mode: 'graceful-restart' });
    expect(frames.map((f) => f.ctrl)).toEqual(['probe', 'restart']);
    expect(ensured).toEqual([]);
  });

  it('活壳（旧壳兜底）：无 capRestart → shutdown 帧 → 锁释放后 ensureAgent 重拉', async () => {
    const frames: string[] = [];
    const ensured: string[] = [];
    const port = { ensureAgent: async (id: string) => { ensured.push(id); return { control: async () => ({}) }; } };
    const lockFile = path.join(DATA_ROOT, 'agents', 'alpha', 'activation.lock');
    const res = await restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => port as never },
      'shell:alpha',
      {
        frameCall: async (_hint, frame) => {
          frames.push(String(frame.ctrl));
          if (frame.ctrl === 'probe') return { bootId: 'boot-alpha', pid: process.pid };
          if (frame.ctrl === 'system') {
            fs.rmSync(lockFile, { force: true }); // 模拟壳退出释放锁
            return { shutdown: true };
          }
          return {};
        },
        respawnPollMs: 5,
        respawnTimeoutMs: 200,
      },
    );
    expect(res).toMatchObject({ accepted: true, kind: 'shell', mode: 'shutdown-respawn' });
    expect(frames).toEqual(['probe', 'system']);
    await new Promise((r) => setTimeout(r, 50));
    expect(ensured).toEqual(['alpha']);
  });

  it('锁残留（死态）：直接 ensureAgent 拉起；熔断态原样报错', async () => {
    const ensured: string[] = [];
    const port = { ensureAgent: async (id: string) => { ensured.push(id); return { control: async () => ({}) }; } };
    const res = await restartMonitorTarget({ dataRoot: DATA_ROOT, shellPort: () => port as never }, 'shell:stale');
    expect(res).toMatchObject({ accepted: true, kind: 'shell', mode: 'start' });
    expect(ensured).toEqual(['stale']);

    const brokenPort = { ensureAgent: async () => { throw new Error('壳已熔断（stale）——宿主重启入口解，不自动重拉'); } };
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT, shellPort: () => brokenPort as never }, 'shell:stale'))
      .rejects.toThrow(/壳拉起失败：壳已熔断/);
    // 无编排面
    await expect(restartMonitorTarget({ dataRoot: DATA_ROOT }, 'shell:stale'))
      .rejects.toThrow(/壳编排面缺席/);
  });

  it('探针不可达 / bootId 失配 / 重启帧错误 → 可读报错', async () => {
    const port = { ensureAgent: async () => ({ control: async () => ({}) }) };
    await expect(restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => port as never },
      'shell:alpha',
      { frameCall: async () => { throw new Error('connect ENOENT'); } },
    )).rejects.toThrow(/壳控制通道不可达.*connect ENOENT/);

    await expect(restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => port as never },
      'shell:alpha',
      { frameCall: async () => ({ bootId: 'other', capRestart: true }) },
    )).rejects.toThrow(/bootId 不匹配/);

    await expect(restartMonitorTarget(
      { dataRoot: DATA_ROOT, shellPort: () => port as never },
      'shell:alpha',
      {
        frameCall: async (_h, frame) => {
          if (frame.ctrl === 'probe') return { bootId: 'boot-alpha', capRestart: true };
          throw new Error('会话服务缺席');
        },
      },
    )).rejects.toThrow(/重启帧失败.*会话服务缺席/);
  });

  it('RPC 注册：monitor/restart 可调', async () => {
    const handlers = new Map<string, (p: unknown) => unknown>();
    const ensured: string[] = [];
    const port = { ensureAgent: async (id: string) => { ensured.push(id); return { control: async () => ({}) }; } };
    registerMonitorFace({ registerRpc: (m, h) => { handlers.set(m, h); } }, stubCtx, {
      dataRoot: DATA_ROOT,
      shellPort: () => port as never,
    });
    expect(typeof handlers.get('monitor/restart')).toBe('function');
    const res = await handlers.get('monitor/restart')!({ target: 'shell:stale' }) as MonitorRestartResult;
    expect(res).toMatchObject({ accepted: true, mode: 'start' });
    expect(ensured).toEqual(['stale']);
    await expect(handlers.get('monitor/restart')!({}) as Promise<unknown>).rejects.toThrow(/参数 target/);
  });
});
