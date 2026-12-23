// ============================================================
// cr-1972 anchor-map：per-agent×会话水位锚文件读写（六处注入行并源的
// 公共半边）。数据根恒 sandbox 独立目录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseNonEmptyString, readAnchorMap, writeAnchorMap } from '../src/index.ts';

const ROOT = path.join('sandbox', 'test-coreutils-anchor-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const FILE = path.join(ROOT, 'files', 'a1', 'env-pulse', '.anchors.json');
/** ac-env-pulse 水位口径：有限非负数（0 合法——首注时日志为空） */
const parseSeq = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
/** ac-skill 存量归一口径：纯字符串 → { catalog }；非数组对象原样；其余非法 */
const parseSkill = (v: unknown): { catalog?: string } | undefined => {
  if (typeof v === 'string') return { catalog: v };
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as { catalog?: string }) : undefined;
};

describe('readAnchorMap（cr-1972 锚读）', () => {
  it('文件缺席 / 坏 JSON / 顶层非对象（字符串、数组、null）→ 无值（undefined，不抛）', () => {
    expect(readAnchorMap(FILE, 'c1', parseSeq)).toBeUndefined();
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    for (const text of ['{"c1": 1', '"abc"', '[1,2]', 'null', '']) {
      fs.writeFileSync(FILE, text, 'utf-8');
      expect(readAnchorMap(FILE, 'c1', parseSeq)).toBeUndefined();
    }
  });

  it('按键取值：0 是合法值；非法类型 / 负数 → undefined；他键不干扰', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ c1: 0, c2: 'x', c3: -1, c4: 7 }), 'utf-8');
    expect(readAnchorMap(FILE, 'c1', parseSeq)).toBe(0);
    expect(readAnchorMap(FILE, 'c2', parseSeq)).toBeUndefined();
    expect(readAnchorMap(FILE, 'c3', parseSeq)).toBeUndefined();
    expect(readAnchorMap(FILE, 'c4', parseSeq)).toBe(7);
    expect(readAnchorMap(FILE, 'nope', parseSeq)).toBeUndefined();
  });

  it('parseNonEmptyString：剔空串（ac-datetime 小时桶键 / 执行者与在飞票指纹口径）', () => {
    expect(parseNonEmptyString('abc')).toBe('abc');
    expect(parseNonEmptyString('')).toBeUndefined();
    expect(parseNonEmptyString(5)).toBeUndefined();
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ a: '2026-12-23 20', b: '' }), 'utf-8');
    expect(readAnchorMap(FILE, 'a', parseNonEmptyString)).toBe('2026-12-23 20');
    expect(readAnchorMap(FILE, 'b', parseNonEmptyString)).toBeUndefined();
  });

  it('存量形态归一归 parse：ac-skill 纯字符串锚（cr-1249～1464）读为 { catalog }；数组值非法', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ legacy: 'fp1', cur: { catalog: 'fp2', loaded: { s: 'h' } }, arr: ['x'] }), 'utf-8');
    expect(readAnchorMap(FILE, 'legacy', parseSkill)).toEqual({ catalog: 'fp1' });
    expect(readAnchorMap(FILE, 'cur', parseSkill)).toEqual({ catalog: 'fp2', loaded: { s: 'h' } });
    expect(readAnchorMap(FILE, 'arr', parseSkill)).toBeUndefined();
  });
});

describe('writeAnchorMap（cr-1972 锚写）', () => {
  it('新建：目录递归创建、文件 = 单键紧凑 JSON、无 .tmp 残留', () => {
    writeAnchorMap(FILE, 'c1', 0, parseSeq);
    expect(fs.readFileSync(FILE, 'utf-8')).toBe('{"c1":0}');
    expect(fs.readdirSync(path.dirname(FILE))).toEqual(['.anchors.json']);
  });

  it('改一键：其余键值与键序逐字节不动（存量文件零迁移）；已有键原位、新键尾追', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, '{"c2":5,"c1":1,"c3":"kept"}', 'utf-8');
    writeAnchorMap(FILE, 'c1', 9, parseSeq);
    expect(fs.readFileSync(FILE, 'utf-8')).toBe('{"c2":5,"c1":9,"c3":"kept"}'); // 他键含非法值（字符串）也原样保留
    writeAnchorMap(FILE, 'c9', 2, parseSeq);
    expect(fs.readFileSync(FILE, 'utf-8')).toBe('{"c2":5,"c1":9,"c3":"kept","c9":2}');
  });

  it('其余键经 parse 归一：存量纯字符串 → 对象形态（ac-skill 迁移中写法不变）', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, '{"legacy":"fp1","cur":{"catalog":"fp2"}}', 'utf-8');
    writeAnchorMap(FILE, 'cur', { catalog: 'fp3' }, parseSkill);
    expect(JSON.parse(fs.readFileSync(FILE, 'utf-8'))).toEqual({ legacy: { catalog: 'fp1' }, cur: { catalog: 'fp3' } });
  });

  it('坏文件 / 顶层非对象 → 覆盖重建为本键', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    for (const text of ['{"c1": 1', '[1,2]', 'null']) {
      fs.writeFileSync(FILE, text, 'utf-8');
      writeAnchorMap(FILE, 'c1', 4, parseSeq);
      expect(fs.readFileSync(FILE, 'utf-8')).toBe('{"c1":4}');
    }
  });

  it('fail-soft：目录不可建（祖先路径是文件）不抛、不落 .tmp', () => {
    const blocked = path.join(ROOT, 'file-not-dir', '.anchors.json');
    fs.writeFileSync(path.join(ROOT, 'file-not-dir'), 'x', 'utf-8');
    expect(() => writeAnchorMap(blocked, 'c1', 1, parseSeq)).not.toThrow();
    expect(fs.readdirSync(ROOT)).toEqual(['file-not-dir']);
  });
});
