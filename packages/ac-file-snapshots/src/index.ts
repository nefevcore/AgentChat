// ============================================================
// ac-file-snapshots —— 会话文件首见快照行（ctx.fileSnapshots）
//
// 方案 C 挂点：ac-fs-tools（write/edit）与 ac-str-replace-editor
//（create/str_replace/insert）的写路径经 withFileMutationQueue 前
// 调 ensure（可选探测——本行缺席不阻断工具行，快照面静默退场）。
// 前端「文件编辑」面板经 RPC fileSnapshots/list 拉快照重算
// 存量文件的初版 diff。
//
// 存储：<dataRoot>/file-snapshots/<conversationId>/<absPath 编码>。
// 准入（2026-09-22 收敛——快照面只服务文本 diff 重建）：仅文本文件
// （前 8 KiB 嗅探）且单文件 ≤ maxBytes（缺省 2 MiB）；超限/二进制
// 只落 skipped 标记，不复制内容。
//
// 会话删除级联（cr-1208）：归位宿主删除 RPC（singles/delete、
// group/delete、group/leave 在删除时直接调 SnapshotStore.
// dropConversation——同进程同数据根）。本行装载在壳进程（fs-tools
// 伴生），cr-376 的事件订阅是跨进程不可达的死接线（宿主删除只
// web.broadcast 不 emit 总线），已随批删除。对桶（a~b）无删除面——
// 快照随数据根生命周期（无界增长已由 PERSISTENCE_TREES 收录承认）。
// ============================================================
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import { generateDiffString } from 'ac-edit-core';
import { SnapshotStore, type FileSnapshot } from './store.ts';
import {
  VersionStore,
  StaleWriteDetector,
  hashBytes,
  hashFile,
  versionPathKey,
  GC_DEFAULTS,
  DEFAULT_VERSIONING,
  type VersionEntry,
  type VersioningMode,
  type StaleWriteInfo,
} from './versions.ts';

/** 行配置 */
export interface FileSnapshotsRowOptions {
  /** 快照根目录（缺省 <dataRoot>/file-snapshots；dataRoot = AGENTCHAT_DATA_ROOT ?? './data'） */
  root?: string;
  /** 单文件快照字节上限（缺省 SNAPSHOT_MAX_BYTES = 2 MiB；<=0 关闭） */
  maxBytes?: number;
}

export class FileSnapshotsService extends Service {
  private store: SnapshotStore;

  constructor(ctx: Context, options: FileSnapshotsRowOptions = {}) {
    super(ctx, 'fileSnapshots');
    const dataRoot = path.resolve(process.env.AGENTCHAT_DATA_ROOT ?? './data');
    this.store = new SnapshotStore({
      root: options.root ?? path.join(dataRoot, 'file-snapshots'),
      maxBytes: options.maxBytes,
    });
    // 全局设置层（settings.fileSnapshots.maxBytes）热更：config/set 落
    // settings → config/changed → 重解析（boot 期已构造时吸收更早写入）
    this.ctx.on('config/changed', () => this.applySettings(), {
      description: '快照上限热更（settings.fileSnapshots 全局层）',
    });
    this.applySettings();
  }

