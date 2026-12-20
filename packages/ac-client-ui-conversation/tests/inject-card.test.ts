// ============================================================
// inject-card.test.ts —— 注入卡链路（2026-09-26 注入卡·数据层归位）
//
// 覆盖三面：
//   1. toHistoryMessages：注入型 context 行保留正文（contextContent）；
//      机制行（source:event/error）不带。
//   2. buildTurns 注入行挂轮（数据层）：run 中途注入不拆轮原位挂
//      （afterStep=步序）；cur 空/ viewer 轮暂存挂下一轮头；无轮降级
//      system 空轮 → useTurnDisplayItems 独立卡 item；机制行维持分隔。
//   3. 真实管线回归：pairMessageToChatMessage 透传（子代理视图路径）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { computed } from 'vue';
import { toHistoryMessages } from '../client/historyApi.ts';
import { buildTurns, historyRowToChatMessage, isAskAnswer } from '../client/feed.ts';
import { registerInjectCardView } from '../client/injectCardViews.ts';
import { useTurnDisplayItems } from '../client/useTurnDisplayItems.ts';
import { VIEWER_ID } from '../client/viewer.ts';

const INJ_BODY = '<system-reminder>技能正文</system-reminder>';

describe('toHistoryMessages：注入行正文透传', () => {
  it('注入型行（source:skill）带 contextContent，label 仍是行文案', () => {
    const rows = [{ role: 'context', content: INJ_BODY, source: 'skill', label: '已加载技能 demo', agent_id: 'a', message_id: 'ctx-1', timestamp: 1000, seq: 1 }];
    const out = toHistoryMessages(rows as never, 'a~user');
    const ev = out.find((m) => m.role === 'event')!;
    expect(ev).toBeTruthy();
    expect(ev.contextContent).toBe(INJ_BODY);
    expect(ev.content).toBe('已加载技能 demo');
  });

  it('机制行（source:event 无 label）与错误行不带——维持分隔符通道', () => {
    const rows = [
      { role: 'context', content: '定时触发', source: 'event', agent_id: 'a', message_id: 'e1', timestamp: 1000, seq: 1 },
      { role: 'context', content: 'LLM 失败', source: 'error', agent_id: 'a', message_id: 'e2', timestamp: 1100, seq: 2 },
    ];
    const out = toHistoryMessages(rows as never, 'a~user');
    for (const m of out) expect(m.contextContent).toBeUndefined();
  });

  it('会话设置变更通知行（cr-889：source:event + label/content 双在场）卡片化——正文透传 contextContent', () => {
    const rows = [{
      role: 'context',
      content: '[会话设置] 工具调用模式已切换：程序化——一切工具调用经 run_code 编排完成，不再逐个直调。',
      source: 'event', label: '会话设置变更', agent_id: 'a', message_id: 'e3',
      timestamp: 1000, seq: 3,
    }];
    const out = toHistoryMessages(rows as never, 'a~user');
    const ev = out.find((m) => m.role === 'event')!;
    expect(ev).toBeTruthy();
    expect(ev.contextContent).toBe(rows[0].content);
    expect(ev.content).toBe('会话设置变更');
    // 经 buildTurns + useTurnDisplayItems → 注入卡（与 skill 行同通道）
    const turns = buildTurns([{ ...ev, id: 'live-1' } as never]);
    const deg = turns.find((t) => t.agent_id === 'system');
    expect(deg?.injects?.length).toBe(1);
    expect(deg?.injects?.[0].content).toBe(rows[0].content);
    expect(deg?.injects?.[0].label).toBe('会话设置变更');
    // 机制 event 行（无注载体）维持分隔符轮，不卡片化
    const mech = buildTurns([{ id: 't1', role: 'event', content: '定时触发', agent_id: 'system', timestamp: 1000, source: { kind: 'event' } } as never]);
    expect(mech[0].final?.role).toBe('event');
  });
});

// —— buildTurns 挂轮（数据层归位）：直播消息形态构造 ——

/** 注入 event 行（直播 showEventNotice 产物同形） */
const injMsg = (id: string, ts: number, content?: string) => ({
  id, role: 'event', content: '已加载技能 demo', agent_id: 'system', timestamp: ts,
  source: { kind: 'skill' },
  ...(content !== undefined ? { contextContent: content } : {}),
} as never);

