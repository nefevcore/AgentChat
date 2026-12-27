// ============================================================
// user 壳半边端到端——真子进程壳 + 邮局真投递 + user 壳桩（宿主内极薄）：
//   ① user send 全链：签发（UUIDv7）→ 邮局 dispatch → 壳 ipc 直投 →
//      conversation 全链（mock run + 账本终稿）→ 终稿回链通知；
//      发言行 = agent 域入站行，终稿层经 projectUserReplay 读时投影
//      （无 viewer 物化账本）；
//   ② 多轮：同 uuid 续聊，历史延续；
//   ③ 幂等：同 requestId 重发 → 壳 deduped + agent 域不重复入账。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { socketPathFor, makeEnvelope, waitForShellReady, type AnyEnvelope, type Envelope } from 'ac-envelope-core';
import { PostOffice } from 'ac-post-office';
import { UserStub } from '../user-stub.ts';
import { assembleUserImView, readLedger } from 'ac-ledger';
import { writeAgentConfig } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-user-e2e-' + process.pid);
const BOOT = fileURLToPath(new URL('../../shell/boot.ts', import.meta.url));
const CATALOG = fileURLToPath(new URL('../../catalog/row-catalog.json', import.meta.url));
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
const spawned: ChildProcess[] = [];
afterEach(() => {
  for (const c of spawned.splice(0)) {
    try { if (c.exitCode === null) c.kill('SIGKILL'); } catch { /* 已退出 */ }
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// v3 播种（boot 对 config.json-only 旧形态 fail-loud——「先迁移」）
function seedConfig(agentId: string): void {
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  writeAgentConfig(ROOT, { id: agentId, model: 'mock' });
}

async function spawnShell(agentId: string): Promise<{ child: ChildProcess; hint: string }> {
  const child = spawn(process.execPath, ['--experimental-strip-types', BOOT,
    '--data-root', path.resolve(ROOT), '--agent-id', agentId, '--catalog', CATALOG,
    // 邮局地址 = socketPathFor（win32 named pipe / posix .sock——与 PostOffice 构造同源）
    '--mock-provider', '1', '--post-office', socketPathFor(path.resolve(ROOT), 'post-office')],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  spawned.push(child);
  child.stdout.on('data', () => {}); // 排水防反压（就绪信号不走 stdout，但管道不排会反压壳）
  const lock = await waitForShellReady(path.join(ROOT, 'agents', agentId), 25_000);
  return { child, hint: lock.transportHint };
}

describe('user 壳半边端到端', () => {
  it('user send 全链 + 终稿回链（UUIDv7 签发 / 读时投影）', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const user = new UserStub(po, ROOT);
    user.start();
    const { hint } = await spawnShell('alpha');
    po.reach.markReachable('alpha', hint);
    try {
      // user 发言（UUIDv7 签发 + 邮局投递；发言行由壳落 agent 域入站行）
      const { uuid, dispatched } = await user.send('alpha', '第一问');
      expect(uuid).toMatch(/-7/); // UUIDv7 签发
      expect(dispatched[0]).toMatchObject({ to: 'alpha', channel: 'direct' });
      // 等终稿回链：agent 域账本出现终稿行（mock 回声）——终稿层经 projectUserReplay 读时投影
      const adir = path.join(ROOT, 'agents', 'alpha', 'sessions', uuid);
      const deadline = Date.now() + 10_000;
      let arows: ReturnType<typeof readLedger>['rows'];
      for (;;) {
        arows = readLedger(adir).rows
          .filter((r) => 'role' in r && r.source !== 'segment' && r.source !== 'inject'); // v2 相位/run-end 行运行时无 role（类型必填——in 判真实）
        if (arows.length >= 2) break;
        if (Date.now() > deadline) throw new Error('终稿未回链：' + JSON.stringify(arows));
        await new Promise((r) => setTimeout(r, 100));
      }
      // datetime 精简树注入照常——首轮 mock 回显时间行（含 HH:MM）
      expect(arows.map((r) => r.content)).toEqual(['第一问', expect.stringMatching(/^\[mock 回复 <system-reminder>\[当前时间\] \d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2}<\/system-reminder>\]$/)]);
      // 读时投影：user 视角终稿层 = agent 域账本纯函数
      const replay = user.replay(uuid);
      expect(replay.map((r) => r.content)).toEqual(['第一问', expect.stringMatching(/^\[mock 回复 <system-reminder>\[当前时间\] \d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2}<\/system-reminder>\]$/)]);
      // run 键盖戳：投影行 run 与 agent 终稿行 run 一致——webui
      // history 按此联查 agent journal 带出思考/工具卡。
      expect(replay[1].run).toBe(arows[1].run);
      // 契约出站行打标：user 域出站行 expectsInbound——终稿层据此把尚无接收方
      // 消费事实的行（忙态排队 / 队列已删）视为在途不投影
      const urow = readLedger(path.join(ROOT, 'agents', 'user', 'sessions', uuid)).rows
        .find((r) => r.role === 'agent' && (r as { agent_id?: string }).agent_id === 'user');
      expect(urow).toMatchObject({ requestId: expect.any(String), expectsInbound: true });
    } finally {
      user.stop();
      await po.close();
    }
  }, 45_000);

  it('多轮续聊 + 幂等：同 uuid 第二问 / 重发不重复入账', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const user = new UserStub(po, ROOT);
    user.start();
    const { hint } = await spawnShell('alpha');
    po.reach.markReachable('alpha', hint);
    try {
      const first = await user.send('alpha', '第一问');
      // 等待面 = agent 域账本（读时投影的底座）；相位/run-end 行运行时无 role，
      // 终稿层只看发言行（段行/注入行不计）
      const adir = path.join(ROOT, 'agents', 'alpha', 'sessions', first.uuid);
      const talkRows = (): ReturnType<typeof readLedger>['rows'] =>
        readLedger(adir).rows.filter((r) => 'role' in r && r.source !== 'segment' && r.source !== 'inject'); // v2 相位/run-end 行运行时无 role
      const waitRows = async (n: number): Promise<void> => {
        const deadline = Date.now() + 10_000;
        for (;;) {
          if (talkRows().length >= n) return;
          if (Date.now() > deadline) throw new Error('等待 ' + n + ' 行超时：' + JSON.stringify(talkRows()));
          await new Promise((r) => setTimeout(r, 100));
        }
      };
      await waitRows(2);
      // 第二问（同 uuid 续聊）
      const second = await user.send('alpha', '第二问', { uuid: first.uuid });
      expect(second.uuid).toBe(first.uuid);
      // 首轮 mock 回显时间行（datetime 精简树注入）；同小时第二轮锚已定不重注——回显用户消息
      const ANSWER = /^\[mock 回复 <system-reminder>\[当前时间\] \d{4}-\d{2}-\d{2} 周[日一二三四五六] \d{2}:\d{2}<\/system-reminder>\]$/;
      const replayOf = (): string[] => user.replay(first.uuid).map((r) => r.content);
      // 等双域归并后的「两问两答」形态而非 agent 域行数——replay 按 ts 归并
      // user 域（出站=send 时刻）与 agent 域；终稿回信须带 sentAt，否则 user 域
      // 入站行回落落行时刻，满载下晚于第二问出站行 → 答一被排到第二问之后
      const shapeDeadline = Date.now() + 10_000;
      while (replayOf().length < 4) {
        if (Date.now() > shapeDeadline) throw new Error('两问两答未就位：' + JSON.stringify(replayOf()));
        await new Promise((r) => setTimeout(r, 100));
      }
      const replay = user.replay(first.uuid);
      expect(replay.map((r) => r.content)).toEqual(['第一问', expect.stringMatching(ANSWER), '第二问', '[mock 回复 第二问]']);
      // 双域时刻口径锁：user 域答一入站行 timestamp = agent 域终稿行 timestamp
      //（终稿时刻单源——回信 sentAt 与终稿行 timestamp 同值），不随投递延迟漂移
      const udir = path.join(ROOT, 'agents', 'user', 'sessions', first.uuid);
      const q1 = readLedger(udir).rows.find((r) => r.role === 'agent' && (r as { agent_id?: string }).agent_id === 'user' && r.content === '第一问')!;
      const replyId = 'reply-' + (q1 as { requestId: string }).requestId;
      const agentFinal = talkRows().find((r) => (r as { requestId?: string }).requestId === replyId);
      const userInbound = readLedger(udir).rows.find((r) => (r as { requestId?: string }).requestId === replyId);
      expect(agentFinal).toBeDefined();
      expect(userInbound).toBeDefined();
      expect(userInbound?.timestamp).toBe(agentFinal?.timestamp);
      // 幂等：同 requestId 重投 → 接收方去重不重复入账（壳收信面
      // AdmissionGate + ledger writer 双层承载——user 桩无本地账本，
      // 幂等锚全在 agent 域入站行）
      const dupReq = 'dup-e2e';
      await user.send('alpha', '幂等问', { uuid: first.uuid, requestId: dupReq });
      // 先等首投的入站行落账（落账在壳侧异步——计数基准须等行在场）
      const landed = Date.now() + 10_000;
      while (!user.replay(first.uuid).some((r) => r.role === 'user' && r.content === '幂等问')) {
        if (Date.now() > landed) throw new Error('幂等问入站行未落账：' + JSON.stringify(user.replay(first.uuid)));
        await new Promise((r) => setTimeout(r, 100));
      }
      const before = user.replay(first.uuid).filter((r) => r.role === 'user').length;
      // 直接重发同一信封（邮局 dispatch → 壳 AdmissionGate 去重 → ack fresh:false）
      const dup = await user.send('alpha', '幂等问', { uuid: first.uuid, requestId: dupReq });
      expect(dup.dispatched[0]).toMatchObject({ ack: { ack: dupReq, fresh: false } }); // 壳侧去重
      const after = user.replay(first.uuid).filter((r) => r.role === 'user').length;
      expect(after).toBe(before); // agent 域入站行未增（壳侧幂等）
    } finally {
      user.stop();
      await po.close();
    }
  }, 45_000);
});

