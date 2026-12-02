// ============================================================
// ac-envelope-core 全字段单测（M1.1 验收）：schema 校验 / 工厂 / 投递方式
// delivery 词表（cr-1542）/ 幂等准入（cr-250 语义）/ 确认状态机（A2）
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  validateEnvelope, makeEnvelope,
  isEventEnvelope, isValidEndpointId, makeEventEnvelope, validateEventEnvelope,
  type Envelope,
} from '../src/envelope.ts';
import { AdmissionGate, ADMISSION_MAX } from '../src/admission.ts';
import { EnvelopeTracker, shouldResend, RESEND_TIMEOUT_MS } from '../src/confirm.ts';

const base = { uuid: 'u1', requestId: 'r1', sender: 'user', to: 'agent-a' };

describe('schema：makeEnvelope 与 validateEnvelope', () => {
  it('工厂缺省化：kind=message / 无 budget 位（cr-1542 退役）/ payload=null', () => {
    const env = makeEnvelope(base);
    expect(env.kind).toBe('message');
    expect('budget' in env).toBe(false);
    expect(env.hop).toBeUndefined();
    expect(env.payload).toBeNull();
    expect(validateEnvelope(env)).toEqual([]);
  });

  it('全字段合法信封零问题', () => {
    const env = makeEnvelope({ ...base, kind: 'grant', hop: 2, payload: { f: 'x' } });
    expect(validateEnvelope(env)).toEqual([]);
  });

  it('四端点字段缺失逐一报问题（fail-closed 收集不修复）', () => {
    const bad = { ...makeEnvelope(base), uuid: '', requestId: '', sender: '', to: '' } as Envelope;
    const fields = validateEnvelope(bad).map((i) => i.field);
    expect(fields).toEqual(['uuid', 'requestId', 'sender', 'to']);
  });

  it('未知 kind / 非法 hop 各报其位', () => {
    const bad1 = { ...makeEnvelope(base), kind: 'shout' as Envelope['kind'] };
    expect(validateEnvelope(bad1).map((i) => i.field)).toEqual(['kind']);
    const bad4 = { ...makeEnvelope(base), hop: -2 };
    expect(validateEnvelope(bad4).map((i) => i.field)).toEqual(['hop']);
    // cr-626 提权档位（cr-1082 后 wire 容忍）：两历史词过、非法词拦
    expect(validateEnvelope(makeEnvelope({ uuid: 'u', requestId: 'r', sender: 'user', to: 'a', access: 'full-access' }))).toEqual([]);
    expect(validateEnvelope(makeEnvelope({ uuid: 'u', requestId: 'r', sender: 'user', to: 'a', access: 'sandbox-access' }))).toEqual([]);
    const badElev = makeEnvelope({ uuid: 'u', requestId: 'r', sender: 'user', to: 'a' });
    expect(validateEnvelope({ ...badElev, access: 'root' as never }).map((i) => i.field)).toEqual(['access']);
  });
});

describe('cr-1520 §2.3 sender 硬闸 + §2.1 事件信封校验', () => {
  const msg = (sender: string, extra: Partial<Envelope> = {}): Envelope =>
    makeEnvelope({ uuid: 'u1', requestId: 'r1', sender, to: 'agent-a', ...extra });

  it('合法 sender：user / @群地址 / agent id 通过；replyTo 同词法同闸', () => {
    expect(validateEnvelope(msg('user'))).toEqual([]);
    expect(validateEnvelope(msg('agent-b'))).toEqual([]);
    expect(validateEnvelope(msg('@g-team'))).toEqual([]);
    expect(validateEnvelope(msg('user', { replyTo: 'agent-b' }))).toEqual([]);
    expect(isValidEndpointId('user')).toBe(true);
    expect(isValidEndpointId('@g')).toBe(true);
    expect(isValidEndpointId('agent-b')).toBe(true);
  });

  it('非法 sender 一律拒（host / event / 含 ~ / 空）——伪造族词形封死', () => {
    expect(validateEnvelope(msg('host')).map((i) => i.field)).toEqual(['sender']);
    expect(validateEnvelope(msg('event')).map((i) => i.field)).toEqual(['sender']);
    expect(validateEnvelope(msg('a~b')).map((i) => i.field)).toEqual(['sender']);
    expect(validateEnvelope(msg('user', { replyTo: 'host' })).map((i) => i.field)).toEqual(['replyTo']);
    expect(validateEnvelope(msg('user', { replyTo: 'user~agent-a' })).map((i) => i.field)).toEqual(['replyTo']);
    expect(isValidEndpointId('host')).toBe(false);
    expect(isValidEndpointId('event')).toBe(false);
    expect(isValidEndpointId('')).toBe(false);
    expect(isValidEndpointId('a~b')).toBe(false);
  });

  it('host 发任何 kind 一律拒（cr-1520 批 E：receipt 过渡放行随 receipt 词退役——宿主回执归服务帧 response）', () => {
    expect(validateEnvelope(msg('host', { kind: 'grant' })).map((i) => i.field)).toEqual(['sender']);
    expect(validateEnvelope(msg('host', { kind: 'revoke' })).map((i) => i.field)).toEqual(['sender']);
  });

  it('isEventEnvelope：origin 在场且 sender 缺席；makeEventEnvelope 不带 sender 键', () => {
    const ev = makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'agent-a', origin: 'timer', text: 'hi' });
    expect(isEventEnvelope(ev)).toBe(true);
    expect('sender' in ev).toBe(false);
    expect(isEventEnvelope(msg('user'))).toBe(false);
    expect(isEventEnvelope({ uuid: 'u', requestId: 'r', to: 'a', origin: 'timer', text: '', sender: 'user' })).toBe(false);
    expect(isEventEnvelope(null)).toBe(false);
  });

  it('validateEventEnvelope：合法零问题；缺 origin / 带 sender / to 非端点 / task 空 / text 非串 各报其位', () => {
    expect(validateEventEnvelope(makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'agent-a', origin: 'inbound', text: '' }))).toEqual([]);
    const noOrigin = { uuid: 'u', requestId: 'r', to: 'agent-a', text: 'x' } as unknown as ReturnType<typeof makeEventEnvelope>;
    expect(validateEventEnvelope(noOrigin).map((i) => i.field)).toEqual(['origin']);
    const withSender = makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'agent-a', origin: 'timer', text: 'x' }) as unknown as Record<string, unknown>;
    withSender.sender = 'user';
    expect(validateEventEnvelope(withSender as never).map((i) => i.field)).toEqual(['sender']);
    expect(validateEventEnvelope(makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'host', origin: 'timer', text: '' })).map((i) => i.field)).toEqual(['to']);
    expect(validateEventEnvelope(makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'a', origin: 'archive', task: '', text: '' })).map((i) => i.field)).toEqual(['task']);
    expect(validateEventEnvelope({ uuid: 'u', requestId: 'r', to: 'a', origin: 'timer', text: 1 } as never).map((i) => i.field)).toEqual(['text']);
  });

  it('delivery 本体字段（cr-1542）：三值合法 / 缺席合法 / 非法词报其位；工厂只在声明时写入', () => {
    for (const delivery of ['steer', 'queue', 'silent'] as const) {
      const ev = makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'agent-a', origin: 'timer', text: '', delivery });
      expect(ev.delivery).toBe(delivery);
      expect(validateEventEnvelope(ev)).toEqual([]);
    }
    expect('delivery' in makeEventEnvelope({ uuid: 'u', requestId: 'r', to: 'a', origin: 'timer', text: '' })).toBe(false);
    expect(validateEventEnvelope({ uuid: 'u', requestId: 'r', to: 'a', origin: 'timer', text: '', delivery: 'later' } as never).map((i) => i.field)).toEqual(['delivery']);
  });
});

