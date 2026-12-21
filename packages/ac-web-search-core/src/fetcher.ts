// ============================================================
// ac-web-search-core/src/fetcher.ts —— 网页抓取（web_fetch 纯库）
//
// 双路（用户 2026-11-27 要求：优先 DeepSeek，回落本地）：
//   ① DeepSeek 官方 /v1/tools/fetch（2026-11 实测：POST {url} →
//      {title, content}——content 为 Markdown 正文；与 /tools/search
//      共用同一 API Key 与 baseURL；403=安全策略拒/429=超 QPS（Fetch 25 QPS）；
//      404=上游单句「failed to fetch URL」——站点 404 与抓取失败同形，两路
//      全败按本地回落结果消歧（cr-1905）。URL 约束：≤8192 字符、HTTP(S)、
//      含 host、无用户名密码。
//   ② 本地回落：原生 fetch 拉 HTML → 剥离为近 Markdown 纯文本
//      （脚本/样式/注释剔除 + 块级标签转换）。无 key / API 失败时启用。
// 零 cordis 依赖（纯库）；key 解析链在 ac-web-tools 行内组装（与
// web_search 同源四层链）。
// ============================================================
import type { ProviderConfig } from './types.ts';

const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';

/** 抓取结果（标准化输出——与 DeepSeek API 字段同形） */
export interface FetchResult {
  url: string;
  title: string;
  /** Markdown 正文 */
  content: string;
  /** 实际服务路径（deepseek / local——回 QQ/日志用） */
  source: 'deepseek' | 'local';
  response_time: number;
}

// ---- 错误面（cr-1905 2026-12-21）----
// 两路失败各有结构化形态：fetchPage 交叉归因读 DeepSeek status 与本地失败种类，
// 不从 message 文本反解。连接层失败 Node fetch 只抛 `fetch failed`，真因在 err.cause。

/** DeepSeek /tools/fetch 非 2xx（status 供归因：404 是上游单句文案，不等于 URL 不存在） */
export class DeepseekFetchError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, detail: string) {
    super(`DeepSeek fetch API 返回错误 (${status})${detail ? '：' + detail : ''}`);
    this.status = status;
    this.detail = detail;
  }
}

/** 本地回落失败：http = 拿到响应码；network = 连接层（DNS/TLS/重置）；timeout = 本地等满 timeoutMs */
export class LocalFetchError extends Error {
  readonly kind: 'http' | 'network' | 'timeout';
  /** http 时的响应码；其余为 0 */
  readonly status: number;
  constructor(kind: 'http' | 'network' | 'timeout', message: string, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

/** 错误文本取最深一层：连接层失败的 message 恒为 `fetch failed`，真因在 cause（code 不在 message 时前置） */
function rootCause(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  const msg = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  if (!msg) return err instanceof Error ? err.message : String(err);
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && !msg.includes(code) ? `${code} ${msg}` : msg;
}

/** URL 预校验（与 DeepSeek API 约束对齐；本地路径同样适用） */
export function validateFetchUrl(url: string): string | undefined {
  if (!url || url.length > 8192) return 'URL 缺失或超过 8192 字符';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'URL 无效';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '仅支持 HTTP/HTTPS URL';
  if (!u.hostname) return 'URL 缺少 host';
  if (u.username || u.password) return 'URL 不能携带用户名或密码';
  return undefined;
}

/** DeepSeek /tools/fetch 调用（cfg.apiKey 为空直接抛错交回落） */
export async function deepseekFetch(url: string, cfg: ProviderConfig): Promise<FetchResult> {
  if (!cfg.apiKey) throw new Error('未配置 DeepSeek API 密钥');
  const endpoint = `${cfg.baseURL || DEEPSEEK_DEFAULT_BASE_URL}/tools/fetch`;
  const startTime = Date.now();
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url }),
  });
  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    let detail = '';
    try {
      const err = JSON.parse(errorBody) as { error?: string | { message?: string }; message?: string };
      detail = typeof err.error === 'string' ? err.error : (err.error?.message ?? err.message ?? '');
    } catch {
      detail = errorBody.slice(0, 200);
    }
    throw new DeepseekFetchError(response.status, detail);
  }
  const data = (await response.json()) as { title?: string; content?: string };
  return {
    url,
    title: data.title ?? '',
    content: data.content ?? '',
    source: 'deepseek',
    response_time: (Date.now() - startTime) / 1000,
  };
}

