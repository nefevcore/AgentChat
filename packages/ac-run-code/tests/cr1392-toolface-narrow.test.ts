// ============================================================
// cr-1392 F2 数据面：resolveEffectiveTools 读会话快照收窄
//   tc-programmatic 下子任务的 spawn 收窄此前完全失效（投影取全量
//   注册面）——tester 二测实证：tools:[] 的纯推理子仍能调 math、
//   tools:['math'] 的子仍能 read。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as helpRow from 'ac-help';
import * as conversationRow from 'ac-shell-conversation';
import * as ledgerRow from 'ac-ledger';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { writeAgentConfig, writePluginConfigAt } from 'ac-agents-core';
import { resolveEffectiveTools } from 'ac-agents';

const ROOT = path.join('sandbox', 'test-f2-narrow-' + process.pid);
const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot(): Promise<Context> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  // conversation 行 inject ['agentLoop','ledger','tools']——三者齐备才 ACTIVE
  fibers.push(await ctx.plugin(toolsRow as never, undefined as never));
  fibers.push(await ctx.plugin(helpRow as never, undefined as never)); // cr-1934：help 能力行（discover tc-base only）
  fibers.push(await ctx.plugin(llmRow as never, undefined as never));
  fibers.push(await ctx.plugin(loopRow as never, undefined as never));
  writeAgentConfig(ROOT, { id: 'papa', model: 'mock', rows: ['fs-tools', 'math'] } as never);
  fibers.push(await ctx.plugin(ledgerRow.makeLedgerRow({ dataRoot: ROOT, agentId: 'papa' }) as never, undefined as never));
  fibers.push(await ctx.plugin(conversationRow.makeConversationRow({
    dataRoot: ROOT, agentId: 'papa',
    rowToolFace: () => ({ 'fs-tools': ['read', 'write', 'edit'], math: ['math'] }),
  }) as never, undefined as never));
  for (const f of fibers) await f;
  booted.push({ ctx, fibers });
  // 注册工具（对应两行展开）
  for (const name of ['read', 'write', 'edit', 'math']) {
    ctx.tools.register({ name, description: name, parameters: { type: 'object', properties: {} }, async execute() { return { ok: true }; } });
  }
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const SID = '0198d4c1-0000-7000-8000-000000000001';
function writeSnap(tools: string[]): void {
  const dir = path.join(ROOT, 'agents', 'papa', 'sessions', SID);
  fs.mkdirSync(dir, { recursive: true });
  writePluginConfigAt(dir, 'session', { origin: 'subagent', tools });
}

describe('cr-1392 F2：resolveEffectiveTools 读会话快照收窄', () => {
  it('无快照 → 全量注册面（普通 tc-programmatic 会话行为不变）', async () => {
    const ctx = await boot();
    const names = resolveEffectiveTools(ctx, 'papa', 'no-such-conv').map((t) => t.name).sort();
    // papa 无 toolMode → tc-base：help（discover tc-base only）进投影面（cr-1934：投影过 discoverTools，
    // 不再靠 PROJECTION_EXCLUDE 硬编码剔除）
    expect(names).toEqual(['edit', 'help', 'math', 'read', 'write']);
    // tc-programmatic 会话：help 不可发现 → 不进投影（SDK 内置 tools.help 覆盖）
    writePluginConfigAt(path.join(ROOT, 'agents', 'papa', 'sessions', SID), 'session', { origin: 'subagent', tools: ['fs-tools', 'math'], toolMode: 'tc-programmatic' } as never);
    const prog = resolveEffectiveTools(ctx, 'papa', SID).map((t) => t.name).sort();
    expect(prog).toEqual(['edit', 'math', 'read', 'write']);
  });

  it('快照 tools=[math] → 只剩 math（spawn 收窄生效）', async () => {
    const ctx = await boot();
    writeSnap(['math']);
    const names = resolveEffectiveTools(ctx, 'papa', SID).map((t) => t.name);
    expect(names).toEqual(['math']);
  });

  it('快照 tools=[] → 空面（纯推理子 Agent 什么都调不了）', async () => {
    const ctx = await boot();
    writeSnap([]);
    const names = resolveEffectiveTools(ctx, 'papa', SID).map((t) => t.name);
    expect(names).toEqual([]);
  });

  it('快照 tools 含父没有的行 → 仍按父面（spawn ⊆ 父授权不可越界）', async () => {
    const ctx = await boot();
    writeSnap(['shell-tools']); // 父没装这行
    const names = resolveEffectiveTools(ctx, 'papa', SID).map((t) => t.name);
    expect(names).toEqual([]); // 交集为空
  });
});
