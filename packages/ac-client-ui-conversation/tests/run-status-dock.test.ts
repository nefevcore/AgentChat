// ============================================================
// run-status-dock.test.ts —— 会话状态推导纯函数
// 覆盖：七态全分支 + 组合判据（边界帧丢失窗口不漏判）+ 整体耗时
// 起点（末条 viewer ts）+ 错误优先级。
// ============================================================
import { describe, it, expect } from 'vitest';
import { deriveRunStatus, lastViewerTs, type RunStatusDialog } from '../client/runStatus.ts';

function dialog(partial: Partial<RunStatusDialog>): RunStatusDialog {
  return { streaming: false, rawMessages: [], ...partial };
}

describe('deriveRunStatus（七态推导）', () => {
  it('空闲（无分区/无在途迹象）→ hidden', () => {
    expect(deriveRunStatus(null, '', 'info')).toEqual({ kind: 'hidden' });
    expect(deriveRunStatus(dialog({}), '', 'info')).toEqual({ kind: 'hidden' });
  });

  it('busyFeedback error → error 态优先（投递失败/看门狗超时并入）', () => {
    expect(deriveRunStatus(null, '发送失败：超时', 'error')).toEqual({ kind: 'error', text: '发送失败：超时' });
    expect(deriveRunStatus(dialog({ streaming: true }), '已排队，本轮结束后投递', 'info')).toMatchObject({ kind: 'waking' });
  });

  it('streaming 且无任何 run 迹象 → waking（投递/冷启动窗口）', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'waking', sinceMs: 42 });
  });

  it('【waking 细分】wire 断开 → connecting（连接 host 等待）', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
      ],
    });
    // wire 断开优先于宿主信号——断线窗口 stats 轮询也在等重连，先陈述本地确凿事实
    expect(deriveRunStatus(d, '', 'info', undefined, Date.now(), { wireConnected: false, spawningAgents: new Set(['alpha']) }))
      .toEqual({ kind: 'connecting', sinceMs: 42 });
    // 已连接 + 无宿主信号 → 维持通用 waking
    expect(deriveRunStatus(d, '', 'info', undefined, Date.now(), { wireConnected: true }))
      .toEqual({ kind: 'waking', sinceMs: 42 });
  });

  it('【waking 细分】宿主 inflight 含目标 agent → spawning（启动 shell 等待）', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
      ],
    });
    expect(deriveRunStatus(d, '', 'info', undefined, Date.now(), { targetAgent: 'alpha', spawningAgents: new Set(['alpha']) }))
      .toEqual({ kind: 'spawning', sinceMs: 42 });
    // inflight 集不含目标 agent（拉的是别人的壳）→ 通用 waking
    expect(deriveRunStatus(d, '', 'info', undefined, Date.now(), { targetAgent: 'beta', spawningAgents: new Set(['alpha']) }))
      .toEqual({ kind: 'waking', sinceMs: 42 });
  });

  it('【waking 细分不越界】载体相位在场时 env 不抢占——细分只在 waking 窗内生效', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '流式中' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info', undefined, Date.now(), { wireConnected: false, targetAgent: 'alpha', spawningAgents: new Set(['alpha']) }))
      .toEqual({ kind: 'replying', sinceMs: 42 });
  });

  it('runStartAt 已设但无占位 → calling（run 已启动、step 未到）', () => {
    const d = dialog({
      streaming: true,
      runStartAt: 100,
      rawMessages: [{ role: 'agent', agent_id: 'user', timestamp: 42 }],
    });
    // 锚 = max(viewer ts, runStartAt)——run 启动晚于发送，取后者
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'calling', sinceMs: 100 });
  });

  it('机制触发 run（runStartAt 远晚于末条 viewer 消息——timer/归档整理无新 viewer 行）→ 锚定 run 启动时刻，不显示数十小时陈旧读数', () => {
    const now = Date.now();
    const d = dialog({
      streaming: true,
      runStartAt: now - 5000,
      rawMessages: [{ role: 'agent', agent_id: 'user', timestamp: now - 40 * 3600_000 }],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'calling', sinceMs: now - 5000 });
  });

  it('用户后到消息晚于 runStartAt（排队/插话）→ 锚定 viewer 发送时刻', () => {
    const now = Date.now();
    const d = dialog({
      streaming: true,
      runStartAt: now - 9000,
      rawMessages: [{ role: 'agent', agent_id: 'user', timestamp: now - 3000 }],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'calling', sinceMs: now - 3000 });
  });

  // cr-2216：runStartAt 缺席（切档/刷新后 run-started 帧不重放，靠权威 stats 或直播帧
  // 点亮）时，末条 viewer 行其后若跟着已落账行（persistedMsgId 在场 = 历史重拉带回），
  // 它不是当前 run 的起点——无锚不出时钟。现场：判定会话末条 viewer 行 10 天前，
  // dock 显示「260h39m」陈旧读数。
  it('runStartAt 缺席 + 末条 viewer 行后有已落账行（切档进来的旧 viewer 行）→ 无锚（sinceMs 0）', () => {
    const now = Date.now();
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: now - 260 * 3600_000, persistedMsgId: 'q-old' },
        { role: 'agent', agent_id: 'alpha', timestamp: now - 3600_000, content: '旧回复', persistedMsgId: 'r-old' },
        { role: 'agent', agent_id: 'alpha', timestamp: now - 2000, isStreaming: true, toolCalls: [{ running: true }] },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'tooling', sinceMs: 0 });
    // runStartAt 在场则既有 max 口径不变（机制 run 钉启动时刻）
    expect(deriveRunStatus({ ...d, runStartAt: now - 5000 }, '', 'info')).toEqual({ kind: 'tooling', sinceMs: now - 5000 });
  });

  it('runStartAt 缺席 + 末条 viewer 行后只有直播行（本端刚发送、run-started 帧丢失窗口）→ 锚 viewer 发送时刻', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, toolCalls: [{ running: true }] },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'tooling', sinceMs: 42 });
  });

  it('占位已建但全空 → calling（API 往返窗口）', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'calling', sinceMs: 42 });
  });

  it('占位有思考 → thinking', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, thinking: '推理' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'thinking', sinceMs: 42 });
  });

  it('占位有正文 → replying', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '你' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'replying', sinceMs: 42 });
  });

  it('载体活跃时的相位序：正文流式优先于工具残留标记（流式输出不误显 tooling）', () => {
    // 载体 content 有值 = 流式输出中——即使 toolCalls 有 running 残留（如
    // 参数流式分片）也显示 replying（上一步工具卡的延迟关停窗不吞新相位）
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '回复正文', toolCalls: [{ running: true }] },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'replying', sinceMs: 42 });
  });

  it('载体自带 running 工具分片且无内容 → tooling（参数流式/preparing）', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, toolCalls: [{ running: true }] },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'tooling', sinceMs: 42 });
  });

  it('直播 tool 占位（isStreaming）→ tooling', () => {
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'tool', timestamp: 43, content: '', isStreaming: true },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'tooling', sinceMs: 42 });
  });

  it('【死 partial 行不误判】content 空的 tool 行（无 isStreaming、后端已重启）→ 不在途不卡 tooling', () => {
    // run 进行中刷新带回的 partial 检查点行与直播工具行同形——靠 isStreaming 区分：
    // 死行无标记且 streaming=false → hidden（状态卡收束，不恒 tooling）
    const d = dialog({
      streaming: false,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'tool', timestamp: 43, content: '' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'hidden' });
  });

  it('【边界帧丢失窗口】streaming=false 但流式占位在场 → 仍推导（不 hidden）', () => {
    // 后端重启/刷新撞上 run-started 广播：onOpen 强制关闭 streaming 标志，
    // 后续 delta 只写占位不置 streaming——组合判据兜住
    const d = dialog({
      streaming: false,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '流式中' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'replying', sinceMs: 42 });
  });

  it('【权威判死】authoritativeActive=false + 本地在途 + 静默超 20s → hidden（死行收束）', () => {
    // shell stats 说不在跑 + 本地 20s 无新帧 = 死行（后端重启/刷新窗口）——
    // 权威对账替代启发式死行判别
    const d = dialog({
      streaming: true,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '流式中' },
      ],
    });
    expect(deriveRunStatus({ ...d, lastStreamAt: 1000 }, '', 'info', false, 30_000)).toEqual({ kind: 'hidden' });
    // 豁免窗内（最近有帧）不判死——后端可能只是还没广播下一帧
    expect(deriveRunStatus({ ...d, lastStreamAt: 29_000 }, '', 'info', false, 30_000)).toEqual({ kind: 'replying', sinceMs: 42 });
    // 权威说在跑 → 本地帧自治照常
    expect(deriveRunStatus({ ...d, lastStreamAt: 1000 }, '', 'info', true, 30_000)).toEqual({ kind: 'replying', sinceMs: 42 });
  });

  it('收束后（无流式占位、streaming=false）→ hidden', () => {
    const d = dialog({
      streaming: false,
      rawMessages: [
        { role: 'agent', agent_id: 'user', timestamp: 42 },
        { role: 'agent', agent_id: 'alpha', timestamp: 43, content: '完整回复' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'hidden' });
  });
});