// ---- 本地回落：HTML → 近 Markdown ----

/** HTML 实体解码（named 常见面 + 数字形式） */
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '\u2018', rsquo: '\u2019',
  ldquo: '\u201C', rdquo: '\u201D', middot: '·', copy: '©', reg: '®',
};

function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g, (m, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    const v = name ? ENTITIES[name] : undefined;
    return v ?? m;
  });
}

/** 块级标签 → Markdown 前缀/后缀（转换表核心；inline 标签直接剥壳） */
// 注意：短词规则须带边界（<p> 不能吞 <pre>——p 后限空白或 >；li 同理防 <link>）
const BLOCK_RULES: Array<{ re: RegExp; open: string; close: string }> = [
  { re: /<h1[^>]*>/gi, open: '\n\n# ', close: '\n' },
  { re: /<h2[^>]*>/gi, open: '\n\n## ', close: '\n' },
  { re: /<h3[^>]*>/gi, open: '\n\n### ', close: '\n' },
  { re: /<h4[^>]*>/gi, open: '\n\n#### ', close: '\n' },
  { re: /<h5[^>]*>/gi, open: '\n\n##### ', close: '\n' },
  { re: /<h6[^>]*>/gi, open: '\n\n###### ', close: '\n' },
  { re: /<p(?:\s[^>]*)?>|<p\s*\/>/gi, open: '\n\n', close: '' },
  { re: /<(div|section|article|header|footer|main|aside|nav)[^>]*>/gi, open: '\n\n', close: '\n\n' },
  { re: /<li(?:\s[^>]*)?>/gi, open: '\n- ', close: '' },
  { re: /<(tr|table|tbody)[^>]*>/gi, open: '\n\n', close: '\n' },
  { re: /<t[dh][^>]*>/gi, open: ' | ', close: '' },
  { re: /<blockquote[^>]*>/gi, open: '\n\n> ', close: '\n' },
  { re: /<pre[^>]*>/gi, open: '\n\n```\n', close: '\n```\n' },
  { re: /<br\s*\/?>/gi, open: '\n', close: '' },
  { re: /<hr\s*\/?>/gi, open: '\n\n---\n\n', close: '' },
];

