// ============================================================
// ac-client-ui-tickets/client/index.ts —— 前台（reception）会话入口 client 半边
//（cr-1605 任务账 B5 → cr-1890 reception-web-entry-plan B2）
//
// 贡献面：
//   · primary-sidebar:domain（meta.panel='reception'）——前台树（cr-1899 判定会话全局
//     一条）：置顶判定会话 + 通道根 → 票叶（等人置顶、五桶、票行钻会话）；meta.badge = 等人中票数
//     （活动栏第四钮徽章，与 aux rail.badge 同契约）；meta.enter = 面板入口策略
//     （cr-1893 → cr-1896 壳契约：进面板缺省落判定会话，落点逻辑住 panelEntry.ts）。
//     原 aux-sidebar 选区 'tickets'（注意力面板）随之退役——存量
//     agentchat.auxPanel='tickets' 由 aux 选举回落（无该 id 候选 → 谓词选举）。
//   · inject-card:view kind 'im-inbound'（placement timeline）——入站消息右侧气泡
//   · conversation:header-widget order 5——前台 / 任务身份徽章（SpeakerChip）
//   · conversation:composer-hint——输入上下文 chip（介入 · 不经判定 / → tk · steer）
// 数据面 = ctx.rpc 契约（inbound/tickets——ac-inbound-row 宿主侧注册）；读面随本
// 行装载常驻轮询（ticketsStore——面板未挂载时活动栏徽章也要在场）。后端行缺席
// 或账停用 → 空态降级，不报错（双向可摘除）。
// ============================================================
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent } from 'vue';
import type { InjectCardViewDef } from 'ac-client-ui-conversation/client/api';
import type { PrimaryPanelMeta } from 'ac-client-ui-layout/client/api';
import { ticketsStore } from './ticketsStore.ts';
import { enterReceptionPanel } from './panelEntry.ts';

const ReceptionPanelAsync = defineAsyncComponent(() => import('./ReceptionPanel.vue'));
const InboundBubbleAsync = defineAsyncComponent(() => import('./InboundBubble.vue'));
const SpeakerChipAsync = defineAsyncComponent(() => import('./SpeakerChip.vue'));
const InterveneContextChipAsync = defineAsyncComponent(() => import('./InterveneContextChip.vue'));

/** 前台 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const ticketsClientPlugin = clientPlugin({
  name: 'ac-client-ui-tickets.client',
  inject: ['slots', 'rpc'],
  apply(ctx: ClientContext) {
    // 读面常驻轮询（仅页面可见时 15s；面板 / 徽章 / 身份 chip 共读）——随行卸载停止
    ctx.effect(() => ticketsStore().start(ctx.rpc));
    // 前台树：主侧边栏域面板选举席贡献（PrimarySidebarHost 按 ui.primaryPanel 选举）
    ctx.slots.inject('primary-sidebar:domain', () =>
      ctx.slots.register('primary-sidebar:domain', {
        id: 'webui-domain-tickets.panel',
        component: ReceptionPanelAsync,
        meta: {
          panel: 'reception',
          title: '前台',
          icon: 'bell',
          // 徽章 = 等人中票数（快照 ref 在求值中读到——活动栏帧自动跟随）
          badge: () => ticketsStore().waitingCount.value,
          // 入口策略（cr-1896）：进面板落判定会话——跨域服务可选探测（singles 行
          // 缺席 → 不动主区；壳在启动链之后调用、调前先收覆盖层）
          enter: () => enterReceptionPanel({
            store: ticketsStore(),
            board: ctx.get('singleBoard'),
            roster: ctx.get('roster'),
            groups: ctx.get('groups'),
          }),
        } satisfies PrimaryPanelMeta,
      }),
    );
    // 入站消息专用卡（时间线独立位——不挂 agent 轮）。直调 ctx.slots.register
    //（ask 行同款；席位键字面量是 seats 对账门的静态扫描面——助手
    // registerInjectCardView 的键不可见，且经根 runtime 注册静默不发生，cr-1890）
    const inboundView: InjectCardViewDef = { match: 'im-inbound', component: InboundBubbleAsync, priority: 0, placement: 'timeline' };
    ctx.slots.inject('inject-card:view', () =>
      ctx.slots.register('inject-card:view', {
        id: 'webui-domain-tickets.inbound',
        component: InboundBubbleAsync,
        priority: 0,
        meta: { def: inboundView },
      }),
    );
    // 会话头身份徽章（前台 / 任务）——order 5：在 jobs chip（10）/ Token 仪表（20）之前
    ctx.slots.inject('conversation:header-widget', () =>
      ctx.slots.register('conversation:header-widget', {
        id: 'webui-domain-tickets.speaker',
        component: SpeakerChipAsync,
        order: 5,
      }),
    );
    // 输入上下文 chip（介入 · 不经判定 / → tk · steer）
    ctx.slots.inject('conversation:composer-hint', () =>
      ctx.slots.register('conversation:composer-hint', {
        id: 'webui-domain-tickets.context',
        component: InterveneContextChipAsync,
        order: 1,
      }),
    );
  },
});

export default ticketsClientPlugin;