describe('admission：requestId 幂等准入（cr-250 语义）', () => {
  it('先查后登记：首键受理、同键重发短路、异键正常受理', () => {
    const gate = new AdmissionGate();
    expect(gate.admit('r1')).toBe(true);
    expect(gate.admit('r1')).toBe(false);
    expect(gate.admit('r2')).toBe(true);
    expect(gate.admit('r2')).toBe(false);
  });

  it('FIFO 淘汰：超容量后最旧键被挤出，重发被挤出键不再去重', () => {
    const gate = new AdmissionGate(3);
    gate.admit('a'); gate.admit('b'); gate.admit('c');
    expect(gate.snapshot()).toEqual(['a', 'b', 'c']);
    gate.admit('d');
    expect(gate.snapshot()).toEqual(['b', 'c', 'd']);
    expect(gate.admit('a')).toBe(true); // a 已被挤出——重新受理
  });

  it('持久化钩子：每次新受理回调全量集，restore 恢复后去重跨实例生效', () => {
    const persisted: string[][] = [];
    const gate = new AdmissionGate(10, { persist: (ids) => persisted.push(ids) });
    gate.admit('r1'); gate.admit('r2');
    const gate2 = new AdmissionGate(10);
    gate2.restore(persisted.at(-1)!);
    expect(gate2.admit('r1')).toBe(false);
    expect(gate2.admit('r3')).toBe(true);
  });

  it('容量常量与现状先例同源（SEEN_REQUESTS_MAX = 200）', () => {
    expect(ADMISSION_MAX).toBe(200);
  });
});

describe('confirm：确认状态机（A2 落账即确认）', () => {
  it('正常推进：acquire → delivered → acked → settled', () => {
    const t = new EnvelopeTracker();
    expect(t.current()).toBe('acquire');
    expect(t.advance('delivered')).toEqual({ ok: true, phase: 'delivered' });
    expect(t.advance('acked')).toEqual({ ok: true, phase: 'acked' });
    expect(t.advance('settled')).toEqual({ ok: true, phase: 'settled' });
  });

  it('跳阶段合法（传输层直收：acquire+delivered 同步）', () => {
    const t = new EnvelopeTracker();
    expect(t.advance('acked').ok).toBe(true);
  });

  it('回退非法（delivered 后不能再 acquire）', () => {
    const t = new EnvelopeTracker();
    t.advance('delivered');
    expect(t.advance('acquire')).toEqual({ ok: false, reason: 'illegal-transition' });
  });

  it('delivered 重入合法（重投补 ack，不降阶段）', () => {
    const t = new EnvelopeTracker();
    t.advance('delivered');
    expect(t.advance('delivered')).toEqual({ ok: true, phase: 'delivered' });
  });

  it('重投判定：30s 超时未 ack 才可重发', () => {
    expect(RESEND_TIMEOUT_MS).toBe(30_000);
    expect(shouldResend(0, 29_999, false)).toBe(false);
    expect(shouldResend(0, 30_000, false)).toBe(true);
    expect(shouldResend(0, 60_000, true)).toBe(false);
  });
});
