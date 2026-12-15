// ============================================================
// ac-client-ui-agents/tests/agent-vocab.test.ts —— 档位词面单源（cr-1687）
//
// tag 退役后档位面 = toolMode / levels.browser 结构化字段；表单抉择组与选中档说明
// 用 agentVocab。锁定：缺省档归一、开放词原样保显（不丢弃不谎报）、browser 行 id 与
// 后端存储归位映射（LEVELS_ROW_OF）不走散。工具审批词面随 cr-1760 退役（按声明渲染
// ——值词 / 文案住 ac-permission-gate 的 agentConfig），文本扫描锁改为「门归一值域 ⊆
// 声明 enum」+「声明文案与会话档位同词根」。（列表行卡徽章随 cr-1700 退役。）
// node 环境（jsdom 的 URL 垫片与 node:url 不兼容——同 settings-row.test）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BROWSER_LEVELS, BROWSER_ROW_ID, DEFAULT_TOOL_MODE, TOOL_MODES,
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

describe('工具审批（Agent 层审批单元——cr-1730 立行；cr-1760 按声明渲染，词面住 ac-permission-gate agentConfig）', () => {
  it('门归一值域 ⊆ 声明 enum（Agent 面板下拉能选到的词，门必须认——cr-1759 两层同值域）；文案与会话档位下拉同词根——文本扫描锁定', () => {
    const gate = readFileSync(join(repoRoot, 'packages/ac-permission-gate/src/index.ts'), 'utf8');
    const start = gate.indexOf('const unitOnAsk');
    const end = gate.indexOf('/** 会话层词');
    expect(start).toBeGreaterThan(0); // 锚词守卫：锚被改写时切片不得静默扩到文件尾（锁退化不报错）
    expect(end).toBeGreaterThan(start);
    const body = gate.slice(start, end);
    for (const id of ['allow', 'ask', 'deny']) expect(body).toContain("v === '" + id + "'");
    expect(body).toContain('ON_ASK_FULL_VALUE'); // 全权档在持久两层（同一归一函数）
    expect(gate).not.toContain('agentOnAsk'); // 分叉的归一函数已并源
    const decl = readFileSync(join(repoRoot, 'packages/ac-permission-gate/src/global-config.ts'), 'utf8');
    for (const id of ['allow', 'allow-full', 'ask', 'deny']) expect(decl).toContain("'" + id + "'"); // 声明 enum 全词在册
    const compose = readFileSync(join(repoRoot, 'packages/ac-client-ui-conversation/client/composeOptions.ts'), 'utf8');
    for (const label of ['沙箱内自动放行', '全权放行（慎用）', '每次询问', '一律拒绝']) {
      expect(decl).toContain("'" + label + "'"); // 声明文案
      expect(compose).toContain("label: '" + label + "'"); // 会话档位同词根
    }
  });

  it('面板不再自持审批词面（cr-1760）：agentVocab 无审批导出；AgentPane 经声明通道 raw.units 读写', () => {
    const vocab = readFileSync(join(repoRoot, 'packages/ac-client-ui-agents/client/agentVocab.ts'), 'utf8');
    expect(vocab).not.toContain('AGENT_APPROVALS');
    expect(vocab).not.toContain('approvalSelectOptions');
    const pane = readFileSync(join(repoRoot, 'packages/ac-client-ui-agents/client/AgentPane.vue'), 'utf8');
    expect(pane).toContain("setUnitKey(APPROVAL_UNIT, 'onAsk'");
    expect(pane).not.toMatch(/props\.raw\.approval|raw\.approval\s*[=!]==|raw\.approval\)}/); // 代码面无审批专属键读写（注释提及退役不计）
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
