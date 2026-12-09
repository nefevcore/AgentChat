<script setup lang="ts">
// ============================================================
// PluginLibraryPane.vue —— 插件库（cr-1681 按原型二「基座装配 · 插件市场」
// 节点重写：发现 / 已安装 / 待审三页签）
//   「发现」—— 市场（npm / github）入口：当前留空面板，接入后续补充
//     （数据面 marketSearch / marketStage 契约在 pluginApi，接入时直连）
//   「已安装」—— 安装记录包卡（版本 / 来源锚定 / 权限 / 供给面 / 健康对账
//     徽章）+ 详情抽屉 + 卸载；健康异常（熔断 / 登记断裂 / 物化缺席）行内呈现
//   「待审」—— 暂存记录（申请者 / 申请权限 / 内容哈希）→ 审查文件与授予
//     （StagingReviewModal 人审）/ 拒绝
// 退场（裁决：待基座装配视图回归后再接入）：原「插件目录」（宿主行强制停用 /
//   急救还原）与「插件配置」（内置行软停用 / 工具 / 事件视图）两页签——
//   数据面契约仍住 pluginApi（rows/* · dep-graph · events/*）
// ============================================================
import { computed, ref } from 'vue';
import type { PluginPermissionsView } from 'ac-client-ui-settings/client/api';
import * as api from './pluginApi.ts';
import type { InstalledPkg, PkgHealth, PkgProvides, PkgSource, StagingPkg } from './pluginApi.ts';
import { ConfirmDialog } from 'ac-client-ui-settings/client/api';
import { useClientContext } from 'ac-client-runtime';
import { Button, Icon, SearchInput, Sheet, Tabs, toastOk } from '@agentchat/webui-kit';
import StagingReviewModal from './StagingReviewModal.vue';

const props = defineProps<{
  /** 安装记录（plugin/installed——已安装页签清单） */
  installed: InstalledPkg[];
  /** 暂存记录（plugin/staging-list——待审页签清单） */
  staging: StagingPkg[];
  /** 安装态健康对账（plugin/healthz——徽章与登记残留行数据源；空 = 面不可用） */
  health: PkgHealth[];
  /** 行集对账告警（plugin/installed.warnings ∪ healthz.warnings） */
  warnings: string[];
  /** 权限词汇表（人审授予勾选源） */
  permissions: PluginPermissionsView | null;
  /** 包面装载失败（非空 = 错误横幅——不呈现为误导性的「空库」） */
  loadError?: string;
}>();
const emit = defineEmits<{ (e: 'refresh'): void }>();

// rpc 契约面（M29 P1-3a：pluginApi rpc 必传——宿主 'rpc' 服务早退守卫）
const rpc = useClientContext()?.rpc ?? null;

const tab = ref<'discover' | 'installed' | 'pending'>('installed');
const query = ref('');
const busyName = ref('');
const error = ref('');
const confirmRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);
const reviewRecord = ref<StagingPkg | null>(null);

/** kit Tabs 页签表：发现 / 已安装 / 待审（计数并入页签文本） */
const tabs = computed<Array<{ id: string; label: string }>>(() => [
  { id: 'discover', label: '发现' },
  { id: 'installed', label: '已安装 ' + props.installed.length },
  { id: 'pending', label: '待审 ' + props.staging.length },
]);

function hit(...fields: Array<string | undefined>): boolean {
  const q = query.value.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f !== undefined && f.toLowerCase().includes(q));
}
/** 来源徽章文案：市场锚定按 kind / 定位串辨 npm 与 github；无锚定（本地免审定型）→ 本地 */
function sourceLabel(s?: PkgSource): string {
  if (!s) return '本地';
  if (s.kind === 'github') return 'github';
  if (s.kind === 'tarball') return s.spec?.startsWith('npm:') === true ? 'npm' : 'tarball';
  return '本地';
}
/** ISO 时间 → 本地日期（/ 时间）——后端存 UTC，直接截串会差时区 */
function dateOf(iso: string, withTime = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}
/** 供给面摘要（manifest.provides——包卡 meta 与抽屉「供给面」同源） */
function providesSummary(p?: PkgProvides): string[] {
  if (!p) return [];
  const out: string[] = [];
  if (p.tools?.length) out.push(`工具 ×${p.tools.length}`);
  if (p.llmProviders?.length) out.push(`provider ×${p.llmProviders.length}`);
  if (p.events?.length) out.push(`事件 ×${p.events.length}`);
  if (p.ui) out.push('界面');
  if (p.agents?.length) out.push(`预设 Agent ×${p.agents.length}`);
  return out;
}

