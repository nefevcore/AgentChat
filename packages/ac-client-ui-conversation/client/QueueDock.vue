<!-- QueueDock.vue —— next-turn 排队 dock（composer 上方；DSH QueueDock 姿势）
  纯展示组件：队列数据/插话/删除动作由父级（QueueDockHost 持 useQueuedMessages
  单一事实源）经 props 注入。展示规则（DSH 对齐）：队空隐藏；单条直渲染该行
  （无头卡——行首 lead 图标为卡族锚点）；两条及以上 = 可折叠卡（eyebrow 类别
  + 条数 title，header 整体可点展开，同 TodoPanel），展开完整列表
  （180px 上限滚动；队列清空后下次出现恢复收起）。外壳 / 表头归 kit DockCard。
  行 = 单行预览 + 立即发送（插话，仅运行中可用——转移到活跃 run 下一步）
  + 删除。输入框没有插话按钮，"着急立即发送"的唯一点击位在这里（DSH 同款）。
  行内动作提示用原生 title：Tooltip ::after 在滚动容器内会被顶/右裁剪，隐藏态
  还占 .queue-list 横向滚动范围（未满也出横向滚动条）。kit IconAction 的命中层
  ::after 同样外扩 1px——贴行尾 / 作末行时越出滚动容器末边 1px 即拉出滚动条，
  列表样式里留了对应呼吸位。 -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { DockCard, Icon, IconAction } from '@agentchat/webui-kit';
import type { QueuedMessage } from './useQueuedMessages.ts';

const props = defineProps<{
  /** 排队条目（顺序 = 投递顺序；父级权威快照） */
  items: QueuedMessage[];
  /** 目标会话运行中（立即发送可用性——DSH：仅运行中可插话发送） */
  busy?: boolean;
  /** 行级立即发送（插话：转移到活跃 run 下一步；收敛竞态由父级按 DSH 不报失败） */
  onSteer: (item: QueuedMessage) => void;
  /** 行级删除 */
  onRemove: (id: string) => void;
}>();

const expanded = ref(false);
// 队列清空 → 恢复默认收起（DSH：下一次出现队列时回到收起态）
watch(() => props.items.length, (n) => { if (n === 0) expanded.value = false; });
</script>

<template>
  <!-- 多条 = 可折叠卡（header 整体可点）；单条 = 无头卡（行首 lead 图标锚点） -->
  <DockCard
    v-if="items.length > 0"
    class="queue-dock"
    :icon="items.length > 1 ? 'clock' : ''"
    :eyebrow="items.length > 1 ? '排队消息' : ''"
    :title="items.length > 1 ? `${items.length} 条` : ''"
    :collapsible="items.length > 1"
    :open="items.length === 1 || expanded"
    @toggle="(o) => (expanded = o)"
  >
    <div class="queue-list" :class="{ multi: items.length > 1 }">
      <div v-for="q in items" :key="q.id" class="queue-row">
        <!-- 单条形态无表头：行首补 lead 图标对齐 dock 卡族锚点（多条时表头已带） -->
        <span v-if="items.length === 1" class="queue-lead" aria-hidden="true"><Icon name="clock" :size="14" /></span>
        <span class="queue-preview" :title="q.preview">{{ q.preview || '（空消息）' }}</span>
        <span class="queue-actions">
          <!-- 行内动作归 kit IconAction：label 同写 title + aria-label——原生
               title 提示保留（Tooltip 在滚动容器内被裁） -->
          <IconAction
            class="queue-act steer"
            icon="zap"
            :size="13"
            :label="busy ? '立即发送：插入当前运行（下一步生效）' : '仅运行中可立即发送'"
            :disabled="!busy"
            @click="onSteer(q)"
          />
          <IconAction class="queue-act" icon="x" :size="13" label="删除排队消息" @click="onRemove(q.id)" />
        </span>
      </div>
    </div>
  </DockCard>
</template>

<style scoped>
/* 壳/表头归 kit DockCard（本行只留列表与行内动作编排） */
.queue-dock { flex-shrink: 0; }

/* 列表（TodoPanel list 同构：gap 分隔无分割线 · 180px 上限滚动）。
   行尾 / 末行的 IconAction 命中层 ::after 比钮盒大 1px：滚动容器末边留 1px
   呼吸位让命中层留在 padding 盒内——越出 1px 就够把 6px 细滚动条（透明占位）
   拉出来，卡底凭空多一截；横向本不该滚（预览单行省略），直接关掉。
   多条展开（可能滚动）形态尾部放宽到 4px；单条直渲染只留这 1px。 */
.queue-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 180px;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 0 1px;
}
.queue-list.multi { padding-bottom: 4px; }
.queue-lead { display: grid; place-items: center; color: var(--text-3); flex: none; }
.queue-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: var(--fs-md);
  line-height: 20px;
  color: var(--text-2);
}
.queue-preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 行级动作归 kit IconAction（22px 视觉 · --hit-min 命中 · disabled 档） */
.queue-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }

/* 立即发送（插话）：运行中着警示色——"着急"的主操作位（输入框没有插话按钮；
   IconAction 本体恒中性，语义色经修饰类保留） */
.queue-act.steer:not(:disabled) { color: var(--warn); }
.queue-act.steer:not(:disabled):hover {
  background: rgba(var(--warn-rgb), 0.12);
  color: var(--warn);
}
</style>
