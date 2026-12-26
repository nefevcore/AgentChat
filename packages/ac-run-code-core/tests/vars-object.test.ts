// ============================================================
// ac-run-code-core 测试：cr-2019 parseVarsObject（vars 对象入参：键 = 常量名、值恒字符串）
// · 取代 cr-1673 纯文本段格式 parseVarsText——类型收窄（任意 JSON 值 → 字符串）落回值校验
// · 接受：纯对象、值逐字保留（反引号 / ${ / 反斜杠 / 引号 / 换行）、空对象、键序 = 书写序
// · 拒绝（fail-fast）：非对象（字符串〔含 cr-1673 段头文本〕/ 数组 / null / 基本类型）/
//   键名不安全 / 值非字符串（数字 / 对象 / 数组 / null / 布尔）
// ============================================================
import { describe, it, expect } from 'vitest';
import { parseVarsObject } from '../src/index.ts';

describe('cr-2019 parseVarsObject：接受与保真', () => {
  it('值逐字保留（反引号/${/反斜杠/引号/换行）；键序 = 书写序；空对象允许', () => {
    const page = '<!DOCTYPE html>\n<p>It\'s `raw` ${x} "q" \\ C:\\path</p>\n';
    const r = parseVarsObject({ page, title: '你好', empty: '' });
    expect(r).toEqual({ ok: true, vars: { page, title: '你好', empty: '' } });
    if (r.ok) expect(Object.keys(r.vars)).toEqual(['page', 'title', 'empty']);
    expect(parseVarsObject({})).toEqual({ ok: true, vars: {} });
  });

  it('log 是合法键名（cr-1818：闭包参数 log 退役后不再占用标识符位）', () => {
    expect(parseVarsObject({ log: '2026-12-17 INFO boot' })).toEqual({ ok: true, vars: { log: '2026-12-17 INFO boot' } });
  });
});

describe('cr-2019 parseVarsObject：拒绝（fail-fast）', () => {
  it('非对象：cr-1673 段头文本 / 字符串 / 数组 / null / 数字 / undefined', () => {
    for (const bad of ['=== a ===\nx', 'hello', ['a'], null, 21, undefined] as unknown[]) {
      const r = parseVarsObject(bad);
      expect(r.ok, String(bad)).toBe(false);
      if (!r.ok) expect(r.error).toContain('vars 参数须为 JSON 对象');
    }
  });

  it('键名不安全（全局名 / 保留字 / 内置注入名 / 非标识符 / 空串）', () => {
    for (const bad of ['Promise', 'class', 'tools', 'lib', 'vars', 'console', 'bad-key', '']) {
      const r = parseVarsObject({ [bad]: 'x' });
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error).toContain('vars 键名不安全：' + bad);
    }
  });

  it('值非字符串：数字 / 对象 / 数组 / null / 布尔——报键名与收到形态', () => {
    const cases = [['n', 21, 'number'], ['cfg', { a: 1 }, '对象'], ['list', ['a'], '数组'], ['x', null, 'null'], ['b', true, 'boolean']] as const;
    for (const [key, value, kind] of cases) {
      const r = parseVarsObject({ [key]: value });
      expect(r.ok, key).toBe(false);
      if (!r.ok) expect(r.error).toContain(`vars 值须为字符串：${key}（收到 ${kind}`);
    }
  });
});