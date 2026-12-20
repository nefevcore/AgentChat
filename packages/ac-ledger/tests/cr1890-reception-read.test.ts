// cr-1890 判定会话读面：重定向表并入全域读面 + 通道通信账行归位
//（reception-web-entry-plan B1 根因——此前 WebUI 对 reception 判定会话只见
// user 域回信行：conversationDirs 不认 meta/session-redirects.json）
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { conversationDirs } from '../src/manage.ts';
import { assembleSessionView, historyView } from '../src/view.ts';
import { projectUserReplay } from '../src/project.ts';
import { foldSession, foldWithoutChannelEcho } from '../src/fold.ts';

const ROOT = path.join('sandbox', 'test-ledger-cr1890-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const CONV = '01a224ab-f29e-760d-a35c-cccae9a87962';
const T0 = Date.parse('2026-12-16T11:35:00.000Z');

function writeLines(dir: string, rows: Array<Record<string, unknown>>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

/** 三卷夹具：处理账真身（判定者 run）/ user 域（运营者发言）/ 通道通信账 */
function seed(): void {
  fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'session-redirects.json'), JSON.stringify({
    [CONV]: { session: 'reception/sessions/' + CONV, delegation: 'reception/delegations/' + CONV },
    ghost: { session: 'reception/sessions/ghost' },
    escape: { session: '../outside' },
  }));
  writeLines(path.join(ROOT, 'reception', 'sessions', CONV), [
    { type: 'session-header', version: 2, createdAt: 'x', participants: ['admin', 'host'], kind: 'private' },
    { type: 'context', role: 'context', source: 'event', content: '[入向消息 · qq-main] 来自 风栗', agent_id: 'admin', origin: 'inbound', message_id: 'ev-1', timestamp: T0 + 10 },
    { type: 'message', role: 'agent', content: '收到，已派活。', agent_id: 'admin', run: 'run-inbound-1', requestId: 'a1', message_id: 'a1', timestamp: T0 + 20_000 },
  ]);
  writeLines(path.join(ROOT, 'reception', 'delegations', CONV), [
    { type: 'session-header', version: 2, createdAt: 'x', participants: ['channel:qq-main', 'reception'], kind: 'agent' },
    // cr-1447 前的入站 message 落形（读侧归一为 context im-inbound）
    { type: 'message', role: 'agent', content: '[入] 风栗: <旧形入站>', agent_id: 'channel:qq-main', requestId: 'qq-main-in-1', message_id: 'qq-main-in-1', origin: 'inbound', source: 'im-inbound', timestamp: T0 - 60_000 },
    // 现行入站 context 行
    { type: 'context', role: 'context', content: '看下 CI 为什么红了', agent_id: 'channel:qq-main', requestId: 'qq-main-in-2', origin: 'inbound', source: 'im-inbound', delivered: true, payload: { channel: 'qq-main', platform: 'qqbot', openid: 'OPENID-A', name: '风栗', platformMessageId: 'MSG-7f21', direction: 'in' }, message_id: 'qq-main-in-2', timestamp: T0 },
    // 出向回执（通道侧回声——视图不重投）
    { type: 'message', role: 'agent', content: '[出→OPENID-A…] 收到，已派活。', agent_id: 'reception', requestId: 'qq-main-in-2-out-1', origin: 'inbound', source: 'im-outbound', delivered: true, message_id: 'qq-main-in-2-out-1', timestamp: T0 + 20_001 },
  ]);
  writeLines(path.join(ROOT, 'agents', 'user', 'sessions', CONV), [
    { type: 'session-header', version: 2, createdAt: 'x', participants: ['user'], kind: 'user' },
    { type: 'message', role: 'agent', content: '只改安装一节', agent_id: 'user', requestId: 'u1', message_id: 'u1', timestamp: T0 + 40_000 },
  ]);
}

