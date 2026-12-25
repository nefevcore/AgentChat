// ============================================================
// orchestrator-events.test.ts —— 壳拉起系统事件（cr-1182）
//
// 锁定形态：shell-start 挂在 onAdopted（不是 ensureAgent 的 spawn 点）——
// restart_shell（exit 42）/ 崩溃重拉走 warden 内部 respawn 链，只有 adopted
// 回调能覆盖；事件 agentId 走归属位（per-agent 作用域）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { createOrchestrator } from '../orchestrator.ts';
import type { AdoptedShellFace } from '../supervise.ts';
import { PostOffice, ReachabilityTable } from 'ac-post-office';
import { readSystemEventsSince } from 'ac-system-events';

const ROOT = path.join('sandbox', 'test-orch-events-' + process.pid);

afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

class FakeShell implements AdoptedShellFace {
  bootId = 'boot-' + Math.random().toString(36).slice(2, 8);
  transportHint = 'pipe\\.\\mock-' + Math.random().toString(36).slice(2, 6);
  pid = 1000 + Math.floor(Math.random() * 9000);
  events: import('ac-guardian').GuardianEvent[] = [
    { type: 'adopted', agentId: 'x', bootId: this.bootId, transportHint: this.transportHint },
  ];
  private lineCb: ((line: string) => void) | null = null;
  private exitCb: ((code: number | null, signal: string | null) => void) | null = null;
  exited = false;
  readonly bootLines: string[];
  constructor(bootLines: string[]) { this.bootLines = bootLines; }
  emitBoot(): void { for (const l of this.bootLines) this.lineCb?.(l); }
  emitLine(line: string): void { this.lineCb?.(line); }
  exit(code: number | null, signal: string | null = null): void { this.exited = true; this.exitCb?.(code, signal); }
  async shutdown(): Promise<number | null> { return 0; }
  kill(): void {}
  onLine(cb: (line: string) => void): void { this.lineCb = cb; }
  onExit(cb: (code: number | null, signal: string | null) => void): void { this.exitCb = cb; }
  controlFrames: Record<string, unknown>[] = [];
  control(frame: Record<string, unknown>): Promise<unknown> { this.controlFrames.push(frame); return Promise.resolve({ ok: true }); }
}

function shellOf(shells: FakeShell[]): FakeShell {
  const s = new FakeShell([
    'boot.lock.acquired\tb1\tT',
    'boot.rows.ready\tb1\t12',
    'boot.ready\tb1\tpipe\\.\\mock-ev',
  ]);
  shells.push(s);
  return s;
}

describe('壳拉起系统事件（cr-1182 批1）', () => {
  it('首拉落一条 shell-start（归属位 = agentId；他人不可见；载荷带本代 pid——cr-1649）', async () => {
    const po = new PostOffice({ dataRoot: ROOT });
    const shells: FakeShell[] = [];
    const orch = createOrchestrator({
      dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', postOffice: po, reach: new ReachabilityTable(),
      adopt: async () => shellOf(shells),
    });
    try {
      await orch.ensureAgent('alpha');
      const events = readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'shell-start');
      expect(events).toHaveLength(1);
      expect(events[0].agentId).toBe('alpha');
      expect(events[0].payload).toEqual({ pid: shells[0].pid });
    } finally {
      orch.close();
    }
  });

  it('restart_shell 形态（warden respawn，非 ensureAgent spawn 路径）也落事件', async () => {
    const po = new PostOffice({ dataRoot: ROOT });
    const shells: FakeShell[] = [];
    const orch = createOrchestrator({
      dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', postOffice: po, reach: new ReachabilityTable(),
      adopt: async () => shellOf(shells),
    });
    try {
      const handle = await orch.ensureAgent('beta');
      expect(readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'shell-start')).toHaveLength(1);
      // 壳退出 code 42（restart_shell 语义）→ warden 内部 respawn → 新壳 adopted
      shells[0].exit(42);
      await new Promise((r) => setTimeout(r, 3000));
      handlers: void handle;
      const events = readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'shell-start');
      // 覆盖率断言：respawn 形态至少再落一条（不是只认 ensureAgent 的 spawn 点）
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events.every((e) => e.agentId === 'beta')).toBe(true);
      // 回调路径（未来 adoption）同样带 pid——每条事件对应各自那一代壳（cr-1649）
      expect(events.map((e) => e.payload?.pid)).toEqual(shells.map((s) => s.pid));
    } finally {
      orch.close();
    }
  }, 20_000);
});

// cr-1984：监护事件下沉口——宿主 boot 接 ctx.emit('host/supervise-event')，ac-alerts 告警源
// （壳崩溃 / 判死）消费。缺席 = 事件只留在句柄 superviseEvents 数组（既有诊断面不变）。
describe('监护事件下沉口（cr-1984）', () => {
  it('onSuperviseEvent 逐条透传 adopted / shell-exit / respawned；缺席时不抛', async () => {
    const po = new PostOffice({ dataRoot: ROOT });
    const shells: FakeShell[] = [];
    const seen: Array<{ type: string; agentId?: string; code?: number | null }> = [];
    const orch = createOrchestrator({
      dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', postOffice: po, reach: new ReachabilityTable(),
      adopt: async () => shellOf(shells),
      onSuperviseEvent: (e) => seen.push(e),
    });
    try {
      await orch.ensureAgent('gamma');
      shells[0].exit(7);
      await new Promise((r) => setTimeout(r, 30));
      expect(seen.map((e) => e.type)).toEqual(['adopted', 'shell-exit', 'respawned']);
      expect(seen[1]).toMatchObject({ type: 'shell-exit', agentId: 'gamma', code: 7 });
      expect(seen.every((e) => e.agentId === 'gamma')).toBe(true);
    } finally {
      orch.close();
    }
    // 缺席下沉口 = 无回调也照常（上面两项用例即此形态）
    const orch2 = createOrchestrator({
      dataRoot: ROOT, catalogFile: 'c.json', bootFile: 'b.ts', postOffice: po, reach: new ReachabilityTable(),
      adopt: async () => shellOf(shells),
    });
    await orch2.ensureAgent('delta');
    expect(orch2.handles().get('delta')!.superviseEvents.some((e) => e.type === 'adopted')).toBe(true);
    orch2.close();
  }, 20_000);
});
