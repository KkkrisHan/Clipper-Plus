<p align="right">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/Language-简体中文-7048E8?style=for-the-badge" alt="阅读简体中文版"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus logo: a document, paperclip and video icon on a purple background">
</p>

<h1 align="center">Clipper Plus</h1>

<p align="center">
  <strong>Clip web pages and turn video speech into editable Markdown.</strong>
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-0.1.4-7048E8?style=flat-square" alt="Version 0.1.4"></a>
  <a href="#2-load-the-browser-extension"><img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome and Edge: Manifest V3"></a>
  <a href="#3-install-dependencies-and-set-up-the-local-engine"><img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="Local engine: Windows 10/11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7048E8?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#what-is-clipper-plus">What is Clipper Plus?</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#faq">FAQ</a>
</p>

<br>

## What is Clipper Plus?

Clipper Plus is built on [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper). It retains the original web page content and metadata extraction, templates, highlights, Reader mode and saving features, and adds local video transcription for videos without subtitles, along with optional speaker diarization.

### Demo

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus downloads the interview audio, transcribes it, identifies speakers and finally opens an editable note."></a>
    </td>
    <td width="52%" valign="middle">
      <p><em>Demo video source: <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">Interview with Steve Wozniak</a> by ConversationEDU, licensed under <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>.</em></p>
      <p>Clipper Plus transcribed the interview excerpt and identified its speakers.</p>
      <p>The <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">original video</a> is 14 minutes and 48 seconds long.<br>The demo processing sequence has been sped up.</p>
    </td>
  </tr>
</table>
<br>

---

### Local video transcription

