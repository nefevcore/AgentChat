// ============================================================
// shims.ts —— 数据根直读垫片行（M8.1 第一批 cr-519 + 第二批 cr-520 扩 credentials/workspace）
//
// 裁决簿〈注册表解体〉：活注册表退役，配置轴 = agents/<id>/ 文件文集，
// 壳 per-run 直读。沿用行（persona/datetime/goal/todo…）消费的
// ctx.agents / ctx.agentStore 服务面在本垫片以数据根直读实现——同一
// agents/ 树、与 ac-agent-store 同布局（ADR-5），主线行代码零改动。
// cutover 时垫片随主线行退役回收（8.9）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { readAgentConfig, settingsOf, deepMerge, grantedSharesFor, workspaceSettingsOf, type ToolModeDef } from 'ac-agents-core';
import { ARCHIVE_RUN_ORIGIN, listGroupConfigs, memberStreamKey, memberStreamGroupOf, readGroupConfig, groupPostMentions, GROUP_RHYTHM_WINDOW_MS, billingEquivalentOf, groupRhythmTokenThresholdOf, groupRhythmTierOf, groupRhythmWeightsOf, readTailLines, utcDayKey, type TokenBuckets } from 'ac-core-utils'; // 群配置纯读面（cr-712 下沉单源；cr-1562 成员流键判定；cr-1650 提及判定；cr-1728 / cr-1731 节奏档位与流水尾读）
import { conversationWorkspaceOf, conversationWorkspaceUnitOf, readLedgerTail, readUserMetaObject, sessionDir } from 'ac-ledger';
import { issueRequestId, type Envelope } from 'ac-envelope-core';
import { readCredential, credentialKey, deriveKey, deriveKeyAsync, machineMaterial, GLOBAL_AGENT_ID } from 'ac-credentials-core';
import { humanPresentOf, displayNameOf } from 'ac-agents';

/**
 * 路径包含判定（cr-1279，垫片自足——不引入 ac-sandbox-core 的 fs 身份回退）：
 * 词法 relative 判定，win32 大小写不敏感（盘面惯例；身份回退只在符号链接/
 * 8.3 短名场景必要，媒体读面路径均由上传/工作区登记产出，词法足用）。
 */
function isUnderRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  const norm = process.platform === 'win32' ? rel.toLowerCase() : rel;
  return !norm.startsWith('..');
}

/** 会话键合法性（与 readUserMetaObject 同口径：非空、禁路径分隔与 ..） */
function isSessionKey(conversationId: unknown): conversationId is string {
  return typeof conversationId === 'string' && conversationId !== '' && conversationId !== '.'
    && !conversationId.includes('/') && !conversationId.includes('\\') && !conversationId.includes('..');
}

/** ctx.agents 最小面（沿用行消费口：get / settingsOf / ids / list）+ 模式注册面（cr-1049） */
export class AgentsShim extends Service {
  private dataRoot: string;
  /** 行 id → 工具名投影（cr-593 → cr-1114 批1 活查询化）：AgentConfig.rows
   * 盘上词形是行 id，主线消费面（collab read_agent_info 等
   * 按 config.rows 过滤注册工具名）拿原词形 = 词形断裂（行 id 落空、
   * 恰同名者幸存）。垫片 = 盘上词汇 → 主线服务词汇的翻译边界（与
   * conversation 服务 toolFaceOf 同展开语义；use-time 现算——懒注册行
   * 追不上静态快照，cr-1114 根因 1 同修；缺席 = 无目录投影，原样透传）。 */
  private rowToolFace: (() => Record<string, string[]>) | undefined;
  /** 扩展模式注册表（cr-1049）：内存态——垫片其余面是数据根直读，本面
   * 是壳内运行时注册（模式行 apply 期写入），与主线 AgentsService
   * registerToolMode 同构。 */
  private toolModes = new Map<string, ToolModeDef>();
  constructor(ctx: Context, dataRoot: string, rowToolFace?: () => Record<string, string[]>) {
    super(ctx, 'agents');
    this.dataRoot = dataRoot;
    this.rowToolFace = rowToolFace;
  }

  /** 注册扩展模式（cr-1049）——主线 AgentsService.registerToolMode 同构（校验单源复制，垫片不 import 服务包防环） */
  registerToolMode(def: ToolModeDef) {
    if (!def.id || !def.id.startsWith('tc-')) {
      throw new Error('模式词非法（须 tc- 前缀非空串）: ' + JSON.stringify(def.id));
    }
    if (def.id === 'tc-none' || def.id === 'tc-base') {
      throw new Error('核心档位不可注册（保留字）: ' + def.id);
    }
    if (this.toolModes.has(def.id)) {
      throw new Error(`模式 "${def.id}" 已注册`);
    }
    return this.ctx.fiber.effect(() => {
      this.toolModes.set(def.id, def);
      return () => {
        this.toolModes.delete(def.id);
      };
    }, `agents.registerToolMode(${def.id})`);
  }

  listToolModes(): ToolModeDef[] {
    return [...this.toolModes.values()];
  }

  isRegisteredToolMode(id: string): boolean {
    return this.toolModes.has(id);
  }

  /** 条目词形展开：行 id → 行工具名（保序去重；非行 id 原样）——use-time 现算 */
  private expandTokens(tokens: string[]): string[] {
    const rowTools = this.rowToolFace?.();
    return [...new Set(tokens.flatMap((token) => rowTools?.[token] ?? [token]))];
  }

  get(id: string) {
    const config = readAgentConfig(this.dataRoot, id) ?? undefined;
    if (config === undefined || this.rowToolFace === undefined) return config;
    const rows = config.rows;
    if (Array.isArray(rows)) return { ...config, rows: this.expandTokens(rows) };
    if (typeof rows === 'object') {
      return {
        ...config,
        rows: {
          ...(rows.include !== undefined ? { include: this.expandTokens(rows.include) } : {}),
          ...(rows.exclude !== undefined ? { exclude: this.expandTokens(rows.exclude) } : {}),
        },
      };
    }
    return config;
  }

