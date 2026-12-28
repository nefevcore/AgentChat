// ============================================================
// inject-slots.test.ts —— 轮内注入卡落位分流
//
// ① 纯函数 splitInjectSlots：链内 / 链尾判据与越界钳制；
// ② 端到端锁（生产码同链 toHistoryMessages → historyRowToChatMessage →
//    buildTurns → chainSteps → splitInjectSlots）：归档轮——「归档整理请求」
//    是链内卡（链头），「归档总结」是链尾卡（run 收束后落账，账本里排在
//    终稿行之后，不随链栏折叠隐藏）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { splitInjectSlots } from '../client/Message/injectSlots.ts';
import { toHistoryMessages } from '../client/historyApi.ts';
import { buildTurns, chainSteps, historyRowToChatMessage } from '../client/feed.ts';
import type { InjectCard } from '../client/types.ts';

const card = (label: string, afterStep?: number): InjectCard => ({ label, key: 'k-' + label, ...(afterStep !== undefined ? { afterStep } : {}) });

describe('splitInjectSlots：链内 / 链尾分流', () => {
  it('afterStep < 步数 → 链内按位分组（缺省 0 = 链头）', () => {
    const s = splitInjectSlots([card('请求'), card('中途', 1), card('链头二', 0)], 2);
    expect([...s.inChain.keys()]).toEqual([0, 1]);
    expect(s.inChain.get(0)!.map((c) => c.label)).toEqual(['请求', '链头二']);
    expect(s.inChain.get(1)!.map((c) => c.label)).toEqual(['中途']);
    expect(s.afterFinal).toEqual([]);
  });

  it('afterStep ≥ 步数 → 链尾（run 收束后注入），保持输入序', () => {
    const s = splitInjectSlots([card('总结', 2), card('便签', 5), card('链内', 1)], 2);
    expect(s.afterFinal.map((c) => c.label)).toEqual(['总结', '便签']);
    expect([...s.inChain.keys()]).toEqual([1]);
  });

  it('步数为 0（纯文本轮）：一切卡皆轮头（渲染在回复之前）——afterStep=0 是唤醒材料不是收束后注入', () => {
    const s = splitInjectSlots([card('系统状态', 0), card('日期锚', 0)], 0);
    expect(s.beforeFinal.map((c) => c.label)).toEqual(['系统状态', '日期锚']);
    expect(s.afterFinal).toEqual([]);
    expect(s.inChain.size).toBe(0);
    expect(splitInjectSlots(undefined, 0).beforeFinal).toEqual([]);
    expect(splitInjectSlots([card('负', -3)], 2).inChain.get(0)).toHaveLength(1);
  });
});

