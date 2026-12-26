// ============================================================
// ac-inbound-row/tests/history.test.ts —— cr-1453 判定者读面
//   会话目录解析（agent 域 + reception 重定向表）/ 历史投影 /
//   跨会话检索 / 工作区侦察
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  isSafeConversationKey,
  lastRunOf,
  listConversations,
  probePath,
  projectHistory,
  readConversationFile,
  readWorkspaces,
  resolveConversationDirs,
  runEndsOf,
  searchConversations,
  titleOf,
} from '../src/history.ts';

let root = '';

function writeJsonl(file: string, rows: Array<Record<string, unknown>>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1453-'));
  // agent 域会话：含 message / step / run-end / context 四类行
  writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-1', 'messages.jsonl'), [
    { seq: 1, type: 'message', role: 'agent', agent_id: 'worker', content: '第一条', timestamp: 1000 },
    { seq: 2, type: 'step/content', run: 'run-9', text: '中间步' },
    { seq: 3, type: 'context', agent_id: 'worker', content: '注入材料', timestamp: 2000 },
    { seq: 4, type: 'message', role: 'agent', agent_id: 'worker', content: '桌面清单整理完了', timestamp: 3000 },
    { seq: 5, type: 'run-end', run: 'run-9', finish: 'completed', runMs: 1234, timestamp: 4000, usage: { steps: 7 } },
  ]);
  writeJsonl(path.join(root, 'agents', 'other', 'sessions', 'conv-2', 'messages.jsonl'), [
    { seq: 1, type: 'message', role: 'agent', agent_id: 'other', content: '关键词：清单在这里', timestamp: 5000 },
    { seq: 2, type: 'run-end', run: 'run-10', finish: 'error', timestamp: 6000 },
  ]);
  // reception 真身（重定向表）
  writeJsonl(path.join(root, 'reception', 'sessions', 'recv-1', 'messages.jsonl'), [
    { seq: 1, type: 'message', role: 'agent', agent_id: 'admin', content: '判定会话发言', timestamp: 7000 },
  ]);
  fs.mkdirSync(path.join(root, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(root, 'meta', 'session-redirects.json'), JSON.stringify({
    'recv-1': { session: 'reception/sessions/recv-1', delegation: 'reception/delegations/recv-1' },
  }), 'utf8');
  fs.mkdirSync(path.join(root, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'meta', 'sessions', 'conv-1.json'), JSON.stringify({ id: 'conv-1', title: '桌面清单整理' }), 'utf8');
  // 工作区登记
  const wsDir = path.join(root, 'ws-demo');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'README.md'), 'hello', 'utf8');
  fs.writeFileSync(path.join(root, 'meta', 'workspaces.json'), JSON.stringify([
    { id: 'ws-demo', name: 'demo', path: wsDir },
  ]), 'utf8');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('cr-1453 会话目录解析', () => {
  it('agent 域扫描命中；重定向表命中 reception 真身', () => {
    const agentDirs = resolveConversationDirs(root, 'conv-1');
    expect(agentDirs).toHaveLength(1);
    expect(agentDirs[0]).toContain(path.join('agents', 'worker', 'sessions', 'conv-1'));

    const recvDirs = resolveConversationDirs(root, 'recv-1');
    expect(recvDirs).toHaveLength(1);
    expect(recvDirs[0]).toContain(path.join('reception', 'sessions', 'recv-1'));
  });

  it('非法/越界会话键一律不解析（路径拼接安全）', () => {
    expect(resolveConversationDirs(root, '../etc')).toEqual([]);
    expect(resolveConversationDirs(root, 'a/b')).toEqual([]);
    expect(resolveConversationDirs(root, '')).toEqual([]);
    expect(isSafeConversationKey('abap-dev~user')).toBe(true);
    expect(isSafeConversationKey('01a22649-95a8-78b7-8e6b-2dd6deedf38a')).toBe(true);
  });
});

