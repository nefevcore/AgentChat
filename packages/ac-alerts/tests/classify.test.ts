// ============================================================
// ac-alerts/tests/classify.test.ts —— 告警源归类纯函数（cr-1984）
// run/settled 投影行：finish × 文案分类 → 四源；origin='alert' 免疫；监护事件三词。
// ============================================================
import { describe, it, expect } from 'vitest';
import { signalOfRunSettled, signalOfSupervise, healthyFor, DETAIL_MAX_CHARS } from '../src/classify.ts';
import { ALERTS_SESSION_ORIGIN_PREFIX, isAlertsSessionOrigin } from 'ac-agents-core';

describe('signalOfRunSettled（run/settled 投影行文案分类）', () => {
  it('非 error 收束不告警（completed / interrupted / max-steps / veto）', () => {
    for (const finish of ['completed', 'interrupted', 'max-steps', 'veto']) {
      expect(signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish, error: 'LLM HTTP 402: x', provider: 'p' })).toBeNull();
    }
  });
  it('origin=alert 的 error 收束免疫（告警判定 run 不再产告警——回环防线）', () => {
    expect(signalOfRunSettled({ agent: 'j', conversationId: 'jc', run: 'r', finish: 'error', origin: 'alert', error: 'LLM HTTP 402: x', provider: 'p' })).toBeNull();
  });
  it('额度类三词主体 = provider（N 个 Agent 同挂同主体）；文案 500 字封顶', () => {
    const q = signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish: 'error', error: 'LLM HTTP 402: ' + 'x'.repeat(600), provider: 'glm' });
    expect(q).toMatchObject({ kind: 'quota', subject: 'glm', agentId: 'a', conv: 'c', run: 'r', provider: 'glm' });
    expect(q!.detail!.length).toBe(DETAIL_MAX_CHARS + 1); // 截断 + 省略号
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 401: invalid api key', provider: 'glm' })).toMatchObject({ kind: 'auth', subject: 'glm' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 429: slow down', provider: 'glm' })).toMatchObject({ kind: 'rate-limit', subject: 'glm' });
    // cr-2007：429 形态的「每周/每月使用上限」是配额耗尽不是限流——归额度类（主体 provider，到重置前不自愈）
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 429: {"error":{"code":"1310","message":"您已达到每周/每月使用上限，您的限额将在 2026-12-26 11:12:17 重置。"}}', provider: 'zai-coding-cn-addon' })).toMatchObject({ kind: 'quota', subject: 'zai-coding-cn-addon' });
    // 文案兜底（ac-error-core 单源）：无 HTTP 前缀但含余额类词 = 额度
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'insufficient_balance', provider: 'glm' })).toMatchObject({ kind: 'quota', subject: 'glm' });
  });
  it('5xx / 400 / 非 HTTP 文案 = 异常中止，主体 = agent', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 500: boom', provider: 'glm' })).toMatchObject({ kind: 'run-error', subject: 'a' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 400: bad', provider: 'glm' })).toMatchObject({ kind: 'run-error', subject: 'a' });
    const r = signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish: 'error', error: '模型返回空响应' });
    expect(r).toMatchObject({ kind: 'run-error', subject: 'a', conv: 'c', run: 'r' });
    expect(r!.provider).toBeUndefined();
  });
  it('帧无 provider（meter 缺席的旧壳）→ 额度类退化 agent 主体；无 agent → ?', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 402: x' })).toMatchObject({ kind: 'quota', subject: 'a' });
    expect(signalOfRunSettled({ finish: 'error', error: 'LLM HTTP 402: x' })).toMatchObject({ kind: 'quota', subject: '?' });
  });
});

describe('signalOfSupervise（监护编排事件）', () => {
  it('declared-dead：heartbeat-lost 告警；idle-exit 正常收割不告警', () => {
    expect(signalOfSupervise({ type: 'declared-dead', agentId: 'a', reason: 'heartbeat-lost' })).toMatchObject({ kind: 'shell-crash', subject: 'a', agentId: 'a' });
    expect(signalOfSupervise({ type: 'declared-dead', agentId: 'a', reason: 'idle-exit' })).toBeNull();
  });
  it('shell-exit：code 0 不告警；42（restart_shell 有意重启）不告警；非零 / signal 告警并带 stderr 尾行', () => {
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 0 })).toBeNull();
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 42 })).toBeNull();
    const crashed = signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: null, signal: 'SIGKILL', stderrTail: ['l1', 'l2', 'l3', 'l4'] });
    expect(crashed).toMatchObject({ kind: 'shell-crash', subject: 'a' });
    expect(crashed!.detail).toContain('signal=SIGKILL');
    expect(crashed!.detail).toContain('l2 | l3 | l4'); // 尾 3 行
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 3 })!.detail).toContain('code=3');
  });
  it('circuit-broken 告警带连续崩溃数；adopted / respawned 是恢复信号不告警', () => {
    const b = signalOfSupervise({ type: 'circuit-broken', agentId: 'a', consecutiveCrashes: 5 });
    expect(b).toMatchObject({ kind: 'shell-crash', subject: 'a' });
    expect(b!.detail).toContain('5 次');
    expect(signalOfSupervise({ type: 'adopted', agentId: 'a', bootId: 'b', transportHint: 't', pid: 1 })).toBeNull();
    expect(signalOfSupervise({ type: 'respawned', agentId: 'a', attempt: 2, delayMs: 10 })).toBeNull();
  });
});

describe('healthyFor（健康信号复位判据）', () => {
  it('额度类看同 provider；agent 类看同 agent', () => {
    const done = { agent: 'a', conversationId: 'c', finish: 'completed', provider: 'glm' };
    expect(healthyFor('quota', 'glm', done)).toBe(true);
    expect(healthyFor('quota', 'other', done)).toBe(false);
    expect(healthyFor('run-error', 'a', done)).toBe(true);
    expect(healthyFor('shell-crash', 'b', done)).toBe(false);
  });
});

describe('告警会话前缀（ac-agents-core 单源）', () => {
  it('agent:alerts- 前缀判定；入向判定会话前缀不混', () => {
    expect(ALERTS_SESSION_ORIGIN_PREFIX).toBe('agent:alerts-');
    expect(isAlertsSessionOrigin('agent:alerts-global')).toBe(true);
    expect(isAlertsSessionOrigin('agent:inbound-global')).toBe(false);
    expect(isAlertsSessionOrigin(undefined)).toBe(false);
  });
});
