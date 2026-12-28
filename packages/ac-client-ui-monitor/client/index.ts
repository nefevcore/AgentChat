// ============================================================
// ac-client-ui-monitor/client/index.ts —— 进程监控前端行 client 半边
//
// 贡献面：
//   · activity-bar:plugin-actions（左活动栏入口，id 'monitor'）——点击开关主区监控视图；
//   · main（主区视图，id 'monitor'，order 30——先于 tracking 50 / chat 100）——
//     active 谓词读本行模块级 monitorVisible；volatile（离开即卸载，轮询随卸载停）；
//   · 让位兜底 watch：选中 Agent / 群 / 独立会话 → 关监控回会话（与 runview 同款）。
// 数据：monitor/snapshot 宿主 RPC（ac-host-webui monitor-face）。
// ============================================================
import { clientPlugin, clientRuntime, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent, watch } from 'vue';
import type { MainViewDef } from 'ac-client-ui-layout/client/api';
import { monitorVisible, toggleMonitorView } from './monitorState.ts';

// 主区监控视图（异步——node 环境消费本模块不求值 .vue 视图链）
const MonitorViewAsync = defineAsyncComponent(() => import('./MonitorView.vue'));

function monitorActive(): boolean {
  return monitorVisible.value;
}

export const monitorClientPlugin = clientPlugin({
  name: 'ac-client-ui-monitor.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 左活动栏入口（活动栏插件动作数据席）：点按开关主区视图；active 供高亮
    ctx.slots.inject('activity-bar:plugin-actions', () =>
      ctx.slots.register('activity-bar:plugin-actions', {
        id: 'webui-domain-monitor.action',
        component: MonitorViewAsync,
        order: 20,
        meta: {
          def: {
            id: 'monitor',
            label: '进程监控',
            icon: 'activity',
            order: 20,
            onClick: toggleMonitorView,
            active: () => monitorVisible.value,
          },
        },
      }),
    );

    // 主区监控视图（main 席位 keyed 选举）
    ctx.slots.inject('main', () =>
      ctx.slots.register('main', {
        id: 'webui-domain-monitor.view',
        component: MonitorViewAsync,
        order: 30,
        meta: {
          def: {
            id: 'monitor',
            order: 30,
            active: monitorActive,
            component: MonitorViewAsync,
          } satisfies MainViewDef,
        },
      }),
    );

    // 让位兜底 watch（owning 行自理，壳零域知识）：选中 Agent / 群 / 独立会话
    // （来自任何列表面板）→ 关监控回会话。只在选中（非空变化）时收；三元组经
    // 根 runtime 可选探测（本 fiber 未 inject groups / singles，直访 ctx 会抛）。
    ctx.effect(() => {
      const stop = watch(
        () => {
          const rt = clientRuntime() as
            | { roster?: { core: { activeAgentId: { value: string } } }; groups?: { activeGroupId: { value: string } }; singleBoard?: { activeSingleId: { value: string } } }
            | undefined;
          return [
            rt?.roster?.core.activeAgentId.value ?? '',
            rt?.groups?.activeGroupId.value ?? '',
            rt?.singleBoard?.activeSingleId.value ?? '',
          ] as const;
        },
        (cur, prev) => {
          const selected = cur.some((v, i) => v && v !== prev[i]);
          if (selected) monitorVisible.value = false;
        },
      );
      return () => stop();
    });
  },
});

export default monitorClientPlugin;
