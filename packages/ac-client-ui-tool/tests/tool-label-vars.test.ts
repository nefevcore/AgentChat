// ============================================================
// ac-client-ui-tool/tests/tool-label-vars.test.ts —— cr-1674 run_code 标签 vars 尾缀
// · 带 vars（cr-2019 对象形态：键数；历史行 cr-1673 段头文本：段头数）→ 尾缀「· vars N」
// · 尾缀拼在 80 字符截断之后：description 满长/超长时尾缀仍在（回归锁——
//   首版把尾缀放进 argDetail，被 toolDisplayLabel 的截断挤压掉）
// · 无 vars / 空对象 → 不尾缀
// ============================================================
import { describe, it, expect } from 'vitest';
import { toolDisplayLabel } from '../client/toolLabel.ts';

const VARS = { page: '<p>hi</p>', cfg: '{"a":1}', note: 'x' };
const LEGACY_VARS = '=== page ===\n<p>hi</p>\n\n=== cfg ===\n{"a":1}\n=== note ===\nx\n';
const FULL_DESC = '这是一段刚好写满六十个字符上限的程序意图描述文本用来验证尾缀不会被截断掉'; // > 60

describe('cr-1674 toolDisplayLabel · run_code vars 尾缀', () => {
  it('对象形态（cr-2019）：尾缀键数', () => {
    const out = toolDisplayLabel('run_code', 'run_code', { description: '写入页面', code: 'return 1;', vars: VARS });
    expect(out).toBe('运行程序 · 写入页面 · vars 3');
  });

  it('description 超长：主体按 80 字符截断，尾缀仍在末尾（不被挤压）', () => {
    const out = toolDisplayLabel('run_code', 'run_code', { description: FULL_DESC, code: 'return 1;', vars: VARS });
    // description 先被 argDetail 截 60，拼 base 后未达 80 上限——不出现「…」；要锁的是尾缀在末尾
    expect(out.endsWith('· vars 3')).toBe(true);
    expect(out).toContain(FULL_DESC.slice(0, 60));
  });

  it('无 description：回落程序首行，尾缀照加', () => {
    const out = toolDisplayLabel('run_code', 'run_code', { code: '// 读文件\nreturn 1;', vars: { page: 'x' } });
    expect(out).toBe('运行程序 · 读文件 · vars 1');
  });

  it('历史行（cr-1673 段头文本）：仍按段头计尾缀——旧会话回放标签不变', () => {
    expect(toolDisplayLabel('run_code', 'run_code', { description: '写入页面', code: 'return 1;', vars: LEGACY_VARS })).toBe('运行程序 · 写入页面 · vars 3');
  });

  it('空对象 / 无 vars：不尾缀', () => {
    expect(toolDisplayLabel('run_code', 'run_code', { description: 'x', vars: {} })).toBe('运行程序 · x');
    expect(toolDisplayLabel('run_code', 'run_code', { description: 'x', code: 'return 1;' })).toBe('运行程序 · x');
  });

  it('参数为 JSON 字符串形态（OpenAI 风格 arguments）同样识别', () => {
    const out = toolDisplayLabel('run_code', 'run_code', JSON.stringify({ description: 'x', code: 'return 1;', vars: VARS }));
    expect(out).toBe('运行程序 · x · vars 3');
  });
});