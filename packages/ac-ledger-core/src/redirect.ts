// ============================================================
// redirect.ts —— 会话重定向表读面（cr-1437 寻址契约的跨进程单源；cr-1890 并源）
//
// meta/session-redirects.json：宿主通道行写（如 reception 真身），各进程只读——
// 表只增不改。条目 = { session: 数据根相对目录, delegation: 数据根相对目录 }：
//   · session    = 该会话的处理账真身（判定者的 run 轨迹——壳 LedgerService
//                  resolveDir('session') 与 WebUI 会话视图同此一卷）
//   · delegation  = 通道端通信账（入站用户消息 + 出向回执——WebUI 入站气泡源）
// 本文件是三处读面的并源点（壳 LedgerService / 宿主 conversationDirs /
// 判定者读面 history）：轻缓存 = 载入时刻 mtime 键，mtime 前进即重读（表增长
// 立即可见）；缺席 / 损坏 = 空表（fail-soft 回退布局根——缺席的后果由通道行
// 启动一致性校验兜底，读面不 fail）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 重定向条目（绝对目录——数据根相对值已 resolve；缺席的视角不出现） */
export interface SessionRedirectDirs {
  session?: string;
  delegation?: string;
}

export type SessionRedirectTable = Map<string, SessionRedirectDirs>;

/** 表文件位置（数据根相对——跨进程同一路径） */
export function sessionRedirectsFile(dataRoot: string): string {
  return path.join(dataRoot, 'meta', 'session-redirects.json');
}

const cache = new Map<string, { mtimeMs: number; table: SessionRedirectTable }>();

/**
 * 全表读面（绝对目录）：按数据根缓存，键 = 表文件 mtime——mtime 前进重读，
 * 否则直吐缓存；文件缺席时每次重读（缺席 = 空表，stat 失败无键可缓存——
 * 表文件新建后 mtime 必然前进）。缓存条目有界（测试多根场景防无界增长）。
 */
export function sessionRedirectTable(dataRoot: string): SessionRedirectTable {
  const file = sessionRedirectsFile(dataRoot);
  // -1 = 表文件缺席：与缓存的「缺席」同态才可直吐；缓存的是在场面（mtime ≥ 0）
  // 而现在缺席 = 表被删 → 重读（空表）
  let mtimeMs = -1;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch { /* 缺席 = 空表 */ }
  const hit = cache.get(dataRoot);
  if (hit !== undefined && ((mtimeMs === -1 && hit.mtimeMs === -1) || (mtimeMs >= 0 && mtimeMs <= hit.mtimeMs))) return hit.table;
  const out: SessionRedirectTable = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [uuid, v] of Object.entries(raw as Record<string, unknown>)) {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) continue;
        const rec: SessionRedirectDirs = {};
        const s = (v as Record<string, unknown>).session;
        const d = (v as Record<string, unknown>).delegation;
        if (typeof s === 'string' && s !== '') rec.session = path.resolve(dataRoot, s);
        if (typeof d === 'string' && d !== '') rec.delegation = path.resolve(dataRoot, d);
        out.set(uuid, rec);
      }
    }
  } catch { /* 损坏 = 空表（fail-soft：回退布局根） */ }
  if (cache.size > 64 && !cache.has(dataRoot)) cache.delete(cache.keys().next().value as string);
  cache.set(dataRoot, { mtimeMs, table: out });
  return out;
}

/** 单会话条目（无条目 / 表缺席 = undefined） */
export function sessionRedirectOf(dataRoot: string, conversationId: string): SessionRedirectDirs | undefined {
  return sessionRedirectTable(dataRoot).get(conversationId);
}
