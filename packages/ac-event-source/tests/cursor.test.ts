// ============================================================
// cursor.test.ts —— 游标持久化（cr-1607 B7「断点续拉」）
//
// 必证：写穿盘面、跨实例（= 跨重启）可读、坏文件按空表重建（告警不阻断）、
// 多源共文件互不覆盖。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createFileCursorStore, createMemoryCursorStore } from '../src/cursor.ts';

const ROOT = path.join('sandbox', 'test-event-source-cursor-' + process.pid);
const FILE = path.join(ROOT, 'meta', 'inbound-eventsource-cursors.json');

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('文件游标存储', () => {
  it('set 即落盘；新实例（= 重启）读回同一游标', () => {
    const a = createFileCursorStore(FILE);
    expect(a.get('github-actions:o/r')).toBeUndefined();
    a.set('github-actions:o/r', '{"at":100,"ids":["run-1"]}');
    expect(fs.existsSync(FILE)).toBe(true);

    const b = createFileCursorStore(FILE); // 新实例：不共享内存态
    expect(b.get('github-actions:o/r')).toBe('{"at":100,"ids":["run-1"]}');
    // 落盘形态：版本化 JSON（tmp 不残留）
    const disk = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { version?: number; cursors?: Record<string, { cursor?: string }> };
    expect(disk.version).toBe(1);
    expect(disk.cursors?.['github-actions:o/r']?.cursor).toBe('{"at":100,"ids":["run-1"]}');
    expect(fs.existsSync(FILE + '.tmp')).toBe(false);
  });

  it('同文件多源互不覆盖（键 = provider id）', () => {
    const store = createFileCursorStore(FILE);
    store.set('a', 'ca');
    store.set('b', 'cb');
    store.set('a', 'ca2');
    const again = createFileCursorStore(FILE);
    expect(again.get('a')).toBe('ca2');
    expect(again.get('b')).toBe('cb');
  });

  it('坏文件 = 空表 + 告警（不阻断通道启动）', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, '{ 不是 JSON', 'utf8');
    const logs: string[] = [];
    const store = createFileCursorStore(FILE, (line) => logs.push(line));
    expect(store.get('a')).toBeUndefined();
    expect(logs.some((l) => l.includes('游标文件不可读'))).toBe(true);
    // 从坏文件恢复后照常可写
    store.set('a', 'ca');
    expect(createFileCursorStore(FILE).get('a')).toBe('ca');
  });

  it('文件缺席静默（首启不是异常）；条目形状非法按缺失处理', () => {
    const logs: string[] = [];
    const store = createFileCursorStore(FILE, (line) => logs.push(line));
    expect(store.get('a')).toBeUndefined();
    expect(logs).toEqual([]);

    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ version: 1, cursors: { a: { cursor: 42 }, b: { cursor: '' }, c: { cursor: 'ok' } } }), 'utf8');
    const again = createFileCursorStore(FILE);
    expect(again.get('a')).toBeUndefined();
    expect(again.get('b')).toBeUndefined();
    expect(again.get('c')).toBe('ok');
  });
});

describe('内存游标存储', () => {
  it('初值可注入、snapshot 反映写入（「重启」= 把 snapshot 交给新实例）', () => {
    const store = createMemoryCursorStore({ x: 'cx' });
    expect(store.get('x')).toBe('cx');
    store.set('y', 'cy');
    expect(store.snapshot()).toEqual({ x: 'cx', y: 'cy' });
    const restarted = createMemoryCursorStore(store.snapshot());
    expect(restarted.get('y')).toBe('cy');
  });
});
