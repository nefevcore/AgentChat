// ============================================================
// 会话粘性 cwd（cr-1868）：命令收尾回报进程真实 cwd → 同会话下次调用
// 未给 workdir 时作缺省。显式 workdir 恒优先；越界 / 已删回落并提示；
// 后台任务只读不写；退出码语义不因收尾改变。
// 立项依据（账本实测 2,255 会话 / 33,922 次 pwsh 调用）：cd 前缀 2.6%，
// 其中半数只是 cd 到仓库根——无挂载工作区的会话每条命令都在重敲 cd。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CMD_TOOL, exec, tmpRoot, boot } from './helpers.ts';
import { prepareBash, preparePwsh } from '../src/shells.ts';

const IS_WIN = process.platform === 'win32';
/** 平台方言 cd（pwsh 直写 Set-Location——cd 是其别名） */
const cd = (dir: string): string => (IS_WIN ? `Set-Location ${dir}` : `cd ${dir}`);

describe(`ac-shell-tools ${CMD_TOOL} 会话粘性 cwd（cr-1868）`, () => {
  it('同会话：首条 cd 进子目录，次条未给 workdir 即在子目录执行（cwd_is_default=false）', async () => {
    const root = tmpRoot();
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub);
    const { ctx } = await boot(root);
    const first = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-sticky', args: { command: `${cd('sub')}; echo in-sub` } });
    expect(first.ok).toBe(true);
    expect(path.resolve(first.output.cwd)).toBe(path.resolve(root)); // 首条仍在缺省目录起步
    const second = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-sticky', args: { command: 'echo here' } });
    expect(second.ok).toBe(true);
    expect(path.resolve(second.output.cwd)).toBe(path.resolve(sub));
    expect(second.output.cwd_is_default).toBe(false);
  });

  it('显式 workdir 恒优先于记忆；显式目录里结束的命令同样成为新记忆', async () => {
    const root = tmpRoot();
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const { ctx } = await boot(root);
    await exec(ctx, { name: CMD_TOOL, conversationId: 'c-explicit', args: { command: `${cd('a')}; echo a` } });
    const r = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-explicit', args: { command: 'echo b', workdir: 'b' } });
    expect(r.ok).toBe(true);
    expect(path.resolve(r.output.cwd)).toBe(path.resolve(b));
    const next = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-explicit', args: { command: 'echo b-again' } });
    expect(path.resolve(next.output.cwd)).toBe(path.resolve(b));
  });

  it('会话隔离：另一会话与无会话键的调用都不继承记忆', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'sub'));
    const { ctx } = await boot(root);
    await exec(ctx, { name: CMD_TOOL, conversationId: 'c-owner', args: { command: `${cd('sub')}; echo x` } });
    const other = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-other', args: { command: 'echo y' } });
    expect(path.resolve(other.output.cwd)).toBe(path.resolve(root));
    expect(other.output.cwd_is_default).toBe(true);
    const noConv = await exec(ctx, { name: CMD_TOOL, args: { command: 'echo z' } });
    expect(path.resolve(noConv.output.cwd)).toBe(path.resolve(root));
  });

  it('记忆目录被删：回落缺省 + note 说明 + 记忆作废（不再反复提示）', async () => {
    const root = tmpRoot();
    const sub = path.join(root, 'gone');
    fs.mkdirSync(sub);
    const { ctx } = await boot(root);
    await exec(ctx, { name: CMD_TOOL, conversationId: 'c-gone', args: { command: `${cd('gone')}; echo x` } });
    fs.rmSync(sub, { recursive: true, force: true });
    const r = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-gone', args: { command: 'echo y' } });
    expect(r.ok).toBe(true);
    expect(path.resolve(r.output.cwd)).toBe(path.resolve(root));
    expect(r.output.cwd_is_default).toBe(true);
    expect(String(r.output.note)).toContain('记忆的目录已失效');
    const again = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-gone', args: { command: 'echo z' } });
    expect(again.output.note).toBeUndefined();
  });

  it('cd 失败不改变记忆（目录不存在 → cwd 原地不动）', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'sub'));
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-fail', args: { command: cd('no-such-dir') } });
    expect(r.output.exit_code).toBe(1); // cd 失败 = command-feedback
    const next = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-fail', args: { command: 'echo y' } });
    expect(path.resolve(next.output.cwd)).toBe(path.resolve(root));
  });

  it('退出码语义不因收尾改变：exit 3 / 原生命令非零 / 纯 cmdlet 失败 → 1', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const conv = 'c-rc';
    const e3 = await exec(ctx, { name: CMD_TOOL, conversationId: conv, args: { command: 'exit 3' } });
    expect(e3.output.exit_code).toBe(3);
    const native = IS_WIN ? 'cmd /c exit 7' : 'sh -c "exit 7"';
    const n7 = await exec(ctx, { name: CMD_TOOL, conversationId: conv, args: { command: native } });
    expect(n7.output.exit_code).toBe(7);
    const cmdletFail = IS_WIN ? 'Get-Item ./definitely-missing-ac-cwd-item' : 'false';
    const cf = await exec(ctx, { name: CMD_TOOL, conversationId: conv, args: { command: cmdletFail } });
    expect(cf.output.exit_code).toBe(1);
  });

  it('用户命令自己 exit：收尾不跑、记忆不更新（文档化行为——丢一次便利）', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'sub'));
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-exit', args: { command: `${cd('sub')}; exit 0` } });
    expect(r.ok).toBe(true);
    const next = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-exit', args: { command: 'echo y' } });
    expect(path.resolve(next.output.cwd)).toBe(path.resolve(root));
  });

  it('后台任务：读记忆作 cwd，但不写记忆（收束时机归 job）', async () => {
    const root = tmpRoot();
    const a = path.join(root, 'a');
    const b = path.join(root, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const { ctx } = await boot(root);
    await exec(ctx, { name: CMD_TOOL, conversationId: 'c-bg', args: { command: `${cd('a')}; echo a` } });
    const bg = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-bg', args: { command: `${cd('b')}; echo b`, background: true } });
    expect(bg.ok).toBe(true);
    expect(path.resolve(bg.output.cwd)).toBe(path.resolve(a));
    const next = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-bg', args: { command: 'echo y' } });
    expect(path.resolve(next.output.cwd)).toBe(path.resolve(a));
    // 等后台进程本体退出：它以 tmpRoot 下目录为 cwd，afterEach 递归清理会撞
    // Windows EPERM（并行集成跑实测）
    const jobId = bg.output.job_id as string;
    for (const until = Date.now() + 8000; ctx.jobs.get(jobId).status !== 'completed'; ) {
      if (Date.now() > until) throw new Error(`后台任务 ${jobId} 未在 8s 内结束`);
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it('回报文件正常路径零残留（读后即删）', async () => {
    const root = tmpRoot();
    const logDir = path.join(root, 'logs');
    const { ctx } = await boot(root, { logDir });
    const r = await exec(ctx, { name: CMD_TOOL, conversationId: 'c-clean', args: { command: 'echo x' } });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.startsWith('ac-cwd-')) : []).toEqual([]);
  });
});

