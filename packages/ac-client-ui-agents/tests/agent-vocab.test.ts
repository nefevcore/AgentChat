// ============================================================
// ac-client-ui-agents/tests/agent-vocab.test.ts —— 档位词面单源（cr-1687）
//
// tag 退役后档位面 = toolMode / levels.browser 结构化字段 + 工具审批（Agent 层
// 审批单元，cr-1730）；表单抉择组与选中档说明用 agentVocab。锁定：缺省档归一、
// 开放词原样保显（不丢弃不谎报）、browser 行 id 与后端存储归位映射
// （LEVELS_ROW_OF）不走散、审批值域与门同源 / 文案与会话档位同词根。（列表
// 行卡徽章随 cr-1700 清单列只陈述身份退役。）
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容——同 settings-row.test）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_APPROVALS, APPROVAL_FOLLOW, BROWSER_LEVELS, BROWSER_ROW_ID, DEFAULT_TOOL_MODE, TOOL_MODES,
  agentApprovalOf, approvalSelectOptions, approvalVocabOf,
  browserLevelEditable, browserLevelItems, browserLevelOf, browserLevelVocabOf,
  toolModeItems, toolModeVocabOf, securityAllowedPathsOf,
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

  it('browser 行 id 镜像后端存储归位映射（ac-agents-core LEVELS_ROW_OF.browser）——文本扫描锁定', () => {
    const src = readFileSync(join(repoRoot, 'packages/ac-agents-core/src/patch-doc.ts'), 'utf8');
    const block = src.slice(src.indexOf('LEVELS_ROW_OF: Record'));
    const m = /browser:\s*'([^']+)'/.exec(block);
    expect(m?.[1]).toBe(BROWSER_ROW_ID);
  });
});

describe('cr-1730 · 工具审批词面（Agent 层审批单元）', () => {
  it('段序：未设置在前，其后由宽到严（三值——无全权档）；当前值：缺席 / null / 非字符串 = 未设置，存量词原样保显', () => {
    expect(AGENT_APPROVALS.map((a) => a.id)).toEqual(['', 'allow', 'ask', 'deny']);
    expect(AGENT_APPROVALS.map((a) => a.label)).toEqual(['跟随全局设置', '沙箱内自动放行', '每次询问', '一律拒绝']);
    expect(agentApprovalOf(undefined)).toBe('');
    expect(agentApprovalOf({})).toBe('');
    expect(agentApprovalOf({ approval: null })).toBe('');
    expect(agentApprovalOf({ approval: 1 })).toBe('');
    expect(agentApprovalOf({ approval: 'deny' })).toBe('deny');
    expect(agentApprovalOf({ approval: 'allow-full' })).toBe('allow-full'); // 存量词不丢弃
  });

  it('下拉选项：未设置 + 三值；已收录值不重复追加；未收录的存量词追加一项（选中态可见），说明如实陈述跳层', () => {
    expect(approvalSelectOptions(APPROVAL_FOLLOW)).toEqual([
      { value: '', label: '跟随全局设置' },
      { value: 'allow', label: '沙箱内自动放行' },
      { value: 'ask', label: '每次询问' },
      { value: 'deny', label: '一律拒绝' },
    ]);
    expect(approvalSelectOptions('ask')).toHaveLength(4);
    expect(approvalSelectOptions('allow-full').at(-1)).toEqual({ value: 'allow-full', label: 'allow-full（存量·门不识别）' });
    expect(approvalVocabOf('allow-full').description).toContain('跳层');
    expect(approvalVocabOf(APPROVAL_FOLLOW).description).toContain('通用');
  });

  it('值域与门同源（ac-permission-gate agentOnAsk 三值，无 full 档）；文案与会话档位下拉同词根（composeOptions APPROVAL_OPTIONS）——文本扫描锁定', () => {
    const gate = readFileSync(join(repoRoot, 'packages/ac-permission-gate/src/index.ts'), 'utf8');
    const body = gate.slice(gate.indexOf('const agentOnAsk'), gate.indexOf('/** 全局层词')); // 止于全局层词的 doc 注释（其上提到 allow-full）

    expect(body.length).toBeGreaterThan(0);
    for (const id of ['allow', 'ask', 'deny']) expect(body).toContain("v === '" + id + "'");
    expect(body).not.toContain('allow-full'); // 全权档不在 Agent 层
    const compose = readFileSync(join(repoRoot, 'packages/ac-client-ui-conversation/client/composeOptions.ts'), 'utf8');
    for (const label of ['沙箱内自动放行', '每次询问', '一律拒绝']) expect(compose).toContain("label: '" + label + "'");
  });
});
describe('cr-1732 · 沙箱允许路径读取（raw.security → 清单）', () => {
  it('缺席 / 非对象 / 非数组 = 空；条目只认非空字符串（其余忽略），原值保留', () => {
    for (const raw of [undefined, {}, { security: null }, { security: 'x' }, { security: {} }, { security: { allowedPaths: 'x' } }]) {
      expect(securityAllowedPathsOf(raw)).toEqual([]);
    }
    expect(securityAllowedPathsOf({ security: { allowedPaths: ['/a', '', '  ', 7, null, ' C:\\dir '] } }))
      .toEqual(['/a', ' C:\\dir ']);
  });
});
