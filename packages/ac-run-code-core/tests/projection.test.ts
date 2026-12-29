// ============================================================
// ac-run-code-core 测试：SDK 投影纯函数
// · 字典序稳定输出（KV cache 前缀不变量）
// · 递归防护（排除 run_code）
// · 渐进披露：常驻索引 = 一行摘要 + 折叠签名（required/可选/短枚举/数组；
//   嵌套对象→Record、>8 值联合→string，cr-2180）；用法全文（toolDoc）按需——
//   完整嵌套形状 / 描述多行 / @param / 含 */ 转义
// ============================================================
import { describe, it, expect } from 'vitest';
import { buildSdkProjection, buildToolDocs, renderHelp, toolDoc, deriveSummary, type ProjectedToolDef } from '../src/index.ts';

const READ = {
  name: 'read',
  description: '读取文本文件\n带行号返回',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: '文件路径' },
      offset: { type: 'number', minimum: 1 },
    },
    required: ['file_path'],
  },
};

describe('buildSdkProjection（索引形态）', () => {
  it('生成 declare const tools 索引：help 内置成员 + 每工具「摘要 + 签名」；required 必选、其余可选；返回类型 ToolResult 别名', () => {
    const out = buildSdkProjection([READ]);
    expect(out).toContain('declare const tools: {');
    expect(out).toContain('help(name?: string | string[]): string;');
    expect(out).toContain('  /** 读取文本文件 带行号返回 */\n  read(args: { file_path: string; offset?: number; }): Promise<ToolResult>;');
    expect(out).toContain('type ToolResult = { ok: boolean; output?: unknown; error?: string };');
    // 常驻面不带参数语义（@param 住 toolDoc——按需 tools.help / 校验失败内联）
    expect(out).not.toContain('@param');
  });

  it('字典序稳定：同集不同输入序 → 字节相同（KV cache 前缀不变量）', () => {
    const b = { name: 'glob', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } };
    const a1 = buildSdkProjection([READ, b]);
    const a2 = buildSdkProjection([b, READ]);
    expect(a1).toBe(a2);
    expect(a1.indexOf('\n  glob(')).toBeLessThan(a1.indexOf('\n  read('));
  });

  it('递归防护住调用方（纯库只渲染传入 defs——resolveEffectiveTools 按 modeEntry 排 run_code）', () => {
    const out = buildSdkProjection([READ]); // 投影面 = 调用方已排除入口的产物
    expect(out).not.toContain('run_code');
  });

  it('enum/数组/布尔/anyOf 投影（可选性只由 ? 表达——不重复 | undefined）；嵌套对象索引面折叠、全文面展开', () => {
    const tool = {
      name: 'job',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'kill', 'logs'] },
          tags: { type: 'array', items: { type: 'string' } },
          flags: { type: 'object', properties: { force: { type: 'boolean' } }, required: ['force'] },
          tier: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        },
        required: ['action'],
      },
    };
    const out = buildSdkProjection([tool]);
    expect(out).toContain('action: "list" | "kill" | "logs";');
    expect(out).toContain('tags?: Array<string>;');
    expect(out).toContain('flags?: Record<string, unknown>;'); // 索引面嵌套折叠（cr-2180）
    expect(out).toContain('tier?: string | number;');
    expect(out).not.toContain('| undefined');
    expect(toolDoc(tool as never)).toContain('flags?: { force: boolean; };'); // 全文面照常展开
  });

  it('索引摘要单行 JSDoc；摘要含 */ 同样转义不破注释', () => {
    const out = buildSdkProjection([{ name: 'x', description: 'a */ b' }]);
    expect(out).toContain('/** a *\\/ b */');
  });

  it('console 输出收集通道声明（复合返回协议；输出走 console 而非闭包参数 log）', () => {
    const out = buildSdkProjection([READ]);
    expect(out).toContain('declare const console: {');
    for (const m of ['log', 'info', 'debug', 'warn', 'error']) {
      expect(out).toContain(`  ${m}(...args: unknown[]): void;`);
    }
    expect(out).toContain('  table(data: unknown, properties?: readonly unknown[]): void;');
    expect(out).not.toContain('declare const log:');
  });

  it('console 是唯一输出通道声明，不提闭包参数 log(...)', () => {
    const out = buildSdkProjection([READ]);
    expect(out).toContain('log(...args: unknown[]): void;');
    expect(out).not.toMatch(/沿途 log\(/);
  });

  it('声明式延迟面（cr-2182）：deferred:true 不进索引条目，面包屑列名按字典序；help 全文面照常含；无延迟面无面包屑', () => {
    const browser = { ...READ, name: 'browser', deferred: true };
    const computer = { ...READ, name: 'computer', deferred: true };
    const out = buildSdkProjection([computer, READ, browser]);
    expect(out).not.toMatch(/^  browser\(/m);
    expect(out).not.toMatch(/^  computer\(/m);
    expect(out).toContain('// 延迟面（已授权、不在上方索引——按名可达）：browser, computer。先 tools.help(name) 取参数，再 tools.<name>(args) 调用');
    expect(out).toContain('  read(args: { file_path: string; offset?: number; }): Promise<ToolResult>;');
    expect(Object.keys(buildToolDocs([browser, READ]))).toEqual(['browser', 'read']);
    expect(buildSdkProjection([READ])).not.toContain('延迟面');
  });

  it('代码块不嵌书写纪律（纪律住 ac-run-code GUIDELINES_PTC 段，块内只有 API 声明）', () => {
    const out = buildSdkProjection([READ]);
    expect(out).not.toContain('# 不是 TS 注释符');
    expect(out).not.toContain('vars 参数传入');
    expect(out).not.toContain('思考过程');
    expect(out).toContain('tools.help(name)'); // 签名语义（help / console / lib 的 JSDoc）留在块内
  });

  it('空集与空名防御', () => {
    expect(buildSdkProjection([])).toContain('declare const tools: {');
    expect(buildSdkProjection([{ name: '' } as never, READ])).not.toContain('(: ');
  });

  it('映射型对象按 additionalProperties 投影值类型（run_code.vars → Record<string, string>；缺省 / true 仍 unknown）', () => {
    const map = { name: 'x', description: '映射入参', parameters: { type: 'object', properties: { vars: { type: 'object', additionalProperties: { type: 'string' } }, open: { type: 'object' }, anyV: { type: 'object', additionalProperties: true } }, required: ['vars'] } } as never;
    const out = buildSdkProjection([map]);
    expect(out).toContain('vars: Record<string, string>;');
    expect(out).toContain('open?: Record<string, unknown>;');
    expect(out).toContain('anyV?: Record<string, unknown>;');
  });

  it('顶层 additionalProperties:true → 索引签名（平铺未知键合法）；缺省 / false 不投影（cr-2128）', () => {
    const open = {
      name: 'open_tool',
      description: '开放顶层参',
      parameters: {
        type: 'object',
        properties: { server: { type: 'string' }, tool: { type: 'string' } },
        required: ['server'],
        additionalProperties: true,
      },
    } as never;
    const closed = {
      name: 'closed_tool',
      description: '封闭顶层参',
      parameters: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
    } as never;
    const out = buildSdkProjection([open, closed]);
    expect(out).toContain('open_tool(args: { server: string; tool?: string; [key: string]: unknown; }): Promise<ToolResult>;');
    expect(out).toContain('closed_tool(args: { a: string; }): Promise<ToolResult>;');
    expect(out).not.toContain('closed_tool(args: { a: string; [key: string]: unknown; })');
  });

  it('索引面嵌套对象折叠（cr-2180）：数组元素里的对象形一律 Record（browser.steps 形态）；全文面完整展开步级形状', () => {
    const P: Record<string, unknown> = {
      action: { type: 'string', enum: ['open', 'click'] },
      url: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' },
      ref: { type: 'number' }, amount: { type: 'number' }, force: { type: 'boolean' }, append: { type: 'boolean' },
    };
    const tool = {
      name: 'fold_tool',
      description: '折叠',
      parameters: {
        type: 'object',
        properties: {
          ...P,
          steps: { type: 'array', items: { type: 'object', properties: { ...P, repeat: { type: 'number' }, delay_ms: { type: 'number' } }, required: ['action', 'url'] } },
        },
        required: ['url'],
      },
    } as never;
    const out = buildSdkProjection([tool]);
    expect(out).toContain('steps?: Array<Record<string, unknown>>;');
    expect(out).not.toContain('/* 同顶层同名参数 */'); // cr-2130/2135 形状复用折叠随嵌套折叠退役
    const doc = toolDoc(tool);
    expect(doc).toContain('steps?: Array<{ action: "open" | "click"; url: string; selector?: string;'); // 全文面：步级必填口径保真
  });

  it('索引面长枚举折叠：>8 值字面量联合 → string；≤8 值照常；全文面照常展开联合', () => {
    const en9 = Array.from({ length: 9 }, (_, i) => 'a' + i);
    const en8 = en9.slice(0, 8);
    const tool = {
      name: 'enum_tool',
      description: '枚举',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: Array.from({ length: 26 }, (_, i) => 'op' + i) },
          kind: { type: 'string', enum: en8 },
          over: { type: 'string', enum: en9 },
          tags: { type: 'array', items: { type: 'string', enum: en9 } },
        },
      },
    } as never;
    const out = buildSdkProjection([tool]);
    expect(out).toContain('action?: string;');
    expect(out).not.toContain('"op0"');
    expect(out).toContain('kind?: ' + en8.map((v) => JSON.stringify(v)).join(' | ') + ';');
    expect(out).toContain('over?: string;');
    expect(out).toContain('tags?: Array<string>;'); // 数组元素同规则
    expect(toolDoc(tool)).toContain('action?: ' + Array.from({ length: 26 }, (_, i) => JSON.stringify('op' + i)).join(' | ') + ';');
  });

  it('小嵌套对象同样折叠（无键数门槛）；顶层参数名 / 必填照常；全文面保留 required', () => {
    const tool = {
      name: 'small_tool',
      description: '折叠',
      parameters: {
        type: 'object',
        properties: { a: { type: 'string' }, nested: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] } },
        required: ['a'],
      },
    } as never;
    const out = buildSdkProjection([tool]);
    expect(out).toContain('small_tool(args: { a: string; nested?: Record<string, unknown>; }): Promise<ToolResult>;');
    expect(out).not.toContain('[key: string]: unknown');
    expect(toolDoc(tool)).toContain('nested?: { a: string; b?: string; };');
  });

  it('console / lib 声明：五方法逐行在册、resolve 单行可选参、lib 纪律不在块内复述（cr-2181 去双写）', () => {
    const out = buildSdkProjection([READ]);
    expect(out).toContain('resolve(name?: string): unknown;');
    expect(out.match(/^  resolve\(/gm)).toHaveLength(1);
    expect(out).not.toContain('勿解构单名结果');
    expect(out).toContain('见「程序化纪律」段');
  });
});

