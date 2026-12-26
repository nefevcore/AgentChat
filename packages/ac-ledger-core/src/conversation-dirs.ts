// ============================================================
// conversation-dirs.ts —— 某会话在数据根内的全部账本目录（cr-1890 认重定向表；
// cr-2035 自 ac-ledger manage.ts 下沉并源）
//
// 两处消费同一枚举：宿主侧读面 / 管理面（ac-ledger view / fold / fingerprint …
// 经 ac-ledger re-export）与判定者读面（ac-inbound-row history——只认处理账
// 真身，redirect:'session'）。此前判定者读面自写一份 agent 域扫描 + 重定向表
// 读，越界判据与目录类型判定各有一套——并源后同一口径。
//
// 不在并源范围的近似物：壳 LedgerService.resolveDir（cr-1437）是**写路径**单目录
// 解析——表值 ?? 布局根/<uuid>，不查存在性、不做越界检查（写者不需要「已存在
// 的目录全集」）；它只与本枚举共用重定向表读面（redirect.ts，cr-1890 已并源）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionRedirectOf } from './redirect.ts';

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
 *  agent 域名不同轴；发言行 agent_id 才是归属正源，投影不依赖域名）。
 *  会话键非法（禁路径分隔 / ..）fail-loud 抛错——读面需要空数组语义的调用方自接 try/catch。 */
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
