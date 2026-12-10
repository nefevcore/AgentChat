<!-- ============================================================
  GeneralSection.vue —— 「通用」设置节：实例级全局配置的声明驱动聚合面

  settings:section 选举席贡献（section: 'general'，order 10 头位）。
  数据源 = config/schema（row-catalog 顶层 globalConfig——各 owning 包经
  package.json ac.globalConfig 自述的实例级配置键，构建期聚合）+ config/get
  现值。本组件零键清单：面板长什么样由声明目录决定——新增配置点 = owning
  包加一条声明 + 重跑 gen，前端零改动（cr-1097 的 devMode 硬编码随本面退役，
  cr-1684）。
  面板路由（cr-1690）：声明 section 指向其他节的字段不在本节渲染；目标节
  缺席（行卸载 / 路由写错）时回落本节——设置项不随行装卸静默消失。
  字段行（控件 / 提交 / 默认态 / 反馈）= DeclaredConfigField 共用件。
  ============================================================ -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { GlobalConfigEntry } from 'ac-extension-core';
import { FeedbackNotice } from '@agentchat/webui-kit';
import { clientRuntime } from 'ac-client-runtime';
import DeclaredConfigField from './DeclaredConfigField.vue';
import { getGlobalConfig, getGlobalConfigSchema } from '../settingsApi.ts';
import { GENERAL_SECTION, groupsForSection, rowLabelOf } from '../generalModel.ts';
import { useConfigWriter } from '../configWriter.ts';

const entries = ref<GlobalConfigEntry[]>([]);
const config = ref<Record<string, unknown>>({});
const loading = ref(true);
const loadError = ref('');
/** 写后回读现值（写后面貌以服务端为准） */
async function reload(): Promise<void> {
  config.value = (await getGlobalConfig()).config;
}
const writer = useConfigWriter(reload);

// ── 声明字段的面板路由在场判定：settings:section 贡献的 meta.section（版本
//    计数轴 D14——域行装卸 → 在场集即时变化）──
const runtime = clientRuntime();
const sectionVersion = ref(runtime?.slots.version('settings:section') ?? 0);
const offSectionSlot = runtime?.on('slots/changed', (key: string) => {
  if (key === 'settings:section') sectionVersion.value++;
});
onBeforeUnmount(() => offSectionSlot?.());
const presentSections = computed<ReadonlySet<string>>(() => {
  void sectionVersion.value; // 依赖锚
  const keys = (clientRuntime()?.slots.entries('settings:section') ?? [])
    .map((e) => e.meta?.section)
    .filter((s): s is string => typeof s === 'string' && s !== '');
  return new Set(keys);
});

async function load(): Promise<void> {
  try {
    const [schema, cfg] = await Promise.all([getGlobalConfigSchema(), getGlobalConfig()]);
    entries.value = schema.groups;
    config.value = cfg.config;
    loadError.value = '';
  } catch (e) {
    loadError.value = '全局配置目录不可用：' + (e instanceof Error ? e.message : String(e));
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });

/** 本节渲染的组：未路由 / 路由到本节 / 路由目标缺席（回落）的字段 */
const groups = computed(() => groupsForSection(entries.value, GENERAL_SECTION, presentSections.value));
</script>

<template>
  <div class="gs-section">
    <p class="gs-sub">实例级全局配置——每一项由其所属插件包声明；保存即落盘，生效时机见各项说明。</p>
    <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
    <div v-else-if="loading" class="gs-status">加载中…</div>
    <div v-else-if="groups.length === 0" class="gs-status">暂无可配置的全局项</div>
    <section v-for="g in groups" :key="g.id" class="gs-group">
      <!-- 多字段组画组标题（label + owner 徽章）；单字段组不画标题，owner 徽章随行 -->
      <header v-if="g.fields.length > 1" class="gs-head">
        <span class="gs-head-title">{{ g.label }}</span>
        <span class="ui-badge dim" :title="'声明方：' + g.owner">{{ g.owner }}</span>
      </header>
      <p v-if="g.fields.length > 1 && g.description" class="gs-head-desc">{{ g.description }}</p>
      <div class="gs-fields">
        <DeclaredConfigField
          v-for="f in g.fields"
          :key="f.key"
          :field="f"
          :label="rowLabelOf(g, f)"
          :owner="g.fields.length === 1 ? g.owner : undefined"
          :config="config"
          :writer="writer"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.gs-section { display: flex; flex-direction: column; gap: var(--space-4); }
.gs-sub { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
.gs-status { padding: var(--space-6) 0; text-align: center; color: var(--text-3); font-size: var(--fs-md); }

/* 组：标题行 + 字段列（单字段组不画标题——见 rowLabelOf 前缀规则） */
.gs-group { display: flex; flex-direction: column; gap: var(--space-2); }
.gs-head { display: flex; align-items: center; gap: var(--space-2); padding-top: var(--space-2); }
.gs-head-title { font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); }
.gs-head-desc { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
.gs-fields { display: flex; flex-direction: column; gap: var(--space-2); }
</style>