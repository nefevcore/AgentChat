// ============================================================
// ac-web-search-core —— web 检索域纯库（零 cordis 依赖）
//
// 两面：web_search provider（tavily/serpapi/brave/duckduckgo/deepseek
// 特型——src web/web-search 原样平移）+ web_fetch 网页抓取
//（cr-1347：DeepSeek /v1/tools/fetch 优先、本地回落）。ac-web-tools 行
// 消费；key 四层解析链（行配置 → ac-credentials〔Agent 级→全局〕→
// 搜索池引用 searchpool:<名> → 环境变量 TAVILY_API_KEY 等）在行内组装。
// 2026-09-03 注册表收敛：只收经实证的 tavily/deepseek（未实测的三家
// 不保证可用，注册表摘除后行侧不可选）；实现文件与个体工厂导出保留，
// 需要时加回注册表一行即可。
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
// cr-1347：网页抓取（web_fetch 纯库——DeepSeek /tools/fetch 优先 + 本地回落）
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

/** provider 注册表（工厂表；行侧按名取用）。2026-09-03 收敛：tavily/deepseek
 *  两个经实证 provider——serpapi/brave/duckduckgo 个体工厂仍导出但不在表 */
export const PROVIDER_REGISTRY: Partial<Record<string, SearchProviderFactory>> = {
  tavily: createTavilyProvider,
  deepseek: createDeepSeekProvider,
};
