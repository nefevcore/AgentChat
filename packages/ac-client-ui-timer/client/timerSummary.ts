// ============================================================
// client/timerSummary.ts —— 定时条目的清单摘要（纯函数，cr-1734）
//
// 条目行只读两件事：主行 = 名称（标签，缺省回落唤醒文本）；副行 = 触发
// 摘要 · 时间门 · 终结 · 其余触发器。词面在此单源——TimerPane 行渲染
// 消费；触发词汇（ac-timer-core WhenTrigger / TimerGate）不散进模板。
// ============================================================
import type { TimerEntry, TimerGate, WhenTrigger } from 'ac-timer-core';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 触发器摘要（when 的单个触发词汇） */
export function triggerText(t: WhenTrigger): string {
  switch (t.kind) {
    case 'once': {
      // 与编辑表单同一口径：datetime-local 按浏览器时区读写，摘要也按浏览器时区呈现
      const d = new Date(t.at);
      return isNaN(d.getTime()) ? '单次' : `单次 ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    case 'daily':
      return `每天 ${t.at}`;
    case 'weekly':
      return `每周${'日一二三四五六'[t.dow] ?? ''} ${t.at}`;
    case 'every': {
      const base = t.base === 'after-last' ? '（链式）'
        : t.base !== undefined && t.base !== 'wall' ? `（锚定 ${typeof t.base === 'object' ? t.base.at : t.base.slice(0, 10)}）`
        : '';
      return `每 ${t.iv}${base}${t.jitter ? ` ±${t.jitter}` : ''}`;
    }
    case 'source':
      return `源 ${t.source}`;
  }
}

/** 时间门摘要（门与门之间 AND） */
function gateText(g: TimerGate): string {
  if (g.kind === 'workday') return '仅工作日';
  if (g.kind === 'holiday') return '仅节假日';
  return `仅 ${g.from}–${g.to}`;
}

/** 条目名称（主行）：标签优先（空白标签视同未设），缺省回落唤醒文本 */
export function timerTitle(e: TimerEntry): string {
  return e.label?.trim() || e.action.text;
}

/** 条目副行：触发摘要 · 时间门 · 终结 · 其余触发器；有标签时唤醒文本殿后
 *  （withoutText：调用方自己呈现唤醒文本时省去——如全局任务行另有机制说明） */
export function timerMeta(e: TimerEntry, opts: { withoutText?: boolean } = {}): string {
  // 索引签名不含 undefined，但存量条目的 when 可能为空数组（下方显式兜底）
  const first = e.when[0] as WhenTrigger | undefined;
  const parts = [first === undefined ? '未设触发器' : triggerText(first)];
  parts.push(...(e.gates ?? []).map(gateText));
  if (e.until !== undefined) parts.push('count' in e.until ? `共 ${e.until.count} 次` : `${e.until.date.slice(0, 10)} 止`);
  if (e.when.length > 1) parts.push(`另 ${e.when.length - 1} 个触发器`);
  if (!opts.withoutText && timerTitle(e) !== e.action.text) parts.push(e.action.text);
  return parts.join(' · ');
}
