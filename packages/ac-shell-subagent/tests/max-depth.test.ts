// ============================================================
// max-depth.test.ts —— 递归深度上限的声明面读取（cr-1764）
//
// settings['subagent'].maxDepth 进声明面后（全局层「协作与委派」节 / Agent 层
// 「行配置」分区同一键），消费方 maxDepth() 对 settingsOf 合成值的解析行为锁：
// 缺省 1 / 正整数取整 / 非法值（<1 / 非数 / 非对象）回落缺省——评审 P3 补行为锁。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import { makeSubagentRow, type ShellSubagentService } from '../src/service.ts';
import { DEFAULT_MAX_DEPTH } from '../src/defaults.ts';

const ROOT = path.join('sandbox', 'test-max-depth-' + process.pid);

/** cr-1766：ShellSubagentService 是 cordis Service 子类——构造即 ctx.set('subagents')，
 *  须经 ctx.plugin 装配（fiber 内 provide 服务名）；裸 new Context() + new Service()
 *  不是合法构造路径（set 报 without provide，cr-1764 首写踩坑）。服务桩同样在
 *  plugin fiber 内 provide（与 cr1381 bootTree 同形）。 */
async function boot(settingsOf: (id: string, key?: string) => unknown): Promise<{ svc: ShellSubagentService; dispose: () => Promise<void> }> {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  fibers.push(ctx.plugin({
    name: 'mock-tools', apply(c: Context) { c.provide('tools', { register: () => {} }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agents', apply(c: Context) { c.provide('agents', { settingsOf }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin({
    name: 'mock-agent-loop', apply(c: Context) { c.provide('agentLoop', { registerPromptSection: () => () => {} }); },
  } as never, undefined as never));
  fibers.push(ctx.plugin(makeSubagentRow({ dataRoot: ROOT, agentId: 'a', catalogFile: path.join(ROOT, 'catalog.json'), shellRows: [] })));
  for (const f of fibers) await f;
  return {
    svc: ctx.get('subagents', false) as unknown as ShellSubagentService, // cr-1809：cordis 注册表类型与本服务类不重叠——经 unknown 中转（测试桩，运行时同形）
    dispose: async () => { for (const f of fibers.reverse()) await f.dispose(); },
  };
}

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
});
