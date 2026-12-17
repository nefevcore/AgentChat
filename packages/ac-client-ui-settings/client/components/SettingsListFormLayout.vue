<script setup lang="ts">
// ============================================================
// components/SettingsListFormLayout.vue —— 「清单 + 表单」双栏节壳（cr-1803）
//
// 自 ui-agents AgentSettingsHost（cr-1700 立、cr-1720 / cr-1771 细节收口）抽出的
// 宿主编排：Agent 设置 / 工作区设置两个 settings:section 节共用一份——开合、滚动面、
// 行规格、空态、选择条在壳内单源，节只传数据与插槽。此前工作区设置节照抄了一份
//（两套 UI 各自演化即走散——用户裁决不接受）。
//
// 壳管：
//   · 容器查询开合（宽：清单列在左 / 窄：清单列收成表单列顶部选择条——阈值 756 与
//     cr-1720 同口径）；
//   · 滚动面：节根 height:100% 填满壳层 .sp-main，表单头常驻、仅表单体与清单区滚
//    （本壳不贡献 meta.description——画了壳层节头即溢出，说明住节内）；
//   · 清单列：搜索 + 行清单（行渲染归默认插槽——头像 / 徽章 / 行内动作是域语义）+
//     foot 计数 + 「无匹配」空态；
//   · 选择条（窄容器）与表单列（头槽 + 体槽）；
//   · 全空态（无条目）。
// 选中态 / 装载中高亮 / 未保存守护 / 自动选中 / 新建删除归宿主节（编排含域 RPC），
// 壳只收 activeId 与 select 事件。
// ============================================================
import { computed, ref } from 'vue';
import { Select, SearchInput } from '@agentchat/webui-kit';
import '../settingsListForm.css';
// 表单体语义样式（表单头 / 分区 / 横幅 / 注释 / 清单行 / 能力配置单元段——as-* / ap-* 类名随历史保留）
import '../settingsForm.css';

export interface ListFormItem {
  id: string;
  /** 搜索匹配文本（名称 / 路径 / id 拼好传入） */
  searchText: string;
  /** 选择条选项文案（名称 · 副文案） */
  pickerLabel: string;
}

const props = defineProps<{
  /** 条目（顺序即清单顺序） */
  items: ListFormItem[];
  /** 当前选中 / 装载中高亮位（'' = 无） */
  activeId: string;
  /** 搜索框占位 */
  searchPlaceholder: string;
  /** 条目名词（foot 计数：「N 个 Agent」/「N 个工作区」） */
  itemNoun: string;
  /** 清单列宽（缺省 208——cr-1777） */
  listWidth?: number;
  /** 有条目时表单列是否已有选中（无 = 表单列空态） */
  hasSelection: boolean;
  /** 表单列空态文案 */
  emptySelectionText?: string;
}>();
const emit = defineEmits<{ (e: 'select', id: string): void }>();

const query = ref('');
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? props.items.filter((it) => it.searchText.toLowerCase().includes(q)) : props.items;
});
const pickerOptions = computed(() => filtered.value.map((it) => ({ value: it.id, label: it.pickerLabel })));
/** 数量词与名词的间隔：ASCII 名词（Agent）前留空格、中文名词不留——「2 个 Agent」/「9 个工作区」 */
const spaced = computed(() => /^[\x21-\x7e]/.test(props.itemNoun) ? ' ' : '');
const footText = computed(() => query.value.trim()
  ? `${filtered.value.length} / ${props.items.length} 个`
  : `${props.items.length} 个${spaced.value}${props.itemNoun}`);
const noneText = computed(() => `无匹配的${spaced.value}${props.itemNoun}`);
const emptyText = computed(() => `暂无${spaced.value}${props.itemNoun}`);
</script>

<template>
  <div class="slf-root" :style="listWidth !== undefined ? { '--slf-list-w': listWidth + 'px' } : undefined">
    <slot name="notice" />
    <slot v-if="items.length === 0" name="empty">
      <div class="slf-empty">{{ emptyText }}</div>
    </slot>
    <div v-else class="slf-body">
      <div class="slf-list-col">
        <div class="slf-list-head">
          <!-- 搜索归壳（过滤单源）；域动作（新建钮等）经 list-head-suffix 补位 -->
          <SearchInput v-model="query" :placeholder="searchPlaceholder" />
          <slot name="list-head-suffix" />
        </div>
        <div class="slf-list-rows">
          <div
            v-for="it in filtered"
            :key="it.id"
            class="ui-row slf-row"
            :class="{ 'is-selected': it.id === activeId }"
          >
            <slot name="row" :item="it" :active="it.id === activeId" />
          </div>
          <div v-if="filtered.length === 0" class="slf-list-none">{{ noneText }}</div>
        </div>
        <div class="slf-list-foot">{{ footText }}</div>
      </div>
      <div class="slf-form-col">
        <!-- 窄容器：清单列收成选择条（宽容器由样式隐藏） -->
        <div class="slf-picker">
          <slot name="picker-prefix" />
          <Select :options="pickerOptions" :model-value="activeId" @update:model-value="emit('select', $event)" />
          <slot name="picker-suffix" />
        </div>
        <slot v-if="hasSelection" />
        <div v-else class="slf-empty slf-form-empty">{{ emptySelectionText ?? '选择一项查看与编辑' }}</div>
      </div>
    </div>
  </div>
</template>