interface HealthBadge { cls: string; text: string; title: string }
/** 健康徽章：熔断 > 其他异常（登记断裂 / 物化缺席）> 三方一致；无对账项 = 不出徽章 */
function healthBadge(h?: PkgHealth): HealthBadge {
  if (!h) return { cls: '', text: '', title: '' };
  if (h.loadDisabled) {
    return { cls: 'warn', text: '已熔断', title: '连续装载失败停用——行集条目已剔除；复位 = bump version 重装 / 卸载重装 / 清 .load-health.json' };
  }
  if (h.issues.length > 0) return { cls: 'err', text: '异常', title: h.issues.join('；') };
  return { cls: 'ok', text: '已登记', title: '安装态健康：registry.json × plugins/ 物化 × installed.yml 登记三方一致' };
}

const healthByName = computed(() => new Map(props.health.map((h) => [h.name, h] as const)));
interface InstalledRow { pkg: InstalledPkg; badge: HealthBadge }
/** 已安装清单（新装在前）× 健康对账 */
const installedRows = computed<InstalledRow[]>(() =>
  props.installed
    .filter((p) => hit(p.manifest.name, p.manifest.description, p.owner))
    .sort((a, b) => b.installedAt.localeCompare(a.installedAt))
    .map((pkg) => ({ pkg, badge: healthBadge(healthByName.value.get(pkg.manifest.name)) })),
);
/** 登记残留：installed.yml 有登记但 registry 无记录（卸载半态）——不在安装记录里，单独成行 */
const orphanRows = computed(() => props.health.filter((h) => !h.registered && hit(h.name)));
/** 待审清单（新申请在前） */
const pendingRows = computed(() =>
  props.staging
    .filter((p) => hit(p.manifest.name, p.manifest.description, p.owner))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

/** 详情抽屉目标（包卡名称点击——已安装 / 待审同形；携带原记录供底栏动作） */
interface DetailView {
  kind: 'installed' | 'pending';
  name: string;
  version: string;
  description?: string;
  owner: string;
  /** 已授（安装记录）/ 申请（暂存记录）的权限 */
  permissions: string[];
  hash: string;
  /** 安装时间（已安装）/ 申请时间（待审） */
  at: string;
  source?: PkgSource;
  provides?: PkgProvides;
  health?: PkgHealth;
  installed?: InstalledPkg;
  pending?: StagingPkg;
}
const detail = ref<DetailView | null>(null);
function openDetail(kind: DetailView['kind'], pkg: InstalledPkg | StagingPkg): void {
  const m = pkg.manifest;
  const pending = kind === 'pending' ? (pkg as StagingPkg) : undefined;
  const inst = kind === 'installed' ? (pkg as InstalledPkg) : undefined;
  const health = inst !== undefined ? healthByName.value.get(m.name) : undefined;
  detail.value = {
    kind,
    name: m.name,
    version: m.version,
    ...(m.description !== undefined ? { description: m.description } : {}),
    owner: pkg.owner,
    permissions: pending !== undefined ? pending.requiredGrants : inst!.permissions,
    hash: pkg.hash,
    at: pending !== undefined ? pending.createdAt : inst!.installedAt,
    ...(pkg.source !== undefined ? { source: pkg.source } : {}),
    ...(m.provides !== undefined ? { provides: m.provides } : {}),
    ...(health !== undefined ? { health } : {}),
    ...(pending !== undefined ? { pending } : { installed: inst! }),
  };
}
/** 抽屉底栏「审查」：关抽屉开人审弹窗（人审弹窗自带关闭——回到清单页） */
function reviewFromDetail(): void {
  const pkg = detail.value?.pending;
  detail.value = null;
  if (pkg) reviewRecord.value = pkg;
}

/** 永久卸载（移出安装态 + 旧版本进 .backup + installed.yml 撤销——壳重启后行不再装载） */
async function uninstall(pkg: InstalledPkg): Promise<void> {
  const name = pkg.manifest.name;
  const ok = await confirmRef.value?.ask({
    title: '永久卸载？',
    message: `将把插件 "${name}" 从插件库移除（装载回收，目录移动到 .backup/<name>-<version>-<ts>）；已装备其行的 Agent 重启壳后失去对应能力。`,
    confirmLabel: '永久卸载',
    danger: true,
  });
  if (!ok) return;
  busyName.value = name;
  error.value = '';
  try {
    const result = await api.uninstallPlugin(name, rpc!);
    toastOk(`已卸载 "${name}"${result.backupDir ? `，备份到 ${result.backupDir}` : ''}`);
    if (detail.value?.name === name) detail.value = null;
    emit('refresh');
  } catch (e: any) {
    error.value = `卸载失败: ${e.message}`;
  } finally {
    busyName.value = '';
  }
}
async function rejectPending(pkg: StagingPkg): Promise<void> {
  const ok = await confirmRef.value?.ask({
    title: '拒绝暂存插件？',
    message: `将拒绝插件 "${pkg.manifest.name}" 的安装请求并移除暂存记录。`,
    confirmLabel: '拒绝安装',
    danger: true,
  });
  if (!ok) return;
  busyName.value = pkg.manifest.name;
  error.value = '';
  try {
    await api.rejectPlugin(pkg.id, rpc!);
    toastOk(`已拒绝 "${pkg.manifest.name}"`);
    if (detail.value?.name === pkg.manifest.name) detail.value = null;
    emit('refresh');
  } catch (e: any) {
    error.value = `拒绝失败: ${e.message}`;
  } finally {
    busyName.value = '';
  }
}
function onReviewDone(kind: 'approved' | 'rejected'): void {
  reviewRecord.value = null;
  toastOk(kind === 'approved' ? '暂存插件已批准安装' : '暂存插件已拒绝');
  emit('refresh');
}
</script>

<template>
  <div class="pl">
    <!-- 页头：基座图标 + 标题 + 说明；刷新 -->
    <div class="pl-head">
      <div class="pl-base-icon"><Icon name="store" :size="18" /></div>
      <div class="pl-base-title">
        <h3>插件库 <span class="pl-id">npm · github · 本地</span></h3>
        <div class="pl-sub">发现与安装——<b>装完后进对应基座</b>：node 面 → Agent 壳 · web 面 → 界面 · data 面零装载 · 宿主面不开放</div>
      </div>
      <Button variant="ghost" size="sm" icon="refresh-cw" title="刷新插件库" @click="emit('refresh')">刷新</Button>
    </div>
    <div class="pl-banner">
      <span class="pl-banner-ic"><Icon name="info" :size="14" /></span>
      <div>市场不是基座，是<b>安装入口</b>：安装 = 授权动作（第三方供应链人审：暂存 → 审查文件 / 哈希 / 权限 → 批准 → 登记 <code>installed.yml</code>）。<b>装了 ≠ 生效</b>：进 Agent 壳的行还要到 Agent 基座装备；进界面的行刷新即生效。</div>
    </div>
    <div v-if="loadError" class="pl-error">插件库数据面不可用（{{ loadError }}）——plugin-registry 行不在宿主行集，或 RPC 面下线；恢复后点「刷新」。</div>
    <div v-else-if="error" class="pl-error">{{ error }}</div>
    <div v-if="staging.length > 0 && tab !== 'pending'" class="pl-pending-note">
      <Icon name="clock" :size="13" />
      <span>{{ staging.length }} 个插件暂存待审——安装前请审查文件与授予权限</span>
      <Button variant="ghost" size="sm" @click="tab = 'pending'">去审查</Button>
    </div>

    <Tabs :items="tabs" :model-value="tab" @update:model-value="tab = $event as 'discover' | 'installed' | 'pending'" />

    <!-- ══ 页签 1：发现（市场入口——当前留空面板，接入后续补充） ══ -->
    <div v-if="tab === 'discover'" class="pl-body">
      <div class="pl-empty">
        <Icon name="store" :size="22" />
        <div>插件市场（npm / github 发现）接入后续补充</div>
        <div class="pl-empty-hint">本地插件可经 Agent 对话内的 <code>install_plugin</code> 定型安装，安装记录在「已安装」页签管理。</div>
      </div>
    </div>

    <!-- ══ 页签 2：已安装（安装记录包卡 × 健康对账 + 登记残留行 + 卸载） ══ -->
    <div v-else-if="tab === 'installed'" class="pl-body">
      <div class="pl-filter">
        <SearchInput v-model="query" class="pl-search" placeholder="搜索已安装插件（名称 / 描述 / 安装者）" />
        <span class="pl-count">{{ installedRows.length }} 个</span>
      </div>
      <div v-if="warnings.length > 0" class="pl-warn">行集对账告警：{{ warnings.join('；') }}</div>
      <div v-if="installed.length === 0 && orphanRows.length === 0" class="pl-empty">
        暂无已安装插件——市场安装或 Agent <code>install_plugin</code> 定型后在此管理
      </div>
      <div v-else-if="installedRows.length === 0 && orphanRows.length === 0" class="pl-empty">
        无命中的已安装插件——清除搜索查看全部 {{ installed.length }} 个
      </div>
      <div v-for="row in installedRows" :key="row.pkg.manifest.name" class="ui-row pl-pkg">
        <div class="pl-main">
          <div class="pl-icon"><Icon name="package" :size="15" /></div>
          <div class="pl-col">
            <div class="pl-title">
              <span class="pl-name" title="查看详情" @click="openDetail('installed', row.pkg)">{{ row.pkg.manifest.name }}</span>
              <span v-if="row.pkg.manifest.version" class="pl-id">v{{ row.pkg.manifest.version }}</span>
              <span class="ui-badge dim">{{ sourceLabel(row.pkg.source) }}</span>
              <span v-if="row.badge.text" class="ui-badge" :class="row.badge.cls" :title="row.badge.title">{{ row.badge.text }}</span>
              <span v-if="row.pkg.uiNonIsolated" class="ui-badge warn" title="携带非隔离 UI（可读会话流 / 以用户身份调 RPC）">非隔离 UI</span>
              <span v-if="row.pkg.uiHighRiskSlots?.length" class="ui-badge warn" :title="`声明高危替换席位（${row.pkg.uiHighRiskSlots.join(' / ')}）——整面板替换将接管宿主语言`">高危席位</span>
            </div>
            <div class="pl-desc" :title="row.pkg.manifest.description">{{ row.pkg.manifest.description ?? '（插件包无描述）' }}</div>
            <div class="pl-meta">
              <span>权限 {{ row.pkg.permissions.join(' / ') || '无' }}</span>
              <span>{{ row.pkg.owner !== 'host' && row.pkg.owner !== 'user' ? `安装者 ${row.pkg.owner} · ` : '' }}{{ dateOf(row.pkg.installedAt) }}</span>
              <span :title="row.pkg.hash">hash {{ row.pkg.hash.slice(0, 8) }}</span>
              <span v-for="s in providesSummary(row.pkg.manifest.provides)" :key="s">{{ s }}</span>
            </div>
          </div>
        </div>
        <div class="pl-actions">
          <Button variant="danger" size="sm" :disabled="busyName === row.pkg.manifest.name" @click="uninstall(row.pkg)">卸载</Button>
        </div>
      </div>
      <!-- 登记残留（卸载半态）：无安装记录可操作——给出修复指引 -->
      <div v-for="h in orphanRows" :key="'orphan-' + h.name" class="ui-row pl-pkg is-orphan">
        <div class="pl-main">
          <div class="pl-icon"><Icon name="package" :size="15" /></div>
          <div class="pl-col">
            <div class="pl-title">
              <span class="pl-name">{{ h.name }}</span>
              <span class="ui-badge err">登记残留</span>
            </div>
            <div class="pl-desc pl-desc-wrap">{{ h.issues.join('；') }}——重装该插件，或手工清理数据根 profile/installed.yml 的对应条目</div>
          </div>
        </div>
      </div>
    </div>

    <!-- ══ 页签 3：待审（暂存记录 → 审查文件与授予 / 拒绝） ══ -->
    <div v-else class="pl-body">
      <div class="pl-filter">
        <SearchInput v-model="query" class="pl-search" placeholder="搜索待审插件（名称 / 描述 / 申请者）" />
        <span class="pl-count">{{ pendingRows.length }} 个</span>
      </div>
      <div v-if="staging.length === 0" class="pl-empty">没有待审的插件</div>
      <div v-else-if="pendingRows.length === 0" class="pl-empty">无命中的待审插件——清除搜索查看全部 {{ staging.length }} 个</div>
      <div v-for="p in pendingRows" :key="p.id" class="ui-row pl-pkg is-pending">
        <div class="pl-main">
          <div class="pl-icon"><Icon name="package" :size="15" /></div>
          <div class="pl-col">
            <div class="pl-title">
              <span class="pl-name" title="查看详情" @click="openDetail('pending', p)">{{ p.manifest.name }}</span>
              <span class="pl-id">v{{ p.manifest.version }}</span>
              <span class="ui-badge dim">{{ sourceLabel(p.source) }}</span>
              <span class="ui-badge warn">待审</span>
            </div>
            <div class="pl-desc pl-desc-wrap">{{ p.manifest.description ?? '暂存待人审——安装前可查看全部文件（只读代理）与内容哈希' }}</div>
            <div class="pl-meta">
              <span>申请者 {{ p.owner }}</span>
              <span>申请权限 {{ p.requiredGrants.join(' / ') || '无' }}</span>
              <span>{{ dateOf(p.createdAt) }}</span>
              <span :title="p.hash">hash {{ p.hash.slice(0, 8) }}</span>
              <span v-for="s in providesSummary(p.manifest.provides)" :key="s">{{ s }}</span>
            </div>
          </div>
        </div>
        <div class="pl-actions">
          <Button variant="ghost" size="sm" :disabled="busyName === p.manifest.name" @click="reviewRecord = p">审查文件与授予</Button>
          <Button variant="danger" size="sm" :disabled="busyName === p.manifest.name" @click="rejectPending(p)">拒绝</Button>
        </div>
      </div>
      <div class="pl-anno">批准后自动登记 installed.yml，并按包声明的面进入对应基座；本地开发插件经 <code>install_plugin</code> 免审定型，不走人审。</div>
    </div>

    <div class="pl-foot">安装器单写 <code>profile/installed.yml</code> · 已登记 {{ installed.length }} · 待审 {{ staging.length }} · 装完到对应基座装备</div>

    <!-- 详情抽屉（已安装 / 待审同形：来源锚定 / 权限 / 哈希 / 供给面 / 安装态 / 生效时机） -->
    <Sheet :visible="!!detail" :title="detail ? detail.name : ''" side="right" :side-width="520" :z-index="1150" @close="detail = null">
      <div v-if="detail" class="pl-drawer">
        <dl class="pl-kv">
          <dt>版本</dt><dd>v{{ detail.version }}</dd>
          <dt>描述</dt><dd class="pl-kv-text">{{ detail.description ?? '（无描述）' }}</dd>
          <dt>来源</dt>
          <dd>
            <span class="ui-badge dim">{{ sourceLabel(detail.source) }}</span>
            <code v-if="detail.source?.spec">{{ detail.source.spec }}</code>
            <span v-if="detail.source?.commit" class="pl-id" :title="detail.source.commit">commit {{ detail.source.commit.slice(0, 8) }}</span>
          </dd>
          <dt>{{ detail.kind === 'installed' ? '已授权限' : '申请权限' }}</dt>
          <dd>
            <code v-for="x in detail.permissions" :key="x">{{ x }}</code>
            <span v-if="detail.permissions.length === 0" class="pl-id">无</span>
          </dd>
          <dt>{{ detail.kind === 'installed' ? '安装者' : '申请者' }}</dt><dd>{{ detail.owner }}</dd>
          <dt>{{ detail.kind === 'installed' ? '安装时间' : '申请时间' }}</dt><dd>{{ dateOf(detail.at, true) }}</dd>
          <dt>内容哈希</dt><dd><code>{{ detail.hash }}</code></dd>
          <dt>供给面</dt><dd class="pl-kv-text">{{ providesSummary(detail.provides).join(' · ') || '未声明' }}</dd>
          <template v-if="detail.kind === 'installed'">
            <dt>安装态</dt>
            <dd class="pl-kv-text">{{ detail.health === undefined ? '未对账（健康面不可用）' : detail.health.issues.length > 0 ? detail.health.issues.join('；') : '健康：registry.json × plugins/ 物化 × installed.yml 登记三方一致' }}</dd>
          </template>
          <dt>流程</dt><dd class="pl-kv-text">安装 → 暂存 → 人审（文件 / 哈希 / 权限）→ 批准 → 登记 <code>installed.yml</code> → 基座反向适配</dd>
          <dt>生效</dt>
          <dd class="pl-kv-text">{{ detail.kind === 'installed' ? '装载发生在 Agent 壳 boot——装了 ≠ 生效：进 Agent 壳的行还要到 Agent 基座装备后重启壳；进界面的行刷新即生效。' : '批准后自动登记 installed.yml，并按包声明的面进入对应基座。' }}</dd>
        </dl>
        <div class="pl-drawer-foot">
          <Button variant="ghost" @click="detail = null">关闭</Button>
          <Button v-if="detail.kind === 'pending'" variant="primary" @click="reviewFromDetail">审查文件与授予</Button>
          <Button v-else-if="detail.installed" variant="danger" :disabled="busyName === detail.name" @click="uninstall(detail.installed)">卸载</Button>
        </div>
      </div>
    </Sheet>

    <!-- 暂存人审弹窗（M23 组件复用：只读文件树 / 哈希 / 权限快照 / 来源锚定） -->
    <StagingReviewModal :record="reviewRecord" :permissions="permissions" @close="reviewRecord = null" @done="onReviewDone" />
    <ConfirmDialog ref="confirmRef" />
  </div>
</template>

<style scoped>
/* 根：填充主区高度 + 隐藏外溢——滚动收口在页签体（页头 / 横幅 / 页签固定） */
.pl { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: 10px; overflow: hidden; }

/* 页头（原型 base-head：基座图标 + 标题 + 说明） */
.pl-head { display: flex; align-items: center; gap: 12px; flex: none; }
.pl-base-icon {
  width: 36px; height: 36px; border-radius: var(--r-md); flex: none;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-tint); color: var(--primary-strong);
}
.pl-base-title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.pl-base-title h3 {
  margin: 0; font-size: var(--fs-xl); line-height: var(--lh-tight);
  display: flex; align-items: center; gap: 8px; color: var(--text-1);
}
.pl-sub { font-size: var(--fs-xs); color: var(--text-3); }
.pl-id { font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }

/* 说明横幅 / 错误 / 待审提醒 */
.pl-banner {
  display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; flex: none;
  border-radius: var(--r-md); background: var(--primary-tint); border: 1px solid var(--primary-border-soft);
  font-size: var(--fs-sm); color: var(--text-2); line-height: var(--lh-loose);
}
.pl-banner-ic { display: flex; flex: none; margin-top: 3px; color: var(--primary); }
.pl-banner code, .pl-empty code, .pl-anno code, .pl-foot code, .pl-desc-wrap code {
  font-family: var(--font-mono); font-size: var(--fs-xs); color: var(--text-2);
  background: var(--bg-inset); padding: 1px 5px; border-radius: 4px;
}
.pl-error {
  padding: 8px 12px; border-radius: var(--r-md); flex: none;
  background: rgba(var(--err-rgb), 0.1); color: var(--err); font-size: var(--fs-sm); line-height: var(--lh-base);
}
.pl-pending-note {
  display: flex; align-items: center; gap: 10px; padding: 6px 12px; flex: none;
  border-radius: var(--r-md); background: rgba(var(--warn-rgb), 0.1); border: 1px solid rgba(var(--warn-rgb), 0.4);
  color: var(--warn); font-size: var(--fs-sm);
}
.pl-pending-note > span { flex: 1; min-width: 0; }
.pl-warn {
  padding: 6px 10px; border-radius: var(--r-sm); flex: none;
  background: rgba(var(--warn-rgb), 0.08); color: var(--warn); font-size: var(--fs-xs); word-break: break-all;
}

