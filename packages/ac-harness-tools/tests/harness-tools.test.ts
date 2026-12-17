// ============================================================
// ac-harness-tools —— run_harness 行测试（mock gateway 注入——零真子进程）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as convSettingsRow from 'ac-conv-settings';
import * as harnessRow from '../src/index.ts';

// gateway mock：不真 spawn——以 node -e 打印 fixture JSONL（快且跨平台）。
// command 覆盖为 node，适配器 argv 由行侧拼装……这里直接换思路：走行配置
// gateways.claude-code.command = node，并用 args 前缀？——run_harness 的 argv
// 是适配器拼的，不可注入。故 mock 在 runGateway 之上不可行，改用真 node
// 打印：命令 = node，adapter 固定 argv 会给 claude——不成立。
// 结论：行测试聚焦注册面/门禁/互斥/超时语义，exec 面由 core 单测+集成档覆盖。
// 这里用一个伪命令（node 不存在路径）验证 fail-loud 收敛，其余走纯注册断言。

type ExecRes = { ok: boolean; output: any; error?: string };
async function exec(ctx: Context, call: Record<string, unknown>): Promise<ExecRes> {
  return (await ctx.tools.execute(call as never)) as ExecRes;
}

const booted: Array<{ fibers: Fiber[] }> = [];

async function boot(rows: Array<[unknown, unknown]>) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

describe('ac-harness-tools run_harness', () => {
  it('工具注册三轴：name/needPermission（discover 缺省可发现；requiredTags 随 cr-953 门禁退役）', async () => {
    const ctx = await boot([[toolsRow, undefined], [convSettingsRow, {}], [harnessRow, {}]]);
    const def = ctx.tools.get('run_harness');
    expect(def).toBeDefined();
    expect(def?.needPermission).toBe(true);
    expect(def?.discover).toBeUndefined();
  });

  it('参数校验：未知 harness / 空 task → 可读错误', async () => {
    const ctx = await boot([[toolsRow, undefined], [convSettingsRow, {}], [harnessRow, {}]]);
    const r1 = await exec(ctx, { name: 'run_harness', args: { harness: 'dsh', task: 'x' } });
    expect(r1.ok).toBe(false);
    // cr-1819：harness 是 schema enum——执行入口形状校验先于工具体收敛
    expect(r1.error).toMatch(/不在合法值集|未知 harness/);
    const r2 = await exec(ctx, { name: 'run_harness', args: { harness: 'claude-code', task: '  ' } });
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('task 不能为空');
  });

  it('行配置停用（enabled:false）→ 拒绝', async () => {
    const ctx = await boot([[toolsRow, undefined], [convSettingsRow, {}], [harnessRow, { enabled: false }]]);
    const r = await exec(ctx, { name: 'run_harness', args: { harness: 'claude-code', task: 'x' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('停用');
  });

  it('网关停用（gateways.codex.enabled=false）→ 拒绝', async () => {
    const ctx = await boot([[toolsRow, undefined], [convSettingsRow, {}], [harnessRow, { gateways: { codex: { command: 'codex', enabled: false } } }]]);
    const r = await exec(ctx, { name: 'run_harness', args: { harness: 'codex', task: 'x' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('codex');
  });

  it('spawn 失败（不存在的命令）→ fail-loud 收敛为工具结果（非抛错）', async () => {
    const ctx = await boot([[toolsRow, undefined], [convSettingsRow, {}], [harnessRow, { gateways: { 'claude-code': { command: 'definitely-missing-cmd-xyz' } } }]]);
    const r = await exec(ctx, { name: 'run_harness', args: { harness: 'claude-code', task: 'x' } });
    expect(r.ok).toBe(false);
    expect(r.output?.finish).toBe('error');
    expect(r.output?.text).toContain('definitely-missing-cmd-xyz');
  });

  it('cr-1094 harnessTier 整键退役：行不注册会话键、不依赖 conv-settings', async () => {
    // 只装 tools + harness 行（无 conv-settings）——注入依赖已无 convSettings
    const ctx = await boot([[toolsRow, undefined], [harnessRow, {}]]);
    expect(ctx.get('convSettings', false)).toBeUndefined();
    // 行仍正常注册工具（工具本体保留）
    const names = ctx.tools.list().map((t) => t.name);
    expect(names).toContain('run_harness');
  });

  // agent 维互斥与看门狗的 exec 层用例住 core 的 gateway.test.ts（argv 可控：node -e 慢命令）；
  // 续接凭据链同样锁在 core（gateway.test.ts：started 捕获回填；adapters.test.ts：claude 终态
  // 不带 runKey + codex accrue；sessions.test.ts：映射表语义）——行级 argv 由适配器拼装不可
  // 注入（假 CLI 死路，本文件头注），故 L207 recordSession 接线靠类型与三段覆盖守护。
  // 真并发占线由集成档补（AGENTCHAT_HARNESS_E2E=1）。
});