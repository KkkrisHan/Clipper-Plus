<p align="right">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/Language-简体中文-7048E8?style=for-the-badge" alt="阅读简体中文版"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus logo: a document, paperclip and video symbol on a purple background">
</p>

<h1 align="center">Clipper Plus</h1>

<p align="center">
  <strong>Clip the web. Turn conversations into searchable Markdown.</strong>
</p>
<p align="center">
  Save articles and video transcripts as editable Markdown. Use local Whisper transcription and optional speaker labels, then export a file or send it to Obsidian.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-0.1.4-7048E8?style=flat-square" alt="Version 0.1.4"></a>
  <a href="#2-load-the-extension"><img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome and Edge Manifest V3"></a>
  <a href="#2-load-the-extension"><img src="https://img.shields.io/badge/Firefox%20%26%20Safari-Builds-7048E8?style=flat-square" alt="Firefox and Safari build targets"></a>
  <a href="#3-set-up-the-local-engine"><img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="Local engine: Windows 10/11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7048E8?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#whats-plus">What's Plus</a> ·
  <a href="#getting-started">Get started</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#faq">FAQ</a>
</p>

<br>

## What's Plus?

Clipper Plus builds on [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper). The familiar web clipper retains page extraction, metadata, templates, highlights, Reader and the optional Interpreter. Clipper Plus adds an editable video transcript workflow, with timestamps when timing information is available.

### Demo

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus downloads the interview audio, transcribes it, separates speakers and opens an editable note."></a>
    </td>
    <td width="52%" valign="middle">
      <p><strong>Interview with Steve Wozniak</strong></p>
      <p>At 00:00:14, the model marks overlapping speech. Look for both speaker labels on one line in the <a href="assets/example-output.png">transcript</a>.</p>
      <p><a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">Original interview</a> · 14 min 48 s<br>Demo · 16 s, sped up</p>
    </td>
  </tr>
</table>

### Local video transcription

If a video has no usable subtitles, [faster-whisper](https://github.com/SYSTRAN/faster-whisper) detects the language and transcribes the audio on your CPU. Whisper produces word-level timing, which the engine groups into readable timestamped passages so you can check a quote against the recording.

You can also transcribe a video that already has captions. Neither option requires a GPU or a cloud transcription key.

### Speaker diarization

Turn on speaker diarization to follow a conversation across interruptions and changes of speaker. Labels such as `Speaker2` distinguish voices within the recording. They don't identify people by name.

[![An Obsidian note showing the source, timestamps and overlapping speakers at 00:00:14.](assets/example-output.png)](assets/example-output.png)

<details>
<summary>Compare the same exchange with and without speaker labels</summary>

Without labels

```text
[00:01:02] Did it work?
[00:01:05] On the third try.
```

With labels

```text
[00:01:02] [Speaker1] Did it work?
[00:01:05] [Speaker2] On the third try.
```

This example is illustrative. A combined label such as `[Speaker2&Speaker3]` marks speech the model attributes to overlapping speaker turns. Review short replies and interruptions before quoting.

</details>

### Original subtitles or Whisper?

When the extension extracts usable subtitle text, it offers two choices for a new clip. A saved result may reopen instead.

- **No, use original subtitles** keeps the existing wording unless you later agree to a Whisper fallback for speaker alignment. With diarization off, the engine skips the audio download; captions lacking timing may remain untimestamped.
- **Yes, transcribe audio** runs Whisper instead. Try this if the captions miss words or get names wrong.

<details>
<summary>See the subtitle prompt</summary>

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="The popup offers Yes, transcribe audio and No, use original subtitles.">
</p>

</details>

<br>

---

## Getting started

There are three extension build targets: **Chromium (Chrome / Edge), Firefox and Safari**. Ordinary web clipping does not require the engine. Build availability is not a guarantee of identical runtime behavior on every browser.

For the full video workflow, use **64-bit Windows 10 or 11 with Chrome**. Edge can use Chrome's host registration with an explicitly supplied extension ID where Edge's fallback lookup applies; verify the connection on your machine. Firefox and Safari builds do not have a supported local-engine registration procedure in 0.1.4. Steps 3 and 4 apply to the Windows engine only.

### 1. Get Clipper Plus

Keep the project in a permanent, writable folder. Pick one way to get the files.

#### A. Build from source

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) with npm. Run these commands in PowerShell. Use Node.js 24 for the documented build environment. On macOS or Linux, use the equivalent `cd` commands; the Windows engine still requires Windows.

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. Download from Releases

Get the matching browser ZIP from [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases). If you need the Windows engine, also download **Source code (zip)** from the same release. Extract the source and extension into stable folders; the source folder containing `setup` and `extension` is the project root. Prebuilt extensions don't require Node.js.

<details>
<summary>Which ZIP should I download?</summary>

The 0.1.4 build creates these archives in `extension/builds/`.

| Browser | Archive |
| --- | --- |
| Chrome and Edge | `clipper-plus-0.1.4-chromium.zip` |
| Safari | `clipper-plus-0.1.4-safari.zip` |
| Firefox | `clipper-plus-0.1.4-firefox.zip` |

