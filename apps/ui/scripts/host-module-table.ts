// ============================================================
// host-module-table.ts —— 宿主模块表（cr-1642 生成物，禁手改）
//
// 键集 = 库种子 ∪ 骨架 3 件插件面 ∪ 各包 exports["./client/api"] 声明的
// 共享面。生成器：scripts/gen-webui-module-table.mjs；对账锁 =
// apps/ui/tests/host-module-table.test.ts（--check 模式）。
// 破坏面：新增键安全；删键/改名 = 破坏性（须升 webui 基座版本戳 +
// 全量重建通道产物 + 重跑本生成器）。
// ============================================================
export const HOST_MODULE_SPECS: readonly string[] = Object.freeze([
  "@agentchat/cordis",
  "@agentchat/protocol",
  "@agentchat/webui-kit",
  "ac-client-runtime",
  "ac-client-slots",
  "ac-client-ui-agents/client/api",
  "ac-client-ui-conversation/client/api",
  "ac-client-ui-group/client/api",
  "ac-client-ui-jobs/client/api",
  "ac-client-ui-layout/client",
  "ac-client-ui-layout/client/api",
  "ac-client-ui-llm-pool/client/api",
  "ac-client-ui-plugin-registry/client/api",
  "ac-client-ui-quota/client/api",
  "ac-client-ui-renderer/client",
  "ac-client-ui-renderer/client/api",
  "ac-client-ui-search-pool/client/api",
  "ac-client-ui-settings/client/api",
  "ac-client-ui-skill/client/api",
  "ac-client-ui-subagent/client/api",
  "ac-client-ui-system/client/api",
  "ac-client-ui-theme/client",
  "ac-client-ui-theme/client/api",
  "ac-client-ui-timer/client/api",
  "ac-client-ui-tool/client/api",
  "ac-client-ui-workspace/client/api",
  "pinia",
  "vue",
]);