  /**
   * 具名单元合成：全局层 ∪ 工作区层 ∪ Agent 差异层——主线 AgentsService.settingsOf 同形。
   * cr-1561：全局层接通（此前恒传 undefined——config.json settings 全局默认层
   * 在壳侧从未生效，cr-1290 记为事故背景；permission-gate / timers-row /
   * workspace-files 各自绕读——cr-1202/1203 同款漂移）。骨架 config 行
   * shell.yml 恒装，use-time 软取（最小单测树缺席 = 差异层直读，接口同形）。
   * cr-1811：第三参 conversationId = 工作区层（cr-1803 漏项——W 层此前只进
   * 读取器 chain/unit，本口 10 处单层消费点看不到 UI 写入的工作区设置）。
   * 不传 / 未挂载 / 服务缺席 = 该层空；合成序同读取器（全局打底 → W 覆盖 →
   * Agent 覆盖），W 取法同源 workspaceSettingsOf。消费方持会话键即传
   * （call / request 的 conversationId）。
   */
  settingsOf(id: string, name?: string, conversationId?: string) {
    const agent = this.get(id);
    const config = this.ctx.get('config', false) as
      | { get<T>(key: string): T | undefined }
      | undefined;
    const globalLayer = (config?.get<Record<string, unknown>>('settings') ?? {}) as Record<string, unknown>;
    const base = deepMerge(globalLayer, workspaceSettingsOf(this.ctx, conversationId));
    const agentLayer = (agent?.settings ?? {}) as Record<string, unknown>;
    if (name === undefined) return deepMerge(base, agentLayer);
    return settingsOf(base, agentLayer, name);
  }

  ids(): string[] {
    const dir = path.join(this.dataRoot, 'agents');
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  /** 主线 AgentsService.list 面（messaging-tools list_agents 消费——全量配置数组） */
  list(): unknown[] {
    return this.ids().map((id) => this.get(id)).filter((c) => c !== undefined);
  }

  /** 注册在场判定（cr-712：主线 AgentsService.has 面——collab send_agent
   * 目标校验消费；此前垫片缺席致工具在壳内恒报 "ctx.agents.has is not
   * a function"）。'user' 是保留虚拟端点（主线 workspace 恒注册、盘上无
   * agents/user 目录）——放行，投递面按跨壳直达 user 壳桩。 */
  has(id: string): boolean {
    return id === 'user' || this.get(id) !== undefined;
  }
}

/** ctx.agentStore 最小面（goal/todo entry 持久化 + persona 文档读口） */
class AgentStoreShim extends Service {
  private dataRoot: string;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'agentStore');
    this.dataRoot = dataRoot;
  }

  private agentDir(id: string): string {
    return path.join(this.dataRoot, 'agents', id);
  }

  // entries 布局单源（cr-540）：机制数据住 agents/<id>/entries/<key>.json，
  // 与宿主 agents 编辑面同路径——两写者不得分家（扁平原文件形态已退役）。
  readEntry<T>(id: string, key: string): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.entryFile(id, key), 'utf-8')) as T;
    } catch {
      return undefined;
    }
  }

  saveEntry(id: string, key: string, data: unknown): void {
    const file = this.entryFile(id, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, file);
  }

  private entryFile(id: string, key: string): string {
    return path.join(this.agentDir(id), 'entries', key + '.json');
  }

  /** persona file 语义的文档读口（AGENTS.md 优先、AGENT.md 回退——主线同款双名） */
  readDoc(id: string, name: string): string | undefined {
    try {
      return fs.readFileSync(path.join(this.agentDir(id), name), 'utf-8');
    } catch {
      return undefined;
    }
  }
}

/**
 * ctx.credentials 垫片（R-11 ③：凭据库数据根直读，物理单副本）。
 * 主线消费面（sap-adt / llm-pool 凭据注入链）以服务方法
 * 消费：resolve(agentId, provider) / getGlobal(provider)。本垫片按
 * ac-credentials-core 引用制实现——key 形 <agentId>_<provider>_API_KEY
 * / __global__ 前缀由 credentialKey 单源铸造（主线服务同源词汇）。
 * 每调用现读（每 run 前重读语义——不缓存；条目缺席 = ''）。
 */
class CredentialsShim extends Service {
  private dataRoot: string;
  /**
   * 派生密钥（PBKDF2 600k 迭代——同步派生阻塞事件循环数百毫秒）。cr-1629
   * 2026-12-07：移出 boot 关键路径——构造期线程池异步预热（首个 LLM run
   * 前通常已就绪），首读早于预热完成则同步派生兜底；两路同参同值。
   */
  private key: Buffer | null = null;

  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'credentials');
    this.dataRoot = dataRoot;
    void deriveKeyAsync(machineMaterial()).then((key) => {
      this.key = key;
    }, () => {
      // 预热失败（crypto 层错误，实际不可达）——首读走同步派生兜底
    });
  }

  private keyOf(): Buffer {
    return (this.key ??= deriveKey(machineMaterial()));
  }
  getGlobal(provider: string): string {
    return this.read(credentialKey(GLOBAL_AGENT_ID, provider));
  }

  get(agentId: string, provider: string): string {
    return this.read(credentialKey(agentId, provider));
  }

  resolve(agentId: string, provider: string): string {
    return this.get(agentId, provider) || this.getGlobal(provider);
  }

  private read(name: string): string {
    try {
      return readCredential(this.dataRoot, this.keyOf(), name) ?? '';
    } catch {
      return '';
    }
  }
}

/**
 * ctx.workspace 垫片（数据根隔离红线收口）：沿用行里锚数据根的消费面
 *（sap-adt 工作区 / mcp 清单文件 / browser profile / fs 工具沙箱基准）
 * 都走 ctx.get('workspace')——主线由 ac-workspace 行提供，preview 壳暂无
 * 该行，垫片给最小面：root + sandboxWorkdir（Agent 专用空间语义，主线
 * files/<id> 同构）+ agentWorkdir。缺席时这些行会回落 ./data（cwd 相对）
 * ——preview 数据根隔离红线不可容。
 */
