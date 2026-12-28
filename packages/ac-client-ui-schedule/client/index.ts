// ============================================================
// ac-client-ui-schedule/client/index.ts —— schedule 域前端行 client 半边
//
// 贡献面：aux-sidebar 选区（id 'schedule'）：用户日程月历（Outlook 式第二入口
// ——只读：已记事项落格 + 此刻门禁效果 + 本月事项清单）；写口仍是 schedule
// 工具（Agent 代劳）。active = 显式选区；rail 恒可见。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';

// aux 聚合面板宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const SchedulePanelHostAsync = defineAsyncComponent(() => import('./SchedulePanelHost.vue'));

/** schedule 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const scheduleClientPlugin = clientPlugin({
  name: 'ac-client-ui-schedule.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-schedule.sidebar',
        component: SchedulePanelHostAsync,
        meta: {
          def: {
            id: 'schedule',
            order: 32, // rail 序：全局配置组——定时任务(30)之后：用户日程（月历）
            keepAlive: true, // 选区常驻（切回不重建；激活时重读快照——SchedulePanelHost）
            comfyWidth: 420, // 7 列月历 + 事项行：格 ~56px 可容日号 + 两枚事项 chip
            active: () => {
              try { return useUiStore().auxPanel === 'schedule'; } catch { return false; }
            },
            component: SchedulePanelHostAsync,
            rail: {
              icon: 'calendar',
              title: '日程',
              activate: () => { /* rail 点击置显式选区；内容自理 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
  },
});

export default scheduleClientPlugin;
