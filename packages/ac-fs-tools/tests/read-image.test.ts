// ============================================================
// ac-fs-tools：read_image注入行为锁——多模态注入链路
//   · 图片域白名单 + 存在性校验；非图片/不存在 → 错误清单
//   · 成功 → 轻量回执（status:injected）+ injectDurable 收到
//     attachments 引用消息（role=user + injectSource:image）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as fsToolsRow from 'ac-fs-tools';

const tmps: string[] = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-ri-'));
  tmps.push(dir);
  return dir;
}

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

/** workspace 桩：root 解析 + resolveFile（根内受理，越界抛错——同 shims 语义） */
class WorkspaceStub extends Service {
  private rootDir: string;
  private withRoot: boolean;
  constructor(ctx: Context, root: string, withRoot = true) {
    super(ctx, 'workspace');
    this.rootDir = root;
    this.withRoot = withRoot;
  }
  /** 数据根（WorkspaceShim.root 同形）——缺席 = read_image 快照不可得 */
  get root(): string | undefined { return this.withRoot ? this.rootDir : undefined; }
  sandboxWorkdir(): string { return this.rootDir; }
  agentWorkdir(): string { return this.rootDir; }
  resolveFile(ref: string): string {
    const abs = path.resolve(this.rootDir, ref);
    const rel = path.relative(this.rootDir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('媒体引用越界（仅限工作区目录内）：' + ref);
    }
    return abs;
  }
}

type Injected = { message: { role: string; content: string; attachments?: unknown[] }; meta?: { injectSource?: string; label?: string } };

