// ============================================================
// jump-target.test.ts —— 运行中条目 → 主区跳转目标（cr-1534 single 分支
// 用户会话门控）：uuid 键三态同形，子 Agent / Agent 间任务会话的运行行不走
// single 视角（不在 singles 清单——入口在子Agent / 任务小节的只读视角）。
// ============================================================
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { jumpTargetOf, type RunsRunningEntry } from 'ac-client-ui-runview/client';

const USER_SINGLE = '0198b2c1-7a2e-7d1e-9f0a-c4e000000031';
const CHILD_UUID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000032';
const entry = (convKey: string, kind: RunsRunningEntry['kind'], agentId = 'alpha'): RunsRunningEntry => ({ convKey, kind, agentId, startedAt: 0 });
const known = new Set([USER_SINGLE]);

describe('jumpTargetOf（cr-1534）', () => {
  it('single：用户会话（清单在场）可跳；子 Agent / 任务 uuid 不可跳（null）', () => {
    expect(jumpTargetOf(entry(`single~${USER_SINGLE}`, 'single'), 'user', (id) => known.has(id))).toEqual({ kind: 'single', id: USER_SINGLE });
    expect(jumpTargetOf(entry(`single~${CHILD_UUID}`, 'single'), 'user', (id) => known.has(id))).toBeNull();
    // 清单未就绪（判据恒 true——面板冷启动窗口放行）
    expect(jumpTargetOf(entry(`single~${CHILD_UUID}`, 'single'), 'user', () => true)).toEqual({ kind: 'single', id: CHILD_UUID });
  });

  it('群 / viewer 参与对桶 → 直答；Agent↔Agent / 自会话 → pair 只读视角（既有语义不变）', () => {
    expect(jumpTargetOf(entry('group~g-1~alpha', 'group'), 'user', () => false)).toEqual({ kind: 'group', id: 'g-1' });
    expect(jumpTargetOf(entry('chat~alpha~user', 'chat'), 'user', () => false)).toEqual({ kind: 'agent', id: 'alpha' });
    expect(jumpTargetOf(entry('chat~user~user', 'chat', 'user'), 'user', () => false)).toEqual({ kind: 'agent', id: 'user' });
    expect(jumpTargetOf(entry('chat~admin~beta', 'chat'), 'user', () => false)).toEqual({ kind: 'pair', a: 'admin', b: 'beta' });
    expect(jumpTargetOf(entry('chat~alpha~alpha', 'chat'), 'user', () => false)).toEqual({ kind: 'pair', a: 'alpha', b: 'alpha' });
  });
});