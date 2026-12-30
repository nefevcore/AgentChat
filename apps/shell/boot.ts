// ============================================================
// boot.ts —— 壳进程 boot 编排：锁 → 行集派生 → 装配 → ipc 收信/控制面 → 恢复面。
//
// 编排序：
//   argv（dataRoot / agentId / 行集清单引用）
//   → acquire activation.lock（锁辖域 agent 级——单例语义，refused 即拒绝启动）
//   → rowset 派生 + 静态断言（warnings fail-loud）
//   → 行集装配（cordis 行 / rowAssemblers 注册表，缺装配器 fail-loud）
//   → transportHint socket 监听（信封入站 + manage 控制帧 + 流式旁带上行）
//   → inbox 恢复 / 「已重启」续跑注入 / answered 重放
//
// 关键不变量：
//   · 进度、指纹、装载失败清单落 boot-progress.json，诊断走 stderr——stdout 不
//     承载信号（宿主 adopted 后仅排水）。
//   · 流式旁带是瞬态面：不幂等、不确认、不入发件箱，事实源恒为账本。
//   · 退出意图 first-wins：42（restart_shell）一旦设立不被 0 覆盖。
//
// 正本：docs/design/assembly/host-shell-row-manifest.md（规格）/
// host-shell-decisions.md（裁决簿，「为什么」住彼处）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
  acquireActivationLock, releaseActivationLock, socketPathFor, prepareListenAddress, writeBootProgress, readBootProgress, appendRollingLine,
  makeEventEnvelope, issueRequestId,
  AdmissionGate, FrameDecoder, encodeFrame, isStreamFrame, makeManageReply, isManageRequest,
  streamFrameFromDelta, probeActivationHolder, LOCK_HEARTBEAT_MS,
  type ActivationLockInfo, type AcquireResult, type Envelope, type StreamFrame, type StreamMeta,
} from 'ac-envelope-core';
import * as net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, FiberStates, Logger, type Exporter, type Fiber, type Plugin } from '@agentchat/cordis';
import { readCatalog, fitInstalledRows, readAssemblyPatch, resolveReplacements, mergeMenu, applyAssemblyLayer, menuDefinitionFingerprint, type RowDescriptor, type MenuEntry } from 'ac-rowset-core';
import { readRegistryFailSoft } from 'ac-plugin-core';
import { DEV_MODE } from 'ac-sandbox-core';
import { readAgentConfig, readAgentPatchV3At, writeAgentPatchV3At, migrateAgentPatchAt, needsConfigMigration, runConfigMigration, aggregateConfigChains, displayNameOf, type ConfigMigrationEdge } from 'ac-agents-core';
import { subjectFingerprint } from 'ac-fingerprint-core';
import { IMPORTED_ROWS, rowOptionsFor, makeShimsRow, makeToolsGateRow, makeSystemStatusRow, makeArchiveRow, makeSessionDigestRow, makePluginDevRow, makeRestartRow, makeAutoTitleRow, ON_DEMAND_ROWS, guardPluginModule, type ArchiveOutcome } from 'ac-shell-rows';
import { makeHostFaceClientRow } from 'ac-host-face-client';
import { handleAdminFrame, type AdminFrame } from './admin-frame.ts';
import { shellSelfRoot, startHostRevive } from './host-revive.ts';
import { makeLedgerRow, type InboxSnapshot } from 'ac-ledger';
import { scriptedBenchRow, type BenchRunOptions, type BenchReport } from 'ac-bench';
import { makeConversationRow } from 'ac-shell-conversation';
import { makeSubagentRow } from 'ac-shell-subagent';
import type { LlmStreamChunk } from 'ac-llm';
import type { LoopRunRequest, LoopRunResult } from 'ac-agent-loop';

// ============================================================
// 壳侧 logger 的 warn / error 落 stderr 诊断面。骨架 logger-console 行
// （ConsoleExporter）只写 stdout——宿主 adopted 后 stdout 仅排水不落盘，壳内
// ctx.logger.warn（归档首代不落边界 / 整理轮失败 …）会无处可查。stderr 是宿主
// 捕获面（滚动落 .runtime/logs/shell-<agent>.log + 转宿主控制台），挂一个
// exporter 即接通。info / debug 不落——走既有 stdout 面，不把滚动日志刷成业务
// 流水。levels.default=DEBUG 全放行后按 type 自滤：cordis 把 WARN 编在 INFO
// 之上（数值更大），缺省 INFO 门会漏掉 warn。
// ============================================================
export function installStderrLogExporter(ctx: Context): () => void {
  const exporter: Exporter = {
    colors: false,
    maxLength: 2000,
    levels: { default: 3 },
    export: (message) => {
      if (message.type !== 'warn' && message.type !== 'error') return;
      process.stderr.write('[shell] ' + message.type + ' ' + message.name + ': ' + Logger.format(exporter, message) + '\n');
    },
  };
  return ctx.logger.exporter(exporter);
}

// —— idle-exit 探针（收割判据——run / inbox 待消费 / 在途交互 / 活跃 job 四面
// 全空、且无待空闲压缩的大会话才可收割；任一在场 = 阻止。软取服务面，缺席 =
// 行不在集 → 该面视闲——行集裁剪的合法降级） ——

export function shellIsIdle(ctx: Context): boolean {
  // ① run 在途（conversation busy——串行化门状态）
  const conv = ctx.get('conversation', false) as { isBusy(): boolean } | undefined;
  if (conv !== undefined && conv.isBusy()) return false;
  // ② inbox 待消费（ledger inbox durable——链跑队列事实源；跨全部会话扫描）
  const ledger = ctx.get('ledger', false) as
    | { inboxList(uuid: string): unknown[] } & { [k: string]: unknown }
    | undefined;
  if (ledger !== undefined && ledgerHasPendingInbox(ledger)) return false;
  // ③ 在途交互（durable pending——ask_questions 等待中）
  const durable = ctx.get('durableInteraction', false) as { listOpen(): unknown[] } | undefined;
  if (durable !== undefined && durable.listOpen().length > 0) return false;
  // ④ 活跃 job（jobs running/stopping——壳子进程 job 随进程蒸发，活跃 job 阻止收割）
  const jobs = ctx.get('jobs', false) as { list(): Array<{ status: string }> } | undefined;
  if (jobs !== undefined && jobs.list().some((j) => j.status === 'running' || j.status === 'stopping')) return false;
  // ⑤ 待空闲压缩：大会话要在空闲 45 分钟起（51 分前）、供应商前缀缓存过期前发起整理轮
  // ——壳 15 分钟就 idle-exit，定时器若无续命永远不会响。archive 行报「窗口未关」
  //（含尚未到点的，它将会触发）即续命到窗口关闭（最长 afterMin + windowMin 分）；
  // 出窗 / 关闭 / 会话太小 = 不阻止，照常收割。archive 行缺席 = 视闲。
  const archive = ctx.get('archive', false) as { idleCompactPending?: () => boolean } | undefined;
  if (archive !== undefined && archive.idleCompactPending?.() === true) return false;
  return true;
}

/** inbox 扫描（ledger 会话目录直读——writer 注册表只持已活跃会话，durable
 * inbox 可能属于早已 idle 的会话；扫描 sessions/<uuid>/inbox/ 非空即有待消费） */
function ledgerHasPendingInbox(ledger: { inboxList(uuid: string): unknown[] } & { [k: string]: unknown }): boolean {
  // inboxList 按 uuid——本探针不能枚举会话（registry 是惰性 Map）。降级：
  // 会话根扫描（直接读盘——探针语义，非服务面），根集取 sessionRoots() 单源
  // ——重定向会话（如 reception 真身）的 inbox 同样被探到，idle 判定不误。
  const roots = (ledger as { sessionRoots?: () => string[] }).sessionRoots?.();
  if (roots === undefined) return false;
  try {
    for (const root of roots) {
      let uuids: string[] = [];
      try { uuids = fs.readdirSync(root); } catch { continue; }
      for (const uuid of uuids) {
        const inboxDir = path.join(root, uuid, 'inbox');
        try {
          if (fs.readdirSync(inboxDir).length > 0) return true;
        } catch { /* 该会话无 inbox 目录 */ }
      }
    }
  } catch { /* 根目录缺席 */ }
  return false;
}

// —— argv 契约 ——

export interface ShellBootArgs {
  dataRoot: string;
  agentId: string;
  /** 行集清单引用：缺省 = 数据根内 row-catalog.json + AgentConfig.tools 派生 */
  catalogFile?: string;
  /** 注册确定性 mock provider（e2e / 无凭据环境——model 'mock' 路由命中） */
  mockProvider?: boolean;
  /** 邮局 ipc 地址（跨壳投递面；缺席 = CLI 直连形态无跨壳回信） */
  postOffice?: string;
  /** 父壳拉起的子壳形态标记（argv 仍接受；boot 不消费——stdin EOF 不触发自杀，
   * 孤儿收割兜底 = idle-exit） */
  persist?: boolean;
  /** 宿主 boot 入口：邮局失联时壳侧复活宿主；与 --post-office 同在场才武装
   * ——CLI 直连形态无此职责 */
  hostBoot?: string;
  /** 宿主 web 端口（复活拉起时回填 --port；缺席 = 宿主缺省档） */
  hostPort?: number;
}

export function parseShellArgs(argv: string[]): ShellBootArgs {
  const out: Partial<ShellBootArgs> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const val = argv[i + 1];
    if (typeof val !== 'string') throw new Error('argv 形态错误：' + key + ' 缺值');
    if (key === '--data-root') out.dataRoot = val;
    else if (key === '--agent-id') out.agentId = val;
    else if (key === '--catalog') out.catalogFile = val;
    else if (key === '--post-office') out.postOffice = val;
    else if (key === '--persist') out.persist = val === '1' || val === 'true';
    else if (key === '--host-boot') out.hostBoot = val;
    else if (key === '--host-port') out.hostPort = Number(val);
    else if (key === '--mock-provider') out.mockProvider = val === '1' || val === 'true';
    else throw new Error('未知 argv 键：' + key);
  }
  if (!out.dataRoot || !out.agentId) {
    throw new Error('壳 boot 缺少必选参数：--data-root 与 --agent-id');
  }
  return out as ShellBootArgs;
}

// —— rowset 派生 + 静态断言 ——

/** 仓库根定位（config 迁移链聚合锚——上溯找 pnpm-workspace.yaml；8 层未中 = 起点自身） */
function repoRootOf(moduleUrl: string): string {
  let dir = path.dirname(fileURLToPath(moduleUrl));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

/** boot-graph 快照落盘（agents/<id>/boot-graph.json，每 boot 覆写——「这个 Agent
 *  实际装了什么」的审计视图；非承重面，写失败仅警告）。工具面 = 装配后注册面
 *  dump（行→工具归属经 fiber 名反查）。 */
function writeBootGraphSnapshot(
  dataRoot: string,
  agentId: string,
  rowset: ShellMenuRowset,
  rowTools: Record<string, string[]>,
): void {
  try {
    const dir = path.join(dataRoot, 'agents', agentId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'boot-graph.json');
    const toolNames = [...new Set(Object.values(rowTools).flat())].sort();
    const body = JSON.stringify({
      agentId,
      at: new Date().toISOString(),
      rows: rowset.rowIds,
      tools: toolNames,
      rowTools,
    }, null, 2) + '\n';
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, body, 'utf-8');
    fs.renameSync(tmp, file);
  } catch (err: unknown) {
    process.stderr.write('[shell] boot-graph 快照写失败（审计面，不阻断）：' + String(err) + '\n');
  }
}

/** 菜单装配行集（mergeMenu 合成产物——rows = 行定义投影） */
export interface ShellMenuRowset {
  rowIds: string[];
  rows: RowDescriptor[];
  notices: string[];
  errors: string[];
  replacedIds: Set<string>;
}

/** workspace 依赖闭包（主体指纹的足迹面）：包根 → 自身 + 递归
 * package.json dependencies（workspace:/link: 协议——运行时足迹；dev
 * 依赖不入）。环安全；坏 package.json 不阻断 boot——该包根自身仍入指纹。
 * memo：包根 → 该包闭包子树，调用方
 * 跨多次调用传入同一张表——每行闭包都带同一批纯库（34 行 = 528 节点 /
 * 75 唯一根），逐行重走 = 同一份 package.json 读 7 遍；表只在单次计算内
 * 有效（依赖声明在两次计算之间可变，不做进程级缓存）。 */
