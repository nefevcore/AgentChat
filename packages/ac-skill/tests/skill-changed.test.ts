// ============================================================
// ac-skill/tests/skill-changed.test.ts —— cr-1465
//   已加载技能变更通知：模型手里版本（历史注入体正文指纹，records 读面）
//   ≠ 磁盘当前版本 → before-run 注入 [技能变更] 通知行（不自动重注正文），
//   Agent 自行决定重新 load_skill；同一变更只提一次（锚 loaded: name→目标指纹）。
//   配套：目录指纹纳入 SKILL.md 正文指纹——正文改动也重注目录卡；
//   跨 run 去重改「同名且同版本在场才跳过」。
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

type Row = { role: string; source?: string; agent_id?: string; content: string };

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
const tmps: string[] = [];

function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1465-'));
  tmps.push(dir);
  return dir;
}

function mkSkill(root: string, name: string, body = '正文'): void {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + name + ' 测试技能\n---\n' + body, 'utf-8');
}

function scriptedProvider(captured: LlmChatInput[]) {
  return () => ({
    stream: async function* (input: LlmChatInput): AsyncIterable<LlmStreamChunk> {
      captured.push(input);
      yield { delta: 'ok' };
      yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
    },
  });
}

/** 带历史读面的 session 替身（账本最小面）：records() 回放 recordContext 落过的行
 *  + 注入面消费点行（订阅 loop/inject-consumed——模拟 ac-ledger 落账；cr-1645 起
 *  目录注入的回放在场判定依赖此读面） */
function sessionStubRow() {
  return {
    name: 'session-stub',
    apply(c: Context) {
      const rows = new Map<string, Row[]>();
      c.provide('session', {
        records: async (id: string) => rows.get(id) ?? [],
        recordContext(id: string, agent: string, content: string, extra: { source: string; label?: string }) {
          const list = rows.get(id) ?? [];
          list.push({ role: 'context', source: extra.source, agent_id: agent, content });
          rows.set(id, list);
        },
      });
      c.on('loop/inject-consumed', (agent: string | undefined, conversationId: string | undefined, _runId: string | undefined, consumed: Array<{ message: { content?: unknown }; meta: { injectSource: string } }>) => {
        if (conversationId === undefined) return;
        const list = rows.get(conversationId) ?? [];
        for (const c of consumed) list.push({ role: 'context', source: c.meta.injectSource, agent_id: agent ?? '', content: String(c.message.content) });
        rows.set(conversationId, list);
      });
    },
  };
}

async function boot(root: string, history: Row[]) {
  const captured: LlmChatInput[] = [];
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, {
    name: 'mock-provider',
    inject: ['llm'],
    apply(c: Context) { c.llm.register('mock', scriptedProvider(captured), { models: ['mock-1'] }); },
  }, {
    name: 'agents-stub',
    apply(c: Context) { c.provide('agents', { settingsOf: () => undefined }); },
  }, loopRow, sessionStubRow()]) {
    const fiber = ctx.plugin(row as any);
    await fiber;
    fibers.push(fiber);
  }
  // 预置历史注入行（模拟此前 run 落账的技能正文）
  const session = ctx.get('session') as unknown as { recordContext(id: string, agent: string, content: string, extra: { source: string }): void };
  for (const h of history) session.recordContext('u~a1', h.agent_id ?? 'a1', h.content, { source: h.source ?? 'skill' });
  const fiber = ctx.plugin(skillRow as any, { root });
  await fiber;
  fibers.push(fiber);
  booted.push({ ctx, fibers });
  const labels: string[] = [];
  const bodies: string[] = [];
  ctx.on('loop/inject-consumed', (_a, _c, _r, items) => {
    for (const c of items) { labels.push(c.meta.label ?? ''); bodies.push(String(c.message.content)); }
  });
  return { ctx, labels, bodies, captured };
}

const runOnce = (ctx: Context, text = 'hi') => ctx.agentLoop.run({ model: 'mock-1', system: 'BASE', agent: 'a1', conversationId: 'u~a1', messages: [{ role: 'user', content: text }] });

