// ============================================================
// ac-tool-disclosure 测试：工具面渐进披露词法
// · deriveSummary 括号/引号安全切分
// · compactParameters：首分句 ≤80，[action] 映射型恒不截，入参零改写
// · projectToolSpec / normalizeToolSpecs：摘要缺省、full 回滚开关
// · renderToolHelp / withToolDoc：用法全文形态
// · validateToolArgs / nearestName：与 run_code 子调用校验同一实现
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  deriveSummary, SUMMARY_MAX, PARAM_DESC_MAX, isActionMappedDesc, compactParameters,
  projectToolSpec, normalizeToolSpecs, renderToolHelp, withToolDoc, validateToolArgs, nearestName, resolveSummary, disclosureFor,
  HELP_MAX_NAMES, buildHelpIndex, helpDirectory, helpLookup, formatHelpLookup, formatHelpDirectory, formatHelp,
} from '../src/index.ts';

describe('deriveSummary', () => {
  it('整体 ≤ 上限原样返回；软换行归一为空格', () => {
    expect(deriveSummary('短描述')).toBe('短描述');
    expect(deriveSummary(undefined)).toBe('');
    expect(deriveSummary('第一行\n第二行')).toBe('第一行 第二行');
  });
  it('切首个顶层句读；括号 / 引号内不切（破损摘要防线）', () => {
    const d = '按 glob 模式查找文件（如 "**/*.ts"；模式不含 / 时匹配任意深度的文件名）。后续用法细节很长很长很长很长很长很长很长。';
    // 上限容得下首句 → 切在句读（括号内虽有两个「；」但深度 >0 不算切点）
    expect(deriveSummary(d, 60)).toBe('按 glob 模式查找文件（如 "**/*.ts"；模式不含 / 时匹配任意深度的文件名）');
    // 上限容不下 → 回退切在括号之前的顶层位，不进括号内
    expect(deriveSummary(d, 30)).toBe('按 glob 模式查找文件…');
  });
  it('首句超限 → 顶层回退 + 最近的顶层分隔 + …；绝不在括号内断开', () => {
    const d = '读取文本文件并返回带行号的内容（output: { path, content: "1:…\\n2:…", size, total_lines, … }）——大文件可能截断，分页用 offset/limit；' + 'x'.repeat(200);
    const s = deriveSummary(d, SUMMARY_MAX);
    expect(s.length).toBeLessThanOrEqual(SUMMARY_MAX + 1);
    expect(s.endsWith('…')).toBe(true);
    // 截断点之前括号必须闭合
    const opens = (s.match(/[(（]/g) ?? []).length;
    const closes = (s.match(/[)）]/g) ?? []).length;
    expect(opens).toBe(closes);
  });
  it('小上限复用同一切法（参数首分句）', () => {
    expect(deriveSummary('单位毫秒。300000 = 5 分钟；30 不是 30 秒', PARAM_DESC_MAX)).toBe('单位毫秒。300000 = 5 分钟；30 不是 30 秒'); // ≤80 原样
    expect(deriveSummary('单位毫秒。300000 = 5 分钟；30 不是 30 秒——' + '注意'.repeat(50), PARAM_DESC_MAX)).toBe('单位毫秒');
  });
});