describe('cr-1890 conversationDirs 认重定向表', () => {
  it('真身 session 卷在前、agents 域在中、通道通信账 delegation 卷在后；越界条目忽略', () => {
    seed();
    const dirs = conversationDirs(ROOT, CONV, { includeJournalOnly: true }).map((d) => path.relative(ROOT, d));
    expect(dirs).toEqual([
      path.join('reception', 'sessions', CONV),
      path.join('agents', 'user', 'sessions', CONV),
      path.join('reception', 'delegations', CONV),
    ]);
    // redirect:'session' = 只认处理账真身（LLM 回放口径）
    expect(conversationDirs(ROOT, CONV, { includeJournalOnly: true, redirect: 'session' }).map((d) => path.relative(ROOT, d)))
      .toEqual([path.join('reception', 'sessions', CONV), path.join('agents', 'user', 'sessions', CONV)]);
    // 不在册 / 目录不存在 / 越界 = 不带出
    expect(conversationDirs(ROOT, 'nope', { includeJournalOnly: true })).toEqual([]);
    expect(conversationDirs(ROOT, 'escape', { includeJournalOnly: true })).toEqual([]);
    // 缺 messages.jsonl 的重定向卷在非 journalOnly 档不计（与其他域同判）
    expect(conversationDirs(ROOT, 'ghost')).toEqual([]);
  });

  it('视图指纹跨重定向卷：真身追加行 = 指纹变（短路不吐陈旧视图）', () => {
    seed();
    const before = historyView(ROOT, CONV).fingerprint;
    fs.appendFileSync(path.join(ROOT, 'reception', 'sessions', CONV, 'messages.jsonl'), JSON.stringify({ type: 'run-end', run: 'run-inbound-1', finish: 'completed', timestamp: T0 + 30_000 }) + '\n');
    expect(historyView(ROOT, CONV).fingerprint).not.toBe(before);
  });
});

describe('cr-1890 通道通信账行归位', () => {
  it('入站行（现行 context + 旧形 message）→ 视图 im-inbound 卡（payload 透传）；出向回声不重投；user 域发言与真身 run 并入同一时间线', () => {
    seed();
    const out = assembleSessionView(ROOT, CONV);
    const inbound = out.filter((r) => r.source === 'im-inbound');
    expect(inbound).toHaveLength(2);
    // 时间序：旧形（T0-60s）→ 现行（T0）
    expect(inbound[0]).toMatchObject({ role: 'context', agent_id: 'channel:qq-main', content: '<旧形入站>', payload: { channel: 'qq-main', direction: 'in', name: '风栗', legacy: true } });
    expect(inbound[1]).toMatchObject({ role: 'context', content: '看下 CI 为什么红了', payload: { channel: 'qq-main', platform: 'qqbot', openid: 'OPENID-A', platformMessageId: 'MSG-7f21', direction: 'in' } });
    // 出向回声：assistant 行里没有 reception 的回执（只有判定者终稿）
    const agents = out.filter((r) => r.role === 'assistant').map((r) => [r.agent_id, r.content]);
    expect(agents).toEqual([['admin', '收到，已派活。']]);
    // 运营者发言（user 域）在场
    expect(out.find((r) => r.role === 'user')).toMatchObject({ content: '只改安装一节' });
    // 整体时间序：入站（2）→ 事件行 → 判定终稿 → 运营者发言
    expect(out.map((r) => r.role)).toEqual(['context', 'context', 'event', 'assistant', 'user']);
  });

  it('无通信账行的会话：fold 直通（同一实例）', () => {
    writeLines(path.join(ROOT, 'agents', 'alpha', 'sessions', 'plain-1'), [
      { type: 'message', role: 'agent', content: '问', agent_id: 'user', requestId: 'q', message_id: 'q', timestamp: 1 },
    ]);
    const fold = foldSession(ROOT, 'plain-1');
    expect(foldWithoutChannelEcho(fold)).toBe(fold);
    expect(projectUserReplay(ROOT, 'plain-1')).toHaveLength(1);
  });

  it('终稿层投影（清单摘要源）：出向回声不进摘要', () => {
    seed();
    const rows = projectUserReplay(ROOT, CONV);
    expect(rows.map((r) => r.role)).toEqual(['peer', 'user']);
    expect(rows[0]).toMatchObject({ agentId: 'admin', content: '收到，已派活。' });
  });
});
