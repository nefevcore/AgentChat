# scripts/remote-preflight.ps1 —— 塔机（spire-tower）局域网 Linux 预检机
# cr-2210 2026-12-30
#
# 用途：把工作树同步到塔机（缺省 tower-lan = 192.168.1.7，局域网；外网可 -HostAlias tower
#   走 47.110.63.135:6022 隧道，慢），在塔上跑与 scripts/release-preflight.mjs 同序的六步：
#     install --frozen-lockfile → check:deps → build:frontend → test → build:bundle → e2e-bundle
#   补的是「Linux 真环境（大小写敏感）+ 干净安装」两档——release-preflight --wsl 的无 WSL 替代。
#   日志实时回传并落本地 sandbox/remote-preflight-<时间戳>.log。
#
# 前提：塔机已装 node 24 + pnpm（~/.local/opt/node/bin，本脚本远端自动入 PATH；见 cr-2210）。
# 传输：Windows 无 rsync，用 rclone 的 sftp remote（tower-lan / tower，rclone.conf 已配）做
#   增量 sync（排除 node_modules/.git/workspace/sandbox 等；远端 node_modules 保留不删）。
#
# 跳过判据（-SkipIfBusy 缺省开；塔机训练优先，命中任一即跳过并 exit 3）：
#   1) 进程匹配 zero_train.py / SpireHost；
#   2) tmux 有 train 会话；
#   3) GPU 利用率 > 30% 或显存占用 > 500MiB；
#   4) 1 分钟负载 ≥ 2.0；
#   5) 可用内存 < 1536MB。
#
# 用法：
#   pwsh scripts/remote-preflight.ps1                     # 全量六步
#   pwsh scripts/remote-preflight.ps1 -SkipIfBusy:$false  # 忽略忙碌判据（不建议）
#   pwsh scripts/remote-preflight.ps1 -SkipSync           # 跳过同步（复用塔上工作树）
#   pwsh scripts/remote-preflight.ps1 -HostAlias tower    # 走公网隧道（慢）
#
# 退出码：0 六步全绿；1 某步失败（日志有 [step] 行）；2 同步/连接失败；3 塔机忙碌跳过。

