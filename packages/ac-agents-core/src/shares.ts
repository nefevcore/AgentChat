// ============================================================
// ac-agents-core/src/shares.ts —— 文件共享授予纯库（cr-1654）
//
// Agent 可把自己工作区内的文件/目录以 rw 共享给其他 Agent（用户裁决：
// 自授——共享个人工作区的文件与在个人工作区写文件同权，只是让其他
// Agent 可访问）。多 Agent 协作改同一交付目录的前提：成员的沙箱允许
// 根必须覆盖该路径，否则「同一文件」永远不是同一物理文件。
//
// 四边界（缺一即越权通道）：
//   1. 只能分享自己能碰的：目标须落在申请者当前允许根内（confused
//      deputy 防线——A 把自己碰不到的路径「授予」B）；
//   2. 不可转授：来源为共享的路径不能再共享（授权扩散）；
//   3. deny 恒优先：黑名单由调用方注入（本库零 sandbox 依赖）——申请侧
//      与成员侧都照常过 deny 表；
//   4. 登记恒禁 fs 直写：**/shares.json 在 ac-sandbox-core AUTHZ_FILE_
//      PATTERNS（不随 dev 解锁，cr-1217 同款），唯一写口 = share 工具。
//
// 存储：<dataRoot>/agents/<owner>/shares.json（owner 视角单源，活壳单例
// = 天然单写者）。成员侧每 call 现算（扫 owners 的 shares 找 members
// 含自己的条目）——撤销即时生效。owners 数量级 = 本机 Agent 数（十位）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 单条共享登记 */
export interface ShareEntry {
  /** 共享目标（owner 侧绝对路径，realpath 归一） */
  path: string;
  /** 成员 Agent id 列表 */
  members: string[];
  /** 登记时刻（epoch ms） */
  createdAt: number;
}

/** shares.json 文档形状 */
export interface SharesDoc {
  version: 1;
  entries: ShareEntry[];
}

export type ShareError =
  | { kind: 'not-allowed' }       // 边界 1：目标不在申请者允许根内
  | { kind: 'denied' }            // 边界 3：目标命中黑名单
  | { kind: 're-share' }          // 边界 2：目标是他人共享给自己的（不可转授）
  | { kind: 'not-found' }         // unshare：条目不存在
  | { kind: 'bad-member' };       // 成员 id 非法

/** agentId 词法校验（路径组件拒绝） */
export function isValidAgentId(id: string): boolean {
  return id.length > 0 && !/[/\\]/.test(id) && id !== '.' && id !== '..' && !id.includes('~');
}

/** 登记文件路径：agents/<owner>/shares.json */
export function sharesFile(dataRoot: string, agentId: string): string {
  if (!isValidAgentId(agentId)) throw new Error(`agentId 含路径组件（${agentId}）——拒绝`);
  return path.join(dataRoot, 'agents', agentId, 'shares.json');
}

