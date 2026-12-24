// ============================================================
// read-agent-info-models.test.ts —— read_agent_info 自查的模型面（cr-2003）
//   · 生效模型 = conversation.modelRefFor（会话覆盖 > Agent 档 > 池回落）——走池缺省的会话不再恒显「(未配置)」
//   · available_models = 连接池 name@model 全形（隐藏模型不列）；unhealthy_connections 只列 AUTH/QUOTA（不自愈类）
//   · 读面缺席（modelRefFor / llm 行）各自回落、不抛；查他人不暴露模型面
// ctx 桩（context-routing.test 同形）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

type Tool = { execute: (args: Record<string, unknown>, call: Record<string, unknown>) => Promise<unknown> };
type Out = { ok: boolean; output?: Record<string, unknown> };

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
  { name: 'zai-coding-cn', models: ['glm-5.4', 'glm-5.3-flash'], modelMeta: { 'glm-5.3-flash': { hidden: true } } },
  { name: 'deepseek', models: ['deepseek-flash'], lastError: { kind: 'AUTH', at: 1_700_000_000_000, message: 'Authentication Fails (governor)' } },
  { name: 'gw', models: ['gpt-4o'], lastError: { kind: 'RATE_LIMIT', at: 1_700_000_000_000, message: 'slow down' } },
];

describe('read_agent_info 自查模型面（cr-2003）', () => {
  it('生效模型按会话读面给 name@model；available_models 全形且隐藏模型不列；不健康连接只列 AUTH/QUOTA', async () => {
    const { registered } = bootCtx({ agentModel: 'agent-doc-model', modelRefFor: () => ({ provider: 'zai-coding-cn', model: 'glm-5.4' }), llm: { stats } });
    const r = await registered.get('read_agent_info')!.execute({}, CALL) as Out;
    expect(r.output?.model).toBe('zai-coding-cn@glm-5.4');
    expect(r.output?.provider).toBe('zai-coding-cn');
    expect(r.output?.available_models).toEqual(['zai-coding-cn@glm-5.4', 'deepseek@deepseek-flash', 'gw@gpt-4o']);
    expect(r.output?.unhealthy_connections).toEqual([{ connection: 'deepseek', kind: 'AUTH', at: new Date(1_700_000_000_000).toISOString(), message: 'Authentication Fails (governor)' }]);
  });

  it('modelRefFor 读面缺席 → 回落 Agent 档原文；Agent 档也未配置 → 「(未配置)」；llm 行缺席 → 无 available_models 键', async () => {
    const { registered } = bootCtx({ agentModel: 'agent-doc-model', llm: { stats } });
    const r = await registered.get('read_agent_info')!.execute({}, CALL) as Out;
    expect(r.output?.model).toBe('agent-doc-model');
    expect(r.output?.provider).toBeUndefined();
    expect(r.output?.available_models).toBeDefined();
    const bare = bootCtx({});
    const r2 = await bare.registered.get('read_agent_info')!.execute({}, CALL) as Out;
    expect(r2.output?.model).toBe('(未配置)');
    expect(r2.output?.available_models).toBeUndefined();
    expect(r2.output?.unhealthy_connections).toBeUndefined();
  });

  it('无会话键（宿主直调）不读会话模型面；查他人不暴露 model / available_models', async () => {
    const { registered } = bootCtx({ modelRefFor: () => ({ model: 'x' }), llm: { stats } });
    const r = await registered.get('read_agent_info')!.execute({}, { agentId: 'alpha' }) as Out;
    expect(r.output?.model).toBe('(未配置)');
    const other = await registered.get('read_agent_info')!.execute({ agent_id: 'beta' }, CALL) as Out;
    expect(other.output?.agent_id).toBe('beta');
    expect(other.output?.model).toBeUndefined();
    expect(other.output?.available_models).toBeUndefined();
  });
});