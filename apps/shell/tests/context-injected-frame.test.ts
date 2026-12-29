// ============================================================
// apps/shell/tests/context-injected-frame.test.ts —— 上下文注入直播帧的字段清单锁
//
// 这条帧从壳事件到前端要过两跳白名单重建——本处
// （contextInjectedFrameOf）+ 宿主 ac-post-office ShellStreamBridge（meta 子集
// 透传）。任一处漏键即整字段剥落：ask 作答帧的 payload（问答 Q/A + 关联键）
// 丢失 → 直播期作答行到前端无数据面 → 落成「等待中 · 0 题」坏卡、
// 原提问卡不翻态，须等收束重拉才对。本件锁壳侧一跳（桥侧见
// ac-post-office/tests/stream-bridge.test.ts）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { contextInjectedFrameOf } from '../boot.ts';

describe('contextInjectedFrameOf：session/context-injected 事件 → 直播帧', () => {
  it('ask 作答帧：展示数据面逐键随帧（label / origin / delivery / injectionId / run / payload）', () => {
    const payload = { interactionId: 'dur-1', outcome: 'answered', answers: ['A'], questions: [{ question: '继续？', options: ['A', 'B'] }] };
    const frame = contextInjectedFrameOf('sid-1', 'alpha', {
      source: 'durable-interaction', label: '已收到用户回答', origin: 'interaction', delivery: 'queue',
      injectionId: 'ctx-1', run: 'run-1', payload, bytes: 512,
    }, 'self');
    expect(frame).toEqual({
      stream: 'sid-1', kind: 'context-injected', source: 'durable-interaction',
      label: '已收到用户回答', origin: 'interaction', delivery: 'queue', injectionId: 'ctx-1', run: 'run-1', payload,
      // bytes 随帧（cr-2164）：前端载入态判据——此前壳侧一跳漏键，直播卡无「载入中」提示
      bytes: 512,
      meta: { agent: 'alpha', conversationId: 'sid-1' },
    });
  });

  it('可选键缺席不落键（skill / resume 等无 payload 的注入帧形态不变）', () => {
    const frame = contextInjectedFrameOf('sid-1', undefined, { source: 'skill', label: '已加载技能 demo' }, 'self');
    expect(frame).toEqual({
      stream: 'sid-1', kind: 'context-injected', source: 'skill', label: '已加载技能 demo',
      meta: { agent: 'self', conversationId: 'sid-1' }, // agent 缺席回落本壳 agentId
    });
    expect(frame).not.toHaveProperty('payload');
  });

  it('会话键空 / meta 缺席 → 无帧（null）', () => {
    expect(contextInjectedFrameOf('', 'alpha', { source: 'skill' }, 'self')).toBeNull();
    expect(contextInjectedFrameOf('sid-1', 'alpha', undefined, 'self')).toBeNull();
  });
});
