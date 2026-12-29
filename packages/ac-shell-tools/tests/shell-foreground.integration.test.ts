// ============================================================
// 前台执行：输出/退出码/ANSI 清理/沙箱/tierOf
// 全为快命令（echo/exit/cat 拦截），无真实等待——本文件墙钟 ~5s。
// ============================================================
import { describe, it, expect } from 'vitest';
import { Context, Service } from '@agentchat/cordis';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as agentsRow from 'ac-agents';
import * as toolsRow from 'ac-tools';
import * as jobsRow from 'ac-jobs';
import { CMD_TOOL, exec, tmpRoot, registerTmp, boot, bootRows } from './helpers.ts';
import * as shellRow from '../src/index.ts';

describe('ac-shell-tools 平台注入', () => {
  it('按宿主平台注册单命令工具：Windows → pwsh（无别名）；Unix → bash', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const names = ctx.tools.list().map((t) => t.name).sort();
    // 单平台单工具（无别名——双名会让 tag:shell 展开出重复工具）；help 归能力行 ac-help，
    // 本树不装——注册面只有本行两件
    expect(names).toEqual(process.platform === 'win32' ? ['job', 'pwsh'] : ['bash', 'job']);
    // 门禁元数据随平台工具
    const def = ctx.tools.get(CMD_TOOL);
    expect(def?.needPermission).toBe(true); // 门禁声明字段：needPermission
    expect(def?.needPermission).toBe(true);
    // risk 自评接线：白名单命令 allow，写动词 ask（判定单测住
    // ac-sandbox-core——此处只锚接线的存在与分派）
    expect(def?.risk?.({ command: 'git status' })).toBe('allow');
    expect(def?.risk?.({ command: 'pnpm test' })).toBe('allow');
    expect(def?.risk?.({ command: 'node build.js' })).toBe('ask');
  });

  it('pwsh（Windows）Unix 命令经翻译层：translated_command 痕迹', async () => {
    if (process.platform !== 'win32') return;
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'pwsh', args: { command: 'pwd' } });
    expect(r.ok).toBe(true);
    expect(r.output.translated_command).toContain('Get-Location');
    expect(String(r.output.output).trim().length).toBeGreaterThan(0);
  });

  it('Unix 直写命令（pwsh 工具）不过翻译层：translated_command 缺省', async () => {
    if (process.platform !== 'win32') return;
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'pwsh', args: { command: 'Write-Output native-ok' } });
    expect(r.ok).toBe(true);
    expect(r.output.translated_command).toBeUndefined();
    expect(String(r.output.output)).toContain('native-ok');
  });
});

