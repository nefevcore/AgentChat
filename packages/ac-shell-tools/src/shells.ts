// ============================================================
// ac-shell-tools/src/shells.ts —— shell 平台谱系定义
//
// 工具拆分（2026-09-16）：单平台工具行（pwsh / bash）各自的 shell
// 声明。每行工具在自己平台下注册，本模块回答「这个平台上用哪个
// 可执行体、命令怎么预处理」：
//   · pwsh（Windows）：探测 pwsh → powershell.exe（两者皆不可执行 =
//     null——命令工具执行期报不可用；cmd 不完整方言不入谱系）；命令过
//     Unix→PS 翻译（fail-closed）+ UTF-8 输出编码前缀。探测在首次
//     执行时做（cr-1629：pwsh 冷启动 ~300ms，不占壳 boot 关键路径）。
//   · bash（Unix）：/bin/bash -c 纯透传，零预处理。
// 探测结果一次性缓存（沿用旧 shell.ts 行为）。
//
// 会话粘性 cwd 收尾（cr-1868）：给定 cwdFile 时，命令串尾部追加「进程
// 真实 cwd 写入该文件」的收尾语句（pwsh = .NET WriteAllText；bash =
// printf "$PWD"）——执行体读回即为该会话下次调用的缺省 workdir。
// 退出码语义原样保持（pwsh 捕 $? 再按原规则 exit；bash 捕 $? 后
// exit）。用户命令自己 exit / throw 的，收尾不跑、cwd 不更新（丢一次
// 便利，不是错误）。不给 cwdFile = 包装零变化。
//
// 后台结束哨兵（cr-1977）：jobEnd=true（仅后台路径）在命令尾部追加「退出前
// 输出一行 __AC_JOB_END__ <exitcode>」——退出码口径与各自 exitPass 同源
// （pwsh：跑过原生命令取 $LASTEXITCODE，纯 cmdlet 按 $? 0/1；bash：$?）。
// 壳重启后 executor 续接轮询据日志尾判终态（真实退出码 / pid 死无哨兵 =
// 未知）。用户命令自己 exit 的，哨兵同样不跑（续接时报退出码未知）。
// ============================================================
import { spawnSync } from 'node:child_process';
import { translateUnixToPowerShell } from './unix-translate.ts';

export interface ShellSpec {
  /** 可执行体（spawn 第一参） */
  shell: string;
  /** spawn 参数前缀（命令作为最后一位拼接） */
  args: string[];
  /** 供 job kind / 诊断展示的家族名（'pwsh' | 'bash'） */
  family: 'pwsh' | 'bash';
}

/**
 * 命令预处理产物：实际执行串 +（如有）翻译痕迹。
 * translatedCommand 非空 = 原命令与执行串有语义距离，失败时需对齐归因。
 */
export interface PreparedCommand {
  commandToRun: string;
  translatedCommand?: string;
}

/**
 * 后台结束哨兵尾（pwsh）：$__acOk 先捕用户命令的 $?，再按 exitPass 同一
 * 口径定退出码（跑过原生命令 = $LASTEXITCODE；纯 cmdlet = $? 0/1），输出
 * 哨兵后 exit。与 cwdFile 互斥（后台路径不挂 cwdFile）。
 */
const PWSH_JOB_END_TAIL =
  '$__acOk = $?; if ($null -ne $LASTEXITCODE) { $__acCode = $LASTEXITCODE } elseif ($__acOk) { $__acCode = 0 } else { $__acCode = 1 }; ' +
  'Write-Output "__AC_JOB_END__ $__acCode"; exit $__acCode';

