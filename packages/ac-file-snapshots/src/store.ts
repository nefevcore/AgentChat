// ============================================================
// ac-file-snapshots/src/store.ts —— 会话文件首见快照纯库
//
// 方案 C 数据面：每会话每文件**首次写入前**的磁盘内容快照。
// 消费面 = 前端「文件编辑」面板（方案 A 重放的存量断链补全——
// 首编辑前磁盘内容不在消息流，快照补上这段底）。
//
// 语义（唯一不变量）：
//   ensure(conversationId, absPath) —— 会话×文件键首次调用时读磁盘
//   存快照；此后同键调用恒 no-op（含文件被删除/不可读——首见时
//   不存在 = 「新建」标记，null 内容照样落账，绝不二写）。
//   快照是**首见时刻**的磁盘事实，不追踪后续变更（变更在消息流）。
//
// 快照准入（2026-09-22 收敛——快照面只服务文本 diff 重建）：
//   · 仅文本文件（前 8 KiB 无 NUL/控制符/utf-8 替换符——与
//     ac-workspace readFile 的 binary 判定同式 + 替换符加固）；
//   · 单文件 ≤ maxBytes（缺省 SNAPSHOT_MAX_BYTES = 2 MiB；<=0 关闭）。
//   超限/二进制 → 只落 skipped 标记（meta），不复制内容——前端据
//   skipped 保持 partial（不误判「会话内新建」），回落磁盘兜底/
//   方案 A。statSync 预检保证超限大文件零全文读。
//
// 存储：<root>/file-snapshots/<conversationId 编码>/<absPath 编码>
//   · conversationId 编码 = encodeURIComponent（键含 / ~ | 等安全字符）；
//   · absPath 编码 = encodeURIComponent（Windows 盘符冒号/反斜杠全转义）；
//   · 内容原样字节（utf-8 文本）；跳过/新建快照不落内容文件
//     （meta 是唯一事实源——旧版「空内容文件」仍兼容读取）。
//
// 纯库纪律（ac-backup-core 同款）：零 cordis 依赖，可独立单测。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 单文件快照字节上限（缺省 2 MiB）。基准：源代码/配置/文档几乎
 * 全部 < 512 KiB（99.9%+），package-lock 级最大常规文本 ~2 MiB；
 * 更大的几乎全是构建产物/数据文件/转储——本就不适合进文本 diff。
 * 同时把写路径上的同步复制钉在毫秒级。对齐仓内先例：workspace
 * readFile 预览 4 MiB / session tail 缓存 8 MiB / grep 预过滤 1 MiB。
 */
export const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 快照时间 GC 缺省保留天数（cr-1655；settings.fileSnapshots.maxAgeDays 缺席
 * 时的兜底——宿主 singles 行每小时一轮，0 = 关闭时间清理）
 */
export const SNAPSHOT_MAX_AGE_DAYS = 30;

/** gc 读 meta 段的时间片让出阈值（cr-1772——face-ops SLICE_MS 同款 ~12ms 纪律） */
const GC_SLICE_MS = 12;

/** 文本嗅探窗口（字节）——与 ac-workspace readFile 的 binary 判定同窗 */
const TEXT_SNIFF_BYTES = 8192;

/** 快照跳过原因：超上限 / 非文本（二进制） */
export type SnapshotSkipReason = 'too-large' | 'not-text';

/**
 * 文本判定：内容前段无 NUL/控制符（\t\n\r 除外）且无 utf-8 替换符
 * → 文本。与 ac-workspace readFile 的 binary 判定同式，另加 U+FFFD
 * 加固（utf-8 解码失败残留——纯二进制高频出现）。
 */
export function looksLikeText(content: string): boolean {
  if (content.length === 0) return true; // 空文件 = 合法文本
  const head = content.slice(0, TEXT_SNIFF_BYTES);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(head)) return false;
  return !head.includes('\uFFFD');
}

/** 快照查询结果 */
export interface FileSnapshot {
  conversationId: string;
  /** 绝对路径（解码后原样） */
  absPath: string;
  /**
   * 首见时磁盘内容；null = 无内容快照——三种情形：首见时不存在
   * （会话内新建，skipped 不在场）/ 超上限跳过（skipped=too-large）/
   * 二进制跳过（skipped=not-text）。existed 且未跳过时恒为 string
   * （读失败 = 内容 ''——保守不阻断写路径）。metaOnly 清单（cr-1822）
   * 同样为 null——该形态只保证路径 / 时刻。
   */
  content: string | null;
  /** 跳过原因（仅「存在但未快照内容」时在场；新建场景无此字段） */
  skipped?: SnapshotSkipReason;
  /** 首见时刻（epoch ms） */
  capturedAt: number;
  /** 快照文件绝对路径（诊断/清理用；跳过快照不落内容文件） */
  snapshotFile: string;
}

