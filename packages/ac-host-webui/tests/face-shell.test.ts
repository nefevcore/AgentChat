// ============================================================
// face-shell.test.ts —— 宿主 RPC → 壳内控制帧
//
// 只验端口契约与帧形（真壳往返由 e2e 覆盖）：惰性端口、ensureAgent 幂等
// 调用、帧载荷 {ctrl:'admin', op, agentId, conversationId} 逐字段对齐。
// ============================================================
import { describe, it, expect } from 'vitest';
import type { Context } from '@agentchat/cordis';
import * as fs from 'node:fs';
import { registerShellFace, type ShellAdminPort } from '../src/face-shell.ts';
import { writeAgentConfig, writeAgentPatchV3At } from 'ac-agents-core';
// mini shell 目录（v3 写口 fixture 输入——rows 点名定义拷贝面）
const MINI_SHELL_ROWS = [{ id: 'fs-tools', tree: 'shell' as const, zone: 'capability' as const }];

type Handler = (params: unknown) => unknown;

function collect(): { web: { registerRpc(m: string, h: Handler): void }; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  return { web: { registerRpc: (m, h) => { handlers.set(m, h); } }, handlers };
}

function fakePort(): { port: ShellAdminPort; frames: Array<Record<string, unknown>>; ensured: string[] } {
  const frames: Array<Record<string, unknown>> = [];
  const ensured: string[] = [];
  return {
    frames,
    ensured,
    port: {
      async ensureAgent(agentId: string) {
        ensured.push(agentId);
        return { control: async (frame: Record<string, unknown>) => { frames.push(frame); return { echo: frame.op }; } };
      },
    },
  };
}

/** ctx.get 全 undefined（convSettings 等可选服务缺席 = 良定义降级） */
const ctx = { get: () => undefined } as unknown as Context;

/** 仓库根（catalogFile 锚点——vitest chdir 后相对路径失效） */
const REPO = process.env.AGENTCHAT_REPO_ROOT ?? process.cwd();

