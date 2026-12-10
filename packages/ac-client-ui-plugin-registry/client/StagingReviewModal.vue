<script setup lang="ts">
// ============================================================
// StagingReviewModal.vue —— 暂存插件人审（P3；cr-1682 换 kit 件）
// 文件树 + 内容预览 + requiredGrants 强制勾选 + 批准/拒绝
// 表单与按钮归 kit 标准件（Modal / Button / FieldGroup / FieldRow / Checkbox / Icon）；
// 勾选警示补 risk 词（permission-gate-handoff §②：人审 UI 须认识 risk）。
// ============================================================
import { ref, watch } from 'vue';
import type { StagingRecord, StagingFileInfo, PluginPermissionsView } from 'ac-client-ui-settings/client/api';
import * as api from './pluginApi.ts';
import { useClientContext } from 'ac-client-runtime';
import { Button, Checkbox, FieldGroup, FieldRow, Icon, Modal } from '@agentchat/webui-kit';

const props = defineProps<{
  record: StagingRecord | null;
  permissions: PluginPermissionsView | null;
}>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'done', kind: 'approved' | 'rejected'): void;
}>();

// rpc 契约面（M29 P1-3a：pluginApi rpc 必传——宿主 'rpc' 服务早退守卫）
const rpc = useClientContext()?.rpc ?? null;

const files = ref<StagingFileInfo[]>([]);
const selected = ref('');
const content = ref('');
const fileError = ref('');
const grants = ref<string[]>([]);
const busy = ref(false);
const error = ref('');
const copied = ref(false);
/** 请求序号守卫：快速点击不同文件/切换暂存记录时，晚到响应的内容
 *  与选中项错配（标题 A 正文 B）。 */
let loadSeq = 0;

function reset() {
  loadSeq++; // 作废在途请求
  files.value = [];
  selected.value = '';
  content.value = '';
  fileError.value = '';
  grants.value = [];
  busy.value = false;
  error.value = '';
  copied.value = false;
}

watch(() => props.record, (record) => {
  reset();
  if (!record) return;
  void loadTree(record.id);
});

async function loadTree(id: string) {
  const seq = ++loadSeq;
  if (!rpc) { fileError.value = 'RPC 不可用'; return; }
  try {
    const data = await api.getStagingTree(id, rpc!);
    if (seq !== loadSeq) return;
    files.value = data.files;
    if (files.value.length > 0) await openFile(files.value[0]!.path);
  } catch (e: any) {
    if (seq !== loadSeq) return;
    fileError.value = `文件树加载失败: ${e.message}`;
  }
}

async function openFile(path: string) {
  if (!props.record) return;
  const seq = ++loadSeq;
  selected.value = path;
  fileError.value = '';
  try {
    const data = await api.getStagingFile(props.record.id, path, rpc!);
    if (seq !== loadSeq) return; // 已选中别的文件/记录：丢弃过期响应
    content.value = data.content;
  } catch (e: any) {
    if (seq !== loadSeq) return;
    fileError.value = `文件读取失败: ${e.message}`;
    content.value = '';
  }
}

async function copyHash() {
  if (!props.record) return;
  try {
    await navigator.clipboard.writeText(props.record.hash);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1500);
  } catch {
    error.value = '复制失败（浏览器未授权剪贴板）';
  }
}

async function approve() {
  if (!props.record) return;
  busy.value = true;
  error.value = '';
  try {
    await api.approvePlugin(props.record.id, grants.value, rpc!);
    emit('done', 'approved');
  } catch (e: any) {
    error.value = `批准失败: ${e.message}`;
  } finally {
    busy.value = false;
  }
}

async function reject() {
  if (!props.record) return;
  busy.value = true;
  error.value = '';
  try {
    await api.rejectPlugin(props.record.id, rpc!);
    emit('done', 'rejected');
  } catch (e: any) {
    error.value = `拒绝失败: ${e.message}`;
  } finally {
    busy.value = false;
  }
}

const missingGrants = () =>
  (props.record?.requiredGrants ?? []).filter((p) => !grants.value.includes(p));

/** 权限警示（人审 UI 认识 risk 词——permission-gate-handoff §②） */
const GRANT_WARN: Record<string, string> = {
  ui: 'UI 代码将在浏览器会话上下文中执行（同源信任）',
  process: '高危：可执行任意进程',
  shell: '高危：可执行任意命令',
  risk: '此插件的风险自评将被采信——risk 自评为 allow 的工具调用直通审批门',
};
</script>

