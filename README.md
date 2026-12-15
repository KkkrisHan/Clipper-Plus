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
  <a href="#2-load-the-browser-extension"><img src="https://img.shields.io/badge/Firefox%20%26%20Safari-Builds-7048E8?style=flat-square" alt="Firefox and Safari build targets"></a>
  <a href="#3-set-up-the-local-engine"><img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="Local engine: Windows 10/11"></a>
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

Clipper Plus is built on [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper). It retains the original web page content and metadata extraction, templates, highlights, Reader mode and saving features. It adds local video transcription for videos without subtitles, as well as optional speaker diarization.

### Demo

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus downloads the interview audio, transcribes it, identifies speakers and finally opens an editable note."></a>
    </td>
    <td width="52%" valign="middle">
      <p><em>Demo video source: <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">Interview with Steve Wozniak</a> by ConversationEDU, licensed under <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>.
      <p>Clipper Plus transcribed the interview excerpt and identified its speakers.</p>
      <p>The <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">original video</a> is 14 minutes and 48 seconds long.<br>The demo processing sequence has been sped up.</p></em></p>
    </td>
  </tr>
</table>
<br>

---

### Local video transcription

When a video has no usable subtitles, [faster-whisper](https://github.com/SYSTRAN/faster-whisper) automatically detects the language and transcribes the audio on your CPU. Whisper generates word-level timestamps, and the engine organizes the text into timestamped passages so you can check quotations against the original video.

When a video has usable subtitles, two options are available:

- **No, use original subtitles**　Display the original subtitle text.
- **Yes, transcribe audio**　Transcribe the audio again using Whisper, as described above. Try this option if the original subtitles miss words.

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="The extension popup offers two options: transcribe audio or use original subtitles.">
</p>




<br>


### Speaker diarization

Enable speaker diarization during Setup or in Settings. After [local video transcription](#local-video-transcription), [pyannote-onnx](https://github.com/ben91lin/pyannote-onnx-community) identifies the speakers in the video.



<br>

### Timestamp alignment

If speaker diarization is enabled, the results of [local video transcription](#local-video-transcription) and [speaker diarization](#speaker-diarization) are aligned by timestamp before the final result is produced, as shown below:

```
[00:01:02] [Speaker1] Did it work?
[00:01:05] [Speaker2] It only worked on the third try.
```

If speaker diarization is not enabled, the result of [local video transcription](#local-video-transcription) is used as the final result, in this format:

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

### Complete workflow

[![When original subtitles are detected, choose whether to force transcription. If transcription is forced or no subtitles are available, faster-whisper transcribes the audio before speaker diarization. If original subtitles are retained, speaker diarization runs first, followed by a timing check. When necessary, faster-whisper is used with the user's consent. Paths that can be aligned produce Markdown with the corresponding labels; declining retranscription preserves the original subtitles without labels.](assets/architecture.svg)](assets/architecture.svg)

<br>

### Example output

[![An Obsidian note preserves the video source and timestamps, with two overlapping speakers marked at 00:00:14.](assets/example-output.png)](assets/example-output.png)

<br>

---

## Getting started

The extension provides three build targets: **Chromium (Chrome / Edge), Firefox and Safari**. Ordinary web clipping does not require the local engine; build availability does not guarantee identical runtime behavior across browsers.

For the full video processing workflow, use **64-bit Windows 10 or 11 and Chrome**. Where Edge can fall back to Chrome's Native Messaging host registration, you can explicitly provide the Edge extension ID, but verify the connection on your own device. Version 0.1.4 does not provide a supported local-engine registration procedure for Firefox or Safari. Steps 3 and 4 apply only to the Windows engine.

### 1. Get Clipper Plus

Choose one way to obtain the files and keep the project in a permanent, writable folder of its own.

#### A. Build from source

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) with npm, then run the following commands in PowerShell. Node.js 24 is recommended as the build environment. macOS and Linux users can use the equivalent `cd` commands, but the local engine still requires Windows.

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. Download from Releases

Download the extension archive for your browser from [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases). If you need the Windows engine, also download **Source code (zip)** from the same release. Extract the source and extension into separate permanent folders; the source folder containing `setup` and `extension` is the project root. Prebuilt extensions do not require Node.js.

<details>
<summary>Which extension archive should I download?</summary>

Building 0.1.4 generates the following files under `extension/builds/`.

| Browser | Extension archive |
| --- | --- |
| Chrome and Edge | `clipper-plus-0.1.4-chromium.zip` |
| Safari | `clipper-plus-0.1.4-safari.zip` |
| Firefox | `clipper-plus-0.1.4-firefox.zip` |

If the release page does not provide a matching archive, build from source. The `dist.zip` from [v0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) applies only to that older version.

</details>

### 2. Load the browser extension

When building from source, locate the corresponding directory under `extension/`. When downloading an archive, locate the extracted folder that directly contains `manifest.json`.

| Browser | How to load the extension |
| --- | --- |
| Chrome | Open `chrome://extensions/` and enable Developer mode. Choose "Load unpacked" and open `dist_chromium`. |
| Edge | Open `edge://extensions/` and enable Developer mode. Choose "[Load unpacked](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)" and open `dist_chromium`. |
| Safari | On macOS, open "Settings → Developer → [Add Temporary Extension](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)" and select `dist_safari`. |
| Firefox | Open `about:debugging`, choose "This Firefox → [Load Temporary Add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)" and select `manifest.json` inside `dist_firefox`. |

Firefox removes temporary extensions when restarted. Safari's temporary extension option requires a compatible Safari version and cannot be used as a permanent installation method. For app packaging and signing on Apple platforms, see the [Xcode notes](extension/xcode/README.md).

### 3. Set up the local engine

#### A. Run Setup directly

Open PowerShell in the project root. The [Setup guide](setup/SETUP.md) describes each check, download and prompt in order. The launcher may install dependencies before asking you to confirm installation.

When using Edge, first [specify the Edge extension ID](setup/SETUP.md#extension-id). When using Chrome, simply run the following command to detect it automatically.

```powershell
.\setup\start_engine.bat
```

1. Check the extension ID and confirm installation.
2. Choose a Whisper model. Small is the default.
3. For speaker diarization, first [prepare model access](setup/SETUP.md#speaker-access), then choose Yes at `Use speaker diarization?`. You can also enable it later.

<details>
<summary>B. Prepare dependencies manually (advanced)</summary>

- [ ] 64-bit Windows 10 or 11, Windows PowerShell 5.1, and the extension loaded.
- [ ] A writable project directory with at least 3 GiB of free space, [additional space for larger models](#configuration), and internet access for the initial download.
- [ ] Microsoft Visual C++ x64 runtime, 64-bit Python 3.11–3.13, pip, venv and pywin32.
- [ ] FFmpeg and FFprobe on PATH. Deno 2.3.0 or newer can be prepared manually or downloaded by Setup.
- [ ] For speaker diarization, obtain [model access](setup/SETUP.md#speaker-access).

If a compatible Python is already on PATH, you can run the [read-only diagnostic](setup/SETUP.md#diagnostics) directly.

```powershell
python .\setup\main.py --check
```

Before the first installation, a missing project virtual environment is normal. After manually installing the listed dependencies, you can run the normal launcher (recommended) or use the prepared Python interpreter from the project root to enter the installation flow directly:

```powershell
python .\setup\main.py --install
```

Edge users must append `--extension-id` followed by the current extension ID. Invoking Python directly skips bootstrap checks and automatic installation of system dependencies, but still runs the interactive Setup to prepare the project environment and models, register the Native Messaging host and start the engine. This is not a fully manual engine installation.

</details>

### 4. Verify the installation

Once you see `[OK] Background Engine READY` and `Setup is complete.`, you can close the terminal.

1. Open a short public video and click Clipper Plus.
2. If the subtitle choice appears, click "Yes, transcribe audio" and wait for Transcript to appear in the content.
3. Choose "Save file...", open the Markdown file, and check the timestamps and the speaker labels, if enabled and successfully generated.

<br>

---

## Usage

**Save a video note**<br>
Review the content, title and source in the popup, then choose "Add to Obsidian", "Copy to clipboard" or "Save file...".

**Revisit a video**<br>
Return to the original video page or open "Settings → History". Export your manual edits before clicking "Reprocess". Reprocessing may replace the content and properties. If an editing conflict is detected, the engine refuses to replace the result; if processing fails or is cancelled, the previous cached result is preserved. Adding speaker labels to an existing unlabeled note is a separate operation that preserves its original properties. Export any content you want to keep beforehand.

**Clip an article**<br>
Open the extension on a web page, select a template, adjust your selection or highlights, and save.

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

Remove Clipper Plus from your browser's extension management page. If the Windows engine is also installed, **back up the entire project directory to a location outside that directory first**. The uninstaller deletes that directory, including history, models, other files and `.git`.

Double-click `uninstall.bat` to view the commands, then execute them with `--from-terminal` from a terminal outside the project directory. [Uninstallation and recovery instructions](setup/UNINSTALL.md)

---

## Contributing

[Report issues or suggest features](https://github.com/KkkrisHan/Clipper-Plus/issues). For build and development watch commands, tests, code structure and translation instructions, see the [contributor guide](CONTRIBUTING.md).

## Acknowledgements

This project is built on [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) and [Defuddle](https://github.com/kepano/defuddle), and uses [Whisper](https://github.com/openai/whisper), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/), [pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) and [ONNX Runtime](https://onnxruntime.ai/).

The interview excerpt in the demo and screenshots comes from [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm) by ConversationEDU, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Clipper Plus transcribed the excerpt with Whisper and added speaker labels.

## License

[MIT](LICENSE) · [Upstream MIT license and copyright notice](extension/LICENSE)