export function workspaceClosureRoots(pkgRoot: string, memo?: Map<string, string[]>): string[] {
  const repoRoot = (() => {
    let dir = pkgRoot;
    for (let i = 0; i < 8; i++) {
      if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return pkgRoot;
  })();
  const table = memo ?? new Map<string, string[]>();
  // 子树 = 自身 + 各 workspace 依赖的子树（去重）。进行中即入表（环安全：
  // 环回到进行中的节点只拿到其已累积的部分子树——均为合法闭包成员）
  const walk = (dir: string): string[] => {
    const resolved = path.resolve(dir);
    const cached = table.get(resolved);
    if (cached !== undefined) return cached;
    const subtree = [resolved];
    table.set(resolved, subtree);
    let deps: Record<string, string> = {};
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf-8')) as {
        dependencies?: Record<string, string>;
      };
      deps = pkg.dependencies ?? {};
    } catch {
      return subtree; // 无/坏 package.json——叶节点
    }
    for (const [name, spec] of Object.entries(deps)) {
      if (!spec.startsWith('workspace:') && !spec.startsWith('link:')) continue;
      // workspace 协议：包名即依赖键（spec 只是版本约束）；解析 = pnpm
      // workspace 惯例 packages/<name>（apps 域回退）
      for (const cand of [path.join(repoRoot, 'packages', name), path.join(repoRoot, 'apps', name)]) {
        if (fs.existsSync(path.join(cand, 'package.json'))) {
          for (const root of walk(cand)) if (!subtree.includes(root)) subtree.push(root);
          break;
        }
      }
    }
    return subtree;
  };
  return [...walk(pkgRoot)];
}

/** 目录行 → 菜单行定义（name = link: 装载路径——installed 行 = link: 安装目录） */
function rowToMenuEntry(row: RowDescriptor): MenuEntry {
  return {
    id: row.id,
    ...(row.path !== undefined ? { name: 'link:' + row.path } : {}),
    ...(row.requires !== undefined ? { requires: row.requires } : {}),
  };
}

/**
 * 行集静态断言（纯函数；warnings 非空 = fail-loud）。行集 = mergeMenu 合成：
 * 骨架 ∪ patch 定义 ∪ installed；用户全局层（shell.patch.yml）只做停用与
 * config，replace 先行换向。
 */
export function deriveAndAssertRowset(
  dataRoot: string,
  agentId: string,
  catalogFile: string | undefined,
  configChains?: Record<string, ConfigMigrationEdge[]>,
): ShellMenuRowset {
  const dataRootAbs = path.resolve(dataRoot);
  const catalogBase = readCatalog(catalogFile ?? path.join(dataRoot, 'row-catalog.json'));
  const shellRows = catalogBase.rows.filter((r) => r.tree === 'shell');
  const installed = fitInstalledRows(dataRootAbs, 'shell', agentId);
  if (installed.warnings.length > 0) {
    process.stderr.write('[shell] installed 登记对账警告：' + installed.warnings.join('；') + '\n');
  }
  // 用户全局差量层（shell.patch.yml——停用 / except 豁免 / replace 替换）：
  // 用户手写文档，全程警告降级不阻断 boot
  const layer = readAssemblyPatch(path.join(dataRootAbs, 'profile'), 'shell');
  const replaced = resolveReplacements(shellRows, layer.replace, dataRootAbs);
  if (layer.warnings.length > 0 || replaced.warnings.length > 0) {
    process.stderr.write('[shell] shell.patch.yml 用户差量层：'
      + [...layer.warnings, ...replaced.warnings].join('；') + '\n');
  }
  const skeletonRows = replaced.rows.filter((r) => r.zone === 'skeleton');
  const capabilityRows = replaced.rows.filter((r) => r.zone === 'capability' || r.zone === undefined);
  const skeleton = skeletonRows.map(rowToMenuEntry);
  const capability = capabilityRows.map(rowToMenuEntry);
  const installedDefs = installed.rows.map(rowToMenuEntry);
  const agentDirAbs = path.join(dataRootAbs, 'agents', agentId);
  // 实例装配：v3 菜单片段唯一读面（惰性走链）——v0/v1 存量 → 链驱动迁移到
  // v2 + config.json 归档为 .migrated（原子纪律：writeAgentPatchV3At 临时文件 +
  // fsync + rename + 留一代备份）；不可迁（对账失败等）= throw fail-loud；无身份 =
  // 报错指路迁移脚本。v2 基线戳不设漂移门：基座/安装态演化经下方定义面校准
  // 自动传导，若阻断 boot 则 restart_shell 自我迭代闭环断。
  let v3 = readAgentPatchV3At(agentDirAbs);
  const lazyNotices: string[] = [];
  if (v3 === null) {
    const lazy = migrateAgentPatchAt({ dir: agentDirAbs, skeleton, capability });
    if (lazy !== null) {
      const trail = lazy.reports.map((r) => 'v' + r.from + '→v' + r.to).join(' ');
      lazyNotices.push('惰性迁移：agent.patch v' + lazy.fromVersion + ' → v2（' + trail + '）——config.json 已归档为 config.json.migrated');
      for (const note of lazy.notices) lazyNotices.push('迁移 notice：' + note);
      v3 = readAgentPatchV3At(agentDirAbs);
    }
  }
  if (v3 === null) {
    const config = readAgentConfig(dataRoot, agentId);
    throw new Error(
      'agent.patch.yml v3 菜单片段缺席（惰性迁移不可达——无身份或形态不可识别'
      + (config === null ? '且配置缺席' : '——检测到旧形态配置') + '）——'
      + '先迁移（node scripts/migrate-agent-patch.mjs ' + dataRootAbs + '）：' + agentDirAbs,
    );
  }
  // 对账校准面（定义副本是缓存，不是数据）：现算来源定义指纹 ≠
  // patch 内指纹 → 定义面自动重写为来源定义（行内 config 原样保留），
  // 来源消亡的孤儿定义丢弃——行定义无保守升级语义，保留旧定义是漂移
  const calibrationNotices: string[] = [];
  let defs = v3.defs;
  // 来源定义全集（校准与 config 迁移共用——指纹重算面）
  const sources = new Map<string, MenuEntry>();
  for (const src of [...capability, ...installedDefs]) {
    if (!sources.has(src.id)) sources.set(src.id, src);
  }
  if (defs.some((d) => d.id in v3.fingerprints)) {
    let dirty = false;
    const next: MenuEntry[] = [];
    for (const def of defs) {
      const stored = def.id in v3.fingerprints ? v3.fingerprints[def.id] : undefined;
      if (stored === undefined) {
        next.push(def); // 无溯源戳（手写 installed 定义等）——原样保留
        continue;
      }
      const source = sources.get(def.id);
      if (source === undefined) {
        calibrationNotices.push('校准：行 ' + def.id + ' 出厂/installed 来源已消亡——定义丢弃');
        dirty = true;
        continue;
      }
      if (menuDefinitionFingerprint(source) !== stored) {
        calibrationNotices.push('校准：行 ' + def.id + ' 定义重写为来源定义（config 保留）');
        next.push({ ...source, ...(def.config !== undefined ? { config: def.config } : {}) });
        dirty = true;
      } else {
        next.push(def);
      }
    }
    if (dirty) {
      defs = next;
      const fingerprints: Record<string, string> = {};
      for (const def of defs) {
        const source = sources.get(def.id);
        if (source !== undefined) fingerprints[def.id] = menuDefinitionFingerprint(source);
      }
      writeAgentPatchV3At(agentDirAbs, defs, fingerprints);
    }
  }
  // 行内 config 惰性迁移（config 面有策略，与定义面指纹校准同节奏）：stored
  // configVersion < 链 current → 逐边应用 → 原子落盘（同 writeAgentPatchV3At
  // 备份纪律）；链缺边/不可迁 → config.legacy + notice 明示手动重设（显式麻烦
  // 用户，不静默猜）。链注入缺省空 = 零迁移（无声明行的合法零态）。
  const configMigrationNotices: string[] = [];
  if (configChains !== undefined) {
    const migrated: MenuEntry[] = [];
    for (const def of defs) {
      if (!(def.id in configChains)) { migrated.push(def); continue; }
      const chain = configChains[def.id];
      if (!needsConfigMigration(chain, def.config)) { migrated.push(def); continue; }
      const out = runConfigMigration(chain, def.config, def.id);
      if (out.reports.length > 0) {
        const trail = out.reports.map((r) => 'v' + r.from + '→v' + r.to).join(' ');
        configMigrationNotices.push('config 迁移：行 ' + def.id + ' ' + trail + '——已自动升级');
      }
      configMigrationNotices.push(...out.notices); // legacy 路径 notice（手动重设明示）
      migrated.push({ ...def, config: out.config });
    }
    if (migrated.some((d, i) => d !== defs[i])) {
      defs = migrated;
      const fingerprints: Record<string, string> = {};
      for (const def of defs) {
        const source = sources.get(def.id);
        if (source !== undefined) fingerprints[def.id] = menuDefinitionFingerprint(source);
      }
      writeAgentPatchV3At(agentDirAbs, defs, fingerprints);
    }
  }
  const menu = mergeMenu({ skeleton, patch: defs, installed: installedDefs });
  if (menu.errors.length > 0) {
    throw new Error('行集静态断言失败：\n  ' + menu.errors.join('\n  '));
  }
  // 用户全局层应用（停用/config；骨架区 = 恒装面——骨架即席位护栏本体）。
  // 键面自述：目录行 configKeys → 未知键 warn 比对源
  const seatIds = skeletonRows.map((r) => r.id);
  const rowConfigKeys = new Map(replaced.rows
    .filter((r) => r.configKeys !== undefined)
    .map((r) => [r.id, r.configKeys as string[]]));
  const applied = applyAssemblyLayer(menu, layer.entries, agentId, seatIds, rowConfigKeys);
  const entries = applied.entries;
  const skeletonIds = new Set(skeletonRows.map((r) => r.id));
  const rows: RowDescriptor[] = entries.map((entry) => ({
    id: entry.id,
    tree: 'shell' as const,
    ...(skeletonIds.has(entry.id) ? { zone: 'skeleton' as const } : {}),
    ...(entry.name !== undefined ? { path: entry.name.replace(/^link:/, '') } : {}),
    ...(entry.requires !== undefined ? { requires: entry.requires } : {}),
  }));
  return {
    rowIds: rows.map((r) => r.id),
    rows,
    // notice 单通道：惰性迁移/校准/config 迁移/用户层全部汇聚 rowset.notices
    notices: [...lazyNotices, ...calibrationNotices, ...configMigrationNotices, ...menu.notices, ...applied.notices],
    errors: [],
    replacedIds: replaced.replacedIds,
  };
}

/**
 * 插件行装配器：安装目录 manifest.entry 动态 import → ctx.plugin。
 * 装载 = 授权动作——插件代码缺省只在壳进程内进进程；宿主面扩展须经 host
 * 权限位人签门控（apps/host/boot.ts assembleHostPluginRow 同一道闸）。行 id /
 * 工具面来自 installed.yml 反向适配投影（安装器登记，熔断/撞名已在宿主侧
 * 剔除）。装载失败记入 pluginLoadFailures 随 boot-progress.json 回报——熔断
 * 裁决归宿主，壳 boot 不被第三方插件拖死。
 */
export async function assemblePluginRow(row: RowDescriptor, ctx: Context): Promise<Fiber> {
  if (row.path === undefined || Array.isArray(row.path)) {
    // 插件行 path 恒单目录（安装目录单源）——数组形是出厂行的多包指代，不适用于插件
    throw new Error('插件行 path 非法（须为单安装目录）：' + row.id);
  }
  const installDir = row.path;
  const manifest = JSON.parse(fs.readFileSync(path.join(installDir, 'manifest.json'), 'utf-8')) as { entry?: unknown; name?: unknown };
  const entry = typeof manifest.entry === 'string' && manifest.entry !== '' ? manifest.entry : 'index.ts';
  const mod = await import(pathToFileURL(path.join(installDir, entry)).href) as unknown as Plugin;
  // 装载边界硬闸：官方命名空间冒充即拒载 + fiber 名钉死
  // manifest.name（无名模块归属确定——owner/信任面/grants 查询键单源）
  const manifestName = typeof manifest.name === 'string' && manifest.name !== '' ? manifest.name : row.id;
  return ctx.plugin(guardPluginModule(mod, manifestName));
}

