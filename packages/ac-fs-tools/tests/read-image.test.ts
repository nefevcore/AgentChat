// ============================================================
// ac-fs-tools：read_image（cr-1352）注入行为锁——多模态注入链路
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
  private root: string;
  constructor(ctx: Context, root: string) {
    super(ctx, 'workspace');
    this.root = root;
  }
  sandboxWorkdir(): string { return this.root; }
  agentWorkdir(): string { return this.root; }
  resolveFile(ref: string): string {
    const abs = path.resolve(this.root, ref);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('媒体引用越界（仅限工作区目录内）：' + ref);
    }
    return abs;
  }
}

type Injected = { message: { role: string; content: string; attachments?: unknown[] }; meta?: { injectSource?: string; label?: string } };

async function boot(root: string, injectDurableImpl?: (handle: string, message: Injected['message'], meta?: Injected['meta']) => boolean) {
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
  const wsFiber = ctx.plugin(class extends WorkspaceStub { constructor(c: Context) { super(c, root); } });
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

describe('read_image（cr-1352）', () => {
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
    expect(atts[0]!.ref).toContain('dot.png');
    expect(atts[0]!.mime).toBe('image/png');
    expect(atts[0]!.filename).toBe('dot.png'); // cr-1704：filename 随行（降级占位按名指认）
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

  it('cr-1468 超 8192px → 源头前置拒注入，错误带尺寸与处置建议', async () => {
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