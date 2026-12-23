// ============================================================
// ac-alerts/src/classify.ts —— 告警源归类（纯函数，cr-1984）
//
// 两个采集点各一个归类函数，产出 AlertSignal（去重 / 记账 / 处置都按它）：
//   · run/settled 投影行（post-office/frame-projected）：finish='error' ∧ 文案分类
//     （ac-error-core classifyLlmErrorText 单源——结构化 kind 过旁带帧序列化后只剩
//     文案，不写第二份正则）；origin='alert' 的收束行免疫（告警判定 run 的失败
//     不得再产告警——回环防线）；interrupted / max-steps / veto 不告警。
//   · 监护事件（host/supervise-event）：declared-dead(heartbeat-lost) / shell-exit
//     (code≠0 ∨ signal；42 = restart_shell 有意重启除外) / circuit-broken；
//     idle-exit 正常收割不告警。
// ============================================================
import { SHELL_RESTART_EXIT } from 'ac-guardian';
import { classifyLlmErrorText } from 'ac-error-core';
import type { AlertSignal, RunSettledView, SuperviseEventView } from './contract.ts';

/** 现场文案上限（信正文 / 账行共用——错误文案 500 字封顶，长堆栈不进账） */
export const DETAIL_MAX_CHARS = 500;

const clip = (s: string): string => (s.length > DETAIL_MAX_CHARS ? s.slice(0, DETAIL_MAX_CHARS) + '…' : s);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** run/settled 投影行 → 告警信号；null = 不告警（非 error / 免疫 / 无主体） */
export function signalOfRunSettled(view: RunSettledView): AlertSignal | null {
  if (view.finish !== 'error') return null;
  if (view.origin === 'alert') return null;
  const agentId = str(view.agent);
  const provider = str(view.provider);
  const base = {
    ...(agentId !== undefined ? { agentId } : {}),
    ...(str(view.conversationId) !== undefined ? { conv: str(view.conversationId) } : {}),
    ...(str(view.run) !== undefined ? { run: str(view.run) } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(str(view.error) !== undefined ? { detail: clip(str(view.error)!) } : {}),
  };
  switch (classifyLlmErrorText(view.error ?? '')) {
    // 额度类主体 = provider（额度是 provider 级：N 个 Agent 同挂只出 1 条）；帧无 provider
    //（meter 缺席的旧壳）退化 agent 主体——宁可多一条，不可无主体
    case 'QUOTA':
      return { kind: 'quota', subject: provider ?? agentId ?? '?', ...base };
    case 'AUTH':
      return { kind: 'auth', subject: provider ?? agentId ?? '?', ...base };
    case 'RATE_LIMIT':
      return { kind: 'rate-limit', subject: provider ?? agentId ?? '?', ...base };
    default:
      // SERVER / INVALID / UNKNOWN 文案 = 异常中止（主体 = agent）
      return { kind: 'run-error', subject: agentId ?? '?', ...base };
  }
}

/** 监护事件 → 告警信号；null = 非告警事件（adopted / respawned / idle-exit / 有意重启） */
export function signalOfSupervise(event: SuperviseEventView): AlertSignal | null {
  switch (event.type) {
    case 'declared-dead':
      return event.reason === 'heartbeat-lost'
        ? { kind: 'shell-crash', subject: event.agentId, agentId: event.agentId, detail: '心跳判死（heartbeat-lost）——假死壳已强杀' }
        : null;
    case 'shell-exit': {
      if (event.code === SHELL_RESTART_EXIT) return null; // restart_shell 有意重启（cr-629）
      const signaled = typeof event.signal === 'string' && event.signal !== '';
      if (event.code !== null && event.code !== 0 || signaled) {
        const tail = event.stderrTail !== undefined && event.stderrTail.length > 0
          ? '；stderr 尾行：' + clip(event.stderrTail.slice(-3).join(' | '))
          : '';
        return {
          kind: 'shell-crash', subject: event.agentId, agentId: event.agentId,
          detail: '壳退出 code=' + String(event.code ?? 'null') + ' signal=' + (event.signal ?? '-') + tail,
        };
      }
      return null;
    }
    case 'circuit-broken':
      return {
        kind: 'shell-crash', subject: event.agentId, agentId: event.agentId,
        detail: '连续崩溃 ' + String(event.consecutiveCrashes) + ' 次熔断——不再自动重拉（宿主重启入口解）',
      };
    default:
      return null;
  }
}

/** 健康判定：一条 completed 收束行是否复位某开卷告警（额度类看同 provider，agent 类看同 agent） */
export function healthyFor(kind: string, subject: string, view: RunSettledView): boolean {
  if (kind === 'quota' || kind === 'auth' || kind === 'rate-limit') return view.provider === subject;
  return view.agent === subject;
}
