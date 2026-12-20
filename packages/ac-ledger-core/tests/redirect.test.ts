// cr-1890 会话重定向表读面（cr-1437 寻址契约并源）：相对 → 绝对、mtime 键缓存、缺席/损坏 fail-soft
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionRedirectOf, sessionRedirectTable } from '../src/redirect.ts';

const ROOT = path.resolve(path.join('sandbox', 'test-ledger-core-redirect-' + process.pid));
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const table = () => path.join(ROOT, 'meta', 'session-redirects.json');
const writeTable = (v: unknown, at?: Date) => {
  fs.mkdirSync(path.dirname(table()), { recursive: true });
  fs.writeFileSync(table(), typeof v === 'string' ? v : JSON.stringify(v));
  if (at !== undefined) fs.utimesSync(table(), at, at);
};

describe('sessionRedirectTable / sessionRedirectOf', () => {
  it('数据根相对 → 绝对；缺席的视角不出现；非对象条目跳过', () => {
    writeTable({
      r1: { session: 'reception/sessions/r1', delegation: 'reception/delegations/r1' },
      r2: { session: 'reception/sessions/r2' },
      bad: 'nope',
      also: null,
    });
    const hit = sessionRedirectOf(ROOT, 'r1');
    expect(hit).toEqual({ session: path.join(ROOT, 'reception', 'sessions', 'r1'), delegation: path.join(ROOT, 'reception', 'delegations', 'r1') });
    expect(sessionRedirectOf(ROOT, 'r2')).toEqual({ session: path.join(ROOT, 'reception', 'sessions', 'r2') });
    expect(sessionRedirectOf(ROOT, 'bad')).toBeUndefined();
    expect(sessionRedirectOf(ROOT, 'also')).toBeUndefined();
    expect(sessionRedirectOf(ROOT, 'unknown')).toBeUndefined();
    expect(sessionRedirectTable(ROOT).size).toBe(2);
  });

  it('表缺席 / 损坏 = 空表（fail-soft 回退布局根）', () => {
    expect(sessionRedirectTable(ROOT).size).toBe(0);
    writeTable('not-json{');
    expect(sessionRedirectTable(ROOT).size).toBe(0);
    writeTable([1, 2]);
    expect(sessionRedirectTable(ROOT).size).toBe(0);
  });

  it('mtime 缓存：mtime 前进后新条目可见（表只增语义）；表被删 → 回空', () => {
    writeTable({});
    expect(sessionRedirectOf(ROOT, 'r1')).toBeUndefined();
    writeTable({ r1: { session: 'reception/sessions/r1' } }, new Date(Date.now() + 10_000));
    expect(sessionRedirectOf(ROOT, 'r1')).toEqual({ session: path.join(ROOT, 'reception', 'sessions', 'r1') });
    fs.rmSync(table());
    expect(sessionRedirectOf(ROOT, 'r1')).toBeUndefined();
  });
});
