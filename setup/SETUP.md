# Setup · Execution flow

[← README](../README.md) · **English** · [简体中文](SETUP.zh-CN.md)

From launching `start_engine.bat` until the background engine is ready, Setup follows the sequence below. Components that pass their checks are reused directly and are downloaded, installed or repaired only when necessary. The following describes the default installation flow.

`start_engine.bat` → `bootstrap.ps1` → `main.py` → `Engine READY`

---

## 01 · Bootstrap

[bootstrap.ps1](bootstrap.ps1)

### 1. Startup and initialization

The batch file starts Windows PowerShell 5.1 and forwards the startup arguments. Bootstrap checks the PowerShell version and 64-bit Windows environment, enables TLS 1.2, and creates `setup/.tools/downloads/`.

### 2. Visual C++ Runtime

Check whether Microsoft Visual C++ Redistributable x64 meets the minimum version `14.44.35211.0`.

- **Requirements met**: Reuse the existing runtime.
- **Missing or outdated**: Download the installer, verify Microsoft's digital signature, request administrator approval, install the runtime and check its version again.

### 3. Python

Search for Python in the project, on PATH, and among the interpreters registered with the Python launcher, in that order. Verify that it is 64-bit Python 3.11–3.13 and that pip and a temporary virtual environment work correctly.

If no usable interpreter is found, download Python 3.13.17, verify its SHA-256 checksum, and install it in `setup/.tools/python-3.13.17/` without adding it to PATH. Verify the installation again.

### 4. FFmpeg / FFprobe

Check whether both executables can run. If the system versions are unavailable, reuse the project-local copy if possible; otherwise verify and extract the FFmpeg 9.1 Essentials ZIP.

When using the project-local copy, add its `bin/` directory to the current process and current user's PATH. If an existing project-local directory is incomplete, leave it unchanged and stop.

### 5. pywin32

Check whether the Python interpreter running Setup can import the required Windows interface modules. If the package is missing, install `pywin32==311`; a base interpreter uses the user-level package directory, while a virtual environment uses its own package directory.

After verification, display the pywin32 version and installation location, then launch Python Setup in `--install` mode.

---

## 02 · Determine the installation configuration

[main.py](main.py) · [environment.py](environment.py)

<a id="diagnostics"></a>

### 6. System checks

Check Windows, Python, FFmpeg, FFprobe, whether the project directory exists and is writable, and whether at least 3 GiB of disk space is available. Stop if a mandatory requirement is not met.

