// ============================================================
// inherit.test.ts —— spawn 物化单源回归锁（cr-856 症状三 → cr-1965 词形升级）
//
// 「什么该继承」判据收拢后用纯函数直测锁定：过滤词表 / 会话映射表 /
// 形态合成 / workdir 与 model 快照。此前这些语义散在 spawnOp 内联，
// 只能经服务面间接触达（新键登记靠记忆——继承问题反复的根源）。
// cr-1965：tools 词形 = 行 id ∨ 工具名（与 rows 同词法），{exclude} 减法——
// 行 id 只在被 exclude 触及时展开为剩余工具名（未触及行保留行 id，懒注册行读时展开）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { filterSpawnTools, inheritSpawnTools, convInheritOf, spawnToolsOf, type SpawnToolParent } from '../src/inherit.ts';

/** 父面样例：壳活行集含 fs-tools / shell-tools / math / subagent / run-code / browser；父 rows 只有前四 + 工具名 grep */
const PARENT: SpawnToolParent = {
  rowIds: new Set(['fs-tools', 'shell-tools', 'math', 'subagent', 'run-code']),
  toolNames: new Set(['read', 'write', 'edit', 'pwsh', 'math', 'grep', 'spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent', 'run_code']),
  forbidden: new Set(['run-code', 'run_code']),
  rowTools: { 'fs-tools': ['read', 'write', 'edit'], 'shell-tools': ['pwsh'], math: ['math'], 'subagent': ['spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent'], 'run-code': ['run_code'] },
  inheritBase: ['fs-tools', 'run-code', 'subagent', 'shell-tools', 'math'],
};

