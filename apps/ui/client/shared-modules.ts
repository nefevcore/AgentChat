// ============================================================
// shared-modules.ts —— 壳种子表：共享面键 → 壳活实例（cr-1642 生成物，禁手改）
//
// 单源 = 各包 package.json exports["./client/api"] 声明 + 骨架 3 件插件面。
// 生成器：scripts/gen-webui-module-table.mjs；漂移由 apps/ui/tests/
// host-module-table.test.ts 的 --check 对账锁定。
//
// 键 = 说明符原词：require("<pkg>/client/api") ① 种子命中 → 本表实例；
// 行 bundle 侧由 build-channel 按宿主模块表 external，同一词闭环。
// ============================================================

import * as ac_client_ui_agents_client_api_ns from 'ac-client-ui-agents/client/api';
import * as ac_client_ui_conversation_client_api_ns from 'ac-client-ui-conversation/client/api';
import * as ac_client_ui_group_client_api_ns from 'ac-client-ui-group/client/api';
import * as ac_client_ui_jobs_client_api_ns from 'ac-client-ui-jobs/client/api';
import * as ac_client_ui_layout_client_api_ns from 'ac-client-ui-layout/client/api';
import * as ac_client_ui_llm_pool_client_api_ns from 'ac-client-ui-llm-pool/client/api';
import * as ac_client_ui_plugin_registry_client_api_ns from 'ac-client-ui-plugin-registry/client/api';
import * as ac_client_ui_quota_client_api_ns from 'ac-client-ui-quota/client/api';
import * as ac_client_ui_renderer_client_api_ns from 'ac-client-ui-renderer/client/api';
import * as ac_client_ui_search_pool_client_api_ns from 'ac-client-ui-search-pool/client/api';
import * as ac_client_ui_settings_client_api_ns from 'ac-client-ui-settings/client/api';
import * as ac_client_ui_skill_client_api_ns from 'ac-client-ui-skill/client/api';
import * as ac_client_ui_subagent_client_api_ns from 'ac-client-ui-subagent/client/api';
import * as ac_client_ui_system_client_api_ns from 'ac-client-ui-system/client/api';
import * as ac_client_ui_theme_client_api_ns from 'ac-client-ui-theme/client/api';
import * as ac_client_ui_timer_client_api_ns from 'ac-client-ui-timer/client/api';
import * as ac_client_ui_tool_client_api_ns from 'ac-client-ui-tool/client/api';
import * as ac_client_ui_workspace_client_api_ns from 'ac-client-ui-workspace/client/api';
import * as ac_client_ui_theme_client_ns from 'ac-client-ui-theme/client';
import * as ac_client_ui_renderer_client_ns from 'ac-client-ui-renderer/client';
import * as ac_client_ui_layout_client_ns from 'ac-client-ui-layout/client';

/** 共享面键 → 壳活实例（骨架 3 件插件面 + 各包 client/api 公开面） */
export function sharedModules(): Record<string, unknown> {
  return {
    'ac-client-ui-agents/client/api': ac_client_ui_agents_client_api_ns,
    'ac-client-ui-conversation/client/api': ac_client_ui_conversation_client_api_ns,
    'ac-client-ui-group/client/api': ac_client_ui_group_client_api_ns,
    'ac-client-ui-jobs/client/api': ac_client_ui_jobs_client_api_ns,
    'ac-client-ui-layout/client/api': ac_client_ui_layout_client_api_ns,
    'ac-client-ui-llm-pool/client/api': ac_client_ui_llm_pool_client_api_ns,
    'ac-client-ui-plugin-registry/client/api': ac_client_ui_plugin_registry_client_api_ns,
    'ac-client-ui-quota/client/api': ac_client_ui_quota_client_api_ns,
    'ac-client-ui-renderer/client/api': ac_client_ui_renderer_client_api_ns,
    'ac-client-ui-search-pool/client/api': ac_client_ui_search_pool_client_api_ns,
    'ac-client-ui-settings/client/api': ac_client_ui_settings_client_api_ns,
    'ac-client-ui-skill/client/api': ac_client_ui_skill_client_api_ns,
    'ac-client-ui-subagent/client/api': ac_client_ui_subagent_client_api_ns,
    'ac-client-ui-system/client/api': ac_client_ui_system_client_api_ns,
    'ac-client-ui-theme/client/api': ac_client_ui_theme_client_api_ns,
    'ac-client-ui-timer/client/api': ac_client_ui_timer_client_api_ns,
    'ac-client-ui-tool/client/api': ac_client_ui_tool_client_api_ns,
    'ac-client-ui-workspace/client/api': ac_client_ui_workspace_client_api_ns,
    'ac-client-ui-theme/client': ac_client_ui_theme_client_ns,
    'ac-client-ui-renderer/client': ac_client_ui_renderer_client_ns,
    'ac-client-ui-layout/client': ac_client_ui_layout_client_ns,
  };
}
