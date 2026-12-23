<!-- ToolResultTodo.vue —— todo 工具会话流卡片（cr-765 #12 TodoCard 形态）
  CardFrame(meta = X/Y 已完成 + 细进度条) + 语义图标清单行（§1.7）。
  折叠态即可读出进度（进度提前到 label）；展开体只有清单行。
  数据经 normalizeTodoCard：扁平终值优先（cr-765 A-3）、调用中回落
  args.todos 预览。注册面 = 行 client 插件出厂贡献 tool-card:result-view。
  cr-1985：清单 glyph 与 TodoPanel dock 卡同源 TodoGlyph / BusyRing（原 kit Icon 名
  另成一套图标语言）；行尾状态词砍（图标 + 删除线已表意，dock 版无此词）；
  「更新中…」文字砍（CardFrame :running 的 BusyRing 已是忙指示，不双份）。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { CardFrame, BusyRing, Progress } from '@agentchat/webui-kit';
import TodoGlyph from './TodoGlyph.vue';
import { normalizeTodoCard, type TaskTodo } from './tasks.ts';

const props = defineProps<{ data: Record<string, unknown>; loading?: boolean }>();

const card = computed(() => normalizeTodoCard(props.data));
const todos = computed(() => card.value?.todos ?? []);
const done = computed(() => todos.value.filter((t: TaskTodo) => t.status === 'completed').length);
const summary = computed(() => (card.value ? `${done.value}/${todos.value.length} 已完成` : ''));
const percent = computed(() => (todos.value.length > 0 ? Math.round((done.value / todos.value.length) * 100) : 0));

/** 动作词（反馈 #6：标题携带当次动作语义——read 是查看快照、write 是当次写入，
 *  卡与卡之间按调用序展示各自时刻的状态，不被误读为「最终进度」） */
const actionLabel = computed(() => {
  const a = String(props.data.action ?? '');
  return a === 'read' ? ' · 读取' : a === 'write' ? ' · 更新' : '';
});

/** §1.7 glyph 形：完成勾圈 / 进行中 BusyRing / 取消叉圈 / 待办虚线圈（TodoPanel 同款） */
const glyphStatus = (s: string): 'completed' | 'pending' | 'cancelled' =>
  (s === 'completed' || s === 'cancelled' ? s : 'pending');
</script>

<template>
  <CardFrame
    class="todo-card"
    :title="'任务清单' + actionLabel"
    icon="clipboard-list"
    :meta="summary"
    :running="loading"
  >
    <template #meta>
      <Progress :value="percent" class="todo-progress" />
    </template>
    <div v-if="card" class="todo-list">
      <div v-for="(item, i) in todos" :key="i" class="todo-item" :data-status="item.status">
        <span class="todo-glyph">
          <BusyRing v-if="item.status === 'in_progress'" :size="13" />
          <TodoGlyph v-else :status="glyphStatus(item.status)" :size="14" />
        </span>
        <span class="todo-content">{{ item.content }}</span>
      </div>
    </div>
    <div v-else-if="loading" class="todo-empty">正在更新任务清单…</div>
    <div v-else class="todo-empty">（无可解析清单）</div>
  </CardFrame>
</template>

<style scoped>
.todo-card { width: 100%; }
.todo-progress { width: 56px; }
.todo-list { display: flex; flex-direction: column; gap: 4px; }
.todo-item { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--text-2); line-height: 20px; }
.todo-item[data-status='completed'] .todo-content,
.todo-item[data-status='cancelled'] .todo-content { color: var(--text-3); text-decoration: line-through; }
/* glyph 色档归 TodoGlyph / BusyRing 单源（cr-454）；槽位 16px 容 14px glyph / 13px 环 */
.todo-glyph { display: grid; place-items: center; width: 16px; height: 16px; flex: none; }
.todo-content { min-width: 0; flex: 1; overflow-wrap: anywhere; font-size: var(--fs-sm); }
.todo-empty { font-style: italic; color: var(--text-3); font-size: var(--fs-sm); }
</style>
