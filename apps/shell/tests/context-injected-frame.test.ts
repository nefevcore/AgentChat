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
import { contextInjectedFrameOf, INJECT_INLINE_MAX_BYTES } from '../boot.ts';

// 返回类型是 StreamFrame 联合——按 kind 收窄后再读展示字段（帧字段清单本体的类型面）
type CiFrame = Extract<ReturnType<typeof contextInjectedFrameOf>, { kind: 'context-injected' }>;
const ci = (f: ReturnType<typeof contextInjectedFrameOf>) => f as CiFrame | null;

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

  // cr-2188 2026-12-29：小体积正文随帧——载入窗口（500ms 去抖 + 全量首屏重拉）
  // 与注入体大小无关，几十字符的 before-run 材料走它是纯开销。阈值在此单点裁。
  it('小体积正文随帧：UTF-8 字节数 ≤ 阈值放行；超阈值 / 缺席不落键（bytes 仍随帧 → 前端回落载入态）', () => {
    const small = ci(contextInjectedFrameOf('sid-1', 'alpha', { source: 'datetime', label: '时间信息', bytes: 26, content: '[当前时间] 2026-12-29' }, 'self'));
    expect(small?.content).toBe('[当前时间] 2026-12-29');
    const edge = 'x'.repeat(INJECT_INLINE_MAX_BYTES);
    expect(ci(contextInjectedFrameOf('sid-1', 'alpha', { source: 'skill', content: edge }, 'self'))?.content).toBe(edge);
    // 口径是 UTF-8 字节数（cr-2189）：2000 个 CJK 字符码元数 < 阈值但字节数 6000 > 阈值 → 不随帧
    const cjk = '字'.repeat(2000);
    expect(ci(contextInjectedFrameOf('sid-1', 'alpha', { source: 'skill', content: cjk }, 'self'))).not.toHaveProperty('content');
    const big = edge + 'x';
    const over = ci(contextInjectedFrameOf('sid-1', 'alpha', { source: 'skill', bytes: big.length, content: big }, 'self'));
    expect(over).not.toHaveProperty('content');
    expect(over?.bytes).toBe(big.length);
    expect(contextInjectedFrameOf('sid-1', 'alpha', { source: 'skill', label: '已加载技能 demo' }, 'self')).not.toHaveProperty('content');
  });

  it('会话键空 / meta 缺席 → 无帧（null）', () => {
    expect(contextInjectedFrameOf('', 'alpha', { source: 'skill' }, 'self')).toBeNull();
    expect(contextInjectedFrameOf('sid-1', 'alpha', undefined, 'self')).toBeNull();
  });
});
