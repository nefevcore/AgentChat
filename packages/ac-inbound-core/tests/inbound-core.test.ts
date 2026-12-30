// ============================================================
// ac-inbound-core 单测：配对状态机全路径
// （多任务并存/乱序回程/awaiting_answer/pending 关闭解耦/run 绑定与
//  未绑终稿不回发/steer 并入）+ 文本分片 + 白名单 + 退避计算。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  BackoffCalculator,
  PairingTable,
  isAllowedSender,
  plainify,
  splitText,
  type SourceTriple,
} from '../src/index.ts';

const SRC: SourceTriple = { channel: 'qq', openid: 'op1', msgRef: 'm-1' };
const SRC2: SourceTriple = { channel: 'qq', openid: 'op1', msgRef: 'm-2' };
const BT = String.fromCharCode(96); // 反引号（模板串转义冲突，bridge.mjs 同法）

let clock = 1_000_000;
const newTable = () => new PairingTable(() => clock);
const tick = (ms: number) => { clock += ms; };

describe('配对状态机：登记与多任务并存', () => {
  it('登记即 pending，pendingSummary 供判定输入', () => {
    const t = newTable();
    const rec = t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a', dispatchNote: '文件任务' });
    expect(rec.status).toBe('pending');
    expect(t.get('R1')?.conversationId).toBe('conv-a');
    expect(t.pendingSummary()).toHaveLength(1);
    expect(t.pendingSummary()[0].dispatchNote).toBe('文件任务');
  });

  it('重复主键 fail-loud', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    expect(() => t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' })).toThrow();
  });

  it('多任务并存 + 乱序回程：各配对回发，与到达序无关', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'R2', source: SRC2, conversationId: 'conv-b' });
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' })).toBe(true);
    expect(t.bindRun({ conversationId: 'conv-b', requestId: 'R2', runId: 'run-2' })).toBe(true);
    const second = t.settleRun({ conversationId: 'conv-b', runId: 'run-2', text: '新闻摘要' });
    expect(second?.requestId).toBe('R2');
    expect(second?.source.msgRef).toBe('m-2');
    expect(second?.send).toBe(true);
    expect(t.get('R1')?.status).toBe('pending');
    const first = t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: '文件已改' });
    expect(first?.requestId).toBe('R1');
    expect(t.get('R2')?.status).toBe('settled');
    expect(t.get('R1')?.status).toBe('settled');
  });
});

describe('持久化往返（toJSON / fromJSON）', () => {
  it('digest 标记随表落盘再恢复（fromJSON 丢字段 → 重启后摘要分派退直发）', () => {
    const t = newTable();
    t.register({ requestId: 'D1', source: SRC, conversationId: 'conv-a', digest: true });
    const back = PairingTable.fromJSON(JSON.parse(JSON.stringify(t.toJSON())));
    expect(back.get('D1')?.digest).toBe(true);
    const out = back.settleRun({ conversationId: 'conv-a', runId: '', text: '长报告' });
    // 未绑 run 不回发（settleRun 按 run 命中）——这里只验字段；绑定后再收口
    expect(out).toBeNull();
    back.bindRun({ conversationId: 'conv-a', requestId: 'D1', runId: 'run-d' });
    const settled = back.settleRun({ conversationId: 'conv-a', runId: 'run-d', text: '长报告' });
    expect(settled?.digest).toBe(true);
  });

  it('被动序号表随表落盘再恢复——同 msgRef 跨宿主重启续增，不回到 1（重启前已发的回复不会被撞键丢弃）', () => {
    const t = newTable();
    expect(t.nextSeq('m-1')).toBe(1);
    expect(t.nextSeq('m-1')).toBe(2);
    expect(t.nextSeq('m-2')).toBe(1); // 按 msgRef 独立计数
    const back = PairingTable.fromJSON(JSON.parse(JSON.stringify(t.toPersist())), () => clock);
    expect(back.nextSeq('m-1')).toBe(3);
    expect(back.nextSeq('m-2')).toBe(2);
  });

  it('toPersist 含记录快照（toJSON 仍是纯记录数组）；旧裸数组落盘形态兼容读（序号表为空）', () => {
    const t = newTable();
    t.register({ requestId: 'S1', source: SRC, conversationId: 'conv-a' });
    const persist = JSON.parse(JSON.stringify(t.toPersist())) as { records: unknown[]; seqs: unknown[] };
    expect(persist.records).toEqual(JSON.parse(JSON.stringify(t.toJSON())));
    expect(persist.seqs).toEqual([]);
    const legacy = PairingTable.fromJSON(JSON.parse(JSON.stringify(t.toJSON())));
    expect(legacy.get('S1')?.conversationId).toBe('conv-a');
    expect(legacy.nextSeq('m-1')).toBe(1);
  });

  it('序号表按末次分配时刻裁剪（超被动窗的锚已无被动回复，序号随之失效）', () => {
    const t = newTable();
    t.nextSeq('m-1');
    tick(30 * 60_000);
    t.nextSeq('m-1'); // 末次分配时刻刷新
    t.nextSeq('m-2');
    tick(45 * 60_000);
    expect(t.pruneSeqs(60 * 60_000)).toBe(0); // 两者距末次分配均 45min（窗内）
    tick(20 * 60_000);
    expect(t.pruneSeqs(60 * 60_000)).toBe(2); // 65min → 裁
    expect(t.nextSeq('m-1')).toBe(1); // 裁后重新起算（该锚已超窗，此后走主动消息，序号无关）
  });

  it('expireChannel 级联 steer 并入条目（与 expire 同契约——随主同生共死）', () => {
    const t = newTable();
    t.register({ requestId: 'M1', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'S1', source: SRC, conversationId: 'conv-a', mergedInto: 'M1' });
    expect(t.expireChannel('qq')).toEqual(['M1', 'S1']);
    expect(t.get('S1')?.status).toBe('expired');
    expect(t.activeCount()).toBe(0);
  });
});

