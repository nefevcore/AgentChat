// ============================================================
// ac-persona：SUBAGENT_CONTEXT 段（cr-1351 → cr-1396 E2 换面）——子身份语境注入行为锁
// 判据 = 会话快照 origin === 'subagent'（同壳任务身份事实源）→ 注入身份块；
// 非子任务会话 / 无 conversationId / 无快照面 → 空串（普通 Agent 零影响）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context } from '@agentchat/cordis';
import { apply } from '../src/index.ts';

type Section = { name: string; text: (request: { agent?: string; conversationId?: string }) => string };

/** 最小 agentLoop 桩 + 可注入的 conversation 快照面 */
function bootWith(snapshots: Record<string, { origin?: string }>) {
  const sections: Section[] = [];
  const conversation = { readSessionSnapshot: (uuid: string) => snapshots[uuid] };
  const ctx = new Context() as unknown as {
    agentLoop: { registerPromptSection: (s: Section) => void };
    agents: { settingsOf: () => undefined };
    get: (k: string) => unknown;
  };
  ctx.agentLoop = { registerPromptSection: (s) => { sections.push(s); } };
  ctx.get = (k: string) => (k === 'conversation' ? conversation : undefined);
  (apply as (c: unknown) => void)(ctx);
  return sections;
}

describe('SUBAGENT_CONTEXT 段（cr-1396 E2：判据 = 会话快照 origin）', () => {
  it('同壳任务会话（快照 origin=subagent）→ 注入身份块（父 id = 本 Agent）', () => {
    const sections = bootWith({ 'u-1': { origin: 'subagent' } });
    const seg = sections.find((s) => s.name === 'SUBAGENT_CONTEXT');
    expect(seg).toBeDefined();
    const text = seg!.text({ agent: 'papa', conversationId: 'u-1' });
    expect(text).toContain('<subagent-context>');
    expect(text).toContain('处于 subagent 之中');
    expect(text).toContain('「papa」派出');
    expect(text).toContain('回投父的发起会话');
  });

  it('普通会话（快照 origin 非 subagent）/ 无 conversationId / 无快照面 → 空串', () => {
    const sections = bootWith({ 'u-2': { origin: 'viewer' }, 'u-3': {} });
    const seg = sections.find((s) => s.name === 'SUBAGENT_CONTEXT')!;
    expect(seg.text({ agent: 'papa', conversationId: 'u-2' })).toBe('');
    expect(seg.text({ agent: 'papa', conversationId: 'u-3' })).toBe('');
    expect(seg.text({ agent: 'papa', conversationId: 'nope' })).toBe('');
    expect(seg.text({ agent: 'papa' })).toBe('');
    expect(seg.text({})).toBe('');
  });

  it('conversation 行缺席（ctx.get 返 undefined）→ 空串（软取不抛）', () => {
    const sections: Section[] = [];
    const ctx = new Context() as unknown as {
      agentLoop: { registerPromptSection: (s: Section) => void };
      agents: { settingsOf: () => undefined };
      get: (k: string) => unknown;
    };
    ctx.agentLoop = { registerPromptSection: (s) => { sections.push(s); } };
    ctx.get = () => undefined;
    (apply as (c: unknown) => void)(ctx);
    const seg = sections.find((s) => s.name === 'SUBAGENT_CONTEXT')!;
    expect(seg.text({ agent: 'papa', conversationId: 'u-1' })).toBe('');
  });
});
