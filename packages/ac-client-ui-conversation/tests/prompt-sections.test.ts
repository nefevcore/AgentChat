// ============================================================
// tests/prompt-sections.test.ts —— System Prompt 组成视图段名表同步锁
//
// client/promptSections.ts 的 SECTION_LABEL 是 ac-agent-loop SECTION_ORDER
// 惯例表的前端侧副本——新立段未登记即面板显示裸段名（cr-2175 GUIDELINES_DIGEST
// 立段后面板滞后，cr-2179 补齐 10 段）。本测锁定：① 惯例键全覆盖；
// ② DIGEST 可读名与 session_digest description 的指路短语一致（段名即契约：
//    工具面说「见系统提示「阶段收口即压缩」段」，面板得能按该名找到）；
// ③ 未登记动态段回落段名本身；④ 来源行文案三态。
// ============================================================
import { describe, it, expect } from 'vitest';
import { SECTION_ORDER } from 'ac-agent-loop';
import { SECTION_LABEL, ownerLabel, sectionLabel } from '../client/promptSections.ts';

describe('promptSections（组成视图段行文案）', () => {
  it('SECTION_ORDER 每个惯例段都登记了中文可读名（新立段须同步登记——cr-2179）', () => {
    const missing = Object.keys(SECTION_ORDER).filter((name) => !Object.hasOwn(SECTION_LABEL, name));
    expect(missing).toEqual([]);
  });

  it('GUIDELINES_DIGEST 可读名 = session_digest description 指路的「阶段收口即压缩」段', () => {
    expect(sectionLabel('GUIDELINES_DIGEST')).toBe('阶段收口即压缩');
  });

  it('未登记动态段回落段名本身（生态段任意名——不炸不空）', () => {
    expect(sectionLabel('row-x-dynamic')).toBe('row-x-dynamic');
    expect(sectionLabel('constructor')).toBe('constructor');
  });

  it('ownerLabel：去 ac- 前缀；owner 缺席时 CALLER = 调用方前缀、其余 = 快照', () => {
    expect(ownerLabel('ac-persona', 'PERSONA')).toBe('persona');
    expect(ownerLabel('shell-session-digest-row', 'GUIDELINES_DIGEST')).toBe('shell-session-digest-row');
    expect(ownerLabel(null, 'CALLER')).toBe('调用方前缀');
    expect(ownerLabel(null, 'PERSONA')).toBe('快照');
  });
});
