// ============================================================
// migrate-time-keys-script.test.ts —— 账本时刻键迁移脚本自测（cr-1590）
//
// 黑盒（子进程跑真脚本——migrate-agent-patch.test 同款形态）：夹具覆盖三类
// 可变换行（appendedAt / 轨迹行 ts / ISO timestamp）+ 旧 baked role 行 +
// 已终态行 + 不动项（头行 createdAt / compaction endTs / 步投影 steps[].ts）
// + .gz 归档段 + 范围外目录 + 非法 timestamp。断言：变换数、键序原位、
// dry-run 零写入、--backup 拷贝、幂等（二次零变换）、fail-loud 退出码。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = path.join(REPO, 'scripts', 'migrate-ledger-time-keys.mjs');
let ROOT: string;

const T = (s: number): number => Date.parse('2026-11-09T10:00:00.000Z') + s * 1000;
const ISO = (s: number): string => new Date(T(s)).toISOString();

/** 主日志夹具：1 头行 + 7 可变换行 + 2 已终态行（含不动项） */
const MAIN = [
  JSON.stringify({ type: 'session-header', version: 2, createdAt: '2026-11-01T00:00:00.000Z', participants: ['alpha', 'user'], kind: 'user' }),
  JSON.stringify({ type: 'message', role: 'agent', content: '问一', message_id: 'm1', timestamp: ISO(0), agent_id: 'user', requestId: 'q1', uuid: 'conv-1', seq: 1, delivered: true }),
  JSON.stringify({ type: 'step/content', run: 'run-1', step: 0, text: '答一', ts: T(4), seq: 2 }),
  JSON.stringify({ type: 'message', role: 'agent', content: '答一', message_id: 'm2', timestamp: ISO(9), agent_id: 'alpha', requestId: 'r1', run: 'run-1', seq: 3, delivered: 'final' }),
  JSON.stringify({ type: 'run-end', run: 'run-1', finish: 'completed', usage: { steps: 1 }, ts: T(9), seq: 4 }),
  JSON.stringify({ type: 'message', role: 'agent', content: '排队问', message_id: 'm3', timestamp: ISO(3), agent_id: 'user', requestId: 'q2', appendedAt: T(12), seq: 5, delivered: true }),
  JSON.stringify({ role: 'event', content: '旧 baked 机制行', message_id: 'm4', timestamp: ISO(13), agent_id: 'alpha', seq: 6 }),
  JSON.stringify({ type: 'compaction', run: 'c1', boundarySeq: 6, endTs: T(20), ts: T(20), seq: 7 }),
  // 已终态（零变换）+ 不动项：步投影嵌套 steps[].ts 保留
  JSON.stringify({ type: 'message', role: 'agent', content: '新形态', message_id: 'm5', timestamp: T(30), agent_id: 'user', seq: 8 }),
  JSON.stringify({ role: 'agent', content: '', agent_id: 'alpha', run: 'run-9', source: 'segment', message_id: 'seg-1', timestamp: T(31), steps: [{ content: '先查', ts: T(31), stepId: 'run-9:0' }], seq: 9 }),
];
const GZ = [
  JSON.stringify({ type: 'message', role: 'agent', content: '旧问', message_id: 'g1', timestamp: ISO(-10), agent_id: 'user', seq: 1 }),
  JSON.stringify({ type: 'step/reasoning', run: 'run-0', step: 0, text: '想', ts: T(-9), seq: 2 }),
  JSON.stringify({ type: 'message', role: 'agent', content: '旧答', message_id: 'g2', timestamp: ISO(-8), agent_id: 'alpha', seq: 3 }),
];
const PLAIN_SEG = [JSON.stringify({ type: 'context', role: 'context', content: '材料', message_id: 'p1', timestamp: ISO(-20), agent_id: 'alpha', seq: 1 })];

function write(file: string, lines: string[], gz = false): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = lines.join('\n') + '\n';
  fs.writeFileSync(file, gz ? zlib.gzipSync(Buffer.from(body, 'utf-8')) : body);
}
const readLines = (file: string): string[] =>
  (file.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(file)).toString('utf-8') : fs.readFileSync(file, 'utf-8')).split('\n').filter((l) => l !== '');
function run(...args: string[]): { status: number; out: string } {
  const r = spawnSync('node', [SCRIPT, '--root', ROOT, ...args], { encoding: 'utf-8', cwd: REPO });
  return { status: r.status ?? -1, out: String(r.stdout) + String(r.stderr) };
}