describe('cr-1453 历史投影', () => {
  it('include_meta=false 只出会话发言；机制行 / 步内发言 / run-end 不混入', () => {
    const { rows } = readConversationFile(resolveConversationDirs(root, 'conv-1')[0]);
    const history = projectHistory(rows, false);
    expect(history.map((h) => h.content)).toEqual(['第一条', '桌面清单整理完了']);
    expect(history[0].speaker).toBe('worker');
    expect(history[0].at).toBe(new Date(1000).toISOString());
    expect(history[0].index).toBe(1);
  });

  it('cr-1950 include_meta 缺省开：context + 步内发言（step/content）都出，index 连续', () => {
    const { rows } = readConversationFile(resolveConversationDirs(root, 'conv-1')[0]);
    const history = projectHistory(rows);
    expect(history.map((h) => h.kind)).toEqual(['message', 'content', 'context', 'message']);
    expect(history.map((h) => h.index)).toEqual([1, 2, 3, 4]);
    expect(history[1]!.content).toBe('中间步');
  });

  it('cr-1950 步内发言的 speaker 按同 run 的发言行回填（行本身无 agent_id）；回填不到标 agent 不标 system', () => {
    writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-6', 'messages.jsonl'), [
      { seq: 1, type: 'message', role: 'agent', agent_id: 'worker', run: 'run-x', content: '终稿', timestamp: 1000 },
      { seq: 2, type: 'step/content', run: 'run-x', text: '提交后的补充', timestamp: 1500 },
      { seq: 3, type: 'step/content', text: '无 run 的旁白', timestamp: 1600 },
      { seq: 4, type: 'step/reasoning', run: 'run-x', text: '思考不进读面' },
      { seq: 5, type: 'step/tool-call', run: 'run-x', name: 'submit' },
    ]);
    const { rows } = readConversationFile(resolveConversationDirs(root, 'conv-6')[0]);
    const h = projectHistory(rows);
    expect(h.map((x) => [x.kind, x.speaker, x.content])).toEqual([
      ['message', 'worker', '终稿'],
      ['content', 'worker', '提交后的补充'],
      ['content', 'agent', '无 run 的旁白'],
    ]);
  });


  it('lastRunOf 取最近一次收束（finish 是「跑完没有」的判据）；cr-1944：投递态五词随行（无契约 none / 已提交 / 载体缺席）', () => {
    const conv1 = lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-1')[0]).rows);
    expect(conv1).toMatchObject({ run: 'run-9', finish: 'completed', runMs: 1234, steps: 7, delivery: 'none', submitted: false });
    const conv2 = lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-2')[0]).rows);
    expect(conv2).toMatchObject({ run: 'run-10', finish: 'error', delivery: 'none' });
    writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-5', 'messages.jsonl'), [
      { seq: 1, type: 'run-end', run: 'run-c', finish: 'completed', deliverable: { kind: 'result', via: 'submit', carrierAbsent: true }, timestamp: 1000 },
    ]);
    expect(lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-5')[0]).rows)).toMatchObject({ run: 'run-c', delivery: 'carrier-absent', submitted: false });
    writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-5', 'messages.jsonl'), [
      { seq: 1, type: 'run-end', run: 'run-c', finish: 'completed', deliverable: { kind: 'result', via: 'submit' }, timestamp: 1000 },
      { seq: 2, type: 'run-end', run: 'run-d', finish: 'completed', deliverable: { kind: 'result', via: 'submit' }, submission: { result: 'x', status: 'blocked' }, timestamp: 2000 },
    ]);
    expect(lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-5')[0]).rows)).toMatchObject({ run: 'run-d', delivery: 'blocked', submitted: true, status: 'blocked' });
  });
});