/** agent 步消息（流式内部形态） */
const stepMsg = (id: string, ts: number, agentId = 'a') => ({
  id, role: 'agent', content: '', thinking: '思考', agent_id: agentId, timestamp: ts, toolCalls: [],
} as never);

describe('buildTurns：注入行挂轮（数据层）', () => {
  it('run 中途注入不拆轮——单轮承载，afterStep=注入时刻已积步数', () => {
    const turns = buildTurns([
      stepMsg('s1', 1000),      // 步1（已思考）
      injMsg('c1', 1500, INJ_BODY), // mid-run 注入（步1 后）
      stepMsg('s2', 2000),      // 步2（已思考）
    ]);
    expect(turns.length).toBe(1); // ← 核心断言：不拆成两个「思考过程」轮
    expect(turns[0].injects?.length).toBe(1);
    expect(turns[0].injects?.[0].afterStep).toBe(1); // 挂步1 之后
    expect(turns[0].injects?.[0].content).toBe(INJ_BODY);
    expect(turns[0].steps.length).toBe(2);
  });

  it('收束后注入（下一 run 前）→ 挂前轮链尾（时间线原位：注入发生在该 run 后）', () => {
    const turns = buildTurns([
      stepMsg('s1', 1000),
      { id: 'f1', role: 'agent', content: '终稿', thinking: '', agent_id: 'a', timestamp: 1200, toolCalls: [] } as never,
      injMsg('c1', 1500),
      { id: 's2', role: 'agent', content: '', thinking: '新run思考', agent_id: 'b', timestamp: 2000, toolCalls: [] } as never,
    ]);
    // s1+f1 同轮（sender a）；s2 异 sender 另起轮
    expect(turns.length).toBe(2);
    expect(turns[0].injects?.length).toBe(1); // 挂前轮（注入时刻的在场轮）
    expect(turns[0].injects?.[0].afterStep).toBe(2); // 链尾（已积 2 条消息后）
    expect(turns[1].injects).toBeUndefined();
  });

  it('viewer 轮在场（pre-run 手势注入）→ 暂存挂下一 agent 轮头部', () => {
    const turns = buildTurns([
      { id: 'u1', role: 'user', content: '/demo', agent_id: VIEWER_ID.value, timestamp: 1000 } as never,
      injMsg('c1', 1100),
      stepMsg('s1', 2000),
    ]);
    expect(turns.length).toBe(2); // 用户轮 + agent 轮
    expect(turns[0].injects).toBeUndefined(); // 不挂用户轮
    expect(turns[1].injects?.length).toBe(1);
    expect(turns[1].injects?.[0].afterStep).toBe(0);
  });

  it('前后皆无 agent 轮 → system 空轮降级承载（渲染层转独立卡）', () => {
    const turns = buildTurns([injMsg('c1', 1000, INJ_BODY)]);
    const deg = turns.find((t) => t.agent_id === 'system');
    expect(deg?.injects?.length).toBe(1);
  });

  it('机制行（source:event）维持 event 分隔轮，不卡片化', () => {
    const turns = buildTurns([
      { id: 't1', role: 'event', content: '定时触发', agent_id: 'system', timestamp: 1000, source: { kind: 'event' } } as never,
    ]);
    expect(turns[0].final?.role).toBe('event');
    expect(turns[0].injects).toBeUndefined();
  });
});

