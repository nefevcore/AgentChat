// ExternalLedgerWriter：外账本写入器纯库面（开卷追加 / requestId 幂等 / 跨实例 seq 续接 / 尾窗扩 seed）
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ExternalLedgerWriter } from '../src/external-writer.ts';

const ROOT = path.resolve(path.join('sandbox', 'test-extwriter-' + process.pid));
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('ExternalLedgerWriter', () => {
  it('开卷（session-header v2）+ 追加行 + seq 单调', async () => {
    const dir = path.join(ROOT, 'reception', 'delegations', 'u1');
    const w = new ExternalLedgerWriter(dir, { participants: ['channel', 'reception'], kind: 'agent' });
    await w.deliver({ role: 'agent', type: 'message', content: '[入] hello', agent_id: 'channel:qq', requestId: 'r1', uuid: 'u1', origin: 'inbound' });
    await w.deliver({ role: 'agent', type: 'message', content: '[出] world', agent_id: 'reception', requestId: 'r2', uuid: 'u1' });
    const file = path.join(dir, 'messages.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(3);
    expect(lines[0].type).toBe('session-header');
    expect(lines[0].version).toBe(2);
    expect(lines[0].participants).toEqual(['channel', 'reception']);
    expect(lines[1].seq).toBe(1);
    expect(lines[2].seq).toBe(2);
    expect(lines[1].content).toContain('[入] hello');
  });

  it('requestId 幂等（同键重发不落行）', async () => {
    const w = new ExternalLedgerWriter(path.join(ROOT, 'd2'), { participants: ['a'], kind: 'agent' });
    expect(await w.deliver({ role: 'agent', type: 'message', content: 'x', agent_id: 'a', requestId: 'k1' })).toBe(true);
    expect(await w.deliver({ role: 'agent', type: 'message', content: 'x', agent_id: 'a', requestId: 'k1' })).toBe(false);
    const lines = fs.readFileSync(path.join(ROOT, 'd2', 'messages.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
  });

  it('seq 跨实例续接（新实例续上尾行 seq）', async () => {
    const dir = path.join(ROOT, 'd3');
    const w1 = new ExternalLedgerWriter(dir, { participants: ['a'], kind: 'agent' });
    await w1.deliver({ role: 'agent', type: 'message', content: '1', agent_id: 'a', requestId: 'a1' });
    await w1.deliver({ role: 'agent', type: 'message', content: '2', agent_id: 'a', requestId: 'a2' });
    const w2 = new ExternalLedgerWriter(dir, { participants: ['a'], kind: 'agent' });
    await w2.deliver({ role: 'agent', type: 'message', content: '3', agent_id: 'a', requestId: 'a3' });
    const lines = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.at(-1).seq).toBe(3);
  });

  it('尾部 >32KB 无 seq 行时种子扩窗（tailMaxSeq 单源——与 LedgerWriter 同法）', async () => {
    const dir = path.join(ROOT, 'd4');
    fs.mkdirSync(dir, { recursive: true });
    const lines = [JSON.stringify({ type: 'session-header', version: 2, createdAt: 't', participants: ['a'], kind: 'agent' })];
    lines.push(JSON.stringify({ type: 'run-end', run: 'r-old', finish: 'completed', timestamp: 1, seq: 1570 }));
    for (let i = 0; i < 15; i++) lines.push(JSON.stringify({ role: 'agent', content: 'x'.repeat(3000), agent_id: 'a', message_id: 'old-' + i, timestamp: Date.parse('2026-11-26T02:00:00Z') }));
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), lines.join('\n') + '\n');
    const w = new ExternalLedgerWriter(dir, { participants: ['a'], kind: 'agent' });
    await w.deliver({ role: 'agent', type: 'message', content: 'new', agent_id: 'a', requestId: 'n1' });
    const rows = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.at(-1).seq).toBe(1571);
  });
});
