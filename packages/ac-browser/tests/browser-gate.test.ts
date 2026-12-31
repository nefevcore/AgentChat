// ============================================================
// ac-browser browser 分层门禁行为锁：tier = max(Agent levels.browser 档位,
// 会话 browserTier 覆盖)——并集只升不降；disabled 臂直读拦截；
// settings.browser 布尔开关不授予档位。
// 放行例断言「错误不含门禁文案」：门禁放行后由下游 browser 执行面接管
//（无 CDP 环境即其错误，恰好证明门禁已过）。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as browserRow from '../src/index.ts';
import * as agentsRow from 'ac-agents';
import * as convSettingsRow from 'ac-conv-settings';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const tmps: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-browser-gate-'));
  tmps.push(dir);
  return dir;
}

async function boot() {
  const root = tmpRoot();
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [row, opts] of [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [agentsRow, { root }],
    [convSettingsRow, { root }],
    [browserRow, {}],
  ] as Array<[unknown, unknown]>) {
    fibers.push(ctx.plugin(row as any, opts));
  }
  await Promise.all(fibers);
  booted.push({ ctx, fibers });
  return ctx;
}

/** 执行 browser 工具（门禁在 tool/before-execute——execute 全链必过） */
function exec(ctx: Context, agentId: string, conversationId: string, action: string) {
  return ctx.tools.execute({ name: 'browser', args: { action }, agentId, conversationId });
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of fibers) if (f.uid !== null) await f.dispose();
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('browser 分层门禁（直读：max(Agent 档位, 会话覆盖)）', () => {
  it('Agent observe 档 + click（需 manipulate）→ 拒；会话 browserTier=manipulate → 门禁放行', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'a1', model: 'm', levels: { browser: 'observe' } });
    // Agent 档位不足 → 门禁拒绝
    const blocked = await exec(ctx, 'a1', 'user~helper', 'click');
    expect(blocked.ok).toBe(false);
    expect(String((blocked as { error?: unknown }).error)).toMatch(/层级/);
    // 会话覆盖并入（并集只升不降）→ 门禁放行（下游 CDP 错误 ≠ 门禁文案）
    ctx.convSettings.set('user~helper', { browserTier: 'manipulate' });
    const allowed = await exec(ctx, 'a1', 'user~helper', 'click');
    expect(allowed.ok).toBe(false);
    expect(String((allowed as { error?: unknown }).error)).not.toMatch(/层级|禁用/);
  }, 90_000); // 过门后下游真启浏览器：并发下启动可超 15s 缺省（cr-2235，与下条同口径）

  it('resize 归 observe 层：observe 档不拦——有浏览器则真执行、无则启动失败文案，皆非门禁文案', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'a5', model: 'm', levels: { browser: 'observe' } });
    const r = await exec(ctx, 'a5', 'user~helper', 'resize');
    if (!r.ok) expect(String((r as { error?: unknown }).error)).not.toMatch(/层级|禁用/);
  }, 90_000);

  it('只升不降：Agent manipulate 档 + 会话 observe 覆盖 → 仍放行 click', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'a2', model: 'm', levels: { browser: 'manipulate' } });
    ctx.convSettings.set('user~helper', { browserTier: 'observe' });
    const r = await exec(ctx, 'a2', 'user~helper', 'click');
    expect(r.ok).toBe(false);
    expect(String((r as { error?: unknown }).error)).not.toMatch(/层级|禁用/);
  }, 90_000); // 同上：过门后真启浏览器（cr-2235）

  it('settings.browser 布尔开关不授予档位：manipulate=true 仍被拒；拒绝文案指引去 Agent 设置', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'a3', model: 'm', settings: { browser: { observe: true, manipulate: true } } });
    const r = await exec(ctx, 'a3', 'user~helper', 'click');
    expect(r.ok).toBe(false);
    expect(String((r as { error?: unknown }).error)).toMatch(/浏览器层级设为 manipulate 或更高/);
  });

  it('会话 disabled → 直读拦截（优先于 Agent 档位）', async () => {
    const ctx = await boot();
    ctx.agents.register({ id: 'a4', model: 'm', levels: { browser: 'inject' } });
    ctx.convSettings.set('user~helper', { browserTier: 'disabled' });
    const r = await exec(ctx, 'a4', 'user~helper', 'open');
    expect(r.ok).toBe(false);
    expect(String((r as { error?: unknown }).error)).toMatch(/本会话禁用/);
  });

  // steps 批量步级门禁——越权步就地标 denied 续跑合法步，
  // 停批/续跑归 continue_on_error；整批全越权才整批 veto。
  // 无 CDP 环境：合法步失败于「浏览器启动失败」（恰证门禁已过，同上风格）
  describe('steps 批量步级门禁', () => {
    const steps = [
      { action: 'open', url: 'https://example.com' },
      { action: 'eval', js: '1' },
      { action: 'read' },
    ];

    function execSteps(ctx: Context, agentId: string, payload: Record<string, unknown>) {
      return ctx.tools.execute({
        name: 'browser',
        args: payload,
        agentId,
        conversationId: 'user~helper',
      });
    }

    // 下面两件经真浏览器 + 真网络（example.com）：全量套件并行负载下浏览器 boot + 导航
    // 会超过 15s 缺省——显式 60s（与集成件同口径；断言不绑环境）
    it('observe 档 + eval 越权步：合法步照跑、越权步步级 denied（continue_on_error=true）', async () => {
      const ctx = await boot();
      ctx.agents.register({ id: 'b1', model: 'm', levels: { browser: 'observe' } });
      const r = await execSteps(ctx, 'b1', { steps, continue_on_error: true });
      expect(r.ok).toBe(true);
      const out = (r as { output?: { count?: number; results?: Array<{ action: string; status?: string; message?: string }> } }).output;
      expect(out?.count).toBe(3); // 全部步到达执行面（越权步 = denied 失败条目，非整批拦截）
      const denied = out?.results?.[1];
      expect(denied?.action).toBe('eval');
      expect(denied?.message).toMatch(/层级/);
    }, 60_000);

    it('continue_on_error=false：首个失败步停批（failedStep 如实报）', async () => {
      const ctx = await boot();
      ctx.agents.register({ id: 'b2', model: 'm', levels: { browser: 'observe' } });
      const r = await execSteps(ctx, 'b2', { steps, continue_on_error: false });
      expect(r.ok).toBe(false);
      const out = (r as { output?: { failedStep?: number; results?: Array<{ action?: string }> } }).output;
      // 断言语义不变量（首失败步停批 + 后续步不执行），不绑环境——
      // 无 CDP 时 open 失败（step 1）、有 CDP 时 open 过而 eval 越权失败（step 2）
      expect([1, 2]).toContain(out?.failedStep);
      expect((out?.results ?? []).some((x) => x.action === 'read')).toBe(false);
    }, 60_000);

    // action 填 steps 是批量别名（描述里「steps 批量依次执行」的常见读法）；不带数组如实报错
    it('action=steps 别名：带 steps 数组即批量执行（步级可用顶层全部参数）；不带数组如实报错', async () => {
      const ctx = await boot();
      ctx.agents.register({ id: 'b4', model: 'm', levels: { browser: 'inject' } });
      const r = await execSteps(ctx, 'b4', { action: 'steps', steps: [{ action: 'eval', js: '1+1' }, { action: 'eval', js: '2*2', delay_ms: 10 }], continue_on_error: true });
      expect(r.ok).toBe(true);
      const out = (r as { output?: { results?: Array<{ action?: string; status?: string; message?: string; result?: { result?: unknown } }> } }).output;
      // 别名路由 = 两步进批量面（无 CDP/无 Chromium 环境：步级回错但仍两条；有浏览器则校验求值结果）
      expect(out?.results).toHaveLength(2);
      expect(out?.results?.map((x) => x.action)).toEqual(['eval', 'eval']);
      if (out?.results?.every((x) => x.status !== 'error')) {
        expect(out.results.map((x) => x.result?.result)).toEqual([2, 4]);
      }
      const bare = await execSteps(ctx, 'b4', { action: 'steps' });
      expect(bare.ok).toBe(false);
      expect(String((bare as { error?: unknown }).error)).toMatch(/steps 数组/);
    }, 60_000);

    it('整批全越权 → 整批 veto（门禁文案直达，工具体不执行）', async () => {
      const ctx = await boot();
      ctx.agents.register({ id: 'b3', model: 'm', levels: { browser: 'observe' } });
      const r = await execSteps(ctx, 'b3', { steps: [{ action: 'click' }, { action: 'eval', js: '1' }], continue_on_error: true });
      expect(r.ok).toBe(false);
      expect(String((r as { error?: unknown }).error)).toMatch(/层级/);
    });
  });
});