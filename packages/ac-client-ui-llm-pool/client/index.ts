// ============================================================
// ac-client-ui-llm-pool/client/index.ts —— llm-pool 域前端行 client
// 半边（M28 P2 §5.2：PoolManager 随域成行；2026-09-11 行拆分：搜索引擎
// 节拆往 ac-client-ui-search-pool——本行收窄为 llm 连接池单节，严格
// 镜像 ac-llm-pool 后端行的 llmProviders 面）
//
// 贡献面：settings:section 选举席（meta.section = 'llmPools' +
// meta.label 叶词条 + 顶层 order 叶序——壳按席位条目派生左树叶）；
// 池更新/默认同步/定向落盘编排随 Host 走（settings 共享 store 经跨包
// import，domain→base 合法）。
// 插槽插头（cr-1987）：向 settings 基座的声明字段 model 型注册池模型选项源——
// 「辅助模型」节 / Agent「能力配置」的池模型下拉由此取选项；本行摘除 = 那些字段退化为文本输入。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import { registerModelRefSource } from 'ac-client-ui-settings/client/api';
import { createModelRefSource } from './modelRefSource.ts';

// 节宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const LlmPoolsHostAsync = defineAsyncComponent(() => import('./LlmPoolsHost.vue'));

/** llm-pool 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const llmPoolClientPlugin = clientPlugin({
  name: 'ac-client-ui-llm-pool.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 模型管理节（Provider 连接池；左树数据化：meta.label 叶词条 +
    // 顶层 order 叶序——壳按席位条目派生树叶）
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-domain-llm-pool.llm',
        component: LlmPoolsHostAsync,
        order: 13, // 常用区组内序（cr-1771）：Agent 设置 10 / 通用 11 / 默认会话设置 12 之后
        meta: { section: 'llmPools', label: '模型管理', group: 'main' },
      }),
    );
    // 声明字段 model 型的选项源（cr-1987）：装载在首个消费控件挂载时才触发（ensure）
    registerModelRefSource(createModelRefSource());
  },
});

export default llmPoolClientPlugin;
