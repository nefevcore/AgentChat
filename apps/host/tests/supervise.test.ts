// ============================================================
// supervise.test.ts —— 常驻监护面纯域测试（cr-550）
// 拉起函数/时钟/回报面全注入（无真子进程——进程级 e2e 归既有 e2e 面）。
// 数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { superviseShell } from '../supervise.ts';
import type { SuperviseAdopter, AdoptedShellFace } from '../supervise.ts';
import { ReachabilityTable } from 'ac-post-office';

const ROOT = path.join('sandbox', 'test-supervise-' + process.pid);

/** 手动时钟 */
class ManualClock {
  private t = 1_000_000;
  now(): number { return this.t; }
  advance(ms: number): void { this.t += ms; }
}

/** 可控假壳：行/退出由测试驱动 */
class FakeShell implements AdoptedShellFace {
  bootId = 'boot-1';
  transportHint = 'pipe\\\\.\\mock-1';
  pid = 4321;
  events: import('ac-guardian').GuardianEvent[] = [
    // 真实 adoptShell 返回面：adopted 事件已在 events（三节拍消费完毕）
    { type: 'adopted', agentId: 'a1', bootId: 'boot-1', transportHint: 'pipe\\\\.\\mock-1', fingerprintRoot: 'abc' },
  ];
  private lineCb: ((line: string) => void) | null = null;
  private exitCb: ((code: number | null, signal: string | null) => void) | null = null;
  exited = false;
  /** cr-662 诊断面：退出现场尾行（缺省空——事件不带 stderrTail 字段） */
  tail: string[] = [];
  private readonly bootLines: string[];
  constructor(bootLines: string[]) { this.bootLines = bootLines; }
  emitBoot(): void {
    for (const line of this.bootLines) this.lineCb?.(line);
  }
  pumpHeartbeat(): void { this.lineCb?.('guardian.ping\t' + new Date().toISOString()); }
  emitLoadFailed(plugin: string, error: string): void {
    this.lineCb?.('plugin.load-failed\t' + plugin + '\t' + error);
  }
  control(frame: Record<string, unknown>): Promise<unknown> { void frame; return Promise.resolve(null); }
  exit(code: number | null, signal: string | null = null): void {
    this.exited = true;
    this.exitCb?.(code, signal);
  }
  stderrTail(): string[] { return [...this.tail]; }
  async shutdown(): Promise<number | null> { return 0; }
  kill(): void {}
  onLine(cb: (line: string) => void): void { this.lineCb = cb; }
  onExit(cb: (code: number | null, signal: string | null) => void): void { this.exitCb = cb; }
}

/** 假 adopter：记录拉起次数与当前壳 */
class FakeAdopter {
  readonly shells: FakeShell[] = [];
  failuresAfterAdopt = 0;
  readonly fn: SuperviseAdopter = async () => {
    const shell = new FakeShell([
      'boot.lock.acquired\tb1\t' + new Date().toISOString(),
      'boot.rows.ready\tb1\t12',
      'boot.ready\tb1\tpipe\\\\.\\mock\tabcdef',
    ]);
    this.shells.push(shell);
    if (this.failuresAfterAdopt > 0) {
      this.failuresAfterAdopt--;
      // adopt 即崩（拉起失败——保持死态）
      throw new Error('拉起失败');
    }
    return shell;
  };
}