/** 链接保留文本面（剥壳丢 href——纯文本检索用；DeepSeek 路才有完整 Markdown） */
function htmlToMarkdown(html: string): string {
  let s = html;
  // 文档头/遗留杂项剥除（doctype / xml 声明）
  s = s.replace(/^\s*<!(?:doctype|DOCTYPE)[^>]*>\s*/g, '');
  s = s.replace(/^\s*<\?xml[^>]*\?>\s*/g, '');
  // 剔除非内容块（含嵌套内容整块丢弃）
  s = s.replace(/<(script|style|noscript|template|svg|head|iframe|form)[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  // a 标签壳剥掉保内文
  s = s.replace(/<a\s[^>]*>([\s\S]*?)<\/a\s*>/gi, '$1');
  // 块级转换
  for (const { re, open, close } of BLOCK_RULES) {
    s = s.replace(re, open);
  }
  // 尾闭合标签统一剥除（前缀语义已由 open 侧携带）
  s = s.replace(/<\/(?:p|div|section|article|header|footer|main|aside|nav|li|ul|ol|table|tbody|thead|tr|blockquote|pre|h[1-6])\s*>/gi, '');
  // 剩余任意标签剥壳（inline：strong/em/span/code…）
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  s = decodeEntities(s);
  // 空白收敛
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  s = s.replace(/ {2,}/g, ' ');
  return s.trim();
}

/** <title> 抽取（缺席回落 hostname） */
function extractTitle(html: string, fallbackHost: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
  return m ? decodeEntities(m[1].trim()) : fallbackHost;
}

/** 本地回落抓取（原生 fetch + 剥离；非 HTML 直接返回原文） */
export async function localFetch(url: string, timeoutMs = 30000): Promise<FetchResult> {
  const u = new URL(url);
  const startTime = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(u, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentChat/1.0; +https://localhost)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      },
      signal: controller.signal,
    });
  } catch (err) {
    // 超时与连接层分开报：abort 只抛裸 `This operation was aborted`、连接层只抛
    // `fetch failed`（真因在 cause）——不带出来日志上分不清「本地等满 30s」与
    // 「DNS/TLS 挂」（cr-1905）
    if (controller.signal.aborted) {
      const t = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
      throw new LocalFetchError('timeout', `本地抓取超时 (${t})`);
    }
    throw new LocalFetchError('network', `本地抓取网络错误 (${rootCause(err)})`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw new LocalFetchError('http', `本地抓取返回错误 (${response.status} ${response.statusText})`, response.status);
  }
  const contentType = response.headers.get('content-type') ?? '';
  const body = await response.text();
  const isHtml = /html/i.test(contentType) || /<\s*(!doctype|html|body|div|p|h1)[\s>]/i.test(body.slice(0, 1000));
  if (!isHtml) {
    return {
      url,
      title: u.hostname,
      content: body.length > 100_000 ? body.slice(0, 100_000) : body,
      source: 'local',
      response_time: (Date.now() - startTime) / 1000,
    };
  }
  return {
    url,
    title: extractTitle(body, u.hostname),
    content: htmlToMarkdown(body),
    source: 'local',
    response_time: (Date.now() - startTime) / 1000,
  };
}

/**
 * 抓取双路编排：优先 DeepSeek /tools/fetch，失败回落本地。
 * 回落时经 opts.fallbackReason 回传 DeepSeek 侧失败原因（诊断面）。
 * 两路全败的错误面带交叉归因：DeepSeek 对「站点 404」与「抓取器抓不到」回同一句
 * `(404)：failed to fetch URL`，只有本地回落结果能消歧（cr-1905——此前 22 例把
 * 本地网络不可达误读成 URL 写错）。
 */
export async function fetchPage(
  url: string,
  cfg: ProviderConfig,
  opts: { fallbackReason?: (r: string) => void } = {},
): Promise<FetchResult> {
  try {
    return await deepseekFetch(url, cfg);
  } catch (err) {
    // 两路全败：错误面带 url + 两阶段原因（cr-1506 / ISSUE-40）——此前裸抛本地侧
    // `本地抓取返回错误 (404 …)`，不带 url、丢 DeepSeek 侧原因，只能回翻 arguments。
    const message = deepseekFailureText(err);
    opts.fallbackReason?.(message);
    try {
      return await localFetch(url);
    } catch (localErr) {
      const localMessage = localErr instanceof Error ? localErr.message : String(localErr);
      throw new Error(`抓取失败 url=${url}｜DeepSeek: ${message}｜本地回落: ${localMessage}${attribute404(err, localErr)}`);
    }
  }
}

/** DeepSeek 侧失败文案：404 不写成状态事实（上游对站点 404 与抓取失败同文案）；连接层错误展开 cause */
function deepseekFailureText(err: unknown): string {
  if (err instanceof DeepseekFetchError && err.status === 404) {
    return `上游未取到正文 (404，不等于 URL 不存在)${err.detail ? '：' + err.detail : ''}`;
  }
  return rootCause(err);
}

/** DeepSeek 404 × 本地结果 → 归因尾段（只有本地结果能消歧；非 404 的 DeepSeek 失败文案本就自明，不附） */
function attribute404(deepseek: unknown, local: unknown): string {
  if (!(deepseek instanceof DeepseekFetchError && deepseek.status === 404) || !(local instanceof LocalFetchError)) return '';
  if (local.kind === 'timeout') return '｜归因：本地超时未触达站点，URL 是否存在无法判定';
  if (local.kind === 'network') return '｜归因：本地网络不可达站点，URL 是否存在无法判定';
  if (local.status === 404) return '｜归因：两路一致 404，大概率路径写错';
  return `｜归因：站点可达（本地 ${local.status}），DeepSeek 404 属上游抓取失败而非 URL 不存在`;
}
