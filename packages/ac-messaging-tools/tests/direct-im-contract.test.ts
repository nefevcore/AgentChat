// ============================================================
// direct-im-contract.test.ts —— 1v1 IM 契约段判定（cr-1327 dual-view P3）
//
// DIRECT_IM_CONTRACT 段注入判据：pair / uuid 形 + send_agent 在场 → 注入
//（cr-1554：a~b 委托桶同注——私信 user 与自会话同语义）；群在册语境 /
// 无 send_agent / 无会话键 → 不注入。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as collab from '../src/index.ts';

/** 群登记表桩（用例内设置；undefined = 群服务缺席） */
let groupTable: Record<string, string> | undefined;

/** ctx 桩：捕获 registerPromptSection + 固定工具集/agents 面 */
function bootCollab(toolNames: string[]) {
  const sections = new Map<string, (r: Record<string, unknown>) => string>();
  const ctx = {
    tools: { register: () => {} },
    agents: {
      has: (id: string) => id === 'user' || id === 'alpha' || id === 'beta',
      get: (id: string) => (id === 'user' ? { virtual: true } : { id }),
      settingsOf: () => undefined,
    },
    conversation: { deliver: async () => ({ kind: 'sent' }) },
    get: (name: string) => (name === 'group' && groupTable !== undefined
      ? { get: (gid: string) => (groupTable as Record<string, string>)[gid] !== undefined ? { id: gid } : undefined }
      : undefined),
    agentLoop: {
      registerPromptSection: (s: { name: string; text: (r: Record<string, unknown>) => string }) => {
        sections.set(s.name, s.text);
      },
    },
  };
  collab.apply(ctx as never);
  return sections;
}

const req = (agent: string, conversationId: string | undefined, tools: string[]) =>
  ({ agent, conversationId, tools });

describe('DIRECT_IM_CONTRACT 段判定（cr-1327 P3）', () => {
  it('viewer 对桶 + send_agent 在场 → 注入；内容含 send_agent(user) 引导', () => {
    const sections = bootCollab(['send_agent']);
    const text = sections.get('DIRECT_IM_CONTRACT')!(req('alpha', 'alpha~user', ['send_agent']) as never);
    expect(text).toContain('send_agent');
    expect(text).toContain('user');
  });

  // cr-1554（推翻 cr-1339）：委托桶也注入——私信 user 与自会话同语义；文案对
  // 委托桶说「终稿送达发起方」（终稿回投对象如实），不误称送达用户
  it('agent~agent 委托桶 → 注入；文案含 send_agent(user) 且终稿去向 = 发起方', () => {
    const sections = bootCollab(['send_agent']);
    const text = sections.get('DIRECT_IM_CONTRACT')!(req('alpha', 'alpha~beta', ['send_agent']) as never);
    expect(text).toContain('send_agent');
    expect(text).toContain('"user"');
    expect(text).toContain('发起方');
    expect(text).not.toContain('送达用户）');
  });

  it('cr-1339：uuid 形（single 独立会话）→ 注入（用户面前的会话形态）', () => {
    const sections = bootCollab(['send_agent']);
    const text = sections.get('DIRECT_IM_CONTRACT')!(req('alpha', '018f1e23-4567-7890-abcd-ef0123456789', ['send_agent']) as never);
    expect(text).toContain('send_agent');
    expect(text).toContain('当前会话');
  });

  it('cr-1339：群成员流键（gid~self，群在册）→ 不注入（归 GROUP_CONTRACT）', () => {
    const sections = bootCollab(['send_agent']);
    groupTable = { 'g-test01': '测试群' };
    expect(sections.get('DIRECT_IM_CONTRACT')!(req('alpha', 'g-test01~alpha', ['send_agent']) as never)).toBe('');
    // 群服务缺席的同形键 = 合法委托桶（键面不可辨）→ 注入
    groupTable = undefined;
    expect(sections.get('DIRECT_IM_CONTRACT')!(req('alpha', 'g-test01~alpha', ['send_agent']) as never)).not.toBe('');
  });

  it('send_agent 不在场（PTC 收窄）→ 不注入；无会话键 → 不注入', () => {
    const sections = bootCollab(['run_code']);
    expect(sections.get('DIRECT_IM_CONTRACT')!(req('alpha', 'alpha~user', ['run_code']) as never)).toBe('');
    expect(sections.get('DIRECT_IM_CONTRACT')!(req('alpha', undefined, ['send_agent']) as never)).toBe('');
  });
});
