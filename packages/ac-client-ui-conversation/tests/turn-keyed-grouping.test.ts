// ============================================================
// turn-keyed-grouping.test.ts —— P4-1 投影分组键控拆轮（cr-1286）
//
// 验证目标（§四 P4-1）：直播 / 刷新 / 上翻三路径轮边界跨窗口恒同。
// 键域三态：双方在键域同值恒并轮 / 异值恒拆轮 / 缺席走启发（双写
// 过渡）。键控行与启发行为对拍（键到场的行分组结果 = 启发在该输入
// 上的既有语义或其键化修正——修正点即行为提升面，逐例锁定）
// ============================================================
import { describe, it, expect } from 'vitest';
import { buildTurns, historyRowToChatMessage } from 'ac-client-ui-conversation/client/feed.ts';
import { toHistoryMessages } from 'ac-client-ui-conversation/client/historyApi.ts';
import type { ChatMessage, Turn } from 'ac-client-ui-conversation/client/types.ts';
import { readFallbackProbes, resetFallbackProbes } from 'ac-client-ui-conversation/client/fallback-probes.ts';

function agentMsg(p: Partial<ChatMessage> & { content: string }): ChatMessage {
  const { content, ...rest } = p;
  return { id: 'm' + Math.random().toString(36).slice(2, 8), role: 'agent', content, timestamp: Date.now(), agent_id: 'alpha', ...rest } as ChatMessage;
}