// ── cr-1565：delivery 矩阵渲染归位——分隔行 ⟺ 事件行且 delivery≠silent ──
describe('cr-1565 事件行 delivery 矩阵', () => {
  const ev = (id: string, ts: number, content: string, extra: Record<string, unknown> = {}) =>
    ({ id, role: 'event', content, agent_id: 'system', timestamp: ts, source: { kind: 'event' }, ...extra } as never);

  it('steer / queue / 存量（无 delivery）事件行维持分隔轮（轮边界）', () => {
    for (const d of ['steer', 'queue', undefined]) {
      const turns = buildTurns([stepMsg('s1', 1000), ev('t1', 1500, '定时触发', d !== undefined ? { delivery: d } : {}), stepMsg('s2', 2000)]);
      const sep = turns.find((t) => t.final?.role === 'event');
      expect(sep, 'delivery=' + String(d)).toBeTruthy();
      expect(turns.find((t) => t.injects?.length)).toBeUndefined();
    }
  });

  it('silent 便签不拆轮：挂进在场轮（首行作标题、全文进展开体、kind = origin）', () => {
    const turns = buildTurns([
      stepMsg('s1', 1000),
      ev('n1', 1500, '[群聊提示] 上一轮未调用 send_group\n第二行细节', { delivery: 'silent', origin: 'mechanism' }),
      stepMsg('s2', 2000),
    ]);
    expect(turns.length).toBe(1); // 不拆轮
    const cards = turns[0]?.injects ?? [];
    expect(cards.length).toBe(1);
    const card = cards[0];
    expect(card?.afterStep).toBe(1);
    expect(card?.label).toBe('[群聊提示] 上一轮未调用 send_group');
    expect(card?.content).toBe('[群聊提示] 上一轮未调用 send_group\n第二行细节');
    expect(card?.kind).toBe('mechanism');
  });

  it('silent 便签收束后到达 → 挂前轮链尾；单行便签标题即正文、无展开体', () => {
    const turns = buildTurns([
      stepMsg('s1', 1000),
      { id: 'f1', role: 'agent', content: '终稿', thinking: '', agent_id: 'a', timestamp: 1200, toolCalls: [] } as never,
      ev('n1', 1500, '会话设置已变更', { delivery: 'silent', origin: 'mechanism' }),
    ]);
    expect(turns.length).toBe(1);
    const card = (turns[0]?.injects ?? [])[0];
    expect(card?.afterStep).toBe(2);
    expect(card?.label).toBe('会话设置已变更');
    expect(card?.content).toBeUndefined();
  });

  it('历史路径：toHistoryMessages 透传 delivery/origin，silent 行同判定', () => {
    const rows = [
      { role: 'context', source: 'event', delivery: 'silent', origin: 'timer', content: '到期提醒', agent_id: 'a', message_id: 'e1', timestamp: 1000, seq: 1 },
      { role: 'context', source: 'event', delivery: 'steer', origin: 'job', content: '任务完成', agent_id: 'a', message_id: 'e2', timestamp: 2000, seq: 2 },
      // cr-1578：子 Agent 回执与 job 回执同形（context/event，origin:'job'，steer——cr-1765 修订词面）
      { role: 'context', source: 'event', delivery: 'steer', origin: 'job', content: '[子 Agent x 完成]\n结果', agent_id: 'a', message_id: 'e3', timestamp: 2500, seq: 3 },
    ];
    const out = toHistoryMessages(rows as never, 'a~user');
    expect(out.find((m) => m.role === 'event' && m.delivery === 'silent')).toMatchObject({ origin: 'timer' });
    expect(out.find((m) => m.message_id === 'e3')).toMatchObject({ role: 'event', origin: 'job', delivery: 'steer' });
    // toHistoryMessages 输出（HistoryRow）是 buildTurns 的合法输入（生产码同链）——
    // 两侧 id/message_id 命名差异是既存类型摩擦，测试面按实际契约断言
    const turns = buildTurns([...out, stepMsg('s1', 3000)] as never);
    // silent 挂轮成卡；steer 行是轮边界（分隔）——job 与 subagent 回执同渲染位
    expect(turns.find((t) => t.final?.role === 'event')?.final?.content).toBe('任务完成');
    expect(turns.some((t) => t.final?.role === 'event' && t.final.content.includes('[子 Agent x 完成]'))).toBe(true);
    expect((turns.find((t) => t.injects?.length)?.injects ?? [])[0]).toMatchObject({ label: '到期提醒', kind: 'timer' });
  });

  // cr-1579：steer 事件行的直播帧词汇（source='event' + origin 词）——卡 kind 取 origin，
  // 非事件行（source=注入决策词如 skill）仍取 source 自身；两路不得互相污染。
  it('cr-1579：事件行卡 kind 取 origin（subagent 图标可达），注入决策词行取 source', () => {
    const msgs = toHistoryMessages([
      { role: 'context', source: 'event', delivery: 'silent', origin: 'subagent', content: '[子 Agent x 完成]\n结果', agent_id: 'a', message_id: 'i1', timestamp: 1000, seq: 1 },
      { role: 'context', source: 'skill', content: '技能正文', agent_id: 'a', message_id: 'i2', timestamp: 2000, seq: 2 },
    ] as never, 'a~user');
    const turns = buildTurns([...msgs, stepMsg('s1', 3000)] as never);
    const cards = turns.flatMap((t) => t.injects ?? []);
    expect(cards.find((c) => c.label === '[子 Agent x 完成]')).toMatchObject({ kind: 'subagent' });
    expect(cards.find((c) => c.label === '技能正文')).toMatchObject({ kind: 'skill' });
  });
});

