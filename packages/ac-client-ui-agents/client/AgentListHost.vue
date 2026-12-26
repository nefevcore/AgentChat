<script setup lang="ts">
// ============================================================
// client/AgentListHost.vue —— agents 域面板宿主（list-panel:domain
// 选举席贡献；绑线经 ctx.groups 服务面直连）
// ============================================================
import { computed } from 'vue';
import AgentList from './AgentList.vue';
import { useClientContext } from 'ac-client-runtime';

const groupSvc = useClientContext()?.groups;
const groups = computed(() => groupSvc?.groups.value ?? []);
const activeGroupId = computed(() => groupSvc?.activeGroupId.value ?? '');

/** 下拉刷新：群名册重拉（失败静默——服务面已 catch） */
function refreshGroups() {
  return groupSvc?.fetchGroups() ?? Promise.resolve();
}
</script>

<template>
  <AgentList
    :groups="groups"
    :active-group-id="activeGroupId"
    :refresh-groups="refreshGroups"
    @select-group="(id: string) => groupSvc?.selectGroup(id)"
    @deselect-group="() => groupSvc?.deselectGroup()"
    @create-group="() => groupSvc?.openCreateGroup()"
  />
</template>
