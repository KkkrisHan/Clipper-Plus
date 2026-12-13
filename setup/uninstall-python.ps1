function Get-PackageTargets($records) {
    # MSI component value names are the packed product IDs used by UserData\Products.
    $products = @{}
    foreach ($r in $records) {
        if ($r.Branch -like "$userData\Products\*\InstallProperties" -and
            $r.Data.DisplayName -match '^Python (3\.\d+)\.\d+ Executables \(64-bit\)$') {
            $products[$r.Branch.Split('\')[-2]] = $Matches[1]
        }
    }
    foreach ($r in $records) {
        if ($r.Branch -notlike "$userData\Components\*") { continue }
        foreach ($name in $r.Data.Keys) {
            $tag = $products[$name]
            $exe = Resolve-LocalPath $r.Data[$name]
            if (!$tag -or $exe -notmatch '\\python\.exe$') { continue }
            [pscustomobject]@{ Scope='CurrentUser'; Branch="$coreKey\$tag\InstallPath"; Label=$r.Label
                Data=@{''=[IO.Path]::GetDirectoryName($exe); ExecutablePath=$exe} }
        }
    }
}

function Get-PythonPlans($records) {
    $cores = @($records | Where-Object { $_.Branch -like "$coreKey\*\InstallPath" })
    $cores += @(Get-PackageTargets $records)
    $apps = @($records | Where-Object { $_.Branch -like "$uninstallKey\*" })
    $bundles = @($apps | Where-Object { $_.Data.BundleProviderKey -match '^CPython-3\.\d+$' })
    $related = @($records | Where-Object {
        $_.Branch.StartsWith("$providers\",'OrdinalIgnoreCase') -or
        $_.Branch -match '\\(Uninstall|Installer\\Products|InstallProperties)\\?' -or
        $_.Branch -like "$userData\*"
    })
    $seen = @{}
    foreach ($c in $cores) {
        $target = Resolve-LocalPath $c.Data['']
        if (!$target -and $c.Data.ExecutablePath) {
            $exe = Resolve-LocalPath $c.Data.ExecutablePath
            if ($exe) { $target = [IO.Path]::GetDirectoryName($exe) }
        }
        if ($target -notmatch '^(.+)\\setup\\\.tools\\python-((3\.\d+)\.\d+)$') {
            if ($target -and !(Test-InRoot $target)) { Write-Audit "[KEEP] External Python at $target" }
            continue
        }
        $project = $Matches[1]
        $version = $Matches[2]
        $tag = $Matches[3]
        $old = !$project.Equals($root,'OrdinalIgnoreCase')
        if ($old -and (Test-Path -LiteralPath $project)) { Write-Audit "[KEEP] Separate project $target"; continue }
        if ($c.Scope -ne 'CurrentUser' -or $c.Branch -ne "$coreKey\$tag\InstallPath") {
            Add-Issue "Cannot establish per-user Python ownership: $($c.Label) -> $target"
            continue
        }
        $provider = "CPython-$tag"
        $matching = @($bundles | Where-Object { $_.Data.BundleProviderKey -eq $provider } |
            Sort-Object Scope,Branch -Unique)
        $msi = @($related | Where-Object {
            ($_.Scope -eq 'CurrentUser' -or $_.Branch -like "$userData\Products\*") -and ($_.Data.DisplayName -like "Python $version *" -or
                $_.Data.ProductName -like "Python $version *" -or $_.Branch -eq "$providers\$provider")
        })
        if (!$matching.Count -and !$msi.Count -and !$old) { continue }
        $conflict = @($cores | Where-Object {
            $_.Branch -like "*\$tag\InstallPath" -and ($_.Scope -eq 'LocalMachine' -or
                ($_.Scope -eq 'CurrentUser' -and (Resolve-LocalPath $_.Data['']) -ne $target))
        })
        $machinePackages = @($apps | Where-Object {
            $_.Scope -eq 'LocalMachine' -and $_.Data.DisplayName -like "Python $version *"
        })
        foreach ($package in $msi) {
            if ($package.Data.InstallLocation -and (Resolve-LocalPath $package.Data.InstallLocation) -ne $target) {
                Add-Issue "Contradictory Python package target at $($package.Label)"
            }
        }
        $bundle = $matching | Select-Object -First 1
        if ($conflict.Count -or $machinePackages.Count -or $matching.Count -ne 1 -or $bundle.Scope -ne 'CurrentUser' -or
            $bundle.Data.DisplayName -ne "Python $version (64-bit)" -or
            (Resolve-LocalPath $c.Data['']) -ne $target -or
            ($c.Data.ExecutablePath -and (Resolve-LocalPath $c.Data.ExecutablePath) -ne "$target\python.exe") -or
            ($c.Data.WindowedExecutablePath -and (Resolve-LocalPath $c.Data.WindowedExecutablePath) -ne "$target\pythonw.exe")) {
            Add-Issue "Missing or conflicting Python installer state at $target ($($c.Label)). Repair through Windows Installed apps."
            continue
        }
        $id = $bundle.Branch.Split('\')[-1]
        $cache = Resolve-LocalPath $bundle.Data.BundleCachePath
        $filename = "python-$version-amd64.exe"
        $links = @($records | Where-Object {
            $_.Scope -eq 'CurrentUser' -and $_.Branch -eq "$providers\$provider" -and $_.Data[''] -eq $id
        })
        $shared = @($records | Where-Object {
            $_.Branch -eq "$providers\$provider\Dependents" -and @($_.Children | Where-Object { $_ -ne $id }).Count
        })
        if ($id -notmatch '^\{[a-f0-9-]{36}\}$' -or !$links.Count -or $shared.Count -or
            $cache -ne "$env:LOCALAPPDATA\Package Cache\$id\$filename" -or
            $bundle.Data.UninstallString -notmatch ('^"' + [regex]::Escape($cache) + '"\s+/uninstall\s*$')) {
            Add-Issue "Unverified or shared Python bundle for $target at $($bundle.Label)"
            continue
        }
        if ($seen[$id]) { continue }
        $seen[$id] = $project
        [pscustomobject]@{ Target=$target; Previous=$old; Id=$id; Version=$version; Provider=$provider
            Cache=$cache; Download="$root\setup\.tools\downloads\$filename"; Branch=$bundle.Branch }
    }
    foreach ($b in $bundles) {
        if ($seen[$b.Branch.Split('\')[-1]] -or $b.Scope -ne 'CurrentUser') { continue }
        $tag = $b.Data.BundleProviderKey.Substring(8)
        $known = @($cores | Where-Object { $_.Scope -in 'CurrentUser','LocalMachine' -and $_.Branch -like "*\$tag\InstallPath" })
        if (!$known.Count -and $b.Data.DisplayName -like 'Python 3.13.17 *') {
            Add-Issue "Orphaned Python bundle without a proven install target: $($b.Label). Inspect Installed apps."
        } else { Write-Audit "[KEEP] Unrelated installer $($b.Label)" }
    }
    foreach ($r in $related) {
        if (($r.Scope -eq 'CurrentUser' -or $r.Branch -like "$userData\Products\*") -and
            ($r.Data.DisplayName -like 'Python 3.13.17 *' -or $r.Data.ProductName -like 'Python 3.13.17 *') -and
            !($cores | Where-Object { $_.Scope -in 'CurrentUser','LocalMachine' -and $_.Branch -like '*\3.13\InstallPath' }) -and
            !($bundles | Where-Object { $_.Data.BundleProviderKey -eq 'CPython-3.13' })) {
            Add-Issue "Orphaned Python package without an install target: $($r.Label)"
        }
        foreach ($v in $r.Data.Values) {
            if ("$v" -match '([a-z]:\\[^"]+?)\\setup\\\.tools\\(downloads(?:\\python-[\d.]+-amd64\.exe)?|python-[\d.]+)(\\|$)') {
                $prior = $Matches[1]
                if ($prior -ne $root -and !(Test-Path -LiteralPath $prior)) {
                    Write-Audit "[FOUND] Prior installer reference $prior at $($r.Label)"
                    if ($prior -notin $seen.Values) { Add-Issue "Source alone cannot establish ownership: $($r.Label)" }
                }
            }
        }
    }
}

function Test-PythonInstaller($plan, $installer) {
    if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { return $false }
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)CN=Python Software Foundation(,|$)') {
        return $false
    }
    # Burn caches the signed engine without attached payloads. Match the .wixburn GUID in both forms.
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($installer))
    try {
        $reader.BaseStream.Position = 60
        $pe = $reader.ReadUInt32()
        $reader.BaseStream.Position = $pe
        if ($reader.ReadUInt32() -ne 0x4550) { return $false }
        $reader.BaseStream.Position = $pe + 6
        $count = $reader.ReadUInt16()
        $reader.BaseStream.Position = $pe + 20
        $section = $pe + 24 + $reader.ReadUInt16()
        for ($i=0; $i -lt $count; $i++) {
            $offset = $section + 40*$i
            $reader.BaseStream.Position = $offset
            if ([Text.Encoding]::ASCII.GetString($reader.ReadBytes(8)) -cne '.wixburn') { continue }
            $reader.BaseStream.Position = $offset + 20
            $reader.BaseStream.Position = $reader.ReadUInt32() + 8
            return [guid]::new($reader.ReadBytes(16)) -eq [guid]$plan.Id
        }
        return $false
    } finally { $reader.Dispose() }
}

function Invoke-PythonRemoval($plan) {
    # A signed installer may traverse links. Reject redirected install locations before invoking it.
    $directory = [IO.DirectoryInfo]::new($plan.Target)
    while ($directory.Parent) {
        if ((Test-Path -LiteralPath $directory.FullName) -and
            ([IO.File]::GetAttributes($directory.FullName) -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Redirected Python directory $($directory.FullName)"
        }
        $directory = $directory.Parent
    }
    if (Test-Path -LiteralPath $plan.Target) {
        $null = [ClipperTree]::Walk($plan.Target,[ClipperTree]::Identity($plan.Target),$false,$true)
    }
    $installer = $plan.Cache
    if (!(Test-PythonInstaller $plan $installer)) {
        $installer = $plan.Download
        if (!(Test-PythonInstaller $plan $installer)) {
            throw "Missing or unverified Python installer at $($plan.Cache) and $installer. Restore the matching official installer."
        }
    }
    Write-Audit "[CLEAN] Running verified Python uninstaller $installer for $($plan.Target)"
    try {
        $process = Start-Process -FilePath $installer -ArgumentList '/uninstall /quiet /norestart' -Wait -PassThru
        if ($process.ExitCode -ne 0) { throw "Python uninstall exited $($process.ExitCode) for $($plan.Target). Check for a pending restart." }
    } catch { Add-Issue "Python installer failed at $installer - $($_.Exception.Message)" }
}

function Confirm-PythonRemoval($plan, $records) {
    foreach ($r in $records) {
        if ($r.Scope -ne 'CurrentUser' -and $r.Branch -notlike "$userData\*") { continue }
        if ($r.Branch -eq $plan.Branch -or $r.Branch -eq "$providers\$($plan.Provider)" -or
            $r.Children -contains $plan.Id -or $r.Data.DisplayName -like "Python $($plan.Version) *" -or
            $r.Data.ProductName -like "Python $($plan.Version) *" -or
            (($r.Branch -like "$userData\*" -or $r.Branch -like "$coreKey\*\InstallPath") -and
                ($r.Data.Values -join ';') -match ([regex]::Escape($plan.Target) + '(\\|;|$)'))) {
            Add-Issue "Python installer left registration $($r.Label)"
        }
    }
    foreach ($exe in 'python.exe','pythonw.exe') {
        if (Test-Path -LiteralPath "$($plan.Target)\$exe") { Add-Issue "Python installer left $($plan.Target)\$exe" }
    }
}