async function boot(root: string, opts: { withRoot?: boolean } = {}) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [fsToolsRow, { workdir: root }],
  ];
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config as any);
    await fiber; fibers.push(fiber);
  }
  const wsFiber = ctx.plugin(class extends WorkspaceStub { constructor(c: Context) { super(c, root, opts.withRoot !== false); } });
  await wsFiber; fibers.push(wsFiber);
  booted.push({ ctx, fibers });
  return { ctx };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('read_image', () => {
  it('合法图片 → 回执 injected + injectDurable 收到带 attachments 的 user 消息', async () => {
    const root = tmpRoot();
    // 1x1 PNG（最小合法图）
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(root, 'dot.png'), png);
    const captured: Injected[] = [];
    const loop = null;
    const { ctx } = await boot(root);
    // 拦截 injectDurable：真 loop 服务的 handle 需要 run——直接 monkeypatch
    const loopSvc = ctx.get('agentLoop') as { injectDurable: (h: string, m: Injected['message'], meta?: Injected['meta']) => boolean };
    const orig = loopSvc.injectDurable.bind(loopSvc);
    (loopSvc as Record<string, unknown>).injectDurable = (h: string, m: Injected['message'], meta?: Injected['meta']) => {
      captured.push({ message: m, meta });
      return true;
    };
    const r = await ctx.tools.execute({ name: 'read_image', args: { path: 'dot.png' }, agentId: 'a1', conversationId: 'u~a1' } as never) as { ok: boolean; output?: any; error?: string };
    expect(r.ok, r.error).toBe(true);
    expect(r.output?.status).toBe('injected');
    expect(r.output?.injected).toBe(1);
    expect(r.output?.images?.[0]?.mime).toBe('image/png');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.message.role).toBe('user');
    expect(captured[0]!.message.content).toContain('dot.png');
    const atts = captured[0]!.message.attachments as Array<{ kind: string; ref: string; mime: string; filename?: string }>;
    expect(atts).toHaveLength(1);
    expect(atts[0]!.kind).toBe('image');
    // 注入即快照（cr-2121）：ref = 数据根相对的内容寻址副本，filename 保留原名
    expect(atts[0]!.ref).toMatch(/^files\/a1\/_tmp\/[0-9a-f]{12}\.png$/);
    expect(fs.readFileSync(path.join(root, atts[0]!.ref))).toEqual(png);
    expect(atts[0]!.mime).toBe('image/png');
    expect(atts[0]!.filename).toBe('dot.png'); // filename 随行（降级占位按名指认）
    expect(captured[0]!.meta?.injectSource).toBe('image');
    void orig;
    void loop;
  });

  it('多图 paths + 部分失败（非图片扩展名）→ injected 计数 + skipped 清单', async () => {
    const root = tmpRoot();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(root, 'a.png'), png);
    fs.writeFileSync(path.join(root, 'b.jpg'), png);
    fs.writeFileSync(path.join(root, 'c.txt'), 'not image');
    const { ctx } = await boot(root);
    const loopSvc = ctx.get('agentLoop') as { injectDurable: unknown };
    (loopSvc as Record<string, unknown>).injectDurable = () => true;
    const r = await ctx.tools.execute({ name: 'read_image', args: { paths: ['a.png', 'b.jpg', 'c.txt'] }, agentId: 'a1', conversationId: 'u~a1' } as never) as { ok: boolean; output?: any; error?: string };
    expect(r.ok, r.error).toBe(true);
    expect(r.output?.injected).toBe(2);
    expect(r.output?.skipped).toHaveLength(1);
    expect(String(r.output?.skipped?.[0])).toContain('不支持的图片格式');
  });

  it('不存在文件 / 全部失败 → ok=false 错误清单', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await ctx.tools.execute({ name: 'read_image', args: { path: 'missing.png' }, agentId: 'a1', conversationId: 'u~a1' } as never) as { ok: boolean; error?: string };
    expect(r.ok).toBe(false);
    expect(r.error).toContain('文件不存在');
  });

  it('超 8192px → 源头前置拒注入，错误带尺寸与处置建议', async () => {
    const root = tmpRoot();
    // 24 字节合法 PNG 头（IHDR 声明 9000×20000）——注入前只判头，不解码
    const tall = Buffer.alloc(24);
    tall.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    tall.writeUInt32BE(9000, 16);
    tall.writeUInt32BE(20000, 20);
    fs.writeFileSync(path.join(root, 'tall.png'), tall);
    // 对照：同头 800×600 正常注入
    const normal = Buffer.from(tall);
    normal.writeUInt32BE(800, 16);
    normal.writeUInt32BE(600, 20);
    fs.writeFileSync(path.join(root, 'ok.png'), normal);
    const captured: unknown[] = [];
    const { ctx } = await boot(root);
    const loopSvc = ctx.get('agentLoop') as { injectDurable: unknown };
    (loopSvc as Record<string, unknown>).injectDurable = (_h: string, m: unknown) => { captured.push(m); return true; };
    const r = await ctx.tools.execute({ name: 'read_image', args: { paths: ['tall.png', 'ok.png'] }, agentId: 'a1', conversationId: 'u~a1' } as never) as { ok: boolean; output?: any; error?: string };
    expect(r.ok, r.error).toBe(true);
    expect(r.output?.injected).toBe(1); // 只注入 ok.png
    expect(captured).toHaveLength(1); // 超限图根本没进注入通道
    const skipped = String(r.output?.skipped?.[0] ?? '');
    expect(skipped).toContain('9000×20000');
    expect(skipped).toContain('8192');
    expect(skipped).toContain('缩小或分段');
  });

  it('注入即快照：源文件覆写后已注入的 ref 字节不变；重新 read_image 得到新副本，同内容幂等', async () => {
    const root = tmpRoot();
    const pngA = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const pngB = Buffer.from(pngA);
    pngB[pngB.length - 1] ^= 0x01; // 同尺寸、不同字节（模拟测试脚本重生成的截图）
    fs.writeFileSync(path.join(root, 'shot.png'), pngA);
    const captured: Injected[] = [];
    const { ctx } = await boot(root);
    const loopSvc = ctx.get('agentLoop') as { injectDurable: unknown };
    (loopSvc as Record<string, unknown>).injectDurable = (_h: string, m: Injected['message']) => { captured.push({ message: m }); return true; };
    const call = () => ctx.tools.execute({ name: 'read_image', args: { path: 'shot.png' }, agentId: 'a1', conversationId: 'u~a1' } as never) as Promise<{ ok: boolean; error?: string }>;
    const refOf = (i: number) => (captured[i]!.message.attachments as Array<{ ref: string }>)[0]!.ref;
    expect((await call()).ok).toBe(true);
    const refA = refOf(0);
    // 源截图被覆写：历史快照字节不变（provider 前缀缓存与模型所见历史都稳定）
    fs.writeFileSync(path.join(root, 'shot.png'), pngB);
    expect(fs.readFileSync(path.join(root, refA))).toEqual(pngA);
    expect((await call()).ok).toBe(true);
    const refB = refOf(1);
    expect(refB).not.toBe(refA);
    expect(fs.readFileSync(path.join(root, refB))).toEqual(pngB);
    expect(fs.readFileSync(path.join(root, refA))).toEqual(pngA); // 旧快照仍在
    // 同内容幂等：内容寻址同名，不重复落盘
    expect((await call()).ok).toBe(true);
    expect(refOf(2)).toBe(refB);
    expect(fs.readdirSync(path.join(root, 'files', 'a1', '_tmp'))).toHaveLength(2);
  });

  it('workspace 无数据根（root 缺席）→ 快照不可得，ref 回落源路径（旧行为）', async () => {
    const root = tmpRoot();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(root, 'dot.png'), png);
    const captured: Injected[] = [];
    const { ctx } = await boot(root, { withRoot: false });
    const loopSvc = ctx.get('agentLoop') as { injectDurable: unknown };
    (loopSvc as Record<string, unknown>).injectDurable = (_h: string, m: Injected['message']) => { captured.push({ message: m }); return true; };
    const r = await ctx.tools.execute({ name: 'read_image', args: { path: 'dot.png' }, agentId: 'a1', conversationId: 'u~a1' } as never) as { ok: boolean; error?: string };
    expect(r.ok, r.error).toBe(true);
    const atts = captured[0]!.message.attachments as Array<{ ref: string }>;
    expect(path.resolve(atts[0]!.ref)).toBe(path.resolve(root, 'dot.png'));
  });

  it('无 run 地址（agentId 缺席）→ 明确错误（注入需要 run 上下文）', async () => {
    const root = tmpRoot();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(root, 'x.png'), png);
    const { ctx } = await boot(root);
    const r = await ctx.tools.execute({ name: 'read_image', args: { path: 'x.png' } } as never) as { ok: boolean; error?: string };
    // workspace 桩的 resolveFile 受理（无 run 地址判定先于注入）——错误应指向 run 上下文
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/run|agentLoop|活跃/);
  });
});

