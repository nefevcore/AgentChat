// ============================================================
// face-ops.ts —— 宿主 RPC 补全面（cr-567）：宿主可直读的一批能力域
//
// 原则：能直通 owning 实现就不写第二份——
//   timer/*        → ctx.timers（HostTimersService，宿主行）
//   usage/tokens   → ctx.usage（ac-usage 行零改动导入）
//   events/policy  → ctx.eventPolicy（ac-event-policy 行）
//   fileSnapshots  → ac-file-snapshots 的 SnapshotStore（纯库，同一 owning 实现）
//   fileVersions   → ac-file-snapshots 的 VersionStore（纯库，同一 owning 实现——cr-1664）
//   agents/presets → 宿主模板目录（preset-builtin）
//   skills/list    → 数据根技能目录直读（ac-skill 同布局：<root>/skills、files/<agent>/skills）
//   system/version → 仓库 package.json + CHANGELOG.md
// 只做参数窄化 + 转发 + 形状对齐，零业务逻辑。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@agentchat/cordis';
import type { TimerEntry } from 'ac-timer-core';
import {
  TEMPLATE_DIR,
  avatarFieldsOf,
  conversationWorkspaceRoot,
  listGroupConfigs,
  listTemplates,
  listWorkspaces,
  workspacePathOf,
  workspaceTreeBase,
  resolveWorkspaceFile,
} from 'ac-host-rows';
import { validateTimerEntries } from 'ac-timer-core'; // cr-886 下沉单源（cr-1164 v3 换轨）
import { createPoolCredentials, maskSecrets } from './config-face.ts';
import type { ShellAdminPort } from './face-shell.ts';
import { readCatalogSnapshot } from './face-shell.ts';
import { SnapshotStore, SNAPSHOT_MAX_BYTES } from 'ac-file-snapshots/src/store.ts';
import { GC_DEFAULTS, VersionStore, versionPathKey } from 'ac-file-snapshots/src/versions.ts';
import { generateDiffLines, formatDiffLines } from 'ac-edit-core';
import { runNativePickFolder } from 'ac-workspace/src/native-dialog.ts';
import { runNativeOpen } from 'ac-workspace/src/native-open.ts';
import { resolveOpenTargets, refreshTarget, runOpenWith, targetIconOf } from 'ac-workspace/src/open-targets.ts';
import { assocIconOfExt, folderIconOf } from 'ac-workspace/src/file-assoc-icons.ts';
import { readCatalog } from 'ac-rowset-core';
import { parseKey } from 'ac-conv-keys'; // cr-1854 / cr-2025：对桶与群成员流的键形判别（矩阵展开的会话键集合）
import type { LedgerWindows } from 'ac-session-index'; // cr-1854：账本级时间窗计数形状（纯类型）
import { conversationDirs, foldSession, projectUserReplay, readDomainFacts, readJournal, readLedger } from 'ac-ledger';
import { displayNameOf, readAgentConfig, recordOf, settingLayers } from 'ac-agents-core';
import { estimateTokens } from 'ac-text-budget';
import { DEFAULT_ARCHIVE_BUDGETS, MODEL_WINDOWS_FILE, archiveMaxTokensOfConvSettings, effectiveModelWindow, parseLearnedWindows, replayProjection, replayTokensFor, resolveArchiveBudgets } from 'ac-archive-core';
import { checkQuota, QuotaCheckError } from 'ac-quota'; // 额度 / 余额查询纯库（cr-1959：quota/check RPC——池条目 + 凭据侧信道喂适配器）
import { normalizePoolModels, poolFallbackRef, splitModelRef } from 'ac-llm'; // 池条目 models 宽容归一（读侧唯一解析点——发现回写合并，cr-1580）+ 模型引用拆分 / 池回落（仪表分母的模型解析，cr-1876）
import { AnthropicCompletions } from 'ac-anthropic-completions';
import { GeminiCompletions } from 'ac-gemini-completions';
import { OllamaCompletions } from 'ac-ollama-completions';
import { OpenAICompletions, type LlmModelEntry } from 'ac-openai-completions'; // 视觉探测实现单源（cr-1580）；清单发现按协议直构协议库（cr-1881）
import type { RunStateRunBucket, RunStateSnapshot } from 'ac-host-app/orchestrator'; // 宿主镜像类型单源（cr-1611）

interface WebFace {
  registerRpc(method: string, handler: (params: unknown) => unknown): void;
}

export interface FaceOpsDeps {
  dataRoot: string;
  /** 仓库根（package.json / CHANGELOG.md 锚点；缺省 = AGENTCHAT_VERSION_JSON env
   * 优先〔bundle 形态：dist/version.json 随包走〕，仓库形态 = 本包向上四层） */
  repoRoot?: string;
  /** 行集目录（plugin/catalog 的 builtin 组数据源；缺省 = apps/catalog） */
  catalogFile?: string;
  /** 编排面惰性端口（runs/snapshot 活跃集——活壳 run-state 帧；缺席 = 无活跃面） */
  shellPort?: () => ShellAdminPort | null;
  /** 宿主壳状态镜像（cr-824 批二：poller 每拍 peek 的宿主内存镜像——
   *  在场时活跃面读它（零现探、无观测失败态——永阻塞不了）；缺席 = 退回
   *  collectActivity 现探（独立形态/旧接线兼容）。类型 = 宿主镜像单源
   *  RunStateSnapshot（cr-1611——不再手写形状）。 */
  pollerSnapshot?: () => Map<string, RunStateSnapshot> | null;
}

/** 仓库根解析：AGENTCHAT_VERSION_JSON（bundle 形态 env 注入）> 包相对缺省。
 * version.json 邻域即版本锚（readVersion 读 {name,version}——两形态同形）。 */
const VERSION_ANCHOR = () => process.env.AGENTCHAT_VERSION_JSON
  ?? fileURLToPath(new URL('../../../package.json', import.meta.url));
const DEFAULT_REPO_ROOT = () => path.dirname(VERSION_ANCHOR());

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

/** 会话活动条目（runs/snapshot 的 activity[] 载荷——cr-1611 分桶一贯到底：壳 →
 *  镜像 → RPC 同形，不在中途拍平）。run 缺席 = 该会话此刻只有排队或等人。 */
export interface ActivityEntry {
  agentId: string;
  conversationId: string;
  /** 门地址（runAddress：自会话 = agentId，其余 = conversationId~agentId） */
  handle: string;
  run?: RunStateRunBucket;
  /** 排队中、未起 run */
  queue: Array<{ id: string; enqueuedAt: number; source: string }>;
  /** 该会话未答复的交互（等人事实——挂在会话上，不挂在 run 上） */
  pending: Array<{ id: string; kind: 'ask' | 'approval'; since: number }>;
}

/** 活跃面投影（活壳逐个 run-state 帧——有活动的会话才成桶，闲壳在跑不算）。
 * 观测态三值（cr-802 光环偶发消失根修）：port 缺席 = []（无编排面是稳定部署
 * 形态——确定无活跃面）；探测全部失败（有壳在场但一帧未答）= null（本拍无
 * 活跃面数据——观测失败≠没在跑；此前聚成空集会让 runs/snapshot digest 步进，
 * 前端把运行中条目清掉 = 光环消失，下一拍观测恢复才回来——「偶发」形态的
 * 宿主侧源头）。部分失败 = 精确集（成功壳照答，退出中壳本拍缺席）。 */
export type ActivityProjection = ActivityEntry[] | null;

function activityEntry(agentId: string, conversationId: string, run: RunStateRunBucket | undefined, queue: ActivityEntry['queue'], pending: ActivityEntry['pending']): ActivityEntry {
  return {
    agentId,
    conversationId,
    handle: conversationId === agentId ? agentId : conversationId + '~' + agentId,
    ...(run !== undefined ? { run } : {}),
    queue,
    pending,
  };
}

/** 活跃面读面单源（cr-598 提为共享件；cr-824 批二）：poller 镜像在场 → 读它
 *  （宿主内存，零现探、无观测失败态——cr-802 的 null 两难随失败态一起消解：
 *  镜像不会 null）；缺席 → collectActivity 现探（独立形态/旧接线）。
 *  runs/snapshot 直接出分桶；conversation/stats、session/history 经 activeRunsOf
 *  拍平。 */
export function activityOf(deps: FaceOpsDeps): Promise<ActivityProjection> {
  if (deps.pollerSnapshot !== undefined) {
    const snap = deps.pollerSnapshot();
    if (snap !== null) {
      const activity: ActivityEntry[] = [];
      for (const [agentId, s] of snap) {
        // 镜像件是每拍整体替换的不可变快照——直接引用，不复制
        for (const c of s.conversations) activity.push(activityEntry(agentId, c.conversationId, c.run, c.queue, c.pending));
      }
      return Promise.resolve(activity);
    }
  }
  return collectActivity(deps);
}

/** 在跑 run 集（分桶拍平——只取 run 在场的桶）：conversation/stats 与
 *  session/history 的活跃集口径（cr-1611：两读面载荷形状不变，只换数据源）。 */
export async function activeRunsOf(deps: FaceOpsDeps): Promise<Array<{ agentId: string; conversationId: string; runId: string | null; startedAt: number }> | null> {
  const activity = await activityOf(deps);
  if (activity === null) return null;
  return activity.flatMap((a) => a.run !== undefined
    ? [{ agentId: a.agentId, conversationId: a.conversationId, runId: a.run.runId, startedAt: a.run.startedAt }]
    : []);
}

/** run-state 回执 → 会话活动条目（现探退路的容错抄写——镜像路径不经此处）：
 *  cr-1611 分桶回执 conversations[] 优先；老壳 runs[]（cr-746 per-门）回填无相位
 *  的桶；更老的单 run 顶层字段兼容。形状不符的条目丢弃。 */
function bucketsOfRunState(st: { busy?: unknown; conversationId?: unknown; runId?: unknown; startedAt?: unknown; runs?: unknown; conversations?: unknown } | null, agentId: string): ActivityEntry[] {
  if (Array.isArray(st?.conversations)) {
    return (st.conversations as Array<Record<string, unknown> | null>).flatMap((c) => {
      if (c === null || typeof c !== 'object' || typeof c.conversationId !== 'string' || c.conversationId === '') return [];
      return [activityEntry(agentId, c.conversationId,
        c.run !== null && typeof c.run === 'object' ? c.run as RunStateRunBucket : undefined,
        Array.isArray(c.queue) ? (c.queue as ActivityEntry['queue']) : [],
        Array.isArray(c.pending) ? (c.pending as ActivityEntry['pending']) : [])];
    });
  }
  const runs: unknown = Array.isArray(st?.runs)
    ? st.runs
    : st?.busy === true && typeof st.conversationId === 'string' && st.conversationId !== ''
      ? [{ conversationId: st.conversationId, runId: st.runId, startedAt: st.startedAt }]
      : [];
  return (runs as Array<Record<string, unknown>>).flatMap((r) => typeof r.conversationId === 'string' && r.conversationId !== ''
    ? [activityEntry(agentId, r.conversationId,
      { runId: typeof r.runId === 'string' && r.runId !== '' ? r.runId : null, startedAt: typeof r.startedAt === 'number' ? r.startedAt : 0 },
      [], [])]
    : []);
}