describe('相位旁带（IM 档无载体时的相位源）', () => {
  // IM 档直播帧不建行——载体判据无源，相位戳是唯一来源
  it('无载体 + phase 戳 → 对应相位（IM 档主路径）', () => {
    const d = dialog({ streaming: true, runStartAt: 100, phase: 'thinking' });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'thinking', sinceMs: 100 });
    expect(deriveRunStatus({ ...d, phase: 'tooling' }, '', 'info')).toEqual({ kind: 'tooling', sinceMs: 100 });
    expect(deriveRunStatus({ ...d, phase: 'replying' }, '', 'info')).toEqual({ kind: 'replying', sinceMs: 100 });
  });

  it('载体在场优先于相位戳（trace 档——更精确的判据源）', () => {
    const d = dialog({
      streaming: true, runStartAt: 100, phase: 'thinking',
      rawMessages: [
        { role: 'agent', agent_id: 'alpha', timestamp: 43, isStreaming: true, content: '正文' },
      ],
    });
    expect(deriveRunStatus(d, '', 'info')).toEqual({ kind: 'replying', sinceMs: 100 }); // 载体正文胜
  });

  it('无载体 + 无相位戳 + runStartAt 在场 → calling（真静默窗口）', () => {
    expect(deriveRunStatus(dialog({ streaming: true, runStartAt: 100 }), '', 'info'))
      .toEqual({ kind: 'calling', sinceMs: 100 });
  });

  it('run 收束清相位（phase 缺席 + streaming=false → hidden）', () => {
    expect(deriveRunStatus(dialog({ streaming: false, runStartAt: 100, phase: undefined }), '', 'info'))
      .toEqual({ kind: 'hidden' });
  });

  it('刷新窗口 runStartAt 缺席但 run 已诞生 → calling（不是「唤醒中」）', () => {
    // 刷新/切档后 run-started 不重放 → runStartAt 缺席；此时 run 可能已跑很久
    const d = dialog({
      streaming: true,
      rawMessages: [{ role: 'agent', agent_id: 'user', timestamp: 42 }],
    });
    // stats.running 命中（run 已诞生）→ 按 calling 陈述
    expect(deriveRunStatus(d, '', 'info', true, Date.now(), { authoritativeRun: true }))
      .toEqual({ kind: 'calling', sinceMs: 42 });
    // 权威尚未答 → 维持 waking（不猜）
    expect(deriveRunStatus(d, '', 'info', undefined)).toEqual({ kind: 'waking', sinceMs: 42 });
    // 仅 spawning 命中（壳在拉、run 未诞生）→ 不得判 calling（仍是冷启动窗）
    expect(deriveRunStatus(d, '', 'info', true, Date.now(), { authoritativeRun: false }))
      .toEqual({ kind: 'waking', sinceMs: 42 });
    expect(deriveRunStatus(d, '', 'info', true, Date.now(), {
      authoritativeRun: false, targetAgent: 'alpha', spawningAgents: new Set(['alpha']),
    })).toEqual({ kind: 'spawning', sinceMs: 42 });
  });

  it('相位戳自身即在途证据（streaming 丢失窗口仍亮——切档/重连恢复）', () => {
    // 切档/重连后 streaming 被清但相位戳在：dock 不能熄（run 确实还在跑）
    expect(deriveRunStatus(dialog({ streaming: false, phase: 'tooling' }), '', 'info'))
      .toEqual({ kind: 'tooling', sinceMs: 0 });
    expect(deriveRunStatus(dialog({ streaming: false, phase: 'replying' }), '', 'info'))
      .toEqual({ kind: 'replying', sinceMs: 0 });
  });
});

describe('辅助函数', () => {
  it('lastViewerTs：末条 viewer 消息 ts；viewer 缺席 = 0', () => {
    expect(lastViewerTs(dialog({ rawMessages: [{ role: 'agent', agent_id: 'user', timestamp: 5 }, { role: 'agent', agent_id: 'user', timestamp: 9 }] }))).toBe(9);
    expect(lastViewerTs(dialog({ rawMessages: [{ role: 'agent', agent_id: 'alpha', timestamp: 5 }] }))).toBe(0);
  });
});