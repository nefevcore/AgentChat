// ============================================================
// cr-1520 A6：CONVERSATION 段的会话对象只从会话键推导——不读 request.sender /
// request.source（「和谁说话」是会话键的事实，「谁触发本轮」是另一维）
// cr-1650：群键解析修正（成员流键渲染群块）+ 群节奏引导（before-run 注入，
// 不进 system prompt）
// ============================================================
import { describe, it, expect } from 'vitest';
import { registerConversationSection, registerGroupRhythmGuide, rhythmGuideLine, GROUP_RHYTHM_SOURCE } from '../src/conversation-block.ts';

type Request = { agent?: string; sender?: string; source?: string; conversationId?: string; dryRun?: boolean };
type Injected = { message: { role: string; content: string }; meta: { injectSource: string; label?: string } };
type Handler = (call: unknown, next: () => Promise<unknown>) => Promise<unknown>;

/** 捕获注册的段 + before-run 处理器（最小 ctx：agentLoop / on / 可选 agents·group·ledger 面） */
function capture(opts: { group?: unknown; settings?: Record<string, Record<string, unknown>>; ledger?: unknown } = {}) {
  let section: { text: (r: Request) => string } | undefined;
  const handlers: Record<string, Handler> = {};
  const ctx = {
    agentLoop: { registerPromptSection(s: { text: (r: Request) => string }) { section = s; } },
    on(event: string, h: Handler) { handlers[event] = h; },
    get(key: string): unknown {
      if (key === 'agents') {
        return {
          get(id: string) { return id === 'user' ? { name: '小明' } : undefined; },
          settingsOf(id: string, name?: string) { return opts.settings?.[id]?.[name ?? ''] as unknown; },
        };
      }
      if (key === 'group') return opts.group;
      if (key === 'ledger') return opts.ledger;
      return undefined;
    },
  };
  registerConversationSection(ctx as never);
  registerGroupRhythmGuide(ctx as never);
  return { section: section!, handlers };
}

/** 驱动一次 before-run：返回 inject 收到的注入与 next 是否放行 */
async function runBefore(handlers: Record<string, Handler>, request: Request, face = true) {
  const injected: Injected[] = [];
  const call = {
    request,
    ...(face ? { inject: (message: { role: string; content: string }, meta: Injected['meta']) => { injected.push({ message, meta }); return true; } } : {}),
  };
  let passed = false;
  const out = await handlers['loop/before-run']!(call, async () => { passed = true; return 'ok'; });
  return { injected, passed, out };
}