export async function collectActivity(deps: FaceOpsDeps): Promise<ActivityProjection> {
  const activity: ActivityEntry[] = [];
  const port = deps.shellPort?.() ?? null;
  if (port === null) return [];
  // 活壳清单 + 控制通道（cr-675）：优先编排面统一入口（盘上活锁壳——宿主换代
  // 后的孤壳仍在跑 run，活跃面不能因换代而空）；无统一入口时退回句柄池枚举。
  const unified = port.control;
  const shells: Array<{ agentId: string; control(frame: Record<string, unknown>): Promise<unknown> }> = [];
  if (unified !== undefined && port.liveShellIds !== undefined) {
    for (const agentId of [...port.liveShellIds()].sort()) {
      shells.push({ agentId, control: (frame) => unified(agentId, frame) });
    }
  } else if (port.handles !== undefined) {
    for (const [agentId, handle] of [...port.handles().entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      shells.push({ agentId, control: (frame) => handle.control(frame) });
    }
  }
  let probed = 0;
  for (const { agentId, control } of shells) {
    try {
      const st = await control({ ctrl: 'admin', agentId, op: 'run-state' }) as Parameters<typeof bucketsOfRunState>[0];
      probed += 1;
      activity.push(...bucketsOfRunState(st, agentId));
    } catch { /* 壳在退出/本拍不可观测——跳过（观测失败≠没在跑） */ }
  }
  // 有壳在场但一帧未答 = 本拍无活跃面数据（null）——调用方沿用上一拍投影
  if (shells.length > 0 && probed === 0) return null;
  return activity;
}

/** 定时任务面（ctx.timers = 宿主 timers 行；行缺席 = fail-loud）。条目恒归属
 *  Agent——agentId 必填（cr-1861：全局 owner〔不带 agentId = 全局条目〕与
 *  timer/list〔跨 owner 清单〕随全局定时任务退役） */
function registerTimers(web: WebFace, ctx: Context): void {
  const timers = (): {
    entries(owner: string): TimerEntry[];
    save(owner: string, entries: TimerEntry[]): void;
    triggerNow(owner: string, entryId: string): boolean;
  } => {
    const service = ctx.get('timers') as ReturnType<typeof timers> | undefined;
    if (service === undefined) throw new Error('timers 服务未装配（timers 行不在宿主行集）——定时任务面不可用');
    return service;
  };

  web.registerRpc('timer/entries', (params) => {
    const owner = reqStr(obj(params), 'agentId');
    return { owner, entries: timers().entries(owner) };
  });
  web.registerRpc('timer/save', (params) => {
    const p = obj(params);
    const owner = reqStr(p, 'agentId');
    timers().save(owner, validateTimerEntries(p.entries));
    return { saved: true, owner };
  });
  web.registerRpc('timer/trigger', (params) => {
    const p = obj(params);
    return { triggered: timers().triggerNow(reqStr(p, 'agentId'), reqStr(p, 'entryId')) };
  });
}

/** 身份目录面：预设清单（标签轴 cr-484 已退役、tags 目录随 cr-953 退役）。头像
 *  字段与 agents/list 名册同口径（cr-1739：预设不进名册〔cr-607〕，头像经本面
 *  下发——模板自带 / 数据根活体，avatarFieldsOf 单源） */
function registerIdentity(web: WebFace, deps: Pick<FaceOpsDeps, 'dataRoot'>): void {
  web.registerRpc('agents/presets', () => ({
    presets: listTemplates().map((t) => ({
      id: t.config.id,
      name: t.config.name ?? t.label,
      label: t.label,
      description: t.description ?? '',
      default: t.default === true,
      ...avatarFieldsOf(deps.dataRoot, t.config.id, TEMPLATE_DIR),
    })),
  }));
}

/** SKILL.md 前置元数据（name / description 两行；缺省回落目录名） */
function readSkillManifest(dir: string, dirName: string): { name: string; description: string; dirName: string } {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8'); } catch { /* 目录里没有 SKILL.md */ }
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const field = (name: string): string | undefined => {
    const m = new RegExp('^' + name + '\\s*:\\s*(.+)$', 'm').exec(front);
    return m?.[1]?.trim().replace(/^['"]|['"]$/g, '');
  };
  return { name: field('name') ?? dirName, description: field('description') ?? '', dirName };
}

/** 技能目录：全局 <root>/skills 与 Agent 专属 <root>/files/<agentId>/skills（ac-skill 同布局） */
function scanSkills(root: string): Array<{ name: string; description: string; dirName: string }> {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory()).map((e) => readSkillManifest(path.join(root, e.name), e.name));
}


/**
 * 工作区技能组（主线 ac-skill-core WORKSPACE_SKILL_DIRS 同清单——
 * .claude/skills / .github/skills / skills / .agents/skills / .dsh/skills，
 * 先命中先得）：线形拍平随条目附 dir/location（主线 web-api skills/list
 * 同形——前端来源徽章数据面）。
 */
const WORKSPACE_SKILL_DIRS = ['.claude/skills', '.github/skills', 'skills', '.agents/skills', '.dsh/skills'];

function scanWorkspaceSkills(wsRoot: string): Array<{ name: string; description: string; dirName: string; dir: string; location: string }> {
  const out: Array<{ name: string; description: string; dirName: string; dir: string; location: string }> = [];
  const seen = new Set<string>();
  const locationPrefix = wsRoot.replace(/\\/g, '/');
  for (const rel of WORKSPACE_SKILL_DIRS) {
    for (const s of scanSkills(path.join(wsRoot, ...rel.split('/')))) {
      if (seen.has(s.name)) continue; // 跨组同名：先命中先得（主线同语义）
      seen.add(s.name);
      out.push({ ...s, dir: rel, location: locationPrefix + '/' + rel });
    }
  }
  return out;
}

function registerSkills(web: WebFace, deps: FaceOpsDeps): void {
  web.registerRpc('skills/list', (params) => {
    const p = obj(params);
    const agentId = optStr(p.agentId);
    // 会话挂载工作区根（cr-627 语义，单源 = ac-host-rows workspace-files.ts）
    const wsRoot = conversationWorkspaceRoot(deps.dataRoot, optStr(p.conversationId));
    return {
      skills: {
        global: scanSkills(path.join(deps.dataRoot, 'skills')),
        own: agentId !== undefined ? scanSkills(path.join(deps.dataRoot, 'files', agentId, 'skills')) : [],
        // 会话挂载工作区的约定目录技能（主线 web-api skills/list 线形同形）
        workspace: wsRoot !== null ? scanWorkspaceSkills(wsRoot) : [],
      },
    };
  });
}

/** 文件快照读面（同一 owning 实现：<root>/file-snapshots 的 SnapshotStore） */
function registerSnapshots(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  const store = new SnapshotStore({ root: path.join(deps.dataRoot, 'file-snapshots') });
  // 磁盘终版读取（无快照存量文件的重建数据源）：准入闸与 owning 行同源——
  // 上限取 settings.fileSnapshots.maxBytes（缺省 SNAPSHOT_MAX_BYTES）。
  // cr-1653：实现下沉纯库 SnapshotStore.readCurrent（此前此处与壳内服务各一份）
  const limitOf = (): number => {
    const config = ctx.get('config') as { get<T>(key: string): T | undefined } | undefined;
    const layer = config?.get<Record<string, unknown>>('settings.fileSnapshots');
    const v = layer?.maxBytes;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : SNAPSHOT_MAX_BYTES;
  };
  const readCurrent = (absPath: string): string | null => {
    store.maxBytes = limitOf();
    return store.readCurrent(absPath);
  };
  // metaOnly（cr-1822）：文件编辑面板只要路径清单——不逐条读快照全文
  web.registerRpc('fileSnapshots/list', (params) => {
    const p = obj(params);
    return { snapshots: store.list(reqStr(p, 'conversationId'), p.metaOnly === true) };
  });
  web.registerRpc('fileSnapshots/read-current', (params) => {
    const p = obj(params);
    const paths = Array.isArray(p.paths) ? (p.paths as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    const contents: Record<string, string | null> = {};
    for (const abs of paths.slice(0, 200)) contents[abs] = readCurrent(abs);
    return { contents };
  });
}

/** pathKey（32 位）/ 内容哈希（64 位）的目录名形态闸——两者都作路径段拼进
 *  <root>/file-versions/，形态不符即拒，杜绝 ../ 穿越（纯十六进制是 VersionStore 既有口径） */
function reqHex(source: Record<string, unknown>, key: string, len: 32 | 64): string {
  const v = reqStr(source, key);
  if (v.length !== len || !/^[0-9a-f]+$/.test(v)) throw new Error('参数 ' + key + ' 形态非法（须为 ' + len + ' 位十六进制）');
  return v;
}

/** 文件版本链读面（cr-1664）：同一 owning 实现 ac-file-snapshots 的 VersionStore，
 *  直读落盘链——壳内 fileVersions 行不必在场（版本链是落盘事实）。面板「全时间线」
 *  的数据源：跨会话/跨 Agent 的版本变迁 + 任两版 diff / 单版全文。
 *  agentName 经 displayNameOf（name ?? description）解析；两者皆缺 / 外部修改
 *（agent:null）不带该字段——前端回落 agent id / 「外部修改」。 */
function registerFileVersions(web: WebFace, deps: FaceOpsDeps): void {
  const store = new VersionStore({ root: path.join(deps.dataRoot, 'file-versions') });
  web.registerRpc('fileVersions/chain', (params) => {
    const p = obj(params);
    // 路径口径：absPath 直用；path 绝对形态直用；相对形态按会话挂载工作区 /
    // Agent 基准解析（resolveWorkspaceFile 单源——workspace/open-local 同源，
    // cr-827）；定位不到 = 抛（前端视为无链）
    const raw = optStr(p.absPath) ?? reqStr(p, 'path');
    let absPath = raw;
    if (!path.isAbsolute(raw)) {
      const agentId = optStr(p.agentId);
      const conversationId = optStr(p.conversationId);
      absPath = resolveWorkspaceFile(
        deps.dataRoot,
        raw,
        agentId !== undefined || conversationId !== undefined
          ? { ...(agentId !== undefined ? { agentId } : {}), ...(conversationId !== undefined ? { conversationId } : {}) }
          : undefined,
      );
    }
    const pathKey = versionPathKey(absPath);
    // 显示名按 agent 去重解析（readAgentConfig 是盘读——链上同一 Agent 多条只读一次）
    const names = new Map<string, string | undefined>();
    const nameOf = (agent: string): string | undefined => {
      if (!names.has(agent)) names.set(agent, displayNameOf(readAgentConfig(deps.dataRoot, agent) ?? undefined));
      return names.get(agent);
    };
    const entries = store.readChain(pathKey).map((e) => {
      if (e.agent === null) return { ...e };
      const name = nameOf(e.agent);
      return { ...e, ...(name !== undefined ? { agentName: name } : {}) };
    });
    // limits = GC 双限单源（读面诚实性：链长达上限 / 整链临近保留期由前端据此标注）
    return { pathKey, absPath, entries, limits: GC_DEFAULTS };
  });
  web.registerRpc('fileVersions/diff', (params) => {
    const p = obj(params);
    const pathKey = reqHex(p, 'pathKey', 32);
    const before = store.readBlob(pathKey, reqHex(p, 'from', 64));
    const after = store.readBlob(pathKey, reqHex(p, 'to', 64));
    if (before === null || after === null) return { available: false };
    // 上下文行数 3 = cr-1653 拒绝引导同口径
    // cr-1827：同一比对结果两形态并出——lines（结构化：kind / 双行号 / 文本，渲染面
    // 直取，不再从文本反解析）+ diff（文本契约不变：提示词 / 版本保护消费面）
    const r = generateDiffLines(before, after, 3);
    return { available: true, lines: r.lines, diff: formatDiffLines(r.lines), added: r.diffAdded, removed: r.diffRemoved };
  });
  web.registerRpc('fileVersions/content', (params) => {
    const p = obj(params);
    const content = store.readBlob(reqHex(p, 'pathKey', 32), reqHex(p, 'hash', 64));
    return content === null ? { available: false } : { available: true, content };
  });
}

/** 用量汇总（ctx.usage = ac-usage 行零改动导入；形状与主线 web-api 逐字段一致） */
function registerUsage(web: WebFace, ctx: Context): void {
  web.registerRpc('usage/tokens', () => {
    const usage = ctx.get('usage') as
      | {
          byAgent(): unknown; byModel(): unknown; byDay(): unknown; byDayHour(): unknown; byDayModel(): unknown;
          byDayPair(): unknown; byConversation(): unknown; byPair(): unknown;
          bySelfSession(): unknown; totals(): unknown;
        }
      | undefined;
    if (usage === undefined) throw new Error('usage 服务未装配（usage 行不在宿主行集）——用量面不可用');
    return {
      byAgent: usage.byAgent(),
      byModel: usage.byModel(),
      byDay: usage.byDay(),
      byDayHour: usage.byDayHour(),
      byDayModel: usage.byDayModel(),
      byDayPair: usage.byDayPair(),
      byConversation: usage.byConversation(),
      byPair: usage.byPair(),
      bySelfSession: usage.bySelfSession(),
      totals: usage.totals(),
    };
  });
}

/** 版本面：仓库 package.json + CHANGELOG.md（自更新通道 preview 轨道没有 → 显式报告） */
function registerSystem(web: WebFace, deps: FaceOpsDeps): void {
  const readVersion = (): { current: string; name: string } => {
    // 版本单源：AGENTCHAT_VERSION_JSON（bundle 形态 env 注入）> repoRoot 显式 > 包相对缺省
    const anchorFile = deps.repoRoot !== undefined ? path.join(deps.repoRoot, 'package.json') : VERSION_ANCHOR();
    try {
      const pkg = JSON.parse(fs.readFileSync(anchorFile, 'utf-8')) as {
        version?: string; name?: string;
      };
      return { current: typeof pkg.version === 'string' ? pkg.version : '0.0.0', name: typeof pkg.name === 'string' ? pkg.name : 'agentchat' };
    } catch {
      return { current: '0.0.0', name: 'agentchat' };
    }
  };
  web.registerRpc('system/version', () => readVersion());
  // 更新检查：preview 轨道无「发布清单」通道（更新 = git pull + supervisor 重启），
  // checkFailed 显式上报而不是垫一个假的「已是最新」
  web.registerRpc('system/version-check', () => ({
    ...readVersion(),
    latest: null,
    hasUpdate: false,
    latestUrl: null,
    checkFailed: true,
    note: 'preview 轨道无自更新通道：更新 = git pull + 重启 pnpm dev（supervised）',
  }));
  web.registerRpc('system/version-changelog', () => {
    try {
      return { content: fs.readFileSync(path.join((deps.repoRoot ?? DEFAULT_REPO_ROOT()), 'CHANGELOG.md'), 'utf-8') };
    } catch {
      return { content: '' };
    }
  });
  web.registerRpc('system/version-update', () => {
    throw new Error('preview 轨道无自更新通道：更新 = git pull + 重启 pnpm dev（supervised）');
  });
}

/** 事件治理面（cr-826 目录数据化）：policy 写口 + 目录三面。
 *  目录数据源 = tool-catalog.json 快照（生成器真装配 dump——壳树注册面
 *  单源派生）∪ 宿主树活态（宿主自有行现算——两树并集，同名事件
 *  listeners 追加）。治理键 owner 原文两侧一致（fiber 名）。 */
function registerEvents(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  web.registerRpc('events/policy-set', async (params) => {
    const p = obj(params);
    const policy = ctx.get('eventPolicy') as { setPolicy(key: string, disabled: boolean): Promise<string[]> } | undefined;
    if (policy === undefined) throw new Error('eventPolicy 服务未装配（事件治理面不可用）');
    const key = reqStr(p, 'key');
    const disabled = p.disabled !== false;
    const next = await policy.setPolicy(key, disabled);
    return {
      set: true, key, disabled, disabledList: next,
      note: disabled
        ? '停用已写入 config events.disabled：后续注册即被吞；boot 期已注册条目需重启进程生效。'
        : '启用已写入——重启进程后恢复注册。',
    };
  });

  /** 宿主树活态注册面（_hooks 私有读——与 ac-event-policy 同款立场；
   *  过滤 internal/* 与快照同口径） */
  const liveHostEvents = (): Array<{ name: string; listeners: Array<{ owner: string; prepend: boolean; global: boolean; description?: string }> }> => {
    const out: Array<{ name: string; listeners: Array<{ owner: string; prepend: boolean; global: boolean; description?: string }> }> = [];
    const hooksTable = ctx.events as unknown as { _hooks: Record<string, Array<{ ctx?: { fiber?: { name?: string } }; prepend?: unknown; global?: unknown; description?: unknown }>> };
    for (const [name, hooks] of Object.entries(hooksTable._hooks)) {
      if (name.startsWith('internal/')) continue;
      if (!Array.isArray(hooks) || hooks.length === 0) continue;
      out.push({
        name,
        listeners: hooks.map((h) => ({
          owner: h.ctx?.fiber?.name ?? '(anonymous)',
          prepend: h.prepend === true,
          global: h.global === true,
          ...(typeof h.description === 'string' && h.description !== '' ? { description: h.description } : {}),
        })),
      });
    }
    return out;
  };

  web.registerRpc('events/listeners', () => {
    const byName = new Map<string, { name: string; listeners: Array<Record<string, unknown>> }>();
    for (const e of readCatalogSnapshot(deps.catalogFile).events) {
      byName.set(e.name, { name: e.name, listeners: [...e.listeners] });
    }
    for (const e of liveHostEvents()) {
      const merged = byName.get(e.name);
      if (merged === undefined) byName.set(e.name, { name: e.name, listeners: [...e.listeners] });
      else merged.listeners.push(...e.listeners);
    }
    return { events: [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1)) };
  });

  web.registerRpc('events/descriptions', () => {
    // 静态声明目录（builtin 源）∪ 动态插件（session 源——宿主侧无装载面，
    // 动态行卸载即失，快照不含；此处仅 builtin 面，与生成器口径一致）
    return { descriptions: readCatalogSnapshot(deps.catalogFile).eventDescs };
  });

  web.registerRpc('events/policy-list', () => {
    const policy = ctx.get('eventPolicy') as { disabledKeys(): Set<string> } | undefined;
    const disabled = policy !== undefined ? [...policy.disabledKeys()].sort() : [];
    const live = new Set<string>();
    for (const e of readCatalogSnapshot(deps.catalogFile).events) {
      for (const l of e.listeners) live.add(String(l.owner) + '::' + e.name);
    }
    for (const e of liveHostEvents()) {
      for (const l of e.listeners) live.add(l.owner + '::' + e.name);
    }
    return { disabled, live: [...live].sort() };
  });
}


/** 默认行集目录（apps/catalog/row-catalog.json） */
export const DEFAULT_CATALOG_FILE = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

/**
 * 工作区域（cr-568）：本机目录浏览 / 原生文件夹选择 / 系统打开。
 * 原生编排复用 ac-workspace 的纯模块（native-dialog / native-open——同一实现，
 * 不写第二份平台分支）；preview 无 workspace 行 → 树基准 = 数据根 / Agent 空间。
 */
function registerWorkspace(web: WebFace, deps: FaceOpsDeps): void {
  /** 快捷根：Windows 盘符 + 用户主目录（浏览弹窗空 path 的入口） */
  const roots = (): Array<{ name: string; path: string }> => {
    const out: Array<{ name: string; path: string }> = [];
    if (process.platform === 'win32') {
      for (let c = 65; c <= 90; c += 1) {
        const drive = String.fromCharCode(c) + ':\\';
        if (fs.existsSync(drive)) out.push({ name: drive.slice(0, 2), path: drive });
      }
    } else {
      out.push({ name: '/', path: '/' });
    }
    const home = process.env.USERPROFILE ?? process.env.HOME;
    if (home !== undefined && fs.existsSync(home)) out.push({ name: '主目录', path: home });
    // 已登记工作区（cr-583：主线 browseRoots 同义——登记表缺席 = 空集不追加）
    for (const w of listWorkspaces(deps.dataRoot)) out.push({ name: '工作区：' + w.name, path: w.path });
    return out;
  };

  web.registerRpc('workspace/browse-dirs', (params) => {
    const p = obj(params);
    const want = typeof p.path === 'string' ? p.path : '';
    if (want === '') return { path: '', roots: roots(), dirs: [] };
    if (!path.isAbsolute(want)) return { path: want, dirs: [], error: '须为绝对路径' };
    const target = path.resolve(want);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch (err: unknown) {
      return { path: target, parent: path.dirname(target), dirs: [], error: err instanceof Error ? err.message : String(err) };
    }
    const dirs: Array<{ name: string; path: string }> = [];
    const files: Array<{ name: string; path: string }> = [];
    for (const e of entries) {
      if (e.isDirectory()) dirs.push({ name: e.name, path: path.join(target, e.name) });
      else if (p.files === true && e.isFile()) files.push({ name: e.name, path: path.join(target, e.name) });
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => a.name.localeCompare(b.name));
    const parent = path.dirname(target);
    return {
      path: target,
      ...(parent !== target ? { parent } : {}),
      dirs,
      ...(p.files === true ? { files } : {}),
    };
  });

  // 原生文件夹选择（系统对话框；结果三态 path / cancelled / error——与主线同形）
  web.registerRpc('workspace/pick-folder', async (params) => runNativePickFolder({ title: optStr(obj(params).title) }));

  // 本地打开文件（系统默认程序）：定位与守卫同读面单源 resolveWorkspaceFile
  //（数据根快路径 → 会话挂载工作区/Agent 基准推导——与 /api/workspace/raw
  //  同源；前端文件编辑卡传的相对路径按挂载工作区解析，此前恒按数据根
  // 解析致挂载工作区文件打不开，cr-827）
  web.registerRpc('workspace/open-local', async (params) => {
    const p = obj(params);
    const raw = reqStr(p, 'path');
    const agentId = optStr(p.agentId);
    const conversationId = optStr(p.conversationId);
    let file: string;
    try {
      file = resolveWorkspaceFile(
        deps.dataRoot,
        raw,
        agentId !== undefined || conversationId !== undefined
          ? { ...(agentId !== undefined ? { agentId } : {}), ...(conversationId !== undefined ? { conversationId } : {}) }
          : undefined,
      );
    } catch {
      return { error: '文件不存在或不可读：' + raw };
    }
    return runNativeOpen(file, { select: false });
  });

  // 「打开方式」目标清单（cr-829）：解析 map 投影（每进程一次惰性解析，
  // 点击不重探测——纯模块行为面由 open-targets.test.ts 锁）；前端按 kind
  // 过滤（notepad 只能开文件、terminal 只能开目录）
  web.registerRpc('workspace/open-targets', async () => {
    const map = await resolveOpenTargets();
    const targets = await Promise.all([...map.values()].map(async (t) => ({
      id: t.id,
      label: t.label,
      kind: t.kind,
      // 真实应用图标（win exe 提取 dataURL；null = 无——前端回落线性图标）
      icon: await targetIconOf(t),
    })));
    return { targets };
  });

  // 文件关联图标批量查询（cr-833）：树内出现的扩展名清单 → 原生关联图标
  // dataURL（null = 无关联/非 win——前端回落静态表）。ext 白名单拒键注入；
  // 每扩展名一次注册表决议 + 提取，进程内缓存（树刷新零重复查询）。
  web.registerRpc('workspace/assoc-icons', async (params) => {
    const p = obj(params);
    const extsRaw = Array.isArray(p.exts) ? p.exts : [];
    const exts = [...new Set(extsRaw.filter((e): e is string => typeof e === 'string' && /^[a-z0-9]{1,16}$/i.test(e)))].slice(0, 64);
    const icons: Record<string, string | null> = {};
    const dirIcon = await folderIconOf().catch(() => null);
    await Promise.all(exts.map(async (ext) => {
      icons[ext.toLowerCase()] = await assocIconOfExt(ext.toLowerCase()).catch(() => null);
    }));
    return { icons, dirIcon };
  });

  // 指定应用打开（cr-829）：id = 目录表条目；路径定位同 open-local 单源
  // （文件 resolveWorkspaceFile / 目录 = 树基准推导——与 open-dir 同源）。
  // 启动遇 ENOENT 重解析该条目一次（自愈），证不出 → error。
  web.registerRpc('workspace/open-with', async (params) => {
    const p = obj(params);
    const id = reqStr(p, 'id');
    const agentId = optStr(p.agentId);
    const conversationId = optStr(p.conversationId);
    const context = agentId !== undefined || conversationId !== undefined
      ? { ...(agentId !== undefined ? { agentId } : {}), ...(conversationId !== undefined ? { conversationId } : {}) }
      : undefined;
    // 定位：dir:true = 目录目标（树基准推导，path 缺席合法——open-dir 同源）；
    // 否则按文件定位（resolveWorkspaceFile 单源）
    let absPath: string;
    if (p.dir === true) {
      absPath = workspaceTreeBase(deps.dataRoot, context).dir;
      try {
        if (!fs.statSync(absPath).isDirectory()) return { error: '目标不是文件夹：' + absPath };
      } catch {
        return { error: '文件夹不存在或不可访问：' + absPath };
      }
    } else {
      const raw = reqStr(p, 'path');
      try {
        absPath = resolveWorkspaceFile(deps.dataRoot, raw, context);
      } catch {
        return { error: '文件不存在或不可读：' + raw };
      }
    }
    const map = await resolveOpenTargets();
    const target = map.get(id);
    if (target === undefined) return { error: '应用不可用：' + id };
    if (p.dir === true && target.kind === 'file') return { error: target.label + ' 不能打开目录' };
    if (p.dir !== true && target.kind === 'dir') return { error: target.label + ' 不能打开文件' };
    const first = await runOpenWith(target, absPath, { isDir: p.dir === true });
    if (first.error !== undefined && /ENOENT/i.test(first.error)) {
      const fresh = await refreshTarget(id);
      if (fresh !== null) return runOpenWith(fresh, absPath, { isDir: p.dir === true });
      return { error: '应用已不可用（启动器失效）：' + target.label };
    }
    return first;
  });

  // 本地资源管理器（workspace/open-dir）：workspaceId = 登记工作区；缺席按
  // 树基准推导（会话挂载工作区 > Agent 空间 > 数据根——与树面板同源，
  // cr-676；此前恒开 Agent 空间/数据根，登记工作区点了开错文件夹）
  web.registerRpc('workspace/open-dir', async (params) => {
    const p = obj(params);
    const workspaceId = optStr(p.workspaceId);
    const registered = workspaceId !== undefined ? workspacePathOf(deps.dataRoot, workspaceId) : null;
    if (workspaceId !== undefined && registered === null) return { error: '工作区不存在：' + workspaceId };
    const agentId = optStr(p.agentId);
    const conversationId = optStr(p.conversationId);
    const dir = registered ?? workspaceTreeBase(deps.dataRoot, {
      ...(agentId !== undefined ? { agentId } : {}),
      ...(conversationId !== undefined ? { conversationId } : {}),
    }).dir;
    try {
      if (!fs.statSync(dir).isDirectory()) return { error: '目标不是文件夹：' + dir };
    } catch {
      return { error: '文件夹不存在或不可访问：' + dir };
    }
    return runNativeOpen(dir, { select: false });
  });
}

/**
 * 插件目录面（cr-568）：preview 形态的语义裁定——
 *   插件 = **行集条目**（宿主行 + 壳行），第三方代码零宿主驻留（R0a）；
 *   builtin 组 = 行集目录（assembled = 该行在宿主树），local 组 = 安装态 +
 *   待审暂存；plugin/load|unload 在宿主无意义（装载发生在壳 boot），patch-*
 *   机制已整体退役（cr-485）——两条都以可读原因 fail-loud，不空转。
 */
function registerPlugin(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  const registry = (): {
    listInstalled(): Array<Record<string, unknown>>;
    stagingRecords(): Array<Record<string, unknown>>;
  } => {
    const service = ctx.get('pluginRegistry') as ReturnType<typeof registry> | undefined;
    if (service === undefined) throw new Error('pluginRegistry 服务未装配（plugin-registry 行不在宿主行集）——插件面不可用');
    return service;
  };

  web.registerRpc('plugin/catalog', () => {
    const catalog = readCatalog((deps.catalogFile ?? DEFAULT_CATALOG_FILE));
    const builtin = catalog.rows
      .slice()
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((r) => ({
        name: r.id,
        ...(r.description !== undefined ? { description: r.description } : {}),
        assembled: r.tree === 'host',
        fibers: 0,
        entryId: r.id,
      }));
    const local = registry().listInstalled().map((rec) => ({
      name: String(rec.name ?? ''),
      ...(typeof rec.version === 'string' ? { version: rec.version } : {}),
      ...(typeof rec.description === 'string' ? { description: rec.description } : {}),
      ...(typeof rec.owner === 'string' ? { owner: rec.owner } : {}),
      ...(typeof rec.dir === 'string' ? { dir: rec.dir } : {}),
      state: 'installed' as const,
    }));
    const pending = registry().stagingRecords().map((rec) => ({
      pendingId: String(rec.id ?? ''),
      name: String((rec.manifest as { name?: unknown } | undefined)?.name ?? rec.name ?? ''),
      version: String((rec.manifest as { version?: unknown } | undefined)?.version ?? ''),
      owner: String(rec.owner ?? ''),
      requiredGrants: Array.isArray(rec.requiredGrants) ? rec.requiredGrants : [],
      createdAt: String(rec.createdAt ?? ''),
    }));
    return {
      builtin,
      local,
      pending,
      note: 'preview 形态：插件 = 行集条目（宿主行 + 壳行），第三方代码不驻留宿主（装载发生在壳 boot）；安装走上架人审（plugin/stage → plugin/approve）。',
    };
  });

  web.registerRpc('plugin/load', () => {
    throw new Error('宿主不装载第三方代码（R0a）：preview 的插件装载发生在壳 boot（安装态 → 行集条目 → 壳内动态 import）。请用 plugin/stage → plugin/approve 安装。');
  });
  web.registerRpc('plugin/unload', () => {
    throw new Error('宿主不驻留第三方代码，无「卸载已装载实例」语义：永久卸载用 plugin/uninstall；会话级装卸由壳内 plugin-dev 行的工具面完成。');
  });
  for (const method of ['plugin/patch-list', 'plugin/patch-set', 'plugin/patch-reset']) {
    web.registerRpc(method, () => {
      throw new Error('patch 机制已整体退役（cr-485）：行集偏好改用 rows/list|rows/set|rows/reset（恒冷生效）。');
    });
  }
}

/** 发现面回包：models = 裸名清单（既有消费方口径不变——ChatInput 菜单补拉 / Agent 面）；modelMeta = 端点暴露的上下文窗口（cr-1881） */
interface DiscoveredModels {
  models: string[];
  modelMeta: Record<string, { contextWindow?: number } | undefined>;
}

/** 自定义请求头宽容归一（只收 string 值项；与 ac-llm-pool normalizePoolHeaders 同语义——宿主不 import 注册行实现面） */
function headersOf(raw: unknown): Record<string, string> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string') out[k] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 协议库 listModels 的参数形状（四库同形） */
type ListModelsParams = { api_key?: string; headers?: Record<string, string>; signal?: AbortSignal };

/**
 * 模型清单探测：按连接协议直构协议库 listModels（端点路径 / 鉴权头 / 响应
 * 形状的单源在协议库，cr-1881 归一）。此前宿主自写 openai-compat 形态的
 * GET <base>/models + Bearer：anthropic / gemini / ollama 原生协议连接的
 * 「读取模型」恒 404，连接的 headers / authHeader（Azure api-key 形态）不带
 * ——同一次收口。容量元数据随条目回填 modelMeta（端点未暴露的协议为空）；
 * 未知协议按 openai-compat（配置校验在池注册行 fail-loud，此处只是兜底）。
 */
async function discoverModels(conn: {
  protocol: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  authHeader?: string;
}): Promise<DiscoveredModels> {
  const params: ListModelsParams = { api_key: conn.apiKey ?? '', headers: conn.headers, signal: AbortSignal.timeout(15000) };
  const list = (p: { listModels(p: ListModelsParams): Promise<LlmModelEntry[]> }): Promise<LlmModelEntry[]> => p.listModels(params);
  const opts = { baseUrl: conn.baseUrl, headers: conn.headers };
  let entries: LlmModelEntry[];
  switch (conn.protocol) {
    // authHeader：anthropic 库自 cr-1910 消费（'authorization' = Bearer 网关）
    case 'anthropic': entries = await list(new AnthropicCompletions({ ...opts, ...(conn.authHeader ? { authHeader: conn.authHeader as 'x-api-key' | 'authorization' } : {}) })); break;
    case 'gemini': entries = await list(new GeminiCompletions(opts)); break;
    case 'ollama': entries = await list(new OllamaCompletions(opts)); break;
    default: entries = await list(new OpenAICompletions({ ...opts, authHeader: conn.authHeader }));
  }
  const modelMeta: DiscoveredModels['modelMeta'] = {};
  for (const e of entries) if (e.contextWindow !== undefined) modelMeta[e.id] = { contextWindow: e.contextWindow };
  return { models: entries.map((e) => e.id), modelMeta };
}

/** ctx.config 窄接口（池条目读取 + 发现缓存回写——llm/models|probe-vision 注册路径） */
interface PoolConfigFace {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

/** 模型连接面：宿主无 ctx.llm（池在壳内）——按 config.llmProviders 投影给前端；
 *  发现面（llm/models|probe-models|probe-vision）按池 base_url + 凭据探测并回写发现缓存 */
function registerLlm(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  web.registerRpc('llm/providers', () => {
    let pool: Record<string, unknown> = {};
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(deps.dataRoot, 'config.json'), 'utf-8')) as Record<string, unknown>;
      const raw = cfg.llmProviders;
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) pool = raw as Record<string, unknown>;
    } catch { /* 无 config = 空池 */ }
    const names = Object.keys(pool).filter((n) => !n.startsWith('$'));
    const stats = names.map((name) => {
      const entry = pool[name];
      const e = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {};
      const modelsRaw = Array.isArray(e.models) ? e.models : [];
      const models: string[] = [];
      const modelMeta: Record<string, { vision?: boolean; hidden?: boolean; contextWindow?: number }> = {};
      for (const m of modelsRaw) {
        if (typeof m === 'string') { models.push(m); continue; }
        if (m !== null && typeof m === 'object') {
          const item = m as Record<string, unknown>;
          if (typeof item.model !== 'string') continue;
          models.push(item.model);
          const meta: { vision?: boolean; hidden?: boolean; contextWindow?: number } = {};
          if (typeof item.vision === 'boolean') meta.vision = item.vision;
          if (typeof item.hidden === 'boolean') meta.hidden = item.hidden;
          if (typeof item.contextWindow === 'number') meta.contextWindow = item.contextWindow;
          if (Object.keys(meta).length > 0) modelMeta[item.model] = meta;
        }
      }
      return {
        name,
        models,
        // 本进程无 provider 实例（池在壳内）——如实上报，前端以配置为清单源
        instantiated: false,
        ...(typeof e.base_url === 'string' ? { baseUrl: e.base_url } : {}),
        ...(typeof e.protocol === 'string' ? { protocol: e.protocol } : {}),
        ...(Object.keys(modelMeta).length > 0 ? { modelMeta } : {}),
      };
    });
    return { providers: names, stats };
  });

  // 免注册探测（新建弹窗「填 Key 即读清单」）：base_url + api_key 直调，不落缓存。
  // protocol 缺省 openai-compat（cr-39 协议多态）；authHeader / headers 随表单草稿
  // 透传（Azure api-key 形态 / 网关自定义头——cr-1881，与注册路径同取连接参数）
  web.registerRpc('llm/probe-models', async (params) => {
    const p = obj(params);
    return discoverModels({
      protocol: optStr(p.protocol) ?? 'openai-compat',
      baseUrl: reqStr(p, 'base_url'),
      apiKey: optStr(p.api_key) ?? '',
      headers: headersOf(p.headers),
      authHeader: optStr(p.auth_header),
    });
  });

  /** 池条目读取（llm/models 与 llm/probe-vision 注册路径共用）：经 config 服务
   *  窄接口取 llmProviders[name]——服务缺席/连接缺失 fail-loud */
  const poolEntryOf = (name: string): { config: PoolConfigFace; pool: Record<string, unknown>; entry: Record<string, unknown> } => {
    const config = ctx.get('config') as PoolConfigFace | undefined;
    if (config === undefined) throw new Error('config 服务未装配——连接池不可读');
    const pool = config.get<Record<string, unknown>>('llmProviders') ?? {};
    const entry = pool[name];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('连接不存在：' + name);
    return { config, pool, entry: entry as Record<string, unknown> };
  };

  // 池条目发现（ChatInput 打开模型菜单时对无发现缓存的连接补拉一次）：
  // api_key 取凭据侧信道（POOL:<NAME>），清单回写 config.llmProviders[name].models
  web.registerRpc('llm/models', async (params) => {
    const name = reqStr(obj(params), 'name');
    const { config, pool, entry: e } = poolEntryOf(name);
    if (typeof e.base_url !== 'string' || e.base_url === '') throw new Error('连接缺 base_url：' + name);
    const found = await discoverModels({
      protocol: typeof e.protocol === 'string' && e.protocol ? e.protocol : 'openai-compat',
      baseUrl: e.base_url,
      apiKey: createPoolCredentials(deps.dataRoot).get('POOL:' + name),
      headers: headersOf(e.headers),
      authHeader: typeof e.authHeader === 'string' && e.authHeader ? e.authHeader : undefined,
    });
    if (found.models.length === 0) throw new Error('清单端点未返回模型：' + name);
    // 回写合并（cr-1580 2026-12-04）：models 不只是发现缓存——条目还承载手配
    // 元数据（vision/hidden/manual）与手工条目。既有项原样保留，端点新暴露的
    // 名字追加（端点带容量即对象形态 {model, contextWindow}，否则裸名——此前裸名
    // 清单整表覆盖 = 刷新后不保存即丢全部视觉/隐藏标志）；既有项未声明窗口而端点
    // 暴露 → 只补缺不覆盖（手配是刻意声明：网关侧收紧 / 纠正，cr-1881）
    const known = new Map(normalizePoolModels(e.models).map((m) => [m.model, m] as const));
    const merged: unknown[] = (Array.isArray(e.models) ? e.models : []).map((raw) => {
      const k = known.get(typeof raw === 'string' ? raw : String((raw as { model?: unknown }).model ?? ''));
      const w = k === undefined || k.contextWindow !== undefined ? undefined : found.modelMeta[k.model]?.contextWindow;
      return w === undefined ? raw : { ...(typeof raw === 'string' ? { model: raw } : (raw as Record<string, unknown>)), contextWindow: w };
    });
    for (const id of found.models) {
      if (known.has(id)) continue;
      const w = found.modelMeta[id]?.contextWindow;
      merged.push(w === undefined ? id : { model: id, contextWindow: w });
    }
    config.set('llmProviders', { ...pool, [name]: { ...e, models: merged } });
    return found;
  });

  // 视觉能力探测（cr-1580 2026-12-04 补注册）：原实现住主线 ac-web-api，
  // cr-696 旧树退役随包删除，而前端调用面（ui-llm-pool probeLlmVision）一直
  // 在、失败被静默吞——此后新发现的模型不再被自动标视觉，附件在适配层按
  // fail-closed 剥离（多模态模型「看不到图片」）。宿主无 ctx.llm（池在壳内）：
  // 按连接协议直构协议库（探测实现单源——1×1 PNG 最小请求三态：2xx 收图 /
  // 400 拒图 / 其余未知不猜；cr-1910 起 anthropic 协议同样可探测）。
  //   · 免注册（base_url + api_key）：新建弹窗保存前可用，不落任何状态
  //     （仅 openai-compat 线格式——前端此路径不带协议）；
  //   · 注册（provider = 池条目名）：连接参数取 config 条目，api_key 取凭据
  //     侧信道 POOL:<名>；anthropic 的 authHeader='authorization'（Bearer 网关）
  //     透传；gemini / ollama 库尚无 probeVision → fail-loud。
  web.registerRpc('llm/probe-vision', async (params) => {
    const p = obj(params);
    const models = (Array.isArray(p.models) ? p.models : [])
      .filter((m): m is string => typeof m === 'string' && m !== '')
      .slice(0, 50);
    if (models.length === 0) throw new Error('参数 models 缺失（须为非空模型名数组）');
    const baseUrl = optStr(p.base_url);
    // 探测面窄接口（openai / anthropic 两库都有 probeVision + close；探测图与
    // 三态判定在各库单源）
    let client: { probeVision(model: string, params: { signal?: AbortSignal }): Promise<boolean | undefined>; close(): void };
    if (baseUrl !== undefined) {
      if (!/^https?:\/\//i.test(baseUrl)) throw new Error('base_url 须为 http(s) URL');
      const apiKey = optStr(p.api_key);
      client = new OpenAICompletions({ baseUrl, ...(apiKey !== undefined ? { apiKey } : {}) });
    } else {
      const name = reqStr(p, 'provider');
      const { entry: e } = poolEntryOf(name);
      if (typeof e.base_url !== 'string' || e.base_url === '') throw new Error('连接缺 base_url：' + name);
      const protocol = typeof e.protocol === 'string' && e.protocol ? e.protocol : 'openai-compat';
      const entryHeaders = e.headers !== null && typeof e.headers === 'object' && !Array.isArray(e.headers)
        ? { headers: e.headers as Record<string, string> }
        : {};
      const entryAuthHeader = typeof e.authHeader === 'string' && e.authHeader ? e.authHeader : undefined;
      const entryKey = createPoolCredentials(deps.dataRoot).get('POOL:' + name) || undefined;
      // 探测实现按协议分发（探测图与三态判定在协议库单源）：openai-compat /
      // anthropic 可探测；gemini / ollama 库尚无 probeVision → fail-loud 请手标
      //（cr-1910 前此处只认 openai-compat——anthropic 连接的新模型永远标不上视觉）
      if (protocol === 'anthropic') {
        client = new AnthropicCompletions({
          baseUrl: e.base_url,
          ...(entryKey !== undefined ? { apiKey: entryKey } : {}),
          ...entryHeaders,
          ...(entryAuthHeader === 'authorization' ? { authHeader: entryAuthHeader } : {}),
        });
      } else if (protocol === 'openai-compat') {
        client = new OpenAICompletions({
          baseUrl: e.base_url,
          apiKey: entryKey,
          ...entryHeaders,
          ...(entryAuthHeader !== undefined ? { authHeader: entryAuthHeader } : {}),
          api: e.api === 'responses' ? 'responses' : 'completions',
        });
      } else {
        throw new Error('连接 "' + name + '" 协议 "' + protocol + '" 暂无视觉探测实现（仅 openai-compat / anthropic）——请手动标记视觉');
      }
    }
    const results: Record<string, boolean | null> = {};
    try {
      // 并发 4（每模型一次真实补全请求——限流友好；结果按模型名回填）
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, models.length) }, async () => {
          while (cursor < models.length) {
            const model = models[cursor++];
            results[model] = (await client.probeVision(model, { signal: AbortSignal.timeout(30_000) })) ?? null;
          }
        }),
      );
    } finally {
      client.close();
    }

    return { results };
  });
}

