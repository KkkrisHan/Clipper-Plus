<p align="right">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/Language-简体中文-7048E8?style=for-the-badge" alt="阅读简体中文版"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus: a document, paperclip, and video symbol on a purple background">
</p>

<h1 align="center">Clipper Plus</h1>
<p align="center"><strong>Clip web pages and turn video speech into editable Markdown.</strong></p>
<p align="center">
  <img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome and Edge Manifest V3">
  <img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="Windows 10 and 11 local engine">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7048E8?style=flat-square" alt="MIT License"></a>
</p>
<p align="center">
  <a href="#features">Features</a> · <a href="#get-started">Get started</a> · <a href="#how-it-works">How it works</a> · <a href="#development">Development</a>
</p>

---

## What is Clipper Plus?

Clipper Plus extends [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper) with an unsubtitled video transcription workflow. The familiar clipper handles ordinary web pages, templates, Reader, highlights, and saving to Obsidian or Markdown. On a video page, it can produce subtitle text extracted from the page whether the video contains subtitles or not.

Chrome and Edge share the Chromium extension. Local video transcription requires the companion Windows engine. Standard web clipping works without it.

<table>
  <tr>
    <td valign="middle"><strong>Clipping videos without subtitles:</strong></td>
    <td><img src="assets/demo-video.gif" width="500" alt="Clipper Plus transcribing video audio into timestamped Markdown and correcting the transcript"></td>
  </tr>
</table>

From video to editable Markdown: transcribe video audio into timestamped Markdown, review the generated text, and correct transcription errors before saving to Obsidian.

