// ============================================================
// ac-client-ui-agents/tests/agent-vocab.test.ts —— 档位词面单源（cr-1687）
//
// tag 退役后档位面 = toolMode / levels.browser 结构化字段；列表徽章与编辑器
// 抉择组共用 agentVocab。锁定：缺省档不占徽章位、开放词原样保显（不丢弃
// 不谎报）、browser 行 id 与后端存储归位映射（LEVELS_ROW_OF）不走散。
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容——同 settings-row.test）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BROWSER_LEVELS, BROWSER_ROW_ID, DEFAULT_TOOL_MODE, TOOL_MODES,
  browserBadgeOf, browserLevelEditable, browserLevelItems, browserLevelOf, browserLevelVocabOf,
  toolModeBadgeOf, toolModeItems, toolModeVocabOf,
} from '../client/agentVocab.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('cr-1687 · 工具调用模式词面', () => {
  it('缺省档：缺席 / 空串归一 tc-base；段表恒内置三档且缺省在前', () => {
    expect(toolModeVocabOf(undefined).id).toBe(DEFAULT_TOOL_MODE);
    expect(toolModeVocabOf('').id).toBe(DEFAULT_TOOL_MODE);
    expect(TOOL_MODES.map((m) => m.id)).toEqual(['tc-base', 'tc-programmatic', 'tc-none']);
    expect(TOOL_MODES.map((m) => m.label)).toEqual(['标准', '程序化', '无工具']);
    expect(toolModeItems(DEFAULT_TOOL_MODE)).toEqual([
      { id: 'tc-base', label: '标准' },
      { id: 'tc-programmatic', label: '程序化' },
      { id: 'tc-none', label: '无工具' },
    ]);
  });

  it('开放词保显（cr-1049）：未收录的模式原词追加成段（选中态可见），不丢弃', () => {
    expect(toolModeItems('tc-foo')).toHaveLength(4);
    expect(toolModeItems('tc-foo').at(-1)).toEqual({ id: 'tc-foo', label: 'tc-foo' });
    expect(toolModeVocabOf('tc-foo').description).toContain('扩展档');
  });

  it('行卡徽章：缺省档不占位；非缺省出人话词面（不再显示原词 tc-programmatic）', () => {
    expect(toolModeBadgeOf(undefined)).toBeNull();
    expect(toolModeBadgeOf('tc-base')).toBeNull();
    expect(toolModeBadgeOf('tc-programmatic')?.label).toBe('程序化');
    expect(toolModeBadgeOf('tc-none')?.label).toBe('无工具');
    expect(toolModeBadgeOf('tc-programmatic')?.title).toContain('run_code');
    expect(toolModeBadgeOf('tc-foo')?.label).toBe('tc-foo');
  });
});

describe('cr-1687 · 浏览器层级词面', () => {
  it('当前层级词：字符串原样；缺席 / 非字符串（存量布尔）视同关闭', () => {
    expect(browserLevelOf(undefined)).toBe('');
    expect(browserLevelOf(null)).toBe('');
    expect(browserLevelOf({})).toBe('');
    expect(browserLevelOf({ browser: true })).toBe('');
    expect(browserLevelOf({ browser: 'inject' })).toBe('inject');
  });

  it('段表：关闭 + 三档由低到高；未收录词保显，说明不谎报能力', () => {
    expect(BROWSER_LEVELS.map((l) => l.id)).toEqual(['', 'observe', 'manipulate', 'inject']);
    expect(browserLevelItems('manipulate')).toHaveLength(4);
    expect(browserLevelItems('turbo').at(-1)).toEqual({ id: 'turbo', label: 'turbo' });
    expect(browserLevelVocabOf('turbo').description).toContain('不授予浏览器能力');
  });

  it('可编辑前提 = browser 行在菜单（v3 存储把 levels.browser 归位到该行条目）', () => {
    expect(browserLevelEditable([])).toBe(false);
    expect(browserLevelEditable(['fs-tools'])).toBe(false);
    expect(browserLevelEditable(['fs-tools', 'browser'])).toBe(true);
  });

  it('行卡徽章：关闭不占位；有层级出「浏览器 · 档」', () => {
    expect(browserBadgeOf(undefined)).toBeNull();
    expect(browserBadgeOf({ browser: '' })).toBeNull();
    expect(browserBadgeOf({ browser: 'manipulate' })?.label).toBe('浏览器 · 交互');
  });

  it('browser 行 id 镜像后端存储归位映射（ac-agents-core LEVELS_ROW_OF.browser）——文本扫描锁定', () => {
    const src = readFileSync(join(repoRoot, 'packages/ac-agents-core/src/patch-doc.ts'), 'utf8');
    const block = src.slice(src.indexOf('LEVELS_ROW_OF: Record'));
    const m = /browser:\s*'([^']+)'/.exec(block);
    expect(m?.[1]).toBe(BROWSER_ROW_ID);
  });
});
