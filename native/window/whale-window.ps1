# Windows PowerShell 5.1 以 UTF-8 BOM 读取此文件。
# 父进程通过环境变量传入一次性凭据，标准输入发送命令，标准输出只回报健康状态。
param(
  [Parameter(Mandatory = $true)][Uri]$Url,
  [Parameter(Mandatory = $true)][int]$HostPid,
  [Parameter(Mandatory = $true)][string]$ProfileDir,
  [Parameter(Mandatory = $true)][string]$LogFile,
  [int]$Topmost = 0
)

$ErrorActionPreference = 'Stop'
$authCookie = $env:DSHW_WINDOW_AUTH_COOKIE
Remove-Item Env:DSHW_WINDOW_AUTH_COOKIE -ErrorAction SilentlyContinue
if ($authCookie -cnotmatch '^dshw-overlay-session=[A-Za-z0-9_-]{43}$' -or
    -not $Url.IsLoopback -or $Url.Scheme -notin @('http', 'https') -or $Url.UserInfo -or
    $Url.PathAndQuery -cne '/dsh-whale/window.html' -or $Url.Fragment) { exit 1 }
$parentProcess = Get-Process -Id $HostPid -ErrorAction SilentlyContinue
if (-not $parentProcess -or $parentProcess.HasExited) { exit 1 }

$script:logPath = $LogFile
function Write-Log([string]$message) {
  if (-not $script:logPath) { return }
  try {
    Add-Content -LiteralPath $script:logPath -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss.fff'), $message) -Encoding UTF8
  } catch { }
}
# 日志上限：这个文件常驻（每次开窗都往里写），不设上限会一直长。
# 超过 1MB 就滚动一次（保留上一份 .1，便于回溯"上次为什么没起来"）。
try {
  if ($script:logPath -and (Test-Path -LiteralPath $script:logPath)) {
    $logItem = Get-Item -LiteralPath $script:logPath
    if ($logItem.Length -gt 1MB) {
      Move-Item -LiteralPath $script:logPath -Destination ($script:logPath + '.1') -Force
    }
  }
} catch { }

$scriptDir = $PSScriptRoot
$sdkDir = Join-Path $scriptDir 'sdk'
$env:PATH = "$sdkDir;$env:PATH"
try {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Drawing
  $refs = @(
    (Join-Path $sdkDir 'Microsoft.Web.WebView2.Core.dll'),
    (Join-Path $sdkDir 'Microsoft.Web.WebView2.Wpf.dll')
  )
  foreach ($file in $refs) { [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($file)) }
  Add-Type -ReferencedAssemblies $refs -TypeDefinition ([IO.File]::ReadAllText((Join-Path $scriptDir 'WhaleWindowBridge.cs')))
  Add-Type -Path (Join-Path $scriptDir 'WhaleWindowRegion.cs')
  [WhaleWindowBridge]::Listen()
} catch {
  Write-Log ('SDK 初始化失败 ' + $_.Exception.Message)
  exit 2
}

$window = New-Object System.Windows.Window
$window.Title = 'DSH 小鲸鱼'
$window.WindowStyle = [System.Windows.WindowStyle]::None
$window.AllowsTransparency = $true
$window.Background = [System.Windows.Media.Brushes]::Transparent
$window.ShowInTaskbar = $false
$window.ShowActivated = $false
$window.ResizeMode = [System.Windows.ResizeMode]::NoResize
$window.Focusable = $false
$window.Topmost = ($Topmost -ne 0)
$window.WindowStartupLocation = [System.Windows.WindowStartupLocation]::Manual

$wv = New-Object Microsoft.Web.WebView2.Wpf.WebView2CompositionControl
$creation = New-Object Microsoft.Web.WebView2.Wpf.CoreWebView2CreationProperties
$creation.UserDataFolder = $ProfileDir
# 关掉后台节流（否则窗口不在前台时挂件的 1 秒轮询会被降频），并允许无手势自动播放
# （任务结束音不是用户手势触发的，默认自动播放策略会把它挡掉）。
$creation.AdditionalBrowserArguments = '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required'
$wv.CreationProperties = $creation
$wv.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
$wv.VerticalAlignment = [System.Windows.VerticalAlignment]::Stretch
$window.Content = $wv


function Set-WorkArea {
  $work = [System.Windows.SystemParameters]::WorkArea
  $window.Left = $work.Left
  $window.Top = $work.Top
  $window.Width = $work.Width
  $window.Height = $work.Height
  $script:workArea = $work
}
Set-WorkArea

$interop = New-Object System.Windows.Interop.WindowInteropHelper($window)
$hwnd = $interop.EnsureHandle()
[WhaleWindowBridge]::SetTargetWindow($hwnd)
if (-not [WhaleWindowBridge]::ApplyToolWindowStyle($hwnd) -or
    -not [WhaleWindowBridge]::SetClickThrough($true) -or
    -not [WhaleWindowRegion]::Clear($hwnd)) { exit 4 }

$clock = [Diagnostics.Stopwatch]::StartNew()
$script:coreReady = $false
$script:navigation = 0
$script:regionLastSnapshot = ''
$script:requestedAt = 0
$script:lastValid = 0
$script:heartbeatAt = 0
$script:workCheckAt = 0

