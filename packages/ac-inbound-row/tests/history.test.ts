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
  lastWriteOfConversation,
  lastRunOf,
  listConversations,
  probePath,
  projectHistory,
  readConversationFile,
  resolveConversationDirs,
  runEndOf,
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
    { seq: 2, type: 'step/content', text: '中间步' },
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
  it('只出会话发言；机制行与步进/run-end 不混入', () => {
    const { rows } = readConversationFile(resolveConversationDirs(root, 'conv-1')[0]);
    const history = projectHistory(rows);
    expect(history.map((h) => h.content)).toEqual(['第一条', '桌面清单整理完了']);
    expect(history[0].speaker).toBe('worker');
    expect(history[0].at).toBe(new Date(1000).toISOString());
    expect(history[0].index).toBe(1);
  });

  it('include_meta 带上 context 行', () => {
    const { rows } = readConversationFile(resolveConversationDirs(root, 'conv-1')[0]);
    const history = projectHistory(rows, true);
    expect(history.map((h) => h.kind)).toEqual(['message', 'context', 'message']);
  });

  it('lastRunOf 取最近一次收束（finish 是「跑完没有」的判据）', () => {
    const conv1 = lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-1')[0]).rows);
    expect(conv1).toMatchObject({ run: 'run-9', finish: 'completed', runMs: 1234, steps: 7 });
    const conv2 = lastRunOf(readConversationFile(resolveConversationDirs(root, 'conv-2')[0]).rows);
    expect(conv2).toMatchObject({ run: 'run-10', finish: 'error' });
  });
});

describe('cr-1599 任务账对账回读', () => {
  it('runEndOf：按 (会话, run) 取 run-end 行；未收束 / 账本缺席 / 非法键 = undefined（不猜）', () => {
    expect(runEndOf(root, 'conv-1', 'run-9')).toEqual({ finish: 'completed', usage: { steps: 7 } }); // usage 原样带出（cr-1603 看护预算面）
    expect(runEndOf(root, 'conv-2', 'run-10')).toEqual({ finish: 'error' });                          // 行无 usage 即不带键

    expect(runEndOf(root, 'conv-1', 'run-live')).toBeUndefined(); // 该 run 未收束
    expect(runEndOf(root, 'recv-1', 'run-9')).toBeUndefined();    // 重定向真身可达，但无收束行
    expect(runEndOf(root, 'nope', 'run-9')).toBeUndefined();      // 账本缺席
    expect(runEndOf(root, '../etc', 'run-9')).toBeUndefined();    // 非法键
  });

  it('lastWriteOfConversation：账本最近写入时刻（看护停滞判据，cr-1603）——取各域最大 mtime；账本缺席 = 0', () => {
    expect(lastWriteOfConversation(root, 'conv-1')).toBeGreaterThan(0);
    expect(lastWriteOfConversation(root, 'nope')).toBe(0);
    // 回拨 mtime → 「多久没写」随之变化
    const file = path.join(root, 'agents', 'worker', 'sessions', 'conv-1', 'messages.jsonl');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(file, past, past);
    expect(Date.now() - lastWriteOfConversation(root, 'conv-1')).toBeGreaterThanOrEqual(59_000);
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

describe('cr-1453 标题读面', () => {
  it('titleOf 读 meta/sessions；缺席 = undefined', () => {
    expect(titleOf(root, 'conv-1')).toBe('桌面清单整理');
    expect(titleOf(root, 'nope')).toBeUndefined();
  });
});
