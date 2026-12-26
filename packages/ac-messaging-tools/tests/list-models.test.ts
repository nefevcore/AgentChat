// ============================================================
// list-models.test.ts —— 连接池可用模型清单工具（cr-2005）+ read_agent_info 自查生效模型（cr-2003）
//   · list_models：models = name@model 全形（隐藏模型不列）；unhealthy_connections 只列 AUTH/QUOTA（不自愈类）；
//     池空带 note；llm 行缺席 ok:false（fail-loud）
//   · read_agent_info：model = conversation.modelRefFor（会话覆盖 > Agent 档 > 池回落）——走池缺省的会话不再恒显「(未配置)」；
//     读面缺席回落 Agent 档原文；查他人不暴露模型面；不再带 available_models（归 list_models）
// ctx 桩（context-routing.test 同形）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

type Tool = { execute: (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<unknown> };
type Out = { ok: boolean; output?: Record<string, unknown>; error?: string };

function bootCtx(opts: { agentModel?: string; modelRefFor?: (cid: string) => { provider?: string; model: string }; llm?: unknown } = {}) {
  const registered = new Map<string, Tool>();
  const ctx = {
    tools: { register: (t: never) => { const tool = t as unknown as { name: string } & Tool; registered.set(tool.name, tool); } },
    agents: { has: () => true, get: (id: string) => (id === 'user' ? { virtual: true, id } : { id, ...(opts.agentModel !== undefined ? { model: opts.agentModel } : {}) }), settingsOf: () => undefined, list: () => [] },
    conversation: { deliver: async () => ({ kind: 'sent' }), ...(opts.modelRefFor !== undefined ? { modelRefFor: opts.modelRefFor } : {}) },
    get: (name: string) => (name === 'llm' ? opts.llm : undefined),
    agentLoop: { registerPromptSection: () => {} },
  };
  collab.apply(ctx as never);
  return { registered };
}

const CALL = { agentId: 'alpha', conversationId: 'conv-1' };
const stats = () => [
  { name: 'zai-coding-cn', models: ['glm-5.4', 'glm-5.3-flash'], description: '智谱编程套餐：主力对话与子 Agent', modelMeta: { 'glm-5.3-flash': { hidden: true } } },
  { name: 'deepseek', models: ['deepseek-flash'], lastError: { kind: 'AUTH', at: 1_700_000_000_000, message: 'Authentication Fails (governor)' } },
  { name: 'gw', models: ['gpt-4o'], lastError: { kind: 'RATE_LIMIT', at: 1_700_000_000_000, message: 'slow down' } },
];

describe('list_models（cr-2005）', () => {
  it('models 为 name@model 全形且隐藏模型不列；unhealthy_connections 只列 AUTH/QUOTA（RATE_LIMIT 不进）', async () => {
    const { registered } = bootCtx({ llm: { stats } });
    const r = await registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r.ok).toBe(true);
    expect(r.output?.models).toEqual(['zai-coding-cn@glm-5.4', 'deepseek@deepseek-flash', 'gw@gpt-4o']);
    expect(r.output?.unhealthy_connections).toEqual([{ connection: 'deepseek', kind: 'AUTH', at: new Date(1_700_000_000_000).toISOString(), message: 'Authentication Fails (governor)' }]);
    expect(r.output?.note).toBeUndefined();
    // cr-2040：连接说明只列有 description 的连接（无说明的连接不进）
    expect(r.output?.connections).toEqual([{ name: 'zai-coding-cn', description: '智谱编程套餐：主力对话与子 Agent' }]);
  });

  it('全部健康 → 无 unhealthy_connections 键；池空 → note 指路；llm 行缺席 → ok:false', async () => {
    const healthy = bootCtx({ llm: { stats: () => [{ name: 'a', models: ['m'] }] } });
    const r = await healthy.registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r.output).toEqual({ models: ['a@m'] });
    const empty = bootCtx({ llm: { stats: () => [] } });
    const r2 = await empty.registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r2.output?.models).toEqual([]);
    expect(String(r2.output?.note)).toContain('连接池为空');
    const bare = bootCtx({});
    const r3 = await bare.registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('llm 行未装');
  });

  it('cr-2008：声明了并发额度的连接进 concurrency_limits（max / inflight / queued）；未声明的连接不列、无额度连接时键缺席', async () => {
    const { registered } = bootCtx({ llm: { stats: () => [
      { name: 'glm', models: ['glm-5.4'], concurrency: { max: 5, inflight: 3, queued: 2 } },
      { name: 'ds', models: ['ds-flash'] },
    ] } });
    const r = await registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r.output?.concurrency_limits).toEqual([{ connection: 'glm', max: 5, inflight: 3, queued: 2 }]);
    expect(r.output?.models).toEqual(['glm@glm-5.4', 'ds@ds-flash']);
    const none = bootCtx({ llm: { stats: () => [{ name: 'a', models: ['m'] }] } });
    const r2 = await none.registered.get('list_models')!.execute({}, CALL) as Out;
    expect(r2.output?.concurrency_limits).toBeUndefined();
  });
});

describe('read_agent_info 自查生效模型（cr-2003；清单归 list_models）', () => {
  it('生效模型按会话读面给 name@model；不再带 available_models / unhealthy_connections', async () => {
    const { registered } = bootCtx({ agentModel: 'agent-doc-model', modelRefFor: () => ({ provider: 'zai-coding-cn', model: 'glm-5.4' }), llm: { stats } });
    const r = await registered.get('read_agent_info')!.execute({}, CALL) as Out;
    expect(r.output?.model).toBe('zai-coding-cn@glm-5.4');
    expect(r.output?.provider).toBe('zai-coding-cn');
    expect(r.output?.available_models).toBeUndefined();
    expect(r.output?.unhealthy_connections).toBeUndefined();
  });

  it('modelRefFor 读面缺席 → 回落 Agent 档原文；Agent 档也未配置 → 「(未配置)」；无会话键不读会话模型面', async () => {
    const { registered } = bootCtx({ agentModel: 'agent-doc-model' });
    const r = await registered.get('read_agent_info')!.execute({}, CALL) as Out;
    expect(r.output?.model).toBe('agent-doc-model');
    expect(r.output?.provider).toBeUndefined();
    const bare = bootCtx({ modelRefFor: () => ({ model: 'x' }) });
    const r2 = await bare.registered.get('read_agent_info')!.execute({}, { agentId: 'alpha' }) as Out;
    expect(r2.output?.model).toBe('(未配置)');
  });

  it('查他人不暴露 model', async () => {
    const { registered } = bootCtx({ modelRefFor: () => ({ model: 'x' }), llm: { stats } });
    const other = await registered.get('read_agent_info')!.execute({ agent_id: 'beta' }, CALL) as Out;
    expect(other.output?.agent_id).toBe('beta');
    expect(other.output?.model).toBeUndefined();
  });
});