// ============================================================
// 会话计量 + 运行矩阵（cr-574）：宿主聚合面——对齐主线 ac-web-api
// sessionTokensPayload 与 runs/snapshot 口径，数据源换 preview 拓扑：
//   session/tokens → 索引活跃代合计 / 账本回放估算（contextTokens）+
//                    usage 覆盖轨 P + P+delta 锚（热面；compactions 走 detail，
//                    cr-1838）
//   runs/snapshot  → user 会话目录扫描（stat 指纹 + 展开读）+
//                    活壳 run-state 控制帧（活跃 run 集）+ digest 短路
// ============================================================

/** runs/snapshot 数据指纹 → digest（主线 web-api 同款 FNV-1a 短哈希） */
function hashFingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function registerRunsFace(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  /** 会话的承载 Agent（agent 域账本在场者——预算分母与回执归属解析）。
   *  journal-only 域也认（cr-714）：会话零终稿（崩溃孤儿 run 只有 journal
   *  步行）时 messages.jsonl 可能缺席——计量与 KV 走势仍在 journal。 */
  const owningAgentOf = (conversationId: string): string | undefined => {
    let agents: fs.Dirent[] = [];
    try { agents = fs.readdirSync(path.join(deps.dataRoot, 'agents'), { withFileTypes: true }); } catch { return undefined; }
    for (const a of agents) {
      // cr-1344：user 域是收信镜像账本（非承载 Agent）——恒非 owning
      if (a.name === 'user' || !a.isDirectory()
        || !fs.existsSync(path.join(deps.dataRoot, 'agents', a.name, 'sessions', conversationId))) {
        continue;
      }
      return a.name;
    }
    return undefined;
  };

  /** 回放口径会话估算（cr-714：主线 estimateReplayTokens 同源）：agent 域
   *  账本 = 完整事实源（入站 user 行 + 自著行含物化段行 steps 轨迹——与
   *  主线 records() 同形状），viewer = 承载 Agent（自著行按注入形状展开
   *  工具调用/结果/reasoning）；概要头计入（与归档阈值同口径，会话占用
   *  单一估算器）。agent 域无行 = 终稿层直估。 */
  const replayTokensOf = (conversationId: string, agentId: string | undefined): number => {
    let total = 0;
    let agentRows = 0;
    for (const dir of conversationDirs(deps.dataRoot, conversationId, { includeJournalOnly: true, redirect: 'session' })) {
      const domain = path.basename(path.dirname(path.dirname(dir)));
      // cr-1344：user 域（收信账本）不进 LLM 回放计量——foldLlmReplay 单域
      // 读语义对齐（回放占用 = agent 域事实；user 域行是投递镜像，计入即双计）
      if (domain === 'user') continue;
      const { rows } = readLedger(dir);
      agentRows += rows.length;
      const facts = readDomainFacts(dir, domain);
      // cr-1245 B2 投影单源：shadow 过滤 + 伪行合成（版本判据 = 行面，
      // cr-1214——此前本面只判 facts.version 漏混合会话伪行）全在
      // ac-archive-core replayProjection（activeOnly 恒 true——回落路径
      // 与索引 activeContextTokens 口径对齐，cr-1191）。摘要头恒 null
      //（cr-1274 V3 单源——archive-summary 行正文在 picked 内计量）。
      const proj = replayProjection(rows, facts, null, {
        activeOnly: true,
        viewer: agentId ?? domain,
      });
      total += replayTokensFor(proj, agentId ?? domain);
    }
    if (agentRows > 0) return total;
    // 终稿层直估（cr-973 读时投影——agent 域无行 = 空会话，0）
    return projectUserReplay(deps.dataRoot, conversationId)
      .reduce((n: number, r: { content: string }) => n + estimateTokens(r.content), 0);
  };

  /** 归档预算分母（cr-1548/1549/1556：解析链与 shell archive budgetsFor 同源
   * resolveArchiveBudgets——会话级 conv-settings 上限、机制桶档键（self /
   * group / reception：Agent 层 → 全局层 → 档缺省）仪表同样识别；全局
   * settings.archive 与 Agent 单元文件分层传入，合成归解析单源；各层取数经
   * settingLayers 读取器与 shell 侧同形——cr-1561。Agent 层保持单元文件直读
   *（配置轴 = 文件文集，与 shell archiveSettingsOf 同源——不经注册表内存态） */
  /** 预算分母解析链的拍级缓存键（cr-1855 热力矩阵：账本行逐行解析分母时，与账本
   *  无关的三项输入按拍一次——Agent 单元文件读 ~2.7ms/次、群名册目录扫 ~0.4ms/次、
   *  全局 settings 深拷贝；203 行逐行调 ≈ 620ms/拍，拍级缓存后只剩会话级 conv-settings
   *  与机制桶判定。单次调用（session/tokens）不传缓存——每拍一建，拍内配置编辑不反映，
   *  分母新鲜度上限 = 指纹的 5 分钟时间桶）。Map.has 区分「未算」与「算得空」。 */
  type BudgetBeatCache = Map<string, unknown>;
  const beatGet = <T>(beat: BudgetBeatCache | undefined, key: string, compute: () => T): T => {
    if (beat === undefined) return compute();
    if (!beat.has(key)) beat.set(key, compute());
    return beat.get(key) as T;
  };
  /**
   * 会话生效模型（cr-1876，仪表分母钳位用）：与壳侧 conversation.modelRefFor 同一求值序
   * （会话模型 conv-settings effective > Agent 配置 model/provider > 池回落）。宿主无会话
   * 服务——两进程各自算自己需要的那份（与 archive 行 estimateOf 注释同口径，不跨进程递话）。
   * 模型不可辨（Agent 配置缺席 / 'mock' 占位 / 无池回落）= undefined → 不钳。
   */
  const modelRefForGauge = (agentId: string, conversationId: string, beat: BudgetBeatCache | undefined, pool: Record<string, unknown> | undefined): { provider?: string; model: string } | undefined => {
    let sessionModel: unknown;
    try {
      const service = ctx.get('convSettings', false) as { get(id: string): Record<string, unknown>; effective?(id: string): Record<string, unknown> } | undefined;
      const read = (service === undefined ? undefined : service.effective ?? service.get) as ((id: string) => Record<string, unknown> | undefined) | undefined;
      const bag = read?.call(service, conversationId);
      sessionModel = bag?.model;
    } catch { /* 非法会话键 = 无会话模型 */ }
    if (typeof sessionModel === 'string' && sessionModel !== '') return splitModelRef(sessionModel);
    const config = beatGet(beat, 'agentcfg:' + agentId, () => readAgentConfig(deps.dataRoot, agentId));
    const direct = typeof config?.model === 'string' && config.model !== '' ? config.model : undefined;
    const declared = typeof config?.provider === 'string' && config.provider !== '' ? config.provider : undefined;
    if (direct !== undefined && direct !== 'mock') return { ...(declared !== undefined ? { provider: declared } : {}), model: direct };
    const fallback = poolFallbackRef(pool, declared);
    return fallback === undefined ? undefined : { provider: declared ?? fallback.provider, model: fallback.model };
  };
  /** 数据根 config.json 的 llmProviders 节（手配 contextWindow 来源；缺席 / 坏文件 → undefined） */
  const poolConfigOf = (): Record<string, unknown> | undefined => {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(deps.dataRoot, 'config.json'), 'utf-8')) as Record<string, unknown>;
      const raw = cfg.llmProviders;
      return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  };
  const archiveBudgetOf = (agentId: string | undefined, conversationId: string, beat?: BudgetBeatCache): number => {
    const layers = settingLayers(ctx, { agentId, conversationId });
    const globalUnit = beatGet(beat, 'global', () => recordOf(layers.globalUnit('archive')));
    const unit = agentId === undefined
      ? undefined
      : beatGet(beat, 'agent:' + agentId, () => recordOf(readAgentConfig(deps.dataRoot, agentId)?.settings?.archive));
    // 模型窗口钳位（cr-1876）：min(配置, 模型窗口)——窗口 = min(池手配 contextWindow, 壳侧
    // 400 自学习 agents/<id>/archive-model-windows.json) 或未知假定 256K；与壳侧 budgetsFor
    // 同一合成函数，分母不与触发口径走散。学习记录读面缺席 = 空表。
    const learned = beatGet(beat, 'learned:' + (agentId ?? ''), () => {
      if (agentId === undefined) return {};
      try {
        return parseLearnedWindows(JSON.parse(fs.readFileSync(path.join(deps.dataRoot, 'agents', agentId, MODEL_WINDOWS_FILE), 'utf-8')) as unknown);
      } catch {
        return {};
      }
    });
    const pool = beatGet(beat, 'pool', () => poolConfigOf());
    const modelWindow = agentId === undefined ? undefined : effectiveModelWindow(modelRefForGauge(agentId, conversationId, beat, pool), pool, learned);
    // 会话级上限（conv-settings 域，宿主行在场时读；非法会话键/服务缺席 = 无覆盖）
    let convMax: number | undefined;
    try {
      const service = ctx.get('convSettings', false) as { get(id: string): Record<string, unknown> } | undefined;
      convMax = archiveMaxTokensOfConvSettings(service?.get(conversationId));
    } catch { /* 会话键非法 = 无会话级覆盖 */ }
    // 机制桶登记面（宿主侧：群名册直读 ac-core-utils 纯读面——宿主无 group
    // 服务；接待登记 = inbound 服务；缺席 = 对应档不识别）
    const groups = beatGet(beat, 'groups', () => listGroupConfigs(deps.dataRoot));
    const inbound = ctx.get('inbound', false) as { isReception?(id: string): boolean } | undefined;
    return resolveArchiveBudgets(unit, conversationId, agentId ?? '', DEFAULT_ARCHIVE_BUDGETS, convMax, globalUnit, {
      isGroupMemberStream: (key) => {
        const sep = key.indexOf('~');
        if (sep <= 0) return false;
        return groups.some((g) => g.id === key.slice(0, sep) && g.members.includes(key.slice(sep + 1)));
      },
      isReception: inbound?.isReception !== undefined ? (key) => inbound.isReception!(key) : undefined,
    }, modelWindow).maxContextTokens;
  };

  // 会话 Token 仪表（cr-714 根修；cr-1160 三口径收敛；cr-1838 热/冷拆分）：
  // 热面（每次收束/切换/轮询都走）= 索引活跃代合计（activeContextTokens，
  // 压缩边界已滤、与 LLM 注入同向）+ usage 覆盖轨单键 + P+delta 锚 + 预算
  // 分母 + 非空判定；索引行缺席/未入账回落 replayTokensOf 全量盘读（保守
  // 上界，行为等价降级）。冷面 = detail:true 才附 compactions（弹层「压缩
  // 历史」区数据源——compactionFactsOf 自带刷新，与热面刷新二选一）。
  // cr-1838 前每次调用附带：compactionFactsOf 二次刷新、byConversation 全表
  // 拷贝取一键、projectUserReplay 全读仅为数消息、owningAgentOf 全 agent
  // 扫描（直答形态前端不传 agentId 时）——头部小 chip 每步付整个看板的钱。
  web.registerRpc('session/tokens', (params) => {
    const p = obj(params);
    const conversationId = reqStr(p, 'conversationId');
    const agentId = optStr(p.agentId) ?? owningAgentOf(conversationId);
    const detail = p.detail === true;
    let promptTokens: number | null = null;
    let speechCount: number | undefined;
    type CompactionFact = { domain: string; generation: number; endTs: number; summaryLen: number | null; stats: { shadowedRows?: number; estimatedTokens?: number } | null };
    const idx = ctx.get('sessionIndex', false) as
      | {
          activeContextTokens(id: string, opts?: { refresh?: boolean }): number | null;
          pdeltaAnchorOf(id: string, opts?: { refresh?: boolean }): { anchorTs: number; estSince: number } | null;
          compactionFactsOf(id: string): CompactionFact[];
          sessionMeta(id: string, opts?: { refresh?: boolean }): { speech: number } | null;
        }
      | undefined;
    let compactions: CompactionFact[] = [];
    if (idx !== undefined) {
      try {
        // 刷新二选一（cr-1160 顺序敏感同源——先刷新后读值，首访不回落全量盘读）：
        // 热面自刷 refresh:true = 增量对账（已入账会话 = stat + 尾读，与
        // session/history 的 fingerprintOf 同款惰性对账；首访 = 全量建索引）；
        // detail 走 compactionFactsOf（内部自带 refreshConversation）。
        if (detail) compactions = idx.compactionFactsOf(conversationId);
        promptTokens = idx.activeContextTokens(conversationId, { refresh: !detail });
        // 非空判定走索引 SQL 聚合（零盘读）；无会话目录（索引行缺席）回落盘读
        speechCount = idx.sessionMeta(conversationId, { refresh: false })?.speech;
      } catch { /* 索引故障回落盘读 */ }
    }
    if (promptTokens === null) promptTokens = replayTokensOf(conversationId, agentId);
    if (speechCount === undefined) speechCount = projectUserReplay(deps.dataRoot, conversationId).length;
    // 覆盖轨 P = usage 桶 lastContextPrompt（单键直取，cr-1838）；桶缺席
    //（usage 行未装 / 会话未入账）回退 journal-settled 盘读取末 run prompt。
    let lastRunPrompt = 0;
    const usage = ctx.get('usage') as
      | { conversationOf(id: string): { lastContextPrompt?: number } | undefined }
      | undefined;
    const bucket = usage?.conversationOf(conversationId);
    if (bucket !== undefined) {
      lastRunPrompt = bucket.lastContextPrompt ?? 0;
    } else {
      for (const dir of conversationDirs(deps.dataRoot, conversationId, { includeJournalOnly: true })) {
        for (const line of readJournal(dir)) {
          if (line.type !== 'journal-settled' || line.usage === undefined) continue;
          lastRunPrompt = line.usage.prompt;
        }
      }
    }
    // P+delta 外推面（cr-1194）：P = usage 桶 lastContextPrompt（usage.prompt
    // 覆盖轨 = 末步 prompt，天然含 system/工具定义/模板/本 run 轨迹全部真实
    // 开销）；锚/delta 由索引锚面给（跨代守卫在彼——末次 run 的 LLM 首调
    // 不晚于末代 compaction 即 null，cr-2028）。P 无效（0/无计量）或锚面缺席 = pdelta 不出场，前端回落
    // 净估算（cr-1193 降级路径）。
    let pdelta: { prompt: number; estSince: number } | undefined;
    if (lastRunPrompt > 0) {
      try {
        const anchor = idx !== undefined ? idx.pdeltaAnchorOf(conversationId, { refresh: false }) : undefined;
        if (anchor != null) pdelta = { prompt: lastRunPrompt, estSince: anchor.estSince };
      } catch { /* 索引故障回落净估算 */ }
    }
    const maxContextTokens = archiveBudgetOf(agentId, conversationId);
    // 载荷只带前端消费面（cr-1838：usagePercent / status / avg* / estimated* /
    // cache 在 TokenGauge 侧均无读点——比例与档位前端按含固定开销的分子本地
    // 算，cache 面随 cr-232 删「最近一次」行后已是死数据）。
    return {
      conversationId,
      /** 发言行数（索引口径跨域镜像近似——前端只作非空判定） */
      messageCount: speechCount,
      contextTokens: promptTokens,
      maxContextTokens,
      ...(agentId !== undefined ? { agentId } : {}),
      ...(pdelta !== undefined ? { pdelta } : {}),
      // cr-1160 §2.8 展示面：压缩史（每代时刻/摘要长/stats）——detail 才附
      ...(detail && compactions.length > 0 ? { compactions } : {}),
    };
  });

  // KV 缓存率走势（cr-714 去 stub）：ac-usage timeline 留存的透传面——每点
  // = 一次有计量的 LLM 调用（步），运行中 run 拼接 pending 尾段（步收束即
  // 可见，cr-251）；重启由审计流水回放重建。记账户号桶键 = 会话键本身
  //（usage 自报信 conversationId 原样）。usage 行缺席 = 空序列（前端空态）。
  // 点带 prompt（cr-761）= 本步请求真实上下文 token——上下文占用的实时
  // 驱动信号（TokenGauge 运行中以最新步 prompt 展示）。
  web.registerRpc('session/kv-timeline', (params) => {
    const conversationId = reqStr(obj(params), 'conversationId');
    const usage = ctx.get('usage') as
      | { conversationTimeline(id: string): Array<{ ts: number; hit: number; miss: number; prompt?: number; run: number }> }
      | undefined;
    return {
      conversationId,
      points: usage?.conversationTimeline(conversationId) ?? [],
    };
  });

  // 运行矩阵快照（主线 runs/snapshot 同构）：指纹阶段只 stat（零文件读）；
  // 活跃面 = 活壳 run-state 帧（有活动的会话才成桶——run / 排队 / 等人；闲壳在跑不算）。
  // digest 短路：请求带上一轮 digest 且当前一致 → unchanged 轻载荷。
  // cr-980 性能收口（perf-followups 2026-11-10 #1-#3）：
  //   · single-flight——冷启动期并发调用共享同一趟扫描（曾 5 路并发各 ~8s
  //     全量展开在单线程宿主上串行叠加，把 singles/list 与首批轻 RPC 拖住）；
  //   · boot 即预热一趟——首屏 RPC 到达时 memo / 索引账面已热；
  //   · 指纹源优先 sessionIndex 行账面（零盘 IO）：变更面（running 集 ∪
  //     近期 running 余温 ∪ 未入账新会话）定向 stat 入账；行缺席回落全量
  //     stat 扫；周期空闲对账兜底外部写（crash 壳收束尾部 / 绕过通知的写）。
  // cr-1854 双账本：载荷 = 账本行 ledgers[]（对桶会话 × 账本持有人域——矩阵格
  //   (行,列) = 行端点账本中的该会话：发言 / 时间窗 / 字节 / 活跃时刻；两端账本
  //   各算各的，上下三角不再对称）。展开对桶会话 + 在册群成员流（cr-2025：格
  //   (成员, 群) = 该成员在群内的私有流账本——群具备轨迹，故入列轴；孤儿流不入；
  //   singles 读面另有归属，旧全量 conversations[] 无读侧）；messageCount / windows =
  //   sessionIndex 账本级 SQL 只读聚合（行摘除 = 0 / 缺省，色阶回退总量）；
  //   时间窗随墙钟老化 → 指纹带 5 分钟时间桶。
  // cr-1855 上下文热力：账本行附 contextTokens（ledgerStats 活跃代估算）+ maxContextTokens
  //   （archiveBudgetOf 同链，拍级缓存——账本无关输入每拍一次）；user 镜像账本（cr-1344
  //   收信域）不带——无 LLM 上下文。预算配置编辑不进指纹，分母新鲜度上限 = 时间桶。

  let lastRunsDigest: string | null = null;
  /** 近期活跃会话余温集（cid → 最近在 running 集的时刻）：run 收束发生在
   *  两次快照之间时，终稿尾部追加在上次定向刷新之后——余温窗口内的会话
   *  仍每拍入账，收束尾不丢指纹步进。 */
  const recentHot = new Map<string, number>();

  const computeSnapshot = async (): Promise<
    | { unchanged: true; digest: string; generatedAt: number }
    | {
      digest: string; generatedAt: number;
      ledgers: Array<{ conversationId: string; domain: string; messageCount: number; size: number; updatedAt: number; windows?: LedgerWindows; contextTokens?: number; maxContextTokens?: number }>;
      activity: ActivityEntry[];
      groups: Array<{ groupId: string; name: string; memberCount: number; members: string[] }>;
    }
  > => {
    // 会话目录单趟枚举（readdir only——指纹 / stat 面共用；目录缺席容错）
    const dirsByConv = scanConversationDirs(deps.dataRoot);
    // 群面（cr-579）：groups/<gid>/group.json 扫描（主线 ctx.group.list 同源形状）
    const groups = listGroupConfigs(deps.dataRoot);
    // 活跃面（cr-598 共享件；cr-824 批二 poller 镜像优先、现探仅退路；cr-1611
    // 分桶：run / queue / pending 一贯到载荷）。观测失败（null，cr-802——仅现探
    // 退路可达）= 本拍无活跃面数据：跳过 digest 步进、响应沿用上次投影——观测
    // 抖动不得表现成「运行中条目清空再回来」的光环闪烁。
    const activity = await activityOf(deps);
    if (activity === null) {
      return { unchanged: true, digest: lastRunsDigest ?? '', generatedAt: Date.now() };
    }
    // 在跑 run 面（run 在场的桶）——余温 / 指纹变更面的「running 集」口径不变
    const running = activity.filter((a) => a.run !== undefined);

    // ---- 会话清单与指纹源（cr-973 viewer 停写）：agent 域账本是事实源 ----
    // sessionIndex 行在场 → files 表账面聚合（零盘 IO）+ 变更面定向 stat
    // 入账；行缺席（摘行/独立形态）→ 全量 stat 扫回落（时间片让出，慢但
    // 同构——插槽-插头验收：摘行读面降级不空转）。
    const index = ctx.get('sessionIndex') as SessionIndexStatsFace | undefined;
    // 账本级（cr-1854）：cid × domain（账本持有人）——同一对桶会话两端账本各一行
    const convsMeta: Array<{ cid: string; domain: string; size: number; mtimeMs: number }> = [];
    let windowBucket = '';
    if (index !== undefined) {
      const known = new Set(index.ledgerCatalog().map((r) => r.conv));
      // 已消失会话清账（目录被删——catalog 账面与指针行一并回收）
      for (const conv of known) {
        if (!dirsByConv.has(conv)) index.drop(conv);
      }
      // 变更面定向 stat 入账：running ∪ 余温（30s 内有 run）∪ 未入账新会话
      const now = Date.now();
      const hot = new Set<string>();
      for (const r of running) {
        hot.add(r.conversationId);
        recentHot.set(r.conversationId, now);
      }
      for (const [cid, at] of recentHot) {
        if (now - at > 30_000) recentHot.delete(cid);
        else hot.add(cid);
      }
      for (const cid of dirsByConv.keys()) {
        if (hot.has(cid) || !known.has(cid)) index.refreshStats(cid);
      }
      // 时间窗计数随墙钟老化（无文件变更也变）→ 指纹带 5 分钟时间桶（digest 新鲜度上限 = 一桶）
      windowBucket = String(Math.floor(now / 300_000));
      for (const row of index.ledgerCatalog()) {
        if (row.domain !== null) convsMeta.push({ cid: row.conv, domain: row.domain, size: row.size, mtimeMs: row.mtimeMs });
      }
    } else {
      let sliceAt = Date.now();
      for (const cid of [...dirsByConv.keys()].sort()) {
        for (const dir of dirsByConv.get(cid) ?? []) {
          // 域名 = agents/<domain>/sessions/<cid> 的 domain 段（回落后备路径自算）
          const domain = path.basename(path.dirname(path.dirname(dir)));
          let size = -1;
          let mtimeMs = 0;
          for (const file of ['messages.jsonl', path.join('journal', 'partials.jsonl'), 'subcalls.jsonl']) {
            try {
              const st = fs.statSync(path.join(dir, file));
              size = size < 0 ? st.size : size + st.size;
              mtimeMs = Math.max(mtimeMs, st.mtimeMs);
            } catch { /* 缺席文件不参与 */ }
          }
          if (size >= 0) convsMeta.push({ cid, domain, size, mtimeMs });
        }
        if (Date.now() - sliceAt > SLICE_MS) {
          await new Promise<void>((r) => setImmediate(r));
          sliceAt = Date.now();
        }
      }
    }

    const fingerprint = [
      convsMeta.map((c) => c.cid + '@' + c.domain + ':' + c.size + ':' + c.mtimeMs).sort().join('|'),
      // cr-1611：相位 / 工具名 / since / 排队 id / 等人 id 进指纹（只在转移时变）；
      // step 不进（否则每步推整份载荷）
      activity.map((a) => a.agentId + '@' + a.conversationId + '#'
        + (a.run !== undefined
          ? [a.run.runId ?? '', a.run.startedAt, a.run.phase ?? '-', a.run.since ?? 0, a.run.tools?.map((t) => t.name).join(',') ?? ''].join(',')
          : '-')
        + '|q:' + a.queue.map((q) => q.id).join(',')
        + '|p:' + a.pending.map((p) => p.id).join(',')).sort().join('|'),
      groups.map((g) => g.id + ':' + g.members.length + ':' + g.name).sort().join('|'),
      windowBucket,
    ].join('::');
    const digest = hashFingerprint(fingerprint);
    lastRunsDigest = digest;
    // 账本级展开（cr-1854）：两段 ~ 键形的会话——对桶会话照旧；g- 开头 = 群成员流
    // g-<gid>~<member>（parseKey 落 pair，left = 群 id），仅当 left 命中在册群 id 集合才入
    //（cr-2025）——孤儿流（群已注销、目录残留）不入，与 activity 分类同以在册为准。
    // messageCount / windows = sessionIndex 账本级 SQL 只读聚合（未入账 = 0 / 缺省——轮询 /
    // 帧驱动 / warm-up 三通道分钟内补齐，冷首拍短暂；行摘除 = 无统计面，色阶回退总量）；
    // size / updatedAt = 该域三源文件账面。时间片让出保留（cr-980 #2）。
    const groupIds = new Set(groups.map((g) => g.id));
    const inMatrix = (cid: string): boolean => {
      const shape = parseKey(cid);
      return shape.shape === 'pair' && (!cid.startsWith('g-') || groupIds.has(shape.left));
    };
    const matrixCids = [...new Set(convsMeta.map((c) => c.cid).filter(inMatrix))].sort();
    const matrixCidSet = new Set(matrixCids);
    const statsOf = new Map((index !== undefined ? index.ledgerStats(matrixCids, Date.now()) : []).map((s) => [s.conv + '@' + s.domain, s]));
    const ledgers: Array<{ conversationId: string; domain: string; messageCount: number; size: number; updatedAt: number; windows?: LedgerWindows; contextTokens?: number; maxContextTokens?: number }> = [];
    const budgetBeat: BudgetBeatCache = new Map();
    let sliceAt = Date.now();
    for (const c of convsMeta) {
      if (!matrixCidSet.has(c.cid)) continue;
      const stat = statsOf.get(c.cid + '@' + c.domain);
      ledgers.push({
        conversationId: c.cid, domain: c.domain, messageCount: stat?.speech ?? 0, size: c.size, updatedAt: c.mtimeMs,
        ...(stat !== undefined ? { windows: stat.windows } : {}),
        // 上下文热力度量（cr-1855）：分母 = 持有人 Agent 的归档预算上限（索引在场才算——无索引
        // 行即无分子），分子 = 该账本活跃代估算（未入账缺省 → 前端「索引未入账」）；user 镜像
        // 账本（cr-1344 收信域）无 LLM 上下文——两者都不带（前端留空，不按缺省预算算占比）
        ...(index !== undefined && c.domain !== 'user'
          ? { maxContextTokens: archiveBudgetOf(c.domain, c.cid, budgetBeat), ...(stat !== undefined ? { contextTokens: stat.contextTokens } : {}) }
          : {}),
      });

      if (Date.now() - sliceAt > SLICE_MS) {
        await new Promise<void>((r) => setImmediate(r));
        sliceAt = Date.now();
      }
    }
    return {
      digest,
      generatedAt: Date.now(),
      ledgers,
      activity,
      // 群面（cr-579）：主线 runs/snapshot groups 同形——在册群全体进矩阵列轴（cr-2025：
      // 成员流账本的列端点；members 随载，群读面同源）
      groups: groups.map((g) => ({
        groupId: g.id,
        name: g.name,
        memberCount: g.members.length,
        members: g.members,
      })),
    };
  };

  // single-flight（cr-980 #1）：在途 Promise 共享——并发调用等同一趟；航班
  // 落定即释放（下一拍重算指纹——digest 的新鲜度按拍维持，不缓存载荷）。
  let snapFlight: Promise<Awaited<ReturnType<typeof computeSnapshot>>> | null = null;
  const snapshotOnce = (): Promise<Awaited<ReturnType<typeof computeSnapshot>>> => {
    if (snapFlight !== null) return snapFlight;
    snapFlight = computeSnapshot().finally(() => { snapFlight = null; });
    return snapFlight;
  };

  web.registerRpc('runs/snapshot', async (params) => {
    const result = await snapshotOnce();
    // digest 短路（逐调用方判——共享航班的结果对各端各自的上一轮 digest
    // 对账；指纹相等即读面输入未变，unchanged 轻载荷）
    const reqDigest = obj(params).digest;
    if (typeof reqDigest === 'string' && reqDigest === result.digest && !('unchanged' in result)) {
      return { unchanged: true, digest: reqDigest, generatedAt: Date.now() };
    }
    return result;
  });

  // boot 预热（cr-980 #1）：注册即发一趟——首屏 RPC 到达前完成 memo / 索引
  // 账面的冷填充（首调用直接 join 本航班）。不 await：boot 继续走，扫描
  // 时间片让出不挡装配；预热无观测面，失败静默。
  // cr-1185：预热航班收尾接名册 warm-up（首屏 session/roster 通常已暖）。
  // 尾链自带兜底（桩 ctx 无 get 的测试面不产 unhandled——预热本就静默）。
  void snapshotOnce()
    .catch(() => undefined)
    .then(() => {
      const index = ctx.get('sessionIndex') as SessionIndexStatsFace | undefined;
      if (index !== undefined) void warmRoster(index).catch(() => undefined);
    })
    .catch(() => undefined);

  // 周期空闲对账（cr-980 #3 外部写兜底）：全量 stat 入账一轮——crash 壳
  // 收束尾部 / 绕过通知的外部写（digest 新鲜度上限 = 对账周期 + 一拍）。
  // unref：纯后台兜底不续命进程（测试 / 独立形态）。
  const reconcile = async (): Promise<void> => {
    const index = ctx.get('sessionIndex') as SessionIndexStatsFace | undefined;
    if (index === undefined) return;
    try {
      const dirs = scanConversationDirs(deps.dataRoot);
      let sliceAt = Date.now();
      for (const cid of dirs.keys()) {
        index.refreshStats(cid);
        if (Date.now() - sliceAt > SLICE_MS) {
          await new Promise<void>((r) => setImmediate(r));
          sliceAt = Date.now();
        }
      }
      // 目录已消失的会话清账（删除检测有界——不依赖 runs/snapshot 被轮询）
      for (const row of index.catalog()) {
        if (!dirs.has(row.conv)) index.drop(row.conv);
      }
      // cr-1185 名册罗盘缺口填充：stat 对账后跑一趟（boot 预热之外的常规
      // 兜底——外部写绕过帧驱动的会话由此在分钟级补齐）。增量语义：无
      // 缺口时零成本；缺口面通常只在冷启动后首轮出现。
      await warmRoster(index);
    } catch { /* 数据根暂不可访问（测试清理竞态）——下轮再试 */ }
  };
  // cr-1185 名册 warm-up（性能修复后形态）：**全量对账逐会话分片**——
  // 全量版 rosterGaps 曾是秒级同步段（千级会话全量 stat 扫），在 RPC 路径
  // 冻结宿主 ~6s。循环体：枚举（零 stat）→ 逐会话 rosterGapOf（单会话
  // stat，微秒级）→ 缺口 refreshConversation；12ms 时间片让出（SLICE_MS
  // 同款纪律）。孤儿行（目录已消失）随 drop 清。有填充才广播
  // session/roster-warmed——冷态拉过 session/roster 的前端借此帧重拉。
  // boot 预热航班收尾与周期 reconcile 都走这里（幂等：无缺口 = 零 stat
  // 读差异、零 refresh）。同拍并发调用由 warmRosterInFlight 串行化
  //（boot 预热 + 首轮 reconcile 可能同拍）。
  let warmRosterInFlight: Promise<void> | null = null;
  const warmRoster = (index: SessionIndexStatsFace): Promise<void> => {
    if (warmRosterInFlight !== null) return warmRosterInFlight;
    warmRosterInFlight = (async (): Promise<void> => {
      let filled = 0;
      let sliceAt = Date.now();
      for (const cid of index.allConversationIds()) {
        try {
          if (index.rosterGapOf(cid)) { index.refresh(cid); filled += 1; }
        } catch { /* 单会话失败继续——下轮 reconcile 再试 */ }
        if (Date.now() - sliceAt > SLICE_MS) {
          await new Promise<void>((r) => setImmediate(r));
          sliceAt = Date.now();
        }
      }
      if (filled > 0) {
        (ctx.webServer as unknown as { broadcast(type: string, data?: unknown): void })
          .broadcast('session/roster-warmed', { args: [{ filled }] });
      }
    })().finally(() => { warmRosterInFlight = null; });
    return warmRosterInFlight;
  };
  const reconcileTimer = setInterval(() => { void reconcile(); }, 60_000);
  (reconcileTimer as { unref?: () => void }).unref?.();
}

