// ============================================================
// 后台任务跨壳重启存活（cr-1977）集成：真壳子进程起后台任务 → holder
// process.exit（executor 退出钩子路径）→ 进程仍活 → 新壳 rehydrate 重登记
// → 结束哨兵 → settled + 完成通知回投原会话 → 持久文件删盘。
// 覆盖四形态：① 进程活续接 ② 壳重启窗口内已结束（首测立即 settle）
// ③ 超时 handoff（管道支撑）仍被钩子杀 → 续接报退出码未知 ④ 退出钩子
// 直驱：后台条目不杀、前台条目仍杀、泄漏清单补刀照旧。
// ============================================================
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as jobsRow from 'ac-jobs';
import type { JobSnapshot } from 'ac-jobs';
import * as shellRow from '../src/index.ts';
import { isProcessAlive, killProcessTree } from '../src/process.ts';
import { killChildrenOnExit, noteUnconfirmedKill } from '../src/executor.ts';
import { CMD_TOOL, SLEEP_30, boot, exec, tmpRoot } from './helpers.ts';

type Delivered = { agent: string; message: string; options: Record<string, unknown> };

/** 假 conversation（wakeup 软依赖消费面——只需 deliver 形状）：记录通知回投 */
class FakeConversationService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'conversation');
  }
  deliver(agent: string, message: string, options: Record<string, unknown> = {}): Promise<unknown> {
    delivered.push({ agent, message, options });
    return Promise.resolve({ kind: 'run' });
  }
}

interface HolderInfo {
  jobId: string;
  pid: number;
  logFile: string;
  kind: 'background' | 'handoff';
}

const holders: ChildProcess[] = [];
const booted: { ctx: Context; fibers: Fiber[] }[] = [];
const survivorPids = new Set<number>();
let delivered: Delivered[] = [];

const sleepThen = (seconds: number, marker: string): string =>
  process.platform === 'win32' ? `Start-Sleep -Seconds ${seconds}; echo ${marker}` : `sleep ${seconds}; echo ${marker}`;

const jobsDirOf = (home: string): string => path.join(home, 'agents', 'holder', 'jobs');

/** 起「上一世壳」：首行 JSON 就绪后它自行 process.exit（退出钩子路径）——等它退净再返回 */
async function startHolder(home: string, command: string, mode: 'background' | 'handoff' = 'background'): Promise<HolderInfo> {
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, 'support/bg-job-holder.mjs'), command, mode], {
    env: { ...process.env, HOLDER_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  holders.push(child);
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const first = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('holder 40s 未就绪：' + (buf + stderr).slice(0, 400))), 40_000);
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      const i = buf.indexOf('\n');
      if (i >= 0) {
        clearTimeout(timer);
        resolve(buf.slice(0, i));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('holder 提前退出 code=' + code + '：' + (buf + stderr).slice(0, 400)));
    });
  });
  if (child.exitCode === null) await new Promise((r) => child.once('exit', r));
  const info = JSON.parse(first) as HolderInfo;
  survivorPids.add(info.pid);
  return info;
}

/** 新壳：同一持久目录（rehydrate 真相源）+ 假 conversation（通知回投记录） */
async function bootNewShell(home: string): Promise<Context> {
  delivered = [];
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [FakeConversationService, undefined],
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [jobsRow, { persist: jobsRow.fileJobPersist(jobsDirOf(home)) }],
    [shellRow, { workdir: home, logDir: path.join(home, 'rt-tmp') }],
  ];
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

async function waitFor(cond: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('waitFor 超时 ' + ms + 'ms');
}

/** kill 后台 job 并等终态（afterEach 删 tmp 目录前收口，防 EPERM） */
async function killAndWait(ctx: Context, jobId: string): Promise<void> {
  ctx.jobs.kill(jobId);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const j = ctx.jobs.get(jobId);
    if (j.status !== 'running' && j.status !== 'stopping') return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const h of holders.splice(0)) if (h.exitCode === null) h.kill();
  for (const pid of survivorPids) if (isProcessAlive(pid)) killProcessTree(pid);
  survivorPids.clear();
});