export class WorkspaceShim extends Service {
  private dataRoot: string;
  /** 已懒建的专用空间（ensureDir 幂等缓存——主线 ensureAgentWorkdir 同款） */
  private ensuredDirs = new Set<string>();
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'workspace');
    this.dataRoot = dataRoot;
  }

  get root(): string {
    return this.dataRoot;
  }

  /** Agent 专用空间（主线 files/<agentId> 同构——fs 工具沙箱基准） */
  sandboxWorkdir(agentId?: string, conversationId?: string): string {
    // 会话级根最优先：挂载工作区（主线 ac-workspace 同语义：挂载即基准——
    // bash cwd / 相对路径锚随会话指向工作区根，cr-614；带 agentId 时同壳子会话
    // 沿 replyConversation 向发起会话继承，cr-1971）> 会话快照 workdir（cr-1974：
    // spawn / 宿主等价链写进 sessions/<cid>/session.json 的锚点此前只经
    // conv.effectiveConfigOf 合成进 run 装配 config，本面读盘上 Agent 配置看不到，
    // fs 工具的相对路径基准落回 files/<id>）
    const sessionRoot = this.sessionRootOf(conversationId, agentId);
    if (sessionRoot !== null) return sessionRoot;
    if (agentId === undefined) return this.dataRoot;
    // 显式 settings['security'].workdir（cr-758）：Agent 级盘上配置（agents.settingsOf
    // = 全局层 ∪ 工作区登记条目 ∪ Agent 层——不含会话快照，快照是上一层）
    const agents = this.ctx.get('agents', false) as
      | { settingsOf(id: string, name?: string, conversationId?: string): unknown }
      | undefined;
    const security = agents?.settingsOf(agentId, 'security', conversationId);
    const explicit = security !== undefined && security !== null && typeof security === 'object'
      ? (security as { workdir?: unknown }).workdir
      : undefined;
    if (typeof explicit === 'string' && explicit !== '') return path.resolve(explicit);
    // files/<id> 懒建（cr-754）：主线经 ensureAgentWorkdir 首触即建，
    // 垫片此前纯路径不建——子 Agent 等无人物化目录者基准成幻影路径。
    return this.ensureDir(path.join(this.dataRoot, 'files', agentId));
  }

  agentWorkdir(agentId?: string): string {
    return this.sandboxWorkdir(agentId);
  }

  /**
   * 会话挂载工作区的设置层整表（cr-1803：登记条目 settings——设置读取器
   * 工作区层读口，与宿主 workspace 薄面同形）。未挂载 / 未登记 / 无设置 =
   * undefined（链上 = 该层空）。解析走 ac-ledger 纯读面单源（meta/
   * sessions workspaceId → meta/workspaces.json）。
   */
  conversationSettings(conversationId: string): Record<string, unknown> | undefined {
    return conversationWorkspaceOf(this.dataRoot, conversationId)?.settings;
  }

  /** 会话挂载工作区的设置层单元原值（cr-1803） */
  conversationUnit(conversationId: string, unit: string): unknown {
    return conversationWorkspaceUnitOf(this.dataRoot, conversationId, unit);
  }

  /**
   * 读面定位（cr-1279）：ctx.workspace 的媒体物化消费面（ac-llm-pool
   * workspaceMediaResolver）按 ac-workspace 主线语义调用 resolveFile(ref)。
   * 此前垫片只有 root/sandboxWorkdir/agentWorkdir——`typeof ws.resolveFile
   * !== 'function'` 使适配层对每个 workspace 引用都判「不可物化」，
   * 图片一律降级为 `[图片无法加载: …]` 文本块（多模态整链唯一剩余断点）。
   * 词形两形态并存：workspace 相对（files/<id>/_tmp/x.png）与绝对路径
   * （cr-22 主形态——上传 absPath，read 工具跨锚点可达）。
   * 基准 = 数据根 ∪ 已登记工作区根；越界/缺失照抛（调用方降级占位）。
   */
  resolveFile(ref: string): string {
    if (typeof ref !== 'string' || ref.trim() === '') throw new Error('媒体引用为空');
    const target = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(this.dataRoot, ref);
    const roots = [path.resolve(this.dataRoot), ...this.registeredWorkspaceRoots()];
    if (!roots.some((r) => isUnderRoot(target, r))) throw new Error('媒体引用越界（仅限工作区目录内）：' + ref);
    if (!fs.statSync(target).isFile()) throw new Error('媒体引用不是文件：' + ref);
    return target;
  }

  /** 已登记工作区根（meta/workspaces.json 顶层数组；缺席/损坏 = 空） */
  private registeredWorkspaceRoots(): string[] {
    const file = fs.existsSync(path.join(this.dataRoot, 'meta', 'workspaces.json'))
      ? path.join(this.dataRoot, 'meta', 'workspaces.json')
      : path.join(this.dataRoot, 'workspaces.json');
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const list = Array.isArray(raw)
        ? raw
        : raw !== null && typeof raw === 'object' ? (raw as { workspaces?: unknown }).workspaces : undefined;
      if (!Array.isArray(list)) return [];
      return list
        .filter((w): w is { path: string } => w !== null && typeof w === 'object'
          && typeof (w as { path?: unknown }).path === 'string' && (w as { path: string }).path !== '')
        .map((w) => path.resolve(w.path));
    } catch {
      return [];
    }
  }

  /** 懒建 + 幂等缓存（建目录失败由工具侧自然报错——主线同语义） */
  private ensureDir(dir: string): string {
    if (!this.ensuredDirs.has(dir)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        /* 建目录失败由工具侧自然报错 */
      }
      this.ensuredDirs.add(dir);
    }
    return dir;
  }

  /**
   * 沙箱允许根并出面（主线 ac-workspace.sandboxAllowedPaths 同语义，
   * cr-614）：settings['security'].allowedPaths ∪ 会话级根（挂载工作区根 >
   * 会话快照 workdir，cr-1974——与 sandboxWorkdir 基准同源：基准落哪，哪就在允许根内）。
   * 此前缺席 = 工具行 createAgentSandboxCache 拿不到任何授予——
   * 「连工作区所在位置都越界」的根因（登记了工作区、会话挂了
   * workspaceId，沙箱消费面断链）。
   */
  sandboxAllowedPaths(agentId: string | undefined, conversationId?: string): string[] {
    const out: string[] = [];
    if (agentId !== undefined) {
      const agents = this.ctx.get('agents', false) as
        | { settingsOf(id: string, name?: string, conversationId?: string): unknown }
        | undefined;
      const security = agents?.settingsOf(agentId, 'security', conversationId);
      const v = security !== undefined && security !== null && typeof security === 'object'
        ? (security as { allowedPaths?: unknown }).allowedPaths
        : undefined;
      if (Array.isArray(v)) out.push(...v.filter((p): p is string => typeof p === 'string' && p.trim().length > 0));
    }
    const wsRoot = this.sessionRootOf(conversationId, agentId);
    if (wsRoot !== null) out.push(wsRoot);
    // cr-1654 共享授予：其他 Agent 共享给本 Agent 的根（每 call 现算——撤销
    // 即时生效；createAgentSandboxCache 的缓存键随 granted 集分桶同拍）
    if (agentId !== undefined) out.push(...grantedSharesFor(this.dataRoot, agentId).map((g) => g.path));
    return [...new Set(out)];
  }

  /**
   * 会话挂载工作区根（主线 ac-workspace 同链路）：meta/sessions/<id>.json 的
   * workspaceId → workspaces.json 路径。两处盘上布局 = 宿主侧 owning 写者
   *（ac-host-rows workspaces.ts / singles-row）——主线 ac-workspace 同布局，
   * 冻结词形。
   *
   * cr-1971 同壳子会话继承：spawn_subagent 开的 uuid 会话没有 meta/sessions
   * 条目，自身查不到挂载时按 agents/<agentId>/sessions/<cid>/session.json
   *（origin='subagent' + replyConversation=发起会话键）逐级向发起会话取挂载根
   * ——子与发起方同壳同 Agent、任务由发起方派下，发起方能写的工作区子没有
   * 理由不能写（此前恒 null：基准落回 files/<id>、允许根不含该工作区，
   * write/edit 越界）。只认 origin='subagent'（'task' / 'inbound' 会话由宿主侧
   * 等价链开，挂载语义另议）；不传 agentId = 不上溯（只查会话自身挂载）。
   * 环 / 超长链由 16 步 guard 截断（与 spawnChainDepth 同界）。
   */
  conversationWorkspaceRoot(conversationId: string | undefined, agentId?: string): string | null {
    if (!isSessionKey(conversationId)) return null;
    const own = this.mountedRootOf(conversationId);
    if (own !== null || agentId === undefined) return own;
    const visited = new Set<string>([conversationId]);
    let cursor = conversationId;
    for (let guard = 0; guard < 16; guard++) {
      const link = this.sessionLinkOf(agentId, cursor);
      if (link === undefined || link.origin !== 'subagent') return null;
      const parent = link.replyConversation;
      if (!isSessionKey(parent) || visited.has(parent)) return null;
      visited.add(parent);
      const inherited = this.mountedRootOf(parent);
      if (inherited !== null) return inherited;
      cursor = parent;
    }
    return null;
  }

  /** 会话级根：挂载工作区根 > 会话快照 workdir（cr-1974）；都无 = null。sandboxWorkdir 基准与 sandboxAllowedPaths 允许根同源 */
  private sessionRootOf(conversationId: string | undefined, agentId?: string): string | null {
    const mounted = this.conversationWorkspaceRoot(conversationId, agentId);
    return mounted !== null ? mounted : this.snapshotWorkdirOf(conversationId);
  }

  /**
   * 会话快照锚点（cr-1974）：sessions/<cid>/session.json 的 workdir——当前唯一写者 = 同壳 spawn
   *（spawnInProcess 写父挂载根 anchor）；跨壳 task / inbound 会话的快照**无 workdir 写者**（cr-1403
   * 四键 = model/approval/tools/levels，不含 workdir）——读面不限来由是为写者补齐时不需再改。读面 = 壳侧
   * conversation.readSessionSnapshot（cr-1437 寻址契约：重定向会话的快照随真身走——本垫片
   * 不另读文件）；use-time 软取：会话行未装 / 快照缺席 / 无 workdir / 非字符串 = null。
   * 不限来由（subagent / task / inbound 同层——快照有锚点即本会话的作业根）。
   */
  private snapshotWorkdirOf(conversationId: string | undefined): string | null {
    if (!isSessionKey(conversationId)) return null;
    const conversation = this.ctx.get('conversation', false) as
      | { readSessionSnapshot?(cid: string): { workdir?: unknown } | undefined }
      | undefined;
    const workdir = conversation?.readSessionSnapshot?.(conversationId)?.workdir;
    return typeof workdir === 'string' && workdir !== '' ? path.resolve(workdir) : null;
  }

  /** 会话自身的挂载根（meta/sessions/<cid>.json workspaceId → 登记表路径；缺席 / 未登记 / 损坏 = null） */
  private mountedRootOf(conversationId: string): string | null {
    let wsId: string | undefined;
    // 元数据在第二层（meta/sessions/<id>.json）——读面单源 readUserMetaObject
    const meta = readUserMetaObject(this.dataRoot, conversationId);
    if (meta !== null) {
      const v = meta.workspaceId;
      if (typeof v === 'string' && v !== '') wsId = v;
    }
    if (wsId === undefined) return null;
    try {
      // 登记表已迁第二层（meta/workspaces.json）；兼容窗回落旧位置
      const wsFile = fs.existsSync(path.join(this.dataRoot, 'meta', 'workspaces.json'))
        ? path.join(this.dataRoot, 'meta', 'workspaces.json')
        : path.join(this.dataRoot, 'workspaces.json');
      const raw: unknown = JSON.parse(fs.readFileSync(wsFile, 'utf-8'));
      // cr-627：盘上形态 = 宿主 owning 写者（ac-host-rows workspaces.ts——顶层
      // 数组）；旧测试数据的 {workspaces:[...]} 包装形态一并兼容（读面宽进）。
      const list = Array.isArray(raw)
        ? raw
        : raw !== null && typeof raw === 'object'
          ? (raw as { workspaces?: unknown }).workspaces
          : undefined;
      if (Array.isArray(list)) {
        for (const w of list) {
          if (w !== null && typeof w === 'object' && !Array.isArray(w)
            && (w as { id?: unknown }).id === wsId
            && typeof (w as { path?: unknown }).path === 'string') {
            return (w as { path: string }).path;
          }
        }
      }
    } catch { /* 缺席/损坏 = 未挂载 */ }
    return null;
  }

  /**
   * 同壳任务会话快照的链字段（agents/<agentId>/sessions/<cid>/session.json——
   * spawnInProcess writeSessionSnapshot 落盘词形）；缺席 / 损坏 / 路径组件
   * 非法（sessionDir 抛）= undefined（链断，不借）。
   */
  private sessionLinkOf(agentId: string, conversationId: string): { origin?: unknown; replyConversation?: unknown } | undefined {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(path.join(sessionDir(this.dataRoot, agentId, conversationId), 'session.json'), 'utf-8'));
      return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as { origin?: unknown; replyConversation?: unknown }
        : undefined;
    } catch {
      return undefined;
    }
  }
}