describe('会话新行通知（onAppend 回调——宿主装配点连 ctx.emit）', () => {
  it('send 投递后触发（uuid 载荷——发言行由壳落 agent 域，通知 = 宜失效语义）', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const seen: string[] = [];
    const user = new UserStub(po, ROOT, (uuid) => { seen.push(uuid); });
    user.start();
    try {
      const { uuid } = await user.send('alpha', '通知问');
      expect(seen).toEqual([uuid]); // 投递完成 → 通知一次
      // 无对端壳在场：dispatch 无 ack 也无终稿回链——仅投递通知
    } finally {
      user.stop();
      await po.close();
    }
  });

  it('终稿通知信到达后触发（receive → agent 域行已 durable，通知缓存面失效）', async () => {
    seedConfig('beta');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const seen: string[] = [];
    const user = new UserStub(po, ROOT, (uuid) => { seen.push(uuid); });
    user.start();
    try {
      const { uuid } = await user.send('beta', '首问');
      seen.length = 0; // 排除 send 投递通知
      // agent 域账本手工落终稿行（模拟壳写者）→ 直投终稿通知信封给 user 端点
      const adir = path.join(ROOT, 'agents', 'beta', 'sessions', uuid);
      fs.mkdirSync(adir, { recursive: true });
      fs.writeFileSync(path.join(adir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 1, createdAt: '2026-11-02T00:00:00.000Z', participants: ['beta', 'user'], kind: 'agent' }),
        JSON.stringify({ role: 'agent', message_id: uuid + '-f1', agent_id: 'beta', content: '终稿回复', timestamp: Date.parse('2026-11-02T00:00:01.000Z') }),
      ].join('\n') + '\n', 'utf-8');
      const ack = await po.dispatch(makeEnvelope({
        uuid, requestId: 'fin-' + uuid, sender: 'beta', to: 'user',
        payload: { text: '终稿回复' },
      }));
      expect(ack[0]).toMatchObject({ to: 'user', channel: 'local' });
      expect(seen).toEqual([uuid]); // 终稿信到达 → 通知一次（纯通知）
    } finally {
      user.stop();
      await po.close();
    }
  });
});

