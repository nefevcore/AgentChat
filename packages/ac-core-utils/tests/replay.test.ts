// ============================================================
// cr-1972 inReplay：注入行回放在场判定（cr-1645 四处骨架并源的半边）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { inReplay, type ReplayRow } from '../src/index.ts';

/** ctx.get 最小结构面替身：只认 'session' */
const faceOf = (session: unknown): { get(name: string): unknown } => ({ get: (name) => (name === 'session' ? session : undefined) });
const bySource = (source: string, block: string) => (rows: ReplayRow[]) => rows.some((r) => r.source === source && r.content === block);

describe('inReplay（cr-1972 回放在场判定）', () => {
  it('session 行未装 / 无 records 函数 → true（无法证伪即维持锚判定）', async () => {
    expect(await inReplay(faceOf(undefined), 'c1', bySource('skill', 'x'))).toBe(true);
    expect(await inReplay(faceOf({}), 'c1', bySource('skill', 'x'))).toBe(true);
    expect(await inReplay(faceOf({ records: 'nope' }), 'c1', bySource('skill', 'x'))).toBe(true);
  });

  it('records 读失败 / 判据抛错 → true（fail-open）', async () => {
    const failing = { records: async () => { throw new Error('boom'); } };
    expect(await inReplay(faceOf(failing), 'c1', bySource('skill', 'x'))).toBe(true);
    expect(await inReplay(faceOf({ records: async () => null }), 'c1', bySource('skill', 'x'))).toBe(true);
  });

  it('在场以判据定：同 source 同字节行 → true；仅他 source / 异字节 → false；会话键透传', async () => {
    const asked: string[] = [];
    const session = {
      records: async (id: string) => { asked.push(id); return [{ source: 'skill', content: 'A' }, { source: 'executor', content: 'B' }]; },
    };
    expect(await inReplay(faceOf(session), 'c7', bySource('skill', 'A'))).toBe(true);
    expect(await inReplay(faceOf(session), 'c7', bySource('executor', 'A'))).toBe(false);
    expect(await inReplay(faceOf(session), 'c7', bySource('datetime', 'A'))).toBe(false);
    expect(asked).toEqual(['c7', 'c7', 'c7']);
  });
});

