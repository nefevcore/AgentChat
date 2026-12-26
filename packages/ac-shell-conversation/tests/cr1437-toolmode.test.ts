// cr-1437 工具模式固化：判定会话在 tc-programmatic Agent 下工具面不被扩展档吃掉
// （narrowToolsByMode 在扩展档下只留入口工具 run_code——快照 rows 的直调
//  工具必须靠 toolMode=tc-base 固化保住，否则前台判定会话拿不到 dispatch_task）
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

describe('cr-1437 真投递链（merge 面回归锁）', () => {
  it('首信 meta.toolMode → recordSessionOrigin → 盘面 merge 落键', async () => {
    // seed：admin 为 tc-programmatic（真险情形态——快照 toolMode 不落则工具面被吃）
    const { writeAgentConfig } = await import('ac-agents-core');
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock-1', toolMode: 'tc-programmatic' } as never,
      { shellRows: [] });
    const ctx = new Context();
    const fibers: import('@agentchat/cordis').Fiber[] = [];
    for (const row of [toolsRow, llmRow, loopRow]) fibers.push(ctx.plugin(row as never, undefined as never));
    fibers.push(ctx.plugin({
      name: 'mock-provider-2',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', () => ({
          stream: async function* () {
            yield { delta: 'ok' };
            yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
          },
        }), { models: ['mock-1'] });
      },
    }));
    fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'admin' })));
    fibers.push(ctx.plugin(makeConversationRow({ dataRoot: ROOT, agentId: 'admin' })));
    for (const f of fibers) await f;
    try {
      const conv = ctx.get('conversation', false) as unknown as {
        receiveEnvelope(env: unknown, opts?: { fresh?: boolean }): Promise<unknown>,
      };
      // cr-1520 C1：inbound 判定投递 = 事件信封（首信 meta 携 tools/toolMode——recordSessionOrigin 落快照）
      const { makeEventEnvelope: mkEvent } = await import('ac-envelope-core');
      const env = mkEvent({
        uuid: 'rconv-x1',
        requestId: 'in-1',
        to: 'admin',
        origin: 'inbound',
        text: '[入向消息 · qq-main] 来自测试用户',
        payload: { meta: { inboundRequestId: 'b-1', tools: ['dispatch_task', 'list_conversations'], toolMode: 'tc-base' } },
      });
      const outcome = await conv.receiveEnvelope(env, { fresh: true });
      expect(String(outcome)).toBe('settled'); // run 走通（run 完成后快照已在盘）
      await new Promise((r) => setTimeout(r, 300));
      const sdir = path.join(ROOT, 'agents', 'admin', 'sessions', 'rconv-x1');
      const snapFile = path.join(sdir, 'session.json');
      if (!fs.existsSync(snapFile)) {
        // 诊断：run 起没起（messages.jsonl 存在 = run 走过）
        const hasMsg = fs.existsSync(path.join(sdir, 'messages.jsonl'));
        throw new Error('session.json 未落（messages.jsonl=' + hasMsg + '）——run ' + (hasMsg ? '起了但快照没写' : '未起')); 
      }
      // 文件扁平形态（writePluginConfigAt 直写 value；readPluginConfigsAt 才包一层）
      const raw = JSON.parse(fs.readFileSync(snapFile, 'utf8')) as Record<string, unknown>;
      expect(raw.tools).toEqual(['dispatch_task', 'list_conversations']);
      expect(raw.toolMode).toBe('tc-base'); // 本洞回归锁：merge 白名单曾漏此键
    } finally {
      for (const f of fibers.reverse()) await f.dispose();
    }
  });

  it('cr-1906 首信 meta.model 先于 run 装配落快照——跨壳发起会话的首个 run 即按它取模型', async () => {
    const { writeAgentConfig } = await import('ac-agents-core');
    // Agent 级模型 mock-1：首信 meta.model 未及落盘则回落它（事故形态——inbound
    // dispatch_task 模板指定的按量连接落空，回落订阅模型撞额度 429/1310）
    writeAgentConfig(ROOT, { id: 'admin', model: 'mock-1' } as never, { shellRows: [] });
    let viaTemplate = false; // 模板模型所在连接的工厂被调用 = run 请求带了它
    const ctx = new Context();
    const fibers: import('@agentchat/cordis').Fiber[] = [];
    for (const row of [toolsRow, llmRow, loopRow]) fibers.push(ctx.plugin(row as never, undefined as never));
    fibers.push(ctx.plugin({
      name: 'mock-providers-cr1906',
      inject: ['llm'],
      apply(c: Context) {
        const stream = async function* () {
          yield { delta: 'ok' };
          yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
        };
        c.llm.register('mock', () => ({ stream }), { models: ['mock-1'] });
        c.llm.register('pool-tpl', () => { viaTemplate = true; return { stream }; }, { models: ['tpl-1'] });
      },
    }));
    fibers.push(ctx.plugin(makeLedgerRow({ dataRoot: ROOT, agentId: 'admin' })));
    fibers.push(ctx.plugin(makeConversationRow({ dataRoot: ROOT, agentId: 'admin' })));
    for (const f of fibers) await f;
    try {
      const conv = ctx.get('conversation', false) as unknown as {
        receiveEnvelope(env: unknown, opts?: { fresh?: boolean }): Promise<unknown>,
      };
      const { makeEventEnvelope: mkEvent } = await import('ac-envelope-core');
      // 与 inbound dispatchNew 派活信封同形：事件信封 + payload.meta.model（模板物化）
      const env = mkEvent({
        uuid: 'rconv-x2',
        requestId: 'in-2',
        to: 'admin',
        origin: 'inbound',
        text: '[入向消息 · webui] 重试：切按量模型',
        payload: { meta: { inboundRequestId: 'b-2', model: 'pool-tpl@tpl-1' } },
      });
      const outcome = await conv.receiveEnvelope(env, { fresh: true });
      expect(String(outcome)).toBe('settled');
      // 回归锁：此前 recordSessionOrigin 在 effectiveConfigOf 之后——首 run 读到空快照，
      // 回落 Agent 的 mock-1，模板 model 只对后续 run 生效
      expect(viaTemplate).toBe(true);
    } finally {
      for (const f of fibers.reverse()) await f.dispose();
    }
  });
});
