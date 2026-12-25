// ============================================================
// ac-alerts/tests/service.test.ts —— 枢轴宿主行全链（cr-1984；cr-2015 判定经入向通道）
// 告警源帧 / 监护事件 → 去重 / 冷却 → 路由 → 记账 / alert/raised 帧 / 判定信经入向通道
// 入站（deliverSystem 替身）→ 健康复位 / 判定降级 / 回环免疫。裸 Context 装 AlertsService
// + ConfigService + 入向通道替身（Service 子类名 inbound：捕获判定信 / isReception 按会话 /
// system 通道就绪可开关）。数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { AlertsService } from '../src/service.ts';
import { readAlertsFile } from '../src/backoff.ts';
import { alertsFile, type AlertRecord, type RunSettledView, type SuperviseEventView } from '../src/contract.ts';

const ROOT = path.join('sandbox', 'test-alerts-svc-' + process.pid);
const T0 = 1_700_000_000_000;
let clock = T0;
const now = (): number => clock;

/** 谓词轮询（判定信异步入站的正断言） */
async function waitUntil(pred: () => boolean, timeoutMs = 3_000, pollMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 15));

/** 入向通道替身（ac-inbound-row 结构子集）：捕获判定信；receptionConv 命中即判定会话；ready = system 通道在场 */
class FakeInbound extends Service {
  readonly letters: Array<{ text: string; msgId: string }> = [];
  ready = true;
  receptionConv = 'reception-conv';
  constructor(c: Context) { super(c, 'inbound'); }
  systemChannelReady(): boolean { return this.ready; }
  isReception(conv: string): boolean { return conv === this.receptionConv; }
  async deliverSystem(text: string, options: { msgId?: string } = {}): Promise<boolean> {
    if (!this.ready) return false;
    this.letters.push({ text, msgId: options.msgId ?? '' });
    return true;
  }
}

interface Harness {
  ctx: Context;
  svc: AlertsService;
  inbound: FakeInbound;
  frames: AlertRecord[];
  settled(over: Partial<RunSettledView> & { agent?: string }): void;
  supervise(e: SuperviseEventView): void;
  rows(): AlertRecord[];
  dispose(): Promise<void>;
}

/** inbound:false = 入向通道行缺席（judge 不可用） */
async function boot(config: Record<string, unknown> = {}, opts: { inbound?: boolean } = {}): Promise<Harness> {
  fs.mkdirSync(ROOT, { recursive: true });
  if (Object.keys(config).length > 0) fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify(config), 'utf-8');
  const ctx = new Context();
  const fibers: Array<{ dispose(): Promise<void> }> = [];
  fibers.push(ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } }));
  fibers.push(ctx.plugin(class extends AlertsService { constructor(c: Context) { super(c, { dataRoot: ROOT, now }); } }));
  const withInbound = opts.inbound !== false;
  if (withInbound) fibers.push(ctx.plugin(FakeInbound));
  await Promise.all(fibers);
  const frames: AlertRecord[] = [];
  ctx.on('alert/raised', (r) => frames.push(r));
  return {
    ctx, svc: ctx.get('alerts') as AlertsService, inbound: withInbound ? ctx.get('inbound') as FakeInbound : (undefined as unknown as FakeInbound), frames,
    settled: (over) => {
      const { agent, ...view } = over;
      ctx.emit('post-office/frame-projected', {
        agentId: agent ?? 'a1',
        frame: { type: 'run/settled', data: { args: [{ agent: agent ?? 'a1', conversationId: 'c-' + (agent ?? 'a1'), run: 'r1', ...view }] } },
      });
    },
    supervise: (e) => { ctx.emit('host/supervise-event', e); },
    rows: () => readAlertsFile(alertsFile(ROOT)),
    dispose: async () => { for (const fb of [...fibers].reverse()) await fb.dispose(); },
  };
}