/**
 * ctx.convSettings 垫片（cr-565：会话级覆盖改树入宿主后的壳侧只读面）。
 *
 * 写面单源 = 宿主 conv-settings 行（web RPC：输入框模型菜单/设置面板），
 * 壳只读直取同一数据目录（<dataRoot>/conv-settings/<conversationId>.json
 * ——物理单副本，credentials 垫片同款 R-11 ③ 形态）。现读不缓存
 *（每 run 前重读语义）。
 *
 * 键注册面（registerKey/listKeys）住本垫片：主线「注册即归属」的扩展键
 * 由壳内扩展行自持，壳不写盘。注意跨树可见性：垫片注册的键只在壳侧目录
 *（宿主 `conv-settings/keys` 看不到，cr-1094 起无活案例——harnessTier 已
 * 整键退役）；需 UI 可见的内置语义键应进宿主 BUILTIN_KEYS。
 * 回读不做枚举校验——写侧由宿主服务单源把关（同一数据目录，双校验无益）；
 * 已回收键的存量值因此仍可见，消费方按未知值回落即可。
 */
class ConvSettingsShim extends Service {
  private dataRoot: string;
  private keys = new Map<string, { key: string; enum?: string[]; description?: string }>();

  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'convSettings');
    this.dataRoot = dataRoot;
  }

  registerKey(def: { key: string; enum?: string[]; description?: string }): void {
    this.keys.set(def.key, def);
    // 注册即归属：扩展行卸载时键自动回收（主线 ConvSettingsService 同义）
    this.ctx.fiber.effect(() => () => this.keys.delete(def.key), 'convSettings.key:' + def.key);
  }

  listKeys(): Array<{ key: string; enum?: string[]; description?: string }> {
    return [...this.keys.values()];
  }

  get(conversationId: string): Record<string, string> {
    if (conversationId.includes('/') || conversationId.includes('\\') || conversationId.includes('..')) {
      throw new Error('conversationId "' + conversationId + '" 非法（禁路径分隔 / ..）');
    }
    // 元数据已迁第二层（meta/conv-settings/<id>.json）；兼容窗回落旧位置
    let raw: unknown;
    try {
      try {
        raw = JSON.parse(fs.readFileSync(path.join(this.dataRoot, 'meta', 'conv-settings', conversationId + '.json'), 'utf-8'));
      } catch {
        raw = JSON.parse(fs.readFileSync(path.join(this.dataRoot, 'conv-settings', conversationId + '.json'), 'utf-8'));
      }
    } catch {
      return {}; // 双位置缺席/损坏 = 无覆盖
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v !== '') out[k] = v;
    }
    return out;
  }

  /** 壳侧无写权（D4 写者单源 = 宿主行）——静默吞掉会掩盖结构性越权，fail-loud */
  set(): never {
    throw new Error('convSettings 写面住宿主（conv-settings 行）——壳内不得写入会话覆盖');
  }

  /**
   * 决策面读取（cr-1083 conv-scope 批1）：无人桶恒返 {}——与主线
   * ConvSettingsService.effective 同语义（humanPresentOf 单源；会话键是
   * 用户偏好载体，无人桶残留值不得压 Agent 配置）。get 保持原样（展示面）。
   */
  effective(conversationId: string): Record<string, string> {
    return humanPresentOf(conversationId) ? this.get(conversationId) : {};
  }
}

