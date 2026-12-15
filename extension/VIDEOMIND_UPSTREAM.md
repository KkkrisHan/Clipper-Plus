# Clipper Plus upstream source and attribution

Source: https://github.com/obsidianmd/obsidian-clipper

Vendored commit: `6d56d618b00bd970aa738d6a7a61edee27783e81` (upstream version 1.7.1).
The upstream MIT license and copyright notices are preserved. Upstream templates,
properties, extraction, Reader, Highlighter, Interpreter, settings, and save flows
remain part of this independent project.

Clipper Plus adds local video subtitle extraction and transcription. These additions
are implemented under `src/videomind/` with a Chrome Native Messaging bridge to the
Windows background engine. Original video Markdown is rendered in the extension and
can be copied, downloaded through the browser or sent to Obsidian. Only the legacy
SAVE_ORIGINAL command writes to the configured local directory. There is no cloud AI summary feature.

Chrome and Edge share the Chromium build. Its manifest, `src/manifest.chromium.json`,
defines the extension name, action title, and independent Clipper Plus icon.
Existing Windows host IDs and task and pipe names are retained for compatibility.
Setup migrates legacy data from `%LOCALAPPDATA%\VideoMind` into the project's
`runtime/` directory while retaining the original files.

Run `npm ci` and `npm run build:chromium`. Load `dist_chromium/` unpacked in Chrome
or Edge and use the ID shown by that browser during Setup. The Native Messaging
host identifier remains `com.videomind.host` for compatibility.