describe('cr-1520 A6 会话对象从会话键推导', () => {
  it('pair 键：对端 = ≠agent 一侧，显示名经注册表；sender 取任何值都不影响对话对象行', () => {
    const s = capture().section;
    expect(s.text({ agent: 'alpha', sender: 'user', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 小明（user）对话');
    expect(s.text({ agent: 'alpha', sender: 'alpha', source: 'event', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 小明（user）对话');
    expect(s.text({ agent: 'alpha', sender: 'alpha', source: 'event', conversationId: 'alpha~user' })).not.toContain('机制触发');
    expect(s.text({ agent: 'user', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 alpha（alpha）对话');
  });

  it('a~a 对角线：自会话标注（不随 source / sender 变）', () => {
    const out = capture().section.text({ agent: 'news', sender: 'news', source: 'event', conversationId: 'news~news' });
    expect(out).toContain('自会话（news）');
    expect(out).not.toContain('你正在与');
  });

  it('uuid / 裸 id 形：[当前会话] 键（键面无对端可反演）', () => {
    const s = capture().section;
    expect(s.text({ agent: 'alpha', sender: 'user', conversationId: '01a2011e-54fe-7a4f-b1e3-3fcd8e58e174' })).toBe('[当前会话] 01a2011e-54fe-7a4f-b1e3-3fcd8e58e174');
    expect(s.text({ agent: 'alpha', conversationId: 'alpha' })).toBe('[当前会话] alpha');
  });

  it('全空（loop 直连 / 子 Agent）：空串；agent 不在 pair 键内：降级 [当前会话]', () => {
    expect(capture().section.text({})).toBe('');
    expect(capture().section.text({ agent: 'gamma', conversationId: 'alpha~user' })).toBe('[当前会话] alpha~user');
  });
});

describe('cr-1650 群键解析（CONVERSATION 段——只修渲染，不带节奏）', () => {
  const GID = 'g-room';
  /** 群服务面桩：查册只认 gid（垫片 get 拒 ~——修正的正是成员流键直传） */
  const groupFace = {
    get(id: string) {
      return id === GID ? { id: GID, name: '愉快玩耍', members: ['news', 'nana'], description: '约定：不要一次说太多' } : undefined;
    },
    recentPosts: () => ({ total: 118, mine: 14, wake: { count: 5, mentioned: 1 } }),
  };

  it('成员流键 gid~self：查册取左段 → 群块渲染（不再误走 1v1 对象行）；节奏不进 system prompt', () => {
    const out = capture({ group: groupFace }).section.text({ agent: 'news', conversationId: GID + '~news' });
    expect(out).not.toContain('你正在与');
    expect(out).toContain('[当前群聊] 愉快玩耍（' + GID + '~news）');
    expect(out).toContain('[群聊成员] 小明 (user)、news、nana');
    expect(out).toContain('[群聊简介] 约定：不要一次说太多');
    expect(out).toContain('[群聊称呼]');
    expect(out).not.toContain('群聊节奏');
    expect(out).not.toContain('引导');
  });

  it('群本体键 g-<gid>：群块照常；查册不中的 pair 仍走 1v1 分支', () => {
    const s = capture({ group: groupFace }).section;
    expect(s.text({ agent: 'news', conversationId: GID })).toContain('[当前群聊] 愉快玩耍（' + GID + '）');
    expect(s.text({ agent: 'news', conversationId: 'someone~news' })).toContain('[当前对话对象] 你正在与 someone（someone）对话');
  });
});

describe('cr-1650 群节奏引导行（rhythmGuideLine 纯函数）', () => {
  it('超阈值附告警；未超只报数；无唤醒面不接提及句', () => {
    expect(rhythmGuideLine({ total: 118, mine: 14, wake: { count: 0, mentioned: 0 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 118 条，你发了 14 条，活跃度已失控，请注意。');
    expect(rhythmGuideLine({ total: 60, mine: 0, wake: { count: 0, mentioned: 0 } }, 60)) // 恰等不算超
      .toBe('[引导 群聊节奏] 近 1 小时群内 60 条，你发了 0 条。');
  });

  it('唤醒面：几条 @你 / 几条未提及你；存在未提及时附沉默引导，全部点名时不附', () => {
    expect(rhythmGuideLine({ total: 23, mine: 7, wake: { count: 5, mentioned: 1 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 23 条，你发了 7 条。本次唤醒 5 条成员帖：1 条 @你，4 条未提及你——未提及你的不是叫你，无话可说保持沉默。');
    expect(rhythmGuideLine({ total: 23, mine: 7, wake: { count: 2, mentioned: 2 } }, 60))
      .toBe('[引导 群聊节奏] 近 1 小时群内 23 条，你发了 7 条。本次唤醒 2 条成员帖：2 条 @你，0 条未提及你。');
  });
});

describe('cr-1650 群节奏引导注入（loop/before-run）', () => {
  const GID = 'g-room';
  function groupFace(pulse = { total: 118, mine: 14, wake: { count: 5, mentioned: 1 } }) {
    const calls: unknown[] = [];
    return {
      calls,
      get(id: string) { return id === GID ? { id: GID, name: '群', members: ['news', 'nana'] } : undefined; },
      recentPosts(gid: string, viewer: string, sinceMs: number) { calls.push({ gid, viewer, sinceMs }); return pulse; },
    };
  }

  it('群成员流 run：注入一行 user 位引导（injectSource / label），next 放行；按 1 小时窗取数', async () => {
    const group = groupFace();
    const { handlers } = capture({ group });
    const { injected, passed, out } = await runBefore(handlers, { agent: 'news', conversationId: GID + '~news' });
    expect(passed).toBe(true);
    expect(out).toBe('ok');
    expect(injected).toHaveLength(1);
    expect(injected[0]!.message.role).toBe('user');
    expect(injected[0]!.message.content).toContain('[引导 群聊节奏] 近 1 小时群内 118 条，你发了 14 条，活跃度已失控，请注意');
    expect(injected[0]!.message.content).toContain('本次唤醒 5 条成员帖：1 条 @你，4 条未提及你');
    expect(injected[0]!.meta).toEqual({ injectSource: GROUP_RHYTHM_SOURCE, label: '群聊节奏' });
    expect(group.calls[0]).toMatchObject({ gid: GID, viewer: 'news' });
    const since = (group.calls[0] as { sinceMs: number }).sinceMs;
    expect(Date.now() - since).toBeGreaterThan(3_600_000 - 5_000);
    expect(Date.now() - since).toBeLessThan(3_600_000 + 5_000);
  });

  it('阈值取 settings.group.rhythmThreshold（未超 = 不告警）；群本体键同样注入', async () => {
    const { handlers } = capture({ group: groupFace(), settings: { news: { group: { rhythmThreshold: 200 } } } });
    const a = await runBefore(handlers, { agent: 'news', conversationId: GID + '~news' });
    expect(a.injected[0]!.message.content).not.toContain('失控');
    const b = await runBefore(handlers, { agent: 'news', conversationId: GID });
    expect(b.injected).toHaveLength(1);
  });

  it('不注：干跑 / 非群会话 / 群服务无计数面 / 无会话键；回放档向 ledger 声明 wrapper', async () => {
    const decls: unknown[] = [];
    const group = groupFace();
    const { handlers } = capture({ group, ledger: { registerReplayPolicy(d: unknown) { decls.push(d); } } });
    expect(decls).toEqual([{ source: GROUP_RHYTHM_SOURCE, replay: 'wrapper' }]);
    expect((await runBefore(handlers, { agent: 'news', conversationId: GID + '~news', dryRun: true })).injected).toEqual([]);
    expect((await runBefore(handlers, { agent: 'news', conversationId: 'someone~news' })).injected).toEqual([]);
    expect((await runBefore(handlers, { agent: 'news' })).injected).toEqual([]);
    expect((await runBefore(handlers, { agent: 'news', conversationId: GID + '~news' }, false)).injected).toEqual([]); // inject 面未装配
    const bare = groupFace();
    delete (bare as { recentPosts?: unknown }).recentPosts;
    const r = await runBefore(capture({ group: bare }).handlers, { agent: 'news', conversationId: GID + '~news' });
    expect(r.injected).toEqual([]);
    expect(r.passed).toBe(true); // 观察型监听器恒 next
  });
});
