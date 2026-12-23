// ============================================================
// ac-file-snapshots/src/versions.ts —— 文件版本链纯库（cr-1653）
//
// 多执行流（同 Agent 多会话/子 Agent/并行工具调用/多 Agent 多壳）并发改
// 同一交付目录时的陈旧写检测与变更归因。只做两件事：
//   · read-set 票据：本流上次 read/write 之后文件的内容哈希——写前比对，
//     不符 = 模型视图已陈旧 → 拒绝并给出「谁改了什么」；
//   · 版本日志：每次写入落一条 {prev→next 哈希, 工具, 归因}，全文按内容
//     寻址存 blob（同内容零成本去重）。diff 不落盘——拒绝时用两个 blob
//     现算。
// 不做的事：不回滚（blob 全文在场，能力预留——restore 工具不在本批）、
// 不锁文件、不监听 fs。
//
// 存储（<root>/file-versions/<pathKey>/）：
//   versions.jsonl  版本链，一行一条，原子整写（tmp + rename）——多写者
//                   并发改同一文件时不撕裂。跨进程丢一行索引的弱一致
//                   可接受：blob 先落盘，日志行只是索引；引用完整性由
//                   「先 blob 后日志」的写入顺序保证
//   <contentHash>   版本全文 blob（准入：文本且 ≤ maxBytes；超限只记哈希）
//
// 哈希口径 = 磁盘字节。路径身份 = realpath 归一（Windows 大小写/8.3 短名/
// junction 别名同键——与 ac-edit-core mutation-queue 的队列键同思路）。
//
// 纯库纪律（SnapshotStore 同款）：零 cordis 依赖，可独立单测。
// ============================================================
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetry } from 'ac-plugin-core';
import { looksLikeText } from './store.ts';

/** 版本记录准入上限（与首见快照同款 2 MiB；超过只记哈希不存 blob） */
export const VERSION_MAX_BYTES = 2 * 1024 * 1024;

/** GC 缺省参数（cr-1653：按本机数据根实测——同文件首见链长 p99=12、
 * max=128，30 天覆盖 51% 首见——双限：热点文件截尾、长尾文件按期清） */
export const GC_DEFAULTS = { keepPerFile: 50, maxAgeDays: 30 } as const;

