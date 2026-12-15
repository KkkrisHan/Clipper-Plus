# Troubleshooting Clipper Plus

[← README](../README.md) · [Setup](../setup/SETUP.md) · **English** · [简体中文](TROUBLESHOOTING.zh-CN.md)

Start with the first error in the popup or terminal. A later `Setup failed with exit code 1` only tells you the run stopped. Save any edits outside the project before repairing an installation or reprocessing a clip.

## Setup stops before the model menu

Run `.\setup\start_engine.bat` from the folder containing `setup` and `extension` for installation or repair. If compatible 64-bit Python 3.11–3.13 is already available, run [the read-only check](../setup/SETUP.md#diagnostics) directly instead of passing `--check` to the default installer:

```powershell
python .\setup\main.py --check
```

If compatible Python is not on PATH but the project's virtual environment already exists and works, use instead:

```powershell
.\setup\.build\venv\Scripts\python.exe .\setup\main.py --check
```

| Symptom | What to check |
| --- | --- |
| `npm ci` can't find `package-lock.json` | Run it inside `extension/`, using Node.js 24 and its bundled npm. For a matching prebuilt ZIP, skip npm entirely. |
| Chrome or Edge can't load the extension | Select the unpacked folder that directly contains `manifest.json`. The source root and `extension/src/` are the wrong folders. |
| Visual C++ installation stops | Check the Microsoft installer prompt and any pending Windows restart. Rerun Setup after the x64 runtime is installed. |
| Python appears installed but fails verification | Read the interpreter path in Setup. Check 64-bit Python 3.11–3.13 with pip and venv. A stale per-user installation may need repair in **Windows Settings → Apps → Installed apps**. Verify which copy you are repairing. |
| FFmpeg or FFprobe is missing | Open a new PowerShell window. Run `ffmpeg -version` and `ffprobe -version`. Setup can install both. If it reports an incomplete directory, inspect and back it up before replacing that copy. |
| `ACTIVE_TASK` or `ENGINE_STOP_FAILED` | Finish video and model jobs. Close the browser. If the old engine persists, follow the sign-out instructions printed by Setup and rerun it before reopening the browser. |

## Engine connection

1. Check the active profile at `chrome://extensions/` or `edge://extensions/`. Reload Clipper Plus and reopen the video page. Note its current ID.
2. For `NATIVE_HOST_NOT_REGISTERED`, `NATIVE_HOST_FAILED_TO_START` or an ID mismatch, rerun [Setup for your browser](../setup/SETUP.md#extension-id). Confirm the ID for the copy you loaded. Auto-detection scans Chrome only; the native host authorizes one configured ID at a time. This also repairs host paths after a move.
3. For Edge, or if Chrome auto-detection finds a different profile, supply the ID from the browser you use. The following command starts **installation or repair**.

```powershell
$extensionId = Read-Host 'Paste the Clipper Plus extension ID'
.\setup\start_engine.bat --extension-id $extensionId
```

4. For `PROTOCOL_VERSION_MISMATCH`, use the extension and engine from the same version. [Update both](../setup/SETUP.md#update-and-repair).
5. For `ENGINE_NOT_READY` or `IPC_CONNECTION_FAILED`, wait for Setup to finish. Check `runtime/logs/transcription.log` for engine startup and processing errors. An early launch failure can occur before a log is written.

## Model downloads

- **Whisper** checks its cache before downloading. When changing models in Settings, look for a separate PowerShell prompt. For `WHISPER_DOWNLOAD_FAILED`, check connectivity to Hugging Face and free space on the project drive. For `WHISPER_MODEL_FAILED`, try a smaller model and check available memory.
- **Speaker diarization** can pause for a hidden token prompt. For HTTP 401 or 403, verify that the account accepted the [model conditions](https://huggingface.co/pyannote/speaker-diarization-community-1) and that the token can read the model. [Authorization steps](../setup/SETUP.md#speaker-access)
- **Deno and yt-dlp** need a working local installation. If Setup reports `DENO_INSTALL_FAILED` or `YTDLP_RUNTIME_INVALID`, check access to GitHub Releases and rerun Setup. Wait for the dependency versions to appear.

## Unexpected video results

| Symptom | Next step |
| --- | --- |
| No subtitle choice appears | A saved result may reopen immediately. A new video starts transcription automatically only when subtitles are confirmed absent. If subtitle extraction fails or availability is unknown, choose retry or transcription in the popup. An active task may also resume. Try a fresh video page. |
| Subtitles exist but audio still downloads | Speaker detection needs audio. To use only subtitle text, turn off diarization and choose **No, use original subtitles**. |
| Subtitles don't align with voices | Cues can lack end times or span several voices. Accept Whisper for word-level timing or keep the original text without labels. |
| An unexpected speaker or `[unknown]` appears | Review the audio around that time. Overlap, short replies or gaps in detected turns can make attribution uncertain. |
| Speaker labels can't be removed after editing | The engine checks that generated labels are still identifiable. Export the edited text and adjust it manually if the check fails. |
| The download fails on one site | Try a short public video you have permission to use. Login requirements, audio formats and rate limits can affect downloads. Retry later if the site is rate-limiting. |
| The popup closed during processing | Return to the same video and reopen the popup. It can reconnect to a running task or load a completed result. |

## History and removal

**Cache full.** For `MARKDOWN_STORE_FULL`, export notes you need and free space in **Settings → History**. When prompted, deleting a cached copy is separate from removing a history entry. Downloaded files remain.

**Existing cache over 128 MiB.** Only for `MARKDOWN_STORE_OVERSIZED`, finish all jobs, back up `runtime/cache/` outside the project and run the following command. It archives the oversized file and starts a new history on subsequent use. It does not merge the old entries back.

```powershell
.\setup\start_engine.bat --archive-oversized-cache
```

**Uninstall blocked.** Use the instructions from your installed version. In this checkout, run the displayed command from outside the project. Close applications holding files and check `%TEMP%\ClipperPlus-Uninstall\` for the audit log and any `[RESUME]` command. [Uninstallation](../README.md#uninstallation)

## Reporting a problem

[Open an issue](https://github.com/KkkrisHan/Clipper-Plus/issues) with the browser, Windows and project versions, the failing step, the first error code and a public example if appropriate. Redact personal paths, vault names, private URLs and tokens. Include only a few relevant log lines.
