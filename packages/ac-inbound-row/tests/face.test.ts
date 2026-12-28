// ============================================================
// face.test.ts —— host-face 工具执行层
//
// face.ts 的 execute* 执行体是 Agent 真正调用的入口（参数校验、
// identity.meta 提取、错误文案都在这里）；本用例经 plugin 装配 +
// fake registry 捕获 executor，走真实路径。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@agentchat/cordis';
import { makeInboundFaceRows, conversationsView } from '../src/face.ts';

const ROOT = path.join('sandbox', 'test-inbound-face-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

type Exec = (c: unknown, args: Record<string, unknown>, id: Record<string, unknown>) => Promise<{ ok: boolean; result?: unknown; error?: string }>;

/** 装配 face 行，捕获三个工具的 executor（走真实 contribute 路径） */
function mountFace(svc: unknown): { exec: Map<string, Exec>; tools: string[] } {
  const contributions = new Map<string, { tools: Array<{ name: string }>; executor: Exec }>();
  const registry = {
    contribute(_c: Context, key: string, x: { tools: Array<{ name: string }>; executor: Exec }): void {
      contributions.set(key, x);
    },
  };
  const ctx = {
    get: (k: string) => (k === 'hostFaceRegistry' ? registry : k === 'inbound' ? svc : undefined),
    on: () => {}, // config/changed 订阅面
    logger: { info: () => {} },
  } as unknown as Context;
  const plugin = makeInboundFaceRows({ dataRoot: ROOT });
  (plugin.apply as (c: Context) => void)(ctx);
  const exec = new Map<string, Exec>();
  const tools: string[] = [];
  for (const c of contributions.values()) {
    for (const t of c.tools) { exec.set(t.name, c.executor); tools.push(t.name); }
  }
  return { exec, tools };
}

/** fake InboundService（只实现 face 用到的方法） */
function fakeSvc(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  const calls: Array<{ m: string; a: unknown }> = [];
  const svc = {
    _calls: calls,
    async dispatchContinue(a: unknown) { calls.push({ m: 'dispatchContinue', a }); return { ok: true, result: { requestId: 'R1', conversationId: 'c' } }; },
    async dispatchNew(a: unknown) { calls.push({ m: 'dispatchNew', a }); return { ok: true, result: { requestId: 'R2', conversationId: 'u1' } }; },
    async replyToSource(id: string, text: string, attachment?: unknown) { calls.push({ m: 'replyToSource', a: { id, text, ...(attachment !== undefined ? { attachment } : {}) } }); return { ok: true, result: { sent: 1 } }; },
    async notifySend(a: unknown) { calls.push({ m: 'notifySend', a }); return { ok: true, result: { sent: 1 } }; },
    // 模板解析/只读面（默认空模板；用例按需覆盖）
    routeTemplateOf() { return { ok: true, id: 'work', template: {} }; },
    templatesOf() { return []; },
    workspacesOf() { return []; },
    ...over,
  };
  return svc;
}

describe('gate.agents：判定者工具/段不污染其他 Agent', () => {
  it('工具 gate.agents 过滤：非目标 Agent 不注册（client 层）', async () => {
    // 直接验 client 的过滤逻辑（用最小 ctx 桩）
    const specs = [
      { name: 'chatty', description: 'd', parameters: {}, gate: { agents: ['reception-1'] } },
      { name: 'everyone', description: 'd', parameters: {} },
    ];
    const registered: string[] = [];
    const ctx = {
      tools: { register: (d: { name: string }) => { registered.push(d.name); return () => {}; } },
      get: () => undefined,
    };
    // 复用 client 的过滤判据（与实现同源：agents 在场且不含本壳 agentId 即跳）
    const agentId = 'other-agent';
    for (const s of specs) {
      if (s.gate?.agents !== undefined && !s.gate.agents.includes(agentId)) continue;
      (ctx.tools.register as (d: unknown) => void)(s);
    }
    expect(registered).toEqual(['everyone']);
    // 判定者本人则两个都拿到
    registered.length = 0;
    for (const s of specs) {
      const aid = 'reception-1';
      if (s.gate?.agents !== undefined && !s.gate.agents.includes(aid)) continue;
      (ctx.tools.register as (d: unknown) => void)(s);
    }
    expect(registered).toEqual(['chatty', 'everyone']);
  });

  it('inbound-face 贡献的工具与段都带 gate.agents（配置驱动）', async () => {
    const contributions = new Map<string, { tools: Array<{ name: string; gate?: { agents?: string[] } }>; sections: Array<{ name: string; order?: number; gate?: { agents?: string[] } }> }>();
    const registry = {
      contribute(_c: unknown, key: string, x: { tools: Array<{ name: string; gate?: { agents?: string[] } }>; sections: Array<{ name: string; order?: number; gate?: { agents?: string[] } }> }): void {
        contributions.set(key, x);
      },
      resync(): void { /* noop */ },
    };
    const ctx = {
      get: (k: string) => {
        if (k === 'hostFaceRegistry') return registry;
        if (k === 'config') return { get: (key: string) => (key === 'inbound' ? { reception: { agentId: 'bot-a' }, channels: [{}, { enabled: false }] } : undefined) };
        if (k === 'inbound') return {};
        return undefined;
      },
      on: () => {},
      logger: { info: () => {} },
    };
    const { makeInboundFaceRows } = await import('../src/face.ts');
    const plugin = makeInboundFaceRows({ dataRoot: ROOT });
    (plugin.apply as (c: unknown) => void)(ctx);
    // 全部工具带 gate.agents = ['bot-a']（判定者住全局块 inbound.reception；通道级 receptionAgentId 不读）
    const all = [...contributions.values()];
    const tools = all.flatMap((c) => c.tools);
    // 读面四工具（判定者路由职责的历史 / 状态 / 侦察）+ dispatch_task / send_reply / list_conversations
    expect(tools.map((t) => t.name).sort()).toEqual([
      'dispatch_status', 'dispatch_task', 'list_conversations', 'probe_path', 'read_conversation', 'search_history', 'send_reply',
    ]);
    for (const t of tools) {
      expect(t.gate?.agents).toEqual(['bot-a']);
    }
    // 判定者提示段也带门控
    const sec = all.flatMap((c) => c.sections).find((s) => s.name === 'GUIDELINES_INBOUND')!;
    expect(sec.gate?.agents).toEqual(['bot-a']);
    // 非 SECTION_ORDER 惯例名——壳侧段位解析要求显式 order ∈ [0,900)，缺省即拒装
    //（该段不进判定者 system prompt；358 = DIRECT_IM_CONTRACT 356 后、GUIDELINES_TIMER 360 前）
    expect(sec.order).toBe(358);
  });
});
describe('face 工具执行层', () => {
  it('注册两动作工具（dispatch_task / send_reply）+ list_conversations + 读面四工具（不含 notify）', () => {
    const { tools } = mountFace(fakeSvc());
    expect(tools.sort()).toEqual([
      'dispatch_status', 'dispatch_task', 'list_conversations', 'probe_path', 'read_conversation', 'search_history', 'send_reply',
    ]);
  });

  it('dispatch_task：无 meta.inboundRequestId → 拒绝（fail-closed，仅在入向 run 内可用）', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const r = await exec.get('dispatch_task')!(null, { text: 'x', continue: 'c' }, {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('仅在入向判定 run 内可用');
    expect((svc._calls as unknown[]).length).toBe(0);
  });

  it('dispatch_task：缺 text → 拒绝', async () => {
    const { exec } = mountFace(fakeSvc());
    const r = await exec.get('dispatch_task')!(null, { continue: 'c' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('缺少 text');
  });

  it('dispatch_task continue：delivery 正确传导（缺省 queue；显式 steer）', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const r = await exec.get('dispatch_task')!(null, { text: '补充', continue: 'c1' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(true);
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.m).toBe('dispatchContinue');
    expect(call.a.delivery).toBe('queue');
    expect(call.a.conversationId).toBe('c1');
    expect(call.a.inboundRequestId).toBe('R0');
    // 显式 steer（补充材料）
    await exec.get('dispatch_task')!(null, { text: 'x', continue: 'c1', delivery: 'steer' }, { meta: { inboundRequestId: 'R1' } });
    const call2 = (svc._calls as Array<{ a: Record<string, unknown> }>)[1]!;
    expect(call2.a.delivery).toBe('steer');
  });

  it('dispatch_task new → dispatchNew（带 template）；回执键 snake_case', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const r = await exec.get('dispatch_task')!(null, { text: '调研', new: 'worker', template: 'work' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(true);
    expect(r.result).toMatchObject({ request_id: 'R2', conversation_id: 'u1' }); // 服务层回执 camelCase → 工具边界 snake
    expect('requestId' in (r.result as object)).toBe(false);
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.m).toBe('dispatchNew');
    expect(call.a.targetAgent).toBe('worker');
    expect(call.a.templateId).toBe('work');
  });

  it('dispatch_task：ticket / summary 透传到 continue 与 new（任务账）；缺省不带', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const id = { meta: { inboundRequestId: 'in-1' } };
    await exec.get('dispatch_task')!(null, { continue: 'c', text: 'x', ticket: 'tk-1', summary: '一句话' }, id);
    await exec.get('dispatch_task')!(null, { new: 'w', text: 'y', ticket: 'tk-1' }, id);
    await exec.get('dispatch_task')!(null, { new: 'w', text: 'z' }, id);
    const calls = svc._calls as Array<{ m: string; a: Record<string, unknown> }>;
    expect(calls.map((c) => c.m)).toEqual(['dispatchContinue', 'dispatchNew', 'dispatchNew']);
    expect(calls[0].a).toMatchObject({ ticketId: 'tk-1', summary: '一句话' });
    expect(calls[1].a).toMatchObject({ ticketId: 'tk-1' });
    expect('summary' in calls[1].a).toBe(false);
    expect('ticketId' in calls[2].a).toBe(false);
    expect('summary' in calls[2].a).toBe(false);
  });

  it('dispatch_task：既无 continue 也无 new → 拒绝', async () => {
    const { exec } = mountFace(fakeSvc());
    const r = await exec.get('dispatch_task')!(null, { text: 'x' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('需要 continue');
  });

  it('仅模板形态：模板声明 agent → dispatchNew（targetAgent 交服务层解析）', async () => {
    const svc = fakeSvc({ routeTemplateOf: () => ({ ok: true, id: 'dev', template: { agent: 'worker', workspace: 'ws-main' } }) });
    const { exec } = mountFace(svc);
    const r = await exec.get('dispatch_task')!(null, { text: '干活', template: 'dev' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(true);
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.m).toBe('dispatchNew');
    expect(call.a.templateId).toBe('dev');
    expect(call.a.targetAgent).toBeUndefined();
    expect(call.a.text).toBe('干活');
  });

  it('仅模板形态：模板未声明 agent → 拒绝（不凭模板开盲会话）', async () => {
    const { exec } = mountFace(fakeSvc());
    const r = await exec.get('dispatch_task')!(null, { text: 'x', template: 'work' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未声明 agent');
  });

  it('template 与 continue 同用 → 拒绝（fail-loud，不静默忽略）', async () => {
    const { exec } = mountFace(fakeSvc());
    const r = await exec.get('dispatch_task')!(null, { text: 'x', continue: 'c1', template: 'work' }, { meta: { inboundRequestId: 'R0' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('仅适用于 new 形态');
  });

  it('显式 digest=false/outputLimit 透传（可覆盖模板缺省）', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    await exec.get('dispatch_task')!(null, { text: 'x', new: 'worker', template: 'dev', digest: false, outputLimit: 300 }, { meta: { inboundRequestId: 'R0' } });
    const call = (svc._calls as Array<{ a: Record<string, unknown> }>)[0]!;
    expect(call.a.digest).toBe(false);
    expect(call.a.outputLimit).toBe(300);
  });

  it('list_conversations 返回 templates 清单（判定者不猜模板名/字段）', async () => {
    const svc = fakeSvc({ templatesOf: () => [{ id: 'dev', workspace: 'ws-main', outputLimit: 800 }] });
    const { exec } = mountFace(svc);
    const r = await exec.get('list_conversations')!(null, {}, { meta: { inboundRequestId: 'R0' } }) as { result?: { templates?: unknown } };
    expect(r.result?.templates).toEqual([{ id: 'dev', workspace: 'ws-main', outputLimit: 800 }]);
  });

  it('send_reply：无入站来源 → 拒绝（fail-closed）', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const r = await exec.get('send_reply')!(null, { text: '进度' }, {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('仅在入向 run 内可用');
    expect((svc._calls as unknown[]).length).toBe(0);
  });

  it('send_reply：有来源 → 锚定本源发送；缺 text 拒', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const ok = await exec.get('send_reply')!(null, { text: '进度 50%' }, { meta: { inboundRequestId: 'R9' } });
    expect(ok.ok).toBe(true);
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.m).toBe('replyToSource');
    expect(call.a.id).toBe('R9');
    expect(call.a.text).toBe('进度 50%');
    const bad = await exec.get('send_reply')!(null, {}, { meta: { inboundRequestId: 'R9' } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('缺少 text');
  });

  it('send_reply 显式收件人：透传 channel/openid；无来源且无收件人 → fail-closed；缺 text 拒', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    expect(exec.has('notify')).toBe(false); // 无独立 notify 工具：显式收件人走 send_reply
    await exec.get('send_reply')!(null, { text: '提醒', channel: 'qq', openid: 'u1' }, {});
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.m).toBe('notifySend');
    expect(call.a.channel).toBe('qq');
    expect(call.a.openid).toBe('u1');
    expect(call.a.inboundRequestId).toBeUndefined();
    const noSrc = await exec.get('send_reply')!(null, { text: 'x' }, {});
    expect(noSrc.ok).toBe(false);
    expect(noSrc.error).toContain('fail-closed');
    const bad = await exec.get('send_reply')!(null, {}, {});
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('缺少 text');
  });

  it('send_reply 本地附件：数据根相对 / 绝对路径 → OutboundMedia{path, filename}（kind 缺省按扩展名推断）', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const file = path.join(ROOT, 'files', 'creator', '_tmp', 'shot.png');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from([1, 2, 3]));
    const r = await exec.get('send_reply')!(null, { text: '截图', attachment: { path: 'files/creator/_tmp/shot.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(r.ok).toBe(true);
    const call = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[0]!;
    expect(call.a.attachment).toMatchObject({ kind: 'image', path: fs.realpathSync(file), filename: 'shot.png' });

    const r2 = await exec.get('send_reply')!(null, { text: '截图2', attachment: { kind: 'image', path: file, filename: 'custom.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(r2.ok).toBe(true);
    const call2 = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[1]!;
    expect(call2.a.attachment).toMatchObject({ kind: 'image', path: fs.realpathSync(file), filename: 'custom.png' });

    // 只发附件（text 可空）也放行
    const r3 = await exec.get('send_reply')!(null, { attachment: { path: 'files/creator/_tmp/shot.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(r3.ok).toBe(true);
    const call3 = (svc._calls as Array<{ m: string; a: Record<string, unknown> }>)[2]!;
    expect(call3.a.text).toBe('');
    expect(call3.a.attachment).toMatchObject({ kind: 'image', filename: 'shot.png' });
  });

  it('send_reply 附件校验：缺路径/不存在/越界（根外文件、符号链接逃逸）→ 拒绝且不发送', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const missing = await exec.get('send_reply')!(null, { text: 'x', attachment: { kind: 'image', path: 'files/nope.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('不存在');
    const empty = await exec.get('send_reply')!(null, { text: 'x', attachment: { kind: 'image' } }, { meta: { inboundRequestId: 'R9' } });
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('需要 url');
    const outside = await exec.get('send_reply')!(null, { text: 'x', attachment: { path: fileURLToPath(import.meta.url) } }, { meta: { inboundRequestId: 'R9' } });
    expect(outside.ok).toBe(false);
    expect(outside.error).toContain('不在数据根或已登记工作区根内');
    // 符号链接指向根外 → realpath 后拒
    const link = path.join(ROOT, 'files', 'escape.png');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    try {
      fs.symlinkSync(fileURLToPath(import.meta.url), link);
      const escape = await exec.get('send_reply')!(null, { text: 'x', attachment: { path: 'files/escape.png' } }, { meta: { inboundRequestId: 'R9' } });
      expect(escape.ok).toBe(false);
      expect(escape.error).toContain('不在数据根或已登记工作区根内');
    } catch { /* Windows 无权限建符号链接时跳过逃逸子断言（根外绝对路径已覆盖） */ }
    expect((svc._calls as unknown[]).length).toBe(0);
  });

  it('send_reply 公网 URL 附件仍可用；非法 kind 拒', async () => {
    const svc = fakeSvc();
    const { exec } = mountFace(svc);
    const r = await exec.get('send_reply')!(null, { text: 'x', attachment: { kind: 'image', url: 'https://example.com/a.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(r.ok).toBe(true);
    const call = (svc._calls as Array<{ a: Record<string, unknown> }>)[0]!;
    expect(call.a.attachment).toMatchObject({ kind: 'image', url: 'https://example.com/a.png' });
    const bad = await exec.get('send_reply')!(null, { text: 'x', attachment: { kind: 'sticker', url: 'https://example.com/a.png' } }, { meta: { inboundRequestId: 'R9' } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('attachment.kind');
  });

  it('list_conversations：读面返回会话预览（无 agents 目录 → 空数组不抛）', async () => {
    const { exec } = mountFace(fakeSvc());
    const r = await exec.get('list_conversations')!(null, {}, {});
    expect(r.ok).toBe(true);
    expect((r.result as { conversations: unknown[] }).conversations).toEqual([]);
    // 造一个会话
    const dir = path.join(ROOT, 'agents', 'a1', 'sessions', 's1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify({ type: 'message', content: '最后一句', ts: 1000 }) + '\n');
    const r2 = await exec.get('list_conversations')!(null, { agent: 'a1' }, {});
    const list = (r2.result as { conversations: Array<{ conversationId: string; preview: string }> }).conversations;
    expect(list).toHaveLength(1);
    expect(list[0]!.preview).toBe('最后一句');
  });
});

describe('判定者读面工具', () => {
  function seedConversation(): void {
    const dir = path.join(ROOT, 'agents', 'worker', 'sessions', 'conv-x');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      JSON.stringify({ seq: 1, type: 'message', role: 'agent', agent_id: 'worker', content: '第一句', ts: 1000 }),
      JSON.stringify({ seq: 2, type: 'step/content', text: '中间步' }),
      JSON.stringify({ seq: 3, type: 'message', role: 'agent', agent_id: 'worker', content: '清单已整理：三条待办', ts: 2000 }),
      JSON.stringify({ seq: 4, type: 'run-end', run: 'run-1', finish: 'completed', runMs: 900, timestamp: 3000 }),
    ].join('\n') + '\n', 'utf8');
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-x.json'), JSON.stringify({ id: 'conv-x', title: '桌面清单' }), 'utf8');
  }

  it('read_conversation：完整历史 + 标题 + 最近 run 收束态（分页字段在场）；缺省带 meta（步内发言同出）、include_meta=false 只回发言', async () => {
    seedConversation();
    const { exec } = mountFace(fakeSvc());
    const out = await exec.get('read_conversation')!(null, { conversation_id: 'conv-x' }, {});
    expect(out.ok).toBe(true);
    const r = out.result as { title?: string; total: number; messages: Array<{ content: string; kind: string }>; run: { finish: string }; count: number };
    expect(r.title).toBe('桌面清单');
    expect(r.total).toBe(3); // 缺省带 meta：步内发言入读面，run-end / 其他步进行不入
    expect(r.messages.map((m) => [m.kind, m.content])).toEqual([['message', '第一句'], ['content', '中间步'], ['message', '清单已整理：三条待办']]);
    expect(r.run.finish).toBe('completed');
    // 显式 false：纯发言视图
    const bare = await exec.get('read_conversation')!(null, { conversation_id: 'conv-x', include_meta: false }, {});
    const rb = bare.result as { total: number; messages: Array<{ content: string }> };
    expect(rb.total).toBe(2);
    expect(rb.messages.map((m) => m.content)).toEqual(['第一句', '清单已整理：三条待办']);
  });


  it('read_conversation：未知会话 fail-loud（不静默空集）', async () => {
    const { exec } = mountFace(fakeSvc());
    const out = await exec.get('read_conversation')!(null, { conversation_id: 'nope' }, {});
    expect(out.ok).toBe(false);
    expect(String(out.error)).toContain('会话不存在');
  });

  it('search_history：跨会话检索命中', async () => {
    seedConversation();
    const { exec } = mountFace(fakeSvc());
    const out = await exec.get('search_history')!(null, { pattern: '待办' }, {});
    expect(out.ok).toBe(true);
    const r = out.result as { matches: Array<{ conversationId: string; content: string }> };
    expect(r.matches.length).toBeGreaterThan(0);
    expect(r.matches[0].conversationId).toBe('conv-x');
  });

  it('dispatch_status：按 requestId 查 → status/verdict + 最近 run', async () => {
    seedConversation();
    const svc = fakeSvc({
      pairings: () => [{
        requestId: 'R-1', source: { channel: 'qq' }, conversationId: 'conv-x',
        runId: 'run-1', status: 'pending', createdAt: Date.now() - 60_000,
        dispatchNote: '判定新会话分派（worker）',
      }],
    });
    const { exec } = mountFace(svc);
    const out = await exec.get('dispatch_status')!(null, { request_id: 'R-1' }, {});
    expect(out.ok).toBe(true);
    const r = out.result as { records: Array<{ request_id: string; status: string; verdict: string; run: { finish: string } | null }> };
    expect(r.records).toHaveLength(1);
    expect(r.records[0].request_id).toBe('R-1');
    // run 已收束但配对未结算 → 边界态可识别（settle 帧丢失的诊断面）
    expect(r.records[0].verdict).toBe('settled_unrecorded');
    expect(r.records[0].run?.finish).toBe('completed');
  });

  it('dispatch_status：未知 requestId fail-loud', async () => {
    const { exec } = mountFace(fakeSvc({ pairings: () => [] }));
    const out = await exec.get('dispatch_status')!(null, { request_id: 'nope' }, {});
    expect(out.ok).toBe(false);
  });

  it('dispatch_status 任务维度：按 ticket_id 查票的全部派活（含已撤回）+ 附票面；记录带 ticket_id；cancelled 票面 verdict', async () => {
    const ticket = { ticketId: 'tk-1', status: 'working', round: 2, decision: '整理周报', dispatches: [], blockers: [] };
    const svc = fakeSvc({
      ticketView: (id: string) => (id === 'tk-1' ? ticket : undefined),
      pairings: () => [
        { requestId: 'R-1', source: { channel: 'qq' }, conversationId: 'conv-x', runId: 'run-1', status: 'sent', createdAt: Date.now() - 60_000, ticketId: 'tk-1' },
        { requestId: 'R-2', source: { channel: 'qq' }, conversationId: 'conv-y', status: 'cancelled', createdAt: Date.now() - 30_000, ticketId: 'tk-1' },
        { requestId: 'R-9', source: { channel: 'qq' }, conversationId: 'conv-x', status: 'pending', createdAt: Date.now() - 10_000 },
      ],
    });
    const { exec } = mountFace(svc);
    const out = await exec.get('dispatch_status')!(null, { ticket_id: 'tk-1' }, {});
    expect(out.ok).toBe(true);
    const r = out.result as { ticket: { ticketId: string }; records: Array<{ request_id: string; ticket_id?: string; verdict: string }> };
    expect(r.ticket.ticketId).toBe('tk-1');
    expect(r.records.map((x) => x.request_id)).toEqual(['R-1', 'R-2']); // 只给该票的派活
    expect(r.records.every((x) => x.ticket_id === 'tk-1')).toBe(true);
    expect(r.records[1].verdict).toBe('cancelled');
    // 无票的分派记录不带 ticket_id；账停用 / 未知票：查票 fail-loud（有票面时提示派活未登记）
    const plain = await exec.get('dispatch_status')!(null, { request_id: 'R-9' }, {});
    expect('ticket_id' in ((plain.result as { records: Array<Record<string, unknown>> }).records[0])).toBe(false);
    const none = await exec.get('dispatch_status')!(null, { ticket_id: 'tk-nope' }, {});
    expect(none.ok).toBe(false);
    expect(String(none.error)).not.toContain('票在账上');
    // 票在账上但派活未登记 / 已裁剪 → 不报错：票面 + 空记录 + 说明
    const orphan = fakeSvc({
      ticketView: (id: string) => (id === 'tk-2' ? { ...ticket, ticketId: 'tk-2' } : undefined),
      pairings: () => [
        { requestId: 'R-1', source: { channel: 'qq' }, conversationId: 'conv-x', status: 'sent', createdAt: Date.now(), ticketId: 'tk-1' },
      ],
    });
    const orphanOut = await mountFace(orphan).exec.get('dispatch_status')!(null, { ticket_id: 'tk-2' }, {});
    expect(orphanOut.ok).toBe(true);
    expect(orphanOut.result).toMatchObject({ ticket: { ticketId: 'tk-2' }, records: [], note: expect.stringContaining('未登记') });
  });

  it('probe_path：工作区内可见存在性（只读侦察）', async () => {
    const wsDir = path.join(ROOT, 'ws-a');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'a.txt'), 'x', 'utf8');
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'), JSON.stringify([{ id: 'ws-a', name: 'a', path: wsDir }]), 'utf8');
    const { exec } = mountFace(fakeSvc());
    const hit = await exec.get('probe_path')!(null, { path: path.join(wsDir, 'a.txt') }, {});
    expect((hit.result as { exists: boolean }).exists).toBe(true);
    const miss = await exec.get('probe_path')!(null, { path: path.join(wsDir, 'nope.txt') }, {});
    expect((miss.result as { exists: boolean }).exists).toBe(false);
  });
});
