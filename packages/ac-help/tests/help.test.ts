
// ============================================================
// ac-help 测试：cr-1819 按需披露——help 工具三形态；cr-1934 归位能力行
// · owner = ac-help（ac-tools 回归纯注册中心，零工具面）
// · 可见性 = discover tc-base only（cr-1930 入口解耦后条件门控可挂 discover）
// · 可见面 = call.face（不泄露被收窄 / 模式入口工具）；缺席 = 注册面减 modeEntry
// · 双 help 同集不变量：注册 help 描述集 = call.face；SDK help 描述集 = 索引条目集
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as helpRow from '../src/index';
import { buildHelpIndex, formatHelp, formatHelpDirectory, renderToolHelp } from 'ac-tool-disclosure';
import { buildSdkProjection, buildToolDocs, renderHelp, toolDoc } from 'ac-run-code-core';

const booted: { ctx: Context; fibers: Fiber[] }[] = [];

async function boot() {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, helpRow]) {
    const f = ctx.plugin(row as never, undefined as never);
    await f;
    fibers.push(f);
  }
  booted.push({ ctx, fibers });
  return ctx;
}

const ECHO = {
  name: 'echo',
  description: '回显文本。第二句起是用法细节——模型常驻面只留首句，全文经 help 取；fill 决定是否在两侧补空格；多行文本原样返回不做归一；空串合法但不等于缺参；这些细节合起来超过摘要上限，派生摘要应切回首句。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本；多行原样返回' },
      fill: { type: 'boolean', description: '是否补空格' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  help: () => '示例：echo({ text: "hi" })\n踩坑：text 为空串也合法（不等于缺参）。',
  execute: (args: Record<string, unknown>) => ({ ok: true, output: String(args.text ?? '') }),
};

const MODE_ENTRY = {
  name: 'run_code_like',
  description: '模式入口工具',
  modeEntry: 'tc-programmatic', // cr-1930：入口身份经显式标记，与 discover 无关
  discover: () => true,
  execute: () => ({ ok: true }),
};

