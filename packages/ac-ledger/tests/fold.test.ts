// ============================================================
// fold.test.ts —— fold 单源性质化测试（夹具全部手写盘上文件形态——
// 写面不经 writer 产 v1 行）
//
// ① v1 存量会话（settle 物化 + in-flight journal + subcalls 档案 +
//    注入/错误/机制行——盘上 v1 三文件直写）三方投影产出正确。
// ② v1/v2 等价：等价内容的 v2 单文件会话（step/* 相位族）三方投影
//    与 v1 深等（词汇升级零投影漂移）。
// ③ 读方配平：未闭合 run 投 partial、不回写。
// ④ 前缀稳定：增量追加后旧投影 = 新投影前缀（fold(全量) ≡ 前缀+追加）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sessionDir } from '../src/index.ts';
import { assembleSessionView } from '../src/view.ts';
import { foldLlmReplay, foldSession, foldUserReplay, foldViewRecords, isCompactionRun } from '../src/fold.ts';
import { splitHeader, migrateSessionForm } from 'ac-ledger-core/src/session-chain.ts';
import { domainFactsOf } from 'ac-ledger-core/src/events-core.ts';
import { readLedger, readJournal, readSubcalls } from '../src/reader.ts';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-fold-'));
afterEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });

const UUID = 'conv-fold';
const AGENT = 'alpha';

/** v1 富形态会话（盘上直写）：两轮 settle（含 subcall/注入）+ 一轮
 *  in-flight journal + 错误收束行 + 机制通知（context+event 词形） */