beforeEach(() => {
  // 绝对路径：脚本以仓库根为 cwd 运行（sandbox/ 落在测试进程 cwd 下——vitest setup 的数据根）
  ROOT = path.resolve('sandbox', 'test-migrate-time-keys-' + process.pid);
  write(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl'), MAIN);
  write(path.join(ROOT, 'agents/alpha/sessions/conv-1/archive/history_1.jsonl.gz'), GZ, true);
  write(path.join(ROOT, 'agents/alpha/sessions/conv-1/archive/history_2.jsonl'), PLAIN_SEG);
  // 仅有终态行的卷（零变换）+ 范围外同名文件（不扫）
  write(path.join(ROOT, 'agents/alpha/sessions/conv-3/messages.jsonl'), [MAIN[0]!, MAIN[8]!]);
  write(path.join(ROOT, 'files/x/sessions/c/messages.jsonl'), [MAIN[1]!]);
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('账本时刻键迁移脚本（cr-1590）', () => {
  it('dry-run：报数正确且零写入（字节级不变）', () => {
    const before = fs.readFileSync(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl'));
    const r = run('--dry-run');
    expect(r.status).toBe(0);
    expect(r.out).toContain('① appendedAt → deliveredAt       : 1');
    expect(r.out).toContain('② ts → timestamp（轨迹行）        : 4');
    expect(r.out).toContain('③ timestamp ISO → epoch ms        : 7');
    expect(r.out).toContain('账本文件（messages.jsonl + 归档段）: 4');
    expect(fs.readFileSync(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl')).equals(before)).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'agents/alpha/sessions/conv-1/archive/history_1.jsonl.gz.tmp'))).toBe(false);
  });

  it('缺 --yes：只报告不写', () => {
    const before = readLines(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl'));
    const r = run();
    expect(r.status).toBe(0);
    expect(r.out).toContain('缺 --yes');
    expect(readLines(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl'))).toEqual(before);
  });

  it('真跑 + 备份：三类变换落盘、键序原位、不动项与范围外不动；备份 = 原字节', () => {
    const main = path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl');
    const gz = path.join(ROOT, 'agents/alpha/sessions/conv-1/archive/history_1.jsonl.gz');
    const seg = path.join(ROOT, 'agents/alpha/sessions/conv-1/archive/history_2.jsonl');
    const outside = path.join(ROOT, 'files/x/sessions/c/messages.jsonl');
    const orig = { main: fs.readFileSync(main), gz: fs.readFileSync(gz), seg: fs.readFileSync(seg), outside: fs.readFileSync(outside) };
    const backup = path.join(ROOT, 'backup');
    const r = run('--yes', '--backup', backup);
    expect(r.status, r.out).toBe(0);
    const after = readLines(main);
    expect(after).toHaveLength(MAIN.length);
    // 头行字节不变；发言行 ISO → ms 且键位不变（timestamp 仍在 message_id 之后）
    expect(after[0]).toBe(MAIN[0]);
    expect(after[1]).toBe('{"type":"message","role":"agent","content":"问一","message_id":"m1","timestamp":' + T(0) + ',"agent_id":"user","requestId":"q1","uuid":"conv-1","seq":1,"delivered":true}');
    expect(after[3]!.startsWith('{"type":"message","role":"agent","content":"答一","message_id":"m2","timestamp":' + T(9) + ',')).toBe(true);
    // 轨迹行 ts → timestamp（值不变；run-end 的 usage.steps 不受影响）
    expect(after[2]).toBe('{"type":"step/content","run":"run-1","step":0,"text":"答一","timestamp":' + T(4) + ',"seq":2}');
    expect(after[4]).toBe('{"type":"run-end","run":"run-1","finish":"completed","usage":{"steps":1},"timestamp":' + T(9) + ',"seq":4}');
    // 送达时刻键名收口（原位改名）
    expect(after[5]).toBe('{"type":"message","role":"agent","content":"排队问","message_id":"m3","timestamp":' + T(3) + ',"agent_id":"user","requestId":"q2","deliveredAt":' + T(12) + ',"seq":5,"delivered":true}');
    // 旧 baked role 行（读面走 v1 归一分支）同迁；compaction endTs 不动、ts 改名
    expect(after[6]).toContain('"timestamp":' + T(13));
    expect(after[7]).toBe('{"type":"compaction","run":"c1","boundarySeq":6,"endTs":' + T(20) + ',"timestamp":' + T(20) + ',"seq":7}');
    // 已终态行零变换；段行嵌套 steps[].ts 保留
    expect(after[8]).toBe(MAIN[8]);
    expect(after[9]).toBe(MAIN[9]);
    // .gz 归档段 gunzip 往返 + 明文段
    expect(readLines(gz).map((l) => JSON.parse(l).timestamp)).toEqual([T(-10), T(-9), T(-8)]);
    expect(readLines(seg)[0]).toContain('"timestamp":' + T(-20));
    // 范围外文件不动
    expect(fs.readFileSync(outside).equals(orig.outside)).toBe(true);
    // 备份 = 原字节（copy 不 move）
    expect(fs.readFileSync(path.join(backup, 'agents/alpha/sessions/conv-1/messages.jsonl')).equals(orig.main)).toBe(true);
    expect(fs.readFileSync(path.join(backup, 'agents/alpha/sessions/conv-1/archive/history_1.jsonl.gz')).equals(orig.gz)).toBe(true);
    expect(fs.readFileSync(path.join(backup, 'agents/alpha/sessions/conv-1/archive/history_2.jsonl')).equals(orig.seg)).toBe(true);
    expect(r.out).toContain('已写入');
  });

  it('幂等：真跑后二次 dry-run 零变换', () => {
    expect(run('--yes').status).toBe(0);
    const r = run('--dry-run');
    expect(r.status).toBe(0);
    expect(r.out).toContain('变换行数                           : 0');
    expect(r.out).toContain('零变换——盘面已是终态');
  });

  it('fail-loud：非法 timestamp 不改、记错误清单、退出码 1；同根其余文件照常迁移', () => {
    const bad = path.join(ROOT, 'agents/alpha/sessions/conv-bad/messages.jsonl');
    write(bad, [MAIN[0]!, JSON.stringify({ type: 'message', role: 'agent', content: '坏时刻', message_id: 'b1', timestamp: '2026-13-45T99:99:99Z', agent_id: 'user', seq: 1 })]);
    const before = fs.readFileSync(bad);
    const r = run('--yes');
    expect(r.status).toBe(1);
    expect(r.out).toContain('非法 timestamp');
    expect(fs.readFileSync(bad).equals(before)).toBe(true); // 该文件不写（不留半迁移）
    expect(fs.existsSync(bad + '.tmp')).toBe(false);
    expect(readLines(path.join(ROOT, 'agents/alpha/sessions/conv-1/messages.jsonl'))[2]).toContain('"timestamp":' + T(4));
  });
});
