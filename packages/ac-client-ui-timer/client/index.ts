// ============================================================
// ac-client-ui-timer/client/index.ts —— timer 域前端行 client 半边
//（M28 P1 §4.1 原案：视图资产行；M28 P2 settings 退化收口；A3 起：
//  定时任务 aux 选区是唯一入口——settings sys.timer 节撤〔与 aux 面板
//  同组件纯冗余〕；/timer 快捷命令经 ui.openTimers 直达选区；cr-1861
//  全局任务段退役——面板只剩当前 Agent 的定时器）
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

// aux 聚合面板宿主（A3；异步：node 环境消费本模块不求值 .vue 视图链）
const TimersPanelHostAsync = defineAsyncComponent(() => import('./TimersPanelHost.vue'));

/** timer 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const timerClientPlugin = clientPlugin({
  name: 'ac-client-ui-timer.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 定时任务 aux 选区（A3：当前 Agent 的定时器纵览——唯一入口：
    // settings sys.timer 节已撤）
    ctx.slots.inject('aux-sidebar', () =>
      ctx.slots.register('aux-sidebar', {
        id: 'webui-domain-timer.sidebar',
        component: TimersPanelHostAsync,
        meta: {
          def: {
            id: 'timers',
            order: 30, // rail 序：全局配置组（cr-1962）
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
