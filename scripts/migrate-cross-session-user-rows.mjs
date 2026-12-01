// ============================================================
// migrate-cross-session-user-rows.mjs —— cr-1484 存量迁移（幂等）：
// user 域孤儿投递行补写 sender 域出站行。
//
// 病灶：cr-1344 退役了 agent→user 出站行，跨会话发起（quant~quant 定时
// 作业向 user mid-run 通报一类）的投递行只落 user 域——sender 域缺席 =
// 目标桶 LLM 回放（historyMessagesFor 单域读 agent 域）对这条消息永久
// 失明，下一轮回复丢失上文。
//
// 判据（补写哪些行）：user 域 agent 行（agent_id=sender、delivered=true、
// 无 run 键——msg3 型）且同键行不在 sender 域（requestId 幂等门会跳过
// 已在场的）。带 run 键的 postReply 终稿行不迁——sender 域已有同键
// settle 终稿行（LLM 回放不缺）。行体保留原文与 requestId（同键去重锚
// ——foldUserReplay 两遍收集 user 域行胜，UI 不双显）。
//
// 用法：node scripts/migrate-cross-session-user-rows.mjs <dataRoot> [--dry]
// 幂等：重跑零新增（deliver 的 requestId 准入短路）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = process.argv[2];
const dry = process.argv.includes('--dry');
if (root === undefined || root === '') {
  console.error('用法：node scripts/migrate-cross-session-user-rows.mjs <dataRoot> [--dry]');
  process.exit(1);
}

/** user 域账本里逐行读（messages.jsonl；坏行跳过不迁移） */
function readRows(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf-8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try { out.push(JSON.parse(line)); } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** sender 域已有行键集（requestId——幂等判据） */
function knownKeys(file) {
  const keys = new Set();
  for (const r of readRows(file)) {
    if (typeof r.requestId === 'string' && r.requestId !== '') keys.add(r.requestId);
  }
  return keys;
}

const userSessions = path.join(root, 'agents', 'user', 'sessions');
let convs = [];
try { convs = fs.readdirSync(userSessions, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch {
  console.log('无 user 域会话目录——零迁移');
  process.exit(0);
}

let migrated = 0;
let skipped = 0;
for (const conv of convs) {
  // cr-1485 统一契约：键形不再限制（pair 键 a~user 与 singles uuid 桶同判——
  // 投递行是「发送方域出站行 + 接收方域入站行」双写，uuid 桶的 singles
  // 对话同款）。判据只按行面：agent 行 + delivered:true + 无 run 键
  //（postReply 终稿带 run，sender 域已有同键 settle 行，不入）+ sender 域
  // 同 requestId 缺席 → 补写。timer 直投的机制信是 context 行、user 域
  // 无 t- 前缀行（timer 唤醒目标是 agent），天然不在候选。
  const userFile = path.join(userSessions, conv, 'messages.jsonl');
  for (const r of readRows(userFile)) {
    // msg3 型判定：agent 行 + sender 归属（agent_id 非空非 user）+ 投递标记
    // + 无 run 键（postReply 终稿带 run——sender 域已有同键 settle 行不迁）
    if (r.type !== 'message' && r.role !== 'agent') continue;
    if (typeof r.agent_id !== 'string' || r.agent_id === '' || r.agent_id === 'user') continue;
    if (r.delivered !== true) continue;
    if (typeof r.run === 'string' && r.run !== '') continue;
    // timer 直投机制信（req 前缀 t-，timers-row 经 po.dispatch 直投——不经
    // deliver 落账面，无「发送方域出站行」语义；cr-1438 另有委托账记账）
    if (typeof r.requestId === 'string' && r.requestId.startsWith('t-')) continue;
    const sender = r.agent_id;
    const senderFile = path.join(root, 'agents', sender, 'sessions', conv, 'messages.jsonl');
    if (knownKeys(senderFile).has(r.requestId)) { skipped++; continue; }
    const line = JSON.stringify({
      role: 'agent',
      content: r.content,
      agent_id: sender,
      requestId: r.requestId,
      uuid: r.uuid ?? conv,
      delivered: true,
      type: 'message',
      message_id: r.message_id ?? r.requestId,
      timestamp: r.timestamp,
      seq: undefined,
    }) + '\n';
    if (dry) { console.log('[dry] ' + senderFile + ' <- ' + r.requestId); continue; }
    fs.mkdirSync(path.dirname(senderFile), { recursive: true });
    // 头行守卫：目标文件缺席/空时先补头行（participants/kind 从 user 域头行取）
    let needHeader = true;
    try { needHeader = fs.statSync(senderFile).size === 0; } catch { /* 缺席 = 需建 */ }
    if (needHeader) {
      const srcHeader = readRows(userFile).find((h) => h.type === 'session-header');
      const header = srcHeader
        ? { ...srcHeader, participants: [sender], kind: 'agent' }
        : { type: 'session-header', version: 2, createdAt: new Date().toISOString(), participants: [sender], kind: 'agent' };
      fs.appendFileSync(senderFile, JSON.stringify(header) + '\n');
    }
    fs.appendFileSync(senderFile, line);
    migrated++;
  }
}
console.log('迁移完成：' + migrated + ' 行补写（跳过已在场 ' + skipped + '）' + (dry ? '——dry run 未写盘' : ''));