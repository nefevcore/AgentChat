// @vitest-environment jsdom
// ============================================================
// inject-card-visual.test.ts —— 注入回落卡（ContextInjectCard）视觉契约
// 
// 锁定：独立降级位标记走 kit 徽章（非裸 meta 文字）、载入态 meta 与徽章
// 共存、error kind 走 CardFrame tone=err；展开体为纯内容流（渲染态正文直落
// 竖线体——无面板底、无「原文/渲染」切换钮）。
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
  it('独立降级位：「独立上下文」走 kit 徽章，不画裸 meta 文字', () => {
    const { root, app } = mount({ kind: 'skill', label: '技能目录' }, true);
    try {
      const badge = root.querySelector('.ui-badge');
      expect(badge?.textContent?.trim()).toBe('独立上下文');
      expect(root.querySelector('.cl-meta')).toBeNull();
    } finally { app.unmount(); }
  });

  it('链内挂位（非降级）不画徽章、不画 meta', () => {
    const { root, app } = mount({ kind: 'time', label: '时间信息' });
    try {
      expect(root.querySelector('.ui-badge')).toBeNull();
      expect(root.querySelector('.cl-meta')).toBeNull();
    } finally { app.unmount(); }
  });

  it('载入态（content 缺席 + bytes 在场）：载入 meta 与降级徽章共存', () => {
    const { root, app } = mount({ kind: 'skill', label: '技能目录', bytes: 1234 }, true);
    try {
      expect(root.querySelector('.cl-meta')?.textContent).toContain('载入中');
      expect(root.querySelector('.ui-badge')?.textContent).toContain('独立上下文');
    } finally { app.unmount(); }
  });

  it('error kind 走 CardFrame tone=err（整行红）；其余 kind 不着 tone', () => {
    const a = mount({ kind: 'error', label: '出错了' });
    const b = mount({ kind: 'skill', label: '技能' });
    try {
      expect(a.root.querySelector('.inject-card')?.classList.contains('is-err')).toBe(true);
      expect(b.root.querySelector('.inject-card')?.classList.contains('is-err')).toBe(false);
    } finally { a.app.unmount(); b.app.unmount(); }
  });

  it('展开体：正文经 MarkdownCard 渲染态直落竖线体，无面板、无切换钮、无原文态', () => {
    const { root, app } = mount({ kind: 'time', label: '时间信息', content: '[当前时间] 2026-12-26 周六 20:55' });
    try {
      expect(root.querySelector('.markdown-body')).not.toBeNull();
      // 正文对齐思考卡弱化档：sm 12px 卡内档 + markdown.css .md-quiet（text-2）
      expect(root.querySelector('.markdown-card')?.classList.contains('sm')).toBe(true);
      expect(root.querySelector('.markdown-card')?.classList.contains('md-quiet')).toBe(true);
      expect(root.querySelector('.mc-raw')).toBeNull();
      expect(root.querySelector('.inject-panel')).toBeNull();
      expect(root.querySelector('.inject-raw-btn')).toBeNull();
      expect(root.querySelector('.cl button, .cl [role=button]')).toBeNull(); // label 行不放交互件（CollapseLabel 根是 button）
    } finally { app.unmount(); }
  });

  it('仅附件：附件区在场、无正文体；直播行（无正文无附件）：展开体空', () => {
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

// ============================================================
// cr-2141 2026-12-28 —— 注入合成组卡（InjectGroupCard）视觉契约
// ============================================================
import InjectGroupCard from '../client/Message/InjectGroupCard.vue';
import { nextTick } from 'vue';

function mountGroup(cards: Array<Record<string, unknown>>, degraded = false) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(InjectGroupCard, { cards, degraded }) });
  app.mount(root);
  return { root, app };
}

describe('InjectGroupCard 视觉契约', () => {
  const cards = [
    { label: '时间信息', key: 'a', kind: 'datetime', content: '[当前时间] 2026-12-28' },
    { label: '技能目录', key: 'b', kind: 'skill', content: '## 可用技能' },
  ];

  it('标题「上下文注入 ×N」+ 组内标题串（账本序 · 分隔）；默认折叠，点击 label 行展开组内逐卡', async () => {
    const { root, app } = mountGroup(cards);
    try {
      expect(root.querySelector('.cl-title')?.textContent?.trim()).toBe('上下文注入 ×2');
      expect(root.querySelector('.inject-group-labels')?.textContent).toBe('时间信息 · 技能目录');
      expect(root.querySelector('.ui-badge')).toBeNull();
      const body = root.querySelector<HTMLElement>('.cf-body')!;
      expect(body.style.display).toBe('none'); // 折叠（CardFrame v-show 体）
      (root.querySelector('.cl') as HTMLElement).click();
      await nextTick();
      expect(body.style.display).not.toBe('none');
      // 组内逐卡 = 通用 ContextInjectCard 宿主（各卡自带展开体）
      const inner = root.querySelectorAll('.inject-group-list .inject-card');
      expect(inner).toHaveLength(2);
      expect(inner[0]!.querySelector('.cl-title')?.textContent?.trim()).toBe('时间信息');
      expect(inner[1]!.querySelector('.cl-title')?.textContent?.trim()).toBe('技能目录');
    } finally { app.unmount(); }
  });

  it('独立降级位：「独立上下文」走 kit 徽章，与组内标题串共存', () => {
    const { root, app } = mountGroup(cards, true);
    try {
      expect(root.querySelector('.ui-badge')?.textContent?.trim()).toBe('独立上下文');
      expect(root.querySelector('.inject-group-labels')?.textContent).toBe('时间信息 · 技能目录');
    } finally { app.unmount(); }
  });

  it('载入窗口（组内有卡 content 缺席 + bytes 在场）：载入 meta（缺席卡字节合计）+ 旋转环；全部到位后消失', () => {
    const a = mountGroup([{ label: '时间信息', key: 'a', kind: 'datetime', bytes: 1200 }, { label: '技能目录', key: 'b', kind: 'skill', content: 'x', bytes: 999 }]);
    const b = mountGroup([{ label: '时间信息', key: 'a', kind: 'datetime', content: 'x' }]);
    try {
      expect(a.root.querySelector('.cl-meta')?.textContent).toContain('载入中');
      expect(a.root.querySelector('.cl-spin')).not.toBeNull();
      expect(a.root.querySelector('.inject-group')?.classList.contains('is-running')).toBe(true);
      expect(b.root.querySelector('.cl-meta')).toBeNull();
      expect(b.root.querySelector('.cl-spin')).toBeNull();
    } finally { a.app.unmount(); b.app.unmount(); }
  });
});
