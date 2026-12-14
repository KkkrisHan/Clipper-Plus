# Uninstall Clipper Plus on Windows

[← README](../README.md) · **English** · [简体中文](UNINSTALL.zh-CN.md)

> [!WARNING]
> Confirming removal deletes the **entire project directory**, including `.git`, uncommitted work, history, models and unrelated files. Export notes and extension settings first and keep backups outside this folder. Remove Clipper Plus separately in your browser’s extension manager.

## Launch the uninstaller

Open a terminal with its working directory outside the Clipper Plus folder and all its subfolders. Run the installed copy of `uninstall.bat` with `--from-terminal`. In PowerShell, for example, replace the sample path with your installation path.

```powershell
Set-Location -LiteralPath $env:SystemRoot
& 'D:\Apps\Clipper Plus\uninstall.bat' --from-terminal
```

Double-clicking `uninstall.bat` in File Explorer is intentionally unsupported. It opens an instruction window with the two commands for your exact installation path. Close Explorer windows and other applications using Clipper Plus, then copy both commands into PowerShell. This avoids directory handles that Explorer and CMD can hold open during removal. Check the installation path and enter **Y** only if you want to proceed.

If the installation path contains a percent sign, Windows can expand parts of the path before the batch file opens. In that case, use **Copy as path** on the batch file in Explorer, close that Explorer window, and paste the path when this PowerShell snippet prompts for it.

```powershell
Set-Location -LiteralPath $env:SystemRoot
& {
    $previous = $env:CLIPPERPLUS_UNINSTALL_BATCH
    try {
        $env:CLIPPERPLUS_UNINSTALL_BATCH = (Read-Host 'Paste the full path to uninstall.bat').Trim('"')
        cmd.exe /d /v:on /c '"!CLIPPERPLUS_UNINSTALL_BATCH!" --from-terminal'
    } finally {
        $env:CLIPPERPLUS_UNINSTALL_BATCH = $previous
    }
}
```

If files remain locked, the helper reports the affected paths and offers a retry after you close the applications holding them. If you stop or retries run out, use the `[RESUME]` command in the audit log to retry final deletion.

## Workflow and files

