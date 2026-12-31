// ============================================================
// ac-alerts/tests/classify.test.ts —— 告警源归类纯函数（方案 B：origin / sig）
// run/settled 投影行：finish × 文案 → kind + origin + sig；监护事件三词；健康判定。
// ============================================================
import { describe, it, expect } from 'vitest';
import { signalOfRunSettled, signalOfSupervise, signalOfTimerHealth, healthyFor, healthyForAlert, DETAIL_MAX_CHARS } from '../src/classify.ts';
import { transientNetworkCodeOfText } from 'ac-error-core';

describe('signalOfRunSettled（run/settled 投影行文案分类）', () => {
  it('非 error 收束不告警（completed / interrupted / max-steps / veto）', () => {
    for (const finish of ['completed', 'interrupted', 'max-steps', 'veto']) {
      expect(signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish, error: 'LLM HTTP 402: x', provider: 'p' })).toBeNull();
    }
  });
  it('额度 / 凭据 = account（主体 provider，N 个 Agent 同挂同主体）；文案 500 字封顶', () => {
    const q = signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish: 'error', error: 'LLM HTTP 402: ' + 'x'.repeat(600), provider: 'glm' });
    expect(q).toMatchObject({ kind: 'quota', origin: 'account', sig: 'QUOTA', subject: 'glm', agentId: 'a', conv: 'c', run: 'r', provider: 'glm' });
    expect(q!.detail!.length).toBe(DETAIL_MAX_CHARS + 1); // 截断 + 省略号
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 401: invalid api key', provider: 'glm' })).toMatchObject({ kind: 'auth', origin: 'account', sig: 'AUTH', subject: 'glm' });
    // 429 形态的「每周/每月使用上限」是配额耗尽不是限流——归额度类
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 429: {"error":{"code":"1310","message":"您已达到每周/每月使用上限，您的限额将在 2026-12-26 11:12:17 重置。"}}', provider: 'zai-coding-cn-addon' })).toMatchObject({ kind: 'quota', origin: 'account', sig: 'QUOTA', subject: 'zai-coding-cn-addon' });
    // 文案兜底（ac-error-core 单源）：无 HTTP 前缀但含余额类词 = 额度
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'insufficient_balance', provider: 'glm' })).toMatchObject({ kind: 'quota', origin: 'account', subject: 'glm' });
  });
  it('429 限流 = upstream sig HTTP_429（主体 provider）；5xx/408 = upstream sig HTTP_5XX（主体 provider）', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 429: slow down', provider: 'glm' })).toMatchObject({ kind: 'rate-limit', origin: 'upstream', sig: 'HTTP_429', subject: 'glm' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 500: boom', provider: 'glm' })).toMatchObject({ kind: 'run-error', origin: 'upstream', sig: 'HTTP_5XX', subject: 'glm' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 408: slow', provider: 'glm' })).toMatchObject({ kind: 'run-error', origin: 'upstream', sig: 'HTTP_5XX', subject: 'glm' });
  });
  it('4xx 请求/配置错 = platform sig HTTP_INVALID（主体 agent）', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 400: bad', provider: 'glm' })).toMatchObject({ kind: 'run-error', origin: 'platform', sig: 'HTTP_INVALID', subject: 'a' });
  });
  it('非 HTTP 文案：网络瞬时码 / 180s 超时 / 流中止 = upstream + 签名（主体 provider）；未知 / 路由错 = platform（主体 agent）', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'fetch failed ← ETIMEDOUT:', provider: 'zai-coding-cn' })).toMatchObject({ kind: 'run-error', origin: 'upstream', sig: 'ETIMEDOUT', subject: 'zai-coding-cn', provider: 'zai-coding-cn' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'terminated ← ECONNRESET: read ECONNRESET', provider: 'zai-coding-cn' })).toMatchObject({ origin: 'upstream', sig: 'ECONNRESET', subject: 'zai-coding-cn' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'fetch failed ← UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error', provider: 'deepseek' })).toMatchObject({ origin: 'upstream', sig: 'UND_ERR_CONNECT_TIMEOUT', subject: 'deepseek' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM 响应超时（180s 无进展：建连、响应头或流式数据）', provider: 'zai-coding-cn' })).toMatchObject({ origin: 'upstream', sig: 'LLM_TIMEOUT', subject: 'zai-coding-cn' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: '模型流被服务端终止（finish_reason=error）', provider: 'zai-coding-cn' })).toMatchObject({ origin: 'upstream', sig: 'STREAM_ERROR', subject: 'zai-coding-cn' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: '[net-monitor] 端点域名无法解析（api.deepseek.com）——本机 DNS 故障或网络半断', provider: 'deepseek' })).toMatchObject({ origin: 'upstream', sig: 'DNS', subject: 'deepseek' });
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'model "zz-probe-invalid" 无法路由到任何 provider（deepseek）' })).toMatchObject({ origin: 'platform', sig: 'ROUTE', subject: 'a' });
    const r = signalOfRunSettled({ agent: 'a', conversationId: 'c', run: 'r', finish: 'error', error: '模型返回空响应' });
    expect(r).toMatchObject({ kind: 'run-error', origin: 'platform', sig: 'UNKNOWN', subject: 'a', conv: 'c', run: 'r' });
    expect(r!.provider).toBeUndefined();
  });
  it('帧无 provider（meter 缺席的旧壳）→ 额度类退化 agent 主体；无 agent → ?', () => {
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'LLM HTTP 402: x' })).toMatchObject({ kind: 'quota', subject: 'a' });
    expect(signalOfRunSettled({ finish: 'error', error: 'LLM HTTP 402: x' })).toMatchObject({ kind: 'quota', subject: '?' });
    // upstream 无 provider 时主体退化 agent（聚合键 provider 分量同取 subject）
    expect(signalOfRunSettled({ agent: 'a', finish: 'error', error: 'fetch failed ← ETIMEDOUT:' })).toMatchObject({ origin: 'upstream', sig: 'ETIMEDOUT', subject: 'a' });
  });
  it('transientNetworkCodeOfText（ac-error-core 单源）：码 / net-monitor / 裸 fetch failed / 无', () => {
    expect(transientNetworkCodeOfText('fetch failed ← ETIMEDOUT:')).toBe('ETIMEDOUT');
    expect(transientNetworkCodeOfText('fetch failed ← ECONNRESET: read ECONNRESET')).toBe('ECONNRESET');
    expect(transientNetworkCodeOfText('[net-monitor] 本机无网络连接（网卡：无）')).toBe('NET_OFFLINE');
    expect(transientNetworkCodeOfText('fetch failed')).toBe('FETCH_FAILED');
    expect(transientNetworkCodeOfText('LLM HTTP 500: boom')).toBeUndefined();
  });
});