describe('run 绑定（run-started 帧）', () => {
  it('conversationId + requestId 双命中才绑定', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    expect(t.bindRun({ conversationId: 'conv-b', requestId: 'R1', runId: 'run-9' })).toBe(false);
    expect(t.get('R1')?.runId).toBeUndefined();
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' })).toBe(true);
    expect(t.get('R1')?.runId).toBe('run-1');
  });

  it('未知 requestId（竞态窗外来键）不绑', () => {
    const t = newTable();
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'ghost', runId: 'run-1' })).toBe(false);
  });

  it('同键第二帧不覆盖已绑 run（幂等）', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-2' })).toBe(false);
    expect(t.get('R1')?.runId).toBe('run-1');
  });
});

describe('收束兜底绑定 bindUnstarted（起跑前拦截 veto 不发 run-started 帧）', () => {
  it('按派活信封 id 结构命中：dispatchEnvelopeId 相等 + 会话一致 + 未绑待飞 → 补绑；合并消费批一次补绑多条', () => {
    const t = newTable();
    t.register({ requestId: 'D1', source: SRC, conversationId: 'conv-a', dispatchEnvelopeId: 'env-1' });
    t.register({ requestId: 'D2', source: SRC2, conversationId: 'conv-a', dispatchEnvelopeId: 'env-2' });
    t.register({ requestId: 'D3', source: SRC, conversationId: 'conv-b', dispatchEnvelopeId: 'env-3' });
    expect(t.bindUnstarted('conv-a', 'run-x', ['nobody'])).toEqual([]);
    expect(t.bindUnstarted('conv-b', 'run-x', ['env-1'])).toEqual([]); // 会话不符
    const bound = t.bindUnstarted('conv-a', 'run-merged', ['env-1', 'env-2', 'env-3']);
    expect(bound.map((r) => r.requestId)).toEqual(['D1', 'D2']); // env-3 属 conv-b：会话不符不绑
    expect(t.get('D1')?.runId).toBe('run-merged');
    expect(t.get('D2')?.runId).toBe('run-merged');
    expect(t.get('D3')?.runId).toBeUndefined();
    // 补绑后终稿配对走常规路径；同 run 的批次收口一并关闭 D2
    const out = t.settleRun({ conversationId: 'conv-a', runId: 'run-merged', text: '拦截说明' });
    expect(out?.requestId).toBe('D1');
    expect(out?.batchClosed).toEqual(['D2']);
  });

  it('守卫与 bindRun 同款：steer 并入 / 已绑（常规路径）/ 已收束 → 不绑', () => {
    const t = newTable();
    t.register({ requestId: 'D1', source: SRC, conversationId: 'conv-a', dispatchEnvelopeId: 'env-1' });
    t.register({ requestId: 'S1', source: SRC, conversationId: 'conv-a', mergedInto: 'D1', dispatchEnvelopeId: 'env-s' });
    expect(t.bindUnstarted('conv-a', 'run-1', ['env-s'])).toEqual([]); // steer 并入恒不绑
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'D1', runId: 'run-1' })).toBe(true);
    expect(t.bindUnstarted('conv-a', 'run-9', ['env-1'])).toEqual([]); // 已绑不覆盖
    expect(t.get('D1')?.runId).toBe('run-1');
    t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'x' });
    expect(t.bindUnstarted('conv-a', 'run-9', ['env-1'])).toEqual([]); // 非待飞
  });
});
describe('驱动信封回填 markEnvelope（判定条目）', () => {
  it('本批待飞条目回填为实际信封 id（合并批共享一个信封）；未知 / 非待飞的不改；回填后收束兜底按它结构命中', () => {
    const t = newTable();
    t.register({ requestId: 'J1', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'J2', source: SRC2, conversationId: 'conv-a' });
    t.register({ requestId: 'J3', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'D1', source: SRC, conversationId: 'conv-b', dispatchEnvelopeId: 'env-dispatch' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'J3', runId: 'run-3' });
    t.settleRun({ conversationId: 'conv-a', runId: 'run-3', text: 'x' }); // J3 先收口（非待飞）
    expect(t.get('J3')?.status).toBe('settled');
    expect(t.markEnvelope(['J1', 'J2', 'J3', 'nope'], 'env-judge')).toBe(2); // 只回填待飞
    expect(t.get('J1')?.dispatchEnvelopeId).toBe('env-judge');
    expect(t.get('J2')?.dispatchEnvelopeId).toBe('env-judge');
    expect(t.get('J3')?.dispatchEnvelopeId).toBeUndefined();
    expect(t.get('D1')?.dispatchEnvelopeId).toBe('env-dispatch'); // 未在入参里的条目不动
    // 回填后：run 起跑 / 收束两帧都丢 → 收束兜底按信封 id 一次补绑整批，批次收口一并关闭
    const bound = t.bindUnstarted('conv-a', 'run-j', ['env-judge']);
    expect(bound.map((r) => r.requestId)).toEqual(['J1', 'J2']);
    const out = t.settleRun({ conversationId: 'conv-a', runId: 'run-j', text: '判定直答' });
    expect(out?.requestId).toBe('J1');
    expect(out?.batchClosed).toEqual(['J2']);
    expect(PairingTable.fromJSON(JSON.parse(JSON.stringify(t.toJSON()))).get('J1')?.dispatchEnvelopeId).toBe('env-judge'); // 随表持久化
  });
});