describe(`ac-shell-tools ${CMD_TOOL} 前台执行`, () => {
  it('前台执行：echo 输出 + exit_code 0；流式 onProgress 收到分片', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const chunks: string[] = [];
    const r = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'echo hello-shell' },
      onProgress: (c: string) => chunks.push(c),
    });
    expect(r.ok).toBe(true);
    expect(r.output.exit_code).toBe(0);
    expect(String(r.output.output)).toContain('hello-shell');
    expect(chunks.join('')).toContain('hello-shell');
  });

  it('结构化面板通道（cr-2118）：开跑快照 running → 收束终态 done；终态同份写进 output.panel', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const frames: Array<Record<string, unknown>> = [];
    ctx.on('tool/panel', (_call: unknown, frame: unknown) => frames.push(frame as Record<string, unknown>));
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: 'echo hello-panel' } });
    expect(r.ok).toBe(true);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[0]).toMatchObject({ rev: 1, snapshot: { phase: 'running', outputBytes: 0 } });
    expect(typeof (frames[0]!.snapshot as { startedAt: unknown }).startedAt).toBe('number');
    const last = frames.at(-1)!;
    expect(last.rev).toBe(frames.length); // rev 连续单调（字节增量帧夹在中间）
    expect(last.snapshot).toMatchObject({ phase: 'done', exitCode: 0 });
    expect(typeof (last.snapshot as { elapsedMs: unknown }).elapsedMs).toBe('number');
    expect((last.snapshot as { outputBytes: number }).outputBytes).toBeGreaterThan(0);
    // 固化源：终态随结果 output.panel（刷新后工具卡从结果重建）
    expect(r.output.panel).toMatchObject({ phase: 'done', exitCode: 0 });
  });

  it('前台执行分轨输出：stdout/stderr 字段 + 合流 output 保留', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const cmd =
      process.platform === 'win32'
        ? 'Write-Output to-out; [Console]::Error.WriteLine("to-err")'
        : 'echo to-out; echo to-err >&2';
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: cmd } });
    expect(r.ok).toBe(true);
    // 分轨字段：各归各流
    expect(String(r.output.stdout)).toContain('to-out');
    expect(String(r.output.stdout)).not.toContain('to-err');
    expect(String(r.output.stderr)).toContain('to-err');
    expect(String(r.output.stderr)).not.toContain('to-out');
    // 合流 output 兼容锚保留（两段都在）
    expect(String(r.output.output)).toContain('to-out');
    expect(String(r.output.output)).toContain('to-err');
  });

  it('静默流分轨为空串（字段恒提供，Agent 无需猜测缺席语义）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: 'echo quiet-ok' } });
    expect(r.ok).toBe(true);
    expect(String(r.output.stdout)).toContain('quiet-ok');
    expect(r.output.stderr).toBe('');
    expect(r.output.stdout).toBeTypeOf('string');
  });

  it('非零退出（无错误形态输出）= command-feedback：ok=true + failure_class + 退出码保留', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: 'exit 3' } });
    expect(r.ok).toBe(true); // 反馈型：命令忠实执行，非零退出是语义输出不是链路错误
    expect(r.output.exit_code).toBe(3);
    expect(r.output.failure_class).toBe('command-feedback');
  });

  it('测试红灯形态（exit 1 + 断言输出）= command-feedback（vitest 反馈环不计入工具失败）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const cmd =
      process.platform === 'win32'
        ? 'Write-Output "FAIL src/x.test.ts > case"; exit 1'
        : 'echo "FAIL src/x.test.ts > case"; exit 1';
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: cmd } });
    expect(r.ok).toBe(true);
    expect(r.output.exit_code).toBe(1);
    expect(r.output.failure_class).toBe('command-feedback');
    expect(String(r.output.output)).toContain('FAIL');
  });

  it('命令不存在形态 = invocation-error：ok=false + error', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const cmd = process.platform === 'win32' ? 'no-such-cmd-xyz --version' : 'no-such-cmd-xyz --version';
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: cmd } });
    expect(r.ok).toBe(false);
    expect(r.output.failure_class).toBe('invocation-error');
  });

  it('ANSI 颜色码清理：彩色输出（vitest/pwsh 场景）返回纯文本', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // 实例形态：红色 × + 反显 + 耗时着色（跨 chunk 撕裂由汇总处清理兜底）
    const cmd =
      process.platform === 'win32'
        ? 'Write-Host "begin" -NoNewline; [Console]::Write([char]27 + "[31m× fail" + [char]27 + "[0m " + [char]27 + "[32m43ms" + [char]27 + "[39m"); Write-Host "end"'
        : 'printf "begin\\033[31m× fail\\033[0m \\033[32m43ms\\033[39mend\\n"';
    const r = await exec(ctx, { name: CMD_TOOL, args: { command: cmd } });
    expect(r.ok).toBe(true);
    const out = String(r.output.output);
    expect(out).not.toMatch(/[\u001b\u009b]/); // 无转义序列残留
    expect(out).toContain('× fail'); // 可读文本保留
    expect(out).toContain('43ms');
  });

  it('命令级沙箱：越界绝对路径被拦（heredoc 载荷不误判）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const bad = await exec(ctx, { name: CMD_TOOL, args: { command: 'cat /etc/passwd' } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/沙箱/);
    // heredoc 载荷（数据非命令）不触发误拦：失败原因不得是沙箱
    const okCmd = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: "cat > out.txt <<'EOF'\nsample /const/g regex\nEOF\ntype out.txt" },
    });
    expect(okCmd.error ?? '').not.toMatch(/沙箱/);
  });

  it('基线两态判定：沙箱态照拦（Agent access 不参与）；call.access=full-access（门注入位）跳过', async () => {
    const root = tmpRoot();
    const { ctx } = await bootRows([
      [toolsRow, undefined],
      [llmRow, undefined],
      [loopRow, undefined], // shell 行段注册面 inject ['agentLoop']
      [await import('ac-jobs'), undefined],
      [agentsRow, undefined],
      [shellRow, { workdir: root }],
    ]);
    ctx.agents.register({ id: 'basea', model: 'm' });
    ctx.agents.register({ id: 'fulla', model: 'm' }); // Agent access 不参与执行边界——full 语义归审批面 onAsk=allow
    const outside = registerTmp(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-shell-out-')));

    // 沙箱态：越界 workdir 被白名单拦
    const baseWd = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'echo ok', workdir: outside },
      agentId: 'basea',
    });
    expect(baseWd.ok).toBe(false);
    expect(baseWd.error).toMatch(/沙箱/);
    // 沙箱态：越界绝对路径命令被扫描拦
    const baseCmd = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'cat /etc/passwd' },
      agentId: 'basea',
    });
    expect(baseCmd.ok).toBe(false);
    expect(baseCmd.error).toMatch(/沙箱/);

    // Agent 档位不参与执行边界——无 call.access 的 Agent 同样沙箱照拦
    const formerFull = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'cat /etc/passwd', workdir: outside },
      agentId: 'fulla',
    });
    expect(formerFull.error ?? '').toMatch(/沙箱/);

    // call.access = full（唯一授权态——门注入位）：workdir 白名单与命令扫描都跳过
    const elevated = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'cat /etc/passwd', workdir: outside },
      agentId: 'basea',
      access: 'full-access',
    });
    expect(elevated.error ?? '').not.toMatch(/沙箱/);
    const elevatedWd = await exec(ctx, {
      name: CMD_TOOL,
      args: { command: 'echo full-ok', workdir: outside },
      agentId: 'basea',
      access: 'full-access',
    });
    expect(elevatedWd.ok).toBe(true);
    expect(String(elevatedWd.output?.output ?? '')).toContain('full-ok');
  });
});