param(
  [string]$HostAlias = 'tower-lan',
  [string]$RemoteDir = 'agentchat-ci',
  [switch]$SkipSync,
  [bool]$SkipIfBusy = $true,
  [int]$ConnectTimeout = 15
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$rclone = Join-Path $env:LOCALAPPDATA 'Programs\rclone\bin\rclone.exe'
if (-not (Test-Path $rclone)) {
  $cmd = Get-Command rclone -ErrorAction SilentlyContinue
  if ($cmd) { $rclone = $cmd.Source } else { Write-Error 'rclone 未找到（需要 rclone.conf 的 tower-lan/tower sftp remote）'; exit 2 }
}
$remoteName = switch ($HostAlias) { 'tower-lan' { 'tower-lan' } 'tower' { 'tower' } default { $HostAlias } }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logDir = Join-Path $repoRoot 'sandbox'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logPath = Join-Path $logDir "remote-preflight-$stamp.log"
function Log([string]$line) { $line | Tee-Object -FilePath $logPath -Append | Out-Host }

Log "[remote-preflight] host=$HostAlias remote=$remoteName remoteDir=$RemoteDir log=$logPath"

# ---- 1. 同步（rclone sync；排除大目录/产物；不加 --delete-excluded 以保留远端 node_modules）----
if (-not $SkipSync) {
  Log '[remote-preflight] === 同步工作树（rclone sync → 塔机）==='
  $t0 = Get-Date
  # 注意：dist-tarballs 必须同步（.gitignore 拦的本地制品，pnpm-lock 的 file: 依赖指向它，
  # 缺了 install --frozen-lockfile 直接 ERR_PNPM_TARBALL_READ_LOCAL_TARBALL —— 见 cr-2210）
  $excludes = @(
    '/node_modules/**', '/.git/**', '/workspace/**', '/sandbox/**', '/.dsh/**',
    '/dist/**', '**/node_modules/**', '**/dist/**',
    '/.pnpm-store/**', '/mobile/**', '/bin/AgentChat.exe'
  )
  $rargs = @('sync', $repoRoot, "${remoteName}:${RemoteDir}", '--transfers', '8', '--checkers', '16',
    '--stats', '0', '--log-level', 'ERROR')
  foreach ($e in $excludes) { $rargs += @('--exclude', $e) }
  & $rclone @rargs 2>&1 | ForEach-Object { Log "  $_" }
  if ($LASTEXITCODE -ne 0) { Log "[remote-preflight] ✗ 同步失败 exit=$LASTEXITCODE"; exit 2 }
  Log ("[remote-preflight] ✓ 同步完成（{0:N1}s）" -f ((Get-Date) - $t0).TotalSeconds)
}

# ---- 2. 远端脚本：忙碌判据 + 六步（base64 传过去，避免 CRLF/引号问题）----
$busyBlock = if ($SkipIfBusy) {
@'
# ---- 忙碌判据（命中任一 → exit 3）----
busy=""
pgrep -af 'zero_train\.py|SpireHost' | grep -v pgrep >/dev/null 2>&1 && busy="$busy proc(zero_train/SpireHost)"
tmux has-session -t train 2>/dev/null && busy="$busy tmux(train)"
gpu=$(nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader,nounits 2>/dev/null | head -1)
if [ -n "$gpu" ]; then
  gu=$(echo "$gpu" | cut -d, -f1 | tr -d ' ')
  gm=$(echo "$gpu" | cut -d, -f2 | tr -d ' ')
  [ "${gu:-0}" -gt 30 ] && busy="$busy gpu_util=${gu}%"
  [ "${gm:-0}" -gt 500 ] && busy="$busy gpu_mem=${gm}MiB"
fi
load1=$(cut -d' ' -f1 /proc/loadavg)
awk -v l="$load1" 'BEGIN{exit !(l>=2.0)}' && busy="$busy load1=$load1"
avail=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
[ "${avail:-9999}" -lt 1536 ] && busy="$busy avail=${avail}MB"
if [ -n "$busy" ]; then
  echo "[busy] 塔机正在跑训练/高负载，跳过预检：$busy"
  exit 3
fi
'@
} else { '' }

$remoteScriptTemplate = @'
export PATH="$HOME/.local/opt/node/bin:$HOME/.local/bin:$PATH"
__BUSY_BLOCK__
set -u
cd "$HOME/__REMOTE_DIR__" || { echo "[remote-preflight] ✗ 远端目录缺失：$HOME/__REMOTE_DIR__"; exit 2; }
echo "[remote-preflight] 塔机 $(hostname) | node $(node -v) | pnpm $(pnpm -v) | load1 $(cut -d' ' -f1 /proc/loadavg) | avail $(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)MB"
run_step() {
  label="$1"; shift
  echo "=== $label ==="
  t0=$(date +%s)
  "$@"
  rc=$?
  t1=$(date +%s)
  echo "[step] $label rc=$rc $((t1-t0))s"
  return $rc
}
run_step "1/6 install --frozen-lockfile" pnpm install --frozen-lockfile || exit $?
run_step "2/6 check:deps" pnpm check:deps || exit $?
run_step "3/6 build:frontend" pnpm build:frontend || exit $?
run_step "4/6 test (all)" pnpm test || exit $?
run_step "5/6 build:bundle" pnpm build:bundle || exit $?
run_step "6/6 e2e-bundle" node scripts/e2e-bundle.mjs || exit $?
echo "[remote-preflight] ✓ 六步全绿"
exit 0
'@
$remoteScript = $remoteScriptTemplate.Replace('__BUSY_BLOCK__', $busyBlock).Replace('__REMOTE_DIR__', $RemoteDir)
$remoteScript = $remoteScript -replace "`r`n", "`n"
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remoteScript))

Log "[remote-preflight] === 在塔机执行预检六步 ==="
$sshArgs = @('-o', 'BatchMode=yes', '-o', "ConnectTimeout=$ConnectTimeout", $HostAlias,
  "echo $b64 | base64 -d | bash -s")
& ssh @sshArgs 2>&1 | ForEach-Object { Log "$_" }
$rc = $LASTEXITCODE

if ($rc -eq 3) {
  Log "[remote-preflight] SKIP：塔机忙碌（训练优先），未执行预检"
} elseif ($rc -eq 0) {
  Log "[remote-preflight] ✓ 完成（日志：$logPath）"
} else {
  Log "[remote-preflight] ✗ 失败 exit=$rc（日志：$logPath）"
}
exit $rc
