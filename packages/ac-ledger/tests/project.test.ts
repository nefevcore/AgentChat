// ============================================================
// project.test.ts —— user 终稿层读时投影（projectUserReplay）单测
//
// 终稿层是 agent 域账本的纯读时投影（非落盘派生物）：
//   · user 发言行 = agent 域入站行（agent_id='user'，写权归壳侧）；
//     peer 行 = agent 自著终稿/通知行（判据：requestId 幂等 / run 键单行 /
//     空终稿不投 / 段行与注入行不投）；
//   · 排序键 = 送达时刻优先（deliveredAt ?? 行时间戳；同刻 user 行
//     先于 peer 行——稳定排序）。行时间戳是发言时刻（排队信早于落账），
//     展示序按落账序以保因果。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projectUserReplay } from '../src/project.ts';
import { foldSession, foldUserIm } from '../src/fold.ts';
import { LedgerWriter, sessionDir } from '../src/writer.ts';

const ROOT = path.join('sandbox', 'test-project-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** agent 域 writer 缓存（同 agentId+uuid 恒同实例——requestId 准入门在实例上） */
const writers = new Map<string, LedgerWriter>();
function writerOf(agent: string, uuid: string): LedgerWriter {
  const key = agent + '/' + uuid;
  let w = writers.get(key);
  if (w === undefined) {
    w = new LedgerWriter(sessionDir(ROOT, agent, uuid), { participants: [agent, 'user'], kind: 'user' });
    writers.set(key, w);
  }
  return w;
}

/** user 发言行（壳侧入站落账形态——写权归壳侧） */
async function userSays(agent: string, uuid: string, text: string, requestId: string, ts?: number): Promise<boolean> {
  return writerOf(agent, uuid).deliver({ role: 'agent', content: text, agent_id: 'user', requestId, uuid, ...(ts !== undefined ? { timestamp: ts } : {}) });
}

/** agent 终稿行（自著——run 键 + runMs 透传） */
async function agentFinal(agent: string, uuid: string, text: string, requestId: string, run: string | undefined, ts?: number, runMs?: number): Promise<boolean> {
  return writerOf(agent, uuid).deliver({
    role: 'agent', content: text, agent_id: agent, requestId, uuid,
    ...(run !== undefined ? { run } : {}), ...(runMs !== undefined ? { runMs } : {}),
    ...(ts !== undefined ? { timestamp: ts } : {}),
  });
}

describe('projectUserReplay（读时投影）', () => {
  it('user + peer 投影：入站行投 user、自著终稿投 peer（run/runMs/requestId/timestamp 透传）', async () => {
    const uuid = 'p-basic';
    await userSays('alpha', uuid, '第一问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'));
    await agentFinal('alpha', uuid, '终稿回复', 'reply-q-1', 'run-9', Date.parse('2026-11-09T10:00:01.000Z'), 4200);
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay).toHaveLength(2);
    expect(replay[0]).toMatchObject({ role: 'user', agentId: 'user', content: '第一问', requestId: 'q-1', timestamp: Date.parse('2026-11-09T10:00:00.000Z') });
    expect(replay[0]!.run).toBeUndefined();
    expect(replay[1]).toMatchObject({ role: 'peer', agentId: 'alpha', content: '终稿回复', run: 'run-9', runMs: 4200, requestId: 'reply-q-1' });
    // 行时刻在场：读面历史排序的事实键（epoch ms）
    expect(typeof replay[0].timestamp).toBe('number');
    expect(typeof replay[1].timestamp).toBe('number');
    // 行级 seq 透传（agent 域 seq 空间）
    expect(typeof replay[0].seq).toBe('number');
    expect(typeof replay[1].seq).toBe('number');
  });

  /** 手写行面（writer 只随显式声明落 deliveredAt——交叉序/缺席形态须直写盘） */
  const writeRaw = (uuid: string, rows: Array<Record<string, unknown>>): void => {
    const dir = sessionDir(ROOT, 'alpha', uuid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['alpha', 'user'], kind: 'user' },
      ...rows,
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };

  // 排序键 = 送达时刻优先（deliveredAt ?? timestamp）——排队信按实际进入
  // 会话的位置落位（展示序 = 落账序）。
  it('排序：送达时刻升序（deliveredAt 与发言时刻交叉时以落账序为准）', () => {
    const uuid = 'p-order';
    writeRaw(uuid, [
      { type: 'message', role: 'agent', content: '终稿', agent_id: 'alpha', requestId: 'r-1', run: 'run-1', message_id: 'r-1', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), deliveredAt: 1, seq: 1 },
      { type: 'message', role: 'agent', content: '同刻问', agent_id: 'user', requestId: 'q-same', message_id: 'q-same', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), deliveredAt: 2, seq: 2 },
      // 排队信：发送时刻更早，落账在最后
      { type: 'message', role: 'agent', content: '更早问', agent_id: 'user', requestId: 'q-early', message_id: 'q-early', timestamp: Date.parse('2026-11-09T09:59:59.000Z'), deliveredAt: 3, seq: 3 },
    ]);
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => [r.role, r.content])).toEqual([
      ['peer', '终稿'],
      ['user', '同刻问'],
      ['user', '更早问'],
    ]);
  });

  it('存量行缺席 deliveredAt：回落发言时刻；同刻 user 行先于 peer 行（稳定排序）', () => {
    const uuid = 'p-order-legacy';
    writeRaw(uuid, [
      { type: 'message', role: 'agent', content: '终稿', agent_id: 'alpha', requestId: 'r-1', run: 'run-1', message_id: 'r-1', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 1 },
      { type: 'message', role: 'agent', content: '同刻问', agent_id: 'user', requestId: 'q-same', message_id: 'q-same', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 2 },
      { type: 'message', role: 'agent', content: '更早问', agent_id: 'user', requestId: 'q-early', message_id: 'q-early', timestamp: Date.parse('2026-11-09T09:59:59.000Z'), seq: 3 },
    ]);
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => [r.role, r.content])).toEqual([
      ['user', '更早问'],
      ['user', '同刻问'], // 同刻：user 行先于 peer 行
      ['peer', '终稿'],
    ]);
  });

  it('requestId 幂等：同键入站重发短路（落账准入）+ 同键行不重复投影', async () => {
    const uuid = 'p-dedup';
    expect(await userSays('alpha', uuid, '问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'))).toBe(true);
    expect(await userSays('alpha', uuid, '问（重投）', 'q-1', Date.parse('2026-11-09T10:00:01.000Z'))).toBe(false);
    // 跨域同键（同一消息落两端域）也只投一行
    await userSays('beta', uuid, '问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'));
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({ role: 'user', content: '问' });
  });

  it('run 键单行：同 run 空 content 终稿不投、非空终稿投一行', async () => {
    const uuid = 'p-run';
    await agentFinal('alpha', uuid, '', 'orphan-r', 'run-r', Date.parse('2026-11-09T10:00:00.000Z'));
    await agentFinal('alpha', uuid, '真终稿', 'reply-r', 'run-r', Date.parse('2026-11-09T10:00:01.000Z'));
    await agentFinal('alpha', uuid, '同 run 第二稿', 'reply-r2', 'run-r', Date.parse('2026-11-09T10:00:02.000Z'));
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({ role: 'peer', content: '真终稿', run: 'run-r' });
  });

  it('段行 / 注入行不投影（steps 联查与注入卡归口读面 view 组装）', async () => {
    const uuid = 'p-seg';
    await agentFinal('alpha', uuid, '终稿', 'r-1', 'run-1', Date.parse('2026-11-09T10:00:02.000Z'));
    const file = path.join(sessionDir(ROOT, 'alpha', uuid), 'messages.jsonl');
    fs.appendFileSync(file, [
      JSON.stringify({ role: 'agent', content: '', agent_id: 'alpha', run: 'run-1', source: 'segment', steps: [{ content: '步' }], message_id: 'seg-run-1-0', timestamp: Date.parse('2026-11-09T10:00:00.000Z'), seq: 90 }),
      JSON.stringify({ role: 'agent', content: '插队消息', agent_id: 'alpha', run: 'run-1', source: 'inject', requestId: 'send-1', message_id: 'inj-1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 91 }),
      JSON.stringify({ role: 'agent', content: '', agent_id: 'alpha', run: 'run-1', source: 'material', message_id: 'seg-run-1-2', timestamp: Date.parse('2026-11-09T10:00:01.500Z'), seq: 92 }),
    ].join('\n') + '\n', 'utf-8');
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => r.content)).toEqual(['终稿']);
  });

  it('restarted-* 通知按 context 行落盘——replay 不投影（无 legacy 滤除分支）', async () => {
    const uuid = 'p-restart';
    await userSays('alpha', uuid, '正常问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'));
    // 现行词形直接落盘（归一工具的产物形态）——user replay 天然不投 context 行
    const file = path.join(sessionDir(ROOT, 'alpha', uuid), 'messages.jsonl');
    fs.appendFileSync(file, JSON.stringify({
      role: 'context', source: 'event', content: '壳已重启完成（归一后形态）',
      agent_id: 'alpha', requestId: 'restarted-legacy-1', uuid,
      message_id: 'restarted-legacy-1', timestamp: Date.parse('2026-11-09T10:00:01.000Z'), seq: 2,
    }) + '\n', 'utf-8');
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => r.content)).toEqual(['正常问']);
  });

  it('对桶键 pair：两 agent 域并读（双方终稿 + 双端入站 user 行同键归一）', async () => {
    const uuid = 'alpha~beta';
    // 同一条 user 消息落两端域（同 requestId——归一投一行）
    await userSays('alpha', uuid, '群里问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'));
    await userSays('beta', uuid, '群里问', 'q-1', Date.parse('2026-11-09T10:00:00.000Z'));
    await agentFinal('alpha', uuid, 'alpha 终稿', 'ra-1', 'run-a', Date.parse('2026-11-09T10:00:01.000Z'));
    await agentFinal('beta', uuid, 'beta 终稿', 'rb-1', 'run-b', Date.parse('2026-11-09T10:00:02.000Z'));
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => [r.role, r.agentId, r.content])).toEqual([
      ['user', 'user', '群里问'],
      ['peer', 'alpha', 'alpha 终稿'],
      ['peer', 'beta', 'beta 终稿'],
    ]);
  });

  // ── 投递契约出站行（user 桩 send() 先 durable 后投递——expectsInbound 打标）──
  const T = Date.parse('2026-12-27T10:00:00.000Z');
  /** user 域出站行（user 桩 writeOutboundRow 落账形态；expectsInbound = 契约行） */
  async function userOutbound(uuid: string, text: string, requestId: string, ts: number, expectsInbound: boolean): Promise<boolean> {
    return writerOf('user', uuid).deliver({
      role: 'agent', content: text, agent_id: 'user', requestId, uuid, delivered: true, timestamp: ts,
      ...(expectsInbound ? { expectsInbound: true as const } : {}),
    });
  }

  it('契约出站行在途不投影：排队中 / 队列已删（无接收方事实）不进终稿层；入站行落账后投一条带送达时刻', async () => {
    const uuid = 'p-pending';
    await userOutbound(uuid, '排队问', 'send-1', T, true);
    await userOutbound(uuid, '已删问', 'send-2', T + 1, true);
    expect(projectUserReplay(ROOT, uuid)).toEqual([]);
    // IM 视图 = user 域直读投递事实流——在途行照常在场（不删行）
    expect(foldUserIm(foldSession(ROOT, uuid)).map((r) => r.content)).toEqual(['排队问', '已删问']);
    // 接收方消费（排队消费点落账：入站行带送达时刻）→ 去重后只投一行，按送达时刻
    await writerOf('alpha', uuid).deliver({ role: 'agent', content: '排队问', agent_id: 'user', requestId: 'send-1', uuid, deliveredAt: T + 5000 });
    const replay = projectUserReplay(ROOT, uuid);
    expect(replay.map((r) => [r.role, r.content, r.requestId])).toEqual([['user', '排队问', 'send-1']]);
    expect(replay[0]!.deliveredAt).toBe(T + 5000);
  });

  it('IM 视图作答行透传 payload（ask 作答出站行的问答 Q/A——前端 QA 气泡判据；cr-2194）', async () => {
    const uuid = 'p-ask-answer';
    const payload = { interactionId: 'dur-1', outcome: 'answered', questions: [{ question: '前缀用哪个？' }], answers: ['ZSD_CTO'] };
    await writerOf('user', uuid).deliver({
      role: 'agent', content: '- 「前缀用哪个？」: ZSD_CTO', agent_id: 'user', requestId: 'send-a', uuid, delivered: true, timestamp: T, payload,
    });
    await userOutbound(uuid, '普通发言', 'send-b', T + 1, false);
    // 作答行带 payload（前端 isAskAnswer → QA 气泡）；普通出站行不落键（回落纯文本气泡）
    expect(foldUserIm(foldSession(ROOT, uuid)).map((r) => [r.role, r.content, r.payload])).toEqual([
      ['user', '- 「前缀用哪个？」: ZSD_CTO', payload],
      ['user', '普通发言', undefined],
    ]);
  });

  it('steer 消费事实：注入记录带同 requestId（无入站行）→ 契约出站行照投', async () => {
    const uuid = 'p-steer';
    await userOutbound(uuid, '插话', 'send-s', T, true);
    expect(projectUserReplay(ROOT, uuid)).toEqual([]);
    await agentFinal('alpha', uuid, '终稿', 'reply-1', 'run-1', T + 10);
    fs.appendFileSync(path.join(sessionDir(ROOT, 'alpha', uuid), 'messages.jsonl'), JSON.stringify(
      { type: 'inject', run: 'run-1', content: '插话', requestId: 'send-s', injectSource: 'steer', timestamp: T + 5, seq: 90 },
    ) + '\n', 'utf-8');
    expect(projectUserReplay(ROOT, uuid).map((r) => [r.role, r.content])).toEqual([['user', '插话'], ['peer', '终稿']]);
  });

  it('未打标出站行（扇出 / 作答——投递归调用方）无接收方事实照常投影', async () => {
    const uuid = 'p-unmarked';
    await userOutbound(uuid, '作答', 'ask-1', T, false);
    expect(projectUserReplay(ROOT, uuid).map((r) => r.content)).toEqual(['作答']);
  });

});
