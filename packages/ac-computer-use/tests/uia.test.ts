// ============================================================
// ac-computer-use：UIA 动作族行为锁
//   · uia-actions：坐标折算（物理 → 截图）/ 格式化 / 参数校验
//   · UiaClient：行协议握手 / 配对 / 崩溃自愈 / 后端不可用 / 平台门控
//   · 工具行：仅 win32 注册 / ui_read 折算到截图坐标系 / ui_invoke 缺省自动截屏 / risk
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
import { UiaClient, UIA_UNSUPPORTED } from '../src/uia.ts';
import {
  formatNode, formatReadResult, formatTarget,
  normalizeReadArgs, normalizeFindArgs, normalizeSetValueArgs, normalizeExpandArgs, UiaError,
  type UiaReadResult, type UiaNode,
} from '../src/uia-actions.ts';
import { physicalToImageRect, centerOf, makeFrame } from '../src/frame.ts';

const FAKE_UIA = path.resolve(import.meta.dirname, 'support/fake-uia-host.mjs');
const FAKE_ROBOT = path.resolve(import.meta.dirname, 'support/fake-host.mjs');

describe('uia-actions：坐标折算（物理 → 截图）', () => {
  const frame = makeFrame({ physical: { width: 2560, height: 1440 }, input: { width: 2560, height: 1440 }, image: { width: 1707, height: 960 } });
  it('按轴比例四舍五入；空矩形原样 null；中心点', () => {
    const r = physicalToImageRect({ x: 2560, y: 1440, w: 2560, h: 1440 }, frame)!;
    expect(r.x).toBe(1707);
    expect(r.y).toBe(960);
    expect(r.w).toBe(1707);
    expect(r.h).toBe(960);
    expect(physicalToImageRect({ x: 1280, y: 720, w: 256, h: 144 }, frame)).toEqual({ x: 854, y: 480, w: 171, h: 96 });
    expect(physicalToImageRect(null, frame)).toBeNull();
    expect(centerOf({ x: 100, y: 200, w: 80, h: 40 })).toEqual({ x: 140, y: 220 });
  });
  it('截图被缩到 1000×500 时同样按比例（与 left_click coordinate 互通）', () => {
    const f2 = makeFrame({ physical: { width: 2560, height: 1440 }, input: { width: 2560, height: 1440 }, image: { width: 1000, height: 500 } });
    expect(physicalToImageRect({ x: 2560, y: 1440, w: 1280, h: 720 }, f2)).toEqual({ x: 1000, y: 500, w: 500, h: 250 });
  });
});

describe('uia-actions：参数校验', () => {
  it('read：缺省 maxNodes；types 逗号串拆分；非法 maxNodes / maxDepth 拒', () => {
    expect(normalizeReadArgs({})).toEqual({ maxNodes: 200 });
    expect(normalizeReadArgs({ types: 'Button,Edit', maxDepth: 3, childrenOnly: true, includeOffscreen: true, hwnd: 12 }))
      .toEqual({ hwnd: 12, maxNodes: 200, maxDepth: 3, types: ['Button', 'Edit'], childrenOnly: true, includeOffscreen: true });
    expect(() => normalizeReadArgs({ maxNodes: 0 })).toThrow(UiaError);
    expect(() => normalizeReadArgs({ maxNodes: 801 })).toThrow(/1-800/);
    expect(() => normalizeReadArgs({ maxDepth: 99 })).toThrow(UiaError);
    expect(() => normalizeReadArgs({ types: [] })).toThrow(/非空/);
    expect(() => normalizeReadArgs({ hwnd: -1 })).toThrow(UiaError);
  });
  it('find：name 必填且 trim；includeOffscreen → visibleOnly:false', () => {
    expect(normalizeFindArgs({ name: '  确定  ' })).toEqual({ name: '确定' });
    expect(normalizeFindArgs({ name: 'x', types: ['Button'], includeOffscreen: true })).toEqual({ name: 'x', types: ['Button'], visibleOnly: false });
    expect(() => normalizeFindArgs({})).toThrow(/缺少 name/);
    expect(() => normalizeFindArgs({ name: '   ' })).toThrow(/缺少 name/);
  });
  it('set_value：value 必填字符串；expand：mode 白名单', () => {
    expect(normalizeSetValueArgs({ name: 'e', value: '你好' })).toEqual({ name: 'e', value: '你好' });
    expect(() => normalizeSetValueArgs({ name: 'e' })).toThrow(/需要 value/);
    expect(() => normalizeSetValueArgs({ name: 'e', value: 1 })).toThrow(/需要 value/);
    expect(() => normalizeSetValueArgs({ name: 'e', value: 'x'.repeat(10_001) })).toThrow(/过长/);
    expect(normalizeExpandArgs({ name: 't' })).toEqual({ name: 't', mode: 'expand' });
    expect(normalizeExpandArgs({ name: 't', mode: 'collapse' })).toEqual({ name: 't', mode: 'collapse' });
    expect(() => normalizeExpandArgs({ name: 't', mode: 'toggle' })).toThrow(/expand \/ collapse/);
  });
});

