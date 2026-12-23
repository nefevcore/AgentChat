// ============================================================
// client/modelRefSource.ts —— 声明字段 model 型的池模型选项源（cr-1987 2026-12-24）
//
// settings 基座持插槽（modelRefOptions.ts：registerModelRefSource），本包持池知识——client
// 行启动时注册一份。options = poolModelPickerOptions（按连接分组、品牌图标随行、首项「未设置」）
// 去掉「连接默认」项（value 'p@'）：辅助模型的解析器 auxModelOf 是纯函数，不解析连接默认
// 模型，'p@' 对它是不完整引用。ensure = 首次装载池数据 + 无发现清单的连接补拉一次
//（llm/models 非 refresh——命中缓存即回；失败静默，该连接不进选项）。池数据住源实例的
// 响应式 ref（useSettings 每调用是独立闭包，不跨包共享）；装载完成前只给「未设置」项，
// 不闪「暂无可选模型」。rpc 缺省 = settings 的 defaultRpc（app 内全局缺省面，ensure 时已就位；
// 单测注入桩）。
// ============================================================
import { ref } from 'vue';
import type { RpcClientFace } from 'ac-client-runtime';
import { defaultRpc, getPools, type ModelRefOption, type ModelRefSource } from 'ac-client-ui-settings/client/api';
import { discoverPoolModels, fetchPoolModels, poolModelPickerOptions } from './poolApi.ts';

/** 选项源：装载一次（多次 ensure 共享同一 promise）；'p@' 连接默认项不进辅助模型下拉 */
export function createModelRefSource(rpc: RpcClientFace = defaultRpc): ModelRefSource {
  const pools = ref<Record<string, unknown>>({});
  const loaded = ref(false);
  let loading: Promise<void> | undefined;

  async function load(): Promise<void> {
    try {
      pools.value = (await getPools(rpc)).llmProviders as Record<string, unknown>;
      loaded.value = true;
    } catch {
      return; // 池不可读：保持「未设置」单项（声明字段仍可达；模型管理节会报加载失败）
    }
    discoverPoolModels(
      pools.value,
      new Set<string>(),
      (name) => fetchPoolModels(name, false, rpc),
      (name, models) => {
        pools.value = { ...pools.value, [name]: { ...((pools.value[name] ?? {}) as Record<string, unknown>), models } };
      },
    );
  }

  return {
    ensure(): void {
      loading ??= load();
    },
    options(defaultLabel: string): ModelRefOption[] {
      if (!loaded.value) return [{ value: '', label: defaultLabel }];
      return poolModelPickerOptions(pools.value, defaultLabel).filter((o) => !o.value.endsWith('@'));
    },
  };
}
