// ============================================================
// ac-shell-tools 后台续接面（cr-1977）：① 哨兵注入（prepareFn 第三参，
// pwsh / bash 各一种）② 哨兵解析与剥离 ③ 续接工厂三结局（哨兵 → 真实
// 退出码 / pid 死无哨兵 → 退出码未知 / pid 活 → 继续轮询）。纯逻辑面，
// 不起壳；真进程的退出钩子豁免与跨壳链路见 shell-reattach.integration.test.ts。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { preparePwsh, prepareBash } from '../src/shells.ts';
import { jobEndExitCode, reattachBackgroundJob, stripJobEndSentinel } from '../src/executor.ts';
import { registerTmp } from './helpers.ts';

function logFile(lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bg-reattach-'));
  registerTmp(dir);
  const file = path.join(dir, 'ac-bash-probe.log');
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf-8');
  return file;
}

/** 已退出的 pid（spawn 一个瞬退进程并等它结束——跨平台可靠取死 pid） */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  await new Promise((r) => child.once('exit', r));
  return child.pid!;
}

const snap = (meta: Record<string, unknown>) => ({ id: 'pwsh-1', kind: 'pwsh', label: 'x', status: 'running' as const, startedAt: 1, meta });

describe('哨兵注入（prepareFn jobEnd）', () => {
  it('pwsh：尾部追加 $? 捕获 + Write-Output 哨兵 + exit（退出码口径与 exitPass 同源：$LASTEXITCODE 优先、纯 cmdlet 按 $? 0/1）', () => {
    const { commandToRun } = preparePwsh('echo hi', undefined, true);
    expect(commandToRun).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; echo hi\n');
  });

  it('pwsh：用户命令以 # 注释结尾时哨兵换行起（同行会被注释吞掉——cr-1977 验收 Low）', () => {
    const { commandToRun } = preparePwsh('echo hi # 备注', undefined, true);
    expect(commandToRun).toContain('# 备注\n$__acOk = $?;');
    expect(commandToRun).toContain('"__AC_JOB_END__ $__acCode"');
    expect(commandToRun).toMatch(/\$__acOk = \$\?; if \(\$null -ne \$LASTEXITCODE\) \{ \$__acCode = \$LASTEXITCODE \} elseif \(\$__acOk\) \{ \$__acCode = 0 \} else \{ \$__acCode = 1 \}; Write-Output "__AC_JOB_END__ \$__acCode"; exit \$__acCode$/);
  });

  it('pwsh / bash：不给 jobEnd = 包装零变化（前台路径不受扰）；cwdFile 与 jobEnd 互斥', () => {
    expect(preparePwsh('echo hi').commandToRun).not.toContain('__AC_JOB_END__');
    expect(preparePwsh('echo hi').commandToRun.endsWith('if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }')).toBe(true);
    expect(prepareBash('echo hi').commandToRun).toBe('echo hi');
    expect(preparePwsh('echo hi', '/tmp/cwd.txt', true).commandToRun).not.toContain('WriteAllText'); // jobEnd 优先（后台路径不挂 cwdFile）
  });

  it('bash：换行追加 __ac_rc=$? + echo 哨兵 + exit（与 cwdFile 收尾同款捕获形态）', () => {
    expect(prepareBash('sleep 1', undefined, true).commandToRun).toBe('sleep 1\n__ac_rc=$?\necho "__AC_JOB_END__ $__ac_rc"\nexit $__ac_rc');
  });
});

describe('哨兵解析与剥离', () => {
  it('jobEndExitCode：末尾哨兵 → 退出码；无哨兵 / 文件缺失 → null；哨兵后被后代进程续写仍在窗口内命中', () => {
    expect(jobEndExitCode(logFile(['before', '__AC_JOB_END__ 3']))).toBe(3);
    expect(jobEndExitCode(logFile(['before', 'after']))).toBeNull();
    expect(jobEndExitCode(path.join(os.tmpdir(), 'definitely-missing-ac-log.log'))).toBeNull();
    expect(jobEndExitCode(logFile(['x', '__AC_JOB_END__ 0', ...Array.from({ length: 10 }, (_, i) => 'late ' + i)]))).toBe(0);
  });

  it('stripJobEndSentinel：按行剥掉哨兵（LF / CRLF 皆认——job logs 直读文件未经 tailLogFile 归一）；无哨兵原样', () => {
    expect(stripJobEndSentinel('a\n__AC_JOB_END__ 0\nb')).toBe('a\nb');
    expect(stripJobEndSentinel('__AC_JOB_END__ 0\r\n')).toBe('');
    expect(stripJobEndSentinel('a\nb')).toBe('a\nb');
    expect(stripJobEndSentinel('__AC_JOB_END__ 0')).toBe('');
  });
});

describe('续接工厂 reattachBackgroundJob', () => {
  it('meta 缺 pid / logFile → null（无法续接）', () => {
    expect(reattachBackgroundJob(snap({ logFile: '/x' }))).toBeNull();
    expect(reattachBackgroundJob(snap({ pid: 1 }))).toBeNull();
  });

  it('日志尾见哨兵 → completed 带真实退出码（pid 死活不论），output 剥哨兵；readOutput 同剥', async () => {
    const log = logFile(['step-1', 'step-2', '__AC_JOB_END__ 3']);
    const hooks = reattachBackgroundJob(snap({ pid: await deadPid(), logFile: log }))!;
    expect(hooks.readOutput!()).toBe('step-1\nstep-2');
    const outcome = await hooks.done;
    expect(outcome).toEqual({ status: 'completed', detail: 'exit code: 3', output: 'step-1\nstep-2' });
  });

  it('pid 死且无哨兵 → failed「退出码未知」', async () => {
    const hooks = reattachBackgroundJob(snap({ pid: await deadPid(), logFile: logFile(['partial output']) }))!;
    const outcome = await hooks.done;
    expect(outcome.status).toBe('failed');
    expect(outcome.detail).toMatch(/退出码未知/);
    expect(outcome.output).toBe('partial output');
  });

  it('pid 活且无哨兵 → 继续轮询（不立即收束）', async () => {
    const hooks = reattachBackgroundJob(snap({ pid: process.pid, logFile: logFile([]) }))!;
    let settled = false;
    void hooks.done.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).toBe(false);
  });
});