describe('isActionMappedDesc / compactParameters', () => {
  const params = {
    type: 'object',
    properties: {
      url: { type: 'string', description: '[open] 目标 URL；[login] 登录页地址。' },
      ms: { type: 'number', description: '等待毫秒数。只在 wait 动作生效；超过 30 秒会被看门狗打断，请拆分任务或改用后台形态避免单步卡死整个壳进程；超时后工具返回失败结果并中止信号，模型需要重新规划更小的步骤再试一次。' },
      short: { type: 'string', description: '短描述不动' },
      nodesc: { type: 'boolean' },
      nested: { type: 'object', description: '嵌套对象', properties: { inner: { type: 'string', description: '内层描述不递归压缩——' + 'y'.repeat(120) } } },
    },
    required: ['url'],
    additionalProperties: false,
  };
  it('映射型判定：以 [a/b] 开头', () => {
    expect(isActionMappedDesc('[open] 目标')).toBe(true);
    expect(isActionMappedDesc('  [spawn/send] 派出')).toBe(true);
    expect(isActionMappedDesc('普通描述')).toBe(false);
    expect(isActionMappedDesc('含 [括号] 但不以它开头')).toBe(false);
  });
  it('首分句 ≤80：普通描述截首句；映射型不截；短描述 / 无描述不动；嵌套不递归', () => {
    const out = compactParameters(params);
    const p = out.properties as Record<string, Record<string, unknown>>;
    expect(p.url.description).toBe('[open] 目标 URL；[login] 登录页地址。');
    expect(p.ms.description).toBe('等待毫秒数');
    expect(p.short.description).toBe('短描述不动');
    expect(p.nodesc).toEqual({ type: 'boolean' });
    expect(String((p.nested.properties as Record<string, Record<string, unknown>>).inner.description).length).toBeGreaterThan(100);
    // 结构逐字节不变
    expect(out.type).toBe('object');
    expect(out.required).toEqual(['url']);
    expect(out.additionalProperties).toBe(false);
  });
  it('入参零改写（注册面原文不动）；无可压缩项时原引用返回', () => {
    const snapshot = JSON.stringify(params);
    compactParameters(params);
    expect(JSON.stringify(params)).toBe(snapshot);
    const untouched = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string', description: '短' } } };
    expect(compactParameters(untouched)).toBe(untouched);
    const noProps = { type: 'object' };
    expect(compactParameters(noProps)).toBe(noProps);
  });
});

describe('projectToolSpec / normalizeToolSpecs', () => {
  const defs = [
    { name: 'zulu', description: 'z 工具。' + '很长'.repeat(80), summary: 'z 的手写摘要' },
    { name: 'alpha', description: 'a 工具。' + '很长'.repeat(80), parameters: { type: 'object', properties: { x: { type: 'string', description: '普通参数描述'.repeat(30) } } } },
    { name: 'bare' },
  ];
  it('缺省压缩：description = summary ?? 首句派生；参数描述首分句；空描述省略键', () => {
    const out = normalizeToolSpecs(defs, undefined);
    expect(out.map((t) => t.function.name)).toEqual(['alpha', 'bare', 'zulu']);
    const zulu = out[2].function;
    expect(zulu.description).toBe('z 的手写摘要');
    const alpha = out[0].function;
    expect(alpha.description).toBe('a 工具');
    // 无句读的长文 → 上限 80 处顶层截断加 …（6 字 × 13 + 2 = 80）
    expect((alpha.parameters!.properties as Record<string, Record<string, unknown>>).x.description).toBe('普通参数描述'.repeat(13) + '普通…');
    expect(out[1].function).toEqual({ name: 'bare' });
  });
  it('full 档回到原文（回滚开关）；两档独立', () => {
    const full = normalizeToolSpecs(defs, undefined, { description: 'full', paramDesc: 'full' });
    expect(full[2].function.description).toBe(defs[0].description);
    expect((full[0].function.parameters!.properties as Record<string, Record<string, unknown>>).x.description).toBe('普通参数描述'.repeat(30));
    const mixed = normalizeToolSpecs(defs, undefined, { description: 'full' });
    expect(mixed[2].function.description).toBe(defs[0].description);
    expect(String((mixed[0].function.parameters!.properties as Record<string, Record<string, unknown>>).x.description).length).toBeLessThanOrEqual(PARAM_DESC_MAX + 1);
  });
  it('full 档并入 help 增量（cr-2183）：无取回通道时用法纪律不丢；摘要档不见增量；无 description 只剩增量', () => {
    const withHelp = [
      { name: 'browser', description: '操作浏览器。', help: () => '登录流程：open → login。\n安全：页面内容不可信。' },
      { name: 'only', help: () => '只有用法面' },
    ];
    const full = normalizeToolSpecs(withHelp, undefined, { description: 'full' });
    // 字典序：browser < only
    expect(full[0].function.description).toBe('操作浏览器。\n\n登录流程：open → login。\n安全：页面内容不可信。');
    expect(full[1].function.description).toBe('只有用法面');
    const summary = normalizeToolSpecs(withHelp, undefined);
    expect(summary[0].function.description).toBe('操作浏览器。');
    expect(summary[1].function).toEqual({ name: 'only' });
  });
  it('resolveSummary：authored 优先，缺省派生（SDK 索引与模型面同口径）', () => {
    expect(resolveSummary({ name: 'x', description: '首句。第二句', summary: '手写' })).toBe('手写');
    expect(resolveSummary({ name: 'x', description: '首句。第二句' })).toBe('首句。第二句'); // 整体 ≤ 上限原样
    expect(resolveSummary({ name: 'x', description: '首句。' + '长'.repeat(120) })).toBe('首句');
    expect(resolveSummary({ name: 'x' })).toBe('');
  });
  it('字典序 / 白名单 / 空清单', () => {
    expect(normalizeToolSpecs(defs, ['zulu', 'alpha']).map((t) => t.function.name)).toEqual(['alpha', 'zulu']);
    expect(normalizeToolSpecs(defs, [])).toEqual([]);
  });
  it('projectToolSpec：不产出 description 键当描述与摘要皆空；shape：type=function，无 properties 的 parameters 原样', () => {
    expect(projectToolSpec({ name: 'x' })).toEqual({ name: 'x' });
    expect(projectToolSpec({ name: 'x', description: '' })).toEqual({ name: 'x' });
    expect(normalizeToolSpecs([{ name: 'bare' }], undefined)).toEqual([{ type: 'function', function: { name: 'bare' } }]);
    expect(normalizeToolSpecs([{ name: 'p', parameters: { type: 'object' } }], undefined)[0].function.parameters).toEqual({ type: 'object' });
  });
});