/**
 * 插件 risk 授予快照查询工厂：registry.json 授予面 → Set<manifest.name>。fail-soft（registry 损坏 = 空集——所有插件恒不可信，
 * fail-closed 方向）。
 */
function makeRiskGranted(dataRoot: string): (owner: string) => boolean {
  const { doc } = readRegistryFailSoft(dataRoot);
  const granted = new Set<string>();
  for (const [name, rec] of Object.entries(doc.plugins)) {
    if (rec !== undefined && rec.permissions.includes('risk')) granted.add(name);
  }
  return (owner: string) => granted.has(owner);
}

// —— 装配面 ——

/** 可装配行注册表：行 id → 装配器（null = 占位行——只计就位不装配）。
 * cordis 行（IMPORTED_ROWS 命中）不经此面——真行优先 cordis 装配。
 * 装配器可返回 Fiber（ctx.plugin 的句柄）——assembleRows 统一做 ACTIVE
 * 终检与逆序 dispose。 */
export type RowAssembler = (ctx: unknown) => Promise<Fiber | void> | Fiber | void;
const rowAssemblers = new Map<string, RowAssembler | null>();

export function registerRowAssembler(rowId: string, assemble: RowAssembler | null): void {
  rowAssemblers.set(rowId, assemble);
}

// 骨架预注册：目录内全部 shell 行占位（null）——真实装配器逐行注册替换；
// 目录外行 id 仍 fail-loud（行集清单引用了不存在的行）。
export function seedPlaceholderAssemblers(catalogRows: Array<{ id: string; tree: string }>): void {
  for (const row of catalogRows) {
    if (row.tree === 'shell' && !rowAssemblers.has(row.id)) rowAssemblers.set(row.id, null);
  }
}

/**
 * 装配行集：真行两来源——
 *   ① IMPORTED_ROWS 命中（主线沿用行导入）→ ctx.plugin 装配（inject 声明
 *      推导依赖，PENDING 自然解析；数据根行 options 经 opts.rowOptions 注入）。
 *      行↔插件 1:1——行在菜单即插件装配，不在即不装；
 *   ② rowAssemblers 注册（占位 null / 其余装配器）。
 * 两者皆缺 = fail-loud（行集清单引用了无实现的行）。
 */
export async function assembleRows(
  rowIds: string[],
  ctx: Context | null,
  opts: {
    onRowReady?: (id: string) => void;
    /** 数据根行 options（IMPORTED_ROWS 的构造参数——config/memory/skill root） */
    rowOptions?: Record<string, unknown>;
    /** 替换行（shell-custom replace——id 命中 = 绕过 IMPORTED_ROWS 出厂实现，
     * 走 rowAssemblers 的替换件动态装载） */
    customImplIds?: ReadonlySet<string>;
  } = {},
): Promise<{ ready: number; fibers: Fiber[]; fiberNames: Record<string, string> }> {
  let ready = 0;
  const fibers: Fiber[] = [];
  // 行 id → fiber 名（工具归属反查锚——注册面 owner 即 fiber 名）
  const fiberNames: Record<string, string> = {};
  for (const id of rowIds) {
    if (id in IMPORTED_ROWS && ctx !== null && !opts.customImplIds?.has(id)) {
      const config = opts.rowOptions?.[id];
      const fiber = config === undefined ? ctx.plugin(IMPORTED_ROWS[id]) : ctx.plugin(IMPORTED_ROWS[id], config);
      await fiber;
      fibers.push(fiber);
      fiberNames[id] = fiber.name;
    } else {
      const assemble = rowAssemblers.get(id);
      if (assemble === undefined || assemble === null) {
        throw new Error('行 ' + id + ' 无装配器——既无导入实现（IMPORTED_ROWS）也无注册的 rowAssemblers');
      }
      const fiber = await assemble(ctx);
      if (fiber !== undefined) {
        fibers.push(fiber as Fiber);
        fiberNames[id] = (fiber as Fiber).name;
      }
    }
    ready++;
    opts.onRowReady?.(id);
  }
  // 装配终检：排空至定点。PENDING fiber 的 await 立即返回不报错
  //（依赖未到——闭包/装配序缺口的静默面）——统一排空后断言 ACTIVE：倒序
  // 装配的瞬态在此收敛，行集闭包缺口（依赖行被排除/目录漂移）fail-loud。
  // 经 fiber.await() 排空而非 `await fiber`——ctx.plugin 返回的包装是 thenable，
  // 但 rowAssemblers 路径落表的是裸 Fiber（await 裸 Fiber 不等待）。
  for (const fiber of fibers) await fiber.await();
  for (const fiber of fibers) {
    if (fiber.state !== FiberStates.ACTIVE) {
      throw new Error(
        '行 <' + fiber.name + '> 装配后未激活（PENDING——依赖行不在行集：requires 闭包缺口或被显式排除）',
      );
    }
  }
  return { ready, fibers, fiberNames };
}

// —— boot 主体 ——

/** 退出前在途 usage 帧等冲出上限：正常帧亚毫秒级（单次 ipc write）；
 *  死连接的 connect 撞 ipc 超时（15s）——退出门槛不等满，超时后剩余帧归宿主
 *  对账面（账本 run-end 行事实源）。 */
const USAGE_FLUSH_TIMEOUT_MS = 2_000;

export interface ShellBootResult {
  lockInfo: ActivationLockInfo;
  rowset: ShellMenuRowset;
  rowsReady: number;
  /** 装配树（cordis 通道——服务观测面；close() 即收割） */
  ctx: Context;
  transportHint: string;
  /** 主体指纹（boot.ready 自报同源） */
  fingerprint: { root: string; entries: Record<string, string> };
  /** 行 id → 工具名（boot 收尾快照——审计面专用；承重路径走活查询回调） */
  rowTools: Record<string, string[]>;
  /** 流式旁带发射面（壳 → 宿主单向；无订阅连接 = 丢弃返回 false） */
  emitStream(frame: StreamFrame): boolean;
  /** 控制帧面（拉起方 → 壳：interrupt / bench 等——manage 通道的内态实现） */
  control(frame: ControlFrame): Promise<unknown>;
  /** 「已重启」注入面：take = 退出路径取走未投键（并入重启
   * marker，下代投递）——注入不与退出竞态；无注入面（CLI 直连无邮局
   * 等形态）= undefined。 */
  restartedNoteTake(): string[];
  /** 在途 usage 计量帧等冲出：settleRun 发射的 usage-run 帧登记
   *  面——进程入口退出前 await（上限兜底，防死连接吊命）。收束点即退出点的
   *  restart / archive 族在途帧会被进程退出截断，本面是宿主对账面兜底以外的
   *  第一道防线。超时 = USAGE_FLUSH_TIMEOUT_MS。 */
  usageFramesFlush(): Promise<void>;
  close(): Promise<void>;
}

/**
 * 取锁探针：refused ≠ 真活——证死因子（pid / 心跳租约）未命中不能定谳，经能力
 * 探针（probeActivationHolder）二次确认：应答 bootId 匹配 = 真活壳（拒绝，
 * 错误附凭据）；无应答 = 近期崩溃的租约残温（重试即接管）。探针只做诊断
 * 定谳、不授权接管——装配窗口的真壳尚无 socket，无应答 ≠ 死，授权即双壳
 * split-brain；接管权威归 lock.ts 证死因子。
 */
async function acquireWithProbe(agentDir: string, lockInfo: ActivationLockInfo): Promise<{ lock: AcquireResult; probeEvidence: string | null }> {
  const lock = acquireActivationLock(agentDir, lockInfo);
  if (lock.kind !== 'refused') return { lock, probeEvidence: null };
  const probeEvidence = await probeActivationHolder(lock.holder);
  return { lock, probeEvidence };
}

/** 控制帧（拉起方控制通道——非信封数据面：动作即刻执行，无 uuid/delivery 语义） */
export type ControlFrame =
  | { ctrl: 'interrupt'; conversationId?: string }
  | { ctrl: 'bench'; suite: string; options: BenchRunOptions }
  | { ctrl: 'tool'; name: string; args?: Record<string, unknown>; conversationId?: string }
  /** 装配预览（跨进程 dry-run）：system-prompt 三档链干跑 / assembly 工具目录 */
  | { ctrl: 'preview'; what: 'system-prompt'; conversationId?: string }
  | { ctrl: 'preview'; what: 'assembly-tools' }
  /** 壳内管理面：goal / todo 等会话桶状态——宿主 RPC 面的壳内半边 */
  | AdminFrame
  /** 系统面：shutdown = 优雅退出请求（接管宿主经 socket 下发） */
  | { ctrl: 'system'; op: 'shutdown' }
  /** 监控面板重启：走安全重启链（requestRestart → exit 42，宿主立即重拉） */
  | { ctrl: 'restart' }
  /** 持有者探针：无副作用只读——bootId/pid 身份回显，锁接管裁决用；detail = 监控面板附加运行指标 */
  | { ctrl: 'probe'; detail?: boolean };

/** 小体积正文随帧阈值（cr-2188 2026-12-29）：正文 UTF-8 字节数 ≤ 本值即随帧，
 *  前端直播卡到帧即可展开、不等 500ms 去抖 + 全量首屏重拉（取 26 字符的
 *  时间信息 / 技能目录 / 执行者清单 / 1.2K 的归档请求一类机制材料；技能正文等
 *  大体积仍走瘦身纪律——落账后重拉同锚吸收）。口径与 bytes 同：UTF-8 字节数
 *  （cr-2189 正名——此前 content.length 对中文低估约 3 倍，阈值随口径重标定
 *  2048 码元 → 4096 字节，覆盖面不变）。发射点不裁——事件是进程内扇出，正文
 *  只是引用；阈值在此单点裁。 */
export const INJECT_INLINE_MAX_BYTES = 4096;

/** 上下文注入事件 → 直播帧（字段清单单源——纯函数，可单测）。
 *  meta 的展示数据面逐键随帧：label / origin / delivery / injectionId / run /
 *  payload / bytes / content——前端据此判注入卡 kind、作答行（interactionId +
 *  outcome）并回原提问卡；bytes 驱动载入态（cr-2164 2026-12-29：此前两跳
 *  白名单都漏 bytes，直播卡无「载入中」提示、看似已就位却点不开）；content
 *  按 INJECT_INLINE_MAX_BYTES 放行（cr-2188 / 2189）。会话键空或 meta 缺席 = 无帧
 *  （null）。 */
export function contextInjectedFrameOf(
  conversationId: string,
  agent: string | undefined,
  meta: { source: string; injectionId?: string; run?: string; label?: string; origin?: string; delivery?: string; payload?: unknown; bytes?: number; content?: string } | undefined,
  selfAgentId: string,
): StreamFrame | null {
  if (conversationId === '' || meta === undefined) return null;
  return {
    stream: conversationId,
    kind: 'context-injected',
    source: meta.source,
    ...(meta.label !== undefined ? { label: meta.label } : {}),
    // 成因词 + 投递方式随帧：事件行注入卡的 kind / silent 便签判定依据
    ...(meta.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta.delivery !== undefined ? { delivery: meta.delivery } : {}),
    ...(meta.injectionId !== undefined ? { injectionId: meta.injectionId } : {}),
    // run 键随帧：直播注入卡 run 归口挂靠——与刷新投影行同键
    ...(meta.run !== undefined ? { run: meta.run } : {}),
    // 结构化载荷随帧：ask 作答行的问答 Q/A + 关联键
    ...(meta.payload !== undefined ? { payload: meta.payload } : {}),
    // 注入体字节数随帧（cr-2164）：前端载入态判据（content 缺席 + bytes 在场）
    ...(typeof meta.bytes === 'number' ? { bytes: meta.bytes } : {}),
    // 小体积正文随帧（cr-2188）：≤ 阈值放行，直播卡到帧即可展开；超阈值不带
    //（前端据 bytes 回落载入态，等重拉同锚吸收）
    ...(typeof meta.content === 'string' && Buffer.byteLength(meta.content) <= INJECT_INLINE_MAX_BYTES ? { content: meta.content } : {}),
    meta: { agent: agent ?? selfAgentId, conversationId },
  };
}

