#requires -Version 5.1
param([string]$ProjectRoot, [guid]$Worker)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetDirectoryName($PSScriptRoot)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$ps = "$PSHOME\powershell.exe"
$issues = [Collections.Generic.List[string]]::new()
$rootPattern = [regex]::Escape($root) + '(?=\\|["'';,\s]|$)'
$treeSource = [IO.File]::ReadAllText("$PSScriptRoot\uninstall-files.cs")
. "$PSScriptRoot\uninstall-registry.ps1"
. "$PSScriptRoot\uninstall-python.ps1"

function Write-Audit([string]$message) {
    [IO.File]::AppendAllText($report, "$message" + [Environment]::NewLine)
    Write-Host $message
}
function Add-Issue($message) {
    $issues.Add($message)
    Write-Audit "[UNRESOLVED] $message"
}
function Assert-Clean {
    if ($issues.Count) { throw "$($issues.Count) unresolved item(s). See $report. For access denied, retry as administrator under the same account." }
}

function Resolve-LocalPath([string]$value) {
    $path = [Environment]::ExpandEnvironmentVariables($value.Trim()).Replace('/','\')
    if ($path -match '^"([^"]+)"$') { $path = $Matches[1] }
    if ($path -notmatch '^[a-z]:\\[^"<>|?*:]*$') { return }
    try { return [IO.Path]::GetFullPath($path).TrimEnd('\') } catch { return }
}
function Test-InRoot($value) {
    $path = Resolve-LocalPath $value
    return $path -and ($path.Equals($root,'OrdinalIgnoreCase') -or $path.StartsWith("$root\",'OrdinalIgnoreCase'))
}

function Assert-Project($candidate) {
    if ($candidate -notmatch '^[a-z]:\\[^\\]' -or [IO.Path]::GetFullPath($candidate) -cne $candidate) {
        throw "Unsafe project path $candidate"
    }
    foreach ($protected in @($env:USERPROFILE,$env:SystemRoot,$env:ProgramFiles,[Environment]::GetFolderPath('ProgramFilesX86'),$env:ProgramW6432,
            $env:ProgramData,$env:LOCALAPPDATA,$env:APPDATA,[IO.Path]::GetTempPath(),
            [Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('MyDocuments'))) {
        if (!$protected) { continue }
        $dir = [IO.Path]::GetFullPath($protected).TrimEnd('\')
        if ($candidate -eq $dir -or $dir.StartsWith("$candidate\",'OrdinalIgnoreCase') -or
            ($protected -eq $env:SystemRoot -and $candidate.StartsWith("$dir\",'OrdinalIgnoreCase'))) {
            throw "Protected Windows or user directory $candidate"
        }
    }
}

function Test-EngineCommand([string]$command) {
    if ($command -notmatch '^\s*(?:"([^"]+)"|(\S+))\s+-m\s+videomind\.(?:startup|server)\s+--config\s+(?:"([^"]+)"|(\S+))\s*$') { return $false }
    $exe = [string]$Matches[1] + $Matches[2]
    $config = [string]$Matches[3] + $Matches[4]
    return $exe -match '(^|[\\/])pythonw?\.exe$' -and (Resolve-LocalPath $config) -eq "$root\runtime\auth.json"
}

function Test-CurrentUser([string]$account) {
    if (!$account) { return $false }
    if ($account -match '^S-1-') { return $account -eq $sid }
    $identity = [Security.Principal.NTAccount]::new($account)
    return $identity.Translate([Security.Principal.SecurityIdentifier]).Value -eq $sid
}

function Test-LogonDefinition($definition) {
    $actions = $definition.Actions
    $action = $actions.Item(1)
    if ($actions.Count -ne 1 -or $action.Type -ne 0 -or
        (Resolve-LocalPath $action.Path) -ne "$root\setup\.build\venv\Scripts\pythonw.exe" -or
        $definition.Triggers.Count -ne 1 -or $definition.Triggers.Item(1).Type -ne 9 -or
        !(Test-CurrentUser $definition.Principal.UserId) -or
        !(Test-CurrentUser $definition.Triggers.Item(1).UserId)) { return $false }
    return (Test-EngineCommand ('"' + $action.Path + '" ' + $action.Arguments)) -or
        $action.Arguments -match '^-m\s+videomind\.server\s*$'
}

function Update-LogonTask([bool]$clean) {
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $folder = $service.GetFolder('\')
    $name = "VideoMind-$sid"
    try { $task = $folder.GetTask($name) }
    catch {
        if ($_.Exception.GetBaseException().HResult -eq -2147024894) { return }
        throw "Cannot query task $name - $($_.Exception.Message)"
    }
    $definition = $task.Definition
    $actions = $definition.Actions
    $references = $false
    foreach ($action in $actions) {
        if ((Test-InRoot $action.Path) -or (Test-Reference $action.Arguments)) { $references = $true }
    }
    if (!$references) {
        Write-Audit "[KEEP] Separate startup task $name"
        return
    }
    if (!$clean -or !(Test-LogonDefinition $definition)) { Add-Issue "Unresolved logon task $name ($($actions.Item(1).Path))"; return }
    $folder.DeleteTask($name,0)
    Write-Audit "[CLEAN] Removed task $name"
}

function Test-ProjectProcess($process, $engineIds = @()) {
    if ($process.ProcessId -eq $PID -or !$process.ExecutablePath) { return $false }
    $exe = Resolve-LocalPath $process.ExecutablePath
    if ($exe -eq "$root\runtime\host\videomind-host\videomind-host.exe") { return $true }
    if ($process.Name -match '^pythonw?\.exe$') {
        if (Test-EngineCommand $process.CommandLine) { return $true }
        if ($process.CommandLine -match '^(?:"[^"]+"|\S+)\s+(?:"([^"]+)"|(\S+))(?:\s|$)') {
            $scriptPath = Resolve-LocalPath ([string]$Matches[1] + $Matches[2])
            if ($scriptPath -in "$root\setup\main.py","$root\setup\load_diarization.py","$root\setup\native_entry.py") { return $true }
        }
        return $exe -eq "$root\setup\.build\venv\Scripts\pythonw.exe" -and
            $process.CommandLine -match '^(?:"[^"]+"|\S+)\s+-m\s+videomind\.server\s*$'
    }
    if ($process.Name -notmatch '^(ffmpeg|ffprobe|deno)\.exe$') { return $false }
    # Bootstrap adds FFmpeg to PATH, so other applications can run the same binary.
    return $process.ParentProcessId -in $engineIds -or ((Test-InRoot $exe) -and
        ($process.CommandLine -replace '^(?:"[^"]+"|\S+)\s*','') -match [regex]::Escape("$root\runtime\"))
}

function Stop-ProjectProcesses([bool]$clean) {
    $filter = "Name='python.exe' OR Name='pythonw.exe' OR Name='ffmpeg.exe' OR Name='ffprobe.exe' OR Name='deno.exe' OR Name='videomind-host.exe'"
    $items = @(Get-CimInstance Win32_Process -Filter $filter)
    $engineIds = @($items | Where-Object { $_.Name -match '^pythonw?\.exe$' -and (Test-ProjectProcess $_) } | ForEach-Object { $_.ProcessId })
    foreach ($item in $items) {
        if (!(Test-ProjectProcess $item $engineIds)) {
            if (Test-InRoot $item.ExecutablePath) { Add-Issue "Close unverified process $($item.ExecutablePath) PID $($item.ProcessId) before retrying." }
            continue
        }
        $label = "$($item.ExecutablePath) PID $($item.ProcessId)"
        if (!$clean) { Add-Issue "Process remains: $label"; continue }
        $p = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
        if (!$p) { continue }
        try {
            # Pin the process handle before checking for PID reuse.
            $null = $p.Handle
            if ($p.Path -ne $item.ExecutablePath -or [Math]::Abs(($p.StartTime - $item.CreationDate).TotalMilliseconds) -gt 2) {
                throw "Process identity changed: $label"
            }
            $p.Kill()
            if (!$p.WaitForExit(10000)) { throw "Process did not exit: $label" }
            Write-Audit "[CLEAN] Stopped $label"
        } catch { if (!$p.HasExited) { throw "Cannot stop $label - $($_.Exception.Message)" } }
        finally { $p.Dispose() }
    }
}

function Invoke-Deletion {
    $ErrorActionPreference = 'Stop'
    try {
        try { $parent = [Diagnostics.Process]::GetProcessById($parentId) }
        catch [ArgumentException] { $parent = $null }
        if ($parent -and $parent.StartTime.ToUniversalTime().Ticks -eq $started) { $parent.WaitForExit() }
        Assert-Project $root
        Add-Type -TypeDefinition $treeSource
        Write-Audit "[CLEAN] Removing project directory $root"
        for ($attempt = 1; $attempt -le 6; $attempt++) {
            if ([ClipperTree]::Identity($root) -ne $identity) { throw "Replaced project directory $root" }
            $errors = [ClipperTree]::Walk($root,$identity,$true)
            if (!(Test-Path -LiteralPath $root)) {
                if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
                [IO.File]::Delete($PSCommandPath)
                Write-Audit '[OK] Clipper Plus successfully uninstalled'
                exit 0
            }
            foreach ($failure in $errors) { Write-Audit "[RETRY $attempt] $failure" }
            Start-Sleep -Seconds 2
        }
        throw "Close applications locking files under $root, then retry $PSCommandPath"
    } catch {
        Write-Audit "[ERROR] Directory removal failed for $root - $($_.Exception.Message)"
        exit 1
    }
}

function Start-Deletion($identity) {
    $helper = [IO.Path]::ChangeExtension($report,'ps1')
    $variables = @{ root=$root; identity=$identity; report=$report; parentId=$PID
        started=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks }
    $stream = [IO.File]::Open($helper,'CreateNew','Write','None')
    $writer = [IO.StreamWriter]::new($stream,[Text.UTF8Encoding]::new($true))
    try {
        foreach ($name in $variables.Keys) {
            $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$variables[$name]))
            $writer.WriteLine(('$' + $name + " = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$encoded'))"))
        }
        $writer.WriteLine("function Assert-Project { ${function:Assert-Project} }")
        $writer.WriteLine("function Write-Audit { ${function:Write-Audit} }")
        $writer.WriteLine("`$treeSource = @'")
        $writer.WriteLine($treeSource)
        $writer.WriteLine("'@")
        $writer.WriteLine(${function:Invoke-Deletion}.ToString())
    } finally { $writer.Dispose() }
    Write-Audit "[CLEAN] Preparing self-deletion with $helper"
    $child = Start-Process -FilePath $ps -NoNewWindow -WorkingDirectory $env:SystemRoot -PassThru -ArgumentList (
        '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $helper + '"')
    return $child.Id
}

function Invoke-Uninstall {
    Write-Host @"
Clipper Plus Uninstaller

Project:
$root

The following will be permanently removed:
- Clipper Plus source files, including .git and all local changes
- Project-managed Python environments and dependencies
- Runtime and model files
- Project-owned Windows registrations
- Configuration, cache and history
- The entire project directory, including any other files inside it

System-wide Python installations, global packages,
VC++ Redistributables and unrelated applications will be preserved.
"@
    if ((Read-Host 'Continue? (Y/N)') -ne 'Y') { Write-Host 'Cancelled.'; return 0 }
    $stage = 'Discovering project resources'
    try {
        [IO.File]::Open($report,'CreateNew','Write','None').Dispose()
        Write-Audit "[CHECK] $stage in $root. Audit report $report"
        Write-Audit '[KEEP] External runtimes, user-site packages, VC++, browser profiles, legacy sources and exported files'
        Add-Type -TypeDefinition $treeSource
        $identity = [ClipperTree]::Identity($root)
        $inventory = [ClipperTree]::Walk($root,$identity,$false)
        [IO.File]::AppendAllLines($report,$inventory)
        $stage = 'Auditing Python installations and Windows registrations'
        Write-Audit "[CHECK] $stage"
        $records = @(Get-RegistryRecords)
        $plans = @(Get-PythonPlans $records)
        Assert-Clean
        foreach ($plan in $plans) {
            Write-Audit "[FOUND] Registered Python at $($plan.Target) with bundle $($plan.Id)"
            if ($plan.Previous -and (Read-Host "Confirm this deleted Clipper Plus installation at $($plan.Target). Remove its Python registration? (Y/N)") -ne 'Y') {
                throw 'Previous installation not confirmed. No registrations changed.'
            }
        }
        $stage = 'Stopping project processes'
        Write-Audit "[CLEAN] $stage"
        Stop-ProjectProcesses $true
        Stop-ProjectProcesses $false
        Assert-Clean
        $removedProducts = @()
        foreach ($plan in $plans) {
            $stage = "Removing Python at $($plan.Target)"
            $fresh = @(Get-PythonPlans @(Get-RegistryRecords))
            Assert-Clean
            if (!($fresh | Where-Object { $_.Id -eq $plan.Id -and $_.Target -eq $plan.Target -and $_.Cache -eq $plan.Cache -and
                    ($_.ProductCodes -join ',') -eq ($plan.ProductCodes -join ',') })) {
                throw "Python registration changed for $($plan.Target). Retry."
            }
            Invoke-PythonRemoval $plan
            $removedProducts += @($plan.Products.Keys)
            $records = @(Get-RegistryRecords $removedProducts)
            Confirm-PythonRemoval $plan $records
            Assert-Clean
            Write-Audit "[CLEAN] Verified removal of Python bundle $($plan.Id)"
        }
        $stage = 'Removing project-owned integrations and registry entries'
        Write-Audit "[CLEAN] $stage"
        Update-LogonTask $true
        Update-Registrations $records $true
        # Both views can contain identical, independently redirected values.
        $records = @(Get-RegistryRecords $removedProducts)
        if (!$issues.Count) { Update-Registrations $records $true }
        $stage = 'Verifying registry, environment, tasks and processes'
        Write-Audit "[CHECK] $stage"
        $records = @(Get-RegistryRecords $removedProducts)
        Update-Registrations $records $false
        foreach ($remaining in Get-PythonPlans $records) { Add-Issue "Python bundle remains at $($remaining.Target)" }
        foreach ($plan in $plans) { Confirm-PythonRemoval $plan $records }
        Update-LogonTask $false
        Stop-ProjectProcesses $false
        Assert-Clean
        Write-Audit '[CHECK] Windows integration and process checks passed'
        Write-Audit '[CLEAN] Removing project environments with the project directory'
        $stage = 'Preparing self-deletion'
        return Start-Deletion $identity
    } catch {
        Write-Audit "[ERROR] $stage - $($_.Exception.Message)"
        return 1
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }
try {
    Assert-Project $root
    if (($ProjectRoot -and [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\') -ne $root) -or
        $PSScriptRoot -ne "$root\setup" -or !(Test-Path -LiteralPath "$root\uninstall.bat" -PathType Leaf)) {
        throw "Cannot verify Clipper Plus project layout at $root"
    }
    $directory = [IO.Path]::Combine([IO.Path]::GetTempPath(),'ClipperPlus-Uninstall')
    if (Test-InRoot $directory) { throw "Temporary directory is inside $root" }
    $null = [IO.Directory]::CreateDirectory($directory)
    if ([IO.File]::GetAttributes($directory) -band [IO.FileAttributes]::ReparsePoint) { throw "Unsafe report directory $directory" }
    Set-Location -LiteralPath $env:SystemRoot
    [Environment]::CurrentDirectory = $env:SystemRoot
    if ($Worker) {
        $report = "$directory\$Worker.log"
        exit (Invoke-Uninstall)
    }

    # A separate supervisor can propagate the helper result after the worker exits.
    $run = [guid]::NewGuid()
    $report = "$directory\$run.log"
    $start = [Diagnostics.ProcessStartInfo]::new($ps,
        '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Worker ' + $run)
    $start.UseShellExecute = $false
    $workerProcess = [Diagnostics.Process]::Start($start)
    $workerProcess.WaitForExit()
    $childId = $workerProcess.ExitCode
    if ($childId -eq 0 -and !(Test-Path -LiteralPath $report)) { exit 0 }
    if ($childId -lt 4) { exit 1 }
    try { $child = [Diagnostics.Process]::GetProcessById($childId) }
    catch [ArgumentException] { $child = $null }
    if ($child) { $child.WaitForExit() }
    if ((Test-Path -LiteralPath $root) -or
        (Get-Content -LiteralPath $report -Tail 1) -ne '[OK] Clipper Plus successfully uninstalled') {
        throw "Removal incomplete. See $report"
    }
    exit 0
} catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
