// cr-1437 工具模式固化：判定会话在 tc-programmatic Agent 下工具面不被扩展档吃掉
// （narrowToolsByMode 在扩展档下只留入口工具 run_code——快照 rows 的直调
//  工具必须靠 toolMode=tc-base 固化保住，否则前台判定会话拿不到 dispatch）
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import { makeLedgerRow } from 'ac-ledger';
import { makeConversationRow } from '../src/service.ts';

const ROOT = path.resolve(path.join('sandbox', 'test-cr1437-tm-' + process.pid));
const UUID = '01a224ab-0000-7000-8000-00000000ff01';

beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function writeSnap(snap: Record<string, unknown>): void {
  const dir = path.join(ROOT, 'agents', 'admin', 'sessions', UUID);
  fs.mkdirSync(dir, { recursive: true });
  // 生产形态：session.json 内容即字段集（readPluginConfigsAt 按文件名做键——不再包一层）
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(snap));
}

async function boot(): Promise<{ ctx: Context; fibers: Fiber[] }> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  for (const row of [toolsRow, llmRow, loopRow]) fibers.push(ctx.plugin(row as never, undefined as never));
  fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'admin' })));
  fibers.push(ctx.plugin(makeConversationRow({ dataRoot: ROOT, agentId: 'admin' })));
  for (const f of fibers) await f;
  return { ctx, fibers };
}

describe('cr-1437 SessionSnapshot.toolMode 固化', () => {
  it('快照 toolMode=tc-base → effectiveConfigOf 覆写 Agent 的 tc-programmatic（判定会话保住直调工具面）', async () => {
    writeSnap({ toolMode: 'tc-base', tools: ['host-face-client'] });
    const { ctx, fibers } = await boot();
    try {
      const conv = ctx.get('conversation', false) as unknown as {
        effectiveConfigOf(c: Record<string, unknown>, uuid: string): Record<string, unknown>;
      };
      const eff = conv.effectiveConfigOf(
        { id: 'admin', toolMode: 'tc-programmatic', rows: { include: ['fs-tools'] } }, UUID);
      expect(eff.toolMode).toBe('tc-base');
      expect(eff.rows).toEqual(['host-face-client']);
    } finally { for (const f of fibers.reverse()) await f.dispose(); }
  });

  it('快照无 toolMode → Agent 原档位保留（普通会话零影响）', async () => {
    writeSnap({ tools: ['host-face-client'] });
    const { ctx, fibers } = await boot();
    try {
      const conv = ctx.get('conversation', false) as unknown as {
        effectiveConfigOf(c: Record<string, unknown>, uuid: string): Record<string, unknown>;
      };
      const eff = conv.effectiveConfigOf({ id: 'admin', toolMode: 'tc-programmatic' }, UUID);
      expect(eff.toolMode).toBe('tc-programmatic');
    } finally { for (const f of fibers.reverse()) await f.dispose(); }
  });

  it('快照 tc-none 同样生效（三档词都认）', async () => {
    writeSnap({ toolMode: 'tc-none' });
    const { ctx, fibers } = await boot();
    try {
      const conv = ctx.get('conversation', false) as unknown as {
        effectiveConfigOf(c: Record<string, unknown>, uuid: string): Record<string, unknown>;
      };
      const eff = conv.effectiveConfigOf({ id: 'admin', toolMode: 'tc-base' }, UUID);
      expect(eff.toolMode).toBe('tc-none');
    } finally { for (const f of fibers.reverse()) await f.dispose(); }
  });
});
