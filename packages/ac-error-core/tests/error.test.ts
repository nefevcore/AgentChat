// ============================================================
// ac-error-core/tests/error.test.ts —— describeError / isTransientNetworkError
// / LlmHttpError 分类（cr-98）
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  describeError,
  isTransientNetworkError,
  LlmHttpError,
  parseRetryAfter,
  isRetryableLlmHttpError,
  llmRetryWaitMs,
  classifyLlmErrorText,
} from '../src/index';

/** undici 网络层失败的标准形状：TypeError "fetch failed" + cause 真实原因 */
function undiciError(code = 'ECONNRESET', message = `connect ${code} 1.2.3.4:443`): TypeError {
  const cause = Object.assign(new Error(message), { code });
  return new TypeError('fetch failed', { cause });
}

describe('describeError（cause 链展开）', () => {
  it('拼接 message + cause 链（code 拼接为 code: message）', () => {
    expect(describeError(undiciError('ECONNREFUSED', 'connect ECONNREFUSED'))).toBe(
      'fetch failed ← ECONNREFUSED: connect ECONNREFUSED',
    );
  });

  it('多级 cause 链逐层拼接，同文本去重', () => {
    const leaf = new Error('socket hang up');
    const mid = new Error('other side closed', { cause: leaf });
    const top = new Error('fetch failed', { cause: mid });
    expect(describeError(top)).toBe('fetch failed ← other side closed ← socket hang up');
  });

  it('cause 深度上限 3（顶层消息外最多 3 个节点，第 5 层截断）', () => {
    const e5 = new Error('fifth');
    const e4 = new Error('fourth', { cause: e5 });
    const e3 = new Error('third', { cause: e4 });
    const e2 = new Error('second', { cause: e3 });
    const e1 = new Error('first', { cause: e2 });
    expect(describeError(e1)).toBe('first ← second ← third ← fourth');
  });

  it('无 cause / 非 Error 输入不炸', () => {
    expect(describeError(new Error('x'))).toBe('x');
    expect(describeError('裸字符串')).toBe('裸字符串');
  });

  // cr-1477：空产出语义化——undefined/null/空 message 不落裸字面量或空串
  //（error 收束链吞字段或前端红条裸 undefined 的根因形态）
  it('空产出输入产出可读占位（cr-1477）', () => {
    expect(describeError(undefined)).toBe('（未知错误——异常无文本）');
    expect(describeError(null)).toBe('（未知错误——异常无文本）');
    expect(describeError(new Error(''))).toBe('（未知错误——异常无文本）');
    expect(describeError('')).toBe('（未知错误——异常无文本）');
  });
});

describe('isTransientNetworkError（瞬时网络故障判定）', () => {
  it('undici 外壳（fetch failed）与 cause code 命中清单 → true', () => {
    expect(isTransientNetworkError(undiciError())).toBe(true);
    expect(isTransientNetworkError(undiciError('ETIMEDOUT'))).toBe(true);
    expect(isTransientNetworkError(undiciError('UND_ERR_CONNECT_TIMEOUT'))).toBe(true);
  });

  it('裸 fetch failed（无 cause）也判瞬时：undici 只在网络层失败抛此形状', () => {
    expect(isTransientNetworkError(new TypeError('fetch failed'))).toBe(true);
  });

  it('中止不是故障：AbortError 在链上任一位置 → false（中止优先于瞬时判定）', () => {
    // undici 中止形状：TypeError fetch failed ← AbortError
    const aborted = new TypeError('fetch failed', {
      cause: Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
    });
    expect(isTransientNetworkError(aborted)).toBe(false);
    const domAbort = new DOMException('This operation was aborted', 'AbortError');
    expect(isTransientNetworkError(domAbort)).toBe(false);
  });

  it('HTTP 状态错误 / 业务错误 / 普通错误 → false', () => {
    expect(isTransientNetworkError(new Error('LLM HTTP 429: quota exceeded'))).toBe(false);
    expect(isTransientNetworkError(new Error('LLM SSE 数据解析失败: oops'))).toBe(false);
    expect(isTransientNetworkError(new Error('provider boom'))).toBe(false);
  });

  it('非 Error 输入（字符串/null/undefined）不炸且非瞬时', () => {
    expect(isTransientNetworkError('fetch failed')).toBe(false); // 字符串无 message 属性
    expect(isTransientNetworkError(null)).toBe(false);
    expect(isTransientNetworkError(undefined)).toBe(false);
  });

  it('cause 环防御（深度上限 5 不死循环）', () => {
    const a: { cause?: unknown } = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(() => isTransientNetworkError(a as Error)).not.toThrow();
  });
});