describe('cr-1622 收束切片回读（对账补结的读面）', () => {
  it('runEndsOf：会话内全部收束切片——finish / usage 原样、终稿正文取同切片终稿行、驱动信封 id 直通', () => {
    writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-3', 'messages.jsonl'), [
      { seq: 1, type: 'message', role: 'agent', run: 'run-a', content: '跑的中途发言', timestamp: 1000 },
      { seq: 2, type: 'step/tool-call-result', run: 'run-a', toolCallId: 'tc', result: { ok: true } },
      { seq: 3, type: 'message', role: 'agent', run: 'run-a', content: '周报好了', timestamp: 2000 },
      { seq: 4, type: 'run-end', run: 'run-a', finish: 'completed', usage: { steps: 2 }, envelopeId: 'inbound-1', inboundRequestIds: ['inbound-1', 'inbound-2'], deliverable: { kind: 'result', via: 'submit' }, submission: { result: '周报好了', status: 'completed', via: 'submit' }, timestamp: 3000 },
      // error 切片：终稿行 + context/error 行 + run-end 行（writer.settle 同批）
      { seq: 5, type: 'message', role: 'agent', run: 'run-b', content: '', timestamp: 4000 },
      { seq: 6, type: 'context', role: 'context', source: 'error', run: 'run-b', content: 'boom', timestamp: 4000 },
      { seq: 7, type: 'run-end', run: 'run-b', finish: 'error', errorMessage: 'boom', timestamp: 5000 },
      // 压缩收束（compactionFor）：只有 compaction + run-end，无终稿行
      { seq: 8, type: 'compaction', run: 'cmp-1', boundarySeq: 7, timestamp: 6000 },
      { seq: 9, type: 'run-end', run: 'cmp-1', finish: 'completed', timestamp: 6000 },
    ]);
    expect(runEndsOf(root, 'conv-3')).toEqual([
      // cr-1944：提交载荷 + 契约回声随切片带出（对账补结重放 run/settled 帧时投递态不丢）
      { run: 'run-a', finish: 'completed', usage: { steps: 2 }, text: '周报好了', envelopeId: 'inbound-1', inboundRequestIds: ['inbound-1', 'inbound-2'], deliverable: { kind: 'result', via: 'submit' }, submission: { result: '周报好了', status: 'completed', via: 'submit' } },
      { run: 'run-b', finish: 'error', text: '' },
      { run: 'cmp-1', finish: 'completed' },
    ]);
  });

  it('终稿行不认错：run-end 前紧邻的不是本 run 的 agent 终稿行 → 切片无终稿行；账本缺席 / 非法键 = 空数组', () => {
    // 既有夹具 conv-1：终稿行不带本 run 的 run 键 → 不认
    expect(runEndsOf(root, 'conv-1')).toEqual([{ run: 'run-9', finish: 'completed', usage: { steps: 7 } }]);
    writeJsonl(path.join(root, 'agents', 'worker', 'sessions', 'conv-4', 'messages.jsonl'), [
      { seq: 1, type: 'message', role: 'agent', run: 'run-x', content: '别的 run 的话', timestamp: 1000 },
      { seq: 2, type: 'run-end', run: 'run-y', finish: 'interrupted', timestamp: 2000 },
    ]);
    expect(runEndsOf(root, 'conv-4')).toEqual([{ run: 'run-y', finish: 'interrupted' }]);
    expect(runEndsOf(root, 'nope')).toEqual([]);   // 账本缺席
    expect(runEndsOf(root, '../etc')).toEqual([]); // 非法键
    expect(runEndsOf(root, 'recv-1')).toEqual([]); // 重定向真身可达，但无收束行
  });
});

describe('cr-1453 会话清单与检索', () => {
  it('清单带标题、按写入时间新→旧（判定者认「用户说的那个会话」靠标题）', () => {
    const list = listConversations(root, { limit: 10 });
    // 清单只扫 agent 域（reception 真身按 conversationId 读——走重定向表）
    expect(list.length).toBe(2);
    expect(list.map((c) => c.conversationId).sort()).toEqual(['conv-1', 'conv-2']);
    expect(list[0].lastAt).toBeGreaterThanOrEqual(list[list.length - 1].lastAt);
    const conv1 = list.find((c) => c.conversationId === 'conv-1');
    expect(conv1?.title).toBe('桌面清单整理');
    expect(conv1?.preview).toBe('桌面清单整理完了');
  });

  it('跨会话检索命中并带会话定位信息', () => {
    const out = searchConversations(root, /清单/, { limit: 10, maxConversations: 10 });
    expect(out.matches.length).toBeGreaterThan(0);
    const hit = out.matches.find((m) => m.conversationId === 'conv-1');
    expect(hit).toBeDefined();
    expect(hit!.speaker).toBe('worker');
    expect(hit!.at).toBe(new Date(3000).toISOString());
  });

  it('指定 conversation_id 只搜该会话', () => {
    const out = searchConversations(root, /清单/, { conversationId: 'conv-1', limit: 10 });
    expect(out.scan).toBe(1);
    expect(out.matches.every((m) => m.conversationId === 'conv-1')).toBe(true);
  });
});

