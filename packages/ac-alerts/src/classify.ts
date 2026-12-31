// ============================================================
// ac-alerts/src/classify.ts —— 告警源归类（纯函数；方案 B：origin / sig 分类）
//
// 两个采集点各一个归类函数，产出 AlertSignal（去重 / 记账 / 处置都按它）：
//   · run/settled 投影行（post-office/frame-projected）：finish='error' ∧ 文案分类
//     （ac-error-core classifyLlmErrorText + transientNetworkCodeOfText 单源）：
//       QUOTA / AUTH → origin account（主体 provider）
//       RATE_LIMIT → origin upstream，sig=HTTP_429（主体 provider）
//       SERVER(5xx/408) → origin upstream，sig=HTTP_5XX
//       INVALID(4xx) → origin platform，sig=HTTP_INVALID（配错/请求错，需人看）
//       UNKNOWN → 瞬时网络码（ETIMEDOUT/ECONNRESET/UND_ERR_*/DNS/NET_OFFLINE）→ upstream，
//         sig=码；180s 无进展超时 → upstream，sig=LLM_TIMEOUT；流中止 → upstream，
//         sig=STREAM_ERROR；model 路由失败 → platform，sig=ROUTE；其余 → platform，sig=UNKNOWN
//     interrupted / max-steps / veto 不告警。判定会话上的收束行免疫归枢轴（service.onFrame）。
//   · 监护事件（host/supervise-event）：declared-dead(heartbeat-lost) / shell-exit
//     (code≠0 ∨ signal；42 = restart_shell 有意重启除外) / circuit-broken → origin platform
//     （sig = HEARTBEAT_LOST / SHELL_EXIT / CIRCUIT_BROKEN）；idle-exit 正常收割不告警。
// ============================================================
import { SHELL_RESTART_EXIT } from 'ac-guardian';
import { classifyLlmErrorText, transientNetworkCodeOfText } from 'ac-error-core';
import type { AlertRecord, AlertSignal, RunSettledView, SuperviseEventView } from './contract.ts';

/** 现场文案上限（信正文 / 账行共用——错误文案 500 字封顶，长堆栈不进账） */
export const DETAIL_MAX_CHARS = 500;

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s);
const clipDetail = (s: string): string => clip(s, DETAIL_MAX_CHARS);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** UNKNOWN 文案的签名细化（无 HTTP 前缀时）：网络瞬时码 > 超时 > 流中止 > 路由 > 未知 */
function classifyUnknownText(error: string): { origin: 'upstream' | 'platform'; sig: string } {
  const net = transientNetworkCodeOfText(error);
  if (net !== undefined) return { origin: 'upstream', sig: net };
  if (/响应超时|无进展|timed? ?out/i.test(error)) return { origin: 'upstream', sig: 'LLM_TIMEOUT' };
  if (/finish_reason=error|模型流被服务端终止|stream.*(error|terminated)/i.test(error)) return { origin: 'upstream', sig: 'STREAM_ERROR' };
  if (/无法路由到任何 provider|model\s+"[^"]*"\s*无法路由/i.test(error)) return { origin: 'platform', sig: 'ROUTE' };
  return { origin: 'platform', sig: 'UNKNOWN' };
}

