// ============================================================
// ac-jobs 持久登记与续接（cr-1977）
//
// 两层：① fileJobPersist 文件形态（一任务一文件 / tmp+rename 原子写 /
// 损坏条目跳过）；② JobsService 的 start 落盘 / settle 删盘 / reattachable
// 登记 → 首次服务访问 rehydrate（原 id 重登记 / 终态清理 / 无工厂 failed /
// 计数器种子）。rehydrate 推迟到首次访问的理由见 service.ts 文件头。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as jobsRow from '../src/index.ts';
import { fileJobPersist } from '../src/persist.ts';
import type { JobHooks, JobOutcome, JobPersist, JobSnapshot } from '../src/contract.ts';

const booted: { ctx: Context; fibers: Fiber[] }[] = [];
const tmps: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-jobs-persist-'));
  tmps.push(dir);
  return dir;
}

async function boot(options: { persist?: JobPersist } = {}) {
  const ctx = new Context();
  const fiber = ctx.plugin(jobsRow as any, options);
  await fiber;
  booted.push({ ctx, fibers: [fiber] });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 内存持久面（测试双）：与 fileJobPersist 同契约 + 记录删盘调用（闭包持有，
 *  不依赖 this——行 options 经 cordis 透传后 this 不保证是本对象） */
function memPersist(seed: JobSnapshot[] = []): JobPersist & { removed: string[] } {
  const rows = new Map(seed.map((s) => [s.id, s]));
  const removed: string[] = [];
  return {
    removed,
    load: () => [...rows.values()],
    save: (job) => void rows.set(job.id, job),
    remove: (id) => {
      rows.delete(id);
      removed.push(id);
    },
  };
}

/** 可控 done 的续接工厂 */
function manualFactory() {
  let settle!: (o: JobOutcome) => void;
  const seen: JobSnapshot[] = [];
  const factory = (snap: JobSnapshot): JobHooks => {
    seen.push(snap);
    return { cancel: () => {}, done: new Promise<JobOutcome>((r) => (settle = r)) };
  };
  return { factory, settle: (o: JobOutcome) => settle(o), seen };
}

const running = (over: Partial<JobSnapshot>): JobSnapshot => ({
  id: 'pwsh-1', kind: 'pwsh', label: 'echo hi', status: 'running', startedAt: 1_700_000_000_000, ...over,
});

describe('fileJobPersist（文件形态）', () => {
  it('save → <dir>/<id>.json；load 回读；remove 删盘；目录缺失 = []', () => {
    const dir = path.join(tmp(), 'jobs'); // 未建目录：load 不炸
    const persist = fileJobPersist(dir);
    expect(persist.load()).toEqual([]);
    persist.save(running({ meta: { pid: 42, logFile: '/x.log' } }));
    expect(fs.existsSync(path.join(dir, 'pwsh-1.json'))).toBe(true);
    expect(persist.load()).toEqual([running({ meta: { pid: 42, logFile: '/x.log' } })]);
    persist.remove('pwsh-1');
    expect(persist.load()).toEqual([]);
    expect(() => persist.remove('pwsh-1')).not.toThrow(); // 缺失静默
  });

  it('损坏 / 形状不符条目跳过不炸整批；.tmp 写入中间态不入', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
    fs.writeFileSync(path.join(dir, 'shape.json'), JSON.stringify({ id: 'x-1', kind: 'x' })); // 缺 label/startedAt/status
    fs.writeFileSync(path.join(dir, 'mid.json.tmp'), JSON.stringify(running({ id: 'mid' })));
    fileJobPersist(dir).save(running({ id: 'ok-1' }));
    expect(fs.existsSync(path.join(dir, 'ok-1.json.tmp'))).toBe(false); // rename 后无中间态残留
    expect(fileJobPersist(dir).load().map((j) => j.id)).toEqual(['ok-1']);
  });
});