When a video is confirmed to have no subtitles, [faster-whisper](https://github.com/SYSTRAN/faster-whisper) automatically detects the language and transcribes the audio on your CPU. Whisper generates word-level timestamps, and the engine organizes the text into timestamped passages so you can check quotations against the original video.

When a video has usable subtitles, two options are available:

- **No, use original subtitles**　Display the original subtitle text.
- **Yes, transcribe audio**　Transcribe the audio again using Whisper, as described above. Try this option if the original subtitles miss words.

If subtitle extraction fails or availability is unknown, the popup asks whether to retry or transcribe with Whisper instead of starting automatically. A saved result or active task may be restored first.

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="The extension popup offers two options: transcribe audio or use original subtitles.">
</p>




<br>


### Speaker diarization

Enable speaker diarization during Setup or in Settings. [pyannote-onnx](https://github.com/ben91lin/pyannote-onnx-community) distinguishes speakers and marks their speech intervals from audio, whether you retain original subtitles or use Whisper. Labels do not identify real-world identities.



<br>

### Timestamp alignment

If speaker diarization is enabled, the results of [local video transcription](#local-video-transcription) and [speaker diarization](#speaker-diarization) are aligned by timestamp before the final result is produced, as shown below:

```
[00:01:02] [Speaker1] Did it work?
[00:01:05] [Speaker2] It only worked on the third try.
```

If speaker diarization is not enabled, the original subtitles or the result of [local video transcription](#local-video-transcription) is used as the final result, in this format:

```
[00:01:02] Did it work?
[00:01:05] It only worked on the third try.
```


If speaker diarization is enabled and you choose to use the original subtitles during [local video transcription](#local-video-transcription), two options are available if the timestamps cannot be aligned:

- **Yes, transcribe audio**　Keep the speaker identification results, transcribe with faster-whisper to obtain word-level timestamps, and align them again once transcription is complete.
- **No, give up diarization**　Display the original subtitles.

<p align="center">
  <img src="assets/align-choice.png" width="350" alt="When the original subtitles cannot be aligned with speaker intervals, the extension popup offers two options: transcribe audio or give up diarization.">
</p>

<br>

### Workflow with speaker diarization enabled

With diarization disabled, original subtitles can produce Markdown directly without downloading audio. When subtitles are absent or transcription is selected, the engine downloads audio, transcribes it with Whisper and generates Markdown. Select the diagram to view it at full size.

[![Runtime-first video workflow: read saved results and task state before retrieving subtitles, downloading audio, transcribing, identifying speakers and generating Markdown.](assets/architecture.svg)](assets/architecture.svg)

**Implementation links** (GitHub's embedded SVG may not expose its internal links):

Runtime: [lookupRuntime()](extension/src/videomind/popup.ts#L32) · [displayCached()](extension/src/videomind/popup.ts#L305) · [resumeTask()](extension/src/videomind/popup.ts#L654) · [displayTask()](extension/src/videomind/popup.ts#L429)

Upstream: [Defuddle](https://github.com/kepano/defuddle) · [yt-dlp](https://github.com/yt-dlp/yt-dlp) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) · [pyannote-onnx-community](https://github.com/ben91lin/pyannote-onnx-community)

Project functions: [readOriginalSubtitles()](extension/src/videomind/video-input.ts#L74) · [startProcessing()](extension/src/videomind/popup.ts#L558) · [check_subtitle_alignment()](setup/engine/videomind/get_result.py#L77) · [resolveSubtitleDecision()](extension/src/videomind/popup.ts#L590) · [alignment()](setup/engine/videomind/get_result.py#L208) · [get_result()](setup/engine/videomind/get_result.py#L357)

<br>

### Example output

[![An Obsidian note preserves the video source and timestamps, with two overlapping speakers marked at 00:00:14.](assets/example-output.png)](assets/example-output.png)

<br>

---

## Getting started

Version 0.1.4 provides a single **Chromium (Chrome / Edge)** extension build. Ordinary web clipping does not require the local engine.

For the full video processing workflow, use **64-bit Windows 10 or 11 with Chrome or Edge**.

### 1. Get Clipper Plus

#### A. Build from source

Install Git and npm, then run these commands in PowerShell (Node.js 24 is recommended). Version 0.1.4 is currently a pre-release source version. These commands require access to the Backup repository; the clone URL will be updated when the public repository is synchronized.

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus-Backup.git
Set-Location .\Clipper-Plus-Backup\extension
npm ci
npm run build
Set-Location ..
```

#### B. Download from Releases

**A matching prebuilt 0.1.4 release is not yet available.** Use option A for now; do not mix older [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases) archives with this source. Once released, download the extension ZIP and **Source code (zip)** from the same release and extract them into separate permanent folders.



### 2. Load the browser extension

When building from source, locate `dist_chromium` under `extension/`. When downloading an archive, locate the extracted folder that directly contains `manifest.json`.

| Browser | How to load the extension |
| --- | --- |
| Chrome | Open `chrome://extensions/` and enable Developer mode. Choose "Load unpacked" and open the extension folder containing `manifest.json`. |
| Edge | Open `edge://extensions/` and enable Developer mode. Choose "Load unpacked" and open the extension folder containing `manifest.json`. |


### 3. Install dependencies and set up the local engine

#### A. Run Setup directly

Double-click `.\setup\start_engine.bat` and follow the installation prompts. [What it does...](setup/SETUP.md)

Setup auto-detects loaded Clipper Plus copies in Chrome only. For Edge or another extension ID, run Setup from the project root using the [explicit ID command](docs/TROUBLESHOOTING.md#engine-connection). The native host authorizes only one configured extension ID at a time.

<details>
<summary>
B. Prepare dependencies manually (advanced)</summary>

- [ ] 64-bit Windows 10 or 11, Windows PowerShell 5.1, and the extension loaded.
- [ ] A writable project directory with at least 3 GiB of free space, [additional space for larger models](#configuration), and internet access for the initial download.
- [ ] Microsoft Visual C++ x64 runtime, 64-bit Python 3.11–3.13, pip, venv and pywin32.
- [ ] FFmpeg and FFprobe on PATH. Deno 2.3.0 or newer.
- [ ] Run `.\setup\start_engine.bat` to check the dependencies, then follow the prompts to configure the local engine.
</details>

### 4. Verify the installation

Once you see `[OK] Background Engine READY` and `Setup is complete.`, you can close the terminal.

<br>

---

## Usage

**Clip a web page**<br>
Open a page and click the extension. Review or edit the title, properties and body, then add to Obsidian, copy to the clipboard or save a Markdown file. Obsidian is not required for copying or saving files.

**Clip a video**<br>
Open the video page and click the extension. Follow the subtitle, transcription or retry prompt (transcription starts automatically when subtitles are confirmed absent). Check progress, then review, edit and export the result as above.

**Reprocess**<br>
Reopening a video may restore its cached result. To regenerate it, export your edited draft first, then choose Reprocess.

## Configuration

Open "Settings → General" to adjust the Whisper model, speaker diarization toggle and CPU usage.

<p align="center">
  <img src="assets/settings.png" width="560" alt="General settings with speaker diarization enabled, batch size and CPU thread count both set to 8, and Small as the current model.">
</p>

### Choose a Whisper model

| Model | Use case | Free space required for installation |
| --- | --- | ---: |
| Tiny | Quick previews on a slower CPU | 3,072 MiB |
| Base | Processing short videos on lower-spec computers | 3,072 MiB |
| Small (default) | Transcribing interviews for the first time | 3,072 MiB |
| Medium | When smaller models frequently miss words | 4,160 MiB |
| Large-v3 | When memory is sufficient and longer processing times are acceptable | 5,760 MiB |

The table lists the minimum free space checked during a fresh installation, including the 3 GiB base allowance. Leave extra room for temporary audio and other models.

<details>
<summary>Adjust resource usage or switch models</summary>

- Batch size and CPU thread count both default to 8, with a range of 1–32.
- If memory is limited, lower the batch size first. If other applications slow down, reduce the thread count.
- When switching to a model that has not been downloaded, watch for the download confirmation prompt in PowerShell. When disabling speaker diarization, you can keep the models for future use or remove the related optional components; shared dependencies are preserved.

</details>

<br>

---

## How it works

The browser first extracts web page content and available subtitles, then sends short-lived Native Messaging requests to `com.videomind.host`. On Windows, the host forwards processing requests through the current user's named pipe; certain configuration and migration requests can be handled directly without starting the engine. The engine is a separate process; closing the popup or browser does not stop an already running engine task.

The engine processes only one video task at a time. You can view progress for each stage, cancel a task, or reopen the popup to check its status. Completed results are saved persistently; interrupted in-memory tasks are not resumed after the engine or Windows exits. [View the processing workflow](setup/engine/videomind/workflow.py) · [View the timing check](setup/engine/videomind/get_result.py)

## Privacy and data

Transcription and speaker diarization both run locally. Installation requires internet access to download dependencies and models, and video processing may contact the original site to obtain subtitles or audio. If the optional Interpreter is enabled, content may be sent to your configured provider.

<details>
<summary>Where are transcripts, settings and models stored?</summary>

The engine stores data under the project's `runtime/` directory.

- Completed video clip results and history are stored in `cache/completed_markdown.json` (128 MiB storage limit). History and cache can be managed separately; deleting history does not delete exported Markdown files.
- Engine settings are stored in `auth.json`.
- Models are stored in `models/` and `diarization/`; logs, temporary files and local original notes are stored in their corresponding runtime directories.
- Browser preferences, templates and highlights are stored by the extension itself, separately from the engine cache.

These files may contain private information. Export notes you want to keep long-term to a location outside the project directory.

</details>

<br>

---

## FAQ

<details>
<summary>Do I need Obsidian, a GPU or an API key?</summary>

None of them is required. You can save Markdown files or copy the content, and Whisper runs on the CPU. A Hugging Face token may be required for the initial download of the optional speaker model. [View model access instructions](setup/SETUP.md#speaker-access)

</details>

<details>
<summary>Which video websites are supported?</summary>

The extension recognizes [video URLs on sites](extension/src/videomind/video-input.ts) such as YouTube, Bilibili and Vimeo, and can also detect video content on other pages. Successful recognition does not guarantee that a download will succeed: yt-dlp support, access restrictions, audio tracks and network conditions all affect processing results.

</details>

<details>
<summary>Why do I still see the old transcript after changing settings?</summary>

When you reopen the same video, the extension may restore the saved result directly. To use a new model, export your edited draft first, then choose "Reprocess". After changing speaker diarization settings, the popup may also offer to add or remove speaker labels.

</details>

<details>
<summary>What should I do if the extension cannot connect to the engine or a download makes no progress?</summary>

Check the extension folder and ID, and see whether a Setup or PowerShell window is still waiting for input. See [Troubleshooting](docs/TROUBLESHOOTING.md) for download failures, missing components and connection problems.

</details>

<details>
<summary>How do I update?</summary>

Back up your notes and settings, update the source and browser build together, and reload the extension in your browser. If you use the local engine, run Setup again with the current ID. [Update and repair](setup/SETUP.md#update-and-repair)

</details>

## Uninstallation

Before removing the extension, use both **Export all settings** and **Export highlights** in extension Settings. Save both exports and important notes outside the project directory. A project-directory backup does not include browser extension storage. After backing up, remove Clipper Plus from your browser's extension management page. If the Windows engine is also installed, **back up the entire project directory to a location outside that directory first**. The uninstaller deletes that directory, including history, models, other files and `.git`.

Double-click `uninstall.bat` to view the commands, then execute them with `--from-terminal` from a terminal outside the project directory.

---

## Contributing

[Report issues or suggest features](https://github.com/KkkrisHan/Clipper-Plus/issues). For build and development watch commands, tests, code structure and translation instructions, see the [contributor guide](CONTRIBUTING.md).

## Acknowledgements

This project is built on [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) and [Defuddle](https://github.com/kepano/defuddle), and uses [Whisper](https://github.com/openai/whisper), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/), [pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) and [ONNX Runtime](https://onnxruntime.ai/).

The interview excerpt in the demo and screenshots comes from [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm) by ConversationEDU, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Clipper Plus transcribed the excerpt with Whisper and added speaker labels.

## License

[MIT](LICENSE) · [Upstream MIT license and copyright notice](extension/LICENSE)