/** run/settled 投影行 → 告警信号；null = 不告警（非 error / 免疫 / 无主体） */
export function signalOfRunSettled(view: RunSettledView): AlertSignal | null {
  if (view.finish !== 'error') return null;
  const agentId = str(view.agent);
  const provider = str(view.provider);
  const error = view.error ?? '';
  const base = {
    ...(agentId !== undefined ? { agentId } : {}),
    ...(str(view.conversationId) !== undefined ? { conv: str(view.conversationId) } : {}),
    ...(str(view.run) !== undefined ? { run: str(view.run) } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(str(view.error) !== undefined ? { detail: clipDetail(str(view.error)!) } : {}),
  };
  switch (classifyLlmErrorText(error)) {
    // 额度 / 凭据 = account 级（主体 provider：N 个 Agent 同挂只出 1 条）；帧无 provider 退化 agent 主体
    case 'QUOTA':
      return { kind: 'quota', origin: 'account', sig: 'QUOTA', subject: provider ?? agentId ?? '?', ...base };
    case 'AUTH':
      return { kind: 'auth', origin: 'account', sig: 'AUTH', subject: provider ?? agentId ?? '?', ...base };
    case 'RATE_LIMIT':
      return { kind: 'rate-limit', origin: 'upstream', sig: 'HTTP_429', subject: provider ?? agentId ?? '?', ...base };
    case 'SERVER':
      // 5xx / 408：上游服务端瞬时 → upstream（主体 provider，跨 agent 聚合）
      return { kind: 'run-error', origin: 'upstream', sig: 'HTTP_5XX', subject: provider ?? agentId ?? '?', ...base };
    case 'INVALID':
      // 4xx 请求/配置错：平台侧/配置侧，需人看
      return { kind: 'run-error', origin: 'platform', sig: 'HTTP_INVALID', subject: agentId ?? '?', ...base };
    default: {
      const c = classifyUnknownText(error);
      // upstream 主体 = provider（聚合键 upstream|provider|sig）；platform 主体 = agent
      const subject = c.origin === 'upstream' ? (provider ?? agentId ?? '?') : (agentId ?? '?');
      return { kind: 'run-error', origin: c.origin, sig: c.sig, subject, ...base };
    }
  }
}

/**
 * 旁路源：定时面断档（宿主启动自检 timer-health 发现的未解释空窗）→ 告警信号。
 * origin = platform（平台内部定时面），主体恒 'timer'（实例级全局）；缺省 silent 只入账。
 */
export function signalOfTimerHealth(input: { issues: number; keys: string[]; windowHours: number }): AlertSignal {
  const keys = input.keys.slice(0, 5).join(' ');
  const detail = '定时面断档 ' + String(input.issues) + ' 个条目（窗口 ' + String(input.windowHours) + 'h）'
    + (keys !== '' ? '：' + keys : '') + '；详情见 meta/timer/health.json';
  return { kind: 'timer-health', origin: 'platform', sig: 'TIMER_GAP', subject: 'timer', detail: clipDetail(detail) };
}

/** 监护事件 → 告警信号；null = 非告警事件（adopted / respawned / idle-exit / 有意重启） */
export function signalOfSupervise(event: SuperviseEventView): AlertSignal | null {
  switch (event.type) {
    case 'declared-dead':
      return event.reason === 'heartbeat-lost'
        ? { kind: 'shell-crash', origin: 'platform', sig: 'HEARTBEAT_LOST', subject: event.agentId, agentId: event.agentId, detail: '心跳判死（heartbeat-lost）——假死壳已强杀' }
        : null;
    case 'shell-exit': {
      if (event.code === SHELL_RESTART_EXIT) return null; // restart_shell 有意重启
      const signaled = typeof event.signal === 'string' && event.signal !== '';
      if (event.code !== null && event.code !== 0 || signaled) {
        const tail = event.stderrTail !== undefined && event.stderrTail.length > 0
          ? '；stderr 尾行：' + clipDetail(event.stderrTail.slice(-3).join(' | '))
          : '';
        return {
          kind: 'shell-crash', origin: 'platform', sig: 'SHELL_EXIT', subject: event.agentId, agentId: event.agentId,
          detail: '壳退出 code=' + String(event.code ?? 'null') + ' signal=' + (event.signal ?? '-') + tail,
        };
      }
      return null;
    }
    case 'circuit-broken':
      return {
        kind: 'shell-crash', origin: 'platform', sig: 'CIRCUIT_BROKEN', subject: event.agentId, agentId: event.agentId,
        detail: '连续崩溃 ' + String(event.consecutiveCrashes) + ' 次熔断——不再自动重拉（宿主重启入口解）',
      };
    default:
      return null;
  }
}

/** 健康判定（旧签名，兼容）：额度类看同 provider；agent 类看同 agent */
export function healthyFor(kind: string, subject: string, view: RunSettledView): boolean {
  if (kind === 'quota' || kind === 'auth' || kind === 'rate-limit') return view.provider === subject;
  return view.agent === subject;
}

/** 健康判定（账行口径）：upstream 卷看同 provider（subject 即 provider）；其余按 kind */
export function healthyForAlert(r: Pick<AlertRecord, 'kind' | 'subject' | 'origin'>, view: RunSettledView): boolean {
  if (r.origin === 'upstream') return view.provider !== undefined && view.provider === r.subject;
  return healthyFor(r.kind, r.subject, view);
}