describe('cr-1453 工作区侦察', () => {
  it('工作区内路径 → exists/type/size；区外 → 拒绝（不做全盘探测）', () => {
    const inside = probePath(root, path.join(root, 'ws-demo', 'README.md'));
    expect(inside).toMatchObject({ exists: true, type: 'file', workspace: 'demo', sizeBytes: 5 });

    const missing = probePath(root, path.join(root, 'ws-demo', 'nope.md'));
    expect(missing.exists).toBe(false);

    const outside = probePath(root, path.join(root, 'meta', 'workspaces.json'));
    expect(outside.exists).toBe(false);
    expect(String(outside.refused)).toContain('工作区');
  });

  it('相对路径按工作区根解析', () => {
    const rel = probePath(root, 'README.md');
    expect(rel).toMatchObject({ exists: true, workspace: 'demo' });
  });
});

describe('cr-2035 原语并源（读口字段取舍 / 尾读）', () => {
  it('readWorkspaces：登记表宽松读口 → name 缺省 = id、path 缺席不出键、有 path 解析为绝对、无 id 条目跳过', () => {
    fs.writeFileSync(path.join(root, 'meta', 'workspaces.json'), JSON.stringify([
      { id: 'ws-a' },
      { id: 'ws-b', name: '', path: 'ws-demo' },
      { name: 'no-id' },
      'garbage', null,
    ]), 'utf8');
    expect(readWorkspaces(root)).toEqual([
      { id: 'ws-a', name: 'ws-a' },
      { id: 'ws-b', name: 'ws-b', path: path.resolve('ws-demo') },
    ]);
  });

  it('readConversationFile：超 8MB 只读尾窗（首残行丢弃、truncated）；空文件 / 账本缺席 = 空行集不抛', () => {
    const dir = path.join(root, 'agents', 'worker', 'sessions', 'conv-big');
    fs.mkdirSync(dir, { recursive: true });
    const filler = JSON.stringify({ seq: 1, type: 'message', role: 'agent', agent_id: 'worker', content: 'x'.repeat(9_000_000), timestamp: 1 });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'),
      filler + '\n' + JSON.stringify({ seq: 2, type: 'message', role: 'agent', agent_id: 'worker', content: '尾部发言', timestamp: 2 }) + '\n', 'utf8');
    const big = readConversationFile(dir);
    expect(big.truncated).toBe(true);
    expect(big.rows.map((r) => r.content)).toEqual(['尾部发言']); // 巨型首行落在窗外（残行丢弃）
    const emptyDir = path.join(root, 'agents', 'worker', 'sessions', 'conv-empty');
    writeJsonl(path.join(emptyDir, 'messages.jsonl'), []);
    expect(readConversationFile(emptyDir)).toEqual({ dir: emptyDir, rows: [], truncated: false });
    const absent = path.join(root, 'agents', 'worker', 'sessions', 'conv-absent');
    expect(readConversationFile(absent)).toEqual({ dir: absent, rows: [], truncated: false });
  });
});

describe('cr-1453 标题读面', () => {
  it('titleOf 读 meta/sessions；缺席 = undefined', () => {
    expect(titleOf(root, 'conv-1')).toBe('桌面清单整理');
    expect(titleOf(root, 'nope')).toBeUndefined();
  });
});
