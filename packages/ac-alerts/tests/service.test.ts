// ============================================================
// ac-alerts/tests/service.test.ts —— 枢轴宿主行全链（方案 B）
// 告警源帧 / 监护事件 → 分类 / 聚合 / 阈值 / 安静窗 / reopen → 四出口 → 记账 / 帧 /
// 摘要判定信（deliverSystem 替身）→ 健康复位 / 安静窗闭卷 / 判定降级 / 回环免疫。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, Service } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { AlertsService } from '../src/service.ts';
import { readAlertsFile } from '../src/backoff.ts';
import { alertsFile, alertsStatsFile, type AlertRecord, type RunSettledView, type SuperviseEventView } from '../src/contract.ts';

const ROOT = path.join('sandbox', 'test-alerts-svc-' + process.pid);
const T0 = 1_700_000_000_000;
let clock = T0;
const now = (): number => clock;

async function waitUntil(pred: () => boolean, timeoutMs = 3_000, pollMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 15));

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

const receptionSettled = (h: Harness, over: Partial<RunSettledView>): void =>
  h.settled({ agent: 'reception', conversationId: h.inbound.receptionConv, ...over });

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  clock = T0;
});
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); });

describe('upstream 聚合 / 分级（方案 B 核心）', () => {
  it('今晚实例：同 conv、同 provider、同 ETIMEDOUT 两次（zai-coding-cn）→ 一卷 count=2、全程 silent、零判定信、零帧重复', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn', conversationId: '01a2c6ca-6e96' });
    clock += 9 * 60_000 + 51_000;
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn', conversationId: '01a2c6ca-6e96' });
    await tick();
    const rows = h.rows();
    expect(rows.map((r) => r.event)).toEqual(['raised', 'repeat']);
    expect(new Set(rows.map((r) => r.alertId)).size).toBe(1);
    expect(rows[1]).toMatchObject({ kind: 'run-error', origin: 'upstream', sig: 'ETIMEDOUT', subject: 'zai-coding-cn', severity: 'info', route: 'silent', count: 2 });
    expect(rows[1]!.occurrences).toHaveLength(2);
    expect(h.inbound.letters).toHaveLength(0);
    expect(h.frames).toHaveLength(1); // repeat 不发帧
    await h.dispose();
  });

  it('非覆盖 provider（deepseek）：1-2 次 silent；第 3 次 escalated → judge-digest 一封摘要信（含 occurrences 时间线、指示静默闭卷）', async () => {
    const h = await boot();
    h.settled({ agent: 'a1', conversationId: 'c1', finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    h.settled({ agent: 'a2', conversationId: 'c2', finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    clock += 60_000;
    expect(h.inbound.letters).toHaveLength(0);
    h.settled({ agent: 'a1', conversationId: 'c1', finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const letter = h.inbound.letters[0]!;
    expect(letter.msgId).toBe('alert-' + h.rows()[0]!.alertId + '-1');
    expect(letter.text).toMatch(/\[系统告警 #\d+\] run 异常中止 · deepseek/);
    expect(letter.text).toContain('累计 3 次');
    expect(letter.text).toContain('最近记录（最近 5 条）');
    expect(letter.text).toContain('摘要已含现场事实，无需 read_conversation');
    expect(letter.text).toContain('不要 send_reply、不要向运营者推送');
    expect(letter.text).toContain('resolve_alert{alert_id:"' + h.rows()[0]!.alertId + '"');
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 1, severity: 'warn', route: 'judge-digest', convs: ['c1', 'c2'] });
    // 继续累计到 10 次 → escalate 升级（需人介入）
    for (let i = 4; i <= 10; i++) h.settled({ agent: 'a1', finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    await waitUntil(() => h.inbound.letters.length === 2);
    expect(h.inbound.letters[1]!.text).toContain('升级（需人介入）');
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 2, severity: 'actionable', route: 'escalate', count: 10 });
    await h.dispose();
  });

  it('provider 覆盖可调阈值/静默（config: providerOverrides）', async () => {
    const h = await boot({ settings: { alerts: { providerOverrides: { glm: { digestThreshold: 2 } } } } });
    h.settled({ finish: 'error', error: 'LLM HTTP 500: boom', provider: 'glm' });
    expect(h.inbound.letters).toHaveLength(0);
    h.settled({ finish: 'error', error: 'LLM HTTP 500: boom', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]).toMatchObject({ origin: 'upstream', sig: 'HTTP_5XX', subject: 'glm', route: 'silent' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 1, route: 'judge-digest', count: 2 });
    await h.dispose();
  });
});

describe('四出口（silent / judge-digest / operator / escalate）', () => {
  it('account（quota / auth）→ operator：即发一封告知运营者的信（send_reply 一句告知后闭卷）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: insufficient quota', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]).toMatchObject({ event: 'raised', kind: 'quota', origin: 'account', severity: 'actionable', subject: 'glm', route: 'operator', count: 1 });
    expect(h.inbound.letters[0]!.text).toContain('[系统告警 #1] 额度耗尽 · glm');
    expect(h.inbound.letters[0]!.text).toContain('需告知运营者');
    expect(h.inbound.letters[0]!.text).toContain('send_reply');
    await h.dispose();
  });

  it('rate-limit（429 非耗尽）→ upstream HTTP_429 silent（不投判定）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 429: slow down', provider: 'glm' });
    await tick();
    expect(h.rows()[0]).toMatchObject({ kind: 'rate-limit', origin: 'upstream', sig: 'HTTP_429', subject: 'glm', severity: 'info', route: 'silent' });
    expect(h.inbound.letters).toHaveLength(0);
    await h.dispose();
  });

  it('platform：未知 run 错误 → judge-digest（[系统告警] 信）；circuit-broken → escalate；heartbeat-lost → judge-digest', async () => {
    const h = await boot();
    // 模型返回空响应 = platform UNKNOWN（主体 agent）
    h.settled({ finish: 'error', error: '模型返回空响应', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]).toMatchObject({ kind: 'run-error', origin: 'platform', sig: 'UNKNOWN', subject: 'a1', severity: 'warn', route: 'judge-digest' });
    const l1 = h.inbound.letters[0]!;
    expect(l1.text).toContain('[系统告警 #1] run 异常中止 · a1');
    expect(l1.text).toContain('经入向通道投递（不是用户发言）');
    expect(l1.text).toContain('resolve_alert{alert_id:"' + h.rows()[0]!.alertId);
    expect(l1.msgId).toBe('alert-' + h.rows()[0]!.alertId + '-0');
    h.settled({ agent: 'a2', finish: 'error', error: '模型返回空响应', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 2);
    h.supervise({ type: 'declared-dead', agentId: 'a3', reason: 'heartbeat-lost' });
    await waitUntil(() => h.inbound.letters.length === 3);
    expect(h.rows().at(-1)).toMatchObject({ kind: 'shell-crash', origin: 'platform', sig: 'HEARTBEAT_LOST', route: 'judge-digest' });
    expect(h.inbound.letters[2]!.text).toContain('[系统告警');
    expect(h.inbound.letters[2]!.text).toContain('Agent 壳崩溃 · a3');
    h.supervise({ type: 'circuit-broken', agentId: 'a4', consecutiveCrashes: 3 });
    await waitUntil(() => h.inbound.letters.length === 4);
    expect(h.rows().at(-1)).toMatchObject({ kind: 'shell-crash', sig: 'CIRCUIT_BROKEN', severity: 'actionable', route: 'escalate' });
    expect(h.inbound.letters[3]!.text).toContain('升级（需人介入）');
    await h.dispose();
  });

  it('入向通道缺席 / system 通道未就绪 → 非 silent 出口截流为 silent（零判定信）', async () => {
    const noInbound = await boot({}, { inbound: false });
    noInbound.settled({ finish: 'error', error: '模型返回空响应' });
    expect(noInbound.rows()[0]).toMatchObject({ route: 'silent' });
    await noInbound.dispose();
    const notReady = await boot();
    notReady.inbound.ready = false;
    notReady.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    expect(notReady.rows()[0]).toMatchObject({ route: 'silent' });
    expect(notReady.inbound.letters).toHaveLength(0);
    await notReady.dispose();
  });

  it('settings.alerts.enabled=false → 行在场但不记账不通知', async () => {
    const h = await boot({ settings: { alerts: { enabled: false } } });
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    h.supervise({ type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    expect(h.rows()).toHaveLength(0);
    expect(h.frames).toHaveLength(0);
    await h.dispose();
  });
});

describe('自动闭卷 / 安静窗 / reopen / 判定降级 / 回环', () => {
  it('健康信号：upstream 卷同 provider completed 复位；platform run 卷同 agent completed 复位；异 provider 不复位', async () => {
    const h = await boot();
    // upstream ETIMEDOUT on deepseek（silent，开卷）——同 provider 成功才复位
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    expect(h.svc.open()).toHaveLength(1);
    h.settled({ finish: 'completed', provider: 'other' });
    expect(h.svc.open()).toHaveLength(1);
    h.settled({ agent: 'a9', finish: 'completed', provider: 'deepseek' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(h.svc.open()).toHaveLength(0);
    // 平台未知错误（a1）：同 agent completed 复位
    h.settled({ agent: 'b1', finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.svc.open()).toHaveLength(1);
    h.settled({ agent: 'b1', finish: 'completed' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('安静窗自动闭卷：lastAt 起 30min（upstream）/ 10min（platform）到期 → resolved(quiet)', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' });
    h.settled({ agent: 'b1', finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 1);
    clock += 10 * 60_000;
    expect(h.svc.open().map((r) => r.kind)).toEqual(['run-error']); // platform 卷已安静闭卷
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'quiet' });
    clock += 20 * 60_000;
    expect(h.svc.open()).toHaveLength(0);
    expect(h.rows().filter((r) => r.reason === 'quiet')).toHaveLength(2);
    await h.dispose();
  });

  it('resolved 后复现 reopen 同 id：判定者 resolve 后 10min 内同键再发 → reopened（不换 id、不重复通知）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const id = h.rows()[0]!.alertId;
    expect(h.svc.resolve(id, 'judge')).toMatchObject({ event: 'resolved', reason: 'judge' });
    clock += 10 * 60_000;
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'deepseek' });
    await tick();
    const last = h.rows().at(-1)!;
    expect(last).toMatchObject({ event: 'reopened', alertId: id, count: 4, level: 1 });
    expect(h.inbound.letters).toHaveLength(1); // reopen 默认抑制通知（未跨新阈值）
    await h.dispose();
  });

  it('冷却阶梯（platform 卷）：5m 内复现 repeat；过期 escalated（level 1）再投一次（msgId 进位）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: '模型返回空响应' }); // platform UNKNOWN sig，subject a1
    await waitUntil(() => h.inbound.letters.length === 1);
    clock += 60_000;
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await tick();
    expect(h.inbound.letters).toHaveLength(1);
    clock += 5 * 60_000;
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 2);
    expect(h.rows().at(-1)).toMatchObject({ event: 'escalated', level: 1, count: 3 });
    expect(h.inbound.letters[1]!.msgId).toBe(h.inbound.letters[0]!.msgId.replace(/-0$/, '-1'));
    await h.dispose();
  });

  it('maxPerHour 全局闸：超额后新告警截流为 silent（零新判定信）', async () => {
    const h = await boot({ settings: { alerts: { maxPerHour: 1 } } });
    h.settled({ agent: 'a1', finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 1);
    h.settled({ agent: 'a2', finish: 'error', error: '模型返回空响应' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'raised', subject: 'a2', route: 'silent' });
    expect(h.inbound.letters).toHaveLength(1);
    await h.dispose();
  });

  it('判定会话收束：error 不产新告警（回环防线）；completed = 健康信号；撞 QUOTA → 最近告警 judgeDegraded（此后 silent）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 2);
    receptionSettled(h, { run: 'rj', finish: 'error', error: 'LLM HTTP 500: judge boom', provider: 'glm' });
    expect(h.svc.open().map((r) => r.kind).sort()).toEqual(['quota', 'run-error']); // 500 不触发降级、不产新告警
    const lastDispatched = h.svc.open().map((r) => r.alertId);
    receptionSettled(h, { run: 'rj2', finish: 'error', error: 'LLM HTTP 402: out of quota', provider: 'glm' });
    expect(h.rows().at(-1)).toMatchObject({ event: 'degraded', judgeDegraded: true, route: 'silent' });
    expect(h.frames.at(-1)).toMatchObject({ event: 'degraded' });
    // 已降级不重复记账
    receptionSettled(h, { run: 'rj3', finish: 'error', error: 'LLM HTTP 402: still', provider: 'glm' });
    expect(h.rows().filter((r) => r.event === 'degraded')).toHaveLength(1);
    // 判定会话 completed = 健康信号（glm quota 卷复位）
    receptionSettled(h, { run: 'rj4', finish: 'completed', provider: 'glm' });
    expect(h.svc.open().map((r) => r.kind)).toEqual(['run-error']);
    expect(lastDispatched).toHaveLength(2);
    await h.dispose();
  });
});

describe('监护事件源 / 处置 / 折叠 / 热更', () => {
  it('idle-exit / 有意重启(42) / code 0 不告警；respawned→adopted 链上的 adopted 不复位；脱离链的 adopted 复位', async () => {
    const h = await boot({ settings: { alerts: { routes: { 'shell-crash': 'silent' } } } });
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

  it('shell-exit 与 circuit-broken 同 agent 同卷（kind|subject）；同 agent completed 复位', async () => {
    const h = await boot({ settings: { alerts: { routes: { 'shell-crash': 'silent' } } } });
    h.supervise({ type: 'shell-exit', agentId: 'a1', code: null, signal: 'SIGSEGV' });
    h.supervise({ type: 'circuit-broken', agentId: 'a1', consecutiveCrashes: 3 });
    expect(h.rows().map((r) => r.event)).toEqual(['raised', 'repeat']);
    expect(h.rows()[1]!.detail).toContain('熔断');
    h.settled({ agent: 'a1', finish: 'completed' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('resolve(alertId) 登记处置 → 闭卷入账；非开卷 id = null；receptionAgentId 读 inbound.reception', async () => {
    const h = await boot({ inbound: { reception: { agentId: 'reception' } } });
    expect(h.svc.receptionAgentId()).toBe('reception');
    h.settled({ finish: 'error', error: '模型返回空响应' });
    await waitUntil(() => h.inbound.letters.length === 1);
    const id = h.rows()[0]!.alertId;
    expect(h.svc.resolve('nope', 'judge')).toBeNull();
    expect(h.svc.resolve(id, 'judge')).toMatchObject({ event: 'resolved', reason: 'judge' });
    expect(h.svc.open()).toHaveLength(0);
    await h.dispose();
  });

  it('receptionAgentId：inbound.reception 缺席 → undefined（resolve_alert 门控空集）', async () => {
    const h = await boot();
    expect(h.svc.receptionAgentId()).toBeUndefined();
    await h.dispose();
  });

  it('boot 折叠重建开卷状态（宿主换代：同卷续计而非新卷）', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' });
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' });
    await h.dispose();
    clock += 60_000;
    const h2 = await boot();
    expect(h2.svc.open()).toMatchObject([{ count: 2, origin: 'upstream', sig: 'ETIMEDOUT' }]);
    h2.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' });
    expect(h2.rows().at(-1)).toMatchObject({ event: 'repeat', count: 3 });
    await h2.dispose();
  });

  it('config/changed 热更：路由覆盖热生效（quota 显式 silent）；enabled 关闭即时生效', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    await waitUntil(() => h.inbound.letters.length === 1);
    expect(h.rows()[0]!.route).toBe('operator');
    const cfg = h.ctx.get('config') as { set(k: string, v: unknown): void };
    cfg.set('settings.alerts.routes', { quota: 'silent' });
    h.settled({ agent: 'a2', finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm2' });
    await tick();
    expect(h.rows().at(-1)).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm2', route: 'silent' });
    expect(h.inbound.letters).toHaveLength(1);
    cfg.set('settings.alerts.enabled', false);
    h.supervise({ type: 'circuit-broken', agentId: 'zz', consecutiveCrashes: 9 });
    expect(h.rows().some((r) => r.subject === 'zz')).toBe(false);
    await h.dispose();
  });
});

describe('旁路源 timer-health 并入告警账（cr-2228）', () => {
  it('断档 → platform / info / silent 只入账（零判定信）；自检通过 → 健康复位闭卷', async () => {
    const h = await boot();
    h.svc.timerHealth({ issues: 2, keys: ['alpha/t1[GAP]', 'beta/t2[SILENT]'], windowHours: 6 });
    const row = h.rows()[0]!;
    expect(row).toMatchObject({
      event: 'raised', kind: 'timer-health', origin: 'platform', sig: 'TIMER_GAP',
      subject: 'timer', severity: 'info', route: 'silent',
    });
    expect(row.agentId).toBeUndefined();
    expect(row.detail).toContain('2 个条目');
    expect(row.detail).toContain('alpha/t1[GAP]');
    expect(h.inbound.letters).toHaveLength(0);
    expect(h.svc.open()).toMatchObject([{ kind: 'timer-health' }]);
    clock += 60_000;
    h.svc.timerHealthHealthy();
    expect(h.svc.open()).toHaveLength(0);
    expect(h.rows().at(-1)).toMatchObject({ event: 'resolved', reason: 'healthy' });
    await h.dispose();
  });

  it('issues=0 / enabled=false 不入账', async () => {
    const h0 = await boot();
    h0.svc.timerHealth({ issues: 0, keys: [], windowHours: 6 });
    expect(h0.rows()).toHaveLength(0);
    await h0.dispose();
    const h1 = await boot({ settings: { alerts: { enabled: false } } });
    h1.svc.timerHealth({ issues: 1, keys: ['x'], windowHours: 6 });
    expect(h1.rows()).toHaveLength(0);
    await h1.dispose();
  });
});

describe('统计投影（meta/alerts-stats.json + stats()，cr-2228）', () => {
  it('记账后刷新派生统计：开卷折叠 / 24h 按 origin·provider / 7 天日报桶', async () => {
    const h = await boot();
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn', conversationId: 'c1' });
    h.settled({ finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn', conversationId: 'c2' });
    h.svc.timerHealth({ issues: 1, keys: ['alpha/t1[GAP]'], windowHours: 6 });
    const stats = h.svc.stats();
    expect(stats.totals).toMatchObject({ lines: 3, raised: 2, repeat: 1, resolved: 0 });
    expect(stats.open.count).toBe(2);
    expect(stats.open.by_severity).toEqual({ info: 2 });
    expect(stats.open.by_origin).toEqual({ upstream: 1, platform: 1 });
    expect(stats.open.items).toHaveLength(2);
    expect(stats.last_24h.events).toBe(3);
    expect(stats.last_24h.by_provider['zai-coding-cn']).toBe(2);
    expect(stats.last_24h.by_sig['ETIMEDOUT']).toBe(2);
    expect(stats.daily).toHaveLength(7);
    expect(stats.daily[0]!.events).toBe(3); // 当日桶
    const file = JSON.parse(fs.readFileSync(alertsStatsFile(ROOT), 'utf-8')) as { open: { count: number } };
    expect(file.open.count).toBe(2);
    await h.dispose();
  });
});
