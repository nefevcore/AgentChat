// ============================================================
// ac-browser 连接模式（cr-1798）行为锁——不依赖真实浏览器：
//   · resolveConnection 纯函数：settings.browser 覆盖行 options 基线、非法值
//     回落并告警、profile 归一为 launch、缺省无界面（cr-1816）；
//   · endpoint 模式（fake ws）：只拥有连接——close 不发 Browser.close、
//     收走自己开的标签页；缺端点 fail-loud 指路设置面。
// 真实浏览器侧（登录目录留存 / 在役复用 / login→background / 外接浏览器存活）见
// browser-modes.integration.test.ts。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { FakeCdpServer } from 'ac-cdp-core/fake-cdp';
import { resolveConnection } from '../src/browser.ts';
import * as browserRow from '../src/index.ts';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const booted: Array<{ fibers: Fiber[] }> = [];
const cleanup: Array<() => Promise<void>> = [];
const tmps: string[] = [];

async function boot(opts: Record<string, unknown>): Promise<Context> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-conn-'));
  tmps.push(root);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, o] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    ...(opts.agents !== undefined ? [[{
      name: 'mock-agents',
      apply(c: Context) {
        const agents = opts.agents as Record<string, unknown>;
        c.provide('agents', agents);
      },
    }, undefined]] : []),
    [browserRow, { dataRoot: root, ...opts }],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, o));
  }
  await Promise.all(fibers);
  booted.push({ fibers });
  return ctx;
}

/** 最小 fake CDP：开一个标签页 + 空目标清单（tabs 动作用） */
async function fake(): Promise<FakeCdpServer> {
  const s = new FakeCdpServer();
  await s.listen();
  cleanup.push(() => s.close());
  s.handlers.set('Target.createTarget', () => ({ targetId: 't-agent' }));
  s.handlers.set('Target.attachToTarget', () => ({ sessionId: 'sess-1' }));
  s.handlers.set('Target.getTargets', () => ({ targetInfos: [] }));
  return s;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const fn of cleanup.splice(0)) await fn();
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('resolveConnection（cr-1798：settings.browser 覆盖行 options 基线）', () => {
  // cr-1816：profile 退役为 launch 别名；缺省全模式无界面（登录经 login 动作显式开窗）
  it('无设置：缺省 launch（无界面）；给出 cdpEndpoint 即 endpoint；profile 归一为 launch 并告警', () => {
    expect(resolveConnection({}, undefined)).toEqual({ mode: 'launch', endpoint: '', headful: false });
    expect(resolveConnection({ cdpEndpoint: 'ws://x/devtools/browser/a' }, {})).toEqual({
      mode: 'endpoint', endpoint: 'ws://x/devtools/browser/a', headful: false,
    });
    const legacy = resolveConnection({ mode: 'profile' }, null);
    expect(legacy).toMatchObject({ mode: 'launch', endpoint: '', headful: false });
    expect(legacy.warning).toMatch(/profile 已并入 launch/);
  });

  it('设置覆盖 mode / endpoint；显式 headful 选项恒优先', () => {
    expect(resolveConnection({}, { mode: 'profile' })).toMatchObject({ mode: 'launch', endpoint: '', headful: false, warning: expect.stringMatching(/profile 已并入 launch/) });
    expect(resolveConnection({ headful: true }, { mode: 'profile' })).toMatchObject({ mode: 'launch', headful: true });
    expect(resolveConnection({ headful: true }, { mode: 'launch' })).toEqual({ mode: 'launch', endpoint: '', headful: true });
    expect(resolveConnection({}, { mode: 'endpoint', endpoint: ' ws://127.0.0.1:9222/devtools/browser/abc ' })).toEqual({
      mode: 'endpoint', endpoint: 'ws://127.0.0.1:9222/devtools/browser/abc', headful: false,
    });
  });

  // cr-1814 / cr-1816：headless 显式开关——缺省无界面（登录态落盘不依赖窗口在场，
  // 登录经 login 动作开窗）；设置 > 行 options > 缺省
  it('headless：未设 = 缺省无界面；设置 false → 有界面（调试）；行 options 居中；endpoint 下无意义但不砸 boot', () => {
    expect(resolveConnection({ mode: 'launch' }, { headless: true })).toEqual({ mode: 'launch', endpoint: '', headful: false });
    expect(resolveConnection({ mode: 'launch' }, { headless: false })).toEqual({ mode: 'launch', endpoint: '', headful: true });
    // 行 options 显式 headful 是基线，设置覆盖它
    expect(resolveConnection({ headful: true }, {})).toEqual({ mode: 'launch', endpoint: '', headful: true });
    expect(resolveConnection({ headful: true }, { headless: true })).toEqual({ mode: 'launch', endpoint: '', headful: false });
    expect(resolveConnection({ cdpEndpoint: 'ws://x/devtools/browser/a' }, { headless: true })).toEqual({ mode: 'endpoint', endpoint: 'ws://x/devtools/browser/a', headful: false });
  });

  it('headless 非布尔设置值回落并告警（不砸 boot）', () => {
    const r = resolveConnection({ mode: 'launch' }, { headless: 'yes' });
    expect(r.headful).toBe(false);
    expect(r.warning).toMatch(/headless 须为布尔/);
  });


  it('非法设置值回落基线并告警；非对象设置视同空', () => {
    const r = resolveConnection({ mode: 'launch' }, { mode: 'cloud' });
    expect(r.mode).toBe('launch');
    expect(r.warning).toMatch(/未知连接模式/);
    expect(resolveConnection({}, 'junk')).toEqual({ mode: 'launch', endpoint: '', headful: false });
  });
});