The separate `--check` mode only checks the system, virtual environment, dependencies and Deno, without performing the installation steps below. The default startup flow does not enter this mode. See [Troubleshooting](../docs/TROUBLESHOOTING.md#setup-stops-before-the-model-menu) for the diagnostic commands.

<a id="update-and-repair"></a>

### 7. Detect the installation state and read the configuration

Determine the installation state from Runtime, existing configuration, the virtual environment and dependency health. Before updating, back up notes, settings and project data, update the source and browser build together, and reload the extension. To repair or update the local engine, run `.\setup\start_engine.bat` from the project root and confirm the current ID and installation or repair when prompted.

| State | Meaning |
| --- | --- |
| `Fresh Installation` | New installation |
| `Existing Installation` | Existing installation |
| `Partial Installation` | Incomplete installation |
| `Upgrade / Repair` | Upgrade or repair required |
| `Broken Installation` | Damaged configuration |

Read the existing configuration and preserve reusable settings. If it is damaged, ask whether to back it up and recover using the default configuration; recovery is declined by default. The backup is actually created before the new configuration is written.

<a id="extension-id"></a>

### 8. Confirm the extension ID

Open `chrome://extensions` or `edge://extensions`, find the **Clipper Plus** extension card, and copy the displayed **ID**.

<p align="center">
  <img src="../assets/extension-id.png" alt="Clipper Plus extension ID example" width="520">
</p>

<p align="center"><sub>The ID above is only an example. Use the ID displayed in your own browser.</sub></p>

Setup scans Chrome profiles only (`%LOCALAPPDATA%\Google\Chrome\User Data`). A single detected ID becomes the default; multiple IDs are listed for selection; if none are found, enter the ID manually. An unverified saved ID is not used as the default. If candidates exist, an ID outside that list is rejected. For Edge or another ID, run Setup from the project root using the [explicit ID command](../docs/TROUBLESHOOTING.md#engine-connection). `--extension-id` skips detection and the interactive prompt but still validates the format. The ID must contain **32 lowercase letters from `a` to `p`**; the native host authorizes one configured ID.

### 9. Confirm installation

Display the Runtime directory and project Python virtual environment paths, then wait for installation or repair confirmation.

```text
Apply installation or repair? Type yes or no [yes]:
```

Continue if confirmed; otherwise end the main installation flow. Dependencies already installed by Bootstrap are not rolled back.

### 10. Select a Whisper model

```text
Select a Whisper model:
   tiny      - Fastest, lower accuracy
   base      - Recommended for most users
 > small     - Better accuracy, slower
   medium    - Higher resource requirements
   large-v3  - Highest resource requirements
Use Up/Down arrow keys to select. Press Enter to confirm.
```

Use ↑ / ↓ to select a model and press Enter to confirm. A fresh installation defaults to `small`; an existing installation preselects its configured model. If the terminal does not support the arrow-key menu, select the corresponding number.

After selection, check the required disk space again based on the model and its local cache.

---

## 03 · Prepare the runtime environment and models

### 11. Enter maintenance mode

Acquire the engine startup lock to prevent other entry points from launching the engine during installation. If the engine is running, request that it stop while idle. End the installation if an active task exists or the engine cannot be stopped safely.

### 12. Create Runtime and the Python environment

Create and check `runtime/` and its directories for cache, logs, models, temporary files, migration data, original notes and the native host.

Check `setup/.build/venv/`:

- **Healthy environment**: Reuse it directly.
- **Missing or damaged environment**: Create or rebuild the virtual environment.
- **pip or dependency problems**: Repair pip and install the [runtime dependencies](requirements.txt), [build dependencies](requirements-build.txt) and [local engine](engine/) as needed.

Finally, check module imports, package versions and the result of `pip check`.

### 13. Determine the yt-dlp version

The recommended version is `2026.12.06`. Outdated versions or missing dependencies are handled during environment repair. If a newer version is installed, Setup asks:

| Option | Action |
| --- | --- |
| 1 · Keep the current version | Retain the current version (default) |
| 2 · Uninstall, then install | Uninstall and install the recommended version |
| 3 · Install directly | Install the recommended version directly |

### 14. Deno

Check the Deno path saved in the configuration, then look for Deno 2.3.0 or newer in Runtime, on PATH and in common installation directories.

If not found, automatically download the official release and checksum file, verify the SHA-256 checksum and executable, and install it at `runtime/tools/deno/deno.exe`.

### 15. Migrate legacy data (if present)

Detect legacy VideoMind data and model caches, if present. Copy history caches, logs, temporary files, original Markdown and Whisper models to `runtime/` as needed, verify the copies and record migration status. Original files are retained and completed migrations are not repeated.

### 16. Verify download components

Use the project virtual environment to verify that yt-dlp, yt-dlp-ejs and Deno work, then display their versions.

### 17. Prepare the Whisper model

Automatically download the Whisper model selected in step 10, or reuse a complete local cache. Load and verify it in CPU / INT8 mode without asking for another selection.

```text
Whisper model verified.
```

### 18. Speaker diarization

```text
Use speaker diarization?
 > Yes
   No
```

**Yes** is selected by default.

- **Yes**: Check and repair pyannote ONNX and related dependencies; inspect local models, download missing or damaged files, and perform CPU model and PLDA verification.
- **No**: Skip model preparation, disable speaker diarization and retain existing models.

<a id="speaker-access"></a>

**Model authorization (only when restricted models must be downloaded)**: Setup prefers existing Hugging Face credentials. If no usable credentials are available or the initial authorization is denied, it displays the model conditions and token page, then requests a read-access token through hidden input. Authorization failure stops the installation.

After successful model verification, display `Speaker diarization is ready.`.

[load_diarization.py](load_diarization.py)

---

## 04 · Register and start the engine

### 19. Write the configuration

Write the extension ID, Whisper model, diarization status, resource parameters and runtime paths to `runtime/auth.json`, then read the file again to verify it.

Before writing, check whether the configuration was modified during installation. When recovering a damaged configuration, create and verify a backup first. Stop writing if a conflict is detected or the backup fails.

### 20. Register the Native Messaging Host

Based on the native host files and source fingerprint, reuse the existing executable or rebuild it with PyInstaller.

Generate `runtime/host/native-host.json` and the configuration location record, allowing only the currently specified extension ID to connect. Register the native host in the current Windows user's registry:

```text
HKCU\Software\Google\Chrome\NativeMessagingHosts\com.videomind.host
```

[windows_integration.py](windows_integration.py)

### 21. Start the background engine

Start or reuse the background Engine, perform a health check over the Windows named pipe, and wait for a READY response. On success, display:

```text
[OK] Native Messaging Host registered for the current Chrome Extension.
[OK] Background Engine READY independently of Setup.
```

### 22. Automatic startup at Windows sign-in

**Fresh installation (no existing login task)**

```text
Would you like Clipper Plus to start automatically when you sign in to Windows? [Y] Yes / [N] No:
```

- **Y**: Create a scheduled login task so the engine starts automatically whenever you sign in to Windows.

  ```text
  [OK] Clipper Plus will start when the current Windows user signs in.
  ```

- **N**: Do not create a login task. The current engine keeps running, and the Native Messaging Host can start it on demand when the extension needs it. You do not need to rerun Setup at every sign-in.

  ```text
  Automatic startup is disabled. The Native Messaging Host can start the Engine when Chrome next requests it.
  ```

**Existing login task**

If automatic startup is currently enabled, the terminal displays:

```text
Current Windows login startup: enabled.
Keep automatic startup when you sign in? [Y]es / [N]o [yes]:
```

If it is currently disabled, the status reads `disabled.` and the default option is `[no]`.

Choose **Y** to create or update the login task. Choose **N** if you want to disable it; if an existing task belongs to Clipper Plus, Setup asks:

```text
Remove the existing Clipper Plus login task? [y/N] [no]:
```

- **Y**: Remove the login task and display `[OK] Clipper Plus login startup was disabled; the current Engine remains running.`.
- **N** (default): Retain the existing login task.

Regardless of whether automatic startup is enabled, the current background engine continues running.

### 23. Migrate Obsidian settings

If migration has not been staged or completed, read Obsidian's local vault registry, list verified vaults, and ask for the path to the official Web Clipper settings export file.

If there is content to migrate, ask whether to merge it, with merging declined by default. After confirmation, stage the vaults and templates. They are merged the next time extension Settings opens, preserving existing settings. An application error during migration does not undo the completed engine installation.

### 24. Complete

```text
Setup is complete. Closing Setup does not stop the background Engine.
```

Setup returns an exit code, and the batch file pauses before exiting. The background engine runs independently. If any mandatory step fails, the launcher reports the error and failure exit code rather than continuing with subsequent installation steps.
