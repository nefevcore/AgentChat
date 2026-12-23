// ============================================================
// ac-client-ui-agents/tests/model-picker.test.ts —— 新建 Agent 弹窗的
// 模型单下拉数据面（cr-1723）
//
// ① 下拉值 → 创建载荷的形态映射（与 Agent 设置模型行的 raw.llm 写回一一对应，
//    服务端同落 provider / model 双字段）；② 加载编排：每次打开重拉 config/get、
//    无清单连接补拉一次并渐进上屏、在途去重、失败静默。选项构造本体在池域
//   （ac-client-ui-llm-pool/tests/pool-model-options.test.ts）。node 环境。
// ============================================================
import { describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import { modelPickerPayload, useModelPicker } from '../client/modelPicker.ts';

/** 等编排落定（fetchPools 链与 discoverPoolModels 的逐连接补拉都是微任务，多轮保险） */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) { await new Promise<void>((r) => setTimeout(r, 0)); await nextTick(); }
}

type Call = { method: string; params: Record<string, unknown> | undefined };

/** rpc 桩：config/get 回预置池；llm/models 按 params.name 路由（数组 = 结果 / Error = 抛） */
function stubRpc(pools: unknown, models: Record<string, string[] | Error> = {}) {
  const calls: Call[] = [];
  const rpc = {
    call: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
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

const values = (opts: Array<{ value: string }>) => opts.map((o) => o.value);

describe('modelPickerPayload（下拉值 → 创建载荷）', () => {
  it("'' = 不指定；'p@' = 连接显式 + 模型空（引用该连接默认模型）；'p@m' = 双显式", () => {
    expect(modelPickerPayload('')).toEqual({});
    expect(modelPickerPayload('zai@')).toEqual({ provider: 'zai' });
    expect(modelPickerPayload('zai@glm-5.4')).toEqual({ provider: 'zai', llm: { model: 'glm-5.4' } });
  });

  it("值域外的形态一律视同不指定（下拉只产 '' / 'p@' / 'p@m'——防御裸名与 '@' 在首位）", () => {
    expect(modelPickerPayload('glm-5.4')).toEqual({});
    expect(modelPickerPayload('@x')).toEqual({});
  });
});

describe('useModelPicker（加载编排）', () => {
  it('未加载 = 默认项 + 禁选说明项；加载后 = 分组选项（组首「连接默认」读出该连接默认模型）', async () => {
    const { calls, rpc } = stubRpc({ zai: { defaultModel: 'glm-5.4', models: ['glm-5.4'] }, bare: { models: ['b-2', 'b-1'] } });
    const { options, ensureLoaded } = useModelPicker('默认（全局默认模型）');
    expect(values(options.value)).toEqual(['', '__none__']);
    expect(options.value[0]!.label).toBe('默认（全局默认模型）');
    expect(options.value[1]!.disabled).toBe(true);
    ensureLoaded(rpc);
    await settle();
    expect(calls.map((c) => c.method)).toEqual(['config/get']); // 有清单的连接不补拉
    expect(values(options.value)).toEqual(['', 'zai@', 'zai@glm-5.4', 'bare@', 'bare@b-2', 'bare@b-1']);
    expect(options.value[1]!.label).toBe('zai@glm-5.4（连接默认）');
    expect(options.value[3]!.label).toBe('bare@b-2（连接默认）'); // 未设 defaultModel → 清单「最新」一项
  });

  it('无清单的连接补拉一次（不带 refresh），结果渐进上屏；失败静默——该连接不出组', async () => {
    const { calls, rpc } = stubRpc(
      { zai: { models: ['a-1'] }, fresh: {}, dead: {}, $internal: {} },
      { fresh: ['f-1', 'f-2'], dead: new Error('连接不可用') },
    );
    const { options, ensureLoaded } = useModelPicker('默认');
    ensureLoaded(rpc);
    await settle();
    expect(calls.filter((c) => c.method === 'llm/models').map((c) => c.params?.name).sort()).toEqual(['dead', 'fresh']); // 有清单 / $ 内部键不发
    expect(calls.find((c) => c.method === 'llm/models')?.params?.refresh).toBeUndefined();
    expect(values(options.value)).toEqual(['', 'zai@', 'zai@a-1', 'fresh@', 'fresh@f-1', 'fresh@f-2']);
  });

  it('在途去重：连调两次只发一次 config/get；落定后再调即重拉（每次打开重拉——「模型管理」里的变更即时可见）', async () => {
    const { calls, rpc } = stubRpc({ zai: { models: ['a-1'] } });
    const { options, ensureLoaded } = useModelPicker('默认');
    ensureLoaded(rpc);
    ensureLoaded(rpc);
    await settle();
    expect(calls).toHaveLength(1);
    ensureLoaded(rpc);
    await settle();
    expect(calls).toHaveLength(2);
    expect(values(options.value)).toEqual(['', 'zai@', 'zai@a-1']);
  });

  it('config/get 失败：静默——选项维持未加载态、不抛；之后可重试', async () => {
    const { options, ensureLoaded } = useModelPicker('默认');
    const broken = { call: async () => { throw new Error('RPC 不可用'); } };
    expect(() => ensureLoaded(broken as never)).not.toThrow();
    await settle();
    expect(values(options.value)).toEqual(['', '__none__']);
    const { rpc } = stubRpc({ zai: { models: ['a-1'] } });
    ensureLoaded(rpc);
    await settle();
    expect(values(options.value)).toEqual(['', 'zai@', 'zai@a-1']);
  });
});
