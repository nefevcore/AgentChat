// ac-panel/tests/panel.integration.test.ts —— show_form 发起体 + 三态回投
//
// 本装配无活跃 run（steer 恒落空），断言 late-reply 路径；steer 分流由
// ac-durable-interaction/tests/relay.test.ts 覆盖。
import { describe, it, expect, afterEach } from 'vitest';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as diRow from 'ac-durable-interaction';
import * as panelRow from '../src/index.ts';
import type { PanelPresenceService } from '../src/presence.ts';

type Delivery = { agentId: string; message: string; options: Record<string, unknown> | undefined };
type ExecRes = { ok: boolean; output: any; error?: string };

const booted: Array<{ fibers: Fiber[] }> = [];

async function exec(ctx: Context, call: Record<string, unknown>): Promise<ExecRes> {
  return (await ctx.tools.execute(call as never)) as ExecRes;
}

/** boot：tools + llm + loop（面板行段注册面 inject agentLoop）+ di(memory) + panel（+ 可选 conversation 桩） */
async function boot(opts: { deliveries?: Delivery[]; recordContextCalls?: unknown[] } = {}) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [diRow, { backend: 'memory' }],
    [panelRow, undefined],
  ];
  if (opts.deliveries) {
    const deliveries = opts.deliveries;
    class ConvStub extends Service {
      constructor(c: Context) { super(c, 'conversation'); }
      deliver(agentId: string, message: string, options?: Record<string, unknown>) {
        deliveries.push({ agentId, message, options });
        return Promise.resolve({});
      }
    }
    rows.push([ConvStub, undefined]);
  }
  if (opts.recordContextCalls) {
    const calls = opts.recordContextCalls;
    class SessionStub extends Service {
      constructor(c: Context) { super(c, 'session'); }
      recordContext(...args: unknown[]) { calls.push(args); return 'msg-x'; }
    }
    rows.push([SessionStub, undefined]);
  }
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  for (let i = 0; i < 1000; i++) {
    if ((ctx as any).durableInteraction && (ctx as any).tools?.has('show_form') && ctx.get('panelPresence', false) !== undefined) break;
    await new Promise((r) => setTimeout(r, 1));
  }
  booted.push({ fibers });
  return ctx;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
  }
});

const FIELDS = [
  { key: 'name', label: '姓名', type: 'text', required: true },
  { key: 'scope', label: '范围', type: 'multiselect', options: ['A', 'B', 'C'] },
  { key: 'count', label: '人数', type: 'number', min: 1 },
];

