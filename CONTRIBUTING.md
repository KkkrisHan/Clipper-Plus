# Contributing to Clipper Plus

[← README](README.md) · **English** · [简体中文](CONTRIBUTING.zh-CN.md)

## Report a problem or suggest a feature

Search [existing issues](https://github.com/KkkrisHan/Clipper-Plus/issues) first. For a bug, give the exact steps, expected and actual results, browser version, Windows version and Clipper Plus version. For video issues, include the subtitle choice, Whisper model and diarization setting. A short public example or a synthetic test case helps others reproduce the problem.

For a feature, describe the task you want to accomplish and where the current workflow gets in the way. Remove tokens, private URLs, transcripts and personal file paths from reports and screenshots.

## Find the relevant code

| Area | Starting point |
| --- | --- |
| Video detection, popup and export | [Extension video modules](extension/src/videomind/) |
| Native Messaging and Windows IPC | [Native host](setup/engine/videomind/native_host.py) and [named pipes](setup/engine/videomind/ipc.py) |
| Audio, transcription and speakers | [Workflow](setup/engine/videomind/workflow.py), [Whisper worker](setup/engine/videomind/transcription.py) and [speaker alignment](setup/engine/videomind/get_result.py) |
| Installation and repair | [PowerShell bootstrap](setup/bootstrap.ps1), [Python orchestration](setup/main.py) and [Windows integration](setup/windows_integration.py) |
| Translation | [Extension locales](extension/src/_locales/) and [video popup strings](extension/src/videomind/i18n.ts) |

## Build and test

From the project root with Node.js 24 and npm, run the following in PowerShell.

```powershell
Set-Location .\extension
npm ci
npm run typecheck
npm test
npm run build
Set-Location ..
```

For a shorter feedback loop, use `npm run test:videomind` and `npm run build:chromium` inside `extension/`. After each rebuild, [reload the extension for your browser](README.md#2-load-the-extension). Chrome and Edge share `dist_chromium/`. Production builds and development watch directories are separate:

| Target | Production | Watch | Output |
| --- | --- | --- | --- |
| Chromium | `npm run build:chromium` | `npm run dev:chromium` | `dist_chromium/`, `dev_chromium/` |
| Firefox | `npm run build:firefox` | `npm run dev:firefox` | `dist_firefox/`, `dev_firefox/` |
| Safari | `npm run build:safari` | `npm run dev:safari` | `dist_safari/`, `dev_safari/` |

Production ZIPs are generated under `extension/builds/` as `clipper-plus-<version>-<target>.zip`. `npm run dev` selects Chromium; `npm run build:cli` and `npm run build:api` build the inherited clipping CLI and API separately, not the Windows engine. See [Safari notes](extension/xcode/README.md) for native packaging.

For the Python tests on Windows, use the virtual environment prepared by [Setup](setup/SETUP.md). Run from the project root.

```powershell
Set-Location .\setup
.\.build\venv\Scripts\python.exe -m unittest discover -s tests
Set-Location ..
```

For the standalone uninstaller tests, use a disposable Windows test environment and run from the project root:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File setup\tests\uninstall.tests.ps1
```

A successful build checks the bundles, not native registration, browser runtime behavior or Apple signing. For video changes, also try a short clip with and without subtitles, toggle diarization, and compare the saved Markdown with the popup. For installation or removal changes, use a disposable Windows environment. [Uninstallation](setup/UNINSTALL.md) deletes the whole project directory.

## Submit a pull request

Keep the change focused. Include a regression test when fixing a bug, and list the checks you ran and any known failures. For user-facing changes, update the English and Chinese documentation together. Check translated strings in a narrow popup. Keep generated bundles, `runtime/`, model files and local configuration out of the commit.

Preserve the [upstream attribution](extension/VIDEOMIND_UPSTREAM.md) and [license](extension/LICENSE) when modifying inherited Web Clipper code.