describe('壳内服务面 RPC（goal / todo / interrupt）', () => {
  it('goal/update、goal/delete：帧形逐字段对齐（ctrl=admin + op + agentId + conversationId）', async () => {
    const { web, handlers } = collect();
    const { port, frames, ensured } = fakePort();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    await handlers.get('goal/update')!({ agentId: 'a1', conversationId: 'c1', patch: { status: 'active' } });
    await handlers.get('goal/delete')!({ agentId: 'a1', conversationId: 'c1' });
    expect(frames).toEqual([
      { ctrl: 'admin', agentId: 'a1', op: 'goal-update', conversationId: 'c1', patch: { status: 'active' } },
      { ctrl: 'admin', agentId: 'a1', op: 'goal-delete', conversationId: 'c1' },
    ]);
    expect(ensured).toEqual(['a1', 'a1']); // 写面保持拉起（ensureAgent 幂等）
  });

  // goal/get、todo/get 盘直读——壳不在场也 100% 可答，
  // 响应形状与壳内半边逐字段一致（{goal:{current,history}} / {todos:[...]}）。
  it('goal/get、todo/get：entries 盘直读（零控制帧），损坏/缺席 = 零值', async () => {
    const rootDir = 'sandbox/test-face-entry-' + process.pid;
    const entries = rootDir + '/agents/a1/entries';
    fs.mkdirSync(entries, { recursive: true });
    fs.writeFileSync(entries + '/goal.json', JSON.stringify({
      version: 1,
      buckets: {
        c1: {
          current: { id: 'g1', objective: '完成审计', status: 'active', createdAt: 'T1', updatedAt: 'T2' },
          history: [{ id: 'g0', objective: '旧目标', status: 'completed', createdAt: 'T0', updatedAt: 'T1', completedAt: 'T1' }],
          updatedAt: 'T2',
        },
      },
    }), 'utf-8');
    fs.writeFileSync(entries + '/todo.json', JSON.stringify({
      version: 1,
      buckets: { c1: { items: [{ content: '干活', status: 'in_progress' }], updatedAt: 'T2' } },
    }), 'utf-8');
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null }); // 无编排面也照答
      expect(await handlers.get('goal/get')!({ agentId: 'a1', conversationId: 'c1' })).toEqual({
        goal: {
          current: { id: 'g1', objective: '完成审计', status: 'active', createdAt: 'T1', updatedAt: 'T2' },
          history: [{ id: 'g0', objective: '旧目标', status: 'completed', createdAt: 'T0', updatedAt: 'T1', completedAt: 'T1' }],
        },
      });
      expect(await handlers.get('todo/get')!({ agentId: 'a1', conversationId: 'c1' })).toEqual({
        todos: [{ content: '干活', status: 'in_progress' }],
      });
      // 别桶 / entry 缺席 = 零值（history 空表、todos 空表——不报错不拉起）
      expect(await handlers.get('goal/get')!({ agentId: 'a1', conversationId: 'other' })).toEqual({ goal: { history: [] } });
      expect(await handlers.get('todo/get')!({ agentId: 'ghost', conversationId: 'c1' })).toEqual({ todos: [] });
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('conversation/interrupt：走既有 interrupt 帧，conversationId 透传（键命中 = 会话级精确中止）；缺席不携带（全壳中止）', async () => {
    const { web, handlers } = collect();
    const { port, frames } = fakePort();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    await handlers.get('conversation/interrupt')!({ agentId: 'a1', conversationId: 'sid-1' });
    expect(frames).toEqual([{ ctrl: 'interrupt', conversationId: 'sid-1' }]);
    await handlers.get('conversation/interrupt')!({ agentId: 'a1' });
    expect(frames).toEqual([{ ctrl: 'interrupt', conversationId: 'sid-1' }, { ctrl: 'interrupt' }]);
  });
  it('控制面统一入口优先：有 control 即直连，不 ensureAgent', async () => {
    const { web, handlers } = collect();
    const calls: Array<{ agentId: string; frame: Record<string, unknown> }> = [];
    const ensured: string[] = [];
    const port: ShellAdminPort = {
      async ensureAgent(agentId: string) {
        ensured.push(agentId);
        return { control: async () => ({ ok: true }) };
      },
      async control(agentId, frame) { calls.push({ agentId, frame }); return { echo: frame.op }; },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    await handlers.get('goal/update')!({ agentId: 'a1', conversationId: 'c1', patch: { note: 'x' } });
    await handlers.get('conversation/interrupt')!({ agentId: 'a1' });
    expect(calls).toEqual([
      { agentId: 'a1', frame: { ctrl: 'admin', agentId: 'a1', op: 'goal-update', conversationId: 'c1', patch: { note: 'x' } } },
      { agentId: 'a1', frame: { ctrl: 'interrupt' } },
    ]);
    expect(ensured).toEqual([]); // 池外活壳不经拉起链（那链必被单例锁拒）
  });

  it('编排面缺席 fail-loud（bootHostWeb / orchestrate:false）', async () => {
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => null });
    // goal/get 盘直读不受编排面缺席影响（空数据根零值照答）
    expect(await handlers.get('goal/get')!({ agentId: 'a1', conversationId: 'c1' })).toEqual({ goal: { history: [] } });
    await expect(handlers.get('conversation/interrupt')!({ agentId: 'a1' })).rejects.toThrow(/编排面未就绪/);
  });

  it('jobs/list：逐壳容错（单只不应答的壳不拖垮整张面板）', async () => {
    const { web, handlers } = collect();
    const port: ShellAdminPort = {
      async ensureAgent() { return { control: async () => ({ jobs: [] }) }; },
      async control(agentId) {
        if (agentId === 'stale') throw new Error('活壳 stale 不认控制帧');
        return { jobs: [{ id: 'j-' + agentId }] };
      },
      liveShellIds: () => ['a1', 'stale', 'b2'],
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    expect(await handlers.get('jobs/list')!({})).toEqual({
      jobs: [{ id: 'j-a1', agentId: 'a1' }, { id: 'j-b2', agentId: 'b2' }],
      skipped: 1,
    });
  });
  it('interaction/reply：按活壳枚举直到命中（not-found 继续，ok 返回）', async () => {
    const { web, handlers } = collect();
    const calls: string[] = [];
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() {
        return new Map([
          ['a1', { control: async (f: Record<string, unknown>) => { calls.push('a1:' + String(f.op)); return { status: 'not-found' }; } }],
          ['b1', { control: async (f: Record<string, unknown>) => { calls.push('b1:' + String(f.op)); return { status: 'ok', answer: f.answer }; } }],
        ]);
      },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    const out = await handlers.get('interaction/reply')!({ id: 'i1', answer: { answers: ['A'] } });
    expect(out).toMatchObject({ status: 'ok' });
    expect(calls).toEqual(['a1:interaction-reply', 'b1:interaction-reply']);
  });

  it('interaction/act（cr-2119）：同 reply 的壳寻址；帧带 action / actionId / expectedRev；不落 user 出站行', async () => {
    const { web, handlers } = collect();
    const frames: Array<Record<string, unknown>> = [];
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() {
        return new Map([['a1', { control: async (f: Record<string, unknown>) => { frames.push(f); return { status: 'ok', rev: 3, interaction: { kind: 'form' } }; } }]]);
      },
    };
    const written: unknown[] = [];
    registerShellFace(web, ctx, {
      dataRoot: 'X', port: () => port,
      user: { writeOutbound: async () => { written.push(1); return 'u'; } },
    });
    const out = await handlers.get('interaction/act')!({ id: 'i1', action: { key: 'pause' }, actionId: 'k1', expectedRev: 2 });
    expect(out).toMatchObject({ status: 'ok', rev: 3 });
    expect(frames).toEqual([{ ctrl: 'admin', agentId: 'a1', op: 'interaction-act', id: 'i1', action: { key: 'pause' }, actionId: 'k1', expectedRev: 2 }]);
    expect(written).toHaveLength(0);
  });

  // ---- cr-2120 P3：面板在场回报 / 反向调工具 ----
  // 入站走 RPC（ac-web-server 只分发 rpc/call）：广播给全部活壳，帧形
  // { ctrl:'admin', op:'panel-presence', conversationId:<会话键>, types, ttlMs }；
  // 单壳失败只 warn；types 空 = 离场照播；两形参数皆认；不拉起壳。
  it('panel/presence（cr-2120）：广播 admin panel-presence 到全部活壳；单壳失败只 warn；离场照播；两形皆认；不拉起壳', async () => {
    const { web, handlers } = collect();
    const frames: Array<Record<string, unknown>> = [];
    const warns: string[] = [];
    const ensured: string[] = [];
    const port: ShellAdminPort = {
      async ensureAgent(agentId: string) { ensured.push(agentId); return { control: async () => ({}) }; },
      liveShellIds: () => ['a1', 'stale', 'b2'],
      async control(agentId, frame) {
        if (agentId === 'stale') throw new Error('活壳 stale 不认控制帧');
        frames.push(frame);
        return { ok: true };
      },
    };
    const logCtx = { get: () => undefined, logger: { warn: (m: string) => warns.push(m) } } as unknown as Context;
    registerShellFace(web, logCtx, { dataRoot: 'X', port: () => port });
    const presence = handlers.get('panel/presence')!;
    // rpc params 直给形
    expect(await presence({ key: 'alpha~user', types: [{ type: 'checklist', uses: ['read'] }, { type: 'job' }] }))
      .toEqual({ delivered: 2 });
    expect(frames).toEqual([{
      ctrl: 'admin', agentId: 'a1', op: 'panel-presence', conversationId: 'alpha~user',
      types: [{ type: 'checklist', uses: ['read'] }, { type: 'job' }], ttlMs: 150_000,
    }, {
      ctrl: 'admin', agentId: 'b2', op: 'panel-presence', conversationId: 'alpha~user',
      types: [{ type: 'checklist', uses: ['read'] }, { type: 'job' }], ttlMs: 150_000,
    }]);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('stale');
    // 契约帧形 { args: [{ key, types }, …] } 逐条保序：切会话一帧带「旧键撤场 + 新键在场」
    frames.length = 0;
    expect(await presence({ args: [{ key: 'old', types: [] }, { key: 'k2', types: [{ type: 'job' }] }] }))
      .toEqual({ delivered: 4 });
    // 壳间并行（全局序不定）、同壳条目保序
    const byShell = (id: string) => frames.filter((f) => f.agentId === id).map((f) => [f.op, f.conversationId, f.types, f.ttlMs]);
    expect(frames).toHaveLength(4);
    for (const id of ['a1', 'b2']) {
      expect(byShell(id)).toEqual([
        ['panel-presence', 'old', [], 150_000], ['panel-presence', 'k2', [{ type: 'job' }], 150_000],
      ]);
    }
    // 缺 key fail-loud；非法 types 条目被归一（非对象 / 空 type 丢弃）
    await expect(presence({ types: [{ type: 'x' }] })).rejects.toThrow(/panel\/presence/);
    await expect(presence({ args: ['junk'] })).rejects.toThrow(/panel\/presence/);
    frames.length = 0;
    await presence({ key: 'k3', types: [{ type: 'ok' }, 'junk', { type: '' }] });
    expect(frames[0]!.types).toEqual([{ type: 'ok' }]);
    expect(ensured).toEqual([]); // 在场回报不拉起壳
  });

  it('panel/presence：编排面缺席 = delivered 0（独立 web 面形态良定义降级）', async () => {
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => null });
    expect(await handlers.get('panel/presence')!({ key: 'k1', types: [{ type: 'x' }] })).toEqual({ delivered: 0 });
  });

  // 壳寻址同 interaction/act：活壳枚举 not-found 继续 → 盘上归属 ensureAgent 拉起重投；
  // 回执 ToolResult { ok, output?, error? } 原样透传（三级门控在壳侧）。
  it('panel/tool-call（cr-2120）：盘上归属定向（只投持有壳）；帧带 id / panelType / name / args（缺省 {}）/ conversationId 可选；ToolResult 透传', async () => {
    const rootDir = 'sandbox/test-face-panel-shape-' + process.pid;
    fs.mkdirSync(rootDir + '/agents/b1', { recursive: true });
    const now = Date.now();
    const rec = (id: string, kind: string) => JSON.stringify({ id, key: 'k1', kind, payload: {}, state: 'pending', createdAt: now, updatedAt: now });
    fs.writeFileSync(rootDir + '/agents/b1/interactions.jsonl', rec('p1', 'panel:checklist') + '\n' + rec('p2', 'panel:job') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      const frames: Array<Record<string, unknown>> = [];
      const port: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        liveShellIds: () => ['a1', 'b1'], // a1 序在前：枚举形态下会被错投
        async control(agentId, f) {
          frames.push(f);
          // 只有持有壳 b1 会收到帧；a1 若被投中说明退回了枚举
          return agentId === 'b1'
            ? (f.id === 'p1' ? { ok: false, error: 'L3：机制载体不开直调' } : { ok: true, output: { rows: [] } })
            : { ok: true, output: { via: agentId } };
        },
      };
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const toolCall = handlers.get('panel/tool-call')!;
      expect(await toolCall({ interactionId: 'p1', panelType: 'checklist', name: 'write' }))
        .toEqual({ ok: false, error: 'L3：机制载体不开直调' });
      expect(frames).toEqual([
        { ctrl: 'admin', agentId: 'b1', op: 'panel-call', id: 'p1', panelType: 'checklist', name: 'write', args: {} },
      ]);
      // args / conversationId 在场即透传；成功 ToolResult 原样回
      frames.length = 0;
      expect(await toolCall({ interactionId: 'p2', panelType: 'job', name: 'list', args: { agentId: 'a1' }, conversationId: 'sid-1' }))
        .toEqual({ ok: true, output: { rows: [] } });
      expect(frames).toEqual([
        { ctrl: 'admin', agentId: 'b1', op: 'panel-call', id: 'p2', panelType: 'job', name: 'list', args: { agentId: 'a1' }, conversationId: 'sid-1' },
      ]);
      // 缺参 / args 非对象 fail-loud（不发帧）；盘上无归属 = not-found（不枚举、不发帧）
      frames.length = 0;
      await expect(toolCall({ panelType: 'x', name: 'y' })).rejects.toThrow(/interactionId/);
      await expect(toolCall({ interactionId: 'p2', panelType: 'job', name: 'list', args: ['not', 'object'] })).rejects.toThrow(/args/);
      expect(await toolCall({ interactionId: 'ghost', panelType: 'job', name: 'list' })).toEqual({ status: 'not-found' });
      expect(frames).toHaveLength(0);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 归属优先：壳侧 panel-call 不核交互归属（直接 tools.execute，回执恒非
  // not-found）——活壳枚举会落到 agentId 序首个活壳而非持有壳。盘上定位先行：
  // 持有壳在跑只投它；不在则拉起重投；盘上无归属才退回枚举；两者皆无 fail-loud。
  it('panel/tool-call：盘上归属优先定向（持有壳直投 / 不在拉起重投）；无归属不枚举直接 not-found', async () => {
    const rootDir = 'sandbox/test-face-panel-' + process.pid;
    fs.mkdirSync(rootDir + '/agents/a1', { recursive: true });
    const now = Date.now();
    fs.writeFileSync(
      rootDir + '/agents/a1/interactions.jsonl',
      JSON.stringify({ id: 'p1', key: 'k1', kind: 'panel:checklist', payload: {}, state: 'pending', createdAt: now, updatedAt: now }) + '\n',
      'utf-8',
    );
    try {
      const { web, handlers } = collect();
      const ensured: string[] = [];
      const frames: Array<Record<string, unknown>> = [];
      let live: string[] = ['a0', 'a1']; // a0 序在前：枚举形态下会被错投
      const port: ShellAdminPort = {
        async ensureAgent(agentId: string) {
          ensured.push(agentId);
          return { control: async (frame: Record<string, unknown>) => { frames.push(frame); return { ok: true, output: { via: 'spawn' } }; } };
        },
        liveShellIds: () => live,
        async control(agentId, frame) {
          frames.push(frame);
          return agentId === 'a1' ? { ok: true, output: { via: 'live' } } : { ok: true, output: { via: agentId } };
        },
      };
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const toolCall = handlers.get('panel/tool-call')!;
      const p1Frame = { ctrl: 'admin', agentId: 'a1', op: 'panel-call', id: 'p1', panelType: 'checklist', name: 'read', args: {} };
      // ① 持有壳在跑：只投 a1（a0 不收），不拉起
      expect(await toolCall({ interactionId: 'p1', panelType: 'checklist', name: 'read' })).toEqual({ ok: true, output: { via: 'live' } });
      expect(frames).toEqual([p1Frame]);
      expect(ensured).toEqual([]);
      // ② 持有壳不在：ensureAgent 拉起后重投（不经 a0）
      live = ['a0'];
      expect(await toolCall({ interactionId: 'p1', panelType: 'checklist', name: 'read' })).toEqual({ ok: true, output: { via: 'spawn' } });
      expect(ensured).toEqual(['a1']);
      expect(frames).toEqual([p1Frame, p1Frame]);
      // ③ 盘上无归属：不枚举、直接 not-found（伪造 id 不落任何活壳——上一代壳对未知
      //    op 的兜底回执会被当命中；open 是 write-ahead，可操作的卡必已落盘）
      live = ['a0', 'a1'];
      expect(await toolCall({ interactionId: 'ghost', panelType: 'checklist', name: 'read' })).toEqual({ status: 'not-found' });
      expect(frames).toHaveLength(2);
      // ④ 无归属且无活壳 / 编排面缺席：同样 not-found（不拉起、不 fail-loud——这是
      //    组件面的「没有这张卡」，不是故障）
      live = [];
      expect(await toolCall({ interactionId: 'ghost', panelType: 'checklist', name: 'read' })).toEqual({ status: 'not-found' });
      expect(ensured).toEqual(['a1']);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // ask 作答落 user 域出站行（IM 视图 = user 账本——作答是用户的发言）。
  // 正文 = owning 包 answerLines 单源。
  it('interaction/reply：ask_questions ok → user 桩 writeOutbound（requestId=ask-<id>）；其他 kind / duplicate 不落', async () => {
    const { web, handlers } = collect();
    const record = (kind: string, status: string) => ({
      status,
      interaction: { id: 'i1', key: 'alpha~user', kind, state: 'answered', payload: { questions: [{ question: '继续？', options: ['是', '否'] }] }, answer: { answers: ['是'] } },
    });
    let reply: unknown = record('ask_questions', 'ok');
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() { return new Map([['a1', { control: async () => reply }]]); },
    };
    const written: Array<{ uuid: string; text: string; requestId?: string; payload?: unknown }> = [];
    registerShellFace(web, ctx, {
      dataRoot: 'X', port: () => port,
      user: { writeOutbound: async (uuid, text, options) => { written.push({ uuid, text, ...options }); return options?.requestId ?? 'u'; } },
    });
    await handlers.get('interaction/reply')!({ id: 'i1', answer: { answers: ['是'] } });
    // 行载荷 = 问答 Q/A + 关联键（owning 包 answerPayload 单源——前端 QA 气泡数据面）
    expect(written).toEqual([{ uuid: 'alpha~user', text: '- 「继续？」: 是', requestId: 'ask-i1', payload: { interactionId: 'i1', questions: [{ question: '继续？', options: ['是', '否'] }], answers: ['是'], outcome: 'answered' } }]);
    reply = record('approval', 'ok');
    await handlers.get('interaction/reply')!({ id: 'i1', answer: true });
    reply = record('ask_questions', 'duplicate');
    await handlers.get('interaction/reply')!({ id: 'i1', answer: { answers: ['否'] } });
    expect(written).toHaveLength(1);
  });

  // 读面盘聚合——per-agent 域文件（agents/<id>/ + children 嵌套域）全量聚合，
  // 壳不在场照样可读。
  it('interaction/list：盘聚合（agents 域 + children 域），filter 白名单窄化；坏域跳过不殃及', async () => {
    const rootDir = 'sandbox/test-face-inter-' + process.pid;
    const mk = (dir: string, rows: Array<Record<string, unknown>>) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(dir + '/interactions.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    };
    const now = Date.now();
    mk(rootDir + '/agents/a1', [
      { id: 'i1', key: 'k1', kind: 'ask_questions', payload: {}, state: 'pending', createdAt: now, updatedAt: now },
      { id: 'i2', key: 'k2', kind: 'ask_questions', payload: {}, state: 'answered', answer: ['A'], createdAt: now - 1, updatedAt: now },
    ]);
    mk(rootDir + '/agents/p1/children/kid1', [
      { id: 'i3', key: 'k3', kind: 'ask_questions', payload: {}, state: 'pending', createdAt: now - 2, updatedAt: now },
    ]);
    // 损坏域（非法 JSON 行）——其余域照答
    fs.mkdirSync(rootDir + '/agents/bad', { recursive: true });
    fs.writeFileSync(rootDir + '/agents/bad/interactions.jsonl', '{torn line', 'utf-8');
    try {
      const { web, handlers } = collect();
      const port: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        handles: () => new Map(),
      };
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const all = await handlers.get('interaction/list')!({}) as { interactions: Array<{ id: string }> };
      expect(all.interactions.map((i) => i.id).sort()).toEqual(['i1', 'i2', 'i3']);
      const pending = await handlers.get('interaction/list')!({ state: 'pending', nonsense: 1 }) as { interactions: Array<{ id: string }> };
      expect(pending.interactions.map((i) => i.id).sort()).toEqual(['i1', 'i3']);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('interaction/reply：无活壳 fail-loud', async () => {
    const { web, handlers } = collect();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => ({ async ensureAgent() { throw new Error('x'); }, handles: () => new Map() }) });
    await expect(handlers.get('interaction/reply')!({ id: 'i1', answer: null })).rejects.toThrow(/未找到待答条目/);
  });

  // 重启后壳不在场（按需拉起是常态）——盘上定位持有 Agent 并拉起后重投，
  // 回复自身即唤醒面（否则用户得先发一条新消息让壳起来，同一回复才成功）。
  it('interaction/reply：无活壳 → 盘上定位持有 Agent 拉起后重投', async () => {
    const rootDir = 'sandbox/test-face-reply-' + process.pid;
    fs.mkdirSync(rootDir + '/agents/a1', { recursive: true });
    const now = Date.now();
    fs.writeFileSync(
      rootDir + '/agents/a1/interactions.jsonl',
      JSON.stringify({ id: 'i1', key: 'k1', kind: 'ask_questions', payload: {}, state: 'pending', createdAt: now, updatedAt: now }) + '\n',
      'utf-8',
    );
    try {
      const { web, handlers } = collect();
      const ensured: string[] = [];
      const frames: Array<Record<string, unknown>> = [];
      const port: ShellAdminPort = {
        async ensureAgent(agentId: string) {
          ensured.push(agentId);
          return { control: async (frame: Record<string, unknown>) => { frames.push(frame); return { status: 'ok', answer: frame.answer }; } };
        },
        handles: () => new Map(),
      };
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const out = await handlers.get('interaction/reply')!({ id: 'i1', answer: { answers: ['A'] } });
      expect(out).toMatchObject({ status: 'ok' });
      expect(ensured).toEqual(['a1']);
      expect(frames).toEqual([{ ctrl: 'admin', agentId: 'a1', op: 'interaction-reply', id: 'i1', answer: { answers: ['A'] } }]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('interaction/reply：拉起失败 fail-loud 带归属', async () => {
    const rootDir = 'sandbox/test-face-reply-fail-' + process.pid;
    fs.mkdirSync(rootDir + '/agents/a1', { recursive: true });
    const now = Date.now();
    fs.writeFileSync(
      rootDir + '/agents/a1/interactions.jsonl',
      JSON.stringify({ id: 'i9', key: 'k1', kind: 'ask_questions', payload: {}, state: 'pending', createdAt: now, updatedAt: now }) + '\n',
      'utf-8',
    );
    try {
      const { web, handlers } = collect();
      const port: ShellAdminPort = {
        async ensureAgent() { throw new Error('拉起退避中'); },
        handles: () => new Map(),
      };
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      await expect(handlers.get('interaction/reply')!({ id: 'i9', answer: null })).rejects.toThrow(/拉起失败.*a1.*退避/);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('jobs/list 汇总活壳（附 agentId）+ jobs/kill 命中所在壳', async () => {
    const { web, handlers } = collect();
    const killed: string[] = [];
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() {
        return new Map([
          ['a1', { control: async (f: Record<string, unknown>) => {
            if (f.op === 'jobs-list') return { jobs: [{ id: 'j1' }] };
            if (f.id === 'j1') return { outcome: 'cancellation-requested' };
            throw new Error('no such job');
          } }],
          ['b1', { control: async (f: Record<string, unknown>) => { if (f.op === 'jobs-kill') { killed.push('b1'); throw new Error('no such job'); } return { jobs: [{ id: 'j2' }] }; } }],
        ]);
      },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    const list = await handlers.get('jobs/list')!({}) as { jobs: Array<{ id: string; agentId: string }> };
    expect(list.jobs).toEqual([{ id: 'j1', agentId: 'a1' }, { id: 'j2', agentId: 'b1' }]);
    const kill = await handlers.get('jobs/kill')!({ id: 'j1' });
    expect(kill).toMatchObject({ outcome: 'cancellation-requested' });
    await expect(handlers.get('jobs/kill')!({ id: 'zzz' })).rejects.toThrow(/未找到该后台任务/);
  });

  it('session/archive：按 agentId 拉起壳后发归档帧', async () => {
    const { web, handlers } = collect();
    const { port, frames, ensured } = fakePort();
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    await handlers.get('session/archive')!({ agentId: 'a1', conversationId: 'c1' });
    expect(ensured).toEqual(['a1']);
    expect(frames[0]).toMatchObject({ ctrl: 'admin', op: 'session-archive', conversationId: 'c1' });
  });

  it('subagents/history 读子壳账本（children 嵌套域）；stop 按父壳拉起并发帧', async () => {
    const rootDir = 'sandbox/test-sub-face-' + process.pid;
    const childDir = rootDir + '/agents/parent1/children/kid1';
    fs.mkdirSync(childDir + '/sessions/c1', { recursive: true });
    fs.writeFileSync(childDir + '/sessions/c1/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 1, participants: ['kid1', 'parent1'] }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '干活', timestamp: Date.parse('2026-11-09T10:00:00.000Z') }),
      JSON.stringify({ role: 'agent', agent_id: 'kid1', content: '收到', timestamp: Date.parse('2026-11-09T10:00:01.000Z') }),
    ].join('\n') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      const { port, frames } = fakePort();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const history = await handlers.get('subagents/history')!({ id: 'kid1' }) as { records: Array<{ role: string; content: string }>; total: number };
      expect(history.total).toBe(2);
      // fold 单源：子会话无 user 域——父行同为 assistant + agent_id
      //（下游 toHistoryMessages/buildTurns 按 agent_id 分组，渲染不变）
      expect(history.records).toEqual([
        { role: 'assistant', agent_id: 'parent1', content: '干活', timestamp: Date.parse('2026-11-09T10:00:00.000Z') },
        { role: 'assistant', agent_id: 'kid1', content: '收到', timestamp: Date.parse('2026-11-09T10:00:01.000Z') },
      ]);
      await handlers.get('subagents/stop')!({ id: 'kid1' });
      expect(frames).toEqual([{ ctrl: 'admin', agentId: 'parent1', op: 'subagents-stop', id: 'kid1' }]);
      expect(() => handlers.get('subagents/history')!({ id: 'ghost' })).toThrow(/不存在/);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 任务会话（meta/sessions origin=agent:*）三面接入：list / history / stop
  it('任务会话：list 聚合 kind=task / history 按服务方域读 / stop 走服务方壳 interrupt', async () => {
    const rootDir = 'sandbox/test-sub-task-' + process.pid;
    const SID = '0198b2c1-7a2e-7d1e-9f0a-c9e00000abcd';
    // 服务方 beta 域：sessions/<uuid>/messages.jsonl
    const servedDir = rootDir + '/agents/beta/sessions/' + SID;
    fs.mkdirSync(servedDir, { recursive: true });
    fs.writeFileSync(servedDir + '/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 2, participants: ['alpha', 'beta'] }),
      JSON.stringify({ role: 'agent', agent_id: 'alpha', content: '派活', timestamp: Date.parse('2026-11-09T10:00:00.000Z') }),
      JSON.stringify({ role: 'agent', agent_id: 'beta', content: '收到', timestamp: Date.parse('2026-11-09T10:00:01.000Z') }),
    ].join('\n') + '\n', 'utf-8');
    fs.mkdirSync(rootDir + '/meta/sessions', { recursive: true });
    fs.writeFileSync(rootDir + '/meta/sessions/' + SID + '.json', JSON.stringify({
      id: SID, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'],
      title: '查证任务', status: 'active',
      createdAt: new Date(Date.now() - 60_000).toISOString(), updatedAt: new Date().toISOString(),
    }), 'utf-8');
    try {
      const { web, handlers } = collect();
      const { port, frames } = fakePort();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      // ① list 聚合：kind=task + agentId/participants
      const list = await handlers.get('subagents/list')!({ include_deleted: true }) as { subs: Array<Record<string, unknown>> };
      const task = list.subs.find((s) => s.id === SID);
      expect(task).toMatchObject({ kind: 'task', parentId: 'alpha', agentId: 'beta' });
      expect(task!.participants).toEqual(['alpha', 'beta']);
      // ② history 按服务方域读（不进 children）
      const history = await handlers.get('subagents/history')!({ id: SID }) as { records: Array<{ role: string; content: string }>; total: number };
      expect(history.total).toBe(2);
      expect(history.records).toEqual([
        { role: 'assistant', agent_id: 'alpha', content: '派活', timestamp: Date.parse('2026-11-09T10:00:00.000Z') },
        { role: 'assistant', agent_id: 'beta', content: '收到', timestamp: Date.parse('2026-11-09T10:00:01.000Z') },
      ]);
      // ③ stop = 服务方壳按会话键 interrupt
      await handlers.get('subagents/stop')!({ id: SID });
      expect(frames).toEqual([{ ctrl: 'interrupt', conversationId: SID }]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 子 Agent 持久化清单——跨父盘读聚合（children 树 + 会话账本统计）
  it('subagents/list：跨父盘读聚合（runs/task 统计 + query 过滤 + limit 截断）；无 children = 空清单', async () => {
    const rootDir = 'sandbox/test-sub-list-' + process.pid;
    const childDir = rootDir + '/agents/parent1/children/kid1';
    fs.mkdirSync(childDir + '/sessions/s1', { recursive: true });
    writeAgentPatchV3At(childDir, [], {}); fs.writeFileSync(childDir + '/agent.json', JSON.stringify({ name: '调研员' }));
    fs.writeFileSync(childDir + '/sessions/s1/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 1 }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '去查证 X' }),
      JSON.stringify({ role: 'agent', agent_id: 'kid1', content: '收到', run: 'run-1' }),
    ].join('\n') + '\n', 'utf-8');
    // 第二父：物化但未开跑（无 sessions）
    fs.mkdirSync(rootDir + '/agents/parent2/children/kid2', { recursive: true });
    writeAgentPatchV3At(rootDir + '/agents/parent2/children/kid2', [], {});
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const all = await handlers.get('subagents/list')!({ include_deleted: true }) as {
        activeCount: number; total: number;
        subs: Array<{ id: string; parentId: string; name: string; task: string; runs: number; displayStatus: string; deleted: boolean }>;
      };
      expect(all.total).toBe(2);
      const kid1 = all.subs.find((s) => s.id === 'kid1')!;
      expect(kid1).toMatchObject({ parentId: 'parent1', name: '调研员', task: '去查证 X', runs: 1, displayStatus: 'done', deleted: false });
      expect(all.subs.find((s) => s.id === 'kid2')!).toMatchObject({ parentId: 'parent2', name: '', runs: 0, displayStatus: 'idle' });
      // query 过滤 + limit 截断
      const q = await handlers.get('subagents/list')!({ query: 'kid1' }) as { total: number; subs: unknown[] };
      expect(q.subs).toHaveLength(1);
      const lim = await handlers.get('subagents/list')!({ limit: 1 }) as { total: number; subs: unknown[] };
      expect(lim.subs).toHaveLength(1);
      // 无 children 树的数据根 = 空清单（非错误）
      const { web: web2, handlers: h2 } = collect();
      registerShellFace(web2, ctx, { dataRoot: rootDir + '/nonexistent', port: () => null });
      expect(await h2.get('subagents/list')!({})).toMatchObject({ total: 0, subs: [] });
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 子物化只写 agent.json（档案）、不写 config.json——list 面必须读 agent.json，
  // 否则读不到 name 即 continue，新物化子整条被静默丢弃（前端新建子不可见）。
  it('subagents/list 新物化读面：agent.json（无 config.json）子照常列出，name 正确', async () => {
    const rootDir = 'sandbox/test-sub-v2-' + process.pid;
    const childDir = rootDir + '/agents/parent1/children/kid9';
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(childDir + '/agent.json', JSON.stringify({ name: '新式子' }), 'utf-8');
    const oldChild = rootDir + '/agents/parent1/children/kid8';
    fs.mkdirSync(oldChild, { recursive: true });
    writeAgentPatchV3At(oldChild, [], {}); fs.writeFileSync(oldChild + '/agent.json', JSON.stringify({ name: '存量子' }));
    // 两者都缺席档案（无 agent.json 也无 config.json）——条目保留、name 空串
    const bare = rootDir + '/agents/parent1/children/kid7';
    fs.mkdirSync(bare, { recursive: true });
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const out = await handlers.get('subagents/list')!({ include_deleted: true }) as {
        total: number; subs: Array<{ id: string; name: string }>;
      };
      expect(out.total).toBe(3);
      expect(out.subs.find((s) => s.id === 'kid9')!).toMatchObject({ name: '新式子' });
      expect(out.subs.find((s) => s.id === 'kid8')!).toMatchObject({ name: '存量子' });
      expect(out.subs.find((s) => s.id === 'kid7')!).toMatchObject({ name: '' });
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 会话头子Agent chip——subagents/list 按发起会话键过滤（服务端、截断前）
  // + 同壳任务（delegations 域，默认 spawn 形态）纳入清单 + 三类行各带发起键
  //（铸子 origin.json / 同壳 session.json replyConversation / meta originConversation）
  // + history/stop 识别同壳任务（父壳 = delegations 持有者）
  it('subagents/list：conversation 过滤 + 同壳任务行 + 发起会话键三源；history/stop 识别同壳任务', async () => {
    const rootDir = 'sandbox/test-sub-conv-' + process.pid;
    const SID = '0198b2c1-7a2e-7d1e-9f0a-c9e00000aaaa';
    const OTHER = '0198b2c1-7a2e-7d1e-9f0a-c9e00000bbbb';
    const TID = '0198b2c1-7a2e-7d1e-9f0a-c9e00000cccc';
    // 铸子：origin.json 带发起键
    const childDir = rootDir + '/agents/parent1/children/kid1';
    fs.mkdirSync(childDir + '/sessions/s1', { recursive: true });
    fs.writeFileSync(childDir + '/agent.json', JSON.stringify({ name: '调研员' }), 'utf-8');
    fs.writeFileSync(childDir + '/origin.json', JSON.stringify({ originConversation: 'user~parent1' }), 'utf-8');
    fs.writeFileSync(childDir + '/sessions/s1/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 1 }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '去查证 X' }),
      JSON.stringify({ role: 'agent', agent_id: 'kid1', content: '收到', run: 'run-1' }),
    ].join('\n') + '\n', 'utf-8');
    // 同壳任务 ×2：一个归属 user~parent1、一个归属别的会话（无 children / 无 meta）
    const task = (uuid: string, origin: string, name: string) => {
      const sess = rootDir + '/agents/parent1/sessions/' + uuid;
      fs.mkdirSync(rootDir + '/agents/parent1/delegations/' + uuid, { recursive: true });
      fs.mkdirSync(sess, { recursive: true });
      fs.writeFileSync(sess + '/session.json', JSON.stringify({ origin: 'subagent', replyConversation: origin, name }), 'utf-8');
      fs.writeFileSync(sess + '/messages.jsonl', [
        JSON.stringify({ type: 'session-header', version: 2, participants: ['parent1', 'parent1'] }),
        JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '调研 Y' }),
        JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '[子执行 调研 Y]', run: 'run-9' }),
      ].join('\n') + '\n', 'utf-8');
    };
    task(SID, 'user~parent1', '调研员');
    task(OTHER, 'sid-other', '别的会话的');
    // meta 任务会话（target 形态）带 originConversation
    fs.mkdirSync(rootDir + '/meta/sessions', { recursive: true });
    fs.writeFileSync(rootDir + '/meta/sessions/' + TID + '.json', JSON.stringify({
      id: TID, agentId: 'beta', origin: 'agent:parent1', originConversation: 'user~parent1', participants: ['parent1', 'beta'], title: '查证任务',
      status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }), 'utf-8');
    try {
      const { web, handlers } = collect();
      const { port, frames } = fakePort();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const all = await handlers.get('subagents/list')!({}) as { total: number; subs: Array<Record<string, unknown>> };
      expect(all.total).toBe(4); // 铸子 + 同壳 ×2 + meta 任务
      expect(all.subs.find((s) => s.id === SID)).toMatchObject({
        kind: 'task', parentId: 'parent1', name: '调研员', task: '调研 Y', runs: 1, displayStatus: 'done', originConversation: 'user~parent1',
      });
      expect(all.subs.find((s) => s.id === 'kid1')).toMatchObject({ kind: 'child', originConversation: 'user~parent1' });
      expect(all.subs.find((s) => s.id === TID)).toMatchObject({ kind: 'task', agentId: 'beta', originConversation: 'user~parent1' });
      // 会话过滤在截断前；total = 过滤后计数（chip 以它为该会话子 Agent 总数）
      const scoped = await handlers.get('subagents/list')!({ conversation: 'user~parent1' }) as { total: number; activeCount: number; subs: Array<{ id: string }> };
      expect(scoped.subs.map((s) => s.id).sort()).toEqual([SID, TID, 'kid1'].sort());
      expect(scoped.total).toBe(3);
      expect(scoped.activeCount).toBe(0);
      const other = await handlers.get('subagents/list')!({ conversation: 'sid-other' }) as { total: number; subs: Array<{ id: string }> };
      expect(other.subs.map((s) => s.id)).toEqual([OTHER]);
      expect(other.total).toBe(1);
      // history：同壳任务按父壳域读账本（无 meta、无 children 也可读）
      const history = await handlers.get('subagents/history')!({ id: SID }) as { records: Array<{ content: string }>; total: number };
      expect(history.total).toBeGreaterThan(0);
      expect(history.records.some((r) => r.content.includes('调研 Y'))).toBe(true);
      // stop：同壳任务 = 父壳 interrupt（与 meta 任务同路）
      await handlers.get('subagents/stop')!({ id: SID });
      expect(frames).toEqual([{ ctrl: 'interrupt', conversationId: SID }]);
      // 未知 id 仍 fail-loud
      expect(() => handlers.get('subagents/history')!({ id: 'ghost' })).toThrow(/不存在/);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 账本派生缓存——task/runs 按 messages.jsonl (size, mtime) 指纹、name 按档案
  // mtime 驻留；账本追加 / 档案改名后下一次 list 必须反映新值（指纹失配重读），
  // 不得吐陈旧派生值。
  it('subagents/list 派生缓存：账本追加与档案改名后下一次 list 反映新值', async () => {
    const rootDir = 'sandbox/test-sub-cache-' + process.pid;
    const childDir = rootDir + '/agents/parent1/children/kid1';
    fs.mkdirSync(childDir + '/sessions/s1', { recursive: true });
    const profile = childDir + '/agent.json';
    fs.writeFileSync(profile, JSON.stringify({ name: '调研员' }), 'utf-8');
    const ledger = childDir + '/sessions/s1/messages.jsonl';
    fs.writeFileSync(ledger, [
      JSON.stringify({ type: 'session-header', version: 1 }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '去查证 X' }),
    ].join('\n') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const list = async () => (await handlers.get('subagents/list')!({}) as { subs: Array<{ name: string; task: string; runs: number; displayStatus: string }> }).subs[0]!;
      expect(await list()).toMatchObject({ name: '调研员', task: '去查证 X', runs: 0, displayStatus: 'idle' });
      // 账本追加（size 失配 → 重读）：子自己带 run 的行 → runs / displayStatus
      fs.appendFileSync(ledger, JSON.stringify({ role: 'agent', agent_id: 'kid1', content: '收到', run: 'run-1' }) + '\n', 'utf-8');
      // 档案改名（mtime 失配 → 重读；显式拨 mtime 避免同毫秒写入撞指纹）
      fs.writeFileSync(profile, JSON.stringify({ name: '改名了' }), 'utf-8');
      fs.utimesSync(profile, new Date(), new Date(Date.now() + 2000));
      expect(await list()).toMatchObject({ name: '改名了', task: '去查证 X', runs: 1, displayStatus: 'done' });
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 任务会话 meta 派生缓存——meta/sessions 每文件 (size, mtime) 指纹，正负结果
  // 都缓存（「是否 agent: 发起」也要读完整个文件）；title 改写 / 用户会话改登记
  // 为任务后下一次 list 必须反映（指纹失配重读），不得吐陈旧值。
  it('subagents/list 任务会话 meta 派生缓存：title 改写与 origin 登记变更后下一次 list 反映', async () => {
    const rootDir = 'sandbox/test-sub-metacache-' + process.pid;
    const metaDir = rootDir + '/meta/sessions';
    fs.mkdirSync(metaDir, { recursive: true });
    const A = '0198b2c1-7a2e-7d1e-9f0a-c9e00000000a';
    const B = '0198b2c1-7a2e-7d1e-9f0a-c9e00000000b';
    const metaA = metaDir + '/' + A + '.json';
    const metaB = metaDir + '/' + B + '.json';
    const at = new Date(Date.now() - 60_000);
    const write = (file: string, body: Record<string, unknown>): void => {
      fs.writeFileSync(file, JSON.stringify({ status: 'active', createdAt: at.toISOString(), updatedAt: at.toISOString(), ...body }), 'utf-8');
      fs.utimesSync(file, at, new Date(at.getTime() + 2000 * Math.random())); // 显式拨 mtime：同毫秒写入撞指纹的防线
    };
    write(metaA, { id: A, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'], title: '初稿' });
    write(metaB, { id: B, agentId: 'beta', origin: 'user', participants: ['user', 'beta'], title: '用户会话' });
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const list = async () => (await handlers.get('subagents/list')!({}) as { subs: Array<Record<string, unknown>> }).subs;
      expect((await list()).map((s) => [s.id, s.task])).toEqual([[A, '初稿']]); // B 非 agent: 发起——不入清单
      write(metaA, { id: A, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'], title: '改题' });
      write(metaB, { id: B, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'], title: '转任务' });
      const rows = await list();
      expect(rows.find((s) => s.id === A)).toMatchObject({ kind: 'task', task: '改题', name: '改题' });
      expect(rows.find((s) => s.id === B)).toMatchObject({ kind: 'task', parentId: 'alpha' }); // 负结果随指纹失效
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // busy/exited 是父壳进程内态，盘读不可见——subagents/list 叠加活壳
  // subagents-list 回执（只问在跑的壳；壳答错 = 盘读值兜底）。
  it('subagents/list 活壳态叠加：busy → running（activeCount 口径同步）；壳死兜底盘读值', async () => {
    const rootDir = 'sandbox/test-sub-live-' + process.pid;
    const childDir = rootDir + '/agents/parent1/children/kid1';
    fs.mkdirSync(childDir + '/sessions/s1', { recursive: true });
    writeAgentPatchV3At(childDir, [], {}); fs.writeFileSync(childDir + '/agent.json', JSON.stringify({ name: '调研员' }));
    fs.writeFileSync(childDir + '/sessions/s1/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 1 }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '去查证 X' }),
    ].join('\n') + '\n', 'utf-8');
    try {
      const port: ShellAdminPort = {
        async ensureAgent() { throw new Error('不该拉起壳'); },
        handles() {
          return new Map([
            ['parent1', { control: async (f: Record<string, unknown>) => {
              if (f.op === 'subagents-list') return { agents: [{ childId: 'kid1', status: 'ready', pid: 1, busy: true }] };
              throw new Error('未知 op');
            } }],
            ['dead-shell', { control: async () => { throw new Error('壳已死'); } }],
          ]);
        },
      };
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => port });
      const out = await handlers.get('subagents/list')!({}) as { activeCount: number; subs: Array<{ displayStatus: string }> };
      expect(out.activeCount).toBe(1); // 运行中不算空闲
      expect(out.subs.find(() => true)!.displayStatus).toBe('running');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 在途 run 内容只住 journal/partials.jsonl（收束才物化进账本）——
  // subagents/history 按 run 键投影 journal 步行，运行中点开子会话可见过程。
  it('subagents/history journal 活投影：在途 run 步行投出（steps + partial）；未知 id fail-loud', async () => {
    const rootDir = 'sandbox/test-sub-hist-' + process.pid;
    const sessDir = rootDir + '/agents/parent1/children/kid1/sessions/c1';
    fs.mkdirSync(sessDir + '/journal', { recursive: true });
    writeAgentPatchV3At(rootDir + '/agents/parent1/children/kid1', [], {});
    fs.writeFileSync(sessDir + '/messages.jsonl', [
      JSON.stringify({ type: 'session-header', version: 1, participants: ['kid1', 'parent1'] }),
      JSON.stringify({ role: 'agent', agent_id: 'parent1', content: '干活', message_id: 't1', timestamp: Date.parse('2026-02-08T10:00:00Z') }),
    ].join('\n') + '\n', 'utf-8');
    fs.writeFileSync(sessDir + '/journal/partials.jsonl', [
      // ts 用真实 epoch（history 按时间全序，fake epoch 会漂移位次）
      JSON.stringify({ type: 'journal-step', run: 'run-9', step: 1, content: '先查证路径', ts: Date.parse('2026-02-08T10:00:01Z') }),
      JSON.stringify({ type: 'journal-step', run: 'run-9', step: 2, content: '再读源码', ts: Date.parse('2026-02-08T10:00:02Z') }),
    ].join('\n') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const out = await handlers.get('subagents/history')!({ id: 'kid1' }) as {
        total: number;
        records: Array<{ role: string; content: string; run?: string; partial?: boolean; steps?: Array<{ content: string }> }>;
      };
      expect(out.total).toBe(2); // 任务行 + 在途 run 投影行
      expect(out.records[0]).toMatchObject({ role: 'assistant', agent_id: 'parent1', content: '干活' }); // 子会话无 user 域
      const inFlight = out.records[1]!;
      expect(inFlight).toMatchObject({ role: 'assistant', run: 'run-9', content: '', partial: true });
      expect(inFlight.steps?.map((s) => s.content)).toEqual(['先查证路径', '再读源码']);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  // 子 Agent 会话视角的 run_code 编排可见性——段行物化剥离 subcall 卡 +
  // subcalls.jsonl 档案分流后，读面必须联查注入复原平铺（漏同步任一调用点
  // = 回放看不到 run_code 编排）。
  it('subagents/history 子域 run_code 编排：subcalls.jsonl 联查平铺复原', async () => {
    const rootDir = 'sandbox/test-sub-subcall-' + process.pid;
    const sessDir = rootDir + '/agents/parent1/children/kid1/sessions/parent1~kid1';
    fs.mkdirSync(sessDir + '/journal', { recursive: true });
    writeAgentPatchV3At(rootDir + '/agents/parent1/children/kid1', [], {});
    const header = { type: 'session-header', version: 1, participants: ['kid1', 'parent1'] };
    const taskRow = { role: 'agent', agent_id: 'parent1', content: '调研任务', requestId: 't1' };
    const finalRow = { role: 'agent', content: '终稿', agent_id: 'kid1', run: 'run-1', requestId: 'reply-t1', message_id: 'm1', timestamp: new Date().toISOString(), seq: 3 };
    const hostCard = { id: 'call-h1', name: 'run_code', arguments: 'stub', result: { ok: true } };
    const segRow = { role: 'agent', content: '', agent_id: 'kid1', run: 'run-1', source: 'segment', message_id: 'seg-run-1-0', timestamp: new Date().toISOString(), seq: 2, steps: [{ content: '', toolCalls: [hostCard] }] };
    fs.writeFileSync(sessDir + '/messages.jsonl', [header, taskRow, finalRow, segRow].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const sub1 = { type: 'journal-tool-result', run: 'run-1', toolCallId: 'call-h1#1', subcall: true, name: 'read', arguments: '{}', result: { ok: true, output: { path: 'a.ts' } }, seq: 1 };
    const sub2 = { type: 'journal-tool-result', run: 'run-1', toolCallId: 'call-h1#2', subcall: true, name: 'grep', arguments: '{}', result: { ok: true, output: { total: 3 } }, seq: 2 };
    fs.writeFileSync(sessDir + '/subcalls.jsonl', [sub1, sub2].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    try {
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => null });
      const historyRpc = handlers.get('subagents/history');
      const out = historyRpc !== undefined ? await historyRpc({ id: 'kid1' }) : null;
      expect(out).not.toBeNull();
      const records = (out as { records: Array<{ run?: string; steps?: Array<{ toolCalls?: Array<{ name: string; subcall?: boolean }> }> }> }).records;
      const settled = records.find((r) => r.run === 'run-1' && r.steps !== undefined);
      expect(settled).toBeDefined();
      const flat = settled?.steps?.[0]?.toolCalls ?? [];
      expect(flat.map((tc) => [tc.name, tc.subcall ?? false])).toEqual([
        ['run_code', false],
        ['read', true],
        ['grep', true],
      ]);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
  it('runs/interrupt：按会话键命中活壳在途 run（interrupt 帧）；未命中 = aborted 0', async () => {
    const { web, handlers } = collect();
    const frames: Array<Record<string, unknown>> = [];
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() {
        return new Map([
          ['a1', { control: async (f: Record<string, unknown>) => { frames.push(f); return f.op === 'run-state' ? { busy: true, conversationId: 'c1' } : { interrupted: true }; } }],
          ['b1', { control: async (f: Record<string, unknown>) => { frames.push(f); return { busy: false, conversationId: null }; } }],
        ]);
      },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    const out = await handlers.get('runs/interrupt')!({ conversationId: 'c1' });
    expect(out).toEqual({ aborted: 1 });
    expect(frames).toEqual([
      { ctrl: 'admin', agentId: 'a1', op: 'run-state' },
      { ctrl: 'interrupt', conversationId: 'c1' }, // 多 run 壳按会话键中止
      { ctrl: 'admin', agentId: 'b1', op: 'run-state' },
    ]);
    expect(await handlers.get('runs/interrupt')!({ conversationId: 'ghost' })).toEqual({ aborted: 0 });
  });

  it('队列面：活壳帧往返（会话键缺省 = user 对桶）；无活壳 = 空清单/not-found 不拉起', async () => {
    const { web, handlers } = collect();
    const frames: Array<Record<string, unknown>> = [];
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('不该拉起壳'); },
      handles() {
        return new Map([
          ['a1', { control: async (f: Record<string, unknown>) => { frames.push(f); return { items: [{ id: 'r1' }] }; } }],
        ]);
      },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port });
    // queue：无 conversationId/sender → pairKey('user', agentId)
    await handlers.get('conversation/queue')!({ agentId: 'a1' });
    // queue-remove/steer：帧带 id + 显式会话键
    await handlers.get('conversation/queue-remove')!({ agentId: 'a1', conversationId: 'c1', id: 'r1' });
    await handlers.get('conversation/queue-steer')!({ agentId: 'a1', sender: 'bob', id: 'r1' });
    expect(frames).toEqual([
      { ctrl: 'admin', agentId: 'a1', op: 'queue-list', conversationId: 'a1~user' },
      { ctrl: 'admin', agentId: 'a1', op: 'queue-remove', conversationId: 'c1', id: 'r1' },
      { ctrl: 'admin', agentId: 'a1', op: 'queue-steer', conversationId: 'a1~bob', id: 'r1' },
    ]);
    // 无活壳（队列随壳生灭，壳不在 = 必空）——良定义降级不抛
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => null });
    expect(await handlers.get('conversation/queue')!({ agentId: 'zz' })).toEqual({ items: [] });
    expect(await handlers.get('conversation/queue-remove')!({ agentId: 'zz', id: 'x' })).toEqual({ removed: false });
    expect(await handlers.get('conversation/queue-steer')!({ agentId: 'zz', id: 'x' })).toEqual({ outcome: 'not-found' });
  });
  // 工具面：估算面活壳真值优先、壳缺席静态算；目录 = 静态底座 ∪ 活壳增量（零拉起）
  it('agents/tool-defs：活壳真值往返；壳缺席静态算（mode 收窄 + 行展开），不拉起', async () => {
    const rootDir = 'sandbox/test-face-tdefs-' + process.pid;
    const dir = rootDir + '/agents/a1';
    fs.mkdirSync(dir, { recursive: true });
    writeAgentConfig(rootDir, { id: 'a1', model: 'mock', rows: ['fs-tools'] }, { shellRows: MINI_SHELL_ROWS });
    try {
      // 活壳真值：壳在句柄池 → tool-defs 帧往返（与 run 同口径）
      const frames: Array<Record<string, unknown>> = [];
      const live: ShellAdminPort = {
        async ensureAgent() { throw new Error('活壳在场不走拉起链'); },
        handles: () => new Map([['a1', { control: async (f: Record<string, unknown>) => { frames.push(f); return { echo: 'tool-defs' }; } }]]),
      };
      const { web, handlers } = collect();
      registerShellFace(web, ctx, { dataRoot: rootDir, port: () => live });
      await expect(handlers.get('agents/tool-defs')!({ agentId: 'a1', conversationId: 'c1' })).resolves.toMatchObject({ agentId: 'a1', echo: 'tool-defs' });
      expect(frames).toEqual([{ ctrl: 'admin', agentId: 'a1', op: 'tool-defs', conversationId: 'c1' }]);
      // 壳缺席：句柄池空 → 静态算（catalogFile 指向真实快照——行展开 fs-tools → read/write/edit）
      const ensured: string[] = [];
      const absent: ShellAdminPort = {
        async ensureAgent(id) { ensured.push(id); return { control: async () => ({ names: [] }) }; },
        handles: () => new Map(),
      };
      const { web: w2, handlers: h2 } = collect();
      registerShellFace(w2, ctx, { dataRoot: rootDir, port: () => absent, catalogFile: REPO + '/apps/catalog/row-catalog.json' });
      const out = await h2.get('agents/tool-defs')!({ agentId: 'a1' }) as { names: string[]; defs: Array<{ name: string }> };
      // fs-tools 行展开含 read_image（注入型多模态读图）与 share / unshare
      //（以 tool-catalog 快照为准）
      expect(out.names.sort()).toEqual(['edit', 'read', 'read_image', 'share', 'unshare', 'write']);
      expect(ensured).toEqual([]); // 读面零拉起（估算不 spawn 壳）
      await expect(h2.get('agents/tool-defs')!({})).rejects.toThrow(/agentId/);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('tools/list：静态底座 ∪ 活壳增量（活壳真值覆盖）；冷启动零拉起', async () => {
    const { web, handlers } = collect();
    const port: ShellAdminPort = {
      async ensureAgent() { throw new Error('冷启动不得拉起壳'); },
      handles() {
        return new Map([
          ['a1', { control: async () => ({ tools: [{ name: 'read', description: '活壳真值' }, { name: 'dyn-plugin-tool', owner: 'x' }] }) }],
        ]);
      },
    };
    registerShellFace(web, ctx, { dataRoot: 'X', port: () => port, catalogFile: REPO + '/apps/catalog/row-catalog.json' });
    const out = await handlers.get('tools/list')!({}) as { tools: Array<{ name: string; description?: string }> };
    const byName = new Map(out.tools.map((t) => [t.name, t]));
    expect(out.tools.length).toBeGreaterThan(50); // 静态底座在场（快照 68 工具）
    expect(byName.get('read')?.description).toBe('活壳真值'); // 活壳覆盖静态
    expect(byName.get('dyn-plugin-tool')).toBeDefined(); // 动态增量并入
    expect(byName.get('goal')).toBeDefined(); // 静态条目（无活壳声明）保留
    // 冷启动：无活壳 = 纯静态底座，零拉起（ensureAgent 抛错守卫）
    const cold: ShellAdminPort = { async ensureAgent() { throw new Error('不该拉起'); }, handles: () => new Map() };
    const { web: w2, handlers: h2 } = collect();
    registerShellFace(w2, ctx, { dataRoot: 'X', port: () => cold, catalogFile: REPO + '/apps/catalog/row-catalog.json' });
    const coldOut = await h2.get('tools/list')!({}) as { tools: unknown[] };
    expect(coldOut.tools.length).toBeGreaterThan(50);
    // 编排面缺席 = 纯静态底座（良定义降级，不抛不空）
    const { web: w3, handlers: h3 } = collect();
    registerShellFace(w3, ctx, { dataRoot: 'X', port: () => null, catalogFile: REPO + '/apps/catalog/row-catalog.json' });
    const noPort = await h3.get('tools/list')!({}) as { tools: unknown[] };
    expect(noPort.tools.length).toBeGreaterThan(50);
  });
});