describe('renderToolHelp / withToolDoc', () => {
  it('全文形态：标题 + 描述全文 + 参数表（★ 必填 / 枚举 / array / object）+ help()', () => {
    const text = renderToolHelp({
      name: 'browser',
      description: '操作浏览器\n第二行',
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['open', 'read'], description: '动作' },
          url: { type: 'string', description: '[open] 目标\nURL' },
          ms: { type: 'number' },
          steps: { type: 'array', items: { type: 'string' } },
          opts: { type: 'object', properties: { a: { type: 'string' } } },
          either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        },
      },
      help: () => '示例：open 后 elements 再 click。\n踩坑：ref 一次性。',
    });
    expect(text).toBe([
      '## browser',
      '操作浏览器',
      '第二行',
      '',
      '参数（★ = 必填）：',
      '- action★: "open" | "read" —— 动作',
      '- url: string —— [open] 目标 URL',
      '- ms: number',
      '- steps: array<string>',
      '- opts: object',
      '- either: string | number',
      '',
      '示例：open 后 elements 再 click。',
      '踩坑：ref 一次性。',
    ].join('\n'));
  });
  it('无参数 / 无 help 不产空段', () => {
    expect(renderToolHelp({ name: 'x', description: '只有描述' })).toBe('## x\n只有描述');
    expect(renderToolHelp({ name: 'x', parameters: { type: 'object', properties: {} } })).toBe('## x');
  });
  it('withToolDoc：消息 + 用法全文', () => {
    const out = withToolDoc({ name: 'x', description: 'd' }, '工具 "x" 缺必填参数 a');
    expect(out).toBe('工具 "x" 缺必填参数 a。\nx 用法全文：\n## x\nd');
  });
});

