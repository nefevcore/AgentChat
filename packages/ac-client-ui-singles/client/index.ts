// ============================================================
// ac-client-ui-singles/client/index.ts —— singles 域前端行 client 半边
//（ac-client-ui-* 独立 UI 行包）
//
// 域投影 + 服务面（服务端已占 'singles' 名——'singleBoard' Board 后缀避让）：
//   · 独立会话列表 + 激活态（activeSingleId 派生自 feed 活跃分区——
//     列表只切上下文，视图层负责加载历史）；
//   · singles/updated 帧订阅（自动标题/设置变更 → 列表刷新）随本域
//     fiber 卸载回收（谁的数据谁订帧）；
//   · 会话上下文协调（chat.setSingleContext / lastContext 持久化）
//     ——走服务面互调（ctx.sessions / ctx.roster）；
//   · sid 集合同步（帧路由 single~sid 判别）经 sessions.trackKnownSingle；
//   · 可摘除性：卸载 ac-singles 行 → ctx.singleBoard 不可解析
//     → 独立会话列表/视角消费面消失，宿主不残废。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext, type RpcClientFace, loadLastContext, saveLastContext, clearLastContextIf, resyncRetry } from 'ac-client-runtime';
import { PENDING_SINGLE_ID } from './pending.ts';
import { requestSingleHeaderAction } from './headerActionsBus.ts';
import type { HeaderWidgetOwnerData } from 'ac-client-ui-conversation/client/api';
import { takeDraft, parkDraft, restoreDrafts } from 'ac-client-ui-conversation/client/api';
import { loadSessionDefaults } from 'ac-client-ui-conversation/client/api';
import type { PrimaryPanelMeta } from 'ac-client-ui-layout/client/api';
import { defineAsyncComponent, ref, computed, type ComputedRef, type Ref } from 'vue';

// single 视角组件（静态跨包引用——经 conversation 的 client/api 公开面取
// ConversationView 组件：v3 模块系统同源单例，构建期外部化为 require，物化期
// 命中壳种子表 in-bundle 实例；vitest 全局 vue 插件下 node 求值安全）
import { ConversationView } from 'ac-client-ui-conversation/client/api';

// ---- 域契约（契约随 UI 行走：owning = ac-client-ui-singles） ----

/** 独立会话元数据（= preview SingleSessionMeta） */
export interface SingleSession {
  id: string;
  agentId: string;
  model?: string | Record<string, unknown>;
  title?: string;
  /** 所属用户工作区（workspaceId 引用；缺省/空 = 未分组） */
  workspaceId?: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  lastActivity?: string;
  /** 发起方（注册表 meta.origin 透传）：'user' / 'agent:<id>'（任务会话、
   *  前台判定会话 agent:inbound-<key>）；缺席 = 存量，按用户会话呈现。会话身份
   *  派生（我 / 介入气泡、前台 / 任务 chip）住 conversation 行 sessionRoleOf */
  origin?: string;
  /** 草稿视图专用：草稿身份重建计数（board.startDraft 对空壳草稿按默认会话设置
   *  就地重建时 +1——哨兵 id 不变，ChatInput 据此把组合表单重置为默认初值） */
  draftEpoch?: number;
}

/** 会话列表域归属：用户会话 = 注册表 origin 缺席（存量）/ 'user'——singles 列表
 *  缺省只列用户会话；判定会话（agent:inbound-<key>）与任务会话
 *  （agent:<id>）属前台域，主区停在它们时「进入会话列表」不算已在本域。与 conversation
 *  行 sessionRoleOf 的 'user' 判据同口径（词彙单源 ac-agents-core）。 */
export function isUserSingle(s: SingleSession): boolean {
  return s.origin === undefined || s.origin === 'user';
}

export interface SingleCreatePayload {
  /** 指定会话 id（延迟落盘链路：幻影会话本地签发，物化时带上——消息流与 session.json 同目录） */
  id?: string;
  agentId?: string;
  model?: string | Record<string, unknown>;
  title?: string;
  workspaceId?: string;
  reuse?: boolean;
}

export interface SingleUpdatePayload {
  agentId?: string;
  model?: string | Record<string, unknown> | null;
  /** 重命名会话（trim 后非空才落；手改标题永不覆盖——幂等守卫认 session.json 有 title） */
  title?: string;
  workspaceId?: string;
}

/** presence 同步钩子（行内服务传 sessions 协调面；webui 包装传 chatPresence 桥） */
export interface SinglesTrackOpts {
  track?: (id: string, removed?: boolean) => void;
}

// ---- 单例草稿态 ----
// 未发送的新会话全局唯一且不占列表行：服务端零痕迹、
// 无会话 id——挂 single 视角用哨兵 __pending__。id 在首次发送时签发
//（作为 singles/create 的幂等锚——失败重试必须同 id，否则失败
// 窗口里每次重试给服务端留一个空会话目录，延迟落盘的初衷即失效）。
// 草稿正文住通用草稿层（draftParking，键 = 哨兵），身份字段（Agent/
// 模型/工作区）留存在本层——「未发送草稿不因刷新丢失」由两层各守一半。
// 待发 id（pendingId）只在「create 已发出、落盘未确认」的失败窗口存在。

/** 留存键（身份字段面；草稿正文住 draftParking——两层各守一半） */
const PENDING_KEY = 'agentchat.pendingSingle';

// 哨兵常量本体住 pending.ts（独立小模块，避免 conversation↔singles 值导入环）；
// 此处再导出保既有消费面（draftParking 键、测试）不变。
export { PENDING_SINGLE_ID } from './pending.ts';

