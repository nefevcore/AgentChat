// ============================================================
// chain-label.test.ts —— 链栏 label 派生（cr-1667：自 TurnDisplayItem computed
// 抽出的纯函数）。覆盖耗时三级回落（直播校准锚 / runMs / 时间戳差）、
// 正则回落退役、速率成对口径、合并计数、收束标注取全量步、段序。
// ============================================================
import { describe, it, expect } from 'vitest';
import { chainLabelOf } from '../client/Message/chainLabel.ts';
import type { ChatMessage, Turn, TurnStep } from '../client/types.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z');

function step(assistant: Partial<ChatMessage>): TurnStep {
  return { assistant: { id: 's', role: 'agent', content: '', timestamp: T0, ...assistant }, tools: [], isStreaming: false };
}
function turn(steps: TurnStep[]): Turn {
  return { agent_id: 'a', steps, final: null };
}
/** 便捷入口：链 = 全量步 */
const label = (steps: TurnStep[], now: number | null = null) => chainLabelOf(turn(steps), steps, now);

describe('chainLabelOf：耗时三级回落', () => {
  it('无任何耗时数据（单步、时间戳差为 0）→ 用时段省略', () => {
    expect(label([step({})])).toBe('思考过程 · 1 步');
  });

  it('① 直播·校准锚在场：锚耗时 + (now − 锚到达时刻)——取 runCalibAt 最大者', () => {
    const steps = [
      step({ runCalibMs: 5_000, runCalibAt: T0 + 6_000 }),
      step({ runCalibMs: 12_000, runCalibAt: T0 + 13_000 }),
    ];
    expect(label(steps, T0 + 14_000)).toBe('思考过程 · 2 步 · 用时 13s');
  });

  it('① 直播·无锚：自本 run 前端起点计时——不借轮首步时间戳（多轮不串）', () => {
    const steps = [step({ timestamp: T0 - 600_000, runStartAt: T0 + 500 })];
    expect(label(steps, T0 + 4_500)).toBe('思考过程 · 1 步 · 用时 4s');
  });

  it('① 直播·无锚无 runStartAt：自首步时间戳计时；now 早于起点钳到 0 → 省略', () => {
    expect(label([step({ timestamp: T0 + 1_000 })], T0 + 4_000)).toBe('思考过程 · 1 步 · 用时 3s');
    expect(label([step({ timestamp: T0 + 1_000 })], T0)).toBe('思考过程 · 1 步');
  });

  it('② 历史态：runMs 权威锚优先于时间戳推导', () => {
    const steps = [step({ runMs: 4_242 }), step({ timestamp: T0 + 999_000 })];
    expect(label(steps)).toBe('思考过程 · 2 步 · 用时 4s');
  });

  it('③ 历史态·无 runMs：链首尾步时间戳差', () => {
    const steps = [step({ timestamp: T0 + 1_000 }), step({ timestamp: T0 + 74_000 })];
    expect(label(steps)).toBe('思考过程 · 2 步 · 用时 1m13s');
  });

  it('正则回落退役（cr-1667）：时间戳差为 0 时不从步 label 文案反解「用时 N 秒」', () => {
    expect(label([step({ label: '已思考（用时 12 秒）' })])).toBe('思考过程 · 1 步');
  });
});

describe('chainLabelOf：速率 / 合并 / 收束标注', () => {
  it('速率 = Σcompletion / ΣapiMs；成对在场才计，不成对的步跳过', () => {
    const steps = [
      step({ apiMs: 2_000, apiCompletion: 60 }),
      step({ apiMs: 3_000, apiCompletion: 90 }),
      step({ apiMs: 9_000 }),
    ];
    expect(label(steps)).toBe('思考过程 · 3 步 · 速率 30.0 t/s');
  });

  it('合并回复：首步 mergedCount > 1 才出段', () => {
    expect(label([step({ mergedCount: 3 }), step({})])).toBe('思考过程 · 2 步 · 合并回复 3 条');
    expect(label([step({ mergedCount: 1 }), step({})])).toBe('思考过程 · 2 步');
  });

  it('收束标注扫全量步（纯正文首步不入链也能带到），取首个带标注的步', () => {
    const all = [
      step({ content: '口述', finishLabel: '步数预算耗尽' }),
      step({ thinking: '想', finishLabel: '被中断' }),
    ];
    expect(chainLabelOf(turn(all), [all[1]], null)).toBe('思考过程 · 1 步 · 步数预算耗尽');
  });

  it('段序：思考过程 · 步数 · 合并回复 · 收束标注 · 用时 · 速率', () => {
    const steps = [
      step({ runCalibMs: 12_000, runCalibAt: T0 + 13_000, mergedCount: 3, apiMs: 2_000, apiCompletion: 60 }),
      step({ apiMs: 3_000, apiCompletion: 90, finishLabel: '步数预算耗尽' }),
    ];
    expect(label(steps, T0 + 14_000)).toBe('思考过程 · 2 步 · 合并回复 3 条 · 步数预算耗尽 · 用时 13s · 速率 30.0 t/s');
  });
});