function Clear-InputRegion {
  if (-not [WhaleWindowBridge]::SetClickThrough($true) -or
      -not [WhaleWindowRegion]::Clear($hwnd)) { throw 'Cannot clear window region' }
  $script:regionLastSnapshot = ''
  if ([WhaleWindowBridge]::Captured) {
    [WhaleWindowBridge]::EndDrag()
    [WhaleWindowBridge]::ForcePageDragEnd()
  }
}

function Start-WebView {
  $core = $wv.CoreWebView2
  $wv.DefaultBackgroundColor = [System.Drawing.Color]::Transparent
  [WhaleWindowBridge]::Attach($core, $Url.AbsoluteUri)
  $pair = $script:authCookie.Split([char[]]'=', 2)
  $cookie = $core.CookieManager.CreateCookie($pair[0], $pair[1], $Url.Host, '/dsh-whale/')
  $cookie.IsHttpOnly = $true
  $cookie.IsSecure = ($Url.Scheme -eq 'https')
  $cookie.SameSite = [Microsoft.Web.WebView2.Core.CoreWebView2CookieSameSiteKind]::Strict
  $core.CookieManager.AddOrUpdateCookie($cookie)
  $script:authCookie = $null
  $script:coreReady = $true
  $core.Navigate($Url.AbsoluteUri)
}

function Update-InputRegion([long]$now) {
  if ([WhaleWindowBridge]::Captured -and
      (-not [WhaleWindowBridge]::LeftButtonDown -or [WhaleWindowBridge]::CaptureLost)) {
    [WhaleWindowBridge]::EndDrag()
    [WhaleWindowBridge]::ForcePageDragEnd()
  }
  if (-not [WhaleWebViewInput]::Guard([uint32]$wv.CoreWebView2.BrowserProcessId)) {
    throw 'Cannot protect WebView2 backing window'
  }
  if ($script:navigation -ne [WhaleWindowBridge]::Navigation) {
    $script:navigation = [WhaleWindowBridge]::Navigation
    Clear-InputRegion
  }
  if (-not [WhaleWindowBridge]::Ready) { return }
  if ($script:regionLastSnapshot -and ($now - $script:lastValid) -gt 1000) { Clear-InputRegion }
  if ([WhaleWindowBridge]::Busy) {
    if (($now - $script:requestedAt) -le 1000) { return }
    [WhaleWindowBridge]::CancelHitRequest()
    Clear-InputRegion
  }
  $raw = [WhaleWindowBridge]::TakeHitResult()
  if ($null -ne $raw) {
    $dpi = [System.Windows.PresentationSource]::FromVisual($window).CompositionTarget.TransformToDevice
    $snapshot = "$raw/$($window.ActualWidth)/$($window.ActualHeight)/$($dpi.M11)/$($dpi.M22)"
    if ($raw -and ($snapshot -ceq $script:regionLastSnapshot -or [WhaleWindowRegion]::Apply($hwnd, $raw))) {
      if (-not [WhaleWindowBridge]::SetClickThrough($false)) { throw 'Cannot enable bounded input' }
      $script:regionLastSnapshot = $snapshot
      $script:lastValid = $now
      # 心跳只确认成功的非空快照。卡住、连续空结果或页面挂起都将触发宿主超时。
      if ($now -ge $script:heartbeatAt) {
        [Console]::Out.WriteLine('whale:ready:' + [int]$window.Topmost)
        $script:heartbeatAt = $now + 1000
      }
    } else { Clear-InputRegion }
  }
  $script:requestedAt = $now
  [WhaleWindowBridge]::HitRequest()
}

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(33)
$timer.Add_Tick({
  try {
    if ([WhaleWindowBridge]::Quit) { $window.Close(); return }
    if ([WhaleWindowBridge]::Failed) { throw 'WebView2 page failed' }
    $now = $clock.ElapsedMilliseconds
    if ($now -ge $script:workCheckAt) {
      $script:workCheckAt = $now + 500
      if ($parentProcess.HasExited) { $window.Close(); return }
      if ([System.Windows.SystemParameters]::WorkArea -ne $script:workArea) {
        [WhaleWindowBridge]::CancelHitRequest()
        Clear-InputRegion
        Set-WorkArea
        return
      }
    }
    $desired = [WhaleWindowBridge]::TakeTopmost()
    if ($desired -ge 0) { $window.Topmost = ($desired -eq 1) }
    if (-not $script:coreReady) {
      if ($script:initTask.IsFaulted) { throw 'WebView2 initialization failed' }
      if ($null -eq $wv.CoreWebView2) { return }
      Start-WebView
    }
    Update-InputRegion $now
  } catch {
    Write-Log ('窗口故障 ' + $_.Exception.Message)
    try { [Console]::Out.WriteLine('whale:failed') } catch { }
    $window.Close()
  }
})
$window.Add_Loaded({ $script:initTask = $wv.EnsureCoreWebView2Async() })
$window.Add_Closed({
  $timer.Stop()
  [WhaleWindowBridge]::EndDrag()
  [WhaleWindowBridge]::CancelHitRequest()
  try { $wv.Dispose() } finally { [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown() }
})
$window.Show()
$timer.Start()
[System.Windows.Threading.Dispatcher]::Run()
