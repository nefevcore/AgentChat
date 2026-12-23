// ============================================================
// ac-env-pulse/tests —— 环境脉搏注入行测试（cr-1182 批3）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as agentsRow from 'ac-agents';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as envPulseRow from '../src/index';
import { appendSystemEvent } from 'ac-system-events';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const captured: LlmChatInput[] = [];
const recorded: Array<{ id: string; agent: string; content: string; source: string }> = [];

function scriptedProvider() {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      captured.push(input);
      yield { delta: 'ok' };
      yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
    },
  });
}

async function boot(ctx: Context, rows: unknown[], options?: Record<string, unknown>) {
  const fibers: Fiber[] = [];
  for (const row of rows) {
    const fiber = options === undefined ? ctx.plugin(row as any) : ctx.plugin(row as any, options);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return fibers;
}

/** cr-1550 门控夹具：注册 restart_host / restart_shell（开发场景工具面）——
 *  env-pulse 只在此面在场时注入；未注册 = 普通 Agent 壳形态（恒不注） */
function restartToolsRow() {
  return {
    name: 'restart-tools-stub',
    inject: ['tools'],
    apply(c: Context) {
      for (const name of ['restart_host', 'restart_shell']) {
        c.tools.register({ name, description: name + ' stub', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) });
      }
    },
  };
}

function standardRows() {
  return [
    toolsRow,
    llmRow,
    {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] });
      },
    },
    agentsRow,
    loopRow,
  ];
}

// cr-1251：recordContext 双写退役——落账面 = 订阅 inject-consumed 收集（模拟 ledger）
function sessionStubRow() {
  return {
    name: 'session-stub',
    apply(c: Context) {
      c.provide('session', {});
      c.on('loop/inject-consumed', (agent, conversationId, _runId, consumed) => {
        for (const it of consumed) recorded.push({ id: conversationId ?? '', agent: agent ?? '', content: String(it.message.content), source: it.meta.injectSource });
      });
    },
  };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
});

function freshRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ac-ep-'));
}