describe('P4-1 键控拆轮（buildTurns 键域三态）', () => {
  it('判据退役终态（cr-1321）：键全域夹具上轮边界 = 纯键控（judges 已物理删除的行为锁）', () => {
    // 键全夹具 = 主流域形态（M-C 迁移后存量 + B1a/B1b 直播行出生带键）：
    // 多 run / 用户插话轮 / 大间隔（原 gapTooLong 域）/ runCut / solo 各形态，
    // 冗余性已证（全数据根 1223 会话对拍恒等——cr-1320）后判据族删除。
    const t0 = Date.parse('2026-11-25T12:00:00Z');
    const msgs: ChatMessage[] = [
      agentMsg({ content: '问 1', agent_id: 'user', timestamp: t0, turnId: 'q1' }),
      agentMsg({ content: 'run1 步', runId: 'run-1', timestamp: t0, turnId: 'run-1' }),
      agentMsg({ content: 'run1 终稿', runId: 'run-1', timestamp: t0 + 60_000, turnId: 'run-1' }),
      agentMsg({ content: '问 2（间隔 30 分钟——键控下与间隔无关）', agent_id: 'user', timestamp: t0 + 30 * 60_000, turnId: 'q2' }),
      agentMsg({ content: 'run2 终稿（原 runCut 域——键异值拆）', runId: 'run-2', timestamp: t0 + 31 * 60_000, turnId: 'run-2' }),
      agentMsg({ content: 'run3 平文插行（原 solo 域）', runId: 'run-3', timestamp: t0 + 32 * 60_000, turnId: 'run-3' }),
      agentMsg({ content: 'run3 续', runId: 'run-3', timestamp: t0 + 33 * 60_000, turnId: 'run-3' }),
    ];
    const turns = buildTurns(msgs, false);
    // 结构语义锚：用户轮按 q 键拆、agent 链按 run 键拆（sender 与键控双判据）
    expect(turns.filter(t => t.agent_id === 'user')).toHaveLength(2);
    expect(turns.filter(t => t.agent_id === 'alpha')).toHaveLength(3);
    // 键序断言：轮 turnId 序列 = q1/run-1/q2/run-2/run-3（间隔与形态不参与）
    expect(turns.map(t => t.turnId)).toEqual(['q1', 'run-1', 'q2', 'run-2', 'run-3']);
  });

  it('同值键恒并轮：跨 10 分钟间隔/中途总结步不拆——键域优先于 MERGE_GAP_MS', () => {
    const t0 = Date.parse('2026-10-25T14:00:00Z');
    const run = 'run-long';
    const msgs: ChatMessage[] = [
      agentMsg({ content: '任务', agent_id: 'user', timestamp: t0, turnId: 'q1' }),
      agentMsg({ content: '', thinking: '快步', toolCalls: [{ id: 'c1', arguments: '{}', result: '' } as never], runId: run, timestamp: t0, turnId: run }),
      agentMsg({ content: '中途总结', runId: run, timestamp: t0 + 40 * 60_000, turnId: run }), // 40 分钟间隔
      agentMsg({ content: '最终', runId: run, timestamp: t0 + 80 * 60_000, turnId: run }),
    ];
    const turns = buildTurns(msgs, false);
    expect(turns).toHaveLength(2); // viewer 轮 + 单 agent 链（键同值——间隔不拆）
    expect(turns[1].steps).toHaveLength(3);
    expect(turns[1].turnId).toBe(run);
  });

  it('异值键恒拆轮：run 边界——run1 终稿后 run2 步必拆（键修正 runCut 边界行缺席场景）', () => {
    const msgs: ChatMessage[] = [
      agentMsg({ content: '任务', agent_id: 'user', turnId: 'q1' }),
      agentMsg({ content: 'run1 终稿', runId: 'run-1', turnId: 'run-1' }),
      agentMsg({ content: 'run2 回复', runId: 'run-2', turnId: 'run-2' }), // 键异值必拆——runCut 须双方 runId 在场才拆，此处双键恒拆
    ];
    const turns = buildTurns(msgs, false);
    expect(turns).toHaveLength(3);
    expect(turns[1].turnId).toBe('run-1');
    expect(turns[2].turnId).toBe('run-2');
  });

  it('键缺席（v0 旧写面存量形态）：按 sender 拆轮——无探针（cr-1321 判据退役后行为锁）', () => {
    resetFallbackProbes();
    const msgs: ChatMessage[] = [
      agentMsg({ content: '任务', agent_id: 'user' }), // 无键（sub_* v0 存量形态）
      agentMsg({ content: '答', runId: 'run-1' }), // 无键
      agentMsg({ content: '追问', agent_id: 'user' }), // 无键——sender 切换拆轮
    ];
    const turns = buildTurns(msgs, false);
    // sender 维度拆轮仍在（keyedBreak/cur.agent_id 判据）；键缺席不触发任何探针
    expect(turns.map(t => t.agent_id)).toEqual(['user', 'alpha', 'user']);
    expect(Object.keys(readFallbackProbes())).toEqual([]); // tgf 键已退役——探针面无任何计数
    resetFallbackProbes();
  });

  it('用户行键（message_id）与 run 键异值恒拆：多轮会话轮结构', () => {
    const msgs: ChatMessage[] = [
      agentMsg({ content: '问一', agent_id: 'user', turnId: 'q1' }),
      agentMsg({ content: '答一', runId: 'run-1', turnId: 'run-1' }),
      agentMsg({ content: '问二', agent_id: 'user', turnId: 'q2' }),
      agentMsg({ content: '答二', runId: 'run-2', turnId: 'run-2' }),
    ];
    const turns = buildTurns(msgs, false);
    expect(turns.map((t) => t.turnId)).toEqual(['q1', 'run-1', 'q2', 'run-2']);
  });
});