- `uninstall.bat` locates the installed Windows PowerShell 5.1 entry point. The entry point checks the original directory and explicit flag before changing directory or starting the supervisor workflow. Exit code 0 means cancellation or verified success. Exit code 1 means the launch was blocked or removal was incomplete.
- `setup/uninstall.ps1` verifies the root, asks for confirmation, inventories the tree, checks process and task ownership, coordinates removal and rescans Windows. The supervisor waits for the worker and the temporary helper. Only the helper reports success after verifying directory removal and deleting its script.
- `setup/uninstall-files.cs` runs through the .NET Framework compiler included with Windows PowerShell. It pins ancestor directories, checks the volume and file identity, opens links without following them and deletes by handle. The generated helper contains the same code, a fixed target, the expected directory identity and the worker ID and start time. It accepts no target argument.
- `setup/uninstall-registry.ps1` discovers and verifies Windows registrations. It checks the previous value and type before editing, preserves mixed keys and removes empty owned leaf keys.
- `setup/uninstall-python.ps1` correlates PythonCore, installer bundles, package providers and per-user MSI data. It checks the Python Software Foundation signature and compares the [WiX Burn bundle GUID](https://github.com/wixtoolset/wix3/blob/develop/src/tools/wix/BurnCommon.cs) with the registration. It uses [Python's supported uninstall option](https://docs.python.org/3.13/using/windows.html#installing-without-ui) and checks files and registrations after the process exits.
- `setup/tests/uninstall.tests.ps1` contains the standalone tests. `README.md` and `README.zh-CN.md` describe launch, scope and recovery. This report is `setup/UNINSTALL.md`.

The report for each run lives under `%TEMP%\ClipperPlus-Uninstall\`. Unresolved ownership, permission failures or failed verification prevent the final directory deletion. Earlier successful changes are not rolled back. If deletion has begun and a file stays locked, some files may already be gone. The log lists remaining errors and the surviving helper for retry.

## File locks and recovery

After confirmation and the ownership audit, the supervisor takes the same per-user, per-session startup mutex as Setup, Native Host and the logon launcher. It holds that mutex across the worker and deletion helper. The worker removes and verifies the owned host registration, Run entries and logon task before stopping project processes. A standalone retry takes the mutex itself. Avoid launching the executables directly or rerunning Setup during removal.

For error 32 the log names the failing API and path. The helper rechecks the protected path and probes [delete access](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew) with all sharing allowed. This distinguishes a denied delete request from a conflict with the stricter sharing used to pin the tree. On supported filesystems, [POSIX disposition](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntddk/ns-ntddk-_file_disposition_information_ex) lets compatible readers finish without keeping the name in the directory.

[Restart Manager](https://learn.microsoft.com/en-us/windows/win32/api/restartmanager/nf-restartmanager-rmgetlist) rejects registered directory paths. The helper instead queries a metadata handle with NtQueryInformationFile for both files and directories. Microsoft reserves [FileProcessIdsUsingFileInformation](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/wdm/ne-wdm-_file_information_class) for system use. Results depend on Windows and the filesystem, can change and do not include each handle's share flags. An empty list never proves the path is free.

- Verified project processes stop automatically. Other applications qualify for a close request only when delete access still fails and a single owner is reported. The helper checks the process handle, start time, path, account, session, critical status and protection level. It never closes another process's handles.
- Save work first. A graceful close and a forced stop require separate confirmations. For the desktop shell, the first prompt explicitly offers an Explorer restart. The helper checks that the shell returns, starting Explorer if necessary. Separate Explorer windows can be closed manually.
- With several possible owners, unknown ownership, access restrictions or declined consent, close the relevant applications or tabs yourself. Move terminals outside the project. In Resource Monitor, search **CPU > Associated Handles** for the affected path. Choose **Y** to retry or **N** to stop. After at most six passes the helper exits with an error if the directory remains.
- Use the exact **[RESUME]** command from the log under the same Windows account. The helper rechecks the directory identity and retries only final deletion. Successful removal deletes the helper and retains the log.

## Windows coverage

The scan covers both registry views for relevant software keys in HKCU, HKLM and other loaded user profiles under HKU. It reads the HKCU and HKLM backing keys for HKCR to avoid editing a merged registration twice. Shared environment and current-user Windows Installer data are inspected once.

| Registration | Handling |
| --- | --- |
| `Environment` and `SYSTEM\CurrentControlSet\Control\Session Manager\Environment` | Preserve raw string types and unrelated PATH and PYTHONPATH entries. Inspect CLIPPER_PLUS_PROJECT_ROOT and VIDEOMIND_CONFIG. Setup persists only the user FFmpeg PATH entry. |
| `Software\Google\Chrome\NativeMessagingHosts\com.videomind.host` | Remove the default value only for this project's runtime host manifest. Inspect Chrome and Edge host branches for additional references. |
| `Software\Microsoft\Windows\CurrentVersion` | Inspect Run, RunOnce, App Paths and Uninstall. Only recognized engine startup commands qualify for direct startup removal. |
| `Software\Python\PythonCore` | Inspect version subkeys and paths including InstallPath, ExecutablePath, WindowedExecutablePath, PythonPath, Help and Idle. Remove only recognized project path values from orphaned current-user registrations. |
| `Software\Classes\Installer\Dependencies`, `Software\Microsoft\Installer\Products`, HKLM Installer\UserData under the current SID | Inspect provider links, dependents, product properties, source records and relevant component paths. Never edit MSI or Burn bookkeeping directly. |
| `Software\Classes` and product keys | Audit Applications\videomind-host.exe, videomind, clipperplus, Software\Clipper Plus and Software\VideoMind. Ambiguous references block completion. |
| Task Scheduler | Match the VideoMind task for the current SID, its account and logon trigger, the exact venv interpreter and the startup or legacy server command. |

This is a targeted scan of installation and integration locations. It excludes unloaded profiles, arbitrary third-party keys, browser profiles and unrelated scheduled tasks. Other-user registrations are report-only. No machine-wide Python uninstall is authorized. The directory must be a local drive path with no redirected ancestors. Reopen terminals or sign out and back in to refresh inherited environment variables.

## Dependencies and data boundaries

The tree includes project Python, virtual environments, pip and all local packages, the editable engine, pywin32, PyInstaller and its host, yt-dlp and EJS, faster-whisper, CTranslate2, PyAV, optional diarization packages and models, FFmpeg, FFprobe, Deno, downloads, caches, configuration, originals, history and Git data. Setup does not install Node.js. Any extension dependencies inside the directory are removed with it.

System Python, external tools, global and user-site packages including shared pywin32, VC++ redistributables, legacy VideoMind migration sources, external model caches, browser data, Obsidian vaults and exported notes outside the project remain untouched. The project directory itself is disposable only after explicit confirmation. Back up any unrelated files inside it first.

## Separate Bootstrap issue

The reported Python 3.13.17 failure occurs when a previous installation remains registered after its directory disappears. The official installer can enter maintenance mode, return zero and deploy nothing at the new target. Bootstrap already probes the intended interpreter afterward. Its installation behavior was left unchanged. This uninstaller requests separate confirmation for a missing previous copy with matching per-user installation and bundle evidence. A source path, product version or name alone cannot authorize removal. Ambiguous installer records require review through Windows Installed apps.

## Verification

**Verdict** — Ready for testing on a disposable Windows machine. The real Python installer has not been run in uninstall mode on this development PC.

| Check | Result |
| --- | --- |
| Windows PowerShell 5.1.26100.10248 | 124 checks passed, including all 105 existing uninstall checks. Fixtures used a disposable HKCU key, mock records, isolated lock holders and temporary projects on another drive. Windows shell activation verified that the blocked prompt stayed open. Explorer restart used a stand-in. |
| Python unittest discovery | 284 passed outside the sandbox after sandboxed Windows pipe failures. |
| Extension Vitest and TypeScript | 429 tests in 32 files passed. Type checking passed. |
| Builds | CLI, API, Chromium, Firefox and Safari passed. Webpack reported bundle-size warnings. |
| Live read-only check | Detected the current host, logon task and both engine processes. No Python removal was selected. The signed cached installer matched its registered ID and rejected a different ID. |

Real directory removal and process termination ran only on disposable fixtures. Live Explorer restart, task deletion and the official Python uninstall still require a disposable Windows test. Install with no external Python, uninstall, verify the log and reinstall into a similarly named second folder. Repeat after deleting the first Python directory while retaining registration state. Also repeat with an independent same-version Python and check its interpreter, packages and PATH afterward.
