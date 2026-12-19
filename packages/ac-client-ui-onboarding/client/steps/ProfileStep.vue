<script setup lang="ts">
// ============================================================
// client/steps/ProfileStep.vue —— 第 1 步 · 用户设置
//（plan §3.2 D1：直接编辑 user 虚拟 Agent，不新建设置节）
//
// 字段只读 name / avatar（virtual 语义——模型/工具/人格文档字段
// 给了只会误导，§2.5）。写口：agents/update-config（patch { name }）
// + 头像 HTTP 面 /api/agents/user/avatar（rosterApi 同款上传/删除）。
// 保存成功 → emit saved（壳推进；本步无「完成态」概念不标 ✓）。名册即时
// 可见性：头像走 roster.refreshAvatar（行在场时）；昵称经 agents/updated
// 帧自然刷新。
//
// 嵌入向导底栏（cr-1871）：本件不出保存钮，expose submit 由壳的「保存并
// 继续」调用。表单 = kit FieldGroup flat（cr-1725 弹窗平铺形态）。
// ============================================================
import { computed, ref } from 'vue';
import { Avatar, BusyRing, FeedbackNotice, FieldGroup, FieldRow, Icon, Input } from '@agentchat/webui-kit';
import { useClientContext, VIEWER_ID } from 'ac-client-runtime';
import { uploadAvatar, deleteAvatar } from 'ac-client-ui-agents/client/api';
import { defaultRpc } from 'ac-client-ui-settings/client/api';

const emit = defineEmits<{ (e: 'saved'): void }>();

const clientCtx = useClientContext();
const roster = clientCtx?.roster;
const feedback = ref<{ tone: 'ok' | 'error'; text: string } | null>(null);

// ── 昵称 ──
const name = ref('');
const loading = ref(true);
const loadError = ref('');

(async () => {
  try {
    const r = await defaultRpc.call<{ config?: { name?: string } }>('agents/get-config', { agentId: 'user' });
    name.value = r.config?.name ?? '';
  } catch (err) {
    loadError.value = `加载失败：${(err as Error).message}`;
  } finally {
    loading.value = false;
  }
})();

// ── 头像：名册响应式读取（cr-1871：向导在 mount 即开——名册可能尚未到达，
// 一次性快照会漏显已设头像；上传 / 删除经 roster.refreshAvatar 回写名册，
// 本 computed 随之刷新）──
const avatarUrl = computed(() => roster?.getAgentAvatar(VIEWER_ID.value) ?? null);
const avatarPreview = computed(() => avatarUrl.value ?? '');
const hasAvatar = computed(() => avatarUrl.value !== null);
const avatarUploading = ref(false);

async function onAvatarFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  if (file.size > 2 * 1024 * 1024) { feedback.value = { tone: 'error', text: '文件大小不能超过 2MB' }; return; }
  avatarUploading.value = true;
  feedback.value = null;
  try {
    const r = await uploadAvatar('user', file);
    roster?.refreshAvatar(VIEWER_ID.value, true, r.version);
  } catch (err) {
    feedback.value = { tone: 'error', text: `头像上传失败：${(err as Error).message}` };
  } finally {
    avatarUploading.value = false;
  }
}

async function removeAvatar(): Promise<void> {
  try {
    await deleteAvatar('user');
    roster?.refreshAvatar(VIEWER_ID.value, false, undefined);
  } catch (err) {
    feedback.value = { tone: 'error', text: `删除头像失败：${(err as Error).message}` };
  }
}

// ── 保存 ──
const saving = ref(false);

async function save(): Promise<void> {
  if (saving.value) return;
  const trimmed = name.value.trim();
  if (!trimmed) { feedback.value = { tone: 'error', text: '昵称不能为空' }; return; }
  saving.value = true;
  feedback.value = null;
  try {
    await defaultRpc.call('agents/update-config', { agentId: 'user', patch: { name: trimmed } });
    feedback.value = { tone: 'ok', text: '已保存' };
    emit('saved');
  } catch (err) {
    feedback.value = { tone: 'error', text: `保存失败：${(err as Error).message}` };
  } finally {
    saving.value = false;
  }
}
defineExpose({ submit: save });
</script>

<template>
  <div class="pf">
    <div v-if="loading" class="pf-loading"><FeedbackNotice tone="busy" text="加载中…" /></div>
    <template v-else>
      <FieldGroup flat>
        <FieldRow label="头像">
          <div class="pf-avatar-row">
            <!-- cr-480：file input 须嵌 label 内（无 for 关联——label 外即点击不唤起） -->
            <label class="pf-avatar-uploader" :title="avatarUploading ? '上传中…' : '点击更换头像'">
              <Avatar :src="avatarPreview || undefined" :name="name || '我'" :size="56" />
              <span v-if="avatarUploading" class="pf-avatar-loading" role="status" aria-label="上传中"><BusyRing :size="16" /></span>
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="onAvatarFile" />
            </label>
            <button v-if="hasAvatar" type="button" class="pf-avatar-remove" @click="removeAvatar">
              <Icon name="x" :size="11" /> 移除头像
            </button>
          </div>
        </FieldRow>
        <FieldRow label="昵称">
          <Input v-model="name" placeholder="会话气泡与署名显示的名字" :disabled="saving" @keyup.enter="save" />
        </FieldRow>
      </FieldGroup>
      <FeedbackNotice v-if="loadError" tone="error" :text="loadError" />
      <FeedbackNotice v-if="feedback" :tone="feedback.tone" :text="feedback.text" />
    </template>
  </div>
</template>

<style scoped>
.pf { display: flex; flex-direction: column; gap: 12px; }
.pf-loading { padding: 24px 0; }
.pf-avatar-row { display: flex; align-items: center; gap: 12px; }
.pf-avatar-uploader { position: relative; cursor: pointer; border-radius: 50%; }
.pf-avatar-uploader:hover :deep(.ui-avatar) { box-shadow: 0 0 0 3px var(--primary-light); }
.pf-avatar-loading {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.5); border-radius: 50%;
}
.pf-avatar-remove {
  border: none; background: none; color: var(--text-3); font-size: var(--fs-2xs);
  cursor: pointer; display: inline-flex; align-items: center; gap: 3px; padding: 2px 6px;
  border-radius: var(--r-sm);
}
.pf-avatar-remove:hover { color: var(--err); background: var(--bg-hover); }
</style>