/** 路径归一（realpath；不存在 → resolve） */
function realOrResolve(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** 词法包含（win32 大小写不敏感——与沙箱 isPathUnder 同惯例；垫片自足） */
function isUnder(target: string, root: string): boolean {
  const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const t = fold(target);
  const r = fold(root);
  if (t === r) return true;
  return t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** 读 owner 的共享登记（缺席/损坏 = 空表——fail-open 读侧，写侧唯一工具口） */
export function readShares(dataRoot: string, agentId: string): SharesDoc {
  try {
    const parsed = JSON.parse(fs.readFileSync(sharesFile(dataRoot, agentId), 'utf-8')) as { entries?: unknown };
    if (Array.isArray(parsed.entries)) {
      return {
        version: 1,
        entries: (parsed.entries as unknown[]).filter((e): e is ShareEntry => e !== null && typeof e === 'object'
          && typeof (e as ShareEntry).path === 'string' && Array.isArray((e as ShareEntry).members)),
      };
    }
  } catch {
    /* 缺席 = 空 */
  }
  return { version: 1, entries: [] };
}

/** 写 owner 的共享登记（tmp + rename 原子写；唯一调用方 = share/unshare 工具） */
export function writeShares(dataRoot: string, agentId: string, doc: SharesDoc): void {
  const file = sharesFile(dataRoot, agentId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

/** 全部 owner 的 agentId（agents/ 下目录名） */
function listAgentIds(dataRoot: string): string[] {
  try {
    return fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** 成员侧：agentId 被授予的全部共享根（owner → path），每 call 现算 */
export function grantedSharesFor(dataRoot: string, agentId: string): Array<{ owner: string; path: string }> {
  const out: Array<{ owner: string; path: string }> = [];
  for (const owner of listAgentIds(dataRoot)) {
    if (owner === agentId) continue;
    for (const e of readShares(dataRoot, owner).entries) {
      if (e.members.includes(agentId)) out.push({ owner, path: e.path });
    }
  }
  return out;
}

/** 成员侧：某绝对路径是否落在授予给自己的共享根内（risk 自评 + 沙箱并根共用判据） */
export function isSharedTo(dataRoot: string, agentId: string | undefined, target: string): boolean {
  if (agentId === undefined) return false;
  const t = realOrResolve(target);
  return grantedSharesFor(dataRoot, agentId).some((g) => isUnder(t, g.path));
}

/**
 * share 校验（四边界在写前一次判齐；返回归一后的目标路径或错误）。
 * allowedRoots = 申请者当前沙箱允许根；isDenied = 调用方注入的黑名单判定
 * （本库零 sandbox 依赖——deny 词表归 ac-sandbox-core）。
 */
export function validateShare(
  dataRoot: string,
  ownerId: string,
  target: string,
  allowedRoots: string[],
  isDenied: (absPath: string) => boolean,
): { ok: true; path: string } | { ok: false; error: ShareError } {
  const p = realOrResolve(target);
  // 边界 3：deny 恒优先（凭据面不随共享放行）
  if (isDenied(p)) return { ok: false, error: { kind: 'denied' } };
  // 边界 2：不可转授——目标落在他人共享给自己的根内即拒
  if (grantedSharesFor(dataRoot, ownerId).some((g) => isUnder(p, g.path))) {
    return { ok: false, error: { kind: 're-share' } };
  }
  // 边界 1：只能分享自己能碰的
  const realRoots = allowedRoots.map((r) => realOrResolve(r));
  if (!realRoots.some((r) => isUnder(p, r))) return { ok: false, error: { kind: 'not-allowed' } };
  return { ok: true, path: p };
}

/** 登记/更新一条共享（同 path 已存在 = 合并成员） */
export function addShare(dataRoot: string, ownerId: string, target: string, members: string[]): ShareEntry {
  const doc = readShares(dataRoot, ownerId);
  let entry = doc.entries.find((e) => realOrResolve(e.path) === target);
  if (entry === undefined) {
    entry = { path: target, members: [], createdAt: Date.now() };
    doc.entries.push(entry);
  }
  for (const m of members) if (!entry.members.includes(m)) entry.members.push(m);
  writeShares(dataRoot, ownerId, doc);
  return entry;
}

/** 撤销：members 给定 = 只移这些成员（空/undefined = 整条删） */
export function removeShare(
  dataRoot: string,
  ownerId: string,
  target: string,
  members: string[] | undefined,
): { ok: true; removed: 'entry' | 'members' } | { ok: false; error: ShareError } {
  const doc = readShares(dataRoot, ownerId);
  const idx = doc.entries.findIndex((e) => realOrResolve(e.path) === realOrResolve(target));
  if (idx < 0) return { ok: false, error: { kind: 'not-found' } };
  if (members === undefined || members.length === 0) {
    doc.entries.splice(idx, 1);
    writeShares(dataRoot, ownerId, doc);
    return { ok: true, removed: 'entry' };
  }
  const entry = doc.entries[idx];
  entry.members = entry.members.filter((m) => !members.includes(m));
  if (entry.members.length === 0) doc.entries.splice(idx, 1);
  writeShares(dataRoot, ownerId, doc);
  return { ok: true, removed: 'members' };
}