/** ctx.session 最小面（主线消费口 = session.recordContext：ask-questions
 * 作答注入〔已收到用户回答〕/ 未响应通知等 context 材料落账 + 事件）。
 * 垫片 = 主线服务词汇 → 壳侧 conversation 服务 recordContext 的转发边界
 *（cr-625；落账/发射 owning = ConversationService——机器知 currentRun）。 */
export class SessionShim extends Service {
  constructor(ctx: Context) {
    super(ctx, 'session');
  }

  /** 会话历史回放（cr-712：主线 SessionService.history 面——collab
   * send_agent 委托对历史播种消费；此前垫片缺席致工具在壳内抛
   * "history is not a function"）。转发壳 ledger 读面（replayView 的
   * viewer 投影单源：viewer 的话 assistant、对端的话 user）；账本行
   * 缺席 = 空史（首条委托消息）。 */
  async history(
    conversationId: string,
    options: { viewer?: string } = {},
  ): Promise<Array<{ role: 'assistant' | 'user' | 'system'; content: string }>> {
    const ledger = this.ctx.get('ledger', false) as
      | { historyFor(uuid: string, viewer?: string): Array<{ role: 'assistant' | 'user' | 'system'; content: string }> }
      | undefined;
    return ledger === undefined ? [] : ledger.historyFor(conversationId, options.viewer);
  }

