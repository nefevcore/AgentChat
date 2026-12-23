// ============================================================
// ac-alerts/tests/service.test.ts —— 枢轴宿主行全链（cr-1984）
// 告警源帧 / 监护事件 → 去重 / 冷却 → 路由 → 记账 / 广播 / 判定信投递 →
// 健康复位 / 判定降级 / 回环免疫 / 重投。裸 Context 装 AlertsService + ConfigService；
// fake 邮局 / 服务台（不起真壳）。数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { readSystemEventsSince } from 'ac-system-events';
import { isEventEnvelope } from 'ac-envelope-core';
import { AlertsService, type DeskLike, type PostOfficeLike } from '../src/service.ts';
import { readAlertsFile } from '../src/backoff.ts';
import { alertsFile, alertsStateFile, type AlertRecord, type RunSettledView, type SuperviseEventView } from '../src/contract.ts';

const ROOT = path.join('sandbox', 'test-alerts-svc-' + process.pid);
const T0 = 1_700_000_000_000;
let clock = T0;
const now = (): number => clock;

/** 谓词轮询（重投链 / 异步投递的正断言） */
async function waitUntil(pred: () => boolean, timeoutMs = 3_000, pollMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 15));

class FakePostOffice implements PostOfficeLike {
  readonly dispatched: Array<Record<string, unknown>> = [];
  /** 非 0 时：接下来 N 次 dispatch 返回 rejected（永久拒收——触发重投链） */
  rejectTimes = 0;
  async dispatch(envelope: unknown): Promise<Array<{ channel: string; reason?: string }>> {
    this.dispatched.push(envelope as Record<string, unknown>);
    if (this.rejectTimes > 0) {
      this.rejectTimes -= 1;
      return [{ channel: 'rejected', reason: '永久拒收（测试）' }];
    }
    return [{ channel: 'direct' }];
  }
}
class FakeDesk implements DeskLike {
  readonly frames: Array<{ svc: string; payload: unknown }> = [];
  async handle(frame: { svc: string; reqId?: string; payload: unknown }): Promise<unknown> {
    this.frames.push(frame);
    return { ok: true };
  }
}

interface Harness {
  ctx: Context;
  svc: AlertsService;
  po: FakePostOffice;
  desk: FakeDesk;
  frames: AlertRecord[];
  settled(over: Partial<RunSettledView> & { agent?: string }): void;
  supervise(e: SuperviseEventView): void;
  rows(): AlertRecord[];
  sysAlerts(): Array<{ kind: string; payload?: Record<string, unknown>; agentId?: string }>;
  dispose(): Promise<void>;
}

async function boot(config: Record<string, unknown> = {}, agents: string[] = []): Promise<Harness> {
  fs.mkdirSync(ROOT, { recursive: true });
  for (const a of agents) fs.mkdirSync(path.join(ROOT, 'agents', a), { recursive: true });
  if (Object.keys(config).length > 0) fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify(config), 'utf-8');
  const po = new FakePostOffice();
  const desk = new FakeDesk();
  const ctx = new Context();
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends AlertsService {
    constructor(c: Context) { super(c, { dataRoot: ROOT, postOffice: po, desk, now, retryDelaysMs: [5, 5, 5] }); }
  });
  await Promise.all([f1, f2]);
  const frames: AlertRecord[] = [];
  ctx.on('alert/raised', (r) => frames.push(r));
  return {
    ctx, svc: ctx.get('alerts') as AlertsService, po, desk, frames,
    settled: (over) => {
      const { agent, ...view } = over;
      ctx.emit('post-office/frame-projected', {
        agentId: agent ?? 'a1',
        frame: { type: 'run/settled', data: { args: [{ agent: agent ?? 'a1', conversationId: 'c-' + (agent ?? 'a1'), run: 'r1', ...view }] } },
      });
    },
    supervise: (e) => { ctx.emit('host/supervise-event', e); },
    rows: () => readAlertsFile(alertsFile(ROOT)),
    sysAlerts: () => readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'alert'),
    dispose: async () => { await f2.dispose(); await f1.dispose(); },
  };
}

