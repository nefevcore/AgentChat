// ============================================================
// ac-run-code-core 测试：cr-1651 词法骨架回归（normalize 误伤根治）
//
// 事故形态：lexicalRegionEnd 正则分支失步——`/ab.*$/` 含 `*` 识别失败，
// 结束斜杠被当新正则起点、吞到同行字符串内的 `/`，引号奇偶翻转 →
// normalizeStringNewlines 把跨行代码当含裸换行的串改写。近 15 天账本
// 全模型 84 次合法程序被改坏（glm-5.4 32 / deepseek-flash 48）。
// 语料：sandbox/corpus/raw-ok-programs.json——真实合法程序零破坏。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { normalizeSource, normalizeKeyTrailingQuote, lexicalRegionEnd, isRegexStartPosition, findBannedModuleSyntax } from '../src/index.ts';

const strip = (nodeModule as unknown as { stripTypeScriptTypes: (code: string, o?: { mode?: 'strip' }) => string }).stripTypeScriptTypes;
const stripOk = (code: string): boolean => {
  try { strip('(async () => {\n' + code + '\n})()', { mode: 'strip' }); return true; } catch { return false; }
};

/** 最小复现（账本 2026-11-28 run-send-1795858254240 第 6 步同构） */
const REPRO = [
  'const p = (x) => x.replace(/ab.*$/, "").replace(/cd/, "e/f") + " :: " + x.name;',
  'const q = "x";',
].join('\n');

describe('lexicalRegionEnd（正则字面量识别）', () => {
  it('含 * 的正则：在首个未转义 / 结束（cr-1651 根因）', () => {
    const src = 'x = y.replace(/ab.*$/, "") + 1;';
    const at = src.indexOf('/ab');
    expect(lexicalRegionEnd(src, at)).toBe(at + '/ab.*$/'.length);
  });
  it('字符类与转义斜杠：/[/\\/]/ 不在字符类内的 / 结束', () => {
    const src = 'const r = /[/\\/]+/g;';
    expect(lexicalRegionEnd(src, src.indexOf('/['))).toBe(src.indexOf(';'));
  });
  it('斜杠不是正则起点时返回 i（除法 / 路径串已被外层跳过）', () => {
    const s = 'const a = b / c / d;';
    expect(lexicalRegionEnd(s, s.indexOf('/ c') - 1)).toBe(s.indexOf('/ c') - 1);
  });
});

describe('isRegexStartPosition（除法消歧）', () => {
  it('操作数结尾后的 / 是除法：标识符 / 数字 / ) / ] / 字符串结束', () => {
    for (const s of ['a / b', '(p.c / p.s)', 'x[0] / 2', 'x) / 2', '2 / 3', '"s" / 2', 'a / b / c']) {
      const at = s.indexOf('/');
      expect(isRegexStartPosition(s, at), s).toBe(false);
    }
  });
  it('运算符 / 括号开头 / 关键字后是正则起点', () => {
    for (const s of ['x = /re/', 'f(/re/)', 'return /re/', 'typeof /re/', 'x = y.replace(/ab/, "")']) {
      const at = s.indexOf('/');
      expect(isRegexStartPosition(s, at), s).toBe(true);
    }
  });
  it('除法不再被当正则吞掉：跨行引号奇偶不翻转（账本残留 25 例形态）', () => {
    const src = 'log(\'c/s = \' + pts.map(p => (p.c / p.s).toFixed(4)).join(\' / \'));\nlog(\'27500万/猫 = \' + (27500 / c / 1000).toFixed(1) + \' 件\');\nconst t = "u/v";';
    expect(stripOk(src)).toBe(true);
    expect(normalizeSource(src)).toBe(src);
  });
});

describe('normalizeKeyTrailingQuote（键名尾随引号归一）', () => {
  it('{ offset": 2215 } → { offset: 2215 }（擦除由失败变通过）', () => {
    const bad = 'const a = { offset": 2215, limit: 80 };';
    expect(stripOk(bad)).toBe(false);
    expect(normalizeSource(bad)).toBe('const a = { offset: 2215, limit: 80 };');
    expect(stripOk(normalizeSource(bad))).toBe(true);
  });
  it('字符串内的引号与合法字符串键 "key": 不动', () => {
    const ok1 = 'const a = { "key": 1, \'x\': 2, y: 3 };\nconst s = "say \"hi\"";';
    expect(normalizeSource(ok1)).toBe(ok1);
  });
  it('幂等', () => {
    const once = normalizeSource('{ a": 1 }');
    expect(normalizeSource(once)).toBe(once);
  });
});

describe('normalizeSource（cr-1651 零破坏回归）', () => {
  it('同行正则 + 含 / 的字符串：合法程序字节零触碰', () => {
    expect(stripOk(REPRO)).toBe(true);
    expect(normalizeSource(REPRO)).toBe(REPRO);
  });
  it('另一形态：行内多个正则与除法相邻，后续行的引号不被翻转', () => {
    const src = 'const a = s.split(/[,;]/).map((x) => x.trim());\nconst t = "u/v";\nlog(t);';
    expect(stripOk(src)).toBe(true);
    expect(normalizeSource(src)).toBe(src);
  });
});

describe('normalizeSource（真实语料零破坏）', () => {
  it('账本合法程序抽样 ~2000 条：归一化后仍擦除通过（修复前应有破坏）', () => {
    // cr-1652 修正：此前多上一级（../../../../ 落到仓库外 Dev/sandbox/）——语料永远
// 缺席、本用例一直静默跳过，零破坏守卫形同虚设
    const file = new URL('../../../sandbox/corpus/raw-ok-sample.json', import.meta.url);
    let corpus: string[] = [];
    try { corpus = (JSON.parse(readFileSync(file, 'utf8')) as { programs: string[] }).programs; } catch { /* 语料缺席（沙箱外环境）——跳过 */ }
    if (corpus.length === 0) return;
    const broken = corpus.filter((c) => !stripOk(normalizeSource(c)));
    expect(broken.map((c) => c.slice(0, 160))).toEqual([]);
    // cr-1652：合法语料同样不得被 import/require 预检误拒（预检并入共享骨架后锁定）
    const rejected = corpus.filter((c) => findBannedModuleSyntax(normalizeSource(c)) !== undefined);
    expect(rejected.map((c) => c.slice(0, 160))).toEqual([]);
  });
});