/* 页签体：独立滚动 */
.pl-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.pl-filter { display: flex; align-items: center; gap: 8px; flex: none; padding: 2px 0 6px; }
.pl-search { flex: 1; min-width: 0; max-width: 380px; }
.pl-count { margin-left: auto; font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); white-space: nowrap; }
.pl-empty {
  display: flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 28px; text-align: center; color: var(--text-3); font-size: var(--fs-sm); line-height: var(--lh-loose);
}
.pl-empty-hint { font-size: var(--fs-xs); }
.pl-anno { flex: none; padding: 8px 10px 0; font-size: var(--fs-xs); color: var(--text-3); line-height: var(--lh-loose); }
.pl-foot {
  flex: none; padding-top: 8px; border-top: 1px solid var(--line);
  font-size: var(--fs-xs); color: var(--text-3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 包卡：底座 = kit .ui-row（透明扁平行）；此处只留专属修饰 */
.pl-pkg { padding: 8px 10px; }
/* 待审行：虚线警示框（outline 不占布局位——不破坏 .ui-row 无边框行高） */
.pl-pkg.is-pending {
  align-items: flex-start; margin-bottom: 6px;
  outline: 1px dashed rgba(var(--warn-rgb), 0.55); outline-offset: -1px;
  background: rgba(var(--warn-rgb), 0.06);
}
.pl-pkg.is-pending:hover { background: rgba(var(--warn-rgb), 0.1); }
.pl-pkg.is-orphan { opacity: 0.85; }
.pl-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; }
.pl-pkg.is-pending .pl-main { align-items: flex-start; }
.pl-icon {
  width: 30px; height: 30px; border-radius: var(--r-sm); flex: none;
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-inset); color: var(--text-2);
}
.pl-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pl-title { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.pl-name { font-weight: 600; color: var(--text-1); cursor: pointer; }
.pl-name:hover { color: var(--primary); }
.pl-desc {
  font-size: var(--fs-xs); color: var(--text-2);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pl-desc-wrap { white-space: normal; }
.pl-meta { display: flex; flex-wrap: wrap; font-family: var(--font-mono); font-size: var(--fs-2xs); color: var(--text-3); }
.pl-meta > span + span::before { content: '·'; margin: 0 6px; }
.pl-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.pl-pkg.is-pending .pl-actions { padding-top: 3px; }

/* 详情抽屉（kit Sheet right）：键值表 + 吸底动作栏 */
.pl-drawer { display: flex; flex-direction: column; min-height: 100%; padding: 0 16px; }
.pl-kv {
  flex: 1; display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 10px 12px;
  margin: 0; padding: 8px 0 12px; border-bottom: 1px solid var(--line);
  font-size: var(--fs-sm);
}
.pl-kv dt { color: var(--text-3); }
.pl-kv dd {
  margin: 0; min-width: 0; color: var(--text-1);
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px;
}
.pl-kv dd code {
  font-family: var(--font-mono); font-size: var(--fs-xs);
  background: var(--bg-inset); padding: 1px 6px; border-radius: 4px; word-break: break-all;
}
.pl-kv-text { display: block; line-height: var(--lh-loose); color: var(--text-2); }
.pl-drawer-foot {
  position: sticky; bottom: 0; flex: none;
  display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  padding: 10px 0 4px; border-top: 1px solid var(--line); background: var(--bg-raised);
}
</style>

