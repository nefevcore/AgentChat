<script setup lang="ts">
// ============================================================
// client/HostBaseView.vue —— 基座装配 · 宿主进程视图（cr-1682）
//
// 宿主是信任域（进程内、沙箱外）：第三方插件不能进这里（fail-closed）。
// 本页只管理出厂宿主行的停用；宿主行没有 Agent 维度——对所有 Agent 一视同仁。
// 停用写 host-rows.json（rows/set——宿主 boot 主读源，与 host.patch.yml 的
// disabled 并集派生；本视图不开层写面：宿主行 config 元数据无源）。
// 承重行（web-server / ws-bridge / webui / web-api——停了本设置界面就没了）
// 不可停用。
// ============================================================
import { computed, onMounted, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Checkbox, Icon, SearchInput } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { RichRow } from './baseAssemblyModel.ts';

const props = defineProps<{ rows: RichRow[] }>();
const emit = defineEmits<{ (e: 'pending', text: string): void }>();
const rpc = useClientContext()?.rpc ?? null;

const prefs = ref<{ rows: Array<{ id: string; disabled: boolean }>; file: string }>({ rows: [], file: '' });
const loadError = ref('');
const busyId = ref('');
async function loadPrefs(): Promise<void> {
  if (!rpc) return;
  try {
    prefs.value = await api.getRowPrefs(rpc);
    loadError.value = '';
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(() => { void loadPrefs(); });

/** 承重行：停用会关闭本设置界面的后端——硬闸（与 boot 的 WEB_RING_ROWS 同集合 + post-office 投递面） */
const LOAD_BEARING = new Set(['web-server', 'ws-bridge', 'webui', 'web-api', 'post-office', 'agent-admin']);

const disabledSet = computed(() => new Set(prefs.value.rows.filter((r) => r.disabled).map((r) => r.id)));
function isOff(id: string): boolean { return disabledSet.value.has(id); }
function isLoadBearing(id: string): boolean { return LOAD_BEARING.has(id); }

async function toggle(row: RichRow, on: boolean): Promise<void> {
  if (!rpc || isLoadBearing(row.id)) return;
  busyId.value = row.id;
  loadError.value = '';
  try {
    prefs.value = await api.setRowPref(row.id, !on, rpc);
    emit('pending', (on ? '启用' : '停用') + '「' + row.id + '」');
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyId.value = '';
  }
}

// ── 分组（原型四组：按行 id 词表归类——展示语义） ──
const GROUPS: Array<{ label: string; ids: string[] }> = [
  { label: '基础设施与编排', ids: ['logger-console', 'timer', 'config', 'post-office', 'guardian', 'host-face', 'timers', 'fs-source', 'event-policy', 'session-index', 'conv-settings', 'inbound', 'backup'] },
  { label: '身份与授权', ids: ['auth-registry', 'agents', 'preset-builtin', 'agent-admin', 'profile-face'] },
  { label: 'Web 与通信', ids: ['web-server', 'ws-bridge', 'webui', 'web-api', 'remote-link', 'inbound-face', 'timer-face'] },
  { label: '数据', ids: ['usage', 'plugin-registry', 'plugin-market', 'singles', 'group'] },
];
const groupOf = (id: string): string => GROUPS.find((g) => g.ids.includes(id))?.label ?? '基础设施与编排';

const query = ref('');
const onlyOff = ref(false);
const rowsByGroup = computed(() => {
  const q = query.value.trim().toLowerCase();
  const hit = (r: RichRow): boolean => !q || [r.id, r.description ?? ''].some((f) => f.toLowerCase().includes(q));
  const list = props.rows.filter((r) => hit(r) && (!onlyOff.value || isOff(r.id)));
  const byGroup = new Map<string, RichRow[]>();
  for (const r of list) {
    const g = groupOf(r.id);
    const arr = byGroup.get(g);
    if (arr !== undefined) arr.push(r);
    else byGroup.set(g, [r]);
  }
  return GROUPS.map((g) => ({ label: g.label, rows: byGroup.get(g.label) ?? [] })).filter((g) => g.rows.length > 0);
});
const offCount = computed(() => props.rows.filter((r) => isOff(r.id)).length);
</script>

<template>
  <div class="ba-host">
    <div class="ba-head">
      <div class="ba-head-icon"><Icon name="cpu" :size="18" /></div>
      <div class="ba-head-title">
        <h3>宿主进程 <span class="ba-row-id">host.yml</span></h3>
        <div class="ba-sub">平台设施 · 单实例 · 用户层 <code>host-rows.json</code> {{ prefs.rows.filter((r) => r.disabled).length }} 条停用 · 第三方宿主行 fail-closed</div>
      </div>
    </div>
    <div class="ba-banner locked">
      <Icon name="lock" :size="14" />
      <div>宿主是信任域（进程内、沙箱外）：<b>第三方插件不能进这里</b>。本页只管理出厂宿主行的停用；停用 web-api / web-server / webui 会关闭本设置界面，故不可停用。宿主行<b>没有 Agent 维度</b>——对所有 Agent 一视同仁。</div>
    </div>
    <div v-if="loadError" class="ba-banner locked">{{ loadError }}</div>
    <div class="ba-filter">
      <SearchInput v-model="query" class="ba-search" placeholder="搜索宿主行（名称 / 描述）" />
      <Checkbox v-model="onlyOff" :disabled="offCount === 0">只看停用{{ offCount ? '（' + offCount + '）' : '' }}</Checkbox>
      <span class="ba-count">{{ rows.length }} 行</span>
    </div>
    <div class="ba-scroll">
      <template v-for="g in rowsByGroup" :key="g.label">
        <div class="ba-section"><span class="n">{{ g.rows.length }}</span> {{ g.label }}<span class="line"></span></div>
        <div v-for="r in g.rows" :key="r.id" class="ui-row ba-row" :class="{ 'is-off': isOff(r.id) }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon name="cpu" :size="14" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name is-static" :title="r.path">{{ r.id }}</span>
                <span class="ba-src host">host.yml</span>
                <span v-if="isOff(r.id)" class="ui-badge warn">已停用</span>
                <span v-if="isLoadBearing(r.id)" class="ba-src dim" title="承重行：停用会关闭本设置界面后端——不可停用">不可停用</span>
              </div>
              <div class="ba-row-desc" :title="r.description">{{ r.description ?? '—' }}</div>
            </div>
          </div>
          <div class="ba-row-actions">
            <Button v-if="isOff(r.id)" variant="ghost" size="sm" :disabled="busyId === r.id" @click="toggle(r, true)">启用</Button>
            <label
              v-else
              class="ui-switch"
              :title="isLoadBearing(r.id) ? '承重行不可停用' : '停用后重启宿主生效（宿主行无 Agent 维度）'"
            >
              <input type="checkbox" :checked="!isOff(r.id)" :disabled="isLoadBearing(r.id) || busyId === r.id" @change="toggle(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
      </template>
      <div v-if="rowsByGroup.length === 0" class="ba-empty">没有命中的宿主行</div>
    </div>
    <div class="ba-foot"><code>{{ prefs.file ? prefs.file.replace(/^.*[\\/]/, '') : 'host-rows.json' }}</code> · 宿主行无 Agent 维度 · 停用 / 启用恒冷生效——重启宿主后装载</div>
  </div>
</template>

<style scoped>
.ba-host { display: flex; flex-direction: column; min-height: 0; height: 100%; flex: 1; }
</style>