describe('终稿配对与 pending 关闭解耦', () => {
  it('未绑 run 的终稿不回发（同会话外来 run / 会话不符均静默）', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-webui', text: '外来终稿' })).toBeNull();
    expect(t.settleRun({ conversationId: 'conv-other', runId: 'run-1', text: '会话不符' })).toBeNull();
    expect(t.get('R1')?.status).toBe('pending');
  });

  it('判定 run 收束回发 ack，分派 pending 不受影响（关闭解耦）', () => {
    const t = newTable();
    t.register({ requestId: 'R0', source: SRC, conversationId: 'reception' });
    t.bindRun({ conversationId: 'reception', requestId: 'R0', runId: 'run-j' });
    t.register({ requestId: 'R2', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R2', runId: 'run-t' });
    const ack = t.settleRun({ conversationId: 'reception', runId: 'run-j', text: '已安排' });
    expect(ack?.requestId).toBe('R0');
    expect(t.get('R2')?.status).toBe('pending');
  });

  it('text 空白 = 不回发，但 pending 照常关闭', () => {
    const t = newTable();
    t.register({ requestId: 'R0', source: SRC, conversationId: 'reception' });
    t.bindRun({ conversationId: 'reception', requestId: 'R0', runId: 'run-j' });
    const out = t.settleRun({ conversationId: 'reception', runId: 'run-j', text: '   ' });
    expect(out?.send).toBe(false);
    expect(out?.text).toBe('   ');
    expect(t.get('R0')?.status).toBe('settled');
  });

  it('重复 settled 帧（at-least-once 投递）幂等：第二次 null', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'x' })?.requestId).toBe('R1');
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'x' })).toBeNull();
  });

  it('settled → markSent → sent', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'x' });
    expect(t.markSent('R1')).toEqual([]);
    expect(t.get('R1')?.status).toBe('sent');
    expect(t.pendingSummary()).toHaveLength(0);
  });
});

