// packages/ac-client-ui-conversation/tests/transcript-event-filter.test.ts —— 事件行过滤的
// 分支契约（cr-1890 真机实锤）：eventFilter 命中的行必须仍占 v-else-if 的 event 分支
// （整体不画）——条件若写进 v-else-if 本身，被滤行会落到链尾 TurnDisplayItem（turn
// 缺席 → "reading 'steps'" 崩溃退位，前台判定会话主区整片空白）。源码对拍锁定。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../client/TranscriptList.vue', import.meta.url)), 'utf-8');

describe('TranscriptList 事件行过滤分支（cr-1890）', () => {
  it('event 分支 = <template v-else-if>（过滤命中不出 DOM、不落到 TurnDisplayItem）', () => {
    expect(src).toContain('<template v-else-if="item.type === \'event\'">');
    // 分支内层 v-if 读 eventHidden；链尾 v-else（TurnDisplayItem）不读 eventFilter
    expect(src).toContain('<div v-if="!eventHidden(item)" class="event-separator"');
    const chainTail = src.slice(src.indexOf('<div v-else-if="item.type === \'error\'"'));
    expect(chainTail).not.toMatch(/v-else-if="[^"]*eventFilter/);
  });

  it('eventHidden = 过滤器在场 ∧ 行有文案 ∧ 过滤器拒画', () => {
    expect(src).toMatch(/function eventHidden\(item: DisplayItem\): boolean \{\s*return !!props\.eventFilter && item\.timeText !== undefined && !props\.eventFilter\(item\.timeText\);/);
  });
});
