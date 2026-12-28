// ============================================================
// ac-im-qqbot 单测：消息解析纯函数面（零 IO）——
// C2C/群@ 来源 openid、附件保真、纯图片消息不丢、
// 真空消息才丢（事件帧形状缺字段）。
// ============================================================
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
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

  it('群消息带 groupId（行侧据此明确拒收，不误当私聊）', () => {
    expect(toInboundMessage(GROUP, 'qq')?.groupId).toBe('g-1');
    expect(toInboundMessage(C2C, 'qq')?.groupId).toBeUndefined();
  });
});

describe('附件', () => {
  it('content_type 判图 + 扩展名兜底', () => {
    const atts = attachmentsOf({
      t: 'C2C_MESSAGE_CREATE',
      d: { attachments: [{ content_type: 'image/png', url: 'https://a/1' }, { filename: 'doc.pdf', url: 'https://a/2' }, { filename: 'pic.JPG', url: 'https://a/3' }, { content_type: 'image', url: 'https://a/4' }] },
    });
    expect(atts.map((a) => a.kind)).toEqual(['image', 'file', 'image', 'image']);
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

  it('纯图片消息：text 空但地址非空 → 不丢弃', () => {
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

describe('出向 msg_seq：行侧供给（Recipient.seq）优先，进程内计数只兜底', () => {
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
    const r = await adapter.send!({ id: 'u1', seq: 7 }, '终稿', 'm-1'); // qqbot 实现了 send（可选面：事件源 / webui 才不实现）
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

describe('msg_seq 递增（QQ 被动回复去重键）', () => {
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

describe('出向富媒体（sendMedia）：QQ 上传 file_info → msg_type=7', () => {
  const TMP = path.join('sandbox', 'test-qqbot-media-' + process.pid);

  interface Captured {
    url: string;
    method: string;
    body: unknown;
  }

  /** 桩 fetch：token / files / messages / 分片端点全捕获 */
  function stubMediaFetch(over?: {
    parts?: Array<{ index?: number; presigned_url: string; block_size?: number }>;
  }): Captured[] {
    const calls: Captured[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: unknown }) => {
      const u = String(url);
      const method = init?.method ?? 'GET';
      const raw = init?.body;
      let body: unknown = raw;
      if (typeof raw === 'string') {
        try { body = JSON.parse(raw); } catch { body = raw; }
      }
      calls.push({ url: u, method, body });
      if (u.includes('bots.qq.com')) {
        return new Response(JSON.stringify({ access_token: 'tk', expires_in: 7200 }), { status: 200 });
      }
      if (u.includes('/upload_prepare')) {
        return new Response(JSON.stringify({
          upload_id: 'up-1',
          block_size: '3145728',
          parts: over?.parts ?? [
            { index: 0, presigned_url: 'https://cos.example/part-0', block_size: '3145728' },
            { index: 1, presigned_url: 'https://cos.example/part-1', block_size: '3145728' },
          ],
        }), { status: 200 });
      }
      if (u.startsWith('https://cos.example/')) {
        return new Response('', { status: 200 });
      }
      if (u.includes('/upload_part_finish')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.includes('/files')) {
        // 分片合并（带 upload_id）与直传/URL 上传同端点——统一回 file_info
        return new Response(JSON.stringify({ file_info: 'FI-' + calls.length, ttl: 300 }), { status: 200 });
      }
      if (u.includes('/messages')) {
        return new Response(JSON.stringify({ id: 'sent-media-1' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    return calls;
  }

  beforeEach(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
    fs.mkdirSync(TMP, { recursive: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    msgSeqCounters.clear();
  });
  afterEach(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    msgSeqCounters.clear();
  });

  it('公网 URL 图片：POST /files {file_type:1, url, srv_send_msg:false}（无伪造 srv_file_id）→ msg_type:7', async () => {
    const calls = stubMediaFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    const r = await adapter.sendMedia!({ id: 'u1', seq: 4 }, { kind: 'image', url: 'https://example.com/a.png' }, 'm-1');
    expect(r).toMatchObject({ ok: true, messageId: 'sent-media-1' });
    const files = calls.find((c) => c.url.includes('/files'))!;
    expect(files.body).toMatchObject({ file_type: 1, url: 'https://example.com/a.png', srv_send_msg: false });
    expect(files.body).not.toHaveProperty('srv_file_id');
    const msg = calls.find((c) => c.url.includes('/messages'))!;
    expect(msg.body).toMatchObject({ msg_type: 7, msg_id: 'm-1', msg_seq: 4, media: { file_info: expect.stringMatching(/^FI-/) } });
  });

  it('kind → file_type 映射（image 1 / video 2 / voice 3 / file 4）', async () => {
    const calls = stubMediaFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    for (const kind of ['image', 'video', 'voice', 'file'] as const) {
      const r = await adapter.sendMedia!({ id: 'u1' }, { kind, url: 'https://example.com/x' }, undefined);
      expect(r.ok).toBe(true);
    }
    const types = calls.filter((c) => c.url.includes('/files')).map((c) => (c.body as { file_type: number }).file_type);
    expect(types).toEqual([1, 2, 3, 4]);
  });

  it('本地图片文件（≤5MB）：file_data base64 直传（file_name 保留）→ msg_type=7，无需公网 URL', async () => {
    const file = path.join(TMP, 'shot.png');
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    fs.writeFileSync(file, bytes);
    const calls = stubMediaFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    const r = await adapter.sendMedia!({ id: 'u1', seq: 2 }, { kind: 'image', path: file, filename: 'shot.png' }, 'm-2');
    expect(r.ok).toBe(true);
    const files = calls.find((c) => c.url.includes('/files'))!;
    expect(files.body).toMatchObject({ file_type: 1, file_name: 'shot.png', srv_send_msg: false });
    expect((files.body as { file_data: string }).file_data).toBe(bytes.toString('base64'));
    expect(files.body).not.toHaveProperty('url');
    const msg = calls.find((c) => c.url.includes('/messages'))!;
    expect(msg.body).toMatchObject({ msg_type: 7, msg_id: 'm-2', msg_seq: 2 });
  });

  it('本地大文件（>5MB）：走分片上传（prepare → PUT → part_finish → merge）', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 0xab);
    const file = path.join(TMP, 'big.png');
    fs.writeFileSync(file, big);
    const calls = stubMediaFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    const r = await adapter.sendMedia!({ id: 'u1' }, { kind: 'image', path: file, filename: 'big.png' }, undefined);
    expect(r.ok).toBe(true);
    const prep = calls.find((c) => c.url.includes('/upload_prepare'))!;
    expect(prep.body).toMatchObject({
      file_type: 1,
      file_size: String(big.byteLength),
      file_name: 'big.png',
      md5: expect.any(String),
      sha1: expect.any(String),
      md5_10m: expect.any(String),
    });
    const puts = calls.filter((c) => c.method === 'PUT' && c.url.startsWith('https://cos.example/'));
    expect(puts).toHaveLength(2); // 3MB + 2MB+1
    expect((puts[0]!.body as Buffer).byteLength).toBe(3145728);
    expect((puts[1]!.body as Buffer).byteLength).toBe(big.byteLength - 3145728);
    const finishes = calls.filter((c) => c.url.includes('/upload_part_finish'));
    expect(finishes.map((c) => (c.body as { part_index: number }).part_index)).toEqual([0, 1]);
    const merge = calls.filter((c) => c.url.includes('/files'))[0]!;
    expect(merge.body).toMatchObject({ file_type: 1, file_name: 'big.png', upload_id: 'up-1', srv_send_msg: false });
    expect(merge.body).not.toHaveProperty('url');
    expect(merge.body).not.toHaveProperty('file_data');
  });

  it('本地文件不存在 / 非 http URL：fail-soft 返回错误（不抛）', async () => {
    stubMediaFetch();
    const adapter = createQqBotAdapter({ appId: 'a', clientSecret: 's' });
    const missing = await adapter.sendMedia!({ id: 'u1' }, { kind: 'image', path: path.join(TMP, 'nope.png') }, undefined);
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('读取本地附件失败');
    const badUrl = await adapter.sendMedia!({ id: 'u1' }, { kind: 'image', url: 'ftp://example.com/a.png' }, undefined);
    expect(badUrl.ok).toBe(false);
    expect(badUrl.error).toContain('http/https');
  });
});