/** 内容哈希（内容寻址 + 票据）——对 Buffer 字节算，与磁盘口径一致 */
export function hashBytes(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 文件当前内容哈希；不存在/不可读/非普通文件 → null。
 */
export function hashFile(absPath: string): string | null {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile()) return null;
    return hashBytes(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

/** 路径身份键：realpath 归一后取 sha256 前 32 位（目录名安全） */
export function versionPathKey(absPath: string): string {
  let real = absPath;
  try {
    real = fs.realpathSync.native(absPath);
  } catch {
    /* 尚不存在（新建）——按调用方给的绝对路径入键；文件落盘后后续写读同键 */
  }
  return crypto.createHash('sha256').update(real).digest('hex').slice(0, 32);
}

/** 版本链上一条记录 */
export interface VersionEntry {
  /** 写入时刻（epoch ms） */
  ts: number;
  /** 写入者 Agent（外部修改 = null） */
  agent: string | null;
  /** 写入者会话键（外部修改 = null） */
  conv: string | null;
  /** 工具名（外部修改 = null） */
  tool: string | null;
  /** 本次写入前内容哈希（新建/未知 = null） */
  prev: string | null;
  /** 本次写入后内容哈希（= blob 文件名） */
  next: string;
  /** 行级 +N（外部修改/无 prev 全文 = null） */
  added: number | null;
  /** 行级 -M */
  removed: number | null;
  /** 全文 blob 是否在场（超限/二进制只记哈希） */
  blob: boolean;
}

/** 单条变更摘要（拒绝引导面） */
export interface VersionChange {
  agent: string | null;
  tool: string | null;
  added: number | null;
  removed: number | null;
  ts: number;
}

/** 陈旧写拒绝的引导载荷 */
export interface StaleWriteInfo {
  /** 本流票据（模型上次看到的版本） */
  expected: string;
  /** 当前磁盘版本 */
  actual: string;
  /** 自 expected 以来的变更（时间序；空 = 版本链无记录——写入者不经工具或链被 GC） */
  changes: VersionChange[];
  /** expected → actual 的 diff（两侧 blob 都在场；否则 null——提示重新 read） */
  diff: string | null;
}

export interface VersionStoreOptions {
  root?: string;
  /** 全文 blob 准入上限（<=0 关闭上限） */
  maxBytes?: number;
}

export class VersionStore {
  private readonly root: string;
  private max: number;

  constructor(options: VersionStoreOptions = {}) {
    this.root = path.resolve(options.root ?? './data/file-versions');
    this.max = options.maxBytes ?? VERSION_MAX_BYTES;
  }

  get maxBytes(): number {
    return this.max;
  }

  set maxBytes(v: number) {
    this.max = v;
  }

  private dirOf(pathKey: string): string {
    return path.join(this.root, pathKey);
  }

  /** 读版本链（目录缺失 = 空数组；损坏行跳过） */
  readChain(pathKey: string): VersionEntry[] {
    let text: string;
    try {
      text = fs.readFileSync(path.join(this.dirOf(pathKey), 'versions.jsonl'), 'utf-8');
    } catch {
      return [];
    }
    const out: VersionEntry[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as Partial<VersionEntry> | null;
        if (typeof e?.next === 'string') out.push(e as VersionEntry);
      } catch {
        /* 半行/损坏行跳过——日志是索引，不是真值 */
      }
    }
    return out;
  }

  /** 读 blob 全文（无/未存 = null） */
  readBlob(pathKey: string, hash: string): string | null {
    try {
      return fs.readFileSync(path.join(this.dirOf(pathKey), hash), 'utf-8');
    } catch {
      return null;
    }
  }

  /**
   * 追加一条版本（先 blob 后日志——日志行指向的 blob 恒存在；写崩在中间
   * 只留孤儿 blob，GC 回收）。同哈希 blob 已在场 = 不重写（去重）。
   */
  append(pathKey: string, content: string | null, entry: Omit<VersionEntry, 'ts' | 'blob'> & { ts?: number }): void {
    const dir = this.dirOf(pathKey);
    fs.mkdirSync(dir, { recursive: true });
    let blob = false;
    if (content !== null) {
      const buf = Buffer.from(content, 'utf-8');
      if ((this.max <= 0 || buf.length <= this.max) && looksLikeText(content)) {
        const file = path.join(dir, entry.next);
        if (!fs.existsSync(file)) fs.writeFileSync(file, content, 'utf-8');
        blob = true;
      }
    }
    const record: VersionEntry = { ...entry, ts: entry.ts ?? Date.now(), blob };
    // 原子整写：读旧链 + 追加 → tmp → rename。跨进程并发同改的丢行
    // 弱一致可接受（见文件头）；本进程内由突变队列串行化保证不丢。
    const tmp = path.join(dir, `versions.${process.pid}.${Date.now().toString(36)}.tmp`);
    const lines = [...this.readChain(pathKey), record].map((e) => JSON.stringify(e));
    fs.writeFileSync(tmp, lines.join('\n') + '\n', 'utf-8');
    renameWithRetry(tmp, path.join(dir, 'versions.jsonl'));
  }

  /**
   * 读文件当前磁盘内容（准入：普通文件、≤ maxBytes、文本嗅探）；
   * 外部变更记账的数据源。不可读/超限/二进制 = null（只记哈希）。
   */
  readCurrent(absPath: string): string | null {
    try {
      const st = fs.statSync(absPath);
      if (!st.isFile()) return null;
      if (this.max > 0 && st.size > this.max) return null;
      const text = fs.readFileSync(absPath, 'utf-8');
      return looksLikeText(text) ? text : null;
    } catch {
      return null;
    }
  }

  /** 自某哈希以来的变更（按链时间序；找不到 expected = 整条链） */

  changesSince(pathKey: string, expected: string): VersionChange[] {
    const chain = this.readChain(pathKey);
    const idx = chain.findIndex((e) => e.next === expected);
    // read 锚点不是变更（观察，非写入）——归因摘要跳过
    return chain.slice(idx < 0 ? 0 : idx + 1).filter((e) => e.tool !== 'read').map((e) => ({
      agent: e.agent, tool: e.tool, added: e.added, removed: e.removed, ts: e.ts,
    }));
  }

  /**
   * 写入者归因：链上 next 命中哈希的记录里，时间最晚的一条；无 = null
   * （外部修改——用户 IDE/git/未经工具的 pwsh）。
   */
  writerOf(pathKey: string, hash: string): VersionEntry | null {
    const chain = this.readChain(pathKey);
    for (let i = chain.length - 1; i >= 0; i--) if (chain[i].next === hash) return chain[i];
    return null;
  }

  /**
   * GC：单文件目录内——保留最近 keepPerFile 条 + 引用仍在链上的 blob；
   * 超龄（maxAgeDays）条目整目录清理（返回清理目录数）。
   * 引用只在本地（blob 文件名 = 内容哈希，按 pathKey 分目录），无需跨目录
   * 引用计数。返回 { prunedFiles, removedBlobs }。
   */
  gc(keepPerFile: number, maxAgeDays: number): { prunedFiles: number; removedBlobs: number } {
    let prunedFiles = 0;
    let removedBlobs = 0;
    const cutoff = Date.now() - maxAgeDays * 86400_000;
    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(this.root, { withFileTypes: true });
    } catch {
      return { prunedFiles, removedBlobs };
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(this.root, d.name);
      const chain = this.readChain(d.name);
      if (chain.length === 0) {
        // 无链目录：全是孤儿 blob（写崩残留/链损坏）——整目录清
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          removedBlobs += 1;
        } catch { /* 并发 GC 不重复计 */ }
        continue;
      }
      if (chain[chain.length - 1].ts < cutoff) {
        // 整链超龄：目录整体清理（blob 随之走）
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          prunedFiles += 1;
        } catch { /* 并发 GC 不重复计 */ }
        continue;
      }
      const keep = chain.slice(-keepPerFile);
      if (keep.length < chain.length) {
        // 截尾重写链 + 清孤儿 blob
        const tmp = path.join(dir, `versions.${process.pid}.${Date.now().toString(36)}.tmp`);
        fs.writeFileSync(tmp, keep.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8');
        renameWithRetry(tmp, path.join(dir, 'versions.jsonl'));
      }
      const live = new Set(keep.map((e) => e.next));
      // 截尾前的 blob 在重写链之前已被清出引用集——先重写链再清 blob，
      // 反过来会让在途读（读链 → 读 blob）读到已删 blob
      const liveAll = new Set(chain.map((e) => e.next));
      const toRemove = fs.readdirSync(dir).filter((n) => n !== 'versions.jsonl' && !n.endsWith('.tmp') && !live.has(n));
      // 只删「截尾前也不在引用集」的——链重写与清 blob 之间在途读者可能
      // 仍持旧链（旧链引用的 blob 不删，等下轮 GC）
      for (const name of toRemove) {
        if (liveAll.has(name)) continue;
        try {
          fs.rmSync(path.join(dir, name), { force: true });
          removedBlobs += 1;
        } catch { /* 并发/占用——留给下轮 */ }
      }
    }
    return { prunedFiles, removedBlobs };
  }
}