/** answered 交互重放：壳换代后无人消费的作答——重投开新 run。必须兜在 inbox
 *  恢复之后：并行直调时重放的「队列在途跳过」快照若早于 inbox 重投 → 同一
 *  答案双投双跑——起跑晚于 inboxRecovery 兑现即不双投（回归锁在 boot.test.ts）。
 *  fire-and-forget：恢复 run 走正常事件面，不阻塞 boot 返回。 */
export function replayAnsweredAfterInbox(
  convSvc: { replayAnsweredInteractions?(): Promise<number> } | undefined,
  inboxRecovery: Promise<void>,
  emit: (signal: string, ...fields: string[]) => void,
): void {
  if (convSvc?.replayAnsweredInteractions !== undefined) {
    void inboxRecovery.then(() => convSvc.replayAnsweredInteractions!()).then((n) => {
      if (n > 0) emit('interaction.replayed', String(n));
    }).catch((err: unknown) => {
      process.stderr.write('[shell] answered 交互重放失败：' + String(err) + '\n');
    });
  }
}

/**
 * 「已重启」注入面：注入是本代在途工作，带取消契约（take）——不做成与退出
 * 竞态的漂浮任务（撞 exit-42 关闭窗被杀 → error 假红）。时序不变量：注入
 * gated on inboxRecovery；restart-ready 只在 activeRuns 全空时发出，而注入投递
 * 本身就是一个 run 在 activeRuns 上——take 时投递必不在途（无半途泄漏），
 * 未投键 = 必然还挂在恢复面队列里。退出路径同步 take：未投键并入本次重启
 * marker（下代投递）——通知跨代恰好一次。
 *
 * 投递前收口：settle 在场时每键先 await settle(uuid) 再注入——boot 传入
 * archive.maybeArchive（按会话状态判达阈即先归档并等到落边界）。不收口则
 * 续跑轮先起跑 → 归档请求撞 busy 排队 → 整理轮空转、无总结压缩。settle 期间
 * 本键未起投（delivering 仍 null）——退出路径 take 会把它取走并入 marker，
 * 下代重投；收口失败不阻断注入（归档是维护面，续跑是正事）。
 */
export function restartedNoteDelivery(
  keys: string[],
  inboxRecovery: Promise<void>,
  receive: (uuid: string) => Promise<unknown>,
  emit: (msg: string) => void,
  settle?: (uuid: string) => Promise<void>,
): { take(): string[] } {
  let pending = [...keys];
  if (pending.length === 0) return { take: () => [] };
  // 在途头：restart-ready 在注入 run 收束点同步发射，此刻投递
  // 循环仍悬在 await receive 上、shift 未执行——take 若取走在途头即重复
  // 注入（下代再投一次）。在途头的 run 已收束，receive 只剩微任务收尾、
  // 必在本代完成——take 排除之。
  let delivering: string | null = null;
  void inboxRecovery.then(async () => {
    while (pending.length > 0) {
      const key = pending[0]!;
      if (settle !== undefined) {
        try {
          await settle(key);
        } catch (err) {
          emit('「已重启」注入前归档收口失败（' + key + '）：' + String(err));
        }
        // 收口期间被退出路径 take 取走（未投键已并入 marker，下代投递）——本轮不投
        if (pending[0] !== key) continue;
      }
      delivering = key;
      try {
        await receive(delivering);
        pending.shift();
      } catch (err) {
        emit('「已重启」注入失败：' + String(err));
      }
      delivering = null;
    }
  });
  return {
    take: () => {
      const un = delivering !== null ? pending.slice(1) : [...pending];
      pending = [];
      return un;
    },
  };
}

/**
 * 壳 boot 编排（可测半边——emit/onExit 注入）。锁拒绝/断言失败 = 抛错
 *（调用方转退出码）。
 */
