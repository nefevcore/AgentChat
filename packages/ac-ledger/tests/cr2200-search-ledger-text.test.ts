// ============================================================
// cr2200-search-ledger-text.test.ts —— 会话全文搜索读面（searchLedgerText）
// 搜索面判据：发言 / 口述 / 思考文本块命中；工具行 / context / inject 不参与；
// 跨域同键去重；归档段（含 .gz）与 journal 步行在扫描范围；JSON 编码态预筛
// 对含引号的关键词不漏；命中窗口 / 排序 / 上限。数据根恒 sandbox 独立目录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { sessionDir } from '../src/writer.ts';
import { searchLedgerText } from '../src/reader.ts';

const ROOT = path.join('sandbox', 'test-cr2200-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const CONV = '01a2c239-e165-7312-bd6b-1bbc7dde1e32';
const T0 = Date.parse('2026-12-29T10:00:00.000Z');

function writeLedger(dir: string, rows: Array<Record<string, unknown>>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

const header = { type: 'session-header', version: 2, kind: 'user' };
const userRow = (content: string, seq: number, extra: Record<string, unknown> = {}) =>
  ({ type: 'message', role: 'agent', agent_id: 'user', content, requestId: 'send-' + seq, message_id: 'send-' + seq, timestamp: T0 + seq, seq, ...extra });
const stepContent = (text: string, seq: number) =>
  ({ type: 'step/content', run: 'run-1', stepId: 's' + seq, text, timestamp: T0 + seq, seq });

describe('searchLedgerText（会话全文搜索读面）', () => {
  it('v2 会话：用户发言（跨域同键只计一次）+ 步口述 + 思考命中；工具行 / context / inject / 空终稿标记行不参与', () => {
    const agent = sessionDir(ROOT, 'alpha', CONV);
    writeLedger(agent, [
      header,
      userRow('帮我把搜索框加上清空按钮', 1),
      { type: 'context', role: 'context', agent_id: 'alpha', source: 'event', content: '搜索框 定时器唤醒', message_id: 'ctx-1', timestamp: T0 + 2 },
      { type: 'inject', run: 'run-1', content: 'skill 搜索框 正文', injectionId: 'inj-1', injectSource: 'skill', timestamp: T0 + 3 },
      { type: 'step/reasoning', run: 'run-1', stepId: 's4', text: '先想想搜索框放哪', timestamp: T0 + 4 },
      { type: 'step/tool-call', run: 'run-1', stepId: 's5', toolCallId: 'tc-1', name: 'edit', arguments: '{"file_path":"搜索框.vue"}', timestamp: T0 + 5 },
      { type: 'step/tool-call-result', run: 'run-1', toolCallId: 'tc-1', result: { ok: true, output: '搜索框 已改' }, timestamp: T0 + 6 },
      stepContent('已在搜索框加了清空钮', 7),
      { type: 'message', role: 'agent', agent_id: 'alpha', content: '', requestId: 'reply-send-1', message_id: 'reply-send-1', run: 'run-1', delivered: 'final', timestamp: T0 + 8 },
      { type: 'run-end', run: 'run-1', finish: 'ok', timestamp: T0 + 9 },
    ]);
    // user 域：同一条用户消息的出站副本（同 requestId）——不得双计
    writeLedger(sessionDir(ROOT, 'user', CONV), [
      header,
      { ...userRow('帮我把搜索框加上清空按钮', 1), expectsInbound: true },
    ]);
    const hits = searchLedgerText(ROOT, CONV, '搜索框');
    expect(hits.map((h) => [h.role, h.kind])).toEqual([
      ['agent', 'content'],   // ts T0+7 最新在前
      ['agent', 'reasoning'], // T0+4
      ['user', 'message'],    // T0+1（agent 域入站 + user 域出站 → 一条）
    ]);
    expect(hits[2]!.snippet).toBe('帮我把搜索框加上清空按钮');
    expect(hits[0]!.ts).toBe(T0 + 7);
  });

  it('大小写不敏感；命中窗口：前后各 ~80 字 + 两端省略号，换行折叠为空格；maxHits 截断', () => {
    const long = '甲'.repeat(100) + '\n\n关键字 KEYWORD 出现\t在这\n' + '乙'.repeat(100);
    writeLedger(sessionDir(ROOT, 'alpha', CONV), [header, stepContent(long, 1), stepContent('keyword again', 2), stepContent('KEYWORD three', 3)]);
    const hits = searchLedgerText(ROOT, CONV, 'keyword');
    expect(hits).toHaveLength(3);
    const snip = hits[2]!.snippet; // ts 最早的一条 = 长文
    expect(snip.startsWith('…')).toBe(true);
    expect(snip.endsWith('…')).toBe(true);
    expect(snip).not.toMatch(/[\n\t]/);
    expect(snip).toContain('关键字 KEYWORD 出现 在这');
    expect(snip.length).toBeLessThan(long.length);
    // 上限：最新在前截断
    expect(searchLedgerText(ROOT, CONV, 'keyword', { maxHits: 2 }).map((h) => h.ts)).toEqual([T0 + 3, T0 + 2]);
  });

  it('关键词含引号 / 反斜杠：JSON 编码态预筛不漏（原文以转义形落盘）', () => {
    writeLedger(sessionDir(ROOT, 'alpha', CONV), [header, userRow('路径 C:\\srv\\x 与 "引号"', 1), userRow('普通内容', 2)]);
    expect(searchLedgerText(ROOT, CONV, '"引号"')).toHaveLength(1);
    expect(searchLedgerText(ROOT, CONV, 'C:\\srv')).toHaveLength(1);
    expect(searchLedgerText(ROOT, CONV, '引号')).toHaveLength(1);
  });

  it('扫描范围：归档段（.jsonl / .gz）与 journal 步行（v1）也在内；v1 物化段行取 steps 口述 / 思考', () => {
    const dir = sessionDir(ROOT, 'alpha', CONV);
    writeLedger(dir, [header, {
      role: 'agent', agent_id: 'alpha', message_id: 'seg-1', timestamp: T0 + 1, source: 'segment', run: 'run-old',
      steps: [{ content: '段行口述提到 归档词', reasoning: '段行思考' }, { content: '', reasoning: '归档词 也在思考里' }],
    }]);
    fs.mkdirSync(path.join(dir, 'archive'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'archive', 'history_1.jsonl'), JSON.stringify(userRow('归档段里的 归档词', 2)) + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'archive', 'history_2.jsonl.gz'), zlib.gzipSync(Buffer.from(JSON.stringify(stepContent('gz 段 归档词', 3)) + '\n', 'utf-8')));
    fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'journal', 'partials.jsonl'), [
      JSON.stringify({ type: 'journal-step', run: 'run-j', step: 1, content: 'journal 口述 归档词', reasoning: '', ts: T0 + 4 }),
      JSON.stringify({ type: 'journal-settled', run: 'run-j', finish: 'ok', ts: T0 + 5 }),
    ].join('\n') + '\n', 'utf-8');
    const hits = searchLedgerText(ROOT, CONV, '归档词');
    expect(hits.map((h) => [h.kind, h.ts])).toEqual([
      ['content', T0 + 4],  // journal 口述
      ['content', T0 + 3],  // gz 段
      ['message', T0 + 2],  // jsonl 段（用户发言）
      ['content', T0 + 1],  // 段行口述（同刻按文件序：step0 口述先于 step1 思考）
      ['reasoning', T0 + 1], // 段行思考
    ]);
    // journal 行的 reasoning 空串不成块
    expect(hits.filter((h) => h.kind === 'reasoning')).toHaveLength(1);
  });

  it('空关键词 / 无会话目录 / 非法键 = []；不匹配 = []', () => {
    writeLedger(sessionDir(ROOT, 'alpha', CONV), [header, userRow('你好', 1)]);
    expect(searchLedgerText(ROOT, CONV, '   ')).toEqual([]);
    expect(searchLedgerText(ROOT, CONV, '不存在')).toEqual([]);
    expect(searchLedgerText(ROOT, 'no-such-conv', '你好')).toEqual([]);
    expect(searchLedgerText(ROOT, '../etc', '你好')).toEqual([]);
  });
});
