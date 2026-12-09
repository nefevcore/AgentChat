<script setup lang="ts">
// ============================================================
// client/PluginLibraryHost.vue —— 插件库节宿主（settings:section 贡献）
//（M28 P2：原 settings SettingsPanel 内联 PluginLibraryPane 迁入；
//  M29 P1-3a：数据面归域——本包 pluginApi 自取数〔D23-A〕；
//  cr-1681：取数面收窄为包面——安装记录 / 暂存记录 / 健康对账 / 权限词汇。
//  行偏好 / 目录 / 事件链各面随「插件目录」「插件配置」页签退场，契约仍住
//  pluginApi——基座装配视图回归时直连）
// ============================================================
import { onMounted, onUnmounted, ref } from 'vue';
import PluginLibraryPane from './PluginLibraryPane.vue';
import * as pluginApi from './pluginApi.ts';
import type { InstalledPkg, PkgHealth, StagingPkg } from './pluginApi.ts';
import type { PluginPermissionsView } from 'ac-client-ui-settings/client/api';
import { useClientContext } from 'ac-client-runtime';

const rpc = useClientContext()?.rpc ?? null;

const installed = ref<InstalledPkg[]>([]);
const staging = ref<StagingPkg[]>([]);
const health = ref<PkgHealth[]>([]);
const warnings = ref<string[]>([]);
const permissions = ref<PluginPermissionsView | null>(null);
/** 包面装载失败（plugin-registry 行不在集 / RPC 面下线）——面板呈现错误横幅而非空库 */
const loadError = ref('');

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 并发守卫：WS 事件风暴（install/reload 连发）时多个在途请求乱序返回，
 *  旧响应最后落地会把新清单回退——只接受最新一次调用发起的响应。 */
let seq = 0;
async function loadAll(): Promise<void> {
  if (!rpc) return;
  const cur = ++seq;
  const [instR, stgR, healthR, permR] = await Promise.allSettled([
    pluginApi.getInstalled(rpc),
    pluginApi.getStaging(rpc),
    pluginApi.getHealth(rpc),
    pluginApi.getPermissions(rpc),
  ]);
  if (cur !== seq) return;
  loadError.value = instR.status === 'rejected'
    ? errText(instR.reason)
    : stgR.status === 'rejected' ? errText(stgR.reason) : '';
  // 失败分支保留上次清单（不清空——瞬时断连不至于把面板打成空库）
  if (instR.status === 'fulfilled') installed.value = instR.value.installed;
  if (stgR.status === 'fulfilled') staging.value = stgR.value.staging;
  if (healthR.status === 'fulfilled') health.value = healthR.value.entries;
  if (permR.status === 'fulfilled') permissions.value = permR.value;
  warnings.value = [
    ...(instR.status === 'fulfilled' ? instR.value.warnings : []),
    ...(healthR.status === 'fulfilled' ? healthR.value.warnings : []),
  ];
}

const offWire = rpc?.onEvent((type: string) => {
  if (type === 'plugin/updated') void loadAll();
});
onMounted(() => { void loadAll(); });
onUnmounted(() => offWire?.());
</script>

<template>
  <PluginLibraryPane
    :installed="installed"
    :staging="staging"
    :health="health"
    :warnings="warnings"
    :permissions="permissions"
    :load-error="loadError || undefined"
    @refresh="loadAll()"
  />
</template>