export async function bootShell(
  args: ShellBootArgs,
  opts: {
    onExit?: (handler: () => void) => void;
    /** 优雅退出请求面（换代接管：system/shutdown 帧 → 进程入口 resolve 0） */
    onShutdown?: () => void;
  } = {},
): Promise<ShellBootResult> {
  // 节拍/装载失败/指纹全量落 boot-progress.json，诊断行走 stderr——不占
  // stdout（宿主 adopted 后 stdout 仅排水）。
  const bootId = crypto.randomUUID();
  const agentDir = path.join(args.dataRoot, 'agents', args.agentId);
  fs.mkdirSync(agentDir, { recursive: true });
  const endpointId = args.agentId;
  const transportHint = socketPathFor(path.resolve(args.dataRoot), endpointId);
  const lockInfo: ActivationLockInfo = {
    pid: process.pid,
    bootId,
    acquiredAt: new Date().toISOString(),
    transportHint,
  };
  // 取锁（refused 时经能力探针二次确认取证）成功后才注册释放钩子——拒绝即
  // 抛错退出，不留「未持锁却挂释放」的 exit handler。
  const { lock, probeEvidence } = await acquireWithProbe(agentDir, lockInfo);
  if (lock.kind === 'refused') {
    const via = probeEvidence === null ? '' : '（探针证真：' + probeEvidence + '）';
    throw new Error('activation 锁被进程 ' + lock.holder.pid + ' 持有（bootId=' + lock.holder.bootId + '）' + via + '——单例语义拒绝');
  }
  opts.onExit?.(() => releaseActivationLock(agentDir, process.pid));
  // 接管凭据（本代经接管获锁时）随 boot 进度落盘——宿主 readBootProgress 既有读面
  if (lock.staleEvidence !== undefined) writeBootProgress(agentDir, { bootId, writtenAt: new Date().toISOString(), lockTakeover: lock.staleEvidence });
  // 文件心跳：自锁起即 touch（租约覆盖装配窗；间隔与 LOCK_HEARTBEAT_MS 同值
  // 单源）——零协议喂活源。touch 失败静默（锁已换代/缺席）。
  const heartbeat = setInterval(() => {
    try { fs.utimesSync(path.join(agentDir, 'activation.lock'), new Date(), new Date()); } catch { /* 同上 */ }
  }, LOCK_HEARTBEAT_MS);
  heartbeat.unref();
  // 本壳若是 restart_shell 的换代结果——复活标记已兑现，自清（宿主 boot 扫
  // 标记兜底重拉时，标记在本壳 boot 完成后已无用途）。自清前读出会话键——
  // 恢复面据此注入「已重启」续跑通知。
  let restartedConversations: string[] = [];
  try {
    // 标记可能已被宿主原子领取成 <agentId>.<pid>.claimed——两种名形态都认
    //（领者宿主只 rename 不删，兑现与自清仍归本壳）。多标记同名前缀取最新
    // mtime 一份，其余清扫。
    const markerDir = path.join(path.resolve(args.dataRoot), '.runtime', 'restart-shell');
    const candidates = fs.readdirSync(markerDir)
      .filter((n) => n === args.agentId + '.json' || n === args.agentId + '.claimed' || (n.startsWith(args.agentId + '.') && n.endsWith('.claimed')))
      .map((n) => ({ n, mtime: fs.statSync(path.join(markerDir, n)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    if (candidates.length > 0) {
      const markerPath = path.join(markerDir, candidates[0]!.n);
      try {
        // 键集读取（conversationIds[]）+ 旧单值形态 conversationId 兼容
        //（上代壳写的 marker）——去重去空。
        const raw = JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as { conversationId?: unknown; conversationIds?: unknown };
        const keys = new Set<string>();
        if (typeof raw.conversationId === 'string' && raw.conversationId !== '') keys.add(raw.conversationId);
        if (Array.isArray(raw.conversationIds)) {
          for (const k of raw.conversationIds) if (typeof k === 'string' && k !== '') keys.add(k);
        }
        restartedConversations = [...keys];
      } catch { /* 坏标记——仍清文件 */ }
      for (const c of candidates) fs.rmSync(path.join(markerDir, c.n), { force: true });
    }
  } catch { /* 无标记目录 */ }

  // 行内 config 迁移链聚合（仓库内声明扫描——dev/部署态同树）。聚合失败
  //（坏声明/坏模块）= boot fail-loud：链声明是构建物的一部分。
  const configChains = (await aggregateConfigChains(repoRootOf(import.meta.url))).chains;
  const rowset = deriveAndAssertRowset(args.dataRoot, args.agentId, args.catalogFile, configChains);
  seedPlaceholderAssemblers(rowset.rows);
  // 插件行装配器：行集内出现的插件行（installed 菜单注入、非出厂目录行）按
  // 安装目录动态装载。装载失败 = 跳行 + 记入 pluginLoadFailures 随
  // boot-progress.json 回报——熔断归宿主裁决（阈值 3 → 行集条目剔除），壳自身
  // boot 不被第三方插件拖死；fail-closed 对插件：该行缺席即其工具面缺席。
  const pluginLoadFailures: Array<{ plugin: string; error: string }> = [];
  const menuRows = fitInstalledRows(path.resolve(args.dataRoot), 'shell', args.agentId).rows;
  for (const pluginRow of menuRows) {
    if (!rowset.rowIds.includes(pluginRow.id)) continue;
    registerRowAssembler(pluginRow.id, async (c) => {
      try {
        return await assemblePluginRow(pluginRow, c as Context);
      } catch (err) {
        const name = path.basename(path.dirname(pluginRow.path as string));
        pluginLoadFailures.push({ plugin: name, error: String(err).slice(0, 200) });
        return undefined; // 跳行（无 fiber——assembleRows 的 void 分支）
      }
    });
  }
  // 替换行装配器（shell-custom replace）：被替换的基座行绕过 IMPORTED_ROWS
  // 出厂实现，按换向后的 path 动态装载替换件（装载失败同款跳行 + 回报——
  // 替换件按插件同 fail-closed 口径）
  for (const row of rowset.rows) {
    if (!rowset.replacedIds.has(row.id) || !rowset.rowIds.includes(row.id)) continue;
    registerRowAssembler(row.id, async (c) => {
      try {
        return await assemblePluginRow(row, c as Context);
      } catch (err) {
        pluginLoadFailures.push({ plugin: row.id, error: String(err).slice(0, 200) });
        return undefined;
      }
    });
  }
  // cordis 装配通道：垫片行（数据根直读）先装，沿用行（IMPORTED_ROWS）按行集
  // 清单逐行 ctx.plugin；数据根行 options 显式注入（preview 数据根隔离红线——
  // 不走环境变量缺省）。
  const ctx = new Context();
  installStderrLogExporter(ctx); // warn / error 落 stderr 诊断面（宿主捕获进 shell-<agent>.log）
  // 行 id → 工具名投影是活查询而非 boot 一次性回填：懒注册行（host-face-client
  // 承诺面 / MCP）追不上静态快照。rowToolFace 回调 use-time 现算（listWithOwner
  // 按 fiber 归属分组 → fiber 名经 fiberNames 桥回行 id）；boot 收尾快照只服务
  // 审计落盘（boot-graph.json——非承重面）。
  const allRowIds: string[] = rowset.rowIds;
  // fiber 名桥（assembleRows 回填）：rowToolFace 是活查询，行 apply 期挂的
  // 定时器回调（如 memory 迁移的 agents.list）可能在回填前调到——先声明后
  // 赋值，未回填 = 空桥（行词原样透传）
  let fiberNames: Record<string, string> = {};
  const rowToolFace = (): Record<string, string[]> => {
    const toolsSvc = ctx.get('tools', false) as
      | { listWithOwner(): Array<{ name: string; owner: string }> }
      | undefined;
    if (toolsSvc === undefined) return {};
    // fiber 名 → 行 id 集（行↔插件 1:1 后通常一对一；同名 fiber 多行时并集）
    const byFiber = new Map<string, string[]>();
    for (const [id, fiberName] of Object.entries(fiberNames)) {
      const list = byFiber.get(fiberName);
      if (list === undefined) byFiber.set(fiberName, [id]);
      else list.push(id);
    }
    const out: Record<string, string[]> = {};
    for (const t of toolsSvc.listWithOwner()) {
      const rowIds = byFiber.get(t.owner);
      if (rowIds === undefined) continue; // 动态插件等未桥接 owner——不可白名单点名
      for (const id of rowIds) (out[id] ??= []).push(t.name);
    }
    return out;
  };
  const shimFiber = ctx.plugin(makeShimsRow(path.resolve(args.dataRoot), rowToolFace, args.postOffice));
  await shimFiber;
  // 会话域行（ledger/conversation）经 rowAssemblers 注册面按行集装配（与
  // IMPORTED_ROWS 两来源互补——catalog 行集清单是装配事实源：点名子集不含
  // conversation 行 = 不装，其 inject 依赖缺席不构成 PENDING——行集闭包在目录
  // requires 层已保证点名行集的依赖完备）。boot 前置注册（每 boot 覆写——装配器
  // 注册表无跨 boot 态）。
  // 在途 usage 帧登记：settleRun 发射的 usage-run 帧在此挂账，
  // 进程入口退出前 usageFramesFlush() 等冲出。帧 settle 即摘（成败同摘——
  // 失败面归宿主对账兜底，此处只防「退出截断在途写入」）。
  const usageFramesInflight = new Set<Promise<void>>();
  registerRowAssembler('ledger', (c) => (c as Context).plugin(makeLedgerRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    // usage 事件信投递面：无邮局不发——CLI 直连形态计量只落账本
    ...(args.postOffice !== undefined ? { postOfficeAddress: args.postOffice } : {}),
    onUsageSent: (sent) => {
      usageFramesInflight.add(sent);
      void sent.then(() => usageFramesInflight.delete(sent), () => usageFramesInflight.delete(sent));
    },
    // 群成员流回放说话人标注的显示名解析：账本行不认识 Agent 档案——身份源
    // 单源 readAgentConfig + displayNameOf（user 端点档案同读面）
    displayNameOf: (id) => displayNameOf(readAgentConfig(path.resolve(args.dataRoot), id) ?? undefined),
  })));
  // 行 id → 工具名投影词汇见 ctx 创建处（rowToolFace 活查询——垫片与 conversation 共用）。
  registerRowAssembler('conversation', (c) => (c as Context).plugin(makeConversationRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    ...(args.postOffice !== undefined ? { postOfficeAddress: args.postOffice } : {}),
    catalogFile: args.catalogFile ?? path.join(path.resolve(args.dataRoot), 'row-catalog.json'),
    rowToolFace,
    allRowIds,
  })));
  // 系统状态自查行：读面单源 = 本 agent 账本域（agents/<id>/ 或影子物化域）
  // + 数据根公共 meta（版本戳 / 告警账 / boot 状态），不越域
  registerRowAssembler('system-status', (c) => (c as Context).plugin(makeSystemStatusRow({
    agentDir,
    agentId: args.agentId,
    dataRoot: path.resolve(args.dataRoot),
  })));
  // 归档行：阈值检测/整理 run/归档重建全链壳内；触发 = 每轮收束点检测（boot
  // 侧唯一的触发面是续跑注入前的 settle 钩子，见下）；宿主零 archive 职责
  registerRowAssembler('archive', (c) => (c as Context).plugin(makeArchiveRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
  })));
  // 整理轮提交载体行：session_digest 能力行——archive 骨架行零工具面，
  // 载体经 discover 只在整理轮进面；摘除 = archive precheck 跳过整理轮
  registerRowAssembler('session-digest', (c) => (c as Context).plugin(makeSessionDigestRow()));
  // 插件开发行：creator 模板装卸三件套——register 会话级装载
  // 壳内自持；install/uninstall 永久档经邮局信封请求宿主 plugin-registry 行
  registerRowAssembler('plugin-dev', (c) => (c as Context).plugin(makePluginDevRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    ...(args.postOffice !== undefined ? { postOfficeAddress: args.postOffice } : {}),
  })));
  // 安全重启行：restart_shell（中止回队 + 重启码退出）/
  // restart_host（信封请求宿主 graceful 重启）
  registerRowAssembler('restart', (c) => (c as Context).plugin(makeRestartRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    ...(args.postOffice !== undefined ? { postOfficeAddress: args.postOffice } : {}),
  })));
  // 会话命名行：首步后 LLM 一句概括（含 Agent 首步理解）→ 信封请求
  // 宿主 singles 行落盘（标题写权归宿主；无邮局形态不命名——标题留派生面）
  registerRowAssembler('auto-title', (c) => (c as Context).plugin(makeAutoTitleRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    ...(args.postOffice !== undefined ? { postOfficeAddress: args.postOffice } : {}),
  })));
  // 宿主能力面壳侧管道行：契约缓存 / 对账重建 / 远程段 / singles·group
  // Shim——零工具面；代理工具（timer / update_agent_profile）由能力行 host-face-tools 经
  // ctx.hostFace 注册（IMPORTED_ROWS 命中，无需 assembler）。宿主缺席软降级不变。
  registerRowAssembler('host-face-client', (c) => (c as Context).plugin(makeHostFaceClientRow({
    dataRoot: path.resolve(args.dataRoot),
    // 本壳服务身份——工具/段的 gate.agents 据此过滤（防骨架行工具全员可见）
    agentId: args.agentId,
  })));
  // subagent 行：子壳 boot 入口/catalog 显式注入（本文件与同树 catalog
  // ——import.meta.url 相对定位；父壳拉子壳的标准链）。
  registerRowAssembler('subagent', (c) => (c as Context).plugin(makeSubagentRow({
    dataRoot: path.resolve(args.dataRoot), agentId: args.agentId,
    catalogFile: args.catalogFile ?? path.join(path.resolve(args.dataRoot), 'row-catalog.json'),
    shellRows: rowset.rows, // 活装配行集（spawn 词面/子物化定义源）
    // 行 id → 工具名活查询（spawn tools 工具名词形的父面判据 + exclude 展开源——与 conversation / 垫片行同一回调）
    rowToolFace,
  })));
  // 按需装载行：点名的重依赖行在装配循环**开始前**预取——循环内
  // 不留宏任务间隙（行 apply 期挂的定时器不得在装配未完时触发：run 不得见到
  // 半装的工具面）；装载后的 Plugin 经同步装配器接入。替换行跳过——替换件
  // 装配器已由上方 replace 循环注册。
  for (const id of rowset.rowIds) {
    if (!Object.hasOwn(ON_DEMAND_ROWS, id) || rowset.replacedIds.has(id)) continue;
    const plugin = await ON_DEMAND_ROWS[id]();
    registerRowAssembler(id, (c) => (c as Context).plugin(plugin));
  }
  const { ready: rowsReady, fibers, fiberNames: assembledFiberNames } = await assembleRows(rowset.rowIds, ctx, {
    // durable-interaction 等 per-agent 域行随 agent 域锚定（影子 = 物化域，
    // 与 ledger agentDirOverride 同源——每实例只写自己域）；fs/shell 族沙箱
    // 基准单源 = WorkspaceShim（files/<agentId> 懒建），不经行 options 注入
    rowOptions: {
      ...rowOptionsFor(path.resolve(args.dataRoot), agentDir, args.agentId),
      // 权限门精确信任面：插件 risk 授予查询——boot 期读 registry 快照一次
      //（插件重装需重启壳才装载，快照与装载面同步）
      'permission-gate': { riskGranted: makeRiskGranted(path.resolve(args.dataRoot)) },
    },
    customImplIds: rowset.replacedIds,
  });
  fiberNames = assembledFiberNames;
  // 审计快照：一次性快照仅审计落盘（boot-graph.json）——承重路径（垫片/
  // conversation）走 rowToolFace 活查询
  writeBootGraphSnapshot(path.resolve(args.dataRoot), args.agentId, rowset, rowToolFace());
  // tools 授权门（tools 行「授权门」半边）：行集含 tools 行即挂（无门禁壳非
  // 合法降级）——loop/before-run 每 run 前重读投影 + tool/before-execute MCP
  // 服务器资产硬闸（fail-closed）。
  let gateFiber: Fiber | null = null;
  if (rowset.rowIds.includes('tools')) {
    gateFiber = ctx.plugin(makeToolsGateRow({
      dataRoot: path.resolve(args.dataRoot),
      agentId: args.agentId,
      rowset: new Set(rowset.rowIds),
    }));
    await gateFiber;
    fibers.push(gateFiber);
  }
  // 确定性 mock provider（e2e / 无凭据环境）：model 'mock' 路由命中——
  // 终稿 = 入站文本回声（多轮可辨）；llm 流式事件照常发射（旁带接线同链）。
  let mockFiber: Fiber | null = null;
  if (args.mockProvider === true) {
    mockFiber = ctx.plugin({
      name: 'shell-mock-provider',
      inject: ['llm'],
      apply(c: Context) {
        c.llm.register('mock', () => ({
          stream: async function* (input: { messages: Array<{ role: string; content: string }> }) {
            // 延迟档：AGENTCHAT_MOCK_DELAY_MS 首流前挂起——活体诊断
            //（restart/断线实验造 mid-run 窗口；缺省 0 = 即时回声）。
            const delay = Number(process.env.AGENTCHAT_MOCK_DELAY_MS ?? '0');
            if (Number.isFinite(delay) && delay > 0) await new Promise((r) => setTimeout(r, delay));
            const last = input.messages.filter((m) => m.role === 'user').at(-1);
            yield { delta: '[mock 回复 ' + (last?.content ?? '') + ']' };
            yield { delta: '', stopReason: 'stop', usage: { prompt: 1, completion: 1 } };
          },
        }), { models: ['mock'] });
      },
    });
    await mockFiber;
    fibers.push(mockFiber);
    // bench 门薄行（mock 壳评测面——[[BENCH_SCRIPT]] 脚本化全链，零真 LLM；
    // 行集声明面：bench 行在集才挂——控制帧可用性随行集走）
    if (rowset.rowIds.includes('bench')) {
      const benchFiber = ctx.plugin(scriptedBenchRow() as unknown as Plugin);
      await benchFiber;
      fibers.push(benchFiber);
    }
  }
  // 节拍 2（rows 就位 + 装载失败清单）落 boot-progress（原子覆写）。锁接管
  // 凭据（若本代经接管获锁）跨节拍保留——读现文件合入。
  const prevProgress = readBootProgress(agentDir);
  writeBootProgress(agentDir, { bootId, writtenAt: new Date().toISOString(), rows: rowsReady, pluginLoadFailures, ...(prevProgress?.bootId === bootId && prevProgress.lockTakeover !== undefined ? { lockTakeover: prevProgress.lockTakeover } : {}) });

  // 主体指纹自报（入指纹 = 行集推导一切——config + catalog + 行包内容；无 path
  // 的占位行不入指纹面〔未实现 = 未生效〕）。闭包 walk 跨行共用一张记忆表
  //（见 workspaceClosureRoots）。
  const closureMemo = new Map<string, string[]>();
  const fingerprint = subjectFingerprint({
    // 身份源 = readAgentConfig（patch 赢 + 单元文件合成——不可裸读
    // config.json）；指纹值随身份形态换代漂移一次属预期，自报漂移即信号
    configJson: JSON.stringify(readAgentConfig(path.resolve(args.dataRoot), args.agentId)),
    catalogJson: fs.readFileSync(args.catalogFile ?? path.join(args.dataRoot, 'row-catalog.json'), 'utf-8'),
    // 行包足迹 = 条目包根 × package.json workspace 依赖闭包（纯库链接全入
    // 指纹面）∪ 伴生行包根（装配代码真值——非依赖、闭包不可达）
    rows: rowset.rows
      .filter((row) => row.path !== undefined)
      .flatMap((row) => {
        const roots = workspaceClosureRoots(path.resolve(row.path!), closureMemo);
        return roots.map((root, i) => ({ id: i === 0 ? row.id : row.id + '/' + path.basename(root), root }));
      }),
  });

  // 投递监听（conversation 全链收信面）：信封 → requestId 幂等（AdmissionGate
  // ——进程内；跨重启幂等在 ledger writer requestId 准入）→ ack（落账即确认
  // ——ack 与落账同点发出）→ ctx.conversation 驱动（inbox 决策 + 落账 +
  // ConversationMachine + agentLoop 真身 + settle + 跨壳回信）。错误不吞：
  // 落账失败即断连（fail-loud——at-least-once 由发送方重发兜底，requestId
  // 幂等保证不重复）。
  // 流式旁带：llm/delta 事件 → emitStream 帧（壳→宿主单向上抛，瞬态——不幂等
  // 不确认不入发件箱）；无连接时丢弃（订阅方不在场即丢，账本兜底）。
  const admission = new AdmissionGate();
  // 旁带上行连接集合：tap 订阅与邮局投递连接并存——每连接独立收旁带帧
  //（单 uplink 插槽被后到连接覆盖 = 先到订阅者静默失流；多订阅广播，无订阅
  // 返回 false）。
  const uplinks = new Set<net.Socket>();
  const emitStreamFrame = (frame: StreamFrame): boolean => {
    let delivered = false;
    for (const sock of uplinks) {
      if (sock.destroyed) continue;
      try {
        sock.write(encodeFrame(frame));
        delivered = true;
      } catch { /* 该连接失效——集合成员在 close 时移除 */ }
    }
    return delivered;
  };
  // 控制面：transportHint socket 上的 manage 帧经 control() 执行——外壳换代后
  // 活壳仍可受控。
  const control = async (frame: ControlFrame): Promise<unknown> => {
    // 持有者探针面（无副作用只读——判活用，不触任何服务/锁）；detail = 监控面板附加运行指标
    if (frame.ctrl === 'probe') {
      const mem = process.memoryUsage();
      const cpu = process.cpuUsage();
      const mb = (bytes: number): number => Math.round((bytes / 1048576) * 10) / 10;
      const probe: Record<string, unknown> = {
        bootId: lockInfo.bootId,
        pid: process.pid,
        capRestart: true,
        node: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memory: { rssMb: mb(mem.rss), heapUsedMb: mb(mem.heapUsed), heapTotalMb: mb(mem.heapTotal) },
        cpu: { userMs: Math.round(cpu.user / 1000), systemMs: Math.round(cpu.system / 1000) },
      };
      if (frame.detail === true) {
        const net = ctx.get('netMonitor', false) as { status?: () => Record<string, unknown> } | undefined;
        const mcp = ctx.get('mcp', false) as { listServers?: () => unknown } | undefined;
        const jobs = ctx.get('jobs', false) as { list?: (owner?: string) => Array<{ status?: string }> } | undefined;
        const detail: Record<string, unknown> = {};
        try { if (typeof net?.status === 'function') detail.net = net.status(); } catch { /* 观测失败不击穿探针 */ }
        try { if (typeof mcp?.listServers === 'function') detail.mcp = mcp.listServers(); } catch { /* 同上 */ }
        try {
          if (typeof jobs?.list === 'function') {
            const rows = jobs.list(args.agentId);
            detail.jobs = {
              running: rows.filter((j) => j.status === 'running' || j.status === 'stopping').length,
              total: rows.length,
            };
          }
        } catch { /* 同上 */ }
        probe.detail = detail;
      }
      return probe;
    }
    // 监控面板重启：复用安全重启链（requestRestart → conversation/restart-ready → exit 42）。
    // 回执先冲出（setTimeout 让 manage 应答返回）；busy 时等待本轮 run 自然收束。
    if (frame.ctrl === 'restart') {
      const conv = ctx.get('conversation', false) as { requestRestart?: () => boolean } | undefined;
      if (conv === undefined || typeof conv.requestRestart !== 'function') {
        throw new Error('conversation 服务缺席——restart 无面');
      }
      const requestRestart = conv.requestRestart;
      setTimeout(() => {
        try { requestRestart.call(conv); } catch (err) { process.stderr.write('[shell] restart 帧失败：' + String(err) + '\n'); }
      }, 30);
      return { accepted: true, restarting: true };
    }
    if (frame.ctrl === 'system') {
      if (opts.onShutdown === undefined) throw new Error('system 帧无面（进程入口未接优雅退出）');
      opts.onShutdown();
      return { shutdown: true };
    }
    if (frame.ctrl === 'admin') return handleAdminFrame(ctx, frame);
    if (frame.ctrl === 'interrupt') {
      const conv = ctx.get('conversation', false) as
        | { interrupt(conversationId?: string): boolean }
        | undefined;
      if (conv === undefined) throw new Error('conversation 服务缺席——interrupt 无面');
      return { interrupted: conv.interrupt(frame.conversationId) };
    }
    if (frame.ctrl === 'tool') {
      const tools = ctx.get('tools', false) as
        | { execute(call: { name: string; args: Record<string, unknown>; conversationId?: string }): Promise<unknown> }
        | undefined;
      if (tools === undefined) throw new Error('tools 服务缺席——行集不含 tools 行');
      // conversationId 透传：工具的会话身份决定 conv-settings 继承
      //（subagent spawn 等会话域分支）——控制帧不带键 = 宿主直调形态，
      // 覆盖不到「发起会话设置 → 子工具面」链路。缺席照旧不传（向后兼容）。
      return tools.execute({
        name: frame.name,
        args: frame.args ?? {},
        ...(frame.conversationId !== undefined && frame.conversationId !== '' ? { conversationId: frame.conversationId } : {}),
      });
    }
    // preview：装配链住壳进程——宿主 agent-admin 行经控制帧往返取预览。
    // 干跑只读：不落账、不占串行化门、无 LLM 调用。
    if (frame.ctrl === 'preview') {
      const conv = ctx.get('conversation', false) as
        | {
            previewSystemPromptView(conversationId?: string): Promise<{ systemPrompt: string; sections: unknown[] }>;
            assemblyToolsView(): { rows: Array<{ name: string; description: string; parameters: Record<string, unknown> }>; enabled: string[] };
          }
        | undefined;
      if (conv === undefined) throw new Error('conversation 服务缺席——行集不含 conversation 行');
      return frame.what === 'system-prompt'
        ? { ...(await conv.previewSystemPromptView(frame.conversationId)) }
        : conv.assemblyToolsView();
    }
    // bench：ctx.bench 直调（bench 行不在行集时缺席 fail-loud）
    const bench = ctx.get('bench', false) as
      | { run(suite: string, options: BenchRunOptions): Promise<BenchReport> }
      | undefined;
    if (bench === undefined) throw new Error('bench 服务缺席——行集不含 bench 行');
    const report = await bench.run(frame.suite, frame.options);
    return report;
  };
  const server = net.createServer((socket) => {
    uplinks.add(socket);
    socket.on('close', () => uplinks.delete(socket));
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      let frames: unknown[];
      try {
        frames = decoder.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        // 控制面 socket 帧：宿主换代后活壳的旧管道已随旧宿主消失，管理往返
        // 走本壳 transportHint（与信封同一条 ipc 连接）——入口与控制帧同一个
        // control()，不另开语义。回执由请求方按 id 取。
        if (isManageRequest(frame)) {
          const { id, frame: ctrl } = frame.manage;
          void control(ctrl as ControlFrame).then(
            (value) => {
              try { socket.write(encodeFrame(makeManageReply(id, { ok: true, value }))); } catch { /* 连接已断——回执丢（请求方超时） */ }
            },
            (err: unknown) => {
              const error = err instanceof Error ? err.message : String(err);
              try { socket.write(encodeFrame(makeManageReply(id, { ok: false, error }))); } catch { /* 同上 */ }
            },
          );
          continue;
        }
        if (isStreamFrame(frame)) continue; // 旁带单向（壳→宿主）——入站旁带帧忽略
        const env = frame as Envelope;
        if (typeof env === 'object' && typeof env.requestId === 'string') {
          const fresh = admission.admit(env.requestId);
          socket.write(encodeFrame({ ack: env.requestId, fresh }));
          if (fresh) {
            // 软取 preview conversation 实现（键 'conversation' 类型被主线行
            // 占用——运行时注册的是 preview ConversationService，含信封入站面）
            const conv = ctx.get('conversation', false) as
              | { receiveEnvelope(env: Envelope, ack: { fresh: boolean }): Promise<void> }
              | undefined;
            if (conv === undefined) throw new Error('conversation 服务缺席——boot 装配不完整');
            void conv.receiveEnvelope(env, { fresh }).catch((err: unknown) => {
              process.stderr.write('[shell] 信封处理失败：' + String(err) + '\n');
            });
          }
        }
      }
    });
    socket.on('error', () => socket.destroy());
  });
  // llm/delta → 旁带帧（stream id = stepId——宿主按步路由；delta 增量与 end
  // 收束同流。发射失败静默（无连接即丢）——瞬态语义。meta 全套路由键随帧
  // 携带：前端按 agent/conversationId/stepId 寻址——loop 组装的 input.meta 即
  // 身份贯通面）。整理轮 = 会话内可见的普通 run（透明性裁决），流式帧照常
  // 广播、不隐藏。
  ctx.on('llm/delta', (input: { meta?: StreamMeta }, chunk: LlmStreamChunk) => {
    for (const frame of streamFrameFromDelta(input.meta, chunk)) emitStreamFrame(frame);
  });
  // 事件日志落账旁带：ledger/event-appended → ledger-event 帧（宿主投影转发
  // 成 step/journaled · tool/result · run/settled——帧 = 事件日志 append 的
  // 视图，seq 锚直通）。不发瞬态 run-settled 旁带帧：前端收敛信号 = run-end
  // 行 durable 落盘经此投影，与重拉同一因果链。发射失败静默（瞬态——帧丢失
  // 由重连重拉/探针兜底，事实永不丢：已在日志）。
  ctx.on('ledger/event-appended', (p: { conversationId: string; rows: Array<Record<string, unknown>> }) => {
    const withRun = p.rows.find((r) => typeof r.run === 'string' && r.run !== '');
    const withStep = p.rows.find((r) => typeof r.stepId === 'string' && r.stepId !== '');
    emitStreamFrame({
      stream: (withRun?.run as string | undefined) ?? p.conversationId,
      kind: 'ledger-event',
      rows: p.rows,
      meta: {
        agent: args.agentId,
        conversationId: p.conversationId,
        ...(withRun !== undefined ? { runId: withRun.run as string } : {}),
        ...(withStep !== undefined ? { stepId: withStep.stepId as string } : {}),
      },
    });
  });
  // run 生命周期旁带：loop/run-started → run-started 帧（宿主桥接成主线
  // 同名前端帧——run 级忙态点亮 + 计时锚重置；流时序帧，两时标承认不经
  // 落盘。不发 step-started/after-step 旁带——durable 步事实走 ledger-event，
  // 载体创建由前端惰性（delta 按 stepId 直达）。发射失败静默（瞬态）。
  ctx.on('loop/run-started', (request: { runId?: string; agent?: string; conversationId?: string; sender?: string; source?: string; origin?: string; sessionOrigin?: string; meta?: Record<string, unknown> }) => {
    if (request.runId === undefined) return;
    emitStreamFrame({
      stream: request.runId,
      kind: 'run-started',
      meta: {
        agent: request.agent ?? args.agentId,
        conversationId: request.conversationId,
        sender: request.sender,
        source: request.source,
        // run 成因直播透传：前端计时锚/分区判定消费——loop 入口已兜底
        // mechanism 故恒在场；缺席不补缺省值
        ...(request.origin !== undefined ? { origin: request.origin } : {}),
        // 会话身份透传：会话为何存在——与 origin（本轮为何存在）正交，
        // 前端 / 订阅面分辨「用户开的会话里的机制轮」靠它，不从 origin 反推
        ...(request.sessionOrigin !== undefined ? { sessionOrigin: request.sessionOrigin } : {}),
        runId: request.runId,
        // run 机制旗标透传（通用机制旗标面）：LoopRunRequest.meta 随帧全程。
        ...(request.meta !== undefined ? { runMeta: request.meta } : {}),
      },
    });
  });
  // 工具执行旁带：tool/started·progress → 对应帧（宿主直转主线同名前端帧
  // ——run_code 子调用占位 / 长任务进度；流时序帧，两时标承认不经落盘）。工具
  // 终值不发旁带——是 durable 事实（step/tool-call-result 行经 ledger-event
  // 投影 tool/result）。call 透传（路由身份在 call 上）；发射失败静默（瞬态）。
  type ToolCallLike = { agentId?: string; conversationId?: string; toolCallId?: string; runId?: string };
  const toolFrameMeta = (call: ToolCallLike): StreamMeta => ({
    agent: call.agentId ?? args.agentId,
    conversationId: call.conversationId,
    ...(call.runId !== undefined ? { runId: call.runId } : {}),
  });
  ctx.on('tool/started', (call: ToolCallLike) => {
    const stream = call.toolCallId ?? call.runId;
    if (stream === undefined) return;
    emitStreamFrame({ stream, kind: 'tool-started', call, meta: toolFrameMeta(call) });
  });
  ctx.on('tool/progress', (call: ToolCallLike, chunk: string) => {
    const stream = call.toolCallId ?? call.runId;
    if (stream === undefined) return;
    emitStreamFrame({ stream, kind: 'tool-progress', call, chunk, meta: toolFrameMeta(call) });
  });
  ctx.on('tool/panel', (call: ToolCallLike, panel: unknown) => {
    const stream = call.toolCallId ?? call.runId;
    if (stream === undefined) return;
    emitStreamFrame({ stream, kind: 'tool-panel', call, panel, meta: toolFrameMeta(call) });
  });
  // 队列快照旁带：conversation/queue-changed → queue-changed 帧
  //（stream = conversationId；宿主桥接成主线同名前端帧——权威快照直接套用）。
  ctx.on('conversation/queue-changed', (
    _agentId: string,
    conversationId: string,
    handle: string,
    items: Array<{ id: string; preview: string; sender: string; source: string; queuedAt: number }>,
  ) => {
    emitStreamFrame({
      stream: conversationId,
      kind: 'queue-changed',
      handle,
      items,
      meta: { agent: args.agentId, conversationId },
    });
  });
  // 持久化交互旁带：durable-interaction/opened·replied·closed →
  // 对应帧（宿主桥接成主线同名前端帧——ask_questions 弹窗/审批卡 live
  // 面唯一驱动源，恢复路径 interaction/list 只管刷新）。record 原样透传
  //（wire 整形住宿主桥接，与主线 ws-bridge 同归属）；发射失败静默（瞬态）。
  type InteractionLike = { id: string; owner?: string };
  const interactionMeta = (record: InteractionLike): StreamMeta => ({ agent: record.owner ?? args.agentId });
  ctx.on('durable-interaction/opened', (record: InteractionLike) => {
    emitStreamFrame({ stream: record.id, kind: 'interaction-opened', record, meta: interactionMeta(record) });
  });
  ctx.on('durable-interaction/replied', (record: InteractionLike) => {
    emitStreamFrame({ stream: record.id, kind: 'interaction-replied', record, meta: interactionMeta(record) });
  });
  ctx.on('durable-interaction/closed', (record: InteractionLike) => {
    emitStreamFrame({ stream: record.id, kind: 'interaction-closed', record, meta: interactionMeta(record) });
  });
  // 多轮交互写口旁带（cr-2119）：updated（Agent 补丁 → 观看端刷新投影）/
  // acted（用户中途动作 → 观看端同步事件流；回投链由 ac-panel 经 relayReply 承担）
  ctx.on('durable-interaction/updated', (record: InteractionLike) => {
    emitStreamFrame({ stream: record.id, kind: 'interaction-updated', record, meta: interactionMeta(record) });
  });
  ctx.on('durable-interaction/acted', (record: InteractionLike) => {
    emitStreamFrame({ stream: record.id, kind: 'interaction-acted', record, meta: interactionMeta(record) });
  });
  // 上下文注入旁带：session/context-injected → context-injected 帧
  //（宿主直转主线同名前端帧——前端 feed 事件分隔行：已收到用户回答等
  // label 直出；主线 ws-bridge wire 恒等透传同形）。发射失败静默（瞬态）。
  // 映射本体是纯函数（contextInjectedFrameOf——字段清单可单测）：这条帧从
  // 事件到前端要过两跳白名单重建（本处 + 宿主 ShellStreamBridge），任一处漏键
  // 即整字段剥落。
  ctx.on('session/context-injected', (conversationId: string, agent: string | undefined, meta: Parameters<typeof contextInjectedFrameOf>[2]) => {
    const frame = contextInjectedFrameOf(conversationId, agent, meta, args.agentId);
    if (frame !== null) emitStreamFrame(frame);
  });
  // 后台任务旁带：job/started · job/settled（壳内 ac-jobs 行 emit）
  // → job-event 帧（宿主桥接成主线同名前端帧——jobBoard 帧驱动刷新唯一源；
  // bash 后台与 subagent 委派统一词汇，job = JobSnapshot 透传）。发射失败
  // 静默（瞬态）。
  ctx.on('job/started', (job: { id?: string }) => {
    if (job.id === undefined) return;
    emitStreamFrame({ stream: job.id, kind: 'job-event', phase: 'started', job, meta: { agent: args.agentId } });
  });
  ctx.on('job/settled', (job: { id?: string }) => {
    if (job.id === undefined) return;
    emitStreamFrame({ stream: job.id, kind: 'job-event', phase: 'settled', job, meta: { agent: args.agentId } });
  });
  // 子Agent 清单变更旁带：subagents/updated（壳内 subagent 行 emit）
  // → subagents-updated 帧（宿主桥接成主线同名前端帧——subagentBoard 帧驱动
  // 刷新唯一源）。info/action 原样透传。发射失败静默（瞬态）。
  // 归档完成旁带：archive/completed（壳内 archive 行 emit）→
  // event 帧（宿主直转同名前端帧——前端归档 pending 收口〔pendingArchiveConv
  // 复位〕与会话流刷新唯一驱动源；壳内缺此 emit 则前端等待永不到来）。
  // 发射失败静默（瞬态）。
  ctx.on('archive/completed', (payload: { agentId: string; conversationId: string; archived: number; reason: ArchiveOutcome }) => {
    if (payload.conversationId === '') return;
    emitStreamFrame({
      stream: payload.conversationId,
      kind: 'event',
      name: 'archive/completed',
      payload,
      meta: { agent: payload.agentId || args.agentId, conversationId: payload.conversationId },
    });
  });
  ctx.on('subagents/updated', (info: { id?: string; parentId?: string }, action: string) => {
    if (info.id === undefined) return;
    emitStreamFrame({
      stream: info.id,
      kind: 'subagents-updated',
      info,
      action,
      meta: { agent: info.parentId ?? args.agentId },
    });
  });
  // 票面变更旁带：tasks/updated（壳内 subagent 行 emit——TicketStore 每次落盘后）→ event 帧
  //（宿主直转同名前端帧——任务面板帧驱动重拉 tasks/list；载荷仅触发器，票体权威值 = RPC 盘直读）。
  // 发射失败静默（瞬态；boot 期 reconcile 的落盘发生在 uplink 建立前——帧丢无害，RPC 读盘即真）。
  ctx.on('tasks/updated', (change: { leadId?: string; ticketId?: string }) => {
    if (change.ticketId === undefined) return;
    emitStreamFrame({
      stream: change.ticketId,
      kind: 'event',
      name: 'tasks/updated',
      payload: change,
      meta: { agent: change.leadId ?? args.agentId },
    });
  });
  // POSIX 文件域 socket 地址准备（父目录物化 + 陈旧 socket 清理）——与
  // listenIpcConns 同一单源（shell 自持 net.createServer 不走它，cr-2211）
  await prepareListenAddress(transportHint);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(transportHint, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  // 终拍进度（rows + fingerprint + 装载失败清单全量）落盘（lockTakeover 合入同上）
  const prev = readBootProgress(agentDir);
  writeBootProgress(agentDir, { bootId, writtenAt: new Date().toISOString(), rows: rowsReady, fingerprintRoot: fingerprint.root, pluginLoadFailures, ...(prev?.bootId === bootId && prev.lockTakeover !== undefined ? { lockTakeover: prev.lockTakeover } : {}) });
  // boot 恢复面：pending inbox 重投——已落账未消费的信（排队/steer 落空/
  // 安全重启回队）经标准收信链续跑。不做孤儿 run 收口回写：上代壳死于
  // mid-run 的未闭合 run 由读侧（fold）合成 run-end(interrupted) 投影。定义域
  // = 收信前 inbox 快照——盘面实时枚举与本代实时收信并发，会把本代刚打上的
  // 在途标记当上代遗留重投 → steer 注入活跃 run；快照后出现的行必是本代自己
  // 写的。快照在 server.listen 之前拍——listen 后宿主即可投递。fire-and-
  // forget：恢复 run 走正常事件面，不阻塞 boot 返回。快照枚举单源 =
  // ledger.inboxSnapshot（恢复面直接消费快照）。
  const inboxSnapshot = (ctx.get('ledger', false) as { inboxSnapshot(): InboxSnapshot } | undefined)?.inboxSnapshot();
  const convSvc = ctx.get('conversation', false) as
    | { recoverPendingInbox?(snapshot?: InboxSnapshot): Promise<number>; replayAnsweredInteractions?(): Promise<number>; receiveEnvelope?(env: unknown, ack: { fresh: boolean }): Promise<unknown> }
    | undefined;
  const inboxRecovery: Promise<void> = convSvc?.recoverPendingInbox !== undefined
    ? convSvc.recoverPendingInbox(inboxSnapshot)
        .catch((err: unknown) => {
          process.stderr.write('[shell] inbox 恢复面失败：' + String(err) + '\n');
          return 0;
        })
        .then((n) => {
          if (n > 0) process.stderr.write('[shell] inbox 恢复补投：' + n + ' 封\n');
        })
    : Promise.resolve();
  // inbox durable 在 run/steer/queue 决策点预写、先于落账——不存在「只落账
  // 未执行」的崩溃窗口，此类信恒落在 inbox 里由上方恢复面消费，无需收尾全量
  // 对账扫账本。
  // 归档 boot 面不做批量自愈全量扫：整理轮由恢复面续跑、在自身收束点收尾，
  // 未续跑的余量由 requestReview 入口的 stale digest 回捞兜底（收束点触发 /
  // 下方续跑注入 settle 钩子 / 手工归档都会走到）。全量扫会撞「阈值变 → 全量
  // 重评 → 集中整理轮」事故面（换代首秒 31 并发 → 供应商 429 全灭，零总结出清
  // 47 会话）。boot 时唯一主动判达阈的面 = 下方 restartedNoteDelivery 的
  // settle 钩子（按会话状态只对要续跑的会话判）。
  const archiveSvc = ctx.get('archive', false) as
    | { maybeArchive(uuid: string): Promise<void> }
    | undefined;
  // ③「已重启」续跑注入：restart_shell 自然收束兑现——本壳是换代结果且
  // marker 带会话键时，向该会话投「已重启」通知，开续跑轮（续跑上下文 = 轨迹
  // 读面，模型按上一轮终稿继续）。兜在 inbox 恢复之后：排队信先消费，注入
  // 不插队。注入前按会话状态先收口达阈归档（settle = archive.maybeArchive）
  // ——达阈 → 整理轮直达起跑（指令行在回放末）、落边界后再续跑（续跑拿到的
  // 是压缩后的上下文）；未达阈 → 立即注入。这是 boot 时唯一的归档触发面。
  // 归档在途时 maybeArchive 合并等待（requestArchive 收束承诺），不重复起整理轮。
  const restartedDelivery = typeof convSvc?.receiveEnvelope === 'function'
    ? restartedNoteDelivery(
        restartedConversations,
        inboxRecovery,
        // 续跑注入 = 事件信封（origin:'mechanism'——壳自身合成的催办不是会话
        // 发言，按 context+event 行落账：webui 投为事件分隔符、两轮 run 的
        // 边界）。落账形态由信封类型保证，不靠 sender。
        (uuid) => convSvc.receiveEnvelope!(makeEventEnvelope({
          uuid,
          requestId: 'restarted-' + issueRequestId(),
          to: args.agentId,
          origin: 'mechanism',
          text: '壳已重启完成（restart_shell 已兑现）：行集与运行时状态已重载。上一轮 run 已自然收束，其终稿与完整工具轨迹都在上下文中——直接按终稿中的下一步继续任务即可，勿重做已完成步骤、勿再次 restart_shell。',
          // 与 restart_host 对称——显式 steer（并入在途 run；idle 即开轮）
          delivery: 'steer',
        }), { fresh: true }),
        (msg) => process.stderr.write('[shell] ' + msg + '\n'),
        archiveSvc?.maybeArchive.bind(archiveSvc),
      )
    : undefined;
  // 重放计数走 stderr 诊断
  replayAnsweredAfterInbox(convSvc, inboxRecovery, (s) => process.stderr.write('[shell] ' + s + '\n'));
  // run 节拍订阅（运维面）：loop 事件 → TSV 行，本壳直写
  // dataRoot/.runtime/logs/runbeat-<agentId>.log（appendRollingLine 滚动）。
  // 字段语义：
  //   run.started  <runId> <conversationId> <source> <model>
  //   run.settled  <runId> <conversationId> <finish> <steps> <totalTokens> <elapsedMs> [error]
  // 归档整理轮（普通 run——source='event'）照发：运维面关心活动量与失败率，
  // 来源经 source 字段可辨。
  const runbeatFile = path.join(path.resolve(args.dataRoot), '.runtime', 'logs', 'runbeat-' + args.agentId + '.log');
  const runbeat = (line: string): void => {
    appendRollingLine(runbeatFile, new Date().toISOString() + ' ' + line, 512 * 1024);
  };
  ctx.on('loop/run-started', (request: LoopRunRequest) => {
    runbeat(['run.started',
      request.runId ?? '', request.conversationId ?? '', request.source ?? '', request.model].join('\t'));
  });
  ctx.on('loop/after-run', (request: LoopRunRequest, result: LoopRunResult) => {
    const fields = [
      request.runId ?? '', request.conversationId ?? '', result.finish,
      String(result.usage.steps), String(result.usage.totalAccumulated ?? result.usage.prompt),
      result.usage.elapsedMs !== undefined ? String(result.usage.elapsedMs) : '',
      ...(result.error !== undefined ? [String(result.error).replaceAll('\t', ' ').replaceAll('\n', ' ').slice(0, 300)] : []),
    ];
    runbeat(['run.settled', ...fields].join('\t'));
  });
  return {
    lockInfo, rowset, rowsReady, ctx, transportHint, fingerprint, rowTools: rowToolFace(),
    emitStream: emitStreamFrame,
    control,
    restartedNoteTake: () => restartedDelivery?.take() ?? [],
    usageFramesFlush: async () => {
      // 上限兜底：死连接的 connect/write 可能吊到 ipc 超时——退出
      // 路径不被其拖住，超时后剩余帧归宿主对账面
      await Promise.race([
        Promise.allSettled([...usageFramesInflight]),
        new Promise<void>((resolve) => { setTimeout(resolve, USAGE_FLUSH_TIMEOUT_MS).unref(); }),
      ]);
    },
    close: async () => {
      // cordis 树收割：fiber 逆序 dispose（主线测试同款语义），再收 ipc。
      for (const fiber of [...fibers].reverse()) {
        if (fiber.uid !== null) await fiber.dispose();
      }
      if (shimFiber.uid !== null) await shimFiber.dispose();
      // 强制断连：邮局投递连接池常驻连着本 server，server.close 回调等连接
      // 断尽永挂——关停路径强制销毁 uplinks 安全。
      for (const sock of uplinks) sock.destroy();
      uplinks.clear();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

/** restart_shell 退出前向宿主发「重拉本壳」请求：宿主换代接管后恒有活壳
 *  句柄（warden 快路接 exit 42 即重拉），本请求只是「句柄恰好缺席」边缘的
 *  保险面。宿主收信后在锁释放后按需 ensureAgent；CLI 直连形态（无邮局）跳过。
 *  请求可能撞宿主换代窗口（restart_host 的 exit 42 与新壳拉起之间）而丢失
 *  ——先落盘复活标记（dataRoot/.runtime/restart-shell/<agent>.json），新宿主
 *  boot 扫标记兜底重拉；宿主收信成功则由钩子删除标记。 */
async function notifyHostRestartShell(args: ShellBootArgs, conversationIds: string[]): Promise<void> {
  if (args.postOffice === undefined) return;
  const marker = path.join(path.resolve(args.dataRoot), '.runtime', 'restart-shell', args.agentId + '.json');
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    // 发起方键集随 marker 落盘——新壳 boot 兑现标记后逐键注入「已重启」续跑
    // 通知（宿主扫描面只认文件名）。空集照写（无发起方 = 新壳只换代不注入）。
    fs.writeFileSync(marker, JSON.stringify({ agentId: args.agentId, at: new Date().toISOString(), conversationIds }), 'utf-8');
  } catch (err) {
    process.stderr.write('[shell] restart_shell 复活标记写入失败：' + String(err) + '\n');
  }
  try {
    // host.respawn-shell 服务帧（report 档）——不穿会话信封
    const { IpcClient } = await import('ac-envelope-core');
    const client = new IpcClient();
    await client.connect(args.postOffice);
    client.serviceReport('host.respawn-shell', { agentId: args.agentId });
    client.close();
  } catch (err) {
    // 宿主换代窗口内连接失败：标记已落盘，由新宿主 boot 扫标记兜底
    process.stderr.write('[shell] restart_shell 宿主重拉请求发送失败（标记兜底）：' + String(err) + '\n');
  }
}

// —— 进程入口（CLI 直连形态：node boot.ts --data-root … --agent-id …） ——

export async function main(argv: string[]): Promise<number> {
  // 宿主换代接管后 stdio 管道不重建——本壳 stderr 可能指向已死旧宿主的管道，
  // 而 bootShell 中段即有 stderr 诊断写；EPIPE 是异步 error 事件，不挂
  // handler = uncaughtException 进程即灭（接管代 spawn 的子代理连环崩 exit 1）。
  // 入口立即挂——写死管静默吞，壳照常跑。
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  let args: ShellBootArgs;
  try {
    args = parseShellArgs(argv);
  } catch (err) {
    process.stderr.write('boot 参数错误：' + String(err) + '\n');
    return 2;
  }
  try {
    let gracefulExit: (code: number) => void = () => {};
    // 退出意图优先级：42（restart_shell）一旦设立不可被 0 覆盖——
    // 接管宿主的 system/shutdown 帧（takeover 优雅收面）与 restart-ready 竞态
    // 时，0 先 resolve 会让 warden 判 done 不重拉，重启退化为等来件（31 分钟
    // 空窗）。首个意图生效（first-wins），restart 排程在 run 收束点
    // 同步设立，早于任何后续 shutdown 帧。
    let exitIntent: number | null = null;
    const decideExit = (code: number): void => {
      if (exitIntent !== null) return;
      exitIntent = code;
      gracefulExit(code);
    };
    const result = await bootShell(args, {
      onExit: (h) => process.on('exit', h),
      // system/shutdown 帧（换代接管）：延时 resolve 让 manage 回执先冲出
      // socket（宿主侧不依赖回执，丢亦无害）。
      onShutdown: () => { setTimeout(() => decideExit(0), 200); },
    });
    process.stderr.write('[shell] boot 完成：agent=' + args.agentId + ' rows=' + result.rowsReady + '\n');
    // 开发者模式警示——env 进程级开关（AGENTCHAT_DEV_MODE=1）时系统域双禁
    // 默认表不注入；boot 行显著提示，防误用态被当成守卫态。
    if (DEV_MODE) process.stderr.write('[shell] AGENTCHAT_DEV_MODE=1 开发者模式：系统域访问双禁已解除（凭据面恒禁不变）\n');
    // idle-exit：15min 无活跃（run 节拍 / durable 交互开答）且探针四面全空
    //（shellIsIdle：无 run / 无 inbox 待消费 / 无在途交互 / 无活跃 job）→
    // resolve 收割，退码 0——来件由宿主按需重拉；探针每 30s 一拍。控制帧与
    // 关停走 manage 通道，不读 stdin。
    
    const IDLE_EXIT_MS = 15 * 60_000;
    const IDLE_PROBE_MS = 30_000;
    let lastActiveAt = Date.now();
    const noteActive = () => { lastActiveAt = Date.now(); };
    // 活跃证据源：run 节拍（loop 事件 emit）+ durable 交互开答
    //（ask_questions 等待中 = 在途交互）。落 inbox 未消费的信封不经此面——
    // 由 idle 探针的 inbox 盘面扫描阻止收割（四面之一）。
    result.ctx.on('loop/run-started', noteActive);
    result.ctx.on('loop/after-run', noteActive);
    result.ctx.on('durable-interaction/opened', noteActive);
    result.ctx.on('durable-interaction/replied', noteActive);
    // 邮局在场 + 宿主入口已知 = 本壳承担宿主复活职责（探测/停机戳/仲裁锁/
    // 退避全在 host-revive——boot 只接线与收面）。
    const revive = args.postOffice !== undefined && args.hostBoot !== undefined
      ? startHostRevive({
          postOffice: args.postOffice,
          dataRoot: path.resolve(args.dataRoot),
          hostBoot: args.hostBoot,
          ...(args.hostPort !== undefined ? { hostPort: args.hostPort } : {}),
          // system 让路：system 在场（仓库根 .runtime 锁内 pid 活 ∧ 数据根
          // 心跳新鲜——双证据）时 supervisor 是快路（宿主退出码 42 → 1.5s
          // 重拉），壳侧宽限 10s 再兜底——否则复活抢跑，supervisor 重拉撞
          // EADDRINUSE 退出 78（监督栈永久消失，终端拓扑下连带全壳死）。
          // system 缺席（dev:fg 直跑 / bundle 前台直跑 / supervisor 死亡或
          // 挂起）= 恢复边降级到本壳（即时复活）。判定每拍现探，不信 env
          // 继承链（第三方重拉壳后失真）。
          // 锚定取 shellSelfRoot（bundle 安装 AGENTCHAT_HOME / dev bundle
          // dist 上级 = 仓库根 / 源码 apps/shell 上两级，三形态单源）：裸
          // '../../' 会锚到仓库外 → systemAlive 恒假 → 复活抢跑 supervisor。
          // bundle 安装形态产品入口暂无 supervisor——锁缺席 = 恒判缺席 =
          // 恢复边即时，语义正确。
          systemLockFile: path.join(shellSelfRoot(), '.runtime'),
          // revive 观测信号走 stderr 诊断线
          emit: (s) => process.stderr.write('[shell] ' + s + '\n'),
        })
      : null;
    // 安全重启退出码：conversation/restart-ready → 优雅退出 42（宿主 warden
    // 42 = 有意重启——立即 respawn、不计崩溃熔断）。退出前先向宿主发重拉请求
    // 兜底——仅「句柄恰好缺席」边缘用得上。
    const exitCode = await new Promise<number>((resolve) => {
      gracefulExit = resolve;
      result.ctx.on('conversation/restart-ready', (p: { conversationIds?: string[] }) => {
        // 退出前同步 take 本代未投的「已重启」注入键——并入本次重启 marker
        //（下代投递），通知跨代恰好一次；take 后注入面已空，关闭窗内无
        // 注入起跑点（不产生 aborted 假红）。
        const merge = [...new Set([...(p.conversationIds ?? []), ...result.restartedNoteTake()])];
        void notifyHostRestartShell(args, merge).finally(() => decideExit(42));
      });
      const idleProbe = setInterval(() => {
        if (Date.now() - lastActiveAt < IDLE_EXIT_MS) return;
        if (shellIsIdle(result.ctx)) decideExit(0);
      }, IDLE_PROBE_MS);
      idleProbe.unref();
      // 控制帧/关停全量走 manage 通道，不读 stdin；stdin EOF 不触发自杀——
      // owner 失活判定走锁观察，孤儿收割兜底 = idle-exit 15min。
      process.on('SIGTERM', () => decideExit(0));
    });
    revive?.stop();
    // 退出前等在途 usage 计量帧冲出——所有退出路径（restart-ready 42 /
    // idle-exit 0 / shutdown 帧 / SIGTERM）在此单点收口，先于 close() 收割
    // ipc 连接；否则收束点即退出点的 restart / archive 族在途帧（惰性
    // connect + write）被进程退出截断——账本有、流水无。
    await result.usageFramesFlush();
    await result.close();
    return exitCode;
  } catch (err) {
    process.stderr.write('[shell] boot 失败：' + String(err) + '\n');
    return 1;
  }
}

// 直接运行时自举（import as module 时不执行）。路径等价门：endsWith('boot.ts')
// 在 bundle 形态（dist/shell.mjs）恒假——壳 bundle 零输出直退 0，spawn 链
// 静默失败。用 resolve 等价比较，双形态通吃（宿主 boot 同款）。
if (path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url))) {
  const code = await main(process.argv.slice(2));
  process.exit(code);
}
