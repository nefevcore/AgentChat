// ============================================================
// ac-client-ui-panel/client/index.ts —— panel 域前端行 client 半边
//
// 贡献面：tool-card:result-view keyed seat（id 'show_form'）——表单工具卡：
// 调用中按参数预览字段；开卡后「等待填写」；作答经 feed 回并进工具行
// output.answer（docs/design/platform/interactive-panel.md §3.1 固化渲染），
// 按 outcome 三态翻「已提交（字段值表）/ 已拒绝 / 已关闭」。行卸载 → def
// 消失 → 回落通用 JSON 卡（可摘除性保持）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';

const ToolResultFormAsync = defineAsyncComponent(() => import('./ToolResultForm.vue'));

/** panel 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const panelClientPlugin = clientPlugin({
  name: 'ac-client-ui-panel.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 注册经 slots.inject（声明存活期效应）：席位声明在场才注册、塌缩即回收
    ctx.slots.inject('tool-card:result-view', () =>
      ctx.slots.register('tool-card:result-view', {
        id: 'show_form',
        component: ToolResultFormAsync,
        meta: { def: { match: 'show_form', component: ToolResultFormAsync, priority: 0, label: '表单', icon: 'clipboard-list' } },
      }),
    );
  },
});

export default panelClientPlugin;