export interface SnapshotStoreOptions {
  /** 快照根目录（缺省 <dataRoot>/file-snapshots；本库不猜 dataRoot——由行传入） */
  root?: string;
  /**
   * 单文件快照字节上限（statSync 预检；首见超限 → 只落跳过标记，
   * 不复制内容）。<=0 = 关闭上限；缺省 SNAPSHOT_MAX_BYTES（2 MiB）。
   */
  maxBytes?: number;
}

/** 键编码（对话键与路径都过 encodeURIComponent——文件名安全） */
function encodeKey(s: string): string {
  return encodeURIComponent(s);
}

export class SnapshotStore {
  private readonly root: string;
  private max: number;

  constructor(options: SnapshotStoreOptions = {}) {
    this.root = path.resolve(options.root ?? './data/file-snapshots');
    this.max = options.maxBytes ?? SNAPSHOT_MAX_BYTES;
  }

  /** 单文件快照字节上限（诊断面；<=0 = 无上限） */
  get maxBytes(): number {
    return this.max;
  }

  /** 上限热更口（行配置/全局设置层对账写入——只影响后续 ensure/readCurrent） */
  set maxBytes(v: number) {
    this.max = v;
  }

  /** 会话×文件 → 快照文件路径（不保证存在） */
  private fileOf(conversationId: string, absPath: string): { contentFile: string; metaFile: string } {
    const dir = path.join(this.root, encodeKey(conversationId));
    const encoded = encodeKey(path.resolve(absPath));
    return {
      contentFile: path.join(dir, encoded),
      metaFile: path.join(dir, `${encoded}.meta.json`),
    };
  }

  /**
   * 确保快照存在（首次写入前调用）：同键已存 = no-op（幂等，绝不覆盖）。
   * 准入：仅文本（前 8 KiB 嗅探）且 ≤ maxBytes——超限/二进制只落
   * skipped 标记不复制内容（statSync 预检，超限大文件零全文读）。
   * 读磁盘失败（权限等）按新建处理——快照面不阻断写路径。
   * @returns 本次是否新建了快照（false = 已存在）
   */
  ensure(conversationId: string, absPath: string): boolean {
    if (!conversationId || !absPath) return false;
    const { contentFile, metaFile } = this.fileOf(conversationId, absPath);
    if (fs.existsSync(metaFile)) return false; // 已有快照（含跳过/新建标记）——首见已发生
    let existed = false;
    let skipped: SnapshotSkipReason | undefined;
    let content: string | undefined;
    try {
      const resolved = path.resolve(absPath);
      const st = fs.statSync(resolved);
      if (st.isFile()) {
        existed = true;
        if (this.maxBytes > 0 && st.size > this.maxBytes) {
          skipped = 'too-large';
        } else {
          const text = fs.readFileSync(resolved, 'utf-8');
          if (looksLikeText(text)) content = text;
          else skipped = 'not-text';
        }
      } // 目录/特殊文件 → 按不存在（新建语义）
    } catch {
      /* 首见时不存在（或不可读按不存在）——新建场景 */
    }
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    if (content !== undefined) fs.writeFileSync(contentFile, content, 'utf-8');
    fs.writeFileSync(metaFile, JSON.stringify({ existed, skipped, capturedAt: Date.now() }), 'utf-8');
    return true;
  }