  /**
   * 已落账行读面（cr-1102/1103：主线 SessionService.records 的壳侧转发——
   * 此前缺席致 ac-memory 锚检测 TypeError / ac-skill 跨 run 去重恒空
   * fail-open 同根因）。转发 ledger.recordsFor 统一投影（context 行
   * 〔存量〕+ inject 事件〔v2 现行，source=injectSource〕）；ledger 行
   * 未装 / 域不可读 = 空清单（读失败不阻断消费方）。
   */
  async records(
    conversationId: string,
  ): Promise<Array<{ role: string; source?: string; agent_id?: string; content: string; injectSource?: string; label?: string; run?: string; seq?: number }>> {
    const ledger = this.ctx.get('ledger', false) as
      | { recordsFor(uuid: string): Array<{ role: string; source?: string; agent_id?: string; content: string; injectSource?: string; label?: string; run?: string; seq?: number }> }
      | undefined;
    return ledger === undefined ? [] : ledger.recordsFor(conversationId);
  }

  recordContext(
    conversationId: string,
    _agentId: string,
    content: string,
    extra: { source: string; label?: string; injectionId?: string; payload?: unknown },
  ): void {
    const conversation = this.ctx.get('conversation', false) as
      { recordContext(conversationId: string, content: string, extra: { source: string; label?: string; injectionId?: string; payload?: unknown }): Promise<void> } | undefined;
    if (conversation === undefined) return; // 会话行未装——降级不阻断（主线同语义）
    void conversation.recordContext(conversationId, content, extra).catch(() => {
      // 落账失败不阻断注入链（run 内消息已就位）——事件面仍发（直播行不丢）
    });
  }
}

/** 群账本尾读字节窗（cr-1650 recentPosts）：风暴期 ~260 帖/时 × p90 1.6KB ≈ 400KB，1 MiB 留足余量；超出即少计（已远超告警阈值，不影响判定） */
const POSTS_TAIL_BYTES = 1 << 20;
/** usage 审计流水尾读字节窗（cr-1731）：风暴小时全实例 ~0.5 MB（2026-12-12 实测，含其它会话的长 run 行），4 MiB 留足余量；超出即少计（已远超失控线，不影响判定） */
const USAGE_TAIL_BYTES = 4 << 20;

/** usage 审计流水行（cr-1731——宿主 usage 行 UsageAuditLine 的消费面子集；行词法归 ac-usage，此处只记读到的键） */
interface UsageFlowLine {
  timestamp?: unknown;
  agent?: unknown;
  conversationId?: unknown;
  /** run 成因（cr-1751 随行落盘）：'archive' = 归档整理轮——不计入群节奏刻度 */
  origin?: unknown;
  usage?: {
    promptAccumulated?: unknown;
    completion?: unknown;
    cacheHit?: unknown;
    cacheMiss?: unknown;
  } | null;
}

/** 流水文件集：按 UTC 日切片（usage-<日>.jsonl，行按自身时间戳归日）——统计窗跨 UTC 零点时要连前一日那片一起读 */
function usageFlowFilesOf(dataRoot: string, sinceMs: number, nowMs: number): string[] {
  const first = utcDayKey(sinceMs);
  const last = utcDayKey(nowMs);
  const out = [path.join(dataRoot, 'usage', 'usage-' + last + '.jsonl')];
  if (first !== last) out.push(path.join(dataRoot, 'usage', 'usage-' + first + '.jsonl'));
  return out;
}

/**
 * 流水行三桶（cr-1733）：命中 / 未命中 / 输出。provider 归一化口径下
 * cacheMiss = prompt − cacheHit（ac-openai / ac-anthropic 同款推导），与
 * completion 是累加轨；无缓存字段的行未命中回落 promptAccumulated（全价，
 * 宁高不低——2026-12-12 实测存量流水 100% 带缓存字段，回落只是防御）。
 * 缺字段 / 非数值 = 0。
 */
function bucketsOfFlowLine(line: UsageFlowLine): TokenBuckets {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const u = line.usage;
  if (u === null || u === undefined || typeof u !== 'object') return { cacheHit: 0, cacheMiss: 0, completion: 0 };
  const hit = num(u.cacheHit);
  return {
    cacheHit: hit,
    cacheMiss: u.cacheMiss === undefined ? Math.max(0, num(u.promptAccumulated) - hit) : num(u.cacheMiss),
    completion: num(u.completion),
  };
}
/**
 * ctx.group 垫片（cr-712：send_group/list_groups 壳内接通——群是 host 行
 * （groups/<gid>/group.json 由宿主写），壳侧此前无 group 服务，工具恒报
 * 「群服务未装载」）。读面 = ac-core-utils 纯读单源；send 面 = 成员流
 * 广播（方案 A，collab-delivery-gaps 裁决）：发送方自留言 + 逐成员信封
 * 扇出（经邮局 dispatch——与宿主 group/send 同形），扇出信封带
 * broadcast 标记，成员终稿只落自己成员流、**不回投发送方**（群是广播
 * 不是 1v1：串键污染与回声链同因消除，无需群级预算规则）。
 * cr-1547：另补投 user 端点（群 IM 账本 = user 域，user 桩唯一写者）。
 */
