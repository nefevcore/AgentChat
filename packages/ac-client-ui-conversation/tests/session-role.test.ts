// cr-1890：会话身份三态派生（注册表 meta.origin → user / reception / task）与介入标注
import { describe, it, expect } from 'vitest';
import { operatorNoteOf, sessionRoleOf } from '../client/sessionRole.ts';

describe('sessionRoleOf（single.origin → 会话身份）', () => {
  it('缺席 / user → user；agent:inbound-<key> → reception；其余 agent:<id> → task', () => {
    expect(sessionRoleOf(undefined)).toBe('user');
    expect(sessionRoleOf(null)).toBe('user');
    expect(sessionRoleOf('')).toBe('user');
    expect(sessionRoleOf('user')).toBe('user');
    expect(sessionRoleOf('agent:inbound-qq-main')).toBe('reception'); // cr-1899 前存量（每通道一条时代的登记）
    expect(sessionRoleOf('agent:inbound-qq-main:u1')).toBe('reception');
    expect(sessionRoleOf('agent:inbound-global')).toBe('reception'); // cr-1899：判定会话全局一条的登记词形——前缀命中即可

    expect(sessionRoleOf('agent:admin')).toBe('task');
    expect(sessionRoleOf('agent:inbound')).toBe('task'); // 前缀须带分隔符——词形不完整的登记不冒认前台
  });

  it('介入标注：判定会话「不经判定」/ 任务会话「注入任务」；user 无标注', () => {
    expect(operatorNoteOf('reception')).toBe('不经判定');
    expect(operatorNoteOf('task')).toBe('注入任务');
    expect(operatorNoteOf('user')).toBe('注入任务'); // user 形态不画介入气泡（调用方不取）——文档化缺省
  });
});
