// ============================================================
// ac-quota/src/registry.ts —— 提供商适配器注册表（连接 base_url 的 host → 适配器）
//
// 只认已实测的官方 host（admin 笔记标「未实测」的提供商 / 海外 host 不接——接了也无法
// 验证）。新增提供商 = 加一个 QuotaAdapter 进 ADAPTERS，工具行零改动。cr-1957
// ============================================================
import { deepseek } from './adapters/deepseek.ts';
import { minimax } from './adapters/minimax.ts';
import { zhipu } from './adapters/zhipu.ts';
import type { QuotaAdapter } from './types.ts';

export const ADAPTERS: readonly QuotaAdapter[] = [deepseek, minimax, zhipu];

/** 连接 base_url → 适配器（host 小写精确匹配）；无法解析 / 未知 host → null */
export function detectAdapter(baseUrl: string | undefined): QuotaAdapter | null {
  if (!baseUrl) return null;
  let host: string;
  try { host = new URL(baseUrl).host.toLowerCase(); } catch { return null; }
  return ADAPTERS.find((a) => a.hosts.includes(host)) ?? null;
}

/** 支持范围的可读描述（报错指路用） */
export function supportedLabel(): string {
  return ADAPTERS.map((a) => `${a.id}（${a.hosts.join(', ')}）`).join(' / ');
}
