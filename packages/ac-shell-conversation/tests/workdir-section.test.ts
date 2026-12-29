// ============================================================
// workdir-section.test.ts —— ENV_WORKDIR 段纯函数面
//
// 未挂载 / 挂载共享工作区 / 穿透白名单三形态的正文锁定；注册面集成（挂载
// 变化 → ③ 重算 + 段指纹通知句补发）住 prefix-snapshot.test.ts。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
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

/** 数据根内路径的展示形（cr-2198：不写绝对路径） */
const inRoot = (rel: string): string => '数据根下 ' + rel + '（命令里 $env:AGENTCHAT_DATA_ROOT/' + rel + '）';

describe('buildWorkdirLines（[工作目录] 段正文）', () => {
  it('未挂载：工作目录 = Agent 私有工作区（files/<id>），两行、无白名单；数据根内路径用相对形 + 变量表达式', () => {
    const out = buildWorkdirLines(source(), 'alpha', 'c1');
    expect(out).toBe([
      `[工作目录] ${inRoot('files/alpha')}（相对路径与命令 cwd 的解析基准）`,
      '[Agent 私有工作区] 即工作目录（本会话未挂载共享工作区）',
    ].join('\n'));
    expect(out).not.toContain(ROOT); // 不泄露数据根
  });

  it('挂载共享工作区：工作目录指向工作区根（全路径——动态、用户选），Agent 私有工作区分列为数据根相对形并保持可读写；挂载根本身不进白名单', () => {
    const ws = path.resolve(ROOT, 'ws-a');
    const out = buildWorkdirLines(source({ conversationWorkspaceRoot: () => ws }), 'alpha', 'c1');
    expect(out.split('\n')).toEqual([
      `[工作目录] ${ws}（本会话挂载的共享工作区——相对路径与命令 cwd 的解析基准）`,
      `[Agent 私有工作区] ${inRoot('files/alpha')}（记忆 / 技能 / 上传等专属数据所在，仍在可读写范围内）`,
    ]);
    expect(out).not.toContain(path.join(ROOT, 'files', 'alpha'));
  });

  it('穿透白名单：相对项按数据根解析去重、剔除工作目录与私有空间自身；数据根内项写相对形、根外项保留全路径', () => {
    const ws = path.resolve(ROOT, 'ws-a');
    const outside = path.resolve(os.tmpdir(), 'ac-ws-outside');
    const out = buildWorkdirLines(source({
      conversationWorkspaceRoot: () => ws,
      sandboxAllowedPaths: () => [ws, 'exports/shared', path.join(ROOT, 'exports', 'shared'), path.join(ROOT, 'files', 'alpha'), outside],
    }), 'alpha', 'c1');
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(`[路径穿透白名单] 数据根下 exports/shared（数据根相对）；${outside} — 工作目录之外允许读写的额外路径`);
  });

  it('显式 workdir 在数据根外（用户配置）：基准与私有空间都保留全路径', () => {
    const explicit = path.resolve(os.tmpdir(), 'ac-ws-explicit');
    const out = buildWorkdirLines(source({
      sandboxWorkdir: () => explicit,
      agentWorkdir: () => explicit,
    }), 'alpha', 'c1');
    expect(out.split('\n')).toEqual([
      `[工作目录] ${explicit}（相对路径与命令 cwd 的解析基准）`,
      '[Agent 私有工作区] 即工作目录（本会话未挂载共享工作区）',
    ]);
  });

  it('直连形态（无 agentId / conversationId）：基准落 shared 桶，不抛', () => {
    const out = buildWorkdirLines(source(), undefined, undefined);
    expect(out).toContain(`[工作目录] ${inRoot('files/shared')}（`);
  });
});