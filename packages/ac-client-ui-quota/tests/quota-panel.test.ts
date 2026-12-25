// @vitest-environment jsdom
// ============================================================
// ac-client-ui-quota/tests/quota-panel.test.ts —— 面板窗口副行渲染回归（cr-2014）
//
// 根因形态：模板 v-if 曾写成 `w.resetsAt && !w.exhausted`——把「提供商报告已用尽」
// 当成「无重置时间」吞掉副行；两字段正交（适配器对用尽窗口也给 resetsAt，null 才是
// 未知），用尽时「何时恢复」正是要看的。本测试真挂载 QuotaPanel（createApp 直 mount
// ——项目惯例，@vue/test-utils 不可用），rpc 桩回含用尽窗口的快照，断言 .qp-wreset
// 在位且带重置时刻；resetsAt 缺席才不渲染。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';
import { CLIENT_CONTEXT_KEY } from 'ac-client-runtime';
import QuotaPanel from '../client/QuotaPanel.vue';
import type { QuotaCheckResult, QuotaWindow } from 'ac-quota';

// 重置时刻取相对 now（+4 天）：倒计时 / 跨日格式不随真实日期漂移
const RESET_AT = new Date(Date.now() + 4 * 86_400_000).toISOString();
const win = (over: Partial<QuotaWindow>): QuotaWindow => ({ name: 'weekly', seconds: 604800, usedPct: 100, remainingPct: 0, resetsAt: RESET_AT, exhausted: true, ...over });

const unmounts: Array<() => void> = [];
afterEach(() => { for (const off of unmounts.splice(0)) off(); document.body.innerHTML = ''; });

function mountPanel(windows: QuotaWindow[]): void {
  const snapshot: QuotaCheckResult = {
    checkedAt: '2026-12-25T01:00:00.000Z', skipped: [],
    results: [{ provider: 'zhipu', account: 'addon', plan: 'pro', kind: 'quota', status: 'live', error: null, retrievedAt: '2026-12-25T01:00:00.000Z', balances: [], windows, details: {} }],
  };
  const el = document.createElement('div');
  document.body.appendChild(el);
  const app = createApp(QuotaPanel);
  app.provide(CLIENT_CONTEXT_KEY, { rpc: { call: async () => snapshot } } as never);
  app.mount(el);
  unmounts.push(() => { app.unmount(); el.remove(); });
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const text = (el: Element | null | undefined): string => el?.textContent?.trim() ?? '';

describe('cr-2014 · 额度面板用尽窗口的重置副行', () => {
  it('用尽窗口带 resetsAt → 副行在位、报重置时刻 + 倒计时（exhausted 不再吞副行）', async () => {
    mountPanel([win({})]);
    await nextTick();
    await settle();
    const rows = document.querySelectorAll('.qp-window');
    expect(rows).toHaveLength(1);
    expect(text(rows[0]?.querySelector('.qp-wtext'))).toBe('已用尽');
    expect(rows[0]?.classList.contains('is-err')).toBe(true);
    expect(text(rows[0]?.querySelector('.qp-wreset'))).toMatch(/^重置 \d{2}-\d{2} \d{2}:\d{2}（.+后）$/);
  });

  it('resetsAt 缺席（null = 未知）→ 不渲染副行；非用尽窗口照旧渲染', async () => {
    mountPanel([
      win({ resetsAt: null }),
      win({ name: 'five_hour', seconds: 18000, usedPct: 25, remainingPct: 75, exhausted: false }),
    ]);
    await nextTick();
    await settle();
    const rows = document.querySelectorAll('.qp-window');
    expect(rows).toHaveLength(2);
    expect(text(rows[0]?.querySelector('.qp-wtext'))).toBe('已用尽');
    expect(rows[0]?.querySelector('.qp-wreset')).toBeNull();
    expect(text(rows[1]?.querySelector('.qp-wreset'))).toMatch(/^重置 /);
  });
});
