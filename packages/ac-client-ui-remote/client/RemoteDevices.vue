<!-- ============================================================ -->
<!-- RemoteDevices.vue —— 远程设备管理节
<!--     设计对齐 webui-kit 令牌体系（tokens.css：--primary/--line/
<!--     --text-*/--bg-*/--r-*）与 Button/StatusDot 组件——双主题自适应。 -->
<!-- ============================================================ -->
<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { defaultRpc as rpc } from 'ac-client-ui-settings/client/api';
import { Button, StatusDot } from '@agentchat/webui-kit';
import PairingQr from './PairingQr.vue';

interface DeviceRow {
  id: string;
  name: string;
  pubkey: string;
  scopes: string[];
  pairedAt: number;
  lastSeenAt?: number;
}

interface PairingState {
  sessionId: string;
  roomId: string;
  qrUri: string;
  expiresAt: number;
  state: 'wait-join' | 'sas-confirm' | 'done' | 'expired';
  sas?: string;
  deviceName?: string;
  devicePubkey?: string;
}

interface DeviceStatus extends DeviceRow {
  session: 'online' | 'waiting' | null;
  /** 30 天未活跃复审标记（cr-2156） */
  inactive?: boolean;
}

/** 设备审计条目（cr-2161 / S1：只含元数据，不含消息内容/密钥） */
interface AuditEntry {
  ts: number;
  deviceId: string;
  category: string;
  action: string;
  ok: boolean;
  bytes?: number;
  ms?: number;
  reason?: string;
}

const devices = ref<DeviceStatus[]>([]);
const relayUrl = ref<string | null>(null);
const tlsPinConfigured = ref(false);
const identityPubkey = ref('');
const linkState = ref('unconfigured');
const error = ref('');
const pairing = ref<PairingState | null>(null);
const pairingBusy = ref(false);
const sasInput = ref('');
const revoking = ref<string | null>(null);
/** 审计条目（cr-2161 / S1）：按需/随 refresh 拉取最近 50 条 */
const auditEntries = ref<AuditEntry[]>([]);
const auditLoading = ref(false);
let pollTimer: ReturnType<typeof setInterval> | null = null;
let offEvents: (() => void) | null = null;
/** 设备事件驱动的刷新合并闸（同 tick 多事件只拉一次） */
let refreshQueued = false;
function scheduleRefresh(): void {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    void refresh();
  });
}

/** 传输面链路状态：只表达本机↔relay 可达性，设备进度看各行 */
const linkDot = computed(() => {
  switch (linkState.value) {
    case 'ok': return 'ok';
    case 'error': return 'err';
    default: return 'offline'; // unconfigured
  }
});

const linkLabel = computed(() => ({
  ok: '正常', error: '异常', unconfigured: '未配置',
} as Record<string, string>)[linkState.value] ?? linkState.value);