// ============================================================
// 陈旧写检测（read-set 票据）
// ============================================================

/** 严格度档位（Agent 级 settings['fs-tools'].versioning；缺省 strict） */
export type VersioningMode = 'off' | 'foreign' | 'strict';

/** 陈旧写保护缺省档位（行配置 / settings.fs-tools.versioning 缺席时的全壳兜底；cr-1764 键名统一前全局层键为 fileVersions） */
export const DEFAULT_VERSIONING: VersioningMode = 'strict';

/** 写入者身份（流键 = agentId × conversationId；两者皆无 = 宿主直调，不参与票据） */
export interface VersionWriter {
  /** 流键（票据分桶键） */
  key: string | null;
  agent: string | null;
  conv: string | null;
}

/** 写前校验通过 */
export interface VersionCheckOk {
  ok: true;
  /** 校验时的磁盘哈希（写入方作为 prev 落链） */
  current: string | null;
}

/** 写前校验拒绝（陈旧写） */
export interface VersionCheckStale {
  ok: false;
  info: StaleWriteInfo;
}

export type VersionCheckResult = VersionCheckOk | VersionCheckStale;

/**
 * read-set 票据检测器：票据按流记、按文件分桶——票据 = 本流上次 read 或
 * write 成功后文件的内容哈希。写前比对磁盘哈希：
 *   · 无票据（grep 定位后直接 edit 是高频路径——强制先 read 会多一轮）：
 *     edit 类（有 old_string 兜底）放行；write 类（整文件覆盖，无兜底）
 *     对已存在文件拒绝——由调用方按工具形态传 kind；
 *   · 有票据且一致 → 放行；
 *   · 有票据但磁盘上已无此文件（自票据后被删/移走）→ 票据作废、等同无票据
 *     （没有可丢的在途内容；按「不一致」拒会让 write 永久被拒——拒绝指引
 *     「重新 read」对不存在的文件必 ENOENT、票据永不刷新，cr-1960）；
 *   · 有票据但不一致 → 按严格度判：strict 任何变更都拒；foreign 只拒
 *     「变更来自别的流」（本流自己的 pwsh 直改放行——foreign 的语义是
 *     协作者之间的互不覆盖，不是对本流的约束）。
 *
 * 票据是进程内存态——壳重启即失；丢失后的下一次写按「无票据」处置。
 */
export class StaleWriteDetector {
  private readonly store: VersionStore;
  /** 流键 → (pathKey → 哈希) */
  private readonly tickets = new Map<string, Map<string, string>>();

