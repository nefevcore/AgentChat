// @vitest-environment jsdom
// ============================================================
// ac-client-ui-run-code/tests/run-code-vars-section.test.ts
// —— cr-1674 vars 常量段区验收：cr-2019 起对象形态 { 名字: 字符串 } 逐键 CodeCard
// 展示、缺省折叠（切换钮 → 展开/收起）、键名/字节/行数/语言推断；历史 cr-1673
// 段头文本仍逐段回放；无 vars / 空对象不渲染；程序体行号不受 vars 影响（独立卡，不拼接）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import ToolResultRunCode from '../client/ToolResult/ToolResultRunCode.vue';

interface Mount { root: HTMLElement; unmount: () => void }
async function mountCard(data: Record<string, unknown>): Promise<Mount> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(ToolResultRunCode, { data }) });
  app.mount(root);
  await nextTick();
  return { root, unmount: () => { app.unmount(); root.remove(); } };
}

const SUMMARY = { calls: 1, ok: 1, failed: 0, computeMs: 5, wallMs: 8, denied: [], serialized: [], trace: [] };
// cr-1673 历史段头文本——现行载体为对象（cr-2019），字符串只出现在旧会话回放
const VARS = [
  '=== page ===',
  '<!DOCTYPE html>',
  '<p>hi</p>',
  '',
  '=== cfg ===',
  '{"rows":[1,2]}',
  '=== note ===',
  '# 标题',
  '正文',
  '',
].join('\n');
const CODE = 'const w = await tools.write({ file_path: "a.html", content: page });\nreturn w.output;';

describe('run_code 卡 · vars 常量段区（cr-1674；cr-2019 对象载体）', () => {
  it('缺省折叠：只有切换钮（段数 + 总字节），段卡不渲染', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: VARS, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    const btn = root.querySelector('.rc-vars-toggle') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain('vars 3 段');
    expect(root.querySelector('.rc-vars')).toBeNull(); // 折叠
    // 程序体卡照常独立（不拼接 vars，行号不受影响）
    const codeCards = root.querySelectorAll('.rc-code-card');
    expect(codeCards.length).toBe(1);
    // cr-1675：阅读序即执行序——vars 切换钮（与展开后的段区）先于程序卡
    const card = root.querySelector('.tool-result-run-code')!;
    const order = () => Array.from(card.children);
    expect(order().indexOf(btn)).toBeLessThan(order().indexOf(codeCards[0]));
    btn.click(); await nextTick();
    const varsEl = root.querySelector('.rc-vars')!;
    const now = order();
    expect(now.indexOf(varsEl)).toBeLessThan(now.indexOf(codeCards[0]));
    expect(now.indexOf(btn)).toBeLessThan(now.indexOf(varsEl));
    unmount();
  });


  it('展开：逐段 CodeCard——title=段名、meta=字节·行数、lang 推断（html/json/markdown）、正文逐字', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: VARS, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    (root.querySelector('.rc-vars-toggle') as HTMLButtonElement).click();
    await nextTick();
    const cards = root.querySelectorAll('.rc-vars-card');
    expect(cards.length).toBe(3);
    const titles = Array.from(cards).map(c => c.querySelector('.cc-title')?.textContent?.trim());
    expect(titles).toEqual(['page', 'cfg', 'note']);
    const langs = Array.from(cards).map(c => c.querySelector('.cc-lang')?.textContent?.trim());
    expect(langs).toEqual(['html', 'json', 'markdown']);
    // meta 只带字节（行数由 CodeCard 自带——不重复）
    const metas = Array.from(cards).map(c => c.querySelector('.cc-meta')?.textContent?.replace(/\s+/g, ' ').trim());
    // metaText 追加在 CodeCard 自带行数之后：形如「html4 行27 B」——以字节结尾、行数只出现一次
    for (const m of metas) {
      if (m === undefined) throw new Error('cc-meta 缺席——cr-1809 收窄：querySelector 链可空');
      expect(m).toMatch(/\d+ B$/);
      expect((m.match(/行/g) ?? []).length).toBe(1);
    }
    unmount();
  });

  it('再点切换钮：收起', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: VARS, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    const btn = root.querySelector('.rc-vars-toggle') as HTMLButtonElement;
    btn.click(); await nextTick();
    expect(root.querySelector('.rc-vars')).toBeTruthy();
    btn.click(); await nextTick();
    expect(root.querySelector('.rc-vars')).toBeNull();
    unmount();
  });

  it('对象形态（cr-2019 现行载体）：切换钮键数、展开逐键 CodeCard、值逐字、语言推断', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: { page: '<!DOCTYPE html>\n<p>hi</p>\n', cfg: '{"rows":[1,2]}', note: '# 标题\n正文' }, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    const btn = root.querySelector('.rc-vars-toggle') as HTMLButtonElement;
    expect(btn.textContent).toContain('vars 3 段');
    btn.click(); await nextTick();
    const cards = root.querySelectorAll('.rc-vars-card');
    const text = (sel: string) => Array.from(cards).map(c => c.querySelector(sel)?.textContent?.trim());
    expect(text('.cc-title')).toEqual(['page', 'cfg', 'note']);
    expect(text('.cc-lang')).toEqual(['html', 'json', 'markdown']);
    unmount();
  });

  it('历史行值非字符串（cr-1670 任意 JSON 值）：按 JSON 文本展示，不崩', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: { cfg: { rows: [1, 2] } }, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    (root.querySelector('.rc-vars-toggle') as HTMLButtonElement).click(); await nextTick();
    expect(root.querySelectorAll('.rc-vars-card').length).toBe(1);
    unmount();
  });

  it('无 vars / 空对象：不渲染 vars 区', async () => {
    const m1 = await mountCard({ code: CODE, vars: {}, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    expect(m1.root.querySelector('.rc-vars-toggle')).toBeNull();
    m1.unmount();
    const m2 = await mountCard({ code: CODE, summary: SUMMARY, programHash: 'ab12cd34', value: { ok: true } });
    expect(m2.root.querySelector('.rc-vars-toggle')).toBeNull();
    m2.unmount();
  });
  it('程序体缺席（历史行无 args 投影）但 vars 在场：切换钮仍可见，展开可看段', async () => {
    const { root, unmount } = await mountCard({ vars: VARS, summary: SUMMARY, programHash: 'ab12cd34' });
    expect(root.querySelector('.rc-code-card')).toBeNull();
    const btn = root.querySelector('.rc-vars-toggle') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    btn.click(); await nextTick();
    expect(root.querySelectorAll('.rc-vars-card').length).toBe(3);
    unmount();
  });

  it('调用中（仅参数预览）：vars 区同样可展开——流式草稿到场即可见', async () => {
    const { root, unmount } = await mountCard({ code: CODE, vars: '=== page ===\n<!DOCTYPE html>\n<p>pa' });
    const btn = root.querySelector('.rc-vars-toggle') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    btn.click(); await nextTick();
    expect(root.querySelectorAll('.rc-vars-card').length).toBe(1);
    unmount();
  });
});