  /**
   * 全局设置层对账：settings.fileSnapshots.maxBytes 覆盖行配置。
   * 形状非法/缺失 = 保持现状（行 config 缺省链不动）。只影响后续
   * ensure/readCurrent——已落快照（含 skipped 标记）是首见事实，不追溯。
   */
  private applySettings(): void {
    const config = this.ctx.get('config', false) as
      | { get<T>(key: string): T | undefined }
      | undefined;
    if (!config) return;
    const layer = config.get<Record<string, unknown>>('settings.fileSnapshots');
    if (layer === undefined) return;
    if (typeof layer !== 'object' || Array.isArray(layer)) {
      this.ctx.logger.warn('[file-snapshots] settings.fileSnapshots 形状非法（保持现状）');
      return;
    }
    const v = layer.maxBytes;
    if (v === undefined) return;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      this.ctx.logger.warn('[file-snapshots] settings.fileSnapshots.maxBytes 非法（须为 ≥0 有限数；0 = 关闭上限），保持现状');
      return;
    }
    this.store.maxBytes = v;
  }

  /**
   * 确保快照（工具写路径前调用）：会话×文件首见时存磁盘内容，
   * 此后幂等 no-op。快照失败不抛（写路径优先——磁盘满等异常只 warn）。
   */
  ensure(conversationId: string, absPath: string): boolean {
    try {
      return this.store.ensure(conversationId, absPath);
    } catch (err) {
      this.ctx.logger.warn(
        '[file-snapshots] 快照写入失败（不影响工具执行）: %C → %C',
        conversationId, absPath, err,
      );
      return false;
    }
  }

  /** 读取单个快照（无 = undefined） */
  get(conversationId: string, absPath: string): FileSnapshot | undefined {
    return this.store.get(conversationId, absPath);
  }

  /** 会话快照清单 */
  list(conversationId: string): FileSnapshot[] {
    return this.store.list(conversationId);
  }

  /**
   * 读文件当前磁盘内容（cr-1653 下沉纯库 SnapshotStore.readCurrent——
   * 壳内服务与宿主 face-ops 此前各一份同构复制，此处转发）。
   *
   * 威胁模型说明：AgentChat 是本地单机宿主（webui 用户 = 本机用户，
   * 本就有文件系统全权）；本行本就持有 Agent 写路径的绝对路径读写面。
   */
  readCurrent(absPath: string): string | null {
    return this.store.readCurrent(absPath);
  }


  /**
   * 会话删除级联清理（cr-1208：宿主删除 RPC 同进程直调）。返回清理
   * 目录数（0 = 无快照——常见，不刷日志噪音）。壳内无调用方。
   */
  dropConversation(conversationId: string): number {
    return this.store.dropConversation(conversationId);
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 会话文件首见快照服务（ac-file-snapshots 提供） */
    fileSnapshots: FileSnapshotsService;
    /** 文件版本链服务（cr-1653：陈旧写检测 + 版本归因） */
    fileVersions: FileVersionsService;
  }
}


export const name = 'ac-file-snapshots';

// ── 扩展自述（A1 注册制目录）：实例级配置键的声明住 global-config.ts（cr-1684）——
//    快照上限是实例级（config.get settings.fileSnapshots），不是 per-Agent 单元。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'file-snapshots',
  label: '文件快照',
  description: '会话文件首见快照（写工具首见磁盘内容存底——文件编辑面板的存量文件初版 diff 数据源）',
  automatic: true,
};

/** 写入者身份透传面（ToolCall 子集——工具行传 call 即可） */
export interface VersionCall {
  agentId?: string;
  conversationId?: string;
}

/** 工具写路径的版本钩子结果（拒绝时 ok=false） */
export interface VersionGateResult {
  ok: true;
  /** 校验时磁盘哈希（调用方作 prev 落链） */
  prev: string | null;
}

export interface VersionGateStale {
  ok: false;
  /** 面向模型的拒绝消息（含归因 + since-read diff + 指引） */
  message: string;
  info: StaleWriteInfo;
}

/**
 * 文件版本链服务（ctx.fileVersions，cr-1653）：
 *   · 工具行写路径：beforeWrite（校验，突变队列内）→ 写 → afterWrite
 *     （落链 + 更新票据）——两步分开而非包装，因为 fs-tools edit 的
 *     突变队列在 ac-edit-core 内部、sre 在自己的队列回调里；
 *   · read 工具：noteRead 入票据，返回是否变更（分页洗白预警）；
 *   · 档位：Agent 级 settings['fs-tools'].versioning（off/foreign/strict）> 工作区层
 *     settings.fs-tools.versioning（会话挂载工作区，cr-1812）> 全局层 settings.fs-tools.
 *     versioning（cr-1764 同键住两层）> 行配置 versioning > 缺省 strict。
 */