/** 判定者配置：settings.alerts.judgeAgentId + 在场 agent 目录 */
const JUDGE = { settings: { alerts: { judgeAgentId: 'judge' } } };

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  clock = T0;
});
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('额度类（默认 notify-only）', () => {
  it('402 → alerts.jsonl 1 行 + system-events 1 行 + alert/raised 帧 + 零判定 run', async () => {
    const h = await boot(JUDGE, ['judge']);
    h.settled({ finish: 'error', error: 'LLM HTTP 402: insufficient quota', provider: 'glm' });
    await tick();
    expect(h.rows()).toHaveLength(1);
    expect(h.rows()[0]).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm', route: 'notify-only', count: 1, agentId: 'a1', provider: 'glm' });
    expect(h.sysAlerts()).toHaveLength(1);
    expect(h.sysAlerts()[0]!.payload).toMatchObject({ alertKind: 'quota', subject: 'glm', route: 'notify-only', count: 1 });
    expect(h.sysAlerts()[0]!.payload!.summary).toContain('额度耗尽 · glm');
    expect(h.sysAlerts()[0]!.agentId).toBeUndefined(); // 额度类跨 Agent：全局公告
    expect(h.frames).toHaveLength(1);
    expect(h.po.dispatched).toHaveLength(0);
    expect(h.desk.frames).toHaveLength(0);
    await h.dispose();
  });

  it('3 个 Agent 同 provider 同挂 → 一条开卷告警 count=3（raised + 2 repeat），通知只发一次', async () => {
    const h = await boot({}, []);
    h.settled({ agent: 'a1', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ agent: 'a2', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ agent: 'a3', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await tick();
    const rows = h.rows();
    expect(rows.map((r) => r.event)).toEqual(['raised', 'repeat', 'repeat']);
    expect(new Set(rows.map((r) => r.alertId)).size).toBe(1);
    expect(rows[2]).toMatchObject({ count: 3, agentId: 'a3' });
    expect(h.sysAlerts()).toHaveLength(1);
    expect(h.frames).toHaveLength(1);
    await h.dispose();
  });

  it('同 provider 的 completed 收束 → 健康复位闭卷；异 provider 不复位', async () => {
    const h = await boot({}, []);
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ finish: 'completed', provider: 'other' });
    expect(h.svc.open()).toHaveLength(1);
    h.settled({ agent: 'a9', finish: 'completed', provider: 'glm' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(h.svc.open()).toHaveLength(0);
    expect(h.sysAlerts()).toHaveLength(1); // 闭卷只记账
    await h.dispose();
  });

  it('settings.alerts.enabled=false → 行在场但不记账不通知', async () => {
    const h = await boot({ settings: { alerts: { enabled: false } } }, []);
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    expect(h.rows()).toHaveLength(0);
    expect(h.sysAlerts()).toHaveLength(0);
    await h.dispose();
  });

  it('settings.alerts.routes.quota=judge 显式开启 → 额度类也投判定', async () => {
    const h = await boot({ settings: { alerts: { judgeAgentId: 'judge', routes: { quota: 'judge' } } } }, ['judge']);
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await waitUntil(() => h.po.dispatched.length === 1);
    expect(h.rows()[0]!.route).toBe('judge');
    await h.dispose();
  });
});

describe('判定路由（judge）', () => {
  it('run 异常中止 → 判定会话登记（origin agent:alerts-global）+ 事件信封（origin alert / queue / meta.alertId）+ 判定会话 uuid 持久', async () => {
    const h = await boot(JUDGE, ['judge']);
    h.settled({ finish: 'error', error: '模型返回空响应', provider: 'glm' });
    await waitUntil(() => h.po.dispatched.length === 1);
    const env = h.po.dispatched[0]!;
    expect(isEventEnvelope(env)).toBe(true);
    expect(env).toMatchObject({ to: 'judge', origin: 'alert', delivery: 'queue', requestId: expect.stringMatching(/^alert-al-/) });
    expect(typeof env.uuid).toBe('string');
    expect(String(env.text)).toContain('[系统告警 #1] run 异常中止 · a1');
    expect(String(env.text)).toContain('alert_resolve{alert_id:"' + h.rows()[0]!.alertId);
    expect((env.payload as { meta: Record<string, unknown> }).meta).toMatchObject({ alertId: h.rows()[0]!.alertId, kind: 'run-error', subject: 'a1', seq: 1 });
    // 判定会话登记（singles 注册表——WebUI 可开）
    expect(h.desk.frames).toHaveLength(1);
    expect(h.desk.frames[0]!.svc).toBe('session.register');
    expect(h.desk.frames[0]!.payload).toEqual({ id: env.uuid, agentId: 'judge', origin: 'agent:alerts-global', participants: ['judge'], rebind: true });
    const state = JSON.parse(fs.readFileSync(alertsStateFile(ROOT), 'utf-8')) as { judgeConv: string };
    expect(state.judgeConv).toBe(env.uuid);
    expect(h.sysAlerts()[0]!.agentId).toBe('a1'); // agent 类 per-agent 作用域
    await h.dispose();
  });

  it('判定 Agent 缺席（未配置 / 不存在）→ 该告警 notify-only', async () => {
    const noJudge = await boot({}, []);
    noJudge.settled({ finish: 'error', error: 'x' });
    expect(noJudge.rows()[0]!.route).toBe('notify-only');
    await noJudge.dispose();
    const missing = await boot(JUDGE, []); // 配置了 judge 但 agents/judge 不在场
    missing.settled({ finish: 'error', error: 'x' });
    expect(missing.rows()[0]!.route).toBe('notify-only');
    await missing.dispose();
  });

  it('判定者缺省 = 入向判定者（inbound.reception.agentId）', async () => {
    const h = await boot({ inbound: { reception: { agentId: 'reception' } } }, ['reception']);
    expect(h.svc.config().judgeAgentId).toBe('reception');
    h.settled({ finish: 'error', error: 'x' });
    await waitUntil(() => h.po.dispatched.length === 1);
    expect(h.po.dispatched[0]).toMatchObject({ to: 'reception' });
    await h.dispose();
  });

  it('判定 run 撞 QUOTA → 该告警 judgeDegraded；此后复现只 notify-only（不再投判定）；判定 run 的 error 不产新告警', async () => {
    const h = await boot(JUDGE, ['judge']);
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.po.dispatched.length === 1);
    const alertId = h.rows()[0]!.alertId;
    const requestId = String(h.po.dispatched[0]!.requestId);
    const judgeConv = String(h.po.dispatched[0]!.uuid);
    // 判定 run 收束 error 402（origin alert——免疫；envelopeId 回锚）
    h.ctx.emit('post-office/frame-projected', {
      agentId: 'judge',
      frame: { type: 'run/settled', data: { args: [{ agent: 'judge', conversationId: judgeConv, run: 'rj', finish: 'error', error: 'LLM HTTP 402: out of quota', provider: 'glm', origin: 'alert', envelopeId: requestId }] } },
    });
    expect(h.rows().at(-1)).toMatchObject({ event: 'degraded', alertId, judgeDegraded: true, route: 'notify-only' });
    expect(new Set(h.rows().map((r) => r.alertId)).size).toBe(1); // 无新告警（回环防线）
    expect(h.sysAlerts()).toHaveLength(2); // raised + degraded 通知
    // 冷却过期后复现：escalated 但 notify-only——零判定信
    clock += 5 * 60_000 + 1;
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', alertId, level: 1, route: 'notify-only' });
    expect(h.po.dispatched).toHaveLength(1);
    await h.dispose();
  });

  it('判定 run 正常完成 = 健康信号（复位同 provider 额度告警）', async () => {
    const h = await boot({ settings: { alerts: { judgeAgentId: 'judge' } } }, ['judge']);
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.settled({ finish: 'error', error: 'boom' });
    await waitUntil(() => h.po.dispatched.length === 1);
    const judgeConv = String(h.po.dispatched[0]!.uuid);
    h.ctx.emit('post-office/frame-projected', {
      agentId: 'judge',
      frame: { type: 'run/settled', data: { args: [{ agent: 'judge', conversationId: judgeConv, run: 'rj', finish: 'completed', provider: 'glm' }] } },
    });
    expect(h.rows().filter((r) => r.event === 'resolved').map((r) => r.kind)).toEqual(['quota']);
    expect(h.svc.open().map((r) => r.kind)).toEqual(['run-error']);
    await h.dispose();
  });

  it('冷却阶梯：5m 内复现只累计；过期 escalated（level 1）再投一次；判定信幂等键 = alertId×level', async () => {
    const h = await boot(JUDGE, ['judge']);
    h.settled({ finish: 'error', error: 'e1' });
    await waitUntil(() => h.po.dispatched.length === 1);
    clock += 60_000;
    h.settled({ finish: 'error', error: 'e2' });
    await tick();
    expect(h.po.dispatched).toHaveLength(1);
    clock += 5 * 60_000;
    h.settled({ finish: 'error', error: 'e3' });
    await waitUntil(() => h.po.dispatched.length === 2);
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 1, count: 3 });
    expect(h.po.dispatched[1]!.requestId).toBe(String(h.po.dispatched[0]!.requestId).replace(/-0$/, '-1'));
    expect(h.po.dispatched[1]!.uuid).toBe(h.po.dispatched[0]!.uuid);
    expect(h.desk.frames).toHaveLength(1); // 登记幂等（同判定者进程内一次）
    await h.dispose();
  });

  it('maxPerHour 全局闸：超额后新告警降为 notify-only', async () => {
    const h = await boot({ settings: { alerts: { judgeAgentId: 'judge', maxPerHour: 1 } } }, ['judge']);
    h.settled({ agent: 'a1', finish: 'error', error: 'e1' });
    await waitUntil(() => h.po.dispatched.length === 1);
    h.settled({ agent: 'a2', finish: 'error', error: 'e2' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'raised', subject: 'a2', route: 'notify-only' });
    expect(h.po.dispatched).toHaveLength(1);
    await h.dispose();
  });

  it('投递被永久拒收 → 2/4/8s 同 requestId 单链重投（测试缩为 5ms×3）→ 超限记 undelivered', async () => {
    const h = await boot(JUDGE, ['judge']);
    h.po.rejectTimes = 4; // 首发 + 三次重投全部拒收
    h.settled({ finish: 'error', error: 'e1' });
    await waitUntil(() => h.rows().some((r) => r.event === 'undelivered'));
    expect(h.po.dispatched).toHaveLength(4); // 首发 + 3 重投
    expect(new Set(h.po.dispatched.map((e) => e.requestId)).size).toBe(1);
    expect(h.rows().at(-1)).toMatchObject({ event: 'undelivered', undelivered: true });
    expect(h.sysAlerts()).toHaveLength(1); // undelivered 只记账
    await h.dispose();
  });

  it('邮局缺席（options 无 postOffice）→ 全部 notify-only', async () => {
    fs.mkdirSync(ROOT, { recursive: true });
    const ctx = new Context();
    const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
    const f2 = ctx.plugin(class extends AlertsService { constructor(c: Context) { super(c, { dataRoot: ROOT, now }); } });
    await Promise.all([f1, f2]);
    const svc = ctx.get('alerts') as AlertsService;
    ctx.emit('post-office/frame-projected', { agentId: 'a1', frame: { type: 'run/settled', data: { args: [{ agent: 'a1', finish: 'error', error: 'x' }] } } });
    expect(svc.open()[0]!.route).toBe('notify-only');
    await f2.dispose(); await f1.dispose();
  });
});

