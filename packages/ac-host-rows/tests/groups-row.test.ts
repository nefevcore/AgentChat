// ============================================================
// groups-row.test.ts —— 宿主群存储行：成员表 CRUD + 信封扇出
// + 群 IM 账本读面（user 域直读）。邮局 = 假端口（registry 真·dispatch 捕获——扇出帧形
// 断言；registry 子集一致语义归 post-office 包测）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { makeGroupsHostRow } from '../src/index.ts';
import { writeAgentConfig } from 'ac-agents-core';
import { ConversationRegistry } from 'ac-post-office';
import type { Envelope } from 'ac-envelope-core';

const ROOT = path.join('sandbox', 'test-host-groups-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

type Handler = (params: unknown) => unknown;

function seedAgent(id: string): void {
  // 身份 fixture 走 v3 写口
  writeAgentConfig(ROOT, { id, model: 'mock' });
}

function boot() {
  const handlers = new Map<string, Handler>();
  const frames: Array<{ type: string; args?: unknown }> = [];
  const sent: Envelope[] = [];
  const po = {
    registry: new ConversationRegistry(),
    dispatch: async (env: Envelope) => { sent.push(env); return []; },
  };
  const web = {
    registerRpc: (m: string, h: Handler) => { handlers.set(m, h); },
    broadcast: (type: string, data?: unknown) => { frames.push({ type, ...(data as { args?: unknown }) }); },
  };
  // user 桩写面假端——捕获群发出站行（真桩落账归 apps/host e2e-user）
  const written: Array<{ uuid: string; text: string; requestId?: string; attachments?: unknown }> = [];
  const user = { writeOutbound: async (uuid: string, text: string, options?: { requestId?: string; attachments?: unknown }) => { written.push({ uuid, text, ...options }); return options?.requestId ?? 'u-x'; } };
  const row = makeGroupsHostRow({ dataRoot: ROOT, postOffice: po as never, user }) as unknown as { apply(ctx: unknown): void };
  // boot 装载量日志（info/warn）——收集以断言空装载告警
  const logs: Array<{ level: string; msg: string }> = [];
  row.apply({ webServer: web, logger: { info: (m: string) => logs.push({ level: 'info', msg: m }), warn: (m: string) => logs.push({ level: 'warn', msg: m }) } });
  return { handlers, frames, sent, written, registry: po.registry, logs };
}

function writeStream(member: string, key: string, rows: Array<Record<string, unknown>>): void {
  const dir = path.join(ROOT, 'agents', member, 'sessions', key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

describe('宿主群存储行（成员表 CRUD）', () => {
  it('boot 装载量日志——空数据根给 warn（真无群=正常），有群给 info（gid 点名）', async () => {
    const empty = boot();
    expect(empty.logs).toHaveLength(1);
    expect(empty.logs[0]).toMatchObject({ level: 'warn' });
    expect(empty.logs[0]!.msg).toContain('装载 0 条');
    seedAgent('alpha');
    seedAgent('beta');
    const g = boot();
    // 第二次 boot 前 create 尚未发生——仍空。借 handler 建群后再 boot 验证 info 行
    await g.handlers.get('group/create')!({ name: 'x', members: ['alpha', 'beta'] });
    const third = boot();
    expect(third.logs).toHaveLength(1);
    expect(third.logs[0]).toMatchObject({ level: 'info' });
    expect(third.logs[0]!.msg).toMatch(/装载 1 条：g-/);
  });

  it('create/list/join/leave/rename/set-description + 帧广播 + 校验 fail-loud', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { handlers, frames } = boot();
    const create = await handlers.get('group/create')!({ name: '测试群', members: ['alpha', 'beta'], description: '简介' }) as { group: { id: string; members: string[] } };
    const gid = create.group.id;
    expect(create.group.members).toEqual(['alpha', 'beta']);
    expect(frames.at(-1)).toMatchObject({ type: 'group/created' });

    // 成员校验 / gid 词法闸 / 撞 Agent 名（同步 throw——RPC 面同义）
    expect(() => handlers.get('group/create')!({ name: 'x', members: ['ghost'] })).toThrow(/未注册/);
    expect(() => handlers.get('group/create')!({ id: 'a~b', name: 'x', members: [] })).toThrow(/非法/);
    expect(() => handlers.get('group/create')!({ id: 'alpha', name: 'x', members: [] })).toThrow(/同名/);

    const listed = await handlers.get('group/list')!({}) as { groups: Array<{ id: string }> };
    expect(listed.groups.map((g) => g.id)).toEqual([gid]);

    expect(await handlers.get('group/join')!({ groupId: gid, agentId: 'alpha' })).toEqual({ joined: true }); // 幂等（已在群 = 无 member-added 帧）
    expect(await handlers.get('group/leave')!({ groupId: gid, agentId: 'beta' })).toEqual({ left: true });
    expect(await handlers.get('group/leave')!({ groupId: gid, agentId: 'beta' })).toEqual({ left: false });
    expect(await handlers.get('group/rename')!({ groupId: gid, name: '新名' })).toEqual({ renamed: true });
    expect(await handlers.get('group/set-description')!({ groupId: gid, description: '' })).toEqual({ descriptionSet: true });
    const after = await handlers.get('group/list')!({}) as { groups: Array<{ name: string; members: string[]; description?: string }> };
    expect(after.groups[0]).toMatchObject({ name: '新名', members: ['alpha'] });
    expect(after.groups[0].description).toBeUndefined();
    expect(frames.map((f) => f.type)).toEqual(expect.arrayContaining([
      'group/created', 'group/member-removed', 'group/renamed', 'group/description-set',
    ]));
    // 不存在的群（同步 throw）
    expect(() => handlers.get('group/rename')!({ groupId: 'nope', name: 'x' })).toThrow(/不存在/);
  });
  // 入群种子（主线 seedMemberStream 语义）——既有成员流合并投影进新成员流
  it('join 新成员：既有群内容（合并去重）投影进新成员流（requestId 随行迁移）；幂等 join 不重复种', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    seedAgent('gamma');
    const { handlers } = boot();
    const gid = ((await handlers.get('group/create')!({ name: 'g', members: ['alpha', 'beta'] })) as { group: { id: string } }).group.id;
    writeStream('alpha', gid + '~alpha', [
      { role: 'agent', agent_id: 'user', content: '大家好', message_id: 'a1', requestId: 'g-r1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
      { role: 'agent', agent_id: 'alpha', content: '-alpha 终稿', message_id: 'a2', requestId: 'reply-g-r1', timestamp: Date.parse('2026-10-22T01:00:05Z') },
    ]);
    writeStream('beta', gid + '~beta', [
      { role: 'agent', agent_id: 'user', content: '大家好', message_id: 'b1', requestId: 'g-r1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    await handlers.get('group/join')!({ groupId: gid, agentId: 'gamma' });
    // 种子异步 fire-and-forget——稍候落盘后断言（合并去重：g-r1 一行 + reply 一行，时间升序）
    await new Promise((r) => setTimeout(r, 200));
    const seeded = path.join(ROOT, 'agents', 'gamma', 'sessions', gid + '~gamma', 'messages.jsonl');
    expect(fs.existsSync(seeded)).toBe(true);
    const lines = fs.readFileSync(seeded, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ type: 'session-header', kind: 'multi' }); // 群成员流头 = 基数词 multi（写方直给，键面不可辨）
    expect(lines.slice(1).map((l) => l.content)).toEqual(['大家好', '-alpha 终稿']);
    expect(lines.slice(1).map((l) => l.requestId)).toEqual(['g-r1', 'reply-g-r1']);
    // 幂等 join（已成员）：不种新行（行数不变）
    await handlers.get('group/join')!({ groupId: gid, agentId: 'gamma' });
    await new Promise((r) => setTimeout(r, 100));
    expect(fs.readFileSync(seeded, 'utf-8').trim().split('\n')).toHaveLength(3);
  });
});

describe('宿主群存储行（send 扇出 + history 合并）', () => {
  it('send：除发送者外全成员各一封（成员流 uuid gid~member + 共享 requestId）；发送者不在群 fail-loud', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { handlers, frames, sent, written, registry } = boot();
    const gid = ((await handlers.get('group/create')!({ name: 'g', members: ['alpha', 'beta'] })) as { group: { id: string } }).group.id;
    // 成员流预登记（多发送方子集一致校验的输入面）+ 群账本键 gid（
    // 成员路补投 user 端点的信封 uuid = gid，sender 名册校验放行）
    expect(registry.lookup(gid + '~alpha')?.participants.sort()).toEqual(['alpha', 'beta', 'user']);
    expect(registry.lookup(gid)?.participants.sort()).toEqual(['alpha', 'beta', 'user']);
    const out = await handlers.get('group/send')!({ groupId: gid, from: 'user', content: '大家好' }) as { message: { from: string; content: string; id: string }; triggered: string[] };
    expect(out.triggered).toEqual(['alpha', 'beta']);
    expect(out.message).toMatchObject({ groupId: gid, from: 'user', content: '大家好' });
    expect(sent).toHaveLength(2);
    expect(sent.map((e) => e.uuid).sort()).toEqual([gid + '~alpha', gid + '~beta'].sort());
    expect(sent.every((e) => e.sender === 'user' && (e.payload as { text?: string }).text === '大家好')).toBe(true);
    // user 群发出站行经桩落 user 域群账本（uuid = gid，requestId = 扇出 requestId）
    expect(written).toEqual([{ uuid: gid, text: '大家好', requestId: out.message.id }]);
    // 扇出信封恒带 broadcast 标记（终稿不回投发送方——replyTargetOf 据此
    // 切断回投链；缺标记致成员互答回投、链式唤起刷屏）
    expect(sent.every((e) => (e.payload as { broadcast?: unknown }).broadcast === true)).toBe(true);
    // 投递方式显式 queue（忙成员排队合并消费——不随缺省漂移）
    expect(sent.every((e) => (e.payload as { delivery?: unknown }).delivery === 'queue')).toBe(true);
    expect(new Set(sent.map((e) => e.requestId)).size).toBe(1); // 同一消息共享 requestId（history 去重键）
    // post 帧载荷带 message（id = 扇出 requestId——前端 live 帧/未读锚）
    expect(frames.at(-1)).toMatchObject({ type: 'group/message-posted', args: [gid, { id: expect.any(String), groupId: gid, from: 'user' }] });
    // 成员发言：跳过发送者 + 补投 user 端点（群账本入站行 + 帧/未读
    // 归宿主 user 桩桥接面——本行不 emit/bump，防双帧双计）
    sent.length = 0;
    frames.length = 0;
    written.length = 0;
    const out2 = await handlers.get('group/send')!({ groupId: gid, from: 'alpha', content: '收到' }) as { triggered: string[] };
    expect(out2.triggered).toEqual(['beta']);
    expect(sent.map((e) => [e.uuid, e.to])).toEqual([[gid + '~beta', 'beta'], [gid, 'user']]);
    expect(sent.every((e) => (e.payload as { broadcast?: unknown }).broadcast === true && (e.payload as { delivery?: unknown }).delivery === 'queue')).toBe(true);
    expect(frames).toHaveLength(0);
    expect(written).toHaveLength(0);
    // send 是 async handler（扇出 await）——错误以 rejected promise 形态抛出
    await expect(handlers.get('group/send')!({ groupId: gid, from: 'outsider', content: 'x' })).rejects.toThrow(/不在群内/);
  });

  it('history：user 域群账本直读（出站行 + 成员入站行，时间升序；成员流镜像不参与）+ 尾部分页 + 级联清', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { handlers } = boot();
    const gid = ((await handlers.get('group/create')!({ name: 'g', members: ['alpha', 'beta'] })) as { group: { id: string } }).group.id;
    // 群 IM 账本（agents/user/sessions/<gid>/）：user 出站行 + alpha
    // 成员发言入站行（user 桩落形态——终稿不进群账本）
    writeStream('user', gid, [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['user'], kind: 'user' },
      { role: 'agent', agent_id: 'user', content: '大家好', message_id: 'g-r1', requestId: 'g-r1', timestamp: Date.parse('2026-10-22T01:00:00Z'), delivered: true },
      { role: 'agent', agent_id: 'alpha', content: '-alpha 说', message_id: 'g-r2', requestId: 'g-r2', timestamp: Date.parse('2026-10-22T01:00:05Z'), delivered: true },
    ]);
    // 成员流（agent 域）仍有扇出镜像行——群读面不合并（只读群账本）
    writeStream('alpha', gid + '~alpha', [
      { role: 'agent', agent_id: 'user', content: '大家好', message_id: 'a1', requestId: 'g-r1', timestamp: Date.parse('2026-10-22T01:00:00Z') },
    ]);
    const hist = await handlers.get('group/history')!({ groupId: gid }) as { messages: Array<{ id: string; from: string; content: string; at: number }> };
    expect(hist.messages).toEqual([
      { id: 'g-r1', groupId: gid, from: 'user', content: '大家好', at: Date.parse('2026-10-22T01:00:00Z') },
      { id: 'g-r2', groupId: gid, from: 'alpha', content: '-alpha 说', at: Date.parse('2026-10-22T01:00:05Z') },
    ]);
    // 尾部分页
    const page = await handlers.get('group/history')!({ groupId: gid, limit: 1, offset: 0 }) as { messages: unknown[] };
    expect(page.messages).toHaveLength(1);
    expect((page.messages[0] as { content: string }).content).toBe('-alpha 说');
    // leave 清成员流 + 成员流快照（级联）；delete 清群目录 + 全成员流 + 快照
    const snapOf = (key: string) => path.join(ROOT, 'file-snapshots', encodeURIComponent(key));
    fs.mkdirSync(snapOf(gid + '~beta'), { recursive: true });
    fs.writeFileSync(path.join(snapOf(gid + '~beta'), 'a.ts.meta.json'), '{}', 'utf-8');
    await handlers.get('group/leave')!({ groupId: gid, agentId: 'beta' });
    expect(fs.existsSync(path.join(ROOT, 'agents', 'beta', 'sessions', gid + '~beta'))).toBe(false);
    expect(fs.existsSync(snapOf(gid + '~beta'))).toBe(false); // leave 级联清成员流快照
    // delete 级联清群键 / 成员流键的会话设置（cr-2231：此前 group/delete 不碰 conv-settings）
    const convOf = (key: string) => path.join(ROOT, 'meta', 'conv-settings', key + '.json');
    for (const key of [gid, gid + '~alpha']) {
      fs.mkdirSync(path.dirname(convOf(key)), { recursive: true });
      fs.writeFileSync(convOf(key), JSON.stringify({ approval: 'allow-full' }), 'utf-8');
    }
    await handlers.get('group/delete')!({ groupId: gid });
    expect(fs.existsSync(path.join(ROOT, 'groups', gid))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'sessions', gid + '~alpha'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'agents', 'user', 'sessions', gid))).toBe(false); // 群 IM 账本级联清
    expect(fs.existsSync(snapOf(gid))).toBe(false); // delete 级联清群本体快照
    expect(fs.existsSync(snapOf(gid + '~alpha'))).toBe(false); // delete 级联清成员流快照
    expect(fs.existsSync(convOf(gid))).toBe(false); // 群键会话设置清
    expect(fs.existsSync(convOf(gid + '~alpha'))).toBe(false); // 成员流键会话设置清
    expect(await handlers.get('group/delete')!({ groupId: gid })).toEqual({ deleted: false });
  });

  // history 纯 IM 行——成员流终稿 / journal / steps 在场亦不挂（不联查成员流；
  // 思维链归「成员轨迹」下钻）；群账本只有发言行
  it('history 行不挂 steps（不联查成员流）', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { handlers } = boot();
    const gid = ((await handlers.get('group/create')!({ name: 'g', members: ['alpha', 'beta'] })) as { group: { id: string } }).group.id;
    // 成员流：v2 形态（入站行 + 终稿行 + run-end + 步事件）——steps 可投影
    writeStream('alpha', gid + '~alpha', [
      { type: 'session-header', version: 2 },
      { role: 'agent', agent_id: 'user', content: '大家好', message_id: 'a1', requestId: 'g-r1', timestamp: Date.parse('2026-11-25T01:00:00Z') },
      { role: 'agent', agent_id: 'alpha', content: '-alpha 终稿', message_id: 'a2', requestId: 'reply-g-r1', run: 'run-x', runMs: 1200, timestamp: Date.parse('2026-11-25T01:00:05Z') },
      { type: 'run-end', run: 'run-x', finish: 'completed', timestamp: Date.parse('2026-11-25T01:00:05Z') },
      { type: 'step/content', run: 'run-x', step: 0, stepId: 'run-x:0', text: '-alpha 终稿', timestamp: Date.parse('2026-11-25T01:00:03Z') },
    ]);
    // 群 IM 账本：user 出站行 + 成员发言入站行（桩落形态——终稿不在）
    writeStream('user', gid, [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['user'], kind: 'user' },
      { type: 'message', role: 'agent', content: '大家好', agent_id: 'user', requestId: 'g-r1', message_id: 'g-r1', timestamp: Date.parse('2026-11-25T01:00:00Z'), seq: 1, delivered: true },
      { type: 'message', role: 'agent', content: '-alpha 说', agent_id: 'alpha', requestId: 'g-r2', message_id: 'g-r2', timestamp: Date.parse('2026-11-25T01:00:06Z'), seq: 2, delivered: true },
    ]);
    const hist = await handlers.get('group/history')!({ groupId: gid }) as {
      messages: Array<{ from: string; content: string; steps?: unknown; run?: string }>;
    };
    expect(hist.messages).toHaveLength(2);
    expect(hist.messages[0]).toMatchObject({ from: 'user', content: '大家好' });
    expect(hist.messages[1]).toMatchObject({ from: 'alpha', content: '-alpha 说' });
    // 成员流的终稿行（reply-g-r1）不进群账本；steps/run 族零透传
    expect(hist.messages.some((m) => m.content === '-alpha 终稿')).toBe(false);
    expect(hist.messages.every((m) => m.steps === undefined && m.run === undefined)).toBe(true);
  });

  // 群发图片旁路——attachments 随扇出信封抵达各成员流（壳侧入站行落账即
  // 模型可见），history 行回带（刷新后 chips 恢复）。
  it('send 携带 attachments 扇出到成员信封 + history 回带', async () => {
    seedAgent('alpha');
    seedAgent('beta');
    const { handlers, sent } = boot();
    const gid = ((await handlers.get('group/create')!({ name: 'g', members: ['alpha', 'beta'] })) as { group: { id: string } }).group.id;
    const atts = [{ kind: 'image', ref: 'files/alpha/_tmp/g.png', mime: 'image/png' }];
    const out = await handlers.get('group/send')!({ groupId: gid, from: 'user', content: '大家看图', attachments: atts }) as { message: { attachments?: unknown } };
    expect(sent).toHaveLength(2);
    expect(sent.every((e) => (e.payload as { attachments?: unknown }).attachments !== undefined)).toBe(true);
    expect(out.message.attachments).toEqual(atts);
    // 非法项丢弃（缺 ref）——信封不带空壳键
    sent.length = 0;
    await handlers.get('group/send')!({ groupId: gid, from: 'user', content: '再发', attachments: [{ kind: 'image' }] });
    expect(sent.every((e) => (e.payload as { attachments?: unknown }).attachments === undefined)).toBe(true);
    // 成员路补投 user 端点的信封同带附件（桩落群账本入站行旁挂）
    sent.length = 0;
    await handlers.get('group/send')!({ groupId: gid, from: 'alpha', content: '成员看图', attachments: atts });
    const toUser = sent.find((e) => e.to === 'user');
    expect(toUser?.uuid).toBe(gid);
    expect((toUser?.payload as { attachments?: unknown }).attachments).toEqual(atts);
    // history：user 域出站行带附件 → 直读回带
    writeStream('user', gid, [
      { type: 'session-header', version: 2, createdAt: 't', participants: ['user'], kind: 'user' },
      { role: 'agent', agent_id: 'user', content: '大家看图', message_id: 'u1', requestId: 'g-att', timestamp: Date.parse('2026-10-22T02:00:00Z'), attachments: atts, delivered: true },
    ]);
    const hist = await handlers.get('group/history')!({ groupId: gid }) as { messages: Array<{ id: string; attachments?: unknown }> };
    expect(hist.messages.find((m) => m.id === 'g-att')?.attachments).toEqual(atts);
  });
});