describe('端到端：归档轮注入卡落位（01a254ae 现场形态）', () => {
  const RUN = 'run-archive-run-1796722031299';
  // session/history 响应里的三行（截字段——键名与序取自现场）
  const records = [
    { role: 'context', source: 'archive-review-request', content: '[归档整理] 你与「用户」的会话…', label: '归档整理请求',
      message_id: 'archive-run-1796722031299', timestamp: 1796722031323, seq: 1089, run: RUN, anchor: '' },
    { role: 'assistant', content: '', message_id: 'reply-archive-run-1796722031299', timestamp: 1796722072637, seq: 1094, run: RUN, turnId: RUN, stepsSummary: true, steps: [
      { stepId: RUN + ':0', ts: 1796722061263, content: '', toolCalls: [{ id: 'call_1c1d9b2c2697421d901d4ca6', name: 'run_code', arguments: '{"code":"…"}', result: { ok: true, output: { summary: { calls: 1, ok: 1, failed: 0 } } } },
        { id: 'call_1c1d9b2c2697421d901d4ca6#1', name: 'session_digest', subcall: true, arguments: '{"text":"…"}', result: { ok: true, output: { committed: true } } }] },
      { stepId: RUN + ':1', ts: 1796722072615, content: '归档总结已提交（`committed: true`）。系统会自动归档。', toolCalls: [] },
    ] },
    { role: 'context', source: 'archive-summary', content: '## 会话总结（01a254ae）', label: '归档总结',
      message_id: 'archive-run-1796722031299-summary', timestamp: 1796722072993, seq: 1098, anchor: 'reply-archive-run-1796722031299' },
  ];

  it('「归档整理请求」= 链头卡；「归档总结」= 链尾卡（终稿之后，不随链栏折叠）', () => {
    const rows = toHistoryMessages(records as never, '01a254ae');
    const turns = buildTurns(rows.map((r) => historyRowToChatMessage(r)));
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    const steps = chainSteps(turn.steps);
    expect(steps).toHaveLength(2);
    const slots = splitInjectSlots(turn.injects, steps.length);
    // 请求行按 run 键挂轮头 → afterStep=0
    expect(slots.inChain.get(0)?.map((c) => c.label)).toEqual(['归档整理请求']);
    // 总结行落在终稿之后（afterStep=2=步数）→ 链尾：渲染在终稿气泡之后
    expect(slots.afterFinal.map((c) => c.label)).toEqual(['归档总结']);
    expect(slots.afterFinal[0]!.content).toContain('## 会话总结');
    // 链内只有一组：总结行落在链尾，不落链体
    expect(slots.inChain.size).toBe(1);
    expect(slots.beforeFinal).toEqual([]);
  });

  it('纯文本轮的「系统状态变化」是轮头卡', () => {
    const RUN = 'run-send-1796725660084-q8us';
    const records = [
      { role: 'context', source: 'system-event', content: '[系统状态] 自你上次活跃后系统发生如下变化…', label: '系统状态变化',
        message_id: 'inj-mxek4an2-wsmatk', timestamp: 1796725660815, seq: 50, run: RUN },
      { role: 'assistant', content: 'readback 的核心作用是让模型确认替换实际落在了哪。', message_id: 'reply-' + RUN, timestamp: 1796725672000, seq: 51, run: RUN, turnId: RUN, stepsSummary: true, steps: [
        { stepId: RUN + ':0', ts: 1796725672000, content: 'readback 的核心作用是让模型确认替换实际落在了哪。', toolCalls: [] },
      ] },
    ];
    const rows = toHistoryMessages(records as never, '01a254e0');
    const turns = buildTurns(rows.map((r) => historyRowToChatMessage(r)));
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(chainSteps(turn.steps)).toHaveLength(0); // 纯文本轮（无链栏）
    const slots = splitInjectSlots(turn.injects, 0);
    expect(slots.beforeFinal.map((c) => c.label)).toEqual(['系统状态变化']);
    expect(slots.afterFinal).toEqual([]);
  });
});

// ============================================================
// cr-2141 2026-12-28 —— 链头 / 轮头位合成组（groupInjectCards）+ 占位轮端到端
// ============================================================
import { computed } from 'vue';
import { registerInjectCardView } from '../client/injectCardViews.ts';
import { groupInjectCards, isInjectGroup, type InjectGroup } from '../client/Message/injectSlots.ts';
import { useTurnDisplayItems } from '../client/useTurnDisplayItems.ts';

describe('groupInjectCards：连续通用材料卡合成一组', () => {
  const g = (label: string, kind = 'skill', extra: Record<string, unknown> = {}): InjectCard => ({ label, key: 'k-' + label, kind, ...extra });
  const shape = (entries: ReturnType<typeof groupInjectCards>): string[] =>
    entries.map((e) => (isInjectGroup(e) ? `组(${e.cards.map((c) => c.label).join('+')})` : e.label));

  it('连续 ≥2 张通用卡并为一组（账本序保持，key = 首卡派生）；单张原样透传', () => {
    const out = groupInjectCards([g('时间信息', 'datetime'), g('MCP 服务器', 'mcp'), g('技能目录'), g('执行者角色清单', 'executor')]);
    expect(out).toHaveLength(1);
    expect(isInjectGroup(out[0])).toBe(true);
    const grp = out[0] as InjectGroup;
    expect(grp.cards.map((c) => c.label)).toEqual(['时间信息', 'MCP 服务器', '技能目录', '执行者角色清单']);
    expect(grp.key).toBe('ing-k-时间信息'); // 组键 = ing- + 首卡键（与单卡键族不撞）
    expect(groupInjectCards([g('单')])).toEqual([g('单')]);
    expect(groupInjectCards(undefined)).toEqual([]);
  });

  it('专用视图卡 / 载荷卡 / 附件卡 / error 卡不进组——切断两侧各自成组；专用视图撤销（行摘除）回落可合成', () => {
    const off = registerInjectCardView('durable-interaction', { template: '<div/>' } as never);
    try {
      const out = groupInjectCards([
        g('时间信息', 'datetime'), g('问答', 'durable-interaction'), g('技能目录'),
        g('载荷卡', 'x', { payload: {} }),
        g('图片卡', 'x', { files: [{ text: '/tmp/a.png', filename: 'a.png' }] }),
        g('出错了', 'error'),
        g('执行者角色清单', 'executor'), g('MCP 服务器', 'mcp'),
      ]);
      expect(shape(out)).toEqual(['时间信息', '问答', '技能目录', '载荷卡', '图片卡', '出错了', '组(执行者角色清单+MCP 服务器)']);
    } finally { off(); }
    expect(shape(groupInjectCards([g('时间信息', 'datetime'), g('问答', 'durable-interaction')]))).toEqual(['组(时间信息+问答)']);
  });
});

