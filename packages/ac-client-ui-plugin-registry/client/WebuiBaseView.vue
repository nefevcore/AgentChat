<script setup lang="ts">
// ============================================================
// client/WebuiBaseView.vue —— 基座装配 · 界面视图（cr-1682）
//
// 界面行在浏览器里跑，与宿主进程里的 host 行、Agent 壳里的 shell 行是
// 三个独立的装配域。停用 = 不进 wire——宿主重扫 + 刷新页面即生效，不需要
// 重启任何 Agent。第三方 UI 行经安装器 ac.faces.web 反向适配进本基座，
// 与出厂行同权。
// 写面：webui.patch.yml（base/layer-set proc=webui）；承重行（settings /
// plugin-registry——本设置面板自身）不可停用。
// 行的中文标签无后端真值（webui.yml 只有 id + name）——前端词表，未命中回落 id。
// ============================================================
import { computed, ref } from 'vue';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, SearchInput, Select } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { WebuiRow } from './pluginApi.ts';
import BaseHead from './BaseHead.vue';

const props = defineProps<{ rows: WebuiRow[] }>();
const emit = defineEmits<{ (e: 'pending', text: string): void; (e: 'changed'): void }>();
const rpc = useClientContext()?.rpc ?? null;

/** 行中文标签（展示语义——与 ac-client-ui-* 包 description 对齐的短语；未命中回落 id） */
const LABELS: Record<string, string> = {
  midnight: 'Midnight 主题', agents: 'Agent 管理', ask: '提问卡', browser: '浏览器结果卡',
  conversation: '会话主视图', 'desktop-storage': '桌面存储', fs: '文件结果卡', goal: '目标面板',
  group: '群聊', jobs: '后台任务', 'llm-pool': '模型池', 'markdown-render': 'Markdown 渲染',
  onboarding: '引导', 'plugin-registry': '插件与装配', remote: '远程设备', 'run-code': '代码编排卡',
  'run-nodes': '运行节点', runview: '运行视图', 'search-pool': '搜索池', settings: '设置面板',
  shell: '命令结果卡', singles: '独立会话', skill: '技能数据', subagent: '子 Agent', system: '系统覆盖层',
  tickets: '工单', timer: '定时任务', todo: '待办面板', tool: '工具结果卡', usage: '用量',
  web: 'Web 结果卡', workspace: '工作区',
};
/** 行类别（图标 + 分段）：theme / ui / data（data 含渲染基座） */
type WebuiKind = 'theme' | 'ui' | 'data';
function kindOf(id: string): WebuiKind {
  if (id === 'midnight') return 'theme';
  if (id === 'markdown-render' || id === 'skill') return 'data';
  return 'ui';
}
const KIND_ICON: Record<WebuiKind, string> = { theme: 'sun', ui: 'monitor', data: 'package' };
const KIND_LABEL: Record<WebuiKind, string> = { theme: '主题', ui: '界面行', data: '数据 / 渲染' };

/** 承重行：本设置面板依赖——停用后无法再回来开启 */
const LOAD_BEARING = new Set(['settings', 'plugin-registry']);

const query = ref('');
const onlyOff = ref(false);
const busyId = ref('');
const error = ref('');
const kind = ref<'all' | WebuiKind>('all');

const kindOptions = computed(() => [
  { value: 'all', label: '全部类型 ' + props.rows.length },
  ...( ['theme', 'ui', 'data'] as WebuiKind[] ).map((k) => ({ value: k, label: KIND_LABEL[k] + ' ' + props.rows.filter((r) => kindOf(r.id) === k).length })),
]);
/** 选中具体类型时不再分段（整列同一类） */
const sectioned = computed(() => kind.value === 'all');
const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.rows.filter((r) => {
    if (onlyOff.value && !r.disabled) return false;
    if (kind.value !== 'all' && kindOf(r.id) !== kind.value) return false;
    if (!q) return true;
    return [r.id, LABELS[r.id] ?? '', r.pkg].some((f) => f.toLowerCase().includes(q));
  });
});
const sections = computed(() => sectioned.value
  ? ( ['theme', 'ui', 'data'] as WebuiKind[] ).map((k) => ({ kind: k, rows: visible.value.filter((r) => kindOf(r.id) === k) })).filter((s) => s.rows.length > 0)
  : [{ kind: kind.value as WebuiKind, rows: visible.value }]);