describe('show_form 发起体（归一 + write-ahead + 即返 awaiting）', () => {
  it('字段变体归一：对象 / 字符串简写 / 映射形；重复键加序号；无选项 select 降 text；有选项缺省类型升 select', async () => {
    const ctx = await boot();
    const r = await exec(ctx, {
      name: 'show_form',
      args: {
        title: '部署参数',
        fields: [
          { label: '环境', options: ['测试', '生产'] },
          { key: 'a', label: '一' },
          { key: 'a', label: '二', type: 'select' },
          '只有标签',
          { label: '数量', type: 'number', default: 'x', min: '3' },
          null,
        ],
      },
      agentId: 'norm',
      conversationId: 'norm',
    });
    expect(r.ok).toBe(true);
    const form = r.output.form;
    expect(form.title).toBe('部署参数');
    expect(form.fields).toHaveLength(5);
    expect(form.fields[0]).toMatchObject({ key: 'field_1', label: '环境', type: 'select', options: ['测试', '生产'] });
    expect(form.fields[1]).toMatchObject({ key: 'a', label: '一', type: 'text' });
    expect(form.fields[2]).toMatchObject({ key: 'a_2', label: '二', type: 'text' });
    expect(form.fields[2]!.options).toBeUndefined();
    expect(form.fields[3]).toMatchObject({ key: 'field_4', label: '只有标签', type: 'text' });
    expect(form.fields[4]).toMatchObject({ key: 'field_5', label: '数量', type: 'number' });
    expect(form.fields[4]!.default).toBeUndefined();
    expect(form.fields[4]!.min).toBeUndefined();
    const open = ctx.durableInteraction.listOpen({ key: 'norm' })[0];
    expect(open).toMatchObject({ kind: 'form', owner: 'norm', state: 'pending', payload: { form } });
  });

  it('映射形 fields {键: 规格}：键即字段键', async () => {
    const ctx = await boot();
    const r = await exec(ctx, {
      name: 'show_form',
      args: { fields: { env: { label: '环境', options: ['a', 'b'] }, note: '备注' } },
      agentId: 'map',
      conversationId: 'map',
    });
    expect(r.ok).toBe(true);
    expect(r.output.form.fields).toEqual([
      { key: 'env', label: '环境', type: 'select', options: ['a', 'b'] },
      { key: 'note', label: '备注', type: 'text' },
    ]);
    expect(r.output.form.title).toBe('请填写以下信息');
  });

  it('无有效字段 → 错误回显结构摘要，不开卡', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { name: 'show_form', args: { fields: [null, ''] }, agentId: 'bad', conversationId: 'bad' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('fields 无效');
    expect(ctx.durableInteraction.listOpen({ key: 'bad' })).toHaveLength(0);
  });

  it('开卡即返 awaiting_user：correlationId = toolCallId；不落发起 context 行（工具结果已是账本行）', async () => {
    const recordContextCalls: unknown[] = [];
    const ctx = await boot({ recordContextCalls });
    const r = await exec(ctx, {
      name: 'show_form', args: { title: 'T', fields: FIELDS }, agentId: 'bot', conversationId: 'conv-1', toolCallId: 'call-9',
    });
    expect(r.output).toMatchObject({ status: 'awaiting_user', interaction_id: expect.any(String) });
    const open = ctx.durableInteraction.listOpen({ key: 'conv-1' })[0];
    expect(open).toMatchObject({ correlationId: 'call-9', kind: 'form' });
    expect(recordContextCalls).toHaveLength(0);
  });

  it('缺少会话上下文 → 错误', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { name: 'show_form', args: { fields: FIELDS } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('缺少会话上下文');
  });

  it('可见性：inbound 会话（IM 通道）不可见，其余可见', async () => {
    const ctx = await boot();
    const def = ctx.tools.get('show_form')!;
    expect(def.requiresInteraction).toBe(true);
    expect(def.discover!({ toolMode: 'tc-base', sessionOrigin: 'inbound' })).toBe(false);
    expect(def.discover!({ toolMode: 'tc-base', sessionOrigin: 'direct' })).toBe(true);
    expect(def.discover!({ toolMode: 'tc-base' })).toBe(true);
  });
});

