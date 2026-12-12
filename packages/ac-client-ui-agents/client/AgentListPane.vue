<script setup lang="ts">
// ============================================================
// AgentListPane.vue —— Agent 设置 · 清单列（cr-1700 2026-12-12；
// cr-1720 2026-12-12 行内删除回归）
//
// 「清单 + 表单」单屏双栏的左栏：搜索 + 新建入口 + Agent 清单，选中即显
// （配置在右栏表单里编辑，不再切页）。选中位由宿主下发 activeId——含装载中
// 的那一位，点选即高亮。增删与取数编排归宿主（useAgentSettings），本件只管
// 过滤与行呈现。
// 行只陈述身份（头像 / 名称 / ID）：tag 时代的档位徽章与模型摘要服务于
// 「一次显式大量」的列表页形态，随该形态退役——这些事实在表单分区里可读。
// 唯一保留的行内提示是「未配置模型」：需要人处理的问题才值得在清单上占位。
// 删除入口在行上（cr-1720：表单页脚退役，高度还给表单体）。危险动作不常驻
// ——悬停 / 选中行浮现，确认归宿主；键盘路径 = 选中行的删除钮进 Tab 序。
// ============================================================
import { computed, ref } from 'vue';
import { Avatar, Button, IconAction, SearchInput } from '@agentchat/webui-kit';
import type { AgentBrief } from './useAgentSettings.ts';
import { modelSummaryOf, type ModelPools } from './modelSummary.ts';
import { scrollReveal } from './scrollReveal.ts';

const props = defineProps<{
  agents: AgentBrief[];
  /** 模型池读面（「未配置模型」判定的连接默认 / 全局默认解析） */
  pools: ModelPools;
  /** 清单高亮位（当前选中，或点选后装载中的那一位；'' = 无） */
  activeId: string;
}>();
const emit = defineEmits<{
  (e: 'select', agentId: string): void;
  (e: 'create'): void;
  (e: 'delete', agentId: string): void;
}>();

const query = ref('');

const rows = computed(() => props.agents.map((agent) => {
  const summary = modelSummaryOf({ provider: agent.provider, model: agent.model }, props.pools);
  return {
    agent,
    displayName: agent.name || agent.id,
    // 虚拟身份不跑 LLM 循环——「未配置模型」对其不是问题
    noModel: summary.source === 'none' && !agent.virtual,
  };
}));

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return rows.value;
  return rows.value.filter((r) => r.displayName.toLowerCase().includes(q) || r.agent.id.toLowerCase().includes(q));
});
</script>

<template>
  <div class="as-list-col">
    <div class="as-list-head">
      <SearchInput v-model="query" placeholder="搜索 Agent" />
      <Button variant="ghost" size="sm" icon="plus" title="新建 Agent" aria-label="新建 Agent" @click="emit('create')" />
    </div>
    <div class="as-list-rows as-scroll" v-on="scrollReveal">
      <!-- 行底座 = kit .ui-row；主区是原生 button（点击 / 回车选中——键盘可达），
           删除钮在主区外（button 不可嵌套） -->
      <div
        v-for="r in filteredRows"
        :key="r.agent.id"
        class="ui-row as-row"
        :class="{ 'is-selected': r.agent.id === activeId }"
      >
        <button
          type="button"
          class="as-row-main"
          :aria-current="r.agent.id === activeId ? 'true' : undefined"
          @click="emit('select', r.agent.id)"
        >
          <Avatar :src="r.agent.avatar" :name="r.displayName" :size="28" />
          <span class="as-row-body">
            <span class="as-row-name">{{ r.displayName }}</span>
            <span class="as-row-meta">
              <span class="as-mono">{{ r.agent.id }}</span>
              <span
                v-if="r.noModel"
                class="ui-badge warn"
                title="未指定模型，且模型池没有可用连接——到「模型管理」添加连接，或在表单的「模型」分区选择"
              >未配置模型</span>
            </span>
          </span>
        </button>
        <IconAction
          class="as-row-del"
          icon="trash"
          :label="`删除「${r.displayName}」`"
          :tabindex="r.agent.id === activeId ? undefined : -1"
          @click="emit('delete', r.agent.id)"
        />
      </div>
      <div v-if="filteredRows.length === 0" class="as-list-none">无匹配的 Agent</div>
    </div>
    <div class="as-list-foot">{{ query.trim() ? `${filteredRows.length} / ${agents.length} 个` : `${agents.length} 个 Agent` }}</div>
  </div>
</template>

<style scoped>
/* 开合归节共享样式（agentSettings.css——容器窄时整列收成选择条）；此处只留列内排布 */
.as-list-col {
  width: var(--as-list-w, 236px); flex: none; flex-direction: column;
  gap: var(--space-2); min-height: 0;
}
.as-list-head { display: flex; align-items: center; gap: var(--space-1); flex: none; }
.as-list-rows { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; }
/* 行底座 = kit .ui-row（hover 亮底 / 选中纯底色）；主区是 button，删除钮悬在行右缘 */
.as-row { position: relative; padding: 6px 8px; }
.as-row-main {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px;
  padding: 0; border: 0; background: none; text-align: left; font: inherit; color: inherit; cursor: pointer;
}
/* 文本区恒为删除钮让位（26px）——钮显隐不挤动文字 */
.as-row-body { flex: 1; min-width: 0; padding-right: 26px; display: flex; flex-direction: column; gap: 1px; }
.as-row-name {
  font-size: var(--fs-md); font-weight: 600; color: var(--text-1);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.as-row-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-xs); color: var(--text-3); }
.as-row-meta > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 提示徽章整词显示（不吃省略——「未配置…」被截成半句读不懂） */
.as-row-meta > .ui-badge { overflow: visible; flex: none; }
/* 行内删除：不常驻——悬停 / 选中行浮现。隐藏态不接指针事件（避免「隐形可点」）；
   钮的显隐样式须压过 kit IconAction 自身的 hover 配方（带行前缀抬特异性） */
.as-row-del {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
  opacity: 0; pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast), background var(--dur-fast);
}
.as-row:hover .as-row-del, .as-row.is-selected .as-row-del, .as-row-del:focus-visible { opacity: 1; pointer-events: auto; }
.as-row .as-row-del:hover { color: var(--err); background: rgba(var(--err-rgb), 0.12); }
.as-list-none { padding: var(--space-4) var(--space-2); text-align: center; color: var(--text-3); font-size: var(--fs-xs); }
.as-list-foot {
  flex: none; padding-top: var(--space-2); border-top: 1px solid var(--line);
  font-size: var(--fs-2xs); color: var(--text-3);
}
</style>
