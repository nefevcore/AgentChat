// ============================================================
// cr-1520 A6：CONVERSATION 段的会话对象只从会话键推导——不读 request.sender /
// request.source（「和谁说话」是会话键的事实，「谁触发本轮」是另一维）
// ============================================================
import { describe, it, expect } from 'vitest';
import { registerConversationSection } from '../src/conversation-block.ts';

type Request = { agent?: string; sender?: string; source?: string; conversationId?: string };

/** 捕获注册的段（最小 ctx：agentLoop.registerPromptSection + 可选 agents 注册表） */
function capture() {
  let section: { text: (r: Request) => string } | undefined;
  const ctx = {
    agentLoop: { registerPromptSection(s: { text: (r: Request) => string }) { section = s; } },
    get(key: string): unknown {
      return key === 'agents' ? { get(id: string) { return id === 'user' ? { name: '小明' } : undefined; } } : undefined;
    },
  };
  registerConversationSection(ctx as never);
  return section!;
}

describe('cr-1520 A6 会话对象从会话键推导', () => {
  it('pair 键：对端 = ≠agent 一侧，显示名经注册表；sender 取任何值都不影响对话对象行', () => {
    const s = capture();
    expect(s.text({ agent: 'alpha', sender: 'user', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 小明（user）对话');
    // 此前按 sender 渲染：机制信把 sender 凑成自身，对话对象行就变成「与 alpha 对话」
    expect(s.text({ agent: 'alpha', sender: 'alpha', source: 'event', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 小明（user）对话');
    expect(s.text({ agent: 'alpha', sender: 'alpha', source: 'event', conversationId: 'alpha~user' })).not.toContain('机制触发');
    // agent 不传 sender 不传——对端仍可反演
    expect(s.text({ agent: 'user', conversationId: 'alpha~user' })).toContain('[当前对话对象] 你正在与 alpha（alpha）对话');
  });

  it('a~a 对角线：自会话标注（不随 source / sender 变）', () => {
    const s = capture();
    const out = s.text({ agent: 'news', sender: 'news', source: 'event', conversationId: 'news~news' });
    expect(out).toContain('自会话（news）');
    expect(out).not.toContain('你正在与');
  });

  it('uuid / 裸 id 形：[当前会话] 键（键面无对端可反演）', () => {
    const s = capture();
    expect(s.text({ agent: 'alpha', sender: 'user', conversationId: '01a2011e-54fe-7a4f-b1e3-3fcd8e58e174' })).toBe('[当前会话] 01a2011e-54fe-7a4f-b1e3-3fcd8e58e174');
    expect(s.text({ agent: 'alpha', conversationId: 'alpha' })).toBe('[当前会话] alpha');
  });

  it('全空（loop 直连 / 子 Agent）：空串；agent 不在 pair 键内：降级 [当前会话]', () => {
    expect(capture().text({})).toBe('');
    expect(capture().text({ agent: 'gamma', conversationId: 'alpha~user' })).toBe('[当前会话] alpha~user');
  });
});