describe('awaiting_answer', () => {
  it('ask 挂起 → 答复回投续走 → settled 关闭（已绑 run 唯一关闭条件）', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    expect(t.markAwaitingAnswer({ conversationId: 'conv-a', runId: 'run-1' })).toBe(true);
    expect(t.get('R1')?.status).toBe('awaiting_answer');
    expect(t.markAwaitingAnswer({ conversationId: 'conv-a', runId: 'run-x' })).toBe(false);
    expect(t.resumePending('R1')).toBe(true);
    expect(t.get('R1')?.status).toBe('pending');
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'done' })?.requestId).toBe('R1');
    expect(t.get('R1')?.status).toBe('settled');
  });

  it('awaiting_answer 同样受超时管辖（分派任务过期含等答案过久）', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    t.markAwaitingAnswer({ conversationId: 'conv-a', runId: 'run-1' });
    tick(30 * 60_000 + 1);
    expect(t.expire(30 * 60_000).map((e) => e.requestId)).toEqual(['R1']);
  });
});

describe('steer 并入', () => {
  it('恒不绑 run，随主 pending 一起 settled/sent', () => {
    const t = newTable();
    t.register({ requestId: 'P1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'P1', runId: 'run-1' });
    t.register({ requestId: 'P2', source: SRC2, conversationId: 'conv-a', mergedInto: 'P1' });
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'P2', runId: 'run-1' })).toBe(false);
    const out = t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: '已按补充说明处理' });
    expect(out?.requestId).toBe('P1');
    expect(out?.steerClosed).toEqual(['P2']);
    expect(t.get('P2')?.status).toBe('settled');
    expect(t.markSent('P1')).toEqual(['P2']);
    expect(t.get('P2')?.status).toBe('sent');
  });

  it('不独立超时；主 expired 时同 expired（同生共死）', () => {
    const t = newTable();
    t.register({ requestId: 'P1', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'P2', source: SRC2, conversationId: 'conv-a', mergedInto: 'P1' });
    tick(31 * 60_000);
    const out = t.expire(30 * 60_000);
    expect(out.map((e) => e.requestId)).toEqual(['P1']);
    expect(out[0].steerClosed).toEqual(['P2']);
    expect(t.get('P2')?.status).toBe('expired');
  });

  it('并入校验 fail-loud：目标不存在/会话不一致/已终态/链式', () => {
    const t = newTable();
    expect(() => t.register({ requestId: 'S1', source: SRC, conversationId: 'conv-a', mergedInto: 'nope' })).toThrow();
    t.register({ requestId: 'P1', source: SRC, conversationId: 'conv-a' });
    expect(() => t.register({ requestId: 'S2', source: SRC, conversationId: 'conv-b', mergedInto: 'P1' })).toThrow();
    tick(30 * 60_000 + 1);
    t.expire(30 * 60_000); // P1 → expired
    expect(() => t.register({ requestId: 'S3', source: SRC, conversationId: 'conv-a', mergedInto: 'P1' })).toThrow();
    t.register({ requestId: 'P9', source: SRC, conversationId: 'conv-c' });
    t.register({ requestId: 'S4', source: SRC2, conversationId: 'conv-c', mergedInto: 'P9' });
    expect(() => t.register({ requestId: 'S5', source: SRC, conversationId: 'conv-c', mergedInto: 'S4' })).toThrow();
  });
});

describe('超时（行内定时器驱动）', () => {
  it('到点 expired 且带来源（告知用户）；迟到终稿不回发不复活', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    expect(t.expire(30 * 60_000)).toEqual([]);
    tick(30 * 60_000 + 1);
    const out = t.expire(30 * 60_000);
    expect(out).toHaveLength(1);
    expect(out[0].source.openid).toBe('op1');
    expect(t.get('R1')?.status).toBe('expired');
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: '迟到终稿' })).toBeNull();
    expect(t.resumePending('R1')).toBe(false);
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-late' })).toBe(false);
  });

  it('记录级 timeoutMs 覆写（判定 pending 用 receptionTimeoutMs）', () => {
    const t = newTable();
    t.register({ requestId: 'R0', source: SRC, conversationId: 'reception', timeoutMs: 120_000 });
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    tick(130_000);
    expect(t.expire(30 * 60_000).map((e) => e.requestId)).toEqual(['R0']);
    expect(t.get('R1')?.status).toBe('pending');
  });
});