describe('独立私信直播帧（onStandalone——send_agent(to:user) 非回信信封）', () => {
  it('非回信信封 → 出帧（message_id = requestId 幂等锚）；回信信封（payload.run）跳过', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const frames: Array<{ agentId: string; text: string; requestId: string; uuid: string }> = [];
    const user = new UserStub(po, ROOT, undefined, (agentId, text, requestId, uuid) => {
      frames.push({ agentId, text, requestId, uuid });
    });
    user.start();
    try {
      const conv = 'alpha~user';
      // 独立私信（send_agent(to:'user') 的跨壳信封形态：payload 无 run）
      await po.dispatch(makeEnvelope({
        uuid: conv, requestId: 'sa-1', sender: 'alpha', to: 'user',
        payload: { text: '定时汇报：今日事项已完成' },
      }));
      expect(frames).toEqual([
        { agentId: 'alpha', text: '定时汇报：今日事项已完成', requestId: 'sa-1', uuid: conv },
      ]);
      // 回信信封（postReply 形态：payload.run 在场）→ 不出帧（run/settled 已计）
      await po.dispatch(makeEnvelope({
        uuid: conv, requestId: 'reply-x', sender: 'alpha', to: 'user',
        payload: { text: '终稿', run: 'run-x' },
      }));
      expect(frames).toHaveLength(1);
    } finally {
      user.stop();
      await po.close();
    }
  });
});

