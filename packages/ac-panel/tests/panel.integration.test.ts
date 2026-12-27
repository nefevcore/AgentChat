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
    if ((ctx as any).durableInteraction && (ctx as any).tools?.has('show_form')) break;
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
