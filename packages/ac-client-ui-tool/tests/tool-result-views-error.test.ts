// ============================================================
// ac-client-ui-tool/tests/tool-result-views-error.test.ts —— cr-1967 renderOnError
// · 卡自述 renderOnError：election 命中的 def 决定错误态是否渲染（无 runtime → legacyViews）
// · 精确名优先于正则族：正则族声明 renderOnError 不被精确名（未声明）覆盖
// · 未注册工具 / 未声明 = false；四解析面同一 election
// ============================================================
import { describe, it, expect } from 'vitest';
import { registerToolResultView, resolveToolResultView, resolveToolResultRenderOnError, resolveToolDisplayMeta, resolveToolLabelAction } from '../client/toolResultViews.ts';

const Stub = { render() { return null; } } as never;
const Other = { render() { return null; } } as never;

describe('cr-1967 renderOnError · 卡自述 + election 单源', () => {
  it('声明 true 的卡：错误态仍渲染；未声明 / 未注册 = false', () => {
    const off1 = registerToolResultView('probe_card_on', Stub, { renderOnError: true });
    const off2 = registerToolResultView('probe_card_off', Stub, { priority: 0 });
    expect(resolveToolResultView('probe_card_on')).toBe(Stub);
    expect(resolveToolResultRenderOnError('probe_card_on')).toBe(true);
    expect(resolveToolResultRenderOnError('probe_card_off')).toBe(false);
    expect(resolveToolResultRenderOnError('unknown_tool')).toBe(false);
    expect(resolveToolResultRenderOnError(undefined)).toBe(false);
    off1(); off2();
  });

  it('精确名优先于正则族：族声明 renderOnError 不被精确名（未声明）继承；四解析面同一 election', () => {
    const offFam = registerToolResultView(/^probe_fam_/, Other, { renderOnError: true, priority: 0 });
    const offExact = registerToolResultView('probe_fam_x', Stub, { priority: 0 });
    expect(resolveToolResultView('probe_fam_x')).toBe(Stub);
    expect(resolveToolResultRenderOnError('probe_fam_x')).toBe(false); // 精确名胜出且未声明
    expect(resolveToolResultRenderOnError('probe_fam_y')).toBe(true);  // 族内其余命中族 def
    // 同一 election：displayMeta / labelAction 读的也是同一 def（这里都未声明 → null）
    expect(resolveToolDisplayMeta('probe_fam_x')).toBeNull();
    expect(resolveToolLabelAction('probe_fam_x')).toBeNull();
    offFam(); offExact();
  });
});