describe('端到端：占位轮 / 链头位的合成渲染单元', () => {
  const R = 'run-1';
  const user = { id: 'u1', role: 'user', content: '问', agent_id: 'user', timestamp: 500 } as never;
  const mat = (id: string, ts: number, kind: string, label: string) => ({
    id, role: 'event', content: label, agent_id: 'a', timestamp: ts, source: { kind }, contextContent: '正文 ' + label, runId: R,
  } as never);
  const four = () => [mat('i1', 600, 'datetime', '时间信息'), mat('i2', 601, 'mcp', 'MCP 服务器'), mat('i3', 602, 'skill', '技能目录'), mat('i4', 603, 'executor', '执行者角色清单')];

  it('run 首步前到窗的 4 张材料 → 占位轮（零步）beforeFinal 合成一组；首步到达后同轮键、同组转链头', () => {
    const pending = buildTurns([user, ...four()], true).find((t) => t.agent_id === 'a')!;
    expect(chainSteps(pending.steps)).toHaveLength(0);
    const slots0 = splitInjectSlots(pending.injects, 0);
    expect(slots0.inChain.size).toBe(0);
    const entries0 = groupInjectCards(slots0.beforeFinal);
    expect(entries0).toHaveLength(1);
    expect(isInjectGroup(entries0[0]) && entries0[0].cards.length).toBe(4);

    const stepRow = { id: 's1', role: 'agent', content: '', thinking: '想', agent_id: 'a', timestamp: 900, toolCalls: [], runId: R, turnId: R } as never;
    const live = buildTurns([user, ...four(), stepRow], true).find((t) => t.agent_id === 'a')!;
    expect(live.turnId).toBe(pending.turnId); // 渲染 key 稳定
    const slots1 = splitInjectSlots(live.injects, chainSteps(live.steps).length);
    expect(slots1.beforeFinal).toEqual([]);
    expect(slots1.inChain.get(0)).toHaveLength(4);
    const entries1 = groupInjectCards(slots1.inChain.get(0));
    expect(entries1).toHaveLength(1);
    expect(isInjectGroup(entries1[0]) && entries1[0].cards.map((c) => c.label)).toEqual(['时间信息', 'MCP 服务器', '技能目录', '执行者角色清单']);
  });

  it('降级位（无 agent 轮可挂、归属 system）的连续材料 → useTurnDisplayItems 单个合成 item', () => {
    const sys = (id: string, ts: number, kind: string, label: string) => ({ id, role: 'event', content: label, agent_id: 'system', timestamp: ts, source: { kind }, runId: 'run-x' } as never);
    const turns = buildTurns([sys('i1', 600, 'datetime', '时间信息'), sys('i2', 601, 'mcp', 'MCP 服务器')]);
    expect(turns.map((t) => t.agent_id)).toEqual(['system']);
    const items = useTurnDisplayItems(computed(() => turns)).value;
    const inj = items.filter((i) => i.type === 'inject');
    expect(inj).toHaveLength(1);
    expect(inj[0]!.injects?.map((c) => c.label)).toEqual(['时间信息', 'MCP 服务器']);
    expect(inj[0]!.inject).toBeUndefined();
  });
});
