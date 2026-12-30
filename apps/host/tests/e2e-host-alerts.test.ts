// ============================================================
// e2e-host-alerts.test.ts —— 内部告警枢轴行在**真宿主 boot** 中的全链
//
// 裸 Context 用例（packages/ac-alerts/tests）覆盖了枢轴逻辑；这里锁定真宿主行集下的
// 接线：host.yml 派生行 alerts / alerts-face 激活、契约缓存含 resolve_alert（门控 = 入向
// 判定者）、监护事件经 ctx.emit 到达枢轴、judge 路由的判定信经入向通道（system 通道 →
// inbound 行 → 真邮局）落 outbox、判定会话 run-end 不回环、system-events 零 alert 行。
// orchestrate:false（不拉真壳——判定信以 outbox 滞留形态观察）。数据根恒 sandbox。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { writeAgentConfig } from 'ac-agents-core';
import { readSystemEventsSince } from 'ac-system-events';
import { bootHost } from '../boot.ts';
import type { HostBootResult } from '../boot.ts';
import { readAlertsFile } from 'ac-alerts';

const HERE = path.resolve(__dirname, '../../..');
const CATALOG = path.join(HERE, 'apps/catalog/row-catalog.json');
const ROOT = path.join(HERE, 'sandbox', 'host-alerts-test-' + process.pid);