  constructor(store: VersionStore) {
    this.store = store;
  }

  /** 流键（ToolCall 的 agentId + conversationId；两者皆无 = null） */
  static keyOf(call: { agentId?: string; conversationId?: string }): string | null {
    if (call.agentId === undefined && call.conversationId === undefined) return null;
    return `${call.agentId ?? ''}~${call.conversationId ?? ''}`;
  }

  /** 本流对某文件的票据（无 = undefined） */
  ticketOf(writer: VersionWriter, pathKey: string): string | undefined {
    return writer.key === null ? undefined : this.tickets.get(writer.key)?.get(pathKey);
  }

  /**
   * read 后入表：票据 = 当前哈希。返回「哈希相对旧票据是否变化」——
   * 变化 = 别的流/外部改了，调用方据此在 read 输出附警告（防分页 read
   * 把陈旧视图洗白：第 1 页是旧内容、第 2 页换新票据）。
   */
  noteRead(writer: VersionWriter, pathKey: string, hash: string): boolean {
    if (writer.key === null) return false;
    let bucket = this.tickets.get(writer.key);
    if (!bucket) {
      bucket = new Map();
      this.tickets.set(writer.key, bucket);
    }
    const changed = bucket.has(pathKey) && bucket.get(pathKey) !== hash;
    bucket.set(pathKey, hash);
    return changed;
  }

  /** 写成功后更新票据 = 新哈希（同一步并行多个 edit 不被自己拒掉） */
  noteWritten(writer: VersionWriter, pathKey: string, hash: string): void {
    this.noteRead(writer, pathKey, hash);
  }

  /** 写前校验（在突变队列内调用——与写同临界区） */
  check(
    writer: VersionWriter,
    pathKey: string,
    absPath: string,
    mode: VersioningMode,
    /** 工具形态：edit 类有 old_string 兜底；write 类整文件覆盖无兜底 */
    kind: 'edit' | 'write',
    /** diff 渲染（expected→actual）——调用方注入，纯库不依赖编辑引擎 */
    renderDiff: (before: string, after: string) => string,
  ): VersionCheckResult {
    if (mode === 'off' || writer.key === null) return { ok: true, current: null };
    const current = hashFile(absPath);
    const expected = this.ticketOf(writer, pathKey);
    // 无票据 / 票据所指文件已不在磁盘（自票据后被删——票据作废、等同无票据：
    // 磁盘上没有可丢的在途内容；若按「不一致」拒，拒绝指引「重新 read」对不存在
    // 的文件必 ENOENT、票据永不刷新，write 永久被拒——cr-1960）：
    // write 类对已存在文件拒绝（无任何兜底的 lost update 主口）；
    // 新建文件（current null）/ edit 类放行
    if (expected === undefined || current === null) {
      if (kind === 'write' && current !== null) {
        return {
          ok: false,
          info: { expected: '', actual: current, changes: [], diff: null },
        };
      }
      return { ok: true, current };
    }
    if (current === expected) return { ok: true, current };
    // 票据不符：foreign 档——本流自己是**票据版本**的最后写入者则放行
    //（票据之后的变化是本流自己的 pwsh 直改——不经工具、不落链，故查
    // expected 而非 current：current 在链上查无归因）
    if (mode === 'foreign') {
      const last = this.store.writerOf(pathKey, expected);
      if (last !== null && last.agent === writer.agent && last.conv === writer.conv) {
        return { ok: true, current };
      }
    }
    // 到此文件必在场（不在场已按新建放行）——actual 恒为真实哈希，diff 两侧 blob 现取
    const info: StaleWriteInfo = {
      expected,
      actual: current,
      changes: this.store.changesSince(pathKey, expected),
      diff: null,
    };
    const before = this.store.readBlob(pathKey, expected);
    const after = this.store.readBlob(pathKey, current) ?? safeReadText(absPath);
    if (before !== null && after !== null) info.diff = renderDiff(before, after);
    return { ok: false, info };
  }

  /** 本流全部票据（pathKey → 哈希）——shell 命令结束后的 read-set 复哈希用 */
  ticketsOf(writer: VersionWriter): ReadonlyMap<string, string> {
    return writer.key === null ? new Map() : (this.tickets.get(writer.key) ?? new Map());
  }

  /** 流结束/会话归档后清票据（防无界增长；调用方按 run 收束触发） */

  forgetStream(writer: VersionWriter): void {
    if (writer.key !== null) this.tickets.delete(writer.key);
  }
}

/** 拒绝引导的兜底读（blob 未存时读磁盘；不可读 = null） */
function safeReadText(absPath: string): string | null {
  try {
    return fs.readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
}