/** 判定会话上的收束帧（reception Agent） */
const receptionSettled = (h: Harness, over: Partial<RunSettledView>): void =>
  h.settled({ agent: 'reception', conversationId: h.inbound.receptionConv, ...over });

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  clock = T0;
});
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('额度类（默认 notify-only）', () => {
  it('402 → alerts.jsonl 1 行 + alert/raised 帧 + 零判定信（不入向通道）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: insufficient quota', provider: 'glm' });
    await tick();
    expect(h.rows()).toHaveLength(1);
    expect(h.rows()[0]).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm', route: 'notify-only', count: 1, agentId: 'a1', provider: 'glm' });
    expect(h.frames).toHaveLength(1);
    expect(h.inbound.letters).toHaveLength(0);
    await h.dispose();
  });

  it('3 个 Agent 同 provider 同挂 → 一条开卷告警 count=3（raised + 2 repeat），通知只发一次', async () => {
    const h = await boot();
    h.settled({ agent: 'a1', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ agent: 'a2', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ agent: 'a3', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await tick();
    const rows = h.rows();
    expect(rows.map((r) => r.event)).toEqual(['raised', 'repeat', 'repeat']);
    expect(new Set(rows.map((r) => r.alertId)).size).toBe(1);
    expect(rows[2]).toMatchObject({ count: 3, agentId: 'a3' });
    expect(h.frames).toHaveLength(1);
    await h.dispose();
  });

  it('同 provider 的 completed 收束 → 健康复位闭卷；异 provider 不复位', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ finish: 'completed', provider: 'other' });
    expect(h.svc.open()).toHaveLength(1);
    h.settled({ agent: 'a9', finish: 'completed', provider: 'glm' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(h.svc.open()).toHaveLength(0);
    expect(h.frames).toHaveLength(1); // 闭卷只记账
    await h.dispose();
  });

  it('settings.alerts.enabled=false → 行在场但不记账不通知', async () => {
    const h = await boot({ settings: { alerts: { enabled: false } } });
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    expect(h.rows()).toHaveLength(0);
    expect(h.frames).toHaveLength(0);
    await h.dispose();
  });

  it('settings.alerts.routes.quota=judge 显式开启 → 额度类也经入向通道入站', async () => {
    const h = await boot({ settings: { alerts: { routes: { quota: 'judge' } } } });
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]!.route).toBe('judge');
    await h.dispose();
  });
});

