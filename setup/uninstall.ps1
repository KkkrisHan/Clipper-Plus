#requires -Version 5.1
param([string]$BatchPath, [switch]$FromTerminal, [guid]$Worker)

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

function Test-LaunchDirectory {
    try {
        $cwd = [Environment]::CurrentDirectory
        if ($cwd -notmatch '^[a-z]:\\' -or $root -notmatch '^[a-z]:\\') { return $false }
        $cwd = [IO.Path]::GetFullPath($cwd)
        if ($cwd.TrimEnd('\').Equals($root,'OrdinalIgnoreCase') -or $cwd.StartsWith("$root\",'OrdinalIgnoreCase')) { return $false }
        if ($cwd.Length -gt 3) { $cwd = $cwd.TrimEnd('\') }
        if (!('ClipperTree' -as [type])) { Add-Type -TypeDefinition $treeSource }
        $project = [ClipperTree]::FinalDirectoryPath($root)
        $original = [ClipperTree]::FinalDirectoryPath($cwd)
        return !$original.Equals($project,'OrdinalIgnoreCase') -and !$original.StartsWith("$project\",'OrdinalIgnoreCase')
    } catch { return $false }
}

function Show-BlockedLaunch([string]$batch) {
    $quoted = "'" + [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($batch) + "'"
    Write-Host @'
Clipper Plus Uninstaller

[BLOCKED] Unsupported uninstall launch context.

Run the uninstaller from a PowerShell terminal outside the project
directory to prevent Windows directory locking issues.

No uninstall operations have been performed.

1. Close File Explorer windows and applications using Clipper Plus.
2. Open PowerShell.
3. Copy and execute the following commands:

Set-Location -LiteralPath $env:SystemRoot
'@
    if ($batch.Contains('%')) {
        # CMD expands percent variables even inside quotes when PowerShell calls a batch file.
        Write-Host ('& { $previous = $env:CLIPPERPLUS_UNINSTALL_BATCH; try { $env:CLIPPERPLUS_UNINSTALL_BATCH = ' + $quoted +
            '; cmd.exe /d /v:on /c ''"!CLIPPERPLUS_UNINSTALL_BATCH!" --from-terminal'' } finally { $env:CLIPPERPLUS_UNINSTALL_BATCH = $previous } }')
    } else {
        Write-Host "& $quoted --from-terminal"
    }
    if (![Console]::IsInputRedirected) {
        Write-Host "`nPress any key to close."
        $null = [Console]::ReadKey($true)
    }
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

function Enter-StartupLock {
    # Same per-session mutex as engine_lifecycle._start_lock (Setup, logon and Native Host).
    $gate = [Threading.Mutex]::new($false,"Local\VideoMind-EngineStart-$sid")
    try {
        if (!$gate.WaitOne(30000)) { throw 'Engine startup or setup is still busy. Retry later.' }
    } catch [Threading.AbandonedMutexException] {
        # WaitOne transferred ownership.
    } catch { $gate.Dispose(); throw }
    return $gate
}

function Get-CheckedProcess($item) {
    if (!$item.ExecutablePath -or !$item.CreationDate -or $item.ProcessId -in 0,4,$PID -or
        $item.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or !$item.SessionId) {
        throw 'Protected or unverifiable process'
    }
    try { $p = [Diagnostics.Process]::GetProcessById($item.ProcessId) }
    catch [ArgumentException] { return }
    try {
        # Hold the same process through the prompt and exit check. CIM truncates to microseconds.
        $null = $p.Handle
        if ($p.Path -ne $item.ExecutablePath -or [Math]::Abs(($p.StartTime - $item.CreationDate).Ticks) -ge 10) {
            throw 'Process identity changed'
        }
        if (![ClipperTree]::CanStop($p.Handle) -or
            ($p.Path.StartsWith("$env:SystemRoot\",'OrdinalIgnoreCase') -and $p.Path -ne "$env:SystemRoot\explorer.exe") -or
            (Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -ne $sid) {
            throw 'Protected, critical or other-user process'
        }
        return $p
    } catch {
        try { if (!$p.HasExited) { throw } } finally { $p.Dispose() }
    }
}

function Stop-CheckedProcess($p) {
    if ($p.HasExited) { return }
    if (![ClipperTree]::CanStop($p.Handle)) { throw "Cannot safely stop PID $($p.Id)" }
    try { $p.Kill() } catch { if (!$p.HasExited) { throw } }
    if (!$p.WaitForExit(10000)) { throw "Process did not exit: PID $($p.Id)" }
    Write-Audit "[CLEAN] Stopped $($p.Id)"
}

function Stop-ProjectProcesses([bool]$clean) {
    $filter = "Name='python.exe' OR Name='pythonw.exe' OR Name='ffmpeg.exe' OR Name='ffprobe.exe' OR Name='deno.exe' OR Name='videomind-host.exe'"
    $items = @(Get-CimInstance Win32_Process -Filter $filter)
    $engines = @($items | Where-Object { $_.Name -match '^pythonw?\.exe$' -and (Test-ProjectProcess $_) })
    foreach ($item in $items) {
        # A reused parent PID cannot establish ownership of an older tool process.
        $engineIds = @(foreach ($engine in $engines) {
            if ($engine.SessionId -eq $item.SessionId -and $engine.CreationDate -and $engine.CreationDate -le $item.CreationDate) {
                $engine.ProcessId
            }
        })
        if (!(Test-ProjectProcess $item $engineIds)) {
            if (!$clean -and (Test-InRoot $item.ExecutablePath)) { Add-Issue "Close unverified process $($item.ExecutablePath) PID $($item.ProcessId) before retrying." }
            continue
        }
        $label = "$($item.ExecutablePath) PID $($item.ProcessId)"
        if (!$clean) { Add-Issue "Process remains: $label"; continue }
        try {
            $p = Get-CheckedProcess $item
            if ($p) {
                try { Stop-CheckedProcess $p } finally { $p.Dispose() }
                Write-Audit "[CLEAN] Verified exit of $label"
            }
        } catch { throw "Cannot stop $label - $($_.Exception.Message)" }
    }
}

function Test-StillBlocked($lock, $p, $project = $false) {
    if ($p.HasExited) { return $false }
    $owners = $lock.Inspect($root,$identity)
    return $lock.DeleteBlocked -and ($project -or $owners.Count -eq 1) -and $owners -contains $p.Id -and !$p.HasExited
}

function Restore-Explorer {
    # Windows may already have restarted the shell.
    for ($i = 0; $i -lt 40; $i++) {
        if ([ClipperTree]::ShellPid()) { Write-Audit '[CHECK] Explorer shell is running'; return }
        if ($i -eq 8) { Start-Process -FilePath "$env:SystemRoot\explorer.exe" -WorkingDirectory $env:SystemRoot }
        Start-Sleep -Milliseconds 250
    }
    throw 'Explorer did not return. Use Task Manager > Run new task > explorer.exe.'
}

function Resolve-FileLock($lock, $asked) {
    $owners = $lock.Inspect($root,$identity)
    if ($null -eq $owners) {
        Write-Audit "[CHECK] Delete access available for $($lock.Path)"
        return $true
    }
    if (!$owners.Count) {
        Write-Audit "[LOCKED] Owner unknown for $($lock.Path)"
        return $false
    }
    $single = $lock.DeleteBlocked -and $owners.Count -eq 1
    $retry = $false
    foreach ($ownerId in $owners) {
        try { $item = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" }
        catch { Write-Audit "[KEEP] Cannot inspect PID $ownerId for $($lock.Path) - $($_.Exception.Message)"; continue }
        if (!$item) { Write-Audit "[CHECK] PID $ownerId exited"; $retry = $true; continue }
        $label = "$($item.Name) PID $ownerId [$($item.ExecutablePath)]"
        $project = Test-ProjectProcess $item
        $explorer = $item.ExecutablePath -eq "$env:SystemRoot\explorer.exe"
        $kind = if ($project) { 'Clipper Plus' } elseif ($explorer) { 'Explorer' } else { 'Application' }
        $evidence = if ($single) { 'sole reported owner' } else { 'possible owner, may share delete access' }
        Write-Audit "[LOCKED] $kind $label - $($lock.Path) ($evidence)"
        if ((!$single -and !$project) -or $asked[$ownerId]) { continue }
        $asked[$ownerId] = $true
        try { $p = Get-CheckedProcess $item }
        catch { Write-Audit "[KEEP] $label - $($_.Exception.Message)"; continue }
        if (!$p) { $retry = $true; continue }
        $restore = $false
        try {
            if (!(Test-StillBlocked $lock $p $project)) { $retry = $true; continue }
            if (!$project) {
                if ($explorer -and [ClipperTree]::ShellPid() -ne $ownerId) {
                    Write-Audit '[KEEP] Close the separate Explorer window manually.'
                    return $false
                }
                $action = if ($explorer) { 'Restart Windows Explorer' } else { 'Request graceful close of' }
                Write-Audit '[WARN] Closing applications may lose unsaved work. Save your work first.'
                if ((Read-Host "$action ${label}? (Y/N)") -ne 'Y') {
                    Write-Audit "[KEEP] Close declined for $label"
                    return $false
                }
                if (!(Test-StillBlocked $lock $p)) { return $true }
                if (![ClipperTree]::CanStop($p.Handle)) { throw "Cannot safely close $label" }
                $restore = $explorer
                Write-Audit "[CLEAN] Requested close of $label"
                if ($p.CloseMainWindow() -and $p.WaitForExit(5000)) { return $true }
                if (!(Test-StillBlocked $lock $p)) { return $true }
                Write-Audit "[WARN] $label is still blocking deletion. Force stopping can discard unsaved work."
                if ((Read-Host "Force stop ${label}? (Y/N)") -ne 'Y') {
                    Write-Audit "[KEEP] Force stop declined for $label"
                    return $false
                }
                if (!(Test-StillBlocked $lock $p)) { return $true }
            }
            Stop-CheckedProcess $p
            $retry = $true
        } finally {
            $p.Dispose()
            if ($restore) { Restore-Explorer }
        }
    }
    return $retry
}

function Invoke-Deletion {
    $ErrorActionPreference = 'Stop'
    try {
        try { $parent = [Diagnostics.Process]::GetProcessById($parentId) }
        catch [ArgumentException] { $parent = $null }
        if ($parent -and $parent.StartTime.ToUniversalTime().Ticks -eq $started) { $parent.WaitForExit() }
        Assert-Project $root
        if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $sid) { throw 'Resume under the original Windows account.' }
        Add-Type -TypeDefinition $treeSource
        # A manually resumed helper has no supervisor holding the startup mutex.
        $ready = $null
        if ([Threading.EventWaitHandle]::TryOpenExisting($readyName,[ref]$ready)) {
            try { if (!$ready.WaitOne(0)) { throw 'Startup lock was not acquired.' } }
            finally { $ready.Dispose() }
        } else { $gate = Enter-StartupLock }
        Write-Audit "[CLEAN] Removing project directory $root"
        for ($attempt = 1; $attempt -le 6; $attempt++) {
            if ([ClipperTree]::Identity($root) -ne $identity) { throw "Replaced project directory $root" }
            $locks = [Collections.Generic.List[ClipperTree+Failure]]::new()
            $errors = [ClipperTree]::Walk($root,$identity,$true,$false,$locks)
            if (!(Test-Path -LiteralPath $root)) {
                if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
                [IO.File]::Delete($PSCommandPath)
                Write-Audit '[OK] Clipper Plus successfully uninstalled'
                exit 0
            }
            foreach ($failure in $errors) { Write-Audit "[RETRY $attempt] $failure" }
            if ($attempt -eq 6) { break }
            $asked = @{}
            $retry = $false
            foreach ($lock in $locks) {
                if (Resolve-FileLock $lock $asked) { $retry = $true }
            }
            if (!$retry) {
                Write-Audit '[ACTION] Close folder windows and apps using the listed paths. Check Resource Monitor > CPU > Associated Handles. Move terminals outside the project.'
                if ((Read-Host 'Retry after manual cleanup? (Y/N)') -ne 'Y') { break }
            }
            Write-Audit '[CHECK] Rechecking directory access'
        }
        throw 'Project directory still present.'
    } catch {
        Write-Audit "[ERROR] Directory removal failed for $root - $($_.Exception.Message)"
        Write-Audit "[RESUME] After resolving the issue, run powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""$PSCommandPath"""
        exit 1
    } finally {
        if ($gate) { $gate.ReleaseMutex(); $gate.Dispose() }
    }
}

function Start-Deletion($identity) {
    $helper = [IO.Path]::ChangeExtension($report,'ps1')
    $variables = @{ root=$root; identity=$identity; sid=$sid; report=$report; parentId=$PID; readyName=$readyName
        started=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks }
    $stream = [IO.File]::Open($helper,'CreateNew','Write','None')
    $writer = [IO.StreamWriter]::new($stream,[Text.UTF8Encoding]::new($true))
    try {
        foreach ($name in $variables.Keys) {
            $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$variables[$name]))
            $writer.WriteLine(('$' + $name + " = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$encoded'))"))
        }
        foreach ($name in 'Assert-Project','Write-Audit','Resolve-LocalPath','Test-InRoot','Test-EngineCommand',
                'Test-ProjectProcess','Enter-StartupLock','Get-CheckedProcess','Stop-CheckedProcess',
                'Test-StillBlocked','Restore-Explorer','Resolve-FileLock') {
            $body = (Get-Item -LiteralPath "function:$name").ScriptBlock
            $writer.WriteLine("function $name { $body }")
        }
        $writer.WriteLine("`$treeSource = @'")
        $writer.WriteLine($treeSource)
        $writer.WriteLine("'@")
        $writer.WriteLine(${function:Invoke-Deletion}.ToString())
    } finally { $writer.Dispose() }
    Write-Audit "[CLEAN] Preparing self-deletion with $helper"
    $child = Start-Process -FilePath $ps -NoNewWindow -WorkingDirectory $env:SystemRoot -PassThru -ArgumentList (
        '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $helper + '"')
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
        $stage = 'Disabling project startup'
        Write-Audit "[CLEAN] $stage"
        $null = $request.Set()
        if (!$ready.WaitOne(35000)) { throw 'Could not exclude concurrent engine startup. Retry later.' }
        Update-LogonTask $true
        Update-Registrations $records $true -StartupOnly
        Assert-Clean
        $records = @(Get-RegistryRecords)
        Update-Registrations $records $false -StartupOnly
        Update-LogonTask $false
        Assert-Clean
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
    $batch = "$root\uninstall.bat"
    if (!$Worker -and (!$FromTerminal -or $args.Count -or !$batch.Equals($BatchPath,'OrdinalIgnoreCase') -or !(Test-LaunchDirectory))) {
        Show-BlockedLaunch $batch
        exit 1
    }
    Assert-Project $root
    if ($PSScriptRoot -ne "$root\setup" -or !(Test-Path -LiteralPath $batch -PathType Leaf)) {
        throw "Cannot verify Clipper Plus project layout at $root"
    }
    $run = if ($Worker) { $Worker } else { [guid]::NewGuid() }
    $requestName = "Local\ClipperPlus-Request-$run"
    $readyName = "Local\ClipperPlus-Ready-$run"
    if ($Worker) {
        $request = [Threading.EventWaitHandle]::OpenExisting($requestName)
        $ready = [Threading.EventWaitHandle]::OpenExisting($readyName)
    }
    $directory = [IO.Path]::Combine([IO.Path]::GetTempPath(),'ClipperPlus-Uninstall')
    if (Test-InRoot $directory) { throw "Temporary directory is inside $root" }
    $null = [IO.Directory]::CreateDirectory($directory)
    if ([IO.File]::GetAttributes($directory) -band [IO.FileAttributes]::ReparsePoint) { throw "Unsafe report directory $directory" }
    Set-Location -LiteralPath $env:SystemRoot
    [Environment]::CurrentDirectory = $env:SystemRoot
    $report = "$directory\$run.log"
    if ($Worker) { exit (Invoke-Uninstall) }

    # Only the supervisor spans the worker-to-helper handoff. Lock after the audit and confirmations.
    $request = [Threading.EventWaitHandle]::new($false,'ManualReset',$requestName)
    $ready = [Threading.EventWaitHandle]::new($false,'ManualReset',$readyName)
    $start = [Diagnostics.ProcessStartInfo]::new($ps,
        '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Worker ' + $run)
    $start.UseShellExecute = $false
    $workerProcess = [Diagnostics.Process]::Start($start)
    while (!$workerProcess.WaitForExit(200)) {
        if ($request.WaitOne(0)) {
            $gate = Enter-StartupLock
            $null = $ready.Set()
            break
        }
    }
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
} finally {
    if ($request) { $request.Dispose() }
    if ($ready) { $ready.Dispose() }
    if ($gate) { $gate.ReleaseMutex(); $gate.Dispose() }
}