const offCount = computed(() => props.rows.filter((r) => r.disabled).length);

/** 切换停用：读-改-写 webui.patch.yml（层全文——保留 replace 条目与它行条目） */
async function toggle(row: WebuiRow, on: boolean): Promise<void> {
  if (!rpc || LOAD_BEARING.has(row.id)) return;
  busyId.value = row.id;
  error.value = '';
  try {
    const layer = await api.getLayer(rpc, 'webui');
    const others = layer.entries.filter((e) => e.id !== row.id && e.replace === undefined);
    const next = on ? others : [...others, { id: row.id, disabled: true }];
    await api.setLayer(rpc, 'webui', next);
    emit('pending', (on ? '启用' : '停用') + '「' + (LABELS[row.id] ?? row.id) + '」');
    emit('changed');
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busyId.value = '';
  }
}
</script>

<template>
  <div class="ba-webui">
    <BaseHead icon="monitor" title="界面" file="webui.yml">
      <template #sub>浏览器前端行 · 用户层 <code>webui.patch.yml</code> {{ offCount }} 条停用 · 停用后重启宿主 + 刷新页面生效</template>
      <template #help>
        界面行在<b>浏览器</b>里跑，与宿主进程里的 host 行、Agent 壳里的 shell 行是三个独立的装配域。停用 = 不进 wire——<b>重启宿主重扫 wire + 刷新页面</b>即生效，不需要重启任何 Agent。第三方 UI 行经安装器 <code>ac.faces.web</code> 反向适配进本基座，与出厂行同权；<code>webui.yml</code> 是生成物（事实源 = 各包 <code>ac.faces.web</code>）。
      </template>
    </BaseHead>
    <div v-if="error" class="ba-banner locked">{{ error }}</div>
    <div class="ba-filter">
      <SearchInput v-model="query" class="ba-search" placeholder="搜索界面行（名称 / id / 包）" />
      <span class="ba-cat"><Select v-model="kind" :options="kindOptions" /></span>
      <button v-if="offCount > 0" type="button" class="ba-chip" :class="{ 'is-active': onlyOff }" :aria-pressed="onlyOff" title="只显示已停用的行" @click="onlyOff = !onlyOff">已停用 {{ offCount }}</button>
      <span class="ba-count">{{ visible.length }} 行</span>
    </div>
    <div class="ba-scroll">
      <template v-for="s in sections" :key="s.kind">
        <div v-if="sectioned" class="ba-section"><span class="n">{{ s.rows.length }}</span> {{ KIND_LABEL[s.kind] }}<span class="line"></span></div>
        <div v-for="r in s.rows" :key="r.id" class="ui-row ba-row" :class="{ 'is-off': r.disabled }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon :name="KIND_ICON[kindOf(r.id)]" :size="14" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name is-static">{{ LABELS[r.id] ?? r.id }}</span>
                <span class="ba-row-id">{{ r.id }}</span>
                <span v-if="r.installed" class="ui-badge info" title="来自已安装插件——ac.faces.web 反向适配">第三方</span>
                <span v-if="r.disabled" class="ui-badge warn">已停用</span>
                <span v-if="LOAD_BEARING.has(r.id)" class="ba-src dim" title="本设置面板依赖此行——不可停用">不可停用</span>
              </div>
              <div class="ba-row-desc">{{ r.pkg }}</div>
            </div>
          </div>
          <div class="ba-row-actions">
            <Button v-if="r.disabled" variant="ghost" size="sm" :disabled="busyId === r.id" @click="toggle(r, true)">启用</Button>
            <label v-else class="ui-switch" :title="LOAD_BEARING.has(r.id) ? '本设置面板依赖此行——不可停用' : '停用后不进 wire，重启宿主 + 刷新页面生效'">
              <input type="checkbox" checked :disabled="LOAD_BEARING.has(r.id) || busyId === r.id" @change="toggle(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
      </template>
      <div v-if="visible.length === 0" class="ba-empty">没有命中的界面行</div>
    </div>
  </div>
</template>

<style scoped>
.ba-webui { display: flex; flex-direction: column; min-height: 0; height: 100%; flex: 1; }
</style>
