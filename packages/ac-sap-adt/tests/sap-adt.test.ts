// ============================================================
// ac-sap-adt：demo（进程内 mock ADT）端到端 + 门禁标签断言
//
// 引擎行为（策略/OCC/$batch/调试器…）由源仓库的 290 项测试锁定，
// 这里只验证**宿主适配**：注册形状、ToolResult 归一、exec 垫片
// （工作区锚点）、fs 缝（快照落盘）、凭据缝、行 config 硬停。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as sapAdtRow from '../src/index.ts';
import { SapAdtFs } from '../src/engine.ts';

/** agentLoop 真 boot 脚手架（段注册制）：tools + llm + mock provider +
 * loop 行——sap-adt 段真注册，assemblePreview 直验（sections.test 同款）。 */
const loopRows = (): Array<unknown> => [
  toolsRow,
  llmRow,
  {
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      c.llm.register('mock', () => ({ stream: async function* () { yield { delta: 'ok', stopReason: 'stop' as const, usage: { prompt: 1, completion: 1 } }; } }), { models: ['mock-1'] });
    },
  },
  loopRow,
];

type ExecRes = { ok: boolean; output: any; error?: string };

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function exec(
  ctx: Context,
  name: string,
  args: Record<string, unknown> = {},
  agentId?: string,
): Promise<ExecRes> {
  return (await ctx.tools.execute({ name, args, ...(agentId ? { agentId } : {}) } as never)) as ExecRes;
}

async function boot(options: Record<string, unknown> = {}, dataRoot?: string) {
  if (dataRoot) process.env.AGENTCHAT_DATA_ROOT = dataRoot;
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    ...loopRows().map((r) => [r, undefined] as [unknown, unknown]),
    [sapAdtRow, { demo: true, demoPort: 0, ...options }],
  ];
  for (const [plugin, config] of rows as Array<[unknown, unknown]>) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(() => {
  delete process.env.AGENTCHAT_DATA_ROOT;
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) void fiber.dispose();
    }
  }
});

describe('ac-sap-adt 行装配', () => {
  it('注册全部 adt_* 工具（判据是行在不在集里，无能力标签门禁）', async () => {
    const { ctx } = await boot();
    expect(ctx.tools.has('adt_search')).toBe(true);
    expect(ctx.tools.has('adt_object_read')).toBe(true);
    expect(ctx.tools.has('adt_object_write')).toBe(true);
    const def = (ctx as any).tools.get('adt_search');
    expect(def?.name).toBe('adt_search'); // 无 requiredTags 声明
    // 参数 schema 是标准 JSON Schema（引擎 defineTool 已转换）
    expect(def?.parameters?.type).toBe('object');
    expect(def?.parameters?.required).toContain('query');
    // 工具目录规模（引擎 0.13 npm 发布版：37 = 33 专用 + 4 fs_ops 门面；
    // 0.13 内两轮整并：adt_dumps / adt_gateway_errors → adt_log_read、adt_transport_diff
    // → adt_transports{diff:true}、adt_element_info / adt_format → adt_object_read{part}。
    // 此前本地 dist-tarballs 制品是整并前清单（cr-2238 切 npm 后按发布版对齐）；
    // 注册面 ⊆ ac-plugin-core reserved.ts 占名名单——reserved-consistency 锁定（表内允许陈旧项）
    const adtNames = (ctx as any).tools.list().filter((d: { name: string }) => d.name.startsWith('adt_'));
    expect(adtNames.length).toBeGreaterThanOrEqual(37);
    // 新面逐一在场（数量断言挡不住「多了几个、少了那几个」）：整并后的承载工具 + 新参数面
    for (const name of ['adt_atc_exemption', 'adt_object_types', 'adt_quickfix', 'adt_transports', 'adt_log_read']) {
      expect(ctx.tools.has(name)).toBe(true);
    }
    expect((ctx as any).tools.get('adt_transports')?.parameters?.properties).toHaveProperty('diff');
    for (const retired of ['adt_transport_diff', 'adt_gateway_errors', 'adt_dumps']) {
      expect(ctx.tools.has(retired)).toBe(false); // 已整并，不再独立注册
    }
  });

  it('enabled: false 硬停 —— 不注册任何工具', async () => {
    const { ctx } = await boot({ enabled: false });
    expect(ctx.tools.has('adt_search')).toBe(false);
  });
});

