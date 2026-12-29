<script setup lang="ts">
// ============================================================
// ChannelForm.vue —— 通道编辑表单体（新建 / 编辑共用；设置弹窗 Modal 的 body）
//
// 分区：基础 / 入口 / 出口 / 派活路由 / 行为参数 / 高级。常用键走控件（kit
// FieldGroup + FieldRow）；表单未覆盖的键经「高级」JSON 原样携带（channelModel
// split / merge 一对逆函数——编辑不清空手写配置与第三方适配器自定义键）。
// 缺省值不落盘：留空即走后端兜底（placeholder 自 inbound/channels defaults 单源）。
// 校验失败 toast 首条并留在表单；保存 = emit 盘上原值，落盘归宿主。
// ============================================================
import { computed, reactive } from 'vue';
import { Button, Checkbox, FieldGroup, FieldRow, Input, Select, Textarea, toastError } from '@agentchat/webui-kit';
import { APPROVAL_TIERS, DIGEST_MODES, emptyDraft, rawOf, splitLines, validateDraft, type ChannelDraft, type ChannelEntry } from './channelModel.ts';

const props = defineProps<{
  entry: ChannelEntry;
  /** 编辑态：通道 id 不可改（身份键——配对表 / 日志 / 出口转送按它寻址） */
  isEdit: boolean;
  adapters: string[];
  defaults: Record<string, unknown>;
  /** 当前全部通道 id（转送出口的目标候选，排除自身） */
  channelIds: string[];
  /** 其余通道 id（撞名闸） */
  otherIds: string[];
  agents: Array<{ id: string; name?: string }>;
}>();
const emit = defineEmits<{ (e: 'save', raw: Record<string, unknown>): void; (e: 'cancel'): void }>();

const base = props.entry.broken ? emptyDraft() : props.entry.draft;
const draft = reactive<ChannelDraft>({ ...base, targets: [...base.targets] });
/** 高级 JSON 的示例占位（模板里不写带引号的字面量——属性表达式不吃 \" 转义） */
const ADVANCED_PLACEHOLDER = '{\n  "route": { "templates": { "work": { "approval": "ask" } } }\n}';

const adapterOptions = computed(() => {
  const list = props.adapters.map((a) => ({ value: a, label: a }));
  // 现值不在已注册清单（插件卸了 / 拼错）：仍可选可见——保存后由后端诊断指路
  if (draft.adapter !== '' && !props.adapters.includes(draft.adapter)) {
    list.unshift({ value: draft.adapter, label: draft.adapter + '（未注册）' });
  }
  return list;
});
const egressOptions = [
  { value: 'default', label: '缺省（按适配器能力）' },
  { value: 'none', label: '无出口（只落通信卷）' },
  { value: 'redirect', label: '转送到其他通道' },
];
const egressChannelOptions = computed(() => props.channelIds.filter((id) => id !== draft.id).map((id) => ({ value: id, label: id })));
const tierOptions = [
  { value: '', label: '缺省（' + String(props.defaults.maxApprovalTier ?? 'allow-sandbox') + '）' },
  ...APPROVAL_TIERS.map((t) => ({ value: t, label: t })),
];
const digestOptions = [
  { value: '', label: '缺省（' + String(props.defaults.digestMode ?? 'always') + '）' },
  ...DIGEST_MODES.map((m) => ({ value: m, label: m })),
];
const targetModeOptions = [{ value: 'all', label: '全部 Agent' }, { value: 'list', label: '指定清单' }];
const ph = (key: string): string => {
  const v = props.defaults[key];
  return v === undefined ? '' : '缺省 ' + String(v);
};
/** 允许目标候选 = 名册 ∪ 现值里的未知 id（手写的不在名册也不丢） */
const targetOptions = computed(() => {
  const known = props.agents.map((a) => ({ id: a.id, label: a.name !== undefined && a.name !== '' ? a.name + '（' + a.id + '）' : a.id }));
  const extra = draft.targets
    .filter((t) => !props.agents.some((a) => a.id === t))
    .map((t) => ({ id: t, label: t + '（不在名册）' }));
  return [...known, ...extra];
});
/** 名册缺席（agents/list 失败）：清单退回多行文本 */
const targetsText = computed({
  get: () => draft.targets.join('\n'),
  set: (v: string) => { draft.targets = splitLines(v); },
});
function toggleTarget(id: string, on: boolean): void {
  draft.targets = on ? [...draft.targets, id] : draft.targets.filter((t) => t !== id);
}

