// ============================================================
// header-control-unify.test.ts —— 会话顶栏控件风格统一契约（cr-1792）
// 顶栏跨 4 个前端行包（conversation / jobs / agents / singles）各自 scoped，
// 样式漂移只能肉眼发现——本测试锁死统一规格（32px 命中盒 / --r-sm 圆角 /
// --bg-hover hover / 16px lucide 图标 / 中性文本档）与两处方案裁决（模式徽标
// 中性化、占用环常态走主色），断了就是肉眼才发现的回归。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8');

const header = read('../client/header/ConversationHeader.vue');
const gauge = read('../client/header/TokenGauge.vue');
const jobs = read('../../ac-client-ui-jobs/client/ConversationJobsChip.vue');
const agentActions = read('../../ac-client-ui-agents/client/AgentHeaderActions.vue');
const singleActions = read('../../ac-client-ui-singles/client/SingleHeaderActions.vue');
const subagents = read('../../ac-client-ui-subagent/client/ConversationSubagentChip.vue');

describe('会话顶栏控件风格统一（cr-1792）', () => {
  it('六个控件同一命中盒规格：--ctl-h-md 高 / --r-sm 圆角 / --bg-hover hover', () => {
    const files: Array<[string, string]> = [
      ['ConversationHeader', header],
      ['TokenGauge', gauge],
      ['ConversationJobsChip', jobs],
      ['ConversationSubagentChip', subagents],
      ['AgentHeaderActions', agentActions],
      ['SingleHeaderActions', singleActions],
    ];
    for (const [name, src] of files) {
      expect(src, `${name} 未用 --ctl-h-md 定高`).toContain('var(--ctl-h-md)');
      expect(src, `${name} 未用 --r-sm 圆角`).toContain('var(--r-sm)');
      expect(src, `${name} hover 未走 --bg-hover`).toContain('var(--bg-hover)');
    }
    for (const src of [header, jobs, subagents, agentActions, singleActions]) {
      expect(src).not.toContain('background: var(--bg-surface)');
    }
    expect(gauge).not.toMatch(/\.session-token-gauge:hover[^{]*\{[^}]*var\(--bg-surface\)/);
  });

  it('顶栏动作区间距成组（--space-1）+ 模式徽标中性化（ui-badge dim，不再主色淡紫底）', () => {
    expect(header).toMatch(/\.header-actions\s*\{[^}]*gap:\s*var\(--space-1\)/);
    expect(header).toContain('ui-badge dim preset-chip');
    expect(header).not.toContain('tt-base preset-chip');
  });

  it('任务 chip 去硬编码青蓝/紫——色轴随工具栏中性化', () => {
    expect(jobs).not.toMatch(/color:\s*#(?:0ea5e9|8b5cf6)/i);
    expect(jobs).toContain('role="button"');
    expect(jobs).toContain('tabindex="0"');
    expect(jobs).toMatch(/@keydown\.enter/);
  });

  it('任务 chip 计数角标「活跃数优先」（cr-1845 总数回显 → cr-1857 修订）：有运行中任务显活跃数、无活跃显总数（运行 + 终态）；不按运行数门控；全部收束退中性档——红底只陈述「有任务在跑」', () => {
    const badge = (count: string) => `<span class="ui-avatar-badge {CLS}" :class="{ 'is-idle': running.length === 0 }">{{ ${count} }}</span>`;
    const badgeRe = (cls: string, count: string) => new RegExp(
      badge(count).replace('{CLS}', cls).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    expect(jobs).toMatch(badgeRe('cj-count', 'badgeCount'));
    expect(jobs).toMatch(/const badgeCount = computed\(\(\) => \(running\.value\.length > 0 \? running\.value\.length : total\.value\)\)/);
    expect(jobs).not.toMatch(/v-if="running\.length > 0"[^>]*ui-avatar-badge/);
    expect(jobs).toMatch(/\.cj-count\.is-idle\s*\{[^}]*background:\s*var\(--bg-inset\)[^}]*color:\s*var\(--text-2\)/);
    // 子Agent chip 同口径（cr-1846 归位 → cr-1857 同步）：活跃数优先、无运行数门控、收束退中性档；键盘可达
    expect(subagents).toMatch(badgeRe('cs-count', 'badgeCount'));
    expect(subagents).toMatch(/const badgeCount = computed\(\(\) => \(running\.value\.length > 0 \? running\.value\.length : total\.value\)\)/);

    expect(subagents).toMatch(/\.cs-count\.is-idle\s*\{[^}]*background:\s*var\(--bg-inset\)[^}]*color:\s*var\(--text-2\)/);
    expect(subagents).toContain('role="button"');
    expect(subagents).toContain('tabindex="0"');
    expect(subagents).toMatch(/@keydown\.enter/);
  });


  it('占用读数 = 进度环 + 百分比（cr-1799 kit 环退役 → cr-1800 象形位改 16px 内联环）：弧色走状态档、小字走墨色档；补键盘可达', () => {
    expect(gauge).not.toMatch(/import \{[^}]*RingProgress/);
    expect(gauge).not.toContain('<RingProgress');
    // 环内无数字：环是 16px 图标格的象形，读数在环外
    expect(gauge).toMatch(/<svg class="gauge-ring"[^>]*width="16" height="16"[^>]*aria-hidden="true"/);
    // 环内无数字：svg 只含轨道 / 弧两个 circle，没有文本节点
    expect(gauge).toMatch(/<svg class="gauge-ring"[^>]*>\s*<circle class="gauge-ring-track"[^>]*\/>\s*<circle class="gauge-ring-arc"[^>]*\/>\s*<\/svg>/);
    expect(gauge).not.toMatch(/<svg class="gauge-ring"[\s\S]*?<text/);
    expect(gauge).toMatch(/stroke-dasharray="`\$\{gaugeArcLen\} \$\{GAUGE_CIRCUMFERENCE\}`"/);
    expect(gauge).toMatch(/\.gauge-ring\.high \.gauge-ring-arc\s*\{[^}]*var\(--warn-status\)/);
    expect(gauge).toMatch(/\.gauge-ring\.critical \.gauge-ring-arc\s*\{[^}]*var\(--err-status\)/);
    expect(gauge).not.toMatch(/name="gauge"/);
    expect(gauge).toMatch(/\{\{ Math\.round\(usageWithOverhead\.pct\) \}\}%/);
    expect(gauge).toMatch(/\.gauge-pct\.high\s*\{[^}]*var\(--warn\)/);
    expect(gauge).toMatch(/\.gauge-pct\.critical\s*\{[^}]*var\(--err\)/);
    expect(gauge).not.toMatch(/\.gauge-pct\.normal\s*\{/);
    expect(gauge).toContain('tabindex="0"');
    expect(gauge).toMatch(/@keydown\.enter/);
  });

  it('更多菜单钮带展开语义 + 激活态', () => {
    for (const src of [agentActions, singleActions]) {
      expect(src).toContain('aria-haspopup="menu"');
      expect(src).toContain(':aria-expanded="showMoreMenu"');
      expect(src).toContain(":class=\"{ active: showMoreMenu }\"");
    }
  });
});
