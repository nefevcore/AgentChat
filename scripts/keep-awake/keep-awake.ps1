# ============================================================
# keep-awake.ps1 —— 阻止系统进入待机（cr-1459，可一键开关）
#
# 为什么不是改电源计划：这台机器是 **S0 现代待机（Modern Standby / S0ix）**，
#   powercfg /a 只列「待机(S0 低电量待机)」，S1/S2/S3 均不支持；
#   电源计划里的 STANDBYIDLE 已经是「从不」（0x00000000），但 S0 由另一套
#   机制进入低电量待机，网络随之断开——**改电源计划解决不了**。
#   故用 SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) 主动
#   请求：本进程存活期间系统不待机；退出即恢复（不改任何系统配置）。
#
# 代价（务必知情后启用）：
#   · 功耗：整机常开，笔记本电池续航显著下降（拔电场景数小时耗尽）
#   · 温度：合盖/放包里运行散热差，有积热风险——建议只在插电+开盖时用
#   · 屏幕：缺省只保系统不休眠，显示器可正常关闭（-KeepDisplay 才连屏幕也保）
#
# 用法：
#   pwsh -File keep-awake.ps1 -Action start       # 后台启动
#   pwsh -File keep-awake.ps1 -Action stop        # 停止
#   pwsh -File keep-awake.ps1 -Action status      # 查看状态
#   pwsh -File keep-awake.ps1 -Action install     # 装开机自启（启动文件夹 vbs）
#   pwsh -File keep-awake.ps1 -Action uninstall   # 卸自启（不杀进程）
#   pwsh -File keep-awake.ps1 -Action run         # 前台守护（start 内部用）
#
# 缺省不启用：断档的兜底靠「错档补跑 + 启动自检告警」（cr-1459 另一条），
# 保活只是减少断档发生的可选加速器。
# ============================================================
param(
  [ValidateSet('run', 'start', 'stop', 'status', 'install', 'uninstall')]
  [string]$Action = 'status',
  [switch]$KeepDisplay,
  [int]$RefreshSeconds = 120
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$statusFile = Join-Path $here 'status.json'
$scriptPath = $MyInvocation.MyCommand.Path
$self = 'pwsh'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PowerKeeper {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
  public const uint ES_CONTINUOUS       = 0x80000000;
  public const uint ES_SYSTEM_REQUIRED  = 0x00000001;
  public const uint ES_DISPLAY_REQUIRED = 0x00000002;
}
'@

function Get-AlivePid {
  if (-not (Test-Path $statusFile)) { return $null }
  try {
    $s = Get-Content $statusFile -Raw | ConvertFrom-Json
    $p = Get-Process -Id $s.pid -ErrorAction SilentlyContinue
    if ($null -ne $p) { return $s.pid }
  } catch { }
  return $null
}

$startupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'agentchat-keep-awake.vbs'

switch ($Action) {
  'run' {
    $flags = [PowerKeeper]::ES_CONTINUOUS -bor [PowerKeeper]::ES_SYSTEM_REQUIRED
    $modeText = 'system-only'
    if ($KeepDisplay) {
      $flags = $flags -bor [PowerKeeper]::ES_DISPLAY_REQUIRED
      $modeText = 'system-and-display'
    }
    [ordered]@{
      pid = $PID; startedAt = (Get-Date).ToString('o')
      keepDisplay = [bool]$KeepDisplay; flags = $flags; mode = $modeText
    } | ConvertTo-Json | Out-File -FilePath $statusFile -Encoding utf8
    try {
      while ($true) {
        $r = [PowerKeeper]::SetThreadExecutionState($flags)
        if ($r -eq 0) {
          "SetThreadExecutionState returned 0 at $(Get-Date -Format o)" |
            Out-File -FilePath (Join-Path $here 'error.log') -Append -Encoding utf8
        }
        Start-Sleep -Seconds $RefreshSeconds
      }
    } finally {
      [void][PowerKeeper]::SetThreadExecutionState([PowerKeeper]::ES_CONTINUOUS)
      Remove-Item $statusFile -ErrorAction SilentlyContinue
    }
  }

  'start' {
    $alive = Get-AlivePid
    if ($null -ne $alive) { Write-Output "已在运行（pid=$alive）；先 stop 再改参数"; return }
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $scriptPath, '-Action', 'run', '-RefreshSeconds', $RefreshSeconds)
    if ($KeepDisplay) { $argList += '-KeepDisplay' }
    $proc = Start-Process -FilePath $self -ArgumentList $argList -WindowStyle Hidden -PassThru
    Start-Sleep -Milliseconds 900
    $alive = Get-AlivePid
    if ($null -ne $alive) {
      Write-Output "已启动（pid=$alive）"
      Write-Output '注意：整机常开有功耗与散热代价；合盖放包里请勿启用。'
    } else {
      Write-Output "启动失败（进程 pid=$($proc.Id) 未写 status）——查 error.log"
    }
  }

  'stop' {
    $alive = Get-AlivePid
    if ($null -eq $alive) { Write-Output '未在运行'; Remove-Item $statusFile -ErrorAction SilentlyContinue; return }
    Stop-Process -Id $alive -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
    Remove-Item $statusFile -ErrorAction SilentlyContinue
    Write-Output "已停止（pid=$alive）；系统恢复正常待机行为"
  }

  'status' {
    $alive = Get-AlivePid
    if ($null -eq $alive) {
      Write-Output '未运行（系统按电源计划正常待机）'
      if (Test-Path $startupVbs) { Write-Output "注意：开机自启仍在——下次登录会自动拉起（$startupVbs）" }
      return
    }
    $s = Get-Content $statusFile -Raw | ConvertFrom-Json
    Write-Output "运行中：pid=$alive mode=$($s.mode) 启动于 $($s.startedAt)"
    Write-Output ('开机自启：' + $(if (Test-Path $startupVbs) { '已安装' } else { '未安装' }))
  }

  'install' {
    $cmd = '"' + $self + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" -Action run'
    $vbs = @(
      "' AgentChat keep-awake 开机自启（cr-1459）——删除本文件即取消",
      'Set sh = CreateObject("WScript.Shell")',
      'sh.Run "' + $cmd + '", 0, False'
    )
    Set-Content -Path $startupVbs -Value $vbs -Encoding ASCII
    Write-Output "已安装开机自启：$startupVbs"
    Write-Output '代价提醒：登录后整机常开（功耗/散热）。不需要时执行 -Action uninstall。'
  }

  'uninstall' {
    if (Test-Path $startupVbs) { Remove-Item $startupVbs -Force; Write-Output "已移除开机自启：$startupVbs" }
    else { Write-Output '开机自启未安装' }
    Write-Output '（当前进程未停止——需要时执行 -Action stop）'
  }
}