/** PowerShell 单引号字面量（' → ''） */
function psSingleQuoted(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

/** bash 单引号字面量（' → '\''） */
function bashSingleQuoted(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** pwsh：Unix→PS 翻译（fail-closed：不认识的形状原样透传）+ UTF-8 前缀；
 * cwdFile 给定时追加 cwd 回报收尾（cr-1868）；jobEnd 给定时追加结束哨兵
 * （cr-1977）——见文件头 */
export function preparePwsh(command: string, cwdFile?: string, jobEnd = false): PreparedCommand {
  let commandToRun = command;
  let translatedCommand: string | undefined;
  const translated = translateUnixToPowerShell(command);
  if (translated.translated) {
    commandToRun = translated.command;
    translatedCommand = translated.command;
  }
  // 强制 UTF-8 输出编码（消除中文 GBK 乱码）
  // 缓冲区宽度（cr-1768）：工具进程无控制台时 BufferSize 回落 120 列，管道
  // 末端的 PowerShell 对象（MatchInfo / Format-Table 等）按该宽度硬折行——
  // 长行被切成两半落进日志，失败清单一类的输出据此误判（01a27a69 会话
  // 实锤）。放宽后对象输出不再折行；setter 在真实控制台可能受限，失败即保持原状
  //
  // cr-1770：退出码透传——pwsh -Command 取最后语句成败，原生命令的退出码被
  // 管道尾语句遮蔽（01a27a69 实锤：exit 0 却 Failed Tests 4）。仅当本进程
  // 跑过原生命令（$LASTEXITCODE 非空）才透传；纯 cmdlet 保持 pwsh 原生
  // 语义（成功 0 / 出错 1）——无条件 exit 会把「命令不存在」的 1 盖成 0
  const exitPass = 'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }';
  // cr-1868：收尾语句成为「最后语句」后，纯 cmdlet 失败 → exit 1 不再由
  // pwsh 默认行为给出——显式捕 $? 补回。写文件走 .NET（无 BOM 无换行，
  // PS 5.1 回退同样可用），cmdlet 不动 $LASTEXITCODE
  const tail = jobEnd
    ? PWSH_JOB_END_TAIL
    : cwdFile === undefined
      ? exitPass
      : `$__acOk = $?; try { [System.IO.File]::WriteAllText(${psSingleQuoted(cwdFile)}, (Get-Location).ProviderPath) } catch {}; ${exitPass}; if (-not $__acOk) { exit 1 }`;
  return {
    commandToRun:
      `try { $Host.UI.RawUI.BufferSize = New-Object Management.Automation.Host.Size(4000, 3000) } catch {}; ` +
      // jobEnd 换行接尾（验收 Low）：用户命令以 # 注释结尾时同行 `; ` 后的哨兵整段被注释吞掉；换行是语句分隔，与 bash 分支同款
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${commandToRun}${jobEnd ? '\n' : '; '}` +
      tail,
    translatedCommand,
  };
}

/** bash：纯透传（Unix 原生方言，零预处理）；cwdFile 给定时换行追加 cwd
 * 回报收尾（cr-1868）；jobEnd 给定时换行追加结束哨兵（cr-1977，与 cwdFile
 * 同款 $? 捕获形态）。不包裹 { }——用户命令以 # 注释结尾时花括号会被
 * 注释吞掉，换行拼接无此问题。命令以 \ 续行符结尾会把下一行吞进去
 * （该形态本身即语法错，不另防） */
export function prepareBash(command: string, cwdFile?: string, jobEnd = false): PreparedCommand {
  if (jobEnd) {
    return { commandToRun: `${command}\n__ac_rc=$?\necho "__AC_JOB_END__ $__ac_rc"\nexit $__ac_rc` };
  }
  if (cwdFile === undefined) return { commandToRun: command };
  return {
    commandToRun:
      `${command}\n__ac_rc=$?\nprintf '%s' "$PWD" > ${bashSingleQuoted(cwdFile)}\nexit $__ac_rc`,
  };
}

/** Windows PowerShell 系探测（pwsh 优先，powershell.exe 回退；一次性缓存） */
let winShell: ShellSpec | null = null;

export function pwshSpec(): ShellSpec | null {
  if (process.platform !== 'win32') return null;
  if (winShell) return winShell;
  const probe = (shell: string, args: string[]): boolean => {
    try {
      const r = spawnSync(shell, args, { timeout: 3000, stdio: 'ignore', windowsHide: true });
      return r.error == null && r.status === 0;
    } catch {
      return false;
    }
  };
  // PowerShell 7 (pwsh)：引号/参数传递显著优于 Windows PowerShell 5.1
  if (probe('pwsh', ['-NoProfile', '-Command', '$true'])) {
    winShell = { shell: 'pwsh', args: ['-NoProfile', '-Command'], family: 'pwsh' };
  } else if (probe('powershell.exe', ['-NoProfile', '-Command', '$true'])) {
    winShell = { shell: 'powershell.exe', args: ['-NoProfile', '-Command'], family: 'pwsh' };
  } else {
    winShell = null; // cmd 回退：不完整方言（无 PS 语法），不入工具谱系
  }
  return winShell;
}

/** bash 规格（Unix 专属；Windows 无 /bin/bash 时 null） */
export function bashSpec(): ShellSpec | null {
  if (process.platform === 'win32') return null;
  return { shell: '/bin/bash', args: ['-c'], family: 'bash' };
}