describe('useTurnDisplayItems：降级轮 → 独立卡 item', () => {
  it('system 空轮 injects 逐卡转独立 item', () => {
    const turns = buildTurns([injMsg('c1', 1000, INJ_BODY)]);
    const items = useTurnDisplayItems(computed(() => turns)).value;
    const inj = items.find((i) => i.type === 'inject');
    expect(inj?.inject?.label).toBe('已加载技能 demo');
    expect(inj?.inject?.content).toBe(INJ_BODY);
  });
});

describe('真实管线回归：historyRowToChatMessage 透传', () => {
  it('注入 event 行经历史行转换保留 source/contextContent（pair 只读视图路径）', () => {
    const rows = [{ role: 'context', content: INJ_BODY, source: 'skill', label: '已加载技能 demo', agent_id: 'a', message_id: 'ctx-1', timestamp: 1000, seq: 1 }];
    const out = toHistoryMessages(rows as never, 'a~user');
    const cm = historyRowToChatMessage(out[0] as never, { idPrefix: 'pair', fallbackAgentId: 'a' });
    expect(cm.source?.kind).toBe('skill');
    expect(cm.contextContent).toBe(INJ_BODY);
    // 经 buildTurns：单轮挂靠（历史路径与直播同构）
    const turns = buildTurns([cm, stepMsg('s1', 2000)]);
    expect(turns.filter((t) => t.steps.length > 0).length).toBe(1);
    expect(turns.find((t) => t.steps.length > 0)?.injects?.length).toBe(1);
  });

  it('问答卡载荷经 toHistoryMessages → pair 转换保留 payload（outcome 判据链——回执卡标题不退化为发起态）', () => {
    const rows = [{
      role: 'context', content: '[系统通知] 已收到用户回答…', source: 'durable-interaction', label: '已收到用户回答',
      agent_id: 'a', message_id: 'ctx-ans', timestamp: 1000, seq: 1,
      payload: { questions: [{ question: '选哪个？', options: ['A', 'B'] }], answers: ['A'], outcome: 'answered' },
    }];
    const out = toHistoryMessages(rows as never, 'a~user');
    const ev = out.find((m) => m.role === 'event')!;
    expect(ev.payload).toMatchObject({ outcome: 'answered' });
    // pair 转换（子代理视图路径）不丢 payload——AskCard outcome 判据
    const cm = historyRowToChatMessage(ev as never, { idPrefix: 'pair', fallbackAgentId: 'a' });
    expect(cm.payload).toMatchObject({ outcome: 'answered', answers: ['A'] });
    // buildTurns 注入卡携带 payload（InjectCard 数据面完整）
    const turns = buildTurns([cm, stepMsg('s1', 2000)]);
    const inj = turns.find((t) => t.steps.length > 0)?.injects?.[0];
    expect(inj?.payload?.outcome).toBe('answered');
  });
});

