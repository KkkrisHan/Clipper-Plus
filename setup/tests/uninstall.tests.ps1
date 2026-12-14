#requires -Version 5.1
# Run with powershell.exe -NoProfile -ExecutionPolicy Bypass -File setup\tests\uninstall.tests.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\uninstall.ps1"
$repo = $root
$originalTemp = $env:TEMP
$originalTmp = $env:TMP
$passed = 0
function Check($condition, $label) {
    if (!$condition) { throw "FAIL $label" }
    $script:passed++
    Write-Host "PASS $label"
}
function New-Record($branch,$data,$scope='CurrentUser') {
    $types = @{}
    foreach ($key in $data.Keys) { $types[$key] = 'String' }
    [pscustomobject]@{ Scope=$scope; Hive=$scope; View='Registry64'; Path=$branch; Branch=$branch
        Label=$branch; Data=$data; Types=$types; Children=@(); Count=$data.Count }
}
$writeRegistry = (Get-Command Set-RegistryEntry).ScriptBlock
function Set-RegistryEntry($record,$name,$replacement,$prune) {
    if ($deny) { throw 'Access denied (fixture)' }
    if ($null -eq $replacement) { $record.Data.Remove($name) }
    else { $record.Data[$name] = $replacement }
}

$base = Join-Path ([IO.Path]::GetTempPath()) ('clipper-test-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$null = [IO.Directory]::CreateDirectory($base)
$report = "$base\test.log"
$root = "$base\Clipper's & " + [char]0x2019 + [char]0x6D4B + [char]0x8BD5
$rootPattern = [regex]::Escape($root) + '(?=\\|["'';,\s]|$)'
$env:CLIPPER_TEST_PATH = $root
Add-Type -TypeDefinition $treeSource
$baseId = [ClipperTree]::Identity($base)

try {
    $fixture = 'Software\ClipperUninstallTest-' + [guid]::NewGuid()
    $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser','Registry64')
    try {
        $key = $hive.CreateSubKey($fixture)
        try {
            $key.SetValue('Path','%CLIPPER_TEST_PATH%;C:\keep','ExpandString')
            $key.SetValue('Keep','unrelated')
        } finally { $key.Dispose() }
        $snapshot = Get-RegistryBranch $hive CurrentUser '' $fixture 0
        & $writeRegistry $snapshot 'Path' 'C:\keep' $true
        $updated = Get-RegistryBranch $hive CurrentUser '' $fixture 0
        Check ($updated.Types.Path -eq 'ExpandString' -and $updated.Data.Path -eq 'C:\keep' -and $updated.Data.Keep -eq 'unrelated') 'isolated HKCU round trip'
        $blocked = $false
        try { & $writeRegistry $snapshot 'Path' 'stale' $true } catch { $blocked = $true }
        Check $blocked 'concurrent registry change blocked'
    } finally {
        $hive.DeleteSubKey($fixture,$false)
        $hive.Dispose()
    }
    Check (Test-InRoot '"%CLIPPER_TEST_PATH%/a/../B/"') 'quoted, expanded, Unicode and normalized path'
    Check (!(Test-InRoot ($root + '2\python.exe'))) 'similar name'
    Check (!(Test-InRoot "$root\..\external")) 'dot traversal'
    foreach ($path in 'C:\',$env:USERPROFILE,$env:ProgramFiles,$env:SystemRoot,[IO.Path]::GetTempPath().TrimEnd('\')) {
        $blocked = $false
        try { Assert-Project $path } catch { $blocked = $true }
        Check $blocked "protected $path"
    }
    $engine = '"D:\External Python\pythonw.exe" -m videomind.server --config "' + $root + '\runtime\auth.json"'
    $p = @{Name='pythonw.exe';ExecutablePath='D:\External Python\pythonw.exe';ProcessId=-1;CommandLine=$engine}
    Check (Test-ProjectProcess $p) 'external interpreter running this engine'
    $p.CommandLine = $engine.Replace($root,$root+'2')
    Check (!(Test-ProjectProcess $p)) 'other engine preserved'
    $p.CommandLine = "python.exe editor.py $root"
    Check (!(Test-ProjectProcess $p)) 'unrelated script preserved'
    $p.ProcessId = $PID
    $p.CommandLine = $engine
    Check (!(Test-ProjectProcess $p)) 'self protected'
    foreach ($tool in 'runtime\tools\deno\deno.exe','setup\.tools\ffmpeg-9.1\bin\ffmpeg.exe','runtime\host\videomind-host\videomind-host.exe') {
        Check (Test-ProjectProcess @{ProcessId=-1;ParentProcessId=9;Name=[IO.Path]::GetFileName($tool);ExecutablePath="$root\$tool"} @(9)) "managed $tool"
    }
    Check (!(Test-ProjectProcess @{ProcessId=-1;Name='ffmpeg.exe';ExecutablePath="$root\setup\.tools\ffmpeg-9.1\bin\ffmpeg.exe";CommandLine='ffmpeg.exe other.wav'})) 'shared FFmpeg invocation preserved'
    $action = @{Type=0;Path="$root\setup\.build\venv\Scripts\pythonw.exe";Arguments=('-m videomind.startup --config "'+$root+'\runtime\auth.json"')}
    $definition = @{Actions=@{1=$action};Triggers=@{1=@{Type=9;UserId=$sid}};Principal=@{UserId=$sid}}
    Check (Test-LogonDefinition $definition) 'verified logon action'
    $definition.Actions[2] = $action
    Check (!(Test-LogonDefinition $definition)) 'multi-action task protected'
    $target = "$root\setup\.tools\python-3.13.17"
    $core = New-Record "$coreKey\3.13\InstallPath" @{''=$target; ExecutablePath="$target\python.exe"; WindowedExecutablePath="$target\pythonw.exe"}
    $external = New-Record "$coreKey\3.13\InstallPath" @{''='D:\Python313'} LocalMachine
    $other = New-Record "$coreKey\3.11\InstallPath" @{''='D:\Python311'}
    $path = New-Record Environment @{Path=('C:\other;;"%CLIPPER_TEST_PATH%/bin";' + $root + '2;C:\end;'); Other='keep'}
    $path.Types.Path = 'ExpandString'
    $multi = New-Record $machineEnv @{PYTHONPATH=@('C:\keep',"$root\packages");Path=$target} LocalMachine
    $multi.Types.PYTHONPATH = 'MultiString'
    $native = New-Record $nativeKey @{''="$root\runtime\host\native-host.json";Other='keep'}
    $native.Children = @('Unrelated')
    $id = [guid]::NewGuid().ToString('B')
    $cache = "$env:LOCALAPPDATA\Package Cache\$id\python-3.13.17-amd64.exe"
    $bundle = New-Record "$uninstallKey\$id" @{DisplayName='Python 3.13.17 (64-bit)';BundleCachePath=$cache
        BundleProviderKey='CPython-3.13';UninstallString=('"'+$cache+'"  /uninstall')}
    $provider = New-Record "$providers\CPython-3.13" @{''=$id}
    $installed = @($core,$bundle,$provider)
    $plans = @(Get-PythonPlans $installed)
    Check ($plans.Count -eq 1 -and $plans[0].Cache -eq $cache -and !$issues.Count) 'registered bundle with missing files'
    Check (@(Get-PythonPlans @($external,$other,$bundle,$provider)).Count -eq 0 -and !$issues.Count) 'external 3.13 and 3.11, same bundle'
    Check (@(Get-PythonPlans ($installed + $external)).Count -eq 0 -and $issues.Count) 'conflicting machine-wide Python blocks uninstall'
    $issues.Clear()
    # D-01: two HKCU views and one executable component, seven per-user MSIs
    # also visible in HKLM\Uninstall. Product IDs below are synthetic.
    $core32 = New-Record $core.Branch $core.Data
    $core32.View = 'Registry32'
    $mirrors = $installed + $core32
    $mockInstances = @{}
    function Get-MsiProductInstances($code) {
        if ($queryDenied) { throw 'Access denied (fixture)' }
        if ($mockInstances.ContainsKey($code)) { $mockInstances[$code] }
    }
    $component = New-Record "$userData\Components\example" @{'8765432143218765A9CBED0F21436510'="$target\python.exe"} LocalMachine
    $mirrors += $component
    $i = 0
    foreach ($part in 'Executables','Core Interpreter','Development Libraries','Documentation','Standard Library','pip Bootstrap','Tcl/Tk Support') {
        $i++
        $code = "{12345678-1234-5678-9ABC-DEF01234560$i}"
        $packed = "8765432143218765A9CBED0F214365$($i)0"
        $name = "Python 3.13.17 $part (64-bit)"
        $mockInstances[$code] = @{Code=$code; Context=2; Sid=$sid; Name=$name}
        $mirrors += New-Record "$uninstallKey\$code" @{DisplayName=$name;InstallLocation=''} LocalMachine
        $mirrors += New-Record "$userData\Products\$packed\InstallProperties" @{DisplayName=$name;InstallLocation=''} LocalMachine
    }
    $owned = @(Get-PythonPlans $mirrors)
    Check ($owned.Count -eq 1 -and $owned[0].Target -eq $target -and $owned[0].ProductCodes.Count -eq 7 -and
        !$issues.Count) 'D-01 per-user MSI mirrors yield one verified plan'
    function Check-BlockedPlan($fixtureRecords, $label) {
        $result = @(Get-PythonPlans $fixtureRecords)
        Check (!$result.Count -and $issues.Count) $label
        $issues.Clear()
    }
    $valid = $mockInstances[$code]
    $noMirrors = @($mirrors | Where-Object { $_.Scope -ne 'LocalMachine' -or $_.Branch -notlike "$uninstallKey\*" })
    $valid.Context = 4
    Check-BlockedPlan $noMirrors 'machine MSI blocked without uninstall mirrors'
    $valid.Context = 2
    $withoutMirrors = @(Get-PythonPlans $noMirrors)
    Check ($withoutMirrors.Count -eq 1 -and $withoutMirrors[0].ProductCodes.Count -eq 7 -and !$issues.Count) 'all SID products verified without uninstall mirrors'
    foreach ($context in 1,4) {
        $valid.Context = $context
        Check-BlockedPlan $mirrors "MSI context $context protected"
    }
    $valid.Context = 2
    $valid.Sid = 'S-1-5-21-1-2-3-1002'
    Check-BlockedPlan $mirrors 'another MSI owner protected'
    $valid.Sid = $sid
    $mockInstances[$code] = @($valid,@{Code=$code;Context=4;Sid='';Name=$name})
    Check-BlockedPlan $mirrors 'mixed MSI contexts blocked'
    $mockInstances[$code] = @()
    Check-BlockedPlan $mirrors 'unknown product blocked'
    $mockInstances[$code] = $valid
    $queryDenied = $true
    Check-BlockedPlan $mirrors 'MSI query failure blocks removal'
    $queryDenied = $false
    $valid.Code = $id
    Check-BlockedPlan $mirrors 'MSI returned wrong product'
    $valid.Code = $code
    $valid.Name = 'Unrelated'
    Check-BlockedPlan $mirrors 'MSI name mismatch blocked'
    $valid.Name = $name
    Check-BlockedPlan ($mirrors | Where-Object { $_ -ne $component }) 'executable component required for mirrored MSIs'
    Check-BlockedPlan ($mirrors | Where-Object { $_ -ne $mirrors[-1] }) 'missing SID product blocked'
    Check-BlockedPlan ($mirrors | Where-Object { $_ -ne $mirrors[-2] }) 'partially missing mirrors blocked'
    $mirrors[-2].Data.InstallLocation = 'C:\External'
    Check-BlockedPlan $mirrors 'mirror target outside project protected'
    $mirrors[-2].Data.InstallLocation = ''
    $otherFile = New-Record "$userData\Components\extra" @{$packed='C:\External\tcl\library.dll'} LocalMachine
    Check-BlockedPlan ($mirrors + $otherFile) 'MSI component in independent installation protected'
    Check-BlockedPlan ($noMirrors + $otherFile) 'external component protected without uninstall mirrors'
    $renamed = New-Record $mirrors[-2].Branch @{DisplayName='Unexpected';InstallLocation='C:\External'} LocalMachine
    $renamed.View = 'Registry32'
    Check-BlockedPlan ($mirrors + $renamed) 'renamed product conflict across registry views blocked'
    $userProducts = 'Software\Microsoft\Installer\Products'
    $unmatched = New-Record "$userProducts\8765432143218765A9CBED0F21436580" @{ProductName=$name}
    Check-BlockedPlan ($mirrors + $unmatched) 'unmatched HKCU Installer product blocked'
    Check-BlockedPlan ($installed + $unmatched) 'HKCU product alone cannot establish ownership'
    $userProduct = New-Record "$userProducts\$packed" @{ProductName='Unexpected'}
    Check-BlockedPlan ($mirrors + $userProduct) 'HKCU Installer product with conflicting name blocked'
    $userProduct.Data.ProductName = $name
    Check (@(Get-PythonPlans ($mirrors + $userProduct)).Count -eq 1 -and !$issues.Count) 'matching HKCU Installer product accepted'
    $unknownApp = New-Record "$uninstallKey\not-a-guid" @{DisplayName=$name} LocalMachine
    Check-BlockedPlan ($mirrors + $unknownApp) 'non-MSI HKLM app protected'
    $otherUser = New-Record $core.Branch @{''='C:\External'} 'S-1-5-21-1-2-3-1002'
    Check-BlockedPlan ($mirrors + $otherUser) 'other profile protected'
    $shared = New-Record "$providers\CPython-3.13\Dependents" @{}
    $shared.Children = @($id,'Another client')
    Check-BlockedPlan ($mirrors + $shared) 'shared bundle protected'
    $shared.Children = @($id)
    $shadow = New-Record $provider.Branch @{''=$code}
    Check-BlockedPlan ($mirrors + $shadow) 'conflicting provider blocked'
    Check-BlockedPlan ($mirrors | Where-Object { $_ -ne $provider }) 'missing provider blocked'
    $bundle32 = New-Record $bundle.Branch $bundle.Data.Clone()
    $bundle32.View = 'Registry32'
    $bundle32.Data.BundleCachePath = 'C:\Unverified.exe'
    Check-BlockedPlan ($mirrors + $bundle32) 'conflicting bundle metadata across views blocked'
    $component.Data['AnotherProduct'] = "$target\python.exe"
    Check-BlockedPlan $mirrors 'shared executable component protected'
    $component.Data.Remove('AnotherProduct')
    $mirror32 = New-Record $mirrors[-2].Branch $mirrors[-2].Data LocalMachine
    $mirror32.View = 'Registry32'
    Check (@(Get-PythonPlans ($mirrors + $shared + $mirror32)).Count -eq 1 -and !$issues.Count) 'matching registry views and self-dependent bundle accepted'
    Confirm-PythonRemoval $owned[0] @()
    Check ($issues.Count -eq 7) 'live MSI products block success even if registrations disappear'
    $issues.Clear()
    $mockInstances.Clear()
    Confirm-PythonRemoval $owned[0] @($mirror32)
    Check ($issues.Count -eq 1) 'leftover HKLM mirror blocks success'
    $issues.Clear()
    $unnamed = New-Record $mirrors[-1].Branch @{} LocalMachine
    $userProduct.Data.ProductName = 'Unexpected'
    Confirm-PythonRemoval $owned[0] @($unnamed,$otherFile,$userProduct)
    Check ($issues.Count -eq 3) 'packed product remnants detected without names or target paths'
    $issues.Clear()
    Confirm-PythonRemoval $owned[0] @($external,$other)
    Check (!$issues.Count) 'unrelated registrations preserved after MSI removal'
    $prior = $target.Replace($root,"$base\Old")
    $stale = New-Record $core.Branch @{''=$prior}
    $previous = @(Get-PythonPlans @($stale,$bundle,$provider))
    Check ($previous.Count -eq 1 -and $previous[0].Previous) 'previous missing project requires confirmation'
    $msi = New-Record "$userData\Products\fixture\InstallProperties" @{DisplayName='Python 3.13.17 Core Interpreter (64-bit)'} LocalMachine
    $null = Get-PythonPlans @($msi)
    Check ($issues.Count -gt 0) 'orphaned MSI cannot silently pass'
    $issues.Clear()
    $msi.Data.InstallLocation = 'C:\External'
    $null = Get-PythonPlans ($installed + $msi)
    Check ($issues.Count -gt 0) 'conflicting package target blocked'
    $issues.Clear()
    $exeCode = '{12345678-1234-5678-9ABC-DEF012345601}'
    $exePacked = '8765432143218765A9CBED0F21436510'
    $msi = New-Record "$userData\Products\$exePacked\InstallProperties" @{DisplayName='Python 3.13.17 Executables (64-bit)'} LocalMachine
    $mockInstances[$exeCode] = @{Code=$exeCode; Context=2; Sid=$sid; Name=$msi.Data.DisplayName}
    $component = New-Record "$userData\Components\example" @{$exePacked="$prior\python.exe"} LocalMachine
    $recovered = @(Get-PythonPlans @($msi,$component,$bundle,$provider))
    Check ($recovered.Count -eq 1 -and $recovered[0].Previous -and !$issues.Count) 'linked per-user MSI recovers missing PythonCore target'
    $component.Data[$exePacked] = 'C:\Python313\python.exe'
    Check (@(Get-PythonPlans ($installed + $msi + $component)).Count -eq 0 -and $issues.Count) 'independent MSI target protected'
    $issues.Clear()
    Confirm-PythonRemoval $plans[0] @($provider)
    Check ($issues.Count -gt 0) 'installer success cannot hide remaining provider'
    $issues.Clear()
    Check (@(Get-PythonPlans @($bundle,$provider)).Count -eq 0 -and $issues.Count) 'bundle alone never authorizes uninstall'
    $issues.Clear()
    $records = @($core,$external,$other,$path,$multi,$native)
    Check (@(Get-PythonPlans $records).Count -eq 0 -and !$issues.Count) 'orphaned PythonCore without installer'
    $startup = New-Record 'Software\Microsoft\Windows\CurrentVersion\Run' @{VideoMind=$engine;Other='keep'}
    Update-Registrations ($records + $startup) $true -StartupOnly
    Check (!$native.Data.ContainsKey('') -and !$startup.Data.ContainsKey('VideoMind') -and $startup.Data.Other -eq 'keep' -and
        $core.Data.Count -eq 3 -and $path.Data.Path.Contains('%CLIPPER_TEST_PATH%')) 'early startup removal leaves Python and PATH intact'
    Update-Registrations $records $true
    Check ($path.Data.Path -ceq ('C:\other;;'+$root+'2;C:\end;') -and $path.Types.Path -eq 'ExpandString') 'mixed raw PATH'
    Check ($multi.Data.ContainsKey('Path') -and $multi.Data.Path -eq '') 'empty PATH retained'
    Check ($multi.Data.PYTHONPATH.Count -eq 1 -and $multi.Data.PYTHONPATH[0] -eq 'C:\keep') 'multi-string retained'
    Check (!$native.Data.ContainsKey('') -and $native.Data.Other -eq 'keep' -and $native.Children.Count) 'mixed host registration'
    Check (!$core.Data.Count -and $other.Data.Count -and $external.Data.Count) 'only owned PythonCore values cleared'
    Update-Registrations $records $true
    Update-Registrations $records $false
    Check (!$issues.Count) 'idempotent rescan'
    $unknown = New-Record 'Third party' @{Command=$engine}
    Update-Registrations @($unknown) $true
    Check ($issues.Count -and $unknown.Data.Count) 'ambiguous references block completion'
    $issues.Clear()
    $deny = $true
    $path.Data.Path = $root
    Update-Registrations @($path) $true
    Check ($issues.Count -and $path.Data.Path -eq $root) 'permission failure preserved'
    $issues.Clear()

    $null = [IO.Directory]::CreateDirectory("$root\setup\.build\venv")
    $null = [IO.Directory]::CreateDirectory("$base\outside")
    [IO.File]::WriteAllText("$base\outside\global-pip.txt",'preserve')
    $null = New-Item -ItemType Junction -Path "$root\link" -Target "$base\outside"
    $identity = [ClipperTree]::Identity($root)
    $blocked = $false
    try { $null = [ClipperTree]::Walk($root,$identity,$false,$true) } catch { $blocked = $true }
    Check $blocked 'redirected installer subtree blocked'
    $null = [ClipperTree]::Walk($root,$baseId,$true)
    Check ([IO.Directory]::Exists("$root\setup")) 'wrong directory identity rejected'
    $locked = [IO.File]::Open("$root\locked.txt",'CreateNew','Write','None')
    try {
        $failures = [ClipperTree]::Walk($root,$identity,$true)
        Check (($failures -match 'locked.txt').Count -and [IO.Directory]::Exists($root)) 'locked file reported'
    } finally { $locked.Dispose() }
    $null = [ClipperTree]::Walk($root,$identity,$true)
    Check (![IO.Directory]::Exists($root) -and [IO.File]::Exists("$base\outside\global-pip.txt")) 'retry removes broken venv and junction only'
    # This executable only holds a disposable path or contends for a test mutex.
    $lockerExe = "$base\locker.exe"
    Add-Type -OutputAssembly $lockerExe -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
using System.Threading;
class Locker {
    static int Main(string[] args) {
        if (args[0] == "startup") {
            using (var gate = new Mutex(false, args[1])) return gate.WaitOne(200) ? 1 : 0;
        }
        FileStream stream = null;
        if (Directory.Exists(args[0])) Environment.CurrentDirectory = args[0];
        else stream = File.Open(args[0], FileMode.Open, FileAccess.Read, (FileShare)int.Parse(args[2]));
        using (var ready = EventWaitHandle.OpenExisting(args[1])) ready.Set();
        using (var release = EventWaitHandle.OpenExisting(args[1] + "-release")) release.WaitOne(60000);
        if (stream != null) stream.Dispose();
        return 0;
    }
}
'@
    function Start-Locker($path, $share=3, $exe=$lockerExe) {
        $name = [guid]::NewGuid().ToString()
        $ready = [Threading.EventWaitHandle]::new($false,'ManualReset',$name)
        $release = [Threading.EventWaitHandle]::new($false,'ManualReset',"$name-release")
        try {
            $child = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -WorkingDirectory $base -ArgumentList ('"'+$path+'" '+$name+' '+$share)
            $child | Add-Member NoteProperty Release $release
            if (!$ready.WaitOne(10000)) { Stop-Locker $child; throw 'Fixture did not start' }
            return $child
        } finally { $ready.Dispose() }
    }
    function Stop-Locker($child) {
        $null = $child.Release.Set()
        if (!$child.WaitForExit(5000)) { $child.Kill(); $child.WaitForExit() }
        $child.Release.Dispose()
        $child.Dispose()
    }
    function Find-Lock {
        $locks = [Collections.Generic.List[ClipperTree+Failure]]::new()
        $failures = [ClipperTree]::Walk($root,$identity,$true,$false,$locks)
        if ($locks.Count -ne 1 -or $locks[0].Operation -ne 'CreateFile') { throw "Unexpected deletion result: $failures" }
        return $locks[0]
    }

    & {
        $sid = [guid]::NewGuid().ToString()
        $gate = Enter-StartupLock
        try {
            $contender = Start-Process -FilePath $lockerExe -WindowStyle Hidden -PassThru -Wait -ArgumentList "startup Local\VideoMind-EngineStart-$sid"
            Check ($contender.ExitCode -eq 0) 'engine launch waits behind the uninstall mutex'
        } finally { $gate.ReleaseMutex(); $gate.Dispose() }
    }
    $null = [IO.Directory]::CreateDirectory("$root\runtime")
    $identity = [ClipperTree]::Identity($root)
    $child = Start-Locker "$root\runtime"
    try {
        $lock = Find-Lock
        Check ($lock.Path.EndsWith('\runtime') -and (Test-StillBlocked $lock $child)) 'subdirectory owner and incompatible delete share'
        $item = Get-CimInstance Win32_Process -Filter "ProcessId=$($child.Id)" | Select-Object ProcessId,SessionId,ExecutablePath,CreationDate
        $item.CreationDate = $item.CreationDate.AddSeconds(-1)
        $changed = $false
        try { Get-CheckedProcess $item } catch { $changed = $_.Exception.Message -match 'identity changed' }
        Check ($changed -and !$child.HasExited) 'changed creation time blocks PID reuse'
        & {
            function Read-Host { 'N' }
            Check (!(Resolve-FileLock $lock @{}) -and !$child.HasExited) 'refused graceful close preserves the application'
        }
        & {
            function Read-Host($prompt) { if ($prompt -like 'Force*') { 'N' } else { 'Y' } }
            Check (!(Resolve-FileLock $lock @{}) -and !$child.HasExited) 'graceful consent does not authorize force'
        }
        & {
            function Read-Host {
                $null = $child.Release.Set()
                $null = $child.WaitForExit(3000)
                'Y'
            }
            Check ((Resolve-FileLock $lock @{}) -and $child.ExitCode -eq 0) 'exit during prompt is not force-stopped'
        }
    } finally { Stop-Locker $child }
    $file = "$root\shared.dat"
    [IO.File]::WriteAllText($file,'fixture')
    $child = Start-Locker $file
    try {
        $reader = Start-Locker $file 7
        try {
            $lock = Find-Lock
            $owners = $lock.Inspect($root,$identity)
            Check ($owners -contains $child.Id -and $owners -contains $reader.Id) 'multiple owners identified on the same file'
            & {
                function Read-Host { throw 'Ambiguous handles must not authorize a stop' }
                Check (!(Resolve-FileLock $lock @{}) -and !$reader.HasExited) 'compatible reader is not blamed'
                $unknown = [pscustomobject]@{Path=$file;DeleteBlocked=$true}
                $unknown | Add-Member ScriptMethod Inspect { ,([int[]]@()) }
                Check (!(Resolve-FileLock $unknown @{})) 'unavailable owner list requires manual resolution'
            }
            $null = $child.Release.Set()
            $null = $child.WaitForExit(3000)
            Check (!(Test-StillBlocked $lock $reader)) 'manual unlock leaves only a compatible reader'
            $null = [ClipperTree]::Walk($root,$identity,$true)
            Check (![IO.Directory]::Exists($root) -and !$reader.HasExited) 'delete-sharing reader survives successful removal'
        } finally { Stop-Locker $reader }
    } finally { Stop-Locker $child }
    $null = [IO.Directory]::CreateDirectory($root)
    $identity = [ClipperTree]::Identity($root)
    $child = Start-Locker $root
    try {
        $lock = Find-Lock
        Check ($lock.Path.EndsWith($root) -and (Test-StillBlocked $lock $child)) 'project root lock detected'
        & {
            function Invoke-CimMethod { throw 'Access denied fixture' }
            function Read-Host { throw 'Cannot prompt for an unverifiable process' }
            Check (!(Resolve-FileLock $lock @{}) -and !$child.HasExited) 'process access denied fails closed'
        }
        & {
            # Simulate the shell using only the fixture process and no desktop windows.
            $shell = [ClipperTree]::ShellPid()
            $state = @{restored=$false;requested=$false}
            function Get-CimInstance { @{Name='explorer.exe';ExecutablePath="$env:SystemRoot\explorer.exe";ProcessId=$shell} }
            function Get-CheckedProcess { [Diagnostics.Process]::GetProcessById($child.Id) }
            function Test-StillBlocked { $true }
            function Read-Host($prompt) {
                if ($prompt -like 'Restart Windows Explorer*') { $state.requested=$true; return 'Y' }
                throw 'Force prompt interrupted'
            }
            function Restore-Explorer { $state.restored=$true }
            $fake = [pscustomobject]@{Path=$root;DeleteBlocked=$true}
            $fake | Add-Member ScriptMethod Inspect { ,([int[]]@($shell)) }
            try { Resolve-FileLock $fake @{} } catch { if ($_.Exception.Message -ne 'Force prompt interrupted') { throw } }
            Check ($state.requested -and $state.restored -and !$child.HasExited) 'Explorer recovery runs even when close fails'
        }
        & {
            function Read-Host($prompt) {
                if (!$prompt.Contains("PID $($child.Id) ")) { throw 'Unexpected target' }
                'Y'
            }
            Check ((Resolve-FileLock $lock @{}) -and $child.HasExited) 'separate force authorization stops the isolated blocker'
        }
    } finally { Stop-Locker $child }
    $null = [ClipperTree]::Walk($root,$identity,$true)

    # Use the real batch file, supervisor, worker and helper, with only OS integrations replaced.
    $mocks = @'
function Get-RegistryRecords { }
function Update-LogonTask($clean) { if ($clean) { $script:startupRemoved = $true } }
function Stop-ProjectProcesses {
    if (!$script:startupRemoved) { throw 'Unexpected process stop before startup removal' }
    $contender = [Threading.Mutex]::OpenExisting("Local\VideoMind-EngineStart-$sid")
    try { if ($contender.WaitOne(0)) { throw 'Engine could restart during cleanup' } }
    finally { $contender.Dispose() }
}
function Invoke-PythonRemoval { throw 'Unexpected real installer' }
function Set-RegistryEntry { throw 'Unexpected registry write' }
'@
    $env:TEMP = $base
    $env:TMP = $base
    $reportDir = "$base\ClipperPlus-Uninstall"
    $nested = "$root\setup\nested"
    $sibling = $root + '2'
    $alias = "$base\alias"
    $special = "$base\%USERNAME% !USERNAME! ^ " + [IO.Path]::GetFileName($root)
    foreach ($fixtureRoot in $root,$special) {
        $null = [IO.Directory]::CreateDirectory("$fixtureRoot\setup\nested")
        Copy-Item -LiteralPath "$repo\uninstall.bat" -Destination $fixtureRoot
        foreach ($file in 'uninstall.ps1','uninstall-registry.ps1','uninstall-python.ps1','uninstall-files.cs') {
            Copy-Item -LiteralPath "$repo\setup\$file" -Destination "$fixtureRoot\setup"
        }
    }
    $null = [IO.Directory]::CreateDirectory($sibling)
    $null = New-Item -ItemType Junction -Path $alias -Target $root
    $batch = "$root\uninstall.bat"
    $relativeBatch = '..\' + [IO.Path]::GetFileName($root) + '\uninstall.bat'
    $locationCommand = 'Set-Location -LiteralPath $env:SystemRoot'
    $expectedCommand = "& '" + $batch.Replace("'","''").Replace([string][char]0x2019,([string][char]0x2019) * 2) + "' --from-terminal"
    $cases = @(
        @{Label='Explorer-equivalent from project root'; Cwd=$root; Path='.\uninstall.bat'; Args=@()}
        @{Label='external terminal without argument'; Cwd=$base; Path=$batch; Args=@()}
        @{Label='project root with argument'; Cwd=$root; Path=$batch; Args=@('--from-terminal')}
        @{Label='nested directory via relative paths'; Cwd="$root\setup\..\setup\nested\"; Path='..\..\uninstall.bat'; Args=@('--from-terminal')}
        @{Label='case-insensitive path and trailing separator'; Cwd=($root.ToUpperInvariant() + '\'); Path=$batch; Args=@('--from-terminal')}
        @{Label='junction alias to project subdirectory'; Cwd="$alias\setup\nested"; Path=$batch; Args=@('--from-terminal')}
        @{Label='incorrect argument'; Cwd=$base; Path=$batch; Args=@('--terminal')}
        @{Label='extra argument'; Cwd=$base; Path=$batch; Args=@('--from-terminal','extra')}
    )
    foreach ($case in $cases) {
        Push-Location -LiteralPath $case.Cwd
        try {
            $launchArgs = $case.Args
            $output = 'N' | & $case.Path @launchArgs
            Check ($LASTEXITCODE -eq 1 -and $output -cmatch '\[BLOCKED\]' -and
                $output -ccontains $locationCommand -and $output -ccontains $expectedCommand -and
                !($output -match 'Continue\?')) $case.Label
            $plainCommand = $output | Where-Object { $_ -ceq $expectedCommand }
        } finally { Pop-Location }
    }
    $output = 'N' | & $ps -NoProfile -ExecutionPolicy Bypass -File "$root\setup\uninstall.ps1"
    Check ($LASTEXITCODE -eq 1 -and $output -cmatch '\[BLOCKED\]') 'direct PowerShell entry point blocks'
    $output = 'N' | & $ps -NoProfile -ExecutionPolicy Bypass -File "$root\setup\uninstall.ps1" -FromTerminal
    Check ($LASTEXITCODE -eq 1 -and $output -cmatch '\[BLOCKED\]') 'direct PowerShell entry point with only the switch blocks'
    $output = 'N' | & $ps -NoProfile -ExecutionPolicy Bypass -File "$root\setup\uninstall.ps1" -Worker ([guid]::NewGuid())
    Check ($LASTEXITCODE -eq 1 -and !($output -match 'Continue\?')) 'worker requires existing supervisor events'

    $env:CLIPPER_TEST_LAUNCHER = "$special\uninstall.bat"
    try {
        $specialOutput = 'N' | & $env:ComSpec /d /v:on /c '"!CLIPPER_TEST_LAUNCHER!"'
        $specialCommand = $specialOutput | Where-Object { $_ -like '& {*' }
        Check ($LASTEXITCODE -eq 1 -and $specialOutput -cmatch '\[BLOCKED\]' -and
            $specialOutput -ccontains $locationCommand -and @($specialCommand).Count -eq 1) 'instructions for percent, bang and caret in path'
        $output = 'N' | & $env:ComSpec /d /v:on /c '"!CLIPPER_TEST_LAUNCHER!" --from-terminal ""'
        Check ($LASTEXITCODE -eq 1 -and $output -cmatch '\[BLOCKED\]') 'explicit empty extra argument blocks'
    } finally { Remove-Item Env:CLIPPER_TEST_LAUNCHER }
    Check (![IO.Directory]::Exists($reportDir) -and [IO.File]::Exists($batch) -and
        [IO.File]::Exists("$special\uninstall.bat") -and [IO.Directory]::Exists($nested)) 'blocked launches leave both installations and report directory untouched'

    Push-Location -LiteralPath $sibling
    try {
        $output = 'N' | & $relativeBatch --from-terminal
        Check ($LASTEXITCODE -eq 0 -and $output -cmatch 'permanently removed' -and
            $output -ccontains 'Cancelled.') 'external PowerShell from similarly named sibling with relative launcher'
        $env:CLIPPER_TEST_LAUNCHER = $relativeBatch
        $output = 'N' | & $env:ComSpec /d /v:on /c '"!CLIPPER_TEST_LAUNCHER!" --from-terminal'
        Check ($LASTEXITCODE -eq 0 -and $output -ccontains 'Cancelled.') 'external CMD with required argument'
    } finally {
        Remove-Item Env:CLIPPER_TEST_LAUNCHER -ErrorAction SilentlyContinue
        Pop-Location
    }
    foreach ($command in $plainCommand,$specialCommand) {
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("$locationCommand`n$command`n" + 'exit $LASTEXITCODE'))
        $output = 'N' | & $ps -NoProfile -EncodedCommand $encoded
        Check ($LASTEXITCODE -eq 0 -and $output -ccontains 'Cancelled.') 'copied instructions reach the confirmation prompt'
    }
    Check (@(Get-ChildItem -LiteralPath $reportDir).Count -eq 0) 'cancelling the worker leaves no uninstall log or helper'
    $null = [ClipperTree]::Walk($root,[ClipperTree]::Identity($root),$true)

    foreach ($mode in 'empty','complete','host','locked','denied') {
        $null = [IO.Directory]::CreateDirectory("$root\setup")
        Copy-Item -LiteralPath "$repo\uninstall.bat" -Destination $root
        foreach ($file in 'uninstall-registry.ps1','uninstall-python.ps1','uninstall-files.cs') {
            Copy-Item -LiteralPath "$repo\setup\$file" -Destination "$root\setup"
        }
        if ($mode -eq 'complete') {
            foreach ($resource in '.git\config','setup\.tools\downloads\python-3.13.17-amd64.exe','setup\.build\venv\pyvenv.cfg',
                    'setup\.build\venv\Lib\site-packages\pip\__init__.py','runtime\models\model.bin','runtime\tools\deno\deno.exe') {
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName("$root\$resource"))
                [IO.File]::WriteAllText("$root\$resource",'fixture')
            }
            [IO.File]::SetAttributes("$root\.git\config",'ReadOnly')
        }
        if ($mode -eq 'denied') { $mocks += "`nfunction Get-RegistryRecords { Add-Issue 'Access denied fixture' }" }
        $code = [IO.File]::ReadAllText("$repo\setup\uninstall.ps1")
        $marker = 'if ($MyInvocation.InvocationName'
        if (!$code.Contains($marker)) { throw 'Missing mock insertion point' }
        $code = $code.Replace($marker,$mocks+[Environment]::NewLine+$marker)
        $code = $code.Replace('Local\VideoMind-EngineStart-',('Local\ClipperTest-' + [guid]::NewGuid()))
        [IO.File]::WriteAllText("$root\setup\uninstall.ps1",$code)
        if ($mode -eq 'host') {
            $hostDir = "$root\runtime\host\videomind-host"
            $null = [IO.Directory]::CreateDirectory($hostDir)
            Copy-Item -LiteralPath $lockerExe -Destination "$hostDir\videomind-host.exe"
            $child = Start-Locker $root 3 "$hostDir\videomind-host.exe"
        }
        if ($mode -eq 'locked') { $lock = [IO.File]::Open("$root\busy.dat",'CreateNew','Write','None') }
        try {
            'Y' | & "$root\uninstall.bat" --from-terminal
            $exitCode = $LASTEXITCODE
            if ($mode -eq 'host') { Check $child.HasExited 'helper automatically stops a verified host' }
        } finally {
            if ($mode -eq 'locked') { $lock.Dispose() }
            if ($mode -eq 'host') { Stop-Locker $child }
        }
        $audit = Get-ChildItem -LiteralPath "$base\ClipperPlus-Uninstall" -Filter '*.log' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        $log = [IO.File]::ReadAllText($audit.FullName)
        if ($mode -eq 'denied') {
            Check ($exitCode -ne 0 -and [IO.File]::Exists("$root\uninstall.bat") -and $log -notmatch '\[OK\]') 'failed audit retains launcher and returns error'
        } elseif ($mode -eq 'locked') {
            $helper = [IO.Path]::ChangeExtension($audit.FullName,'ps1')
            Check ($exitCode -ne 0 -and [IO.File]::Exists($helper) -and $log -match 'CreateFile .*busy.dat \(32\)' -and
                $log -match "powershell.exe PID $PID " -and $log -match 'Associated Handles' -and $log -match '\[RESUME\]' -and $log -notmatch '\[OK\]') 'helper reports persistent lock and survives'
            $lock = [IO.File]::Open("$root\busy.dat",'Open','Write','None')
            try {
                @('Y') * 5 | & $ps -NoProfile -ExecutionPolicy Bypass -File $helper
                Check ($LASTEXITCODE -eq 1 -and [IO.File]::ReadAllText($audit.FullName) -match 'RETRY 6.*busy.dat') 'manual retry is bounded'
            } finally { $lock.Dispose() }
            [IO.Directory]::Move($root,"$base\original")
            $null = [IO.Directory]::CreateDirectory($root)
            [IO.File]::WriteAllText("$root\keep.txt",'unrelated')
            & $ps -NoProfile -ExecutionPolicy Bypass -File $helper
            Check ($LASTEXITCODE -eq 1 -and [IO.File]::Exists("$root\keep.txt")) 'resume refuses a replacement root'
            [IO.Directory]::Move($root,"$base\replacement")
            [IO.Directory]::Move("$base\original",$root)
            & $ps -NoProfile -ExecutionPolicy Bypass -File $helper
            Check ($LASTEXITCODE -eq 0 -and ![IO.File]::Exists($helper) -and ![IO.Directory]::Exists($root)) 'preserved helper retries after unlock'
        } else {
            Check ($exitCode -eq 0 -and ![IO.Directory]::Exists($root)) "$mode installation self-deletion"
            Check ($log -match '\[OK\]' -and ![IO.File]::Exists([IO.Path]::ChangeExtension($audit.FullName,'ps1'))) "$mode report survives helper"
        }
    }
    Write-Host "$passed checks passed on $($PSVersionTable.PSVersion)"
} finally {
    $env:TEMP = $originalTemp
    $env:TMP = $originalTmp
    [ClipperTree]::Walk($base,$baseId,$true) | Write-Warning
}
