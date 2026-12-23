// ============================================================
// ac-client-ui-shell/client/index.ts —— 工具卡行 client 半边（M28 P2 §2.2）
//
// 贡献面：tool-card:result-view keyed seat——行卸载 → def 消失 →
// resolve 回落默认文本渲染。bash / pwsh（2026-09-16 工具拆分双名，
// executor 平台分支各注册其一）→ ToolResultTerminal（ac-shell-tools
// 镜像，§2.2；精确名 match 双 def）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';

// 卡片组件（异步：node 环境消费本模块不求值 .vue 视图链）
const ToolResultTerminal = defineAsyncComponent(() => import('./ToolResult/ToolResultTerminal.vue'));

/** shell 工具卡行 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const shellCardClientPlugin = clientPlugin({
  name: 'ac-client-ui-shell.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    ctx.slots.inject('tool-card:result-view', () =>
      ctx.slots.register('tool-card:result-view', {
        id: 'bash',
        component: ToolResultTerminal,
        meta: { def: { match: 'bash', component: ToolResultTerminal, priority: 0, label: '执行命令', icon: 'terminal', renderOnError: true } },
      }),
    );
    ctx.slots.inject('tool-card:result-view', () =>
      ctx.slots.register('tool-card:result-view', {
        id: 'pwsh',
        component: ToolResultTerminal,
        meta: { def: { match: 'pwsh', component: ToolResultTerminal, priority: 0, label: '执行命令', icon: 'terminal', renderOnError: true } },
      }),
    );
  },
});

export default shellCardClientPlugin;