describe('锚挂靠（cr-1132——投影层锚定，启发式坍缩）', () => {
  /** 历史路径消息（historyRowToChatMessage 产物形态——persistedMsgId/anchor 在场） */
  const histMsg = (o: Partial<import('../client/types.ts').ChatMessage> & { id: string; role: string; timestamp: number }): any => ({
    agent_id: 'a', ...o,
  });

  it('锚目标在窗口内（卡后）→ 挂目标轮头（afterStep=0）', () => {
    const turns = buildTurns([
      histMsg({ id: 'u1', role: 'user', content: '问', agent_id: VIEWER_ID.value, persistedMsgId: 'u1', timestamp: 1000 }),
      { id: 'c1', role: 'event', content: '记忆注入', agent_id: 'system', timestamp: 1100, contextContent: '体', source: { kind: 'memory-snapshot' }, anchor: 'a1' } as never,
      histMsg({ id: 'a1s0', role: 'agent', content: '', thinking: '想', agent_id: 'a', persistedMsgId: 'a1', timestamp: 2000, toolCalls: [] }),
    ]);
    expect(turns.filter((t) => t.agent_id === 'a').length).toBe(1);
    const owner = turns.find((t) => t.agent_id === 'a')!;
    expect(owner.injects?.length).toBe(1);
    expect(owner.injects?.[0].afterStep).toBe(0);
    expect(turns.find((t) => t.agent_id === 'system')).toBeUndefined(); // 不降级
  });

  it('前向回落锚（卡在目标后）→ 挂最近 agent 轮尾', () => {
    const turns = buildTurns([
      histMsg({ id: 'a1s0', role: 'agent', content: '答', agent_id: 'a', persistedMsgId: 'a1', timestamp: 1000, toolCalls: [] }),
      { id: 'c1', role: 'event', content: '尾部记忆', agent_id: 'system', timestamp: 1100, contextContent: '体', source: { kind: 'memory-snapshot' }, anchor: 'a1' } as never,
    ]);
    const owner = turns.find((t) => t.agent_id === 'a')!;
    expect(owner.injects?.length).toBe(1);
    expect(owner.injects?.[0].afterStep).toBe(1); // 轮尾（1 步后）
  });

  it('锚目标被窗口边界切掉 → 剥锚走位置启发（挂窗口内下一 agent 轮头）', () => {
    const turns = buildTurns([
      { id: 'c1', role: 'event', content: '陈旧卡', agent_id: 'system', timestamp: 1100, contextContent: '体', source: { kind: 'memory-snapshot' }, anchor: 'gone' } as never,
      histMsg({ id: 's1', role: 'agent', content: '', thinking: '想', agent_id: 'a', persistedMsgId: 'a9', timestamp: 2000, toolCalls: [] }),
    ]);
    const owner = turns.find((t) => t.agent_id === 'a')!;
    expect(owner.injects?.length).toBe(1);
    expect(owner.injects?.[0].afterStep).toBe(0);
    expect(owner.injects?.[0].anchor).toBeUndefined(); // 剥锚
  });

  it('窗口内无任何 agent 轮 → 降级 system 空轮（正确语义）', () => {
    const turns = buildTurns([
      { id: 'c1', role: 'event', content: '无轮卡', agent_id: 'system', timestamp: 1100, contextContent: '体', source: { kind: 'memory-snapshot' }, anchor: 'gone' } as never,
    ]);
    const deg = turns.find((t) => t.agent_id === 'system' && (t.injects?.length ?? 0) > 0);
    expect(deg).toBeDefined();
  });
});

// cr-1890：注册视图声明 placement:'timeline' 的卡（入站消息一类「用户侧事实」）不挂
// agent 轮——以 system 空轮占时间线原位，useTurnDisplayItems 逐卡独立 item。
describe('cr-1890 时间线位卡（placement: timeline）', () => {
  const inbound = (id: string, ts: number) => ({
    id, role: 'event', content: '看下 CI 为什么红了', agent_id: 'channel:qq', timestamp: ts,
    contextContent: '看下 CI 为什么红了', source: { kind: 'im-inbound', summary: '' },
    payload: { channel: 'qq', openid: 'OPENID-A', direction: 'in' },
  } as never);
  const final = (id: string, ts: number) => ({ id, role: 'agent', content: '终稿', thinking: '', agent_id: 'admin', timestamp: ts, toolCalls: [] } as never);

  it('timeline：卡独立成 system 空轮（不挂轮），渲染项序 = 入站卡 → 判定轮；撤销注册回落挂轮', () => {
    const off = registerInjectCardView('im-inbound', { template: '<div/>' } as never, { placement: 'timeline' });
    try {
      const turns = buildTurns([inbound('in-1', 1000), stepMsg('s1', 2000, 'admin'), final('f1', 2500)]);
      expect(turns.map((t) => t.agent_id)).toEqual(['system', 'admin']);
      expect(turns[0]!.injects).toMatchObject([{ kind: 'im-inbound', payload: { channel: 'qq' } }]);
      expect(turns[0]!.final).toBeNull();
      expect(turns[1]!.injects).toBeUndefined(); // 不挂进判定轮
      const items = useTurnDisplayItems(computed(() => turns)).value;
      expect(items.map((i) => i.type)).toEqual(['inject', 'turn']);
      expect(items[0]!.inject?.kind).toBe('im-inbound');
    } finally {
      off();
    }
    // 未注册（ui-tickets 行摘除）：回落兜底——挂进下一 agent 轮头（既有语义）
    const turns = buildTurns([inbound('in-1', 1000), stepMsg('s1', 2000, 'admin'), final('f1', 2500)]);
    expect(turns.map((t) => t.agent_id)).toEqual(['admin']);
    expect(turns[0]!.injects?.[0]).toMatchObject({ kind: 'im-inbound' }); // 挂进判定轮（既有兜底语义）
  });
});