describe('cr-1819 help 工具', () => {
  it('能力行注册：owner = ac-help；ac-tools 单行树零工具面', async () => {
    const ctx = await boot();
    const own = ctx.tools.getWithOwner('help');
    expect(own?.owner).toBe('ac-help');
    expect(ctx.tools.listWithOwner().map((t) => t.name)).toEqual(['help']);
    // 骨架零工具面：只装 ac-tools 时注册面为空
    const bare = new Context();
    const f = bare.plugin(toolsRow as never, undefined as never);
    await f;
    try {
      expect((bare.get('tools') as { list(): unknown[] }).list()).toEqual([]);
    } finally { await f.dispose(); }
  });

  it('目录态（无参）：无 face = 注册面减模式入口；摘要与模型面同派生口径', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const r = await ctx.tools.execute({ name: 'help', args: {} });
    expect(r.ok).toBe(true);
    const out = r.output as { count: number; tools: Array<{ name: string; summary: string }> };
    expect(out.tools.map((t) => t.name)).toEqual(['echo', 'help']); // 字典序；模式入口排除
    expect(out.tools[0].summary).toBe('回显文本');
    expect(out.tools[1].summary).toMatch(/按需取指定工具/);
  });

  it('全文态（names）：description 全文 + 参数表（★ / 类型 / 描述全文）+ 契约 help()；face 收窄不泄露', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const r = await ctx.tools.execute({ name: 'help', args: { names: ['echo'] }, face: ['echo'] });
    expect(r.ok).toBe(true);
    const docs = (r.output as { docs: string }).docs;
    expect(docs).toContain('## echo');
    expect(docs).toContain('回显文本。第二句起是用法细节');
    expect(docs).toContain('派生摘要应切回首句');
    expect(docs).toContain('- text★: string —— 要回显的文本；多行原样返回');
    expect(docs).toContain('- fill: boolean —— 是否补空格');
    expect(docs).toContain('示例：echo({ text: "hi" })');
    // face 只含 echo：模式入口工具即便注册在面也不可取
    const r2 = await ctx.tools.execute({ name: 'help', args: { names: ['run_code_like'] }, face: ['echo'] });
    expect(r2.ok).toBe(false);
    expect(JSON.stringify(r2.output)).toContain('unknown');
    // 无 face 时注册面减模式入口：同样不给
    const r3 = await ctx.tools.execute({ name: 'help', args: { names: ['run_code_like'] } });
    expect(r3.ok).toBe(false);
  });

  it('cr-1951：延迟面进可见面——不在 face 但在 call.deferred 的载体：目录态列得出、全文取得到；两面都不在仍未知', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    const DIGEST = { name: 'session_digest', description: '归档整理轮提交载体。', parameters: { type: 'object', properties: { text: { type: 'string', description: '总结全文' } }, required: ['text'] }, execute: () => ({ ok: true }) };
    ctx.tools.register(DIGEST);
    // 目录态：face ∪ deferred（字典序）
    const dir = await ctx.tools.execute({ name: 'help', args: {}, face: ['echo'], deferred: ['session_digest'] });
    expect((dir.output as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(['echo', 'session_digest']);
    // 全文态：延迟面载体可取
    const doc = await ctx.tools.execute({ name: 'help', args: { names: ['session_digest'] }, face: ['echo'], deferred: ['session_digest'] });
    expect(doc.ok).toBe(true);
    expect((doc.output as { docs: string }).docs).toContain('## session_digest');
    // 两面都不在：仍未知（face 收窄不泄露的既有语义不变）
    const unk = await ctx.tools.execute({ name: 'help', args: { names: ['session_digest'] }, face: ['echo'] });
    expect(unk.ok).toBe(false);
  });

  it('未知名：最近名建议（同 validateInvoke 闸）；超量部分 skipped', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    const r = await ctx.tools.execute({ name: 'help', args: { names: ['ecoh'] } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.output)).toContain('最近名：echo');
    const many = Array.from({ length: 10 }, () => 'echo');
    const r2 = await ctx.tools.execute({ name: 'help', args: { names: many } });
    const out = r2.output as { skipped: string[]; docs: string };
    expect(out.skipped).toHaveLength(2);
    expect(out.docs.match(/## echo/g)).toHaveLength(8);
  });
});

