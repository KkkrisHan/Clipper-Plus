<h1 align="center">
  <img src="assets/clipper-plus-cover.png" width="168" alt=""><br>
  Clipper Plus
</h1>
<p align="center">
  <strong>Turn video conversations into searchable Markdown.</strong><br>
  Transcribe speech locally with Whisper, see who spoke when, and save the result to a file or Obsidian.
</p>
<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/source-0.1.4-7955D9" alt="Source version 0.1.4"></a>
  <a href="#getting-started"><img src="https://img.shields.io/badge/engine-Windows_%2B_Chrome-58439C" alt="Local engine for Windows and Chrome"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-23856D" alt="MIT license"></a>
</p>
<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="#demo">Demo</a> · <a href="#whats-the-plus">What's the Plus?</a> · <a href="#getting-started">Getting started</a> · <a href="setup/SETUP.md">Setup guide</a> · <a href="#faq">FAQ</a> · <a href="https://github.com/KkkrisHan/Clipper-Plus/issues">Issues</a>
</p>

## Demo

<p align="center">
  <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="284" alt="A 16-second recording of the download, transcription, speaker analysis and editable Markdown."></a>
  <a href="assets/example-output.png"><img src="assets/transcript-excerpt.svg" width="464" alt="Transcript excerpt. Speaker2 asks about Perth at 00:00:12. Two voices overlap at 00:00:14, then Speaker3 replies."></a>
</p>
<p align="center">
  <a href="assets/example-output.png">View the Obsidian note</a> · <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">Watch the interview</a>
</p>

*The interview runs 14 minutes 48 seconds. This 16-second demo speeds up processing. Notice the overlapping voices at `00:00:14` in the transcript.*

## What's the Plus?

Clipper Plus is an independent project built on [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper). It adds a local video engine to the familiar clipping workflow.

### Local video transcription

Open a video without usable subtitles and Clipper Plus starts transcribing automatically. [faster-whisper](https://github.com/SYSTRAN/faster-whisper) detects the language and produces word timings on your CPU. Each passage gets a start time, so you can find a quote in the note and check it against the recording. No GPU or cloud transcription key is required.

### Speaker diarization

For interviews and panels, turn on **Speaker diarization** to group speech by voice. Compare the same two lines with and without labels in this illustrative example.

```text
[00:01:02] Did it work?
[00:01:05] On the third try.
```

```text
[00:01:02] [Speaker1] Did it work?
[00:01:05] [Speaker2] On the third try.
```

Numbers refer to voices within this recording. The engine doesn't know anyone's name. A combined label such as `[Speaker2&Speaker3]` marks overlap. Check names, short replies and interruptions before quoting.

[![Obsidian note with the source, properties and timestamped transcript, including an overlapping turn at 00:00:14](assets/example-output.png)](assets/example-output.png)

### Original subtitles or Whisper?

| What you want | What to do |
| --- | --- |
| Keep the wording of an existing subtitle track | Choose **No, use original subtitles**. With diarization off, the engine skips the audio download. |
| Replace inaccurate captions | Choose **Yes, transcribe audio** to run Whisper even when subtitles exist. |
| Add speakers to the original subtitles | Enable diarization and keep the subtitles. The engine downloads audio to match voices to subtitle times. |
| Resolve a timing mismatch | If prompted, transcribe with Whisper for word timings or keep the subtitles without speaker labels. |

<details>
<summary>See the subtitle prompt</summary>

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="The popup offers Yes, transcribe audio and No, use original subtitles.">
</p>

</details>

## Getting started

For the full video workflow, use **Chrome on 64-bit Windows 10 or 11**. For articles, highlights, templates, Reader and Markdown export, the browser extension alone is enough.

### 1. Get Clipper Plus

Keep the project in its own writable folder. The engine runs from there, and Chrome remembers the extension folder.

#### A. Build from source

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) with npm. Node.js 24 was used to verify these commands. Run them in PowerShell.

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. Download from Releases

On [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases), choose **Source code (zip)** for the engine and the **browser ZIP from the same release**. Extract them separately. The folder containing `setup` is the project root. A prebuilt extension needs no Node.js.

If the matching ZIP is missing, use **A**. The `dist.zip` in [v0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) belongs to that older release.

