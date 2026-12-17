// packages/ac-client-ui-conversation/tests/event-line-expand.test.ts —— 事件行「单行省略 + 点击弹窗全文」判据（cr-1820）
import { describe, it, expect } from 'vitest';
import { eventLineExpandable } from '../client/format.ts';

describe('eventLineExpandable（cr-1820 事件行长行判据）', () => {
  it('短单行（≤60 字、无换行）→ 纯文本分隔，不走可点形态', () => {
    expect(eventLineExpandable('[定时唤醒] 每日站会提醒')).toBe(false);
    expect(eventLineExpandable('x'.repeat(60))).toBe(false);
    expect(eventLineExpandable('')).toBe(false);
  });

  it('含换行 → 可点开全文（jobs 回执附「输出尾部」即此形态，与字数无关）', () => {
    expect(eventLineExpandable('[系统通知] 后台任务 pwsh-1（bash）完成。\n输出尾部：\nexit 0')).toBe(true);
    expect(eventLineExpandable('a\nb')).toBe(true);
  });

  it('单行超阈值 → 可点开全文', () => {
    expect(eventLineExpandable('x'.repeat(61))).toBe(true);
  });
});
