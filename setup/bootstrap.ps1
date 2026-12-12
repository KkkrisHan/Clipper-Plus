param([Parameter(ValueFromRemainingArguments = $true)][string[]]$SetupArgs)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Component = 'PowerShell'
$Setup = $PSScriptRoot
$Project = Split-Path -Parent $Setup
$Tools = Join-Path $Setup '.tools'
$PythonVersion = '3.13.17'
$PythonSha256 = '5da012101ba2e17113a9a1cd901e9ce1441086f2b7ecb5de06ec94163899a190'
$FfmpegVersion = '9.1'
$FfmpegSha256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
$MinimumVcRuntimeVersion = [version]'14.44.35211.0'
$VcRuntimeUrl = 'https://aka.ms/vc14/vc_redist.x64.exe'

function Get-VcRuntimeVersion {
    $runtime = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    if ($runtime.Installed -ne 1 -or $runtime.Version -notmatch '([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)') { return $null }
    return [version]$Matches[1]
}

function Ensure-VcRuntime([string]$DownloadDirectory) {
    $installed = Get-VcRuntimeVersion
    if ($installed -and $installed -ge $MinimumVcRuntimeVersion) {
        Write-Host "[OK] Microsoft Visual C++ Redistributable x64 $installed"
        return
    }

    $installer = Join-Path $DownloadDirectory 'vc_redist.x64.exe'
    $partial = "$installer.partial"
    try {
        Write-Host '[INSTALL] Downloading the official Microsoft Visual C++ Redistributable x64'
        Invoke-WebRequest -Uri $VcRuntimeUrl -OutFile $partial -UseBasicParsing
        if (-not (Test-Path -LiteralPath $partial -PathType Leaf) -or (Get-Item -LiteralPath $partial).Length -lt 1000000) {
            throw 'The Visual C++ Redistributable download is missing or too small.'
        }
        $signature = Get-AuthenticodeSignature -LiteralPath $partial
        if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
                $signature.SignerCertificate.Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)') {
            throw 'The Visual C++ Redistributable signature is invalid or is not from Microsoft Corporation.'
        }
        Move-Item -LiteralPath $partial -Destination $installer -Force
    } finally {
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue }
    }

    Write-Host '[INSTALL] Requesting administrator approval to install the Microsoft runtime'
    try {
        $process = Start-Process -FilePath $installer -ArgumentList '/install /quiet /norestart' -Verb RunAs -Wait -PassThru
    } catch {
        throw "Could not start the Microsoft runtime installer or UAC approval was declined: $($_.Exception.Message)"
    }
    if ($process.ExitCode -notin @(0, 1638, 1641, 3010)) {
        throw "The Microsoft Visual C++ Redistributable installer exited with code $($process.ExitCode)."
    }
    $installed = Get-VcRuntimeVersion
    if (-not $installed -or $installed -lt $MinimumVcRuntimeVersion) {
        throw 'The Microsoft Visual C++ Redistributable installation could not be verified.'
    }
    Write-Host "[OK] Microsoft Visual C++ Redistributable x64 $installed"
    if ($process.ExitCode -in @(1641, 3010)) {
        Write-Warning 'Windows reports that a restart is required to finish the runtime update. Setup will continue; restart Windows later.'
    }
}

function Test-Python([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $ErrorActionPreference = 'Continue' # Native probes report status through LASTEXITCODE.
    try {
        & $Path -c 'import sys; sys.exit(0 if (3,11) <= sys.version_info[:2] < (3,14) and sys.maxsize > 2**32 else 1)' 2>$null
        if ($LASTEXITCODE -ne 0) { return $false }
        & $Path -m pip --version *> $null
        if ($LASTEXITCODE -ne 0) { return $false }
        $probe = Join-Path $Tools ('venv-check-' + [guid]::NewGuid().ToString('N'))
        & $Path -m venv $probe *> $null
        if ($LASTEXITCODE -ne 0) { return $false }
        & (Join-Path $probe 'Scripts\python.exe') -m pip --version *> $null
        return $LASTEXITCODE -eq 0
    } catch { return $false }
    finally { if ($probe -and (Test-Path -LiteralPath $probe)) { Remove-Item -LiteralPath $probe -Recurse -Force -ErrorAction SilentlyContinue } }
}

function Get-UsablePython {
    $candidates = @((Join-Path $Tools "python-$PythonVersion\python.exe"))
    $command = Get-Command python.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { $candidates += $command.Source }
    $launcher = Get-Command py.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($launcher) {
        $installations = & { $ErrorActionPreference = 'Continue'; & $launcher.Source -0p 2>$null }
        foreach ($line in $installations) {
            if ($line -match '([A-Za-z]:\\.*?python(?:\.exe)?)\s*$') { $candidates += $Matches[1] }
        }
    }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (Test-Python $candidate) { return $candidate }
    }
    return $null
}

