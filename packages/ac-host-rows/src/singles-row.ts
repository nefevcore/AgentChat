// ============================================================
// singles-row.ts —— 宿主独立会话行
//
// owns：meta/sessions/<sid>.json（元数据：agentId / title / workspaceId /
// status / 时间戳——数据分层第二层，本行单写）
// + meta/sessions/.singles-registry.json（清单注册表：整表视图驻留内存，
// 写点同步维护，list 热路径零读）。
// 消息流 = agent 域账本 + user 域收信账本——终稿层经 ac-ledger
// projectUserReplay 读时投影，本行不触碰消息文件；模型覆盖归 conv-settings
// 行（单源，不落 session.json）。
//
// RPC 面与主线 ac-web-api 同形（前端零改动）：
//   singles/list | create | update | fork | archive | delete
// 事件：singles/updated —— 帧 args = [session, 'created'|'updated'|'archived'|'removed']
//（前端 singleBoard 增量合并的单源；断连重连走 list 兜底）。
//
// 存量兼容：只有 messages.jsonl 无 session.json 的会话，视图按账本派生
//（agentId = 首条对端行、title = 首条**用户**行截断、时间 = 目录 mtime），
// 首次 update 时才落 session.json（纯增量，不迁移）。
//
// 标题生成面：LLM 概括只住壳（llm 行在壳树）而 session.json 写权
// 在本行——壳侧 auto-title 行经信封（title-request）上报标题，本行
// write-if-absent 落盘 + singles/updated 广播。派生面仍是兜底：存量会话、
// 非用户会话（agent↔agent / 机制触发）与生成失败线都走它。
// 正本：docs/platform/dispatch-session-contract.md（会话登记契约）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Plugin, Context } from '@agentchat/cordis';
import { issueConversationId, validateTitleRequestPayload, type TitleRequestPayload } from 'ac-envelope-core';
import { conversationDirs, forkConversation, isSingleSessionId, metaSessionsDir, projectUserReplay, searchLedgerText, sessionDir, sessionRostersOf, userMetaFile, type LedgerTextHit } from 'ac-ledger';
import { isReceptionSessionOrigin, readAgentConfig } from 'ac-agents-core';
import { SnapshotStore, SNAPSHOT_MAX_AGE_DAYS } from 'ac-file-snapshots/src/store.ts';
import { renameWithRetry } from 'ac-plugin-core';
import { DATE_SNAPSHOT_PREFIX, TITLE_MAX_LEN, fallbackTitle } from 'ac-core-utils';
import { dropConversationSidecars } from './conversation-cascade.ts';
import type { GcCollector, GcSweepResult } from 'ac-gc';
import { SESSION_GC_COLLECTOR, sessionGcDue, sessionGcSettingsOf } from './session-gc.ts';
import type { HostServiceDesk } from './service-desk.ts';

export interface SinglesHostRowOptions {
  dataRoot: string;
  /** 宿主服务台（壳侧命名行 title.set 服务帧受理；缺省 = 只走派生标题） */
  desk?: HostServiceDesk;
}

/**
 * 会话元数据（session.json 形态——模型覆盖不在此，见 conv-settings）。
 *
 * uuid 会话三态同形（user 开的 singles / user 发起者任务 / Agent 发起者
 * 任务），形状分不出谁开的——答案在元信息：
 *   · origin：谁发起（'user' / 'agent:<id>'）——清单分向的登记面（singles
 *     列表缺省只列用户会话；任务视图列 origin=agent）。缺席（存量 / 子 Agent
 *     会话无 meta）按账本头名册解析（originOf）；
 *   · participants：会话参与者（发起方 + 服务方）——服务方视角按
 *     「participants 含本 Agent ∧ origin.agent ≠ 本 Agent」分列；
 *   · system：per-session system 覆写（target 形态不铸身份，故无身份可写——
 *     覆写落会话元信息，run 装配时替换 CALLER 前缀，PERSONA 段静音）。
 *     user 路径不写。
 *   · channel：经哪条通道、代表哪个远程用户开立（'<channelId>@<openid>'，
 *     见契约正本）——仅通道分派（inbound dispatch new）登记；缺席 = 非通道来源。
 */
export interface SingleMeta {
  id: string;
  agentId?: string;
  title?: string;
  workspaceId?: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  /** 发起方（'user' = 用户在界面上开的；'agent:<id>' = Agent 开的任务会话） */
  origin?: 'user' | `agent:${string}`;
  /** 会话参与者（发起方 + 服务方） */
  participants?: string[];
  /** per-session system 覆写（仅 session.register 落——target 形态专用） */
  system?: string;
  /** 发起会话键（任务会话由哪个会话的 subagent 调用派出——子 Agent
   *  清单「按发起会话过滤」的依据；仅 session.register 落，缺席 = 存量 / 非
   *  Agent 发起 / 直调） */
  originConversation?: string;
  /** 经哪条通道、代表哪个远程用户开立（契约）：'<channelId>@<openid>'；
   *  无用户身份的事件源只给 channelId。仅 session.register 落，缺席 = 非通道来源 */
  channel?: string;
}

/** 对外视图（前端 SingleSession 形状） */
export interface SingleView {
  id: string;
  agentId: string;
  model?: string;
  title?: string;
  workspaceId?: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  lastActivity?: string;
  /** 发起方（RPC 读面自注册表条目的分向词并入——'user' = 用户开的会话 /
   *  'agent:<id>' = Agent 或通道开的任务 / 判定会话；前端据此区分「我」与「介入」
   *  气泡、输入上下文 chip。缺席 = 存量，按用户会话呈现）。词形
   *  agent:inbound-<key> = 前台判定会话（ac-agents-core isReceptionSessionOrigin） */
  origin?: string;
}

/** 会话设置窄接口（ctx.convSettings——宿主 conv-settings 行提供；行缺席 = 无覆盖语义） */
interface ConvSettingsFace {
  get(conversationId: string): Record<string, string>;
  set(conversationId: string, patch: Record<string, string | null | undefined>): Record<string, string>;
}

/** 索引行窄接口（ctx.sessionIndex 结构子集——ac-session-index 行提供；
 *  可选依赖（use-time 软取）：行摘除时 list 回落逐条目 stat 复验，慢但同构） */
interface SessionIndexFace {
  /** messages.jsonl 账面（与 ledgerFingerprint 同公式——零盘 IO） */
  messagesCatalog(): Array<{ conv: string; size: number; mtimeMs: number }>;
}

/** GC 底座注册面窄接口（ac-gc ctx.gc——可选依赖，scoped inject 内取；行缺席 = 不回收） */
interface GcRegisterFace {
  register(collector: GcCollector): () => void;
}

interface WebFace {
  registerRpc(method: string, handler: (params: unknown) => unknown): void;
  broadcast(type: string, data?: unknown): void;
}




// singles 键词法锁判词住 ac-ledger/user.ts isSingleSessionId（壳侧 auto-title
// 行同源共用）。
function assertSingleId(id: string): void {
  if (!isSingleSessionId(id)) {
    throw new Error('会话 id "' + id + '" 非法（须 uuid 形独立会话键）');
  }
}

