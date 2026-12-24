// ============================================================
// model-ref-source.test.ts —— llm-pool 向 settings 注册的池模型选项源（cr-1987）
// ============================================================
import { describe, it, expect } from 'vitest';
import { createModelRefSource } from '../client/modelRefSource.ts';

/** rpc 桩：config/get 回预置池；llm/models 按 params.name 路由（数组 = 结果 / Error = 抛） */
function stubRpc(pools: unknown, models: Record<string, string[] | Error> = {}) {
  const calls: string[] = [];
  const rpc = {
    call: async (method: string, params?: Record<string, unknown>) => {
      calls.push(method + (params?.name ? ':' + String(params.name) : ''));
      if (method === 'config/get') return { config: { llmProviders: pools } };
      if (method === 'llm/models') {
        const hit = models[String(params?.name)];
        if (hit instanceof Error) throw hit;
        return { models: hit ?? [] };
      }
      throw new Error('unexpected rpc: ' + method);
    },
  };
  return { calls, rpc: rpc as never };
}

const settle = () => new Promise((r) => setTimeout(r, 10));

describe('createModelRefSource（辅助模型下拉的池选项源）', () => {
  it('装载前只有「未设置」项（不闪「暂无可选模型」）；装载后按连接分组、文案 name@model、「连接默认」项（p@）不进；ensure 多次只拉一次', async () => {
    const { calls, rpc } = stubRpc({ zai: { base_url: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-5.4', models: ['glm-5.4', 'glm-4.6'] }, gw: { models: ['g-1'] } });
    const src = createModelRefSource(rpc);
    expect(src.options('会话模型')).toEqual([{ value: '', label: '会话模型' }]);
    src.ensure();
    src.ensure();
    await settle();
    expect(calls).toEqual(['config/get']); // 有清单的连接不补拉
    expect(src.options('会话模型')).toEqual([
      { value: '', label: '会话模型' },
      { value: 'zai@glm-5.4', label: 'zai@glm-5.4', prefix: 'zai@', group: 'zai', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'zai@glm-4.6', label: 'zai@glm-4.6', prefix: 'zai@', icon: 'si-zai', iconColor: '#134cff' },
      { value: 'gw@g-1', label: 'gw@g-1', prefix: 'gw@', group: 'gw' },
    ]);
  });

  it('无清单的连接补拉一次后渐进进选项；池不可读 → 保持「未设置」单项、不抛', async () => {
    const { rpc } = stubRpc({ fresh: {} }, { fresh: ['f-1'] });
    const src = createModelRefSource(rpc);
    src.ensure();
    await settle();
    expect(src.options('默认').map((o) => o.value)).toEqual(['', 'fresh@f-1']);
    const broken = createModelRefSource({ call: async () => { throw new Error('RPC 不可用'); } } as never);
    expect(() => broken.ensure()).not.toThrow();
    await settle();
    expect(broken.options('默认')).toEqual([{ value: '', label: '默认' }]);
  });

  it('空池 / 无可见清单：默认项后出禁选说明项（同 Agent 模型下拉口径）', async () => {
    const { rpc } = stubRpc({ nocache: {} });
    const src = createModelRefSource(rpc);
    src.ensure();
    await settle();
    const opts = src.options('默认');
    expect(opts).toHaveLength(2);
    expect(opts[1]!.disabled).toBe(true);
  });
});