describe('JobsService 持久登记与续接（cr-1977）', () => {
  it('start 落盘运行态快照（meta/owner/conversationId 全量）；settle 删盘', async () => {
    const persist = memPersist();
    const ctx = await boot({ persist });
    let settle!: (o: JobOutcome) => void;
    const id = ctx.jobs.start({
      kind: 'bash', label: 'bg', ownerAgentId: 'a', conversationId: 'a~u', meta: { pid: 7, logFile: '/l.log' },
      run: () => ({ cancel: () => {}, done: new Promise<JobOutcome>((r) => (settle = r)) }),
    });
    expect(persist.load()).toEqual([expect.objectContaining({ id, status: 'running', ownerAgentId: 'a', conversationId: 'a~u', meta: { pid: 7, logFile: '/l.log' } })]);
    settle({ status: 'completed', detail: 'exit code: 0', output: 'tail' });
    await new Promise((r) => setTimeout(r, 0));
    expect(persist.load()).toEqual([]);
    expect(persist.removed).toEqual([id]);
  });

  it('rehydrate 由首次服务访问触发：登记前不扫；list 后以原 id/startedAt/meta/owner/conversationId 重登记 + job/started；done → settled 事件回投原会话', async () => {
    const snap = running({ id: 'pwsh-7', ownerAgentId: 'a', conversationId: 'a~u', startedAt: 1_234, meta: { pid: 4242, logFile: '/x.log' } });
    const persist = memPersist([snap]);
    const ctx = await boot({ persist });
    const started: JobSnapshot[] = [];
    const settled: JobSnapshot[] = [];
    ctx.on('job/started', (j) => started.push(j));
    ctx.on('job/settled', (j) => settled.push(j));
    expect(ctx.jobs.list()).toEqual([]); // 访问时无工厂登记（pending 未置位）→ 不扫
    const m = manualFactory();
    ctx.jobs.reattachable('pwsh', m.factory);
    expect(started).toHaveLength(0); // 登记即不扫
    const list = ctx.jobs.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'pwsh-7', status: 'running', startedAt: 1_234, ownerAgentId: 'a', conversationId: 'a~u', meta: { pid: 4242, logFile: '/x.log' } });
    expect(started).toHaveLength(1); // 前端清单入列
    expect(m.seen).toEqual([snap]); // 工厂拿到持久快照原样
    // owner 分桶 / 快照照常
    expect(ctx.jobs.get('pwsh-7', 'a').status).toBe('running');
    expect(() => ctx.jobs.get('pwsh-7', 'b')).toThrow(/属于其他 Agent/);
    m.settle({ status: 'completed', detail: 'exit code: 0' });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toEqual([expect.objectContaining({ id: 'pwsh-7', status: 'completed', conversationId: 'a~u' })]);
    expect(persist.removed).toEqual(['pwsh-7']);
    // 再访问不重扫（工厂只见一次）
    ctx.jobs.list();
    expect(m.seen).toHaveLength(1);
  });

  it('终态记录（崩溃窗残留）清掉不入表', async () => {
    const persist = memPersist([running({ id: 'pwsh-2', status: 'completed', detail: 'exit code: 0', finishedAt: 2 })]);
    const ctx = await boot({ persist });
    const m = manualFactory();
    ctx.jobs.reattachable('pwsh', m.factory);
    expect(ctx.jobs.list()).toEqual([]);
    expect(persist.removed).toEqual(['pwsh-2']);
    expect(m.seen).toHaveLength(0);
  });

  it('无续接工厂 / 工厂返 null → 立即 failed（job/settled 照常发——通知回投原会话）', async () => {
    const persist = memPersist([
      running({ id: 'sub-3', kind: 'sub', ownerAgentId: 'a', conversationId: 'a~u' }),
      running({ id: 'pwsh-4', ownerAgentId: 'a', conversationId: 'a~u', meta: {} }), // 工厂：meta 缺 pid → null
    ]);
    const ctx = await boot({ persist });
    const settled: JobSnapshot[] = [];
    ctx.on('job/settled', (j) => settled.push(j));
    ctx.jobs.reattachable('pwsh', () => null);
    expect(ctx.jobs.list().map((j) => j.id).sort()).toEqual(['pwsh-4', 'sub-3']); // 两类都入表（sub 无工厂也登记，终态可见）
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toHaveLength(2);
    expect(settled.find((j) => j.id === 'sub-3')).toMatchObject({ status: 'failed', conversationId: 'a~u' });
    expect(settled.find((j) => j.id === 'sub-3')?.detail).toMatch(/无续接工厂/);
    expect(settled.find((j) => j.id === 'pwsh-4')?.detail).toMatch(/无法续接/);
    expect(persist.removed.sort()).toEqual(['pwsh-4', 'sub-3']);
    // failed 任务 kill → already-finished
    expect(ctx.jobs.kill('sub-3', 'a').outcome).toBe('already-finished');
  });

  it('工厂抛错收敛为该任务 failed（其余记录照常续接）', async () => {
    const persist = memPersist([running({ id: 'pwsh-5', meta: { pid: 1, logFile: '/a' } }), running({ id: 'pwsh-6', meta: { pid: 2, logFile: '/b' } })]);
    const ctx = await boot({ persist });
    const settled: JobSnapshot[] = [];
    ctx.on('job/settled', (j) => settled.push(j));
    const m = manualFactory();
    ctx.jobs.reattachable('pwsh', (snap) => (snap.id === 'pwsh-5' ? (() => { throw new Error('boom'); })() : m.factory(snap)));
    ctx.jobs.list();
    await new Promise((r) => setTimeout(r, 0));
    expect(settled.map((j) => j.id)).toEqual(['pwsh-5']);
    expect(settled[0]).toMatchObject({ status: 'failed' });
    expect(settled[0].detail).toMatch(/factory threw: Error: boom/);
    expect(ctx.jobs.get('pwsh-6').status).toBe('running');
    m.settle({ status: 'killed' });
    await new Promise((r) => setTimeout(r, 0));
    expect(ctx.jobs.get('pwsh-6').status).toBe('killed');
  });

  it('计数器种子：续接 pwsh-7 后新任务 id = pwsh-8（不与续接任务撞号）', async () => {
    const persist = memPersist([running({ id: 'pwsh-7' }), running({ id: 'bash-2', kind: 'bash' })]);
    const ctx = await boot({ persist });
    ctx.jobs.reattachable('pwsh', () => null);
    ctx.jobs.reattachable('bash', () => null);
    const id = ctx.jobs.start({ kind: 'pwsh', label: 'new', run: () => ({ cancel: () => {}, done: new Promise(() => {}) }) });
    expect(id).toBe('pwsh-8');
    expect(ctx.jobs.start({ kind: 'bash', label: 'new', run: () => ({ cancel: () => {}, done: new Promise(() => {}) }) })).toBe('bash-3');
    // 未被访问触发前 start 也先续接（start 入口同触发）——新任务不撞号
  });

  it('无 persist：reattachable 只记工厂，首次访问不炸不扫', async () => {
    const ctx = await boot();
    ctx.jobs.reattachable('pwsh', () => null);
    expect(ctx.jobs.list()).toEqual([]);
    expect(ctx.jobs.start({ kind: 'pwsh', label: 'x', run: () => ({ cancel: () => {}, done: new Promise(() => {}) }) })).toBe('pwsh-1');
  });

  it('持久面故障不伤登记：save 抛错任务照常运行；load 抛错跳过续接', async () => {
    const ctx = await boot({ persist: { load: () => { throw new Error('disk'); }, save: () => { throw new Error('disk'); }, remove: () => { throw new Error('disk'); } } });
    const m = manualFactory();
    ctx.jobs.reattachable('pwsh', m.factory);
    const id = ctx.jobs.start({ kind: 'pwsh', label: 'x', run: () => ({ cancel: () => {}, done: new Promise(() => {}) }) });
    expect(ctx.jobs.get(id).status).toBe('running');
    expect(m.seen).toHaveLength(0);
  });
});