describe('toolDoc（用法全文——tools.help 返回值 / 校验失败内联同一份）', () => {
  it('description 多行进 JSDoc；含 */ 转义不破注释', () => {
    const doc = toolDoc({ name: 'x', description: '第一行\n中间 */ 危险\n如 **/*.ts' });
    expect(doc).toContain('/**');
    expect(doc).toContain('* 第一行');
    expect(doc).toContain('*\\/'); // 转义后（*\/——防注释提前终结）
    expect(doc).toContain('**\\/*.ts'); // glob 模式里的 */ 同样被转义保形
    expect(doc).toContain('x(args: Record<string, unknown>): Promise<ToolResult>;');
  });

  it('参数 description 进 @param；string enum 投影为字面量联合（参数语义保真）', () => {
    const tool = {
      name: 'subagent',
      description: '派出子 Agent',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['spawn', 'await'], description: '操作' },
          task: { type: 'string', description: '[spawn] 首条任务消息\n需完整自包含' },
          silent: { type: 'boolean' },
        },
        required: ['action'],
      },
    };
    const doc = toolDoc(tool);
    expect(doc).toContain('action: "spawn" | "await";');
    expect(doc).toContain('@param task - [spawn] 首条任务消息；需完整自包含');
    expect(doc).toContain('@param action - 操作');
    expect(doc).not.toContain('@param silent'); // 无 description 参数不产 @param
  });
});