*Demo source: [WikiLearn – Identifying potential partners](https://commons.wikimedia.org/wiki/File:WikiLearn_-_Partnership_Building_-_human_graded_-_2.6_-_Identifying_potential_partners.webm) by Asaf (WMF), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). This GIF combines cropped screen recordings of the transcription and editing workflows; the transcription segment is condensed. The GIF is also shared under CC BY-SA 4.0.*

## Features

| Feature | What it does |
| --- | --- |
| Web clipping | Extract page content and metadata, apply templates, then save to Obsidian, copy, or download Markdown. |
| Video with subtitles | Use subtitle text already extracted by the clipper when available; choose whether to force audio transcription. |
| Video without subtitles | Download audio with yt-dlp, convert it with FFmpeg, and transcribe it locally with faster-whisper. |
| Editable Markdown | Produce a note with video metadata and timestamped transcript lines, then edit it in the clipper. |
| History | Reopen completed transcriptions from the local cache, search records, and manage them in Settings. |
| Reading tools | Keep the upstream Reader, highlighter, templates, and optional Interpreter features. |


## Get started

### Requirements

- Windows 10 or 11 and Google Chrome or Microsoft Edge.
- At least 3 GiB of free disk space for Setup.
- Windows PowerShell 5.1 (included with Windows).

### Install from a Release

1. For Chrome or Edge, download **clipper-plus-0.1.4-chromium.zip** from the [latest Release](https://github.com/callmepingping/Clipper-Plus/releases/latest) and extract it to a folder you will keep.
2. Open `chrome://extensions/` in Chrome or `edge://extensions/` in Edge. Turn on **Developer mode** and choose **Load unpacked**. Select the extracted folder containing `manifest.json` at its root. Copy the 32-character extension ID.
3. For local transcription, download **Source code (zip)** from the same Release page and extract it to a folder you will keep. From that source folder, run `setup/start_engine.bat` for Chrome or `setup/start_engine.bat --extension-id YOUR_EXTENSION_ID` for Edge. Setup detects Chrome extensions and installs missing Python, FFmpeg, FFprobe and pywin32 prerequisites automatically.

If moving the extension changes its ID, rerun `setup/start_engine.bat --extension-id YOUR_EXTENSION_ID` with the new ID.
   
### Uninstall on Windows

Finish active jobs, close the browser and back up anything you want to keep. Run `uninstall.bat` with `--from-terminal` from outside the project folder. Double-click the batch file to display the commands for your installation. Check the displayed path before typing **Y**. This permanently deletes **the entire folder**, including `.git`, local changes, history, models and any other files inside it. A separate prompt covers a verified Python registration from a previous, deleted copy. [Windows uninstall guide](setup/UNINSTALL.md)

The uninstaller uses Windows PowerShell 5.1 and the built-in .NET Framework. It keeps browser profiles, external notes, system runtimes and user-site packages. Remove the browser extension separately in your browser. Open a new terminal after PATH changes.

See `%TEMP%\ClipperPlus-Uninstall\` for the audit log. If Windows integrations cannot be verified, resolve the reported issue and retry from the same account. For permission errors use an administrator terminal under that account. If files stay locked during final deletion, close the locking application and rerun the specific helper printed in the log.

## How it works

```text
Web page ──> Browser extension ──> extracted content / subtitles
                         │
                         └──> Native Messaging host
                                      │
                                      └──> Windows background engine
                                             ├── yt-dlp + FFmpeg: audio
                                             ├── faster-whisper: speech
                                             └── local Markdown cache + history
```

The Native Messaging host passes short requests to an independent engine over a per-user Windows named pipe. Closing the popup or browser does not stop an already running engine task. Task progress is transient. Completed Markdown and history are stored under the local `runtime/` directory. Setup creates that directory, and Git ignores it.

If History reports that its cache exceeds 128 MiB, let any active video or model operation finish and close the browser. From the project folder, run `.\setup\start_engine.bat --archive-oversized-cache`. Setup stops an idle Engine and archives the original JSON in `runtime/cache/`. The next clip starts a fresh History and cache. The archived JSON retains all prior entries, and exported Markdown files stay in place.

### Data and current limits

- Audio transcription runs on the user's machine. yt-dlp still contacts the video source to obtain audio; model files may be downloaded on first use.
- Video content is not sent to a cloud summarization service by this workflow. The optional upstream Interpreter has its own provider settings.
- The engine processes one transcription task at a time. It does not resume an interrupted task after the engine or Windows exits.
- Video page detection and yt-dlp support both affect which sites work. Private, restricted, or DRM-protected content is not guaranteed to work.
- The local transcription engine is supported on Windows. Browser builds for other platforms do not provide this Windows engine.

## Development

| Path | Purpose |
| --- | --- |
| `extension/src/` | Browser extension UI and upstream clipper features |
| `extension/src/videomind/` | Video popup, native bridge, protocol, history, and rendering |
| `setup/` | Interactive installation and Windows host registration |
| `setup/engine/videomind/` | Background engine, transcription, IPC, storage, and cache |
| `runtime/` | Local user data created by Setup; excluded from Git |

```powershell
cd extension
npm ci
npm run typecheck
npm run test:videomind
npm run build
```

Run `npm run build` for all three targets or use the individual commands below. Paths are relative to `extension/`.

| Browser | Build | Source manifest | Output | Watch |
| --- | --- | --- | --- | --- |
| Chrome and Edge | `npm run build:chromium` | `src/manifest.chromium.json` | `dist_chromium/` | `npm run dev:chromium` |
| Firefox | `npm run build:firefox` | `src/manifest.firefox.json` | `dist_firefox/` | `npm run dev:firefox` |
| Safari | `npm run build:safari` | `src/manifest.safari.json` | `dist_safari/` | `npm run dev:safari` |

Each output contains `manifest.json`. Release archives go to `builds/clipper-plus-<version>-<target>.zip`. Watch mode writes to `dev_<target>/` and `npm run dev` defaults to Chromium. Load `dist_chromium/` unpacked in Chrome or Edge. The target name does not imply testing on every Chromium-based browser.

Run the uninstaller tests from the project root with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File setup\tests\uninstall.tests.ps1`. They use disposable projects and a temporary HKCU test key.

The Python tests use the standard library's `unittest` runner after the Setup environment is available:

```powershell
cd setup
.\.build\venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -q
```

Contributions and bug reports are welcome through [GitHub Issues](https://github.com/callmepingping/Clipper-Plus/issues). 

## Attribution and license

Clipper Plus is based on [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper). See the [upstream source and attribution note](extension/VIDEOMIND_UPSTREAM.md) and the preserved [upstream MIT license](extension/LICENSE). Clipper Plus's own code is released under the [MIT License](LICENSE).
