// ============================================================
// ac-client-ui-settings/client/index.ts —— settings 基础件 client 半边
//
// 职责：
//   · SettingsPanel 壳+左树+保存编排（overlay 席位出厂贡献——
//     SettingsOverlayHost 绑线经 ui store 直连）；
//   · settings:main-view / agent-pane:tab 两席位声明（★settings-tab:
//     global / settings-tab:agent 别名——第三方 manifest ui.slots
//     可声明的公开子集；解析面 extensionTabs.ts、注册面 bridge 留
//     webui core/extensions）。
//
// 可摘除性：卸载本件 = 设置面板出厂贡献消失 + 两席位声明回收
// → 设置入口空态（ui.openGlobalSettings 无消费面），宿主不残废。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import SettingsOverlayHost from './SettingsOverlayHost.vue';

const DeclaredGroupsSectionAsync = defineAsyncComponent(() => import('./components/DeclaredGroupsSection.vue'));

// SlotMap 类型化声明：settings 基础件拥有的席位词表
declare module 'ac-client-slots' {
  interface SlotMap {
    /** 全局设置页签（★settings-tab:global 别名） */
    'settings:main-view': { kind: 'list'; props: { globalConfig?: unknown } };
    /** Agent 设置表单的扩展分区（★settings-tab:agent 别名；base props = agentId/raw/effective/emit。
     *  席名沿用 agent-pane:tab；每条贡献渲染为表单列的独立分区） */
    'agent-pane:tab': { kind: 'list'; props: { agentId?: string } };
    /**
     * 设置节选举席
     *
     * 贡献 meta 契约：{ section: 选举键（selectedNode 匹配），
     * label: 左树叶词条, description?: 内容区节头的一句说明（壳画
     * 「节名 + 说明」；自带头部的域节不贡献）, group?: 左树分区（
     * main 常用 / capability 缺省 / system 系统） } + 顶层 order（组内叶序轴，升序
     * 稳定）。左树叶与右区内容同席派生（sectionTree.ts）——一节一叶同源，
     * 行装卸叶/节同步退场。出厂贡献：模型管理 ← ui-llm-pool、搜索引擎 ←
     * ui-search-pool、插件库 ← ui-plugin-registry、Agent 设置 ←
     * ui-agents、全局定时 ← ui-timer；无贡献 = 内容区空态。
     */
    'settings:section': { kind: 'list'; elect: true };
  }
}

/** settings 基础件 client 半边插件（boot graph base 阶段装载；宿主半边见 src/index.ts） */
export const settingsClientPlugin = clientPlugin({
  name: 'ac-client-ui-settings.client',
  inject: ['slots'],
  apply(ctx: ClientContext) {
    // 全局设置页签（★settings-tab:global 别名）
    ctx.slots.declare({
      key: 'settings:main-view',
      kind: 'list',
      public: true,
      description: '全局设置页签（settings:main-view = settings-tab:global 别名）',
      ownerProps: {
        // §5.9 启停两层分家不可绕开：任何 card-actions 类 slot 不得提供
        // 第四条启停路径（强制停用=插件目录 / 软停用=全局默认层 / 差异层=Agent ext）
        noExtraTogglePath: true,
      },
    });
    // Agent 设置扩展分区（★settings-tab:agent 别名）
    ctx.slots.declare({
      key: 'agent-pane:tab',
      kind: 'list',
      public: true,
      description: 'Agent 设置扩展分区（agent-pane:tab = settings-tab:agent 别名；每条贡献渲染为表单列的独立分区）',
      ownerProps: { noExtraTogglePath: true },
    });
    // 设置节选举席：域行大件节贡献登记处——SettingsPanel 按 selectedNode 对
    // meta.section 选举渲染（不经 settings:main-view outlet，防叠加），
    // 左树平铺叶自贡献 meta.label/order 派生（sectionTree.ts）——一节一叶同源，
    // 行卸载整枝退场
    ctx.slots.declare({
      key: 'settings:section',
      kind: 'list',
      elect: true,
      description: '设置节选举席（SettingsPanel 按 selectedNode × meta.section 选举渲染；左树叶自贡献 meta.label + 顶层 order 派生——一节一叶同源，行装卸叶/节同步退场）',
      ownerProps: { noExtraTogglePath: true },
    });
    // 「通用」节（常用区第 2 位：order 11——Agent 设置 10 之后；order 只是组内序）：
    // 跨域的实例级全局配置——声明目录里无 section 的组（声明驱动；域专属组按
    // section 路由到各域节，由面板壳以同一泛化渲染器画——目录派生叶 / 域行节
    // 追加）。本席零键清单
    ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-base-settings.general',
        component: DeclaredGroupsSectionAsync,
        order: 11,
        meta: {
          section: 'general',
          label: '通用',
          group: 'main',
          description: '跨域的实例级全局配置——每一项由其所属插件包声明；保存即落盘，生效时机见各项说明。域专属配置见各自设置节（文件 / 记忆归档 / 权限审批 / 入向通道 / MCP 服务器 / 远程设备）。',
        },
      }),
    );
    // 设置面板出厂贡献（overlay 席位）
    ctx.slots.register('overlay', {
      id: 'webui-base-settings.panel',
      component: SettingsOverlayHost,
    });
  },
});

export default settingsClientPlugin;
