// ============================================================
// ac-client-ui-quota/client/index.ts —— 模型额度 / 余额前端行 client 半边（cr-1959）
//
// 贡献面：aux-sidebar 选区（id 'quota'）——模型池连接的余额 / 订阅窗口纵览。
// active = 显式选区；keepAlive（切回不重建，激活时重载——QuotaPanelHost）；
// rail 恒可见（额度随时可看，无上下文门槛——usage 选区同口径）。
// 数据：quota/check RPC（宿主 face-ops registerQuota → ac-quota 纯库）；RPC 失败 →
// 面板就地反馈（FeedbackNotice），不抛到壳。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';

// aux 选区宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const QuotaPanelHostAsync = defineAsyncComponent(() => import('./QuotaPanelHost.vue'));

/** quota 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const quotaClientPlugin = clientPlugin({
  name: 'ac-client-ui-quota.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-quota.sidebar',
        component: QuotaPanelHostAsync,
        meta: {
          def: {
            id: 'quota',
            order: 22, // rail 序：资源监视组（cr-1962）——还剩多少；紧跟 Token 用量(20)
            comfyWidth: 420, // 舒适宽：连接名 + 读数 + 窗口行不截断（rail 点击 / 意图切换统一铺开）
            keepAlive: true, // 选区常驻（切回不重建；激活时重载——QuotaPanelHost）
            active: () => {
              try { return useUiStore().auxPanel === 'quota'; } catch { return false; }
            },
            component: QuotaPanelHostAsync,
            rail: {
              icon: 'gauge',
              title: '模型额度',
              activate: () => { /* rail 点击置显式选区；内容自理 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
  },
});

export default quotaClientPlugin;
