// ============================================================
// ac-skill/tests/catalog-inject.test.ts —— 技能目录注入
//   system 全静态（无 SKILLS 段），<available_skills> 经 loop/before-run
//   指纹注入：变化才落账（source=skill，user 行由消费点统一落）；指纹
//   未变零注入。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import type { LlmChatInput, LlmStreamChunk } from 'ac-llm';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as toolsRow from 'ac-tools';
import * as skillRow from '../src/index.ts';

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const captured: LlmChatInput[] = [];
/** recordContext 捕获面（session 服务替身） */
const recorded: Array<{ id: string; agent: string; content: string; source: string; label?: string }> = [];

function scriptedProvider() {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      captured.push(input);
      yield { delta: 'ok' };
      yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
    },
  });
}

/** agents 替身（settingsOf 恒 undefined——无白名单） */
function agentsStubRow() {
  return {
    name: 'agents-stub',
    apply(c: Context) {
      c.provide('agents', { settingsOf: () => undefined });
    },
  };
}

/** session 替身行：recordContext 捕获到数组 */
function sessionStubRow() {
  return {
    name: 'session-stub',
    apply(c: Context) {
      c.provide('session', {
        recordContext(id: string, agent: string, content: string, extra: { source: string; label?: string }) {
          recorded.push({ id, agent, content, source: extra.source, ...(extra.label !== undefined ? { label: extra.label } : {}) });
        },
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
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const tmps: string[] = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1249-'));
  tmps.push(dir);
  return dir;
}

function mkSkill(root: string, name: string): void {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + name + ' 测试技能\n---\n正文', 'utf-8');
}

async function boot(root: string, sessionRow: unknown = sessionStubRow()) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, {
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) {
      c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] });
    },
  }, agentsStubRow(), loopRow, sessionRow]) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  const fiber = ctx.plugin(skillRow as any, { root });
  await fiber;
  fibers.push(fiber);
  booted.push({ ctx, fibers });
  return ctx;
}

describe('ac-skill 目录注入（before-run 指纹注入）', () => {
  it('首 run：目录注入面进入消息数组 + 消费点事件（meta 随行）；system 无 <available_skills>', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = await boot(root);
    const consumed: Array<{ injectSource: string; label?: string }> = [];
    ctx.on('loop/inject-consumed', (_agent, _conv, _run, items) => {
      for (const c of items) consumed.push({ injectSource: c.meta.injectSource, ...(c.meta.label !== undefined ? { label: c.meta.label } : {}) });
    });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // system 全静态（无 SKILLS 段；ENV_PLATFORM 静态段随 agent-loop 恒在）
    const system = String(captured[0].messages[0].content);
    const platform = ctx.agentLoop.sectionText('ENV_PLATFORM', { model: 'mock-1', messages: [] } as never);
    const security = ctx.agentLoop.sectionText('GUIDELINES_SECURITY', { model: 'mock-1', messages: [] } as never);
    expect(system).toBe('BASE\n\n' + platform + '\n\n' + security);
    expect(system).not.toContain('<available_skills>');
    // 消费点事件（落账面输入）source=skill + label
    expect(consumed).toHaveLength(1);
    expect(consumed[0].injectSource).toBe('skill');
    expect(consumed[0].label).toBe('技能目录');
    // 注入体（wrapSystemReminder 包裹）在信封尾
    const last = captured[0].messages.at(-1);
    expect(String(last?.content)).toContain('<system-reminder>');
    expect(String(last?.content)).toContain('<available_skills>');
    expect(String(last?.content)).toContain('demo-skill');
    // 锚文件落盘
    expect(fs.existsSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'))).toBe(true);
  });

  it('指纹未变（第二 run）：零注入（锚命中跳过）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = await boot(root);
    let consumptions = 0;
    ctx.on('loop/inject-consumed', () => { consumptions++; });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(consumptions).toBe(1); // 仅首 run
    const last = captured[1].messages.at(-1);
    expect(String(last?.content)).toBe('again'); // 尾部仍是用户消息——未注入
  });

  it('目录新增技能（指纹变化）：下一 run 直接可见并重注（无缓存，无需 refresh/重启）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = await boot(root);
    const contents: string[] = [];
    ctx.on('loop/inject-consumed', (_a, _c, _r, items) => {
      for (const c of items) contents.push(String(c.message.content));
    });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    mkSkill(root, 'another-skill');
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'new' }],
    });
    expect(contents).toHaveLength(2); // 首注 + 变化重注
    expect(contents[1]).toContain('another-skill');
  });

  it('三源全空：不注入不落账（load_skill 空态线索兜底）', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    const ctx = await boot(root);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'))).toBe(false);
  });

  it('dryRun → 不落账不写锚', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = await boot(root);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'c-dry',
      messages: [], dryRun: true,
    });
    expect(recorded).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'))).toBe(false);
  });

  it('ledger 行未装 → 注入照常（模型可见性优先），锚指纹自防重', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const row of [toolsRow, llmRow, {
      name: 'mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', scriptedProvider(), { models: ['mock-1'] });
      },
    }, agentsStubRow(), loopRow]) {
      const fiber = ctx.plugin(row as any);
      await fiber;
      fibers.push(fiber);
    }
    const fiber = ctx.plugin(skillRow as any, { root });
    await fiber;
    fibers.push(fiber);
    booted.push({ ctx, fibers });
    let consumptions = 0;
    ctx.on('loop/inject-consumed', () => { consumptions++; });
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    // 注入面在场即注入（消费点事件照发——落账方缺席 = 组合选择）；
    // 防重由锚指纹承担（第二 run 同指纹跳过）
    expect(consumptions).toBe(1);
    expect(fs.existsSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'))).toBe(true);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(consumptions).toBe(1); // 锚命中——不重注
  });

  it('无会话键（loop 直连）→ 不注入不写锚', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    const ctx = await boot(root);
    await ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(recorded).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'))).toBe(false);
  });

  it('锚命中但回放读面无目录行（压缩出清）→ 重注同字节目录；读面在场 → 不重注', async () => {
    captured.length = 0;
    recorded.length = 0;
    const root = tmpRoot();
    mkSkill(root, 'demo-skill');
    // 回放读面替身（账本最小面）：records() 按回放口径投影——被压缩边界
    // shadow 的行不出现（ac-ledger recordsFor）；消费点行经
    // loop/inject-consumed 入账。
    const replay: Array<{ source: string; content: string }> = [];
    const ctx = await boot(root, {
      name: 'session-replay-stub',
      apply(c: Context) {
        c.provide('session', { records: async () => [...replay] });
        c.on('loop/inject-consumed', (_a: string | undefined, _c: string | undefined, _r: string | undefined, items: Array<{ message: { content?: unknown }; meta: { injectSource: string } }>) => {
          for (const c of items) replay.push({ source: c.meta.injectSource, content: String(c.message.content) });
        });
      },
    });
    const blocks: string[] = [];
    ctx.on('loop/inject-consumed', (_a, _c, _r, items) => {
      for (const c of items) blocks.push(String(c.message.content));
    });
    const run = (text: string) => ctx.agentLoop.run({
      model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1',
      messages: [{ role: 'user', content: text }],
    });
    await run('hi');
    await run('again');
    expect(blocks).toHaveLength(1); // 首注；第二 run 锚命中且回放在场 → 不重注
    replay.length = 0; // 压缩：目录行被边界 shadow，读面不投影该行（锚仍命中）
    await run('after-compaction');
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toBe(blocks[0]); // 同字节目录重注（落新代尾）
    await run('next');
    expect(blocks).toHaveLength(2); // 重注行已回放在场 → 回到稳态
  });
});