describe(`ac-shell-tools ${CMD_TOOL} 后台任务跨壳重启存活（cr-1977）`, () => {
  it('壳退（exit 钩子路径）→ 后台进程存活 → 新壳 rehydrate 以原 id 重登记 → 哨兵 → settled 真实退出码 + 通知回投原会话 → 持久文件删盘 → 计数器接续', async () => {
    const home = tmpRoot();
    const info = await startHolder(home, sleepThen(4, 'survived-reattach'));
    expect(info.kind).toBe('background');
    expect(isProcessAlive(info.pid)).toBe(true); // 退出钩子豁免：holder 已退，子进程仍活
    const persisted = JSON.parse(fs.readFileSync(path.join(jobsDirOf(home), info.jobId + '.json'), 'utf-8')) as JobSnapshot;
    expect(persisted).toMatchObject({ id: info.jobId, status: 'running', ownerAgentId: 'holder', conversationId: 'holder~user' });

    const ctx = await bootNewShell(home);
    const settled: JobSnapshot[] = [];
    ctx.on('job/settled', (j) => settled.push(j));
    const job = ctx.jobs.get(info.jobId, 'holder'); // 首次服务访问 → rehydrate
    expect(job).toMatchObject({
      id: info.jobId,
      status: 'running',
      startedAt: persisted.startedAt, // 原 startedAt
      label: 'holder bg',
      conversationId: 'holder~user',
      meta: { pid: info.pid, logFile: info.logFile },
    });
    expect(delivered).toHaveLength(0); // 续接中不通知

    await waitFor(() => settled.length >= 1, 20_000);
    expect(settled[0]).toMatchObject({ id: info.jobId, status: 'completed', detail: 'exit code: 0', conversationId: 'holder~user' });
    expect(String(settled[0].meta?.output)).toContain('survived-reattach');
    expect(String(settled[0].meta?.output)).not.toContain('__AC_JOB_END__'); // 哨兵不进输出预览
    await waitFor(() => delivered.length >= 1, 5_000);
    expect(delivered[0]).toMatchObject({ agent: 'holder', options: { origin: 'job', conversationId: 'holder~user' } });
    expect(delivered[0].message).toContain(info.jobId);
    expect(fs.existsSync(path.join(jobsDirOf(home), info.jobId + '.json'))).toBe(false); // settle 删盘

    // 计数器种子：holder 里是 pwsh-1 → 新壳首条后台任务 pwsh-2（不撞号）
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: 'echo seed-check', background: true }, agentId: 'holder' });
    expect(r.output.job_id).toBe(CMD_TOOL + '-2');
    await killAndWait(ctx, r.output.job_id);
  }, 60_000);

  it('壳重启窗口内已结束的任务：rehydrate 首测立即 settle（不等轮询周期），退出码取自哨兵', async () => {
    const home = tmpRoot();
    const info = await startHolder(home, 'echo finished-in-window');
    await waitFor(() => !isProcessAlive(info.pid), 15_000); // holder 退后任务自行跑完
    const ctx = await bootNewShell(home);
    const settled: JobSnapshot[] = [];
    ctx.on('job/settled', (j) => settled.push(j));
    ctx.jobs.list('holder'); // 触发 rehydrate
    await waitFor(() => settled.length >= 1, 5_000);
    expect(settled[0]).toMatchObject({ id: info.jobId, status: 'completed', detail: 'exit code: 0' });
    expect(String(settled[0].meta?.output)).toContain('finished-in-window');
    await waitFor(() => delivered.length >= 1, 5_000);
    expect(delivered[0].message).toContain(info.jobId);
  }, 60_000);

  it('超时 handoff（管道支撑）维持现状：退出钩子仍杀 → 续接时 pid 死无哨兵 → failed「退出码未知」+ 通知', async () => {
    const home = tmpRoot();
    const info = await startHolder(home, sleepThen(20, 'never'), 'handoff');
    expect(info.kind).toBe('handoff');
    await waitFor(() => !isProcessAlive(info.pid), 10_000); // 钩子补刀（管道支撑不豁免）
    const ctx = await bootNewShell(home);
    const settled: JobSnapshot[] = [];
    ctx.on('job/settled', (j) => settled.push(j));
    ctx.jobs.list('holder');
    await waitFor(() => settled.length >= 1, 5_000);
    expect(settled[0]).toMatchObject({ id: info.jobId, status: 'failed' });
    expect(settled[0].detail).toMatch(/退出码未知/);
    await waitFor(() => delivered.length >= 1, 5_000);
    expect(delivered[0].options).toMatchObject({ origin: 'job', conversationId: 'holder~user' });
  }, 60_000);

  it('退出钩子直驱（killChildrenOnExit）：后台条目不杀；前台条目仍杀；泄漏清单里的后台条目补刀照旧', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bg = await exec(ctx, { name: CMD_TOOL, args: { command: SLEEP_30, background: true } });
      const bgPid = bg.output.pid as number;
      survivorPids.add(bgPid);
      const jobId = bg.output.job_id as string;
      // 前台：timeout 0 = 不限时（挂在 close 上）；handoff 同为非 background 条目
      const fgPromise = exec(ctx, { name: CMD_TOOL, args: { command: SLEEP_30, timeout: 0 } });
      await new Promise((r) => setTimeout(r, 600)); // 等前台 spawn 就位
      killChildrenOnExit();
      const fg = await Promise.race([fgPromise, new Promise((r) => setTimeout(() => r('timeout'), 8000))]);
      expect(fg).not.toBe('timeout'); // 前台进程被补刀 → close 收束
      expect(String((fg as { output: { exit_code: number } }).output.exit_code)).not.toBe('0');
      expect(isProcessAlive(bgPid)).toBe(true); // 后台豁免
      expect(ctx.jobs.get(jobId).status).toBe('running');
      // 泄漏清单：用户 kill 过没死 = 泄漏 → 补刀
      noteUnconfirmedKill(bgPid, 'leaked bg');
      killChildrenOnExit();
      await waitFor(() => !isProcessAlive(bgPid), 8000);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('补刀子进程 pid=' + bgPid))).toBe(true);
      await waitFor(() => ctx.jobs.get(jobId).status !== 'running', 8000);
    } finally {
      warn.mockRestore();
    }
  }, 30000);
});
