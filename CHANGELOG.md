# Clipper Plus changelog

[← README](README.md) · **English** · [简体中文](CHANGELOG.zh-CN.md) · [GitHub Releases](https://github.com/KkkrisHan/Clipper-Plus/releases)

## 0.1.4 · Source tree

The [extension manifest](extension/src/manifest.chromium.json) identifies this checkout as 0.1.4. See [Getting started](README.md#getting-started) for build and download options.

- **Local transcription.** Switch Whisper models in Settings and adjust CPU threads and batch size. Transcription uses word-level timestamps to split longer speech into readable passages.
- **Speaker diarization.** Label individual and overlapping voices locally. Keep original subtitles when their timing fits, or choose Whisper when it doesn't.
- **Video notes.** Review and edit properties and text, revisit a completed clip and reprocess it. Export edited notes before replacing saved results.
- **Installation and uninstallation.** [Windows Setup](setup/SETUP.md) prepares local tools and models. The [uninstaller](README.md#uninstallation) checks component ownership and reports remaining file locks.
- **Extension packaging.** Only the Chromium (Chrome / Edge) build is provided, producing a versioned ZIP. Windows Setup registers the native host for Chrome.

## Earlier releases

| Release | Change |
| --- | --- |
| [0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) | Setup detects unpacked Chrome extensions and keeps the selected ID when migrating legacy settings. The bundled `dist.zip` still reports extension version 0.1.0. |
| [0.1.2](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.2) | Setup can install Deno automatically. |
| [0.1.1](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.1) | Repair accepts the current Chrome ID. The native host can restart a stopped engine. |
| [0.1.0](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.0) | Initial public release. |
