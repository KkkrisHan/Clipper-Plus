$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
$coreKey = 'Software\Python\PythonCore'
$providers = 'Software\Classes\Installer\Dependencies'
$nativeKey = 'Software\Google\Chrome\NativeMessagingHosts\com.videomind.host'
$machineEnv = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
$userData = "Software\Microsoft\Windows\CurrentVersion\Installer\UserData\$sid"

function Get-RegistryBranch($base, $scope, $prefix, $branch, $depth, $pythonProducts = @()) {
    $path = $prefix + $branch
    try {
        $key = $base.OpenSubKey($path)
        if (!$key) { return }
        try {
            $data = @{}
            $types = @{}
            $children = $key.GetSubKeyNames()
            foreach ($name in $key.GetValueNames()) {
                if (Test-Reference $name) { Add-Issue "Unknown value name ownership: $($key.Name) value '$name'" }
                $type = $key.GetValueKind($name)
                if ($type -in 'String','ExpandString','MultiString') {
                    $types[$name] = $type
                    $data[$name] = $key.GetValue($name,$null,'DoNotExpandEnvironmentNames')
                }
            }
            if ($branch -like "$userData\Components\*" -and
                !(($data.Values -join ';') -match '\\pythonw?\.exe($|;)|\\setup\\\.tools\\python-')) {
                # Retain contradictory file paths even when they point outside .tools.
                $linked = $false
                foreach ($id in $data.Keys) {
                    if ($id -in $pythonProducts -and $data[$id] -match '^[a-z]:|^\\\\') { $linked = $true; break }
                }
                if (!$linked) { return }
            }
            [pscustomobject]@{
                Scope=$scope; Hive=$base.Name; View=$base.View; Path=$path; Branch=$branch
                Label="$($base.Name)\$path [$($base.View)]"; Data=$data; Types=$types
                Children=$children
            }
        } finally { $key.Dispose() }
        if ($depth -gt 0) {
            foreach ($child in $children) {
                Get-RegistryBranch $base $scope $prefix "$branch\$child" ($depth - 1) $pythonProducts
            }
        }
    } catch { Add-Issue "Cannot inspect $($base.Name)\$path [$($base.View)] - $($_.Exception.Message)" }
}

