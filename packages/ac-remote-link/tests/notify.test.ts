// ============================================================
// ac-remote-link/tests/notify.test.ts —— 原生通知直通载荷构造（cr-2148）
//   · 私信 / run 收束 / 交互卡三类帧 → remote/notify 载荷；
//   · 群消息、自会话、Agent⇄Agent 对桶不打扰；
//   · tag 与前端 dialogId 同构（原生去重键）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@agentchat/cordis';
import { apply } from '../src/index.ts';
import type { DeviceRegistry } from '../src/device-registry.ts';
import {
  buildRemoteNotify,
  buildInteractionNotify,
  isUserFacingConversation,
  notifyTagOf,
} from '../src/notify.ts';

describe('remote/notify 载荷构造', () => {
  it('私信帧 → 通知（tag = pair:agent|user 与前端同构）', () => {
    const n = buildRemoteNotify({
      type: 'router/message-received',
      data: { args: ['alpha', { role: 'user', content: '在吗？' }, 'alpha~user', 'alpha', 'agent'] },
    });
    expect(n).toMatchObject({
      title: 'alpha',
      body: '在吗？',
      tag: `pair:${['alpha', 'user'].sort().join('|')}`,
      conversationId: 'alpha~user',
      kind: 'message',
    });
  });

  it('run/settled completed → 通知；非 completed 不通知', () => {
    const ok = buildRemoteNotify({
      type: 'run/settled',
      data: { args: [{ agent: 'alpha', conversationId: 'alpha~user', finish: 'completed', text: '好了' }] },
    });
    expect(ok).toMatchObject({ title: 'alpha · 已完成', body: '好了', kind: 'run-settled' });
    expect(buildRemoteNotify({
      type: 'run/settled',
      data: { args: [{ agent: 'alpha', conversationId: 'alpha~user', finish: 'error', text: 'x' }] },
    })).toBeNull();
  });

  it('群消息 / 自会话 / Agent⇄Agent 对桶不通知', () => {
    expect(isUserFacingConversation('g-123')).toBe(false);
    expect(isUserFacingConversation('news~news')).toBe(false);
    expect(isUserFacingConversation('alpha~beta')).toBe(false);
    expect(isUserFacingConversation('11111111-2222-3333-4444-555555555555')).toBe(true);
    expect(isUserFacingConversation('alpha~user')).toBe(true);
    expect(buildRemoteNotify({
      type: 'run/settled',
      data: { args: [{ agent: 'alpha', conversationId: 'alpha~beta', finish: 'completed', text: 'x' }] },
    })).toBeNull();
  });

  it('交互卡开启 → 通知（取首问摘要）', () => {
    const n = buildInteractionNotify({
      id: 'dur-1',
      conversationId: 'alpha~user',
      questions: [{ question: '继续吗？', options: ['是', '否'] }],
    });
    expect(n).toMatchObject({
      title: '需要你的确认',
      body: '继续吗？',
      tag: 'interaction:dur-1',
      kind: 'interaction',
    });
    expect(buildInteractionNotify({ id: 'dur-2' })).toMatchObject({ body: '有一个待处理的交互' });
  });

  it('tag 投影规则', () => {
    expect(notifyTagOf('alpha', 'alpha~user')).toBe(`pair:${['alpha', 'user'].sort().join('|')}`);
    expect(notifyTagOf('alpha', '11111111-2222-3333-4444-555555555555')).toBe('single:11111111-2222-3333-4444-555555555555');
  });
});

describe('ac-remote-link 通知下行接线（apply 订阅 → sendNotify 直发）', () => {
  it('post-office/frame-projected（私信帧）→ 在线 read 设备收到 remote/notify', () => {
    const ctx = new Context();
    ctx.provide('webServer', {
      registerRpc: () => {},
      callRpc: async () => ({}),
      ready: async () => 0,
    });
    const root = mkdtempSync(join(tmpdir(), 'ac-remote-link-notify-'));
    apply(ctx, { root, relayUrl: 'wss://fake.relay', autoReconnect: false } as never);
    const svc = ctx.remoteLink as unknown as {
      registry: DeviceRegistry;
      testInjectConnection: (id: string, conn: unknown) => void;
    };
    svc.registry.add({ id: 'd1', name: 'n', pubkey: 'k', scopes: ['read'], pairedAt: 0 });
    const got: Array<{ type: string; data: Record<string, unknown> }> = [];
    svc.testInjectConnection('d1', {
      sendPayload: (p: unknown) => { got.push(p as { type: string; data: Record<string, unknown> }); },
    } as never);

    (ctx.emit as (...a: unknown[]) => void)('post-office/frame-projected', {
      agentId: 'alpha',
      frame: {
        type: 'router/message-received',
        data: { args: ['alpha', { role: 'user', content: '在吗' }, 'alpha~user', 'alpha', 'agent'] },
      },
    });
    const notify = got.filter((f) => f.type === 'remote/notify');
    expect(notify).toHaveLength(1);
    expect(notify[0].data).toMatchObject({ title: 'alpha', body: '在吗', kind: 'message' });

    (ctx.emit as (...a: unknown[]) => void)('durable-interaction/opened', {
      id: 'dur-1',
      conversationId: 'alpha~user',
      questions: [{ question: '继续？' }],
    });
    const notify2 = got.filter((f) => f.type === 'remote/notify');
    expect(notify2).toHaveLength(2);
    expect(notify2[1].data).toMatchObject({ title: '需要你的确认', body: '继续？', kind: 'interaction' });
  });
});
