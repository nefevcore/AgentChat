# ============================================================
# ac-computer-use/src/uia-host.ps1 —— Windows UIA 宿主（常驻 PowerShell 子进程）
#
# cr-1797 2026-12-17：System.Windows.Automation（托管 UIA，无需原生模块）。
# 行协议：stdin 每行一个 JSON 请求 { id, action, ...params }；stdout 每行一个 JSON
# 响应 { id, ok, result | error }；启动先发 { type:'hello', ok, screen }。
#   · read      ：前台窗口（或指定 hwnd / 根）子树 → 精简节点清单（类型 / 名 / 矩形 / patterns / 离屏）
#   · invoke    ：按 name（可限 ControlType / 离屏）找元素 → InvokePattern / SelectionItemPattern
#   · set_value ：按 name 找元素 → ValuePattern.SetValue（不经键盘）
#   · select / expand / collapse：SelectionItem / ExpandCollapse
#   · dpi       ：物理屏幕尺寸与缩放比（坐标折算单源）
# 坐标：UIA BoundingRectangle 是物理像素；折算到截图坐标系由 Node 侧做（uia-actions.ts）。
# ============================================================
$ErrorActionPreference = 'Stop'
# 行协议走 UTF-8：Node 侧按 UTF-8 读 stdin——不设则 [Console] 用 OEM 代码页（GBK），中文元素名全成乱码
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# Win32 P/Invoke（顶层一次定义；Target-Window 取前台窗口）
Add-Type -Namespace Win32 -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
'@

$script:AE = [System.Windows.Automation.AutomationElement]
$script:CondTrue = [System.Windows.Automation.Condition]::TrueCondition
$script:Scope = [System.Windows.Automation.TreeScope]
# Pattern 标识：类型字面量静态属性（$var::Member 在 PowerShell 里不可靠——$script:Pat::X 全返回 null）
$script:PatInvoke = [System.Windows.Automation.InvokePattern]::Pattern
$script:PatSelItem = [System.Windows.Automation.SelectionItemPattern]::Pattern
$script:PatExpand = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
$script:PatToggle = [System.Windows.Automation.TogglePattern]::Pattern
$script:PatValue = [System.Windows.Automation.ValuePattern]::Pattern

function Send($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}

function Fail($id, $err) { Send @{ id = $id; ok = $false; error = ("{0}" -f ($err | Out-String)).Trim() } }

function Rect($r) {
  if ($r.IsEmpty) { return $null }
  return @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
}

function Patterns($el) {
  $out = @()
  try {
    foreach ($p in $el.GetSupportedPatterns()) {
      $out += ($p.ProgrammaticName -replace 'PatternIdentifiers\.Pattern', '')
    }
  } catch {}
  return ,$out
}

