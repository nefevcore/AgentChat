import { describe, expect, it } from 'vitest';
import { ledgerKindOf } from '../src/records.ts';

describe('ledgerKindOf（cr-1377 账本头基数词单源）', () => {
  it('群地址键 → multi（不论名册）', () => {
    expect(ledgerKindOf(['alpha'], 'g-mkt')).toBe('multi');
    expect(ledgerKindOf(['alpha', 'user'], 'g-mkt')).toBe('multi');
  });
  it('名册去重 = 1 → self（自会话对角线 / uuid[C,C] 短任务）', () => {
    expect(ledgerKindOf(['alpha', 'alpha'], 'alpha~alpha')).toBe('self');
    expect(ledgerKindOf(['alpha', 'alpha'], '0198b2c1-7a2e-7d1e-9f0a-b30000000001')).toBe('self');
    expect(ledgerKindOf(['alpha'], '0198b2c1-7a2e-7d1e-9f0a-b30000000001')).toBe('self');
  });
  it('两端异值 → private（不论 pair / uuid 键形）', () => {
    expect(ledgerKindOf(['alpha', 'user'], 'alpha~user')).toBe('private');
    expect(ledgerKindOf(['alpha', 'user'], '0198b2c1-7a2e-7d1e-9f0a-b30000000002')).toBe('private');
    expect(ledgerKindOf(['alpha', 'beta'], 'beta~alpha')).toBe('private');
  });
  it('空串端点不计入基数', () => {
    expect(ledgerKindOf(['alpha', ''], 'alpha')).toBe('self');
  });
  it('群成员流键面不可辨：gid~member 不按键面判 multi——写方直给', () => {
    // 名册 [member, user] → private（写方 groups-row 不经本函数，直给 multi）
    expect(ledgerKindOf(['gamma', 'user'], 'g-g1x~gamma')).toBe('private');
  });
});