export class FileVersionsService extends Service {
  private readonly store: VersionStore;
  private readonly detector: StaleWriteDetector;
  private defaultMode: VersioningMode;
  private gcTimer: NodeJS.Timeout | undefined;

  constructor(ctx: Context, options: FileVersionsRowOptions = {}) {
    super(ctx, 'fileVersions');
    const dataRoot = path.resolve(process.env.AGENTCHAT_DATA_ROOT ?? './data');
    this.store = new VersionStore({
      root: options.root ?? path.join(dataRoot, 'file-versions'),
      maxBytes: options.maxBytes,
    });
    this.detector = new StaleWriteDetector(this.store);
    this.defaultMode = options.versioning ?? DEFAULT_VERSIONING;
    this.ctx.on('config/changed', () => this.applySettings(), {
      description: '版本准入上限 / 陈旧写档位热更（settings.fileVersions + settings.fs-tools 全局层）',
    });
    this.applySettings();
    // GC：启动一次 + 每小时一次（写路径不做 GC；壳常驻期按小时兜底）
    const gc = () => this.gc();
    gc();
    this.gcTimer = setInterval(gc, 60 * 60 * 1000);
    this.gcTimer.unref();
  }

  protected dispose(): void {
    if (this.gcTimer !== undefined) clearInterval(this.gcTimer);
  }

  /** 全局层热更：maxBytes 读 settings.fileVersions；陈旧写档位读 settings.fs-tools.versioning
   *  （cr-1764 键名统一——与 Agent 层 settings['fs-tools'].versioning 同键住两层）。
   *  旧键 settings.fileVersions.versioning 一次性迁移（评审 P1-1）：旧键在场且新键缺席 →
   *  值搬到新键 + 删旧键（config.set 落盘 + 广播 → 重入本方法时旧键已不在，迁移只做一次）。
   *  不迁移会让「缺省」徽章说谎：面板按新键缺席显示「缺省 strict」，运行时却按旧键的
   *  off/foreign 跑——旧键在面板已无落点，用户看不到也无从修正（off 档尤其危险）。 */
  private applySettings(): void {
    const config = this.ctx.get('config', false) as
      | { get<T>(key: string): T | undefined; set(key: string, value: unknown): void }
      | undefined;
    if (!config) return;
    const unit = (key: string): Record<string, unknown> | undefined => {
      const layer = config.get<Record<string, unknown>>(key);
      if (layer === undefined) return undefined;
      if (typeof layer !== 'object' || Array.isArray(layer)) {
        this.ctx.logger.warn('[file-versions] ' + key + ' 形状非法（保持现状）');
        return undefined;
      }
      return layer;
    };
    const versions = unit('settings.fileVersions');
    const mb = versions?.maxBytes;
    if (typeof mb === 'number' && Number.isFinite(mb) && mb >= 0) this.store.maxBytes = mb;
    const legacy = versions?.versioning; // 旧键（cr-1764 前全局层键位）
    if (legacy !== undefined && unit('settings.fs-tools')?.versioning === undefined) {
      const fresh = { ...versions };
      delete fresh.versioning;
      config.set('settings.fs-tools', { versioning: legacy });
      config.set('settings.fileVersions', fresh); // 删旧键（其余键保留）；广播后重入本方法读新键
      this.ctx.logger.info('[file-versions] settings.fileVersions.versioning → settings.fs-tools.versioning 已迁移（cr-1764 键名统一）');
      return;
    }
    const mode = unit('settings.fs-tools')?.versioning;
    if (mode === 'off' || mode === 'foreign' || mode === 'strict') this.defaultMode = mode;
  }

  /** 当前调用方的档位：settingsOf(agent, 'fs-tools', cid) 合成（Agent 级 > 工作区层 > 全局层，
   *  cr-1812：VersionCall 自带会话键——此前未传，工作区 settings.fs-tools.versioning 不生效）
   *  > 行/全局兜底 */
  modeOf(call: VersionCall): VersioningMode {
    const agents = this.ctx.get('agents', false) as
      | { settingsOf?(id: string, name?: string, conversationId?: string): unknown }
      | undefined;
    const s = call.agentId !== undefined ? agents?.settingsOf?.(call.agentId, 'fs-tools', call.conversationId) : undefined;
    const mode = s !== null && typeof s === 'object' ? (s as { versioning?: unknown }).versioning : undefined;
    return mode === 'off' || mode === 'foreign' || mode === 'strict' ? mode : this.defaultMode;
  }