describe('P4-1 双拍同构（§四验证目标：刷新 vs 直播轮边界恒同）', () => {
  // 同一事实流：刷新路径 = 投影行（records 携带 turnId）经 toHistoryMessages
  // → historyRowToChatMessage → buildTurns；直播路径 = 等价无键行（帧不带
  // 投影词——双写期直播行 turnId 缺席）走启发。键到场 = 分组升级；
  // 启发域行为不回归（既有测试族全绿即证——此处锁定键路径轮边界）。 
  const records = [
    { role: 'user', content: '问', agent_id: 'user', message_id: 'u1', timestamp: Date.parse('2026-01-01T00:00:01Z'), seq: 1, turnId: 'u1' },
    {
      role: 'agent', content: '', message_id: 'm1', timestamp: Date.parse('2026-01-01T00:00:02Z'), agent_id: 'a', run: 'run1', seq: 2, turnId: 'run1',
      steps: [{
        content: '答', stepId: 'run1:0', reasoning: '想', textBeforeTools: true, ts: 1767225602000,
        toolCalls: [{ id: 't1', name: 'bash', arguments: '{}', result: 'ok' }],
      }],
    },
    { role: 'context', content: '<system-reminder>体</system-reminder>', source: 'skill', label: '已加载技能', agent_id: 'a', message_id: 'ctx-1', timestamp: Date.parse('2026-01-01T00:00:03Z'), seq: 3, anchor: 'm1' },
  ];

  it('刷新路径：投影行 turnId 贯通至 Turn（步行/终稿行/用户行同键并轮）', () => {
    const cm = toHistoryMessages(records as never, 'a~user').map((r) => historyRowToChatMessage(r));
    const turns = buildTurns(cm, false);
    expect(turns.map((t) => t.turnId)).toEqual(['u1', 'run1']);
    const owner = turns.find((t) => t.agent_id === 'a')!;
    expect(owner.steps).toHaveLength(1);
    expect(owner.injects?.[0].label).toBe('已加载技能'); // 键域不扰动注入挂靠（anchor 路径恒同）
  });

  it('上翻窗口截断：跨页同轮同键——键判据不依赖窗口内前邻（跨窗口恒同）', () => {
    // run1 两步行（分页边界从中间切）：尾窗 [step2, final]，前邻缺席
    const tailRecords = [
      {
        role: 'agent', content: '', message_id: 'm1', timestamp: Date.parse('2026-01-01T00:00:03Z'), agent_id: 'a', run: 'run1', seq: 2, turnId: 'run1',
        steps: [{
          content: '步二', stepId: 'run1:1', ts: 1767225603000,
        }],
      },
      { role: 'agent', content: '终稿', message_id: 'm1', timestamp: Date.parse('2026-01-01T00:00:04Z'), agent_id: 'a', run: 'run1', seq: 2, turnId: 'run1' },
    ];
    const cm = toHistoryMessages(tailRecords as never, 'a~user').map((r) => historyRowToChatMessage(r));
    const turns = buildTurns(cm, false);
    // 窗口内步行 + 终稿行同键并轮（启发域同样并轮——单 sender 连续；键域显式恒同）
    expect(turns).toHaveLength(1);
    expect(turns[0].turnId).toBe('run1');
    expect(turns[0].final?.content).toBe('终稿');
  });
});

describe('P4-1 键控终态（cr-1321 判据退役——键域行为锁）', () => {
  it('键同值恒并轮：无键域退化同 sender 并轮——键域显式跨窗口恒同', () => {
    // 同 run 40 分钟间隔（原 sameRun/gapTooLong 域）：键同值并轮。
    const t0 = Date.parse('2026-10-25T14:00:00Z');
    const noKey: ChatMessage[] = [
      agentMsg({ content: '', thinking: '步一', toolCalls: [{ id: 'c1', arguments: '{}', result: '' } as never], timestamp: t0 }),
      agentMsg({ content: '', thinking: '步二', toolCalls: [{ id: 'c2', arguments: '{}', result: '' } as never], timestamp: t0 + 40 * 60_000 }),
    ];
    const unkeyed = buildTurns(noKey, false);
    expect(unkeyed).toHaveLength(1); // 键缺席域退化：同 sender 并轮（间隔判据已删）
    const keyed = buildTurns(noKey.map((m) => ({ ...m, turnId: 'run-x' })), false);
    expect(keyed).toHaveLength(1); // 键同值恒并轮——同一事实流跨窗口不再假拆
  });

  it('键异值恒拆轮（原 runCut 域）：终稿行后异 run 步必拆——键域不削弱 run 边界', () => {
    const keyedIn: ChatMessage[] = [
      agentMsg({ content: 'run1 终稿', runId: 'run-1', turnId: 'run-1' }),
      agentMsg({ content: 'run2 插行平文', runId: 'run-2', turnId: 'run-2' }),
    ];
    const keyed = buildTurns(keyedIn, false);
    expect(keyed).toHaveLength(2); // 键异值拆轮——run 边界（原 runCut 语义由键承接）
    // 键修正面（01a1ba12 历史形态）：终稿行带键 + 异 run 步带键——恒拆不吞：
    const swallowed: ChatMessage[] = [
      agentMsg({ content: 'run1 终稿', turnId: 'run-1' }),
      agentMsg({ content: '', thinking: 'run2 步', toolCalls: [{ id: 'c3', arguments: '{}', result: '' } as never], turnId: 'run-2' }),
    ];
    expect(buildTurns(swallowed, false)).toHaveLength(2); // 键异值恒拆——终稿不再被吞
  });
});


