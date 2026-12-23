// ============================================================
// ac-quota/src/adapters/deepseek.ts —— DeepSeek 官方：预充值余额（kind=balance）
//
// GET <origin>/user/balance，Authorization: Bearer <key>
// 响应 { is_available, balance_infos: [{ currency, total_balance, granted_balance,
// topped_up_balance }] }——金额为字符串；实测样本见 admin 笔记 quota-provider-apis.md §1。
// 无窗口、无用接口（用量只能靠本地账本）。is_available=false 仍是 live 读数
// （「不可用」是余额判据，归消费方）。cr-1957
// ============================================================
import { getJson, liveDoc, num, originOf } from './shared.ts';
import type { QuotaAdapter, QuotaBalance, QuotaDoc, QuotaFetchInput } from '../types.ts';

interface BalanceInfo { currency?: string; total_balance?: string; granted_balance?: string; topped_up_balance?: string }
interface BalanceResp { is_available?: boolean; balance_infos?: BalanceInfo[] }

export const deepseek: QuotaAdapter = {
  id: 'deepseek',
  kind: 'balance',
  hosts: ['api.deepseek.com'],
  async fetch(input: QuotaFetchInput): Promise<QuotaDoc> {
    const j = (await getJson(originOf(input.baseUrl) + '/user/balance', { Authorization: 'Bearer ' + input.apiKey }, input)) as BalanceResp | null;
    const doc = liveDoc(deepseek, input);
    doc.details.isAvailable = j?.is_available !== false;
    for (const b of j?.balance_infos ?? []) {
      if (typeof b.currency !== 'string') continue;
      const bal: QuotaBalance = { currency: b.currency, amount: num(b.total_balance) };
      if (b.granted_balance !== undefined) bal.granted = num(b.granted_balance);
      if (b.topped_up_balance !== undefined) bal.toppedUp = num(b.topped_up_balance);
      doc.balances.push(bal);
    }
    return doc;
  },
};