let host: HostBootResult | null = null;
afterEach(async () => {
  if (host !== null) { await host.close(); host = null; }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

interface AlertsFace {
  open(): Array<{ alertId: string; kind: string; subject: string; origin?: string; sig?: string; severity?: string; count: number; route: string }>;
}
interface FramePayload { agentId: string; frame: { type: string; data: { args: unknown[] } } }

function settled(h: HostBootResult, over: Record<string, unknown>): void {
  const agent = typeof over.agent === 'string' ? over.agent : 'a1';
  h.ctx.emit('post-office/frame-projected', {
    agentId: agent,
    frame: { type: 'run/settled', data: { args: [{ agent, conversationId: 'c-' + agent, run: 'r1', ...over }] } },
  } as FramePayload);
}
function outboxEnvelopes(): Array<Record<string, unknown>> {
  const dir = path.join(ROOT, 'outbox');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.tmp'))
    .map((n) => (JSON.parse(fs.readFileSync(path.join(dir, n), 'utf-8')) as { envelope: Record<string, unknown> }).envelope);
}
async function waitUntil(pred: () => boolean, timeoutMs = 5_000, pollMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时：条件始终不成立');
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
const alertEvents = (): number => readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'alert').length;
const rows = () => readAlertsFile(path.join(ROOT, 'meta', 'alerts.jsonl'));

/** 真宿主：判定者 = 入向判定者（inbound.reception.agentId）且在场；system 通道在场 = judge 路由入站口（窗口 0 立即投递） */
async function bootWithJudge(settings: Record<string, unknown> = {}, systemChannel = true): Promise<HostBootResult> {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  writeAgentConfig(ROOT, { id: 'judge', model: 'mock', rows: { include: ['host-face-client'] } });
  fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({
    inbound: {
      reception: { agentId: 'judge' },
      channels: systemChannel ? [{ id: 'alerts', adapter: 'system', mergeWindowMs: 0 }] : [],
    },
    settings: { alerts: settings },
  }, null, 2));
  return bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
}

describe('内部告警枢轴 × 真宿主 boot', () => {
  it('行集派生 alerts / alerts-face 激活；服务在 ctx；契约缓存含 resolve_alert（门控 = 入向判定者）', async () => {
    host = await bootWithJudge();
    expect(host.rowIds).toContain('alerts');
    expect(host.rowIds).toContain('alerts-face');
    const svc = host.ctx.get('alerts', false) as AlertsFace | undefined;
    expect(svc).toBeDefined();
    expect(svc!.open()).toEqual([]);
    const contract = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'host-face-contract.json'), 'utf-8')) as { tools: Array<{ name: string; gate?: { agents?: string[] }; parameters?: { required?: string[] } }> };
    const tool = contract.tools.find((t) => t.name === 'resolve_alert');
    expect(tool).toBeDefined();
    expect(tool!.gate).toEqual({ agents: ['judge'] });
    expect(tool!.parameters?.required).toEqual(['alert_id']);
    const sections = JSON.parse(fs.readFileSync(CATALOG, 'utf-8')) as { globalConfig: Array<{ id: string }>; globalConfigSections: Array<{ id: string }> };
    expect(sections.globalConfig.map((g) => g.id)).toContain('alerts');
    expect(sections.globalConfigSections.map((s) => s.id)).toContain('alerts');
  }, 60_000);

  it('upstream 瞬时（zai-coding-cn ETIMEDOUT）→ silent 记账零判定信；402（account）→ operator 判定信落 outbox；system-events 零 alert 行', async () => {
    host = await bootWithJudge();
    settled(host, { finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' });
    await new Promise((r) => setTimeout(r, 50));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ event: 'raised', kind: 'run-error', origin: 'upstream', sig: 'ETIMEDOUT', subject: 'zai-coding-cn', severity: 'info', route: 'silent' });
    expect(alertEvents()).toBe(0);
    expect(outboxEnvelopes()).toHaveLength(0);
    // 402 额度耗尽 → account / operator（告知运营者）
    settled(host, { finish: 'error', error: 'LLM HTTP 402: insufficient quota', provider: 'glm' });
    await waitUntil(() => outboxEnvelopes().length === 1);
    expect(rows().at(-1)).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm', origin: 'account', route: 'operator' });
    expect(alertEvents()).toBe(0);
    expect(String(outboxEnvelopes()[0]!.text)).toContain('需告知运营者');
  }, 60_000);

  it('3 个 Agent 同 provider 同挂 → 一条开卷告警 count=3（raised + 2 repeat）', async () => {
    host = await bootWithJudge();
    for (const a of ['a1', 'a2', 'a3']) settled(host, { agent: a, finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    const all = rows();
    expect(all.map((r) => r.event)).toEqual(['raised', 'repeat', 'repeat']);
    expect(new Set(all.map((r) => r.alertId)).size).toBe(1);
    expect(all[2]!.count).toBe(3);
    expect(alertEvents()).toBe(0);
  }, 60_000);

  it('declared-dead → 监护事件进枢轴 → 判定信经入向通道（system 通道 → inbound 行）落 outbox（origin inbound → 判定者 / 带入站锚 / 系统分支文案）；判定会话 run-end 不回环', async () => {
    host = await bootWithJudge();
    host.ctx.emit('host/supervise-event', { type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    await waitUntil(() => outboxEnvelopes().length === 1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ kind: 'shell-crash', subject: 'a1', origin: 'platform', sig: 'HEARTBEAT_LOST', route: 'judge-digest' });
    const letter = outboxEnvelopes()[0]!;
    expect(letter).toMatchObject({ to: 'judge', origin: 'inbound' });
    const meta = (letter.payload as { meta: Record<string, unknown> }).meta;
    expect(meta.inboundRequestId).toBe('alertsb-alert-' + rows()[0]!.alertId + '-0');
    const text = String(letter.text);
    expect(text).toContain('[入向消息 · alerts] 来自 系统告警枢轴(system)');
    expect(text).toContain('[系统告警 #1] Agent 壳崩溃 · a1');
    expect(text).toContain('本条来自系统告警枢轴');
    expect(text).toContain('聚合摘要信（出口 judge-digest）默认无需动作');
    expect(typeof letter.uuid).toBe('string');
    // 判定会话 = inbound 行的全局判定会话（singles 注册表登记在判定者名下）
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', String(letter.uuid) + '.json'), 'utf-8')) as { agentId?: string };
    expect(reg.agentId).toBe('judge');
    // 判定 run 的 error 收束 → 不产新告警（回环防线）
    host.ctx.emit('post-office/frame-projected', {
      agentId: 'judge',
      frame: { type: 'run/settled', data: { args: [{ agent: 'judge', conversationId: letter.uuid, run: 'rj', finish: 'error', error: 'LLM HTTP 500: judge boom' }] } },
    } as FramePayload);
    expect(rows()).toHaveLength(1);
    expect(alertEvents()).toBe(0);
    const svc = host.ctx.get('alerts', false) as AlertsFace;
    expect(svc.open()).toHaveLength(1);
  }, 60_000);

  it('无 system 通道 → judge 路由退化为仅记账（零 outbox）；无判定者 + settings.alerts.enabled=false → 关闭即静默', async () => {
    host = await bootWithJudge({}, false);
    settled(host, { finish: 'error', error: 'boom' });
    await new Promise((r) => setTimeout(r, 50));
    expect(rows()[0]).toMatchObject({ kind: 'run-error', origin: 'platform', route: 'silent' });
    expect(outboxEnvelopes()).toHaveLength(0);
    await host.close();
    host = null;
    fs.rmSync(ROOT, { recursive: true, force: true });
    fs.mkdirSync(ROOT, { recursive: true });
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ settings: { alerts: { enabled: false } } }), 'utf-8');
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    settled(host, { finish: 'error', error: 'boom' });
    host.ctx.emit('host/supervise-event', { type: 'circuit-broken', agentId: 'a1', consecutiveCrashes: 3 });
    expect(fs.existsSync(path.join(ROOT, 'meta', 'alerts.jsonl'))).toBe(false);
    expect(alertEvents()).toBe(0);
  }, 60_000);
});