describe('ac-sap-adt demo 端到端（进程内 mock ADT）', () => {
  it('adt_list_destinations → {ok, output} 归一，含 demo 目的地', async () => {
    const { ctx } = await boot();
    const res = await exec(ctx, 'adt_list_destinations');
    expect(res.ok).toBe(true);
    const names = (res.output.destinations as Array<{ name: string }>).map((d) => d.name);
    expect(names).toContain('demo');
  });

  it('adt_search → adt_object_read 闭环；快照经 fs 缝落盘到 <root>/sap-adt/', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-sap-adt-'));
    const { ctx } = await boot({}, root);
    const search = await exec(ctx, 'adt_search', { query: 'ZCL_DEMO' });
    expect(search.ok).toBe(true);
    expect(search.output.objects.length).toBeGreaterThan(0);
    expect(search.output.objects[0].objectName).toBe('ZCL_DEMO');

    const read = await exec(ctx, 'adt_object_read', { name: 'ZCL_DEMO', type: 'CLAS' });
    expect(read.ok).toBe(true);
    expect(String(read.output.source).toLowerCase()).toContain('class');
    expect(read.output.localCopy).toBeTruthy();
    const snap = join(root, 'sap-adt', String(read.output.localCopy));
    expect(existsSync(snap)).toBe(true);
    expect(readFileSync(snap, 'utf8')).toBe(read.output.source);
  });

  it('引擎策略拒绝路径透传为 {ok:false, error 含 [POLICY]}（调试器默认关）', async () => {
    const { ctx } = await boot();
    const res = await exec(ctx, 'adt_debug', { action: 'listen' });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('[POLICY]');
  });

  it('参数校验（引擎 defineTool）拒绝非法枚举并给出可读违规', async () => {
    const { ctx } = await boot();
    const res = await exec(ctx, 'adt_object_delete', { type: 'NOPE', name: 'X' });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain("unknown object type 'NOPE'");
  });

  it('adt_object_read 无 name 调用返回能力矩阵卡（门面路由装配完好）', async () => {
    const { ctx } = await boot();
    const res = await exec(ctx, 'adt_object_read');
    expect(res.ok).toBe(true);
    const text = JSON.stringify(res.output);
    expect(text).toContain('write');
    expect(text.toLowerCase()).toContain('matrix');
  });
});