async function refresh() {
  try {
    const r = await rpc.call<{ devices: DeviceStatus[]; relayUrl: string | null; identityPubkey: string; tlsPinConfigured: boolean }>('remote/devices');
    devices.value = r.devices;
    relayUrl.value = r.relayUrl;
    identityPubkey.value = r.identityPubkey;
    tlsPinConfigured.value = !!r.tlsPinConfigured;
    const st = await rpc.call<{ link: string; pairing: PairingState | null }>('remote/status');
    linkState.value = st.link;
    // 会话对账：服务端是配对会话的单一事实源——本地 pairing 为空而服务端
    // 有活动会话（含 SAS 确认态）时恢复之（关页 / 换窗口不丢「一致」按钮）；
    // 服务端已释放时同步清空本地残留。
    if (st.pairing && (st.pairing.state === 'wait-join' || st.pairing.state === 'sas-confirm')) {
      pairing.value = st.pairing;
    } else if (pairing.value && !st.pairing) {
      pairing.value = null;
    }
    error.value = '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  void refreshAudit();
}

/** 设备审计查询面（cr-2156 RPC / cr-2161 UI）：最近 50 条元数据 */
async function refreshAudit(): Promise<void> {
  if (auditLoading.value) return;
  auditLoading.value = true;
  try {
    const r = await rpc.call<{ entries: AuditEntry[] }>('remote/audit', { limit: 50 });
    auditEntries.value = Array.isArray(r.entries) ? r.entries : [];
  } catch {
    /* 审计查询失败不打扰设备页主操作 */
  } finally {
    auditLoading.value = false;
  }
}

async function startPairing() {
  pairingBusy.value = true;
  error.value = '';
  try {
    const s = await rpc.call<PairingState>('remote/pair-start', {});
    pairing.value = s;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    pairingBusy.value = false;
  }
}

/** 接受配对：须输入手机屏显 SAS 数字——服务端核对握手产物，
 * 堵「不看数字直接点确认」的社会工程残余；拒绝路径无需输入 */
async function confirmPairing(accept: boolean) {
  if (!pairing.value) return;
  if (accept && sasInput.value.trim() === '') {
    error.value = '请输入手机屏幕上显示的 8 位数字';
    return;
  }
  pairingBusy.value = true;
  error.value = '';
  try {
    const r = await rpc.call<PairingState & { sas?: string }>('remote/pair-confirm', {
      sessionId: pairing.value.sessionId,
      accept,
      ...(accept ? { sas: sasInput.value.trim() } : {}),
    });
    pairing.value = { ...pairing.value, ...r };
    if (accept) await refresh();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    pairingBusy.value = false;
  }
}

async function cancelPairing() {
  if (!pairing.value) return;
  try {
    await rpc.call('remote/pair-cancel', { sessionId: pairing.value.sessionId });
  } catch { /* 会话可能已结束 */ }
  pairing.value = null;
}

async function revoke(id: string) {
  revoking.value = id;
  try {
    await rpc.call('remote/revoke', { deviceId: id });
    await refresh();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    revoking.value = null;
  }
}

function fmtTime(ts?: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

// 中继地址 / TLS 指纹的配置面 = 本节下方「远程链路」声明组（ac-remote-link 经
// ac.globalConfig 声明，面板壳追加渲染）——此处只读生效值（remote/devices 回传），
// 不在声明之外另立第二份键名与校验 pattern。

onMounted(() => {
  void refresh();
  // 事件驱动（cr-2149 / 开放项 9.1）：remote/device-* 四事件已在共享桥接目录，
  // 配对/吊销/上下线实时刷新；10s 低频轮询仅作事件丢失兜底。
  offEvents = rpc.onEvent((type: string) => {
    if (type === 'remote/device-paired' || type === 'remote/device-revoked'
      || type === 'remote/device-online' || type === 'remote/device-offline') {
      scheduleRefresh();
    }
  });
  pollTimer = setInterval(() => void refresh(), 10_000);
});
onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
  offEvents?.();
  offEvents = null;
});
</script>

