// ============================================================
// ac-web-search-core：web_fetch 纯库行为锁定（cr-1347——打桩 fetch，零真实网络）
//   · validateFetchUrl：DeepSeek API 约束对齐（协议/host/凭据/长度）
//   · deepseekFetch：请求形状 + 响应映射 + 错误面（非 2xx → DeepseekFetchError）
//   · fetchPage：DeepSeek 失败回落本地（fallbackReason 回传）；两路全败交叉归因
//     （cr-1905：DeepSeek 404 与站点 404 同文案——按本地结果消歧）
//   · localFetch HTML→Markdown 剥离（非 HTML 原文直返）；连接层错误展开 cause / 超时显式
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateFetchUrl, deepseekFetch, localFetch, fetchPage, DeepseekFetchError, LocalFetchError } from '../src/index.ts';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('validateFetchUrl', () => {
  it('合法 HTTP/HTTPS URL 通过', () => {
    expect(validateFetchUrl('https://example.com/a?b=1')).toBeUndefined();
    expect(validateFetchUrl('http://example.com')).toBeUndefined();
  });
  it('非 http(s) / 无 host / 带凭据 / 超长 → 拒绝', () => {
    expect(validateFetchUrl('ftp://example.com')).toMatch(/HTTP/);
    expect(validateFetchUrl('not-a-url')).toMatch(/无效/);
    expect(validateFetchUrl('https://user:pass@example.com')).toMatch(/用户名/);
    expect(validateFetchUrl('https://example.com/' + 'a'.repeat(8192))).toMatch(/8192/);
    expect(validateFetchUrl('')).toMatch(/缺失/);
  });
});

describe('deepseekFetch', () => {
  it('请求形状：POST {baseURL}/tools/fetch + Bearer + JSON body {url}；响应映射 title/content', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f: FetchLike = async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ title: '页标题', content: '# 正文\n内容' });
    };
    vi.stubGlobal('fetch', f);
    const r = await deepseekFetch('https://example.com/x', { apiKey: 'sk-1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.deepseek.com/v1/tools/fetch');
    expect(calls[0]!.init?.method).toBe('POST');
    expect((calls[0]!.init?.headers as Record<string, string>)['Authorization']).toBe('Bearer sk-1');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ url: 'https://example.com/x' });
    expect(r.title).toBe('页标题');
    expect(r.content).toBe('# 正文\n内容');
    expect(r.source).toBe('deepseek');
  });
  it('baseURL 覆盖生效（自定义网关）', async () => {
    const calls: Array<{ url: string }> = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      calls.push({ url: String(url) });
      return jsonResponse({});
    });
    await deepseekFetch('https://example.com/', { apiKey: 'k', baseURL: 'https://gw.example/v1' });
    expect(calls[0]!.url).toBe('https://gw.example/v1/tools/fetch');
  });
  it('非 2xx → 抛错（状态码 + API detail 透传）', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ error: 'blocked' }), { status: 403 }));
    await expect(deepseekFetch('https://example.com/', { apiKey: 'k' }))
      .rejects.toThrow(/403/);
  });
});

describe('deepseekFetch 错误结构化（cr-1905）', () => {
  it('非 2xx → DeepseekFetchError（status / detail 字段——归因不反解 message）', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ error: 'failed to fetch URL' }), { status: 404 }));
    const err = await deepseekFetch('https://example.com/', { apiKey: 'k' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeepseekFetchError);
    expect(err).toMatchObject({ status: 404, detail: 'failed to fetch URL' });
  });
});

