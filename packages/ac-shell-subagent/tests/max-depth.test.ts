// ============================================================
// max-depth.test.ts —— 递归深度上限：声明面读取（cr-1764）+ 同壳链闸（cr-1969）
//
// settings['subagent'].maxDepth 进声明面后（全局层「协作与委派」节 / Agent 层
// 「行配置」分区同一键），消费方 maxDepth() 对 settingsOf 合成值的解析行为锁：
// 缺省 1 / 正整数取整 / 非法值（<1 / 非数 / 非对象）回落缺省——评审 P3 补行为锁。
// cr-1969：闸从 target 路径移至同壳 spawnInProcess 入口——按 replyConversation 上溯
// subagent 会话链计深度；顶层放行、子到上限拒、maxDepth=2 子放行；子快照含 subagent 行。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { writeAgentConfig } from 'ac-agents-core';
import { makeSubagentRow, type ShellSubagentService } from '../src/service.ts';
import { DEFAULT_MAX_DEPTH } from '../src/defaults.ts';
import { spawnChainDepth } from '../src/inherit.ts';

const ROOT = path.join('sandbox', 'test-max-depth-' + process.pid);
const SHELL_ROWS = ['fs-tools', 'subagent'].map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');

/** cr-1766：ShellSubagentService 是 cordis Service 子类——构造即 ctx.set('subagents')，
 *  须经 ctx.plugin 装配（fiber 内 provide 服务名）；裸 new Context() + new Service()
 *  不是合法构造路径（set 报 without provide，cr-1764 首写踩坑）。服务桩同样在
 *  plugin fiber 内 provide（与 cr1381 bootTree 同形）。 */
async function boot(settingsOf: (id: string, key?: string, cid?: string) => unknown, options: { spawn?: boolean } = {}): Promise<{ svc: ShellSubagentService; tools: typeof tools; snapshots: Array<Record<string, unknown>>; dispose: () => Promise<void> }> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const snapshots: Array<Record<string, unknown>> = [];
  const tools: Record<string, { execute: (a: Record<string, unknown>, c: unknown) => Promise<{ ok: boolean; error?: string; output?: Record<string, unknown> }> }> = {};
  fibers.push(ctx.plugin({
    name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: (d: { name: string }) => { tools[d.name] = d as never; }, list: () => [{ name: 'spawn_subagent' }] }); },
  } as never, undefined as never));
  if (options.spawn) {
    fibers.push(ctx.plugin({
      name: 'mock-conversation', apply(c: Context) {
        c.provide('conversation', {
          writeSessionSnapshot: (_uuid: string, snap: Record<string, unknown>) => { snapshots.push(snap); },
          deliver: async () => ({}),
          isRunActive: () => false,
          interrupt: () => true,
        });
      },
    } as never, undefined as never));
  }
  fibers.push(ctx.plugin({
    name: 'mock-agents', apply(c: Context) { c.provide('agents', { settingsOf }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: () => () => {} }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: CATALOG, shellRows: options.spawn ? SHELL_ROWS : [] })));
  for (const f of fibers) await f;
  return {
    tools,
    snapshots,
    svc: ctx.get('subagents', false) as unknown as ShellSubagentService, // cr-1809：cordis 注册表类型与本服务类不重叠——经 unknown 中转（测试桩，运行时同形）
    dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); },
  };
}

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, 'agents', 'a'), { recursive: true });
  writeAgentConfig(ROOT, { id: 'a', model: 'mock-1' } as never, { shellRows: SHELL_ROWS.map((r) => ({ ...r, path: undefined })) });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** 会话快照占位：origin=subagent + replyConversation（同壳任务链的盘面词） */
function snapSession(id: string, reply: string): void {
  fs.mkdirSync(path.join(ROOT, 'agents', 'a', 'sessions', id), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'agents', 'a', 'sessions', id, 'session.json'), JSON.stringify({ origin: 'subagent', replyConversation: reply }));
}