describe('cr-1934 归位能力行 + 双 help 同集不变量', () => {
  it('owner = ac-help；discover 挂 tc-base（不再靠硬编码名单隐藏）；tc-programmatic 下不可见', async () => {
    const ctx = await boot();
    const own = ctx.tools.getWithOwner('help');
    expect(own?.owner).toBe('ac-help');
    expect(typeof own?.discover).toBe('function');
    expect(own!.discover!({ toolMode: 'tc-base' })).toBe(true);
    expect(own!.discover!({ toolMode: 'tc-programmatic' })).toBe(false); // SDK 内置 tools.help 覆盖
    expect(own!.discover!({ toolMode: 'tc-none' })).toBe(false);
    expect(own?.modeEntry).toBeUndefined(); // 是槽不是入口
  });

  it('两种 help 描述的集合 = 该模式下模型可调集：注册 help 目录态名集 = call.face；SDK help 候选集 = 索引条目集', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const all = ctx.tools.list();
    // tc-base：面 = 注册面减入口（helpFace 与 discoverTools 同口径）
    const faceNames = all.filter((d) => d.modeEntry === undefined).map((d) => d.name).sort();
    const r = await ctx.tools.execute({ name: 'help', args: {}, face: faceNames });
    expect((r.output as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(faceNames);
    // tc-programmatic：SDK 索引条目集 = 投影可见面（入口 + 剔除外）；worker 内置 help 候选 = 同一集合
    const projectionFace = all.filter((d) => d.name !== 'help');
    const sdk = buildSdkProjection(projectionFace);
    const docs = buildToolDocs(projectionFace); // HelpIndex——键集 = worker 内置 tools.help 候选集
    // 不变量：每个 help 候选在 SDK 索引里恰有一个条目（摘要 + 签名）；索引无 help 之外的孤儿条目
    const docNames = Object.keys(docs).sort();
    // 只看 tools 成员区（declare const tools: { … }; 之间）——console / lib 成员区同形
    const toolsBlock = sdk.slice(sdk.indexOf('declare const tools: {'), sdk.indexOf('declare const console:'));
    const entryLines = toolsBlock.split('\n').filter((l) => /^  [a-z_]+\(/.test(l) && !/^  help\(/.test(l)); // help 内置成员（签名随 cr-1980 可变）不是条目
    expect(docNames.length).toBeGreaterThan(0);
    for (const n of docNames) expect(entryLines.filter((l) => l.startsWith(`  ${n}(`))).toHaveLength(1);
    expect(entryLines).toHaveLength(docNames.length);
    // 索引条目里没有 help（SDK 内置 tools.help 是成员，不是工具条目）
    expect(docs.help).toBeUndefined();
    expect(sdk).toContain('help(name?: string | string[]): string;');
  });

  // cr-1980 两入口并源：入口逻辑（目录 / 查找 / 上限 / 最近名 / 拼接）单源于 ac-tool-disclosure，
  // 两入口只差面解析与全文渲染器。同面同参 → 注册 help 的 docs 字段 = SDK 字符串
  // 在同一渲染器下的 docs 段；unknown / skipped 的文案与上限同源。
  it('cr-1980 同面同参 docs 段字节一致：注册 help（renderToolHelp）≡ SDK renderHelp 注同一渲染器', async () => {
    const ctx = await boot();
    ctx.tools.register(ECHO);
    ctx.tools.register(MODE_ENTRY);
    const DIGEST = { name: 'session_digest', description: '归档整理轮提交载体。', parameters: { type: 'object', properties: { text: { type: 'string', description: '总结全文' } }, required: ['text'] }, execute: () => ({ ok: true }) };
    ctx.tools.register(DIGEST);
    const all = ctx.tools.list();
    const face = helpRow.helpFace({ face: ['echo', 'session_digest'] }, all);
    const sdkIndex = buildToolDocs(face); // SDK 侧以 toolDoc 渲染
    const regIndex = buildHelpIndex(face, renderToolHelp);
    const reg = await ctx.tools.execute({ name: 'help', args: { names: ['session_digest', 'echo'] }, face: ['echo', 'session_digest'] });
    const regDocs = (reg.output as { docs: string }).docs;
    // 主断言：SDK 入口（renderHelp = formatHelp ∘ helpLookup）以注册面索引运行 → 与注册 help 的
    // docs 字段字节一致（按入参序、空行连接）
    expect(renderHelp(regIndex, ['session_digest', 'echo'])).toBe(regDocs);
    expect(regDocs.startsWith('## session_digest')).toBe(true);
    // 各自原生渲染器：同一名的全文 = 该面渲染器输出（入口只查表不改写）
    const echo = face.find((d) => d.name === 'echo')!;
    expect(renderHelp(sdkIndex, 'echo')).toBe(toolDoc(echo));
    expect(renderHelp(regIndex, 'echo')).toBe(renderToolHelp(echo));
    // 未知名 / 超上限：两入口同文案同上限
    const regUnk = await ctx.tools.execute({ name: 'help', args: { names: ['ecoh', ...Array.from({ length: 10 }, () => 'echo')] }, face: ['echo', 'session_digest'] });
    const unkOut = regUnk.output as { docs: string; unknown: string[]; skipped: string[] };
    const sdkUnk = formatHelp(regIndex, ['ecoh', ...Array.from({ length: 10 }, () => 'echo')]);
    expect(sdkUnk).toContain(`未知工具：${unkOut.unknown[0]}`);
    expect(unkOut.unknown).toEqual(['ecoh（最近名：echo）']);
    expect(unkOut.skipped).toHaveLength(3); // 11 项 − 上限 8
    expect(sdkUnk).toContain('一次最多 8 个');
    // 目录态：注册 help 的名 + 摘要 = SDK 目录态每行
    const regDir = await ctx.tools.execute({ name: 'help', args: {}, face: ['echo', 'session_digest'] });
    const dir = regDir.output as { count: number; tools: Array<{ name: string; summary: string }> };
    expect(formatHelpDirectory(regIndex)).toBe(dir.tools.map((t) => `- ${t.name} —— ${t.summary}`).join('\n'));
  });
});