// IM 视图 = user 账本直读——群账本同住 user 域：writeOutbound（user
// 群发 / ask 作答出站行）+ 群广播收信（成员发言/终稿补投 user 端点）落
// agents/user/sessions/<gid>/ 并走群帧面（不走私信帧）。
describe('群 IM 账本（user 桩 = user 域唯一写者）', () => {
  // ask 作答出站行携带问答载荷（前端 QA 气泡数据面）——随行落盘、幂等键不变
  it('writeOutbound 带 payload → user 域出站行携带 payload', async () => {
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const user = new UserStub(po, ROOT);
    user.start();
    try {
      const uuid = 'ask-e2e';
      await user.writeOutbound(uuid, '- 「继续？」: 是', {
        requestId: 'ask-dur-1',
        payload: { interactionId: 'dur-1', questions: [{ question: '继续？', options: ['是', '否'] }], answers: ['是'], outcome: 'answered' },
      });
      const { rows } = readLedger(path.join(ROOT, 'agents', 'user', 'sessions', uuid));
      expect(rows.find((r) => r.requestId === 'ask-dur-1')).toMatchObject({
        agent_id: 'user', delivered: true, payload: { interactionId: 'dur-1', outcome: 'answered', answers: ['是'] },
      });
    } finally {
      user.stop();
      await po.close();
    }
  });

  it('writeOutbound 落 gid 桶出站行（agent_id=user + delivered + requestId 幂等）；成员发言广播入站落同桶 + onGroupPost、不出私信帧', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const standalone: unknown[] = [];
    const posts: Array<{ groupId: string; post: Record<string, unknown> }> = [];
    const user = new UserStub(po, ROOT, undefined, (...a: unknown[]) => { standalone.push(a); }, (groupId, post) => { posts.push({ groupId, post }); });
    user.start();
    try {
      const gid = 'g-e2e';
      // 群名册（群行 syncRegistry 同形）：gid 桶多发送方共享——sender 须在名册内
      po.registry.setRoster(gid, ['user', 'alpha', 'beta']);
      const req = await user.writeOutbound(gid, '大家好', { requestId: 'g-r1' });
      expect(req).toBe('g-r1');
      // 同键重发幂等（writer requestId 门——行数不变）
      await user.writeOutbound(gid, '大家好', { requestId: 'g-r1' });
      // 群广播入站（宿主 group/send 成员路 / 壳 GroupShim.send 的补投信封形态）
      await po.dispatch(makeEnvelope({ uuid: gid, requestId: 'g-r2', sender: 'alpha', to: 'user', payload: { text: 'alpha 说', broadcast: true } }));
      await po.dispatch(makeEnvelope({ uuid: gid, requestId: 'g-r3', sender: 'beta', to: 'user', payload: { text: 'beta 说', broadcast: true } }));
      const { rows } = readLedger(path.join(ROOT, 'agents', 'user', 'sessions', gid));
      expect(rows.filter((r) => r.role === 'agent').map((r) => [r.agent_id, r.content, r.requestId, r.delivered, r.run])).toEqual([
        ['user', '大家好', 'g-r1', true, undefined],
        ['alpha', 'alpha 说', 'g-r2', true, undefined],
        ['beta', 'beta 说', 'g-r3', true, undefined],
      ]);
      // 群帧面：两条成员发言各一次（出站行不经此面）；私信帧零次
      expect(posts).toEqual([
        { groupId: gid, post: { from: 'alpha', content: 'alpha 说', requestId: 'g-r2' } },
        { groupId: gid, post: { from: 'beta', content: 'beta 说', requestId: 'g-r3' } },
      ]);
      expect(standalone).toHaveLength(0);
      // im 档读面（group/history 同原语）：gid 桶直读
      expect(assembleUserImView(ROOT, gid).map((r) => [r.role, r.agent_id, r.content])).toEqual([
        ['user', undefined, '大家好'],
        ['assistant', 'alpha', 'alpha 说'],
        ['assistant', 'beta', 'beta 说'],
      ]);
    } finally {
      user.stop();
      await po.close();
    }
  });
});

