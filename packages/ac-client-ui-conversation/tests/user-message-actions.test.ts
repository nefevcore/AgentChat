// @vitest-environment jsdom
// ============================================================
// user-message-actions.test.ts —— 用户气泡动作行挂位回归（cr-1985 验收修复 S1-2）
//
// 根因：cr-1985 首轮「模板缩进归位」把 .user-msg-body 的闭合标签上提到
// .user-btn-row 之前——动作行（复制 / 分支 / 修改）从气泡体子元素变成
// .user-message（行向 flex）的直接子元素，跑到气泡右侧顶对齐。
// 修复：恢复嵌套。本文件锁挂位：动作行的父元素是气泡体，且位于气泡之后（下方）。
// ============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import { createApp, h } from 'vue';
import UserMessage from '../client/Message/UserMessage.vue';
import type { ChatMessage } from '../client/types.ts';

let app: ReturnType<typeof createApp> | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

function mountUser(extraProps: Record<string, unknown> = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const message = { id: 'u1', role: 'user', content: '你好', timestamp: 1 } as unknown as ChatMessage;
  app = createApp({ render: () => h(UserMessage, { message, showFork: true, ...extraProps }) });
  app.mount(root);
  return root;
}

describe('UserMessage 动作行挂位（cr-1985 验收 S1-2）', () => {
  it('.user-btn-row 是 .user-msg-body 的子元素，排在气泡之后（下方右对齐）', () => {
    const root = mountUser();
    const row = root.querySelector('.user-btn-row')!;
    const body = row.parentElement!;
    expect(body.classList.contains('user-msg-body')).toBe(true);
    expect(body.classList.contains('user-message')).toBe(false);
    const bubble = root.querySelector('.user-bubble')!;
    expect(bubble.parentElement).toBe(body);
    expect(bubble.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 三件动作钮在场：复制 / 分支（showFork）/ 修改
    expect(row.querySelectorAll('.ui-icon-action').length).toBe(3);
  });

  it('.user-message 的直接子元素只有气泡体与头像——动作行不与之平级', () => {
    const root = mountUser({ senderAvatar: 'a.png', senderName: 'me' });
    const kids = Array.from(root.querySelector('.user-message')!.children).map((el) => el.getAttribute('class'));
    expect(kids).toEqual(['user-msg-body', 'msg-avatar']);
  });

  it('编辑态：动作行退场（v-if），编辑区进场', async () => {
    const root = mountUser();
    const edit = Array.from(root.querySelectorAll<HTMLButtonElement>('.user-btn-row .ui-icon-action'))
      .find((b) => b.getAttribute('aria-label') === '修改')!;
    edit.click();
    await nextTick();
    expect(root.querySelector('.user-btn-row')).toBeNull();
    expect(root.querySelector('.edit-area')).not.toBeNull();
  });
});