export class GroupShim extends Service {
  private dataRoot: string;
  private postOfficeAddress: string | undefined;
  constructor(ctx: Context, dataRoot: string, postOfficeAddress?: string) {
    super(ctx, 'group');
    this.dataRoot = dataRoot;
    this.postOfficeAddress = postOfficeAddress;
  }

  get(groupId: string) {
    try {
      return readGroupConfig(this.dataRoot, groupId) ?? undefined;
    } catch {
      return undefined; // 非法 gid（路径形态等）按不存在处理（主线 get 同语义）
    }
  }

  list() {
    return listGroupConfigs(this.dataRoot);
  }

  listForAgent(agentId: string) {
    return this.list().filter((g) => g.members.includes(agentId));
  }

  /** 完整参与面（主线 membersWithUser：成员 ∪ user 保留端点） */
  membersWithUser(groupId: string): string[] {
    const g = this.get(groupId);
    return g === undefined ? [] : [...new Set([...g.members, 'user'])];
  }

  isMember(groupId: string, agentId: string): boolean {
    return this.get(groupId)?.members.includes(agentId) === true;
  }

  /** 群成员流键判定（cr-1556 归档群档登记面）：gid~member 形——左段在册
   * 且右段是其成员。键面不可辨公理：a~b 与 gid~member 同形，语义问名册。
   * cr-1562：判据下沉 memberStreamGroupOf 单源（ledger 群成员流回放同用）。 */
  isMemberStream(key: string): boolean {
    return memberStreamGroupOf(this.dataRoot, key) !== null;
  }

  /**
   * 群节奏唤醒面（cr-1650——before-run 注入的数据面）：读 user 域群账本（cr-1547 群 IM
   * 账本 = 投递事实流：user 出站行 + 成员发言入站行，恒只含帖、无 run 行故
   * 不压缩）尾部 1 MiB。帖恒 role:'agent'（用户发言同形，agent_id='user'）；
   * context 行不计。
   *   · wake：viewer 末位发言之后的成员帖（= 本次唤醒消费、尚无本 Agent 回应
   *     的面——合批消费的帖都在其中）count 条，其中正文 @ 了 viewer（id 或显示名，
   *     群内称呼约定用显示名）的 mentioned 条。用户发言不计入 wake（对本 Agent
   *     恒相关，没有「未提及」语义）。
   *   · userWake：viewer 末位发言之后是否有用户发言（= 本轮多半由用户触发——
   *     对用户的话没有「没被点名」可言，cr-1678：感谢 / 收尾 / 向全群说的话
   *     不该被「未提及你保持沉默」压掉）。
   * 窗内帖数不计（cr-1731：节奏刻度改 token，归 recentSpend）。只认 user 域：
   * 成员流混有 run 轨迹且风暴期压缩频繁。账本缺席（群行未经 user 桩落账）/
   * 不可读 = 零计数。
   */
  recentPosts(groupId: string, viewer: string, sinceMs: number): { wake: { count: number; mentioned: number }; userWake: boolean } {
    const rows = readLedgerTail(sessionDir(this.dataRoot, 'user', groupId), POSTS_TAIL_BYTES);
    let lastOwnAt = 0;
    for (const r of rows) {
      if (r.role === 'agent' && r.agent_id === viewer && r.timestamp > lastOwnAt) lastOwnAt = r.timestamp;
    }
    const selfNames = [viewer];
    const display = displayNameOf(this.ctx.get('agents', false)?.get(viewer));
    if (display !== undefined && display !== '' && display !== viewer) selfNames.push(display);
    const wake = { count: 0, mentioned: 0 };
    let userWake = false;
    for (const r of rows) {
      if (r.role !== 'agent' || r.timestamp <= lastOwnAt || r.agent_id === viewer) continue;
      if (r.agent_id === 'user') { userWake = true; continue; }
      wake.count++;
      if (groupPostMentions(r.content, selfNames)) wake.mentioned++;
    }
    return { wake, userWake };
  }

  /**
   * 群节奏计费刻度的数据面（cr-1731 / cr-1733）：读宿主 usage 行的审计流水
   *（<root>/usage/usage-<UTC 日>.jsonl——与用量看板同一笔账；一行 = 一次 run 的
   * 收束计量，带会话键）尾部，会话键落在本群成员流（gid~member）的行按窗累加
   * 三桶（命中 / 未命中 / 输出）。cost = 窗内计费等效量（权重取 viewer 的
   * settings.group.rhythmWeights，以未命中输入价为 1）——只判档位，不进引导行
   * 文（cr-1742：mineCost / raw 无消费方已删）。归档整理轮行（origin=archive，
   * cr-1751 起入流水）不计：档位刻度按帖子驱动的 run 成本标定（cr-1731），压缩
   * 是机制开销不是群活跃度。流水是尽力面（收束信丢失由
   * 宿主 boot 对账回填；2026-12-12 实测缺额 2–3%）——缺席 / 截窗 / 坏行 = 少计，
   * 闸偏松不失灵。
   */
  recentSpend(groupId: string, viewer: string, sinceMs: number, nowMs = Date.now()): { cost: number } {
    const weights = groupRhythmWeightsOf((this.ctx.get('agents', false) as { settingsOf?(id: string, name?: string): unknown } | undefined)?.settingsOf?.(viewer, 'group'));
    const keyPrefix = '"conversationId":"' + groupId + '~';
    let cost = 0;
    for (const file of usageFlowFilesOf(this.dataRoot, sinceMs, nowMs)) {
      // 先串滤再解析：全实例流水里他群 / 他会话的行不物化
      for (const line of readTailLines(file, USAGE_TAIL_BYTES)) {
        if (!line.includes(keyPrefix)) continue;
        let r: UsageFlowLine;
        try {
          r = JSON.parse(line) as UsageFlowLine;
        } catch {
          continue; // 撕裂行跳过
        }
        const ts = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : Number.NaN;
        if (!(ts >= sinceMs) || !(ts <= nowMs)) continue;
        if (r.origin === ARCHIVE_RUN_ORIGIN) continue;
        cost += billingEquivalentOf(bucketsOfFlowLine(r), weights);
      }
    }
    return { cost };
  }