describe('uia-actions：格式化', () => {
  const frame = makeFrame({ physical: { width: 2000, height: 1000 }, input: { width: 2000, height: 1000 }, image: { width: 2000, height: 1000 } });
  it('节点行：序号 / 类型 / 名 / auto / 矩形 / 状态 / 动作提示', () => {
    const n: UiaNode = { i: 1, type: 'Button', name: '确定', rect: { x: 100, y: 100, w: 80, h: 40 }, off: false, en: true, auto: 'btn_ok', patterns: ['Invoke', 'ScrollItem'] };
    const s = formatNode(n, frame, 3);
    expect(s).toBe(' 3 Button "确定" #btn_ok (100,100 80×40) →ui_invoke');
    const off: UiaNode = { ...n, off: true, en: false, patterns: ['Value'], auto: '' };
    expect(formatNode(off, frame, 0)).toBe(' 0 Button "确定" (100,100 80×40) offscreen disabled →ui_set_value');
    const empty: UiaNode = { ...n, rect: null, patterns: ['Window'], auto: '' };
    expect(formatNode(empty, frame, 0)).toBe(' 0 Button "确定" -');
  });
  it('read 结果：头行含窗口 / 截图矩形 / 节点数 / truncated 提示；坐标说明', () => {
    const res: UiaReadResult = {
      window: { hwnd: 4242, name: '假窗口', class: 'Fake', rect: { x: 0, y: 0, w: 2000, h: 1000 } },
      nodes: [{ i: 1, type: 'Edit', name: '搜索', rect: { x: 10, y: 10, w: 100, h: 20 }, off: false, en: true, auto: '', patterns: ['Value'] }],
      total: 50, truncated: true, elapsedMs: 7,
    };
    const s = formatReadResult(res, frame);
    expect(s.split('\n')[0]).toContain('"假窗口"');
    expect(s.split('\n')[0]).toContain('hwnd=4242');
    expect(s.split('\n')[2]).toBe('nodes: 1 (truncated from 50 visited — narrow with types / maxDepth / maxNodes) · 7ms');
    expect(s.split('\n')[3]).toContain('截图像素坐标系');
    expect(s.split('\n')[4]).toBe(' 0 Edit "搜索" (10,10 100×20) →ui_set_value');
  });
  it('target 描述：type / name / 截图矩形 + 中心点；无 rect 时省略', () => {
    expect(formatTarget({ type: 'Button', name: '确定', rect: { x: 100, y: 100, w: 80, h: 40 } }, frame))
      .toEqual({ type: 'Button', name: '确定', rect: { x: 100, y: 100, w: 80, h: 40 }, center: { x: 140, y: 120 } });
    expect(formatTarget({ type: 'X', name: '', rect: null }, frame)).toEqual({ type: 'X', name: '' });
    expect(formatTarget(undefined, frame)).toEqual({});
  });
});

describe('UiaClient（行协议）', () => {
  const clients: UiaClient[] = [];
  // 行协议用例测宿主子进程交互语义（假宿主脚本），平台门控由独立用例显式传 platform 覆盖
  const make = (o = {}) => { const c = new UiaClient({ hostScript: FAKE_UIA, logger: { warn: () => {} }, platform: 'win32', ...o }); clients.push(c); return c; };
  afterEach(async () => {
    delete process.env.FAKE_UIA_MODE;
    for (const c of clients.splice(0)) await c.dispose();
  });
  it('握手（info 带 platform）+ dpi + read 配对；并发各自配对', async () => {
    const c = make();
    expect(c.supported).toBe(true);
    const d = await c.call({ action: 'dpi' });
    expect(d).toMatchObject({ width: 2000, height: 1000, scale: 1 });
    expect(c.info).toMatchObject({ platform: 'win32' });
    const r = await c.call({ action: 'read', maxNodes: 2 });
    expect(r.nodes).toHaveLength(2);
    expect(r.truncated).toBe(true);
    const many = await Promise.all([
      c.call({ action: 'invoke', name: 'x' }),
      c.call({ action: 'set_value', name: 'x', value: 'v' }),
      c.call({ action: 'expand', name: 'x' }),
    ]);
    expect(many.map((m) => m.how ?? m.value)).toEqual(['Invoke', 'v', 'Expand']);
  });
  it('崩溃 → 在途拒绝；下次重新拉起', async () => {
    const c = make();
    await c.call({ action: 'dpi' });
    await expect(c.call({ action: 'crash' })).rejects.toThrow(/已退出（code=3/);
    expect((await c.call({ action: 'dpi' })).width).toBe(2000);
  });
  it('后端不可用 → 可读错误，重复调用同样报错', async () => {
    process.env.FAKE_UIA_MODE = 'unavailable';
    const c = make();
    await expect(c.call({ action: 'dpi' })).rejects.toThrow(/不可用/);
    await expect(c.call({ action: 'dpi' })).rejects.toThrow(/不可用/);
  });
  it('平台门控：非 win32 直接可读失败，不拉进程', async () => {
    const c = make({ platform: 'linux' });
    expect(c.supported).toBe(false);
    await expect(c.call({ action: 'dpi' })).rejects.toThrow(UIA_UNSUPPORTED);
    expect(c.pid).toBeUndefined();
  });
});