describe('endpoint 模式（fake ws）：只拥有连接', () => {
  it('run 走端点开标签页；close 不发 Browser.close——收走自己开的标签页 + 断连接', async () => {
    const s = await fake();
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    const r = await ctx.browser.run('tabs', {});
    expect(r.ok).toBe(true);
    expect(s.calls.some((c) => c.method === 'Target.createTarget')).toBe(true);
    const n = s.calls.length;
    await ctx.browser.run('close', {});
    await new Promise<void>((r) => setTimeout(r, 100)); // teardown 异步收尾
    const after = s.calls.slice(n);
    expect(after.map((c) => c.method)).toContain('Target.closeTarget');
    expect(after.find((c) => c.method === 'Target.closeTarget')?.params).toEqual({ targetId: 't-agent' });
    expect(after.map((c) => c.method)).not.toContain('Browser.close');
    expect(ctx.browser.running).toBe(false);
  });

  // cr-1954：浏览器级 auto-attach 的 page target 恒先放行（Runtime.runIfWaitingForDebugger）
  // ——Edge 扣住新 target 等它，事件回报的 waitingForDebugger:false 不可信；放行先于附着链，
  // 弹窗（opener 是自建页）登记为会话活动页
  it('attachedToTarget 即便回报 waitingForDebugger:false 也先 runIfWaitingForDebugger，再附着跟随为活动页', async () => {
    const s = await fake();
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    await ctx.browser.run('tabs', {});
    s.emit('Target.attachedToTarget', {
      sessionId: 'sess-pop', waitingForDebugger: false,
      targetInfo: { targetId: 't-pop', type: 'page', url: 'about:blank', title: '', openerId: 't-agent', attached: true },
    });
    await new Promise((r) => setTimeout(r, 200));
    const idx = s.calls.findIndex((c) => c.method === 'Runtime.runIfWaitingForDebugger');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(s.calls[idx]!.sessionId).toBe('sess-pop');
    const enableIdx = s.calls.findIndex((c) => c.method === 'Page.enable' && c.sessionId === 'sess-pop');
    expect(enableIdx).toBeGreaterThan(idx);
    // 弹窗成为会话活动页：后续动作（where 的 location 读）落在弹窗会话
    expect(s.calls.some((c) => c.method === 'Runtime.evaluate' && c.sessionId === 'sess-pop')).toBe(true);
  });

  // cr-2037：起始页收编只对 launch 自己拉起的浏览器——endpoint 下 setAutoAttach 期附着的既有
  // about:blank 页签是用户的：延后到 boot 末照旧附着登记（不套自建视口），会话页照旧 createTarget
  it('endpoint 模式：setAutoAttach 期的既有 about:blank 页签不收编——只登记，会话页照旧 createTarget', async () => {
    const s = await fake();
    s.handlers.set('Target.setAutoAttach', () => {
      s.emit('Target.attachedToTarget', {
        sessionId: 'sess-user', waitingForDebugger: false,
        targetInfo: { targetId: 't-user', type: 'page', url: 'about:blank', title: '', attached: true },
      });
      return {};
    });
    const ctx = await boot({ mode: 'endpoint', cdpEndpoint: s.url() });
    await ctx.browser.run('tabs', {});
    await new Promise((r) => setTimeout(r, 200)); // 延后附着异步落定
    expect(s.calls.some((c) => c.method === 'Page.enable' && c.sessionId === 'sess-user')).toBe(true);
    expect(s.calls.filter((c) => c.method === 'Target.createTarget')).toHaveLength(1);
  });

  it('缺端点 fail-loud（指路设置面）', async () => {
    const ctx = await boot({ mode: 'endpoint' });
    await expect(ctx.browser.run('tabs', {})).rejects.toThrow(/endpoint 需要浏览器 ws 地址/);
  });

  // cr-1812：工作区层——W 层 settings.browser.endpoint 经 run 第三参（工具入口传
  // call.conversationId）在冷启动那一刻进链；W 层只在挂载会话生效（同 Agent 无会话键
  // 仍 fail-loud）
  it('cr-1812 工作区层：挂载会话的 settings.browser.endpoint 供冷启动；无会话键不取 W 层', async () => {
    const s = await fake();
    const agents = { settingsOf: (_id: string, name: string, cid?: string) => (cid === 'conv-w' && name === 'browser' ? { endpoint: s.url() } : undefined) };
    const ctx = await boot({ mode: 'endpoint', agentId: 'alpha', agents });
    const r = await ctx.browser.run('tabs', {}, 'conv-w');
    expect(r.ok).toBe(true);
    expect(s.calls.some((c) => c.method === 'Target.createTarget')).toBe(true);
    await ctx.browser.run('close', {}, 'conv-w');
    await new Promise<void>((r) => setTimeout(r, 100));
    // 同 Agent 无会话键：W 层不可达 → 缺端点 fail-loud
    const bare = await boot({ mode: 'endpoint', agentId: 'alpha', agents });
    await expect(bare.browser.run('tabs', {})).rejects.toThrow(/endpoint 需要浏览器 ws 地址/);
  });
});