describe('渲染契约切片 A（cr-1109：注册声明优先）', () => {
  it('已注册专用卡的词 → 无数据面也卡片化(声明压倒启发式);未注册裸 event 维持分隔符', () => {
    const off = registerInjectCardView('ac-test:notice', { template: '<div/>' } as never);
    try {
      // 消息流:注册词 event 行(无 contextContent/bytes/payload) + 裸 event 行
      const msgs = [
        { id: 'a', role: 'event', content: '声明词标题', timestamp: 1, source: { kind: 'ac-test:notice' } },
        { id: 'b', role: 'event', content: '裸机制通知', timestamp: 2, source: { kind: 'event' } },
      ] as never;
      const turns = buildTurns(msgs, false);
      // 注册词 → 挂轮注入卡(降级独立卡——无在场轮),不是分隔符轮
      const sep = turns.filter((t) => (t.final as { role?: string } | null | undefined)?.role === 'event');
      const sepTexts = sep.map((t) => (t.final as { content?: string } | null | undefined)?.content ?? '');
      expect(sepTexts).toContain('裸机制通知');
      expect(sepTexts).not.toContain('声明词标题');
    } finally {
      off();
    }
  });
});

// cr-1581：注入附件随注入卡透传——read_image 注入的图片在会话流直接渲染为
// 图片（此前注入卡恒为文字回执：账本行 attachments 在投影处丢失、卡片无附件面）。
describe('cr-1581：注入附件随注入卡透传（read_image 图片注入直接渲染）', () => {
  const ATT = [{ kind: 'image', ref: 'C:/data/files/alpha/shot.png', mime: 'image/png' }];

  it('历史路径：context 行 attachments → 注入卡 files（图片即注入体本体）', () => {
    const rows = [{
      role: 'context', content: '已注入图片 shot.png（read_image 调用回执）', source: 'image', label: '已注入图片 shot.png',
      agent_id: 'a', message_id: 'inj-img', timestamp: 1000, seq: 1, attachments: ATT,
    }];
    const out = toHistoryMessages(rows as never, 'a~user');
    expect(out[0].attachments).toEqual(ATT);
    // 生产码同链：历史行 → ChatMessage（attachments → files）→ buildTurns 注入卡
    const cm = historyRowToChatMessage(out[0] as never, { idPrefix: 'hist' });
    expect(cm.files?.map((f) => f.text)).toEqual([ATT[0]!.ref]);
    const turns = buildTurns([cm, stepMsg('s1', 2000)]);
    const inj = turns.find((t) => t.steps.length > 0)?.injects?.[0];
    expect(inj?.kind).toBe('image');
    expect(inj?.files?.map((f) => f.text)).toEqual([ATT[0]!.ref]);
    expect(inj?.content).toBe(rows[0].content);
  });

  it('无附件注入行不落 files 键（存量语义不变）', () => {
    const rows = [{ role: 'context', content: INJ_BODY, source: 'skill', label: '已加载技能 demo', agent_id: 'a', message_id: 'ctx-1', timestamp: 1000, seq: 1 }];
    const out = toHistoryMessages(rows as never, 'a~user');
    expect(out[0].attachments).toBeUndefined();
    const turns = buildTurns([historyRowToChatMessage(out[0] as never), stepMsg('s1', 2000)]);
    expect(turns.find((t) => t.steps.length > 0)?.injects?.[0]?.files).toBeUndefined();
  });
});

