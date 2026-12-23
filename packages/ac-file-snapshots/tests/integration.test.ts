// ============================================================
// ac-file-snapshots/tests/integration.test.ts —— 工具行 × 快照
// 服务集成验收（方案 C 挂点）
//
// 真实工具执行（fs-tools write/edit + str-replace-editor 三命令）
// 时快照服务收到 ensure：存量文件首编辑前内容入快照；同会话二写
// no-op；跨会话独立；无 conversationId（宿主直调）不触发。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as configRow from 'ac-config';
import * as fsToolsRow from 'ac-fs-tools';
import * as sreRow from 'ac-str-replace-editor';
import * as snapshotsRow from 'ac-file-snapshots';
import type { FileSnapshotsService, FileVersionsService } from 'ac-file-snapshots';

type ExecRes = { ok: boolean; output: any; error?: string };
async function exec(ctx: Context, call: Record<string, unknown>): Promise<ExecRes> {
  return (await ctx.tools.execute(call as never)) as ExecRes;
}

const tmps: string[] = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-snapint-'));
  tmps.push(dir);
  return dir;
}

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot(root: string, snapRoot: string, snapOpts: Record<string, unknown> = {}) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [configRow, { root }], // settings 层热更测试用（config.json 落临时根）
    [fsToolsRow, { workdir: root }],
    [sreRow, { workdir: root }],
  ];
  // cr-1812：agents 面桩（settingsOf 按会话键分流）——可选项不进行 options
  const { agents, ...snapOptions } = snapOpts;
  if (agents !== undefined) {
    rows.push([{
      name: 'mock-agents',
      apply(c: Context) {
        c.provide('agents', agents);
      },
    }, undefined]);
  }
  rows.push([snapshotsRow, snapOptions as never]);
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('方案 C 挂点 —— 工具写路径 × 快照服务', () => {
  it('edit 存量文件：首编辑前内容入快照；同会话再写 no-op', async () => {
    const root = tmpRoot();
    const snapRoot = path.join(root, 'snaps');
    const target = path.join(root, 'old.ts');
    fs.writeFileSync(target, 'before\n', 'utf-8');
    const { ctx } = await boot(root, snapRoot);

    const r = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'old.ts', old_string: 'before', new_string: 'after' },
      conversationId: 'conv~1',
    });
    expect(r.ok).toBe(true);
    const svc = ctx.fileSnapshots as FileSnapshotsService;
    const snap = svc.get('conv~1', target);
    expect(snap?.content).toBe('before\n'); // 首编辑前的磁盘内容

    // 同会话第二次编辑——快照不变
    await exec(ctx, {
      name: 'edit',
      args: { file_path: 'old.ts', old_string: 'after', new_string: 'final' },
      conversationId: 'conv~1',
    });
    expect(svc.get('conv~1', target)?.content).toBe('before\n');
  });

  it('write 新建文件：首见不存在快照（content=null）；跨会话独立', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileSnapshots as FileSnapshotsService;

    await exec(ctx, {
      name: 'write',
      args: { file_path: 'fresh.md', content: 'v1\n' },
      conversationId: 'conv~a',
    });
    const target = path.join(root, 'fresh.md');
    expect(svc.get('conv~a', target)?.content).toBe(null); // 首见不存在

    // 另一会话覆盖写——该会话首见 = v1 内容
    await exec(ctx, {
      name: 'write',
      args: { file_path: 'fresh.md', content: 'v2\n' },
      conversationId: 'conv~b',
    });
    expect(svc.get('conv~b', target)?.content).toBe('v1\n');
  });

  it('str_replace_editor 三命令均挂快照', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileSnapshots as FileSnapshotsService;

    // create（新建——null 快照）
    await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'create', path: 'n.md', file_text: 'l1\nl2\n' },
      conversationId: 'conv~s',
    });
    expect(svc.get('conv~s', path.join(root, 'n.md'))?.content).toBe(null);

    // str_replace（存量——快照 = create 后内容）
    await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'n.md', old_str: 'l2', new_str: 'L2' },
      conversationId: 'conv~s',
    });
    expect(svc.get('conv~s', path.join(root, 'n.md'))?.content).toBe(null); // 同会话 no-op

    // insert（另一会话——快照 = str_replace 后内容）
    await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'insert', path: 'n.md', new_str: 'top', insert_line: 0 },
      conversationId: 'conv~t',
    });
    expect(svc.get('conv~t', path.join(root, 'n.md'))?.content).toBe('l1\nL2\n');
  });

  it('无 conversationId（宿主直调）不触发快照；list/drop 往返', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'x.ts'), 'x\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    await exec(ctx, { name: 'edit', args: { file_path: 'x.ts', old_string: 'x', new_string: 'y' } });
    const svc = ctx.fileSnapshots as FileSnapshotsService;
    expect(svc.list('conv~none')).toHaveLength(0);

    // 带会话键写 → list 可见 → drop 清空
    await exec(ctx, { name: 'write', args: { file_path: 'y.ts', content: '1\n' }, conversationId: 'conv~z' });
    expect(svc.list('conv~z')).toHaveLength(1);
    svc.dropConversation('conv~z');
    expect(svc.list('conv~z')).toHaveLength(0);
  });

  it('准入双闸：二进制/超限文件编辑照常成功，快照只落 skipped 标记', async () => {
    const root = tmpRoot();
    // maxBytes=16：小文本可入，超限被拒
    const { ctx } = await boot(root, path.join(root, 'snaps'), { maxBytes: 16 });
    const svc = ctx.fileSnapshots as FileSnapshotsService;
    const bin = path.join(root, 'blob.bin');
    fs.writeFileSync(bin, Buffer.from([0x00, 0x01, 0x02]));
    const big = path.join(root, 'big.log');
    fs.writeFileSync(big, 'z'.repeat(26) + 'UNIQUE-MARK' + 'z'.repeat(28), 'utf-8'); // 64 B，标记唯一

    // 二进制文件 edit 成功（写路径不受快照准入影响）+ skipped=not-text
    const r1 = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'blob.bin', old_string: '', new_string: 'A' },
      conversationId: 'conv~g',
    });
    expect(r1.ok).toBe(true);
    expect(svc.get('conv~g', bin)!.skipped).toBe('not-text');

    // 超限文本 edit 成功 + skipped=too-large
    const r2 = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'big.log', old_string: 'UNIQUE-MARK', new_string: 'REPLACED!' },
      conversationId: 'conv~g',
    });
    expect(r2.ok).toBe(true);
    expect(svc.get('conv~g', big)!.skipped).toBe('too-large');

    // 小文本文件照常全量快照（对照组）
    fs.writeFileSync(path.join(root, 's.txt'), 'tiny\n', 'utf-8');
    await exec(ctx, {
      name: 'edit',
      args: { file_path: 's.txt', old_string: 'tiny', new_string: 'TINY' },
      conversationId: 'conv~g',
    });
    expect(svc.get('conv~g', path.join(root, 's.txt'))!.content).toBe('tiny\n');
  });

  it('settings.fileSnapshots.maxBytes 全局层：构造吸收 + config/changed 热更 + 非法值保持现状', async () => {
    const root = tmpRoot();
    const snapRoot = path.join(root, 'snaps');
    const { ctx, fibers } = await boot(root, snapRoot);
    const svc = ctx.fileSnapshots as FileSnapshotsService;
    const cfg = ctx.get('config') as { set(key: string, value: unknown): void; get<T>(key: string): T | undefined };

    // 行配置缺省（无 maxBytes）——settings 层写入 64：构造后热更生效
    const target = path.join(root, 'hot.log');
    fs.writeFileSync(target, 'x'.repeat(128), 'utf-8');
    cfg.set('settings.fileSnapshots', { maxBytes: 64 });
    // config.set 内部 emit config/changed → applySettings 已吸收
    expect(svc.get('conv~h', target)).toBeUndefined(); // 尚未首见
    svc.ensure('conv~h', target);
    expect(svc.get('conv~h', target)!.skipped).toBe('too-large'); // 热更后 64B 上限生效

    // 调大 → 同一会话另一文件恢复全量快照
    cfg.set('settings.fileSnapshots', { maxBytes: 4096 });
    const target2 = path.join(root, 'hot2.log');
    fs.writeFileSync(target2, 'y'.repeat(128), 'utf-8');
    svc.ensure('conv~h', target2);
    expect(svc.get('conv~h', target2)!.content).toBe('y'.repeat(128));

    // 非法值（负数）——保持现状（4096 不变）
    cfg.set('settings.fileSnapshots', { maxBytes: -1 });
    const target3 = path.join(root, 'hot3.log');
    fs.writeFileSync(target3, 'z'.repeat(300), 'utf-8');
    svc.ensure('conv~h', target3);
    expect(svc.get('conv~h', target3)!.content).toBe('z'.repeat(300)); // 仍按 4096 快照

    // 0 = 关闭上限
    cfg.set('settings.fileSnapshots', { maxBytes: 0 });
    const target4 = path.join(root, 'hot4.log');
    fs.writeFileSync(target4, 'w'.repeat(99999), 'utf-8');
    svc.ensure('conv~h', target4);
    expect(svc.get('conv~h', target4)!.content).toBe('w'.repeat(99999));
    void fibers;
  });

  it('快照行缺席：工具照常工作（软依赖不阻断）', async () => {
    const root = tmpRoot();
    const ctx = new Context();
    const fibers: Fiber[] = [];
    for (const [plugin, config] of [
      [toolsRow, undefined],
      [llmRow, undefined],
      [loopRow, undefined],
      [fsToolsRow, { workdir: root }],
    ] as Array<[unknown, unknown]>) {
      const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
      await fiber;
      fibers.push(fiber);
    }
    booted.push({ ctx, fibers });
    fs.writeFileSync(path.join(root, 'a.ts'), 'v1\n', 'utf-8');
    const r = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'a.ts', old_string: 'v1', new_string: 'v2' },
      conversationId: 'conv~x',
    });
    expect(r.ok).toBe(true); // 无快照行——写路径不受影响
    expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf-8')).toBe('v2\n');
  });
});