describe('cr-1969 同壳递归闸：按 replyConversation 上溯 subagent 会话链计深度', () => {
  it('spawnChainDepth 纯函数：顶层 0；子 1；孙 2；非 subagent origin 止；链断 / 环 guard 止', () => {
    const links: Record<string, { origin?: unknown; replyConversation?: unknown }> = {
      top: { origin: 'direct' }, s1: { origin: 'subagent', replyConversation: 'top' },
      s2: { origin: 'subagent', replyConversation: 's1' }, broken: { origin: 'subagent', replyConversation: 'nope' },
      loop: { origin: 'subagent', replyConversation: 'loop' },
    };
    const read = (cid: string) => links[cid];
    expect(spawnChainDepth(read, 'top')).toBe(0);
    expect(spawnChainDepth(read, undefined)).toBe(0);
    expect(spawnChainDepth(read, 's1')).toBe(1);
    expect(spawnChainDepth(read, 's2')).toBe(2);
    expect(spawnChainDepth(read, 'broken')).toBe(1);
    expect(spawnChainDepth(read, 'loop')).toBe(16);
  });

  it('闸行为：顶层会话放行（快照 tools 含 subagent 行）；子会话 maxDepth=1 → 拒（零快照零投递）；maxDepth=3 → 孙放行', async () => {
    snapSession('s1', 'top');
    snapSession('s2', 's1');
    const t = await boot((_id, key, cid) => (key === 'subagent' ? { maxDepth: cid === 's2' ? 3 : 1 } : undefined), { spawn: true });
    try {
      const svc = t.svc as unknown as { spawnOp(i: object): Promise<{ childId: string }> };
      // 服务面直接调用：会话键经 replyConversation 入参（第四段 L1——不再依赖工具调用时才记录的 currentConversationId）
      // 顶层：放行，且继承面含 subagent 行（cr-762 恒撤——子面可见 spawn_subagent）
      const top = await svc.spawnOp({ task: '顶层派活', replyConversation: 'top' });
      expect(t.snapshots[0]).toMatchObject({ origin: 'subagent', tools: ['fs-tools', 'subagent'] });
      expect(String(top.childId)).toMatch(/^[0-9a-f-]{36}$/);
      // 子（深度 1 = 上限 1）：拒，且不写快照
      await expect(svc.spawnOp({ task: '子再派', replyConversation: 's1' })).rejects.toThrow('子 Agent 递归深度超限（本会话已是第 1 层，上限 1）');
      expect(t.snapshots).toHaveLength(1);
      // 孙（深度 2 < 上限 3）：放行
      await svc.spawnOp({ task: '孙派活', replyConversation: 's2' });
      expect(t.snapshots).toHaveLength(2);
    } finally { await t.dispose(); }
  });

  it('工具面：到底的子会话调 spawn_subagent → ok:false（文案指路 settings.subagent.maxDepth）；顶层同参数放行', async () => {
    snapSession('s1', 'top');
    const t = await boot(() => undefined, { spawn: true });
    try {
      const denied = await t.tools.spawn_subagent!.execute({ task: 'x' }, { agentId: 'a', conversationId: 's1' } as never);
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('settings.subagent.maxDepth');
      expect(t.snapshots).toEqual([]);
      const ok = await t.tools.spawn_subagent!.execute({ task: 'x' }, { agentId: 'a', conversationId: 'top' } as never);
      expect(ok.ok).toBe(true);
      expect(ok.output?.subagent_id).toMatch(/^[0-9a-f-]{36}$/);
    } finally { await t.dispose(); }
  });
});

describe('cr-1764 · subagent.maxDepth 读取', () => {
  const depthOf = (svc: ShellSubagentService) => (svc as unknown as { maxDepth(): number }).maxDepth();

  it('settingsOf 缺席 → DEFAULT_MAX_DEPTH（声明缺省与实现兜底同源）', async () => {
    expect(DEFAULT_MAX_DEPTH).toBe(1);
    const t = await boot(() => undefined);
    try { expect(depthOf(t.svc)).toBe(1); } finally { await t.dispose(); }
  });

  it('settingsOf 合成值（全局层 ∪ Agent 层）给正整数 → 取整生效；<1 / 非数 / 非对象 → 回落缺省', async () => {
    const t = await boot((_id: string, key?: string) => (key === 'subagent' ? { maxDepth: 3 } : undefined));
    try { expect(depthOf(t.svc)).toBe(3); } finally { await t.dispose(); }
    // 其余形态共用一次装配（settingsOf 按调用序轮换答案）
    const answers: unknown[] = [{ maxDepth: 2.9 }, { maxDepth: 0 }, { maxDepth: '3' }, 'bogus', null];
    let i = 0;
    const t2 = await boot(() => answers[i++ % answers.length]);
    try {
      expect(depthOf(t2.svc)).toBe(2); // floor
      expect(depthOf(t2.svc)).toBe(1); // <1
      expect(depthOf(t2.svc)).toBe(1); // 字符串不认
      expect(depthOf(t2.svc)).toBe(1); // 非对象
      expect(depthOf(t2.svc)).toBe(1); // null
    } finally { await t2.dispose(); }
  });

  // cr-1812：工作区层按发起会话键取——settingsOf 第三参 = 工具调用所在会话
  //（currentConversationId，execute 入口赋值）；子任务会话（uuid 新键）无 W 层
  // 自然回落，语义正确。
  it('cr-1812 工作区层：currentConversationId 作为第三参传入 settingsOf；无会话 → 不传', async () => {
    const seen: Array<[string | undefined, string | undefined]> = [];
    const t = await boot((_id: string, key?: string, cid?: string) => {
      if (key === 'subagent') seen.push([key, cid]);
      return cid === 'conv-w' ? { maxDepth: 4 } : { maxDepth: 2 };
    });
    try {
      expect(depthOf(t.svc)).toBe(2); // 无会话 → 第三参 undefined
      (t.svc as unknown as { currentConversationId: string | undefined }).currentConversationId = 'conv-w';
      expect(depthOf(t.svc)).toBe(4); // 挂载会话 → W 层值
      expect(seen.every(([, cid]) => cid === undefined || cid === 'conv-w')).toBe(true);
    } finally { await t.dispose(); }
  });
});