/** 模型额度 / 余额（cr-1959）：宿主按 config.llmProviders 枚举连接，凭据走池侧信道
 *  POOL:<名>（与 llm/models 同源），喂 ac-quota 适配器归一化。参数 provider 可选（指定
 *  连接）；不传 = 全部可识别连接并行查，单条失败收敛为 status=error（前端按三态呈现，
 *  失败不当零）。 */
function registerQuota(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  const creds = createPoolCredentials(deps.dataRoot);
  web.registerRpc('quota/check', async (params) => {
    const p = obj(params);
    const config = ctx.get('config') as PoolConfigFace | undefined;
    if (config === undefined) throw new Error('config 服务未装配——连接池不可读');
    const pool = config.get<Record<string, unknown>>('llmProviders') ?? {};
    const entries = Object.entries(pool)
      .filter(([name, e]) => !name.startsWith('$') && e !== null && typeof e === 'object' && !Array.isArray(e))
      .map(([name, e]) => {
        const base = (e as { base_url?: unknown }).base_url;
        return { name, baseUrl: typeof base === 'string' ? base : undefined };
      });
    const credentials = { getGlobal: (k: string) => creds.get(k.replace(/^pool:/i, 'POOL:')) };
    try {
      return await checkQuota({ pool: entries, credentials, provider: optStr(p.provider) });
    } catch (err) {
      if (err instanceof QuotaCheckError) throw new Error(err.message);
      throw err;
    }
  });
}