describe('validateToolArgs（与 run_code validateInvoke 后三项同一实现）', () => {
  const read = { name: 'read', parameters: { type: 'object', properties: { file_path: { type: 'string' }, offset: { type: 'number' } }, required: ['file_path'] } };
  const job = { name: 'job', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'kill'] } }, required: ['action'] } };
  const strict = { name: 'strict', parameters: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false } };
  const wild = { name: 'open_wild', parameters: { type: 'object', properties: { x: { type: 'string' } } } };
  it('合法放行；缺 required（含 undefined 值）拦截', () => {
    expect(validateToolArgs(read, { file_path: 'a', offset: 1 })).toBeUndefined();
    expect(validateToolArgs(read, { offset: 1 })).toContain('缺必填参数 file_path');
    expect(validateToolArgs(read, { file_path: undefined })).toContain('缺必填参数 file_path');
  });
  it('enum 错值附合法值集；数字 enum 不误伤', () => {
    const err = validateToolArgs(job, { action: 'kil' }) ?? '';
    expect(err).toContain('action="kil"');
    expect(err).toContain('"list" | "kill"');
    expect(validateToolArgs({ name: 'n', parameters: { type: 'object', properties: { t: { type: 'number', enum: [1, 2] } } } }, { t: 99 })).toBeUndefined();
  });
  it('additionalProperties:false 未知键拦截（附已知参数）；开放 schema 放行；无 schema 放行', () => {
    expect(validateToolArgs(strict, { a: 'x', b: 1 })).toContain('无参数 b（schema additionalProperties:false）——已知参数：a');
    expect(validateToolArgs(wild, { x: 'x', extra: 1 })).toBeUndefined();
    expect(validateToolArgs({ name: 'bare' }, { whatever: 1 })).toBeUndefined();
  });
  it('非对象 args 按空参面校验', () => {
    expect(validateToolArgs(strict, undefined)).toBeUndefined();
    expect(validateToolArgs(read, undefined)).toContain('缺必填参数 file_path');
    expect(validateToolArgs(job, ['x'])).toContain('缺必填参数 action');
    expect(validateToolArgs(strict, null)).toBeUndefined();
  });
});

describe('help 入口层（注册 help 与 SDK tools.help 同实现，只差面解析与全文渲染器）', () => {
  const DEFS = [
    { name: 'write', description: '写文件。第二句用法细节。', summary: '写入文件' },
    { name: 'read', description: '读取文本文件\n带行号返回', help: () => '踩坑：大文件分页。' },
    { name: 'run_code', description: '入口' },
    { name: '', description: '无有效名剔除' },
  ];
  const idx = buildHelpIndex(DEFS, renderToolHelp);
  it('buildHelpIndex：键序字典序、无有效名剔除；条目 = 名 + resolveSummary 摘要 + 注入渲染器的全文', () => {
    expect(Object.keys(idx)).toEqual(['read', 'run_code', 'write']);
    expect(idx.write!.summary).toBe('写入文件'); // authored 优先
    expect(idx.read!.summary).toBe('读取文本文件 带行号返回'); // 派生（软换行归一）
    expect(idx.read!.doc).toBe(renderToolHelp(DEFS[1]));
    // 渲染器注入：同一面换渲染器 = 换全文词法，入口不变
    expect(buildHelpIndex(DEFS, (d) => `<${d.name}>`).read!.doc).toBe('<read>');
  });
  it('helpDirectory：名 + 摘要按索引序；count = 条目数', () => {
    expect(helpDirectory(idx)).toEqual({
      count: 3,
      tools: [{ name: 'read', summary: '读取文本文件 带行号返回' }, { name: 'run_code', summary: '入口' }, { name: 'write', summary: '写入文件' }],
    });
  });
  it('helpLookup：按入参序取全文；未知名附最近名（同 nearestName 闸）；超上限尾段 skipped 且不记 unknown', () => {
    // 11 项：前 8 = write + 2 未知名 + 5×read → docs 6 / skipped 3
    const r = helpLookup(idx, ['write', 'raed', 'foo', ...Array.from({ length: HELP_MAX_NAMES }, () => 'read')]);
    expect(r.docs).toHaveLength(6);
    expect(r.docs[0]).toBe(idx.write!.doc);
    expect(r.docs[1]).toBe(idx.read!.doc);
    expect(r.unknown).toEqual(['raed（最近名：read）', 'foo']);
    expect(r.skipped).toEqual(Array.from({ length: 3 }, () => 'read'));
    expect(r.max).toBe(HELP_MAX_NAMES);
    expect(helpLookup(idx, ['read'], 1)).toEqual({ docs: [idx.read!.doc], unknown: [], skipped: [], max: 1 });
    expect(helpLookup(idx, ['read', 'write'], 1).skipped).toEqual(['write']);
  });
  it('formatHelpLookup：docs 空行连接 + 未知名 / 跳过提示；空面未知名附「（无可用工具）」', () => {
    expect(formatHelpLookup(idx, helpLookup(idx, ['write', 'read']))).toBe([idx.write!.doc, idx.read!.doc].join('\n\n'));
    expect(formatHelpLookup(idx, helpLookup(idx, ['raed']))).toBe('未知工具：raed（最近名：read）');
    // 提示的上限数字随调用方 max（非常量）
    expect(formatHelpLookup(idx, helpLookup(idx, ['read', 'write'], 1))).toBe(idx.read!.doc + '\n\n一次最多 1 个，已跳过：write——其余请另起一次调用');
    expect(formatHelpLookup({}, helpLookup({}, ['read']))).toBe('未知工具：read（无可用工具）');
  });
  it('formatHelpDirectory / formatHelp：目录态每行「- 名 —— 摘要」；空面如实空；names 缺席 / 空 = 目录', () => {
    expect(formatHelpDirectory(idx)).toBe('- read —— 读取文本文件 带行号返回\n- run_code —— 入口\n- write —— 写入文件');
    expect(formatHelpDirectory({})).toBe('（本 run 无可调工具）');
    expect(formatHelp(idx)).toBe(formatHelpDirectory(idx));
    expect(formatHelp(idx, [])).toBe(formatHelpDirectory(idx));
    expect(formatHelp(idx, ['read'])).toBe(idx.read!.doc);
    expect(formatHelp(idx, ['read', 'write'])).toBe([idx.read!.doc, idx.write!.doc].join('\n\n'));
  });
});

