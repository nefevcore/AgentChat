// ============================================================
// manage.ts —— 会话账本的管理面改写（cr-566）
//
// 与 append 主链分工：writer 串行队列只追加尾部新行；这里是「按 message_id
// 定位 → 原子重写整个 messages.jsonl」——服务 UI 的显式裁断（删消息 / 行内
// 编辑截断 / 会话分支拷贝）。
//
// 物理布局（D4 端点轴）：
//   agents/<agentId>/sessions/<conversationId>/messages.jsonl  agent 域账本
// 一次用户动作对「该会话的全部账本」生效（否则对端仍记得被删的行）。
// cr-998：viewer 域枚举退役（存量投影树纯派生物可整删；管理面动作
// 只落 agent 域）。
//
// 竞态边界：在途 run 的追加只落尾部新行，重写窗口内到达的行会随重写丢失——
// 管理面动作本就是用户显式裁断（主线 truncateAfter 同语义），不做锁。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionRedirectOf } from 'ac-ledger-core';

const MESSAGES_FILE = 'messages.jsonl';

/** 目录解析档（cr-1890）：'all' = 重定向表两视角都在场（缺省——读面/指纹/管理面
 *  对「该会话的全部账本」生效）；'session' = 只认处理账真身（LLM 回放口径——
 *  壳回放只读 session 卷，通道通信账不是模型侧事实源，计入即双计）。 */
export type ConversationDirsOptions = { includeJournalOnly?: boolean; redirect?: 'all' | 'session' };

/** 某会话在数据根内的全部账本目录（存在的才算；agent 侧按 agents/<agentId>/sessions/<id> 扫描
 *  + 重定向表命中时并入真身：session 卷〔处理账——run 轨迹〕在前、delegation 卷
 *  〔通道通信账——入站消息 / 出向回执〕在后；cr-1437 寻址契约，cr-1890 起宿主
 *  读面认表——此前 WebUI 对 reception 判定会话只见 user 域回信行）。
 *  includeJournalOnly = 连仅存 journal（messages.jsonl 缺席）的域也带出——
 *  cr-698 steps 盲区投影的消费形态（崩溃孤儿 run 只有 journal 步行）；
 *  管理面（删行/截断/分支）维持缺省 messages 档——无行可改。
 *  重定向域的域名由目录推导为 'reception'（domainOfDir——与 agents/<id> 的
 *  agent 域名不同轴；发言行 agent_id 才是归属正源，投影不依赖域名）。 */
export function conversationDirs(dataRoot: string, conversationId: string, opts?: ConversationDirsOptions): string[] {
  if (!isSafeId(conversationId)) throw new Error('conversationId "' + conversationId + '" 非法（禁路径分隔 / ..）');
  const out: string[] = [];
  const journalOnly = opts?.includeJournalOnly === true;
  const has = (dir: string): boolean => journalOnly
    ? fs.existsSync(dir)
    : fs.existsSync(path.join(dir, MESSAGES_FILE));
  const root = path.resolve(dataRoot);
  const inside = (dir: string): boolean => {
    const rel = path.relative(root, dir);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const redirect = sessionRedirectOf(dataRoot, conversationId);
  if (redirect?.session !== undefined && inside(redirect.session) && has(redirect.session)) out.push(redirect.session);
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true }); } catch { /* 无 agents 域 */ }
  for (const a of agents) {
    if (!a.isDirectory()) continue;
    const dir = path.join(dataRoot, 'agents', a.name, 'sessions', conversationId);
    if (has(dir) && !out.includes(dir)) out.push(dir);
  }
  if ((opts?.redirect ?? 'all') === 'all' && redirect?.delegation !== undefined && inside(redirect.delegation) && has(redirect.delegation) && !out.includes(redirect.delegation)) {
    out.push(redirect.delegation);
  }
  return out;
}

function isSafeId(id: string): boolean {
  return id !== '' && !id.includes('/') && !id.includes('\\') && !id.includes('..');
}

/** 一行 JSON 的解析（坏行原样保留——不静默丢用户数据） */
type Row = Record<string, unknown>;
interface Line { raw: string; row: Row | null }

function readLines(dir: string): Line[] {
  let text: string;
  try { text = fs.readFileSync(path.join(dir, MESSAGES_FILE), 'utf-8'); } catch { return []; }
  const out: Line[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    let row: Row | null = null;
    try { const parsed: unknown = JSON.parse(raw); if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) row = parsed as Row; } catch { /* 坏行保留 */ }
    out.push({ raw, row });
  }
  return out;
}

function writeLines(dir: string, lines: Line[]): void {
  const file = path.join(dir, MESSAGES_FILE);
  if (lines.length === 0) { fs.rmSync(file, { force: true }); return; }
  const body = lines.map((l) => l.raw).join('\n') + '\n';
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, body, 'utf-8');
  fs.renameSync(tmp, file);
}

/** 行是否命中给定 id（message_id 优先；兼容 requestId —— 前端 persistedMsgId 两种都可能是） */
function hits(line: Line, messageId: string): boolean {
  if (line.row === null) return false;
  return line.row.message_id === messageId || line.row.requestId === messageId;
}

const isHeader = (line: Line): boolean => line.row?.type === 'session-header';

/** 截断：删掉命中行及其后全部行（表头保留）；返回删除行数（0 = 未命中） */
export function truncateConversation(dir: string, messageId: string): number {
  const lines = readLines(dir);
  const at = lines.findIndex((l) => hits(l, messageId));
  if (at < 0) return 0;
  const kept = lines.slice(0, at);
  const headers = kept.filter(isHeader);
  const rows = kept.filter((l) => !isHeader(l));
  const removed = lines.length - kept.length;
  writeLines(dir, [...headers, ...rows]);
  return removed;
}

/** 单行删除（表头与其余行保留）；返回删除行数 */
export function deleteConversationRow(dir: string, messageId: string): number {
  const lines = readLines(dir);
  const kept = lines.filter((l) => !hits(l, messageId));
  const removed = lines.length - kept.length;
  if (removed > 0) writeLines(dir, kept);
  return removed;
}

/**
 * 分支拷贝：复制表头 + 锚点行（含）之前的全部行到新会话目录。
 * anchor 缺省/空 = 到最新一条（全量复制）；锚点未命中 → 抛错（不静默全量复制）。
 * 返回复制的消息行数（不含表头）。
 */
export function forkConversation(fromDir: string, toDir: string, anchorMessageId?: string): number {
  const lines = readLines(fromDir);
  const headers = lines.filter(isHeader);
  const rows = lines.filter((l) => !isHeader(l));
  let picked = rows;
  if (anchorMessageId !== undefined && anchorMessageId !== '') {
    const at = rows.findIndex((l) => hits(l, anchorMessageId));
    if (at < 0) throw new Error('锚点消息未命中：' + anchorMessageId);
    picked = rows.slice(0, at + 1);
  }
  fs.mkdirSync(toDir, { recursive: true });
  writeLines(toDir, [...headers, ...picked]);
  return picked.length;
}
