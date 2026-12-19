// ============================================================
// workdir-section.test.ts —— ENV_WORKDIR 段纯函数面（cr-1865）
//
// 未挂载 / 挂载共享工作区 / 穿透白名单三形态的正文锁定；注册面集成（挂载
// 变化 → ③ 重算 + #5 通知句补发）住 prefix-snapshot.test.ts。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { buildWorkdirLines, type WorkdirSource } from '../src/workdir-section.ts';

const ROOT = path.resolve('sandbox', 'test-workdir-section');

/** 基准语义与 WorkspaceShim 同构的最小源（over 覆盖挂载/白名单面） */
function source(over: Partial<WorkdirSource> = {}): WorkdirSource {
  const files = (id?: string): string => path.join(ROOT, 'files', id ?? 'shared');
  const mountedOf = (cid?: string): string | null => over.conversationWorkspaceRoot?.(cid) ?? null;
  return {
    root: ROOT,
    sandboxWorkdir: (id, cid) => mountedOf(cid) ?? files(id),
    agentWorkdir: files,
    sandboxAllowedPaths: (_id, cid) => {
      const m = mountedOf(cid);
      return m === null ? [] : [m];
    },
    ...over,
  };
}

describe('buildWorkdirLines（cr-1865 [工作目录] 段正文）', () => {
  it('未挂载：工作目录 = Agent 私有工作区（files/<id>），两行、无白名单', () => {
    const out = buildWorkdirLines(source(), 'alpha', 'c1');
    expect(out).toBe([
      `[工作目录] ${path.join(ROOT, 'files', 'alpha')}（相对路径与命令 cwd 的解析基准）`,
      '[Agent 私有工作区] 即工作目录（本会话未挂载共享工作区）',
    ].join('\n'));
  });

  it('挂载共享工作区：工作目录指向工作区根，Agent 私有工作区分列并保持可读写；挂载根本身不进白名单', () => {
    const ws = path.resolve(ROOT, 'ws-a');
    const out = buildWorkdirLines(source({ conversationWorkspaceRoot: () => ws }), 'alpha', 'c1');
    expect(out.split('\n')).toEqual([
      `[工作目录] ${ws}（本会话挂载的共享工作区——相对路径与命令 cwd 的解析基准）`,
      `[Agent 私有工作区] ${path.join(ROOT, 'files', 'alpha')}（记忆 / 技能 / 上传等专属数据所在，仍在可读写范围内）`,
    ]);
  });

  it('穿透白名单：相对项按数据根解析、去重、剔除工作目录与私有空间自身', () => {
    const ws = path.resolve(ROOT, 'ws-a');
    const extra = path.join(ROOT, 'elsewhere');
    const out = buildWorkdirLines(source({
      conversationWorkspaceRoot: () => ws,
      sandboxAllowedPaths: () => [ws, 'exports/shared', path.join(ROOT, 'exports', 'shared'), path.join(ROOT, 'files', 'alpha'), extra],
    }), 'alpha', 'c1');
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(`[路径穿透白名单] ${path.join(ROOT, 'exports', 'shared')}；${extra} — 工作目录之外允许读写的额外路径`);
  });

  it('直连形态（无 agentId / conversationId）：基准落 shared 桶，不抛', () => {
    const out = buildWorkdirLines(source(), undefined, undefined);
    expect(out).toContain(`[工作目录] ${path.join(ROOT, 'files', 'shared')}（`);
  });
});