describe('superviseShell 常驻监护', () => {
  it('拉起→adopted 事件 + 心跳喂养（tick 无判死）', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    let pump: (() => void) | null = null;
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      {
        adopt: adopter.fn,
        now: () => clock.now(),
        tickIntervalMs: 30_000,
        tickPump: (onTick) => { pump = onTick; return () => { pump = null; }; },
      },
    );
    try {
      adopter.shells[0].emitBoot();
      expect(h.superviseEvents.some((e) => e.type === 'adopted')).toBe(true);
      // 三拍内喂活在——tick 全 ok，无判死事件（cr-1129 批4：喂活源 =
      // noteProbe 探测 / 锁 mtime——stdout ping 行退役）
      for (let i = 0; i < 5; i++) {
        h.noteProbe();
        clock.advance(30_000);
        pump!();
      }
      expect(h.superviseEvents.some((e) => e.type === 'declared-dead')).toBe(false);
    } finally { h.stop(); }
  });

  it('心跳 3 拍丢失 → declare-dead + kill（假死壳强杀）', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    let killed = false;
    let pump: (() => void) | null = null;
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      {
        adopt: adopter.fn,
        now: () => clock.now(),
        tickIntervalMs: 30_000,
        // 同步泵：advance 即 tick（时间与触发同源——纯域可测）
        tickPump: (onTick) => { pump = onTick; return () => { pump = null; }; },
      },
    );
    const shell0 = adopter.shells[0];
    shell0.kill = () => { killed = true; };
    try {
      shell0.emitBoot();
      // 3 个周期无心跳：每周期推进 + 泵 tick（missed 累计至 3 拍 → declare-dead）
      clock.advance(30_001); pump!();
      expect(h.superviseEvents.some((e) => e.type === 'declared-dead')).toBe(false); // 1 拍未到
      clock.advance(30_001); pump!();
      clock.advance(30_001); pump!();
      expect(h.superviseEvents.some((e) => e.type === 'declared-dead' && e.reason === 'heartbeat-lost')).toBe(true);
      expect(killed).toBe(true);
    } finally { h.stop(); }
  });

  it('壳崩溃 → respawn 重拉同链（crash 分支）', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      { adopt: adopter.fn, now: () => clock.now(), tickIntervalMs: 30_000, respawnDelayMs: 10 },
    );
    try {
      adopter.shells[0].emitBoot();
      adopter.shells[0].exit(1); // 崩溃
      await new Promise((r) => setTimeout(r, 60));
      expect(adopter.shells.length).toBe(2);
      expect(h.superviseEvents.some((e) => e.type === 'respawned')).toBe(true);
      expect(reach.hintFor('a1')).toBeUndefined(); // 清可达表
    } finally { h.stop(); }
  });

  it('60s 窗内 3 崩 → 熔断（不再重拉）', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      { adopt: adopter.fn, now: () => clock.now(), tickIntervalMs: 30_000, respawnDelayMs: 5 },
    );
    try {
      // 3 轮：boot → 崩（墙钟推进由真实 Date——warden 计数用注入 now；测试内 3 崩全在窗内
      // （间隔 < 60s）
      adopter.shells[0].emitBoot();
      adopter.shells[0].exit(1);
      await new Promise((r) => setTimeout(r, 30));
      adopter.shells[1].emitBoot();
      adopter.shells[1].exit(1);
      await new Promise((r) => setTimeout(r, 30));
      adopter.shells[2].emitBoot();
      adopter.shells[2].exit(1);
      await new Promise((r) => setTimeout(r, 30));
      expect(h.isBroken()).toBe(true);
      expect(h.superviseEvents.some((e) => e.type === 'circuit-broken')).toBe(true);
      const countAfter = adopter.shells.length;
      await new Promise((r) => setTimeout(r, 50));
      expect(adopter.shells.length).toBe(countAfter); // 熔断后零重拉
    } finally { h.stop(); }
  });

  it('respawn 指数退避档（cr-551）：存活驱动 streak 抬档', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      // respawnDelayMs 语义 = 退避基数；bootOkMs 1ms（启动即崩族）+ 缩档注入
      { adopt: adopter.fn, now: () => clock.now(), tickIntervalMs: 30_000, respawnDelayMs: 100, backoffFactor: 2, backoffCapMs: 500, bootOkMs: 1 },
    );
    try {
      // 窗内即崩（bootOkMs 1ms、时钟不推进）= 启动失败族：streak 累计
      adopter.shells[0].emitBoot();
      adopter.shells[0].exit(1); // 首崩：delay = base×2^0（累计前 streak 0）
      await new Promise((r) => setTimeout(r, 150)); // 等 respawn timer（~100ms）跑完
      adopter.shells[1].emitBoot();
      adopter.shells[1].exit(1); // 二崩：delay = base×2^1
      await new Promise((r) => setTimeout(r, 20)); // 事件已发（timer 未到无关）
      const events = h.superviseEvents.filter((e) => e.type === 'respawned') as Array<{ delayMs: number }>;
      expect(events.length).toBe(2);
      expect(events[0]!.delayMs).toBeGreaterThanOrEqual(80);
      expect(events[0]!.delayMs).toBeLessThanOrEqual(120);
      expect(events[1]!.delayMs).toBeGreaterThanOrEqual(160);
      expect(events[1]!.delayMs).toBeLessThanOrEqual(240);
    } finally { h.stop(); }
  });

  it('插件装载失败回报（cr-1129 批4）：boot-progress.json failures 字段 → sink 转发', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const reports: Array<{ name: string; error: string }> = [];
    // 失败清单落进度文件（bootId 与假壳同代才采信）
    const dir = path.join(ROOT, 'agents', 'a1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'boot-progress.json'), JSON.stringify({
      bootId: 'boot-1', writtenAt: new Date().toISOString(),
      pluginLoadFailures: [{ plugin: 'demo', error: 'entry syntax error' }],
    }));
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      {
        adopt: adopter.fn,
        now: () => clock.now(),
        tickIntervalMs: 30_000,
        onPluginLoadFailure: async (name, error) => { reports.push({ name, error }); },
      },
    );
    try {
      await new Promise((r) => setTimeout(r, 20));
      expect(reports).toEqual([{ name: 'demo', error: 'entry syntax error' }]);
    } finally { h.stop(); }
  });
  it('双源喂活（换代接管 D1）：stdout 静默 + noteProbe 在喂 → 不判死；双源齐断 → 判死强杀', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    let killed = false;
    let pump: (() => void) | null = null;
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      {
        adopt: adopter.fn,
        now: () => clock.now(),
        tickIntervalMs: 30_000,
        tickPump: (onTick) => { pump = onTick; return () => { pump = null; }; },
      },
    );
    adopter.shells[0].kill = () => { killed = true; };
    try {
      adopter.shells[0].emitBoot();
      // stdout 心跳全静默（模拟管道损伤），仅 socket 探测喂活——跨多拍不判死
      for (let i = 0; i < 5; i++) {
        clock.advance(30_000);
        h.noteProbe(); // peek 探测成功（编排面接线等价面）
        pump!();
      }
      expect(h.superviseEvents.some((ev) => ev.type === 'declared-dead')).toBe(false);
      // 探测也停（双源齐断）→ 3 拍判死 + 强杀
      clock.advance(30_001); pump!();
      clock.advance(30_001); pump!();
      clock.advance(30_001); pump!();
      expect(h.superviseEvents.some((ev) => ev.type === 'declared-dead' && ev.reason === 'heartbeat-lost')).toBe(true);
      expect(killed).toBe(true);
    } finally { h.stop(); }
  });

  it('cr-662 退出现场：shell-exit 编排事件带 signal + stderr 尾行', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      { adopt: adopter.fn, now: () => clock.now(), tickIntervalMs: 30_000, respawnDelayMs: 10 },
    );
    try {
      adopter.shells[0].emitBoot();
      adopter.shells[0].tail = ['Error: boom at run (x.ts:1)'];
      adopter.shells[0].exit(1, 'SIGKILL');
      await new Promise((r) => setTimeout(r, 30));
      const ev = h.superviseEvents.find((e) => e.type === 'shell-exit') as
        { type: 'shell-exit'; code: number | null; signal?: string | null; stderrTail?: string[] } | undefined;
      expect(ev?.signal).toBe('SIGKILL');
      expect(ev?.stderrTail).toEqual(['Error: boom at run (x.ts:1)']);
      // warden 事件面保持原口径（code 判定用——现场归编排事件）
      expect(h.events.some((e) => e.type === 'shell-exit' && e.code === 1)).toBe(true);
    } finally { h.stop(); }
  });
});