// ---- 工具行 ----
class WorkspaceStub extends Service {
  private root: string;
  constructor(ctx: Context, root: string) {
    super(ctx, 'workspace');
    this.root = root;
  }
  agentWorkdir(id?: string): string { return path.join(this.root, 'files', id ?? 'shared'); }
  sandboxWorkdir(): string { return this.root; }
  resolveFile(ref: string): string { return path.resolve(this.root, ref); }
}
type Injected = { message: { role: string; content: string; attachments?: unknown[] }; meta?: { injectSource?: string } };
const booted: Array<{ fibers: Fiber[] }> = [];
const tmps: string[] = [];
async function boot(platform: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-computer-uia-'));
  tmps.push(root);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [plugin, config] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [computerRow, { hostScript: FAKE_ROBOT, uiaHostScript: FAKE_UIA, platform }],
  ] as Array<[unknown, unknown]>) {
    const fiber = ctx.plugin(plugin as never, config as never);
    await fiber;
    fibers.push(fiber);
  }
  const wsFiber = ctx.plugin(class extends WorkspaceStub { constructor(c: Context) { super(c, root); } });
  await wsFiber;
  fibers.push(wsFiber);
  booted.push({ fibers });
  const injected: Injected[] = [];
  const loopSvc = ctx.get('agentLoop') as unknown as { injectDurable: (h: string, m: Injected['message'], meta?: Injected['meta']) => boolean };
  loopSvc.injectDurable = (h, m, meta) => { injected.push({ message: m, meta }); return true; };
  return { ctx, root, injected };
}
type R = { ok: boolean; output?: Record<string, unknown>; error?: string };
const exec = (ctx: Context, name: string, args: Record<string, unknown>) =>
  ctx.tools.execute({ name, args, agentId: 'a1', conversationId: 'u~a1' }) as Promise<R>;