describe('ac-sap-adt 宿主档案（host seam，core ≥ 0.7.1）', () => {
  it('destinations 落盘 <数据根>/.ac-sap-adt/，工具描述用 AgentChat 词汇（无 DSH 词汇）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-sap-adt-host-'));
    const { ctx } = await boot({}, root);
    const res = await exec(ctx, 'adt_create_destination', {
      name: 'dev',
      url: 'https://sap.example.com:44301',
      username: 'DEVUSER',
    });
    expect(res.ok).toBe(true);
    // 存储权威 = 注册表档案：文件直接挂数据根下的 .ac-sap-adt/
    const file = join(root, '.ac-sap-adt', 'destinations.yaml');
    expect(res.output.file).toBe(file);
    expect(existsSync(file)).toBe(true);
    // 描述/注释语境 = AgentChat（'.' 锚点模式：无路径段、无 .dsh-abap-adt）
    const def = (ctx as any).tools.get('adt_create_destination');
    expect(String(def.description)).toContain('destinations.yaml (in the session workspace anchor)');
    expect(String(def.description)).not.toContain('.dsh-abap-adt');
    expect(String(def.description)).not.toContain('./destinations.yaml');
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('.dsh');
    expect(raw).toContain('`sap-adt:`');
    // hint 引导到本宿主凭证存储（ac-credentials 未挂时仍是宿主词汇）
    expect(String(res.output.hint)).toContain('AgentChat encrypted credential store');
    // 快照/导出子树不受锚点影响：仍落 <数据根>/sap-adt/
    const read = await exec(ctx, 'adt_object_read', { name: 'ZCL_DEMO', type: 'CLAS' });
    expect(read.ok).toBe(true);
    expect(existsSync(join(root, 'sap-adt', String(read.output.localCopy)))).toBe(true);
  });

  it('per-Agent 隔离：锚点 = sandboxWorkdir（专用空间 files/<id>/.ac-sap-adt/），同名互不可见；宿主直调落数据根默认文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-sap-adt-iso-'));
    const { ctx } = await boot({}, root);
    // 假 workspace 服务：sandboxWorkdir 简化形态——有 agentId 即专用空间
    // files/<id>，无身份 undefined（回落数据根 .ac-sap-adt/）。真实装配里由
    // ac-workspace 提供同名方法——唯一事实源，与提示词 [工作目录] 同源。
    const off = ctx.provide('workspace', {
      sandboxWorkdir(agentId: string | undefined): string | undefined {
        return agentId ? join(root, 'files', agentId) : undefined;
      },
    });
    // 两个 Agent 各建同名目的地 dev，URL 不同
    const a1 = await exec(ctx, 'adt_create_destination', { name: 'dev', url: 'https://a1.example.com' }, 'abap_dev');
    const a2 = await exec(ctx, 'adt_create_destination', { name: 'dev', url: 'https://a2.example.com' }, 'abap_qa');
    expect(a1.ok).toBe(true);
    expect(a2.ok).toBe(true);
    // 各自落自己专用空间的 .ac-sap-adt/ 子目录
    const f1 = join(root, 'files', 'abap_dev', '.ac-sap-adt', 'destinations.yaml');
    const f2 = join(root, 'files', 'abap_qa', '.ac-sap-adt', 'destinations.yaml');
    expect(a1.output.file).toBe(f1);
    expect(a2.output.file).toBe(f2);
    expect(readFileSync(f1, 'utf8')).toContain('a1.example.com');
    expect(readFileSync(f2, 'utf8')).toContain('a2.example.com');
    expect(readFileSync(f1, 'utf8')).not.toContain('a2.example.com');
    // 宿主直调（无身份 → sandboxWorkdir undefined）→ 数据根默认文件，看不到 Agent 的
    const host = await exec(ctx, 'adt_create_destination', { name: 'host', url: 'https://host.example.com' });
    expect(host.ok).toBe(true);
    expect(host.output.file).toBe(join(root, '.ac-sap-adt', 'destinations.yaml'));
    const hostRaw = readFileSync(join(root, '.ac-sap-adt', 'destinations.yaml'), 'utf8');
    expect(hostRaw).toContain('host.example.com');
    expect(hostRaw).not.toContain('a1.example.com');
    off();
  });

  it('单一锚点形态：会话挂载工作区（single 预设）优先于 Agent 专用空间；各工作区互不可见', { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ac-sap-adt-ws-'));
    const { ctx } = await boot({}, root);
    // 假 workspace 服务：sandboxWorkdir 优先序 = 会话挂载工作区 > Agent 专用
    // 空间 > undefined（真实 ac-workspace 同名方法——唯一事实源）
    const wsIm = join(root, 'Project-120-IMPC');
    const wsDl = join(root, 'Local-20-Deloitte');
    const offWorkspace = ctx.provide('workspace', {
      root,
      sandboxWorkdir(agentId: string | undefined, conversationId?: string): string | undefined {
        if (conversationId === 'conv-impc') return wsIm;
        if (conversationId === 'conv-deloitte') return wsDl;
        return agentId ? join(root, 'files', agentId) : undefined;
      },
    });
    const inConv = (name: string, args: Record<string, unknown>, agentId: string, conversationId: string) =>
      ctx.tools.execute({ name, args, agentId, conversationId } as never) as Promise<ExecRes>;

    // IMPC 工作区会话：目的地落 <项目>/.ac-sap-adt/
    const im = await inConv('adt_create_destination', { name: 'impc-test', url: 'https://impc-test.example.com' }, '__abap_dev__', 'conv-impc');
    expect(im.ok).toBe(true);
    const imFile = join(wsIm, '.ac-sap-adt', 'destinations.yaml');
    expect(im.output.file).toBe(imFile);
    expect(readFileSync(imFile, 'utf8')).toContain('impc-test.example.com');

    // Deloitte 工作区会话：独立文件，互不可见
    const dl = await inConv('adt_create_destination', { name: 'deloitte-kic2', url: 'https://kic2.example.com' }, '__abap_dev__', 'conv-deloitte');
    expect(dl.ok).toBe(true);
    expect(dl.output.file).toBe(join(wsDl, '.ac-sap-adt', 'destinations.yaml'));
    const imList = await inConv('adt_list_destinations', {}, '__abap_dev__', 'conv-impc');
    const imNames = (imList.output.destinations as Array<{ name: string }>).map((d) => d.name);
    expect(imNames).toContain('impc-test');
    expect(imNames).not.toContain('deloitte-kic2');
    const dlList = await inConv('adt_list_destinations', {}, '__abap_dev__', 'conv-deloitte');
    const dlNames = (dlList.output.destinations as Array<{ name: string }>).map((d) => d.name);
    expect(dlNames).toContain('deloitte-kic2');
    expect(dlNames).not.toContain('impc-test');

    // 同一 Agent 无会话工作区 → 专用空间 files/<id>/.ac-sap-adt/
    const plain = await exec(ctx, 'adt_create_destination', { name: 'plain', url: 'https://plain.example.com' }, '__abap_dev__');
    expect(plain.output.file).toBe(join(root, 'files', '__abap_dev__', '.ac-sap-adt', 'destinations.yaml'));
    // 单一锚点：.ac-sap-adt/agents/ 子树不创建
    expect(existsSync(join(root, '.ac-sap-adt', 'agents'))).toBe(false);
    offWorkspace();
  });
});