  /**
   * read 工具入票据：返回 true = 文件相对本流上次读取已变更（附警告用）。
   *
   * 观察锚点（cr-1653）：read 到的内容若在版本链上无对应 blob（首次接触
   * 一个非工具写入的文件——用户已有文件、git checkout 产物），把当前
   * 全文落一条 tool='read' 的锚点条目。它不是变更（changesSince 跳过），
   * 只保证票据指向的版本有全文可 diff——否则拒绝引导只能是「请重读」。
   */
  noteRead(call: VersionCall, absPath: string, content: string): boolean {
    const key = StaleWriteDetector.keyOf(call);
    if (key === null) return false;
    const pathKey = versionPathKey(absPath);
    this.pathOfKey.set(pathKey, absPath);
    const hash = hashFile(absPath) ?? hashOfText(content);
    if (this.store.readBlob(pathKey, hash) === null) {
      this.store.append(pathKey, content, {
        agent: call.agentId ?? null,
        conv: call.conversationId ?? null,
        tool: 'read',
        prev: null,
        next: hash,
        added: null,
        removed: null,
      });
    }
    return this.detector.noteRead(
      { key, agent: call.agentId ?? null, conv: call.conversationId ?? null },
      pathKey,
      hash,
    );
  }

  /**
   * 写前校验（突变队列内、写盘前调用）。拒绝时返回面向模型的引导消息。
   */
  beforeWrite(
    call: VersionCall,
    absPath: string,
    kind: 'edit' | 'write',
  ): VersionGateResult | VersionGateStale {
    const key = StaleWriteDetector.keyOf(call);
    const r = this.detector.check(
      { key, agent: call.agentId ?? null, conv: call.conversationId ?? null },
      versionPathKey(absPath),
      absPath,
      this.modeOf(call),
      kind,
      (before, after) => generateDiffString(before, after, 3).diff,
    );
    if (r.ok) return { ok: true, prev: r.current };
    return { ok: false, message: renderStaleMessage(absPath, r.info, kind), info: r.info };
  }

  /**
   * 写后落链 + 更新票据（突变队列内、写盘后调用）。content = 写入后
   * 全文（null = 不可得——只记哈希）。prev 取 beforeWrite 的返回值。
   */
  afterWrite(
    call: VersionCall,
    absPath: string,
    tool: string,
    prev: string | null,
    content: string | null,
    added: number | null,
    removed: number | null,
  ): string | undefined {
    const next = content !== null ? hashOfText(content) : hashFile(absPath);
    if (next === null) return undefined;

    const pathKey = versionPathKey(absPath);
    this.store.append(pathKey, content, {
      agent: call.agentId ?? null,
      conv: call.conversationId ?? null,
      tool,
      prev,
      next,
      added,
      removed,
    });
    const key = StaleWriteDetector.keyOf(call);
    if (key !== null) {
      this.detector.noteWritten(
        { key, agent: call.agentId ?? null, conv: call.conversationId ?? null },
        pathKey,
        next,
      );
    }
    return this.burstHint(pathKey, call);
  }

