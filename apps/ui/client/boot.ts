// ============================================================
// boot.ts —— 骨架面共享件（cr-933 收窄：旧 bootUiClient 装载序列随
// webui-v3 cutover 退役〔cr-932/933〕；cr-1642 再收窄：skeletonModuleHost
// 退役——种子面单源 = client/seeds-v3.ts，对账锁改锁生成器）。
// 本文件只剩 boot-v3 消费的骨架件：skeletonPlugins / loadChannelCss。
// ============================================================
import type { ClientPluginObject } from 'ac-client-runtime';
import { themeClientPlugin } from 'ac-client-ui-theme/client';
import { rendererClientPlugin } from 'ac-client-ui-renderer/client';
import { layoutClientPlugin } from 'ac-client-ui-layout/client';

/** 已注入的通道样式表（href 去重——wire 重载不重复挂） */
const channelCssLoaded = new Set<string>();

/** 附加样式注入（revision URL——重载不重复挂；缺席/404 = 无样式合法降级） */
export function loadChannelCss(href: string): void {
  if (channelCssLoaded.has(href) || typeof document === 'undefined') return;
  channelCssLoaded.add(href);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.onerror = () => console.warn('[ui-boot] 通道样式缺席：' + href);
  document.head.appendChild(link);
}

/** 骨架 3 件（in-bundle——协议持有者；依赖序：theme → renderer → layout） */
export const skeletonPlugins: ClientPluginObject[] = [
  themeClientPlugin as unknown as ClientPluginObject,
  rendererClientPlugin as unknown as ClientPluginObject,
  layoutClientPlugin as unknown as ClientPluginObject,
];
