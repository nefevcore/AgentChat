// @vitest-environment jsdom
// ============================================================
// ask-card.test.ts —— 问答卡（AskCard）视觉契约（cr-2163）
//
// 锁定：标题恒「向用户提问」（状态不进标题）、状态徽章走 kit .ui-badge
//（已回答 info / 等待中 dim / 未响应 warn）、题数多题才画、等待中卡走 running；
// 已回答态 = 题 → 选项就地标记所选（所选行 is-selected、未选行不标）、选项外
// 自定义作答补行、跳过画「(跳过)」、不再另置 A 段（无 .ask-a）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h } from 'vue';
import AskCard from '../client/AskCard.vue';

function mount(card: Record<string, unknown>, degraded = false) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(AskCard, { card, degraded }) });
  app.mount(root);
  return { root, app };
}

const QS = [{ question: '走哪条？', options: ['A', 'B'] }];
const card = (payload: Record<string, unknown>) => ({ kind: 'durable-interaction', label: '已发起提问', payload });
const badgesOf = (root: HTMLElement) => Array.from(root.querySelectorAll('.cl .ui-badge'));
/** 选项行记法：+ 所选 / - 未选 / 裸文本 = 跳过行 */
const optsOf = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.ask-q')).map((q) =>
    Array.from(q.querySelectorAll('.ask-opt')).map((o) => {
      const t = o.textContent?.trim();
      if (o.classList.contains('is-selected')) return '+' + t;
      return o.classList.contains('is-skipped') ? t : '-' + t;
    }));

describe('AskCard 视觉契约', () => {
  it('已回答：标题恒「向用户提问」+ info 徽章「已回答」；单题不画题数、不在标题重复状态词', () => {
    const { root, app } = mount(card({ questions: QS, answers: ['A'], outcome: 'answered' }));
    try {
      expect(root.querySelector('.cl-title')?.textContent?.trim()).toBe('向用户提问');
      expect(badgesOf(root).map((b) => [b.textContent?.trim(), b.className])).toEqual([['已回答', 'ui-badge info']]);
      expect(root.querySelector('.cl-meta')).toBeNull();
      expect(root.querySelector('.cf')?.classList.contains('is-running')).toBe(false);
    } finally { app.unmount(); }
  });

  it('等待中：dim 徽章「等待中」+ 卡 running；未响应：warn 徽章「未响应」', () => {
    const p = mount(card({ questions: QS }));
    try {
      expect(badgesOf(p.root).map((b) => [b.textContent?.trim(), b.className])).toEqual([['等待中', 'ui-badge dim']]);
      expect(p.root.querySelector('.cf')?.classList.contains('is-running')).toBe(true);
      expect(p.root.querySelector('.cl-title')?.textContent?.trim()).toBe('向用户提问');
    } finally { p.app.unmount(); }
    const t = mount(card({ questions: QS, outcome: 'timeout' }));
    try {
      expect(badgesOf(t.root).map((b) => [b.textContent?.trim(), b.className])).toEqual([['未响应', 'ui-badge warn']]);
      expect(t.root.querySelector('.cf')?.classList.contains('is-running')).toBe(false);
    } finally { t.app.unmount(); }
  });

  it('已回答态：题在前、所选行就地标记，未选行不标；不另置 A 段；默认展开', () => {
    const { root, app } = mount(card({ questions: QS, answers: ['A'], outcome: 'answered' }));
    try {
      expect(root.querySelector('.ask-q')?.classList.contains('is-done')).toBe(true);
      expect(root.querySelector('.ask-q-head')?.textContent?.trim()).toBe('走哪条？');
      expect(optsOf(root)).toEqual([['+A', '-B']]);
      expect(root.querySelector('.ask-a')).toBeNull();
      expect(root.querySelector('.cf')?.classList.contains('is-open')).toBe(true);
    } finally { app.unmount(); }
  });

  it('多选逐项标记、选项外自定义作答补行、跳过画「(跳过)」；多题带题序 + 题数 meta', () => {
    const { root, app } = mount(card({
      questions: [
        { question: '多选', options: ['A', 'B', 'C'], multi: true },
        { question: '开放', options: ['x'] },
        { question: '跳过题', options: ['y'] },
      ],
      answers: [['A', 'C'], '自定义回答', null],
      outcome: 'answered',
    }));
    try {
      expect(optsOf(root)).toEqual([['+A', '-B', '+C'], ['-x', '+自定义回答'], ['-y', '(跳过)']]);
      expect(Array.from(root.querySelectorAll('.ask-q-idx')).map((s) => s.textContent?.trim())).toEqual(['Q1', 'Q2', 'Q3']);
      expect(root.querySelector('.cl-meta')?.textContent?.trim()).toBe('3 题');
    } finally { app.unmount(); }
  });

  it('降级位：「独立上下文」走 kit 徽章（与通用注入卡同款）', () => {
    const { root, app } = mount(card({ questions: QS, answers: ['A'], outcome: 'answered' }), true);
    try {
      expect(badgesOf(root).map((b) => b.textContent?.trim())).toEqual(['已回答', '独立上下文']);
    } finally { app.unmount(); }
  });
});
