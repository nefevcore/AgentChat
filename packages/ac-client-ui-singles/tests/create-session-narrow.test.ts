// ============================================================
// ac-client-ui-singles/tests/create-session-narrow.test.ts —— 新建会话入口的导航口径（cr-2203）
//
// 回归锁（源码静态对拍，与 draft-single「新建入口」用例同手法）：createSession 在
// startDraft 之后必须与 selectSingle 同口径——清 Agent / 群组选中、收覆盖层、窄屏
// push 会话页。修前窄屏点「新增」只开草稿位不 push，fresh 卡渲染在隐藏的 push 层
// = 用户看到「无反应」（headless 手机视口复现：freshRow=true 而 mobileMainOpen=false）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../client/SessionList.vue', import.meta.url), 'utf8');

function bodyOf(fn: string): string {
  const i = src.indexOf('function ' + fn + '(');
  expect(i, fn + ' 在场').toBeGreaterThanOrEqual(0);
  const j = src.indexOf('\n}', i);
  return src.slice(i, j);
}

describe('createSession · 导航口径与 selectSingle 一致（cr-2203）', () => {
  it('开草稿位后：清 Agent 选中 / 清群组选中 / 收覆盖层 / 窄屏 push——四步齐备且在 startDraft 之后', () => {
    const body = bodyOf('createSession');
    const k = body.indexOf('singlesBoard?.startDraft(');
    expect(k).toBeGreaterThanOrEqual(0);
    for (const step of ['roster.activeAgentId.value = \'\';', 'groupSvc?.deselectGroup();', 'ui.exitOverlays();', 'pushMainIfNarrow();']) {
      const at = body.indexOf(step);
      expect(at, step).toBeGreaterThan(k);
    }
  });

  it('selectSingle 的同四步在场（口径单源——两入口不得再分叉）', () => {
    const body = bodyOf('selectSingle');
    for (const step of ['roster.activeAgentId.value = \'\';', 'groupSvc?.deselectGroup();', 'ui.exitOverlays();', 'pushMainIfNarrow();']) {
      expect(body).toContain(step);
    }
  });
});