If the matching archive is missing, build from source. The `dist.zip` from [v0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) belongs to that older release.

</details>

### 2. Load the extension

Use the build folder under `extension/` or the extracted browser folder containing `manifest.json`.

| Browser | How to load the extension |
| --- | --- |
| Chrome | Open `chrome://extensions/` and enable Developer mode. Choose Load unpacked and select `dist_chromium`. |
| Edge | Open `edge://extensions/` and enable Developer mode. Choose [Load unpacked](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading) and select `dist_chromium`. |
| Safari | On macOS, open Settings → Developer → [Add Temporary Extension](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) and select `dist_safari`. |
| Firefox | Open `about:debugging` → This Firefox → [Load Temporary Add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/). Choose `manifest.json` inside `dist_firefox`. |

Firefox removes temporary extensions on restart. Safari's temporary-extension option requires a compatible Safari version and is not permanent. For Apple app packaging and signing, see the [Xcode notes](extension/xcode/README.md).

### 3. Set up the local engine

#### A. Run Setup

Open PowerShell in the project root. The [Setup guide](setup/SETUP.md) walks through each check, download and prompt. The launcher can install prerequisites before asking you to confirm the main installation.

For Edge, [start with the ID from Edge](setup/SETUP.md#extension-id). For Chrome, use this command to detect the ID automatically.

```powershell
.\setup\start_engine.bat
```

1. Check the extension ID and confirm installation.
2. Choose a Whisper model. Small is the default.
3. For speaker labels, [prepare model access](setup/SETUP.md#speaker-access) and answer Yes at `Use speaker diarization?`. You can also enable it later.

<details>
<summary>B. Prepare prerequisites manually (advanced)</summary>

- [ ] 64-bit Windows 10 or 11, Windows PowerShell 5.1 and the extension loaded.
- [ ] A writable folder, at least 3 GiB free, [extra room for larger models](#configuration) and internet access for downloads.
- [ ] Microsoft Visual C++ x64 runtime, 64-bit Python 3.11–3.13, pip, venv and pywin32.
- [ ] FFmpeg and FFprobe on PATH. Deno 2.3.0 or newer can be supplied, or Setup downloads it.
- [ ] For speaker labels, access to the [gated model](setup/SETUP.md#speaker-access).

With a compatible Python on PATH, run the [read-only diagnostic](setup/SETUP.md#diagnostics).

```powershell
python .\setup\main.py --check
```

A missing project environment is expected before installation. After installing the listed prerequisites yourself, you can run the normal launcher (recommended), or invoke the Python installation flow directly from the project root with the prepared interpreter:

```powershell
python .\setup\main.py --install
```

For Edge, append `--extension-id` followed by its current ID. The direct command skips bootstrap checks and automatic prerequisite installation; it still runs the interactive Setup flow for the project environment, models, host registration and engine startup. It is not a fully manual engine installation.

</details>

### 4. Verify the installation

Once you see `[OK] Background Engine READY` and `Setup is complete.`, you can close the terminal.

1. Open a short public video and click Clipper Plus.
2. Choose **Yes, transcribe audio** if prompted. Wait for the Transcript section.
3. Choose **Save file...** and open the Markdown file. Check the timestamps and, if enabled and successfully generated, the speaker labels.

<br>

---

## Usage

**Save a video note**<br>
Review the transcript, title and source. Choose Add to Obsidian, Copy to clipboard or Save file... from the popup.

**Revisit a video**<br>
Open the video again or go to Settings → History. Export your edits before choosing Reprocess. Reprocess can replace both the transcript and its properties. The engine rejects replacement when conflicting edits are detected; a failed or cancelled rerun leaves the previous cached result intact. Adding speaker labels to an existing unlabeled clip is a separate operation that preserves existing properties. Export anything you want to keep.

**Clip an article**<br>
Open the extension, choose a template, adjust your selection or highlights and save.

## Configuration

Open Settings → General to change the Whisper model, speaker labels or CPU usage.

<p align="center">
  <img src="assets/settings.png" width="560" alt="General settings with speaker diarization enabled, batch size 8, 8 CPU threads and the Small model.">
</p>

### Choose a Whisper model

| Model | When to use it | Free space for Setup |
| --- | --- | ---: |
| Tiny | Quick previews on a slower CPU | 3,072 MiB |
| Base | Short clips on modest hardware | 3,072 MiB |
| Small (default) | A starting point for interviews | 3,072 MiB |
| Medium | When smaller models miss words | 4,160 MiB |
| Large-v3 | When you can spare more memory and time | 5,760 MiB |

These minimums include the 3 GiB base allowance for a new install. Leave extra room for temporary audio and additional models.

<details>
<summary>Adjust resource use or switch models</summary>

- Batch size and CPU threads both default to 8 and accept 1–32.
- Lower the batch size if memory is tight. Reduce threads if other apps slow down.
- When switching models, check for a PowerShell download prompt if the model is missing. When disabling diarization, choose whether to retain its models or remove its optional components; shared dependencies are preserved.

</details>

<br>

---

## How it works

The browser extracts page content and available captions, then sends short Native Messaging requests to `com.videomind.host`. On Windows, the host forwards processing requests through a per-user named pipe; certain configuration and migration requests can be answered locally without starting the engine. The engine is a separate process; closing the popup or browser does not stop an already running engine task.

The diagram below shows the **speaker-enabled** processing paths. yt-dlp prefers an audio-only format and falls back to a media format containing audio; PyAV checks that an audio stream is present. FFmpeg and FFprobe are runtime prerequisites. Downloaded media is temporary processing input, not a video-download or export feature. Diarization needs audio even if you keep the original subtitles.

[![When subtitles are available, choose whether to force transcription. Forced transcription or audio without subtitles goes through faster-whisper, then speaker diarization. Subtitles go through speaker diarization and a timing check. A mismatch can trigger faster-whisper. The alignment paths produce Markdown with labels where available; declining the fallback preserves the original subtitles without labels.](assets/architecture.svg)](assets/architecture.svg)

**From audio**<br>
The engine transcribes the audio with faster-whisper, then detects speaker turns. It matches the word timestamps to those turns and produces a labeled transcript for the Markdown note.

**From subtitles**<br>
The engine detects speaker turns first. Each subtitle must have valid start and end times and fit entirely within a single turn.

- **Yes** — Align the original subtitles to the speaker turns and export Markdown.
- **No** — If you agree, faster-whisper transcribes the same audio. The engine aligns the new word timings to the existing turns and exports Markdown. If you decline, you keep the original subtitles without labels.

With diarization off, the engine skips speaker analysis and alignment. Original subtitles can be used without downloading audio. Whisper output is segmented into readable passages; speaker labels are only included when produced successfully.

The engine processes one video task at a time. You can see stage progress, cancel processing and reopen the popup to check the task. Completed results are persisted; an interrupted in-memory task is not resumed after the engine or Windows exits. [Processing order](setup/engine/videomind/workflow.py) · [Timing check](setup/engine/videomind/get_result.py)

## Privacy

Whisper and speaker analysis run on your computer. Setup downloads dependencies and models. Video processing may contact the source site for subtitles or audio. The optional Interpreter can send content to your configured provider.

<details>
<summary>Where are my transcripts, settings and models stored?</summary>

The engine stores these files under `runtime/` in the project folder.

- Completed video clips and history are in `cache/completed_markdown.json` (128 MiB store limit). History entries and cached clips can be managed separately; deleting history does not delete an exported Markdown file.
- Engine settings are in `auth.json`.
- Models are in `models/` and `diarization/`; logs, temporary files and local originals are kept in the corresponding runtime folders.
- Browser preferences, templates and highlights use extension storage. They are separate from the engine cache.

Keep this folder private. Export notes you want to keep outside the project.

</details>

<br>

---

## FAQ

<details>
<summary>Do I need Obsidian, a GPU or an API key?</summary>

No. Save a Markdown file or copy the text. Whisper runs on the CPU. The optional speaker model may need a Hugging Face token for the initial download. [Model access](setup/SETUP.md#speaker-access)

</details>

<details>
<summary>Which video sites work?</summary>

The extension recognizes video URLs on YouTube, Bilibili, Vimeo and [other sites](extension/src/videomind/video-input.ts), and can probe video content on other pages. Recognition is not a promise of download support: yt-dlp, access restrictions, available audio and network conditions also matter.

</details>

<details>
<summary>Why do I still see the old transcript after changing settings?</summary>

Reopening a video can restore the saved result. To apply a new model, export your edits and choose Reprocess. If you changed diarization, the popup may offer to add or remove labels.

</details>

<details>
<summary>Why can’t the extension connect, or why has a download stopped?</summary>

Check the extension folder and ID. Look for an open Setup or PowerShell prompt. See [Troubleshooting](docs/TROUBLESHOOTING.md) for download errors, missing components and connection problems.

</details>

<details>
<summary>How do I update?</summary>

Back up notes and settings. Update the source and browser build together, reload the extension, then rerun Setup with the current ID if you use the engine. [Update and repair](setup/SETUP.md#update-and-repair)

</details>

## Uninstallation

Remove Clipper Plus from your browser's extension manager. If you also installed the Windows engine, **back up the entire project folder outside that folder first**. The uninstaller deletes it, including history, models, unrelated files and `.git`.

Double-click `uninstall.bat` to display the commands. Run them with `--from-terminal` in a terminal outside the project. [Removal and recovery guide](setup/UNINSTALL.md)

---

## Contributing

[Report a bug or request a feature](https://github.com/KkkrisHan/Clipper-Plus/issues). For build and watch commands, tests, code structure and translations, see the [contributor guide](CONTRIBUTING.md).

## Acknowledgements

Built on [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) and [Defuddle](https://github.com/kepano/defuddle), with [Whisper](https://github.com/openai/whisper), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/), [pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) and [ONNX Runtime](https://onnxruntime.ai/).

The demo and screenshot show an automatically transcribed excerpt of [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm) by ConversationEDU, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Clipper Plus added timestamps and speaker labels.

## License

[MIT](LICENSE) · [Upstream MIT license and copyright](extension/LICENSE)
