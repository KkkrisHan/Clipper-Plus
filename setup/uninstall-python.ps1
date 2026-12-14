function Get-MsiProductInstances($code, $packed) {
    if (!('ClipperMsi' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public class ClipperMsi {
    public string Code, Sid, Name;
    public uint Context;
    [DllImport("msi.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int MsiEnumProductsExW(string product, string user, uint contexts, uint index,
        StringBuilder code, out uint context, StringBuilder sid, ref uint size);
    [DllImport("msi.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int MsiGetProductInfoExW(string product, string user, uint context,
        string property, StringBuilder value, ref uint size);

    public static List<ClipperMsi> Instances(string product) {
        var results = new List<ClipperMsi>();
        // NULL SID includes this user and the machine. Everyone requires admin.
        // Finish enumeration on the same thread, failing on all unexpected statuses.
        for (uint index = 0; ; index++) {
            var code = new StringBuilder(39);
            var sid = new StringBuilder(256);
            uint context, size = (uint)sid.Capacity;
            int status = MsiEnumProductsExW(product, null, 1|2|4, index, code, out context, sid, ref size);
            if (status == 259) break; // ERROR_NO_MORE_ITEMS
            if (status != 0) throw new Win32Exception(status);
            results.Add(new ClipperMsi { Code=code.ToString(), Context=context, Sid=sid.ToString() });
        }
        if (results.Count == 1) {
            // InstalledProductName requires an installed product, not just an advertisement.
            var name = new StringBuilder(512);
            uint size = (uint)name.Capacity;
            int status = MsiGetProductInfoExW(product, null, results[0].Context, "InstalledProductName", name, ref size);
            if (status != 0) throw new Win32Exception(status);
            results[0].Name = name.ToString();
        }
        return results;
    }
}
'@
    }
    $instances = [ClipperMsi]::Instances($code)
    if ($instances.Count -eq 1 -and $instances[0].Context -eq 2) {
        # NULL SID does not see other accounts. Check only this ProductCode in
        # Installer\UserData, including unloaded profiles, without reading their values.
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64')
        try {
            $owners = $base.OpenSubKey($userData.Substring(0,$userData.LastIndexOf('\')))
            try {
                foreach ($owner in $owners.GetSubKeyNames()) {
                    if ($owner -eq $sid) { continue }
                    $other = $owners.OpenSubKey("$owner\Products\$packed")
                    if ($other) { $other.Dispose(); throw "Shared MSI product $code" }
                }
            } finally { if ($owners) { $owners.Dispose() } }
        } finally { $base.Dispose() }
    }
    $instances
}

function Get-VerifiedPythonProducts($records, $version, $target, $bundle) {
    # UserData is the anchor. A missing Uninstall mirror must never skip MSI checks.
    $products = @{}
    $names = @{}
    foreach ($record in $records) {
        if ($record.Branch -notlike "$userData\Products\*\InstallProperties") { continue }
        $name = $record.Data.DisplayName
        if ($name -notlike "Python $version *") { continue }
        $packed = $record.Branch.Split('\')[-2]
        if ($record.Scope -ne 'LocalMachine' -or $packed -notmatch '^[a-f0-9]{32}$' -or
            $packed -eq ('0' * 32) -or $products[$packed] -or $name -in $names.Values -or
            $name -notlike "Python $version * (64-bit)") {
            throw "Conflicting MSI product at $($record.Label)"
        }
        # MSI stores each byte of the little-endian GUID with reversed hex digits.
        $hex = $packed -replace '(.)(.)','$2$1'
        [byte[]]$bytes = for ($i=0; $i -lt 32; $i+=2) {
            [Convert]::ToByte($hex.Substring($i,2),16)
        }
        $code = [guid]::new($bytes).ToString('B').ToUpperInvariant()
        $instances = @(Get-MsiProductInstances $code $packed)
        if ($instances.Count -ne 1 -or $instances[0].Code -ne $code -or $instances[0].Context -ne 2 -or
            $instances[0].Sid -ne $sid -or $instances[0].Name -ne $name) {
            throw "Unverified Python MSI product or installation context for $code"
        }
        $products[$packed] = $code
        $names[$code] = $name
    }
    # Reconcile every view by identity, including a renamed or damaged registration.
    $mirrors = @{}
    foreach ($record in $records) {
        $data = $record.Data
        if ($record.Branch -like "$uninstallKey\*") {
            if ($record.Branch -eq $bundle.Branch) {
                if ($record.Scope -ne 'CurrentUser' -or $data.BundleProviderKey -ne $bundle.Data.BundleProviderKey) {
                    throw "Conflicting bundle at $($record.Label)"
                }
                continue
            }
            $code = $record.Branch.Split('\')[-1]
            $name = $data.DisplayName
            $validScope = $record.Scope -in 'CurrentUser','LocalMachine'
            if ($names[$code]) { $mirrors[$code] = $true }
        } elseif ($record.Branch -match '^Software\\Microsoft\\Installer\\Products\\([^\\]+)$') {
            $code = $products[$Matches[1]]
            $name = $data.ProductName
            $validScope = $record.Scope -eq 'CurrentUser'
        } elseif ($record.Branch -like "$userData\Products\*\InstallProperties") {
            $code = $products[$record.Branch.Split('\')[-2]]
            $name = $data.DisplayName
            $validScope = $record.Scope -eq 'LocalMachine'
        } else { continue }
        if (!$code -or !$names[$code]) {
            if ($data.DisplayName -like "Python $version *" -or $data.ProductName -like "Python $version *" -or
                ($data.ProductCode -and $names[$data.ProductCode])) {
                throw "Missing per-user MSI evidence for $($record.Label)"
            }
            continue
        }
        if (!$validScope -or $name -ne $names[$code] -or
            ($data.ProductName -and $data.ProductName -ne $name) -or
            ($data.DisplayName -and $data.DisplayName -ne $name) -or
            ($data.ProductCode -and $data.ProductCode -ne $code) -or
            ($data.Publisher -and $data.Publisher -ne 'Python Software Foundation') -or
            ($data.InstallLocation -and (Resolve-LocalPath $data.InstallLocation) -ne $target)) {
            throw "Conflicting Python package at $($record.Label)"
        }
    }
    if ($mirrors.Count -and $mirrors.Count -ne $products.Count) { throw "Incomplete Python MSI registrations at $target" }
    $linked = $false
    foreach ($record in $records) {
        if ($record.Branch -notlike "$userData\Components\*") { continue }
        foreach ($packed in $record.Data.Keys) {
            $code = $products[$packed]
            if (!$code) {
                if ("$($record.Data[$packed])".StartsWith("$target\",'OrdinalIgnoreCase')) {
                    throw "Unidentified product component at $($record.Label)"
                }
                continue
            }
            if ($record.Scope -ne 'LocalMachine' -or $record.Data.Count -ne 1) {
                throw "Shared or conflicting Python MSI component at $($record.Label)"
            }
            $path = Resolve-LocalPath $record.Data[$packed]
            if (!$path -or !$path.StartsWith("$target\",'OrdinalIgnoreCase')) {
                throw "Conflicting Python MSI component for $code at $($record.Label)"
            }
            if ($names[$code] -eq "Python $version Executables (64-bit)" -and
                $path -eq "$target\python.exe") { $linked = $true }
        }
    }
    if ($products.Count -and !$linked) { throw "Missing executable MSI component for $target" }
    return $products
}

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
            Sort-Object Scope,Branch,{$_.Data.DisplayName},{$_.Data.BundleCachePath},{$_.Data.UninstallString} -Unique)
        $msi = @($related | Where-Object {
            ($_.Scope -eq 'CurrentUser' -or $_.Branch -like "$userData\Products\*") -and ($_.Data.DisplayName -like "Python $version *" -or
                $_.Data.ProductName -like "Python $version *" -or $_.Branch -eq "$providers\$provider")
        })
        if (!$matching.Count -and !$msi.Count -and !$old) { continue }
        $conflict = @($cores | Where-Object {
            $_.Branch -like "*\$tag\InstallPath" -and ($_.Scope -ne 'CurrentUser' -or
                (Resolve-LocalPath $_.Data['']) -ne $target)
        })
        $wrongLocation = $false
        foreach ($package in $msi) {
            if ($package.Data.InstallLocation -and (Resolve-LocalPath $package.Data.InstallLocation) -ne $target) {
                Add-Issue "Contradictory Python package target at $($package.Label)"
                $wrongLocation = $true
            }
        }
        $bundle = $matching | Select-Object -First 1
        if ($conflict.Count -or $wrongLocation -or $matching.Count -ne 1 -or $bundle.Scope -ne 'CurrentUser' -or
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
        $links = @($records | Where-Object { $_.Branch -eq "$providers\$provider" })
        $badLink = @($links | Where-Object { $_.Scope -ne 'CurrentUser' -or $_.Data[''] -ne $id })
        $shared = @($records | Where-Object {
            $_.Branch -eq "$providers\$provider\Dependents" -and @($_.Children | Where-Object { $_ -ne $id }).Count
        })
        if ($id -notmatch '^\{[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}\}$' -or !$links.Count -or $badLink.Count -or $shared.Count -or
            $cache -ne "$env:LOCALAPPDATA\Package Cache\$id\$filename" -or
            $bundle.Data.UninstallString -notmatch ('^"' + [regex]::Escape($cache) + '"\s+/uninstall\s*$')) {
            Add-Issue "Unverified or shared Python bundle for $target at $($bundle.Label)"
            continue
        }
        if ($seen[$id]) { continue }
        # HKLM\Uninstall can mirror per-user MSIs. Require positive proof for
        # each product, independently of the registry view in which it appears.
        try { $products = Get-VerifiedPythonProducts $records $version $target $bundle }
        catch {
            Add-Issue "Cannot verify Python packages at $target - $($_.Exception.Message)"
            continue
        }
        $seen[$id] = $project
        [pscustomobject]@{ Target=$target; Previous=$old; Id=$id; Version=$version; Provider=$provider
            Cache=$cache; Download="$root\setup\.tools\downloads\$filename"; Branch=$bundle.Branch
            Products=$products; ProductCodes=@($products.Values | Sort-Object) }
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
    foreach ($packed in $plan.Products.Keys) {
        $code = $plan.Products[$packed]
        if (@(Get-MsiProductInstances $code $packed).Count) { Add-Issue "Python MSI product remains: $code" }
    }
    foreach ($r in $records) {
        if ($r.Branch -like "$uninstallKey\*" -and $r.Branch.Split('\')[-1] -in $plan.ProductCodes) {
            Add-Issue "Python installer left MSI registration $($r.Label)"
            continue
        }
        if ($r.Scope -ne 'CurrentUser' -and $r.Branch -notlike "$userData\*") { continue }
        if ($r.Branch -like "$userData\Products\*" -or $r.Branch -like 'Software\Microsoft\Installer\Products\*') {
            $packed = ($r.Branch -split '\\Products\\',2)[1].Split('\')[0]
            if ($plan.Products[$packed]) {
                Add-Issue "Python installer left MSI product registration $($r.Label)"
                continue
            }
        }
        if ($r.Branch -like "$userData\Components\*") {
            foreach ($packed in $r.Data.Keys) {
                if ($plan.Products[$packed]) { Add-Issue "Python installer left MSI component $($r.Label)" }
            }
        }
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