describe('判定路由（judge → 入向通道 → 判定会话）', () => {
  it('run 异常中止 → deliverSystem（正文 [系统告警 #1] + alert_id；msgId = alert-<alertId>-<level>）；入向通道缺席 / system 通道未就绪 → notify-only', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: '模型返回空响应', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const letter = h.inbound.letters[0]!;
    expect(letter.text).toContain('[系统告警 #1] run 异常中止 · a1');
    expect(letter.text).toContain('经入向通道投递（不是用户发言）');
    expect(letter.text).toContain('alert_resolve{alert_id:"' + h.rows()[0]!.alertId);
    expect(letter.msgId).toBe('alert-' + h.rows()[0]!.alertId + '-0');
    expect(h.rows()[0]!.route).toBe('judge');
    expect(h.frames[0]).toMatchObject({ event: 'raised', route: 'judge' });
    await h.dispose();
  });

  it('入向通道行缺席 / system 通道未就绪 → judge 路由退化为 notify-only（零判定信）', async () => {
    const noInbound = await boot({}, { inbound: false }); // 行缺席
    noInbound.settled({ finish: 'error', error: 'x' });
    expect(noInbound.rows()[0]!.route).toBe('notify-only');
    await noInbound.dispose();
  });

  it('system 通道未配置 / 已停（systemChannelReady=false）→ notify-only（零判定信）', async () => {
    const notReady = await boot();
    notReady.inbound.ready = false;
    notReady.settled({ finish: 'error', error: 'x' });
    expect(notReady.rows()[0]!.route).toBe('notify-only');
    expect(notReady.inbound.letters).toHaveLength(0);
    await notReady.dispose();
  });

  it('判定会话（inbound.isReception）收束：error 不产新告警（回环防线）；completed = 健康信号', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ finish: 'error', error: 'boom' });
    await waitUntil(() => h.inbound.letters.length === 1);
    receptionSettled(h, { run: 'rj', finish: 'error', error: 'LLM HTTP 500: judge boom', provider: 'glm' });
    expect(h.svc.open().map((r) => r.kind).sort()).toEqual(['quota', 'run-error']); // 无新告警；500 不触发降级
    receptionSettled(h, { run: 'rj2', finish: 'completed', provider: 'glm' });
    expect(h.rows().filter((r) => r.event === 'resolved').map((r) => r.kind)).toEqual(['quota']);
    expect(h.svc.open().map((r) => r.kind)).toEqual(['run-error']);
    await h.dispose();
  });

  it('判定会话收束撞 QUOTA → 最近投出的告警 judgeDegraded（此后复现只 notify-only）；已降级不重复记账', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const alertId = h.rows()[0]!.alertId;
    receptionSettled(h, { run: 'rj', finish: 'error', error: 'LLM HTTP 402: out of quota', provider: 'glm' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'degraded', alertId, judgeDegraded: true, route: 'notify-only' });
    expect(new Set(h.rows().map((r) => r.alertId)).size).toBe(1); // 无新告警（回环防线）
    expect(h.frames).toHaveLength(2); // raised + degraded 通知
    // 判定会话被 IM 流量再次撞额度（同卷已降级）——不重复记账
    receptionSettled(h, { run: 'rj2', finish: 'error', error: 'LLM HTTP 402: still', provider: 'glm' });
    expect(h.rows().filter((r) => r.event === 'degraded')).toHaveLength(1);
    // 冷却过期后复现：escalated 但 notify-only——零判定信
    clock += 5 * 60_000 + 1;
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', alertId, level: 1, route: 'notify-only' });
    expect(h.inbound.letters).toHaveLength(1);
    await h.dispose();
  });

  it('冷却阶梯：5m 内复现只累计；过期 escalated（level 1）再投一次（msgId 进位）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'e1' });
    await waitUntil(() => h.inbound.letters.length === 1);
    clock += 60_000;
    h.settled({ finish: 'error', error: 'e2' });
    await tick();
    expect(h.inbound.letters).toHaveLength(1);
    clock += 5 * 60_000;
    h.settled({ finish: 'error', error: 'e3' });
    await waitUntil(() => h.inbound.letters.length === 2);
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 1, count: 3 });
    expect(h.inbound.letters[1]!.msgId).toBe(h.inbound.letters[0]!.msgId.replace(/-0$/, '-1'));
    await h.dispose();
  });

  it('maxPerHour 全局闸：超额后新告警降为 notify-only', async () => {
    const h = await boot({ settings: { alerts: { maxPerHour: 1 } } });
    h.settled({ agent: 'a1', finish: 'error', error: 'e1' });
    await waitUntil(() => h.inbound.letters.length === 1);
    h.settled({ agent: 'a2', finish: 'error', error: 'e2' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'raised', subject: 'a2', route: 'notify-only' });
    expect(h.inbound.letters).toHaveLength(1);
    await h.dispose();
  });
});