// ── cr-1544：新消息架构行形态行为锁（cr-1485 投递统一 / cr-1520 信封分形 /
// cr-1542 delivery 单轴 / cr-1543 合并消费——账本行形态经真实转换链进
// buildTurns 的分组输出；键控判据不变，此处锁各形态的预期轮边界）──
describe('cr-1544 新消息架构行形态（合并消费 / 排队 sentAt / 事件信封 / 群链）', () => {
  const T0 = Date.parse('2026-12-03T10:00:00Z');
  const iso = (ms: number): string => new Date(ms).toISOString();
  const conv = (recs: unknown[]): ChatMessage[] => toHistoryMessages(recs as never, 'a~user').map((r) => historyRowToChatMessage(r));
  const shape = (turns: Turn[]): string[] => turns.map((t) => `${t.agent_id}${t.turnId ? `(${t.turnId})` : ''}${t.injects?.length ? `+inj${t.injects.map((c) => c.afterStep).join(',')}` : ''}${t.final?.role === 'event' ? '[event]' : ''}`);

  it('合并消费（cr-1543）：N 条用户行 + 1 个 run——每行独立成轮（turnId=message_id），run 一轮', () => {
    const turns = buildTurns(conv([
      { role: 'user', content: '问1', agent_id: 'user', message_id: 'm1', timestamp: T0, turnId: 'm1', seq: 1 },
      { role: 'user', content: '问2', agent_id: 'user', message_id: 'm2', timestamp: T0 + 1000, turnId: 'm2', seq: 4 },
      { role: 'user', content: '问3', agent_id: 'user', message_id: 'm3', timestamp: T0 + 2000, turnId: 'm3', seq: 5 },
      { role: 'assistant', content: '答 1+2+3', agent_id: 'a', run: 'run-m1', turnId: 'run-m1', mergedCount: 3, message_id: 'f1', timestamp: T0 + 3000, seq: 6, steps: [{ content: '答 1+2+3', stepId: 'run-m1:0', ts: T0 + 3000 }] },
    ]), false);
    expect(shape(turns)).toEqual(['user(m1)', 'user(m2)', 'user(m3)', 'a(run-m1)']);
    // 合并回复标注贯通：投影行 mergedCount → 终稿首步 → 链栏「合并回复 N 条」源
    expect(turns[3]!.steps[0]!.assistant.mergedCount).toBe(3);
  });

  it('排队用户行按 sentAt 落在在途 run 之前（cr-1485 时刻单源 × cr-1345 消费点落账）——刷新路径行序', () => {
    const turns = buildTurns(conv([
      { role: 'user', content: '问1', agent_id: 'user', message_id: 'm1', timestamp: T0, turnId: 'm1', seq: 1 },
      { role: 'user', content: '问2（排队，sentAt 早于 run-1 收束）', agent_id: 'user', message_id: 'm2', timestamp: T0 + 30_000, turnId: 'm2', seq: 9 },
      { role: 'assistant', content: '', agent_id: 'a', run: 'run-1', turnId: 'run-1', message_id: 'f1', timestamp: T0 + 40_000, seq: 2, steps: [{ content: '答1', stepId: 'run-1:0', ts: T0 + 40_000 }] },
      { role: 'assistant', content: '答2', agent_id: 'a', run: 'run-2', turnId: 'run-2', message_id: 'f2', timestamp: T0 + 70_000, seq: 10, steps: [{ content: '答2', stepId: 'run-2:0', ts: T0 + 70_000 }] },
    ]), false);
    // 时间真实（用户发送时刻）；两 agent 轮连续——因果视觉关系由 mergedCount 标注补回
    expect(shape(turns)).toEqual(['user(m1)', 'user(m2)', 'a(run-1)', 'a(run-2)']);
  });

  it('事件信封独立轮（queue / plan=run——context+event 行无 run 键 → 分隔符 = 轮边界，cr-946）', () => {
    const turns = buildTurns(conv([
      { role: 'event', content: '定时任务到点', agent_id: 'a', message_id: 'ev1', timestamp: T0, source: 'event', seq: 1 },
      { role: 'assistant', content: '做完一件事', agent_id: 'a', run: 'run-ev1', turnId: 'run-ev1', message_id: 'f1', timestamp: T0 + 5000, seq: 2, steps: [{ content: '做完一件事', stepId: 'run-ev1:0', ts: T0 + 5000 }] },
    ]), false);
    expect(shape(turns)).toEqual(['system[event]', 'a(run-ev1)']);
  });

  it('事件信封 steer 并入在途 run（journal-inject 物化 inject 行带 run 键 → 挂轮不拆）', () => {
    const turns = buildTurns(conv([
      { role: 'user', content: '问1', agent_id: 'user', message_id: 'm1', timestamp: T0, turnId: 'm1', seq: 1 },
      { role: 'assistant', content: '', agent_id: 'a', run: 'run-1', turnId: 'run-1', message_id: 'f1', timestamp: T0 + 10_000, seq: 4, steps: [{ content: '', stepId: 'run-1:0', ts: T0 + 10_000, reasoning: '想', toolCalls: [{ id: 'c1', name: 'bash', arguments: '{}', result: 'ok' }] }, { content: '终稿', stepId: 'run-1:1', ts: T0 + 30_000 }] },
      { role: 'context', content: '宿主已重启完成', source: 'inject', label: '已重启', agent_id: 'a', run: 'run-1', message_id: 'inj-1', timestamp: T0 + 20_000, bytes: 8, seq: 3 },
    ]), false);
    expect(shape(turns)).toEqual(['user(m1)', 'a(run-1)+inj1']);
  });

  it('群链（cr-1325）：成员终稿行带 turnId=run 异值拆轮；入站行带 turnId=行锚同 sender 连发亦拆轮（cr-1555：无键并轮曾吞行）', () => {
    const rows = [
      { role: 'agent', content: '群消息1', agent_id: 'bob', id: 'g1', turnId: 'g1', timestamp: T0 },
      { role: 'agent', content: '群消息2', agent_id: 'bob', id: 'g2', turnId: 'g2', timestamp: T0 + 1000 },
      { role: 'agent', content: '群答', agent_id: 'alice', runId: 'run-g', turnId: 'run-g', message_id: 'f1', timestamp: T0 + 2000 },
      { role: 'agent', content: '群答2', agent_id: 'alice', runId: 'run-g2', turnId: 'run-g2', message_id: 'f2', timestamp: T0 + 3000 },
    ].map((r) => historyRowToChatMessage(r as never, { idPrefix: 'grp' }));
    expect(shape(buildTurns(rows, false))).toEqual(['bob(g1)', 'bob(g2)', 'alice(run-g)', 'alice(run-g2)']);
  });

  it('跨 sender 同键：sender 判据独立拆轮（cr-1544 keyedBreak 冗余折叠的行为锁）', () => {
    const turns = buildTurns(conv([
      { role: 'agent', content: 'A 说', agent_id: 'alpha', message_id: 'k1', timestamp: T0, turnId: 'k1' },
      { role: 'agent', content: 'B 说（同键异 sender）', agent_id: 'beta', message_id: 'k1b', timestamp: T0 + 1, turnId: 'k1' },
    ]), false);
    expect(shape(turns)).toEqual(['alpha(k1)', 'beta(k1)']);
  });

  it('mergedCount 透传链：toHistoryMessages 首步挂载 → historyRowToChatMessage → buildTurns steps', () => {
    const [step] = toHistoryMessages([{ role: 'assistant', content: '', agent_id: 'a', run: 'run-x', turnId: 'run-x', mergedCount: 2, message_id: 'f', timestamp: T0, steps: [{ content: '答', stepId: 'run-x:0', ts: T0 }, { content: '', stepId: 'run-x:1', ts: T0 + 1 }] }] as never, 'a~user');
    expect(step?.mergedCount).toBe(2); // 首步
    expect(toHistoryMessages([{ role: 'assistant', content: '', agent_id: 'a', run: 'run-x', turnId: 'run-x', mergedCount: 2, message_id: 'f', timestamp: T0, steps: [{ content: '答', stepId: 'run-x:0', ts: T0 }, { content: '', stepId: 'run-x:1', ts: T0 + 1 }] }] as never, 'a~user')[1]?.mergedCount).toBeUndefined(); // 非首步不挂
    const cm = historyRowToChatMessage({ role: 'agent', content: '答', agent_id: 'a', runId: 'run-x', turnId: 'run-x', mergedCount: 2, message_id: 'f', timestamp: T0 });
    expect(cm.mergedCount).toBe(2);
    const turns = buildTurns([cm], false);
    expect(turns[0]!.steps[0]!.assistant.mergedCount).toBe(2);
  });

  // cr-1618：非正常收束标注透传链（读侧投影 finish / finishLabel → 历史首步 → 轮步；
  // 零步终稿行〔起跑前拦截〕直接挂行）。标注是词表单源的直出，前端不自建词表。
  it('finishLabel 透传链（cr-1618）：首步挂载 → historyRowToChatMessage → buildTurns steps；无步终稿行直接挂', () => {
    const rows = toHistoryMessages([{ role: 'assistant', content: '', agent_id: 'a', run: 'run-x', turnId: 'run-x', finish: 'max-steps', finishLabel: '步数预算耗尽', message_id: 'f', timestamp: T0, steps: [{ content: '答', stepId: 'run-x:0', ts: T0 }, { content: '', stepId: 'run-x:1', ts: T0 + 1 }] }] as never, 'a~user');
    expect(rows[0]).toMatchObject({ finish: 'max-steps', finishLabel: '步数预算耗尽' }); // 首步
    expect(rows[1]?.finishLabel).toBeUndefined(); // 非首步不挂
    const cm = historyRowToChatMessage({ role: 'agent', content: '答', agent_id: 'a', runId: 'run-x', turnId: 'run-x', finish: 'max-steps', finishLabel: '步数预算耗尽', message_id: 'f', timestamp: T0 });
    expect(cm).toMatchObject({ finish: 'max-steps', finishLabel: '步数预算耗尽' });
    expect(buildTurns([cm], false)[0]!.steps[0]!.assistant.finishLabel).toBe('步数预算耗尽');
    const [plain] = toHistoryMessages([{ role: 'assistant', content: '拦截说明', agent_id: 'a', run: 'run-v', turnId: 'run-v', finish: 'veto', finishLabel: '起跑前被拦截', message_id: 'fv', timestamp: T0 }] as never, 'a~user');
    expect(plain).toMatchObject({ content: '拦截说明', finish: 'veto', finishLabel: '起跑前被拦截' });
  });

  // cr-1588：排队信（run 在途时发出、消费点落账）的发送时刻早于落账时刻——
  // 展示排序键 = deliveredAt ?? timestamp，否则它会插到在途 run 的终稿之前
  // （展示序 ≠ 落账序）。
  it('cr-1588：排队用户行按送达时刻落在终稿之后（展示序 = 落账序）', () => {
    const T = Date.parse('2026-12-04T10:00:00Z');
    const iso = (ms: number): string => new Date(ms).toISOString();
    const rows = toHistoryMessages([
      { role: 'user', content: '问一', agent_id: 'user', message_id: 'm1', timestamp: T, deliveredAt: T, turnId: 'm1', seq: 1 },
      { role: 'assistant', content: '答一', agent_id: 'a', run: 'run-1', turnId: 'run-1', message_id: 'f1', timestamp: T + 9000, deliveredAt: T + 5000, seq: 3, steps: [{ content: '答一', stepId: 'run-1:0', ts: T + 9000 }] },
      // 排队第二问：发送时刻 10:00:03（早于答一），落账在答一之后
      { role: 'user', content: '问二', agent_id: 'user', message_id: 'm2', timestamp: T + 3000, deliveredAt: T + 5002, turnId: 'm2', seq: 5 },
    ] as never, 'a~user');
    expect(rows.map((r) => r.content)).toEqual(['问一', '答一', '问二']);
  });
});