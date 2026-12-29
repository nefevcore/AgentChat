// ============================================================
// ac-computer-use：computer 工具行行为锁（假宿主走真 fork/IPC）
//   · screenshot → 回执 + injectDurable 收到 png 附件（files/<id>/_tmp）
//   · 点动作坐标按「截图 → 屏幕」比例换算；输入动作缺省自动截屏注入
//   · 参数错误在触达执行器前收敛为可读错误
//   · risk 自评：读类 allow、输入动作 ask
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as computerRow from '../src/index.ts';

const HOST = path.resolve(import.meta.dirname, 'support/fake-host.mjs');

/** workspace 桩：Agent 专用空间 files/<id> + resolveFile（根内受理，越界抛错） */
class WorkspaceStub extends Service {
  private root: string;
  constructor(ctx: Context, root: string) {
    super(ctx, 'workspace');
    this.root = root;
  }
  agentWorkdir(id?: string): string { return path.join(this.root, 'files', id ?? 'shared'); }
  sandboxWorkdir(): string { return this.root; }
  resolveFile(ref: string): string {
    const abs = path.resolve(this.root, ref);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('媒体引用越界：' + ref);
    return abs;
  }
}

type Injected = {
  handle: string;
  message: { role: string; content: string; attachments?: unknown[] };
  meta?: { injectSource?: string; label?: string };
};

const booted: Array<{ fibers: Fiber[] }> = [];
const tmps: string[] = [];

async function boot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-computer-'));
  tmps.push(root);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [plugin, config] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [computerRow, { hostScript: HOST }],
  ] as Array<[unknown, unknown]>) {
    const fiber = ctx.plugin(plugin as never, config as never);
    await fiber;
    fibers.push(fiber);
  }
  const wsFiber = ctx.plugin(class extends WorkspaceStub {
    constructor(c: Context) { super(c, root); }
  });
  await wsFiber;
  fibers.push(wsFiber);
  booted.push({ fibers });
  const injected: Injected[] = [];
  const loopSvc = ctx.get('agentLoop') as unknown as { injectDurable: (h: string, m: Injected['message'], meta?: Injected['meta']) => boolean };
  loopSvc.injectDurable = (h, m, meta) => {
    injected.push({ handle: h, message: m, meta });
    return true;
  };
  return { ctx, root, injected };
}

type ExecResult = { ok: boolean; output?: Record<string, unknown>; error?: string };
function exec(ctx: Context, args: Record<string, unknown>): Promise<ExecResult> {
  return ctx.tools.execute({ name: 'computer', args, agentId: 'a1', conversationId: 'u~a1' }) as Promise<ExecResult>;
}