describe('user 域落账（桩 = user 域唯一写者）', () => {
  it('收信落 agents/user/sessions/<uuid>/：入站行 agent_id=sender + delivered；回信信封 run/runMs 透传；机制信 context+event；requestId 幂等', async () => {
    seedConfig('alpha');
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const user = new UserStub(po, ROOT);
    user.start();
    try {
      const conv = 'alpha~user';
      // ① 独立私信（send_agent(to:'user') 跨壳信封形态）
      await po.dispatch(makeEnvelope({
        uuid: conv, requestId: 'sa-1', sender: 'alpha', to: 'user',
        payload: { text: '中途通报' },
      }));
      // ② 终稿回信（postReply 形态：run + runMs 随信）
      await po.dispatch(makeEnvelope({
        uuid: conv, requestId: 'reply-q1', sender: 'alpha', to: 'user',
        payload: { text: '终稿正文', run: 'run-q1', runMs: 4200 },
      }));
      // ③ 同键重投 → 幂等（requestId 准入）
      // （机制信不投 user——事件信封没有 user 收信面）
      await po.dispatch(makeEnvelope({
        uuid: conv, requestId: 'sa-1', sender: 'alpha', to: 'user',
        payload: { text: '中途通报（重投）' },
      }));
      const rows = readLedger(path.join(ROOT, 'agents', 'user', 'sessions', conv)).rows;
      const speech = rows.filter((r) => r.role === 'agent');
      expect(speech).toHaveLength(2); // sa-1 / reply-q1（sa-1 重投去重）
      const sa = speech.find((r) => r.requestId === 'sa-1')!;
      expect(sa).toMatchObject({ agent_id: 'alpha', content: '中途通报', uuid: conv, delivered: true });
      expect(sa.run).toBeUndefined();
      const reply = speech.find((r) => r.requestId === 'reply-q1')!;
      expect(reply).toMatchObject({ agent_id: 'alpha', content: '终稿正文', run: 'run-q1', runMs: 4200, delivered: true });
      // v2 词形判别（头行经 reader 剥离——判 message 行 type 键）
      expect(speech.every((r) => (r as { type?: string }).type === 'message')).toBe(true);
    } finally {
      user.stop();
      await po.close();
    }
  });
});

// 多模态附件旁路：UserStub 是 deliver → 壳侧入站行的唯一信道——send 选项
// 不带 attachments 时图片只剩 [附件] 文本行。
describe('附件旁路（send 携带 attachments 随信封透传）', () => {
  it('UserSendOptions.attachments → 信封 payload；无附件形态零键', async () => {
    const po = new PostOffice({ dataRoot: ROOT });
    await po.listen();
    const user = new UserStub(po, ROOT);
    const seen: AnyEnvelope[] = [];
    po.registerLocal('alpha', async (env) => { seen.push(env); return { ack: env.requestId, fresh: true }; });
    try {
      const atts = [{ kind: 'image' as const, ref: 'files/alpha/_tmp/a.png', mime: 'image/png' }];
      const { uuid, dispatched } = await user.send('alpha', '看图', { attachments: atts });
      expect(dispatched[0]).toMatchObject({ to: 'alpha', channel: 'local' });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ uuid, sender: 'user', to: 'alpha' });
      expect(seen[0]!.payload).toEqual({ text: '看图', attachments: atts });
      // 普通消息不背包（空键也不许——GLM additionalProperties:false 口径）
      seen.length = 0;
      await user.send('alpha', '纯文本');
      expect((seen[0]!.payload as { attachments?: unknown }).attachments).toBeUndefined();
    } finally {
      user.stop();
      await po.close();
    }
  });
});