describe('监护事件源（host/supervise-event）', () => {
  it('declared-dead(heartbeat-lost) → shell-crash 经入向通道；判定会话上的 error 收束不回环', async () => {
    const h = await boot({}, { inbound: true });
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]).toMatchObject({ kind: 'shell-crash', subject: 'a1', route: 'judge' });
    expect(h.inbound.letters[0]!.text).toContain('[系统告警 #1] Agent 壳崩溃 · a1');
    receptionSettled(h, { run: 'rj', finish: 'error', error: 'LLM HTTP 500: x' });
    expect(h.svc.open()).toHaveLength(1); // 判定 run 失败不是新告警
    expect(h.rows()).toHaveLength(1);
    await h.dispose();
  });

  it('idle-exit / 有意重启(42) / code 0 不告警；respawned→adopted 链上的 adopted 不复位；脱离链的 adopted 复位', async () => {
    const h = await boot();
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'idle-exit' });
    h.supervise({ type: 'shell-exit', agentId: 'a1', code: 42 });
    h.supervise({ type: 'shell-exit', agentId: 'a1', code: 0 });
    expect(h.rows()).toHaveLength(0);
    h.supervise({ type: 'shell-exit', agentId: 'a1', code: 1, signal: null });
    h.supervise({ type: 'respawned', agentId: 'a1', attempt: 2, delayMs: 1500 });
    h.supervise({ type: 'adopted', agentId: 'a1', bootId: 'b2', transportHint: 't', pid: 2 });
    expect(h.svc.open()).toHaveLength(1); // 重拉链上的 adopted 不算健康
    h.supervise({ type: 'adopted', agentId: 'a1', bootId: 'b3', transportHint: 't', pid: 3 });
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('circuit-broken 与同 agent 的 shell-exit 同卷（去重键 = kind × agent）', async () => {
    const h = await boot({ settings: { alerts: { routes: { 'shell-crash': 'notify-only' } } } });
    h.supervise({ type: 'shell-exit', agentId: 'a1', code: null, signal: 'SIGSEGV' });
    h.supervise({ type: 'circuit-broken', agentId: 'a1', consecutiveCrashes: 3 });
    expect(h.rows().map((r) => r.event)).toEqual(['raised', 'repeat']);
    expect(h.rows()[1]!.detail).toContain('熔断');
    // 同 agent 的 run 完成 = 壳真活了 → 复位
    h.settled({ agent: 'a1', finish: 'completed' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });
});

describe('处置 / 热更 / 折叠', () => {
  it('resolve(alertId) 登记处置 → 闭卷入账；非开卷 id = null；receptionAgentId 读 inbound.reception', async () => {
    const h = await boot({ inbound: { reception: { agentId: 'reception' } } });
    expect(h.svc.receptionAgentId()).toBe('reception');
    h.settled({ finish: 'error', error: 'x' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const id = h.rows()[0]!.alertId;
    expect(h.svc.resolve('nope', 'judge')).toBeNull();
    expect(h.svc.resolve(id, 'judge')).toMatchObject({ event: 'resolved', reason: 'judge' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('receptionAgentId：inbound.reception 缺席 → undefined（alert_resolve 门控空集）', async () => {
    const h = await boot();
    expect(h.svc.receptionAgentId()).toBeUndefined();
    await h.dispose();
  });

  it('boot 折叠尾段重建开卷状态（宿主换代：同键复现续卷而非新卷）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'x' });
    await waitUntil(() => h.inbound.letters.length === 1);
    h.settled({ finish: 'error', error: 'x' });
    await h.dispose();
    clock += 60_000;
    const h2 = await boot();
    expect(h2.svc.open()).toMatchObject([{ count: 2 }]);
    h2.settled({ finish: 'error', error: 'x' });
    expect(h2.rows().at(-1)).toMatchObject({ event: 'repeat', count: 3 });
    await h2.dispose();
  });

  it('config/changed 热更：路由热生效（quota 开 judge）；enabled 关闭即时生效', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    expect(h.rows()[0]!.route).toBe('notify-only');
    const cfg = h.ctx.get('config') as { set(k: string, v: unknown): void };
    cfg.set('settings.alerts', { routes: { quota: 'judge' } });
    h.settled({ agent: 'a2', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm2' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows().at(-1)).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm2', route: 'judge' });
    cfg.set('settings.alerts.enabled', false);
    h.supervise({ type: 'circuit-broken', agentId: 'zz', consecutiveCrashes: 9 });
    expect(h.rows().some((r) => r.subject === 'zz')).toBe(false);
    await h.dispose();
  });
});