function readMeta(dataRoot: string, id: string): SingleMeta | null {
  let m: Partial<SingleMeta> | null = null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(userMetaFile(dataRoot, id), 'utf-8'));
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) m = raw as Partial<SingleMeta>;
  } catch { /* 缺席/损坏 = null */ }
  if (m === null) return null;
  return {
    id,
    ...(typeof m.agentId === 'string' ? { agentId: m.agentId } : {}),
    ...(typeof m.title === 'string' ? { title: m.title } : {}),
    ...(typeof m.workspaceId === 'string' ? { workspaceId: m.workspaceId } : {}),
    status: m.status === 'archived' ? 'archived' : 'active',
    createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date(0).toISOString(),
    updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt : new Date(0).toISOString(),
    // 登记面字段窄化（非空串 / 非法词形一律视同缺席，不抛）
    ...(typeof m.origin === 'string' && (m.origin === 'user' || m.origin.startsWith('agent:')) ? { origin: m.origin as SingleMeta['origin'] } : {}),
    ...(Array.isArray(m.participants) && m.participants.every((p) => typeof p === 'string') ? { participants: m.participants as string[] } : {}),
    ...(typeof m.system === 'string' && m.system !== '' ? { system: m.system } : {}),
    ...(typeof m.channel === 'string' && m.channel !== '' ? { channel: m.channel } : {}),
    ...(typeof m.originConversation === 'string' && m.originConversation !== '' ? { originConversation: m.originConversation } : {}),
  };
}


function writeMeta(dataRoot: string, meta: SingleMeta): void {
  // 会话身份只落 meta/sessions/（清单身份源；消息流在 agent 域，本行不写
  // viewer 目录）——元数据本体落第二层。
  const file = userMetaFile(dataRoot, meta.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
  renameWithRetry(tmp, file); // Windows 瞬时占用（EPERM）有界重试——裸 rename 吞错丢写
}

/** 登记面身份字段（origin 分向 / participants / system 覆写 / channel）——meta
 *  重建时随既有档带上（title.set / update / archive 同源；view 不携带它们，
 *  重建只看 view 会顺手丢掉——丢身份字段即任务会话被当成用户会话进用户清单，
 *  丢 channel 丢通道权限入口） */
function identityFieldsOf(meta: SingleMeta | null): Pick<SingleMeta, 'origin' | 'participants' | 'system' | 'channel' | 'originConversation'> {
  return {
    ...(meta?.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta?.participants !== undefined ? { participants: meta.participants } : {}),
    ...(meta?.system !== undefined ? { system: meta.system } : {}),
    ...(meta?.channel !== undefined ? { channel: meta.channel } : {}),
    ...(meta?.originConversation !== undefined ? { originConversation: meta.originConversation } : {}),
  };
}

/** 账本摘要派生值（无 session.json 的存量会话按行派生——agentId / title / 末行时刻 / 行数） */
interface LedgerSummary {
  agentId?: string; title?: string; lastActivity?: string; count: number;
}

// 清单注册表：list 载荷整表驻留内存——装载时盘对账重建一次（唯一全量读），
// 此后 list 热路径 = 直吐 + 每条目 1 次 stat 指纹复验（失配/stale 条目才读
// 账本重算）。全部写点同步维护条目 + 落盘；账本追加经 ledger/viewer-appended
// 事件标记条目 stale（写者通知面 = UserStub send/receive + web-api 读前派生/
// 账本管理面——宿主单进程全覆盖），装载对账保留为跨进程写兜底。
// 防线：正确性永不依赖注册表内容——条目形状逐项窄化校验，损坏/漂移即整表
// 重建覆写；写点维护恒先写 session.json 真值、再同步注册表（读路径探测差异
// 亦回源重算——缓存自愈，无双源漂移窗口）。


function registryFileOf(dataRoot: string): string {
  return path.join(metaSessionsDir(dataRoot), '.singles-registry.json');
}

interface RegistryEntry {
  /** messages.jsonl 指纹（装载对账/写点维护——事件通知后按 stale 惰性重算取新值） */
  size: number;
  mtimeMs: number;
  /** session.json 指纹（装载复验——手工改元数据/外部写后该条目回源重算） */
  metaMtimeMs: number;
  /** 账本有追加事件未重算（ledger/viewer-appended 标记，list 时该条目回源） */
  stale?: boolean;
  /** count>0 时的账本摘要（派生 title/agentId/lastActivity——session.json 缺席时兜底） */
  summary: LedgerSummary;
  /** 装载对账时的完整视图（写点维护后的现状——list 直吐） */
  view: SingleView | null;
  /** 发起方分向判据（驻留条目——list 分向过滤零盘读；与视图同生命周期
   *  〔buildEntry / 写点维护〕）。解析单源 originOf：meta 显式 origin 优先，
   *  缺席按账本头名册；v2 表「缺席一律 user」的条目装载时一次性重判
   *  （REGISTRY_VERSION 升代）。 */
  origin?: SingleMeta['origin'];
}
/** 注册表形态版本：3 = origin 按账本名册解析（2 及以下的表装载时重判后升代） */
const REGISTRY_VERSION = 3;
interface RegistryFile { version: typeof REGISTRY_VERSION; entries: Record<string, RegistryEntry> }

// 条目窄化（shape 损坏条目整表丢弃重建——正确性不依赖缓存内容）
function validEntry(e: unknown): e is RegistryEntry {
  if (typeof e !== 'object' || e === null) return false;
  const { size, mtimeMs, metaMtimeMs, summary } = e as Record<string, unknown>;
  return typeof size === 'number' && typeof mtimeMs === 'number' && typeof metaMtimeMs === 'number'
    && typeof summary === 'object' && summary !== null && typeof (summary as { count?: unknown }).count === 'number'
    && ('view' in e);
}

function writeRegistry(dataRoot: string, entries: Map<string, RegistryEntry>): void {
  fs.mkdirSync(metaSessionsDir(dataRoot), { recursive: true });
  const file = registryFileOf(dataRoot);
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: REGISTRY_VERSION, entries: Object.fromEntries(entries) } satisfies RegistryFile), 'utf-8');
  renameWithRetry(tmp, file); // Defender/索引器瞬时占用致 EPERM rename——裸 rename 抛穿写链
}

/** 元数据指纹（装载复验）：meta 文件 mtime——外部手改都会被看见。 */
function metaMtimeOf(dataRoot: string, id: string): number {
  try { return fs.statSync(userMetaFile(dataRoot, id)).mtimeMs; } catch { return 0; }
}

/** 视图并入分向词（条目驻留 origin 是注册表事实源——视图本体不落它，
 *  读时并入；user 会话同样带 'user' / 存量缺席） */
function withOrigin(e: RegistryEntry): SingleView {
  return e.origin === undefined ? e.view! : { ...e.view!, origin: e.origin };
}

/** 单会话条目回源重建（盘真值 → 视图 + 摘要指纹；null = 盘上已无此会话） */
function buildEntry(dataRoot: string, id: string, conv: ConvSettingsFace | undefined): RegistryEntry | null {
  const ledgerSt = ledgerFingerprint(dataRoot, id);
  const summary = ledgerSt === null ? { count: 0 } : computeLedgerSummary(dataRoot, id);
  const meta = readMeta(dataRoot, id);
  const view = viewOf(dataRoot, id, conv, summary, meta);
  if (view === null) return null; // meta 与账本双空 = 不是会话
  return {
    size: ledgerSt?.size ?? 0,
    mtimeMs: ledgerSt?.mtimeMs ?? 0,
    metaMtimeMs: metaMtimeOf(dataRoot, id),
    summary,
    view,
    origin: originOf(dataRoot, id, meta),
  };
}