describe('cr-856 spawn 物化单源（inherit.ts）', () => {
  it('spawnToolsOf：缺省 / 非数组非对象 → undefined（继承路径）；数组 → {include}；对象只收数组键', () => {
    expect(spawnToolsOf(undefined)).toBeUndefined();
    expect(spawnToolsOf('fs-tools')).toBeUndefined();
    expect(spawnToolsOf(null)).toBeUndefined();
    expect(spawnToolsOf(['fs-tools', 'math'])).toEqual({ include: ['fs-tools', 'math'] });
    expect(spawnToolsOf({ include: ['read'], exclude: ['write'] })).toEqual({ include: ['read'], exclude: ['write'] });
    expect(spawnToolsOf({ include: 'read', exclude: ['write'] })).toEqual({ exclude: ['write'] });
    expect(spawnToolsOf({})).toEqual({});
  });

  it('filterSpawnTools include：行 id ⊆ 父行集 / 工具名 ∈ 父面 授予；恒拒词（run-code 行及其工具名——cr-1969 后 subagent 行可派）、未命中、父行集外、幻觉词皆拒', () => {
    const out = filterSpawnTools({ include: ['fs-tools', 'read', 'grep', 'math', 'pwsh', 'subagent', 'spawn_subagent', 'run-code', 'run_code', 'browser', 'healthz', 'nope_tool'] }, PARENT);
    expect(out.granted).toEqual(['fs-tools', 'read', 'grep', 'math', 'pwsh', 'subagent', 'spawn_subagent']); // 行 id 与工具名并列合法、原样保留
    expect(out.rejected).toEqual(['run-code', 'run_code', 'browser', 'healthz', 'nope_tool']);
  });

  it('filterSpawnTools include 缺席 = 继承基准原样（继承路径不减法）', () => {
    expect(filterSpawnTools(undefined, PARENT).granted).toEqual(PARENT.inheritBase);
    expect(filterSpawnTools({}, PARENT).granted).toEqual(PARENT.inheritBase);
    expect(filterSpawnTools({ exclude: [] }, PARENT).granted).toEqual(PARENT.inheritBase); // 空 exclude = 无减法
  });

  it('filterSpawnTools {exclude} 单独出现 = 继承基准减 exclude：工具名直接减；行 id 被触及时展开为剩余工具名，未触及行保留行 id', () => {
    // 减 read → fs-tools 被触及展开为 write/edit；math / shell-tools / run-code / subagent 未触及保留行 id
    expect(filterSpawnTools({ exclude: ['read'] }, PARENT).granted).toEqual(['write', 'edit', 'run-code', 'subagent', 'shell-tools', 'math']);
    // exclude 整行（行 id）= 整行工具都减
    expect(filterSpawnTools({ exclude: ['fs-tools'] }, PARENT).granted).toEqual(['run-code', 'subagent', 'shell-tools', 'math']);
    // 减不在任何行里的工具名 = 无事发生（行 id 全保留）
    expect(filterSpawnTools({ exclude: ['grep'] }, PARENT).granted).toEqual(PARENT.inheritBase);
    // exclude 侧恒拒词可减（减法只收窄）：从继承面去掉 run_code；subagent 行同样可减（父可决定子不再派）
    expect(filterSpawnTools({ exclude: ['run_code'] }, PARENT).granted).toEqual(['fs-tools', 'subagent', 'shell-tools', 'math']);
    expect(filterSpawnTools({ exclude: ['subagent'] }, PARENT).granted).toEqual(['fs-tools', 'run-code', 'shell-tools', 'math']);
  });

  it('filterSpawnTools {include, exclude}：点名清单减 exclude；exclude 幻觉词回报且不影响结果', () => {
    expect(filterSpawnTools({ include: ['fs-tools', 'math'], exclude: ['write'] }, PARENT)).toEqual({ granted: ['read', 'edit', 'math'], rejected: [] });
    expect(filterSpawnTools({ include: ['fs-tools'], exclude: ['fs-tools'] }, PARENT).granted).toEqual([]);
    const out = filterSpawnTools({ include: ['read'], exclude: ['ghost_tool', 'pwsh'] }, PARENT);
    expect(out.granted).toEqual(['read']); // pwsh 不在点名清单里——减了也无影响
    expect(out.rejected).toEqual(['ghost_tool']);
  });

  it('inheritSpawnTools（cr-1920 继承路径）：父行集原样去重保序——run-code 保留（工具调用模式随父继承）、subagent 保留（cr-1969 递归归闸）', () => {
    expect(inheritSpawnTools(['fs-tools', 'run-code', 'subagent', 'shell-tools', 'fs-tools'])).toEqual(['fs-tools', 'run-code', 'subagent', 'shell-tools']);
    expect(inheritSpawnTools([])).toEqual([]);
  });

  describe('cr-2012 投递载体补授予（parent.carrier 在场时）', () => {
    /** 父装了 submit 行：行集 / 工具面含它、展开为同名工具 */
    const WITH_SUBMIT: SpawnToolParent = {
      ...PARENT,
      rowIds: new Set([...PARENT.rowIds, 'submit']),
      toolNames: new Set([...PARENT.toolNames, 'submit']),
      rowTools: { ...PARENT.rowTools, submit: ['submit'] },
      carrier: 'submit',
    };

    it('include 路径：授予非空 ∧ 载体行在父面 ∧ 未 exclude ∧ 清单未含 → 追加到末尾（行 id / 工具名 / 带 exclude 三形态）', () => {
      expect(filterSpawnTools({ include: ['fs-tools'] }, WITH_SUBMIT).granted).toEqual(['fs-tools', 'submit']);
      expect(filterSpawnTools({ include: ['read', 'math'] }, WITH_SUBMIT).granted).toEqual(['read', 'math', 'submit']);
      expect(filterSpawnTools({ include: ['fs-tools'], exclude: ['write'] }, WITH_SUBMIT).granted).toEqual(['read', 'edit', 'submit']);
      expect(filterSpawnTools({ include: ['fs-tools'] }, WITH_SUBMIT).rejected).toEqual([]); // 补授予不进 rejected
    });

    it('退出开关与边界：显式 exclude 不补；清单已含不重复；空授予（纯推理子 / 减光）不补；父未装行不补；carrier 缺席不补；继承路径不补', () => {
      expect(filterSpawnTools({ include: ['read'], exclude: ['submit'] }, WITH_SUBMIT).granted).toEqual(['read']); // 明确不要
      expect(filterSpawnTools({ include: ['fs-tools', 'submit'] }, WITH_SUBMIT).granted).toEqual(['fs-tools', 'submit']); // 不重复
      expect(filterSpawnTools({ include: [] }, WITH_SUBMIT).granted).toEqual([]);
      expect(filterSpawnTools({ include: ['fs-tools'], exclude: ['fs-tools'] }, WITH_SUBMIT).granted).toEqual([]);
      expect(filterSpawnTools({ include: ['fs-tools'] }, { ...WITH_SUBMIT, rowIds: PARENT.rowIds }).granted).toEqual(['fs-tools']); // 父未装 submit 行
      expect(filterSpawnTools({ include: ['fs-tools'] }, PARENT).granted).toEqual(['fs-tools']); // carrier 缺席 = 纯库调用方自决
      expect(filterSpawnTools(undefined, WITH_SUBMIT).granted).toEqual(PARENT.inheritBase); // 继承路径：载体行 id 本在 inheritBase
    });
  });

  it('convInheritOf（cr-1082 access 臂退役；cr-1794 issueSubmit 退役）：仅 browserTier 层级映射；access/tc-*/issueSubmit 无继承面', () => {
    const full = convInheritOf({ access: 'full-access', toolMode: 'tc-programmatic', browserTier: 'inject', issueSubmit: 'enabled' });
    expect(full).toEqual({ browserLevel: 'inject' }); // access 不继承（子档位 = 沙箱常量）
    // 空面无词
    expect(convInheritOf({})).toEqual({});
  });

});
