param(
    [ValidateSet('installed', 'ready', 'update', 'stop')][string]$Action,
    [string]$Executable,
    [int]$ProcessId,
    [string]$Version
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Confirm-Version {
    $info = (Get-Item -LiteralPath $Executable).VersionInfo
    $actual = "$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart)"
    if ($actual -ne $Version) { throw "Expected $Version but installed $actual" }
}

function Get-Instances {
    Get-Process -Name todo-list -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Executable }
}

function Wait-Control($App, [string]$Name, [int]$Seconds = 30) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Name)
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        $App.Refresh()
        if ($App.HasExited) { throw "PID $($App.Id) exited before UI showed '$Name'" }
        if ($App.MainWindowHandle -ne 0) {
            try {
                $window = [System.Windows.Automation.AutomationElement]::FromHandle($App.MainWindowHandle)
                $element = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
                if ($element -and $element.Current.IsEnabled) { return $element }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # WebView2 replaced the view while transitioning.
            }
        }
        Start-Sleep -Milliseconds 350
    }
    throw "UI not verified: '$Name' unavailable on PID $($App.Id), HWND $($App.MainWindowHandle)"
}

function Invoke-Button([string]$Name, [int]$Seconds = 30) {
    $button = Wait-Control $app $Name $Seconds
    if ($button.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) {
        throw "Unexpected control for '$Name'"
    }
    [Console]::Error.WriteLine("UI confirmed $Name")
    # WebView2 exposes aria-expanded menus as ExpandCollapse, and aria-pressed
    # tabs as Toggle. Dispatch exactly once using the advertised pattern.
    $pattern = $null
    if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
    } elseif ($button.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        $pattern.Expand()
    } elseif ($button.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        $pattern.Toggle()
    } else {
        throw "No supported UI action for '$Name'"
    }
}

if ($Action -eq 'installed') {
    Confirm-Version
    if (Get-Instances) { throw 'Unexpected auto-launch during silent install' }
    return 0
}
$app = Get-Process -Id $ProcessId
if ($app.Path -ne $Executable) { throw "Unexpected program for PID $ProcessId" }
if ($Action -eq 'stop') {
    # Closing the window only hides it in the tray. Stop only our verified PID.
    $app.Kill()
    if (!$app.WaitForExit(10000)) { throw 'Test process did not exit' }
    return 0
}
if ($Action -eq 'update') {
    # Keep the process handle so ExitCode remains available after it exits.
    $null = $app.Handle
    Invoke-Button '更多设置'
    Invoke-Button '应用设置'
    Invoke-Button '关于'
    Invoke-Button '检查更新'
    $null = Wait-Control $app "发现新版本 $Version" 40
    Invoke-Button '确认下载'
    Invoke-Button '确认备份、安装并重启' 310

    # Updater exit code 0 only means the installer started. Never launch the app here.
    if (!$app.WaitForExit(30000) -or $app.ExitCode -ne 0) { throw 'Updater failed to exit cleanly' }
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Start-Sleep -Milliseconds 500
        $instances = @(Get-Instances)
    } until ($instances.Count -or [DateTime]::UtcNow -ge $deadline)
    if ($instances.Count -ne 1 -or $instances[0].Id -eq $ProcessId) {
        throw 'No unique auto-restarted application after install'
    }
    $app = $instances[0]
}
Confirm-Version
if ($Action -eq 'update') {
    [Console]::Error.WriteLine("Installed $Version, observed automatic restart PID $ProcessId -> $($app.Id)")
}
$null = Wait-Control $app '更多设置'
[Console]::Error.WriteLine("Verified visible Todo List $Version, PID $($app.Id)")
return $app.Id