// ============================================================
// cr-1737：问答回并——ask_questions 作答行按 interactionId 并回原提问卡（就地翻
// 「用户已回答」+ 所选答案）。背景：cr-1610 两态分流后 late-reply 作答行无展示
// 数据面 → 前端把给模型看的全文当机制事件分隔行直出，而原提问卡（账本只追加
// 不更新、两行无关联键）永远停在「等待中」。
// ============================================================
describe('cr-1737：问答回并（作答行并回原提问卡）', () => {
  const ASK_ID = 'dur-ask-1';
  const QS = [{ question: '要试吗？', options: ['试', '不试'] }];
  const ASKED = { questions: QS, answers: ['不试'], outcome: 'answered', interactionId: ASK_ID };
  // 提问行（journal-inject 投影同形——context 行，payload 带关联键）
  const askRow = { role: 'context', content: '[用户提问] 已发起提问', source: 'durable-interaction', label: '已发起提问，等待用户回答', agent_id: 'a', message_id: 'inj-1', timestamp: 1000, seq: 1, payload: { questions: QS, interactionId: ASK_ID } };
  // 作答行（late-reply 事件行投影同形——source = 卡片注册键 + label / payload）
  const answerRow = { role: 'context', content: '[系统通知] 你此前发起的提问（interaction dur-ask-1）已收到用户回答：不试\n请基于以上回答继续之前的任务。', source: 'durable-interaction', label: '已收到用户回答', agent_id: 'a', message_id: 'local-1', timestamp: 3000, seq: 3, origin: 'interaction', delivery: 'queue', payload: ASKED };
  // stepMsg 返回 never（as never 收尾）——不能展开，改为按测试内联构造后补轮身份键
  const step = (id: string, ts: number, turn: string): never => (Object.assign(stepMsg(id, ts) as object, { turnId: turn }) as never);
  const cardsOf = (turns: ReturnType<typeof buildTurns>) => turns.flatMap((t) => t.injects ?? []);

  it('历史路径：作答行并回提问卡——单卡带所选答案 + outcome=answered，不另出卡 / 分隔行', () => {
    const off = registerInjectCardView('durable-interaction', { template: '<div/>' } as never);
    try {
      // 两条 context 行走历史投影链（toHistoryMessages → historyRowToChatMessage）；
      // agent 步用直播同形消息（stepMsg——经 toHistoryMessages 会丢 thinking/toolCalls）
      const ctxRows = toHistoryMessages([askRow, answerRow] as never, 'a~user').map((r) => historyRowToChatMessage(r as never));
      const turns = buildTurns([ctxRows[0]!, step('f1', 2000, 'run-1'), ctxRows[1]!, step('s2', 4000, 'run-2')]);
      expect(turns.filter((t) => t.final?.role === 'event')).toHaveLength(0); // 无「系统通知」分隔行
      expect(turns).toHaveLength(2);
      expect(cardsOf(turns)).toHaveLength(1); // 作答行不另出卡
      expect(turns[0]?.injects?.[0]).toMatchObject({ kind: 'durable-interaction', payload: ASKED });
      expect(turns[0]?.injects?.[0]?.afterStep).toBe(0); // 提问卡原位（提问 run 轮头）——作答不改它的挂位
    } finally {
      off();
    }
  });

  it('直播路径（context-injected 帧行）：作答行到达即并回——提问卡当场翻「已回答」', () => {
    const off = registerInjectCardView('durable-interaction', { template: '<div/>' } as never);
    try {
      // showEventNotice 产物同形：role event + source.kind + payload，id = injectionId 锚
      const askLive = { id: 'inj-1', role: 'event', content: '已发起提问，等待用户回答', agent_id: 'system', timestamp: 1000, source: { kind: 'durable-interaction', summary: '' }, payload: { questions: QS, interactionId: ASK_ID }, persistedMsgId: 'inj-1' } as never;
      const answerLive = { id: 'local-1', role: 'event', content: '已收到用户回答', agent_id: 'system', timestamp: 3000, source: { kind: 'durable-interaction', summary: '' }, payload: ASKED, persistedMsgId: 'local-1', delivery: 'queue', origin: 'interaction' } as never;
      const turns = buildTurns([askLive, step('f1', 2000, 'run-1'), answerLive, step('s2', 4000, 'run-2')]);
      expect(turns.filter((t) => t.final?.role === 'event')).toHaveLength(0);
      expect(cardsOf(turns)).toMatchObject([{ kind: 'durable-interaction', payload: ASKED }]);
    } finally {
      off();
    }
  });

  it('提问卡不在窗口（分页切掉）→ 作答行独立成卡（回落，不丢「已回答」事实）', () => {
    const off = registerInjectCardView('durable-interaction', { template: '<div/>' } as never);
    try {
      const answered = historyRowToChatMessage(toHistoryMessages([answerRow] as never, 'a~user')[0] as never);
      const turns = buildTurns([answered, step('s2', 4000, 'run-2')]);
      expect(turns.filter((t) => t.final?.role === 'event')).toHaveLength(0);
      expect(cardsOf(turns)).toMatchObject([{ kind: 'durable-interaction', label: '已收到用户回答', payload: ASKED }]);
    } finally {
      off();
    }
  });

  it('专用卡未注册（ac-client-ui-ask 摘除）→ 不并：两行各成通用卡，不丢「已回答」事实（可摘除性）', () => {
    const ctxRows = toHistoryMessages([askRow, answerRow] as never, 'a~user').map((r) => historyRowToChatMessage(r as never));
    const turns = buildTurns([ctxRows[0]!, step('f1', 2000, 'run-1'), ctxRows[1]!, step('s2', 4000, 'run-2')]);
    expect(turns.filter((t) => t.final?.role === 'event')).toHaveLength(0);
    expect(cardsOf(turns).map((c) => [c.label, c.payload?.outcome])).toEqual([
      ['已发起提问，等待用户回答', undefined],
      ['已收到用户回答', 'answered'],
    ]);
  });

  it('作答用户行：payload 经 toHistoryMessages / historyRowToChatMessage 透传（QA 气泡数据面）', () => {
    const rows = toHistoryMessages([{
      role: 'user', content: '- 「要试吗？」: 不试', agent_id: 'user', message_id: 'ask-' + ASK_ID, timestamp: 2500, seq: 2, delivered: true, payload: ASKED,
    }] as never, 'a~user');
    const cm = historyRowToChatMessage(rows[0] as never);
    expect(cm).toMatchObject({ role: 'agent', agent_id: 'user', payload: ASKED });
    expect(isAskAnswer(cm.payload)).toBe(true);
    // 普通发言行 / 提问行（无 outcome）不误判
    expect(isAskAnswer(undefined)).toBe(false);
    expect(isAskAnswer({ interactionId: ASK_ID, questions: QS })).toBe(false);
  });

  // 首版漏网：用户气泡渲染的是 turn.final（buildTurns 物化产物，非原始消息）——
  // 转换器带了 payload 而 final 物化不带，QA 判据在渲染层恒假、回落纯文本气泡。
  // 断言必须落在 buildTurns 之后（渲染实际消费的那一层）。
  it('作答用户行：payload 经 buildTurns 物化到 turn.final（渲染层判据可达）', () => {
    const rows = toHistoryMessages([{ role: 'user', content: '- 「要试吗？」: 不试', agent_id: 'user', message_id: 'ask-' + ASK_ID, timestamp: 2500, seq: 2, delivered: true, payload: ASKED }] as never, 'a~user');
    const turns = buildTurns(rows.map((r) => historyRowToChatMessage(r as never)));
    expect(turns).toHaveLength(1);
    const final = turns[0]!.final!;
    expect(final.role).toBe('agent');
    expect(final.agent_id).toBe('user');
    expect(isAskAnswer(final.payload)).toBe(true);
    expect(final.payload).toEqual(ASKED);
    // 普通发言的 final 不落 payload 键
    const plain = buildTurns([{ id: 'u1', role: 'agent', content: '你好', agent_id: 'user', timestamp: 1000, toolCalls: [] } as never]);
    expect(plain[0]!.final).not.toHaveProperty('payload');
  });
});
