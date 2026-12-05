// ============================================================
// cursor.ts —— 游标持久化（cr-1607 B7「断点续拉」的落盘面）
//
// 为什么游标必须落盘：事件源是拉取式，进程重启后 provider 从哪继续只有游标知道。
// 丢游标 = 从头拉（行侧按 msgId 幂等去重能吸收，但会重放整页历史事件、噪音与
// 判定次数都不可控）；游标写穿盘面 = 重启即续拉（§六 B7「游标跨重启不丢」）。
//
// 落盘形态与配对表 / 任务账同策略：单 JSON、tmp + rename 原子写、坏文件 = 空表
// （告警不阻断通道启动——游标坏了最坏是重拉，不该因此让事件源不工作）。
// 键 = provider id：同一文件可托多个事件源（多仓 / 多 CI），互不覆盖。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CursorStore } from './types.ts';

const FILE_VERSION = 1;

interface CursorEntry {
  cursor: string;
  updatedAt: number;
}

interface CursorFile {
  version: number;
  /** 键 = provider id；条目可为缺（未拉过的源）——读面用可选链 */
  cursors: Record<string, CursorEntry | undefined>;
}

/**
 * 文件游标存储（宿主数据根——与配对表同层，如
 * `<dataRoot>/meta/inbound-eventsource-cursors.json`）。
 *
 * 写穿：`set` 即落盘（tmp + rename）——频率由拉取周期决定（缺省 30s / 次），
 * 换来的是「游标已推进」与「事件已投递」之间没有第二层内存窗口。
 */
export function createFileCursorStore(file: string, log?: (line: string) => void): CursorStore {
  let loaded: CursorFile | null = null;

  const empty = (): CursorFile => ({ version: FILE_VERSION, cursors: {} });

  const load = (): CursorFile => {
    if (loaded !== null) return loaded;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('载荷非对象');
      const cursorsRaw = (raw as Record<string, unknown>).cursors;
      const out = empty();
      if (cursorsRaw !== null && typeof cursorsRaw === 'object' && !Array.isArray(cursorsRaw)) {
        for (const [key, value] of Object.entries(cursorsRaw as Record<string, unknown>)) {
          if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
          const entry = value as Record<string, unknown>;
          if (typeof entry.cursor !== 'string' || entry.cursor === '') continue;
          out.cursors[key] = {
            cursor: entry.cursor,
            updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
          };
        }
      }
      loaded = out;
    } catch (err: unknown) {
      // 首次（ENOENT）静默；坏文件告警并按空表重建（不阻断通道启动）
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        log?.('游标文件不可读（按空表重建，本轮将重拉）：' + file + '——' + (err instanceof Error ? err.message : String(err)));
      }
      loaded = empty();
    }
    return loaded;
  };

  const write = (state: CursorFile): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file); // tmp + rename：读者永不见半截文件
  };

  return {
    get(key: string): string | undefined {
      return load().cursors[key]?.cursor;
    },
    set(key: string, cursor: string): void {
      const state = load();
      state.cursors[key] = { cursor, updatedAt: Date.now() };
      write(state);
    },
    flush(): void {
      // 写穿存储：set 已落盘，此处无未落盘状态
    },
  };
}

/** 内存游标存储（单测 / 嵌入方自有持久化时的替换面；不落盘） */
export interface MemoryCursorStore extends CursorStore {
  /** 当前全部游标（断言面：跨实例「重启」即把它交给新实例） */
  snapshot(): Record<string, string>;
}

export function createMemoryCursorStore(initial: Record<string, string> = {}): MemoryCursorStore {
  const cursors = new Map<string, string>(Object.entries(initial));
  return {
    get(key: string): string | undefined {
      return cursors.get(key);
    },
    set(key: string, cursor: string): void {
      cursors.set(key, cursor);
    },
    snapshot(): Record<string, string> {
      return Object.fromEntries(cursors);
    },
  };
}
