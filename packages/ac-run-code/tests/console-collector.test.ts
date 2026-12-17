// cr-1818：console 收集器——条目口径 / 紧凑度 / 标签透传 / Markdown 表 / 上限
import { describe, expect, it } from 'vitest';
import { createConsoleCollector, enforceOutputBudget, markdownTable, LOG_ENTRY_LIMIT } from '../src/console-collector.ts';

describe('console 收集器 · 条目口径', () => {
  it('一次调用一条目（空参 / 多参 / 多行字串 / 嵌套对象单行）', () => {
    const c = createConsoleCollector(0);
    c.console.log();
    c.console.log('a', 'b', { x: 1 });
    c.console.log('multi\nline');
    c.console.log({ ok: true, output: { groups: [{ path: 'p', matches: [{ line: 1 }] }] } });
    expect(c.logs).toEqual([
      '',
      'a b { x: 1 }',
      'multi\nline',
      "{ ok: true, output: { groups: [ { path: 'p', matches: [ { line: 1 } ] } ] } }",
    ]);
  });

  it('格式占位符真替换（旧 log 原样打印）', () => {
    const c = createConsoleCollector(0);
    c.console.log('%s=%d %j', 'k', 3, { a: 1 });
    expect(c.logs).toEqual(['k=3 {"a":1}']);
  });

  it('Error 打 message（旧 log 对 Error 打 {}）；undefined / 函数 / BigInt 可读', () => {
    const c = createConsoleCollector(0);
    c.console.log(new Error('boom').message, undefined, 10n, () => 1);
    expect(c.logs[0]).toBe('boom undefined 10n [Function (anonymous)]');
  });

  it('warn / error / assert 行首标签', () => {
    const c = createConsoleCollector(0);
    c.console.warn('w');
    c.console.error('e');
    c.console.assert(false, 'cond failed');
    expect(c.logs).toEqual(['[warn] w', '[error] e', '[warn] Assertion failed: cond failed']);
  });

  it('trace 带 [error] 标签（原生内部经 this.error）', () => {
    const c = createConsoleCollector(0);
    c.console.trace('here');
    expect(c.logs[0]?.startsWith('[error] Trace: here')).toBe(true);
  });

  it('time / count / group 族按 Node 原生语义落条目', () => {
    const c = createConsoleCollector(0);
    c.console.time('t');
    c.console.timeEnd('t');
    c.console.count('c');
    c.console.count('c');
    c.console.group('g');
    c.console.log('inside');
    c.console.groupEnd();
    expect(c.logs[0]).toMatch(/^t: [\d.]+ms$/);
    expect(c.logs.slice(1)).toEqual(['c: 1', 'c: 2', 'g', '  inside']);
  });

  it('profile 族 no-op（实例上原本不存在）', () => {
    const c = createConsoleCollector(0);
    expect(() => { c.console.profile('p'); c.console.profileEnd('p'); c.console.timeStamp('ts'); }).not.toThrow();
    expect(c.logs).toEqual([]);
  });

  it('条目上限 500：超出丢弃并计数', () => {
    const c = createConsoleCollector(0);
    for (let i = 0; i < LOG_ENTRY_LIMIT + 3; i++) c.console.log(i);
    expect(c.logs.length).toBe(LOG_ENTRY_LIMIT);
    expect(c.dropped).toBe(3);
  });

  it('单条超预算头尾保留截断（与 return 值同口径）', () => {
    const c = createConsoleCollector(200);
    c.console.log('x'.repeat(1000));
    expect(c.logs[0]).toContain('[输出超预算截断：原始 1000 字节 > 200]');
    expect(c.logs[0]!.length).toBeLessThan(1000);
  });
});

describe('console 收集器 · markdownTable', () => {
  it('对象数组：键并集为列（首见序）', () => {
    expect(markdownTable([{ a: 1 }, { b: 2 }, { a: 3, c: 4 }]))
      .toBe('| a | b | c |\n|---|---|---|\n| 1 |  |  |\n|  | 2 |  |\n| 3 |  | 4 |');
  });

  it('标量数组：index / value 两列', () => {
    expect(markdownTable(['x', 2, true])).toBe('| index | value |\n|---|---|\n| 0 | x |\n| 1 | 2 |\n| 2 | true |');
  });

  it('单元格转义 | 与换行', () => {
    expect(markdownTable([{ k: 'a|b', v: 'l1\nl2' }])).toBe('| k | v |\n|---|---|\n| a\\|b | l1 l2 |');
  });

  it('properties 指定列', () => {
    expect(markdownTable([{ a: 1, b: 2 }, { a: 3, b: 4 }], ['b'])).toBe('| b |\n|---|\n| 2 |\n| 4 |');
  });

  it('空数据 → No entries（原生等值）', () => {
    expect(markdownTable([])).toBe('No entries');
    expect(markdownTable({})).toBe('No entries');
  });
});

describe('enforceOutputBudget', () => {
  it('预算内原样', () => {
    expect(enforceOutputBudget('hello', 100)).toBe('hello');
  });

  it('CJK 按字节预算截断（不撕裂字符）', () => {
    const text = '汉'.repeat(1000); // 3000 字节
    const out = enforceOutputBudget(text, 300);
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThan(400);
    expect(out).toContain('原始 3000 字节 > 300');
    expect(out).not.toContain('\uFFFD');
  });
});