describe('deriveSummary（索引摘要——括号/引号内不切）', () => {
  it('短描述原样；软换行归一空格；空描述空串', () => {
    expect(deriveSummary('列出所有 Agent（含虚拟 Agent 标注）。')).toBe('列出所有 Agent（含虚拟 Agent 标注）。');
    expect(deriveSummary('a\nb')).toBe('a b');
    expect(deriveSummary(undefined)).toBe('');
  });

  it('超限切首个顶层句读——括号内的「；」不算切点（朴素切分会切断括号）', () => {
    const d = '读取文本文件并返回带行号的内容（output: { path, content: "1:…\\n2:…", size, total_lines, … }）；read 同时登记文件版本票据——后续 edit/write 据此检测陈旧写（文件被改过则拒绝）。file_path 是目录时返回条目清单。';
    expect(deriveSummary(d)).toBe('读取文本文件并返回带行号的内容（output: { path, content: "1:…\\n2:…", size, total_lines, … }）');
  });

  it('首句仍超限 → 上限处回退到顶层分隔加「…」，括号配平不断开', () => {
    const d = '操作浏览器（CDP 直连）：open 打开页面、elements 取可交互元素索引（[n] 编号）、click 按 ref 点击、read 抽取正文、scroll 滚动、wait 等待、logs 查控制台/网络日志、response_body 取响应体、tabs 列标签页。';
    const s = deriveSummary(d);
    expect(s.length).toBeLessThanOrEqual(100);
    expect(s.endsWith('…')).toBe(true);
    const open = (s.match(/[（(\[]/g) ?? []).length;
    const close = (s.match(/[）)\]]/g) ?? []).length;
    expect(open).toBe(close);
    expect(s).toContain('操作浏览器（CDP 直连）');
  });

  it('引号内的句读不算切点；整段无顶层切点 → 上限硬截加「…」', () => {
    expect(deriveSummary('说 "注意。这里" 然后继续。' + '后面还有很多很多内容。'.repeat(12))).toBe('说 "注意。这里" 然后继续');
    const all = '（' + '很长的括号内容'.repeat(30) + '）';
    const s = deriveSummary(all);
    expect(s.length).toBeLessThanOrEqual(101);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('buildToolDocs / renderHelp（按需披露）', () => {
  it('索引与投影同一可见面（传入 defs 即可见面）、键序字典序；条目 = 名 + 摘要 + 全文', () => {
    const docs = buildToolDocs([READ, { name: 'a', description: 'A 工具' }]);
    expect(Object.keys(docs)).toEqual(['a', 'read']);
    expect(docs.a!.doc).toContain('A 工具');
    expect(docs.a!.summary).toBe('A 工具'); // 摘要 = resolveSummary 派生（与索引条目 / 注册 help 同口径）
    expect(docs.read!.doc).toContain('@param file_path - 文件路径');
  });

  it('renderHelp：已知名回全文；未知名回最近名建议（与 validateInvoke 同闸）', () => {
    const docs = buildToolDocs([READ]);
    expect(renderHelp(docs, 'read')).toBe(docs.read!.doc);
    expect(renderHelp(docs, 'raed')).toContain('最近名：read');
    expect(renderHelp(docs, 'foo')).toBe('未知工具：foo'); // 超阈值闸 = 裸名（不误导）
    expect(renderHelp({}, 'read')).toBe('未知工具：read（无可用工具）'); // 空面附提示
  });

  it('多名：数组按入参序以空行连接；超上限部分跳过点名', () => {
    const docs = buildToolDocs([READ, { name: 'a', description: 'A 工具' }, { name: 'b' }]);
    expect(renderHelp(docs, ['b', 'a'])).toBe([docs.b!.doc, docs.a!.doc].join('\n\n'));
    const many = renderHelp(docs, Array.from({ length: 10 }, () => 'a'));
    expect(many.match(/A 工具/g)).toHaveLength(8);
    expect(many).toContain('一次最多 8 个');
  });

  it('目录态：name 缺席 → 键集 = 可调集（字典序）+ 摘要；空表如实空', () => {
    const docs = buildToolDocs([READ, { name: 'a', description: 'A 工具描述。第二句。' }]);
    const catalog = renderHelp(docs);
    const lines = catalog.split('\n');
    expect(lines[0]).toBe('- a —— A 工具描述。第二句。');
    expect(lines[1]).toBe('- read —— 读取文本文件 带行号返回'); // 摘要派生（首句切分）而非全文首行
    expect(Object.keys(docs).sort().every((n) => catalog.includes(`- ${n}`))).toBe(true); // 同集：目录项 = 索引键
    expect(renderHelp({})).toContain('无可调工具');
  });

  // 契约 help：工具自定义用法面进全文——worker 内置 tools.help 与 tc-base
  // help 工具拿到同一份；索引面不受影响（常驻块不进 help 文本）
  it('toolDoc 追加契约 help() 文本（描述之后、@param 之前）；索引不含', () => {
    const withHelp: ProjectedToolDef = { ...READ, help: () => '示例：先 open 再 elements。\n踩坑：ref 一次性。' };
    const doc = buildToolDocs([withHelp]).read!.doc;
    expect(doc).toContain('示例：先 open 再 elements。');
    expect(doc).toContain('踩坑：ref 一次性。');
    expect(doc.indexOf('踩坑：ref 一次性。')).toBeLessThan(doc.indexOf('@param file_path'));
    expect(doc.indexOf('踩坑：ref 一次性。')).toBeGreaterThan(doc.indexOf(READ.description!));
    const idx = buildSdkProjection([withHelp]);
    expect(idx).not.toContain('踩坑：ref 一次性');
  });

  it('索引条目优先用 authored summary（与 tc-base 模型面同口径）', () => {
    const idx = buildSdkProjection([{ ...READ, description: '读取文本文件。很长的第二句不会被用', summary: '手写摘要' }]);
    expect(idx).toContain('/** 手写摘要 */');
    expect(idx).not.toContain('很长的第二句');
  });
});
