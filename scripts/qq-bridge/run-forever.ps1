# run-forever.ps1 - keep bridge.mjs alive
# Note: do NOT Tee node output into a file here. node writes bridge.log itself
# (with size rotation); Tee-Object -Append mixed encodings and produced UTF-16
# interleaved garbage (68612 lines / 3MB on 2026-11-27).
$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here
while ($true) {
  node "$here\bridge.mjs" 2>&1 | Out-Null
  # 5s backoff before relaunch; bridge handles its own QQ reconnect backoff
  Start-Sleep -Seconds 5
}