// ============================================================
// ac-client-ui-panel/client/index.ts —— panel 域前端行 client 半边
//
// 贡献面：tool-card:result-view keyed seat（id 'show_form'）——表单工具卡：
// 调用中按参数预览字段；开卡后「等待填写」；作答经 feed 回并进工具行
// output.answer（docs/design/platform/interactive-panel.md §3.1 固化渲染），
// 按 outcome 三态翻「已提交（字段值表）/ 已拒绝 / 已关闭」。行卸载 → def
// 消失 → 回落通用 JSON 卡（可摘除性保持）。
// 贡献面 2：panel:view keyed seat（id 'checklist'，cr-2120 P3）——示例清单面板：
// show_panel({ type:'checklist', props:{ items } }) 开的卡由 conversation 的
// PanelDock 经本席位选举渲染（组件契约 props { interaction, api }）；行卸载 →
// def 消失 → PanelDock 回落降级说明卡 + 在场回报 types 收缩（宿主 discover 关门）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';

const ToolResultFormAsync = defineAsyncComponent(() => import('./ToolResultForm.vue'));
const ChecklistPanelAsync = defineAsyncComponent(() => import('./ChecklistPanel.vue'));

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
    // panel:view 贡献（声明方 = conversation 行；slots.inject 声明存活期效应同上）。
    // uses = []：清单组件不反向调工具（纯作答 / 动作钮）；icon 取 kit 已注册字形
    ctx.slots.inject('panel:view', () =>
      ctx.slots.register('panel:view', {
        id: 'checklist',
        component: ChecklistPanelAsync,
        meta: { def: { match: 'checklist', component: ChecklistPanelAsync, priority: 0, label: '清单', icon: 'badge-check', uses: [] } },
      }),
    );
  },
});

export default panelClientPlugin;
