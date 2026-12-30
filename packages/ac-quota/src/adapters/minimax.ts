// ============================================================
// ac-quota/src/adapters/minimax.ts —— MiniMax Coding Plan：订阅 5h / 周窗口（kind=quota）
//
// GET <origin>/backend/account/token_plan/remains_percent，Authorization: Bearer <订阅 Key>
// 只取 model_remains 里 model_name=general 的条目（Go 档 DeepSeek-Flash 精确大写只耗周额度、
// 5h 恒 0%——其余条目不重复计；无 general 时退首条）。百分比字段带 "%" 字符串；
// *_status 1 正常 / 2 已用尽 / 3 无此限制（该窗口不报）。base_resp.status_code 0 成功 /
// 1016 Key 无效 / 1003 无权限。核验脚本 admin/scripts/minimax-quota-check.cjs；笔记 §2。
// ============================================================
import { getJson, isoFromMs, liveDoc, num, originOf, QuotaFetchError, round1 } from './shared.ts';
import type { QuotaAdapter, QuotaDoc, QuotaFetchInput, QuotaWindow } from '../types.ts';

interface Remains {
  model_name?: string;
  current_interval_used_percent?: string | number;
  current_interval_status?: number;
  end_time?: number;
  current_weekly_used_percent?: string | number;
  current_weekly_status?: number;
  weekly_end_time?: number;
}
interface RemainsResp { base_resp?: { status_code?: number; status_msg?: string }; model_remains?: Remains[] }

/** 单窗口归一；status 3 = 无此限制 → null */
function windowOf(name: string, seconds: number, usedRaw: unknown, statusRaw: unknown, resetMs: unknown): QuotaWindow | null {
  const status = num(statusRaw);
  if (status === 3) return null;
  const usedPct = num(usedRaw);
  const exhausted = status === 2;
  // MiniMax 未使用的 5h 窗口从「首次使用」起算——end_time 随查询时刻漂移，
  // 报确切重置时刻会误导；改给说明文案（resetsAt=null）。
  const unusedFiveHour = name === 'five_hour' && usedPct <= 0 && !exhausted;
  return {
    name, seconds, usedPct,
    remainingPct: round1(Math.max(0, 100 - usedPct)),
    resetsAt: unusedFiveHour ? null : isoFromMs(resetMs),
    ...(unusedFiveHour ? { resetsHint: '首次使用起算' } : {}),
    exhausted,
  };
}

export const minimax: QuotaAdapter = {
  id: 'minimax',
  kind: 'quota',
  hosts: ['api.minimax.cn'],
  async fetch(input: QuotaFetchInput): Promise<QuotaDoc> {
    const j = (await getJson(originOf(input.baseUrl) + '/backend/account/token_plan/remains_percent', { Authorization: 'Bearer ' + input.apiKey }, input)) as RemainsResp | null;
    const code = num(j?.base_resp?.status_code);
    if (code !== 0) throw new QuotaFetchError(`MiniMax status_code=${code} ${j?.base_resp?.status_msg ?? ''}`.trim());
    const arr = j?.model_remains ?? [];
    const m = arr.find((x) => x.model_name === 'general') ?? arr.at(0);
    if (!m) throw new QuotaFetchError('响应无 model_remains');
    const doc = liveDoc(minimax, input);
    doc.plan = m.model_name ?? null;
    for (const w of [
      windowOf('five_hour', 5 * 3600, m.current_interval_used_percent, m.current_interval_status, m.end_time),
      windowOf('weekly', 7 * 24 * 3600, m.current_weekly_used_percent, m.current_weekly_status, m.weekly_end_time),
    ]) {
      if (w) doc.windows.push(w);
    }
    return doc;
  },
};