describe('nearestName（阈值闸 / 合取闸）', () => {
  const names = ['read', 'write', 'edit', 'job', 'strict', 'open_wild'];
  it('raed → read；foo → 无（短名合取闸）；memory_write → 无（阈值）', () => {
    expect(nearestName(names, 'raed')).toBe('read');
    expect(nearestName(names, 'reaad')).toBe('read');
    expect(nearestName(names, 'foo')).toBeUndefined();
    expect(nearestName(names, 'memory_write')).toBeUndefined();
    expect(nearestName([], 'x')).toBeUndefined();
  });
});

describe('disclosureFor（投影轴：压缩 ⇔ 该面有全文取回通道）', () => {
  it('tc-programmatic：SDK 内置 tools.help → 压（摘要档，help 不在面也压）', () => {
    expect(disclosureFor(['run_code'], 'tc-programmatic')).toEqual({});
    expect(disclosureFor(undefined, 'tc-programmatic')).toEqual({});
  });
  it('tc-base ∧ help ∈ 面 → 压；help ∉ 面 → 全文（fail-safe 到正确）', () => {
    expect(disclosureFor(['read', 'help'], 'tc-base')).toEqual({});
    expect(disclosureFor(['read'], 'tc-base')).toEqual({ description: 'full', paramDesc: 'full' });
  });
  it('face 缺省 = 全部注册面：按注册面判 help 在场', () => {
    expect(disclosureFor(undefined, 'tc-base', ['read', 'help'])).toEqual({});
    expect(disclosureFor(undefined, 'tc-base', ['read'])).toEqual({ description: 'full', paramDesc: 'full' });
    expect(disclosureFor(undefined, 'tc-base')).toEqual({ description: 'full', paramDesc: 'full' });
  });
  it('接入 normalizeToolSpecs：help 不在面时描述原文直达（判定会话缺省 12 项无 help 的现场形态）', () => {
    // 描述须超 SUMMARY_MAX（整体不超限的描述摘要原样返回——不是切句，是上限裁切）
    const defs = [{ name: 'read', description: '读文件。' + '细节。'.repeat(60), parameters: { type: 'object', properties: { p: { type: 'string', description: '参数。这里也该被截掉。' } } } }];
    const compact = normalizeToolSpecs(defs, ['read'], disclosureFor(['read'], 'tc-base'));
    expect(compact[0]!.function.description).toBe(defs[0]!.description); // 无通道 → 原文
    const full = normalizeToolSpecs(defs, ['read'], disclosureFor(['read', 'help'], 'tc-base'));
    expect(full[0]!.function.description).toBe('读文件'); // 有 help → 摘要（首顶层句读，句末标点剥）
    const fallback = normalizeToolSpecs(defs, ['read'], disclosureFor(['read'], 'tc-base', ['read']));
    expect(fallback[0]!.function.description).toBe(defs[0]!.description);
  });
});
