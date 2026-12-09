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
import { Button, Checkbox, Icon, SearchInput } from '@agentchat/webui-kit';
import * as api from './pluginApi.ts';
import type { WebuiRow } from './pluginApi.ts';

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
/** 行类别（图标 + 分段） */
type WebuiKind = 'theme' | 'render' | 'data' | 'ui';
function kindOf(id: string): WebuiKind {
  if (id === 'midnight') return 'theme';
  if (id === 'markdown-render') return 'render';
  if (id === 'skill') return 'data';
  return 'ui';
}
const KIND_ICON: Record<ReturnType<typeof kindOf>, string> = { theme: 'sun', render: 'file-text', data: 'package', ui: 'monitor' };

/** 承重行：本设置面板依赖——停用后无法再回来开启 */
const LOAD_BEARING = new Set(['settings', 'plugin-registry']);

const query = ref('');
const onlyOff = ref(false);
const busyId = ref('');
const error = ref('');
const section = ref<'all' | 'theme' | 'ui' | 'data'>('all');

const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.rows.filter((r) => {
    if (onlyOff.value && !r.disabled) return false;
    if (section.value !== 'all' && kindOf(r.id) !== section.value) return false;
    if (!q) return true;
    return [r.id, LABELS[r.id] ?? '', r.pkg].some((f) => f.toLowerCase().includes(q));
  });
});
const themes = computed(() => visible.value.filter((r) => kindOf(r.id) === 'theme'));
const base = computed(() => visible.value.filter((r) => kindOf(r.id) === 'ui'));
const data = computed(() => visible.value.filter((r) => kindOf(r.id) === 'data' || kindOf(r.id) === 'render'));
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
    <div class="ba-head">
      <div class="ba-head-icon"><Icon name="monitor" :size="18" /></div>
      <div class="ba-head-title">
        <h3>界面 <span class="ba-row-id">webui.yml</span></h3>
        <div class="ba-sub">浏览器前端行 · 单份 · 用户层 <code>webui.patch.yml</code> {{ offCount }} 条停用 · 生成物（事实源 = 各包 <code>ac.faces.web</code>）</div>
      </div>
    </div>
    <div class="ba-banner">
      <Icon name="info" :size="14" />
      <div>界面行在<b>浏览器</b>里跑，与宿主进程里的 host 行、Agent 壳里的 shell 行是三个独立的装配域。停用 = 不进 wire——<b>重启宿主重扫 wire + 刷新页面</b>即生效，不需要重启任何 Agent。第三方 UI 行经安装器 <code>ac.faces.web</code> 反向适配进本基座，与出厂行同权。</div>
    </div>
    <div v-if="error" class="ba-banner locked">{{ error }}</div>
    <div class="ba-filter">
      <SearchInput v-model="query" class="ba-search" placeholder="搜索界面行（名称 / id / 包）" />
      <Checkbox v-model="onlyOff" :disabled="offCount === 0">只看停用{{ offCount ? '（' + offCount + '）' : '' }}</Checkbox>
      <span class="ba-count">{{ rows.length }} 行</span>
    </div>
    <div class="ba-chips">
      <button class="ba-chip" :class="{ 'is-active': section === 'all' }" @click="section = 'all'">全部<span class="n">{{ rows.length }}</span></button>
      <button class="ba-chip" :class="{ 'is-active': section === 'theme' }" @click="section = 'theme'">主题</button>
      <button class="ba-chip" :class="{ 'is-active': section === 'ui' }" @click="section = 'ui'">界面行</button>
      <button class="ba-chip" :class="{ 'is-active': section === 'data' }" @click="section = 'data'">数据 / 渲染</button>
    </div>
    <div class="ba-scroll">
      <template v-if="themes.length">
        <div class="ba-section"><span class="n">{{ themes.length }}</span> 主题<span class="line"></span></div>
        <div v-for="r in themes" :key="r.id" class="ui-row ba-row" :class="{ 'is-on': !r.disabled, 'is-off': r.disabled }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon :name="KIND_ICON.theme" :size="14" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name is-static">{{ LABELS[r.id] ?? r.id }}</span>
                <span class="ba-row-id">{{ r.id }}</span>
                <span class="ba-src cap">webui.yml</span>
                <span class="ui-badge info">主题</span>
                <span v-if="r.disabled" class="ui-badge warn">已停用</span>
              </div>
              <div class="ba-row-desc">{{ r.pkg }}</div>
            </div>
          </div>
          <div class="ba-row-actions">
            <label class="ui-switch" :title="r.disabled ? '已停用——开启后重启宿主重扫 wire，刷新页面生效' : '停用后不进 wire，刷新页面生效（全体用户）'">
              <input type="checkbox" :checked="!r.disabled" :disabled="busyId === r.id" @change="toggle(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
      </template>
      <template v-if="base.length">
        <div class="ba-section"><span class="n">{{ base.length }}</span> 界面行<span class="line"></span></div>
        <div v-for="r in base" :key="r.id" class="ui-row ba-row" :class="{ 'is-off': r.disabled }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon :name="KIND_ICON.ui" :size="14" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name is-static">{{ LABELS[r.id] ?? r.id }}</span>
                <span class="ba-row-id">{{ r.id }}</span>
                <span class="ba-src" :class="r.installed ? 'inst' : 'cap'">{{ r.installed ? '第三方' : 'webui.yml' }}</span>
                <span v-if="r.disabled" class="ui-badge warn">已停用</span>
                <span v-if="LOAD_BEARING.has(r.id)" class="ba-src dim" title="本设置面板依赖此行——不可停用">不可停用</span>
              </div>
              <div class="ba-row-desc">{{ r.pkg }}</div>
            </div>
          </div>
          <div class="ba-row-actions">
            <Button v-if="r.disabled" variant="ghost" size="sm" :disabled="busyId === r.id" @click="toggle(r, true)">启用</Button>
            <label v-else class="ui-switch" :title="LOAD_BEARING.has(r.id) ? '本设置面板依赖此行——不可停用' : '停用后不进 wire，刷新页面生效（全体用户）'">
              <input type="checkbox" checked :disabled="LOAD_BEARING.has(r.id) || busyId === r.id" @change="toggle(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
      </template>
      <template v-if="data.length">
        <div class="ba-section"><span class="n">{{ data.length }}</span> 数据 / 渲染基座（零装载）<span class="line"></span></div>
        <div v-for="r in data" :key="r.id" class="ui-row ba-row" :class="{ 'is-off': r.disabled }">
          <div class="ba-row-main">
            <div class="ba-row-icon"><Icon :name="KIND_ICON[kindOf(r.id)]" :size="14" /></div>
            <div class="ba-row-body">
              <div class="ba-row-title">
                <span class="ba-row-name is-static">{{ LABELS[r.id] ?? r.id }}</span>
                <span class="ba-row-id">{{ r.id }}</span>
                <span class="ba-src cap">webui.yml</span>
                <span class="ui-badge dim">{{ kindOf(r.id) === 'theme' ? '主题' : kindOf(r.id) === 'render' ? '渲染基座' : '数据' }}</span>
                <span v-if="r.disabled" class="ui-badge warn">已停用</span>
              </div>
              <div class="ba-row-desc">{{ r.pkg }}</div>
            </div>
          </div>
          <div class="ba-row-actions">
            <Button v-if="r.disabled" variant="ghost" size="sm" :disabled="busyId === r.id" @click="toggle(r, true)">启用</Button>
            <label v-else class="ui-switch" title="停用后不进 wire，刷新页面生效">
              <input type="checkbox" checked :disabled="busyId === r.id" @change="toggle(r, ($event.target as HTMLInputElement).checked)">
              <span class="ui-switch-track"><span class="ui-switch-dot" /></span>
            </label>
          </div>
        </div>
      </template>
      <div v-if="visible.length === 0" class="ba-empty">没有命中的界面行</div>
    </div>
    <div class="ba-foot"><code>profile/webui.patch.yml</code> · 停用不进 wire · 重启宿主重扫 + 刷新页面生效</div>
  </div>
</template>

<style scoped>
.ba-webui { display: flex; flex-direction: column; min-height: 0; height: 100%; flex: 1; }
</style>