describe('人撤回 cancel + 任务账关联键（取消协作）', () => {
  it('在飞 → cancelled（终态）：移出在飞 / 不超时 / 收束帧不回发；steer 并入随主；幂等；未知 → []', () => {
    const t = newTable();
    t.register({ requestId: 'P1', source: SRC, conversationId: 'conv-a', ticketId: 'tk-1', dispatchEnvelopeId: 'env-1' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'P1', runId: 'run-1' });
    t.register({ requestId: 'P2', source: SRC2, conversationId: 'conv-a', mergedInto: 'P1', ticketId: 'tk-1' });
    t.register({ requestId: 'P9', source: SRC, conversationId: 'conv-b' });
    expect(t.cancel('P1')).toEqual(['P2']);
    expect(t.get('P1')?.status).toBe('cancelled');
    expect(t.get('P1')?.cancelledAt).toBe(clock);
    expect(t.get('P2')?.status).toBe('cancelled');
    expect(t.pendingSummary().map((p) => p.requestId)).toEqual(['P9']);
    expect(t.activeCount()).toBe(1);
    expect(t.byConversation('conv-a')).toBeUndefined();
    expect(t.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: '迟到终稿' })).toBeNull();
    expect(t.bindRun({ conversationId: 'conv-a', requestId: 'P1', runId: 'run-late' })).toBe(false);
    tick(31 * 60_000);
    expect(t.expire(30 * 60_000).map((e) => e.requestId)).toEqual(['P9']); // cancelled 不超时告知
    expect(t.cancel('P1')).toEqual([]); // 幂等
    expect(t.cancel('nope')).toEqual([]);
  });

  it('关联键随表持久化：ticketId / dispatchEnvelopeId / cancelledAt 往返保留；cancelled 按留痕期裁剪', () => {
    const t = newTable();
    t.register({ requestId: 'P1', source: SRC, conversationId: 'conv-a', ticketId: 'tk-1', dispatchEnvelopeId: 'env-1' });
    t.cancel('P1');
    const restored = PairingTable.fromJSON(t.toJSON(), () => clock);
    expect(restored.get('P1')).toMatchObject({ status: 'cancelled', ticketId: 'tk-1', dispatchEnvelopeId: 'env-1', cancelledAt: clock });
    expect(restored.prune(60_000)).toBe(0); // 撤回未满留痕期不裁
    tick(60_001);
    expect(restored.prune(60_000)).toBe(1);
  });
});

describe('序列化（行持久化面）', () => {
  it('toJSON/fromJSON roundtrip：状态与绑定保留，可续走', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a', dispatchNote: '文件任务' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'R1', runId: 'run-1' });
    const restored = PairingTable.fromJSON(t.toJSON(), () => clock);
    expect(restored.get('R1')?.runId).toBe('run-1');
    expect(restored.get('R1')?.status).toBe('pending');
    expect(restored.pendingSummary()[0].dispatchNote).toBe('文件任务');
    expect(restored.settleRun({ conversationId: 'conv-a', runId: 'run-1', text: 'x' })?.requestId).toBe('R1');
  });

  // 盘面旧词 completed → settled 兼容读。升级时待发 / 通知在飞的条目若因换名
  // 载入失败，行侧按「坏文件 = 空表」兜底，等于把用户在飞的消息静默丢掉。
  it('旧词兼容读：盘面 status=completed 读入即 settled、可续走 markSent；toJSON 只出新词', () => {
    const t = PairingTable.fromJSON([
      { requestId: 'L1', source: SRC, conversationId: 'conv-a', status: 'completed', createdAt: 1, settledAt: 2 },
      { requestId: 'L2', source: SRC, conversationId: 'conv-a', status: 'settled', createdAt: 1, settledAt: 2 },
    ]);
    expect(t.get('L1')?.status).toBe('settled');
    expect(t.get('L2')?.status).toBe('settled');
    expect(t.markSent('L1')).toEqual([]);
    expect(t.get('L1')?.status).toBe('sent');
    expect(t.toJSON().map((r) => r.status)).toEqual(['sent', 'settled']); // 落盘只出新词——留痕期内自然轮换
  });

  it('fromJSON 负例：非数组/重复主键/未知状态', () => {
    const t = newTable();
    t.register({ requestId: 'R1', source: SRC, conversationId: 'conv-a' });
    const json = t.toJSON();
    expect(() => PairingTable.fromJSON({})).toThrow();
    expect(() => PairingTable.fromJSON([...json, ...json])).toThrow();
    expect(() => PairingTable.fromJSON([{ ...json[0], status: 'bogus' }])).toThrow();
  });
});

