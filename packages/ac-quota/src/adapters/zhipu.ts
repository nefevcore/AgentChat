// ============================================================
// ac-quota/src/adapters/zhipu.ts —— 智谱 GLM Coding Plan（BigModel / Z.AI）：订阅 5h / 周 / 月工具额度（kind=quota）
//
// GET <origin>/api/monitor/usage/quota/limit，头 authorization: <完整 API key>——⚠ 不加 Bearer
// （格式 <id>.<secret>，与另两家不同；见笔记 §3）。响应 { code: 200, data: { level, limits[] } }。
// 按 type + unit + number 认窗口（不可用下标）：CREDIT_LIMIT / TOKENS_LIMIT × (unit 3, number 5)
// = 5 小时 prompt 池；(unit 6, number 1) = 周 prompt 池（部分账号不返回）；TIME_LIMIT × (unit 5,
// number 1) = 月工具 / MCP 额度。percentage = 已用百分比；nextResetTime 毫秒。limits 为空 =
// 账号无 Coding Plan → unavailable（不是失败）。核验脚本 admin/scripts/zai-quota-check.cjs；
// 来源 zai-org/zcode。
// ============================================================
import { finiteNum, getJson, isoFromMs, liveDoc, num, originOf, QuotaFetchError, round1 } from './shared.ts';
import type { QuotaAdapter, QuotaDoc, QuotaFetchInput, QuotaWindow } from '../types.ts';

interface Limit { type?: string; unit?: number; number?: number; usage?: number; currentValue?: number; remaining?: number; percentage?: number; nextResetTime?: number }
interface QuotaResp { code?: number; msg?: string; data?: { level?: string; limits?: Limit[] } }

/** limit 条目 → 归一窗口；不认识的 type / unit / number 组合 → null（不猜） */
function windowOf(l: Limit): QuotaWindow | null {
  const type = String(l.type ?? '');
  const unit = num(l.unit);
  const number = num(l.number);
  const promptPool = type === 'CREDIT_LIMIT' || type === 'TOKENS_LIMIT';
  let name: string;
  let seconds: number | null;
  if (promptPool && unit === 3 && number === 5) { name = 'five_hour'; seconds = 5 * 3600; }
  else if (promptPool && unit === 6 && number === 1) { name = 'weekly'; seconds = 7 * 24 * 3600; }
  else if (type === 'TIME_LIMIT' && unit === 5 && number === 1) { name = 'monthly_tools'; seconds = null; }
  else return null;
  const percentage = finiteNum(l.percentage);
  const usage = num(l.usage);
  const usedPct = percentage !== null
    ? percentage
    : (usage > 0 ? round1((num(l.currentValue) / usage) * 100) : 0);
  // remaining 非法（null / 空串 / 非数）不当 0——只认真正解析出的有限数 ≤0
  const remaining = finiteNum(l.remaining);
  return {
    name, seconds, usedPct,
    remainingPct: round1(Math.max(0, 100 - usedPct)),
    resetsAt: isoFromMs(l.nextResetTime),
    exhausted: remaining !== null && remaining <= 0,
  };
}

export const zhipu: QuotaAdapter = {
  id: 'zhipu',
  kind: 'quota',
  hosts: ['open.bigmodel.cn', 'bigmodel.cn', 'api.z.ai'],
  async fetch(input: QuotaFetchInput): Promise<QuotaDoc> {
    const j = (await getJson(originOf(input.baseUrl) + '/api/monitor/usage/quota/limit', { authorization: input.apiKey }, input)) as QuotaResp | null;
    if (j?.code !== 200 || !j.data) throw new QuotaFetchError(`智谱 code=${j?.code ?? '?'} ${j?.msg ?? ''}`.trim());
    const doc = liveDoc(zhipu, input);
    doc.plan = j.data.level ?? null;
    const limits = j.data.limits ?? [];
    if (limits.length === 0) {
      doc.status = 'unavailable';
      doc.error = '账号无 Coding Plan 额度（limits 为空）';
      return doc;
    }
    for (const l of limits) {
      const w = windowOf(l);
      if (w) doc.windows.push(w);
    }
    doc.details.limits = limits;
    return doc;
  },
};
