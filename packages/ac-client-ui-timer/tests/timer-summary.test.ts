// ============================================================
// ac-client-ui-timer/tests/timer-summary.test.ts —— 条目清单摘要的词面测试
//（摘要抽到 timerSummary 纯函数——行渲染只读；
// 无标签条目主行回落唤醒文本首句 + 段头计数词）
// ============================================================
import { describe, it, expect } from 'vitest';
import type { TimerEntry } from 'ac-timer-core';
import { countText, timerMeta, timerTitle, triggerText } from '../client/timerSummary.ts';

const entry = (over: Partial<TimerEntry>): TimerEntry => ({
  id: 't', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '汇总昨日动态' }, ...over,
});

/** 单次时刻按浏览器时区呈现（与编辑表单的 datetime-local 同口径）——期望值同法拼出 */
function localText(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `单次 ${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

describe('触发摘要 triggerText', () => {
  it('四类时间触发 + 源触发', () => {
    const iso = '2026-12-20T01:00:00.000Z';
    expect(triggerText({ kind: 'once', at: iso })).toBe(localText(iso));
    expect(triggerText({ kind: 'once', at: 'not-a-date' })).toBe('单次');
    expect(triggerText({ kind: 'daily', at: '09:00' })).toBe('每天 09:00');
    expect(triggerText({ kind: 'weekly', dow: 1, at: '08:30' })).toBe('每周一 08:30');
    expect(triggerText({ kind: 'source', source: 'fs', view: 'v', on: 'rows-added' })).toBe('源 fs');
  });

  it('间隔：墙钟网格不带注 / 链式 / 显式锚（时刻与 ISO 串）/ 抖动', () => {
    expect(triggerText({ kind: 'every', iv: '30m' })).toBe('每 30m');
    expect(triggerText({ kind: 'every', iv: '30m', base: 'wall' })).toBe('每 30m');
    expect(triggerText({ kind: 'every', iv: '2h', base: 'after-last' })).toBe('每 2h（链式）');
    expect(triggerText({ kind: 'every', iv: '30m', base: { at: '09:00' } })).toBe('每 30m（锚定 09:00）');
    expect(triggerText({ kind: 'every', iv: '7d', base: '2026-12-01T00:00:00.000Z' })).toBe('每 7d（锚定 2026-12-01）');
    expect(triggerText({ kind: 'every', iv: '1h', jitter: '5m' })).toBe('每 1h ±5m');
  });
});

describe('条目行摘要 timerTitle / timerMeta', () => {
  it('名称：标签优先，缺省 / 空白标签回落唤醒文本首句', () => {
    expect(timerTitle(entry({ label: '晨间简报' }))).toBe('晨间简报');
    expect(timerTitle(entry({}))).toBe('汇总昨日动态'); // 无切点 = 整句
    expect(timerTitle(entry({ label: '   ' }))).toBe('汇总昨日动态');
  });

  it('首句回落：首行在首个「：/ : / ——」处截断；切点前不足 2 字不切；多行只取首行', () => {
    const text = (s: string) => entry({ action: { text: s } });
    expect(timerTitle(text('🌅 早间简报（09:15）：①先查 data/TIMERS_PAUSED.json，再…'))).toBe('🌅 早间简报（09:15）');
    expect(timerTitle(text('Agent 内参刷新（22:30）: 用 grep_history…'))).toBe('Agent 内参刷新（22:30）');
    expect(timerTitle(text('【日常分析】回顾全平台使用情况——**工具面 + 用量面**两轨'))).toBe('【日常分析】回顾全平台使用情况');
    expect(timerTitle(text('注意：xx'))).toBe('注意');
    expect(timerTitle(text('a: b'))).toBe('a: b'); // 半角冒号前不足 2 字
    expect(timerTitle(text('  首行无切点\n次行：有切点  '))).toBe('首行无切点');
  });

  it('副行 = 触发摘要 · 时间门 · 终结 · 其余触发器；无标签时唤醒文本已在主行（首句），不重复', () => {
    const e = entry({
      gates: [{ kind: 'workday' }, { kind: 'hours', from: '22:00', to: '06:00' }],
      until: { count: 5 },
      when: [{ kind: 'daily', at: '09:00' }, { kind: 'source', source: 'fs', view: 'v', on: 'stale' }],
    });
    expect(timerMeta(e)).toBe('每天 09:00 · 仅工作日 · 仅 22:00–06:00 · 共 5 次 · 另 1 个触发器');
    expect(timerMeta(entry({ until: { date: '2026-12-31T00:00:00.000Z' } }))).toBe('每天 09:00 · 2026-12-31 止');
    expect(timerMeta(entry({ gates: [{ kind: 'holiday' }] }))).toBe('每天 09:00 · 仅节假日');
    expect(timerMeta(entry({ gates: [{ kind: 'busy' }, { kind: 'available' }] }))).toBe('每天 09:00 · 差旅窗静默 · 仅日程在场窗'); // 日程门（cr-2142）
  });

  it('有标签：唤醒文本全文殿后；无触发器的条目明示', () => {
    expect(timerMeta(entry({ label: '晨间简报' }))).toBe('每天 09:00 · 汇总昨日动态');
    expect(timerMeta(entry({ when: [] }))).toBe('未设触发器');
  });
});

describe('段头计数词 countText', () => {
  it('全部启用 = 总数；有停用 = 启用/总数', () => {
    const on = (id: string): TimerEntry => entry({ id });
    const off = (id: string): TimerEntry => entry({ id, enabled: false });
    expect(countText([])).toBe(''); // 空表不出徽章
    expect(countText([on('a'), on('b')])).toBe('2');
    expect(countText([on('a'), off('b'), off('c')])).toBe('1/3');
  });
});