describe('splitText（换行优先分片）', () => {
  it('短文与恰达上限：单段；空文本零分片', () => {
    expect(splitText('hello', 10)).toEqual(['hello']);
    expect(splitText('aaaaaaaaaa', 10)).toEqual(['aaaaaaaaaa']);
    expect(splitText('', 10)).toEqual([]);
  });

  it('超长取 max 内最后一个换行，切点后吞前导换行', () => {
    const text = ['l1', 'l2', 'l3', 'l4', 'l5'].join('\n');
    expect(splitText(text, 8)).toEqual(['l1\nl2\nl3', 'l4\nl5']);
  });

  it('换行切点过浅（< max/2）退硬切', () => {
    expect(splitText('aaaa\nbbbbbbbb\ncccc', 10)).toEqual(['aaaa\nbbbbb', 'bbb\ncccc']);
  });

  it('maxChars 非正 fail-loud', () => {
    expect(() => splitText('x', 0)).toThrow();
  });
});

describe('plainify（markdown 瘦身）', () => {
  it('标题/粗体/列表还原纯文本', () => {
    expect(plainify('## 标题\n**粗体**')).toBe('标题\n粗体');
    expect(plainify('- item1\n* item2')).toBe('· item1\n· item2');
  });

  it('行内码瘦身', () => {
    expect(plainify('前 ' + BT + 'code' + BT + ' 后')).toBe('前 code 后');
  });

  it('空串与纯空白', () => {
    expect(plainify('')).toBe('');
    expect(plainify('  \n ')).toBe('');
  });
});

describe('isAllowedSender（白名单 fail-closed）', () => {
  it('空表全拒', () => {
    expect(isAllowedSender([], { id: 'op1' })).toBe(false);
  });

  it('id / name 两键并查（桥接形态）', () => {
    expect(isAllowedSender(['op1'], { id: 'op1' })).toBe(true);
    expect(isAllowedSender(['小明'], { id: 'op1', name: '小明' })).toBe(true);
    expect(isAllowedSender(['op2'], { id: 'op1', name: '小明' })).toBe(false);
  });
});

describe('BackoffCalculator（退避策略计算）', () => {
  it('指数序列 2s 起步 ×2', () => {
    const b = new BackoffCalculator();
    expect(b.recordFailure().waitMs).toBe(2000);
    expect(b.recordFailure().waitMs).toBe(4000);
    expect(b.recordFailure().waitMs).toBe(8000);
  });

  it('幂上限后恒 256000（默认 2000×2^7）', () => {
    const b = new BackoffCalculator();
    for (let i = 0; i < 10; i++) b.recordFailure();
    expect(b.recordFailure().waitMs).toBe(256000);
  });

  it('maxMs 封顶生效（自定义配置）', () => {
    const b = new BackoffCalculator({ baseMs: 100, maxMs: 5000, maxPower: 10 });
    for (let i = 0; i < 6; i++) b.recordFailure();
    expect(b.recordFailure().waitMs).toBe(5000);
  });

  it('recordSuccess 清零（READY/RESUMED 才调）', () => {
    const b = new BackoffCalculator();
    b.recordFailure();
    b.recordFailure();
    b.recordSuccess();
    expect(b.recordFailure().waitMs).toBe(2000);
    expect(b.state.attempts).toBe(1);
  });

  it('限流显式延迟覆盖指数值', () => {
    const b = new BackoffCalculator();
    expect(b.recordFailure(600_000).waitMs).toBe(600_000);
  });

  it('连败熔断：fatal + 长退避，序列重开、totalFails 累计至 success', () => {
    const b = new BackoffCalculator({ fatalThreshold: 3, fatalBackoffMs: 90_000 });
    b.recordFailure();
    b.recordFailure();
    const d = b.recordFailure();
    expect(d.fatal).toBe(true);
    expect(d.waitMs).toBe(90_000);
    expect(d.attempts).toBe(3);
    expect(d.totalFails).toBe(3);
    const after = b.recordFailure();
    expect(after.fatal).toBe(true);
    expect(after.attempts).toBe(1); // 熔断后指数序列重开
    b.recordSuccess();
    const fresh = b.recordFailure();
    expect(fresh.fatal).toBe(false);
    expect(fresh.waitMs).toBe(2000);
  });
});

