// ============================================================
// main.ts —— ui 树浏览器入口（8.5b；装配序列归 boot.ts，本文件只 mount）
//
// 终态 ac-webui 单包 client/ 前端半边的 preview 形态：骨架 3 件 in-bundle
//（import 主线行包 client/），通道条目按 graph 动态装载。rpcWire 真面
//（8.5e）= rpc-wire.ts 单 WS 通道（/ws——主线 wire.ts 平移）。
// ============================================================
// 全局基础样式层（≡ 主线 apps/ui/src/main.ts 导入面）：布局别名 + markdown +
// kit L0 四层——tokens/row/dropdown/badge 正是 kit package.json 的 css 导出全集，
// 缺任一层即对应整族选择器裸奔（cr-577 漏令牌层、cr-673 漏徽章层同源：入口手工
// 维护子集，消费面变化无人对账）。tests/styles.test.ts 锁「导出全集 ⊆ 入口导入」。
import '../src/assets/main.css';
import '../src/assets/markdown.css';
import '@agentchat/webui-kit/tokens.css';
import '@agentchat/webui-kit/row.css';
import '@agentchat/webui-kit/dropdown.css';
import '@agentchat/webui-kit/badge.css';
import { installAutoHideScrollbars } from '@agentchat/webui-kit';
import { createApp } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { CLIENT_CONTEXT_KEY, setClientRuntime } from 'ac-client-runtime';
import { bindPerspectives } from 'ac-client-ui-layout/client/api';
import { bindMessageViews } from 'ac-client-ui-conversation/client/api';
import { bindToolResultViews } from 'ac-client-ui-tool/client/api';
import { bootUiClientV3 } from './boot-v3.ts';
import { wireRpcBrowser } from './rpc-wire.ts';

// 滚动条自动显隐（cr-1773）：document 级委托一次，全站滚动容器默认隐藏、指针进入 /
// 滚动时显形——与 tokens.css 的 .sb-on 配方成对（配方住 kit，入口只装事件面）
installAutoHideScrollbars();

async function boot(): Promise<void> {
  const pinia = createPinia();
  setActivePinia(pinia);

  // webui v3（cr-932 cutover）：wire 装载（模块表 + 种子词）——旧 boot graph
  // importmap 链退役；独立部署握手协议退役（裁决六：CORS 预检即版本面）
  // 产物更新（cr-1844）：wire/graph 帧 / 宿主换代重连 → 重拉 wire 比对；非隔离行
  // 集合或 entry 变化 = 整页重 boot（就地重物化对带 Service 的行从未成立——装配
  // 序列即生命周期）。推迟门沿用 cr-846：流式窗口内不刷（llm/delta 末帧 2.5s 内
  // = 生成中；判据正交于 chat store），推迟期间 boot-v3 每秒重判；后台标签不
  // 推迟（换代重连窗口里旧页面对着新宿主跑，越早重 boot 越好）。
  let lastDeltaAt = 0;
  const { ctx, reload } = await bootUiClientV3({
    rpcWire: wireRpcBrowser,
    rebootBlocked: () => Date.now() - lastDeltaAt < 2500,
  });
  // WS 帧消费（裁决七——rpc-wire 同通道）：wire/graph → 重拉全量比对；llm/delta
  // 只记末帧时刻（流式窗口守卫输入——帧的业务消费另经 rpc.onEvent 住 feed）
  wireRpcBrowser.onEvent((type: string) => {
    if (type === 'wire/graph') void reload();
    else if (type === 'llm/delta') lastDeltaAt = Date.now();
  });
  // 宿主换代重启（cr-948）：WS_READY epoch 变化 = 断连窗口的 wire/graph 帧
  // 丢失（rev 变化帧随旧宿主进程蒸发）——换代钩子无条件重拉 wire（rev 不变
  // 则幂等零开销，变了则整页重 boot），同时名册全量重取（agents/updated 帧同理丢失）。
  wireRpcBrowser.onEpoch(() => {
    void reload();
    void ctx.rpc.call('agents/list').then(() => undefined, () => undefined);
  });
  // 装配序列对齐（主线 main.ts 同款——缺此三步则解析面读不到 runtime：
  // perspectives/messageViews/toolResultViews 的 defs() 经 clientRuntime()
  // 取注册表，未 set 时回落空 legacyViews → PerspectiveHost 恒 null（主区空白）；
  // bind* 订阅 slots/changed → 版本计数，视角重解析的响应式轴）。
  // 实例一致性：三模块经 vite 同模块图进宿主 bundle（与骨架件同源），
  // 通道 bundle 内的副本由 importmap 深路径键挡在共享面之外（消费面走宿主实例）。
  setClientRuntime(ctx);
  bindPerspectives();
  bindMessageViews();
  bindToolResultViews();
  // 会话服务启动链（feed.init wire 订阅 + 名册恢复——主线 main.ts ④ 后同款；
  // preview bootUiClient 未做，无此则消息帧不到 feed、发消息无 ack 路径）
  ctx.sessions.init();

  const app = createApp({
    name: 'AcUiRoot',
    render: () => ctx.vueRenderer.renderSlot('root'),
  });
  app.use(pinia);
  app.provide(CLIENT_CONTEXT_KEY, ctx);
  app.mount('#app');
  // splash 撤除（主线 index.html 同款语义：boot 完成 = 应用可交互）
  document.getElementById('boot-splash')?.remove();
  // boot 就绪标志（cr-274 安卓壳 awaitBootReady 的撤层判据）。cr-1872：cr-703 重组
  // 随旧 preview 入口蒸发后壳只能等满 60s 超时——置位点不变：mount 之后、通道行
  // 全部装配完成的这一刻。
  (window as unknown as Record<string, unknown>).__agentchatBootReady = true;
  // 连接拉起：无会话态下 feed 等消费者未启动，wire 惰性连接永不建立而
  // 断连横幅常驻——boot 尾主动探活一次（stats 空调用即拉起 WS）
  void ctx.rpc.call('conversation/stats').catch(() => undefined);
}


void boot();