// ---- GUIDELINES_FS 图片内嵌指引（cr-2196）----
// 根因实拍：旧文「裸相对不识别」+ 复制目标只给数据根相对形 → 模型把 browser
// 截图搬进 _tmp 时凭记忆拼绝对路径（拼错数据根建影子目录 / 没搬 / 引用名不符）。
describe('GUIDELINES_FS 图片内嵌指引', () => {
  const FULL = { agent: 'neko', tools: ['read', 'write', 'edit'] };
  async function sectionText(req: unknown): Promise<string> {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const section = (ctx.get('agentLoop') as any).promptSections.get('GUIDELINES_FS');
    return section.text(req) as string;
  }

  it('数据根内图片直接引用不复制：裸相对 screenshots/ 形明示可渲染（cr-2170 事实）', async () => {
    const text = await sectionText(FULL);
    expect(text).toContain('不要为内嵌复制文件');
    expect(text).toContain('screenshots/x.png');
    expect(text).not.toContain('裸相对路径不识别');
  });

  it('复制目标 = 可照抄的环境变量表达式（AGENTCHAT_DATA_ROOT），不含任何本机 / 数据根路径（cr-2197 运营者裁决）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const section = (ctx.get('agentLoop') as any).promptSections.get('GUIDELINES_FS');
    const text = section.text(FULL) as string;
    expect(text).toContain('$env:AGENTCHAT_DATA_ROOT/files/neko/_tmp/');
    expect(text).toContain('$AGENTCHAT_DATA_ROOT/files/neko/_tmp/');
    expect(text).toContain('照抄');
    expect(text).toContain('files/neko/_tmp/<文件名>');
    expect(text).not.toContain('<本 Agent>');
    // 不泄露：数据根路径 / 盘符形绝对路径一律不进 prompt
    expect(text).not.toContain(root);
    expect(text).not.toContain(path.resolve(root).replace(/\\/g, '/'));
    expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
  });

  it('数据根缺席（workspace.root undefined）：文本不变——变量表达式不依赖数据根在场，不吐 undefined', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root, { withRoot: false });
    const section = (ctx.get('agentLoop') as any).promptSections.get('GUIDELINES_FS');
    const text = section.text(FULL) as string;
    expect(text).toContain('$env:AGENTCHAT_DATA_ROOT/files/neko/_tmp/');
    expect(text).not.toContain('undefined');
  });

  it('agentId 缺席：同样回落相对形（不拼 files/undefined）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const section = (ctx.get('agentLoop') as any).promptSections.get('GUIDELINES_FS');
    const text = section.text({ agent: undefined, tools: ['read', 'write', 'edit'] }) as string;
    expect(text).toContain('<本 Agent>');
    expect(text).not.toContain('undefined');
  });

  it('门控不变：缺 write → 空串', async () => {
    expect(await sectionText({ agent: 'neko', tools: ['read'] })).toBe('');
  });
});