/**
 * 发起方分向判据（单源——listIds / 未读轴 / 面板跳转同问「这是不是用户的
 * 会话」）。uuid 键三态同形（用户 singles / 子 Agent 任务 / Agent 间任务），
 * 不能按「meta 缺 origin 即 user」判——那会把后两者并进用户会话列表。
 * 判据：meta 显式 origin 优先（登记面 session.register / singles 写点）；
 * 缺席（存量）按账本头名册——含 user = 用户会话，否则发起方 = 名册中非本域
 * 一端（子 Agent 的父 / 任务发起方）；无账本（meta 先行的空会话）= user。
 */
function originOf(dataRoot: string, id: string, meta: SingleMeta | null): NonNullable<SingleMeta['origin']> {
  if (meta?.origin !== undefined) return meta.origin;
  const rosters = sessionRostersOf(dataRoot, id);
  if (rosters === null) return 'user';
  if (rosters.some((r) => r.participants.includes('user'))) return 'user';
  const first = rosters[0]!;
  return `agent:${first.participants.find((p) => p !== '' && p !== first.domain) ?? first.domain}`;
}

/** 冷对账：目录 id 集 × 注册表条目集 → 差异逐 id 回源重建（装载期唯一全量读） */
function reconcile(dataRoot: string, conv: () => ConvSettingsFace | undefined, diskIds: string[], entries: Map<string, RegistryEntry>): void {
  for (const id of diskIds) {
    if (entries.has(id)) continue;
    const e = buildEntry(dataRoot, id, conv());
    if (e !== null) entries.set(id, e);
  }
  for (const id of [...entries.keys()]) {
    if (!diskIds.includes(id)) entries.delete(id);
  }
}

/** 注册表装载：盘上文件读入（损坏 = 空表）→ 留存条目 meta 指纹复验（session.json
 *  被外部改 → 该条目回源重算）→ 与目录对账（新目录补建/已删目录摘除）→ 落盘一次。
 *  conv-settings 文件级外部改不在此复验——运行期写点已由 conv-settings/updated
 *  订阅维护，装载信任条目（成本折衷：每条目省一次 conv.get 的文件读）。 */
function loadRegistry(dataRoot: string, conv: () => ConvSettingsFace | undefined): Map<string, RegistryEntry> {
  let entries = new Map<string, RegistryEntry>();
  let legacyOrigin = false;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(registryFileOf(dataRoot), 'utf-8'));
    if (typeof raw === 'object' && raw !== null) {
      const { version, entries: fileEntries } = raw as Record<string, unknown>;
      // v2 表照收（形状同构）：其 origin 是「缺席一律 user」的旧判据——留存
      // 条目下方按账本名册一次性重判，落盘即升 v3
      if ((version === 2 || version === REGISTRY_VERSION) && typeof fileEntries === 'object' && fileEntries !== null) {
        legacyOrigin = version !== REGISTRY_VERSION;
        for (const [id, e] of Object.entries(fileEntries)) {
          if (validEntry(e)) entries.set(id, e);
        }
      }
    }
  } catch { /* 缺席/损坏 = 空表重建 */ }
  const diskIds = listIds(dataRoot);
  // 留存条目 meta 指纹复验：session.json 手工改/外部写（mtime 变）→ 回源重算
  for (const id of [...entries.keys()]) {
    const e = entries.get(id)!;
    if (e.metaMtimeMs !== metaMtimeOf(dataRoot, id)) {
      const rebuilt = buildEntry(dataRoot, id, conv());
      if (rebuilt === null) entries.delete(id);
      else entries.set(id, rebuilt);
    } else if (legacyOrigin || e.origin === undefined) {
      // 视图已复验一致，只重判分向（meta 读 + 账本头行读，不回源重建摘要）：
      // v2 表 origin 不可信；v3 表 origin 缺席只出现在旧形态
      entries.set(id, { ...e, origin: originOf(dataRoot, id, readMeta(dataRoot, id)) });
    }
  }
  reconcile(dataRoot, conv, diskIds, entries);
  writeRegistry(dataRoot, entries);
  return entries;
}

/** 账本指纹（agent 域 messages.jsonl 聚合——size 求和、mtime 取
 *  最大）。null = 无账本。 */
function ledgerFingerprint(dataRoot: string, id: string): { size: number; mtimeMs: number } | null {
  let size = 0;
  let mtimeMs = 0;
  let any = false;
  try {
    for (const dir of conversationDirs(dataRoot, id, { includeJournalOnly: true })) {
      try {
        const st = fs.statSync(path.join(dir, 'messages.jsonl'));
        size += st.size;
        mtimeMs = Math.max(mtimeMs, st.mtimeMs);
        any = true;
      } catch { /* 该域无 messages 文件 */ }
    }
  } catch {
    return null; // 非法 id 等
  }
  return any ? { size, mtimeMs } : null;
}

