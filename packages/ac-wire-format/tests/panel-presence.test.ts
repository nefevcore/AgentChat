// ============================================================
// ac-wire-format 测试：面板在场回报的入站载荷解析（cr-2120 P3）
// ============================================================
import { describe, expect, it } from 'vitest';
import { PANEL_PRESENCE_FRAME, PANEL_PRESENCE_TTL_MS, parsePanelPresence } from '../src/index.ts';

describe('parsePanelPresence（面板在场回报）', () => {
  it('rpc params 直给形 { key, types }：单条；type 非空串才留、uses 只认字符串数组', () => {
    expect(parsePanelPresence({
      key: 'alpha~user',
      types: [
        { type: 'checklist', uses: ['read', 'glob'] },
        { type: 'kanban' },
        { type: '', uses: ['x'] },            // 空 type 丢弃
        { uses: ['x'] },                       // 缺 type 丢弃
        'junk',                                // 非对象丢弃
        { type: 'adt', uses: 'read' },         // uses 非数组 → 不带 uses
        { type: 'job', uses: ['list', 1, '', null] }, // uses 混入非串 → 过滤
      ],
    })).toEqual([{
      key: 'alpha~user',
      types: [
        { type: 'checklist', uses: ['read', 'glob'] },
        { type: 'kanban' },
        { type: 'adt' },
        { type: 'job', uses: ['list'] },
      ],
    }]);
  });

  it('契约帧形 { args: [{ key, types }, …] }：逐项解析保序（切会话一帧带「旧键撤场 + 新键在场」两条）', () => {
    expect(parsePanelPresence({ args: [
      { key: 'old~user', types: [] },
      { key: 'k1', types: [{ type: 'checklist' }] },
      'junk',                                 // 非法条目跳过，不殃及同帧其他条目
    ] })).toEqual([
      { key: 'old~user', types: [] },
      { key: 'k1', types: [{ type: 'checklist' }] },
    ]);
  });

  it('types 空 / 缺席 / 非数组 = 离场（空表照回，由宿主广播离场）', () => {
    expect(parsePanelPresence({ key: 'k1', types: [] })).toEqual([{ key: 'k1', types: [] }]);
    expect(parsePanelPresence({ key: 'k1' })).toEqual([{ key: 'k1', types: [] }]);
    expect(parsePanelPresence({ key: 'k1', types: 'checklist' })).toEqual([{ key: 'k1', types: [] }]);
  });

  it('无合法条目 → 空数组（缺 key / 非对象 / args 空 / args 全非法）', () => {
    expect(parsePanelPresence({ types: [{ type: 'x' }] })).toEqual([]);
    expect(parsePanelPresence({ key: '' })).toEqual([]);
    expect(parsePanelPresence({ args: [] })).toEqual([]);
    expect(parsePanelPresence({ args: ['x'] })).toEqual([]);
    expect(parsePanelPresence(null)).toEqual([]);
    expect(parsePanelPresence('k1')).toEqual([]);
  });

  it('词汇常量：方法名与契约帧 type 同词；TTL = 30s 心跳 × 5', () => {
    expect(PANEL_PRESENCE_FRAME).toBe('panel/presence');
    expect(PANEL_PRESENCE_TTL_MS).toBe(150_000);
  });
});
