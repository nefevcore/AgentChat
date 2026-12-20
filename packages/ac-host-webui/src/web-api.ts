// ============================================================
// web-api.ts —— preview web-api 薄 RPC 面（8.5a；M8.4 遗留「webui HTTP/RPC 面接线」）
//
// 主线 ac-web-api 行硬 inject 18 服务（conversation/session/agents/...——
// 主线宿主树形态），preview 宿主树无此服务面，不可零改动导入。本行为
// preview 侧新建：方法名 / 参数 / 返回形状与主线对齐（前端零改动），
// 服务面换 preview 等价物——
//   conversation/deliver → UserStub.send（R-2 user 壳桩代签发投递）
//   session/history      → ac-ledger assembleSessionView/historyView
//                          （单次读组装 + lite 投影 + 指纹短路——cr-768）
//   agents/list          → agents-core listAgentIds + readAgentConfig 直读
//   session/unread · session/mark-read → 未读计数器（cr-1157 事件计数 +
//                          take/clear——meta/unread.json，hint 语义）
//   config/*             → ctx.config（宿主 config 行 = 配置落盘单源）+
//                          ac-credentials-core（池 api_key 侧信道，cr-564）
// 边界铁律（主线同款）：纯编排——参数窄化 + 转发调用 + outcome→ack 映射，
// 零业务逻辑（配置面词汇住 ./config-face.ts）。
// ============================================================
import type { Plugin, Context } from '@agentchat/cordis';
import { readdir, readFile } from 'node:fs/promises';
import { readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import type { MultipartBody, RouteCall } from 'ac-web-server';
import * as path from 'node:path';
import { assembleSessionView, conversationDirs, deleteConversationRow, historyView, normalizeAttachments, pageByTurns, runStepsOf, truncateConversation, type JournalToolResult, type LedgerAttachment } from 'ac-ledger';
import { listAgentIds, readAgentConfig, isPresetId, materializedChildIds } from 'ac-agents-core';
import { pairIncludes, isAgentIdentity } from 'ac-conv-keys'; // 端点谓词/键词法单源（cr-1238 B3——isAgentIdentity 本体迁键库）
import { humanReachable } from 'ac-agents'; // conv-scope 批3：无人桶写键 fail-loud 门（cr-1889 人可达谓词——无 run 上下文读面，只走键形）
import { pairKey, takeUnread, clearUnread } from 'ac-core-utils';
import type { Delivery } from 'ac-envelope-core';
import { registerOpsFace, activeRunsOf, DEFAULT_CATALOG_FILE, type FaceOpsDeps } from './face-ops.ts';
import {
  TEMPLATE_DIR,
  avatarFieldsOf,
  guessContentType,
  listWorkspaces,
  readWorkspaceFile,
  registerWorkspace,
  removeWorkspace,
  resolveWorkspaceFile,
  saveWorkspaceUpload,
  updateWorkspace,
  workspaceTree,
  type WorkspaceContext,
} from 'ac-host-rows';
import { registerShellFace, type ShellAdminPort } from './face-shell.ts';
import { readCatalog } from 'ac-rowset-core';
import {
  backfillPoolMasks,
  createPoolCredentials,
  lockedCredentialWarning,
  maskSecrets,
  mergeConfigDomains,
  poolProviderKey,
  removeConfigKey,
  saveConfigDomains,
  writeConfigKey,
  type ConfigDomains,
  type ConfigFace,
  type PoolCredentialFace,
} from './config-face.ts';

/** 会话级覆盖服务窄接口（ctx.convSettings 结构子集——host conv-settings 行提供） */
interface ConvSettingsFace {
  get(conversationId: string): Record<string, string>;
  set(conversationId: string, patch: Record<string, string | null | undefined>): Record<string, string>;
  listKeys(): Array<{ key: string; enum?: string[]; description?: string; group?: string; immediate?: boolean }>;
}

/** 索引行窄接口（ctx.sessionIndex 结构子集——ac-session-index 行提供；
 *  可选依赖（use-time 软取）：行摘除时读面回落全扫，慢但同构） */
interface SessionIndexFace {
  /** 会话源文件指纹（refresh + 跨域 stat 复合——historyView 同构格式） */
  fingerprintOf(conversationId: string): { fingerprint: string; domains: string[] };
  /** subcall 档案按 run 定位 seek（undefined = 该域档案未索引 → 调用方回落全读） */
  subcallLines(conversationId: string, domain: string, run: string): Array<Record<string, unknown>> | undefined;
  /** 会话元数据聚合（cr-1138——records 表 SQL 统计，零盘读；null = 会话不存在）。
   *  结构与 ac-session-index SessionMeta 同形（窄接口零 import 纪律）。 */
  sessionMeta(conversationId: string): SessionMetaRow | null;
  /** 日聚合（单会话权威/全局已索引子集；coverage 报覆盖度，full = 显式预热） */
  sessionByDay(conversationId?: string, full?: boolean): {
    days: Array<{ day: string; total: number; speech: number }>;
    coverage: { indexedConversations: number; totalConversations: number };
  };
}

/** 名册面窄接口（cr-1185——ctx.sessionIndex 结构子集；同 SessionIndexFace
 *  窄接口纪律：零 import，同形窄化） */
interface SessionRosterFace {
  rosterSnapshot(): Array<{
    key: string; kind: 'pair' | 'single' | 'group' | 'other';
    lastSpeechAt: string | null; lastAgent: string | null; lastRole: string | null; lastText: string | null;
    lastAt: string | null; speech: number; total: number; messageCount: number;
  }>;
}

/** SessionMeta 结构面（cr-1138——ac-session-index SessionMeta 同形窄化） */
interface SessionMetaRow {
  key: string;
  kind: 'pair' | 'single' | 'group' | 'other';
  domains: string[];
  total: number;
  speech: number;
  runs: number;
  /** 全行活动口径 */
  firstAt: string | null;
  lastAt: string | null;
  activeDays: number;
  /** 发言口径（diving 沉默天数取 lastSpeechAt） */
  firstSpeechAt: string | null;
  lastSpeechAt: string | null;
  speechDays: number;
  /** 末发言者（roster 预览）/ 末活动行型（健康仪表板） */
  lastRole: string | null;
  lastAgent: string | null;
  lastType: string | null;
}

/** web-api 行依赖注入（宿主 boot 组装——非 cordis inject：UserStub/数据根为宿主编排件非行服务） */
export interface WebApiDeps {
  /** user 壳桩（R-2——deliver 的投递执行体） */
  user: {
    send(agentId: string, text: string, options?: { uuid?: string; requestId?: string; model?: string; delivery?: Delivery; attachments?: LedgerAttachment[]; origin?: 'direct' }): Promise<{ uuid: string; dispatched: unknown[] }>;
    /** user 域出站行直写（cr-1547：face-shell ask 作答出站行） */
    writeOutbound(uuid: string, text: string, options?: { requestId?: string; attachments?: LedgerAttachment[]; payload?: Record<string, unknown> }): Promise<string>;
  };
  /** 数据根（历史读 / agents 直读锚点） */
  dataRoot: string;
  /** 行集目录（plugin/catalog builtin 组；缺省 apps/catalog） */
  catalogFile?: string;
  /** 编排面惰性端口（壳内服务面；boot 创建 orchestrator 后回填） */
  shellPort?: () => ShellAdminPort | null;
  /** 宿主壳状态镜像（cr-824 批二——poller.snapshot 惰性端口；boot 创建
   *  poller 后回填，缺席 = 活跃集退回现探） */
  pollerSnapshot?: FaceOpsDeps['pollerSnapshot'];
}

// ---- 参数窄化（主线同款纪律：缺参 → rpc error） ----

function obj(params: unknown): Record<string, unknown> {
  return typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
}

function reqStr(source: Record<string, unknown>, key: string): string {
  const v = source[key];
  if (typeof v !== 'string' || v === '') throw new Error(`参数 ${key} 缺失或非非空字符串`);
  return v;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** 名册身份集合（单源——agents/list 载荷与 healthz agents 计数同轴）：
 *  config 在场 ∩ 身份词形（禁 `~`——对键桶会话流域非名册，ensureAgent 兜底
 *  config 在场也不算）∩ 非预设词形 ∩ 非派生子身份（cr-674：subagent 子身份
 *  物化在 children/ 树，顶层兜底 config 会被上一条误放行）。裸目录计数会把
 *  pair/群/子域误算进名册。 */
function rosterConfigs(dataRoot: string) {
  const derived = materializedChildIds(dataRoot);
  return listAgentIds(dataRoot)
    .filter((id) => isAgentIdentity(id) && !derived.has(id))
    .map((id) => readAgentConfig(dataRoot, id))
    .filter((c): c is NonNullable<typeof c> => c !== null && !isPresetId(c.id));
}

/** 会话计数（cr-973 viewer 停写）：meta/sessions（singles 身份源）∪
 *  agent 域 pair 会话（'~' 段含 user）——cr-998 viewer 兼容窗退役。 */
function countConversations(dataRoot: string): number {
  const ids = new Set<string>();
  try { readdirSync(path.join(dataRoot, 'meta', 'sessions'), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.json')).forEach((e) => ids.add(e.name.slice(0, -5))); } catch { /* 无元数据域 */ }
  try {
    for (const a of readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      try {
        readdirSync(path.join(dataRoot, 'agents', a.name, 'sessions'), { withFileTypes: true })
          .filter((e) => e.isDirectory() && pairIncludes(e.name, 'user'))
          .forEach((e) => ids.add(e.name));
      } catch { /* 该 agent 无 sessions */ }
    }
  } catch { /* 无 agents 域 */ }
  return ids.size;
}

/** 数据根画像（healthz 的真实性来源：数得出来的东西，不是常量 200） */
async function dataRootFacts(dataRoot: string): Promise<{ agents: number; conversations: number; configReadable: boolean }> {
  let configReadable = false;
  try { JSON.parse(await readFile(path.join(dataRoot, 'config.json'), 'utf-8')); configReadable = true; } catch { /* 缺席/坏文件 */ }
  return {
    agents: rosterConfigs(dataRoot).length,
    conversations: countConversations(dataRoot),
    configReadable,
  };
}

/**
 * web-api 薄行（Plugin 形态——宿主 boot ctx.plugin 装配；inject ['webServer']）。
 * 主线 web-api 行同款的显式注册面——每方法一个 registerRpc。
 */
export function makeWebApiRow(deps: WebApiDeps): Plugin {
  return {
    name: 'ac-host-webui/web-api',
    inject: ['webServer'],
    apply(ctx: Context) {
      const web = ctx.webServer;

      web.registerRpc('conversation/deliver', async (params, caller) => {
        const p = obj(params);
        const agentId = reqStr(p, 'agentId');
        // 主线 message 形态：string | {role, content, attachments}——preview 首版
        // 收 string 与对象 content 字段（前端 composeContent 产物）；顶层
        // attachments 旁路 cr-1278 补齐（此前恒缺省——V3 重写丢账）。
        // 投递方式 delivery 白名单窄化后随信透传（cr-1542 取代 lane/placement——
        // 忙态决策归壳侧 ConversationMachine：queue 排队 / steer 注入 / silent 便签）。
        const raw = p.message;
        const text = typeof raw === 'string' ? raw
          : typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>).content === 'string'
            ? (raw as Record<string, unknown>).content as string
            : '';
        if (text === '') throw new Error('参数 message 缺失或无 content');
        // 多模态附件旁路（cr-1278）：V3 重写期此处曾「attachments 面未接（恒缺省）」，
        // 图片只余 [附件] 路径行——旁路补齐。白名单窄化（kind/ref/50 上限）后随信
        // 透传；非法项丢弃而非拒信（单图缺失由 provider 适配层降级占位）。
        // 两形态兼容（主线 message 形态）：顶层 attachments 优先，对象 message.attachments 次之
        const attachments = normalizeAttachments(p.attachments ?? (typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).attachments : undefined));
        const requestId = optStr(p.requestId);
        // 会话键归一（cr-1059）：显式入参（single sid）优先；缺省 = 1v1 直答对桶键
        // pairKey('user', agentId)——与 ac-conversation deliver 的对桶缺省（D3：
        // 边界算则前端透传）及前端 pair 历史读键同口径。此前缺省透传 undefined →
        // UserStub 每次新签发 uuid，直答会话碎化成一次性 uuid 会话（Agent 页发
        // 送即蒸发，历史恒空）。
        const conversationId = optStr(p.conversationId) ?? pairKey('user', agentId);
        // 忙态投递方式（cr-1542）：白名单窄化后随信透传——
        // 前端运行中 Enter = queue（QueueDock 排队面），显式 steer = 注入
        const deliveryRaw = optStr(p.delivery);
        const delivery = deliveryRaw === 'steer' || deliveryRaw === 'queue' || deliveryRaw === 'silent' ? deliveryRaw : undefined;
        // 会话级模型覆盖合并点（cr-565；主线 web-api deliver 同构 P6/D4）：
        // 显式入参优先（single 会话前端随消息带 ctx.model——临时换模不回写），
        // 缺省查 conv-settings（conversationId 已归一——cr-1059 前此处自算对桶键）。
        // 覆盖随信投递：壳无从查表也生效。
        const model = optStr(p.model) ?? storedModelOf(conversationId);
        // 单次投递安全档位已退役（cr-1082 access 轴退役）：输入框选档 UI
        // 随批C 拆除，遗留前端参数静默忽略（access 恒缺席——full 唯一发放者 = 权限门）
        // channel:webui（cr-1898）：目标是 WebUI 运营者通道的判定会话 → 走入站链（inbound 行
        // deliverInbound：白名单 / 幂等 / 配对登记 / 判定信带入站锚——判定者 dispatch 即登记进账），
        // 不直投 run。inbound 行缺席 / 通道未配置 / 非判定会话 → 回落直投（判定会话仍是可对话
        // 的会话，只是不经账）。use-time 软取（可选依赖）
        const inbound = ctx.get('inbound', false) as { isWebuiReception?(conversationId: string): boolean; deliverInbound?(text: string, options?: { msgId?: string }): Promise<boolean> } | undefined;
        if (inbound?.isWebuiReception?.(conversationId) === true) {
          if (await inbound.deliverInbound!(text, { ...(requestId !== undefined ? { msgId: requestId } : {}) })) {
            return { kind: 'run', uuid: conversationId };
          }
        }
        const result = await deps.user.send(agentId, text, {
          uuid: conversationId,
          ...(requestId !== undefined ? { requestId } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(delivery !== undefined ? { delivery } : {}),
          ...(attachments !== undefined ? { attachments } : {}),
          // run 成因恒 'direct'（cr-1889 发信点显式）：WebUI 发言 = 用户端点直接发言——
          // 新建 singles 首信即固化 session.json.origin='direct'（修 H6：同一会话里用户轮
          // 判有人、timer / interaction 轮判无人）
          origin: 'direct',
        });
        // 前端对返回值无消费（fire-and-forget + 超时容错）；返回主线程一形状
        return { kind: 'run', uuid: result.uuid };
      });

      web.registerRpc('session/history', async (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0 ? Math.floor(p.limit) : undefined;
        const offset = typeof p.offset === 'number' && Number.isFinite(p.offset) && p.offset >= 0 ? Math.floor(p.offset) : 0;
        // 轮级分页（cr-1509）：turns 在场时优先于行级 limit/offset——页大小
        // 语义 = N 个用户轮（大 run 不再把首屏吃成一轮），offset 单位 = 轮。
        const turns = typeof p.turns === 'number' && Number.isFinite(p.turns) && p.turns > 0 ? Math.floor(p.turns) : undefined;
        const turnOffset = typeof p.turnOffset === 'number' && Number.isFinite(p.turnOffset) && p.turnOffset >= 0 ? Math.floor(p.turnOffset) : 0;
        // 视图参数化（cr-973）：chat（缺省）/ plain（无气泡——记录面与 chat
        // 同构，无气泡是前端渲染参数）/ lite（移动端 steps 截断）/ im（cr-1326
        // dual-view P2：投递事实流——终稿剥 steps、剔注入卡/在途步，IM 视图消费）
        const viewKind = p.view === 'lite' || p.view === 'plain' || p.view === 'chat' || p.view === 'im' ? p.view : undefined;
        // steps 投影档（cr-1511）：'summary' = 大字段截断 + 占位（前端展开链栏
        // 时按 run 经 session/steps 拉全量）；缺省全量——pair/group/子 Agent 不传。
        const stepsKind = p.steps === 'summary' ? 'summary' as const : undefined;
        // 会话视图指纹（cr-768 起；cr-973 索引行在场 → 索引维护的文件指纹
        //（增量尾读 + 打开对账）；索引行摘除 → 全 stat 扫描回落，慢但同构）。
        // stat 恒先做——短路要它，响应携带也要它。
        const index = ctx.get('sessionIndex') as SessionIndexFace | undefined;
        const meta = index !== undefined
          ? index.fingerprintOf(conversationId)
          : historyView(deps.dataRoot, conversationId);
        // fingerprint 短路（cr-768 回填，原 2026-09-19 优化）：首屏请求（offset=0）
        // 带上次响应的 fingerprint，指纹相同 → unchanged 轻载荷返回，跳过
        // 全读 + 投影 + 序列化。切走再切回是纯重入（文件通常没变）。
        // 误判率为零：任何域任何文件变化（新行/收束/compact 重写/journal 剔除）
        // 必变 mtime 或 size，短路自动失效。上翻（offset>0）不参与——分页
        // 语义需要精确 total。
        const reqFingerprint = typeof p.fingerprint === 'string' ? p.fingerprint : undefined;
        const firstPage = turns !== undefined ? turnOffset === 0 : offset === 0;
        if (reqFingerprint !== undefined && firstPage && reqFingerprint === meta.fingerprint) {
          //（cr-1152：未读旁带已下线——短路本就轻载荷，维持。）
          return { conversationId, unchanged: true, fingerprint: reqFingerprint };
        }
        // 会话视图组装（cr-973 viewer 停写）：终稿层 = agent 域账本读时投影
        //（projectUserReplay——cr-698 物化派生退役），全域 journal/账本单次
        // 读；subcall 档案经索引按 run 定位 seek（索引行摘除 → 全文件读回落）。
        // 投影逻辑归位数据拥有者 ac-ledger（cr-768 单次化不变）。
        const all = assembleSessionView(deps.dataRoot, conversationId, {
          ...(viewKind !== undefined ? { view: viewKind } : {}),
          ...(stepsKind !== undefined ? { steps: stepsKind } : {}),
          // 观测失败（null，cr-802——仅现探退路可达）= 视同无运行中
          // （undefined）——活投影门控全关（保守：宁可少显示进行中步，
          // 不虚假点亮已收束的 run）。
          running: (await activeRunsOf(deps)) ?? undefined,
          ...(index !== undefined ? {
            subcallsOf: (domain: string, run: string) =>
              index.subcallLines(conversationId, domain, run) as JournalToolResult[] | undefined,
          } : {}),
        });
        // 分页：轮级（turns 在场）或行级（limit——pair/group/子 Agent 等
        // 消费方沿用）；缺省全量。
        const turnPage = turns !== undefined ? pageByTurns(all, turns, turnOffset) : undefined;
        const page = turnPage !== undefined
          ? turnPage.page
          : limit === undefined
            ? all
            : all.slice(Math.max(0, all.length - offset - limit), Math.max(0, all.length - offset));
        // B1 行级 seq：页区间 [firstSeq, lastSeq]（页内行 seq 最小/最大值；
        // 存量行无 seq 时缺席——多域 seq 空间各自单调，区间仅作水位参考锚，
        // 不承担跨域全序）。行级 seq 随 records 逐行携带。
        const pageSeqs = page
          .map((r) => (r as { seq?: unknown }).seq)
          .filter((s): s is number => typeof s === 'number');
        const seqSpan = pageSeqs.length > 0
          ? { firstSeq: Math.min(...pageSeqs), lastSeq: Math.max(...pageSeqs) }
          : {};
        return {
          conversationId,
          records: page,
          total: all.length,
          ...seqSpan,
          ...(turnPage !== undefined
            ? { totalTurns: turnPage.totalTurns, hasMore: turnPage.hasMore }
            : limit !== undefined ? { hasMore: offset + limit < all.length } : {}),
          ...(firstPage ? { fingerprint: meta.fingerprint } : {}),
        };
      });

      // ---- steps 懒加载（cr-1511）：按 run 拉全量步投影 ----
      // 收起态历史行（steps:'summary'）展开链栏时调用；同一 fold 缓存
      //（cr-1509），只做该 run 的 stepsFor + subcall 注入，不重投全视图。
      web.registerRpc('session/steps', async (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        const run = reqStr(p, 'run');
        if (run === '') throw new Error('session/steps 缺 run');
        const index = ctx.get('sessionIndex') as SessionIndexFace | undefined;
        // 直接从 fold 的 run 事实取步（同一缓存——cr-1509）：不经视图行——同 run
        // 在视图里可分散多行（终稿全量 / 活投影逐步 / 盲区），按行拼会重复
        const steps = runStepsOf(deps.dataRoot, conversationId, run, index !== undefined
          ? (domain: string, r: string) => index.subcallLines(conversationId, domain, r) as JournalToolResult[] | undefined
          : undefined);
        if (steps === null) throw new Error('session/steps: run 不存在或无步事实——' + run);
        return { conversationId, run, steps };
      });

      // ---- 未读计数器 RPC（cr-1157：事件计数 + take/clear——hint 语义）----
      // take：取走全部计数并清零（前端重连对齐 + 慢周期兜底）。多端吞没
      // 语义：一端 take 即全局清（裁决接受）。
      web.registerRpc('session/unread', () => ({ entries: takeUnread(deps.dataRoot) }));
      // 定向清：点开会话即清（徽章即时消，不等同步周期）。
      web.registerRpc('session/mark-read', (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        clearUnread(deps.dataRoot, conversationId);
        return { conversationId };
      });

      // ---- 真实健康检查（cr-562：拒绝「恒 200」的假探活）----
      // 返回宿主身份 + 数据根实测画像：端口活着但行集没装起来/数据根不可读
      // 都会体现为 ok=false 或字段缺失。切换脚本/外部探活以本端点为准。
      web.route('GET', '/api/healthz', async (call) => {
        let ok = true;
        let facts = { agents: 0, conversations: 0, configReadable: false };
        try { facts = await dataRootFacts(deps.dataRoot); } catch { ok = false; }
        const body = {
          ok: ok && facts.configReadable,
          host: 'preview-host',
          dataRoot: deps.dataRoot,
          uptimeMs: Math.round(process.uptime() * 1000),
          ...facts,
        };
        call.res.writeHead(body.ok ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' });
        call.res.end(JSON.stringify(body));
      });

      // ---- 工作区登记面（cr-583：前端 workspaceBoard 数据源——主线 /api/workspaces 四路由同形）----
      // 数据 = <dataRoot>/workspaces.json（主线 ac-workspace 行同布局；切换时
      // 未迁导致会话列表失去工作区分组——本批连同数据补迁一并修复）。
      web.route('GET', '/api/workspaces', (call) => {
        const body = JSON.stringify({ workspaces: listWorkspaces(deps.dataRoot) });
        call.res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        call.res.end(body);
      });

      web.route('POST', '/api/workspaces', (call) => {
        const p = ((call as { body?: unknown }).body ?? null) as Record<string, unknown> | null;
        const wsPath = typeof p?.path === 'string' ? p.path.trim() : '';
        if (wsPath === '') {
          call.res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          call.res.end(JSON.stringify({ error: 'path 缺失' }));
          return;
        }
        const body = JSON.stringify({ workspace: registerWorkspace(deps.dataRoot, wsPath, typeof p?.name === 'string' ? p.name : undefined) });
        call.res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        call.res.end(body);
      });

      // cr-1803：PATCH 增 settings（工作区设置层写口）——patch.settings[unit] 为
      // 对象 = 替换该单元（与 Agent 单元文件同款单元整体写）、null = 删单元；
      // 其余形状 fail-loud 400（登记表是设置链 W 层载体，不吞坏形状）
      web.route('PATCH', '/api/workspaces/:id', (call) => {
        const p = ((call as { body?: unknown }).body ?? null) as Record<string, unknown> | null;
        const patch: { name?: string; path?: string; settings?: Record<string, unknown | null> } = {};
        if (typeof p?.name === 'string') patch.name = p.name;
        if (typeof p?.path === 'string') patch.path = p.path;
        if (p?.settings !== undefined) {
          const s = p.settings;
          const bad = s === null || typeof s !== 'object' || Array.isArray(s)
            || Object.values(s).some((v) => v !== null && (typeof v !== 'object' || Array.isArray(v)));
          if (bad) {
            call.res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
            call.res.end(JSON.stringify({ error: 'settings 形状非法（单元 → 对象 | null）' }));
            return;
          }
          patch.settings = s as Record<string, unknown | null>;
        }
        const id = (call as { params?: Record<string, string> }).params?.id ?? '';
        const workspace = updateWorkspace(deps.dataRoot, id, patch);
        const status = workspace === undefined ? 404 : 200;
        const body = workspace === undefined ? { error: 'workspace 不存在' } : { workspace };
        call.res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        call.res.end(JSON.stringify(body));
      });

      web.route('DELETE', '/api/workspaces/:id', (call) => {
        const id = (call as { params?: Record<string, string> }).params?.id ?? '';
        const body = JSON.stringify({ deleted: removeWorkspace(deps.dataRoot, id) });
        call.res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        call.res.end(body);
      });

      // ---- 工作区文件面（cr-676：树/预览/直链/上传——主线 ac-workspace 四端点同形）----
      // 消费方 = 主线 ac-client-ui-workspace 行（树面板/预览弹窗）与 ChatInput
      // 附件上传（preview 通道直接复用现成前端）。此前只有 cr-583 的登记面，
      // 文件面整面缺席 → 前端打 /api/workspace/* 落 SPA 的 API 404
      //（「no api route: /api/workspace/tree」）。语义纯函数面住 ac-host-rows。
      const replyJson = (res: RouteCall['res'], status: number, payload: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      };
      /** 读面上下文（主线 readContext 同形：query 的 agentId/conversationId 可选透传） */
      const readContextOf = (query: URLSearchParams): WorkspaceContext | undefined => {
        const agentId = optStr(query.get('agentId'));
        const conversationId = optStr(query.get('conversationId'));
        if (agentId === undefined && conversationId === undefined) return undefined;
        return {
          ...(agentId !== undefined ? { agentId } : {}),
          ...(conversationId !== undefined ? { conversationId } : {}),
        };
      };

      // 工作区目录树（懒加载；path 相对树基准，空 = 基准根。树基准随会话上下文
      // 定位：会话挂载工作区 > Agent 专用空间/显式 workdir > 数据根）
      web.route('GET', '/api/workspace/tree', (call) => {
        const rel = call.query.get('path') ?? '';
        try {
          replyJson(call.res, 200, workspaceTree(deps.dataRoot, rel, readContextOf(call.query)));
        } catch (err) {
          replyJson(call.res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      });

      // 文件内容预览（文本直读 / 二进制 base64；files/<bucket>/... 上传引用形
      // 直通；带 context 时按 Agent/会话工作区基准推导相对引用）
      web.route('GET', '/api/workspace/file', (call) => {
        const rel = call.query.get('path');
        if (rel === null || rel === '') return replyJson(call.res, 400, { error: 'path 缺失' });
        try {
          replyJson(call.res, 200, readWorkspaceFile(deps.dataRoot, rel, readContextOf(call.query)));
        } catch {
          replyJson(call.res, 404, { error: '文件不存在或不可读' });
        }
      });

      // 原始字节直链（HTML 新窗口打开/图片缩略图；语义同 file 面）。缓存 =
      // no-cache + ETag(size:mtimeMs) 验证（主线 cr-82 同款：重复渲染资源命中
      // 304 零字节重协商）
      web.route('GET', '/api/workspace/raw', (call) => {
        const rel = call.query.get('path');
        if (rel === null || rel === '') return replyJson(call.res, 400, { error: 'path 缺失' });
        try {
          const file = resolveWorkspaceFile(deps.dataRoot, rel, readContextOf(call.query));
          const st = statSync(file);
          const etag = "\"wf-" + st.size + '-' + Math.floor(st.mtimeMs) + '\"';
          if (call.req.headers['if-none-match'] === etag) {
            call.res.writeHead(304, { etag, 'cache-control': 'no-cache' });
            call.res.end();
            return;
          }
          call.res.writeHead(200, { 'content-type': guessContentType(file), 'cache-control': 'no-cache', etag });
          call.res.end(readFileSync(file));
        } catch {
          replyJson(call.res, 404, { error: '文件不存在或不可读' });
        }
      });

      // 附件上传（multipart：file + 可选 agentId/conversationId → files/<bucket>/_tmp/；
      // conversationId = 独立会话上传的桶推导键——agentId 缺席时经 session.json
      // 推导承载 Agent）
      web.route('POST', '/api/upload', (call) => {
        const body = (call as { body?: MultipartBody }).body;
        const file = body?.files.file;
        if (file === undefined) return replyJson(call.res, 400, { error: 'multipart 字段 file 缺失' });
        try {
          replyJson(call.res, 200, saveWorkspaceUpload(
            deps.dataRoot,
            optStr(body?.fields.agentId),
            file.filename,
            file.data,
            optStr(body?.fields.conversationId),
          ));
        } catch (err) {
          replyJson(call.res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      });

      // ---- 全局配置面（cr-562 读面 / cr-564 写面：设置页 / 模型菜单数据源）----
      // 落盘单源：配置本体 → ctx.config（宿主 config 行——原子写 + config/changed
      // 热更事件，mcp / remote-link / file-snapshots 等消费方据此生效）；池条目
      // api_key → credentials/ 侧信道（config.json 永不落 key）。
      // 缺 config 行（行集被裁）= 配置面 fail-loud（良定义降级，其余 RPC 照常）。
      const config = (): ConfigFace => {
        const service = ctx.get('config') as ConfigFace | undefined;
        if (service === undefined) throw new Error('config 服务未装配（config 行不在宿主行集）——全局配置面不可用');
        return service;
      };
      const creds: PoolCredentialFace = createPoolCredentials(deps.dataRoot);
      // 可写域集合（cr-1199 注册化）：row-catalog 顶层 configDomains
      // （事实源 = 各包 package.json ac.configDomains）——旧档缺席 = 空集
      //（fail-closed 全拒），新档随 gen 产出。
      const catalog = readCatalog(deps.catalogFile ?? DEFAULT_CATALOG_FILE);
      const domains: ConfigDomains = new Set(Object.keys(catalog.configDomains ?? {}));

      web.registerRpc('config/get', () => {
        const all = config().all();
        backfillPoolMasks(creds, all); // 池条目 api_key 掩码（'' = 未设置）
        return { config: maskSecrets(all) };
      });

      // 全局配置声明目录（cr-1684 / cr-1757 / cr-1760）：catalog 顶层 globalConfig +
      // globalConfigSections + agentConfig 直吐——各包 ac.globalConfig 声明的构建期聚合
      //（组按 section 路由到域节；单元字段组供 Agent 设置「行配置」分区按 scope=agent
      // 渲染），设置面板据此派生叶 + 泛化渲染（面板不写死键清单）。静态投影注册时读
      // 一次；旧档缺席 = 空目录（面板空态）。
      web.registerRpc('config/schema', () => ({
        groups: catalog.globalConfig ?? [],
        sections: catalog.globalConfigSections ?? [],
        units: catalog.agentConfig ?? [],
      }));

      web.registerRpc('config/set', (params) => {
        const p = obj(params);
        const key = reqStr(p, 'key');
        const warnings = writeConfigKey(config(), creds, domains, key, p.value);
        return { set: true, key, ...(warnings.length > 0 ? { warnings } : {}) };
      });

      web.registerRpc('config/delete', (params) => {
        const key = reqStr(obj(params), 'key');
        removeConfigKey(config(), domains, key);
        return { deleted: true, key };
      });

      // 全量保存（settings 底部「保存配置」）：白名单域内 replace 语义
      web.registerRpc('config/save', (params) => {
        const warnings = saveConfigDomains(config(), creds, domains, obj(params).config);
        return { saved: true, ...(warnings.length > 0 ? { warnings } : {}) };
      });

      // patch 写面（cr-1173）：只动 payload 在场的白名单域——探针/局部
      // 改配置的正路（config/save 是 replace 语义，只送一个域会删掉其余域
      // ——cr-1168 实测事故面）。
      web.registerRpc('config/merge', (params) => {
        const warnings = mergeConfigDomains(config(), creds, domains, obj(params).config);
        return { merged: true, ...(warnings.length > 0 ? { warnings } : {}) };
      });

      // 池凭据写口（前端删连接时同步清凭据——残留会让内置种子名的发现回写
      // 把已删条目复活）。value '' = 删除；目标 locked（在盘解密失败，可恢复）
      // 时保留不删（cr-310 守卫）。domain：'llm'（POOL:，缺省）/ 'search'。
      web.registerRpc('llm/pool-credential', (params) => {
        const p = obj(params);
        const name = reqStr(p, 'name');
        if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error('参数 name 须为安全字符（字母/数字/_/-）');
        const domain = p.domain ?? 'llm';
        if (domain !== 'llm' && domain !== 'search') throw new Error('参数 domain 非法（' + String(p.domain) + '）');
        const provider = poolProviderKey(domain, name);
        const value = typeof p.value === 'string' ? p.value : '';
        if (value === '' && creds.state(provider) === 'locked') {
          return { set: true, name, warnings: [lockedCredentialWarning(name)] };
        }
        creds.set(provider, value);
        return { set: true, name };
      });

      web.registerRpc('agents/list', () => ({
        // 名册 = rosterConfigs 单源（cr-607：`~` 会话流域与 preset 不进名册）。
        // 载荷 = 全量 config 展开（主线 ...a 同形——前端消费 description 回退
        // 显示名 / access·toolMode 徽章（cr-953 结构化）/ provider 警示态）
        // + hasAvatar/avatarVersion
        //（主线 cr-82：真有头像才置位 + 版本号 size:mtimeMs——版本化 URL；
        // cr-1739 载荷面并源 avatarFieldsOf——与 agents/presets 预设清单同口径）。
        agents: rosterConfigs(deps.dataRoot).map((c) => ({ ...c, ...avatarFieldsOf(deps.dataRoot, c.id, TEMPLATE_DIR) })),
      }));

      // conversation/stats：前端 chat-core / feed-core 两链消费（cr-598 接真
      // 数据源——此前硬编码空壳曾令 resume 恢复不拉 history、流式静默探针
      //〔feed-core 分区静默超阈查权威〕误判流死拆直播分区 =「流式不稳定」根因）。
      // 活跃集 = activeRunsOf（cr-824 批二：poller 镜像优先——stats 的观测抖动
      // 根因即每次 RPC 现探；镜像无观测失败态，conservative 清空两难自然消解）。
      // spawning（cr-840）：编排面拉壳在飞集——运行状态卡「正在启动 Agent 壳」
      // 相位；缺席（旧编排面/无编排面）不带字段，前端按无细分处理。
      web.registerRpc('conversation/stats', async () => {
        const spawning = deps.shellPort?.()?.spawningIds?.();
        return {
          running: ((await activeRunsOf(deps)) ?? []).map((r) => ({ agentId: r.agentId, conversationId: r.conversationId })),
          ...(spawning !== undefined ? { spawning } : {}),
        };
      });

      // session/meta（cr-1138）：会话元数据聚合——sessionIndex 行在场走
      // SQL 统计（零盘读）；行缺席 fail-loud（host.yml 骨架行，缺 = 装配
      // 异常而非用户可选项——与 conv-settings 硬依赖同姿态）。消费面：
      // unread 读位对账/roster 预览权威化（后续批）+ 仪表板。
      web.registerRpc('session/meta', (params) => {
        const index = ctx.get('sessionIndex') as SessionIndexFace | undefined;
        if (index === undefined) throw new Error('sessionIndex 服务未装配（session-index 行不在宿主行集）——session/meta 不可用');
        const p = obj(params);
        const conversationId = optStr(p.conversationId);
        if (conversationId !== undefined) {
          const meta = index.sessionMeta(conversationId);
          if (meta === null) throw new Error('会话不存在：' + conversationId);
          return { meta };
        }
        // 全局视图（cr-1138）：缺省 = 已索引子集 + coverage 覆盖度（索引惰性
        // ——不报覆盖度即被当成平台全貌）；full = true 显式预热全部会话
        //（首次代价高，仪表板冷启动用；此后索引增量维护）。
        return index.sessionByDay(undefined, p.full === true);
      });

      // session/roster（cr-1185；性能修复后纯读）：roster 小表全表零盘读。
      // **有意无 warm 分支**：全量对账 = 千级会话全量 stat 扫（秒级同步段）
      // 进 RPC 路径曾冻结宿主 ~6s（首批 RPC 全体排队 ~5.8s 才返回）——冷
      // 填充归 face-ops warmRoster（逐会话分片让出）+ session/roster-warmed
      // 帧通知前端重拉。会话行缺席（未入账）= 子集，诚实返回。
      web.registerRpc('session/roster', () => {
        const index = ctx.get('sessionIndex') as SessionRosterFace | undefined;
        if (index === undefined) throw new Error('sessionIndex 服务未装配（session-index 行不在宿主行集）——session/roster 不可用');
        return { rows: index.rosterSnapshot() };
      });

      // ---- 会话级覆盖面（cr-565）----
      // 宿主 conv-settings 行 = 写面单源（壳经垫片只读直取同一数据目录）。
      // 键域校验/枚举值/键删除→删文件等语义全在 owning service，此处零业务逻辑。
      const convSettings = (): ConvSettingsFace => {
        const service = ctx.get('convSettings') as ConvSettingsFace | undefined;
        if (service === undefined) throw new Error('convSettings 服务未装配（conv-settings 行不在宿主行集）——会话覆盖面不可用');
        return service;
      };
      /** 存盘覆盖读（行缺席 = 无覆盖语义——良定义降级，deliver 照常） */
      const storedModelOf = (conversationId: string): string | undefined => {
        const service = ctx.get('convSettings') as ConvSettingsFace | undefined;
        if (service === undefined) return undefined;
        return service.get(conversationId).model;
      };

      web.registerRpc('conv-settings/get', (params) => ({
        settings: convSettings().get(reqStr(obj(params), 'conversationId')),
      }));

      web.registerRpc('conv-settings/set', (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        // cr-1084：草稿哨兵词 fail-loud 拒收——新会话未物化时真实 sid 不在
        // 场（humanPresentOf 单段词法判有人放行），写进哨兵键 = 键永远到
        // 不了真实会话（approval 等对 run 不可见）。草稿期正路 = 前端暂存
        // +物化搬运（SingleBoard.dispatchDraft）。
        if (conversationId === '__pending__') {
          throw new Error('会话设置不得写草稿哨兵键（新会话未物化——请在物化后写真实会话 id）');
        }
        // cr-1083 conv-scope 批3：无人桶写键 fail-loud——会话键是用户偏好
        // 载体，无人桶无用户偏好可写（防 UI 再造残值；壳侧 Shim.set 同姿态）
        if (!humanReachable(conversationId)) {
          throw new Error('会话设置仅有人会话可写（无人桶无用户偏好——键不参与决策，写面拒收）');
        }
        const patch = p.patch;
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
          throw new Error('参数 patch 须为对象（值 = 字符串或 null——null 删键）');
        }
        return { settings: convSettings().set(conversationId, patch as Record<string, string | null>) };
      });

      // 实验性键目录（输入框「实验性」菜单数据源——注册制：壳内扩展行经垫片
      // 注册的键不回传，宿主侧键集单源 = conv-settings 行）。group 过滤 =
      // 主线同款（cr-613：移植时丢失致 model/access/toolMode 纯消费键
      // 混入实验性菜单——只回 UI 组键）
      web.registerRpc('conv-settings/keys', () => ({
        keys: convSettings().listKeys().filter((k) => k.group === 'experimental'),
      }));

      // ---- 会话消息面（cr-566）：删一条 / 截断其后 —— 账本原子改写 ----
      // 账本 owning = ac-ledger（manage.ts：读→过滤→tmp+rename）。一次用户动作
      // 对该会话的全部账本生效（user 投影 + 各 agent 域——否则对端仍记得被删的行）。
      web.registerRpc('session/delete-message', (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        const messageId = reqStr(p, 'messageId');
        let deleted = 0;
        for (const dir of conversationDirs(deps.dataRoot, conversationId)) deleted += deleteConversationRow(dir, messageId);
        if (deleted > 0) ctx.emit('ledger/viewer-appended', conversationId); // 账本改写同通知（cr-870）
        return { deleted: deleted > 0 };
      });

      // 截断（行内编辑 / 重新推理语义）：删掉锚点消息及其后的全部记录
      web.registerRpc('session/truncate', (params) => {
        const p = obj(params);
        const conversationId = reqStr(p, 'conversationId');
        const messageId = reqStr(p, 'messageId');
        let removed = 0;
        for (const dir of conversationDirs(deps.dataRoot, conversationId)) removed += truncateConversation(dir, messageId);
        if (removed > 0) ctx.emit('ledger/viewer-appended', conversationId); // 账本改写同通知（cr-870）
        return { removed };
      });

      // 宿主可直读的一批能力域（cr-567）：timer / 预设 / 技能 / 文件快照 /
      // 用量 / 版本 / 事件治理——全部直通 owning 实现，见 ./face-ops.ts
      registerOpsFace(
        web as unknown as { registerRpc(method: string, handler: (params: unknown) => unknown): void },
        ctx,
        {
          dataRoot: deps.dataRoot,
          ...(deps.catalogFile !== undefined ? { catalogFile: deps.catalogFile } : {}),
          ...(deps.shellPort !== undefined ? { shellPort: deps.shellPort } : {}),
          ...(deps.pollerSnapshot !== undefined ? { pollerSnapshot: deps.pollerSnapshot } : {}),
        },
      );

      // 壳内服务面（cr-569）：goal / todo / 运行中断——控制帧往返编排面
      //（goal/todo/interaction 读面已盘直读，cr-824 批一）
      registerShellFace(
        web as unknown as { registerRpc(method: string, handler: (params: unknown) => unknown): void },
        ctx,
        {
          dataRoot: deps.dataRoot,
          port: () => deps.shellPort?.() ?? null,
          user: deps.user,
          ...(deps.catalogFile !== undefined ? { catalogFile: deps.catalogFile } : {}),
        },
      );

    },
  };
}