  /**
   * 连续编辑风暴提示（cr-1677）：同文件 60 秒内本流已落 ≥5 条 edit 类条目 →
   * 提示合并。群聊复盘（cr-1677 现场）：news 对一 30 KB 稿件 6 分钟 40 次
   * +1/−1 串行 edit——每轮模型往返带整段 readback，token 成本远超改动量。
   * 只提示不强制（可观测优先；同一步并行的多个 edit 是合法用法，不在此列
   * ——并行落链时刻几乎相同，但 count 同样上升，故阈值取 5 而非 2）。
   */
  private burstHint(pathKey: string, call: VersionCall): string | undefined {
    if (call.agentId === undefined) return undefined;
    const chain = this.store.readChain(pathKey);
    const cutoff = Date.now() - 60_000;
    let n = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
      const e = chain[i];
      if (e.ts < cutoff) break;
      if (e.agent === call.agentId && e.conv === (call.conversationId ?? null) && e.tool !== null && e.tool.startsWith('edit')) n++;
    }
    return n >= 5
      ? `该文件 60 秒内已被你连续编辑 ${n} 次——逐句打磨请改为一次 write 整段（或合并多处为同一步并行 edit），每次 edit 都是一轮完整往返。`
      : undefined;
  }


  /** pathKey → absPath 反查（shell 结束后 read-set 复哈希要把键还原成路径） */
  private readonly pathOfKey = new Map<string, string>();

  /**
   * 单文件 shell 结束复哈希（cr-1677 归因判据）：
   *   · 链上已有 current 哈希的工具归因 → 变化不是本命令改的（本流只是
   *     pwsh 读了文件，别的流改了它）→ **不落条目**（此前误记为「本流经
   *     pwsh 修改」——cr-1664 读面的毒数据），票据刷新到 current（模型经
   *     shell 看到的就是新内容，下次写不该被「陈旧」拒）；
   *   · 链上查无归因 → 本命令直改（sed/Set-Content 等）→ 落归因本流 shell
   *     的条目，票据**不更新**（模型视图确实陈旧）。
   * 返回 true = 有变化（调用方计数附感知提示）。
   */
  private noteChangedByShell(
    call: VersionCall,
    writer: { key: string; agent: string | null; conv: string | null },
    absPath: string,
    pathKey: string,
    expected: string,
    tool: string,
  ): boolean {
    const current = hashFile(absPath);
    if (current === null || current === expected) return false;
    if (this.store.writerOf(pathKey, current) !== null) {
      // 别人的写入已在链上——本流只是观察到了，票据刷新
      this.detector.noteWritten(writer, pathKey, current);
      return true;
    }
    this.store.append(pathKey, this.store.readCurrent(absPath), {
      agent: writer.agent,
      conv: writer.conv,
      tool,
      prev: expected,
      next: current,
      added: null,
      removed: null,
    });
    return true;
  }

  /**
   * shell 命令结束后对本流 read-set 复哈希（cr-1653 shell-tools 接入点）：
   * 哈希变化的文件各落一条归因本流 shell 的条目（工具名 pwsh/bash），
   * 票据**不更新**（模型视图确实陈旧了——下一次写要么 strict 被拒重读，
   * 要么 foreign 档识别「最后写入者是本流」放行）。只扫本流读过的文件，
   * 不扫目录（递归扫工作区在本仓是准死循环——cr-382）。
   * 返回变化文件数（调用方据 >0 在命令输出附感知提示）。
   */
  noteShellFinished(call: VersionCall, tool: string): number {
    const key = StaleWriteDetector.keyOf(call);
    if (key === null) return 0;
    const writer = { key, agent: call.agentId ?? null, conv: call.conversationId ?? null };
    let changed = 0;
    for (const [pathKey, expected] of this.detector.ticketsOf(writer)) {
      const absPath = this.pathOfKey.get(pathKey);
      if (absPath === undefined) continue;
      if (this.noteChangedByShell(call, writer, absPath, pathKey, expected, tool)) changed += 1;
    }
    return changed;
  }

  /** 流结束清票据（防无界增长——loop 收束钩子调用） */
  forgetStream(call: VersionCall): void {
    const key = StaleWriteDetector.keyOf(call);
    if (key !== null) this.detector.forgetStream({ key, agent: null, conv: null });
  }

  /** 版本链读面（RPC / 调试用） */
  chainOf(absPath: string): VersionEntry[] {
    return this.store.readChain(versionPathKey(absPath));
  }

  /** GC（幂等；返回统计） */
  gc(): { prunedFiles: number; removedBlobs: number } {
    try {
      return this.store.gc(GC_DEFAULTS.keepPerFile, GC_DEFAULTS.maxAgeDays);
    } catch (err) {
      this.ctx.logger.warn('[file-versions] GC 失败（不影响工具执行）: %C', err);
      return { prunedFiles: 0, removedBlobs: 0 };
    }
  }
}

