// ============================================================
// ac-client-ui-tickets/client/index.ts —— 任务账注意力面板 client 半边
//（cr-1605 任务账 B5）
//
// 贡献面：aux-sidebar 选区（id 'tickets'）——任务账注意力面板：
//   · 读 inbound/tickets（按 scope 列票；等人置顶 + 新→旧）
//   · stop / retry 调同一 RPC 控面
//   · 五态 / 轮次 / 等人中 / 不可续投 / 看护介入标注
// 数据面 = ctx.rpc 契约（ac-inbound-row 宿主侧注册）；后端行缺席或账
// 停用 → 面板空态降级，不报错（双向可摘除）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/uiStore.ts';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/auxSidebarViews.ts';

const TicketsPanelHostAsync = defineAsyncComponent(() => import('./TicketsPanelHost.vue'));

/** 任务账 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const ticketsClientPlugin = clientPlugin({
  name: 'ac-client-ui-tickets.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 注意力面板选区：监视组（file-edits 24 之后、run-nodes 27 之前——
    // 等人任务比运行骨架更该先被看见）；active = 显式选区，rail 恒可见
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-tickets.sidebar',
        component: TicketsPanelHostAsync,
        meta: {
          def: {
            id: 'tickets',
            order: 26,
            active: () => {
              try { return useUiStore().auxPanel === 'tickets'; } catch { return false; }
            },
            component: TicketsPanelHostAsync,
            rail: {
              icon: 'clipboard-list',
              title: '任务（注意力）',
              activate: () => { /* rail 点击置显式选区；内容 RPC 驱动自理 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
  },
});

export default ticketsClientPlugin;
