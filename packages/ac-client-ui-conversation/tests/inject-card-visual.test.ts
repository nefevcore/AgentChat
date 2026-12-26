// @vitest-environment jsdom
// ============================================================
// inject-card-visual.test.ts —— 注入回落卡（ContextInjectCard）视觉契约
// （cr-2047 / cr-2049）
// 锁定：独立降级位标记走 kit 徽章（非裸 meta 文字）、载入态 meta 与徽章
// 共存、error kind 走 CardFrame tone=err；展开体为纯内容流（渲染态正文直落
// 竖线体——无面板底、无「原文/渲染」切换钮，两者经用户裁决撤除）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { createApp, h } from 'vue';
import ContextInjectCard from '../client/Message/ContextInjectCard.vue';

function mount(card: Record<string, unknown>, degraded = false) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(ContextInjectCard, { card, degraded }) });
  app.mount(root);
  return { root, app };
}

describe('ContextInjectCard 视觉契约', () => {
  it('独立降级位：「独立上下文」走 kit 徽章，不画裸 meta 文字（cr-2047）', () => {
    const { root, app } = mount({ kind: 'skill', label: '技能目录' }, true);
    try {
      const badge = root.querySelector('.ui-badge');
      expect(badge?.textContent?.trim()).toBe('独立上下文');
      expect(root.querySelector('.cl-meta')).toBeNull();
    } finally { app.unmount(); }
  });

  it('链内挂位（非降级）不画徽章、不画 meta（cr-2047）', () => {
    const { root, app } = mount({ kind: 'time', label: '时间信息' });
    try {
      expect(root.querySelector('.ui-badge')).toBeNull();
      expect(root.querySelector('.cl-meta')).toBeNull();
    } finally { app.unmount(); }
  });

  it('载入态（content 缺席 + bytes 在场）：载入 meta 与降级徽章共存（cr-2047）', () => {
    const { root, app } = mount({ kind: 'skill', label: '技能目录', bytes: 1234 }, true);
    try {
      expect(root.querySelector('.cl-meta')?.textContent).toContain('载入中');
      expect(root.querySelector('.ui-badge')?.textContent).toContain('独立上下文');
    } finally { app.unmount(); }
  });

  it('error kind 走 CardFrame tone=err（整行红）；其余 kind 不着 tone（cr-2047）', () => {
    const a = mount({ kind: 'error', label: '出错了' });
    const b = mount({ kind: 'skill', label: '技能' });
    try {
      expect(a.root.querySelector('.inject-card')?.classList.contains('is-err')).toBe(true);
      expect(b.root.querySelector('.inject-card')?.classList.contains('is-err')).toBe(false);
    } finally { a.app.unmount(); b.app.unmount(); }
  });

  it('展开体：正文经 MarkdownCard 渲染态直落竖线体，无面板、无切换钮、无原文态（cr-2049）', () => {
    const { root, app } = mount({ kind: 'time', label: '时间信息', content: '[当前时间] 2026-12-26 周六 20:55' });
    try {
      expect(root.querySelector('.markdown-body')).not.toBeNull();
      // 正文对齐思考卡弱化档：sm 12px 卡内档 + markdown.css .md-quiet（text-2）（cr-2051）
      expect(root.querySelector('.markdown-card')?.classList.contains('sm')).toBe(true);
      expect(root.querySelector('.markdown-card')?.classList.contains('md-quiet')).toBe(true);
      expect(root.querySelector('.mc-raw')).toBeNull();
      expect(root.querySelector('.inject-panel')).toBeNull();
      expect(root.querySelector('.inject-raw-btn')).toBeNull();
      expect(root.querySelector('.cl button, .cl [role=button]')).toBeNull(); // label 行不放交互件（CollapseLabel 根是 button）
    } finally { app.unmount(); }
  });

  it('仅附件：附件区在场、无正文体；直播行（无正文无附件）：展开体空（cr-2049）', () => {
    const a = mount({ kind: 'x', label: '仅附件', files: [{ text: '/tmp/a.txt', filename: 'a.txt' }] });
    const b = mount({ kind: 'x', label: '直播行', bytes: 12 });
    try {
      expect(a.root.querySelector('.inject-files')).not.toBeNull();
      expect(a.root.querySelector('.markdown-body')).toBeNull();
      expect(b.root.querySelector('.inject-files')).toBeNull();
      expect(b.root.querySelector('.markdown-body')).toBeNull();
    } finally { a.app.unmount(); b.app.unmount(); }
  });
});