describe('表单作答回投（三态）', () => {
  async function openAndReply(answer: diRow.JsonValue, key = 'conv-1') {
    const deliveries: Delivery[] = [];
    const ctx = await boot({ deliveries });
    await exec(ctx, { name: 'show_form', args: { title: '收集信息', fields: FIELDS }, agentId: 'bot', conversationId: key });
    const open = ctx.durableInteraction.listOpen({ key })[0];
    ctx.durableInteraction.reply(open.id, answer);
    await new Promise((r) => setTimeout(r, 60));
    return { ctx, open, deliveries };
  }

  it('submitted：正文按字段标签逐行（数组 / 未填）；展示载荷带 interactionId + form + values；记录 consumed', async () => {
    const { ctx, open, deliveries } = await openAndReply({ outcome: 'submitted', values: { name: '张三', scope: ['A', 'C'] } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.options).toMatchObject({ origin: 'interaction', conversationId: 'conv-1' });
    expect(deliveries[0]!.message).toContain('「收集信息」');
    expect(deliveries[0]!.message).toContain('- 姓名: 张三');
    expect(deliveries[0]!.message).toContain('- 范围: 「A、C」');
    expect(deliveries[0]!.message).toContain('- 人数: (未填)');
    expect(deliveries[0]!.options!.display).toMatchObject({
      injectSource: 'durable-interaction', label: '用户已提交表单',
      payload: { interactionId: open.id, outcome: 'submitted', values: { name: '张三', scope: ['A', 'C'] } },
    });
    expect((deliveries[0]!.options!.display as { payload: { form: { fields: unknown[] } } }).payload.form.fields).toHaveLength(3);
    expect(ctx.durableInteraction.get(open.id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });

  it('declined：拒绝文案，载荷不带 values', async () => {
    const { ctx, open, deliveries } = await openAndReply({ outcome: 'declined' });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.message).toContain('被用户拒绝填写');
    const display = deliveries[0]!.options!.display as { label: string; payload: Record<string, unknown> };
    expect(display.label).toBe('用户拒绝填写表单');
    expect(display.payload.outcome).toBe('declined');
    expect(display.payload.values).toBeUndefined();
    expect(ctx.durableInteraction.get(open.id)?.state).toBe('closed');
  });

  it('cancelled：关闭文案 + 部分草稿逐行', async () => {
    const { deliveries } = await openAndReply({ outcome: 'cancelled', values: { name: '李四' } });
    expect(deliveries[0]!.message).toContain('被用户关闭');
    expect(deliveries[0]!.message).toContain('- 姓名: 李四');
    expect((deliveries[0]!.options!.display as { payload: { outcome: string } }).payload.outcome).toBe('cancelled');
  });

  it('其他 kind 的作答不回投', async () => {
    const deliveries: Delivery[] = [];
    const ctx = await boot({ deliveries });
    const rec = ctx.durableInteraction.open({ key: 'conv-1', kind: 'approval', payload: {}, owner: 'bot' });
    ctx.durableInteraction.reply(rec.id, { approved: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(deliveries).toHaveLength(0);
  });
});

describe('多轮（cr-2119）：actions / writes + act 回投（不消费）+ update_form', () => {
  const MULTL = [
    { key: 'env', label: '环境', type: 'select', options: ['测试', '生产'] },
    { key: 'note', label: '备注', type: 'textarea' },
  ];

  it('show_form 带 actions：动作钮归一（字符串简写 / 去重）；缺省 writes = [act]，显式 writes 原样', async () => {
    const ctx = await boot();
    const r = await exec(ctx, {
      name: 'show_form',
      args: { title: '多轮', fields: MULTL, actions: ['需要更多选项', { key: 'more', label: '更多选项' }, { label: '暂停', help: '等我一下' }] },
      agentId: 'multi', conversationId: 'multi',
    });
    expect(r.ok).toBe(true);
    expect(r.output.form.actions).toEqual([
      { key: '需要更多选项', label: '需要更多选项' },
      { key: 'more', label: '更多选项' },
      { key: '暂停', label: '暂停', help: '等我一下' },
    ]);
    expect(r.output.writes).toEqual(['act']);
    const rec = ctx.durableInteraction.listOpen({ key: 'multi' })[0]!;
    expect(rec.writes).toEqual(['act']);
    expect(rec.rev).toBe(1);
    const r2 = await exec(ctx, { name: 'show_form', args: { fields: MULTL, writes: ['update', 'act', 'bogus'] }, agentId: 'multi', conversationId: 'multi' });
    expect(r2.output.writes).toEqual(['update', 'act']);
    // 无 actions 无 writes：P1 语义不变（记录不声明写口）
    const r3 = await exec(ctx, { name: 'show_form', args: { fields: MULTL }, agentId: 'p1', conversationId: 'p1' });
    expect(r3.output.writes).toBeUndefined();
    expect(ctx.durableInteraction.listOpen({ key: 'p1' })[0]!.writes).toBeUndefined();
  });

  it('act → late-reply 回投「用户动作：…」且记录保持 pending（不消费）；重复 actionId 不重投', async () => {
    const deliveries: Delivery[] = [];
    const ctx = await boot({ deliveries });
    const r = await exec(ctx, { name: 'show_form', args: { title: '多轮', fields: MULTL, actions: ['需要更多选项'] }, agentId: 'act', conversationId: 'act' });
    const id = r.output.interaction_id as string;
    const o1 = ctx.durableInteraction.act(id, { action: { key: '需要更多选项' }, actionId: 'k1' });
    expect(o1.status).toBe('ok');
    await new Promise((res) => setTimeout(res, 50));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.message).toContain('点了动作钮「需要更多选项」');
    expect(deliveries[0]!.message).toContain('表单仍开着');
    expect((deliveries[0]!.options!.display as { label: string; payload: { rev: number } }).label).toBe('用户动作：需要更多选项');
    expect((deliveries[0]!.options!.display as { payload: { rev: number } }).payload.rev).toBe(2);
    const rec = ctx.durableInteraction.get(id)!;
    expect(rec.state).toBe('pending');
    expect(rec.closedReason).toBeUndefined();
    // 幂等重放：不二次回投
    expect(ctx.durableInteraction.act(id, { action: { key: '需要更多选项' }, actionId: 'k1' }).status).toBe('duplicate');
    await new Promise((res) => setTimeout(res, 50));
    expect(deliveries).toHaveLength(1);
  });

  it('update_form：只改自己的表单；路径省略 /form 前缀也认；rev 递增并广播 updated；门控（forbidden / stale / 非本人 / 不可应用）', async () => {
    const ctx = await boot();
    const r = await exec(ctx, { name: 'show_form', args: { title: '多轮', fields: MULTL, writes: ['update'] }, agentId: 'own', conversationId: 'own' });
    const id = r.output.interaction_id as string;
    const updated: unknown[] = [];
    ctx.on('durable-interaction/updated', (rec) => updated.push(rec));
    const u = await exec(ctx, {
      name: 'update_form',
      args: { interaction_id: id, patch: [{ op: 'add', path: '/fields/0/options/-', value: '预发' }, { op: 'replace', path: '/description', value: '选环境' }] },
      agentId: 'own', conversationId: 'own',
    });
    expect(u.ok).toBe(true);
    expect(u.output.rev).toBe(2);
    expect(u.output.form.fields[0].options).toEqual(['测试', '生产', '预发']);
    expect(u.output.form.description).toBe('选环境');
    expect(updated).toHaveLength(1);
    // 非本人
    const other = await exec(ctx, { name: 'update_form', args: { interaction_id: id, patch: [{ op: 'replace', path: '/title', value: 'x' }] }, agentId: 'intruder', conversationId: 'intruder' });
    expect(other.ok).toBe(false);
    expect(other.error).toContain('只能修改自己发起的表单');
    // stale
    const stale = await exec(ctx, { name: 'update_form', args: { interaction_id: id, patch: [{ op: 'replace', path: '/title', value: 'y' }], expected_rev: 1 }, agentId: 'own', conversationId: 'own' });
    expect(stale.ok).toBe(false);
    expect(stale.error).toContain('stale');
    // 不可应用
    const bad = await exec(ctx, { name: 'update_form', args: { interaction_id: id, patch: [{ op: 'replace', path: '/nope/x', value: 1 }] }, agentId: 'own', conversationId: 'own' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('补丁不可应用');
    // 未声明 update
    const r2 = await exec(ctx, { name: 'show_form', args: { fields: MULTL }, agentId: 'noUpd', conversationId: 'noUpd' });
    const forb = await exec(ctx, { name: 'update_form', args: { interaction_id: r2.output.interaction_id, patch: [{ op: 'replace', path: '/title', value: 'z' }] }, agentId: 'noUpd', conversationId: 'noUpd' });
    expect(forb.ok).toBe(false);
    expect(forb.error).toContain('writes 未含 update');
  });
});

describe('P3 show_panel（cr-2120）：在场门控调用 / 开卡 / 回投', () => {
  const presence = (ctx: Context) => ctx.get('panelPresence', false) as PanelPresenceService;

  it('type 归一（小写）；非词表 / 超长 → 错误不开卡；props 缺省 {}、JSON 往返、非对象拒；kind panel:<type>', async () => {
    const ctx = await boot();
    presence(ctx).apply({ agentId: 'p3', conversationId: 'p3', types: [{ type: 'Chart' }] });
    const r = await exec(ctx, { name: 'show_panel', args: { type: 'CHART', props: { when: new Date(0) } }, agentId: 'p3', conversationId: 'p3', toolCallId: 'tc-1' });
    expect(r.ok).toBe(true);
    expect(r.output).toMatchObject({ status: 'awaiting_user', interaction_id: expect.any(String), panel: { type: 'chart', title: 'chart' } });
    const rec = ctx.durableInteraction.listOpen({ key: 'p3' })[0]!;
    expect(rec).toMatchObject({ kind: 'panel:chart', owner: 'p3', correlationId: 'tc-1', payload: { type: 'chart', title: 'chart', props: { when: '1970-01-01T00:00:00.000Z' } } });
    expect(rec.writes).toBeUndefined(); // 无 actions → P1 语义：不声明写口
    const bad1 = await exec(ctx, { name: 'show_panel', args: { type: 'chart.v2' }, agentId: 'p3', conversationId: 'p3' });
    expect(bad1.ok).toBe(false);
    expect(bad1.error).toContain('type 无效');
    const bad2 = await exec(ctx, { name: 'show_panel', args: { type: 'x'.repeat(33) }, agentId: 'p3', conversationId: 'p3' });
    expect(bad2.ok).toBe(false);
    expect(bad2.error).toContain('type 无效');
    const bad3 = await exec(ctx, { name: 'show_panel', args: { type: 'chart', props: [1, 2] }, agentId: 'p3', conversationId: 'p3' });
    expect(bad3.ok).toBe(false);
    expect(bad3.error).toContain('props 须为 JSON 对象');
    expect(ctx.durableInteraction.listOpen({ key: 'p3' })).toHaveLength(1);
  });

  it('在场门控在 execute（cr-2126）：discover 不读在场（非 inbound 恒可见）；无观看端 / 未报该 type → execute 拒（指路 show_form）；离场 / TTL 过期即不在场', async () => {
    const ctx = await boot();
    const def = ctx.tools.get('show_panel')!;
    expect(def.requiresInteraction).toBe(true);
    // 无人在线也可见：在场是运行期瞬态，不进 discover（前缀稳定）；只判会话身份
    expect(def.discover!({ toolMode: 'tc-base', conversationId: 'c-p3' })).toBe(true);
    expect(def.discover!({ toolMode: 'tc-base', conversationId: 'c-p3', sessionOrigin: 'inbound' })).toBe(false);
    const none = await exec(ctx, { name: 'show_panel', args: { type: 'chart' }, agentId: 'a', conversationId: 'c-p3' });
    expect(none.ok).toBe(false);
    expect(none.error).toContain('面板类型 chart 在当前会话无观看端');
    expect(none.error).toContain('show_form / ask_questions');
    expect(ctx.durableInteraction.listOpen({ key: 'c-p3' })).toHaveLength(0);
    // 在场但没报该 type → execute 仍拒（discover 不判 type）
    presence(ctx).apply({ agentId: 'a', conversationId: 'c-p3', types: [{ type: 'other' }] });
    expect(def.discover!({ toolMode: 'tc-base', conversationId: 'c-p3' })).toBe(true);
    const r = await exec(ctx, { name: 'show_panel', args: { type: 'chart' }, agentId: 'a', conversationId: 'c-p3' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('面板类型 chart 在当前会话无观看端');
    expect(ctx.durableInteraction.listOpen({ key: 'c-p3' })).toHaveLength(0);
    // 离场（types 空）与 TTL 过期两路都不在场
    presence(ctx).apply({ agentId: 'a', conversationId: 'c-p3', types: [] });
    expect(presence(ctx).lookup('c-p3', 'other')).toBeUndefined();
    presence(ctx).apply({ agentId: 'a', conversationId: 'c-ttl', types: [{ type: 'chart' }], ttlMs: 15 });
    expect(presence(ctx).lookup('c-ttl', 'chart')).toEqual({ type: 'chart' });
    await new Promise((res) => setTimeout(res, 25));
    expect(presence(ctx).present('c-ttl')).toBe(false);
    expect(presence(ctx).lookup('c-ttl', 'chart')).toBeUndefined();
    const ttl = await exec(ctx, { name: 'show_panel', args: { type: 'chart' }, agentId: 'a', conversationId: 'c-ttl' });
    expect(ttl.ok).toBe(false);
    expect(ttl.error).toContain('无观看端');
    // 缺会话上下文
    const noc = await exec(ctx, { name: 'show_panel', args: { type: 'chart' } });
    expect(noc.ok).toBe(false);
    expect(noc.error).toContain('缺少会话上下文');
  });

  it('提交回投：acted 不消费（动作钮文案按 actions 解析）；replied 认领 panel:* → late-reply 原样回显 JSON + display，消费', async () => {
    const deliveries: Delivery[] = [];
    const ctx = await boot({ deliveries });
    presence(ctx).apply({ agentId: 'bot', conversationId: 'conv-p3', types: [{ type: 'chart', uses: ['read'] }] });
    const r = await exec(ctx, { name: 'show_panel', args: { type: 'chart', title: '销量图', actions: ['换月'] }, agentId: 'bot', conversationId: 'conv-p3' });
    const id = r.output.interaction_id as string;
    expect(r.output.writes).toEqual(['act']); // 有 actions 自动含 act
    expect(presence(ctx).lookup('conv-p3', 'chart')).toEqual({ type: 'chart', uses: ['read'] }); // uses 供 panel-call 约束
    ctx.durableInteraction.act(id, { action: { key: '换月' }, actionId: 'k1' });
    await new Promise((res) => setTimeout(res, 50));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.message).toContain('用户在你发起的面板「销量图」');
    expect(deliveries[0]!.message).toContain('点了动作钮「换月」');
    expect(deliveries[0]!.message).toContain('面板仍开着');
    expect(deliveries[0]!.options!.display).toMatchObject({ injectSource: 'durable-interaction', label: '用户动作：换月', payload: { interactionId: id, rev: 2 } });
    expect(ctx.durableInteraction.get(id)!.state).toBe('pending');
    ctx.durableInteraction.reply(id, { range: '2026-Q4', series: [1, 2] });
    await new Promise((res) => setTimeout(res, 50));
    expect(deliveries).toHaveLength(2);
    expect(deliveries[1]!.message).toBe(`[系统通知] 你发起的面板「销量图」（interaction ${id}）用户已提交：{"range":"2026-Q4","series":[1,2]}\n请基于以上内容继续`);
    expect(deliveries[1]!.options).toMatchObject({ origin: 'interaction', conversationId: 'conv-p3' });
    expect(deliveries[1]!.options!.display).toEqual({ injectSource: 'durable-interaction', label: '用户已提交面板', payload: { interactionId: id, panel: { type: 'chart' }, answer: { range: '2026-Q4', series: [1, 2] } } });
    expect(ctx.durableInteraction.get(id)).toMatchObject({ state: 'closed', closedReason: 'consumed' });
  });

  it('GUIDELINES_PANEL 段：面内有 show_panel 时增选型段（只渲染 / 数据先取 / 模型级动作走 followUp）', async () => {
    const ctx = await boot();
    const view = ctx.agentLoop.sectionsView({ model: 'm', tools: ['show_form', 'show_panel'], agent: 'bot', conversationId: 'c1', messages: [] });
    const s = view.find((v) => v.name === 'GUIDELINES_PANEL')!;
    expect(s.owner).toBe('ac-panel');
    expect(s.text).toContain('有域面板 type');
    expect(s.text).toContain('数据先用其他工具取好');
    expect(s.text).toContain('followUp');
  });
});