<template>
  <Modal :visible="!!record" title="暂存插件人审" :width="760" :z-index="1250" @close="emit('close')">
    <div v-if="record" class="review-body">
      <!-- 概览（kit FieldGroup + FieldRow——组容器描边 / 行间细线；行内标签上、值下） -->
      <FieldGroup class="review-overview">
        <FieldRow label="插件">
          <strong>{{ record.manifest.name }}</strong>
          <span class="review-ver">v{{ record.manifest.version }}</span>
          <span class="review-owner">owner: {{ record.owner }}</span>
        </FieldRow>
        <FieldRow label="源目录"><code>{{ record.sourceDir }}</code></FieldRow>
        <FieldRow label="哈希">
          <code class="review-hash" :title="record.hash">{{ record.hash.slice(0, 8) }}…</code>
          <Button variant="ghost" size="sm" @click="copyHash">{{ copied ? '已复制' : '复制' }}</Button>
        </FieldRow>
        <FieldRow label="创建时间"><span>{{ record.createdAt.replace('T', ' ').slice(0, 19) }}</span></FieldRow>
      </FieldGroup>

      <!-- 授予勾选（高危权限缺省不勾） -->
      <div class="review-grants">
        <div class="review-grants-title">授予权限（人审确认）</div>
        <div class="review-grants-desc">fs / network 默认授予；以下权限必须显式勾选后才写入授予快照。</div>
        <Checkbox v-for="p in record.requiredGrants" :key="p" :model-value="grants.includes(p)" @update:model-value="(v: boolean) => { grants = v ? [...grants, p] : grants.filter((x) => x !== p) }">
          <code>{{ p }}</code>
          <span v-if="GRANT_WARN[p]" class="grant-warn"><Icon name="alert-circle" :size="11" /> {{ GRANT_WARN[p] }}</span>
        </Checkbox>
        <div v-if="record.requiredGrants.length === 0" class="review-grants-none">无需额外授予（仅 fs/network 默认权限）</div>
      </div>

      <!-- 文件树 + 内容 -->
      <div class="review-files">
        <div class="review-files-tree">
          <div class="review-files-title">文件（{{ files.length }}）</div>
          <button
            v-for="f in files" :key="f.path"
            type="button"
            class="ui-row review-file" :class="{ 'is-selected': selected === f.path }"
            @click="openFile(f.path)"
          >
            <span class="review-file-path">{{ f.path }}</span>
            <span class="review-file-size">{{ f.size }} B</span>
          </button>
          <div v-if="files.length === 0" class="review-files-empty">{{ fileError || '暂无文件' }}</div>
        </div>
        <pre class="review-file-content"><code>{{ content }}</code></pre>
      </div>

      <div v-if="error" class="review-error">{{ error }}</div>
    </div>
    <template #footer>
      <Button variant="ghost" @click="emit('close')">关闭</Button>
      <Button variant="danger" :disabled="busy" @click="reject">拒绝并删除暂存</Button>
      <Button variant="primary" :disabled="busy || missingGrants().length > 0" @click="approve">
        {{ busy ? '处理中…' : missingGrants().length ? `请先勾选授予：${missingGrants().join('/')}` : '批准安装' }}
      </Button>
    </template>
  </Modal>
</template>

<style scoped>
.review-body { padding: 14px 20px; display: flex; flex-direction: column; gap: 12px; max-height: 62vh; overflow-y: auto; }
/* 概览组（kit FieldGroup 收编原手写归平规则，cr-1699）：圆角随弹窗内同级块（r-md，
   选择器带 .review-body 压过组容器缺省值——不赌打包顺序）；行密度比设置表单紧一档 */
.review-body .review-overview { border-radius: var(--r-md); }
.review-overview :deep(.ui-field) { padding: 8px 12px; }
.review-overview :deep(.ui-field-ctrl) { gap: 10px; font-size: var(--fs-sm); color: var(--text-2); flex-wrap: wrap; }
.review-overview :deep(.ui-field-label-name) { font-size: var(--fs-xs); color: var(--text-3); font-weight: 400; }
.review-ver { font-size: var(--fs-xs); color: var(--text-3); font-family: var(--font-mono); }
.review-owner { font-size: var(--fs-xs); color: var(--text-3); }
.review-overview code { font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--text-1); word-break: break-all; }
.review-grants { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--line); border-radius: var(--r-md); padding: 10px 12px; background: var(--bg-base); }
.review-grants-title { font-size: var(--fs-sm); font-weight: 600; color: var(--text-1); }
.review-grants-desc, .review-grants-none { font-size: var(--fs-xs); color: var(--text-3); }
.review-grants code { font-family: var(--font-mono); font-size: var(--fs-sm); }
.grant-warn { font-size: var(--fs-xs); color: var(--warn); display: inline-flex; align-items: center; gap: 4px; }
.review-files { display: flex; gap: 0; border: 1px solid var(--line); border-radius: var(--r-md); overflow: hidden; min-height: 200px; }
.review-files-tree { width: 240px; flex-shrink: 0; border-right: 1px solid var(--line); overflow-y: auto; max-height: 300px; background: var(--bg-base); }
.review-files-title { padding: 8px 10px; font-size: var(--fs-xs); font-weight: 600; color: var(--text-2); border-bottom: 1px solid var(--line); }
.review-file { width: 100%; text-align: left; font: inherit; padding: 5px 10px; font-size: var(--fs-xs); color: var(--text-2); border: 0; }
.review-file-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono); flex: 1; min-width: 0; }
.review-file-size { color: var(--text-3); flex-shrink: 0; }
.review-files-empty { padding: 10px; font-size: var(--fs-xs); color: var(--text-3); }
.review-file-content { flex: 1; margin: 0; padding: 10px; overflow: auto; max-height: 300px; font-size: var(--fs-xs); line-height: 1.5; background: var(--bg-base); }
.review-file-content code { font-family: var(--font-mono); white-space: pre; }
.review-error { color: var(--err); font-size: var(--fs-sm); }
</style>