/** 一批注册（web-api 行装配时调用） */
export function registerOpsFace(web: WebFace, ctx: Context, deps: FaceOpsDeps): void {
  registerTimers(web, ctx);
  registerIdentity(web, deps);
  registerSkills(web, deps);
  registerSnapshots(web, ctx, deps);
  registerFileVersions(web, deps);
  registerUsage(web, ctx);
  registerSystem(web, deps);
  registerEvents(web, ctx, deps);
  registerWorkspace(web, deps);
  registerPlugin(web, ctx, deps);
  registerLlm(web, ctx, deps);
  registerQuota(web, ctx, deps);
  registerRunsFace(web, ctx, deps);
}

// ---- runs/snapshot 支撑件（cr-980）----

/** 时间片让出阈值（~12ms——批粒度计数让出的替代：冷扫描按墙钟切片，
 *  不独占宿主事件循环，首批轻 RPC 不再排队秒级） */
const SLICE_MS = 12;

/** 会话目录单趟枚举（conv → 源目录集，readdir only 零 stat）：
 *  agents 各域 sessions（cr-998 viewer 兼容窗退役——消息流单源 agent 域）。 */
function scanConversationDirs(dataRoot: string): Map<string, string[]> {
  const dirsByConv = new Map<string, string[]>();
  const agentsRoot = path.join(dataRoot, 'agents');
  try {
    for (const a of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      const sRoot = path.join(agentsRoot, a.name, 'sessions');
      let sds: fs.Dirent[] = [];
      try { sds = fs.readdirSync(sRoot, { withFileTypes: true }); } catch { continue; }
      for (const s of sds) {
        if (!s.isDirectory()) continue;
        const list = dirsByConv.get(s.name) ?? [];
        list.push(path.join(sRoot, s.name));
        dirsByConv.set(s.name, list);
      }
    }
  } catch { /* 无 agents 域 */ }
  return dirsByConv;
}

