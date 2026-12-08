// ============================================================
// cr-1650 群聊软节律（账本侧）：readLedgerTail 尾读——群节奏引导按窗数帖的
// 读面（注入面测试在 ac-conversation；计数面在 ac-shell-rows）。
// 数据根恒 sandbox 独立目录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionDir } from '../src/writer.ts';
import { readLedger, readLedgerTail } from '../src/reader.ts';

const ROOT = path.join('sandbox', 'test-cr1650-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const AGENT = 'alpha';

/** 会话账本直写（头行 + 发言行） */
function seedSpeech(conv: string, rows: Array<Record<string, unknown>>): string {
  const dir = sessionDir(ROOT, AGENT, conv);
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
    { type: 'session-header', version: 1, createdAt: 't', participants: [AGENT, 'user'], kind: 'group' },
    ...rows,
  ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  return dir;
}

const row = (content: string, agentId: string, seq: number) =>
  ({ role: 'agent', content, agent_id: agentId, requestId: 'r' + seq, message_id: 'r' + seq, timestamp: Date.parse('2026-12-08T07:00:00.000Z') + seq, seq });

describe('readLedgerTail（cr-1650 账本尾读）', () => {
  it('窗 ≥ 文件：与 readLedger().rows 同值（含首行、不含头行）；目录缺席 = 空', () => {
    const dir = seedSpeech('tail-full', [row('一', 'beta', 1), row('二', 'user', 2), row('三', AGENT, 3)]);
    expect(readLedgerTail(dir, 1 << 20)).toEqual(readLedger(dir).rows);
    expect(readLedgerTail(path.join(ROOT, 'nope'), 1 << 20)).toEqual([]);
  });

  it('窗 < 文件：只回末尾窗内的完整行——被截断的首行丢弃，不回半行', () => {
    const dir = seedSpeech('tail-cut', [row('一'.repeat(2000), 'beta', 1), row('二', 'user', 2), row('三', AGENT, 3)]);
    const all = readLedger(dir).rows;
    const size = fs.statSync(path.join(dir, 'messages.jsonl')).size;
    // 窗只容得下最后两行 + 半个首行
    expect(readLedgerTail(dir, size - 1800)).toEqual(all.slice(1));
    // 窗落在首行（长行）中间：首行整行丢弃 → 只剩后两行
    expect(readLedgerTail(dir, 2050)).toEqual(all.slice(1));
  });

  it('UTF-8 多字节被字节窗截断在首行内消化：后续行完整', () => {
    const dir = seedSpeech('tail-utf8', [row('喵'.repeat(600), 'beta', 1), row('二', 'user', 2)]);
    const all = readLedger(dir).rows;
    const tail = readLedgerTail(dir, 1200); // 600 个喵 = 1800 字节 → 首行必被截
    expect(tail).toEqual(all.slice(1));
    expect(tail[0]?.content).toBe('二');
  });

  it('撕裂行跳过（append+fsync 下不该出现的防御读）', () => {
    const dir = seedSpeech('tail-torn', [row('一', 'beta', 1), row('二', 'user', 2)]);
    fs.appendFileSync(path.join(dir, 'messages.jsonl'), '{"role":"agent","content":"半行', 'utf-8');
    expect(readLedgerTail(dir, 1 << 20).map((r) => r.content)).toEqual(['一', '二']);
  });
});