afterEach(async () => {
  delete process.env.FAKE_HOST_MODE;
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('computer 工具行', () => {
  it('screenshot → 回执 + png 附件注入（files/<id>/_tmp，injectSource:image）', async () => {
    const { ctx, root, injected } = await boot();
    const r = await exec(ctx, { action: 'screenshot' });
    expect(r.ok).toBe(true);
    // cr-2143：screen = 物理屏幕（假宿主 DPI 感知 → = input）；crop = 截图覆盖的物理区域 = 全屏；未裁切
    expect(r.output).toMatchObject({ action: 'screenshot', width: 1000, height: 500, screen: { width: 2000, height: 1000 }, crop: { width: 2000, height: 1000 }, cropped: false, injected: true });
    expect(injected).toHaveLength(1);
    const att = injected[0]!.message.attachments![0] as { kind: string; mime: string; ref: string; filename: string };
    expect(att.kind).toBe('image');
    expect(att.mime).toBe('image/jpeg');
    expect(att.ref.endsWith('.jpg')).toBe(true);
    expect(att.ref.startsWith(path.join(root, 'files', 'a1', '_tmp', 'computer-'))).toBe(true);
    expect(fs.existsSync(att.ref)).toBe(true);
    expect(injected[0]!.meta).toMatchObject({ injectSource: 'image' });
    expect(injected[0]!.message.content).toMatch(/1000×500/);
  });

  it('left_click：坐标按截图→屏幕 2× 换算；缺省自动截屏（第二次注入）', async () => {
    const { ctx, injected } = await boot();
    await exec(ctx, { action: 'screenshot' });
    const r = await exec(ctx, { action: 'left_click', coordinate: [100, 200] });
    expect(r.ok).toBe(true);
    expect(r.output).toMatchObject({ action: 'left_click', point: { x: 200, y: 400 }, screen: { width: 2000, height: 1000 } });
    expect((r.output!.screenshot as Record<string, unknown>).width).toBe(1000);
    expect(injected).toHaveLength(2);
    expect(injected[1]!.meta?.label).toMatch(/^已注入电脑截图 computer-/);
  });

  it('未截过屏按屏幕 1:1 换算；with_screenshot:false / mouse_move 不截屏', async () => {
    const { ctx, injected } = await boot();
    const r = await exec(ctx, { action: 'left_click', coordinate: [100, 200], with_screenshot: false });
    expect(r.ok).toBe(true);
    expect(r.output!.point).toEqual({ x: 100, y: 200 });
    expect(injected).toHaveLength(0);
    await exec(ctx, { action: 'mouse_move', coordinate: [1, 2] });
    expect(injected).toHaveLength(0);
  });

  it('参数错误在触达执行器前收敛：越界坐标 / 坏按键名 / 未知动作', async () => {
    const { ctx } = await boot();
    expect((await exec(ctx, { action: 'left_click', coordinate: [5000, 10] })).error).toMatch(/超出截图像素范围/);
    expect((await exec(ctx, { action: 'key', text: 'Volume_Up' })).error).toMatch(/不支持的按键名/);
    // action 是 schema enum——ac-tools 执行入口的形状校验先于工具体收敛（报错即文档）
    expect((await exec(ctx, { action: 'teleport' })).error).toMatch(/不在合法值集|未知 action/);
  });

  it('无活跃 run（无会话键）→ 注入报可读错误', async () => {
    const { ctx } = await boot();
    const r = (await ctx.tools.execute({ name: 'computer', args: { action: 'screenshot' } })) as ExecResult;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/无活跃 run/);
  });

  it('risk 自评：读类 allow、输入动作 ask；needPermission=true；schema 枚举含全部动作', async () => {
    const { ctx } = await boot();
    const def = ctx.tools.get('computer')!;
    expect(def.needPermission).toBe(true);
    expect(def.risk!({ action: 'screenshot' })).toBe('allow');
    expect(def.risk!({ action: 'cursor_position' })).toBe('allow');
    expect(def.risk!({ action: 'left_click' })).toBe('ask');
    expect(def.risk!({ action: 'type', text: 'x' })).toBe('ask');
    const props = (def.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.action!.enum).toEqual(expect.arrayContaining(['screenshot', 'left_click_drag', 'hold_key', 'wait']));
    // description 一句话意图参数在 schema——形状校验放行、照常执行（buildCommand 不透传）
    expect(props.description).toBeDefined();
    expect((await exec(ctx, { action: 'cursor_position', description: '看光标在哪' })).ok).toBe(true);
  });

  it('让路（cr-2187）：执行器回 reason → ok:false + paused + 让路后重截图注入；读类不受影响', async () => {
    process.env.FAKE_HOST_MODE = 'takeover';
    const { ctx, injected } = await boot();
    const r = await exec(ctx, { action: 'left_click', coordinate: [100, 200], with_screenshot: false });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/键鼠输入/);
    expect(r.output).toMatchObject({ action: 'left_click', paused: true, reason: 'input' });
    // 让路重截不受 with_screenshot:false 约束——模型必须看到新画面
    expect((r.output!.screenshot as { width: number }).width).toBe(1000);
    expect(injected).toHaveLength(1);
    expect(injected[0]!.message.content).toMatch(/让路重截/);
    expect((await exec(ctx, { action: 'cursor_position' })).ok).toBe(true);
    expect(injected).toHaveLength(1);
  });

  it('锁冲突（cr-2187）：reason locked → paused，画面未变不重截', async () => {
    process.env.FAKE_HOST_MODE = 'locked';
    const { ctx, injected } = await boot();
    const r = await exec(ctx, { action: 'type', text: 'hi' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/另一会话/);
    expect(r.output).toMatchObject({ action: 'type', paused: true, reason: 'locked' });
    expect(r.output!.screenshot).toBeUndefined();
    expect(injected).toHaveLength(0);
  });

  it('桌面锁持有者标签随输入动作下发（Agent/会话）', async () => {
    const { ctx } = await boot();
    const r = await exec(ctx, { action: 'left_click', coordinate: [1, 1], with_screenshot: false });
    expect((r.output!.echo as { holder: string }).holder).toBe('a1/u~a1');
  });
});