describe('LlmHttpError 分类（cr-98）', () => {
  it('状态码 → 分类映射（经 LlmHttpError.kind 间接断言：401/403=AUTH，429=RATE_LIMIT，402/文案=QUOTA，5xx=SERVER，其余=INVALID）', () => {
    expect(new LlmHttpError(401, 'x').kind).toBe('AUTH');
    expect(new LlmHttpError(403, 'x').kind).toBe('AUTH');
    expect(new LlmHttpError(429, 'x').kind).toBe('RATE_LIMIT');
    expect(new LlmHttpError(402, 'x').kind).toBe('QUOTA');
    expect(new LlmHttpError(400, 'insufficient_balance').kind).toBe('QUOTA');
    expect(new LlmHttpError(500, 'x').kind).toBe('SERVER');
    expect(new LlmHttpError(503, 'x').kind).toBe('SERVER');
    expect(new LlmHttpError(400, 'bad request').kind).toBe('INVALID');
    expect(new LlmHttpError(404, 'x').kind).toBe('INVALID');
  });

  it('构造器携带分类与 Retry-After；isRetryable 只认 RATE_LIMIT/SERVER', () => {
    const rateLimit = new LlmHttpError(429, 'LLM HTTP 429: slow down', 2000);
    expect(rateLimit.kind).toBe('RATE_LIMIT');
    expect(rateLimit.retryAfterMs).toBe(2000);
    expect(isRetryableLlmHttpError(rateLimit)).toBe(true);
    expect(isRetryableLlmHttpError(new LlmHttpError(503, 'oops'))).toBe(true);
    expect(isRetryableLlmHttpError(new LlmHttpError(401, 'bad key'))).toBe(false);
    expect(isRetryableLlmHttpError(new LlmHttpError(402, 'quota'))).toBe(false);
    expect(isRetryableLlmHttpError(new Error('plain'))).toBe(false);
  });

  // cr-2007：429 形态的配额耗尽——耗尽强信号判 QUOTA（不可重试、告警归额度类）；每分钟配额 / 普通限流文案仍 RATE_LIMIT
  it('429 + 使用上限 / exceeded your current quota / insufficient_balance → QUOTA；429 + 每分钟 quota / slow down → RATE_LIMIT', () => {
    const zai = new LlmHttpError(429, 'LLM HTTP 429: {"error":{"code":"1310","message":"您已达到每周/每月使用上限，您的限额将在 2026-12-26 11:12:17 重置。"}}');
    expect(zai.kind).toBe('QUOTA');
    expect(isRetryableLlmHttpError(zai)).toBe(false);
    expect(new LlmHttpError(429, 'You exceeded your current quota, please check your plan and billing details').kind).toBe('QUOTA');
    expect(new LlmHttpError(429, 'insufficient_balance').kind).toBe('QUOTA');
    expect(new LlmHttpError(429, 'Quota exceeded for metric: generate_content_requests_per_minute').kind).toBe('RATE_LIMIT');
    expect(new LlmHttpError(429, 'Rate limit reached for gpt-4o').kind).toBe('RATE_LIMIT');
    // 非 429 路径不受影响：裸 quota 文案仍兜底 QUOTA，429 裸 quota 不算
    expect(new LlmHttpError(400, 'quota').kind).toBe('QUOTA');
  });

  it('parseRetryAfter：秒数与 HTTP 日期；上限 5 分钟；垃圾值 undefined', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter(' 3 ')).toBe(3000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
    // HTTP 日期形态：未来时间 → 正数毫秒（上限封顶）
    const future = new Date(Date.now() + 3600_000).toUTCString();
    expect(parseRetryAfter(future)).toBe(300_000);
    // 过大的秒数封顶 5 分钟
    expect(parseRetryAfter('99999')).toBe(300_000);
  });

  it('llmRetryWaitMs：Retry-After 优先，缺省回落 fallback', () => {
    expect(llmRetryWaitMs(new LlmHttpError(429, 'x', 7000), 500)).toBe(7000);
    expect(llmRetryWaitMs(new LlmHttpError(429, 'x'), 500)).toBe(500);
    expect(llmRetryWaitMs(new Error('net'), 1500)).toBe(1500);
  });
});

// cr-1984：错误文案分类（结构化 LlmHttpError 过旁带帧 / run-end 行后只剩 message——
// ac-alerts 告警源按文案分类；解析协议库统一前缀后复用 classifyLlmHttpStatus，单源）
describe('classifyLlmErrorText（cr-1984）', () => {
  it('LLM HTTP <status>: 前缀 → 与 LlmHttpError.kind 同判（402 / 429 / 401 / 500 / 400）', () => {
    expect(classifyLlmErrorText('LLM HTTP 402: insufficient quota')).toBe('QUOTA');
    expect(classifyLlmErrorText('LLM HTTP 429: slow down')).toBe('RATE_LIMIT');
    expect(classifyLlmErrorText('LLM HTTP 401: invalid api key')).toBe('AUTH');
    expect(classifyLlmErrorText('LLM HTTP 500: boom')).toBe('SERVER');
    expect(classifyLlmErrorText('LLM HTTP 400: bad')).toBe('INVALID');
    expect(classifyLlmErrorText('  LLM HTTP 403: forbidden ← cause: x')).toBe('AUTH'); // 前导空白 / cause 链尾
    // cr-2007：带前缀的 429「使用上限」= QUOTA（与 LlmHttpError.kind 同判）；每分钟配额的 429 仍是限流
    expect(classifyLlmErrorText('LLM HTTP 429: 您已达到每周/每月使用上限，您的限额将在 2026-12-26 11:12:17 重置。')).toBe('QUOTA');
    expect(classifyLlmErrorText('LLM HTTP 429: Quota exceeded for metric: requests_per_minute')).toBe('RATE_LIMIT');
  });
  it('无前缀：余额类文案兜底 QUOTA；其余 UNKNOWN（describeError 展开的 cause 链 / 空响应文案）', () => {
    expect(classifyLlmErrorText('insufficient_balance for project')).toBe('QUOTA');
    expect(classifyLlmErrorText('余额不足')).toBe('QUOTA');
    expect(classifyLlmErrorText('您已达到每周/每月使用上限')).toBe('QUOTA'); // cr-2007
    expect(classifyLlmErrorText('fetch failed ← ECONNRESET: x')).toBe('UNKNOWN');
    expect(classifyLlmErrorText('模型返回空响应')).toBe('UNKNOWN');
    expect(classifyLlmErrorText('')).toBe('UNKNOWN');
  });
  it('与 LlmHttpError 同源：同文案两路分类一致', () => {
    for (const status of [401, 402, 429, 500, 400, 403, 408]) {
      const text = 'LLM HTTP ' + String(status) + ': body';
      expect(classifyLlmErrorText(text)).toBe(new LlmHttpError(status, text).kind);
    }
  });
});