The **0.1.4** build creates these folders in `extension/` and ZIPs in `extension/builds/`.

| Browser | Build folder | Browser ZIP |
| --- | --- | --- |
| Chrome / Edge | `dist_chromium/` | `clipper-plus-0.1.4-chromium.zip` |
| Firefox | `dist_firefox/` | `clipper-plus-0.1.4-firefox.zip` |
| Safari | `dist_safari/` | `clipper-plus-0.1.4-safari.zip` |

### 2. Load the extension

1. Open `chrome://extensions/` and turn on **Developer mode**.
2. Click **Load unpacked**. Select `extension/dist_chromium` or the extracted browser folder containing `manifest.json`.
3. Leave the page open. You'll need the **Clipper Plus ID** during Setup.

<details>
<summary>Edge, Firefox and Safari</summary>

Edge shares the Chromium build. For Firefox, use [Load Temporary Add-on](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) for testing. Safari needs an [Xcode host and signing](extension/xcode/README.md). Setup registers the Windows bridge for Chrome. The other builds don't establish equivalent engine support.

</details>

### 3. Set up the local engine

**A. Run Setup** from the project root. The [step-by-step Setup guide](setup/SETUP.md) explains each check, download, prompt and Windows change, including the prerequisites installed before the confirmation prompt.

```powershell
.\setup\start_engine.bat
```

