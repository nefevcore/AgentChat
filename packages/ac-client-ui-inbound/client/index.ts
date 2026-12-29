// ============================================================
// ac-client-ui-inbound/client/index.ts —— 入向通道域前端行 client 半边
//
// 贡献面：settings:section 选举席（meta.section = 'inbound'——与 ac-inbound-row
// 的节声明同 id：域行在场用本叶，摘掉后声明组仍有叶可达；order 与节声明同轴 22）。
// 面板壳在本组件之后追加声明组（总开关 + 判定职位——ui-settings 泛化渲染）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';

// 通道清单宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const InboundChannelsHostAsync = defineAsyncComponent(() => import('./InboundChannelsHost.vue'));

/** inbound 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const inboundClientPlugin = clientPlugin({
  name: 'ac-client-ui-inbound.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-domain-inbound.channels',
        component: InboundChannelsHostAsync,
        order: 22, // 与节声明 order 同轴（mcp 21 之后、alerts 之前）
        meta: {
          section: 'inbound',
          label: '入向通道',
          description: '外部 IM 消息进 AgentChat 的通道：清单在此增删改（保存即热生效），总开关与判定职位在下方。',
        },
      }),
    );
  },
});

export default inboundClientPlugin;
