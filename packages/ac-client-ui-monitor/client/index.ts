// ============================================================
// ac-client-ui-monitor/client/index.ts —— 进程监控前端行 client 半边
//
// 贡献面：
//   · activity-bar:plugin-actions（左活动栏入口，id 'monitor'）——点击开关主区监控视图；
//   · main（主区视图，id 'monitor'，order 30——先于 tracking 50 / chat 100）——
//     active 谓词读本行模块级 monitorVisible；volatile（离开即卸载，轮询随卸载停）；
//   · 让位兜底 watch：选中 Agent / 群 / 独立会话 → 关监控回会话（与 runview 同款）；
//     ui.navSeq 显式导航（主面板入口任意点击 / 矩阵 / pair / subagent）→ 关监控（互斥）。
// 数据：monitor/snapshot 宿主 RPC（ac-host-webui monitor-face）。
// ============================================================
import { clientPlugin, clientRuntime, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent, watch } from 'vue';
import { useUiStore, type MainViewDef } from 'ac-client-ui-layout/client/api';
import { closeMonitorView, monitorVisible, toggleMonitorView } from './monitorState.ts';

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

    // 显式导航让位（owning 行自理，壳零域知识）：顶栏主面板入口（含同面板点击）、
    // 矩阵 / pair / subagent 等显式导航递增 ui.navSeq → 关监控回对应主区。
    // 顶栏活动栏点击在 ActivityBar 侧已先行收起激活动作（同面板不收起主栏），
    // 此处兜底移动端 tab / 编程入口。
    ctx.effect(() => {
      const stop = watch(
        () => {
          try {
            return useUiStore().navSeq;
          } catch {
            return 0; // pinia 未装配（裸 boot 测试）——不建立让位依赖
          }
        },
        () => {
          if (monitorVisible.value) closeMonitorView();
        },
      );
      return () => stop();
    });
  },
});

export default monitorClientPlugin;