/** 行配置（file-versions 面） */
export interface FileVersionsRowOptions {
  /** 版本根目录（缺省 <dataRoot>/file-versions） */
  root?: string;
  /** 全文 blob 准入上限（<=0 关闭） */
  maxBytes?: number;
  /** 全壳兜底档位（Agent 级 settings['fs-tools'].versioning 优先；测试关掉用） */
  versioning?: VersioningMode;
}

/** 文本哈希（与 hashFile 的磁盘字节口径一致：utf-8 编码回环） */
function hashOfText(content: string): string {
  return hashBytes(Buffer.from(content, 'utf-8'));
}

/** 拒绝消息渲染：归因 + 变更摘要 + since-read diff + 指引 */
function renderStaleMessage(absPath: string, info: StaleWriteInfo, kind: 'edit' | 'write'): string {
  const file = path.basename(absPath);
  if (info.expected === '') {

    return [
      `写入被拒绝（版本保护）：${file} 已存在，但本会话从未 read 过它。`,
      'write 是整文件覆盖，没有任何兜底——覆盖一个你没看过的文件会抹掉他人/其他进程的在途修改。',
      '请先 read 该文件（read 会登记版本票据），确认内容后再 write；或改用 edit 做局部修改。',
    ].join('\n');
  }
  const who = describeWriters(info.changes);
  const lines = [
    `${kind === 'write' ? '写入' : '编辑'}被拒绝（版本保护）：${file} 在你上次 read 之后已被${who}修改。`,
    `你看到的版本 ${info.expected.slice(0, 12)} ≠ 当前版本 ${info.actual.slice(0, 12)}。`,
  ];
  if (info.changes.length > 0) {
    const parts = info.changes.map((c) => `${describeAgent(c.agent)}${c.tool ? ` 经 ${c.tool}` : ''}${c.added !== null ? `（+${c.added}/-${c.removed}）` : ''}`);
    lines.push(`自你上次读取以来的变更：${parts.join('；')}`);
  }
  if (info.diff !== null && info.diff !== '' && info.diff !== '（无变更）') {
    lines.push('--- 自你上次读取以来的 diff ---', info.diff, '--- diff 结束 ---');
  } else {
    lines.push('（无法生成 diff：变更前的全文未留档——请重新 read 获取当前内容）');
  }
  lines.push('请基于当前内容重新 read 后再编辑；若对方 Agent 仍在改此文件，可先 send_agent 协调分工。');
  return lines.join('\n');
}

function describeAgent(agent: string | null): string {
  return agent === null ? '外部修改（用户 IDE/git/未登记的命令）' : `Agent ${agent}`;
}

function describeWriters(changes: Array<{ agent: string | null }>): string {
  const set = new Set(changes.map((c) => c.agent));
  if (set.size === 0) return '其他进程';
  if (set.size === 1) {
    const a = [...set][0];
    return a === null ? '外部（用户 IDE/git/未登记的命令）' : `Agent ${a}`;
  }
  return `多个写入者（${[...set].map((a) => (a === null ? '外部' : a)).join('、')}）`;
}

export function apply(ctx: Context, options: FileSnapshotsRowOptions & FileVersionsRowOptions = {}) {
  const { root, maxBytes, versioning, ...snapRest } = options;
  // 快照面与版本面各自的根：未显式给 root 时各用各的缺省（file-snapshots / file-versions）；
  // 显式 root 只影响快照面（测试兼容——既有测试以 root 指快照目录）
  ctx.plugin(FileSnapshotsService, { root, maxBytes, ...snapRest });
  ctx.plugin(FileVersionsService, { maxBytes, versioning });
}