describe('监护事件源（host/supervise-event）', () => {
  it('declared-dead(heartbeat-lost) → shell-crash 投判定；其 run-end（origin alert）不回环', async () => {
    const h = await boot(JUDGE, ['judge', 'a1']);
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    await waitUntil(() => h.po.dispatched.length === 1);
    expect(h.rows()[0]).toMatchObject({ kind: 'shell-crash', subject: 'a1', route: 'judge' });
    expect(h.sysAlerts()[0]!.agentId).toBe('a1');
    const judgeConv = String(h.po.dispatched[0]!.uuid);
    h.ctx.emit('post-office/frame-projected', {
      agentId: 'judge',
      frame: { type: 'run/settled', data: { args: [{ agent: 'judge', conversationId: judgeConv, run: 'rj', finish: 'error', error: 'LLM HTTP 500: x', origin: 'alert' }] } },
    });
    expect(h.svc.open()).toHaveLength(1); // 判定 run 失败不是新告警；500 不触发降级
    expect(h.rows()).toHaveLength(1);
    await h.dispose();
  });

  it('idle-exit / 有意重启(42) / code 0 不告警；respawned→adopted 链上的 adopted 不复位；脱离链的 adopted 复位', async () => {
    const h = await boot({}, ['a1']);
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
    const h = await boot({}, []);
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
  it('resolve(alertId) 登记处置 → 闭卷入账；非开卷 id = null', async () => {
    const h = await boot({}, []);
    h.settled({ finish: 'error', error: 'x' });
    const id = h.rows()[0]!.alertId;
    expect(h.svc.resolve('nope', 'judge')).toBeNull();
    expect(h.svc.resolve(id, 'judge')).toMatchObject({ event: 'resolved', reason: 'judge' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('boot 折叠尾段重建开卷状态（宿主换代：同键复现续卷而非新卷）', async () => {
    const h = await boot({}, []);
    h.settled({ finish: 'error', error: 'x' });
    h.settled({ finish: 'error', error: 'x' });
    await h.dispose();
    clock += 60_000;
    const h2 = await boot({}, []);
    expect(h2.svc.open()).toMatchObject([{ count: 2 }]);
    h2.settled({ finish: 'error', error: 'x' });
    expect(h2.rows().at(-1)).toMatchObject({ event: 'repeat', count: 3 });
    await h2.dispose();
  });

  it('config/changed 热更：判定者变更 → 下次投递 rebind 登记；enabled 关闭即时生效', async () => {
    const h = await boot(JUDGE, ['judge', 'judge2']);
    h.settled({ finish: 'error', error: 'e1' });
    await waitUntil(() => h.po.dispatched.length === 1);
    const cfg = h.ctx.get('config') as { set(k: string, v: unknown): void };
    cfg.set('settings.alerts', { judgeAgentId: 'judge2' });
    clock += 5 * 60_000 + 1;
    h.settled({ finish: 'error', error: 'e2' });
    await waitUntil(() => h.po.dispatched.length === 2);
    expect(h.po.dispatched[1]).toMatchObject({ to: 'judge2' });
    expect(h.desk.frames).toHaveLength(2);
    expect(h.desk.frames[1]!.payload).toMatchObject({ agentId: 'judge2', rebind: true, id: h.po.dispatched[0]!.uuid });
    cfg.set('settings.alerts.enabled', false);
    h.supervise({ type: 'circuit-broken', agentId: 'zz', consecutiveCrashes: 9 });
    expect(h.rows().some((r) => r.subject === 'zz')).toBe(false);
    await h.dispose();
  });
});
