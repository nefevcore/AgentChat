// ============================================================
// ac-im-qqbot 单测（cr-1404）：消息解析纯函数面（零 IO）——
// C2C/群@ 来源 openid、附件保真、纯图片消息不丢（附录 A #6）、
// 真空消息才丢（附录 A #3 事件帧形状）。
// ============================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createQqBotAdapter, msgSeqCounters, nextMsgSeq } from '../src/index.ts';
import { attachmentsOf, isGroupEvent, openidOf, toInboundMessage, type QqEvent } from '../src/index.ts';

const C2C: QqEvent = {
  t: 'C2C_MESSAGE_CREATE',
  d: { id: 'm-1', content: '你好', author: { user_openid: 'u-1', username: '小明' }, timestamp: '2026-11-29T10:00:00+08:00' },
};
const GROUP: QqEvent = {
  t: 'GROUP_AT_MESSAGE_CREATE',
  d: { id: 'm-2', content: '@bot 看下', group_openid: 'g-1', author: { member_openid: 'u-2' } },
};

describe('来源判定', () => {
  it('群事件与 C2C 事件区分', () => {
    expect(isGroupEvent(GROUP)).toBe(true);
    expect(isGroupEvent(C2C)).toBe(false);
  });

  it('openid：C2C 取 user_openid，群取 group_openid（回程路由键）', () => {
    expect(openidOf(C2C)).toBe('u-1');
    expect(openidOf(GROUP)).toBe('g-1');
  });

  it('群消息发言者取 member_openid 作 from.id（白名单按发言者判）', () => {
    const msg = toInboundMessage(GROUP, 'qq');
    expect(msg?.from.id).toBe('u-2');
  });

  it('群消息带 groupId（cr-1410：行侧据此明确拒收，不误当私聊）', () => {
    expect(toInboundMessage(GROUP, 'qq')?.groupId).toBe('g-1');
    expect(toInboundMessage(C2C, 'qq')?.groupId).toBeUndefined();
  });
});

describe('附件', () => {
  it('content_type 判图 + 扩展名兜底', () => {
    const atts = attachmentsOf({
      t: 'C2C_MESSAGE_CREATE',
      d: { attachments: [{ content_type: 'image/png', url: 'https://a/1' }, { filename: 'doc.pdf', url: 'https://a/2' }, { filename: 'pic.JPG', url: 'https://a/3' }] },
    });
    expect(atts.map((a) => a.kind)).toEqual(['image', 'file', 'image']);
    expect(atts[0].mime).toBe('image/png');
  });

  it('无 url 的附件跳过（不可路由）', () => {
    expect(attachmentsOf({ t: 'C2C_MESSAGE_CREATE', d: { attachments: [{ content_type: 'image/png' }] } })).toEqual([]);
  });
});

describe('toInboundMessage', () => {
  it('C2C 消息：文本/来源/时间戳（含偏移）', () => {
    const msg = toInboundMessage(C2C, 'qq');
    expect(msg).toMatchObject({ channel: 'qq', text: '你好', msgId: 'm-1' });
    expect(msg?.from).toEqual({ id: 'u-1', name: '小明' });
    expect(msg?.at).toBe(Date.parse('2026-11-29T10:00:00+08:00'));
  });

  it('纯图片消息：text 空但地址非空 → 不丢弃（附录 A #6）', () => {
    const msg = toInboundMessage({ t: 'C2C_MESSAGE_CREATE', d: { id: 'm-3', content: '', author: { user_openid: 'u-1' }, attachments: [{ content_type: 'image/png', url: 'https://a/x' }] } }, 'qq');
    expect(msg).not.toBeNull();
    expect(msg?.text).toBe('');
    expect(msg?.attachments).toHaveLength(1);
  });

  it('真空消息（无文本无附件）与 READY 等非消息事件 → null', () => {
    expect(toInboundMessage({ t: 'C2C_MESSAGE_CREATE', d: { content: '   ', author: { user_openid: 'u' } } }, 'qq')).toBeNull();
    expect(toInboundMessage({ t: 'READY', d: {} }, 'qq')).toBeNull();
    expect(toInboundMessage({ t: 'RESUMED', d: {} }, 'qq')).toBeNull();
  });

  it('raw 原样保留（诊断面）', () => {
    const msg = toInboundMessage(C2C, 'qq');
    expect(msg?.raw).toBe(C2C);
  });
});

describe('cr-1796 出向 msg_seq：行侧供给（Recipient.seq）优先，进程内计数只兜底', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); msgSeqCounters.clear(); });

  /** 桩 fetch：token 端点发 token；消息端点记录请求体（返回 200 + id） */
  function stubFetch(): Array<Record<string, unknown>> {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      if (String(url).includes('bots.qq.com')) {
        return new Response(JSON.stringify({ access_token: 'tk', expires_in: 7200 }), { status: 200 });
      }
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'sent-1' }), { status: 200 });
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return bodies;
  }

  it('Recipient.seq 在场 → 原样作 msg_seq（不触碰进程内计数）', async () => {
    const bodies = stubFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    const r = await adapter.send!({ id: 'u1', seq: 7 }, '终稿', 'm-1'); // qqbot 实现了 send（可选面 cr-1908——事件源 / webui 才不实现）
    expect(r.ok).toBe(true);
    expect(bodies[0]).toMatchObject({ msg_type: 0, msg_id: 'm-1', msg_seq: 7, content: '终稿' });
    expect(msgSeqCounters.size).toBe(0);
  });

  it('行侧未供给 → 退进程内计数（被动递增 / 主动恒 1）', async () => {
    const bodies = stubFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    await adapter.send!({ id: 'u1' }, '一', 'm-1');
    await adapter.send!({ id: 'u1' }, '二', 'm-1');
    await adapter.send!({ id: 'u1' }, '主动');

    expect(bodies.map((b) => b.msg_seq)).toEqual([1, 2, 1]);
  });
});

describe('cr-1445 msg_seq 递增（QQ 被动回复去重键）', () => {
  it('同一 msg_id 连续发送 → seq 递增（1,2,3…）', () => {
    msgSeqCounters.clear();
    expect(nextMsgSeq('mid-a')).toBe(1);
    expect(nextMsgSeq('mid-a')).toBe(2);
    expect(nextMsgSeq('mid-a')).toBe(3);
  });

  it('不同 msg_id 独立计数', () => {
    msgSeqCounters.clear();
    expect(nextMsgSeq('mid-a')).toBe(1);
    expect(nextMsgSeq('mid-b')).toBe(1);
    expect(nextMsgSeq('mid-a')).toBe(2);
  });
});