function Get-VerifiedDownload([string]$Uri, [string]$Path, [string]$Sha256) {
    $partial = "$Path.partial"
    Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
    try {
        Invoke-WebRequest -Uri $Uri -OutFile $partial -UseBasicParsing
        if (-not (Test-Path -LiteralPath $partial) -or (Get-Item -LiteralPath $partial).Length -lt 1000000) {
            throw 'The downloaded file is missing or too small.'
        }
        $actual = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $Sha256) { throw "SHA-256 mismatch (expected $Sha256, got $actual)." }
        Move-Item -LiteralPath $partial -Destination $Path -Force
    } catch {
        Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
        throw
    }
}

function Test-Executable([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $ErrorActionPreference = 'Continue' # Native probes report status through LASTEXITCODE.
    try {
        & $Path -version *> $null
        return $LASTEXITCODE -eq 0
    } catch { return $false }
}

function Add-UserAndProcessPath([string]$Directory) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    if (-not $key) { $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment') }
    try {
        $userPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $pathKind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    } finally { $key.Dispose() }
    $entries = @($userPath -split ';' | Where-Object { $_ })
    if (-not ($entries | Where-Object { $_.TrimEnd('\\') -ieq $Directory.TrimEnd('\\') })) {
        $userPath = (@($entries) + $Directory) -join ';'
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try { $key.SetValue('Path', $userPath, $pathKind) } finally { $key.Dispose() }
    }
    $processEntries = @($env:Path -split ';' | Where-Object { $_ })
    if (-not ($processEntries | Where-Object { $_.TrimEnd('\\') -ieq $Directory.TrimEnd('\\') })) {
        $env:Path = $Directory + ';' + $env:Path
    }
}

try {
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1) {
        throw "Windows PowerShell 5.1 is required; found $($PSVersionTable.PSVersion)."
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Clipper Plus requires 64-bit Windows for its Python and FFmpeg dependencies.' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    New-Item -ItemType Directory -Path $Tools -Force | Out-Null
    $downloadDir = Join-Path $Tools 'downloads'
    New-Item -ItemType Directory -Path $downloadDir -Force | Out-Null

    $Component = 'Microsoft Visual C++ Redistributable'
    Ensure-VcRuntime $downloadDir

    $Component = 'Python'
    Write-Host "[CHECK] Python 3.11-3.13, pip and venv"
    $python = Get-UsablePython
    if (-not $python) {
        $python = Join-Path $Tools "python-$PythonVersion\python.exe"
        $installer = Join-Path $downloadDir "python-$PythonVersion-amd64.exe"
        if (-not (Test-Path -LiteralPath $installer) -or (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $PythonSha256) {
            Write-Host "[INSTALL] Downloading Python $PythonVersion from python.org"
            Get-VerifiedDownload "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-amd64.exe" $installer $PythonSha256
        }
        $pythonRoot = Split-Path -Parent $python
        New-Item -ItemType Directory -Path $pythonRoot -Force | Out-Null
        $install = Start-Process -FilePath $installer -ArgumentList @('/quiet', 'InstallAllUsers=0', "TargetDir=`"$pythonRoot`"", 'PrependPath=0', 'Include_pip=1', 'Include_launcher=0', 'Include_test=0') -Wait -PassThru
        if ($install.ExitCode -ne 0) { throw "Python installer exited with code $($install.ExitCode)." }
        if (-not (Test-Python $python)) { throw 'Python installed, but Python, pip or venv did not pass verification.' }
    }
    $pythonVersion = & $python --version
    if ($LASTEXITCODE -ne 0) { throw 'The selected Python interpreter stopped working.' }
    Write-Host "[OK] $pythonVersion ($python)"

    $Component = 'FFmpeg and FFprobe'
    Write-Host '[CHECK] FFmpeg and FFprobe'
    $ffmpeg = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    $ffprobe = Get-Command ffprobe.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not ($ffmpeg -and $ffprobe -and (Test-Executable $ffmpeg.Source) -and (Test-Executable $ffprobe.Source))) {
        $ffmpegRoot = Join-Path $Tools "ffmpeg-$FfmpegVersion"
        $ffmpegBin = Join-Path $ffmpegRoot 'bin'
        if (-not ((Test-Executable (Join-Path $ffmpegBin 'ffmpeg.exe')) -and (Test-Executable (Join-Path $ffmpegBin 'ffprobe.exe')))) {
            if (Test-Path -LiteralPath $ffmpegRoot) { throw "Existing $ffmpegRoot is incomplete; it was left unchanged." }
            $archive = Join-Path $downloadDir "ffmpeg-$FfmpegVersion-essentials_build.zip"
            if (-not (Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $FfmpegSha256) {
                Write-Host "[INSTALL] Downloading FFmpeg $FfmpegVersion Essentials ZIP from Gyan's verified GitHub release"
                Get-VerifiedDownload "https://github.com/GyanD/codexffmpeg/releases/download/$FfmpegVersion/ffmpeg-$FfmpegVersion-essentials_build.zip" $archive $FfmpegSha256
            }
            $extract = Join-Path $Tools ('ffmpeg-extract-' + [guid]::NewGuid().ToString('N'))
            try {
                Expand-Archive -LiteralPath $archive -DestinationPath $extract
                $ffmpegExe = Get-ChildItem -LiteralPath $extract -Filter ffmpeg.exe -Recurse -File | Select-Object -First 1
                if (-not $ffmpegExe) { throw 'The ZIP did not contain ffmpeg.exe.' }
                $sourceRoot = $ffmpegExe.Directory.Parent.FullName
                $candidateBin = Join-Path $sourceRoot 'bin'
                if (-not ((Test-Executable (Join-Path $candidateBin 'ffmpeg.exe')) -and (Test-Executable (Join-Path $candidateBin 'ffprobe.exe')))) {
                    throw 'The downloaded package did not contain runnable ffmpeg.exe and ffprobe.exe.'
                }
                Move-Item -LiteralPath $sourceRoot -Destination $ffmpegRoot
                Remove-Item -LiteralPath $archive -Force
            } finally {
                if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue }
            }
        }
        if (-not ((Test-Executable (Join-Path $ffmpegBin 'ffmpeg.exe')) -and (Test-Executable (Join-Path $ffmpegBin 'ffprobe.exe')))) {
            throw 'FFmpeg installation verification failed.'
        }
        Add-UserAndProcessPath $ffmpegBin
        $ffmpeg = [pscustomobject]@{ Source = (Join-Path $ffmpegBin 'ffmpeg.exe') }
        $ffprobe = [pscustomobject]@{ Source = (Join-Path $ffmpegBin 'ffprobe.exe') }
    }
    Write-Host "[OK] $(& $ffmpeg.Source -version | Select-Object -First 1) ($($ffmpeg.Source))"
    Write-Host "[OK] $(& $ffprobe.Source -version | Select-Object -First 1) ($($ffprobe.Source))"

    $Component = 'pywin32'
    Write-Host '[CHECK] pywin32 in the Python interpreter that runs Setup'
    # Expected absence is a status, not a traceback on PowerShell 5.1's error stream.
    $probe = @'
import importlib.util, sys
if importlib.util.find_spec('win32api') is None:
    sys.exit(10 if sys.prefix == sys.base_prefix else 11)
import win32api, win32con, win32event, win32file, win32job, win32pipe, win32security, win32timezone
'@
    & $python -c $probe
    $probeExit = $LASTEXITCODE
    if ($probeExit -in @(10, 11)) {
        Write-Host "[INSTALL] Installing pywin32==311 for $python"
        $pipArgs = @('-m', 'pip', 'install', 'pywin32==311')
        if ($probeExit -eq 10) { $pipArgs += '--user' }
        & $python @pipArgs
        if ($LASTEXITCODE -ne 0) { throw "pip install pywin32==311 exited with code $LASTEXITCODE." }
        & $python -c $probe
        $probeExit = $LASTEXITCODE
    }
    if ($probeExit -ne 0) { throw "pywin32 verification failed in $python (exit $probeExit). Repair this Python installation and retry." }
    $packageInfo = & $python -m pip show pywin32
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify the installed pywin32 version and location.' }
    $pywin32Version = ($packageInfo | Select-String '^Version:').ToString().Substring(8).Trim()
    $pywin32Location = ($packageInfo | Select-String '^Location:').ToString().Substring(9).Trim()
    Write-Host "[OK] pywin32 $pywin32Version ($pywin32Location)"

    $Component = 'Setup'
    Write-Host '[SETUP] Starting the existing Clipper Plus Setup flow'
    Push-Location $Project
    try {
        $setupMode = if ($SetupArgs -contains '--archive-oversized-cache') { '--archive-oversized-cache' } else { '--install' }
        $setupOptions = @($SetupArgs | Where-Object { $_ -ne '--archive-oversized-cache' })
        & $python (Join-Path $Setup 'main.py') $setupMode @setupOptions
        $setupExit = $LASTEXITCODE
    } finally { Pop-Location }
    if ($setupExit -ne 0) { throw "Existing Setup exited with code $setupExit." }
} catch {
    Write-Host "[ERROR] $Component failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
