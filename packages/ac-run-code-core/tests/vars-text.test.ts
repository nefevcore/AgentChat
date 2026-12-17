// ============================================================
// ac-run-code-core 测试：cr-1673 parseVarsText 纯函数（vars 纯文本段格式）
// · 段头「=== 名字 ===」切分；正文逐字保留（缩进/内部空行/危险字符）
// · 段末空行 = 值以换行结尾；CRLF 归一；段头尾随空白容忍；首段头前空行放行
// · 拒绝（fail-fast）：首段前非空行 / 形似段头 / 段名不安全 / 段名重复 / 无段头
// ============================================================
import { describe, it, expect } from 'vitest';
import { parseVarsText } from '../src/index.ts';

describe('cr-1673 parseVarsText：切分与保真', () => {
  it('多段切分：正文逐字保留（反引号/${/反斜杠/引号），段末空行 = 值以换行结尾', () => {
    const r = parseVarsText('=== page ===\n<!DOCTYPE html>\n<p>It\'s `raw` ${x} "q" \\ C:\\path</p>\n\n=== title ===\n你好');
    expect(r).toEqual({ ok: true, vars: { page: '<!DOCTYPE html>\n<p>It\'s `raw` ${x} "q" \\ C:\\path</p>\n', title: '你好' } });
  });

  it('缩进与内部空行原样；空段允许；全文尾换行保留；段序 = 书写序', () => {
    const r = parseVarsText('=== a ===\n  indented\n\n  more\n=== empty ===\n=== c ===\nx\n');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.vars.a).toBe('  indented\n\n  more');
    expect(r.vars.empty).toBe('');
    expect(r.vars.c).toBe('x\n');
    expect(Object.keys(r.vars)).toEqual(['a', 'empty', 'c']);
  });

  it('CRLF 归一；段头尾随空白容忍；首段头前空行放行；===name=== 无空格形态亦可', () => {
    const r = parseVarsText('\n\n===a===\r\nx\r\n=== b ===  \t\ny\n');
    expect(r).toEqual({ ok: true, vars: { a: 'x', b: 'y\n' } });
  });

  it('纯等号分隔线 / 带缩进的 === 行不被误判为段头（正文原样）', () => {
    const r = parseVarsText('=== doc ===\nTitle\n==========\n  === x ===\nbody\n');
    expect(r).toEqual({ ok: true, vars: { doc: 'Title\n==========\n  === x ===\nbody\n' } });
  });
});

describe('cr-1673 parseVarsText：拒绝（fail-fast）', () => {
  it('首段头前出现非空行', () => {
    const r = parseVarsText('hello\n=== a ===\nx');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('第 1 行在首个段头前出现了非空行');
  });

  it('形似段头但名字不是标识符', () => {
    const r = parseVarsText('=== bad-key ===\nx');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('段头格式不对（第 1 行）');
  });

  it('段名不安全（全局名 / 保留字 / 内置注入名）', () => {
    for (const bad of ['Promise', 'class', 'tools', 'lib', 'console']) {
      const r = parseVarsText(`=== ${bad} ===\nx`);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error).toContain('vars 段名不安全：' + bad);
    }
  });

  it('log 是合法段名（cr-1818：闭包参数 log 退役后不再占用标识符位）', () => {
    const r = parseVarsText('=== log ===\n2026-12-17 INFO boot\n');
    expect(r.ok).toBe(true);
    // 段末空行 = 值以换行结尾（cr-1673 既有语义，与段名无关）
    if (r.ok) expect(r.vars.log).toBe('2026-12-17 INFO boot\n');
  });

  it('段名重复（报重复行号）', () => {
    const r = parseVarsText('=== a ===\nx\n=== b ===\ny\n=== a ===\nz');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('vars 段名重复：a（第 5 行）');
  });

  it('全文无段头（空串 / 纯空白）', () => {
    expect(parseVarsText('').ok).toBe(false);
    expect(parseVarsText('  \n\n').ok).toBe(false);
  });
});
