// ============================================================
// ac-run-code 测试：错误归因纯函数
// · frameOf：strip 帧格式（:行号 + ^ 指标）与 vm.compileFunction 运行时帧格式（文件名:行:列）
// · hintSyntaxRecovery：源码特征 → 针对性嫌疑；无嫌疑时无「——常见嫌疑」前缀
// · hintRuntime：错误消息 + 程序体特征 → 定向提示（cr-2111 提交类载体回执 { ok: true }）
// ============================================================
import { describe, it, expect } from 'vitest';
import { compileFunction } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { frameOf, errText, hintSyntaxRecovery, hintRuntime } from '../src/diagnostics.ts';

declare module 'node:module' {
  function stripTypeScriptTypes(code: string, options?: { mode?: 'strip' }): string;
}

const wrap = (body: string): string => '(async () => {\n' + body + '\n})()';

describe('frameOf', () => {
  it('strip 失败帧：:行号 + ^ 指标 → 程序体行列（扣除包裹首行）', () => {
    const body = 'const a = 1;\nconst b: = 2;\nreturn a;';
    let err: Error | undefined;
    try { stripTypeScriptTypes(wrap(body), { mode: 'strip' }); } catch (e) { err = e as Error; }
    expect(err).toBeInstanceOf(Error);
    expect(frameOf(err!, body)).toBe('\n〔位置：程序第 2 行 第 10 列〕const b: = 2;');
  });
  it('运行时帧：program.ts:行:列 → 程序体行列', async () => {
    const body = 'const a = 1;\nundefinedFn();\nreturn a;';
    const js = stripTypeScriptTypes(wrap(body), { mode: 'strip' });
    const fn = compileFunction('return ' + js + ';', ['tools', 'lib'], { filename: 'program.ts', lineOffset: -1 }) as () => Promise<unknown>;
    let err: Error | undefined;
    try { await fn(); } catch (e) { err = e as Error; }
    expect(err).toBeInstanceOf(Error);
    expect(frameOf(err!, body)).toBe('\n〔位置：程序第 2 行 第 1 列〕undefinedFn();');
  });
  it('无帧 / 行号越界 → 空串（不伪造位置）', () => {
    expect(frameOf(new Error('plain'), 'const a = 1;')).toBe('');
    const synthetic = new Error('x');
    synthetic.stack = 'Error: x\n    at program.ts:99:1';
    expect(frameOf(synthetic, 'const a = 1;')).toBe('');
  });
});

describe('errText', () => {
  it('首行截取：>140 字符且首个句点在 20 字符之后才截；句点过早 / 短 message 原样', () => {
    const long = 'Unexpected token in the middle of expression here. Expected one of ' + Array.from({ length: 20 }, (_, i) => 'tok' + i).join(', ') + '. tail';
    expect(long.length).toBeGreaterThan(140);
    expect(errText(new Error(long))).toBe('Unexpected token in the middle of expression here');
    const earlyDot = 'Err. ' + 'x'.repeat(150);
    expect(errText(new Error(earlyDot))).toBe(earlyDot.slice(0, 140));
    const medium = 'Unexpected token. Expected one of a, b, c. tail';
    expect(errText(new Error(medium))).toBe(medium);
  });
  it('短 message 原样', () => {
    expect(errText(new Error('Unterminated string literal'))).toBe('Unterminated string literal');
  });
});

describe('hintSyntaxRecovery', () => {
  it('含反引号与字面插值 → 模板串两条嫌疑', () => {
    const h = hintSyntaxRecovery('const q = `x${y}`;');
    expect(h).toContain('反引号须转义');
    expect(h).toContain("join('\\n')");
    expect(h).toContain('字面 ${ 写 \\${');
  });
  it('escape 类错误 + Windows 路径反斜杠未双写 → 针对性提示', () => {
    const h = hintSyntaxRecovery('const p = "C:\\Users\\x";', 'Expected unicode escape');
    expect(h).toContain('4 位十六进制');
    expect(h).toContain('附近：');
  });
  it('代码位残留 # → HASH_HINT', () => {
    expect(hintSyntaxRecovery('const a = 1; # x')).toContain('# 不是 TS 注释符');
  });
  it('无嫌疑：无「常见嫌疑」前缀、无句首孤立的「。」', () => {
    const h = hintSyntaxRecovery('enum E { A }');
    expect(h.startsWith('。')).toBe(false);
    expect(h).not.toContain('常见嫌疑');
    expect(h).toContain('enum/命名空间/参数属性不可擦除');
  });
});

describe('hintRuntime', () => {
  it('log is not defined → 指向 console.log', () => {
    const h = hintRuntime('log is not defined');
    expect(h).toContain('console.log');
    expect(h).toContain('没有 log 函数');
  });
  // cr-2111：session_digest 整理轮回执只有 { ok: true }——打印处 JSON.stringify(undefined).slice 即炸
  it('undefined 取属性 + 程序调过提交类载体 → 指向 { ok: true } 回执', () => {
    const code = 'const r = await tools.session_digest({ text });\nconsole.log(JSON.stringify(r.output ?? r.error).slice(0, 200));';
    const h = hintRuntime("Cannot read properties of undefined (reading 'slice')", code);
    expect(h).toContain('{ ok: true }');
    expect(h).toContain('r.ok');
    expect(h).toContain('JSON.stringify(undefined)');
    expect(hintRuntime("Cannot read properties of undefined (reading 'x')", 'await tools.submit({ result: "a" });')).not.toBe('');
  });
  it('undefined 取属性但未调提交类载体 / 其他运行时错误 → 无提示（不猜）', () => {
    expect(hintRuntime('Cannot read properties of undefined')).toBe('');
    expect(hintRuntime("Cannot read properties of undefined (reading 'map')", 'const r = await tools.glob({ pattern: "**" });\nreturn r.output.paths.map(String);')).toBe('');
    expect(hintRuntime('x is not defined', 'await tools.session_digest({ text });')).toBe('');
  });
});
