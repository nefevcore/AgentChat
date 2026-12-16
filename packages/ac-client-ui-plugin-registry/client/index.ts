// ============================================================
// ac-client-ui-plugin-registry/client/index.ts —— plugin-registry 域
// 前端行 client 半边（M28 P2 §5.2：插件库四件随域成行）
//
// 贡献面：settings:section 选举席（meta.section = 'pluginAssembly' +
// meta.label 叶词条 + 顶层 order 叶序——壳按席位条目派生左树叶）。
// cr-1682：节 = 基座装配壳（BaseAssemblyHost——宿主进程 / 界面 / Agent 壳 /
// Agent 基座四视图 + 两级左树 + 详情·配置抽屉 + 待生效栏；插件市场 =
// 原「插件库」节整体并入树的「发现」节点）。原 ExtToolsPane（Agent 编辑器
// 「插件配置」页签）退役——Agent 装配统一从树上的 Agent 子节点进。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';

// 节宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const BaseAssemblyHostAsync = defineAsyncComponent(() => import('./BaseAssemblyHost.vue'));

/** plugin-registry 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const pluginRegistryClientPlugin = clientPlugin({
  name: 'ac-client-ui-plugin-registry.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-domain-plugin-registry.assembly',
        component: BaseAssemblyHostAsync,
        order: 40,
        meta: { section: 'pluginAssembly', label: '插件与装配', group: 'system' },
      }),
    );
  },
});

export default pluginRegistryClientPlugin;
