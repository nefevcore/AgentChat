// ============================================================
// client/promptTools.ts —— System Prompt 面板「工具面」视图的纯派生（cr-1992）
//
// agents/tool-defs 回执经 toToolDefs 成 provider 载荷形（{ type:'function',
// function:{ name, description, parameters } }）；本模块把它摊成按名排序的
// 行（名 / 摘要 / token 估算 / 参数表）。纯函数、零 Vue 依赖——jsdom 单测直测。
// 呈现口径 = 模型面（摘要 + 参数首分句，与真 run 同口径压缩 cr-1819）；用法全文
// 经 help 工具按需取回，不在面板呈现。
// ============================================================
import { estimateTokens } from './tokens.ts';

export interface ToolParamRow { name: string; type: string; required: boolean; description: string }
export interface ToolRow { name: string; description: string; tokens: number; params: ToolParamRow[] }

/** schema 单值 → 可读类型标签（枚举展开为字面量联合——与 ac-tool-disclosure typeLabelOf 同口径） */
export function paramTypeLabel(sub: Record<string, unknown>): string {
  const union = Array.isArray(sub.anyOf) ? sub.anyOf : Array.isArray(sub.oneOf) ? sub.oneOf : undefined;
  if (union !== undefined) return union.map((x) => paramTypeLabel((x ?? {}) as Record<string, unknown>)).join(' | ');
  const en = Array.isArray(sub.enum) ? sub.enum.filter((x): x is string => typeof x === 'string') : [];
  if (en.length > 0) return en.map((v) => JSON.stringify(v)).join(' | ');
  if (sub.type === 'array') return 'array<' + paramTypeLabel((sub.items ?? {}) as Record<string, unknown>) + '>';
  if (sub.type === 'object') return 'object';
  return typeof sub.type === 'string' ? sub.type : 'unknown';
}

/** provider 载荷形工具定义 → 面板行（按名排序；坏条目跳过——旧宿主 / 空面回执不炸面板） */
export function toolRowsOf(defs: unknown): ToolRow[] {
  if (!Array.isArray(defs)) return [];
  const rows: ToolRow[] = [];
  for (const raw of defs) {
    // 运行时防线：回执来自 RPC，条目 / 子表可能是 null（类型面按 JSON 世界收窄）
    const d = raw as { type?: unknown; function?: { name?: unknown; description?: unknown; parameters?: unknown } } | null | undefined;
    const fn = d?.function;
    if (!fn || typeof fn.name !== 'string' || fn.name === '') continue;
    const parameters = (fn.parameters ?? {}) as Record<string, unknown>;
    const props = (parameters.properties ?? {}) as Record<string, Record<string, unknown> | null | undefined>;
    const required = new Set(Array.isArray(parameters.required) ? (parameters.required as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    const params = Object.entries(props).map(([name, sub]) => ({
      name,
      type: paramTypeLabel(sub ?? {}),
      required: required.has(name),
      description: typeof sub?.description === 'string' ? sub.description : '',
    }));
    rows.push({ name: fn.name, description: typeof fn.description === 'string' ? fn.description : '', tokens: estimateTokens(JSON.stringify(d)), params });
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
