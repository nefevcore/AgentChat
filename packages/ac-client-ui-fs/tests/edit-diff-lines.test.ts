// @vitest-environment jsdom
// ============================================================
// ac-client-ui-fs/tests/edit-diff-lines.test.ts —— edit 卡 diff 分行
// 渲染验收（cr-896 行为锁）：diff 文本按换行符拆行逐行染色
// （- → del / + → add / 缩进 → ctx / ... → sep）。
// 锁因：cr-465 CRLF→LF 清理曾把 split('\n') 误双重转义成
// split('\\n')（字面反斜杠 n）——diff 恒单行、整卡一坨红，
// 存量测试未锁分行行为故漏网。此测试即防再犯。
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import ToolResultEdit from '../client/ToolResult/ToolResultEdit.vue';

interface Mount { root: HTMLElement; unmount: () => void }

async function mountCard(data: Record<string, unknown>): Promise<Mount> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(ToolResultEdit, { data }) });
  app.mount(root);
  await nextTick();
  return { root, unmount: () => { app.unmount(); root.remove(); } };
}

const DIFF = ['- 1 旧行', '+ 1 新行', '  2 上下文', '...', '+ 4 新增块'].join('\n');

describe('edit 卡 · diff 逐行拆分染色（cr-896 行为锁；cr-1827 行模型经 DiffView 渲染）', () => {
  it('按换行符拆行：每行独立 .dv-line，类名按 kind 分派；符号 / 行号 / 正文分格', async () => {
    const { root, unmount } = await mountCard({ path: 'a.ts', diff: DIFF });
    const lines = Array.from(root.querySelectorAll('.dv-line'));
    expect(lines.length).toBe(5); // 单元素数组 = split 字面 \\n 回归即红
    expect(lines.map((l) => l.className)).toEqual(['dv-line is-del', 'dv-line is-add', 'dv-line is-ctx', 'dv-line is-sep', 'dv-line is-add']);
    expect(Array.from(lines[0].children).map((c) => c.textContent)).toEqual(['-', '1', '旧行']); // 行内容不串行；单号列（cr-1830）
    unmount();
  });

  it('del 行只含自身文本（整卡一坨红的回归形态不再出现）', async () => {
    const { root, unmount } = await mountCard({ path: 'a.ts', diff: DIFF });
    const del = root.querySelector('.is-del .dv-text');
    expect(del?.textContent).toBe('旧行');
    expect(root.querySelectorAll('.is-del').length).toBe(1);
    unmount();
  });

  it('无 diff 标记（纯文本）：回落纯文本 pre 展示，无行染色', async () => {
    const { root, unmount } = await mountCard({ path: 'a.ts', diff: 'just plain text' });
    expect(root.querySelectorAll('.diff-line').length).toBe(0);
    expect(root.querySelector('.edit-plain-text')).toBeTruthy();
    unmount();
  });
});

describe('edit 卡 · cr-1663 后的成功结果（无 diff 文本）：徽章读 diff_added/removed，正文回落 readback（cr-1827）', () => {
  it('不再恒显「0 处替换」；统计 = +N -M；正文 = readback 纯文本', async () => {
    const { root, unmount } = await mountCard({ path: 'a.ts', diff_added: 3, diff_removed: 1, first_changed_line: 12, readback: '  10 ctx\n  11 ctx' });
    expect(root.querySelector('.cc-controls')?.textContent).toContain('+3 -1');
    expect(root.querySelector('.cc-controls')?.textContent).not.toContain('0 处替换');
    expect(root.querySelector('.cc-controls')?.textContent).toContain('L12');
    expect(root.querySelector('.dv-line')).toBeNull();
    expect(root.querySelector('.edit-plain-text')?.textContent).toContain('10 ctx');
    unmount();
  });

  it('存量结果（cr-1663 前）：edits_applied 徽章保留', async () => {
    const { root, unmount } = await mountCard({ path: 'a.ts', edits_applied: 2, diff: DIFF });
    expect(root.querySelector('.cc-controls')?.textContent).toContain('2 处替换');
    unmount();
  });
});

describe('edit 卡 · 折行开关经 CodeCard slot prop 生效（cr-897 行为锁）', () => {
  it('wrap 类随 CodeCard #17C 开关切换：default slot 下发 → diff 体跟随', async () => {
    // localStorage 缺省 = wrap 开（readGlobalWrap 缺省 true）——jsdom 无存储记忆
    localStorage.removeItem('agentchat.codeWrap');
    const m = await mountCard({ path: 'a.ts', diff: DIFF });
    // 缺省折行：wrap 类在场（与卡头按钮「不换行」态同源）
    expect(m.root.querySelector('.edit-diff-body')!.classList.contains('wrap')).toBe(true);
    m.unmount();
    // 显式 wrap:false 单卡覆盖：nowrap——横滚阅读（经 attrs fallthrough 传 CodeCard）
    const root2 = document.createElement('div');
    document.body.appendChild(root2);
    const app2 = createApp({ render: () => h(ToolResultEdit, { data: { path: 'a.ts', diff: DIFF }, wrap: false }) });
    app2.mount(root2);
    await nextTick();
    expect(root2.querySelector('.edit-diff-body')!.classList.contains('wrap')).toBe(false);
    app2.unmount();
    root2.remove();
  });
});
