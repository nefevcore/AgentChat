// ============================================================
// inherit.test.ts —— spawn 物化单源回归锁（cr-856 症状三）
//
// 「什么该继承」判据收拢后用纯函数直测锁定：过滤词表 / 会话映射表 /
// 形态合成 / workdir 与 model 快照。此前这些语义散在 spawnOp 内联，
// 只能经服务面间接触达（新键登记靠记忆——继承问题反复的根源）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { filterSpawnTools, inheritSpawnTools, convInheritOf } from '../src/inherit.ts';

describe('cr-856 spawn 物化单源（inherit.ts）', () => {
  it('filterSpawnTools：行 id 词形——未命中/subagent/run-code/父行集外拒绝，面内授予', () => {
    // cr-1022 批4：词面 = 父壳活装配行集（bootShell 注入——静态目录不查）
    const shellRowIds = new Set(['fs-tools', 'fs-search', 'shell-tools', 'ledger', 'tools', 'browser', 'subagent', 'run-code']);
    const parentIds = new Set(['fs-tools', 'fs-search', 'shell-tools', 'ledger', 'tools']);
    const out = filterSpawnTools(['fs-search', 'subagent', 'run-code', 'healthz', 'browser', 'fs_read'], parentIds, shellRowIds);
    expect(out.granted).toEqual(['fs-search']);
    expect(out.rejected).toContain('subagent'); // 拒绝词（防子孙无限增长）
    expect(out.rejected).toContain('run-code'); // 拒绝词（子域程序化形态收窄）
    expect(out.rejected).toContain('healthz'); // 未命中目录
    expect(out.rejected).toContain('browser'); // 不属父行集
    expect(out.rejected).toContain('fs_read'); // 工具名词形退役——不再展开
  });

  it('inheritSpawnTools（cr-1920 继承路径）：父行集去 subagent、run-code 保留（工具调用模式随父继承）、去重保序', () => {
    expect(inheritSpawnTools(['fs-tools', 'run-code', 'subagent', 'shell-tools', 'fs-tools'])).toEqual(['fs-tools', 'run-code', 'shell-tools']);
    expect(inheritSpawnTools([])).toEqual([]);
  });

  it('convInheritOf（cr-1082 access 臂退役；cr-1794 issueSubmit 退役）：仅 browserTier 层级映射；access/tc-*/issueSubmit 无继承面', () => {
    const full = convInheritOf({ access: 'full-access', toolMode: 'tc-programmatic', browserTier: 'inject', issueSubmit: 'enabled' });
    expect(full).toEqual({ browserLevel: 'inject' }); // access 不继承（子档位 = 沙箱常量）
    // 空面无词
    expect(convInheritOf({})).toEqual({});
  });

});
