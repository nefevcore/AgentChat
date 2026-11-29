// ============================================================
// ac-inbound-row/tests/text.test.ts —— cr-1461 入站表情规范化
// ============================================================
import { describe, it, expect } from 'vitest';
import { normalizeInboundText } from '../src/text.ts';

const extOf = (name: string): string => Buffer.from(JSON.stringify({ text: name }), 'utf8').toString('base64');

describe('cr-1461 入站表情规范化', () => {
  it('真机采样复现：[摆烂] / [笔芯] 正确解码', () => {
    // 原始样本来自 2026-11-29 判定卷（faceType=4 + ext）
    const raw1 = '<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+aRhueDgl0ifQ==">';
    expect(normalizeInboundText(raw1).text).toBe('[表情:摆烂]');
    const raw2 = '<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+eslOiKr10ifQ==">';
    expect(normalizeInboundText(raw2).text).toBe('[表情:笔芯]');
  });

  it('ext 解不出名字 → 给 faceType（不伪造名称）', () => {
    const bad = '<faceType=7,faceId="",ext="!!!not-base64!!!">';
    expect(normalizeInboundText(bad).text).toBe('[表情:faceType=7]');
    const empty = '<faceType=3,faceId="100",ext="">';
    expect(normalizeInboundText(empty).text).toBe('[表情:faceType=3]');
  });

  it('混排：文字 + 多个表情', () => {
    const raw = '你好' + '<faceType=4,faceId="",ext="' + extOf('[笑哭]') + '">' + '再见';
    expect(normalizeInboundText(raw).text).toBe('你好[表情:笑哭]再见');
  });

  it('无标记 → 原样返回且 changed=false（零成本快路径）', () => {
    const r = normalizeInboundText('普通消息，含 <faceType 字样但不成形');
    expect(r.changed).toBe(false);
    expect(r.text).toBe('普通消息，含 <faceType 字样但不成形');
  });

  it('表情数量上限（防超长正文）', () => {
    const one = '<faceType=4,faceId="",ext="' + extOf('[笑哭]') + '">';
    const r = normalizeInboundText(one.repeat(30));
    expect(r.text).toContain('[表情:笑哭]');
    expect(r.text).toContain('[表情]'); // 超上限的降级为无名字
    expect(r.text.length).toBeLessThan(300);
  });
});