Confirm the Chrome ID, accept the installation and choose a model. **Small** is the default. For speaker labels, first accept the [pyannote model conditions](https://huggingface.co/pyannote/speaker-diarization-community-1) and have a [Hugging Face read token](https://huggingface.co/settings/tokens) ready. You can also choose **No** at `Use speaker diarization?` and enable it later.

<details>
<summary><strong>B. Check your environment first</strong></summary>

- [ ] 64-bit Windows 10/11, Windows PowerShell 5.1 and Chrome with Clipper Plus loaded.
- [ ] Writable project folder, at least 3 GiB free, [extra room for larger models](#configuration) and internet access for downloads.
- [ ] Microsoft Visual C++ x64 runtime, 64-bit Python 3.11–3.13, pip, venv and pywin32.
- [ ] FFmpeg and FFprobe on PATH, plus Deno 2.3.0 or newer.
- [ ] For speaker labels, access to the [gated model](setup/SETUP.md#speaker-access).

With a compatible Python on PATH, run the diagnostic directly.

```powershell
python .\setup\main.py --check
```

A missing project environment is expected before installation. [What the check covers](setup/SETUP.md#diagnostics)

Run **A** afterwards. Use the [Setup guide](setup/SETUP.md) to check the result.

- [ ] The project virtual environment, Whisper model and any requested speaker models passed validation.
- [ ] Setup saved the configuration, registered the current Chrome ID and reported `Background Engine READY`.

</details>

### 4. Verify the installation

Wait for `[OK] Background Engine READY` and `Setup is complete.` Close the terminal. Open a short public video in Chrome and click Clipper Plus. Choose **Yes, transcribe audio** if asked. When `## Transcript` appears, use **Save file...** from the action menu and open the resulting `.md` file.

## Usage

- **Save a video note.** Review the transcript and properties in the popup. Choose **Add to Obsidian**, **Copy to clipboard** or **Save file...**. The note keeps the source URL alongside the transcript.
- **Revisit a video.** Open the same page or **Settings → History**. Export edits before using **Reprocess**. A successful rerun replaces the saved text, including manual changes.
- **Clip an article.** Open the extension on a page, choose a template, adjust the selection or highlights and save.

## Configuration

Open **Settings → General** to change the model, speaker labels or CPU usage.

<p align="center">
  <img src="assets/settings.png" width="560" alt="General settings with speaker diarization enabled, batch size 8, 8 CPU threads and the Small model.">
</p>

| Whisper model | When to choose it | Free space checked by Setup¹ |
| --- | --- | ---: |
| Tiny | Quick previews on a slower CPU | 3,072 MiB |
| Base | Everyday clips on modest hardware | 3,072 MiB |
| **Small** | **Default.** A starting point for interviews | 3,072 MiB |
| Medium | Try it when smaller models miss words | 4,160 MiB |
| Large-v3 | When you can spare the most memory and time | 5,760 MiB |

¹ The minimum for a fresh install includes the 3 GiB (3,072 MiB) base allowance. Leave room for downloads, temporary audio and additional models.

**Batch size** and **CPU threads** both default to 8 and accept 1–32. Lower the batch size if memory is tight. Reduce threads if other apps feel slow. When switching models, check PowerShell for a download prompt. Turning off diarization lets you keep its models for later or remove them.

## How it works

The **extension** reads the page and available subtitles. A native host passes the request to the **Windows engine**, which fetches audio if needed and returns the transcript and properties. The extension formats the Markdown for export.

![The Chrome extension passes the page and available captions through Native Messaging to a Windows engine. Whisper and optional speaker analysis feed a Markdown note.](assets/architecture.svg)

<details>
<summary>Follow the subtitle and speaker decisions</summary>

```mermaid
flowchart TD
    Video["New video"] -->|Keep subtitles| Captions["Original captions"]
    Video -->|No captions or transcribe again| Speech["Whisper transcript"]
    Captions -->|Labels on| Timing["Check speaker timing"]
    Captions -->|Labels off| Note["Markdown note"]
    Timing -->|Aligned| Labeled["Add speaker labels"]
    Timing -->|Mismatch| Prompt["Ask how to proceed"]
    Prompt -->|Keep text only| Note
    Prompt -->|Transcribe| Aligned["Use Whisper word times"]
    Aligned --> Labeled
    Speech -->|Labels on| Labeled
    Speech -->|Labels off| Note
    Labeled --> Note
```

</details>

## Privacy

Whisper and speaker analysis run on your computer. Setup downloads packages and models. Video processing can contact the source site for subtitles and audio. The optional Web Clipper **Interpreter** can send content to the provider you configure.

The engine keeps video history in `runtime/cache/completed_markdown.json`, settings in `runtime/auth.json` and models under `runtime/models/` and `runtime/diarization/`. Treat this folder as private. Export notes you want to keep outside the project.

## FAQ

<details>
<summary>Do I need Obsidian, a GPU or an API key?</summary>

No. Save a Markdown file or copy the text. Whisper runs on the CPU. The optional speaker model may need a Hugging Face token for the initial download. [Model access](setup/SETUP.md#speaker-access)

</details>

<details>
<summary>Which video sites work?</summary>

The extension recognizes video pages on YouTube, Bilibili, Vimeo and [other sites](extension/src/videomind/video-input.ts). A recognized URL can still fail if the media requires sign-in, is restricted or has no downloadable audio.

</details>

<details>
<summary>Why am I seeing an old transcript after changing settings?</summary>

Reopening a video can restore the saved result. To apply a new model, export your edits, then use **Reprocess**. If you changed diarization, the popup may offer to add or remove labels.

</details>

<details>
<summary>Why can't Chrome connect, or why is a download stuck?</summary>

Check that Chrome loaded the right folder and ID. Look for an open Setup or PowerShell prompt. See [Troubleshooting](docs/TROUBLESHOOTING.md) for download errors, missing components and connection problems.

</details>

<details>
<summary>How do I update?</summary>

Back up notes and settings. Update the source and browser build together, reload the extension in Chrome, then rerun Setup with the current ID. [Update and repair](setup/SETUP.md#update-and-repair)

</details>

## Uninstallation

**Back up the entire project folder first.** The Windows uninstaller removes it, including history, models, unrelated files and `.git`. Remove the extension from Chrome separately. For this checkout, double-click `uninstall.bat` to display the commands, then run them in an external terminal **outside the project** with `--from-terminal`. [Removal and recovery guide](setup/UNINSTALL.md)

## Contributing

[Report a bug or request a feature](https://github.com/KkkrisHan/Clipper-Plus/issues). For code, tests and translations, see the [contributor guide](CONTRIBUTING.md).

## Acknowledgements

Built on [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) and [Defuddle](https://github.com/kepano/defuddle), with [Whisper](https://github.com/openai/whisper), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/), [pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) and [ONNX Runtime](https://onnxruntime.ai/).

The demo and screenshot show an automatically transcribed excerpt of [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm) by ConversationEDU, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Clipper Plus added timestamps and speaker labels.

## License

[MIT](LICENSE) · [Upstream MIT license and copyright](extension/LICENSE)
