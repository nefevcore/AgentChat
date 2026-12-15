// ============================================================
// view-selector.test.ts —— 会话头视图选择器模型（cr-1750）
//
// 纯派生锁：直答 / 独立会话两档（值 = feed viewMode 原词）；群 = IM +
// 成员轨迹分组（组名只在组首项——kit Select cr-1722 分组协议）；成员下钻 =
// 同一选项集、当前项 = member:<id>（返回群聊 = 选 IM）；值编码往返。
// ============================================================
import { describe, it, expect } from 'vitest';
import { chatViewModel, groupViewModel, memberView, memberOfView, MEMBER_GROUP } from '../client/header/viewSelector.ts';

const nameOf = (id: string) => ({ alice: '爱丽丝' } as Record<string, string>)[id] ?? id;

describe('cr-1750：视图选择器模型', () => {
  it('直答 / 独立会话：轨迹 ⇄ IM 两档，当前项 = 分区 viewMode 原词', () => {
    const trace = chatViewModel('trace');
    expect(trace.options.map((o) => o.value)).toEqual(['trace', 'im']);
    expect(trace.options.every((o) => o.group === undefined)).toBe(true);
    expect(trace.current).toBe('trace');
    expect(chatViewModel('im').current).toBe('im');
  });

  it('群：IM 在前 + 成员轨迹分组（组名只在组首项）；群形态当前项 = IM', () => {
    const m = groupViewModel(['alice', 'bob'], nameOf, null);
    expect(m.options.map((o) => o.value)).toEqual(['im', 'member:alice', 'member:bob']);
    expect(m.options.map((o) => o.label)).toEqual(['IM 视图', '爱丽丝', 'bob']); // 名册缺名回落 id
    expect(m.options.map((o) => o.group)).toEqual([undefined, MEMBER_GROUP, MEMBER_GROUP]);
    expect(m.current).toBe('im');
  });

  it('成员下钻：同一选项集、当前项 = member:<id>（返回群聊 = 选 IM）', () => {
    const m = groupViewModel(['alice', 'bob'], nameOf, 'bob');
    expect(m.options.map((o) => o.value)).toEqual(['im', 'member:alice', 'member:bob']);
    expect(m.current).toBe('member:bob');
    // 触发器对带组名的选中项显示「组 · 项」——只读头读作「成员轨迹 · bob」
    expect(m.options.find((o) => o.value === m.current)?.group).toBe(MEMBER_GROUP);
  });

  it('值编码往返：成员项 → id；两档词 → null', () => {
    expect(memberView('alice')).toBe('member:alice');
    expect(memberOfView('member:alice')).toBe('alice');
    expect(memberOfView('trace')).toBeNull();
    expect(memberOfView('im')).toBeNull();
  });
});

