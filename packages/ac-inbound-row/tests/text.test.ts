// ============================================================
// ac-inbound-row/tests/text.test.ts —— 入站表情规范化
// ============================================================
import { describe, it, expect } from 'vitest';
import { normalizeInboundText } from '../src/text.ts';

const extOf = (name: string): string => Buffer.from(JSON.stringify({ text: name }), 'utf8').toString('base64');

describe('入站表情规范化', () => {
  it('真机采样复现：[摆烂] / [笔芯] 正确解码，并产出结构化 faces[]', () => {
    // 原始样本来自判定卷（faceType=4 + ext）
    const raw1 = '<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+aRhueDgl0ifQ==">';
    const r1 = normalizeInboundText(raw1);
    expect(r1.text).toBe('[表情:摆烂]');
    expect(r1.faces).toEqual([{ faceType: 4, faceId: '', name: '摆烂' }]);
    const raw2 = '<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+eslOiKr10ifQ==">';
    expect(normalizeInboundText(raw2).text).toBe('[表情:笔芯]');
  });

  it('faceType=1 / faceId=32 真机样本：[表情:疑问] + faces 带 faceId', () => {
    const raw = '<faceType=1,faceId="32",ext="eyJ0ZXh0Ijoi55aR6ZeuIn0=">';
    const r = normalizeInboundText(raw);
    expect(r.text).toBe('[表情:疑问]');
    expect(r.faces).toEqual([{ faceType: 1, faceId: '32', name: '疑问' }]);
  });

  it('ext 解不出名字：faceId 有名称映射则美化，否则给 faceType（不伪造名称）', () => {
    const bad = '<faceType=7,faceId="",ext="!!!not-base64!!!">';
    expect(normalizeInboundText(bad).text).toBe('[表情:faceType=7]');
    const empty = '<faceType=3,faceId="100",ext="">';
    expect(normalizeInboundText(empty).text).toBe('[表情:faceType=3]');
    // faceId=32 无 ext → 名称映射表兜底（疑问），faces 仍带 faceId
    const byId = normalizeInboundText('<faceType=1,faceId="32",ext="">');
    expect(byId.text).toBe('[表情:疑问]');
    expect(byId.faces).toEqual([{ faceType: 1, faceId: '32', name: '疑问' }]);
  });

  it('混排：文字 + 多个表情（faces 按出现顺序）', () => {
    const raw = '你好' + '<faceType=4,faceId="",ext="' + extOf('[笑哭]') + '">' + '再见'
      + '<faceType=1,faceId="32",ext="' + extOf('[疑问]') + '">';
    const r = normalizeInboundText(raw);
    expect(r.text).toBe('你好[表情:笑哭]再见[表情:疑问]');
    expect(r.faces).toEqual([
      { faceType: 4, faceId: '', name: '笑哭' },
      { faceType: 1, faceId: '32', name: '疑问' },
    ]);
  });

  it('无标记 → 原样返回且 changed=false、faces 空（零成本快路径）', () => {
    const r = normalizeInboundText('普通消息，含 <faceType 字样但不成形');
    expect(r.changed).toBe(false);
    expect(r.text).toBe('普通消息，含 <faceType 字样但不成形');
    expect(r.faces).toEqual([]);
  });

  it('表情数量上限（防超长正文）', () => {
    const one = '<faceType=4,faceId="",ext="' + extOf('[笑哭]') + '">';
    const r = normalizeInboundText(one.repeat(30));
    expect(r.text).toContain('[表情:笑哭]');
    expect(r.text).toContain('[表情]'); // 超上限的降级为无名字
    expect(r.text.length).toBeLessThan(300);
  });
});