// ---- 子进程 env AGENTCHAT_DATA_ROOT（cr-2197）----
// fs-tools 图片指引让模型写 $env:AGENTCHAT_DATA_ROOT/files/<id>/_tmp/ 而非具体
// 路径（system prompt 不带本机路径）——变量在场性由本执行体保证：开发态
// process.env 继承的值可能是陈旧的，按运行时 workspace.root 覆盖（单源）。
describe('ac-shell-tools 子进程 env：AGENTCHAT_DATA_ROOT', () => {
  const PRINT = process.platform === 'win32' ? 'Write-Output $env:AGENTCHAT_DATA_ROOT' : 'echo $AGENTCHAT_DATA_ROOT';
  class WorkspaceStub extends Service {
    private rootDir: string;
    constructor(ctx: Context, root: string) { super(ctx, 'workspace'); this.rootDir = root; }
    get root(): string { return this.rootDir; }
    /** shell 行沙箱基准面（桩同 read-image.test：基准 = 根） */
    sandboxWorkdir(): string { return this.rootDir; }
    agentWorkdir(): string { return this.rootDir; }
  }
  async function bootWith(dataRoot: string | undefined) {
    const root = tmpRoot();
    const rows: Array<[unknown, unknown]> = [
      [toolsRow, undefined], [llmRow, undefined], [loopRow, undefined], [jobsRow, undefined],
      [shellRow, { workdir: root }],
    ];
    if (dataRoot !== undefined) {
      const dr: string = dataRoot; // 闭包内保住收窄（TS 对回调里的参数不保留 narrowing）
      const ws = class extends WorkspaceStub { constructor(c: Context) { super(c, dr); } };
      rows.push([ws, undefined]);
    }
    return bootRows(rows);
  }

  it('workspace.root 在场 → 子进程变量 = 运行时数据根（覆盖继承的陈旧值）', async () => {
    const dataRoot = registerTmp(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-shell-dr-')));
    const prev = process.env.AGENTCHAT_DATA_ROOT;
    process.env.AGENTCHAT_DATA_ROOT = path.join(os.tmpdir(), 'stale-inherited-root');
    try {
      const { ctx } = await bootWith(dataRoot);
      const r = await exec(ctx, { name: CMD_TOOL, args: { command: PRINT } });
      expect(r.ok).toBe(true);
      expect(String(r.output.output).trim()).toBe(dataRoot);
    } finally {
      if (prev === undefined) delete process.env.AGENTCHAT_DATA_ROOT; else process.env.AGENTCHAT_DATA_ROOT = prev;
    }
  });

  it('workspace 缺席 → 不注入（子进程沿用继承环境）', async () => {
    const prev = process.env.AGENTCHAT_DATA_ROOT;
    delete process.env.AGENTCHAT_DATA_ROOT;
    try {
      const { ctx } = await bootWith(undefined);
      const r = await exec(ctx, { name: CMD_TOOL, args: { command: PRINT } });
      expect(r.ok).toBe(true);
      // executor 对空输出填「(无输出)」占位——两种形态都算「变量缺席」
      expect(String(r.output.output).trim()).toMatch(/^(|\(无输出\))$/);
    } finally {
      if (prev !== undefined) process.env.AGENTCHAT_DATA_ROOT = prev;
    }
  });
});
