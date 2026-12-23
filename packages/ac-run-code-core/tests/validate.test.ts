// ============================================================
// ac-run-code-core 测试：子调用前置校验（cr-276）
// · 未知名拦截 + 最近名建议（编辑距离）
// · required / enum / additionalProperties:false 未知键
// · 开放 schema 放行（JSON Schema 缺省 = 开放世界）
// ============================================================
import { describe, it, expect } from 'vitest';
import { validateInvoke, buildSdkProjection } from '../src/index.ts';

const DEFS = [
  {
    name: 'read',
    parameters: {
      type: 'object',
      properties: { file_path: { type: 'string' }, offset: { type: 'number' } },
      required: ['file_path'],
    },
  },
  {
    name: 'job',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['list', 'kill', 'logs'] } },
      required: ['action'],
    },
  },
  {
    name: 'strict',
    parameters: {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    },
  },
  { name: 'open_wild', parameters: { type: 'object', properties: { x: { type: 'string' } } } },
];

describe('validateInvoke', () => {
  it('合法调用放行（undefined）', () => {
    expect(validateInvoke(DEFS, 'read', { file_path: 'a.ts', offset: 3 })).toBeUndefined();
    expect(validateInvoke(DEFS, 'job', { action: 'kill' })).toBeUndefined();
  });

  it('未知工具名拦截 + 最近名建议（typo 自纠）', () => {
    const err = validateInvoke(DEFS, 'raed', { file_path: 'a' });
    expect(err).toContain('未知工具：raed（最近名：read）'); // cr-1980：未知名文案与 tools.help 并源
    expect(err).toContain('read');
  });

  it('cr-1222/ISSUE-15：最近名建议有阈值——语义无关名不误导', () => {
    // memory_write（12 字符，阈值 max(2,4)=4）与全部工具距离 >4——
    // 无阈值时恒返回最近者（曾把停用期调用引向不等价的 write）
    const err = validateInvoke(DEFS, 'memory_write', { content: 'x' });
    expect(err).toContain('未知工具：memory_write（无可用工具）');
    expect(err).toContain('（无可用工具）');
    expect(err).not.toMatch(/最近名：(write|read|edit)/);
  });

  it('cr-1508/ISSUE-29：短名合取闸——foo→job 不再建议，raed→read 仍建议', () => {
    // 旧式 max(2,⌊len/3⌋) 在 len ≤ 6 时恒为 2 ⟹ 短名退化成「距离 ≤2 一律建议」。
    // 现场：tools.foo({}) 曾回「未知工具 "foo"——最近名：job」——语义毫无关系。
    const fooErr = validateInvoke(DEFS, 'foo', {});
    expect(fooErr).toContain('未知工具：foo（');
    expect(fooErr).toContain('（无可用工具）');
    expect(fooErr).not.toContain('最近名：job');
    // 真 typo 不受影响：raed→read 距离 2、len 4 → ⌊4/2⌋=2 通过
    expect(validateInvoke(DEFS, 'raed', { file_path: 'a' })).toContain('最近名：read');
    // len 5 近距离 typo 仍建议：reaad→read（距离 1）
    expect(validateInvoke(DEFS, 'reaad', { file_path: 'a' })).toContain('最近名：read');
    // 长名不受影响：memory_write（len 12）距离 7 仍不通过（原式已挡住）
    expect(validateInvoke(DEFS, 'memory_write', { content: 'x' })).toContain('（无可用工具）');
  });

  it('缺 required 拦截', () => {
    expect(validateInvoke(DEFS, 'read', { offset: 1 })).toContain('缺必填参数 file_path');
    // undefined 值视同缺参
    expect(validateInvoke(DEFS, 'read', { file_path: undefined })).toContain('缺必填参数 file_path');
  });

  it('enum 错值拦截 + 合法值集回显', () => {
    const err = validateInvoke(DEFS, 'job', { action: 'kil' });
    expect(err).toContain('action="kil"');
    expect(err).toContain('"list" | "kill" | "logs"');
  });

  it('additionalProperties:false 未知键拦截；开放 schema 放行', () => {
    expect(validateInvoke(DEFS, 'strict', { a: 'x', b: 1 })).toContain('无参数 b');
    expect(validateInvoke(DEFS, 'open_wild', { x: 'x', extra: 1 })).toBeUndefined();
  });

  it('无 schema 工具放行', () => {
    expect(validateInvoke([{ name: 'bare' }], 'bare', { whatever: 1 })).toBeUndefined();
  });

  // cr-1801 报错即文档（cr-1284 §3.5）：索引面不带参数语义——参数形状类失败
  // 内联该工具用法全文，模型下一步直接可修（零额外轮次）；未知名不内联。
  it('cr-1801：缺必填 / enum 错值 / 未知键 的错误内联该工具用法全文；未知名不内联', () => {
    const defs = [...DEFS, {
      name: 'browser', description: '操作浏览器',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['open', 'read'], description: '动作' } }, required: ['action'], additionalProperties: false },
    }];
    const err = validateInvoke(defs, 'browser', { url: 'x' }) ?? '';
    expect(err).toContain('缺必填参数 action');
    expect(err).toContain('browser 用法全文：');
    expect(err).toContain('操作浏览器');
    expect(err).toContain('@param action - 动作');
    expect(err).toContain('action: "open" | "read"');
    expect(validateInvoke(defs, 'browser', { action: 'nope' }) ?? '').toContain('browser 用法全文：');
    expect(validateInvoke(defs, 'browser', { action: 'open', junk: 1 }) ?? '').toContain('browser 用法全文：');
    expect(validateInvoke(DEFS, 'strict', { b: 1 }) ?? '').toContain('strict 用法全文：');
    expect(validateInvoke(DEFS, 'raed', {})).not.toContain('用法全文');
  });

  it('投影外入口按未知名拦截（cr-432 → cr-1934：校验面 = 投影面，硬编码名单退役——只认传入 defs）', () => {
    // 调用方恒传 resolveEffectiveTools 产物：入口（modeEntry）/ 不可发现（help 在 tc-programmatic）
    // 已在投影层排除，校验端只会收到不含它们的 defs
    const projectionFace = DEFS;
    expect(validateInvoke(projectionFace, 'run_code', {})).toContain('未知工具');
    expect(validateInvoke(projectionFace, 'help', {})).toContain('未知工具');
    // 最近名建议不回指投影外工具（候选 = 传入 defs）
    expect(validateInvoke(projectionFace, 'run_code', {})).not.toMatch(/最近名：(run_code|help)/);
    // 投影内工具不受影响
    expect(validateInvoke(projectionFace, 'read', { file_path: 'a' })).toBeUndefined();
  });

  it('enum 非字符串值不误伤（数字 enum 场景缺省跳过）', () => {
    const defs = [{ name: 'n', parameters: { type: 'object', properties: { t: { type: 'number', enum: [1, 2] } } } }];
    expect(validateInvoke(defs, 'n', { t: 1 })).toBeUndefined();
    expect(validateInvoke(defs, 'n', { t: 99 })).toBeUndefined();
  });

  // cr-1577：零参调用 `tools.x()` 的 args 为 undefined——此前 Object.entries(undefined)
  // 同步抛错，在桥接监听器里逃逸成 uncaughtException 整壳退出。非对象 args 一律按
  // 空参面校验：无必填放行、有必填给出可修错误（而不是崩）。
  it('零参 / null / 非对象 args：按空参面校验，不抛错（cr-1577）', () => {
    expect(validateInvoke(DEFS, 'strict', undefined)).toBeUndefined();
    expect(validateInvoke([{ name: 'bare' }], 'bare', undefined)).toBeUndefined();
    expect(validateInvoke(DEFS, 'read', undefined)).toContain('缺必填参数 file_path');
    expect(validateInvoke(DEFS, 'strict', null)).toBeUndefined();
    expect(validateInvoke(DEFS, 'job', ['x'])).toContain('缺必填参数 action');
  });
});

describe('投影可见面（cr-1934：剔除名单退役——可见性由调用方 resolveEffectiveTools 判定）', () => {
  it('SDK 索引 / 全文表只渲染传入 defs；help 内置成员恒在（不依赖注册工具）', () => {
    const out = buildSdkProjection(DEFS);
    expect(out).toContain('read(');
    expect(out).toContain('help(name?: string | string[]): string;');
    expect(out.match(/^  help\(/gm)).toHaveLength(1); // 唯一 help( 行 = 内置成员；注册 help 不在 defs 就不渲染为条目
  });
});
