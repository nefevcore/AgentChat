// ============================================================
// user.ts —— user 会话域词汇壳（cr-1245 B1：类型与路径词迁 ac-ledger-core user-core.ts；fs 读面 readUserMetaObject/readSessionTitle 本文件保留）
// ============================================================
export { userSessionDir, metaSessionsDir, userMetaFile, isSingleSessionId, type UserReplayRow } from 'ac-ledger-core/src/user-core.ts';
import { userMetaFile } from 'ac-ledger-core/src/user-core.ts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { workspaceOf, type WorkspaceRegistration } from 'ac-core-utils';
import { conversationDirs } from './manage.ts';
import { readLedgerHeader } from './reader.ts';

/**
 * 会话各 agent 域的账本头名册（cr-1534「用户会话」判据的账本面）。uuid 键
 * 三态同形（用户 singles / 子 Agent 任务 / Agent 间任务——cr-1366），键形
 * 分不出谁在会话里；参与者由壳在首次落账时写进头行（ledgerKindOf 同源，
 * cr-1377「对端身份归 participants」）。只读首行（readLedgerHeader）；user 收信
 * 镜像域不计（cr-1344——它是投递镜像不是参与名册：agent⇄agent 任务会话的
 * 终稿转投用户时 user 域也会落该 uuid，计入即把任务会话判成用户会话）。
 * 无账本 = null（meta 先行的空会话——调用方按来由回落）。
 */
export function sessionRostersOf(dataRoot: string, conversationId: string): Array<{ domain: string; participants: string[] }> | null {
  const out: Array<{ domain: string; participants: string[] }> = [];
  for (const dir of conversationDirs(dataRoot, conversationId, { includeJournalOnly: true })) {
    const domain = path.basename(path.dirname(path.dirname(dir)));
    if (domain === 'user') continue;
    const header = readLedgerHeader(dir);
    if (header !== null) out.push({ domain, participants: header.participants });
  }
  return out.length === 0 ? null : out;
}

/** 会话是否有用户参与（任一 agent 域账本头名册含 'user'）；无账本 = null。 */
export function sessionHasUser(dataRoot: string, conversationId: string): boolean | null {
  const rosters = sessionRostersOf(dataRoot, conversationId);
  return rosters === null ? null : rosters.some((r) => r.participants.includes('user'));
}

/**
 * 独立会话元数据读取（meta/sessions/<uuid>.json 单源——cr-998 起 viewer
 * 旧位置兼容窗退役，数据根已一次性迁移归零）。缺席/损坏/非法路径组件
 * = null。读面单源：singles 行 / workspace 面 / 壳侧垫片共用（防四处
 * 各写一份 fallback 走散）。
 */
export function readUserMetaObject(dataRoot: string, uuid: string): Record<string, unknown> | null {
  if (uuid.length === 0 || /[/\\]/.test(uuid) || uuid === '.' || uuid === '..') return null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(userMetaFile(dataRoot, uuid), 'utf-8'));
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  } catch { /* 缺席/损坏 = null */ }
  return null;
}

/**
 * 会话标题读取（meta/sessions 由宿主 singles 行单写——本函数只读）。
 * 壳侧命名行据此跳过已命名会话（壳 idle-exit/restart 频繁，重算标题是
 * 纯浪费），宿主派生面亦据此判定「已有标题」——路径与字段口径单源（cr-672）。
 */
export function readSessionTitle(dataRoot: string, uuid: string): string | undefined {
  const raw = readUserMetaObject(dataRoot, uuid);
  if (raw === null) return undefined;
  const title = raw.title;
  return typeof title === 'string' && title.trim() !== '' ? title : undefined;
}

/**
 * 会话挂载工作区 → 登记条目（cr-1803 设置分层工作区层的纯读面）：meta/sessions/
 * <uuid>.json 的 workspaceId → meta/workspaces.json 条目。未挂载 / 未登记 /
 * 非法路径组件 = undefined（设置链上 = 该层空，消费方零分支）。
 */
export function conversationWorkspaceOf(dataRoot: string, uuid: string): WorkspaceRegistration | undefined {
  const raw = readUserMetaObject(dataRoot, uuid);
  const wsId = raw?.workspaceId;
  return typeof wsId === 'string' && wsId !== '' ? workspaceOf(dataRoot, wsId) : undefined;
}

/**
 * 会话挂载工作区 → 工作区设置层单元原值（settings.<unit>；cr-1803）。
 * 未挂载 / 未登记 / 无该单元 = undefined。
 */
export function conversationWorkspaceUnitOf(dataRoot: string, uuid: string, unit: string): unknown {
  return conversationWorkspaceOf(dataRoot, uuid)?.settings?.[unit];
}

