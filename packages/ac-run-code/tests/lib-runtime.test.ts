// ============================================================
// ac-run-code 测试：lib 运行时
// · define 自检链：名字 / 类型 / banned 单次扫描 / 试求值 / 自由变量告警 / 容量
// · resolve 与直调糖；rotted（调用期 ReferenceError）记名
// ============================================================
import { describe, it, expect } from 'vitest';
import { stripTypeScriptTypes } from 'node:module';
import { createLibRuntime } from '../src/lib-runtime.ts';

declare module 'node:module' {
  function stripTypeScriptTypes(code: string, options?: { mode?: 'strip' }): string;
}

const mk = (init?: Record<string, string>) => createLibRuntime(init, {}, () => {}, stripTypeScriptTypes);

describe('lib.define 自检链', () => {
  it('函数形态注册 + resolve + 直调糖同结果', () => {
    const rt = mk();
    const r = rt.lib.define('clip', (s: string, n = 3) => (s.length > n ? s.slice(0, n) + '…' : s));
    expect(r).toEqual({ ok: true, registered: 'clip', sizeBytes: expect.any(Number) });
    const clip = rt.lib.resolve('clip') as (s: string, n?: number) => string;
    expect(clip('abcdef')).toBe('abc…');
    expect((rt.lib as unknown as Record<string, (s: string) => string>).clip('abcdef')).toBe('abc…');
    expect(rt.definedInRun.has('clip')).toBe(true);
  });
  it('外围引用：同程序直调成功（闭包活着）但 warning 在场——跨程序陷阱在 define 期露头', () => {
    const LIMIT = 3;
    const rt = mk();
    const r = rt.lib.define('trap', (s: string) => s.slice(0, LIMIT));
    expect(r.warning).toContain('LIMIT');
    expect(rt.definedInRun.has('trap')).toBe(true);
  });
  it('试求值自检：程序体形态引用外围变量在 define 期即抛「必须自包含」', () => {
    const rt = mk();
    expect(() => rt.lib.define('bad', 'return LIMIT;')).toThrow(/lib\.bad 求值失败.*必须自包含/);
    expect(rt.registry.has('bad')).toBe(false);
  });
  it('banned 预检单次扫描：define 路径追加失败收束提示；正则字面量内 require 形态不误拒', () => {
    const rt = mk();
    expect(() => rt.lib.define('fs', "const fs = require('node:fs'); return fs;")).toThrow(/库源码不允许 require\(\) 调用.*本程序将失败收束/);
    const r = rt.lib.define('re', "return /require\\('x'\\)/.source;");
    expect(r.ok).toBe(true);
  });
  it('名字校验 / 类型校验（对象不可注册）', () => {
    const rt = mk();
    expect(() => rt.lib.define('bad name', 'return 1;')).toThrow(/1-64 位标识符/);
    expect(() => rt.lib.define('obj', { a: 1 })).toThrow(/对象\/数组无法跨程序传递/);
    expect(() => rt.lib.define('empty', '   ')).toThrow(/空字符串不是有效源码/);
  });
  it('程序体形态含 await → 针对性提示（改 async 函数形态）', () => {
    const rt = mk();
    expect(() => rt.lib.define('aw', 'await tools.read({}); return 1;')).toThrow(/不能含 await/);
  });
  // 60s（cr-2249）：70KB 源码条目的 banned 扫描 + 试求值在 2 vCPU CI runner 满载下超 15s 缺省超时
  it('容量闸：条目 32 / 总量 64KB', { timeout: 60_000 }, () => {
    const rt = mk();
    for (let i = 0; i < 32; i++) rt.lib.define('f' + i, 'return 1;');
    expect(() => rt.lib.define('over', 'return 1;')).toThrow(/条目数超限/);
    rt.lib.define('f0', 'return 2;'); // 同名覆盖不计新条目
    const rt2 = mk();
    expect(() => rt2.lib.define('big', 'return "' + 'x'.repeat(70 * 1024) + '";')).toThrow(/超容量/);
  });
});

describe('lib 调用期 rot', () => {
  it('跨程序复用引用外围变量的库 → ReferenceError 改写为可读错误 + 记入 rottedNames', () => {
    const rt = mk({ trap: '(s) => s.slice(0, LIMIT)' });
    const trap = rt.lib.resolve('trap') as (s: string) => string;
    expect(() => trap('abc')).toThrow(/lib\.trap 调用报 ReferenceError.*fn\.toString\(\) 只带走源码/);
    expect(rt.rottedNames.has('trap')).toBe(true);
  });
  it('async 函数形态的 rot 同样记名（Promise 拒绝路径）', async () => {
    const rt = mk({ afn: 'async () => LIMIT' });
    const afn = rt.lib.resolve('afn') as () => Promise<unknown>;
    await expect(afn()).rejects.toThrow(/调用报 ReferenceError/);
    expect(rt.rottedNames.has('afn')).toBe(true);
  });
});

describe('lib.resolve() 清单', () => {
  it('纯静态摘要：kind / size / preview，不执行源码', () => {
    const rt = mk({ a: 'return SIDE_EFFECT++;', b: '(x) => x' });
    const all = rt.lib.resolve() as Record<string, { kind: string; size: number; preview: string }>;
    expect(all.a.kind).toBe('program');
    expect(all.b.kind).toBe('function');
    expect(all.b.preview).toBe('(x) => x');
  });
  it('未注册名 → 报可用名单', () => {
    expect(() => mk().lib.resolve('nope')).toThrow(/未注册（可用：无）/);
    expect(() => mk({ x: 'return 1;' }).lib.resolve('nope')).toThrow(/可用：x/);
  });
});
