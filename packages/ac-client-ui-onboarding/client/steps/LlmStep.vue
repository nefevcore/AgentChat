<script setup lang="ts">
// ============================================================
// client/steps/LlmStep.vue —— 第 2 步 · 模型设置（cr-299 批 2）
//
// 内嵌 PoolEntryForm（ui-llm-pool 共用表单体，embedded——cr-1873）：新建
// 连接即落盘（saveLlmPoolDomain——api_key 侧信道语义在服务端）。cr-21 防覆
// 盖守门：池未成功加载禁止整域写（否则一次保存清光后端连接）。
//
// 嵌入向导底栏（cr-1871）：expose submit → 表单 saveEntry（校验 / 守门在
// 表单内，不过即不出 save 事件）；落盘成功 emit saved（壳刷新计数并推进）。
// ============================================================
import { onMounted, ref } from 'vue';
import type { PoolEntry } from 'ac-client-ui-settings/client/api';
import { FeedbackNotice } from '@agentchat/webui-kit';
import { defaultRpc, getPools } from 'ac-client-ui-settings/client/api';
import { PoolEntryForm, saveLlmPoolDomain } from 'ac-client-ui-llm-pool/client/api';

const emit = defineEmits<{ (e: 'saved'): void }>();

// ── 池加载（cr-21 守门判据）──
const pools = ref<Record<string, PoolEntry>>({});
const poolsLoaded = ref(false);
const loadError = ref('');
const feedback = ref<{ tone: 'ok' | 'error'; text: string } | null>(null);
const formRef = ref<InstanceType<typeof PoolEntryForm> | null>(null);

onMounted(async () => {
  try {
    const d = await getPools();
    pools.value = d.llmProviders;
    poolsLoaded.value = true;
  } catch (err) {
    loadError.value = `加载失败：${(err as Error).message}`;
  }
});

/** 表单 save → 合并默认标记 → 落盘（cr-21 守门：未加载成功拒写） */
async function onFormSave(name: string, entry: Record<string, any>): Promise<void> {
  if (!poolsLoaded.value) {
    feedback.value = { tone: 'error', text: '连接池尚未加载成功，已取消保存（此时保存会清空后端现有连接）' };
    return;
  }
  feedback.value = null;
  try {
    const pool = { ...pools.value };
    // 池中无条目时，首个自动设为默认（引导场景常态）
    const isFirst = Object.keys(pool).filter((k) => !k.startsWith('$')).length === 0;
    if (isFirst) entry.default = true;
    pool[name] = entry as PoolEntry;
    await saveLlmPoolDomain(pool, defaultRpc);
    pools.value = pool;
    feedback.value = { tone: 'ok', text: isFirst ? '已保存并设为默认连接' : '已保存' };
    emit('saved');
  } catch (err) {
    feedback.value = { tone: 'error', text: `保存失败：${(err as Error).message}` };
  }
}

/** 注册路径读取模型的服务端缓存回写（编辑态才有——引导以新建为主，仍保持同款落盘） */
async function onModelsCache(name: string, models: unknown[]): Promise<void> {
  if (!poolsLoaded.value) return;
  try {
    const pool = { ...pools.value };
    pool[name] = { ...(pool[name] ?? {}), models: models as never };
    await saveLlmPoolDomain(pool, defaultRpc);
    pools.value = pool;
  } catch { /* 缓存回写失败不阻塞表单 */ }
}

defineExpose({ submit: () => formRef.value?.submit() });
</script>

<template>
  <div class="llm-step">
    <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
    <template v-else-if="poolsLoaded">
      <PoolEntryForm ref="formRef" embedded :pools="pools" :editing-name="null" @save="onFormSave" @models-cache="onModelsCache" />
      <FeedbackNotice v-if="feedback" :tone="feedback.tone" :text="feedback.text" />
    </template>
    <FeedbackNotice v-else tone="busy" text="加载连接池…" />
  </div>
</template>

<style scoped>
.llm-step { display: flex; flex-direction: column; gap: 12px; }
</style>