describe('批次收口（同 run 多条 pending 一并 settled）', () => {
  it('绑定同 run 的多条 → settle 时全部关闭（不挂到超时）', () => {
    const t = newTable();
    for (const id of ['b-1', 'b-2', 'b-3']) {
      t.register({ requestId: id, source: SRC, conversationId: 'conv-x', timeoutMs: 600_000 });
      expect(t.bindRun({ conversationId: 'conv-x', requestId: id, runId: 'run-A' })).toBe(true);
    }
    const out = t.settleRun({ conversationId: 'conv-x', runId: 'run-A', text: '合并终稿' });
    expect(out).not.toBeNull();
    expect(out!.text).toBe('合并终稿');
    // 主条目 = findByRun 命中者（不在 batchClosed 里）；其余两条在
    const closed = [...(out!.batchClosed ?? []), out!.requestId].sort();
    expect(closed).toEqual(['b-1', 'b-2', 'b-3']);
    // 全部 settled（无 pending 残留——不能挂到超时）
    expect(t.pendingSummary('qq')).toHaveLength(0);
    expect(t.toJSON().filter((r) => r.status === 'settled')).toHaveLength(3);
  });

  it('单条形态（无批次）不产生 batchClosed', () => {
    const t = newTable();
    t.register({ requestId: 'solo', source: SRC, conversationId: 'conv-y' });
    t.bindRun({ conversationId: 'conv-y', requestId: 'solo', runId: 'run-B' });
    const out = t.settleRun({ conversationId: 'conv-y', runId: 'run-B', text: 'ok' });
    expect(out!.batchClosed).toBeUndefined();
  });
});

