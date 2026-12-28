// ============================================================
// client/timerSummary.ts —— 定时条目的清单摘要与段头计数词（纯函数）
//
// 条目行只读两件事：主行 = 名称（标签，缺省回落唤醒文本首句）；副行 = 触发
// 摘要 · 时间门 · 终结 · 其余触发器。词面在此单源——TimerPane 行渲染消费；
// 触发词汇（ac-timer-core WhenTrigger / TimerGate）不散进模板。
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
  if (g.kind === 'available') return '仅日程在场窗'; // 读用户日程（schedule 工具声明的 expectOnline=true 窗）
  if (g.kind === 'busy') return '差旅窗静默'; // 日程 expectOnline=false 窗内不投
  return `仅 ${g.from}–${g.to}`;
}

/**
 * 唤醒文本首句（无标签条目的主行回落）：取首行，在首个「：」
 * 「——」或「: 」（半角冒号后跟空白）处截断——Agent 写的唤醒文本多为
 * 「标题：正文」形态（「早间简报（09:15）：①先查…」），整段当标题在侧栏
 * 行里只剩「…」。半角冒号只在后跟空白时算切点（「09:15」/ URL 里的冒号
 * 不是）；切点前不足 2 字不切。
 */
function firstClause(text: string): string {
  const line = text.split('\n')[0]!.trim();
  return /^(.{2,}?)(?:：|:\s|——)/.exec(line)?.[1]?.trim() || line;
}

/** 条目名称（主行）：标签优先（空白标签视同未设），缺省回落唤醒文本首句 */
export function timerTitle(e: TimerEntry): string {
  return e.label?.trim() || firstClause(e.action.text);
}

/** 条目副行：触发摘要 · 时间门 · 终结 · 其余触发器；有标签时唤醒文本全文殿后
 *  （无标签时主行已是它的首句，不重复） */
export function timerMeta(e: TimerEntry): string {
  // 索引签名不含 undefined，但存量条目的 when 可能为空数组（下方显式兜底）
  const first = e.when[0] as WhenTrigger | undefined;
  const parts = [first === undefined ? '未设触发器' : triggerText(first)];
  parts.push(...(e.gates ?? []).map(gateText));
  if (e.until !== undefined) parts.push('count' in e.until ? `共 ${e.until.count} 次` : `${e.until.date.slice(0, 10)} 止`);
  if (e.when.length > 1) parts.push(`另 ${e.when.length - 1} 个触发器`);
  if (e.label?.trim()) parts.push(e.action.text);
  return parts.join(' · ');
}

/** 段头计数词：空表 = ''（不出徽章）；全部启用 = 总数；有停用 = 「启用/总数」
 *  （停用条目逐行另有徽章） */
export function countText(list: TimerEntry[]): string {
  if (list.length === 0) return '';
  const enabled = list.filter((t) => t.enabled !== false).length;
  return enabled === list.length ? String(list.length) : `${enabled}/${list.length}`;
}