function computeLedgerSummary(dataRoot: string, id: string): LedgerSummary {
  // 终稿层读时投影（agent 域账本——viewer 不物化）
  const rows = projectUserReplay(dataRoot, id);
  let agentId: string | undefined;
  // 标题候选两档：用户自己的首条发言（正解）> 任意首条有内容行（存量会话
  // 兜底）——不筛角色会让对端台词/定时触发词/DSML 残片变成标题；
  // 且按换行符切分不剥 CR 尾（CRLF 会话标题带脏尾）。
  let userTitle: string | undefined;
  let anyTitle: string | undefined;
  for (const r of rows) {
    if (r.role === 'peer' && r.agentId !== '' && agentId === undefined) agentId = r.agentId;
    const content = typeof r.content === 'string' ? r.content : '';
    // 日期快照行（ac-datetime 前缀）不是用户发言；材料行筛选（跳过附件路径 /
    // @ 引用 / URL 行）、归一与上限走 ac-core-utils 单源（与生成面同口径——
    // 旧派生面 40 字与其 24 字走散，且路径开头的消息让整列标题同形）
    if (content.trim() === '' || content.startsWith(DATE_SNAPSHOT_PREFIX)) continue;
    const candidate = fallbackTitle(content);
    if (candidate === '') continue;
    anyTitle ??= candidate;
    if (userTitle === undefined && r.role === 'user') userTitle = candidate;
  }
  const title = userTitle ?? anyTitle;
  // 账本行时刻（epoch ms）→ 会话视图 ISO 文本（singles 载荷形态不变）
  const lastRow = rows.at(-1);
  const lastActivity = lastRow !== undefined ? new Date(lastRow.timestamp).toISOString() : undefined;
  return {
    ...(agentId !== undefined ? { agentId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(lastActivity !== undefined ? { lastActivity } : {}),
    count: rows.length,
  };
}

/** 视图组装（回执/单点路径：直读盘真值——注册表条目由 buildEntry/写点维护） */
function viewOf(dataRoot: string, id: string, conv: ConvSettingsFace | undefined, summary?: LedgerSummary, meta: SingleMeta | null = readMeta(dataRoot, id)): SingleView | null {
  const sum = summary ?? (ledgerFingerprint(dataRoot, id) === null ? { count: 0 } : computeLedgerSummary(dataRoot, id));
  if (meta === null && sum.count === 0) return null;
  let iso = meta?.updatedAt ?? new Date(0).toISOString();
  try { iso = fs.statSync(path.dirname(userMetaFile(dataRoot, id))).mtime.toISOString(); } catch { /* 元数据目录缺席：用元数据时刻 */ }
  const model = conv?.get(id).model;
  // 判定会话缺省标题「判定会话」：账本派生标题会取首条对端发言（判定者
  // 终稿的 markdown 标题），对前台会话无意义——身份来自注册表，标题随身份定
  const title = meta?.title ?? (isReceptionSessionOrigin(meta?.origin) ? '判定会话' : sum.title);
  const agentId = meta?.agentId ?? sum.agentId;
  return {
    id,
    agentId: agentId ?? '',
    ...(model !== undefined ? { model } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(meta?.workspaceId !== undefined ? { workspaceId: meta.workspaceId } : {}),
    status: meta?.status ?? 'active',
    createdAt: meta?.createdAt ?? iso,
    updatedAt: meta?.updatedAt ?? iso,
    // lastActivity 仅在有消息时携带（主线 ac-singles 同义：无消息空会话
    // 不带该键——前端 isSingleFresh 据此呈现新会话开场居中态，创建时刻
    // 兜底会把空会话钉成「非开场」形态）
    ...(sum.lastActivity !== undefined ? { lastActivity: sum.lastActivity } : {}),
  };
}

/** 旧落点前缀快照搬空（meta/sessions/*.prefix-snapshot.json
 *  → meta/prefix-snapshots/<sid>.json；新位在场优先，同名残留即清）。
 *
 *  装载期调用一次，幂等归零——旧位清空后退化为一次目录枚举直通。
 *  逐文件独立容错：活壳仍可能按旧路径写（Windows 文件锁挡
 *  rename/rm），单文件失败不得中断整批——失败者留待下次装载重试；
 *  其残留对 listIds 已无害（词汇锁排除含点文件名）。
 *
 *  fsApi 参数只为单测注入失败面（生产恒用 node:fs）。
 *  返回 moved = 实际搬迁/清理成功的文件数。 */
export function migrateLegacyPrefixSnapshots(
  dataRoot: string,
  fsApi: Pick<typeof fs, 'readdirSync' | 'mkdirSync' | 'existsSync' | 'renameSync' | 'rmSync'> = fs,
): { moved: number } {
  let names: string[] = [];
  try { names = fsApi.readdirSync(metaSessionsDir(dataRoot)) as string[]; } catch { return { moved: 0 }; }
  const legacy = names.filter((n) => n.endsWith('.prefix-snapshot.json'));
  if (legacy.length === 0) return { moved: 0 };
  const toDir = path.join(dataRoot, 'meta', 'prefix-snapshots');
  try { fsApi.mkdirSync(toDir, { recursive: true }); } catch { return { moved: 0 }; }
  let moved = 0;
  for (const name of legacy) {
    const sid = name.slice(0, -'.prefix-snapshot.json'.length);
    const from = path.join(metaSessionsDir(dataRoot), name);
    const to = path.join(toDir, sid + '.json');
    try {
      if (fsApi.existsSync(to)) fsApi.rmSync(from, { force: true });
      else fsApi.renameSync(from, to);
      moved += 1;
    } catch { /* 单文件占用（活壳在写）——留待下次装载重试 */ }
  }
  return { moved };
}

/** 全部会话 id：meta/sessions（singles 身份源）∪ agent 域会话目录
 *  （消息先行、meta 未落的会话兜底——buildEntry 对无 meta 会话按账本
 *  派生标题/agentId；身份事实源是 agent 域）。
 *  词汇锁：meta/sessions/ 只收裸 <sid>.json 会话元数据——
 *  文件名含点即非会话 id；新的会话级产物勿再入本目录，独占目录或入
 *  meta/ 平级子域。
 *  词汇锁：id 必须 uuid 形（isSingleSessionId）——agents 域
 *  sessions/ 还住对桶键 'a~b'（agent⇄agent / 群成员流 gid~member）与
 *  子 Agent 键 'sub_*'，meta 层也有 title-request 误写残留；无差别
 *  并集会把它们收进用户会话清单（未分组幻影行 + 帧路由串台）。 */
function listIds(dataRoot: string): string[] {
  const ids = new Set<string>();
  try {
    for (const e of fs.readdirSync(metaSessionsDir(dataRoot), { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.') && !e.name.slice(0, -5).includes('.') && isSingleSessionId(e.name.slice(0, -5))) ids.add(e.name.slice(0, -5));
    }
  } catch { /* 无元数据域 */ }
  try {
    for (const a of fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      try {
        for (const e of fs.readdirSync(path.join(dataRoot, 'agents', a.name, 'sessions'), { withFileTypes: true })) {
          if (e.isDirectory() && isSingleSessionId(e.name)) ids.add(e.name);
        }
      } catch { /* 该 agent 无 sessions */ }
    }
  } catch { /* 无 agents 域 */ }
  return [...ids].sort();
}

function obj(params: unknown): Record<string, unknown> {
  return params !== null && typeof params === 'object' ? params as Record<string, unknown> : {};
}

function reqStr(source: Record<string, unknown>, key: string): string {
  const v = source[key];
  if (typeof v !== 'string' || v === '') throw new Error('参数 ' + key + ' 缺失或非非空字符串');
  return v;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/**
 * 宿主独立会话行。元数据写者单源 = 本行（写 session.json）；消息流写者 =
 * 壳侧 agent 域账本（UserStub 不写 messages.jsonl）。
 */
export function makeSinglesHostRow(options: SinglesHostRowOptions): Plugin {
  return {
    name: 'ac-host-rows/singles',
    inject: ['webServer'],
    apply(ctx: Context) {
      const dataRoot = options.dataRoot;
      const web = ctx.webServer as unknown as WebFace;
      const conv = (): ConvSettingsFace | undefined => ctx.get('convSettings') as ConvSettingsFace | undefined;
      // 会话快照纯库实例（删除 RPC 同数据根直清——与
      // ac-host-webui face-ops 读面同一 owning 实现，无服务依赖）
      const snapshots = new SnapshotStore({ root: path.join(dataRoot, 'file-snapshots') });
      // 快照按时间 GC：启动一次 + 每小时；参数 settings.fileSnapshots.
      // maxAgeDays（缺省 30，0 = 关闭）——与 maxBytes 同层热更（每轮现读）。
      // 归宿主：删除级联已在此（跨进程不可达），GC 同进程同 store。
      // gc 异步分片（目录 mtime 预判 + 时间片让出）——同步全扫会在宿主
      // 事件循环冻结 ~9.6s（397 目录 / 17k meta），期间 RPC 全体排队。
      /** 全局层设置单元读面（config 行可选——缺席 / 形状非法 = undefined，调用方按缺省） */
      const settingsUnit = (key: string): Record<string, unknown> | undefined => {
        const config = ctx.get('config', false) as { get<T>(key: string): T | undefined } | undefined;
        const layer = config?.get<unknown>(key);
        return layer !== null && typeof layer === 'object' && !Array.isArray(layer) ? layer as Record<string, unknown> : undefined;
      };
      const gcSnapshots = async (): Promise<void> => {
        try {
          const v = settingsUnit('settings.fileSnapshots')?.maxAgeDays;
          const days = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : SNAPSHOT_MAX_AGE_DAYS;
          const r = await snapshots.gc(days);
          if (r.pruned > 0) ctx.logger.info('[file-snapshots] GC：清理 %C 个超龄会话目录（保留 %C 天）', r.pruned, days);
        } catch (err) {
          ctx.logger.warn('[file-snapshots] GC 失败（不影响服务）: %C', err);
        }
      };
      void gcSnapshots();
      const gcTimer = setInterval(() => { void gcSnapshots(); }, 60 * 60 * 1000);
      gcTimer.unref();
      ctx.effect(() => () => clearInterval(gcTimer));

      const emit = (view: SingleView, kind: 'created' | 'updated' | 'archived' | 'removed'): void => {
        web.broadcast('singles/updated', { args: [view, kind] });
      };
      // 旧落点快照搬空（一次性迁移，幂等归零）
      migrateLegacyPrefixSnapshots(dataRoot);
      // 清单注册表：装载对账一次驻留，写点 upsert + 落盘；list 直吐
      const registry = loadRegistry(dataRoot, conv);
      /** 写点收口：emit 后同步注册表条目（真值已落盘，条目 = 回执视图 + 现指纹；
       *  账本指纹未变复用旧摘要——写点改的是 session.json/conv，不碰消息流；
       *  分向判据 origin 随 meta 回读）+ 落盘 */
      const upsertEntry = (id: string, view: SingleView | null): void => {
        const st = ledgerFingerprint(dataRoot, id);
        const prev = registry.get(id);
        const summary = st === null ? { count: 0 }
          : (prev !== undefined && prev.size === st.size && prev.mtimeMs === st.mtimeMs ? prev.summary : computeLedgerSummary(dataRoot, id));
        if (view === null && summary.count === 0) { registry.delete(id); }
        else {
          const origin = originOf(dataRoot, id, readMeta(dataRoot, id));
          registry.set(id, { size: st?.size ?? 0, mtimeMs: st?.mtimeMs ?? 0, metaMtimeMs: metaMtimeOf(dataRoot, id), summary, view, origin });
        }
        writeRegistry(dataRoot, registry);
      };
      // conv-settings 外部写点对账（web-api conv-settings/set RPC——model 字段
      // 第二写者）：本行 RPC 之外的设置变更 → 该会话条目视图回源刷新。
      // 纯观察（emit 事件），无 veto/改写语义。
      ctx.on('conv-settings/updated', (conversationId: string) => {
        if (!registry.has(conversationId)) return; // 非独立会话（对桶/群）不在册
        const e = registry.get(conversationId)!;
        registry.set(conversationId, { ...e, view: viewOf(dataRoot, conversationId, conv(), e.summary) });
        writeRegistry(dataRoot, registry);
      });
      // 账本追加通知：条目标记 stale——list 时该条目回源重算（摘要在
      // 追加后重取新 lastActivity/count；重算面收口在 list 而非事件内，通知零
      // 读盘开销）。不在册 id 忽略：追加可先于会话物化（首条消息触发 create）。
      ctx.on('ledger/viewer-appended', (conversationId: string) => {
        const e = registry.get(conversationId);
        if (e === undefined) return;
        registry.set(conversationId, { ...e, stale: true });
      });

      // ---- 标题落盘受理（title.set 服务帧——request 档）----
      // 写权归本行（session.json 单写者）；write-if-absent——用户手改标题 /
      // fork 继承标题 / 换代壳重复上报一律不覆盖。已有标题 = 不覆盖
      //（{ applied: false } 回执）。落盘即 emit singles/updated 广播——
      // 前端 live 通知（发一次即忘，前端刷新 = 重读盘面兜底）。
      if (options.desk !== undefined) {
        options.desk.register('title.set', async (payloadRaw: unknown) => {
          const payload = payloadRaw as Partial<TitleRequestPayload>;
          const issues = validateTitleRequestPayload(payload);
          if (issues.length > 0) throw new Error('标题请求非法：' + issues.join('；'));
          const id = String(payload.conversationId);
          // 受理前按词汇锁拒绝非 singles 会话键（对桶/子Agent 键
          // 的 auto-title 上报不落 meta/sessions——误写即未分组
          // 幻影行的来源之一）；非法键 fail-loud（协议错误，回执面可见）。
          assertSingleId(id);
          const title = String(payload.title).trim().slice(0, TITLE_MAX_LEN);
          if (title === '') return { applied: false };
          const before = viewOf(dataRoot, id, conv());
          if (before === null || before.status !== 'active') return { applied: false };
          // 判「已存标题」只看 session.json（readMeta）——viewOf 的 title 含
          // 账本派生兜底值，拿它判会让生成标题永无写入机会
          const existing = readMeta(dataRoot, id);
          if (existing?.title !== undefined) return { applied: false };
          writeMeta(dataRoot, {
            id,
            ...(before.agentId !== '' ? { agentId: before.agentId } : {}),
            title,
            ...(before.workspaceId !== undefined ? { workspaceId: before.workspaceId } : {}),
            status: 'active',
            createdAt: before.createdAt,
            updatedAt: new Date().toISOString(),
            // 重建 meta 时保留登记面身份字段（title.set 不得顺手丢掉
            // 会话身份——origin 分向与 system 覆写都靠它们）
            ...identityFieldsOf(existing),
          });
          const view = viewOf(dataRoot, id, conv());
          if (view !== null) { emit(view, 'updated'); upsertEntry(id, view); }
          return { applied: true };
        });
      }

      // ---- 任务会话登记：发起方侧写者 ----
      // 发起方 B 向服务方 A 开任务会话时，经本服务帧在宿主登记
      // meta/sessions/<uuid>.json——B 不能写 A 的 sessions/ 域（单写者约束），
      // 故元信息由发起方经宿主受理面落盘（同 title.set 服务帧先例）。
      // 幂等：已登记（origin 在场）即返回现状，不覆盖（首见固化）。
      // 登记即入册：会话身份
      //（origin / participants / workspace / channel）在登记时定，重复登记不补写。
      // 例外 rebind:true：登记方重绑自己会话的**服务方**（agentId / participants /
      // workspaceId 随判定者走——判定是职位不是 Agent，热切换后注册表与视图同步刷新，
      // 前台树 / 取消协作按 agentId 反查才是新判定者）；身份字段（origin / channel / system /
      // originConversation）仍固化。唯一调用方 = inbound 行的判定职位热切换。
      if (options.desk !== undefined) {
        options.desk.register('session.register', async (payloadRaw: unknown) => {
          const p = obj(payloadRaw);
          const id = reqStr(p, 'id');
          assertSingleId(id);
          const agentId = optStr(p.agentId); // 服务方（目标 Agent）
          const originRaw = optStr(p.origin);
          if (originRaw === undefined || !originRaw.startsWith('agent:')) {
            throw new Error('session.register 的 origin 须为 agent:<发起方 id>');
          }
          const origin = originRaw as `agent:${string}`;
          const participantsRaw = p.participants;
          const participants = Array.isArray(participantsRaw) && participantsRaw.every((x) => typeof x === 'string')
            ? (participantsRaw as string[])
            : undefined;
          // system 窄化（同 title 请求口径）：非空字符串或缺席
          const system = typeof p.system === 'string' && p.system !== '' ? p.system : undefined;
          // channel = '<channelId>@<openid>'（通道分派登记）——
          // 可缺席（subagent 路径 / 存量调用方不带）；首见固化与 origin 同判
          const channel = optStr(p.channel);
          // 发起会话键（subagent 调用所在会话——子 Agent 清单按会话过滤任务会话行的依据）
          const originConversation = optStr(p.originConversation);
          const existing = readMeta(dataRoot, id);
          const now = new Date().toISOString();
          // 工作区挂靠（与 singles/create 同形）：分派新会话可指定
          // 工作区——判定者按用户意图选择，与 WebUI 前端发起会话同一条链
          const workspaceId = optStr(p.workspaceId);

          if (existing?.origin !== undefined) {
            if (p.rebind === true) {
              const sameParticipants = participants === undefined || JSON.stringify(existing.participants) === JSON.stringify(participants);
              const sameWorkspace = workspaceId === undefined || existing.workspaceId === workspaceId;
              if ((agentId !== undefined && existing.agentId !== agentId) || !sameParticipants || !sameWorkspace) {
                writeMeta(dataRoot, {
                  ...existing,
                  ...(agentId !== undefined ? { agentId } : {}),
                  ...(participants !== undefined ? { participants } : {}),
                  ...(workspaceId !== undefined ? { workspaceId } : {}),
                  updatedAt: now,
                });
                const view = viewOf(dataRoot, id, conv());
                if (view !== null) { emit(view, 'updated'); upsertEntry(id, view); }
                return { registered: true, id, origin: existing.origin, rebound: true };
              }
            }
            // 首见固化：重复登记（换代壳重投/并发）返回现状，不覆盖
            return { registered: true, id, origin: existing.origin };
          }
          const title = optStr(p.title);
          writeMeta(dataRoot, {
            id,
            ...(agentId !== undefined ? { agentId } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(workspaceId !== undefined ? { workspaceId } : {}),
            status: 'active',
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            origin,
            ...(participants !== undefined ? { participants } : {}),
            ...(system !== undefined ? { system } : {}),
            ...(channel !== undefined ? { channel } : {}),
            ...(originConversation !== undefined ? { originConversation } : {}),
          });
          // 注册即入册（清单立即可见）；账本未落时 size=0——首信到达后指纹复验回源

          const e = buildEntry(dataRoot, id, conv());
          if (e !== null) upsertEntry(id, e.view);
          return { registered: true, id, origin };
        });
      }

      // list：驻留快照直吐。每条目 1 次账本指纹复验（指纹 = agent 域
      // messages.jsonl 聚合 stat；兜底事件丢失——绕过通知的外部写/删除仍被
      // 看见），失配或 stale（追加事件标记）才读账本重算。
      // 让出按 ~12ms 墙钟时间片（千级条目的指纹复验 stat 段不成块独占
      // 事件循环）。

      // 指纹复验源：sessionIndex 在场 → messages 账面一次读
      //（零盘 IO——逐条目 stat×agents 复验是 list 最后的大头，千级
      // 条目 ~1.1s/次；账面 ~2ms）。账面新鲜度由 runs/snapshot 变更面
      // 定向入账 + 60s 周期对账维护（running 会话拍内新鲜，其余 ≤ 对账
      // 周期）；行缺席 → 逐条目 stat 复验回落（同构降级）。
      const messagesCatalogOf = (): Map<string, { size: number; mtimeMs: number }> | null => {
        const index = ctx.get('sessionIndex') as SessionIndexFace | undefined;
        return index !== undefined ? new Map(index.messagesCatalog().map((r) => [r.conv, r])) : null;
      };
      // 会话「最近活动」排序键（分页游标轴）：视图 lastActivity（有
      // 消息）→ 回落 updatedAt（空会话 / 元数据改写）；NaN 归 0。与前端
      // sessionItems 排序 / mention sessionActivityOf 同口径。
      const activityOf = (v: SingleView): number => {
        const t = Date.parse(v.lastActivity ?? v.updatedAt);
        return Number.isFinite(t) ? t : 0;
      };
      // 注册表全量对账：指纹失配 / stale /
      // 账本消失的条目回源重算；时间片让出。分页前必须
      // 全量跑——截断只动输出面，账本变化在未翻到的页同样要被看见。
      const reconcileRegistry = async (): Promise<void> => {
        let dirty = false;
        let sliceAt = Date.now();
        const cat = messagesCatalogOf();
        for (const id of [...registry.keys()]) {
          const e = registry.get(id)!;
          const st = cat !== null ? (cat.get(id) ?? null) : ledgerFingerprint(dataRoot, id);
          const gone = st === null && e.size !== 0; // 账本曾存在、现已消失
          if (e.stale === true || gone || (st !== null && (st.size !== e.size || st.mtimeMs !== e.mtimeMs))) {
            const rebuilt = buildEntry(dataRoot, id, conv());
            if (rebuilt === null) registry.delete(id);
            else registry.set(id, rebuilt);
            dirty = true;
          }
          if (Date.now() - sliceAt > 12) {
            await new Promise<void>((r) => setImmediate(r));
            sliceAt = Date.now();
          }
        }
        if (dirty) writeRegistry(dataRoot, registry);
      };
      // 分页上限（首屏只拉最近一页——全量 1481 条 / 379KB 无意义：
      // 树按工作区分桶分批展开，首屏可见的只有首桶 + 激活桶各一页；
      // 深史靠翻页 / 搜索。页大小由前端决定，服务端只设上限防误传）。
      const SINGLES_PAGE_MAX = 500;
      /** 全文搜索（singles/search）：结果会话数上限 + 每会话带回的命中片段数 */
      const SINGLES_SEARCH_MAX = 100;
      const SINGLES_SEARCH_SNIPPETS = 3;
      web.registerRpc('singles/list', async (params) => {
        const p = obj(params);
        // 统一登记面分向：uuid 会话三态同形——缺省只列用户会话
        //（origin 解析单源 originOf：meta 显式来由 / 账本头名册含
        // user；不能按「meta 缺 origin 即 user」判定，否则子 Agent 与
        // Agent 间任务会话会混入）；all=true 列全部（任务视图用）。
        const all = p.all === true;
        // 分页：offset 游标（最近活动降序位的数值偏移——列表是
        // 本地可排序的驻留表，游标 = 偏移比键游标简单且同稳：对账会让
        // 条目重排，键游标在并发活动下会漏/重，偏移游标只保证「本次响应
        // 内有序」）；limit 缺席 = 全量（旧调用方契约不变）。
        const offset = typeof p.offset === 'number' && Number.isFinite(p.offset) && p.offset > 0 ? Math.floor(p.offset) : 0;
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0
          ? Math.min(Math.floor(p.limit), SINGLES_PAGE_MAX)
          : undefined;
        // 服务端标题搜索：query 非空 → 按 view.title 包含匹配
        //（大小写不敏感；含账本派生标题）。全量驻留表上做——分页后前端
        // 不持有深史，前端过滤搜不到。
        const q = typeof p.query === 'string' ? p.query.trim().toLowerCase() : '';
        await reconcileRegistry();
        const sorted = [...registry.values()]
          .filter((e) => e.view != null && e.view.status === 'active')
          // 分向判据驻留条目（逐条目一次 readMeta 是千级条目 ~75ms 同步
          // 盘读；写点/装载维护，与视图同生命周期）。缺席只出现在
          // 旧表形态（v3 表恒在场，装载补判）。all=true 跳过过滤（任务
          // 视图用）。
          .filter((e) => all || e.origin === undefined || e.origin === 'user')
          .filter((e) => q === '' || (e.view!.title ?? '').toLowerCase().includes(q))
          .sort((a, b) => activityOf(b.view!) - activityOf(a.view!));
        const total = sorted.length;
        const page = limit === undefined ? sorted : sorted.slice(offset, offset + limit);
        // 视图带分向词（注册表条目驻留的 origin；缓存视图不随
        // meta 改写重建，读时自条目并入，存量条目同样在场）
        const out = page.map((e) => withOrigin(e));
        return {
          singles: out,
          // 分页面：total = 过滤后全量；hasMore = 翻页是否还有
          //（limit 缺席 = 全量，恒 false）
          total,
          hasMore: limit !== undefined && offset + out.length < total,
        };
      });
      // 单点读面：分页后前端只持有首页前缀——按 id 取单条视图
      //（列表外的会话被外部入口激活：运行跟踪面板点击 / 跳转链接）。不在册
      // 或非 active = null（调用方按不存在处理）。
      web.registerRpc('singles/get', (params) => {
        // 不跑对账：单点读走注册表驻留视图（写点同步维护；账本追加只改
        // lastActivity——由下一次 list 对账收敛）
        const id = reqStr(obj(params), 'id');
        assertSingleId(id);
        const e = registry.get(id);
        if (e === undefined || e.view === null || e.view.status !== 'active') return { single: null };
        return { single: withOrigin(e) };
      });
      // presence 面：帧路由表（routeDialog 的 knownSingles）与
      // 未读门控（isUserSession）需要「全部用户会话 id」——分页后首屏载荷
      // 只有一页，id 集单独下发（纯 id，1481 条 ≈ 20KB，不含视图）。all 同
      // list 语义（任务视图 presence）。
      web.registerRpc('singles/ids', async () => {
        // 不跑对账：与 list 同拍并行发（首屏两路），各跑一遍 = 对账成本 ×2
        //（~60ms/遍）。presence 面只需 id 集——注册表条目由写点同步入册、
        // 分向判据驻留，账本变化对 id 集无影响（只影响视图/排序）。
        const ids = [...registry.values()]
          .filter((e) => e.view != null && e.view.status === 'active')
          .filter((e) => e.origin === undefined || e.origin === 'user')
          .map((e) => e.view!.id);
        return { ids };
      });
      // 全文搜索（cr-2200 会话列表「扩展搜索」弹层）：扫注册表内用户会话的账本
      // 文本——哪些字段算「会话内容」归 ac-ledger searchLedgerText 单源（发言 /
      // 口述 / 思考），分向过滤与 list 同判据。两遍：先主日志，结果未凑满 limit
      // 再补归档段（解压是全量扫描最贵的一段——常见词在主日志就凑满，不付这段）；
      // 候选按最近活动降序，凑满即停。每会话带 ≤3 条片段（最新在前），count =
      // 该会话命中块数。时间片让出同 reconcileRegistry（全文扫描是 IO + 解码 +
      // 正则，千级会话秒级——不独占事件循环）。
      web.registerRpc('singles/search', async (params) => {
        const p = obj(params);
        const q = typeof p.query === 'string' ? p.query.trim() : '';
        if (q === '') return { hits: [], scanned: 0, truncated: false };
        const all = p.all === true;
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0 ? Math.min(Math.floor(p.limit), SINGLES_SEARCH_MAX) : SINGLES_SEARCH_MAX;
        const candidates = [...registry.values()]
          .filter((e) => e.view != null && e.view.status === 'active' && e.summary.count > 0)
          .filter((e) => all || e.origin === undefined || e.origin === 'user')
          .sort((a, b) => activityOf(b.view!) - activityOf(a.view!));
        const found = new Map<string, { single: SingleView; count: number; snippets: LedgerTextHit[] }>();
        let sliceAt = Date.now();
        for (const pass of ['main', 'archive'] as const) {
          for (const e of candidates) {
            const id = e.view!.id;
            if (pass === 'archive' && found.has(id)) continue;
            const hits = searchLedgerText(dataRoot, id, q, { files: pass });
            if (hits.length > 0) found.set(id, { single: withOrigin(e), count: hits.length, snippets: hits.slice(0, SINGLES_SEARCH_SNIPPETS) });
            if (found.size >= limit) break;
            if (Date.now() - sliceAt > 12) { await new Promise<void>((r) => setImmediate(r)); sliceAt = Date.now(); }
          }
          if (found.size >= limit) break;
        }
        const out = [...found.values()].sort((a, b) => activityOf(b.single) - activityOf(a.single));
        return { hits: out, scanned: candidates.length, truncated: out.length >= limit };
      });

      web.registerRpc('singles/create', (params) => {
        const p = obj(params);
        const agentId = optStr(p.agentId);
        if (agentId !== undefined && readAgentConfig(dataRoot, agentId) === null) {
          throw new Error('Agent 不存在：' + agentId);
        }
        // reuse：复用同 Agent 的空会话（列表「新增」不刷屏——主线同义）
        if (p.reuse === true) {
          for (const [id, e] of registry) {
            if (e.view === null || e.view.status !== 'active') continue;
            // 只复用用户的空会话（session.register 先于首信落账的任务会话
            // 也是「活跃 + 零行 + 同 Agent」——复用会把用户的草稿写进任务会话）
            if (e.origin !== undefined && e.origin !== 'user') continue;
            if (agentId !== undefined && e.view.agentId !== agentId) continue;
            if (e.summary.count === 0) return { single: e.view, reused: true };
          }
        }
        // 指定 id 物化（延迟落盘链路——前端幻影会话首条消息发送时带本地
        // 签发的 id 创建，消息流与 session.json 落同一目录）：已有目录
        //（meta 或账本任一在场）= 幂等返回现状视图，不重复落盘。
        const requested = optStr(p.id);
        if (requested !== undefined) assertSingleId(requested);
        const id = requested ?? issueConversationId();
        if (requested !== undefined) {
          const existing = viewOf(dataRoot, id, conv());
          if (existing !== null) return { single: existing };
        }
        const now = new Date().toISOString();
        const meta: SingleMeta = {
          id,
          ...(agentId !== undefined ? { agentId } : {}),
          ...(optStr(p.title) !== undefined ? { title: optStr(p.title)!.slice(0, TITLE_MAX_LEN) } : {}),
          ...(optStr(p.workspaceId) !== undefined ? { workspaceId: optStr(p.workspaceId)! } : {}),
          status: 'active',
          createdAt: now,
          updatedAt: now,
          // 用户在界面开的会话——来由显式固化（分向判据不依赖
          // 「meta 缺 origin 即 user」缺省，账本头名册异常也不影响归属）
          origin: 'user',
        };
        writeMeta(dataRoot, meta);
        const model = optStr(p.model);
        if (model !== undefined) conv()?.set(id, { model });
        const view = viewOf(dataRoot, id, conv());
        if (view === null) throw new Error('会话创建失败：' + id);
        emit(view, 'created');
        upsertEntry(id, view);
        return { single: view };
      });

      web.registerRpc('singles/update', (params) => {
        const p = obj(params);
        const id = reqStr(p, 'id');
        assertSingleId(id);
        const before = viewOf(dataRoot, id, conv());
        if (before === null) throw new Error('会话不存在：' + id);
        const existing = readMeta(dataRoot, id);
        const now = new Date().toISOString();
        const meta: SingleMeta = {
          id,
          ...(before.agentId !== '' ? { agentId: before.agentId } : {}),
          ...(before.title !== undefined ? { title: before.title } : {}),
          ...(before.workspaceId !== undefined ? { workspaceId: before.workspaceId } : {}),
          status: before.status,
          createdAt: before.createdAt,
          updatedAt: now,
          // 登记面字段随重建保留（与 title.set 同款——不保留 origin 会让
          // 任务会话被当用户会话）
          ...identityFieldsOf(existing),
        };
        // agentId：'' = 清空待选；已有消息时拒绝（换 Agent = 换上下文——主线 409 语义）
        if (p.agentId !== undefined) {
          const next = String(p.agentId);
          if (next === '') {
            const known = registry.get(id)?.summary.count;
            const count = known !== undefined ? known : (ledgerFingerprint(dataRoot, id) === null ? 0 : computeLedgerSummary(dataRoot, id).count);
            if (count > 0) throw new Error('会话已有消息，不能清空 Agent');
            delete meta.agentId;
          } else {
            if (readAgentConfig(dataRoot, next) === null) throw new Error('Agent 不存在：' + next);
            meta.agentId = next;
          }
        }
        if (p.title !== undefined) {
          const title = String(p.title).trim();
          if (title === '') delete meta.title;
          else meta.title = title.slice(0, TITLE_MAX_LEN);
        }
        if (p.workspaceId !== undefined) {
          const ws = String(p.workspaceId).trim();
          if (ws === '') delete meta.workspaceId;
          else meta.workspaceId = ws;
        }
        writeMeta(dataRoot, meta);
        // 模型覆盖：undefined = 不变 / null = 清除 / 字符串 = 设（单源）
        if (p.model !== undefined) {
          const service = conv();
          if (service === undefined) throw new Error('convSettings 服务未装配——模型覆盖不可用');
          service.set(id, { model: p.model === null ? null : String(p.model) });
        }
        const view = viewOf(dataRoot, id, conv());
        if (view === null) throw new Error('会话读取失败：' + id);
        emit(view, 'updated');
        upsertEntry(id, view);
        return { single: view };
      });

      web.registerRpc('singles/fork', (params) => {
        const p = obj(params);
        const id = reqStr(p, 'id');
        assertSingleId(id);
        const from = viewOf(dataRoot, id, conv());
        if (from === null) throw new Error('会话不存在：' + id);
        const nextId = issueConversationId();
        const anchor = optStr(p.anchorMessageId);
        // 消息流在 agent 域——逐域分支拷贝（新会话只有 agent 域 + meta）
        let forked = false;
        for (const dir of conversationDirs(dataRoot, id)) {
          const domain = path.basename(path.dirname(path.dirname(dir)));
          const to = sessionDir(dataRoot, domain, nextId);
          try {
            const n = forkConversation(dir, to, anchor);
            forked = forked || n > 0;
          } catch {
            // 该域无 messages 文件（journal-only）——跳过
          }
        }
        const now = new Date().toISOString();
        const meta: SingleMeta = {
          id: nextId,
          ...(from.agentId !== '' ? { agentId: from.agentId } : {}),
          ...(from.title !== undefined ? { title: from.title } : {}),
          ...(from.workspaceId !== undefined ? { workspaceId: from.workspaceId } : {}),
          status: 'active',
          createdAt: now,
          updatedAt: now,
          origin: 'user', // 分支是用户动作（同 singles/create）
        };
        writeMeta(dataRoot, meta);
        if (from.model !== undefined) conv()?.set(nextId, { model: from.model });
        const view = viewOf(dataRoot, nextId, conv());
        if (view === null) throw new Error('会话分支创建失败：' + nextId);
        const created = { ...view, lastActivity: now };
        emit(created, 'created');
        upsertEntry(nextId, created);
        return { single: view };
      });

      web.registerRpc('singles/archive', (params) => {
        const id = reqStr(obj(params), 'id');
        assertSingleId(id);
        const before = viewOf(dataRoot, id, conv());
        if (before === null) throw new Error('会话不存在：' + id);
        const meta: SingleMeta = {
          id,
          ...(before.agentId !== '' ? { agentId: before.agentId } : {}),
          ...(before.title !== undefined ? { title: before.title } : {}),
          ...(before.workspaceId !== undefined ? { workspaceId: before.workspaceId } : {}),
          status: 'archived',
          createdAt: before.createdAt,
          updatedAt: new Date().toISOString(),
          ...identityFieldsOf(readMeta(dataRoot, id)), // 登记面字段随重建保留
        };
        writeMeta(dataRoot, meta);
        const view = viewOf(dataRoot, id, conv());
        if (view === null) throw new Error('会话读取失败：' + id);
        emit(view, 'archived');
        upsertEntry(id, view);
        return { single: view };
      });

      // 硬删：会话账本（user 投影 + 各 agent 域）+ 会话键的全部账本外副本
      // （meta 登记 / conv-settings 全键 / 前缀快照 / 未读——僵尸徽章 / 文件快照），
      // 一并清——清单单源 conversation-cascade（cr-2231：此前只置空 model、不碰
      // 前缀快照 → approval / toolMode 等键与快照随会话永久残留）
      web.registerRpc('singles/delete', (params) => {
        const id = reqStr(obj(params), 'id');
        assertSingleId(id);
        const before = viewOf(dataRoot, id, conv());
        dropConversationSidecars(dataRoot, id, snapshots, { ledgerDirs: true });
        emit(before ?? { id, agentId: '', status: 'archived', createdAt: '', updatedAt: '' }, 'removed');
        upsertEntry(id, null);
        return { deleted: true };
      });

      // ---- 会话 GC（cr-2232）：singles/delete 同一路径的自动化 ----
      // 收集器归本行（会话主人——docs/design/platform/data-gc.md §一.2），调度 /
      // dryRun / 报告 / 错误隔离归 ac-gc 底座。可选依赖走 scoped inject：gc 行
      // 缺席本行照常激活（不回收 fail-soft），后到自动补挂，摘除即撤登记。
      // 两道判：注册表驻留视图粗筛（零盘读）→ 候选回源重算复核（驻留视图可能
      // stale——账本刚追加 / 元数据刚改写），复核仍超龄才删。只收用户会话
      //（origin 缺席 / 'user'）：任务 / 通道 / 判定会话各有机制生命周期，不按
      // 本判据。删除 = 级联单源 + removed 广播 + 注册表摘条（批写一次）；
      // 附件随之成孤儿，由媒体收集器下轮按引用回收。settings.sessionGc 缺省
      // 关闭——清历史是用户的决定。
      ctx.inject(['gc'], (scoped: Context) => {
        const gc = scoped.get('gc') as GcRegisterFace;
        gc.register({
          name: SESSION_GC_COLLECTOR,
          description: '按最近活动清理超龄用户会话（settings.sessionGc；缺省关闭）',
          sweep: async ({ dryRun, now }): Promise<GcSweepResult> => {
            const settings = sessionGcSettingsOf(settingsUnit('settings.sessionGc'));
            if (!settings.enabled) return { removed: 0, bytes: 0, note: 'disabled' };
            /** 条目最近活动时刻（视图 lastActivity → updatedAt；无视图取账本摘要；判不出 = undefined） */
            const activityOfEntry = (e: RegistryEntry): number | undefined => {
              const t = e.view !== null ? activityOf(e.view) : Date.parse(e.summary.lastActivity ?? '');
              return Number.isFinite(t) ? t : undefined;
            };
            const isUserSession = (e: RegistryEntry): boolean => e.origin === undefined || e.origin === 'user';
            const scanned = registry.size;
            let removed = 0;
            let bytes = 0;
            let kept = 0;
            let dirty = false;
            for (const [id, e] of [...registry]) {
              if (!isUserSession(e) || !sessionGcDue(activityOfEntry(e), now, settings)) { kept += 1; continue; }
              const fresh = buildEntry(dataRoot, id, conv());
              if (fresh === null) { // 盘上已消失（外部删）：只摘注册表条目
                if (!dryRun) { registry.delete(id); dirty = true; }
                continue;
              }
              if (!isUserSession(fresh) || !sessionGcDue(activityOfEntry(fresh), now, settings)) { kept += 1; continue; }
              removed += 1;
              bytes += fresh.size; // 账本字节（快照 / 归档段不计——各归其收集器）
              if (dryRun) continue;
              dropConversationSidecars(dataRoot, id, snapshots, { ledgerDirs: true });
              emit(fresh.view ?? { id, agentId: '', status: 'archived', createdAt: '', updatedAt: '' }, 'removed');
              registry.delete(id);
              dirty = true;
              await new Promise<void>((r) => setImmediate(r)); // 时间片让出（逐会话 rmSync 同步）
            }
            if (dirty && !dryRun) writeRegistry(dataRoot, registry);
            return { removed, bytes, kept, scanned };
          },
        });
      });
    },
  };
}
