# Windows Setup guide

[← Getting started](../README.md#getting-started) · **English** · [简体中文](SETUP.zh-CN.md) · [Troubleshooting](../docs/TROUBLESHOOTING.md)

This guide follows [start_engine.bat](start_engine.bat), [bootstrap.ps1](bootstrap.ps1) and [main.py](main.py) in execution order. The prompts are in English. It reuses working components, so a repair may skip downloads or show extra questions.

[Load the Chromium extension](../README.md#2-load-the-extension) in Chrome before starting Windows engine setup. Edge may use the same registration through its documented fallback lookup; verify it with your own profile. Firefox and Safari are not supported by this engine registration flow. Choose a permanent, writable project folder on a local drive and finish any video jobs first. Have at least 3 GiB free, [more for larger models](../README.md#configuration), and an internet connection. For speaker labels, prepare [model access](#speaker-access).

## Extension ID

Open PowerShell in the folder containing `setup` and `extension`. Run the command for the browser you use. The host allows one extension ID at a time.

**Edge or a specific Chrome profile**<br>
Copy the Clipper Plus ID from `edge://extensions/` or `chrome://extensions/` in that profile. The following command passes the ID directly and skips Chrome auto-detection.

```powershell
$extensionId = Read-Host 'Paste the Clipper Plus extension ID'
.\setup\start_engine.bat --extension-id $extensionId
```

**Chrome with auto-detection**<br>
Keep `chrome://extensions/` open so you can check the detected ID.

```powershell
.\setup\start_engine.bat
```

> [!IMPORTANT]
> The launcher can install prerequisites and change your user PATH **before** the main installation prompt. To inspect an existing environment without installing anything, use [Diagnostics](#diagnostics).

### Manual prerequisite preparation (advanced)

If you prefer to install system dependencies yourself, prepare 64-bit Windows, the x64 Visual C++ runtime, 64-bit Python 3.11–3.13 with pip and venv, importable pywin32, and working FFmpeg/FFprobe on PATH. From the project root, run:

```powershell
python .\setup\main.py --check
python .\setup\main.py --install
```

The first command diagnoses the environment; a missing project venv is normal on first use. The second command enters step 5 below, bypassing bootstrap's system-dependency checks and installers. Append `--extension-id` with the current extension ID for Edge or a specified Chrome profile. The Python flow still creates or repairs the project venv, prepares Deno and models, registers the host and starts the engine. It does not provide a separate fully manual installer.

```mermaid
flowchart LR
    A["Windows prerequisites"] --> B["Extension ID and model"]
    B --> C["Engine and downloads"]
    C --> D["Native host"]
    D --> E["Startup and import"]
```

## 1–4 · Windows prerequisites

The batch file opens Windows PowerShell 5.1, checks for 64-bit Windows and prepares `setup/.tools/downloads/`. A line starting with `[CHECK]` or `[OK]` needs no response.

| Step | Checks and changes |
| --- | --- |
| 1. Visual C++ | Checks for Microsoft Visual C++ Redistributable x64, version 14.44.35211.0 or newer. If missing or outdated, Setup downloads the official installer, checks its Microsoft signature and asks for administrator approval. Follow any restart notice. |
| 2. Python | Searches the project folder, PATH and the Python launcher for 64-bit Python 3.11–3.13 with pip. Tests each candidate by creating a temporary virtual environment. If none works, Setup verifies the SHA-256 hash of the Python 3.13.17 installer and installs Python for the current user in `setup/.tools/` without adding it to PATH. |
| 3. Media tools | Runs `ffmpeg -version` and `ffprobe -version`. If either fails, Setup reuses a local copy or verifies and extracts the FFmpeg 9.1 Essentials ZIP. Adds the project FFmpeg `bin` directory to the current process and user PATH when using that copy. |
| 4. Windows bindings | Checks whether the Python running Setup can import the required pywin32 modules. If pywin32 is absent, Setup installs `pywin32==311`, using the user site for a base interpreter. It checks the imports again and prints the version and location. |

## 5–9 · Confirm the installation

**5. System check.** Setup verifies Windows 10/11, Python, FFmpeg, FFprobe, the project folder, write access and available space. A missing required prerequisite stops the run. This check does not replace bootstrap's x64, VC++ or pywin32 verification.

**6. Installation state.** Look for `Clipper Plus Setup` followed by a state. A fresh install creates the environment. An existing, partial or upgrade installation reuses what it can. If the configuration is damaged, Setup may offer to back it up and recover defaults. The default **no** cancels. Enter **yes** to allow recovery. Setup verifies a backup before replacing the damaged file.

**7. Extension ID.** If you supplied `--extension-id`, Setup validates that ID directly. Otherwise, compare the detected ID with the Clipper Plus card in `chrome://extensions/`. Press Enter to accept a single detected match. With multiple matches, enter the ID of the loaded copy you use; if auto-detection finds none, paste the current ID. An explicitly supplied ID is syntax-validated, not proof of a working browser connection. IDs contain 32 lowercase letters from `a` through `p`. [Connection help](../docs/TROUBLESHOOTING.md#engine-connection)

**8. Confirmation.** Check the printed Runtime and Python paths, then answer the prompt.

```text
Apply installation or repair? Type yes or no [yes]:
```

Press Enter or type `yes` to continue. Typing `no` stops the main installation. The prerequisites above stay in place.

**9. Whisper model.** Use ↑/↓ and Enter. If the console shows a numbered menu, type the displayed number. A fresh installation selects `small`. Repairs start with the configured model. Setup [checks disk space again](environment.py) for the selected model before it prepares the environment.

## 10–15 · Install the engine and models

**10. Python environment.** Setup asks an idle engine to stop. An active job blocks maintenance. It creates or repairs `setup/.build/venv/`, installs the [runtime dependencies](requirements.txt), [build tools](requirements-build.txt) and [engine](engine/) as needed, then checks for missing packages and conflicts.

If your installed yt-dlp is newer than the recommended version (currently `2026.12.06`), choose `1` to keep it (default), `2` to uninstall and reinstall the recommended version, or `3` to install that version directly.

**11. Deno.** Setup checks the saved path and searches for Deno 2.3.0 or newer. If needed, it downloads the official Windows release and checksum, verifies the archive and installs `runtime/tools/deno/deno.exe` for this project.

**12. Existing data.** Setup copies and verifies eligible legacy VideoMind history, logs, temporary files, original Markdown and cached faster-whisper models under `runtime/`. It keeps the old sources. Existing model caches may require extra disk space.

**13. Downloader check.** Setup verifies that yt-dlp can load yt-dlp-ejs and use the chosen Deno executable. Look for `[OK] Dependencies` followed by the three versions.

**14. Whisper.** Setup checks `runtime/models/hub/`, downloads missing files from Hugging Face and loads the model on the CPU in INT8 mode. Wait for `Whisper model verified.` Large downloads can take time.

**15. Speaker diarization.** The menu initially highlights **Yes**, including during repairs. Check the selection before pressing Enter.

```text
Use speaker diarization?
 > Yes
   No
```

- **Yes** prepares [pyannote ONNX and its dependencies](load_diarization.py), checks existing files, downloads missing or damaged models into `runtime/diarization/` and tests them on the CPU. Wait for `Speaker diarization is ready.`
- **No** disables speaker labels and skips preparation. It leaves previously installed model files in place. Enable the feature later under **Settings → General → Speaker diarization**.

### Speaker access

Downloading missing or invalid PLDA files requires access to a gated model. These files help group speech from the same voice. The token authorizes a download. Speech analysis runs locally.

1. Sign in to Hugging Face and accept the conditions on [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1).
2. Use an existing authorized Hugging Face login or create a [read token](https://huggingface.co/settings/tokens) with access to that model.
3. If you see `Hugging Face token (hidden):`, paste it in the Setup console and press Enter. Nothing appears while you type. Keep the token out of commands, screenshots and issue reports.

Already validated model files need no new download. If authorization fails, rerun Setup and choose **No** to finish with Whisper alone. [Download help](../docs/TROUBLESHOOTING.md#model-downloads)

## 16–21 · Connect the extension and finish

**16. Configuration.** Setup writes and reloads `runtime/auth.json`. It stores the extension ID, model, speaker setting, resource limits and paths. If the configuration changed while Setup was running, rerun it so the latest changes can be preserved.

**17. Native Messaging.** Setup builds the host with PyInstaller or reuses an up-to-date build. It limits `runtime/host/native-host.json` to the selected extension ID and registers the manifest for the current Windows user at `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.videomind.host`.

[Microsoft Edge also checks this location](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) if it finds no matching Edge registration. The Setup status line below says Chrome even when you supplied the ID from Edge. Setup does not write a separate Edge registration, and it cannot register both different extension IDs at once.

**18. Background engine.** Setup starts the engine separately and waits for a readiness response over a Windows named pipe. Check for both messages.

```text
[OK] Native Messaging Host registered for the current Chrome Extension.
[OK] Background Engine READY independently of Setup.
```

**19. Start at sign-in.** Choose `Y` to create or update a per-user Windows scheduled task. On a fresh install, `N` leaves startup on demand. The browser can start the engine through the host. If a task already exists, Setup asks whether to keep it and may request a second confirmation to remove it. The current engine stays running.

**20. Optional Obsidian import.** Setup lists vaults found in Obsidian's local registry. For templates, enter the path to the official Web Clipper **Export all settings** JSON. Press Enter to skip the template file. If asked to merge, type `yes` to stage the listed vault names and templates, or accept `no` to skip. Open Clipper Plus **Settings** to apply a staged merge. Existing settings are retained. A previously staged or completed import is left alone. If staging fails with an application error, Setup reports a notice without undoing the completed engine setup.

**21. Completion.** Wait for the final message, then press a key to dismiss the batch window.

```text
Setup is complete. Closing Setup does not stop the background Engine.
```

[Transcribe a test video and export the note](../README.md#4-verify-the-installation). A working web clip alone doesn't test the engine.

## Diagnostics

Use a compatible Python from the project root. The batch launcher runs the installation path, so pass `--check` directly to Python.

```powershell
python .\setup\main.py --check
```

If Python is only in the project, use the installed interpreter instead.

```powershell
.\setup\.build\venv\Scripts\python.exe .\setup\main.py --check
```

- `[MISSING]` lists an absent requirement. A fresh checkout normally has no virtual environment.
- `[REPAIR]` flags a broken environment or package conflict. Let Setup repair it.
- Exit code `0` covers system checks, the virtual environment and Deno. The installation state is reported separately. Even with all checks green, a partial installation can still lack configuration, models or a working browser connection.

## Update and repair

1. Export edited notes and back up `runtime/` plus any local changes outside the project. Let active video and model jobs finish.
2. For a Git checkout, update the source and run `npm ci` and `npm run build` in `extension/`. For a release, use the matching source and browser ZIP. Keep the extension at a stable path when possible.
3. Reload Clipper Plus at `chrome://extensions/` or `edge://extensions/`. If its path changed, load the new folder and check the ID again.
4. From the project root, rerun [the command for your browser](#extension-id). Verify the ID, model, diarization setting and sign-in preference, then [test a new video](../README.md#4-verify-the-installation).

For a repair without an update, skip the rebuild if the extension is intact. [Troubleshooting](../docs/TROUBLESHOOTING.md) · [Uninstallation](UNINSTALL.md)