/** UUIDv7（与 ac-envelope-core issue.ts 同构——前端无 node:crypto，用 getRandomValues） */
function issueLocalConversationId(): string {
  const ts = Date.now();
  const bytes = new Uint8Array(16);
  (globalThis as { crypto?: { getRandomValues(b: Uint8Array): Uint8Array } }).crypto?.getRandomValues(bytes);
  bytes[0] = Math.floor(ts / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(ts / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(ts / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(ts / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(ts / 2 ** 8) & 0xff;
  bytes[5] = ts & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

/** 草稿身份字段（未发送会话的 Agent/模型/工作区选择；正文住 draftParking）。
 *  workspaceId 三态（fresh 工作区门禁）：undefined = 尚未选择
 *  （输入锁待选）、'' = 显式选「未分组」、非空 = 挂指定工作区。 */
interface PendingMeta {
  agentId: string;
  model?: string;
  workspaceId?: string;
  /** 待发会话 id（create 发出后留存——失败重试同 id 幂等；落盘确认即清） */
  pendingId?: string;
}

/** localStorage 面（jsdom/node 缺省 undefined——全兜底；与 lastContext 同款姿势） */
interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
const lsStore: StorageLike | undefined = (globalThis as { localStorage?: StorageLike }).localStorage;

/** 会话列表上次所在的用户会话（入口策略「上一次会话」的来源）：lastContext 是
 *  全局唯一记录，会被前台落点改写成判定 / 任务会话——会话列表域需要自己的记录。写点 =
 *  selectSingleBy（用户会话才写）；存亡由消费点判（已删 / 已归档即清）。 */
const LAST_USER_SINGLE_KEY = 'agentchat.lastUserSingle';
function saveLastUserSingle(id: string): void {
  try { lsStore?.setItem(LAST_USER_SINGLE_KEY, id); } catch { /* ignore */ }
}
function loadLastUserSingle(): string | null {
  try { return lsStore?.getItem(LAST_USER_SINGLE_KEY) || null; } catch { return null; }
}
function clearLastUserSingle(): void {
  try { lsStore?.removeItem(LAST_USER_SINGLE_KEY); } catch { /* ignore */ }
}

/** 留存序列化（损坏视为无草稿）——导出供测试 */
export function savePending(meta: PendingMeta | null): void {
  try { lsStore?.setItem(PENDING_KEY, JSON.stringify(meta)); } catch { /* ignore */ }
}
export function loadPending(): PendingMeta | null {
  try {
    const raw = lsStore?.getItem(PENDING_KEY);
    if (!raw) return null;
    const e = JSON.parse(raw);
    if (e === null || typeof e !== 'object' || typeof e.agentId !== 'string') return null;
    // 存量草稿的 convOverrides 字段读侧忽略（表单即真相）
    return {
      agentId: e.agentId,
      ...(typeof e.model === 'string' && e.model !== '' ? { model: e.model } : {}),
      ...(typeof e.workspaceId === 'string' ? { workspaceId: e.workspaceId } : {}),
      ...(typeof e.pendingId === 'string' && e.pendingId !== '' ? { pendingId: e.pendingId } : {}),
    };
  } catch { return null; }
}

/** 迁移：旧幻影留存（agentchat.phantomSingles 数组）→ 单例草稿态。
 *  壳行的草稿正文键是 single:<id>——迁移进草稿层（键改哨兵），身份字段
 *  进草稿态；旧键随手清除。无迁移面（无留存/已是新形状）= 无操作。 */
function migratePhantomStore(): void {
  try {
    const raw = lsStore?.getItem('agentchat.phantomSingles');
    if (!raw) return;
    lsStore?.removeItem('agentchat.phantomSingles');
    if (loadPending() !== null) return; // 新层已有草稿：以新层为准，不覆盖
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length === 0) return;
    const first = arr[0] as Record<string, unknown> | null;
    if (first === null || typeof first !== 'object' || typeof first.agentId !== 'string') return;
    const meta: PendingMeta = {
      agentId: first.agentId,
      ...(typeof first.model === 'string' && first.model !== '' ? { model: first.model } : {}),
      ...(typeof first.workspaceId === 'string' && first.workspaceId !== '' ? { workspaceId: first.workspaceId } : {}),
    };
    savePending(meta);
    if (typeof first.id === 'string' && first.id !== '') {
      // 正文迁移：旧键 single:<id> → 哨兵键（草稿层为通用层，不 import 本件）
      try {
        const draftsRaw = lsStore?.getItem('agentchat.drafts');
        if (draftsRaw) {
          const entries: unknown = JSON.parse(draftsRaw);
          if (Array.isArray(entries)) {
            const hit = entries.find((x) => Array.isArray(x) && x[0] === 'single:' + first.id);
            if (Array.isArray(hit) && typeof hit[1] === 'string' && hit[1] !== '') {
              lsStore?.setItem('agentchat.drafts', JSON.stringify([...entries.filter((x) => !(Array.isArray(x) && x[0] === 'single:' + first.id)), ['single:' + PENDING_SINGLE_ID, hit[1]]]));
            }
          }
        }
      } catch { /* 草稿层迁移尽力而为 */ }
    }
  } catch { /* 旧留存损坏 = 视为无迁移面 */ }
}

function seen(track: SinglesTrackOpts['track'], meta: { id?: string } | undefined, removed = false): void {
  if (track && meta?.id) track(meta.id, removed);
}

/** 草稿「有实义」判定：正文非空，或已签发服务端续发 id（发送中断的续发
 *  位——须原位回来）。空正文 + 无续发 id 的残留草稿不构成「正在写」，
 *  不得劫持启动落点（落最近会话；草稿仍列在列表草稿位可继续）。 */
function hasPendingSubstance(meta: PendingMeta): boolean {
  return meta.pendingId !== undefined || takeDraft('single:' + PENDING_SINGLE_ID) !== '';
}

/** singles/list 分页参数：limit 缺席 = 全量（旧契约）；query = 服务端标题搜索 */
export interface SinglesPageParams {
  limit?: number;
  offset?: number;
  query?: string;
}

export async function fetchSingles(rpc: Pick<RpcClientFace, 'call'>, opts: SinglesTrackOpts = {}, page: SinglesPageParams = {}): Promise<{ singles: SingleSession[]; total: number; hasMore: boolean }> {
  const r = await rpc.call<{ singles?: SingleSession[]; total?: number; hasMore?: boolean }>('singles/list', page);
  for (const s of r.singles ?? []) seen(opts.track, s);
  return { singles: r.singles ?? [], total: r.total ?? (r.singles ?? []).length, hasMore: r.hasMore ?? false };
}

/** 单点读面：按 id 取单条视图（不在册 / 非 active = null） */
export async function fetchSingle(rpc: Pick<RpcClientFace, 'call'>, id: string): Promise<SingleSession | null> {
  const r = await rpc.call<{ single?: SingleSession | null }>('singles/get', { id });
  return r.single ?? null;
}

/** presence 面：全部活跃用户会话 id——分页后首屏载荷只有一页，
 *  帧路由表（knownSingles）与未读门控需要全集，单独拉（纯 id ~20KB）。 */
export async function fetchSingleIds(rpc: Pick<RpcClientFace, 'call'>): Promise<string[]> {
  const r = await rpc.call<{ ids?: string[] }>('singles/ids');
  return r.ids ?? [];
}

/** singles/search 命中片段（账本文本块——发言 / 口述 / 思考；ts = 行时刻） */
export interface SingleSearchSnippet {
  role: 'user' | 'agent';
  kind: 'message' | 'content' | 'reasoning';
  ts: number;
  snippet: string;
}
/** singles/search 单会话命中（count = 该会话命中块数；snippets 最新在前、≤3 条） */
export interface SingleSearchHit {
  single: SingleSession;
  count: number;
  snippets: SingleSearchSnippet[];
}
export interface SingleSearchResult {
  hits: SingleSearchHit[];
  /** 扫过的候选会话数 */
  scanned: number;
  /** 结果按服务端上限截断（还有更多命中未列出） */
  truncated: boolean;
  /** 调用失败（RPC 异常）——弹层就地呈现；成功时缺席 */
  error?: string;
}

/** 全文搜索：服务端扫全部用户会话的账本文本（all=true 含任务会话）——归 singles/search */
export async function fetchSingleSearch(query: string, rpc: Pick<RpcClientFace, 'call'>, opts: { all?: boolean; limit?: number } = {}): Promise<SingleSearchResult> {
  const r = await rpc.call<{ hits?: SingleSearchHit[]; scanned?: number; truncated?: boolean }>('singles/search', {
    query,
    ...(opts.all ? { all: true } : {}),
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
  });
  return { hits: r.hits ?? [], scanned: r.scanned ?? 0, truncated: r.truncated ?? false };
}

/** 首屏页大小：树按工作区分桶、首桶 + 激活桶各一页（BUCKET_PAGE_SIZE=5）
 *  可见——100 条足够覆盖首屏与近期回访；深史靠「加载更多」/ 搜索。 */
export const SINGLES_FIRST_PAGE = 100;
/** 翻页步长（「加载更多」每次追加） */
export const SINGLES_PAGE_STEP = 100;

export async function createSingle(
  payload: SingleCreatePayload,
  rpc: Pick<RpcClientFace, 'call'>,
  opts: SinglesTrackOpts = {},
): Promise<{ session: SingleSession; reused?: boolean }> {
  const r = await rpc.call<{ single?: SingleSession; reused?: boolean }>('singles/create', {
    ...(payload.id ? { id: payload.id } : {}),
    ...(payload.agentId ? { agentId: payload.agentId } : {}),
    ...(payload.model !== undefined ? { model: payload.model } : {}),
    ...(payload.title !== undefined ? { title: payload.title } : {}),
    ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
    ...(payload.reuse === true ? { reuse: true } : {}),
  });
  seen(opts.track, r.single);
  return { session: r.single as SingleSession, ...(r.reused ? { reused: r.reused } : {}) };
}

/** 更新会话设置（agentId ''=清空待选[已有消息时后端拒绝]；model null=清除覆盖；workspaceId ''=未分组） */
export async function updateSingle(
  id: string,
  payload: { agentId?: string; model?: string | Record<string, unknown> | null; title?: string; workspaceId?: string },
  rpc: Pick<RpcClientFace, 'call'>,
  opts: SinglesTrackOpts = {},
): Promise<{ session: SingleSession }> {
  const r = await rpc.call<{ single?: SingleSession }>('singles/update', {
    id,
    ...(payload.agentId !== undefined ? { agentId: payload.agentId } : {}),
    ...(payload.model !== undefined ? { model: payload.model } : {}),
    ...(payload.title !== undefined ? { title: payload.title } : {}),
    ...(payload.workspaceId !== undefined ? { workspaceId: payload.workspaceId } : {}),
  });
  seen(opts.track, r.single);
  return { session: r.single as SingleSession };
}

/** 会话分支：复制 anchorMessageId 消息（含）之前的历史为新会话；锚点缺省 = 到最新一条 */
async function forkSingle(
  id: string,
  anchorMessageId: string | undefined,
  rpc: Pick<RpcClientFace, 'call'>,
  opts: SinglesTrackOpts = {},
): Promise<{ session: SingleSession }> {
  const r = await rpc.call<{ single?: SingleSession }>('singles/fork', {
    id,
    ...(anchorMessageId ? { anchorMessageId } : {}),
  });
  seen(opts.track, r.single);
  return { session: r.single as SingleSession };
}

/** 归档（软删，消息保留）——src DELETE（无 purge）语义 */
export async function archiveSingle(id: string, rpc: Pick<RpcClientFace, 'call'>): Promise<{ session: SingleSession }> {
  const r = await rpc.call<{ single?: SingleSession }>('singles/archive', { id });
  return { session: r.single as SingleSession };
}

/** 删除（硬删：元数据 + 消息记录，不可恢复）——src DELETE?purge=1 语义 */
export async function deleteSingle(id: string, rpc: Pick<RpcClientFace, 'call'>, opts: SinglesTrackOpts = {}): Promise<{ deleted: boolean }> {
  await rpc.call('singles/delete', { id });
  opts.track?.(id, true);
  return { deleted: true };
}

// ---- 域投影服务 ----

export class SingleBoardService extends Service {
  readonly singles: Ref<SingleSession[]> = ref([]);
  readonly loaded: Ref<boolean> = ref(false);

  // ---- 单例草稿态----
  // singles = 服务端真值；pending = 未发送草稿的身份字段（可空——无草稿
  // 即 null）。草稿只在编辑面存在：不占列表行（activeSingles = 真值），
  // 经 pendingView 以哨兵 id 挂 single 视角（activeSingle 专用）。
  /** 未发送草稿身份（null = 无草稿） */
  readonly pending: Ref<PendingMeta | null> = ref(null);
  /** 草稿 → SingleSession 形状（哨兵 id——feed 分区恒空，isSingleFresh
   *  天然成立居中开场）。title 不从草稿正文派生：会话头/列表对空会话
   *  恒回落「新会话」（useConversationIdentity/titleOf 同口径）——草稿
   *  正文的舞台只在输入框本身。 */
  private pendingView(p: PendingMeta): SingleSession {
    const now = new Date().toISOString();
    return {
      id: PENDING_SINGLE_ID,
      draftEpoch: this.draftEpoch,
      agentId: p.agentId,
      ...(p.model !== undefined ? { model: p.model } : {}),
      ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
  }
  /** 全量 = 已物化真值（草稿不占行——列表只看这条） */
  readonly allSingles: ComputedRef<SingleSession[]> = computed(() => this.singles.value);
  private savePending(): void { savePending(this.pending.value); }

  /** 草稿态退役（发送成功/真值帧对账）：身份清空之外，哨兵正文位同步
   *  清键。不清的后果 = 串台：发送后 ChatInput 草稿转场 watcher
   *  会把残留 inputText 回写哨兵键（watcher flush 先于发送链 clear），
   *  下一个新会话 takeDraft 哨兵键即取到上一会话的已发正文。清键走
   *  parkDraft 空串（= 删键，两层同步）。 */
  private retireDraft(): void {
    this.pending.value = null;
    this.savePending();
    parkDraft('single:' + PENDING_SINGLE_ID, '');
  }

  /** 活跃独立会话 id（派生自 feed 活跃分区——会话上下文的唯一事实源在会话服务） */
  readonly activeSingleId: ComputedRef<string> = computed(() => this.own.sessions.feed.activeSingleId.value);
  /** 活跃会话：哨兵 → 草稿视图；否则真值行 */
  readonly activeSingle: ComputedRef<SingleSession | null> = computed(() =>
    this.activeSingleId.value === PENDING_SINGLE_ID
      ? (this.pending.value !== null ? this.pendingView(this.pending.value) : null)
      : (this.activeSingleId.value ? this.singles.value.find(s => s.id === this.activeSingleId.value) ?? null : null),
  );
  /** 列表只显示未归档（草稿不在列——未发送不占行） */
  readonly activeSingles: ComputedRef<SingleSession[]> = computed(() => this.allSingles.value.filter(s => s.status === 'active'));

  /** 构造期 ctx = 本域插件 fiber（帧订阅绑定于此——卸载即回收） */
  private readonly own: ClientContext;
  /** 草稿留存已恢复标记（一次性——refresh 重复调用不重放） */
  private pendingRestored = false;
  /** 草稿身份重建计数（空壳草稿就地按默认会话设置重建时 +1——哨兵 id 不变，
   *  ChatInput 据 draftEpoch 把组合表单重置为默认初值） */
  private draftEpoch = 0;

  constructor(ctx: Context) {
    super(ctx, 'singleBoard');
    this.own = ctx as ClientContext;
    migratePhantomStore(); // 旧幻影留存 → 单例草稿态（一次性）
    // wire singles/updated → 增量合并（mergeUpdate，零 RPC；全量 refresh 只留
    // 重连兜底与显式调用方）
    this.own.fiber.effect(() => this.own.rpc.onEvent((type, args) => {
      if (type === 'singles/updated') this.mergeUpdate(args[0] as SingleSession | undefined, args[1] as 'created' | 'updated' | 'archived' | 'removed' | undefined);
    }), 'singleBoard.wire');
    // 重连即刷：断连期间 singles/updated 帧丢失（新建/改名/归档不可见）
    // ——WS 恢复后补拉一次（feed-core/runview 同款恢复位；onOpen 可选
    // 成员，测试桩缺席时跳过）。onEpoch = 宿主换代：无条件全刷；
    // resyncRetry = restart_host 后首连撞 boot 早期窗口的失败退避重试。
    this.own.fiber.effect(() => {
      const offOpen = this.own.rpc.onOpen?.(() => {
        if (this.loaded.value) resyncRetry('singleBoard', () => this.refresh());
      }) ?? (() => {});
      const offEpoch = this.own.rpc.onEpoch?.(() => {
        resyncRetry('singleBoard', () => this.refresh());
      }) ?? (() => {});
      return () => { offOpen(); offEpoch(); };
    }, 'singleBoard.reconnect');
  }

  /** presence 同步面（帧路由 single~sid 判别——sessions 协调面） */
  private track(id: string | undefined, removed = false): void {
    if (id) this.own.sessions.trackKnownSingle(id, removed);
  }

  /** 在途共享：PrimarySidebarHost / SessionList / resync
   *  三路并发 refresh 共享同一趟 singles/list——冷启动只发一趟。 */
  private refreshFlight: Promise<void> | null = null;
  /** 分页态：singles = 已装载的前缀（最近活动降序）；hasMore =
   *  服务端还有未装载的深史；loadedCount = 已装载条数（翻页 offset 轴）。 */
  readonly hasMore: Ref<boolean> = ref(false);
  private loadedCount = 0;
  /** 翻页在途共享（「加载更多」连点 / 滚动触发只发一趟） */
  private moreFlight: Promise<boolean> | null = null;

  /** 已装载会话数（诊断 / 列表计数） */
  get loadedSingles(): number { return this.loadedCount; }

  async refresh(): Promise<void> {
    if (this.refreshFlight !== null) return this.refreshFlight;
    this.refreshFlight = this.doRefresh().finally(() => { this.refreshFlight = null; });
    return this.refreshFlight;
  }

  private async doRefresh(): Promise<void> {
    try {
      // 首屏只拉最近一页 + presence id 全集（帧路由 / 未读门控
      // 需要全集——分页载荷只有一页）。两请求并行；id 面失败不阻断列表
      //（路由闸退回词法判据，与 presence 未就绪同语义）。
      const [d, ids] = await Promise.all([
        fetchSingles(this.own.rpc, { track: (id, removed) => this.track(id, removed) }, { limit: SINGLES_FIRST_PAGE }),
        fetchSingleIds(this.own.rpc).catch(() => { this.idsLoaded = false; return [] as string[]; }),
      ]);
      for (const id of ids) this.track(id);
      this.knownIds = new Set(ids);
      this.idsLoaded = true;
      // 选中会话行不被刷新挤掉：首页前缀替换会让前缀外的当前会话
      // 行缺席——activeSingle 按已装载列表找行 → 主区空态。进面板路径
      // （enterDefault）会事后重物化，页内全量刷新 / 换代 onEpoch 直接走本
      // 刷新，用户正看的会话一点刷新就没了。旧列表有该行即并回（行值沿用，
      // 后续 singles/updated 帧照常覆盖；loadedCount 仍按服务端前缀计——翻页
      // 以 have 去重，并回行不重复）。
      const keepId = this.activeSingleId.value;
      const kept = keepId && keepId !== PENDING_SINGLE_ID && !d.singles.some((s) => s.id === keepId)
        ? this.singles.value.find((s) => s.id === keepId)
        : undefined;
      this.singles.value = kept ? [kept, ...d.singles] : d.singles;
      this.loadedCount = d.singles.length;
      this.hasMore.value = d.hasMore;
      this.loaded.value = true;
      // 草稿恢复（首启/重载）：草稿层先行（正文），草稿身份随后——hasPendingSubstance
      // 判「有实义」要读草稿层正文。
      restoreDrafts();
      if (!this.pendingRestored) {
        if (this.pending.value === null) this.pending.value = loadPending();
        this.pendingRestored = true;
      }
      // 真值接管清理：待发 id 已被服务端确认（上次 create
      // 实际成功但响应丢失/刷新抢跑）→ 草稿态退役（会话已是真值行）
      const pid = this.pending.value?.pendingId;
      if (pid !== undefined && d.singles.some(s => s.id === pid)) {
        this.retireDraft(); // 真值接管：哨兵正文位同步清键（串台防线）
      }
    } catch (err: unknown) {
      console.warn('[SingleBoard] 拉取独立会话列表失败:', (err as { message?: string }).message ?? String(err));
    }
  }

  /**
   * 翻页：按已装载条数为 offset 追加下一页（最近活动降序的前缀
   * 语义不变）。在途共享；hasMore=false 即 no-op。返回是否真的追加了条目。
   */
  async loadMore(): Promise<boolean> {
    if (this.moreFlight !== null) return this.moreFlight;
    if (!this.hasMore.value) return false;
    this.moreFlight = (async (): Promise<boolean> => {
      try {
        const d = await fetchSingles(this.own.rpc, { track: (id, removed) => this.track(id, removed) }, { limit: SINGLES_PAGE_STEP, offset: this.loadedCount });
        // 已装载前缀 + 新页：按 id 去重（翻页窗口内有新建/活动把条目挤进
        // 前缀时，服务端偏移会与之重叠——前缀语义下重复行只留一份）
        const have = new Set(this.singles.value.map((s) => s.id));
        const fresh = d.singles.filter((s) => !have.has(s.id));
        this.singles.value = [...this.singles.value, ...fresh];
        this.loadedCount += d.singles.length;
        this.hasMore.value = d.hasMore;
        return fresh.length > 0;
      } catch (err: unknown) {
        console.warn('[SingleBoard] 翻页失败:', (err as { message?: string }).message ?? String(err));
        return false;
      }
    })().finally(() => { this.moreFlight = null; });
    return this.moreFlight;
  }

  /**
   * 服务端标题搜索：分页后深史不在内存，搜索走服务端 query
   *（驻留表上的包含匹配，含账本派生标题）。结果不并入 singles（搜索态
   * 是临时视图，SessionList 消费返回值）；limit 缺席 = 命中全量。
   */
  async search(query: string): Promise<SingleSession[]> {
    const q = query.trim();
    if (q === '') return [];
    try {
      const d = await fetchSingles(this.own.rpc, {}, { query: q });
      return d.singles;
    } catch (err: unknown) {
      console.warn('[SingleBoard] 搜索会话失败:', (err as { message?: string }).message ?? String(err));
      return [];
    }
  }

  /**
   * 全文搜索（会话列表「扩展搜索」弹层，cr-2200）：服务端扫全部会话的账本文本
   *（发言 / 口述 / 思考——哪些字段算内容归服务端单源）。结果不并入 singles；
   * 失败不抛——error 随结果带回，弹层就地呈现。
   */
  async searchContent(query: string): Promise<SingleSearchResult> {
    const q = query.trim();
    if (q === '') return { hits: [], scanned: 0, truncated: false };
    try {
      return await fetchSingleSearch(q, this.own.rpc);
    } catch (err: unknown) {
      console.warn('[SingleBoard] 全文搜索失败:', (err as { message?: string }).message ?? String(err));
      return { hits: [], scanned: 0, truncated: false, error: (err as { message?: string }).message ?? String(err) };
    }
  }

  /**
   * 增量合并 singles/updated 帧：
   * 载荷 = 变更后终值 + 类别——本地 upsert，零 RPC。
   *   · created/updated/archived → 原地替换或插入（保持列表的最近活动序——
   *     新条目插到最前；lastActivity 帧不带，沿用旧条目值，created 无值
   *     回落 createdAt 语义与 list 装配一致）；
   *   · removed → 摘除；
   *   · 列表未装载（冷启动首帧先于 fetch 到达）→ 忽略（首次 refresh 会
   *     带上全量真值，避免在空列表上合并出残缺快照）。
   * presence 同步（track）随合并执行——与 fetchSingles 的 seen 钩子同面。
   */
  private mergeUpdate(meta: SingleSession | undefined, action: 'created' | 'updated' | 'archived' | 'removed' | undefined, opts: { local?: boolean } = {}): void {
    if (!meta?.id || !action) return;
    // 未装载不合并（首次全量负责）——仅对外部帧：本端 RPC 返回值是权威数据
    //（create 在冷启动路径 makeClient 等场景 board 尚未 fetch，列表合并仍须生效）
    if (!opts.local && !this.loaded.value) return;
    // 真值到达（created/updated）= 草稿态退役——待发 id 已被服务端确认
    //（物化回执/created 帧/auto-title 的 updated 帧），会话由真值行接管
    if ((action === 'created' || action === 'updated') && this.pending.value?.pendingId === meta.id) {
      this.retireDraft(); // 真值接管：哨兵正文位同步清键（串台防线）
    }
    this.track(meta.id, action === 'removed');
    const list = this.singles.value;
    const idx = list.findIndex((s) => s.id === meta.id);
    if (action === 'removed') {
      if (idx >= 0) { this.singles.value = list.filter((s) => s.id !== meta.id); this.loadedCount = Math.max(0, this.loadedCount - 1); }
      return;
    }
    // 保留旧条目的 lastActivity（帧载荷不带——标题/归档不改消息文件，旧值仍准）
    const merged: SingleSession = idx >= 0
      ? { ...meta, ...(list[idx].lastActivity ? { lastActivity: list[idx].lastActivity } : {}) }
      : meta;
    if (idx >= 0) {
      const next = [...list];
      next[idx] = merged;
      this.singles.value = next;
    } else {
      // created（或别端新建）：插到最前（列表按最近活动降序——新会话居首）；
      // 已装载前缀长度 +1（翻页 offset 轴）
      this.singles.value = [merged, ...list];
      this.loadedCount += 1;
    }
  }

  /** 默认会话设置 → 新草稿的身份初值（失效项用前回落）：默认 Agent
   *  须在名册/预设目录内、默认工作区须在工作区登记表内——对应清单未装载
   *  （冷启动窗口 / 行缺席）时不校验，照原值透传。模型覆盖的失效回落住
   *  ChatInput（池数据在彼处：dropUnreachableDraftModel）。 */
  private defaultsForDraft(): { agentId: string; model?: string; workspaceId?: string } {
    const d = loadSessionDefaults();
    const roster = this.own.roster;
    const rosterLoaded = roster.agents.value.length > 0 || roster.presets.value.length > 0;
    const wsBoard = this.own.get('workspaceBoard') as { loaded: Ref<boolean>; workspaces: Ref<Array<{ id: string }>> } | undefined;
    // '' = 未分组（有效设置值）；非空 id 须在登记表内——表未装载不校验
    const wsKnown = (id: string): boolean => id === ''
      || wsBoard === undefined
      || !wsBoard.loaded.value
      || wsBoard.workspaces.value.some((w) => w.id === id);
    return {
      agentId: !rosterLoaded
        || roster.agents.value.some((a) => a.id === d.agentId)
        || roster.presets.value.some((p) => p.id === d.agentId)
        ? (d.agentId ?? '')
        : '',
      ...(d.model ? { model: d.model } : {}),
      ...(d.workspaceId !== undefined && wsKnown(d.workspaceId) ? { workspaceId: d.workspaceId } : {}),
    };
  }

  /** 当前选中会话所属工作区（未选中 / 未挂 = undefined——落回入口缺省） */
  private workspaceIdOfSelected(): string | undefined {
    const sid = this.activeSingleId.value;
    return sid ? this.allSingles.value.find((s) => s.id === sid)?.workspaceId || undefined : undefined;
  }

  /**
   * 进入草稿位（新建会话入口）：无草稿即建（身份字段就地），
   * 有草稿 = 回到它——服务端零往返零落盘，id 延迟到首次发送签发（有实义
   * 的草稿才算：空正文、无续发 id 的空壳草稿视同无草稿，不让它挡住新建）。
   * 新草稿身份初值 = 默认会话设置（不继承上一会话的 Agent/模型/工作区）。
   * 工作区落点三级：入口
   * 显式（工作区 + 号）> 默认设置 > inheritWorkspaceOfSelected 时当前所在
   * 会话的工作区（顶部新增）；三级皆无 = 未选择（fresh 门禁）。
   * 不比较配置回到唯一草稿：草稿的 Agent/模型/工作区
   * 可随后在会话里改，按配置匹配会让「写了半截换过 Agent」的草稿漏网。
   */
  startDraft(payload: { workspaceId?: string; inheritWorkspaceOfSelected?: boolean } = {}): SingleSession {
    const existing = this.pending.value;
    let next: PendingMeta;
    if (existing !== null && hasPendingSubstance(existing)) {
      // 已有草稿 = 回到它：只有入口显式工作区重挂，身份不回填（'' / 无覆盖
      // 本是合法选择，与「尚未选择」不可区分——回填会覆盖用户的显式选择）
      next = payload.workspaceId ? { ...existing, workspaceId: payload.workspaceId } : existing;
    } else {
      if (existing !== null) this.draftEpoch++; // 空壳草稿就地重建：哨兵 id 不变，表单须随之重置
      const d = this.defaultsForDraft();
      const workspaceId = payload.workspaceId ?? d.workspaceId
        ?? (payload.inheritWorkspaceOfSelected ? this.workspaceIdOfSelected() : undefined);
      next = {
        agentId: d.agentId,
        ...(d.model ? { model: d.model } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      };
    }
    this.pending.value = next;
    this.savePending();
    const view = this.pendingView(next);
    this.selectPending();
    return view;
  }

  /**
   * 发送草稿（首条消息出门前调用——ChatInput 侧）：首次签发 id（留存作
   * 幂等锚）→ singles/create → 真值接管（草稿态清空 + 上下文重建）。
   * 会话键落盘不在此处（由 ChatInput 物化后按表单脏值一次 patch）。
   * 失败 = id 留存不动，重试同 id（create 幂等）——失败窗口不产生孤儿
   * 空会话。落盘确认后 pendingId 无用即清（整个草稿态退役）。
   */
  async dispatchDraft(): Promise<SingleSession | null> {
    const p = this.pending.value;
    if (p === null) return null;
    const id = p.pendingId ?? issueLocalConversationId();
    if (p.pendingId === undefined) {
      this.pending.value = { ...p, pendingId: id };
      this.savePending();
    }
    try {
      const session = await this.create({ id, ...(p.agentId ? { agentId: p.agentId } : {}), ...(p.workspaceId ? { workspaceId: p.workspaceId } : {}) });
      if (p.model !== undefined) await this.updateSession(id, { model: p.model }).catch(() => undefined);
      // 会话键由 ChatInput 在物化后按表单脏值一次 patch 写真实 sid（flushConvSettings）
      // 真值接管：草稿态清空 + 上下文切到真值行（feed 身份映射刷新）。
      // 串台防线：create 内 selectSingleBy 已切 activeSingleId，
      // 若下方 model 覆盖的 await 窗口让 ChatInput 转场 watcher 抢先
      // flush，残留 inputText 会被回写哨兵键（from 键此刻仍是哨兵）——
      // 本清键在收尾同步段执行，晚于任何回写，哨兵位终值恒空，下一个
      // 新会话 takeDraft 哨兵键取不到旧正文。
      this.retireDraft();
      this.selectSingleBy(session);
      return session;
    } catch (err: unknown) {
      // 失败 fail-loud：pendingId 留存（重试同 id），发送层会收到异常
      console.warn('[SingleBoard] 草稿发送失败（重试将复用会话 id）:', (err as { message?: string }).message ?? String(err));
      throw err;
    }
  }

  /** 草稿态判定（ChatInput 发送前 dispatchDraft 的判据） */
  isPending(): boolean {
    return this.pending.value !== null;
  }

  /** 激活草稿视角（哨兵 id 挂 single 视角——上下文目标 = 草稿 Agent/默认预设） */
  private selectPending(): void {
    const p = this.pending.value;
    if (p === null) return;
    this.own.sessions.chat.setSingleContext(
      PENDING_SINGLE_ID,
      p.agentId || this.own.roster.defaultPresetId.value,
      typeof p.model === 'string' && p.model ? p.model : undefined,
    );
  }

  /** 创建并立即进入会话 */
  async create(payload: SingleCreatePayload): Promise<SingleSession> {
    const d = await createSingle(payload, this.own.rpc, { track: (id, removed) => this.track(id, removed) });
    // 激活直接用 RPC 返回值，不等全量 refresh 后经列表 find（created 帧的
    // 增量合并会更新列表；省一次全量扫描 + 等待，新建不串行卡在 refresh 上）
    this.mergeUpdate(d.session, 'created', { local: true });
    this.selectSingleBy(d.session);
    return d.session;
  }

  /**
   * 激活独立会话：设置会话上下文。历史加载由 ConversationView 的 single watch 统一触发
   * （与 group 模式一致：列表只切上下文，视图层负责加载）。
   * agentId 空 = 默认预设（src 同款：空 Agent 会话路由到 __standard__，
   * 由 ac-agent-presets 物化进 agents 注册表）
   */
  selectSingle(sessionId: string): void {
    const session = this.allSingles.value.find(s => s.id === sessionId);
    if (session) {
      if (session.status !== 'archived') this.selectSingleBy(session);
      return;
    }
    // 不在已装载前缀（分页）——按 id 单点拉取后激活并并入列表
    //（外部入口：运行跟踪面板点击 / 跳转）。拉取失败 / 不在册 = 静默
    if (!this.loaded.value) return;
    void this.activateById(sessionId);
  }

  /** 单点取回的会话并入列表并激活（前缀外语义——首页前缀外的会话按需物化，
   *  主区才有可渲染行） */
  private materialize(s: SingleSession): void {
    this.mergeUpdate(s, 'updated', { local: true });
    this.selectSingleBy(s);
  }

  /** 按 id 激活（selectSingle 前缀外分支与入口策略「上一次会话」共用）：列表内直取；
   *  否则单点拉取。已归档 / 不在册 / 拉取失败 → false 不动。 */
  private async activateById(sessionId: string): Promise<boolean> {
    const local = this.allSingles.value.find((s) => s.id === sessionId);
    if (local) {
      if (local.status !== 'active') return false;
      this.selectSingleBy(local);
      return true;
    }
    try {
      const s = await fetchSingle(this.own.rpc, sessionId);
      if (s === null || s.status !== 'active') return false;
      this.materialize(s);
      return true;
    } catch { return false; }
  }

  /** 按会话对象直接激活（列表点击传 find 结果；create 传 RPC 返回值——不等列表刷新） */
  private selectSingleBy(session: SingleSession): void {
    this.own.sessions.chat.setSingleContext(
      session.id,
      session.agentId || this.own.roster.defaultPresetId.value,
      typeof session.model === 'string' && session.model ? session.model : undefined,
    );
    saveLastContext({ kind: 'single', id: session.id });
    if (isUserSingle(session)) saveLastUserSingle(session.id); // 会话列表域的「上一次会话」
  }

  /** 回到 pair 会话（不清列表数据） */
  deselectSingle(): void {
    this.own.sessions.chat.clearSingleContext();
    clearLastContextIf('single');
  }

  /**
   * 刷新恢复：上次上下文是 single 时恢复选中（会话已删/已归档则清掉过期记录）。
   * 分页：上次会话可能不在已装载首页——不在内存时经 presence id
   * 全集（refresh 并行拉的 singles/ids）判断存亡：在册即按 id 直选（会话
   * 上下文只需 id/agent——selectSingleBy 的 setSingleContext 用默认预设回落，
   * 历史由 ConversationView 拉取；列表行不在首页不影响打开），不在册才清记录。
   */
  restoreLastSingle(): string | null {
    const last = loadLastContext();
    if (last?.kind !== 'single') return null;
    // 草稿位同样可恢复（lastContext 指向哨兵 = 上次刷新前正在编辑未发送）。
    // 空正文草稿不抢位（残留空草稿会把启动落点
    // 永久劫持到空白会话——「正在写」的事实以正文/续发 id 为准）
    if (last.id === PENDING_SINGLE_ID) {
      if (this.pending.value !== null && hasPendingSubstance(this.pending.value)) {
        this.selectPending();
        return last.id;
      }
      clearLastContextIf('single');
      return null;
    }
    const session = this.allSingles.value.find(s => s.id === last.id);
    if (session) {
      if (session.status !== 'active') {
        clearLastContextIf('single');
        return null;
      }
      this.selectSingleBy(session);
      return last.id;
    }
    // 不在已装载页：presence 全集说了算（ids 拉取失败 = 空集 → 保守不清记录，
    // 不选中，沿既有「未恢复」路径——下次刷新再试）
    if (this.knownIds.has(last.id)) {
      this.own.sessions.chat.setSingleContext(last.id, this.own.roster.defaultPresetId.value);
      return last.id;
    }
    if (this.idsLoaded) clearLastContextIf('single');
    return null;
  }

  /** 测试钩子：外部帧合并入口（private mergeUpdate 的用例面） */
  mergeUpdateForTest(meta: SingleSession, action: 'created' | 'updated' | 'archived' | 'removed'): void {
    this.mergeUpdate(meta, action);
  }

  /** presence id 全集（restoreLastSingle 的存亡判据；idsLoaded = 本次
   *  refresh 成功拿到 id 面——失败时不清 lastContext 记录） */
  private knownIds = new Set<string>();
  private idsLoaded = false;

  /**
   * 启动进入 single 会话（首启体验：开箱即会话页）。三级回落：
   *   ① lastContext 有 single 记录 → 恢复上次选中（restoreLastSingle 原语义）；
   *   ② 无任何上下文记录（首次启动）→ 选中最近活跃的独立会话；
   *   ③ 列表为空 → 草稿位开局（延迟落盘；身份初值取默认会话设置）。
   * lastContext 有 agent/group 记录（上次不在独立会话）→ 不动，沿用户
   * 上次所在的上下文恢复。草稿优先于最近会话（未发送的草稿比「上次的
   * 对话」更要紧——用户刷新前正在写的那个会话应原位回来）。
   * ②「最近活跃」在已装载首页（最近活动降序前缀）上取——首页
   * 第一条即全局最近，与全量语义等价。
   * 每个 board 实例只跑一次：壳 PrimarySidebarHost 随主栏收起 / 展开
   * 重挂载会再调——重跑时刷新已把前缀外的上次会话挤掉（任务 / 判定会话不在用户
   * 清单，restoreLastSingle 判存亡即清记录），恢复链会把用户顶到「最近会话」。
   */
  private defaultOpened = false;
  async openDefaultSingle(): Promise<string | null> {
    if (this.defaultOpened) return null;
    this.defaultOpened = true;
    const restored = this.restoreLastSingle();
    if (restored) return restored;
    if (loadLastContext()) return null; // 上次在 agent/group：尊重既有恢复链
    return this.landDefault();
  }

  /** 启动缺省落点三级回落（无上下文记录可恢复时）：实义草稿 → 最近会话 → 新草稿
   *  （仅启动恢复链 openDefaultSingle——进面板的落点序是另一套，见 landListDefault） */
  private landDefault(): string {
    if (this.pending.value !== null && hasPendingSubstance(this.pending.value)) {
      this.selectPending();
      return PENDING_SINGLE_ID;
    }
    const recent = this.activeSingles.value.at(0);
    if (recent) {
      this.selectSingleBy(recent);
      return recent.id;
    }
    // 列表为空 → 草稿位开局（身份取默认会话设置，发送时以草稿为准）
    return this.startDraft().id;
  }

  /** 当前上下文会话的真值（入口策略判归属用）：列表内直取；前缀外行缺席（refresh
   *  重建首页前缀把会话挤掉）→ 单点拉取——不激活，只读身份 */
  private async fetchActive(): Promise<SingleSession | null> {
    const id = this.activeSingleId.value;
    if (!id) return null;
    if (id === PENDING_SINGLE_ID) return this.pending.value !== null ? this.pendingView(this.pending.value) : null;
    const local = this.allSingles.value.find((s) => s.id === id);
    if (local) return local;
    try { return await fetchSingle(this.own.rpc, id); } catch { return null; }
  }

  /** 会话列表落点（fresh 或上一次会话）：实义草稿（正在写的 fresh）
   *  → 上一次所在的用户会话（域内记录；已删 / 已归档即清记录）→ 新草稿。与启动链
   *  landDefault 的差别：不落「最近会话」——进面板要么回到用户上次所在，要么 fresh。 */
  private async landListDefault(): Promise<string> {
    if (this.pending.value !== null && hasPendingSubstance(this.pending.value)) {
      this.selectPending();
      return PENDING_SINGLE_ID;
    }
    const last = loadLastUserSingle();
    if (last !== null) {
      if (await this.activateById(last)) return last;
      clearLastUserSingle();
    }
    return this.startDraft().id;
  }

  /** 面板入口策略（壳 meta.enter 契约）：进会话列表面板 → 主区落会话列表域。
   *  域归属按会话身份（isUserSingle）：判定 / 任务会话属前台域——从前台切到
   *  会话列表不算「已在本域」，不得停在判定会话。① 已在用户会话（含草稿位）→ 不动
   *  （行缺席则并入列表重物化，主区空态即修复）；② 否则落 landListDefault，不让位
   *  agent/group 恢复链（进面板是用户明确要会话域）——落点经 selectSingleBy /
   *  selectPending 写 lastContext=single，迟到的 agent/group 恢复链读到非本域记录
   *  即不抢位。落前清 Agent / 群选中（互斥——与 SessionList 点击同口径）。先等
   *  列表刷新落定（共享在途航班——壳 singles-boot / 列表挂载补拉同一趟）。 */
  async enterDefault(): Promise<string | null> {
    await this.refresh();
    const current = await this.fetchActive();
    if (current !== null && isUserSingle(current)) {
      if (this.activeSingle.value === null) this.materialize(current);
      return current.id;
    }
    this.own.roster.clearSelection();
    this.own.get('groups')?.deselectGroup();
    return this.landListDefault();
  }

  /**
   * 更新会话设置（输入栏内联调整：换 Agent（''=清空待选；已有消息时后端 409 禁改）/
   * 换模型覆盖（null=清除）/ 挂工作区（''=移入未分组）/ 重命名（title））。
   * 换 Agent 时同步刷新会话上下文（feed 消息身份映射 + 后续投递目标）。
   */
  async updateSession(sessionId: string, payload: SingleUpdatePayload): Promise<SingleSession | null> {
    // 草稿态：设置本地生效（agentId/model/workspaceId 记入草稿身份），
    // 发送时随创建落盘——服务端此刻还没有这个会话
    if (sessionId === PENDING_SINGLE_ID && this.pending.value !== null) {
      const prev = this.pending.value;
      const next: PendingMeta = {
        ...prev,
        ...(payload.agentId !== undefined ? { agentId: payload.agentId } : {}),
        ...(payload.model !== undefined ? { model: payload.model === null || typeof payload.model !== 'string' ? undefined : payload.model } : {}),
        ...(payload.workspaceId !== undefined ? { workspaceId: payload.workspaceId } : {}),
      };
      this.pending.value = next;
      this.savePending();
      if (payload.agentId !== undefined || payload.model !== undefined) {
        this.own.sessions.chat.setSingleContext(PENDING_SINGLE_ID, next.agentId || this.own.roster.defaultPresetId.value,
          typeof next.model === 'string' && next.model ? next.model : undefined);
      }
      return this.pendingView(next);
    }
    const d = await updateSingle(sessionId, payload, this.own.rpc, { track: (id, removed) => this.track(id, removed) });
    // 帧增量合并（updated 帧同值到达时幂等）；上下文重建直接用服务端回显值，
    // 不等全量 refresh 后 find（同 create）
    this.mergeUpdate(d.session, 'updated', { local: true });
    if ((payload.agentId !== undefined || payload.model !== undefined) && this.activeSingleId.value === sessionId) {
      const model = typeof d.session.model === 'string' && d.session.model ? d.session.model : undefined;
      this.own.sessions.chat.setSingleContext(sessionId, d.session.agentId || this.own.roster.defaultPresetId.value, model);
    }
    return d.session;
  }

  /**
   * 会话分支：复制 anchorMessageId 消息（含）之前的历史为新会话并立即
   * 进入。元数据（Agent/模型/工作区/标题）由后端继承；空锚点 = 全量
   * 复制。失败返回 null（调用方自行提示，分支按钮层已挡无效锚点）。
   */
  async fork(sessionId: string, anchorMessageId?: string): Promise<SingleSession | null> {
    try {
      const d = await forkSingle(sessionId, anchorMessageId, this.own.rpc, { track: (id, removed) => this.track(id, removed) });
      // 增量合并 + 返回值直激活（created 帧会带同值再合并一次——幂等无害）
      this.mergeUpdate(d.session, 'created', { local: true });
      this.selectSingleBy(d.session);
      return d.session;
    } catch (err: unknown) {
      console.warn('[SingleBoard] 会话分支失败:', (err as { message?: string }).message ?? String(err));
      return null;
    }
  }

  /** 归档（软删）：若正打开则先退出。草稿位 = 本地清除（服务端无此会话） */
  async archive(sessionId: string): Promise<void> {
    if (sessionId === PENDING_SINGLE_ID) {
      this.discardDraft();
      return;
    }
    const d = await archiveSingle(sessionId, this.own.rpc);
    if (this.activeSingleId.value === sessionId) this.deselectSingle();
    // 增量合并（archived 帧同值幂等）——服务端回显 status 终值
    this.mergeUpdate(d.session, 'archived', { local: true });
  }

  /** 删除（硬删：元数据+消息）：若正打开则先退出。草稿位 = 本地清除（服务端无此会话） */
  async remove(sessionId: string): Promise<void> {
    if (sessionId === PENDING_SINGLE_ID) {
      this.discardDraft();
      return;
    }
    await deleteSingle(sessionId, this.own.rpc, { track: (id, removed) => this.track(id, removed) });
    if (this.activeSingleId.value === sessionId) this.deselectSingle();
    // 本地摘除（removed 帧同值幂等）——立即从列表消失
    this.mergeUpdate({ id: sessionId } as SingleSession, 'removed', { local: true });
  }

  /** 丢弃草稿（归档/删除入口对草稿位的语义）：身份清空 + 草稿正文清位 +
   *  退出草稿视角。清正文经草稿层通用写口（parkDraft 空串 = 删键）。 */
  discardDraft(): void {
    this.pending.value = null;
    this.savePending();
    parkDraft('single:' + PENDING_SINGLE_ID, '');
    if (this.activeSingleId.value === PENDING_SINGLE_ID) this.deselectSingle();
  }

  /** 列表展示标题（经 agents 名册解析（含预设目录）；空 = 默认预设）。
   *  空会话（lastActivity 缺席——isSingleFresh 同源口径）恒「新会话」：
   *  切换预设 agentId 从空变非空不改变回落形状（空会话标题不因选了预设
   *  跳成「Agent · 创建时间」）。有消息无标题回落 = Agent 名（与 identity
   *  头部同形状——回落窗口只在 auto-title 未落盘的片刻，创建时间无信息量）。 */
  titleOf(s: SingleSession, agentName: (id: string) => string): string {
    if (!s.lastActivity || !s.agentId) return s.title || '新会话';
    return s.title || agentName(s.agentId);
  }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** singles 域投影（ac-client-ui-singles client 半边提供）：独立会话列表/激活态 + 上下文协调 */
    singleBoard: SingleBoardService;
  }
}

/** singles 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const singlesClientPlugin = clientPlugin({
  name: 'ac-client-ui-singles.client',
  inject: ['rpc', 'sessions', 'roster', 'slots'],
  async apply(ctx: ClientContext) {
    await ctx.plugin(SingleBoardService);
    // sessions 会话列表面板（primary-sidebar:domain 选举席贡献——壳
    // PrimarySidebarHost 按 ui.primaryPanel × meta.panel 选举；meta.enter =
    // 入口策略：进面板落独立会话，落点逻辑住 SingleBoardService.enterDefault）
    ctx.slots.inject('primary-sidebar:domain', () =>
      ctx.slots.register('primary-sidebar:domain', {
        id: 'webui-domain-singles.panel',
        component: defineAsyncComponent(() => import('./SessionListHost.vue')),
        meta: {
          panel: 'sessions',
          enter: () => ctx.get('singleBoard')?.enterDefault(),
        } satisfies PrimaryPanelMeta,
      }),
    );
    // single 视角出厂贡献（视角 = 跨包引用 ConversationView 内核 + 域 props；
    // 行卸载 → 独立会话视角消失，talk 回落）。经 slots.inject 声明存活期效应
    // 落位（在场即注册/缺席即等待/塌缩或卸载即回收）。
    // active/props 一律 ctx.get('singleBoard') 可选探测——直接属性访问在本件
    // ctx 会抛 "cannot get property without inject"（同 ui-group 坑；talk def 姿势为正解）。
    ctx.slots.inject('main:perspective', () =>
      ctx.slots.register('main:perspective', {
        id: 'single',
        component: ConversationView,
        order: 40,
        meta: {
          def: {
            id: 'single', label: '独立会话', icon: 'edit-3', order: 40,
            active: () => !!ctx.get('singleBoard')?.activeSingleId.value,
            component: ConversationView,
            props: () => ({ group: null, single: ctx.get('singleBoard')?.activeSingle.value ?? null }),
          },
        },
      }),
    );
    // 会话头独立会话动作族（conversation:header-widget 贡献 order 30——
    // single 形态更多菜单（重命名 / 归档独立会话，确认弹窗随件））
    ctx.slots.inject('conversation:header-widget', () =>
      ctx.slots.register('conversation:header-widget', {
        id: 'single-actions',
        component: defineAsyncComponent(() => import('./SingleHeaderActions.vue')),
        order: 30,
      }),
    );
    // 窄屏溢出菜单项（conversation:header-menu 数据席——与 header-widget
    // 同一份 owner 上下文按形态自 gate〔single + 会话在场〕；onClick 经
    // headerActionsBus 转交挂载中的 SingleHeaderActions 执行〔重命名 / 归档
    // 确认弹窗住那里〕。效应须返回撤销函数——inject 效应「已执行」的判据是
    // 返回值（ac-client-runtime slots.ts runInjectEffects），空返回会被
    // seats-audit 记作挂起）
    ctx.slots.inject('conversation:header-menu', () => {
      const offs = [
        ctx.slots.register('conversation:header-menu', {
          id: 'single-rename',
          order: 30,
          meta: {
            def: (data: unknown) => {
              const d = data as HeaderWidgetOwnerData;
              return d.form === 'single' && d.single
                ? { id: 'single-rename', label: '重命名会话', icon: 'pencil', onClick: () => requestSingleHeaderAction('rename') }
                : null;
            },
          },
        }),
        ctx.slots.register('conversation:header-menu', {
          id: 'single-archive',
          order: 31,
          meta: {
            def: (data: unknown) => {
              const d = data as HeaderWidgetOwnerData;
              return d.form === 'single' && d.single
                ? { id: 'single-archive', label: '归档独立会话', icon: 'file-archive', onClick: () => requestSingleHeaderAction('archive') }
                : null;
            },
          },
        }),
      ];
      return () => { for (const off of offs) off(); };
    });
  },
});

// boot graph 装载契约（webui/src/runtime/bootGraph.ts loadEntry 只认
// mod.default 的 apply）——本件是行 client 半边入口，default 出口不是
// 冗余别名而是装载面本体：全仓「零消费」grep 扫不到动态 import 面，
// 删了 default 出口会让 ui-singles 整行被装载器静默跳过。
// 跨行一致性由 webui/tests/row-client-default-export.test.ts 锁定。
export default singlesClientPlugin;