/** 指纹面窄接口（ctx.sessionIndex 结构子集——ac-session-index 行提供；
 *  可选依赖（use-time 软取）：行摘除时 runs/snapshot 回落全量 stat 扫） */
interface SessionIndexStatsFace {
  /** 会话源文件 stat 面入账（不读内容——指纹只吃 stat） */
  refreshStats(convId: string): void;
  /** files 表按 conv 聚合（零盘 IO——周期对账清账用） */
  catalog(): Array<{ conv: string; size: number; mtimeMs: number }>;
  /** files 表按 conv×domain 聚合（零盘 IO——账面新鲜度由 refreshStats 维护；cr-1854） */
  ledgerCatalog(): Array<{ conv: string; domain: string | null; size: number; mtimeMs: number }>;
  /** 账本级聚合（cr-1854——发言 / 时间窗 / 活跃代上下文；只读，未入账会话无行） */
  ledgerStats(convIds: string[], now: number): Array<{ conv: string; domain: string; speech: number; windows: LedgerWindows; contextTokens: number }>;
  /** 会话索引行全清（目录已消失） */
  drop(convId: string): void;

  /** 会话指针行增量入账（含 roster 同源重算——cr-1185 名册通道） */
  refresh(convId: string): unknown;
  /** 名册缺口判定（单会话原子——全量对账由 warmRoster 分片，cr-1185） */
  rosterGapOf(convId: string): boolean;
  /** 全部会话键枚举（零 stat——分片全量对账数据源） */
  allConversationIds(): string[];
}