describe('fetchPage（双路编排）', () => {
  it('DeepSeek 失败 → 回落本地（source=local + fallbackReason 回传）', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async (url: string | URL) => {
      n++;
      if (String(url).includes('tools/fetch')) {
        return new Response('', { status: 500 });
      }
      // 本地路径：返回 HTML
      return new Response(
        '<html><head><title>本地页</title></head><body><h1>标题一</h1><p>段落</p></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    });
    let reason = '';
    const r = await fetchPage('https://example.com/', { apiKey: 'k' }, { fallbackReason: (m) => { reason = m; } });
    expect(r.source).toBe('local');
    expect(r.title).toBe('本地页');
    expect(r.content).toContain('# 标题一');
    expect(reason).toMatch(/500/);
    expect(n).toBe(2);
  });
  it('DeepSeek 成功 → 不触本地（单次 fetch）', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      return jsonResponse({ title: 't', content: 'c' });
    });
    const r = await fetchPage('https://example.com/', { apiKey: 'k' });
    expect(r.source).toBe('deepseek');
    expect(n).toBe(1);
  });
  it('两路全败 → 错误面带 url + DeepSeek 侧原因 + 本地侧原因（cr-1506 / ISSUE-40）', async () => {
    // 现场形态（11-29 neko 8 例）：裸抛 `本地抓取返回错误 (404 Not Found)`——
    // 不带 url、丢 DeepSeek 侧原因，无法区分「站点反爬 / 路径写错 / 回落缺陷」
    vi.stubGlobal('fetch', async (url: string | URL) => {
      if (String(url).includes('tools/fetch')) {
        return new Response(JSON.stringify({ error: 'quota' }), { status: 429 });
      }
      return new Response('', { status: 404, statusText: 'Not Found' });
    });
    let reason = '';
    await expect(
      fetchPage('https://natalie.mu/archives/123', { apiKey: 'k' }, { fallbackReason: (m) => { reason = m; } }),
    ).rejects.toThrow(/抓取失败 url=https:\/\/natalie\.mu\/archives\/123｜DeepSeek: .*429.*｜本地回落: 本地抓取返回错误 \(404 Not Found\)/);
    expect(reason).toMatch(/429/); // 诊断面回传不受影响
  });
  it('DeepSeek 404 × 本地网络不可达 → 归因「URL 是否存在无法判定」（cr-1905：此前 22 例误读成 URL 写错）', async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      if (String(url).includes('tools/fetch')) {
        return new Response(JSON.stringify({ error: 'failed to fetch URL (request_id: r1)' }), { status: 404 });
      }
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
    });
    const err = await fetchPage('https://raw.githubusercontent.com/a/b/README.md', { apiKey: 'k' }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/｜DeepSeek: 上游未取到正文 \(404，不等于 URL 不存在\)：failed to fetch URL \(request_id: r1\)/);
    expect((err as Error).message).toContain('｜本地回落: 本地抓取网络错误 (read ECONNRESET)');
    expect((err as Error).message).toMatch(/｜归因：本地网络不可达站点，URL 是否存在无法判定$/);
  });
  it('DeepSeek 404 × 本地超时 → 归因「本地超时未触达站点」', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) => {
        if (String(url).includes('tools/fetch')) return Promise.resolve(new Response('', { status: 404 }));
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
        });
      });
      // fetchPage 的本地回落固定 30s——假时钟推进触发 abort，不等真实超时
      const pending = fetchPage('https://example.com/hang', { apiKey: 'k' }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(30_001);
      const err = (await pending) as Error;
      expect(err.message).toContain('｜本地回落: 本地抓取超时 (30s)');
      expect(err.message).toMatch(/｜归因：本地超时未触达站点，URL 是否存在无法判定$/);
    } finally {
      vi.useRealTimers();
    }
  });
  it('DeepSeek 404 × 本地 404 → 归因「两路一致，大概率路径写错」', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404, statusText: 'Not Found' }));
    const err = await fetchPage('https://example.com/missing', { apiKey: 'k' }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/｜本地回落: 本地抓取返回错误 \(404 Not Found\)｜归因：两路一致 404，大概率路径写错$/);
  });
  it('DeepSeek 404 × 本地 200 → 回落成功，fallbackReason 不把 (404) 当状态事实', async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      if (String(url).includes('tools/fetch')) {
        return new Response(JSON.stringify({ error: 'failed to fetch URL' }), { status: 404 });
      }
      return new Response('<p>正文</p>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    let reason = '';
    const r = await fetchPage('https://example.com/real-page', { apiKey: 'k' }, { fallbackReason: (m) => { reason = m; } });
    expect(r.source).toBe('local');
    expect(reason).toMatch(/^上游未取到正文 \(404，不等于 URL 不存在\)：failed to fetch URL$/);
  });
  it('DeepSeek 连接层失败（fetch failed）→ cause 展开进 DeepSeek 段，不附归因', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.deepseek.com'), { code: 'ENOTFOUND' }) });
    });
    const err = await fetchPage('https://example.com/', { apiKey: 'k' }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/｜DeepSeek: getaddrinfo ENOTFOUND api\.deepseek\.com｜本地回落: 本地抓取网络错误 \(getaddrinfo ENOTFOUND api\.deepseek\.com\)$/);
  });
  it('无 key → 直接回落本地（DeepSeek 未配置不炸）', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      urls.push(String(url));
      return new Response('<p>ok</p>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    const r = await fetchPage('https://example.com/', { apiKey: '' });
    expect(r.source).toBe('local');
    expect(urls.every((u) => !u.includes('tools/fetch'))).toBe(true);
  });
});