function seedV1(): void {
  const dir = sessionDir(ROOT, AGENT, UUID);
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  // messages：v1 头行 + 入站/终稿/物化段行/注入行/错误/机制/存量 restarted
  const msgRows: Array<Record<string, unknown>> = [
    { type: 'session-header', version: 1, createdAt: '2026-11-09T10:00:00.000Z', participants: [AGENT, 'user'], kind: 'user' },
    { role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 1 },
    // run-1：物化段行（含工具调用）+ 注入行 + 段行
    { role: 'agent', content: '', agent_id: AGENT, run: 'run-1', source: 'segment', steps: [{ content: '先查', reasoning: '想一下', ts: 1, toolCalls: [{ id: 'tc1', name: 'run_code', arguments: '{}', result: { ok: true, output: 'sub' } }] }], message_id: 'seg-run-1-0', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
    { role: 'agent', content: '插一句', agent_id: AGENT, run: 'run-1', source: 'inject', requestId: 'steer-1', message_id: 'inj-1', timestamp: Date.parse('2026-11-09T10:00:11.000Z'), seq: 3 },
    { role: 'agent', content: '', agent_id: AGENT, run: 'run-1', source: 'segment', steps: [{ content: '答一', ts: 4 }], message_id: 'seg-run-1-2', timestamp: Date.parse('2026-11-09T10:00:12.000Z'), seq: 4 },
    { role: 'agent', content: '答一', agent_id: AGENT, requestId: 'a1', run: 'run-1', runMs: 1500, message_id: 'a1', timestamp: Date.parse('2026-11-09T10:00:13.000Z'), seq: 5 },
    { role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', message_id: 'q2', timestamp: Date.parse('2026-11-09T10:01:00.000Z'), seq: 6 },
    // run-2：error 收束（红条——段行 + 空终稿 + 错误行）
    { role: 'agent', content: '', agent_id: AGENT, run: 'run-2', source: 'segment', steps: [{ content: '半途', ts: 5 }], message_id: 'seg-run-2-0', timestamp: Date.parse('2026-11-09T10:01:10.000Z'), seq: 7 },
    { role: 'agent', content: '', agent_id: AGENT, requestId: 'a2', run: 'run-2', message_id: 'a2', timestamp: Date.parse('2026-11-09T10:01:11.000Z'), seq: 8 },
    { role: 'context', source: 'error', content: '工具炸了', agent_id: AGENT, run: 'run-2', message_id: 'e2', timestamp: Date.parse('2026-11-09T10:01:11.500Z'), seq: 9 },
    // 机制通知（context+event ×2——盘上机制通知恒为 context+event 词形）
    { role: 'context', source: 'event', content: '[会话设置] 已重启', agent_id: AGENT, message_id: 'ev1', timestamp: Date.parse('2026-11-09T10:01:59.000Z'), seq: 10 },
    { role: 'context', source: 'event', content: '已重启通知（归一后形态）', agent_id: AGENT, requestId: 'restarted-x1', uuid: UUID, type: 'context', message_id: 'rx1', timestamp: Date.parse('2026-11-09T10:02:00.000Z'), seq: 11 },
  ];
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), msgRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  // journal：run-3 in-flight（未收束——配平面）+ run-1/run-2 settled 留档
  fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
    { type: 'journal-settled', run: 'run-1', finish: 'ok', seq: 12 },
    { type: 'journal-settled', run: 'run-2', finish: 'error', seq: 13 },
    { type: 'journal-step', run: 'run-3', step: 0, content: '进行中', ts: 6, seq: 14 },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
}

describe('fold im 档（IM 视图 = user 账本直读）', () => {
  const WUUID = 'conv-user-domain';
  // 1v1 终态：agent 域（入站 user 行 + settle 终稿 'final' + error + 机制 event
  // + 第三方缺标行 + 带 delivered 标的注入行）× user 域（桩落
  // 出站行 + 回信入站行——双向恒落）
  function seedPairWithUserDomain(): void {
    const pair = sessionDir(ROOT, AGENT, WUUID);
    const udir = sessionDir(ROOT, 'user', WUUID);
    fs.mkdirSync(path.join(pair, 'journal'), { recursive: true });
    fs.mkdirSync(udir, { recursive: true });
    fs.writeFileSync(path.join(pair, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-11-26T10:00:01.000Z'), seq: 1, delivered: true },
      { type: 'inject', run: 'run-1', content: '中途插话正文', requestId: 'steer-1', injectSource: 'steer', timestamp: Date.parse('2026-11-26T10:00:05.000Z'), seq: 2, delivered: true },
      { type: 'inject', run: 'run-1', content: '已收到用户回答正文', injectSource: 'durable-interaction', payload: { outcome: 'answered' }, timestamp: Date.parse('2026-11-26T10:00:07.000Z'), seq: 3, delivered: true },
      { type: 'message', role: 'agent', content: '答一', agent_id: AGENT, requestId: 'a1', run: 'run-1', runMs: 4200, message_id: 'a1', timestamp: Date.parse('2026-11-26T10:00:13.000Z'), seq: 4, delivered: 'final' },
      { type: 'run-end', run: 'run-1', finish: 'completed', origin: 'viewer', timestamp: Date.parse('2026-11-26T10:00:14.000Z'), seq: 5 },
      { type: 'message', role: 'agent', content: '第三方行', agent_id: AGENT, requestId: 'q3', message_id: 'q3', timestamp: Date.parse('2026-11-26T10:05:00.000Z'), seq: 6 },
      { role: 'context', source: 'error', content: '工具炸了', agent_id: AGENT, run: 'run-2', message_id: 'e2', timestamp: Date.parse('2026-11-26T10:06:11.500Z'), seq: 7, delivered: 'final' },
      { role: 'context', source: 'event', content: '[会话设置] 已重启', agent_id: AGENT, message_id: 'ev1', timestamp: Date.parse('2026-11-26T10:07:59.000Z'), seq: 8 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(udir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-11-26T10:00:01.000Z'), seq: 1, delivered: true },
      { type: 'message', role: 'agent', content: '答一', agent_id: AGENT, requestId: 'reply-q1', run: 'run-1', runMs: 4200, message_id: 'reply-q1', timestamp: Date.parse('2026-11-26T10:00:13.050Z'), seq: 2, delivered: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }

  it('im 档 = user 域发言行直投（出站 role:user / 入站 role:assistant + run 键）；agent 域行一概不进', () => {
    seedPairWithUserDomain();
    const rows = assembleSessionView(ROOT, WUUID, { view: 'im' });
    expect(rows).toEqual([
      { role: 'user', content: '问一', message_id: 'q1', timestamp: Date.parse('2026-11-26T10:00:01.000Z'), requestId: 'q1', seq: 1, delivered: true, turnId: 'q1' },
      { role: 'assistant', content: '答一', agent_id: AGENT, message_id: 'reply-q1', timestamp: Date.parse('2026-11-26T10:00:13.050Z'), requestId: 'reply-q1', run: 'run-1', runMs: 4200, seq: 2, delivered: true, turnId: 'run-1' },
    ]);
    // 轨迹档（chat）不受影响：agent 域终稿/机制 event/第三方行/注入卡/错误行全在
    const chat = assembleSessionView(ROOT, WUUID, {});
    for (const t of ['第三方行', '已重启', '中途插话正文', '已收到用户回答正文', '工具炸了']) {
      expect(chat.some((r) => r.content?.includes(t))).toBe(true);
    }
  });

  it('user 域账本缺席（存量会话无 user 域）→ im 档空视图（无回退——轨迹档照常）', () => {
    seedV1();
    expect(assembleSessionView(ROOT, UUID, { view: 'im' })).toEqual([]);
    expect(assembleSessionView(ROOT, UUID, {}).some((r) => r.content === '答一')).toBe(true);
  });

  it('群形态：user 域 gid 桶——user 出站行（含附件）+ 多成员发言入站行按时间序（group/history 同原语；run 键为原语通用透传——群写面实际不落）', () => {
    const gid = 'g-abc';
    const udir = sessionDir(ROOT, 'user', gid);
    fs.mkdirSync(udir, { recursive: true });
    fs.writeFileSync(path.join(udir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '大家好', agent_id: 'user', requestId: 'g-r1', message_id: 'g-r1', timestamp: Date.parse('2026-12-03T10:00:00.000Z'), seq: 1, delivered: true, attachments: [{ kind: 'image', ref: 'files/x/g.png', mime: 'image/png' }] },
      { type: 'message', role: 'agent', content: 'beta 说', agent_id: 'beta', requestId: 'g-r1b', run: 'run-b', runMs: 900, message_id: 'g-r1b', timestamp: Date.parse('2026-12-03T10:00:05.000Z'), seq: 2, delivered: true },
      { type: 'message', role: 'agent', content: 'gamma 说', agent_id: 'gamma', requestId: 'g-r2', message_id: 'g-r2', timestamp: Date.parse('2026-12-03T10:00:06.000Z'), seq: 3, delivered: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const rows = assembleSessionView(ROOT, gid, { view: 'im' });
    expect(rows.map((r) => [r.role, r.agent_id, r.content])).toEqual([
      ['user', undefined, '大家好'],
      ['assistant', 'beta', 'beta 说'],
      ['assistant', 'gamma', 'gamma 说'],
    ]);
    expect(rows[0]!.attachments).toEqual([{ kind: 'image', ref: 'files/x/g.png', mime: 'image/png' }]);
    expect(rows[1]).toMatchObject({ run: 'run-b', runMs: 900, turnId: 'run-b' });
    // 键词法闸沿用（conversationDirs）：非法键 fail-loud
    expect(() => assembleSessionView(ROOT, '../x', { view: 'im' })).toThrow(/非法/);
  });
});

describe('fold 单源（性质化）', () => {
  it('compaction 后 seq 空间倒挂——收束时刻后落账的行恒进回放（admin~user 现场形态）', () => {
    const uuid = 'conv-seq-inversion';
    const dir = sessionDir(ROOT, AGENT, uuid);
    fs.mkdirSync(dir, { recursive: true });
    // 现场：compaction 落 boundary=1323（大 seq 空间）→ 物理重写 → writer 重启小 seq（650+）
    const rows: Array<Record<string, unknown>> = [
      { type: 'session-header', version: 2, createdAt: '2026-11-17T08:00:00.000Z', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'compaction/start', run: 'comp-1', timestamp: Date.parse('2026-11-17T08:44:13.000Z'), seq: 1463 },
      { type: 'compaction/summary', run: 'comp-1', summary: '此前，概要。', timestamp: Date.parse('2026-11-17T08:44:13.000Z'), seq: 1464 },
      { type: 'compaction/end', run: 'comp-1', boundarySeq: 1323, timestamp: Date.parse('2026-11-17T08:44:13.000Z'), seq: 1465 },
      { type: 'run-end', run: 'comp-1', finish: 'completed', timestamp: Date.parse('2026-11-17T08:44:13.000Z'), seq: 1466 },
      // 重写后新会话内容（seq 倒挂区：650+ < 1323；落账时刻晚于 compaction）
      { type: 'message', role: 'agent', content: '晚上好', agent_id: 'user', requestId: 'q-late', message_id: 'q-late', timestamp: Date.parse('2026-11-18T14:18:38.000Z'), seq: 654 },
      { type: 'message', role: 'agent', content: '收到', agent_id: AGENT, requestId: 'r-late', message_id: 'r-late', timestamp: Date.parse('2026-11-18T14:19:00.000Z'), seq: 655 },
    ];
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm = foldLlmReplay(foldSession(ROOT, uuid), AGENT, ROOT, uuid);
    const texts = llm.map((m) => String(m.content));
    expect(llm[0]?.role).not.toBe('system'); // 事件摘要不当头（V3 行单源）
    expect(texts.some((t) => t.includes('晚上好'))).toBe(true); // 判据：seq 倒挂区（≤ boundarySeq）的行仍须进回放
    expect(texts.some((t) => t.includes('收到'))).toBe(true);
  });

  it('v1 存量会话：三方投影（视图/终稿层/LLM 回放）产出正确', () => {
    seedV1();
    const view = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    // 物化段行 steps 带出 + 注入卡 + 盲区 run 配平 + 错误红条 + 机制 event
    expect(view.some((r) => r.role === 'assistant' && r.content === '答一' && Array.isArray(r.steps))).toBe(true);
    expect(view.some((r) => r.role === 'context' && r.content === '插一句')).toBe(true);
    expect(view.filter((r) => r.run === 'run-3').every((r) => r.partial === true)).toBe(true);
    expect(view.some((r) => r.role === 'error' && r.content === '工具炸了')).toBe(true);
    expect(view.some((r) => r.role === 'event')).toBe(true);
    const llm = foldLlmReplay(foldSession(ROOT, UUID), AGENT, ROOT, UUID);
    // 回放契约：未闭合 run（孤儿）轨迹进 LLM 回放——once 绝不允许
    //（excludeRun 才可排除；不回写不变式由「读方配平」用例锁定）
    expect(llm.some((m) => m.content === '进行中')).toBe(true);
  });

  it('轮身份键打点——run 承载行 = run / 用户行 = message_id / 机制行缺席', () => {
    seedV1();
    const view = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    const byId = (mid: string) => view.find((r) => r.message_id === mid);
    expect(byId('q1')?.turnId).toBe('q1'); // 用户行 = message_id
    expect(byId('a1')?.turnId).toBe('run-1'); // 终稿行（带 run）= run
    expect(byId('a2')).toBeUndefined(); // 空终稿行不投（既有语义——run-2 由盲区行承载）
    expect(byId('ev1')?.turnId).toBeUndefined(); // 机制 event 行无键
    expect(byId('e2')?.turnId).toBeUndefined(); // 错误行无键
    expect(view.find((r) => r.run === 'run-3' && r.partial)?.turnId).toBe('run-3'); // 盲区行 = run
    expect(byId('inj-1')?.turnId).toBeUndefined(); // 注入行（run 归口 context）无键——前端按 run/anchor 挂轮
  });

  // 盲区投影段投出的注入卡不得被尾段重投——consumedRuns 须含「已消费 run =
  // 终稿层 run ∪ 活投影 run ∪ 盲区投出的 run」三项：无 speech 行锚的 run
  //（如 restart 注入卡）前两者都盖不住，漏第三项即在 ViewRow 出现两条同
  // message_id 行。
  it('盲区 run 的注入卡只投一次（尾段不重投）', () => {
    const dir = sessionDir(ROOT, AGENT, UUID);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      // 盲区 run：有注入与步事实、无 message 行锚（viewerRuns 缺席 → 盲区段投出）
      { type: 'inject', run: 'run-blind', content: '系统状态变化', injectionId: 'inj-blind', injectSource: 'system-event', timestamp: Date.parse('2026-11-09T10:00:05.000Z'), seq: 2 },
      { type: 'step/content', run: 'run-blind', step: 0, text: '收到', timestamp: Date.parse('2026-11-09T10:00:06.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    // 盲区段 + 尾段各 push 一次即 2 条同 message_id 行
    expect(view.filter((r) => r.message_id === 'inj-blind')).toHaveLength(1);
  });

  // 注入行附件随注入卡透传（read_image 图片注入——前端直接渲染图片）。
  // 账本行已落盘的 attachments 若在投影处丢弃，注入卡恒为文字回执。
  // inject 事件与带 run 键的 context 行两路同口径；无附件行不落空键。
  it('注入行附件透传进 ViewRow（inject 事件 + 带 run 键的 context 行）', () => {
    const uuid = 'conv-inject-att';
    const dir = sessionDir(ROOT, AGENT, uuid);
    fs.mkdirSync(dir, { recursive: true });
    const att = [{ kind: 'image', ref: 'files/alpha/shot.png', mime: 'image/png' }];
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '看图', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-12-04T10:00:00.000Z'), seq: 1 },
      { type: 'inject', run: 'run-img', content: '已注入图片 shot.png', injectionId: 'inj-img', injectSource: 'image', label: '已注入图片 shot.png', attachments: att, timestamp: Date.parse('2026-12-04T10:00:05.000Z'), seq: 2 },
      // 带 run 键的 context 行（同一注入事实的行形态）同口径
      { type: 'context', source: 'image', content: '已注入图片 b.png', agent_id: AGENT, run: 'run-img', message_id: 'inj-ctx', attachments: att, timestamp: Date.parse('2026-12-04T10:00:06.000Z'), seq: 3 },
      { type: 'context', source: 'skill', content: '技能正文', agent_id: AGENT, run: 'run-img', message_id: 'inj-skill', timestamp: Date.parse('2026-12-04T10:00:07.000Z'), seq: 4 },
      { type: 'message', role: 'agent', content: '答', agent_id: AGENT, requestId: 'a', run: 'run-img', message_id: 'a', timestamp: Date.parse('2026-12-04T10:00:10.000Z'), seq: 5 },
      { type: 'run-end', run: 'run-img', finish: 'completed', timestamp: Date.parse('2026-12-04T10:00:11.000Z'), seq: 6 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, uuid), ROOT, uuid);
    expect(view.find((r) => r.message_id === 'inj-img')?.attachments).toEqual(att);
    expect(view.find((r) => r.message_id === 'inj-ctx')?.attachments).toEqual(att);
    expect(view.find((r) => r.message_id === 'inj-skill')).toMatchObject({ role: 'context', source: 'skill' });
    expect(view.find((r) => r.message_id === 'inj-skill')?.attachments).toBeUndefined();
  });

  it('读方配平：未闭合 run 投 partial 不回写', () => {
    seedV1();
    const dir = sessionDir(ROOT, AGENT, UUID);
    const journalBefore = fs.readFileSync(path.join(dir, 'journal', 'partials.jsonl'), 'utf-8');
    const messagesBefore = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    const unclosed = view.filter((r) => r.run === 'run-3');
    expect(unclosed.length).toBeGreaterThan(0);
    expect(unclosed.every((r) => r.partial === true)).toBe(true); // 合成 interrupted 投影
    expect(fs.readFileSync(path.join(dir, 'journal', 'partials.jsonl'), 'utf-8')).toBe(journalBefore); // 零回写
    expect(fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf-8')).toBe(messagesBefore);
  });

  it('前缀稳定：追加后旧投影 = 新投影前缀（fold 全量 ≡ 快照 + 增量）', () => {
    // 纯终稿 run 会话（对齐原版语义——盲区/机制尾段行按时间序归并的形态
    // 不在本 it 范围：那些行 push 位次不敏感，前端按 timestamp 排序）
    const UUID2 = 'conv-prefix';
    const dir = sessionDir(ROOT, AGENT, UUID2);
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    const file = path.join(dir, 'messages.jsonl');
    fs.writeFileSync(file, [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { role: 'agent', content: '终稿一', agent_id: AGENT, requestId: 'a', run: 'run-p', message_id: 'a', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'),
      JSON.stringify({ type: 'journal-settled', run: 'run-p', finish: 'ok', seq: 3 }) + '\n', 'utf-8');
    const before = foldLlmReplay(foldSession(ROOT, UUID2), AGENT, ROOT, UUID2);
    const viewBefore = foldViewRecords(foldSession(ROOT, UUID2), ROOT, UUID2);
    // 增量：追加新终稿行（append-only 尾部追加）
    fs.appendFileSync(file, JSON.stringify({ role: 'agent', content: '再问', agent_id: 'user', requestId: 'q2', message_id: 'q2', timestamp: Date.parse('2026-11-09T10:03:00.000Z'), seq: 4 }) + '\n', 'utf-8');
    fs.appendFileSync(file, JSON.stringify({ role: 'agent', content: '终稿二', agent_id: AGENT, requestId: 'a2', run: 'run-p2', message_id: 'a2', timestamp: Date.parse('2026-11-09T10:03:10.000Z'), seq: 5 }) + '\n', 'utf-8');
    fs.appendFileSync(path.join(dir, 'journal', 'partials.jsonl'),
      JSON.stringify({ type: 'journal-settled', run: 'run-p2', finish: 'ok', seq: 6 }) + '\n', 'utf-8');
    const after = foldLlmReplay(foldSession(ROOT, UUID2), AGENT, ROOT, UUID2);
    const viewAfter = foldViewRecords(foldSession(ROOT, UUID2), ROOT, UUID2);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(viewAfter.slice(0, viewBefore.length)).toEqual(viewBefore);
  });

  it('v1/v2 等价：v2 单文件（step/* 相位族）三方投影与 v1 深等（剥身份戳）', () => {
    seedV1();
    const v1View = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    // 等价 v2 会话（另一 conv id，事件语义同 seedV1 的 run-1 子集 + in-flight）
    const UUID2 = 'conv-fold-v2';
    const dir2 = sessionDir(ROOT, AGENT, UUID2);
    fs.mkdirSync(dir2, { recursive: true });
    const lines: Array<Record<string, unknown>> = [
      { type: 'session-header', version: 2, createdAt: '2026-11-09T10:00:00.000Z', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', agent_id: 'user', content: '问一', message_id: 'q1', requestId: 'q1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 1 },
      { type: 'step/reasoning', run: 'run-1', step: 0, stepId: 'run-1:0', text: '想一下', reasoningMs: 100, timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
      { type: 'step/content', run: 'run-1', step: 0, stepId: 'run-1:0', text: '先查', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3, usage: { prompt: 10, completion: 5 } },
      { type: 'step/tool-call', run: 'run-1', step: 0, stepId: 'run-1:0', toolCallId: 'tc1', name: 'run_code', arguments: '{}', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 4 },
      { type: 'step/tool-call-result', run: 'run-1', toolCallId: 'tc1', result: { ok: true }, timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 5 },
      { type: 'step/tool-call-result', run: 'run-1', toolCallId: 'tc1#2', result: { ok: true, output: 'sub' }, subcall: true, name: 'read', arguments: '{}', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 5 },
      { type: 'inject', run: 'run-1', content: '插一句', requestId: 'steer-1', injectionId: 'inj-1', timestamp: Date.parse('2026-11-09T10:00:11.000Z'), seq: 6 }, // ts 用真实 epoch——投影时间全序后 fake epoch 会漂移位次
      { type: 'step/content', run: 'run-1', step: 1, stepId: 'run-1:1', text: '答一', timestamp: Date.parse('2026-11-09T10:00:12.000Z'), seq: 7 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: '答一', message_id: 'a1', requestId: 'a1', run: 'run-1', runMs: 1500, timestamp: Date.parse('2026-11-09T10:00:30.000Z'), seq: 8 },
      { type: 'run-end', run: 'run-1', finish: 'completed', timestamp: Date.parse('2026-11-09T10:00:29.000Z'), seq: 9 },
      { type: 'step/content', run: 'run-3', step: 0, stepId: 'run-3:0', text: '进行中', timestamp: Date.parse('2026-11-09T10:02:00.000Z'), seq: 10 },
    ];
    fs.writeFileSync(path.join(dir2, 'messages.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    // 对照 v1 子集会话（同内容、v1 形态：物化段行 + journal）
    const UUID1 = 'conv-fold-v1sub';
    const dir1 = sessionDir(ROOT, AGENT, UUID1);
    fs.mkdirSync(path.join(dir1, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir1, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: '2026-11-09T10:00:00.000Z', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问一', agent_id: 'user', requestId: 'q1', message_id: 'q1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 1 },
      { role: 'agent', content: '', agent_id: AGENT, run: 'run-1', source: 'segment', steps: [{ content: '先查', reasoning: '想一下', reasoningMs: 100, ts: Date.parse('2026-11-09T10:00:10.000Z'), stepId: 'run-1:0', textBeforeTools: true, usage: { prompt: 10, completion: 5 }, toolCalls: [{ id: 'tc1', name: 'run_code', arguments: '{}', result: { ok: true } }] }], message_id: 'seg-run-1-0', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
      { role: 'agent', content: '插一句', agent_id: AGENT, run: 'run-1', source: 'inject', requestId: 'steer-1', message_id: 'inj-1', timestamp: Date.parse('2026-11-09T10:00:11.000Z'), seq: 3 },
      { role: 'agent', content: '', agent_id: AGENT, run: 'run-1', source: 'segment', steps: [{ content: '答一', ts: Date.parse('2026-11-09T10:00:12.000Z'), stepId: 'run-1:1' }], message_id: 'seg-run-1-2', timestamp: Date.parse('2026-11-09T10:00:12.000Z'), seq: 4 },
      { role: 'agent', content: '答一', agent_id: AGENT, requestId: 'a1', run: 'run-1', runMs: 1500, message_id: 'a1', timestamp: Date.parse('2026-11-09T10:00:13.000Z'), seq: 5 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir1, 'journal', 'partials.jsonl'), [
      { type: 'journal-settled', run: 'run-1', finish: 'ok', ts: Date.parse('2026-11-09T10:00:29.000Z'), seq: 6 },
      { type: 'journal-step', run: 'run-3', step: 0, content: '进行中', stepId: 'run-3:0', ts: Date.parse('2026-11-09T10:02:00.000Z'), seq: 7 },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    // 子调用档案（v1 分流形态——读面联查注入 UI 平铺，与 v2 内联等价）
    fs.writeFileSync(path.join(dir1, 'subcalls.jsonl'),
      JSON.stringify({ type: 'journal-tool-result', run: 'run-1', toolCallId: 'tc1#2', result: { ok: true, output: 'sub' }, subcall: true, name: 'read', arguments: '{}', seq: 8 }) + '\n', 'utf-8');
    // v1 侧经迁移边换写 v2（归一化读旧 == 直读新——段行/注入行的
    // 插位语义由边 ts 全序承载）。
    const lr = readLedger(dir1);
    const journal = readJournal(dir1);
    const subcalls = readSubcalls(dir1);
    const v2out = migrateSessionForm({
      version: 1,
      value: {
        header: splitHeader((lr.header ?? {}) as Record<string, unknown>),
        facts: domainFactsOf(AGENT, 1, lr.rows, journal, subcalls),
        v2Rows: [], subcallArchive: subcalls, badLines: [],
      },
    });
    fs.writeFileSync(path.join(dir1, 'messages.jsonl'),
      [JSON.stringify(v2out.header)].concat(v2out.rows.map((r) => JSON.stringify(r))).join('\n') + '\n', 'utf-8');
    fs.rmSync(path.join(dir1, 'journal', 'partials.jsonl'));
    fs.rmSync(path.join(dir1, 'subcalls.jsonl'));
    const cmp = (a: string, b: string): void => {
      // 独立构造的会话 timestamp/seq 是各自落账事实——结构等价对拍剥之
      const strip = (rows: unknown[]): unknown[] => rows.map((r) => {
        if (r === null || typeof r !== 'object') return r;
        const c = { ...(r as Record<string, unknown>) };
        delete c.timestamp; delete c.seq; delete c.message_id;
        if (Array.isArray(c.steps)) c.steps = (c.steps as unknown[]).map((s) => { const d = { ...(s as Record<string, unknown>) }; delete d.seq; delete d.ts; return d; });
        return c;
      });
      const fa = foldSession(ROOT, a);
      const fb = foldSession(ROOT, b);
      expect(strip(foldUserReplay(fb))).toEqual(strip(foldUserReplay(fa)));
      expect(strip(foldLlmReplay(fb, AGENT, ROOT, b))).toEqual(strip(foldLlmReplay(fa, AGENT, ROOT, a)));
      const va = foldViewRecords(fa, ROOT, a);
      const vb = foldViewRecords(fb, ROOT, b);
      expect(strip(vb)).toEqual(strip(va));
    };
    cmp(UUID1, UUID2);
    // v2 fold 确有产出（非空对拍非平凡）
    expect(v1View.length).toBeGreaterThan(0);
  });


describe('回放契约（docs/design/session/replay-contract.md）', () => {
  it('error 行退出 LLM 回放：结算错误从未进入 run 消息数组；UI 红条投影另路在场', () => {
    seedV1();
    const fold = foldSession(ROOT, UUID);
    const llm = foldLlmReplay(fold, AGENT, ROOT, UUID);
    expect(llm.some((m) => m.content.includes('工具炸了'))).toBe(false);
    // UI 面不受影响：fold view 投影仍保留 error 红条
    const view = foldViewRecords(fold, ROOT, UUID);
    expect(view.some((r) => r.role === 'error' && r.content === '工具炸了')).toBe(true);
  });

  it('wrapper：非 speech 回放统一包裹；存量烘焙行原样放行（不双壳）', () => {
    seedV1();
    const llm = foldLlmReplay(foldSession(ROOT, UUID), AGENT, ROOT, UUID);
    expect(llm.some((m) => m.content === '<system-reminder>插一句</system-reminder>')).toBe(true);
    expect(llm.some((m) => m.content === '<system-reminder>[会话设置] 已重启</system-reminder>')).toBe(true);
    // 存量烘焙：content 已以 <system-reminder> 开头 → 原样回放（不双壳）
    const dir = sessionDir(ROOT, AGENT, 'conv-baked');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'inject', run: 'run-b', content: '<system-reminder>技能正文</system-reminder>', injectSource: 'skill', timestamp: 1, seq: 2 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: '终稿', message_id: 'a', requestId: 'a', run: 'run-b', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm2 = foldLlmReplay(foldSession(ROOT, 'conv-baked'), AGENT, ROOT, 'conv-baked');
    expect(llm2.filter((m) => m.content.includes('技能正文')).map((m) => m.content)).toEqual(['<system-reminder>技能正文</system-reminder>']);
  });

  it('excludeRun：活动 run 轨迹排除（轮间重派生防双喂），其他 run 照常回放', () => {
    seedV1();
    const fold = foldSession(ROOT, UUID);
    const excl = foldLlmReplay(fold, AGENT, ROOT, UUID, undefined, { excludeRun: 'run-3' });
    expect(excl.some((m) => m.content === '进行中')).toBe(false);
    expect(excl.some((m) => m.content === '答一')).toBe(true);
  });

  it('同 requestId 的入站行 + 注入行都进回放（读侧不判重——写面幂等是唯一防线）', () => {
    // 读侧不做判重：v2 头行恒不触发门控；幂等由 v2 写面三重闸
    //（machine 准入 / writer requestId 门 / receiveEnvelope 查重）保证。
    const d1 = sessionDir(ROOT, AGENT, 'conv-dup-v1');
    fs.mkdirSync(path.join(d1, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(d1, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: 'dup文', agent_id: 'user', requestId: 'dup-1', message_id: 'dup-1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 1 },
      { role: 'agent', content: '', agent_id: AGENT, run: 'run-d', source: 'segment', steps: [{ content: '中途', ts: 1 }], message_id: 'seg-d', timestamp: Date.parse('2026-11-09T10:00:02.000Z'), seq: 2 },
      { role: 'agent', content: 'dup文', agent_id: AGENT, run: 'run-d', source: 'inject', requestId: 'dup-1', message_id: 'inj-d', timestamp: Date.parse('2026-11-09T10:00:03.000Z'), seq: 3 },
      { role: 'agent', content: '终稿', agent_id: AGENT, requestId: 'a-d', run: 'run-d', message_id: 'a-d', timestamp: Date.parse('2026-11-09T10:00:04.000Z'), seq: 4 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm1 = foldLlmReplay(foldSession(ROOT, 'conv-dup-v1'), AGENT, ROOT, 'conv-dup-v1');
    expect(llm1.filter((m) => m.content === 'dup文')).toHaveLength(1);
    expect(llm1.filter((m) => m.content === '<system-reminder>dup文</system-reminder>')).toHaveLength(1);
    // v2：同形态（判重恒不生效——写面幂等唯一防线）
    const d2 = sessionDir(ROOT, AGENT, 'conv-dup-v2');
    fs.mkdirSync(d2, { recursive: true });
    fs.writeFileSync(path.join(d2, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', agent_id: 'user', content: 'dup文', message_id: 'dup-1', requestId: 'dup-1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 1 },
      { type: 'inject', run: 'run-d', content: 'dup文', requestId: 'dup-1', timestamp: 2, seq: 2 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: '终稿', message_id: 'a-d', requestId: 'a-d', run: 'run-d', timestamp: Date.parse('2026-11-09T10:00:04.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm2 = foldLlmReplay(foldSession(ROOT, 'conv-dup-v2'), AGENT, ROOT, 'conv-dup-v2');
    expect(llm2.filter((m) => m.content === 'dup文')).toHaveLength(1);
    expect(llm2.filter((m) => m.content === '<system-reminder>dup文</system-reminder>')).toHaveLength(1);
  });

  it('孤儿 run 未收束调用合成终态：结果未知（不盲 ok）+ 轨迹整体在场', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-orph');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', agent_id: 'user', content: '问', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { type: 'step/content', run: 'run-o', step: 0, text: '先说', timestamp: 1000, seq: 2 },
      { type: 'step/tool-call', run: 'run-o', step: 1, toolCallId: 'c1', name: 'run_code', arguments: '{}', timestamp: 2000, seq: 3 },
      // c1 无 tool-call-result、无 run-end（硬死窗口）→ 合成结果未知
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-orph'), AGENT, ROOT, 'conv-orph');
    const tool = llm.find((m) => m.role === 'tool');
    expect(tool?.tool_call_id).toBe('c1');
    expect(String(tool?.content)).toContain('请先核查');
    expect(llm.some((m) => m.content === '先说')).toBe(true);
  });
});
});

describe('回放声明注册制', () => {
  function seedDecl(conv: string, injectSource?: string): void {
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'inject', run: 'run-w', content: '声明注入体', ...(injectSource !== undefined ? { injectSource } : {}), timestamp: 1, seq: 2 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: '终稿', message_id: 'a', requestId: 'a', run: 'run-w', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }

  it('声明 original → 原文回放；声明 none → 不进回放；未注册 → 缺省 wrapper', () => {
    seedDecl('conv-decl-o', 'ac-demo:notice');
    seedDecl('conv-decl-n', 'ac-demo:ui-only');
    seedDecl('conv-decl-w', 'ac-demo:plain');
    const decls: Record<string, 'original' | 'wrapper' | 'none'> = { 'ac-demo:notice': 'original', 'ac-demo:ui-only': 'none' };
    const replayOf = (w: string) => decls[w];
    const o = foldLlmReplay(foldSession(ROOT, 'conv-decl-o'), AGENT, ROOT, 'conv-decl-o', undefined, { replayOf });
    expect(o.some((m) => m.content === '声明注入体')).toBe(true); // original 裸文
    const n = foldLlmReplay(foldSession(ROOT, 'conv-decl-n'), AGENT, ROOT, 'conv-decl-n', undefined, { replayOf });
    expect(n.some((m) => m.content.includes('声明注入体'))).toBe(false); // none 不进
    const w = foldLlmReplay(foldSession(ROOT, 'conv-decl-w'), AGENT, ROOT, 'conv-decl-w', undefined, { replayOf });
    expect(w.some((m) => m.content === '<system-reminder>声明注入体</system-reminder>')).toBe(true); // 缺省 wrapper
  });
});

describe('context 行全量时间线准入', () => {
  it('非 event/error 的 context 行进 LLM 回放:裸文包裹、烘焙 passthrough、none 跳过', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-admit');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'context', source: 'memory-delta', content: '（记忆时间线 delta）\n记忆基线 seq=3', agent_id: AGENT, message_id: 'm1', timestamp: Date.parse('2026-11-09T10:00:02.000Z'), seq: 2 },
      { role: 'context', source: 'skill', content: '<system-reminder>技能正文</system-reminder>', agent_id: AGENT, message_id: 's1', timestamp: Date.parse('2026-11-09T10:00:03.000Z'), seq: 3 },
      { role: 'context', source: 'ac-demo:ui-only', content: '只进 UI', agent_id: AGENT, message_id: 'n1', timestamp: Date.parse('2026-11-09T10:00:04.000Z'), seq: 4 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const fold = foldSession(ROOT, 'conv-admit');
    const llm = foldLlmReplay(fold, AGENT, ROOT, 'conv-admit', undefined, { replayOf: (w) => (w === 'ac-demo:ui-only' ? 'none' : undefined) });
    // 裸文 context → 包裹;烘焙 → passthrough;声明 none → 缺席
    expect(llm.some((m) => m.content.includes('记忆基线 seq=3') && m.content.startsWith('<system-reminder>'))).toBe(true);
    expect(llm.some((m) => m.content === '<system-reminder>技能正文</system-reminder>')).toBe(true);
    expect(llm.some((m) => m.content.includes('只进 UI'))).toBe(false);
  });
});

describe('渲染契约切片 A', () => {
  it('bytes 投影派生:注入卡归口行与尾段直落行带 bytes = UTF-8 字节数（cr-2189——与直播帧同口径，非码元数）', () => {
    seedV1();
    const view = foldViewRecords(foldSession(ROOT, UUID), ROOT, UUID);
    // 注入卡归口行(run 键归口)——三个 CJK 字符 = 9 字节（content.length 会给 3）
    const card = view.find((r) => r.role === 'context' && r.content === '插一句');
    expect(card?.bytes).toBe(9);
  });
});

describe('已收束无 ts 孤儿 run 不盲区投出（live agent 侧幻影根因）', () => {
  it('journal 步无 ts 且已 settled:盲区不投（正主终稿由另一 run 承载,双投即幻影）', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-nots');
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      // 正主终稿：另一 run 键承载同内容（真实场景 = v2 终稿行）
      { role: 'agent', content: '明白了——同一段话', agent_id: AGENT, requestId: 'a', run: 'run-real', message_id: 'a', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    // 迁移形态 journal：步无 ts + settled（孤儿）
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
      { type: 'journal-step', run: 'run-orphan-nots', step: 1, content: '明白了——同一段话' },
      { type: 'journal-settled', run: 'run-orphan-nots', finish: 'ok' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, 'conv-nots'), ROOT, 'conv-nots');
    // 正主终稿在场、孤儿不投（不双投）
    expect(view.filter((r) => (r.content ?? '').includes('明白了')).length).toBe(1);
    expect(view.some((r) => r.run === 'run-orphan-nots')).toBe(false);
  });

  it('在途 run（无 end）无 ts 照投——活投影语义优先', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-nots2');
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
      { type: 'journal-step', run: 'run-live-nots', step: 1, content: '在途步（无 ts）' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, 'conv-nots2'), ROOT, 'conv-nots2');
    expect(view.some((r) => r.run === 'run-live-nots' && r.partial === true)).toBe(true);
  });
});

describe('run 归口注入卡残留回落（run 有 end 无终稿行时卡不得缺席）', () => {
  it('带 run 键的 context 行:run 无终稿行时按直落卡投出（不永久缺席）', () => {
    const conv = 'conv-orphan-inj';
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      // 带 run 键的 memory-delta 注入行；该 run 只有 settled（无终稿行）
      { role: 'context', source: 'memory-delta', content: '（记忆时间线 delta）', label: '记忆注入', agent_id: AGENT, run: 'run-dead', message_id: 'ctx-dead', timestamp: Date.parse('2026-11-09T10:00:05.000Z'), seq: 2 },
      { role: 'agent', content: '答', agent_id: AGENT, requestId: 'a', run: 'run-ok', message_id: 'a', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
      { type: 'journal-settled', run: 'run-dead', finish: 'ok', seq: 4 },
      { type: 'journal-settled', run: 'run-ok', finish: 'ok', seq: 5 },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, conv), ROOT, conv);
    // 注入卡在场（回落直落卡），归属与数据面完整
    const card = view.find((r) => r.message_id === 'ctx-dead');
    expect(card).toBeDefined();
    expect(card).toMatchObject({ role: 'context', source: 'memory-delta', label: '记忆注入', agent_id: AGENT });
    expect(card?.bytes).toBe(27); // UTF-8 字节数（cr-2189）：码元数 13、字节 27
  });
});

describe('零时刻注入行继承 run 主行时刻（v1→v2 迁移段，cr-2214）', () => {
  // 迁移边对无盖戳 journal-inject 行落 timestamp 0。此前投影以 Date.now() 兜底：
  // 全序归并里恒为最大键 → 迁移段注入卡被排到整个时间线末尾（「固化在底部」），
  // 且两次投影值不同（非确定）。现继承 run 主行排序键：紧贴其 run 终稿之前。
  it('零时刻注入行紧贴其 run 终稿之前落位，不沉底；两次投影同时刻', () => {
    const conv = 'conv-zero-ts-inject';
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(dir, { recursive: true });
    const T_OLD = Date.parse('2026-10-23T09:03:00.000Z');
    const T_NEW = Date.parse('2026-12-30T11:32:00.000Z');
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      // 迁移 run：注入与 run-end 无时刻（0），终稿行带真实时刻
      { type: 'inject', run: 'run-t-mig', content: '📡 热点轮巡（30m）', timestamp: 0, seq: 3 },
      { type: 'message', role: 'agent', content: '迁移轮回复', agent_id: AGENT, run: 'run-t-mig', message_id: 'reply-t-mig', timestamp: T_OLD, seq: 6 },
      { type: 'run-end', run: 'run-t-mig', finish: 'completed', timestamp: 0, seq: 7 },
      // 之后的新轮：注入卡若以 now 兜底会排到它之后
      { type: 'message', role: 'agent', content: '新轮回复', agent_id: AGENT, run: 'run-new', message_id: 'reply-new', timestamp: T_NEW, seq: 20 },
      { type: 'run-end', run: 'run-new', finish: 'completed', timestamp: T_NEW + 1, seq: 21 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, conv), ROOT, conv);
    const card = view.find((r) => r.role === 'context' && r.run === 'run-t-mig');
    expect(card).toBeDefined();
    expect(card?.timestamp).toBe(T_OLD); // 继承 run 主行时刻——不是 now、也不是 0 守尾
    const i = view.indexOf(card!);
    expect(view[i + 1]).toMatchObject({ role: 'assistant', run: 'run-t-mig' }); // 紧贴其 run 终稿之前
    expect(view.at(-1)).toMatchObject({ role: 'assistant', run: 'run-new' }); // 末行仍是最新轮
    const again = foldViewRecords(foldSession(ROOT, conv), ROOT, conv);
    expect(again.map((r) => r.timestamp)).toEqual(view.map((r) => r.timestamp));
  });

  // run 无任何主行锚（终稿层缺席、事件全无时刻、已收束）= 盲区段不投、尾段直落：
  // 注入卡落 0（无时刻行守尾，sortKey 既有口径）——确定而非 now
  it('run 无锚的零时刻注入行落 0 守尾（确定性）', () => {
    const conv = 'conv-zero-ts-orphan';
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'inject', run: 'run-orphan', content: '无锚注入', timestamp: 0, seq: 2 },
      { type: 'run-end', run: 'run-orphan', finish: 'completed', timestamp: 0, seq: 3 },
      { type: 'message', role: 'agent', content: '有锚轮', agent_id: AGENT, run: 'run-ok', message_id: 'ok', timestamp: Date.parse('2026-12-30T11:32:00.000Z'), seq: 4 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, conv), ROOT, conv);
    const card = view.find((r) => r.role === 'context' && r.run === 'run-orphan');
    expect(card).toBeDefined();
    expect(card?.timestamp).toBe(0);
    const again = foldViewRecords(foldSession(ROOT, conv), ROOT, conv);
    expect(again.map((r) => r.timestamp)).toEqual(view.map((r) => r.timestamp));
  });
});

describe('注入行归属（cr-2221）：重定向域的域名不是 agent id', () => {
  // 现场（判定会话）：账本住 reception/sessions/<uuid>（域目录名 = 'reception'），零步
  // error run 的 before-run 材料行此前投影 agent_id = rf.domain = 'reception'——前端
  // buildTurns 按归属挂轮，'reception' 永远匹配不到轮主 admin → 卡无人认领 → 收尾
  // 漂挂会话末轮链尾（几天前的卡挂在今天回复下面）。
  const conv = 'conv-redirect-inject';
  const dir = path.join(ROOT, 'reception', 'sessions', conv); // 域目录名 ≠ agent id（reception 真身形态）
  const write = (rows: unknown[]): void => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['admin', 'host'], kind: 'private' },
      ...rows,
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };
  const view = () => foldViewRecords(foldSession(ROOT, conv, [dir], { includeArchive: true }), ROOT, conv);
  it('零步 run 的注入行取会话登记 agentId；有发言行取发言行 agentId；无登记回落域名', () => {
    const T = Date.parse('2026-12-30T10:00:00.000Z');
    write([
      { type: 'inject', run: 'run-zero', content: '[当前时间] x', injectionId: 'inj-z', injectSource: 'datetime', timestamp: T, seq: 2 },
      { type: 'run-end', run: 'run-zero', finish: 'error', timestamp: T + 1, seq: 3 },
      { type: 'inject', run: 'run-ok', content: '技能正文', injectionId: 'inj-o', injectSource: 'skill', timestamp: T + 10, seq: 4 },
      { type: 'message', role: 'agent', content: '答', agent_id: 'admin', run: 'run-ok', message_id: 'm1', timestamp: T + 20, seq: 5 },
    ]);
    // 无登记：零步 run 回落存储域名（既有口径）；有发言行的 run 取发言行 agentId
    let rows = view();
    expect(rows.find((r) => r.message_id === 'inj-z')?.agent_id).toBe('reception');
    expect(rows.find((r) => r.message_id === 'inj-o')?.agent_id).toBe('admin');
    // 有登记（meta/sessions/<conv>.json agentId——ledger service 归属判据同源）：零步 run 取登记 agentId
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', conv + '.json'), JSON.stringify({ id: conv, agentId: 'admin' }), 'utf-8');
    rows = view();
    expect(rows.find((r) => r.message_id === 'inj-z')?.agent_id).toBe('admin');
    expect(rows.find((r) => r.message_id === 'inj-o')?.agent_id).toBe('admin');
  });
});

describe('viewer 镜像域读面归一（agent 发言不得投为 user 轮）', () => {
  /** viewer 镜像域夹具：agents/user 域镜像 journal（migrated 伪 run + 空终稿行）+ agent 域正主 */
  function seedMirror(conv: string, opts: { migratedJournal?: boolean; emptyFinal?: boolean }): void {
    // agent 域：正主 run 终稿
    const agentDir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(path.join(agentDir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { role: 'agent', content: '答', agent_id: AGENT, requestId: 'a', run: 'run-real', message_id: 'a', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    // viewer 镜像域（agents/user）：镜像 speech + journal 伪 run
    const mirrorDir = sessionDir(ROOT, 'user', conv);
    fs.mkdirSync(path.join(mirrorDir, 'journal'), { recursive: true });
    const mirrorRows: Array<Record<string, unknown>> = [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', message_id: 'mq', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { role: 'agent', content: '答', agent_id: AGENT, run: 'run-real', message_id: 'ma', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 2 },
    ];
    if (opts.emptyFinal === true) {
      // 空终稿行（content=''）：run 键在但终稿层滤——viewerRuns 不可漏锚
      mirrorRows.push({ role: 'agent', content: '', agent_id: AGENT, run: 'run-empty-final', message_id: 'mef', timestamp: Date.parse('2026-11-09T10:01:00.000Z'), seq: 3 });
    }
    fs.writeFileSync(path.join(mirrorDir, 'messages.jsonl'), mirrorRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    if (opts.migratedJournal === true) {
      // 迁移伪 run：journal-step 无对应终稿行（无锚会以 domain='user' 盲区重投）；
      // ts 用真实 epoch——已收束孤儿无 ts 不投（与 foldLlmReplay 孤儿
      // slot 同判据），夹具需带 ts 才能测「归属正源」语义
      fs.writeFileSync(path.join(mirrorDir, 'journal', 'partials.jsonl'), [
        { type: 'journal-step', run: 'migrated-msg-x', step: 1, content: '迁移的 agent 发言' },
        { type: 'journal-settled', run: 'migrated-msg-x', finish: 'ok' },
        ...(opts.emptyFinal === true ? [
          { type: 'journal-step', run: 'run-empty-final', step: 1, content: '空终稿 run 的步', ts: Date.parse('2026-11-09T10:01:05.000Z') },
          { type: 'journal-settled', run: 'run-empty-final', finish: 'ok' },
        ] : []),
      ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    }
  }

  it('migrated 伪 run 不盲区重投:viewer 镜像域 journal 无账本锚的 run 不产出', () => {
    seedMirror(AGENT + '~user', { migratedJournal: true });
    const view = foldViewRecords(foldSession(ROOT, AGENT + '~user'), ROOT, AGENT + '~user');
    // 伪 run（无账本行锚 + viewer 端点域）不投任何行——正文已由真实消息行承载
    expect(view.some((r) => r.run === 'migrated-msg-x')).toBe(false);
    // 镜像 speech 行照常进终稿层（正文事实不丢；镜像行被 run/message 键去重——
    // 真实镜像数据 requestId 双写，夹具裸 id 双投是伪差不算泄漏）
    expect(view.some((r) => r.content === '答' && r.role === 'assistant' && r.agent_id === AGENT)).toBe(true);
    expect(view.some((r) => r.role === 'assistant' && r.agent_id === 'user')).toBe(false); // 核心断言：无 user 域 assistant 行
  });

  it('空终稿行的 run:盲区重投时归属取账本行 agentId(不误投为 user 轮)', () => {
    seedMirror('beta~user', { migratedJournal: true, emptyFinal: true });
    const view = foldViewRecords(foldSession(ROOT, 'beta~user'), ROOT, 'beta~user');
    // run-empty-final 有账本行锚(空终稿 agent_id=AGENT)→ 盲区重投但归属=AGENT
    const blind = view.find((r) => r.run === 'run-empty-final' && Array.isArray(r.steps));
    expect(blind?.agent_id).toBe(AGENT); // 归属正源=账本行,非镜像域 domain
    expect(view.some((r) => r.role === 'assistant' && r.agent_id === 'user')).toBe(false);
  });

  it('singles 会话（无 ~ 键）不受影响:viewer 判定缺席时盲区照常（真实 agent run）', () => {
    const dir = sessionDir(ROOT, AGENT, 'singlesid');
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '任务', agent_id: 'user', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
      { type: 'journal-step', run: 'run-live', step: 1, content: '在途步', ts: Date.parse('2026-11-09T10:00:05Z') },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, 'singlesid'), ROOT, 'singlesid');
    expect(view.some((r) => r.run === 'run-live' && r.agent_id === AGENT)).toBe(true);
  });
});

describe('回放说话人标注（speakerOf 钩子）', () => {
  function seedSpeech(conv: string): void {
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user', 'beta'], kind: 'group' },
      { role: 'agent', content: 'beta 说', agent_id: 'beta', requestId: 'b1', message_id: 'b1', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { role: 'agent', content: '用户说', agent_id: 'user', requestId: 'u1', message_id: 'u1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 2 },
      { role: 'agent', content: '自著', agent_id: AGENT, requestId: 'a1', run: 'run-1', message_id: 'a1', timestamp: Date.parse('2026-11-09T10:00:02.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }

  it('钩子缺席 = 零漂移（存量调用点字节不变）', () => {
    seedSpeech('conv-speak-none');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-speak-none'), AGENT, ROOT, 'conv-speak-none');
    expect(llm.map((m) => m.content)).toEqual(['beta 说', '用户说', '自著']);
  });

  it('钩子在场：非 viewer 发言行前缀标注；自著行不标；钩子返 undefined 的说话人不标', () => {
    seedSpeech('conv-speak-on');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-speak-on'), AGENT, ROOT, 'conv-speak-on', undefined, {
      speakerOf: (id) => (id === 'user' ? undefined : '[成员 ' + id + '] '),
    });
    expect(llm).toEqual([
      { role: 'user', content: '[成员 beta] beta 说' },
      { role: 'user', content: '用户说' }, // 钩子返 undefined → 原样
      { role: 'assistant', content: '自著' },
    ]);
  });

  it('inject 行（steer 落账）不在回放侧标注——与 live 注入须同字节', () => {
    seedV1();
    const llm = foldLlmReplay(foldSession(ROOT, UUID), AGENT, ROOT, UUID, undefined, {
      speakerOf: () => '[X] ',
    });
    // seedV1 的 run-1 内注入行「插一句」仍为裸 wrapper 包裹
    expect(llm.some((m) => m.role === 'user' && m.content === '<system-reminder>插一句</system-reminder>')).toBe(true);
    expect(llm.some((m) => m.content.includes('[X] <system-reminder>'))).toBe(false);
  });
});

describe('注入卡挂靠契约（ViewRow 时间全序 + 投影层锚定）', () => {
  /** 夹具：无 run 锚直落卡（viewer 域恒值归属）+ agent 发言行 */
  function seedAnchored(conv: string, viewerDomain: boolean): void {
    const domain = viewerDomain ? 'user' : AGENT;
    const dir = sessionDir(ROOT, domain, conv);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      // 直落 context 行（无 run 锚——兜底/存量 memory-snapshot 形态）
      { role: 'context', source: 'memory-snapshot', content: '记忆注入体', agent_id: 'user', message_id: 'ctx-1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 2 },
      { role: 'agent', content: '答', agent_id: AGENT, requestId: 'a', run: 'run-x', message_id: 'a', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3 },
      { role: 'agent', content: '问二', agent_id: 'user', requestId: 'q2', message_id: 'q2', timestamp: Date.parse('2026-11-09T10:01:00.000Z'), seq: 4 },
      { role: 'agent', content: '答二', agent_id: AGENT, requestId: 'a2', run: 'run-y', message_id: 'a2', timestamp: Date.parse('2026-11-09T10:01:10.000Z'), seq: 5 },
      // 尾部直落卡（其后无 agent 发言行——前向回落锚）
      { role: 'context', source: 'memory-delta', content: '尾部记忆', agent_id: AGENT, message_id: 'ctx-2', timestamp: Date.parse('2026-11-09T10:02:00.000Z'), seq: 6 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }

  it('时间全序:尾段行并入 slot 归并,投影输出按 ts 全序(分页窗口 = 时间窗)', () => {
    seedAnchored('conv-anch-1', false);
    const view = foldViewRecords(foldSession(ROOT, 'conv-anch-1'), ROOT, 'conv-anch-1');
    // 直落卡按 ts 落位(不堆尾):ctx-1 在问/答之间,ctx-2 在答二之后
    const at = (mid: string) => view.findIndex((r) => r.message_id === mid);
    expect(at('q')).toBeLessThan(at('ctx-1'));
    expect(at('ctx-1')).toBeLessThan(at('a'));
    expect(at('a2')).toBeLessThan(at('ctx-2'));
    // 全序断言(无时刻守尾行按哨兵参与)
    const key = (r: { timestamp?: number }) => r.timestamp ?? Number.MAX_SAFE_INTEGER;
    for (let i = 1; i < view.length; i++) expect(key(view[i - 1]!) <= key(view[i]!)).toBe(true);
  });

  it('anchor 派生:后续直落卡锚向最近后续 agent 发言行,尾部卡前向回落', () => {
    seedAnchored('conv-anch-2', false);
    const view = foldViewRecords(foldSession(ROOT, 'conv-anch-2'), ROOT, 'conv-anch-2');
    const ctx1 = view.find((r) => r.message_id === 'ctx-1');
    const ctx2 = view.find((r) => r.message_id === 'ctx-2');
    expect(ctx1?.anchor).toBe('a'); // 最近后续 agent 发言行
    expect(ctx2?.anchor).toBe('a2'); // 前向回落(其后无 agent 行)
    // 发言行携带 message_id(锚目标可见)
    expect(view.find((r) => r.content === '答' && r.role === 'assistant')?.message_id).toBe('a');
  });

  it('viewer 域恒值归属归一:v1 存量 user 归属行投出无归属(落盘不动)', () => {
    seedAnchored('conv-anch-3', true);
    // 落盘仍在(agent_id='user' 恒值——读侧归一不改盘)
    const raw = fs.readFileSync(path.join(sessionDir(ROOT, 'user', 'conv-anch-3'), 'messages.jsonl'), 'utf-8');
    expect(raw.includes('"memory-snapshot"')).toBe(true);
    expect(raw.includes('"agent_id":"user"')).toBe(true);
    const view = foldViewRecords(foldSession(ROOT, 'conv-anch-3'), ROOT, 'conv-anch-3');
    const ctx = view.find((r) => r.message_id === 'ctx-1');
    expect(ctx?.agent_id).toBeUndefined(); // 归一为无归属
    expect(ctx?.anchor).toBe('a');
  });

  it('全会话无 agent 发言行 → 无锚(前端降级卡是正确语义)', () => {
    const dir = sessionDir(ROOT, 'user', 'conv-anch-4');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { role: 'context', source: 'memory-snapshot', content: '无锚记忆', agent_id: 'user', message_id: 'ctx-9', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 2 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const view = foldViewRecords(foldSession(ROOT, 'conv-anch-4'), ROOT, 'conv-anch-4');
    expect(view.find((r) => r.message_id === 'ctx-9')?.anchor).toBeUndefined();
  });
});

describe('resume 生命周期行（渲染契约切片 C）', () => {
  it('resume 生命周期行:none 档不进 LLM 回放(机制词集确定性生效),视图在场可刷新恢复', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-resume');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', agent_id: 'user', content: '问', message_id: 'q', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { type: 'context', role: 'context', source: 'resume', content: '上一轮被中断，已原地续跑', agent_id: AGENT, message_id: 'rz1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 2 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: '答', message_id: 'a', requestId: 'a', run: 'run-r', timestamp: Date.parse('2026-11-09T10:00:10.000Z'), seq: 3 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const fold = foldSession(ROOT, 'conv-resume');
    const llm = foldLlmReplay(fold, AGENT, ROOT, 'conv-resume');
    expect(llm.some((m) => m.content.includes('已原地续跑'))).toBe(false); // none——从未进入过模型
    const view = foldViewRecords(fold, ROOT, 'conv-resume');
    const row = view.find((r) => r.source === 'resume');
    expect(row?.bytes).toBe(36); // UTF-8 字节数（cr-2189，码元数 12）；视图在场(label/bytes 数据面)——刷新可恢复
  });
});

describe('驱动行绑定（run 的入站指令行不被在途轮轨迹压住）', () => {
  const T = (s: string): number => Date.parse('2026-12-07T01:05:' + s + '.000Z');
  /** 形态：restart_shell 续跑轮在途时归档请求行落账（busy →
   *  机制信排队），续跑轮收束后整理轮才消费——请求行 = 整理轮的入站指令 */
  // settled=false：整理轮尚无任何行（其首步读历史时的盘面——run 事实未起步）
  function seedDriven(conv: string, settled = true): void {
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: T('00'), seq: 1, delivered: true },
      { type: 'step/content', run: 'run-cont', step: 0, stepId: 'run-cont:0', text: '续跑前段步', timestamp: T('20'), seq: 2 },
      { role: 'context', source: 'archive-review-request', content: '[归档整理] 请提交总结', label: '归档整理请求', agent_id: AGENT, requestId: 'archive-run-1', message_id: 'archive-run-1', timestamp: T('30'), seq: 3 },
      { type: 'step/content', run: 'run-cont', step: 1, stepId: 'run-cont:1', text: '续跑后段步', timestamp: T('31'), seq: 4 },
      { type: 'message', role: 'agent', content: '续跑终稿', agent_id: AGENT, requestId: 'reply-restarted-1', run: 'run-cont', message_id: 'reply-restarted-1', timestamp: T('53'), seq: 5, delivered: 'final' },
      { type: 'run-end', run: 'run-cont', finish: 'completed', origin: 'mechanism', envelopeId: 'restarted-1', timestamp: T('53'), seq: 6 },
      ...(settled ? [
        { type: 'step/content', run: 'run-archive-run-1', step: 0, stepId: 'run-archive-run-1:0', text: '整理中间步', timestamp: T('55'), seq: 7 },
        { type: 'message', role: 'agent', content: '整理完成', agent_id: AGENT, requestId: 'reply-archive-run-1', run: 'run-archive-run-1', message_id: 'reply-archive-run-1', timestamp: T('56'), seq: 8 },
        { type: 'run-end', run: 'run-archive-run-1', finish: 'completed', origin: 'archive', envelopeId: 'archive-run-1', timestamp: T('56'), seq: 9 },
      ] : []),
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }
  const REQ = '[归档整理] 请提交总结';
  const idxOf = (llm: Array<{ content: string }>, s: string): number => llm.findIndex((m) => m.content.includes(s));

  it('后续 run 回放：排队落账的指令行排在其驱动 run 轨迹之前、在途续跑轮整段轨迹之后', () => {
    seedDriven('conv-driven');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-driven'), AGENT, ROOT, 'conv-driven');
    // 按行自身时刻排，请求行会插进续跑轮步流之前——整理轮把上一终稿当对话末尾；
    // 绑定后序：续跑轮整段轨迹（前段步/后段步/终稿）→ 指令行 → 整理轮轨迹
    expect(idxOf(llm, '续跑前段步')).toBeLessThan(idxOf(llm, REQ));
    expect(idxOf(llm, '续跑后段步')).toBeLessThan(idxOf(llm, REQ));
    expect(idxOf(llm, '续跑终稿')).toBeLessThan(idxOf(llm, REQ));
    expect(idxOf(llm, REQ)).toBeLessThan(idxOf(llm, '整理中间步'));
    expect(idxOf(llm, '整理中间步')).toBeLessThan(idxOf(llm, '整理完成'));
  });

  it('整理轮自身回放（excludeRun）：指令行 = 时间线末（当前轮入站）', () => {
    seedDriven('conv-driven-x', false);
    const fold = foldSession(ROOT, 'conv-driven-x');
    const llm = foldLlmReplay(fold, AGENT, ROOT, 'conv-driven-x', undefined, { excludeRun: 'run-archive-run-1' });
    // 盘面无整理 run 事实（首步读历史的形态）——绑定不依赖 fold.runs 在场
    expect(fold.runs.has('run-archive-run-1')).toBe(false);
    expect(idxOf(llm, '续跑终稿')).toBe(llm.length - 2); // 续跑轮整段轨迹在前
    expect(llm.at(-1)?.content).toBe('<system-reminder>' + REQ + '</system-reminder>');
  });

  it('直达形态零漂移：指令行与自身轨迹之间无别的轮末位 → 保持行自身排序键（与 live 数组同序）', () => {
    const dir = sessionDir(ROOT, AGENT, 'conv-direct');
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: T('00'), seq: 1, delivered: true },
      { role: 'context', source: 'event', content: '[定时] 到期做事', agent_id: AGENT, requestId: 'timer-1', message_id: 'timer-1', timestamp: T('10'), seq: 2 },
      { role: 'context', source: 'memory-snapshot', content: '记忆快照', agent_id: AGENT, message_id: 'mem-1', timestamp: T('11'), seq: 3 },
      { type: 'step/content', run: 'run-timer-1', step: 0, stepId: 'run-timer-1:0', text: '定时中间步', timestamp: T('12'), seq: 4 },
      { type: 'message', role: 'agent', content: '定时终稿', agent_id: AGENT, requestId: 'reply-timer-1', run: 'run-timer-1', message_id: 'reply-timer-1', timestamp: T('20'), seq: 5 },
      { type: 'run-end', run: 'run-timer-1', finish: 'completed', origin: 'timer', envelopeId: 'timer-1', timestamp: T('20'), seq: 6 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-direct'), AGENT, ROOT, 'conv-direct');
    expect(idxOf(llm, '[定时] 到期做事')).toBeLessThan(idxOf(llm, '记忆快照'));
    expect(idxOf(llm, '记忆快照')).toBeLessThan(idxOf(llm, '定时中间步'));
    expect(idxOf(llm, '定时中间步')).toBeLessThan(idxOf(llm, '定时终稿'));
  });

  // 会话视图同构——排队落账的归档请求行归口到整理轮（注入卡挂轮），不按
  // 行时刻直落在在途续跑轮步流中间。
  it('视图：请求行归口到驱动 run（run 键 = 整理轮），不重复投直落卡', () => {
    seedDriven('conv-driven-view');
    const view = foldViewRecords(foldSession(ROOT, 'conv-driven-view'), ROOT, 'conv-driven-view');
    const reqRows = view.filter((r) => r.message_id === 'archive-run-1');
    expect(reqRows).toHaveLength(1);
    expect(reqRows[0]).toMatchObject({ role: 'context', run: 'run-archive-run-1', label: '归档整理请求' });
    expect(reqRows[0]?.agent_id).toBe(AGENT);
  });

  // cr-2176 2026-12-29：归档请求行恒归口——整理轮 id 由 requestId 派生且必然
  // 到来；请求刚落、整理轮未起步的窗口此前按直落卡（无 run 键）投影，前端在
  // 首步前走位置启发，与直播帧（archive 行落账即发、同 run 键挂占位轮）不同形。
  it('视图：驱动 run 尚无事实（请求刚落、整理轮未起步）→ 归档请求行仍带整理轮 run 键（尾段直落，前端占位轮承接）', () => {
    seedDriven('conv-driven-view-x', false);
    const view = foldViewRecords(foldSession(ROOT, 'conv-driven-view-x'), ROOT, 'conv-driven-view-x');
    const reqRow = view.find((r) => r.message_id === 'archive-run-1');
    expect(reqRow).toMatchObject({ role: 'context', run: 'run-archive-run-1', label: '归档整理请求' });
    expect(view.filter((r) => r.message_id === 'archive-run-1')).toHaveLength(1); // 不重复投直落卡
  });
});

describe('整理轮残留随本代压缩出清（请求行与整理轮轨迹不占活跃上下文）', () => {
  const T = (sec: string): number => Date.parse('2026-12-10T15:16:00.000Z') + Math.round(Number(sec) * 1000);
  const REQ = '[归档整理] 请提交总结';
  /** 形态：boundarySeq 在残留之前——请求行与整理轮整轮落在
   *  保留尾部，seq 恒大于边界；压缩收束时刻晚于全部残留 */
  /** inFlight = 超窗兜底形态：压缩事件落地时整理轮仍在途（无终稿 / 无 run-end） */
  function seedResidue(conv: string, inFlight = false): void {
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '已归档的旧问', agent_id: 'user', requestId: 'q-old', message_id: 'q-old', timestamp: T('0'), seq: 1, delivered: true },
      { type: 'message', role: 'agent', content: '近期对话终稿', agent_id: AGENT, requestId: 'reply-keep', run: 'run-keep', message_id: 'reply-keep', timestamp: T('10'), seq: 2, delivered: 'final' },
      { type: 'run-end', run: 'run-keep', finish: 'completed', timestamp: T('10'), seq: 3 },
      { role: 'context', source: 'archive-review-request', content: REQ, label: '归档整理请求', agent_id: AGENT, requestId: 'archive-run-1', message_id: 'archive-run-1', timestamp: T('12'), seq: 4 },
      { type: 'step/content', run: 'run-archive-run-1', step: 0, stepId: 'run-archive-run-1:0', text: '整理中间步（含总结全文的调用）', timestamp: T('53'), seq: 5 },
      // 在途形态无摘要行（无提交压缩）；收束形态整理轮终稿 / run-end 在压缩事件之前
      ...(inFlight ? [] : [
        { type: 'message', role: 'agent', content: '整理完成', agent_id: AGENT, requestId: 'reply-archive-run-1', run: 'run-archive-run-1', message_id: 'reply-archive-run-1', timestamp: T('59'), seq: 6, delivered: 'final' },
        { type: 'run-end', run: 'run-archive-run-1', finish: 'completed', origin: 'archive', envelopeId: 'archive-run-1', timestamp: T('59'), seq: 7 },
      ]),
      { type: 'compaction', run: 'c1', boundarySeq: 1, timestamp: T('59.5'), seq: 8 },
      { role: 'context', source: 'archive-summary', content: '会话总结正文', label: '归档总结', agent_id: AGENT, requestId: 'archive-run-1-summary', message_id: 'archive-run-1-summary', timestamp: T('59.9'), seq: 9 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }
  it('后续 run 回放：整理指令、整理轮轨迹与终稿随本代压缩出清；预算内的近期对话与摘要行在场', () => {
    seedResidue('conv-residue');
    const fold = foldSession(ROOT, 'conv-residue');
    const text = foldLlmReplay(fold, AGENT, ROOT, 'conv-residue').map((m) => String(m.content));
    expect(text.some((t) => t.includes('已归档的旧问'))).toBe(false); // 旧代（seq ≤ 边界）
    expect(text.some((t) => t.includes('近期对话终稿'))).toBe(true); // 保留尾部不受残留规则牵连
    expect(text.some((t) => t.includes(REQ))).toBe(false);
    expect(text.some((t) => t.includes('整理中间步'))).toBe(false);
    expect(text.some((t) => t.includes('整理完成'))).toBe(false);
    expect(text.some((t) => t.includes('会话总结正文'))).toBe(true);
    // 视图照常（透明性裁决不变——出清只作用于 LLM 回放与计量）
    const view = foldViewRecords(fold, ROOT, 'conv-residue');
    expect(view.some((r) => r.content === '整理完成')).toBe(true);
  });
  it('整理轮自身回放（excludeRun）：入站指令行不随边界出清（超窗兜底后整理轮仍在途——指令就是本轮任务）', () => {
    seedResidue('conv-residue-x', true);
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-residue-x'), AGENT, ROOT, 'conv-residue-x', undefined, { excludeRun: 'run-archive-run-1' });
    expect(llm.at(-1)?.content).toBe('<system-reminder>' + REQ + '</system-reminder>');
    expect(llm.some((m) => String(m.content).includes('整理中间步'))).toBe(false); // 自身轨迹不双喂

  });
  it('压缩合成 run 判别（isCompactionRun）：<ts>-compaction-<uuid> 命中；整理轮 / 普通 run / 非时间戳前缀 / 非串不命中', () => {
    expect(isCompactionRun('1797671652304' + '-compaction-' + UUID)).toBe(true);
    expect(isCompactionRun('run-archive-run-1')).toBe(false);
    expect(isCompactionRun('run-send-1-abc')).toBe(false);
    expect(isCompactionRun('x-compaction-y')).toBe(false);
    expect(isCompactionRun(undefined)).toBe(false);
  });
});

describe('跨 run 回放带 reasoning', () => {
  // GLM chat template 对无 reasoning 的历史 assistant 恒渲染空 <think></think>，空 think 轮
  // 累计越多越跳过思考；z.ai 前缀缓存以含 reasoning 的序列为键。pushStep 与 live
  // assistantOf 同形带中立键，家族翻译在 provider 边界。
  function seedThinking(conv: string, lastReasoning?: string, finalText?: string): void {
    const dir = sessionDir(ROOT, AGENT, conv);
    fs.mkdirSync(dir, { recursive: true });
    const T = (s: number): number => Date.parse('2026-12-24T00:00:' + String(s).padStart(2, '0') + '.000Z');
    const rows: Array<Record<string, unknown>> = [
      { type: 'session-header', version: 2, createdAt: 't', participants: [AGENT, 'user'], kind: 'user' },
      { type: 'message', role: 'agent', agent_id: 'user', content: '问', message_id: 'q', requestId: 'q', timestamp: T(0), seq: 1 },
      { type: 'step/reasoning', run: 'run-1', step: 0, stepId: 'run-1:0', text: '想零', timestamp: T(1), seq: 2 },
      { type: 'step/tool-call', run: 'run-1', step: 0, stepId: 'run-1:0', toolCallId: 'c1', name: 'read', arguments: '{}', timestamp: T(1), seq: 3 },
      { type: 'step/tool-call-result', run: 'run-1', toolCallId: 'c1', result: { ok: true, output: '内容' }, timestamp: T(2), seq: 4 },
      // 只有 reasoning（无正文无调用）——不跳
      { type: 'step/reasoning', run: 'run-1', step: 1, stepId: 'run-1:1', text: '只思考', timestamp: T(3), seq: 5 },
      // 空 think（reasoning 空串）且无正文无调用——跳
      { type: 'step/reasoning', run: 'run-1', step: 2, stepId: 'run-1:2', text: '', timestamp: T(4), seq: 6 },
      ...(lastReasoning !== undefined ? [{ type: 'step/reasoning', run: 'run-1', step: 3, stepId: 'run-1:3', text: lastReasoning, timestamp: T(5), seq: 7 }] : []),
      { type: 'step/content', run: 'run-1', step: 3, stepId: 'run-1:3', text: '终稿', timestamp: T(5), seq: 8 },
      { type: 'run-end', run: 'run-1', finish: 'completed', timestamp: T(6), seq: 9 },
      { type: 'message', role: 'agent', agent_id: AGENT, content: finalText ?? '终稿', message_id: 'a', requestId: 'a', run: 'run-1', timestamp: T(6), seq: 10 },
    ];
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  }
  it('步 reasoning 随 assistant 回放；只有 reasoning 的步不跳、空 think 步跳；末步无思考时让位终稿行', () => {
    seedThinking('conv-r1975-a');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-r1975-a'), AGENT, ROOT, 'conv-r1975-a');
    expect(llm.map((m) => [m.role, m.content, m.reasoning])).toEqual([
      ['user', '问', undefined],
      ['assistant', '', '想零'],
      ['tool', JSON.stringify({ ok: true, output: '内容' }), undefined],
      ['assistant', '', '只思考'],
      ['assistant', '终稿', undefined],
    ]);
  });
  it('末步有思考且与终稿同文：让位时 reasoning 随终稿行走（终稿只发一次，不丢思考）', () => {
    seedThinking('conv-r1975-b', '末步思考');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-r1975-b'), AGENT, ROOT, 'conv-r1975-b');
    expect(llm).toHaveLength(5);
    expect(llm.filter((m) => m.content === '终稿')).toEqual([{ role: 'assistant', content: '终稿', reasoning: '末步思考' }]);
  });
  it('末步有思考但正文 ≠ 终稿：不让位——末步保 reasoning、终稿另发（无 reasoning）；user 位发言恒不带 reasoning', () => {
    // 终稿正文与末步 content 不同（如终稿经 submit 另写）→ 去重条件不成立，两条都发（回放契约既有形态）
    seedThinking('conv-r1975-c', '末步思考', '终稿改写');
    const llm = foldLlmReplay(foldSession(ROOT, 'conv-r1975-c'), AGENT, ROOT, 'conv-r1975-c');
    expect(llm.map((m) => [m.role, m.content, m.reasoning])).toEqual([
      ['user', '问', undefined],
      ['assistant', '', '想零'],
      ['tool', JSON.stringify({ ok: true, output: '内容' }), undefined],
      ['assistant', '', '只思考'],
      ['assistant', '终稿', '末步思考'],
      ['assistant', '终稿改写', undefined],
    ]);
  });
});
