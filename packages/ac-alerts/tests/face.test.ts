// ============================================================
// ac-alerts/tests/face.test.ts —— alert_resolve 能力面贡献行（cr-1984）
// 门控 = 判定 Agent；回锚 = run meta.alertId；无锚 fail-closed；登记处置回执。
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import type { HostFaceContribution } from 'ac-host-face';
import { ALERT_RESOLVE_TOOL, makeAlertsFaceRow } from '../src/face.ts';
import type { AlertRecord } from '../src/contract.ts';

/** 枢轴服务桩：config() 给判定者（门控清源）；resolve / open 为工具执行面 */
function mountFace(svc: { config: () => { judgeAgentId?: string }; resolve: (id: string, reason: string) => unknown; open: () => unknown[] }) {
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
  it('单工具 alert_resolve；gate.agents = 枢轴生效配置的判定者（判定者解析单源在枢轴）；无判定者 = 空集（不注册给任何人）', () => {
    const a = mountFace({ config: () => ({ judgeAgentId: 'bot-a' }), resolve: () => null, open: () => [] });
    expect(a.tools.map((t) => t.name)).toEqual([ALERT_RESOLVE_TOOL]);
    expect(a.tools[0]!.gate).toEqual({ agents: ['bot-a'] });
    const b = mountFace({ config: () => ({}), resolve: () => null, open: () => [] });
    expect(b.tools[0]!.gate).toEqual({ agents: [] });
    expect(b.resyncs()).toBe(0); // 构造期 contribute 不经 resync
  });

  it('判定者热切换（config/changed）→ gate 就地改写 + 契约重同步；判定者未变不重同步', () => {
    let judge: string | undefined = 'bot-a';
    const shared = { agents: ['bot-a'] };
    const h = mountFace({ config: () => ({ judgeAgentId: judge }), resolve: () => null, open: () => [] });
    const gate = h.tools[0]!.gate as { agents: string[] };
    expect(gate).toEqual(shared);
    h.fireChanged();
    expect(h.resyncs()).toBe(0);
    judge = 'bot-b';
    h.fireChanged();
    expect(gate.agents).toEqual(['bot-b']); // 共享 gate 对象——契约持有方就地可见
    expect(h.resyncs()).toBe(1);
  });

  it('锚：identity.meta.alertId（判定信 payload.meta 透传）→ resolve(alertId, judge)；回执带 open[]', async () => {
    const calls: Array<[string, string]> = [];
    const open = [{ alertId: 'al-2' }] as AlertRecord[];
    const svc = {
      config: () => ({ judgeAgentId: 'bot-a' }),
      resolve: (id: string, reason: string) => { calls.push([id, reason]); return { alertId: id, event: 'resolved' }; },
      open: () => open,
    };
    const { exec } = mountFace(svc);
    const r = await exec(null, { note: '已通知用户' }, { agentId: 'bot-a', conversationId: 'jc', runId: 'rj', meta: { alertId: 'al-1' } });
    expect(r).toEqual({ ok: true, result: { resolved: { alertId: 'al-1', event: 'resolved' }, open } });
    expect(calls).toEqual([['al-1', 'judge']]);
    // 显式 alert_id 优先于锚
    await exec(null, { alert_id: 'al-9' }, { meta: { alertId: 'al-1' } });
    expect(calls[1]).toEqual(['al-9', 'judge']);
  });

  it('fail-closed：无锚且未给 alert_id → 拒绝；不在卷 id → 拒绝', async () => {
    const svc = { config: () => ({}), resolve: () => null, open: () => [] };
    const { exec } = mountFace(svc);
    const noAnchor = await exec(null, { note: 'x' }, { agentId: 'bot-a', conversationId: 'other', runId: 'r' });
    expect(noAnchor.ok).toBe(false);
    expect(noAnchor.error).toContain('仅在告警判定 run 内可用');
    const gone = await exec(null, {}, { meta: { alertId: 'al-old' } });
    expect(gone.ok).toBe(false);
    expect(gone.error).toContain('不在卷');
  });
});