describe('cr-1653 版本保护 —— 工具写路径 × fileVersions（strict 缺省）', () => {
  it('read 登记票据 → 他人改 → edit 被拒（含归因 + diff）；重新 read 后放行', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'shared.ts');
    fs.writeFileSync(target, 'line-a\nline-b\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    // 流 A read（登记票据）
    const r1 = await exec(ctx, { name: 'read', args: { file_path: 'shared.ts' }, agentId: 'A', conversationId: 'c1' });
    expect(r1.ok).toBe(true);
    // 流 B（另一 Agent 另一会话）改同一文件——B 没 read 过，edit 无票据放行（old_string 兜底）
    const r2 = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'shared.ts', old_string: 'line-b', new_string: 'line-B' },
      agentId: 'B', conversationId: 'c2',
    });
    expect(r2.ok).toBe(true);
    // 流 A 用陈旧视图 edit——拒绝，消息含归因与 diff
    const r3 = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'shared.ts', old_string: 'line-a', new_string: 'line-A' },
      agentId: 'A', conversationId: 'c1',
    });
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain('版本保护');
    expect(r3.error).toContain('Agent B');
    // since-read diff（ac-edit-core generateDiffString 行号形态：`- 2 line-b`）
    expect(r3.error).toContain('- 2 line-b');
    expect(r3.error).toContain('+ 2 line-B');
    expect(r3.error).toContain('自你上次读取以来的 diff');
    expect(fs.readFileSync(target, 'utf-8')).toBe('line-a\nline-B\n'); // 文件原状
    // 流 A 重新 read → 票据更新 → 放行；read 输出带变更警告
    const r4 = await exec(ctx, { name: 'read', args: { file_path: 'shared.ts' }, agentId: 'A', conversationId: 'c1' });
    expect(r4.output.note).toContain('已被修改');
    const r5 = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'shared.ts', old_string: 'line-a', new_string: 'line-A' },
      agentId: 'A', conversationId: 'c1',
    });
    expect(r5.ok).toBe(true);
    // 版本链：B 的写 + A 的写（归因可查）
    const svc = ctx.fileVersions as FileVersionsService;
    const chain = svc.chainOf(target);
    // 链：read 锚点（A 首次 read——非工具写入文件的观察锚点）→ B 的 edit → A 的 edit
    expect(chain.map((e) => e.tool)).toEqual(['read', 'edit', 'edit']);
    expect(chain.slice(1).map((e) => e.agent)).toEqual(['B', 'A']);
    expect(chain[2].prev).toBe(chain[1].next); // 哈希链连续
    expect(chain.every((e) => e.blob)).toBe(true); // 全文 blob 在场（回滚能力预留）
  });

  it('cr-1960：read 过的文件被命令删除 → write 放行（按新建；此前按「票据不符」永久拒、read 又 ENOENT）；删后他人重建则仍拒', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'gone.md');
    fs.writeFileSync(target, 'v1\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const a = { agentId: 'A', conversationId: 'c1' };
    expect((await exec(ctx, { name: 'read', args: { file_path: 'gone.md' }, ...a })).ok).toBe(true);
    // 本流 pwsh 删掉它（不经工具写路径、不落链、票据不动）；read 必 ENOENT、票据不刷新
    fs.rmSync(target);
    expect((await exec(ctx, { name: 'read', args: { file_path: 'gone.md' }, ...a })).ok).toBe(false);
    const r1 = await exec(ctx, { name: 'write', args: { file_path: 'gone.md', content: 'v2\n' }, ...a });
    expect(r1.ok).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('v2\n');
    const chain = (ctx.fileVersions as FileVersionsService).chainOf(target);
    expect(chain[chain.length - 1].prev).toBeNull(); // 链上按新建记（prev null），旧版 blob 仍在场
    // 删后他人重建了不同内容——磁盘上又有可丢的内容，陈旧视图照拒
    fs.rmSync(target);
    fs.writeFileSync(target, 'v3\n', 'utf-8');
    const r2 = await exec(ctx, { name: 'write', args: { file_path: 'gone.md', content: 'v4\n' }, ...a });
    expect(r2.ok).toBe(false);
    expect(fs.readFileSync(target, 'utf-8')).toBe('v3\n');
  });

  it('write 覆盖从未 read 的已存在文件 → 拒（无兜底主口）；新建文件放行；read 后放行', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'exists.md'), 'old\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const r1 = await exec(ctx, { name: 'write', args: { file_path: 'exists.md', content: 'new\n' }, agentId: 'A', conversationId: 'c1' });
    expect(r1.ok).toBe(false);
    expect(r1.error).toContain('从未 read');
    expect(fs.readFileSync(path.join(root, 'exists.md'), 'utf-8')).toBe('old\n');
    const r2 = await exec(ctx, { name: 'write', args: { file_path: 'fresh.md', content: 'x\n' }, agentId: 'A', conversationId: 'c1' });
    expect(r2.ok).toBe(true); // 新建放行
    await exec(ctx, { name: 'read', args: { file_path: 'exists.md' }, agentId: 'A', conversationId: 'c1' });
    const r3 = await exec(ctx, { name: 'write', args: { file_path: 'exists.md', content: 'new\n' }, agentId: 'A', conversationId: 'c1' });
    expect(r3.ok).toBe(true);
  });

  it('edit 三态（cr-1683 收口为 old_string 单形态）：无票据放行（old_string 自身是内容断言）；read 后编辑落点正确；他人改后拒并归因', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'anch.ts');
    fs.writeFileSync(target, 'l1\n\tl2 tab\nl3\nl4\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    // ① 无票据：edit 放行——old_string 自身是内容断言，匹配上即说明状态预期
    const r0 = await exec(ctx, {
      name: 'edit', args: { file_path: 'anch.ts', old_string: 'l4', new_string: 'L4' }, agentId: 'A', conversationId: 'c1',
    });
    expect(r0.ok).toBe(true);
    expect(fs.readFileSync(target, 'utf-8')).toBe('l1\n\tl2 tab\nl3\nL4\n');
    // ② read 登记票据 → 编辑；old_string 带 Tab 缩进原样匹配（精确命中）
    await exec(ctx, { name: 'read', args: { file_path: 'anch.ts' }, agentId: 'A', conversationId: 'c1' });
    const r1 = await exec(ctx, {
      name: 'edit', args: { file_path: 'anch.ts', old_string: '\tl2 tab\nl3', new_string: '\tL2\nL3' }, agentId: 'A', conversationId: 'c1',
    });
    expect(r1.ok).toBe(true);
    expect(r1.output.fuzzy_matches).toBe(0);
    expect(r1.output.first_changed_line).toBe(2);
    expect(fs.readFileSync(target, 'utf-8')).toBe('l1\n\tL2\nL3\nL4\n');
    // ③ 他人改（另一流）→ A 的票据过期，拒并归因
    await exec(ctx, {
      name: 'edit', args: { file_path: 'anch.ts', old_string: 'L4', new_string: 'L4-other' }, agentId: 'B', conversationId: 'c2',
    });
    const r2 = await exec(ctx, {
      name: 'edit', args: { file_path: 'anch.ts', old_string: 'l1', new_string: 'L1' }, agentId: 'A', conversationId: 'c1',
    });
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('版本保护');
    expect(r2.error).toContain('Agent B');
    expect(fs.readFileSync(target, 'utf-8')).toBe('l1\n\tL2\nL3\nL4-other\n');
    // 版本链：① 的无票据 edit 同样落链（无票据只影响写前校验，不影响写后入链）
    const chain = (ctx.fileVersions as FileVersionsService).chainOf(target);
    expect(chain.map((e) => e.tool)).toEqual(['edit', 'edit', 'edit']);
  });



  it('同一步并行多个 edit 同文件：票据在每次成功写后更新——不被自己拒掉', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'multi.ts'), 'a\nb\nc\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    await exec(ctx, { name: 'read', args: { file_path: 'multi.ts' }, agentId: 'A', conversationId: 'c1' });
    const results = await Promise.all([
      exec(ctx, { name: 'edit', args: { file_path: 'multi.ts', old_string: 'a', new_string: 'A' }, agentId: 'A', conversationId: 'c1' }),
      exec(ctx, { name: 'edit', args: { file_path: 'multi.ts', old_string: 'b', new_string: 'B' }, agentId: 'A', conversationId: 'c1' }),
      exec(ctx, { name: 'edit', args: { file_path: 'multi.ts', old_string: 'c', new_string: 'C' }, agentId: 'A', conversationId: 'c1' }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(fs.readFileSync(path.join(root, 'multi.ts'), 'utf-8')).toBe('A\nB\nC\n');
  });

  it('档位：Agent 级 settings[fs-tools].versioning=off 关闭；foreign 放行本流 shell 直改；strict 拒', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'mode.ts');
    fs.writeFileSync(target, 'v1\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileVersions as FileVersionsService;
    // 本流 read 后用 pwsh 直改（模拟：外部写，不经工具）
    await exec(ctx, { name: 'read', args: { file_path: 'mode.ts' }, agentId: 'A', conversationId: 'c1' });
    fs.writeFileSync(target, 'v1\nvia-shell\n', 'utf-8');
    // strict（缺省）：拒
    const r1 = await exec(ctx, { name: 'edit', args: { file_path: 'mode.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A', conversationId: 'c1' });
    expect(r1.ok).toBe(false);
    // 经 noteShellFinished 记账（shell-tools 命令结束接入点——对本流 read-set 复哈希）
    expect(svc.noteShellFinished({ agentId: 'A', conversationId: 'c1' }, 'pwsh')).toBe(1);
    expect(svc.chainOf(target).map((e) => e.tool)).toContain('pwsh'); // 落了归因本流 shell 的条目
    // 没装 agents 服务：settings 档位读不到 → 用全壳兜底（行配置 versioning）验证 foreign
    const root2 = tmpRoot();
    const target2 = path.join(root2, 'mode2.ts');
    fs.writeFileSync(target2, 'v1\n', 'utf-8');
    const { ctx: ctx2 } = await boot(root2, path.join(root2, 'snaps2'), { versioning: 'foreign' } as never);
    await exec(ctx2, { name: 'read', args: { file_path: 'mode2.ts' }, agentId: 'A', conversationId: 'c1' });
    // foreign 档：本流 read → shell 直改（记账）→ 最后写入者是本流 → edit 放行
    fs.writeFileSync(target2, 'v1\nvia-shell\n', 'utf-8');
    (ctx2.fileVersions as FileVersionsService).noteShellFinished({ agentId: 'A', conversationId: 'c1' }, 'pwsh');
    const r2 = await exec(ctx2, { name: 'edit', args: { file_path: 'mode2.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A', conversationId: 'c1' });
    expect(r2.ok).toBe(true);
    void svc;
  });

  it('cr-1812 工作区层：会话挂载工作区的 settings.fs-tools.versioning 经 call.conversationId 生效；同 Agent 无会话键不受影响', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'wmode.ts');
    fs.writeFileSync(target, 'v1\n', 'utf-8');
    // agents 面按第三参分流：挂载会话 → W 层 off；无会话键 → 无单元（走 strict 缺省）
    const { ctx } = await boot(root, path.join(root, 'snaps'), {
      agents: { settingsOf: (_id: string, _name?: string, cid?: string) => (cid === 'conv-w' ? { versioning: 'off' } : undefined) },
    });
    await exec(ctx, { name: 'read', args: { file_path: 'wmode.ts' }, agentId: 'A', conversationId: 'conv-w' });
    fs.writeFileSync(target, 'v1\nexternal\n', 'utf-8');
    // W 层 off：外部改动后 edit 放行（strict 下会拒）
    const inWs = await exec(ctx, { name: 'edit', args: { file_path: 'wmode.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A', conversationId: 'conv-w' });
    expect(inWs.ok).toBe(true);
    // 对照：同 Agent 有身份但无会话键——桩按 cid 分流，无 cid 即无单元 → strict 拒
    const root2 = tmpRoot();
    const target2 = path.join(root2, 'wmode2.ts');
    fs.writeFileSync(target2, 'v1\n', 'utf-8');
    const { ctx: ctx2 } = await boot(root2, path.join(root2, 'snaps2'), {
      agents: { settingsOf: (_id: string, _name?: string, cid?: string) => (cid === 'conv-w' ? { versioning: 'off' } : undefined) },
    });
    await exec(ctx2, { name: 'read', args: { file_path: 'wmode2.ts' }, agentId: 'A' });
    fs.writeFileSync(target2, 'v1\nexternal\n', 'utf-8');
    const noCid = await exec(ctx2, { name: 'edit', args: { file_path: 'wmode2.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A' });
    expect(noCid.ok).toBe(false);
  });

  it('档位全局层键名统一（cr-1764）：settings.fs-tools.versioning 热更；旧键 fileVersions.versioning 一次性迁移（评审 P1-1）；新键在场旧键不动', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileVersions as FileVersionsService;
    const cfg = ctx.get('config') as { set(key: string, value: unknown): void; get<T>(key: string): T | undefined };
    const mode = () => (svc as unknown as { defaultMode: string }).defaultMode; // 热更观测点（不依赖票据语义）
    expect(mode()).toBe('strict'); // 缺省
    // 新键热更
    cfg.set('settings.fs-tools', { versioning: 'off' });
    expect(mode()).toBe('off');
    // 旧键一次性迁移：旧键在场 + 新键缺席 → 值搬到新键、旧键删除（fileVersions 其余键保留）、defaultMode 取旧值
    cfg.set('settings.fs-tools', {});
    cfg.set('settings.fileVersions', { maxBytes: 4096, versioning: 'foreign' });
    expect(mode()).toBe('foreign');
    expect(cfg.get('settings.fs-tools')).toEqual({ versioning: 'foreign' }); // 落盘新键——面板「缺省」徽章不再说谎
    expect(cfg.get('settings.fileVersions')).toEqual({ maxBytes: 4096 }); // 旧键删除、maxBytes 保留
    // 迁移幂等：再次触发 config/changed 不重复写（旧键已不在）
    cfg.set('settings.fileVersions', { maxBytes: 8192 });
    expect(mode()).toBe('foreign');
    expect(cfg.get('settings.fs-tools')).toEqual({ versioning: 'foreign' });
    // 新键在场时旧键不动（新键优先，旧键原样留在 fileVersions——用户显式写过新键即以新键为准）
    cfg.set('settings.fs-tools', { versioning: 'strict' });
    cfg.set('settings.fileVersions', { maxBytes: 8192, versioning: 'off' });
    expect(mode()).toBe('strict');
    expect(cfg.get('settings.fileVersions')).toEqual({ maxBytes: 8192, versioning: 'off' });
    cfg.set('settings.fileVersions', { maxBytes: 8192 }); // 清掉残留旧键，后续断言不受干扰
    // 新键非法值 → 保持现状
    cfg.set('settings.fs-tools', { versioning: 'bogus' });
    expect(mode()).toBe('strict');
    // 行为层：新键 off → 外部改动放行（写路径真实消费）
    const target = path.join(root, 'g.ts');
    fs.writeFileSync(target, 'v1\n', 'utf-8');
    await exec(ctx, { name: 'read', args: { file_path: 'g.ts' }, agentId: 'A', conversationId: 'c1' });
    fs.writeFileSync(target, 'v1\nexternal\n', 'utf-8');
    expect((await exec(ctx, { name: 'edit', args: { file_path: 'g.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A', conversationId: 'c1' })).ok).toBe(false); // strict 拒
    cfg.set('settings.fs-tools', { versioning: 'off' });
    expect((await exec(ctx, { name: 'edit', args: { file_path: 'g.ts', old_string: 'v1', new_string: 'V1' }, agentId: 'A', conversationId: 'c1' })).ok).toBe(true); // off 放行
  });

  it('str_replace_editor：str_replace/insert 同受保护；create 新建落链', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'sre.ts');
    fs.writeFileSync(target, 'x\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    await exec(ctx, { name: 'read', args: { file_path: 'sre.ts' }, agentId: 'A', conversationId: 'c1' });
    await exec(ctx, { name: 'edit', args: { file_path: 'sre.ts', old_string: 'x', new_string: 'y' }, agentId: 'B', conversationId: 'c2' });
    const r = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'sre.ts', old_str: 'y', new_str: 'z' },
      agentId: 'A', conversationId: 'c1',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('版本保护');
    const c = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'create', path: 'new.md', file_text: 'n\n' },
      agentId: 'A', conversationId: 'c1',
    });
    expect(c.ok).toBe(true);
    const chain = (ctx.fileVersions as FileVersionsService).chainOf(path.join(root, 'new.md'));
    expect(chain.map((e) => e.tool)).toEqual(['str_replace_editor.create']);
  });
});