function submit(): void {
  const error = validateDraft(draft, props.otherIds);
  if (error !== null) {
    toastError(error);
    return;
  }
  emit('save', rawOf(draft));
}
</script>

<template>
  <div class="cf">
    <h4 class="cf-sec">基础</h4>
    <FieldGroup>
      <FieldRow label="通道 ID" description="身份键——配对表 / 日志 / 出口转送都按它引用；字母 / 数字 / _ / - / .">
        <Input v-model="draft.id" :disabled="isEdit" placeholder="如 qq-main" />
      </FieldRow>
      <FieldRow label="适配器" description="已注册的适配器（内置 qqbot / webui / system；第三方经插件提供）。未注册的 id 保存后通道不启动，清单里会指路" :short-control="true">
        <Select v-model="draft.adapter" :options="adapterOptions" placeholder="请选择适配器" />
      </FieldRow>
      <FieldRow label="启用" description="关闭 = 该通道不启动（热生效）；期间到达的消息按通道配置丢弃">
        <Checkbox v-model="draft.enabled">启用此通道</Checkbox>
      </FieldRow>
    </FieldGroup>

    <h4 class="cf-sec">入口</h4>
    <FieldGroup>
      <FieldRow label="白名单" description="每行一个 openid。空 = 全部拒绝（fail-closed）；system 适配器留空 = 只收系统内部源">
        <Textarea v-model="draft.allowFrom" :rows="3" :placeholder="draft.adapter === 'system' ? '缺省 system' : '每行一个 openid'" />
      </FieldRow>
      <FieldRow label="凭据引用" description="env: 前缀 → 读 <前缀>_APP_ID / <前缀>_CLIENT_SECRET 环境变量（如 env:QQBOT）；只有需要凭据的适配器（如 qqbot）要填，不在配置里写明文">
        <Input v-model="draft.credentialsRef" placeholder="env:QQBOT" />
      </FieldRow>
      <FieldRow label="可选工作区" description="每行一个工作区 id：判定者开新会话时可挂靠的工作区（留空 = 不提供选择）">
        <Textarea v-model="draft.workspaceMenu" :rows="3" placeholder="每行一个工作区 id" />
      </FieldRow>
    </FieldGroup>

    <h4 class="cf-sec">出口（出向去向）</h4>
    <FieldGroup>
      <FieldRow label="出口模式" description="缺省 = 适配器能发则回本通道来源、不能发则无出口；转送 = 出向固定送到另一通道的收件人（收件人须在目标通道白名单）" :short-control="true">
        <Select v-model="draft.egressMode" :options="egressOptions" />
      </FieldRow>
      <template v-if="draft.egressMode === 'redirect'">
        <FieldRow label="目标通道" :short-control="true">
          <Select v-model="draft.egressChannel" :options="egressChannelOptions" placeholder="选择通道" />
        </FieldRow>
        <FieldRow label="收件人 openid">
          <Input v-model="draft.egressOpenid" placeholder="目标通道里的 openid" />
        </FieldRow>
      </template>
    </FieldGroup>

    <h4 class="cf-sec">派活路由</h4>
    <FieldGroup>
      <FieldRow label="允许目标" description="判定者可把消息分派给哪些 Agent；指定清单为空 = 不可派活" :short-control="true">
        <Select :model-value="draft.targetsAll ? 'all' : 'list'" :options="targetModeOptions" @update:model-value="draft.targetsAll = $event === 'all'" />
      </FieldRow>
      <FieldRow v-if="!draft.targetsAll" label="目标清单">
        <div v-if="agents.length > 0" class="cf-targets">
          <Checkbox
            v-for="o in targetOptions" :key="o.id"
            :model-value="draft.targets.includes(o.id)"
            @update:model-value="toggleTarget(o.id, $event)"
          >{{ o.label }}</Checkbox>
        </div>
        <Textarea v-else v-model="targetsText" :rows="3" placeholder="每行一个 Agent id" />
      </FieldRow>
      <FieldRow label="档位上限" description="派活可授予的最高审批档位（超档拒绝分派）；由低到高 deny < ask < allow-sandbox < allow-full" :short-control="true">
        <Select v-model="draft.maxApprovalTier" :options="tierOptions" />
      </FieldRow>
    </FieldGroup>

    <h4 class="cf-sec">行为参数</h4>
    <FieldGroup>
      <FieldRow label="判定超时（毫秒）" description="判定 run 的超时" :short-control="true">
        <Input v-model="draft.receptionTimeoutMs" type="number" :placeholder="ph('receptionTimeoutMs')" />
      </FieldRow>
      <FieldRow label="任务过期（毫秒）" description="分派任务的过期；超时后用户需重新发指令" :short-control="true">
        <Input v-model="draft.pendingTimeoutMs" type="number" :placeholder="ph('pendingTimeoutMs')" />
      </FieldRow>
      <FieldRow label="单条出向上限（字符）" description="超出自动分片" :short-control="true">
        <Input v-model="draft.maxReplyChars" type="number" :placeholder="ph('maxReplyChars')" />
      </FieldRow>
      <FieldRow label="reply 次数上限" description="单个任务内判定者 reply 的次数上限（防刷屏）" :short-control="true">
        <Input v-model="draft.maxRepliesPerPending" type="number" :placeholder="ph('maxRepliesPerPending')" />
      </FieldRow>
      <FieldRow label="合并窗口（毫秒）" description="同通道窗口内连发的多条消息合并为一次判定投递；0 = 关闭" :short-control="true">
        <Input v-model="draft.mergeWindowMs" type="number" :placeholder="ph('mergeWindowMs')" />
      </FieldRow>
      <FieldRow label="合并上限（条）" description="单次合并的消息数上限" :short-control="true">
        <Input v-model="draft.mergeMax" type="number" :placeholder="ph('mergeMax')" />
      </FieldRow>
      <FieldRow label="终稿回用户模式" description="always = 任务收束恒通知判定者、由它读后分流回用户；explicit = 仅判定者按任务选择；off = 终稿直发、无摘要层" :short-control="true">
        <Select v-model="draft.digestMode" :options="digestOptions" />
      </FieldRow>
      <FieldRow label="记账与看护" description="任务账 = 分派任务记账（dispatch_status 读面）；任务看护 = 循环 / 停滞 / 预算观测（只登记与升级通知，不介入 run）">
        <div class="cf-inline">
          <Checkbox v-model="draft.ticketLedger">任务账</Checkbox>
          <Checkbox v-model="draft.custody">任务看护</Checkbox>
        </div>
      </FieldRow>
    </FieldGroup>

    <h4 class="cf-sec">高级</h4>
    <FieldGroup>
      <FieldRow label="其余键（JSON 对象）" description="表单未覆盖的配置在此编辑：路由模板 route.templates / 默认派活目标 route.defaultTarget / 看护阈值 / 第三方适配器自定义键。保存时与表单字段合并，留空 = 无。凭据类键在读面打码为 ••••••••——原样保留即不变，填新值即覆盖（生产请用「凭据引用」走环境变量）">
        <Textarea v-model="draft.advanced" code :rows="6" :placeholder="ADVANCED_PLACEHOLDER" />
      </FieldRow>
    </FieldGroup>

    <div class="cf-actions">
      <Button variant="ghost" @click="emit('cancel')">取消</Button>
      <Button variant="primary" @click="submit">保存</Button>
    </div>
  </div>
</template>

<style scoped>
.cf { display: flex; flex-direction: column; gap: var(--space-3); }
/* 分区标题：表单头规格（fs-md / 600）——组容器承担描边，标题只分层 */
.cf-sec { margin: var(--space-2) 0 0; font-size: var(--fs-md); font-weight: 600; color: var(--text-2); }
.cf-sec:first-child { margin-top: 0; }
.cf-targets { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); }
.cf-inline { display: flex; gap: var(--space-4); flex-wrap: wrap; }
.cf-actions { display: flex; justify-content: flex-end; gap: var(--space-2); padding-top: var(--space-2); }
</style>