describe('未送达出向（undelivered）：登记 / 按来源检索 / 持久化', () => {
  it('markUndelivered 落在条目上（状态不变）；undeliveredFor 按 (channel, openid) 升序；clear 后消失', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'b', source: SRC2, conversationId: 'conv-a' });
    t.register({ requestId: 'c', source: { channel: 'qq', openid: 'other', msgRef: 'm-3' }, conversationId: 'conv-a' });
    t.settleRun({ conversationId: 'conv-a', runId: 'run-X', text: '' }); // 未绑 run：无效果（仅为可读性）
    t.markUndelivered('a', '回复 a', '拒 1');
    tick(5);
    t.markUndelivered('b', '回复 b', '拒 2');
    tick(5);
    t.markUndelivered('c', '回复 c', '拒 3');
    expect(t.get('a')?.status).toBe('pending'); // 状态语义不变——送达与否由 undelivered 单独承载
    expect(t.get('a')?.undelivered).toEqual({
      text: '回复 a', error: '拒 1', at: expect.any(Number), attempts: 0, nextAttemptAt: expect.any(Number),
    });
    expect(t.undeliveredFor('qq', 'op1').map((r) => r.requestId)).toEqual(['a', 'b']); // 不串用户
    expect(t.undeliveredFor('qq', 'other').map((r) => r.requestId)).toEqual(['c']);
    t.clearUndelivered('a');
    expect(t.get('a')?.undelivered).toBeUndefined();
    expect(t.undeliveredFor('qq', 'op1').map((r) => r.requestId)).toEqual(['b']);
  });

  it('随表持久化：toJSON → fromJSON 往返保留 undelivered；坏形状丢弃不抛', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    t.markUndelivered('a', '回复 a', '拒 1');
    const json = JSON.parse(JSON.stringify(t.toJSON())) as Array<Record<string, unknown>>;
    const back = PairingTable.fromJSON(json);
    expect(back.get('a')?.undelivered).toEqual(t.get('a')?.undelivered);
    // 坏形状：不抛、视为无
    const bad = PairingTable.fromJSON([{ ...json[0], undelivered: { text: 1 } }]);
    expect(bad.get('a')?.undelivered).toBeUndefined();
  });

  it('带 undelivered 的条目不随终态留痕期裁剪（裁掉 = 补发机会消失）；补发清除后照常裁', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    t.register({ requestId: 'b', source: SRC, conversationId: 'conv-a' });
    // 两条都推到 settled（bindRun + settleRun）
    t.bindRun({ conversationId: 'conv-a', requestId: 'a', runId: 'run-A' });
    t.settleRun({ conversationId: 'conv-a', runId: 'run-A', text: '回复 a' });
    t.bindRun({ conversationId: 'conv-a', requestId: 'b', runId: 'run-B' });
    t.settleRun({ conversationId: 'conv-a', runId: 'run-B', text: '回复 b' });
    t.markUndelivered('a', '回复 a', '拒');
    tick(10);
    t.markSent('b');
    tick(100_000);
    expect(t.prune(1_000)).toBe(1); // 只裁已送达的 b
    expect(t.get('a')?.undelivered).toBeDefined();
    expect(t.get('b')).toBeUndefined();
    t.clearUndelivered('a');
    expect(t.prune(1_000)).toBe(1); // 清除后照常裁
  });

  it('自动重试状态：再败保留首败时刻与原始正文、attempts 递增并按退避排 nextAttemptAt；dueUndelivered 按到期过滤', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    t.markUndelivered('a', '原始正文', 'fetch failed');
    const first = t.get('a')!.undelivered!;
    expect(first.attempts).toBe(0);
    expect(t.dueUndelivered(first.nextAttemptAt - 1)).toHaveLength(0);
    expect(t.dueUndelivered(first.nextAttemptAt)).toHaveLength(1);
    // 补发再败（attempts+1，退避拉长，原文与首败时刻不变）
    tick(5_000);
    t.markUndelivered('a', '【补发】带前缀', 'fetch failed(ETIMEDOUT)');
    const second = t.get('a')!.undelivered!;
    expect(second.text).toBe('原始正文');
    expect(second.at).toBe(first.at);
    expect(second.attempts).toBe(1);
    expect(second.error).toBe('fetch failed(ETIMEDOUT)');
    expect(second.nextAttemptAt - clock).toBe(15_000);
  });

  it('永久拒收（400 msg id expired / 403）标 terminal；达重试上限也标 terminal；后续 markUndeliveredTerminal 可追加标记', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    t.markUndelivered('a', '正文', '通道 qq 发送第 1/1 片被拒：sendC2C 400 msg id expired');
    expect(t.get('a')?.undelivered?.terminal).toBe(true);
    expect(t.dueUndelivered(clock + 999_999)).toHaveLength(0);
    t.register({ requestId: 'b', source: SRC, conversationId: 'conv-a' });
    for (let i = 0; i < 6; i++) t.markUndelivered('b', '正文', 'fetch failed');
    expect(t.get('b')?.undelivered?.attempts).toBe(5);
    expect(t.get('b')?.undelivered?.terminal).toBeUndefined();
    t.markUndelivered('b', '正文', 'fetch failed');
    expect(t.get('b')?.undelivered?.terminal).toBe(true); // attempts=6 == 上限
    t.register({ requestId: 'c', source: SRC, conversationId: 'conv-a' });
    t.markUndelivered('c', '正文', 'fetch failed');
    t.markUndeliveredTerminal('c');
    expect(t.get('c')?.undelivered?.terminal).toBe(true);
  });

  it('旧形态 undelivered（无 attempts/nextAttemptAt）持久化往返补默认值，老盘面仍能自动重试', () => {
    const t = newTable();
    t.register({ requestId: 'a', source: SRC, conversationId: 'conv-a' });
    const json = t.toJSON();
    const legacy = { ...json[0], undelivered: { text: '旧正文', error: '旧原因', at: clock } };
    const back = PairingTable.fromJSON([legacy]);
    expect(back.get('a')?.undelivered).toEqual({
      text: '旧正文', error: '旧原因', at: clock, attempts: 0, nextAttemptAt: clock + 5_000,
    });
  });
});
