// ============================================================
// e2e-host-alerts.test.ts —— 内部告警枢轴行在**真宿主 boot** 中的全链（cr-1984）
//
// 裸 Context 用例（packages/ac-alerts/tests）覆盖了枢轴逻辑；这里锁定真宿主行集下的
// 接线：host.yml 派生行 alerts / alerts-face 激活、rowOptionsFor 注入邮局 / 服务台、
// 契约缓存含 alert_resolve、监护事件经 ctx.emit 到达枢轴、判定信经真邮局落 outbox。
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
  open(): Array<{ alertId: string; kind: string; subject: string; count: number; route: string }>;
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

/** 真宿主：判定者 = 入向判定者（inbound.reception.agentId）且在场；无通道 */
async function bootWithJudge(settings: Record<string, unknown> = {}): Promise<HostBootResult> {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  writeAgentConfig(ROOT, { id: 'judge', model: 'mock', rows: { include: ['host-face-client'] } });
  fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({
    inbound: { reception: { agentId: 'judge' }, channels: [] },
    settings: { alerts: settings },
  }, null, 2));
  return bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
}

describe('内部告警枢轴 × 真宿主 boot（cr-1984）', () => {
  it('行集派生 alerts / alerts-face 激活；服务在 ctx；契约缓存含 alert_resolve（门控 = 判定者）', async () => {
    host = await bootWithJudge();
    expect(host.rowIds).toContain('alerts');
    expect(host.rowIds).toContain('alerts-face');
    const svc = host.ctx.get('alerts', false) as AlertsFace | undefined;
    expect(svc).toBeDefined();
    expect(svc!.open()).toEqual([]);
    const contract = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'host-face-contract.json'), 'utf-8')) as { tools: Array<{ name: string; gate?: { agents?: string[] } }> };
    const tool = contract.tools.find((t) => t.name === 'alert_resolve');
    expect(tool).toBeDefined();
    expect(tool!.gate).toEqual({ agents: ['judge'] });
    const sections = JSON.parse(fs.readFileSync(CATALOG, 'utf-8')) as { globalConfig: Array<{ id: string }>; globalConfigSections: Array<{ id: string }> };
    expect(sections.globalConfig.map((g) => g.id)).toContain('alerts');
    expect(sections.globalConfigSections.map((s) => s.id)).toContain('alerts');
  }, 60_000);

  it('402 → alerts.jsonl 1 行 + system-events 1 行 + 零判定 run（额度类默认 notify-only，无 outbox 信）', async () => {
    host = await bootWithJudge();
    settled(host, { finish: 'error', error: 'LLM HTTP 402: insufficient quota', provider: 'glm' });
    await new Promise((r) => setTimeout(r, 30));
    const rows = readAlertsFile(path.join(ROOT, 'meta', 'alerts.jsonl'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'raised', kind: 'quota', subject: 'glm', route: 'notify-only' });
    expect(readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'alert')).toHaveLength(1);
    expect(outboxEnvelopes()).toHaveLength(0);
  }, 60_000);

  it('3 个 Agent 同 provider 同挂 → 一条开卷告警 count=3（raised + 2 repeat）', async () => {
    host = await bootWithJudge();
    for (const a of ['a1', 'a2', 'a3']) settled(host, { agent: a, finish: 'error', error: 'LLM HTTP 402: x', provider: 'glm' });
    const rows = readAlertsFile(path.join(ROOT, 'meta', 'alerts.jsonl'));
    expect(rows.map((r) => r.event)).toEqual(['raised', 'repeat', 'repeat']);
    expect(new Set(rows.map((r) => r.alertId)).size).toBe(1);
    expect(rows[2]!.count).toBe(3);
    expect(readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'alert')).toHaveLength(1);
  }, 60_000);

  it('declared-dead → 监护事件进枢轴 → 判定信经真邮局落 outbox（origin alert / queue / meta.alertId）；判定会话已登记；其 run-end（origin alert）不回环', async () => {
    host = await bootWithJudge();
    host.ctx.emit('host/supervise-event', { type: 'declared-dead', agentId: 'a1', reason: 'heartbeat-lost' });
    // session.register 经服务台 → singles 行落盘 meta/sessions/<uuid>.json
    await new Promise((r) => setTimeout(r, 100));
    const rows = readAlertsFile(path.join(ROOT, 'meta', 'alerts.jsonl'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'shell-crash', subject: 'a1', route: 'judge' });
    const letters = outboxEnvelopes();
    expect(letters).toHaveLength(1);
    const letter = letters[0]!;
    expect(letter).toMatchObject({ to: 'judge', origin: 'alert', delivery: 'queue' });
    expect((letter.payload as { meta: Record<string, unknown> }).meta).toMatchObject({ alertId: rows[0]!.alertId, kind: 'shell-crash', subject: 'a1' });
    const state = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'alerts-state.json'), 'utf-8')) as { judgeConv: string };
    expect(letter.uuid).toBe(state.judgeConv);
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', state.judgeConv + '.json'), 'utf-8')) as { origin?: string; agentId?: string };
    expect(reg.origin).toBe('agent:alerts-global');
    expect(reg.agentId).toBe('judge');
    // 判定 run 的 error 收束（origin alert）→ 不产新告警（回环防线）
    host.ctx.emit('post-office/frame-projected', {
      agentId: 'judge',
      frame: { type: 'run/settled', data: { args: [{ agent: 'judge', conversationId: state.judgeConv, run: 'rj', finish: 'error', error: 'LLM HTTP 500: judge boom', origin: 'alert' }] } },
    } as FramePayload);
    expect(readAlertsFile(path.join(ROOT, 'meta', 'alerts.jsonl'))).toHaveLength(1);
    const svc = host.ctx.get('alerts', false) as AlertsFace;
    expect(svc.open()).toHaveLength(1);
  }, 60_000);

  it('无判定者（inbound.reception 缺席）→ 异常中止也只记账；settings.alerts.enabled=false 关闭即静默', async () => {
    fs.mkdirSync(ROOT, { recursive: true });
    fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({ settings: { alerts: { enabled: false } } }), 'utf-8');
    host = await bootHost({ dataRoot: ROOT, catalogFile: CATALOG, orchestrate: false });
    settled(host, { finish: 'error', error: 'boom' });
    host.ctx.emit('host/supervise-event', { type: 'circuit-broken', agentId: 'a1', consecutiveCrashes: 3 });
    expect(fs.existsSync(path.join(ROOT, 'meta', 'alerts.jsonl'))).toBe(false);
    expect(readSystemEventsSince(ROOT, 0).filter((e) => e.kind === 'alert')).toHaveLength(0);
  }, 60_000);
});