describe('localFetch（HTML 剥离）', () => {
  it('HTML → Markdown：pre 不被 p 规则吞（短词边界——cr-1347 实锤坑）', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      '<body><p>正文</p><pre>x()</pre></body>',
      { status: 200, headers: { 'Content-Type': 'text/html' } },
    ));
    const r = await localFetch('https://example.com/');
    expect(r.content).toContain('正文');
    expect(r.content).toContain(String.fromCharCode(96, 96, 96));
    expect(r.content).toContain('x()');
  });
  it('HTML → Markdown：script/style 剔除、块级转换、实体解码', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      '<html><head><script>evil()</script><style>.a{}</style></head>' +
      '<body><h2>章题</h2><p>第一段 &amp; 实体</p><ul><li>甲</li><li>乙</li></ul>' +
      '<pre>code()</pre><!-- 注释 --></body></html>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ));
    const r = await localFetch('https://example.com/doc');
    expect(r.title).toBe('example.com'); // 无 <title> 回落 hostname
    expect(r.content).toContain('## 章题');
    expect(r.content).toContain('第一段 & 实体');
    expect(r.content).toContain('- 甲');
    expect(r.content).toContain('- 乙');
    expect(r.content).toContain('```');
    expect(r.content).not.toContain('evil()');
    expect(r.content).not.toContain('.a{}');
    expect(r.content).not.toContain('注释');
  });
  it('无 <title> 面：title 抽取 + 实体解码', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      '<html><head><title>你好 &mdash; 世界</title></head><body><p>x</p></body></html>',
      { status: 200, headers: { 'Content-Type': 'text/html' } },
    ));
    const r = await localFetch('https://example.com/');
    expect(r.title).toBe('你好 — 世界');
  });
  it('非 HTML（纯文本）→ 原文直返', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      'plain text body',
      { status: 200, headers: { 'Content-Type': 'text/plain' } },
    ));
    const r = await localFetch('https://example.com/file.txt');
    expect(r.content).toBe('plain text body');
    expect(r.source).toBe('local');
  });
  it('连接层失败 → 展开 err.cause（Node 只抛 fetch failed；code 不在 message 时前置——cr-1905）', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
      });
    });
    const err = await localFetch('https://example.com/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LocalFetchError);
    expect(err).toMatchObject({ kind: 'network', status: 0 });
    expect((err as Error).message).toBe('本地抓取网络错误 (UNABLE_TO_VERIFY_LEAF_SIGNATURE unable to verify the first certificate)');
  });
  it('超时 abort → 显式超时文案（裸 This operation was aborted 不可读）', async () => {
    vi.stubGlobal('fetch', (_url: string | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
    }));
    const err = await localFetch('https://example.com/slow', 20).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LocalFetchError);
    expect(err).toMatchObject({ kind: 'timeout' });
    expect((err as Error).message).toBe('本地抓取超时 (20ms)');
  });
  it('非 2xx → 抛错（状态码可见）', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 404 }));
    await expect(localFetch('https://example.com/missing')).rejects.toThrow(/404/);
  });
});