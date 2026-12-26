// ============================================================
// ac-permission-gate/tests/approval-section.test.ts —— ENV_APPROVAL 段正文纯函数面（cr-2039）
// ============================================================
import { describe, it, expect } from 'vitest';
import { approvalTierOf, buildApprovalSection } from '../src/approval-section.ts';

describe('approvalTierOf（cr-2039）', () => {
  it('设置链合成值 → 四档词（allow 无强度 = 沙箱档）', () => {
    expect(approvalTierOf({ value: 'ask' })).toBe('ask');
    expect(approvalTierOf({ value: 'allow' })).toBe('allow');
    expect(approvalTierOf({ value: 'allow', strength: 'sandbox' })).toBe('allow');
    expect(approvalTierOf({ value: 'allow', strength: 'full' })).toBe('allow-full');
    expect(approvalTierOf({ value: 'deny' })).toBe('deny');
  });
});

describe('buildApprovalSection（cr-2039）', () => {
  const base = { layer: '缺省（四层均未配置）', reach: 'human' as const, sandboxTools: true };

  it('首句写死当前档位与裁决层', () => {
    expect(buildApprovalSection({ ...base, tier: 'ask' }).startsWith('[审批档位] 本会话生效 ask（裁决层：缺省（四层均未配置））。')).toBe(true);
  });

  it('ask 档按可达分叉：有人弹卡 / 委派会话机制轮 fail-closed / 群与无键直接拒', () => {
    expect(buildApprovalSection({ ...base, tier: 'ask', reach: 'human' })).toContain('弹审批卡问人');
    const delegated = buildApprovalSection({ ...base, tier: 'ask', reach: 'delegated' });
    expect(delegated).toContain('仅运营者本轮发言时弹审批卡');
    expect(delegated).toContain('fail-closed');
    expect(buildApprovalSection({ ...base, tier: 'ask', reach: 'none' })).toContain('不弹卡、直接拒绝');
  });

  it('预授权 / 拒绝档的处置句与可达无关', () => {
    expect(buildApprovalSection({ ...base, tier: 'allow', reach: 'none' })).toContain('免卡放行，沙箱白名单照查');
    expect(buildApprovalSection({ ...base, tier: 'allow' })).not.toContain('弹审批卡');
    expect(buildApprovalSection({ ...base, tier: 'allow-full' })).toContain('越过沙箱白名单');
    expect(buildApprovalSection({ ...base, tier: 'deny' })).toContain('一律拒绝');
  });

  it('路径轴事实只在受沙箱约束的工具在场时给；判轴指引恒在', () => {
    expect(buildApprovalSection({ ...base, tier: 'ask' })).toContain('[工作目录]');
    const noFs = buildApprovalSection({ ...base, tier: 'ask', sandboxTools: false });
    expect(noFs).not.toContain('[工作目录]');
    expect(noFs).toContain('「越界 / 白名单」= 路径轴');
  });
});