  /**
   * 群内发言（广播扇出——受理即返回；参与者 run 由各自成员流串行化门承担）。
   * cr-1728：发送时刻群节奏已是 storm 档 → 回执带 cooled——扇出照常（各成员流
   * 要落账），但收方会话机对本帖只落账不唤醒（ac-shell-conversation
   * groupWakeMuted）；回执如实说明，模型不把「发了没人接」读成被无视。档位与
   * 收方同源判定（刻度 = 窗内群计费等效量，cr-1731 / cr-1733）；收方判定在帖到达
   * 时刻——其间
   * 若有 run 收束入账，两侧可差一档。
   */
  async send(groupId: string, from: string, content: string): Promise<{ triggered: string[]; cooled?: true }> {
    const group = this.get(groupId);
    if (group === undefined) throw new Error('群 "' + groupId + '" 不存在');
    if (!group.members.includes(from)) throw new Error('发送者 "' + from + '" 不在群内');
    const conversation = this.ctx.get('conversation', false) as
      | { sendEnvelope(env: Envelope): Promise<void> }
      | undefined;
    if (conversation === undefined || this.postOfficeAddress === undefined) {
      throw new Error('邮局未装配——群扇出面不可用');
    }
    const ledger = this.ctx.get('ledger', false) as
      | { deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean> }
      | undefined;
    const requestId = 'g-' + issueRequestId();
    // 发言时刻单源（cr-1552）：自留言 timestamp 与两路扇出信封 sentAt 同值——
    // 成员域入站行 / 群 IM 账本入站行 ts 都等于发言时刻（此前各处回落落行
    // 时刻，满载下扇出延迟致跨行归并错序——与 postReply 同族缺陷）
    const sentAt = Date.now();
    const agents = this.ctx.get('agents', false) as { settingsOf?(id: string, name?: string): unknown } | undefined;
    const cooled = groupRhythmTierOf(
      this.recentSpend(groupId, from, sentAt - GROUP_RHYTHM_WINDOW_MS, sentAt).cost,
      groupRhythmTokenThresholdOf(agents?.settingsOf?.(from, 'group')),
    ) === 'storm';

    // 发送方自留言（自己成员流——群读面 = 全成员流合并，缺此行则自己
    // 的发言在群聊里不可见）；不触发自己的 run（自己的发言不是自己的入站）
    if (ledger !== undefined) {
      await ledger.deliverRow(memberStreamKey(groupId, from), [from, 'user'], 'group', {
        role: 'agent', content, agent_id: from, requestId, uuid: memberStreamKey(groupId, from),
        timestamp: sentAt,
      });
    }
    // 投递方式显式 queue（cr-1560）：群广播是话语不是在途 run 的补充素材
    // ——忙成员排队到本轮收束后合并消费（cr-1543：k 条一并进一个 run =
    // 一次回/不回决策，每成员流唤醒率 ≤ 1/run 与群消息速率无关）。steer
    // 会随到达率延长在途 run（上下文单调增长、有 pending 即不收束——
    // cr-1291 雪崩形态）；cr-1542 缺省翻转为 queue 时本扇出点未经裁决随动，
    // 此处补裁决并把 intent 写进信封（缺省再变不再牵连）。
    // run 成因显式 'direct'（cr-1889）：群发言 = 端点直接发言（与宿主 group/send 同词——
    // 两路扇出面恒同步；缺席会被壳侧盖 mechanism 判无人）
    const payload = { text: content, broadcast: true, delivery: 'queue' as const, meta: { origin: 'direct' } };
    const triggered: string[] = [];
    for (const member of group.members) {
      if (member === from) continue;
      await conversation.sendEnvelope({
        uuid: memberStreamKey(groupId, member),
        requestId,
        sender: from,
        to: member,
        kind: 'message',
        sentAt,
        payload,
      });
      triggered.push(member);
    }
    // 群 IM 账本补投 user 端点（cr-1547）：user 桩落 agents/user/sessions/<gid>/
    // 入站行 + 宿主桥接 group/message-posted 帧 + 群未读（与宿主 group/send
    // 同路；uuid = gid，名册由群行 setRoster 注入）
    await conversation.sendEnvelope({
      uuid: groupId,
      requestId,
      sender: from,
      to: 'user',
      kind: 'message',
      sentAt,
      payload,
    });
    return { triggered, ...(cooled ? { cooled: true as const } : {}) };
  }
}

/**
 * 数据根直读垫片行工厂（cordis Plugin——boot 装配进壳树，提供 agents /
 * agentStore / credentials / workspace / convSettings / session / group
 * 七服务）。不进行集目录（非能力行——接缝件，归 boot 编排）。
 */
export function makeShimsRow(dataRoot: string, rowToolFace?: () => Record<string, string[]>, postOfficeAddress?: string) {
  return {
    name: 'shell-data-root-shims',
    inject: [],
    apply(ctx: Context) {
      ctx.plugin(class extends AgentsShim {
        constructor(c: Context) { super(c, dataRoot, rowToolFace); }
      });
      ctx.plugin(class extends AgentStoreShim {
        constructor(c: Context) { super(c, dataRoot); }
      });
      ctx.plugin(class extends CredentialsShim {
        constructor(c: Context) { super(c, dataRoot); }
      });
      ctx.plugin(class extends WorkspaceShim {
        constructor(c: Context) { super(c, dataRoot); }
      });
      ctx.plugin(class extends ConvSettingsShim {
        constructor(c: Context) { super(c, dataRoot); }
      });
      ctx.plugin(class extends SessionShim {
        constructor(c: Context) { super(c); }
      });
      ctx.plugin(class extends GroupShim {
        constructor(c: Context) { super(c, dataRoot, postOfficeAddress); }
      });
    },
  } satisfies Plugin;
}
