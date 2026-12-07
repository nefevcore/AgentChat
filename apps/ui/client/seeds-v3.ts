// ============================================================
// seeds-v3.ts —— 壳 v3 种子词表（cr-930 切片②；cr-1642 收敛：
// docs/design/webui/webui-channel-split.md §3.1）
//
// 种子词 = 壳 in-bundle 活实例的寻址词：
//   · 基座库（vue/pinia/cordis/protocol/runtime/slots/webui-kit）
//   · 骨架 3 件插件面（<pkg>/client——协议持有者，无 wire 行）
//   · 各包 client/api 公开面（sharedModules——生成物：提供方在 exports
//     声明，不由消费方定义）
// 通道行包词的 bare 形不入种子——经 wire 行③支解析。
// ============================================================
import * as vue from 'vue';
import * as pinia from 'pinia';
import * as cordis from '@agentchat/cordis';
import * as protocol from '@agentchat/protocol';
import * as clientRuntime from 'ac-client-runtime';
import * as clientSlots from 'ac-client-slots';
import * as webuiKit from '@agentchat/webui-kit';
import * as clientUiTheme from 'ac-client-ui-theme/client';
import * as clientUiRenderer from 'ac-client-ui-renderer/client';
import * as clientUiLayout from 'ac-client-ui-layout/client';
import { sharedModules } from './shared-modules.ts';

/** 壳 v3 种子词表（词 → 壳活实例） */
export function skeletonSeedsV3(): Record<string, unknown> {
  return {
    vue,
    pinia,
    '@agentchat/cordis': cordis,
    '@agentchat/protocol': protocol,
    'ac-client-runtime': clientRuntime,
    'ac-client-slots': clientSlots,
    '@agentchat/webui-kit': webuiKit,
    'ac-client-ui-theme/client': clientUiTheme,
    'ac-client-ui-renderer/client': clientUiRenderer,
    'ac-client-ui-layout/client': clientUiLayout,
    ...sharedModules(),
  };
}