describe('env-pulse 注入链', () => {
  it('首 run：只初始化水位、不注历史、不注入', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    appendSystemEvent(root, 'shell-start', { pid: 2 }, '__standard__');
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    const anchor = path.join(root, 'files', '__standard__', 'env-pulse', '.anchors.json');
    expect(JSON.parse(fs.readFileSync(anchor, 'utf-8'))).toEqual({ c1: 2 });
  });

  it('delta 事件 → [系统状态] 注入（落账 + user 行）+ 水位推进', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    // 首 run 初始化水位
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c2',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // 事件增量
    appendSystemEvent(root, 'host-boot', { pid: 100 });
    appendSystemEvent(root, 'rowset-changed', { summary: '新增行 foo' });
    captured.length = 0;
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c2',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].source).toBe('system-event');
    expect(recorded[0].content).toContain('宿主重启完成');
    expect(recorded[0].content).toContain('行集变化：新增行 foo');
    const last = captured[0].messages.at(-1);
    expect(String(last?.content)).toContain('[系统状态]');
    expect(String(last?.content)).toContain('宿主重启完成');
    // 水位推进
    const anchor = path.join(root, 'files', '__standard__', 'env-pulse', '.anchors.json');
    expect((JSON.parse(fs.readFileSync(anchor, 'utf-8')) as Record<string, number>).c2).toBe(2);
  });

  // cr-1643：审批续跑 run（origin=interaction）不注系统状态——它的第一条上下文
  // 已是「用户已批准此前被中断的工具调用…」；再灌「宿主重启 / 壳重启」会让模型
  // 从「重启」推断「副作用未落盘」而多一轮核查（活体 01a250f7 实测）。水位照推进。
  it('cr-1643：origin=interaction 的 run → 不注入 [系统状态]；水位照推进（事件不留给下一轮）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c6',
      messages: [{ role: 'user', content: 'hi' }],
    });
    appendSystemEvent(root, 'shell-start', { pid: 200 }, '__standard__');
    captured.length = 0;
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c6',
      origin: 'interaction',
      messages: [{ role: 'user', content: '[系统通知] 用户已批准此前被中断的工具调用 write' }],
    });
    expect(recorded).toHaveLength(0);
    expect(captured[0]!.messages.some((m) => String(m.content).includes('[系统状态]'))).toBe(false);
    const anchor = path.join(root, 'files', '__standard__', 'env-pulse', '.anchors.json');
    expect((JSON.parse(fs.readFileSync(anchor, 'utf-8')) as Record<string, number>).c6).toBe(1); // 已消费
    // 下一轮普通 run：事件已过水位，不再重注
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c6',
      messages: [{ role: 'user', content: 'next' }],
    });
    expect(recorded).toHaveLength(0);
  });
  // cr-1648：同 kind 换代事件 ≥ 2 折叠为一行——长离线窗里宿主/壳反复重启不再逐条灌十几行
  it('cr-1648：宿主/壳交替重启多轮 → [系统状态] 按 kind 折叠成两行；水位推进到尾', async () => {
    recorded.length = 0;
    const root = freshRoot();
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c8',
      messages: [{ role: 'user', content: 'hi' }],
    });
    for (let i = 0; i < 4; i++) {
      appendSystemEvent(root, 'host-boot', { pid: 100 + i });
      appendSystemEvent(root, 'shell-start', { pid: 200 + i }, '__standard__');
    }
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c8',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(1);
    const lines = recorded[0].content.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('宿主重启完成 ×4（当前代 pid 103）');
    expect(lines[2]).toContain('你的 Agent 壳重启 ×4（进程内会话状态已重置；当前代 pid 203）');
    expect(recorded[0].content).not.toContain('pid 100');
    expect(recorded[0].content).not.toContain('pid 200');
    const anchor = path.join(root, 'files', '__standard__', 'env-pulse', '.anchors.json');
    expect((JSON.parse(fs.readFileSync(anchor, 'utf-8')) as Record<string, number>).c8).toBe(8);
  });

  it('cr-1233 dryRun（previewSystemPrompt 干跑）→ 不初始化水位、后续真实 run 照常收 delta', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    // 干跑（预览形态：无消息 + dryRun）——不得初始化水位
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c-dry',
      messages: [], dryRun: true,
    });
    expect(recorded).toHaveLength(0);
    const anchor = path.join(root, 'files', '__standard__', 'env-pulse', '.anchors.json');
    expect(fs.existsSync(anchor)).toBe(false);
    // 真实 run 到来：首注语义照常（水位初始化，不注历史）——预览没吃掉水位
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c-dry',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(anchor, 'utf-8'))).toEqual({ 'c-dry': 1 });
  });

  it('无增量 → 不注入', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c3',
      messages: [{ role: 'user', content: 'hi' }],
    });
    captured.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c3',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(0);
    const last = captured[0].messages.at(-1);
    expect(String(last?.content)).toBe('again');
  });

  it('会话各自水位独立（c4 已注、c5 首注只初始化）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    // c4 首注初始化（seq 1）
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c4',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // 新事件
    appendSystemEvent(root, 'shell-start', { pid: 9 }, '__standard__');
    recorded.length = 0;
    captured.length = 0;
    // c5 首注：只初始化（水位 = 2），不注 delta
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c5',
      messages: [{ role: 'user', content: 'first' }],
    });
    expect(recorded).toHaveLength(0);
    // c4 二注：注 delta（seq 2）
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c4',
      messages: [{ role: 'user', content: 'second' }],
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].content).toContain('你的 Agent 壳重启');
  });

  it('conversationId 缺省 → 不注入（水位不动）', async () => {
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'files', '__standard__', 'env-pulse'))).toBe(false);
  });

  it('session 行未装 → 不注入', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    const ctx = new Context();
    await boot(ctx, [...standardRows(), restartToolsRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c6',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
  });

  // cr-1550：系统状态注入门控 = restart_host / restart_shell 工具面在场（开发
  // 场景专属）。普通 Agent 壳（无 restart 行）：delta 在场亦不注、水位不初始化；
  // 程序化档（request.tools 收窄成 run_code）经能力面展开判定——注册面有
  // restart 工具即放行。
  it('cr-1550 门控：无 restart 工具 → 不注、不初始化水位；有 → 照常注入', async () => {
    recorded.length = 0;
    const root = freshRoot();
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    const ctx = new Context();
    await boot(ctx, [...standardRows(), sessionStubRow(), envPulseRow], { root });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // 无 restart 工具（普通 Agent）：cr-1984 起水位照常初始化，但宿主 / 壳重启类仍不注（cr-1550 保留）
    expect(fs.existsSync(path.join(root, 'files', '__standard__', 'env-pulse'))).toBe(true);
    appendSystemEvent(root, 'host-boot', { pid: 9 });
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(0);
    // 告警类（kind alert）例外：notify-only 的唯一用户可见面——普通 Agent 也注
    appendSystemEvent(root, 'alert', { alertKind: 'quota', subject: 'prov-x', route: 'notify-only', count: 1, summary: '额度耗尽 · prov-x（累计 1 次）' });
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].content).toContain('系统告警：额度耗尽');
    expect(recorded[0].content).not.toContain('宿主重启');
    // 装上 restart 工具（模拟开发场景壳）→ 事件增量后全类注入
    await boot(ctx, [restartToolsRow()]);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'hi' }],
    });
    appendSystemEvent(root, 'host-boot', { pid: 2 });
    recorded.length = 0;
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].content).toContain('宿主重启完成');
    // 程序化档形态（request.tools 收窄成模式入口）：门控按能力面展开——注册面
    // 无 discover 工具时 isModeToolFace 假，按常规面原样返回 → 不含 restart →
    // 不注（fail-safe：宁可少注不误注）
    recorded.length = 0;
    appendSystemEvent(root, 'host-boot', { pid: 3 });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: '__standard__', conversationId: 'c7',
      tools: ['run_code'],
      messages: [{ role: 'user', content: 'narrow' }],
    });
    expect(recorded).toHaveLength(0);
  });
});
