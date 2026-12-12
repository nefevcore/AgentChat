// ============================================================
// client/modelPicker.ts —— 新建 Agent 弹窗的「模型」单下拉数据面（cr-1723）
//
// 消费方 = 新建 Agent 弹窗（AgentCreateDialog——Agent 设置清单列与聊天名册两个
// 入口共用一件，cr-1726）。选项表并源池域 poolModelPickerOptions——与 Agent 设置
// 模型行同一张（默认项 / 按连接分组 / 组首「连接默认」/ 空态说明项）：新建时
// 选的形态与之后在设置页看到的形态一致，不出现「新建时选了连接、设置页却显示
// 另一种写法」的错位。
//
// 加载：弹窗打开即拉（每次打开重拉——期间在「模型管理」新增的连接、读到的清单
// 即时可见；在途去重）；无清单的连接补拉一次（discoverPoolModels，渐进上屏，
// 失败静默——该连接不出组，下次打开再试）。
// ============================================================
import { computed, ref } from 'vue';
import type { RpcClientFace } from 'ac-client-runtime';
import { discoverPoolModels, fetchPoolModels, poolModelPickerOptions, type PoolModelSelectOption } from 'ac-client-ui-llm-pool/client/api';
import { fetchPools } from './rosterApi.ts';
import type { CreateAgentPayload } from './useAgentSettings.ts';

/** 下拉值 → 创建载荷的模型字段（与 Agent 设置模型行的 raw.llm 写回形态一一对应，
 *  服务端同落 provider / model 双字段）：'' = 不指定（继承全局默认连接与模型）；
 *  'p@' = 连接显式 + 模型空（引用该连接的默认模型——连接换默认即跟随）；
 *  'p@m' = 双显式。 */
export function modelPickerPayload(value: string): Pick<CreateAgentPayload, 'provider' | 'llm'> {
  const at = value.indexOf('@');
  if (at <= 0) return {};
  const model = value.slice(at + 1);
  return { provider: value.slice(0, at), ...(model ? { llm: { model } } : {}) };
}

export function useModelPicker(defaultLabel: string) {
  const pools = ref<Record<string, unknown>>({});
  const options = computed(() => poolModelPickerOptions(pools.value, defaultLabel));
  let inflight: Promise<void> | null = null;

  /** 弹窗打开即调：拉池数据 + 无清单连接补拉（失败静默——下拉维持「暂无可选模型」说明项） */
  function ensureLoaded(rpc: Pick<RpcClientFace, 'call'>): void {
    if (inflight) return;
    inflight = fetchPools(rpc)
      .then((r) => {
        pools.value = r.llmProviders;
        discoverPoolModels(
          r.llmProviders,
          new Set<string>(),
          (name) => fetchPoolModels(name, false, rpc),
          (name, models) => {
            pools.value = { ...pools.value, [name]: { ...((pools.value[name] ?? {}) as Record<string, unknown>), models } };
          },
        );
      })
      .catch(() => undefined)
      .finally(() => { inflight = null; });
  }
  return { options, ensureLoaded };
}
