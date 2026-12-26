// ============================================================
// ac-client-ui-timer/client/index.ts —— timer 域前端行 client 半边
//
// 定时任务 aux 选区是唯一入口（/timer 快捷命令经 ui.openTimers 直达）；
// 面板只剩当前 Agent 的定时器。
//
// 贡献面：
//   · aux-sidebar 选区（id 'timers'）：当前 Agent 的定时器纵览；
//     active = 显式选区；rail 恒可见。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import { useUiStore } from 'ac-client-ui-layout/client/api';
import type { AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';

export { default as TimerPane } from './TimerPane.vue';

// aux 聚合面板宿主（异步：node 环境消费本模块不求值 .vue 视图链）
const TimersPanelHostAsync = defineAsyncComponent(() => import('./TimersPanelHost.vue'));

/** timer 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const timerClientPlugin = clientPlugin({
  name: 'ac-client-ui-timer.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 定时任务 aux 选区（当前 Agent 的定时器纵览——唯一入口）
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-timer.sidebar',
        component: TimersPanelHostAsync,
        meta: {
          def: {
            id: 'timers',
            order: 30, // rail 序：全局配置组
            keepAlive: true, // 选区常驻（切回不重建；激活时清单重载——TimersPanelHost）
            active: () => {
              try { return useUiStore().auxPanel === 'timers'; } catch { return false; }
            },
            component: TimersPanelHostAsync,
            rail: {
              icon: 'alarm-clock',
              title: '定时任务',
              activate: () => { /* rail 点击置显式选区；内容自理 */ },
            },
          } satisfies AuxSidebarPanelDef,
        },
      }),
    );
  },
});

export default timerClientPlugin;
