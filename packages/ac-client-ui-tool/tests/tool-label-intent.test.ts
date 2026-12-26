// ============================================================
// ac-client-ui-tool/tests/tool-label-intent.test.ts —— 工具卡 Label 意图优先
//   cr-2053：browser / computer 带 description（模型给用户看的一句话意图）
//   时卡头优先显示意图（与 bash / job / run_code 的 description 同语义）；
//   无意图时回落原摘要（steps[N] / action url；computer 的 action[ · text]）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { toolDisplayLabel } from '../client/toolLabel.ts';

describe('cr-2053 toolDisplayLabel · browser / computer description 意图优先', () => {
  it('browser：description 优先；空白意图视同无；回落 steps[N] / action url', () => {
    expect(toolDisplayLabel('browser', 'browser', { action: 'steps', steps: [{ action: 'open' }, { action: 'click' }], description: '登录后台并导出报表' }))
      .toBe('浏览器 · 登录后台并导出报表');
    expect(toolDisplayLabel('browser', 'browser', { action: 'open', url: 'https://x.test', description: '   ' }))
      .toBe('浏览器 · open https://x.test');
    expect(toolDisplayLabel('browser', 'browser', { steps: [{ action: 'open' }] })).toBe('浏览器 · steps[1]');
  });

  it('computer：友好名「电脑操作」+ description 优先；回落 action[ · text 片段]', () => {
    expect(toolDisplayLabel('computer', 'computer', { action: 'left_click', coordinate: [1, 2], description: '点击登录按钮' }))
      .toBe('电脑操作 · 点击登录按钮');
    expect(toolDisplayLabel('computer', 'computer', { action: 'type', text: '你好 world' })).toBe('电脑操作 · type · 你好 world');
    expect(toolDisplayLabel('computer', 'computer', { action: 'screenshot' })).toBe('电脑操作 · screenshot');
  });

  it('意图超长走统一 80 字符截断（与其他工具同口径）', () => {
    const long = 'x'.repeat(100);
    const out = toolDisplayLabel('browser', 'browser', { action: 'read', description: long });
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBe('浏览器 · '.length + 80 + 1);
  });
});
