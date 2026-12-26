// ============================================================
// ac-web-search-core —— web 检索域纯库（零 cordis 依赖）
//
// 两面：web_search provider（tavily/serpapi/brave/duckduckgo/deepseek
// 特型）+ web_fetch 网页抓取（DeepSeek /v1/tools/fetch 优先、本地回落）。
// ac-web-tools 行消费；key 四层解析链（行配置 → ac-credentials〔Agent 级→
// 全局〕→ 搜索池引用 searchpool:<名> → 环境变量 TAVILY_API_KEY 等）
// 在行内组装。
// 注册表只收 tavily/deepseek：serpapi/brave/duckduckgo 未验证过可用性——实现文件与
// 个体工厂导出保留但不在表（行侧不可选），需要时加回注册表一行即可。
// ============================================================
export type {
  ProviderConfig,
  SearchResult,
  SearchResponse,
  SearchParams,
  SearchProvider,
  SearchProviderFactory,
} from './types.ts';
export { createTavilyProvider } from './tavily.ts';
export { createSerpApiProvider } from './serpapi.ts';
export { createBraveProvider } from './brave.ts';
export { createDuckDuckGoProvider } from './duckduckgo.ts';
export { createDeepSeekProvider, mapSearchResponse } from './deepseek.ts';
// 网页抓取（web_fetch 纯库——DeepSeek /tools/fetch 优先 + 本地回落）
export {
  fetchPage,
  deepseekFetch,
  localFetch,
  validateFetchUrl,
  DeepseekFetchError,
  LocalFetchError,
  type FetchResult,
} from './fetcher.ts';

import { createTavilyProvider } from './tavily.ts';
import { createDeepSeekProvider } from './deepseek.ts';
import type { SearchProviderFactory } from './types.ts';

/** provider 注册表（工厂表；行侧按名取用；收录范围与原因见文件头） */
export const PROVIDER_REGISTRY: Partial<Record<string, SearchProviderFactory>> = {
  tavily: createTavilyProvider,
  deepseek: createDeepSeekProvider,
};