describe('SapAdtFs 路径守卫：别名词形（大小写/junction·symlink）不误判逃逸；子树外照拒', () => {
  it('resolve：同子树文件的别名词形放行；子树外与 ../ 逃逸照拒', async ({ skip }) => {
    const base = mkdtempSync(join(tmpdir(), 'ac-adt-fs-'));
    const alias = join(tmpdir(), `ac-adt-alias-${Date.now().toString(36)}`);
    try {
      mkdirSync(join(base, 'src'), { recursive: true });
      writeFileSync(join(base, 'src', 'x.zabap'), 'WRITE x.');
      const adtFs = new SapAdtFs(base);
      // 相对形态（常规）锚定子树
      expect((await adtFs.resolve('src/x.zabap')).targetKey).toBe(join(base, 'src', 'x.zabap'));
      // 别名：兄弟 symlink/junction 指进子树（词法失配、身份回退放行）
      try {
        symlinkSync(base, alias, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        skip('当前环境不支持 symlink/junction');
        return;
      }
      expect((await adtFs.resolve(join(alias, 'src', 'x.zabap'))).targetKey).toBe(join(alias, 'src', 'x.zabap'));
      // win32：同一子树文件的大小写变体（模型手写绝对路径常见词形）
      if (process.platform === 'win32') {
        const upper = join(base.toUpperCase(), 'src', 'x.zabap');
        expect((await adtFs.resolve(upper)).targetKey).toBe(upper);
      }
      // 子树外照拒（词法 + 身份双通道都不在子树内）
      await expect(adtFs.resolve(join(tmpdir(), 'outside.zabap'))).rejects.toThrow(/escapes/);
      await expect(adtFs.resolve('../escape.zabap')).rejects.toThrow(/escapes/);
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(alias, { recursive: true, force: true });
    }
  });
});

describe('ac-sap-adt 使用规约段（sap-adt-guide@500）', () => {
  /** 组装预览（真注册面——段贡献经 assemblePreview 求值，与 run() 入口同源） */
  const guideOf = (ctx: Context, request: Record<string, unknown>): string | undefined =>
    ctx.agentLoop.assemblePreview({ model: 'm', messages: [], ...request } as never);

  it('生效工具集含 adt_* → 注入 <sap-adt-tools> 规约块（system 前缀保留）', async () => {
    const { ctx } = await boot();
    const system = guideOf(ctx, { tools: ['adt_search', 'read'], system: '你是 ABAP 助手' });
    expect(system).toContain('你是 ABAP 助手');
    expect(system).toContain('<sap-adt-tools>');
    expect(system).toContain('[ADT 使用规约]');
    // 核心规约在块内：建请求先问 + 复用传输请求
    expect(system).toContain('不得自建');
    expect(system).toContain('modifiable');
  });

  it('tools 未声明 → 回落全目录（demo boot 含 adt_*）→ 注入；无 adt 前缀的工具集不注入', async () => {
    const { ctx } = await boot();
    expect(guideOf(ctx, {})).toContain('<sap-adt-tools>');
    // ENV_PLATFORM 静态段随 agent-loop 恒在——「不注入」按 <sap-adt-tools> 缺席断言
    expect(guideOf(ctx, { tools: ['read', 'write'] })).not.toContain('<sap-adt-tools>');
  });

  it('硬停（enabled:false，目录无 adt_*）→ 缺省回落目录不含 adt → 不注入', async () => {
    const { ctx } = await boot({ enabled: false });
    expect(guideOf(ctx, {})).not.toContain('<sap-adt-tools>');
    expect(guideOf(ctx, { tools: ['read'] })).not.toContain('<sap-adt-tools>');
  });
});