<template>
  <div class="remote-pane">

    <div v-if="error" class="error-banner">
      <StatusDot status="err" :size="7" /> {{ error }}
    </div>

    <!-- 链路状态 -->
    <div class="card">
      <div class="stat-row">
        <span class="k">链路</span>
        <StatusDot :status="linkDot" :size="8" />
        <span class="v" :data-state="linkState">{{ linkLabel }}</span>
      </div>
      <div class="stat-row">
        <span class="k">中继</span>
        <code class="mono-v">{{ relayUrl || '（未配置）' }}</code>
      </div>
      <div class="stat-row">
        <span class="k">本机身份</span>
        <code class="mono-v dim">{{ identityPubkey.slice(0, 24) }}…</code>
      </div>
      <div class="stat-row">
        <span class="k">证书校验</span>
        <span :class="['pin-state', tlsPinConfigured ? 'on' : 'off']">{{ tlsPinConfigured ? '已固定（防伪中继）' : '未固定' }}</span>
      </div>
    </div>

    <!-- 未配置引导（编辑面 = 下方「远程链路」声明组） -->
    <div v-if="!relayUrl" class="card guide-card">
      中继服务器未配置。在下方「远程链路」填入中继服务器地址（wss://…）即可启用远程接入——即时生效，无需重启。
    </div>

    <!-- 配对区 -->
    <div class="card pairing-card" v-if="relayUrl">
      <template v-if="!pairing">
        <div class="pair-idle">
          <span class="pair-hint">添加远程设备：扫码 → 两端核对数字 → 信任。</span>
          <Button variant="primary" size="sm" icon="plus" :disabled="pairingBusy" @click="startPairing">添加远程设备</Button>
        </div>
      </template>
      <template v-else-if="pairing.state === 'wait-join'">
        <div class="pair-title">扫码配对<span class="pair-ttl">5 分钟内有效</span></div>
        <PairingQr :uri="pairing.qrUri" />
        <p class="pair-hint center">手机 App 扫描此二维码 → 两端屏幕各显示一组数字 → 核对一致后在下面对比确认</p>
        <div class="pair-actions">
          <Button variant="ghost" size="sm" :disabled="pairingBusy" @click="cancelPairing">取消</Button>
        </div>
      </template>
      <template v-else-if="pairing.state === 'sas-confirm'">
        <div class="pair-title">核对数字（SAS）</div>
        <!-- 防盲确认：用户须读手机屏显数字回传，本侧不显示同一串——否则等于把答案贴在
             考卷旁，照抄即可绕过核对。数字只在手机屏。 -->
        <!-- 指纹行：设备名可伪造不作信任提示；指纹绑定密码学身份。
             显示 base64url 公钥前 22 字符（≈128bit 遮蔽），真机「远程设备 → 本机信息」可核对同值 -->
        <p class="pair-fp center" v-if="pairing.devicePubkey">设备指纹 <code>{{ pairing.devicePubkey.slice(0, 22) }}</code>…<br />（与手机 App「本机信息」页显示一致方可信任）</p>
        <p class="pair-hint center">查看手机屏幕上显示的 8 位数字并输入：核对一致 = 信任此设备；不一致或手机未显示 = 可能存在中间人，拒绝并重试。</p>
        <input
          v-model="sasInput"
          class="sas-input"
          type="text"
          inputmode="numeric"
          maxlength="8"
          placeholder="输入手机显示的 8 位数字"
          autocomplete="off"
        />
        <div class="pair-actions">
          <Button variant="danger" size="sm" :disabled="pairingBusy" @click="confirmPairing(false)">不一致（拒绝）</Button>
          <Button variant="primary" size="sm" :disabled="pairingBusy" @click="confirmPairing(true)">一致（信任）</Button>
        </div>
      </template>
      <template v-else-if="pairing.state === 'done'">
        <div class="pair-title done">
          <StatusDot status="ok" :size="8" /> 配对完成——设备「{{ pairing.deviceName }}」已注册
        </div>
        <div class="pair-actions">
          <Button variant="ghost" size="sm" @click="pairing = null">关闭</Button>
        </div>
      </template>
      <template v-else>
        <div class="pair-title expired">配对已过期或被取消</div>
        <div class="pair-actions">
          <Button variant="primary" size="sm" @click="startPairing">重新开始</Button>
        </div>
      </template>
    </div>

    <!-- 设备列表 -->
    <div class="card list-card">
      <div class="list-head">已配对设备 <span class="count">{{ devices.length }}</span></div>
      <div v-if="!devices.length" class="empty-hint">暂无设备{{ relayUrl ? '——点击「添加远程设备」开始配对' : '' }}。</div>
      <div v-for="d in devices" :key="d.id" class="device-row">
        <StatusDot :status="d.session === 'online' ? 'ok' : d.session === 'waiting' ? 'running' : 'offline'" :size="8" />
        <div class="dev-info">
          <div class="dev-name">
            {{ d.name }}
            <span v-if="d.session === 'online'" class="ui-badge ok">在线</span>
            <span v-else-if="d.session === 'waiting'" class="ui-badge dim">等待上线</span>
            <span v-if="d.inactive" class="ui-badge dim" title="超过 30 天未活跃，建议复核并吊销不再使用的设备">30 天未活跃</span>
            <span v-for="s in d.scopes" :key="s" class="ui-badge dim">{{ s }}</span>
          </div>
          <div class="dev-meta">配对于 {{ fmtTime(d.pairedAt) }} · 最后活跃 {{ fmtTime(d.lastSeenAt) }}</div>
        </div>
        <Button variant="ghost" size="sm" :disabled="revoking === d.id" @click="revoke(d.id)">{{ revoking === d.id ? '吊销中…' : '吊销' }}</Button>
      </div>
    </div>

    <!-- 设备审计（cr-2161 / S1）：最近 50 条元数据（不含消息内容/密钥） -->
    <div class="card audit-card">
      <div class="list-head">
        设备审计 <span class="count">{{ auditEntries.length }}</span>
        <span class="audit-note">仅元数据，不含消息内容/密钥</span>
        <Button variant="ghost" size="sm" :disabled="auditLoading" @click="refreshAudit">{{ auditLoading ? '刷新中…' : '刷新' }}</Button>
      </div>
      <div v-if="!auditEntries.length" class="empty-hint">暂无审计记录。</div>
      <div v-for="(e, i) in [...auditEntries].reverse()" :key="e.ts + '-' + i" class="audit-row">
        <StatusDot :status="e.ok ? 'ok' : 'err'" :size="6" />
        <span class="audit-time">{{ fmtTime(e.ts) }}</span>
        <code class="audit-dev">{{ e.deviceId }}</code>
        <span class="audit-act">{{ e.category }}:{{ e.action }}</span>
        <span v-if="e.ms !== undefined" class="audit-meta">{{ e.ms }}ms</span>
        <span v-if="e.bytes !== undefined" class="audit-meta">{{ e.bytes }}B</span>
        <span v-if="e.reason" class="audit-reason">{{ e.reason }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.remote-pane { display: flex; flex-direction: column; gap: var(--space-3); }

/* 卡片：--r-md + line 描边、透明底（扁平方向：不铺 surface 实底） */
.card { border: 1px solid var(--line); border-radius: var(--r-md); padding: var(--space-3) var(--space-4); }

/* 错误横幅：role-active 语义（琥珀警示，非红——错误细节由文案承载） */
.error-banner { display: flex; align-items: center; gap: var(--space-2); font-size: 12px; color: var(--err); background: rgba(var(--err-rgb), 0.08); border: 1px solid rgba(var(--err-rgb), 0.25); border-radius: var(--r-sm); padding: 6px 10px; }

/* 状态卡行 */
.stat-row { display: flex; align-items: center; gap: var(--space-2); padding: 3px 0; min-height: 30px; }
.k { color: var(--text-3); min-width: 56px; font-size: 12px; flex: none; }
.v { font-size: 13px; }
.v[data-state="ok"] { color: var(--ok); }
.v[data-state="error"] { color: var(--err); }
.mono-v { font-family: var(--font-mono); font-size: 11.5px; background: var(--bg-inset); padding: 2px 8px; border-radius: var(--r-sm); word-break: break-all; }
.mono-v.dim { color: var(--text-3); }

/* 引导卡：role-info 语义 */
.guide-card { font-size: 12.5px; color: var(--text-2); border-style: dashed; }

/* 配对区 */
.pair-idle { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.pair-hint { color: var(--text-3); font-size: 12px; }
.pair-hint.center { text-align: center; margin: var(--space-2) 0; }
.pair-title { display: flex; align-items: center; gap: var(--space-2); font-size: 13px; font-weight: 600; color: var(--text-1); margin-bottom: var(--space-2); }
.pair-ttl { font-size: 11px; font-weight: normal; color: var(--text-3); margin-left: var(--space-1); }
.pair-title.done { color: var(--ok); }
.pair-title.expired { color: var(--warn); }
.pair-actions { display: flex; gap: var(--space-2); justify-content: flex-end; margin-top: var(--space-3); }

.pin-state { font-size: 12px; }
.pin-state.on { color: var(--ok); }
.pin-state.off { color: var(--text-3); }
.pair-fp { font-size: 12px; color: var(--text-2); margin: var(--space-1) 0; }
.pair-fp code { font-family: var(--font-mono); font-size: 12px; color: var(--text-1); background: var(--bg-inset); border: 1px solid var(--line); border-radius: var(--r-sm); padding: 0 var(--space-1); }
/* SAS 输入：等宽数字，居中 */
.sas-input { display: block; width: 100%; max-width: 260px; margin: 0 auto; background: transparent; border: 1px solid var(--input-border, var(--line)); border-radius: var(--r-sm); color: var(--text-1); padding: 6px 10px; font-size: 15px; font-family: var(--font-mono); letter-spacing: 2px; text-align: center; outline: none; transition: border-color var(--dur-fast) var(--ease-out); }
.sas-input:focus { border-color: var(--input-focus, var(--primary)); }
.sas-input::placeholder { font-family: var(--font-sans, inherit); font-size: 12px; letter-spacing: normal; }

/* 设备列表 */
.list-head { font-size: 13px; font-weight: 600; color: var(--text-1); margin-bottom: var(--space-2); display: flex; align-items: center; gap: var(--space-2); }
.count { font-size: 11px; font-weight: normal; color: var(--text-3); background: var(--bg-inset); border-radius: var(--r-full); padding: 0 8px; }
.empty-hint { color: var(--text-3); font-size: 12.5px; padding: var(--space-2) 0; }
.device-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) 0; border-top: 1px solid var(--line); }
.device-row:first-of-type { border-top: none; }
.dev-info { flex: 1; min-width: 0; }
.dev-name { font-size: 13px; color: var(--text-1); display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
/* 徽标归一：在线标记 = ui-badge ok；scope 胶囊 = ui-badge dim */
.dev-meta { color: var(--text-3); font-size: 11px; margin-top: 2px; }

/* 审计日志（cr-2161） */
.audit-card .list-head { justify-content: flex-start; flex-wrap: wrap; }
.audit-note { font-size: 11px; font-weight: normal; color: var(--text-3); margin-right: auto; }
.audit-row { display: flex; align-items: center; gap: var(--space-2); padding: 4px 0; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--text-2); flex-wrap: wrap; }
.audit-row:first-of-type { border-top: none; }
.audit-time { color: var(--text-3); font-variant-numeric: tabular-nums; }
.audit-dev { font-family: var(--font-mono); color: var(--text-3); }
.audit-act { color: var(--text-1); }
.audit-meta { color: var(--text-3); }
.audit-reason { color: var(--err); }
</style>