describe('signalOfSupervise（监护编排事件）', () => {
  it('declared-dead：heartbeat-lost 告警；idle-exit 正常收割不告警', () => {
    expect(signalOfSupervise({ type: 'declared-dead', agentId: 'a', reason: 'heartbeat-lost' })).toMatchObject({ kind: 'shell-crash', origin: 'platform', sig: 'HEARTBEAT_LOST', subject: 'a', agentId: 'a' });
    expect(signalOfSupervise({ type: 'declared-dead', agentId: 'a', reason: 'idle-exit' })).toBeNull();
  });
  it('shell-exit：code 0 不告警；42（restart_shell 有意重启）不告警；非零 / signal 告警并带 stderr 尾行', () => {
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 0 })).toBeNull();
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 42 })).toBeNull();
    const crashed = signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: null, signal: 'SIGKILL', stderrTail: ['l1', 'l2', 'l3', 'l4'] });
    expect(crashed).toMatchObject({ kind: 'shell-crash', origin: 'platform', sig: 'SHELL_EXIT', subject: 'a' });
    expect(crashed!.detail).toContain('signal=SIGKILL');
    expect(crashed!.detail).toContain('l2 | l3 | l4'); // 尾 3 行
    expect(signalOfSupervise({ type: 'shell-exit', agentId: 'a', code: 3 })!.detail).toContain('code=3');
  });
  it('circuit-broken 告警带连续崩溃数；adopted / respawned 是恢复信号不告警', () => {
    const b = signalOfSupervise({ type: 'circuit-broken', agentId: 'a', consecutiveCrashes: 5 });
    expect(b).toMatchObject({ kind: 'shell-crash', origin: 'platform', sig: 'CIRCUIT_BROKEN', subject: 'a' });
    expect(b!.detail).toContain('5 次');
    expect(signalOfSupervise({ type: 'adopted', agentId: 'a', bootId: 'b', transportHint: 't', pid: 1 })).toBeNull();
    expect(signalOfSupervise({ type: 'respawned', agentId: 'a', attempt: 2, delayMs: 10 })).toBeNull();
  });
});

describe('signalOfTimerHealth（旁路源：定时面断档）', () => {
  it('platform / TIMER_GAP / 主体 timer；detail 带条数与条目摘要（最多 5 个）', () => {
    const s = signalOfTimerHealth({
      issues: 2, keys: ['alpha/t1[GAP]', 'beta/t2[SILENT]', 'k3', 'k4', 'k5', 'k6'], windowHours: 6,
    });
    expect(s).toMatchObject({ kind: 'timer-health', origin: 'platform', sig: 'TIMER_GAP', subject: 'timer' });
    expect(s.agentId).toBeUndefined();
    expect(s.detail).toContain('2 个条目');
    expect(s.detail).toContain('窗口 6h');
    expect(s.detail).toContain('alpha/t1[GAP]');
    expect(s.detail).not.toContain('k6'); // 只列前 5 个
    expect(s.detail).toContain('meta/timer/health.json');
  });
});

describe('healthyFor / healthyForAlert（健康信号复位判据）', () => {
  it('额度类看同 provider；agent 类看同 agent；upstream 卷看同 provider', () => {
    const done = { agent: 'a', conversationId: 'c', finish: 'completed', provider: 'glm' };
    expect(healthyFor('quota', 'glm', done)).toBe(true);
    expect(healthyFor('quota', 'other', done)).toBe(false);
    expect(healthyFor('run-error', 'a', done)).toBe(true);
    expect(healthyFor('shell-crash', 'b', done)).toBe(false);
    expect(healthyForAlert({ kind: 'run-error', subject: 'glm', origin: 'upstream' }, done)).toBe(true);
    expect(healthyForAlert({ kind: 'run-error', subject: 'glm', origin: 'upstream' }, { ...done, provider: 'other' })).toBe(false);
    expect(healthyForAlert({ kind: 'run-error', subject: 'a', origin: 'platform' }, done)).toBe(true);
  });
});