function Get-RegistryRecords($removedProducts = @()) {
    # Inspect HKCR through both backing stores so a shadowed machine key is also visible.
    $branches = @{
        $coreKey=6; $uninstallKey=1; $providers=2
        'Software\Google\Chrome\NativeMessagingHosts'=1
        'Software\Microsoft\Edge\NativeMessagingHosts'=1
        'Software\Microsoft\Windows\CurrentVersion\Run'=0
        'Software\Microsoft\Windows\CurrentVersion\RunOnce'=0
        'Software\Microsoft\Windows\CurrentVersion\App Paths'=1
        'Software\Classes\Applications\videomind-host.exe'=4
        'Software\Classes\videomind'=4
        'Software\Classes\clipperplus'=4
        'Software\Clipper Plus'=4
        'Software\VideoMind'=4
    }
    foreach ($view in 'Registry64','Registry32') {
        foreach ($hive in 'CurrentUser','LocalMachine','Users') {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive,$view)
            try {
                $scopes = @($hive)
                if ($hive -eq 'Users') {
                    $scopes = @($base.GetSubKeyNames() | Where-Object { $_ -match '^S-1-(5-21|12-1)-[\d-]+$' -and $_ -ne $sid })
                }
                foreach ($scope in $scopes) {
                    $prefix = if ($hive -eq 'Users') { "$scope\" } else { '' }
                    foreach ($branch in $branches.Keys) {
                        Get-RegistryBranch $base $scope $prefix $branch $branches[$branch]
                    }
                    if ($view -eq 'Registry64') {
                        if ($hive -eq 'LocalMachine') {
                            Get-RegistryBranch $base $scope '' $machineEnv 0
                            $products = @(Get-RegistryBranch $base $scope '' "$userData\Products" 2)
                            $products
                            $pythonProducts = @(foreach ($p in $products) {
                                if ($p.Data.DisplayName -like 'Python 3.*' -and $p.Branch -like '*\InstallProperties') {
                                    $p.Branch.Split('\')[-2]
                                }
                            })
                            # After removal the product name may be gone while a
                            # component still points to a file outside the project.
                            Get-RegistryBranch $base $scope '' "$userData\Components" 1 ($pythonProducts + $removedProducts)
                        } else {
                            Get-RegistryBranch $base $scope $prefix 'Environment' 0
                            Get-RegistryBranch $base $scope $prefix 'Software\Microsoft\Installer\Products' 2
                        }
                    }
                }
            } finally { $base.Dispose() }
        }
    }
}

function Test-Reference([string]$text) {
    if (!$text) { return $false }
    return [Environment]::ExpandEnvironmentVariables($text).Replace('/','\') -match $rootPattern
}

function Set-RegistryEntry($record, $name, $replacement, $prune) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($record.Scope,$record.View)
    try {
        $key = $base.OpenSubKey($record.Path,$true)
        if (!$key) { return }
        try {
            $old = $key.GetValue($name,$null,'DoNotExpandEnvironmentNames')
            if ($null -eq $old) { return }
            if ($key.GetValueKind($name) -ne $record.Types[$name] -or
                (@($old) -join [char]0) -cne (@($record.Data[$name]) -join [char]0)) {
                throw 'Registration changed since inspection. Retry.'
            }
            if ($null -eq $replacement) { $key.DeleteValue($name,$false) }
            else { $key.SetValue($name,$replacement,$record.Types[$name]) }
            $empty = !$key.ValueCount -and !$key.SubKeyCount
        } finally { $key.Dispose() }
        if ($prune -and $empty) { $base.DeleteSubKey($record.Path,$false) }
    } finally { $base.Dispose() }
}

function Update-Registrations($records, [bool]$clean, [switch]$StartupOnly) {
    $seen = @{}
    foreach ($r in $records) {
        if ($StartupOnly -and $r.Branch -notmatch '\\(NativeMessagingHosts\\[^\\]+|Run|RunOnce)$') { continue }
        $isCore = $r.Branch.StartsWith("$coreKey\",'OrdinalIgnoreCase')
        $environment = $r.Branch -in 'Environment',$machineEnv
        $isHost = $r.Branch -eq $nativeKey
        if (Test-Reference $r.Branch) { Add-Issue "Unknown key ownership: $($r.Label)" }
        foreach ($name in @($r.Data.Keys)) {
            $value = $r.Data[$name]
            $multi = $r.Types[$name] -eq 'MultiString'
            $label = "$($r.Label) value '$name'"
            $text = @($value) -join ';'
            if (!(Test-Reference $text) -and $text -notmatch '[\\/]\.{1,2}[\\/]') { continue }
            $entries = if ($multi) { $value } else { [string]$value -split ';(?=(?:[^"]*"[^"]*")*[^"]*$)' }
            $owned = 0
            $kept = @(
                foreach ($item in $entries) {
                    if (Test-InRoot $item) { $owned++ } else { $item }
                }
            )
            if (!$owned -and !(Test-Reference $text)) { continue }
            $dedup = "$($r.Hive)\$($r.Path)|$name|$(@($value) -join [char]0)"
            if ($StartupOnly) { $dedup += "|$($r.View)" }
            if ($seen[$dedup]) { continue }
            $seen[$dedup] = $true
            Write-Audit "[FOUND] $label"
            $pathEntry = $environment -and $name -in 'Path','PYTHONPATH'
            $variable = $environment -and $name -in 'CLIPPER_PLUS_PROJECT_ROOT','VIDEOMIND_CONFIG'
            $hostEntry = $isHost -and !$name -and (Resolve-LocalPath $value) -eq "$root\runtime\host\native-host.json"
            $pythonEntry = $isCore -and $r.Scope -eq 'CurrentUser' -and (
                ($r.Branch -match '\\InstallPath$' -and $name -in '','ExecutablePath','WindowedExecutablePath') -or
                ($r.Branch -match '\\(PythonPath|Help\\[^\\]+|Idle)$' -and !$name))
            $startup = $r.Branch -match '\\Run(Once)?$' -and $name -in 'VideoMind','Clipper Plus' -and
                (Test-EngineCommand $value)
            if ($r.Scope -notin 'CurrentUser','LocalMachine' -or
                ($r.Scope -eq 'LocalMachine' -and !$pathEntry) -or
                (!$startup -and (!$owned -or !($pathEntry -or $variable -or $hostEntry -or $pythonEntry)))) {
                Add-Issue "Ambiguous or other-user registration preserved: $label"
                continue
            }
            if (!$clean) { Add-Issue "Registration remains: $label"; continue }
            $replacement = $null
            if (!$startup -and ($kept.Count -or $pathEntry)) {
                if ($multi) { $replacement = [string[]]$kept }
                else { $replacement = $kept -join ';' }
            }
            try {
                Set-RegistryEntry $r $name $replacement ($isHost -or $isCore)
                Write-Audit "[CLEAN] Removed project reference from $label"
            } catch { Add-Issue "Cannot update $label - $($_.Exception.Message)" }
        }
    }
}