describe('prepare 收尾包装（cr-1868；bash 分支本机不可执行，纯函数锚定）', () => {
  it('不给 cwdFile：pwsh / bash 包装零变化', () => {
    expect(preparePwsh('echo x').commandToRun).not.toContain('WriteAllText');
    expect(prepareBash('echo x')).toEqual({ commandToRun: 'echo x' });
  });

  it('preparePwsh 给 cwdFile：捕 $? → 写 cwd（单引号转义）→ 退出码透传 → 失败 exit 1', () => {
    const s = preparePwsh('echo x', "C:/tmp/o'brien/dir.txt").commandToRun;
    expect(s).toContain('echo x; $__acOk = $?; ');
    expect(s).toContain("[System.IO.File]::WriteAllText('C:/tmp/o''brien/dir.txt', (Get-Location).ProviderPath)");
    expect(s.endsWith('if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $__acOk) { exit 1 }')).toBe(true);
  });

  it('prepareBash 给 cwdFile：换行追加（注释结尾安全）+ 单引号转义 + 保 $?', () => {
    const s = prepareBash('echo x # 注释', "/tmp/o'brien/dir.txt").commandToRun;
    expect(s).toBe("echo x # 注释\n__ac_rc=$?\nprintf '%s' \"$PWD\" > '/tmp/o'\\''brien/dir.txt'\nexit $__ac_rc");
  });
});