// cr-1984：监护事件出口 onEvent——每个编排事件入数组的同时同步回调（宿主 boot 接
// ctx.emit('host/supervise-event')，ac-alerts 告警源消费）；观察者异常不阻断监护链。
describe('superviseShell onEvent 出口（cr-1984）', () => {
  it('adopted / shell-exit / respawned / declared-dead 逐条回调；回调抛错不影响事件入数组与重拉判定', async () => {
    const clock = new ManualClock();
    const adopter = new FakeAdopter();
    const reach = new ReachabilityTable();
    const seen: string[] = [];
    let pump: (() => void) | null = null;
    const h = await superviseShell(
      { agentId: 'a1', dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', reach },
      {
        adopt: adopter.fn,
        now: () => clock.now(),
        tickIntervalMs: 30_000,
        respawnDelayMs: 10,
        tickPump: (onTick) => { pump = onTick; return () => { pump = null; }; },
        onEvent: (e) => { seen.push(e.type + (e.type === 'declared-dead' ? ':' + e.reason : '')); throw new Error('观察者炸了'); },
      },
    );
    try {
      adopter.shells[0].emitBoot();
      adopter.shells[0].exit(1);
      await new Promise((r) => setTimeout(r, 60));
      adopter.shells[1].emitBoot();
      for (let i = 0; i < 3; i++) { clock.advance(30_001); pump!(); }
      expect(seen).toEqual(['adopted', 'shell-exit', 'respawned', 'adopted', 'declared-dead:heartbeat-lost']);
      expect(h.superviseEvents.map((e) => e.type)).toEqual(['adopted', 'shell-exit', 'respawned', 'adopted', 'declared-dead']);
    } finally { h.stop(); }
  });
});