const loadedRow = (name: string, body: string): Row => ({
  role: 'context', source: 'skill', agent_id: 'a1',
  content: '<system-reminder>已加载\n<skill_content name="' + name + '">\n' + body + '\n</skill_content></system-reminder>',
});

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ac-skill 已加载技能变更通知（cr-1465）', () => {
  it('历史注入体正文 ≠ 磁盘当前正文 → 注入 [技能变更]（无 <skill_content> 重注）；同一变更第二 run 不重复', async () => {
    const root = tmpRoot();
    mkSkill(root, 'demo-skill', '新版本正文');
    const { ctx, labels, bodies } = await boot(root, [loadedRow('demo-skill', '旧版本正文')]);
    await runOnce(ctx);
    const changeLabels = labels.filter((l) => l.startsWith('技能变更'));
    expect(changeLabels).toEqual(['技能变更 demo-skill']);
    const notice = bodies[labels.indexOf(changeLabels[0]!)];
    expect(notice).toContain('[技能变更]');
    expect(notice).toContain('demo-skill');
    expect(notice).toContain('load_skill');
    expect(notice).not.toContain('<skill_content'); // 通知不是正文重注
    // Agent 没理它 → 第二 run 不重复通知（锚 loaded 记「已通知的目标指纹」）
    await runOnce(ctx, 'again');
    expect(labels.filter((l) => l.startsWith('技能变更'))).toHaveLength(1);
    const anchors = JSON.parse(fs.readFileSync(path.join(root, 'files', 'a1', 'skill', '.anchors.json'), 'utf-8')) as Record<string, { catalog?: string; loaded?: Record<string, string> }>;
    expect(anchors['u~a1']?.loaded?.['demo-skill']).toMatch(/^[0-9a-f]{16}$/);
    expect(anchors['u~a1']?.catalog).toMatch(/^[0-9a-f]{16}$/);
  });

  it('Agent 收到通知后重新 load_skill → 新正文行在场（版本对齐）→ 之后零通知', async () => {
    const root = tmpRoot();
    mkSkill(root, 'demo-skill', '新版本正文');
    const { ctx, labels } = await boot(root, [loadedRow('demo-skill', '旧版本正文')]);
    await runOnce(ctx);
    expect(labels.filter((l) => l.startsWith('技能变更'))).toHaveLength(1);
    // 模拟 Agent 重载：after-execute 登记链 → 去重判据「同版本在场才跳过」——旧版本在场不算，登记通过
    ctx.emit('tool/after-execute',
      { name: 'load_skill', agentId: 'a1', conversationId: 'u~a1', runId: 'run-2', toolCallId: 'tc2', runCodeSubcall: undefined },
      { ok: true, output: { name: 'demo-skill', scope: 'global', baseDir: 'x', status: 'injected' } });
    await new Promise((r) => setTimeout(r, 20));
    const pending = (ctx.get('skills') as unknown as { subcallPending: Map<string, Map<string, unknown>> }).subcallPending;
    expect([...pending.values()].flatMap((m) => [...m.keys()])).toContain('demo-skill');
    // 新正文落账（消费点）后：版本一致 → 零通知
    const session = ctx.get('session') as unknown as { recordContext(id: string, agent: string, content: string, extra: { source: string }): void };
    session.recordContext('u~a1', 'a1', '<system-reminder>已加载\n<skill_content name="demo-skill">\n新版本正文\n</skill_content></system-reminder>', { source: 'skill' });
    (ctx.get('skills') as unknown as { subcallPending: Map<string, Map<string, unknown>> }).subcallPending.clear();
    labels.length = 0;
    await runOnce(ctx, 'after-reload');
    expect(labels.filter((l) => l.startsWith('技能变更'))).toEqual([]);
  });

  it('版本一致 → 零通知；存量纯字符串目录锚读侧归一（catalog 保留 → 不误重注）', async () => {
    const root = tmpRoot();
    mkSkill(root, 'demo-skill', '正文');
    // 先跑一 run 拿到真目录指纹，再以存量形态（纯字符串）写回——证明旧锚读得回来
    const first = await boot(root, [loadedRow('demo-skill', '正文')]);
    await runOnce(first.ctx);
    expect(first.labels.filter((l) => l.startsWith('技能变更'))).toEqual([]);
    const file = path.join(root, 'files', 'a1', 'skill', '.anchors.json');
    const structured = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, { catalog?: string }>;
    fs.writeFileSync(file, JSON.stringify({ 'u~a1': structured['u~a1']?.catalog ?? 'x' }), 'utf-8');
    first.labels.length = 0;
    await runOnce(first.ctx, 'legacy-anchor');
    expect(first.labels).toEqual([]); // 目录不重注、无变更通知
  });

  it('技能已不可见（目录删了）→ 不通知（无可重载之物）', async () => {
    const root = tmpRoot();
    const { ctx, labels } = await boot(root, [loadedRow('ghost-skill', '正文')]);
    await runOnce(ctx);
    expect(labels.filter((l) => l.startsWith('技能变更'))).toEqual([]);
  });

  it('SKILL.md 只改正文（名/描述不变）→ 目录指纹变 → 目录卡重注；第三 run 同指纹不重注', async () => {
    const root = tmpRoot();
    mkSkill(root, 'demo-skill', 'v1');
    const { ctx, labels } = await boot(root, []);
    await runOnce(ctx);
    expect(labels.filter((l) => l === '技能目录')).toHaveLength(1);
    mkSkill(root, 'demo-skill', 'v2');
    await runOnce(ctx, 'again');
    expect(labels.filter((l) => l === '技能目录')).toHaveLength(2);
    await runOnce(ctx, 'third');
    expect(labels.filter((l) => l === '技能目录')).toHaveLength(2);
  });
});
