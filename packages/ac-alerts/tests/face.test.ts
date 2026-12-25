// ============================================================
// ac-alerts/tests/face.test.ts —— alert_resolve 能力面贡献行（cr-1984；cr-2015 门控 = 入向判定者）
// 门控 = inbound.reception（receptionAgentId 单源在枢轴）；alert_id 显式必给（判定信由
// inbound 行铸造、run meta 无告警锚）；登记处置回执。
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import { ALERT_RESOLVE_TOOL, makeAlertsFaceRow } from '../src/face.ts';
import type { AlertRecord } from '../src/contract.ts';

/** 枢轴服务桩：receptionAgentId 给判定者（门控清源）；resolve / open 为工具执行面 */
function mountFace(svc: { receptionAgentId: () => string | undefined; resolve: (id: string, reason: string) => unknown; open: () => unknown[] }) {
  const contributions = new Map<string, HostFaceContribution>();
  let resyncs = 0;
  const registry = {
    contribute(_c: unknown, key: string, x: HostFaceContribution): void { contributions.set(key, x); },
    resync: () => { resyncs++; },
  };
  let onChanged: (() => void) | null = null;
  const ctx = {
    get: (k: string) => (k === 'hostFaceRegistry' ? registry : k === 'alerts' ? svc : undefined),
    on: (_n: string, cb: () => void) => { onChanged = cb; },
    logger: { info: () => {} },
  };
  (makeAlertsFaceRow().apply as (c: unknown) => void)(ctx as unknown as Context);
  const contribution = [...contributions.values()][0]!;
  return { tools: contribution.tools, exec: contribution.executor, resyncs: () => resyncs, fireChanged: () => onChanged?.() };
}

describe('alert_resolve 贡献行', () => {
  it('单工具 alert_resolve（alert_id 必填）；gate.agents = 入向判定者（解析单源在枢轴）；无判定者 = 空集（不注册给任何人）', () => {
    const a = mountFace({ receptionAgentId: () => 'bot-a', resolve: () => null, open: () => [] });
    expect(a.tools.map((t) => t.name)).toEqual([ALERT_RESOLVE_TOOL]);
    expect(a.tools[0]!.gate).toEqual({ agents: ['bot-a'] });
    expect((a.tools[0] as { parameters: { required?: string[] } }).parameters.required).toEqual(['alert_id']);
    const b = mountFace({ receptionAgentId: () => undefined, resolve: () => null, open: () => [] });
    expect(b.tools[0]!.gate).toEqual({ agents: [] });
    expect(b.resyncs()).toBe(0); // 构造期 contribute 不经 resync
  });

  it('判定者热切换（config/changed）→ gate 就地改写 + 契约重同步；判定者未变不重同步', () => {
    let judge: string | undefined = 'bot-a';
    const h = mountFace({ receptionAgentId: () => judge, resolve: () => null, open: () => [] });
    const gate = h.tools[0]!.gate as { agents: string[] };
    expect(gate).toEqual({ agents: ['bot-a'] });
    h.fireChanged();
    expect(h.resyncs()).toBe(0);
    judge = 'bot-b';
    h.fireChanged();
    expect(gate.agents).toEqual(['bot-b']); // 共享 gate 对象——契约持有方就地可见
    expect(h.resyncs()).toBe(1);
  });

  it('执行：alert_id 显式 → resolve(alertId, judge)；回执带 open[]', async () => {
    const calls: Array<[string, string]> = [];
    const open = [{ alertId: 'al-2' }] as AlertRecord[];
    const svc = {
      receptionAgentId: () => 'bot-a',
      resolve: (id: string, reason: string) => { calls.push([id, reason]); return { alertId: id, event: 'resolved' }; },
      open: () => open,
    };
    const { exec } = mountFace(svc);
    const r = await exec(null, { alert_id: 'al-1', note: '已通知用户' }, { meta: {} }); // identity 不再被读（无锚回落）
    expect(r).toEqual({ ok: true, result: { resolved: { alertId: 'al-1', event: 'resolved' }, open } });
    expect(calls).toEqual([['al-1', 'judge']]);
  });

  it('fail-closed：未给 alert_id → 拒绝（run meta 无告警锚可回落）；不在卷 id → 拒绝', async () => {
    const svc = { receptionAgentId: () => undefined, resolve: () => null, open: () => [] };
    const { exec } = mountFace(svc);
    const noId = await exec(null, { note: 'x' }, { meta: { alertId: 'al-1' } }); // 即便 run meta 带.alertId 也不作锚
    expect(noId.ok).toBe(false);
    expect(noId.error).toContain('alert_id');
    const gone = await exec(null, { alert_id: 'al-old' }, { meta: {} });
    expect(gone.ok).toBe(false);
    expect(gone.error).toContain('不在卷');
  });
});