function TypeOf($el) { return ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') }

# Pattern 获取：AutomationElement 在 PowerShell 里没有实例 TryGetPattern（.NET 扩展方法
# 不自动解析），GetSupportedPatterns 的 ProgrammaticName 带 Identifiers 后缀——统一经
# GetCurrentPattern + try/catch 判支持；不支持返回 $null
function Get-Pattern($el, $pattern) {
  try { return $el.GetCurrentPattern($pattern) } catch { return $null }
}

# 元素 → 精简记录（read 输出的单源；invoke 等回执也带它）
function Describe($el, $depth) {
  $c = $el.Current
  return @{
    i = $depth
    type = TypeOf $el
    name = $c.Name
    rect = Rect $c.BoundingRectangle
    off = [bool]$c.IsOffscreen
    en = [bool]$c.IsEnabled
    auto = $c.AutomationId
    patterns = Patterns $el
  }
}

# 目标窗口：hwnd 指定 → 元素；缺省前台窗口（GetForegroundWindow）；再缺省根
function Target-Window($p) {
  if ($p.hwnd) {
    return $script:AE::FromHandle([IntPtr][int64]$p.hwnd)
  }
  $h = [Win32.Native]::GetForegroundWindow()
  if ($h -ne [IntPtr]::Zero) { return $script:AE::FromHandle($h) }
  return $script:AE::RootElement
}

# 只保留有意义的节点：有名 / 交互 pattern / 指定类型；离屏与空矩形剔除（除非 includeOffscreen）
# 被动 pattern：不构成「可操作」——仅有这些的无名节点剔除
$script:Passive = @('Window','Transform','ScrollItem','ItemContainer','GridPattern','TablePattern','MultipleView','SynchronizedInput','TextPattern','TextPattern2','Dock','VirtualizedItem','ElementNotify')

function IsMeaningful($d, $p) {
  if ($null -eq $d.rect -and -not $p.includeEmpty) { return $false }
  if ($d.off -and -not $p.includeOffscreen) { return $false }
  if ($p.types -and ($p.types -notcontains $d.type)) { return $false }
  $active = @($d.patterns | Where-Object { $script:Passive -notcontains $_ })
  if (-not $d.name -and $active.Count -eq 0 -and $d.type -notin @('Edit','Document','List','Tree','Table')) { return $false }
  return $true
}

function Do-Read($id, $p) {
  $win = Target-Window $p
  if ($null -eq $win) { Fail $id 'no window'; return }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $scope = if ($p.childrenOnly) { $script:Scope::Children } else { $script::Scope::Subtree }
  $maxDepth = if ($p.maxDepth) { [int]$p.maxDepth } else { 0 }
  $maxNodes = if ($p.maxNodes) { [int]$p.maxNodes } else { 400 }
  $nodes = New-Object System.Collections.ArrayList
  $total = 0
  $truncated = $false
  # 显式栈 DFS：可控深度 / 节点上限，避免递归与不可枚举的 provider 卡死
  $stack = New-Object System.Collections.Stack
  $stack.Push(@{ el = $win; depth = 0 })
  while ($stack.Count -gt 0) {
    $cur = $stack.Pop()
    $total++
    $d = Describe $cur.el $cur.depth
    if (IsMeaningful $d $p) {
      [void]$nodes.Add($d)
      if ($nodes.Count -ge $maxNodes) { $truncated = $true; break }
    }
    if ($maxDepth -gt 0 -and $cur.depth -ge $maxDepth) { continue }
    if ($cur.depth -ge 60) { continue }
    try { $kids = $cur.el.FindAll($script:Scope::Children, $script:CondTrue) } catch { continue }
    # 逆序压栈保持原顺序
    $arr = @($kids | ForEach-Object { $_ })
    for ($k = $arr.Count - 1; $k -ge 0; $k--) { $stack.Push(@{ el = $arr[$k]; depth = ($cur.depth + 1) }) }
  }
  $w = Describe $win 0
  Send @{ id = $id; ok = $true; result = @{
    window = @{ hwnd = [int64]$win.Current.NativeWindowHandle; name = $w.name; class = $win.Current.ClassName; rect = $w.rect }
    nodes = $nodes; total = $total; truncated = $truncated; elapsedMs = $sw.ElapsedMilliseconds
  } }
}

# 按 name 找元素：精确优先 → 前缀 → 包含；可限 ControlType；visibleOnly 缺省
function Find-ByName($win, $p) {
  $name = [string]$p.name
  if (-not $name) { throw '缺少 name' }
  $scope = if ($p.childrenOnly) { $script:Scope::Children } else { $script:Scope::Subtree }
  $types = $p.types
  $candidates = New-Object System.Collections.ArrayList
  $stack = New-Object System.Collections.Stack
  $stack.Push($win)
  $visited = 0
  while ($stack.Count -gt 0 -and $candidates.Count -lt 50) {
    $el = $stack.Pop()
    $visited++
    if ($visited -gt 3000) { break }
    $c = $el.Current
    $ok = $true
    if ($types -and ($types -notcontains (TypeOf $el))) { $ok = $false }
    if ($ok -and $p.visibleOnly -and $c.IsOffscreen) { $ok = $false }
    if ($ok -and $c.Name) {
      $n = $c.Name
      if ($n -eq $name) { [void]$candidates.Add(@{ el = $el; rank = 0 }) }
      elseif ($n.StartsWith($name, [StringComparison]::OrdinalIgnoreCase)) { [void]$candidates.Add(@{ el = $el; rank = 1 }) }
      elseif ($n.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$candidates.Add(@{ el = $el; rank = 2 }) }
    }
    try { $kids = $el.FindAll($script:Scope::Children, $script:CondTrue) } catch { continue }
    foreach ($k in $kids) { $stack.Push($k) }
  }
  if ($candidates.Count -eq 0) { return $null }
  $best = ($candidates | Sort-Object rank | Select-Object -First 1).el
  return @{ el = $best; matches = $candidates.Count }
}

function Do-Invoke($id, $p) {
  $win = Target-Window $p
  $found = Find-ByName $win $p
  if ($null -eq $found) { Fail $id ("未找到匹配元素：name='" + $p.name + "'"); return }
  $el = $found.el
  $done = Get-Pattern $el $script:PatInvoke
  $how = 'Invoke'
  if ($null -eq $done) { $done = Get-Pattern $el $script:PatSelItem; $how = 'Select' }
  if ($null -eq $done) { $done = Get-Pattern $el $script:PatExpand; $how = 'Expand' }
  if ($null -eq $done) { $done = Get-Pattern $el $script:PatToggle; $how = 'Toggle' }
  if ($null -eq $done) { Fail $id ("元素不支持 Invoke / Select / Expand / Toggle（patterns: " + ((Patterns $el) -join ',') + "）"); return }
  switch ($how) { 'Invoke' { $done.Invoke() } 'Select' { $done.Select() } 'Expand' { $done.Expand() } 'Toggle' { $done.Toggle() } }
  Send @{ id = $id; ok = $true; result = @{ how = $how; matches = $found.matches; target = (Describe $el 0) } }
}

function Do-SetValue($id, $p) {
  $win = Target-Window $p
  $found = Find-ByName $win $p
  if ($null -eq $found) { Fail $id ("未找到匹配元素：name='" + $p.name + "'"); return }
  $el = $found.el
  $vp = Get-Pattern $el $script:PatValue
  if ($null -eq $vp) { Fail $id ("元素不支持 ValuePattern（无法直接设值）"); return }
  $vp.SetValue([string]$p.value)
  Send @{ id = $id; ok = $true; result = @{ matches = $found.matches; target = (Describe $el 0) } }
}

function Do-Expand($id, $p) {
  $win = Target-Window $p
  $found = Find-ByName $win $p
  if ($null -eq $found) { Fail $id ("未找到匹配元素：name='" + $p.name + "'"); return }
  $el = $found.el
  $ec = Get-Pattern $el $script:PatExpand
  if ($null -eq $ec) { Fail $id ("元素不支持 ExpandCollapsePattern"); return }
  $how = switch ([string]$p.mode) { 'collapse' { $ec.Collapse(); 'Collapse' } default { $ec.Expand(); 'Expand' } }
  Send @{ id = $id; ok = $true; result = @{ how = $how; matches = $found.matches; target = (Describe $el 0) } }
}

# 物理屏幕尺寸：取 UIA 根元素 BoundingRectangle——pwsh 进程非 DPI 感知，
# Screen.Bounds / GetDpiForSystem 都被虚拟化（返回 1707×960 / 96dpi），
# 而 UIA 元素矩形恒为物理像素，根元素矩形即物理屏幕（折算单源）
function Do-Dpi($id) {
  $r = $script:AE::RootElement.Current.BoundingRectangle
  Send @{ id = $id; ok = $true; result = @{ width = [int]$r.Width; height = [int]$r.Height } }
}

# ---- main loop ----
Send @{ type = 'hello'; ok = $true; platform = 'win32'; psVersion = $PSVersionTable.PSVersion.ToString() }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    switch ([string]$req.action) {
      'read'      { Do-Read $id $req }
      'invoke'    { Do-Invoke $id $req }
      'set_value' { Do-SetValue $id $req }
      'expand'    { Do-Expand $id $req }
      'dpi'       { Do-Dpi $id }
      default     { Fail $id ("未知动作：" + $req.action) }
    }
  } catch {
    Fail $id $_
  }
}
