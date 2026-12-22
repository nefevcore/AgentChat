// ============================================================
// ac-llm-pool/src/session-affinity.ts —— 会话亲和头注入（llm/before-chat 订阅）
//
// 背景（2026-09-24 连通性复查）：部分托管推理网关要求每会话稳定的
// session 头用于粘性路由/prompt cache（OpenCode Go 2026-09-05 起
// 缺 x-opencode-session 即 400 MissingSessionID）。普通用户不会手配
// llmProviders.<名>.headers——本模块把确认过的事实清单内置为 preset，
// 按 base_url 自动匹配；未知端点默认不发（fail-closed：盲目发头可能
// 触发网关 400，如 Envoy 拒下划线头 / GLM 拒未知归因头）。
//
// 头值 = 按 conversationId 确定性派生的稳定 UUID（无状态：同会话跨
// 重启同值，满足"stable per-conversation"；不同会话自然分流）。派生
// 盐固定于本版本——换盐 = 全体会话换路由目标，只应在重大变更时做。
//
// cr-1943：BigModel / Z.ai 的 GLM Coding Plan 端点同族——网关按
// x-session-id 把请求路由到持有该会话 KV cache 的机器，缺头 = 随机路由
// → 缓存命中约 1/20（magpie-community/plugins #387 实测；三个独立实现
// 抓包一致：lidge-jun/opencodex buildZcodeTraceHeaders / pi-zcode-headers
// / magpie）。本机实证（2026-12-22）：曾据 01a29cc4 三轮 cacheHit 全 0 推断
// 为缺头所致，差分实验（头开 / 关各 4 轮）**未复现** 1/20 态——两组连续轮次
// 均命中 ~9.7K；那些 0 另有原因（整理轮 = tc-base tools 面分歧，见 cr-1942
// 边界；其余 = 供应商缓存 TTL 过期）。保留本条（用户裁决：无害、与官方
// 客户端一致），因果按此降级。只发路由键，不发 ZCode 身份头（User-Agent /
// X-Title / X-ZCode-* 是客户端伪装——不是机制该默认做的事；用户可在
// llmProviders.<名>.headers 自配）。
// ============================================================
import { createHash } from 'node:crypto';
import type { Context } from '@agentchat/cordis';
import type { SessionHeaderSpec } from 'ac-llm'; // llm/* 事件目录 + 池词汇形状（cr-319 归位 owning 包；type-only）

/**
 * 确认过需要会话亲和头的网关事实清单（base_url 后缀匹配，大小写不敏感）。
 * 只收录【官方公告/网关运营方确认】的条目——道听途说的端点不进表
 *（发错头可能帮倒忙）。新增条目须附来源注释。
 */
const SESSION_HEADER_PRESETS: Array<{ urlSuffix: string; header: string }> = [
  {
    urlSuffix: 'opencode.ai',
    header: 'x-opencode-session',
    // OpenCode Go 托管推理 2026-09-05 起强制（400 MissingSessionID），运营方
    // 确认 any stable UUID per conversation works：
    // github.com/openai/openai-agents-python/issues/4841
  },
  {
    // cr-1943：GLM Coding Plan（国内 bigmodel.cn / 海外 api.z.ai）——缓存路由键
    //（同会话每轮不变的裸 UUID；网关据此粘到持有 KV cache 的机器）。来源：
    // magpie-community/plugins packages/zcode/README.md（#387：without it … hit the
    // cache about one time in twenty, with it nearly every turn）；本机 2026-12-22
    // 三会话 cacheHit 对照复现。注：此表纪律是「官方公告 / 网关运营方确认」——
    // 本条是社区多实现实测 + 本机复现，未经官方公告；用户裁决入表（2026-12-22）。
    urlSuffix: 'bigmodel.cn',
    header: 'x-session-id',
  },
  {
    // 同上，海外站点（Z.ai）
    urlSuffix: 'api.z.ai',
    header: 'x-session-id',
  },
];

/**
 * 解析池条目的会话亲和头名：显式 sessionHeader 优先（false = 关闭），
 * 其次 preset 匹配（base_url 后缀），无匹配 = undefined（不发）。
 * 纯函数，测试友好。
 */
export function resolveSessionHeader(
  baseUrl: string | undefined,
  explicit: unknown,
): string | undefined {
  if (explicit === false) return undefined;
  if (explicit !== null && typeof explicit === 'object' && typeof (explicit as { name?: unknown }).name === 'string') {
    const name = (explicit as { name: string }).name;
    return name || undefined;
  }
  if (!baseUrl) return undefined;
  // hostname 精确/后缀匹配（防路径段误配：'https://x.opencode.ai.evil/c' 的
  // host 后接 '.evil' 不命中；等值或以 '.<suffix>' 开头才算子域）
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return undefined; // 非 URL 形态（池归一已挡，防御性兜底）
  }
  for (const p of SESSION_HEADER_PRESETS) {
    if (host === p.urlSuffix || host.endsWith('.' + p.urlSuffix)) return p.header;
  }
  return undefined;
}

/**
 * 会话稳定头值：conversationId + 固定盐 → UUID 形态（确定性——无状态、
 * 跨重启稳定）。conversationId 缺失（无会话语境的探测类调用）时回退
 * 进程级稳定值。
 */
const SESSION_SALT = 'AgentChatSessionAffinity:v1';
const PROCESS_SESSION = uuidOf('process:' + process.pid);

function uuidOf(input: string): string {
  const h = createHash('sha256').update(SESSION_SALT + '\u0000' + input).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function sessionHeaderValue(conversationId: string | undefined): string {
  return uuidOf(conversationId ?? PROCESS_SESSION);
}

/**
 * 会话亲和头注入订阅（apply 装配）。与凭据注入同款模式：拦截链在路由
 * 之前、只改传输头不改路由；观察型监听器必调 next()。headerMap 为
 * provider 名 → 头名的期望集（desiredProviders 解析产物，随池热更刷新）。
 */
export function registerSessionAffinityInjection(
  ctx: Context,
  headerOf: (provider: string) => string | undefined,
): void {
  ctx.on('llm/before-chat', (call, next) => {
    if (call.input.headers) return next(); // 上游显式指定：不覆盖
    const provider = call.input.provider;
    if (!provider) return next();
    const header = headerOf(provider);
    if (!header) return next();
    call.input = {
      ...call.input,
      headers: { [header]: sessionHeaderValue(call.input.meta?.conversationId) },
    };
    return next();
  }, { description: '会话亲和头注入：preset 网关按会话派生稳定 session 头（粘性路由/prompt cache）' });
}