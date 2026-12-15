<!-- ============================================================
  DeclaredGroupsSection.vue —— 声明驱动设置节（实例级全局配置的泛化渲染面；
  cr-1684 自「通用」节 GeneralSection 长出，cr-1757 按组 section 路由到各域节）

  props.section = 本节渲染哪些声明组（config/schema 的 groups 按 section 过滤）：
  缺省 = 「通用」节（无 section 的组——跨域项：开发者模式 / 时区）；'files' /
  'archive' / … = 声明节。数据源 = config/schema + config/get 现值，本组件零键
  清单：面板长什么样由声明目录决定——新增配置点 = owning 包加一条声明 + 重跑
  gen，前端零改动。
  挂载三形态（面板壳 SettingsPanel 决定）：① 通用节——settings 行的 settings:section
  席位条目；② 目录派生节——左树叶自声明节派生、无域行认领，整节 = 本组件（节间
  切换复用实例，按 section 重载）；③ 追加在域行节之后——域行贡献了叶（如「远程
  设备」：域组件在上、路由组在下，壳传 class 收紧顶距）。
  字段行（控件 / 提交 / 默认态 / 反馈）= DeclaredConfigField，按组装进 kit
  FieldGroup 组容器（描边 + 行间细线 + 轻影，无底色——cr-1697）。数字 / 枚举下拉行标
  short-control——宽面板里标签与控件并排，长输入保持上下（cr-1715）。
  ============================================================ -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { GlobalConfigEntry } from 'ac-extension-core';
import { FeedbackNotice, FieldGroup } from '@agentchat/webui-kit';
import DeclaredConfigField from './DeclaredConfigField.vue';
import { getGlobalConfig, getGlobalConfigSchema } from '../settingsApi.ts';
import { rowLabelOf } from '../generalModel.ts';
import { useConfigWriter } from '../configWriter.ts';

const props = defineProps<{
  /** 本节 id：渲染声明了该 section 的组；缺省 = 通用（无 section 的组） */
  section?: string;
  /** 节词条：组名与节名同名时行标签不加前缀（rowLabelOf） */
  sectionLabel?: string;
}>();

const entries = ref<GlobalConfigEntry[]>([]);
const config = ref<Record<string, unknown>>({});
const loading = ref(true);
const loadError = ref('');
/** 写后回读现值（写后面貌以服务端为准） */
async function reload(): Promise<void> {
  config.value = (await getGlobalConfig()).config ?? {};
}
const writer = useConfigWriter(reload);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [schema, cfg] = await Promise.all([getGlobalConfigSchema(), getGlobalConfig()]);
    entries.value = schema.groups.filter((g) => g.section === props.section);
    config.value = cfg.config ?? {};
    loadError.value = '';
  } catch (e) {
    loadError.value = '全局配置目录不可用：' + (e instanceof Error ? e.message : String(e));
  } finally {
    loading.value = false;
  }
}

// section 是可变 prop：壳层在目录派生节之间切换时复用同一实例（同分支、无 key）——
// 只在挂载时拉一次会停留在上一节的组。按 section 重载（immediate = 首次挂载）
watch(() => props.section, () => { void load(); }, { immediate: true });

const groups = computed(() => entries.value);
</script>

<template>
  <div class="gs-section">
    <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
    <div v-else-if="loading" class="gs-status">加载中…</div>
    <div v-else-if="groups.length === 0" class="gs-status">暂无可配置的项</div>
    <section v-for="g in groups" :key="g.id" class="gs-group">
      <!-- 多字段组画组标题（label + owner 徽章）；单字段组不画标题，owner 徽章随行；
           字段行装进 FieldGroup——组容器承担分层，行本身归平（cr-1697） -->
      <header v-if="g.fields.length > 1" class="gs-head">
        <span class="gs-head-title">{{ g.label }}</span>
        <span class="ui-badge dim" :title="'声明方：' + g.owner">{{ g.owner }}</span>
      </header>
      <p v-if="g.fields.length > 1 && g.description" class="gs-head-desc">{{ g.description }}</p>
      <FieldGroup>
        <DeclaredConfigField
          v-for="f in g.fields"
          :key="f.key"
          :field="f"
          :label="rowLabelOf(g, f, sectionLabel)"
          :owner="g.fields.length === 1 ? g.owner : undefined"
          :config="config"
          :writer="writer"
        />
      </FieldGroup>
    </section>
  </div>
</template>

<style scoped>
.gs-section { display: flex; flex-direction: column; gap: var(--space-6); }
.gs-status { padding: var(--space-6) 0; text-align: center; color: var(--text-3); font-size: var(--fs-md); }

/* 组：标题行 + 字段组容器（kit FieldGroup；单字段组不画标题——见 rowLabelOf 前缀规则） */
.gs-group { display: flex; flex-direction: column; gap: var(--space-3); }
.gs-head { display: flex; align-items: center; gap: var(--space-2); }
.gs-head-title { font-size: var(--fs-lg); font-weight: 600; color: var(--text-1); }
.gs-head-desc { margin: 0; color: var(--text-3); font-size: var(--fs-sm); line-height: 1.6; }
</style>