  /** 读取快照（无 = undefined——首见未发生或已清理）。metaOnly = 只读 meta 不读
   *  内容文件（清单面用，cr-1822：文件编辑面板只要路径——逐条读全文是白付的 I/O） */
  get(conversationId: string, absPath: string, metaOnly = false): FileSnapshot | undefined {
    const { contentFile, metaFile } = this.fileOf(conversationId, absPath);
    let meta: { existed?: boolean; skipped?: string; capturedAt?: number };
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) as { existed?: boolean; skipped?: string; capturedAt?: number };
    } catch {
      return undefined;
    }
    const existed = meta.existed === true;
    const skipped: SnapshotSkipReason | undefined =
      meta.skipped === 'too-large' || meta.skipped === 'not-text' ? meta.skipped : undefined;
    let content: string | null = null;
    if (existed && skipped === undefined && !metaOnly) {
      try {
        content = fs.readFileSync(contentFile, 'utf-8');
      } catch {
        content = ''; // 快照内容丢失（外部清理半途）——保守空串
      }
    }
    return {
      conversationId,
      absPath: path.resolve(absPath),
      content,
      skipped,
      capturedAt: typeof meta.capturedAt === 'number' ? meta.capturedAt : 0,
      snapshotFile: contentFile,
    };
  }

  /** 会话的全部快照清单（目录缺失 = 空数组；meta 损坏条目跳过）。metaOnly 透传
   *  get——返回项 content 恒 null（该形态只保证路径 / 时刻，不代表无内容快照） */
  list(conversationId: string, metaOnly = false): FileSnapshot[] {
    const dir = path.join(this.root, encodeKey(conversationId));
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out: FileSnapshot[] = [];
    for (const name of entries) {
      if (!name.endsWith('.meta.json')) continue;
      const encoded = name.slice(0, -'.meta.json'.length);
      let absPath: string;
      try {
        absPath = decodeURIComponent(encoded);
      } catch {
        continue;
      }
      const snap = this.get(conversationId, absPath, metaOnly);
      if (snap) out.push(snap);
    }
    return out.sort((a, b) => a.absPath.localeCompare(b.absPath));
  }

  /**
   * 读文件当前磁盘内容（cr-1653 下沉：前端「磁盘终版 + 逆向回推初版」
   * 重建的数据源 + 版本拒绝引导的兜底读——此前壳内服务与宿主 face-ops
   * 各持一份同构复制）。准入与本库同款：普通文件、≤ maxBytes、文本嗅探。
   * 不存在/不可读/超限/二进制 = null。
   */
  readCurrent(absPath: string): string | null {
    try {
      const resolved = path.resolve(absPath);
      const st = fs.statSync(resolved);
      if (!st.isFile()) return null;
      if (this.max > 0 && st.size > this.max) return null;
      const text = fs.readFileSync(resolved, 'utf-8');
      return looksLikeText(text) ? text : null;
    } catch {
      return null;
    }
  }

  /**
   * 按时间 GC（cr-1655）：会话目录的最新 meta.capturedAt 超过 maxAgeDays 天
   * → 整目录删（会话内快照同时刻差不了多少，按会话整删最干净）。
   * maxAgeDays <= 0 = 关闭。
   * 返回 { scanned, pruned }——scanned = 扫过的会话目录数（含无 meta 的空
   * 目录，它们按超龄处理），pruned = 实际删除数。
   *
   * 归属：删除级联已在宿主（cr-1208 跨进程不可达裁决），GC 同住宿主。
   *
   * cr-1772 改异步分片：此前同步全扫——本机 397 会话目录 / 17k meta 逐文件
   * read+parse，在宿主事件循环上实测冻结 9.6s（启动 + 每小时一轮，期间 RPC
   * 全体排队）。两处收口：
   *   · 目录 mtime 预判：ensure 建快照必在会话目录新建文件（目录项变更即
   *     动目录 mtime；meta 首见后绝不二写），目录 mtime ≥ cutoff ⇒ 目录内
   *     必有窗口内快照 ⇒ 整目录保留、零文件读——新鲜目录是绝大多数，只有
   *     候选超龄目录才读 meta。误判方向保守：目录被外部动过而内容全旧 =
   *     多留一轮，不丢快照；
   *   · 读 meta 按时间片让出、删目录走异步 rm——宿主不再整段独占。
   */
  async gc(maxAgeDays: number): Promise<{ scanned: number; pruned: number }> {
    const out = { scanned: 0, pruned: 0 };
    if (!(maxAgeDays > 0)) return out;
    const cutoff = Date.now() - maxAgeDays * 86400_000;
    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(this.root, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      out.scanned += 1;
      const dir = path.join(this.root, d.name);
      let newest = 0;
      let sliceAt = Date.now();
      try {
        if (fs.statSync(dir).mtimeMs >= cutoff) continue;
        for (const name of fs.readdirSync(dir)) {
          if (!name.endsWith('.meta.json')) continue;
          try {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as { capturedAt?: unknown };
            if (typeof meta.capturedAt === 'number' && meta.capturedAt > newest) newest = meta.capturedAt;
          } catch { /* 损坏 meta 不计龄——目录里若有其他新鲜 meta 仍保留 */ }
          if (Date.now() - sliceAt > GC_SLICE_MS) {
            await new Promise<void>((r) => setImmediate(r));
            sliceAt = Date.now();
          }
        }
      } catch {
        continue; // 目录不可读——留给下轮
      }
      if (newest >= cutoff) continue;
      try {
        await fs.promises.rm(dir, { recursive: true, force: true });
        out.pruned += 1;
      } catch { /* 删除失败（占用/竞态）——留给下轮 */ }
    }
    return out;
  }

  /**
   * 删除会话全部快照（会话删除级联用；返回清理目录数——目录不存在 = 0，
   * 不虚报：调用方据 >0 打日志，虚报会刷噪音）。
   */


  dropConversation(conversationId: string): number {
    if (!conversationId) return 0;
    const dir = path.join(this.root, encodeKey(conversationId));
    if (!fs.existsSync(dir)) return 0;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return 1;
    } catch {
      return 0;
    }
  }
}