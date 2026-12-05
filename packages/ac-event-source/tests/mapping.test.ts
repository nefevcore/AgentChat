// ============================================================
// mapping.test.ts —— 事件 → InboundMessage 映射（cr-1607 B7）
//
// 覆盖 §六 B7 的两条语义：无用户身份（from.id = 事件源身份，channel 占位 =
// sourceId）；作者类型映射（缺省 / 机器 → 'bot' → 行侧强度 Gate → observed；
// 平台指认的人 → 'human' → 照常判定）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { authorOfEvent, eventTextOf, toInboundMessage } from '../src/mapping.ts';
import type { SourceEvent } from '../src/types.ts';

const BOT_EVENT: SourceEvent = {
  id: 'gh-run-42-1-completed-failure',
  at: 1_700_000_000_000,
  kind: 'ci.run.failure',
  title: 'CI「build」失败 · main',
  text: '触发 push · run #42',
  url: 'https://github.com/o/r/actions/runs/42',
};

describe('作者类型映射（强度入口）', () => {
  it('缺省 actor = 机器作者 → author:bot（行侧只登记 observed 票、不起判定 run）', () => {
    const msg = toInboundMessage(BOT_EVENT, { sourceId: 'git' });
    expect(msg.author).toBe('bot');
    expect(authorOfEvent(BOT_EVENT)).toBe('bot');
  });

  it('显式机器作者同判；平台指认的人 → author:human（照常判定）', () => {
    expect(toInboundMessage({ ...BOT_EVENT, actor: { id: 'dependabot', type: 'bot' } }, { sourceId: 'git' }).author).toBe('bot');
    expect(toInboundMessage({ ...BOT_EVENT, actor: { id: 'alice', type: 'human' } }, { sourceId: 'git' }).author).toBe('human');
    expect(authorOfEvent({ ...BOT_EVENT, actor: { id: 'alice', type: 'human' } })).toBe('human');
  });
});

describe('无用户身份的来源词形', () => {
  it('from.id = 事件源身份；channel 占位缺省同词（行侧按 cfg.id 归一，cr-1457）', () => {
    const msg = toInboundMessage(BOT_EVENT, { sourceId: 'git' });
    expect(msg.from).toEqual({ id: 'git' });
    expect(msg.channel).toBe('git');
    expect(msg.msgId).toBe(BOT_EVENT.id); // 行侧幂等键就是它
    expect(msg.at).toBe(BOT_EVENT.at);
  });

  it('sourceName 落 from.name（判定读面展示）；显式 channel 覆盖占位', () => {
    const msg = toInboundMessage(BOT_EVENT, { sourceId: 'git', sourceName: 'GitHub Actions（o/r）', channel: 'ci' });
    expect(msg.from).toEqual({ id: 'git', name: 'GitHub Actions（o/r）' });
    expect(msg.channel).toBe('ci');
  });

  it('线程键透传（同键后续事件命中票即直通续投，cr-1602）；空串不落键', () => {
    expect(toInboundMessage({ ...BOT_EVENT, thread: 'pr-7' }, { sourceId: 'git' }).thread).toBe('pr-7');
    expect(toInboundMessage({ ...BOT_EVENT, thread: '' }, { sourceId: 'git' }).thread).toBeUndefined();
  });

  it('sourceId 空 = 构造期错误（无身份就无法过白名单 / 定 scope）', () => {
    expect(() => toInboundMessage(BOT_EVENT, { sourceId: '' })).toThrow(/sourceId/);
  });
});

describe('正文拼装', () => {
  it('title + text + url 三段，URL 已含则不重复', () => {
    expect(eventTextOf(BOT_EVENT)).toBe('CI「build」失败 · main\n触发 push · run #42\nhttps://github.com/o/r/actions/runs/42');
    expect(eventTextOf({ ...BOT_EVENT, text: '见 https://github.com/o/r/actions/runs/42' }))
      .toBe('CI「build」失败 · main\n见 https://github.com/o/r/actions/runs/42');
  });

  it('text 与 title 相同不重复；空正文回落 [kind]（绝不产出空正文）', () => {
    expect(eventTextOf({ ...BOT_EVENT, title: '同一行', text: '同一行', url: '' })).toBe('同一行');
    expect(eventTextOf({ id: 'e', at: 1, kind: 'push' })).toBe('[push]');
    expect(eventTextOf({ id: 'e', at: 1, kind: '' })).toBe('[事件]');
  });

  it('附件保真；空附件不落键', () => {
    const att = { kind: 'image' as const, url: 'https://x/a.png' };
    expect(toInboundMessage({ ...BOT_EVENT, attachments: [att] }, { sourceId: 'git' }).attachments).toEqual([att]);
    expect(toInboundMessage({ ...BOT_EVENT, attachments: [] }, { sourceId: 'git' }).attachments).toBeUndefined();
  });

  it('at 非法回落当前时刻；raw 缺省带事件本体（审计面）', () => {
    const msg = toInboundMessage({ ...BOT_EVENT, at: Number.NaN }, { sourceId: 'git' });
    expect(msg.at).toBeGreaterThan(0);
    expect(msg.raw).toMatchObject({ id: BOT_EVENT.id });
    const raw = { payload: 1 };
    expect(toInboundMessage({ ...BOT_EVENT, raw }, { sourceId: 'git' }).raw).toBe(raw);
  });

  it('缺事件 id = 无幂等键 → 抛错（宁可丢一条，不让不可去重的事件进账）', () => {
    expect(() => toInboundMessage({ ...BOT_EVENT, id: '' }, { sourceId: 'git' })).toThrow(/id/);
  });
});