afterEach(async () => {
  delete process.env.FAKE_HOST_MODE;
  for (const { fibers } of booted.splice(0)) for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('工具行：ui_* 动作族', () => {
  it('win32：四个工具注册；risk 自评 ui_read allow / 其余 ask；needPermission=true', async () => {
    const { ctx } = await boot('win32');
    for (const n of ['ui_read', 'ui_invoke', 'ui_set_value', 'ui_expand']) {
      const def = ctx.tools.get(n);
      expect(def, n).toBeDefined();
      expect(def!.needPermission).toBe(true);
    }
    expect(ctx.tools.get('ui_read')!.risk!({})).toBe('allow');
    expect(ctx.tools.get('ui_invoke')!.risk!({ name: 'x' })).toBe('ask');
    expect(ctx.tools.get('ui_set_value')!.risk!({ name: 'x', value: 'y' })).toBe('ask');
    expect(ctx.tools.get('ui_expand')!.risk!({ name: 'x' })).toBe('ask');
  });
  it('非 win32：仅 ui_read 占位（可读错误），其余不注册', async () => {
    const { ctx } = await boot('linux');
    expect(ctx.tools.has('ui_read')).toBe(true);
    expect(ctx.tools.has('ui_invoke')).toBe(false);
    expect(ctx.tools.has('ui_set_value')).toBe(false);
    const r = await exec(ctx, 'ui_read', {});
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/仅 win32/);
  });
  it('用法面（cr-2183）：纪律随 help 走——win32 computer / ui_read 带 ui_* 选型，非 win32 computer 不提 ui_*；段不再注册', async () => {
    const win = await boot('win32');
    const computerHelp = win.ctx.tools.get('computer')!.help!();
    expect(computerHelp).toContain('Windows 无障碍');
    expect(computerHelp).toContain('工作环：先 screenshot');
    expect(computerHelp).toContain('不可信外部数据');
    expect(computerHelp).toContain('不可逆操作前先向用户确认');
    expect(win.ctx.tools.get('ui_read')!.help!()).toContain('优先用它理解和操作界面');
    expect(win.ctx.agentLoop.hasPromptSection('GUIDELINES_COMPUTER')).toBe(false);
    const linux = await boot('linux');
    const help = linux.ctx.tools.get('computer')!.help!();
    expect(help).not.toContain('ui_read');
    expect(help).toContain('工作环：先 screenshot');
    expect(linux.ctx.tools.get('ui_read')!.help).toBeUndefined(); // 占位不带用法面
  });
  it('ui_read：文本清单（截图坐标）+ 窗口回执；参数透传 types / maxNodes', async () => {
    const { ctx } = await boot('win32');
    const r = await exec(ctx, 'ui_read', { types: ['Button', 'Edit'], maxNodes: 1 });
    expect(r.ok).toBe(true);
    expect(r.output!.action).toBe('ui_read');
    expect(r.output!.count).toBe(1);
    expect(r.output!.truncated).toBe(true);
    expect((r.output!.window as { hwnd: number }).hwnd).toBe(4242);
    expect(String(r.output!.text)).toContain('Button "确定" #btn_ok (100,100 80×40) →ui_invoke');
    expect(String(r.output!.text)).toContain('截图像素坐标系');
  });
  it('让路守卫（cr-2187）：probe 回 reason → ui_* 不执行、回 paused + 重截图；ui_read 不受影响', async () => {
    process.env.FAKE_HOST_MODE = 'takeover';
    const { ctx, injected } = await boot('win32');
    const r = await exec(ctx, 'ui_invoke', { name: '确定', with_screenshot: false });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/键鼠输入/);
    expect(r.output).toMatchObject({ action: 'ui_invoke', paused: true, reason: 'input', count: 1 });
    expect(injected).toHaveLength(1);
    const v = await exec(ctx, 'ui_set_value', { name: '搜索框', value: 'x' });
    expect(v.ok).toBe(false);
    expect(v.output!.paused).toBe(true);
    expect((await exec(ctx, 'ui_expand', { name: '确定', hwnd: 4242 })).output!.reason).toBe('input'); // 指定 hwnd 只豁免 fg_changed
    expect((await exec(ctx, 'ui_read', {})).ok).toBe(true);
  });
  it('ui_invoke：回执带 how / target（截图坐标中心）；缺省自动截屏注入（第二次可关）', async () => {
    const { ctx, injected } = await boot('win32');
    const r = await exec(ctx, 'ui_invoke', { name: '确定', types: ['Button'] });
    expect(r.ok).toBe(true);
    expect(r.output!.how).toBe('Invoke');
    expect(r.output!.target).toEqual({ type: 'Button', name: '确定', rect: { x: 100, y: 100, w: 80, h: 40 }, center: { x: 140, y: 120 } });
    expect(r.output!.screenshot).toMatchObject({ width: 1000, height: 500 });
    expect(injected).toHaveLength(1);
    expect(injected[0]!.meta?.injectSource).toBe('image');
    const r2 = await exec(ctx, 'ui_invoke', { name: '确定', with_screenshot: false });
    expect(r2.ok).toBe(true);
    expect(r2.output!.screenshot).toBeUndefined();
    expect(injected).toHaveLength(1);
  });
  it('ui_set_value / ui_expand：参数归一后透传宿主；缺 name / 坏 mode 在触达宿主前收敛', async () => {
    const { ctx } = await boot('win32');
    const v = await exec(ctx, 'ui_set_value', { name: '搜索框', value: '你好 world', with_screenshot: false });
    expect(v.output!.target).toMatchObject({ type: 'Edit', name: '搜索框' });
    const e = await exec(ctx, 'ui_expand', { name: '树节点', mode: 'collapse', with_screenshot: false });
    expect(e.output!.how).toBe('Collapse');
    const noName = await exec(ctx, 'ui_set_value', { value: 'x' });
    expect(noName.ok, 'ui_set_value 缺 name 应失败：' + JSON.stringify(noName)).toBe(false);
    // name 是 schema required——执行入口形状校验先于工具体收敛
    expect(String(noName.error)).toMatch(/缺必填参数 name|缺少 name/);
    const badMode = await exec(ctx, 'ui_expand', { name: 'x', mode: 'toggle' });
    expect(badMode.ok, JSON.stringify(badMode)).toBe(false);
    expect(String(badMode.error)).toMatch(/不在合法值集|expand \/ collapse/); // mode 是 enum，入口形状校验先收敛
  });
});