describe('cr-1677 —— shell 复哈希归因判据 + 连续编辑提示', () => {
  it('P0：别的流已写入并落链 → 本流 pwsh 只读后复哈希：不落 pwsh 条目、票据刷新到新版本', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'shared.ts');
    fs.writeFileSync(target, 'v1\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileVersions as FileVersionsService;
    // neko read（票据 = v1）
    await exec(ctx, { name: 'read', args: { file_path: 'shared.ts' }, agentId: 'neko', conversationId: 'c~neko' });
    // news 改成 v2（落链归因 news）
    await exec(ctx, { name: 'edit', args: { file_path: 'shared.ts', old_string: 'v1', new_string: 'v2' }, agentId: 'news', conversationId: 'c~news' });
    // neko 用 pwsh 读了文件（未改）→ 复哈希
    expect(svc.noteShellFinished({ agentId: 'neko', conversationId: 'c~neko' }, 'pwsh')).toBe(1);
    const chain = svc.chainOf(target);
    expect(chain.some((e) => e.tool === 'pwsh')).toBe(false); // 修复前：误记一条 neko/pwsh
    expect(chain.filter((e) => e.tool === 'edit').map((e) => e.agent)).toEqual(['news']);
    // 票据已刷新到 v2：neko 直接 edit 放行（修复前：strict 下被「陈旧」拒）
    const r = await exec(ctx, { name: 'edit', args: { file_path: 'shared.ts', old_string: 'v2', new_string: 'v3' }, agentId: 'neko', conversationId: 'c~neko' });
    expect(r.ok).toBe(true);
  });

  it('P0：本流 pwsh 真改了（链上无归因）→ 落归因本流 shell 的条目，票据不更新', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'own.ts');
    fs.writeFileSync(target, 'a\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    const svc = ctx.fileVersions as FileVersionsService;
    await exec(ctx, { name: 'read', args: { file_path: 'own.ts' }, agentId: 'me', conversationId: 'c~me' });
    fs.writeFileSync(target, 'a\nvia-shell\n', 'utf-8'); // 本流 pwsh 直改
    expect(svc.noteShellFinished({ agentId: 'me', conversationId: 'c~me' }, 'pwsh')).toBe(1);
    const chain = svc.chainOf(target);
    expect(chain.some((e) => e.tool === 'pwsh' && e.agent === 'me')).toBe(true);
    // strict：票据仍是 a → edit 被拒（模型视图陈旧）
    const r = await exec(ctx, { name: 'edit', args: { file_path: 'own.ts', old_string: 'a', new_string: 'A' }, agentId: 'me', conversationId: 'c~me' });
    expect(r.ok).toBe(false);
  });

  it('P1：同文件 60 秒内连续 ≥5 次 edit → 第 5 次起返回合并提示', async () => {
    const root = tmpRoot();
    const target = path.join(root, 'burst.md');
    fs.writeFileSync(target, 'l0\nl1\nl2\nl3\nl4\nl5\nl6\n', 'utf-8');
    const { ctx } = await boot(root, path.join(root, 'snaps'));
    await exec(ctx, { name: 'read', args: { file_path: 'burst.md' }, agentId: 'w', conversationId: 'c~w' });
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(await exec(ctx, { name: 'edit', args: { file_path: 'burst.md', old_string: `l${i}`, new_string: `L${i}` }, agentId: 'w', conversationId: 'c~w' }));
    }
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results[3]!.output.note).toBeUndefined(); // 第 4 次：未达阈值
    expect(results[4]!.output.note).toContain('连续编辑 5 次'); // 第 5 次：提示
    expect(results[4]!.output.note).toContain('write 整段');
  });
});

// cr-1208：会话删除级联已归位宿主删除 RPC（ac-host-rows singles/delete、
// group/delete、group/leave 同数据根直调 SnapshotStore.dropConversation）——
// 壳内事件订阅（cr-376）是跨进程不可达的死接线，已删除。级联验收随宿主行
// 测试（ac-host-rows/tests/singles-row.test.ts、groups-row.test.ts）。
