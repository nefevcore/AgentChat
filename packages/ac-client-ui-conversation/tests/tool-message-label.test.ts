// @vitest-environment jsdom
// ============================================================
// tool-message-label.test.ts —— 工具卡 label 行尾缀渲染回归（cr-1985 验收修复 S1-1）
//
// 根因：diff-stat「+N -M」/ 耗时 / write·search 直达提示作为默认插槽内容放进
// kit CollapseLabel，而 CollapseLabel 只渲染 #meta / #controls——Vue 对未渲染的
// 默认插槽静默丢弃，尾缀整段消失（当时无任何 ToolMessage 渲染测试，全绿漏网）。
// 修复：外包 <template #meta>。本文件挂真实 ToolMessage（pinia——useUiStore 在
// setup 期取用），断言尾缀在 label 根元素内渲染且位于标题之后。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h } from 'vue';
import { createPinia } from 'pinia';
import ToolMessage from '../client/Message/ToolMessage.vue';
import type { ChatMessage } from '../client/types.ts';

const mounted: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];
afterEach(() => { for (const { app, root } of mounted.splice(0)) { app.unmount(); root.remove(); } });

/** durationMs 不在 ChatMessage 类型上——ToolMessage 自身也经 cast 读取（:92 直播 toolCalls 终值 / 历史展开行） */
function mountTool(message: Partial<ChatMessage> & { durationMs?: number }) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({
    render: () => h(ToolMessage, { message: { id: 't1', role: 'tool', content: '', timestamp: 1, ...message } as never }),
  });
  app.use(createPinia());
  app.mount(root);
  mounted.push({ app, root });
  return root;
}

const classOrder = (el: Element) => Array.from(el.children).map((c) => c.getAttribute('class') ?? '');

describe('ToolMessage label 尾缀（cr-1985 验收 S1-1）', () => {
  it('edit 结果带行变更统计 + ≥1s 耗时：+N -M 与耗时尾缀都渲染在 label 行内', () => {
    const root = mountTool({
      toolName: 'edit', name: 'edit',
      arguments: { file_path: 'a.ts' },
      content: JSON.stringify({ status: 'success', diff_added: 3, diff_removed: 1 }),
      durationMs: 5000,
    });
    const label = root.querySelector('.tool-label')!;
    const stats = label.querySelectorAll('.tool-diff-stat');
    expect(stats.length).toBe(2);
    expect(label.querySelector('.diff-stat-add')?.textContent).toBe('+3');
    expect(label.querySelector('.diff-stat-remove')?.textContent).toBe('-1');
    expect(stats[1]?.textContent?.trim()).toBe('· 5s');
    // 尾缀落在标题之后（#meta 槽位序：图标位 → 标题 → 尾缀）
    const order = classOrder(label);
    expect(order.indexOf('tool-diff-stat')).toBe(order.indexOf('cl-title') + 1);
    expect(order.indexOf('cl-title')).toBeGreaterThan(order.indexOf('cl-icon'));
  });

  it('耗时 <1s 不出尾缀（产品约定不变），diff 统计照常', () => {
    const root = mountTool({
      toolName: 'edit', name: 'edit',
      arguments: { file_path: 'a.ts' },
      content: JSON.stringify({ status: 'success', diff_added: 3, diff_removed: 1 }),
      durationMs: 500,
    });
    const label = root.querySelector('.tool-label')!;
    // 唯一一个尾缀就是 diff 统计本体（标题「编辑文件 · a.ts」自带「·」分隔符，不能拿它判耗时缺席）
    expect(Array.from(label.querySelectorAll('.tool-diff-stat')).map((s) => s.textContent?.trim())).toEqual(['+3-1']);
  });

  it('write 直达卡：点击预览提示图标在场 + diff 统计；label 根为不可展开 div', () => {
    const root = mountTool({
      toolName: 'write', name: 'write',
      arguments: { file_path: 'x.md' },
      content: JSON.stringify({ status: 'success', path: 'x.md', diff_added: 5 }),
    });
    const label = root.querySelector('.tool-label')!;
    expect(label.tagName).toBe('DIV');
    expect(label.classList.contains('no-expand')).toBe(true);
    const hint = label.querySelector('.tool-label-hint');
    expect(hint).not.toBeNull();
    expect(hint?.getAttribute('title')).toBe('点击预览文件');
    expect(label.querySelector('.diff-stat-add')?.textContent).toBe('+5');
  });

  it('web_search 有结果：点击侧边栏查看提示图标在场', () => {
    const root = mountTool({
      toolName: 'web_search', name: 'web_search',
      arguments: { query: 'q' },
      content: JSON.stringify({ status: 'success', results: [{ title: 'a', url: 'https://a.example' }] }),
    });
    const hint = root.querySelector('.tool-label .tool-label-hint');
    expect(hint?.getAttribute('title')).toBe('点击在侧边栏查看搜索结果');
  });
});
