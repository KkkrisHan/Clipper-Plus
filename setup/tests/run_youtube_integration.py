"""Opt-in unauthenticated download and transcription probe."""
import argparse
from hashlib import file_digest
from importlib.metadata import version
from pathlib import Path
import shutil
import tempfile
import threading

import av
from faster_whisper.audio import decode_audio

from videomind.downloader import _download_worker, _validate_url, classify_download_error
from videomind.errors import _safe_diagnostic
from videomind.workflow import _run_child, process_video

VIDEO_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"


def probe_decode(url, service_config):
    with tempfile.TemporaryDirectory(prefix="videomind-download-") as directory:
        result = _run_child(_download_worker, (_validate_url(url), directory, service_config),
                            threading.Event(), timeout=180)
        audio = Path(result["audio"])
        with audio.open("rb") as file:
            sha256 = file_digest(file, "sha256").hexdigest()
        with av.open(str(audio), mode="r", metadata_errors="ignore") as media:
            container = media.format.name
            codec = media.streams.audio[0].codec_context.name
        samples = decode_audio(str(audio), sampling_rate=16000)
        if not len(samples):
            raise SystemExit("FAIL: the downloaded media decoded to no audio samples.")
        print(f"Downloaded {audio}, {audio.stat().st_size} bytes, SHA-256 {sha256}.")
        print(f"Container {container}; audio codec {codec}; decoded {len(samples)} samples at 16 kHz.")
    if audio.exists():
        raise SystemExit("FAIL: the downloaded audio was not cleaned.")
    print("PASS: original media download, faster-whisper audio decode and cleanup.")


def probe_transcription(url, service_config):
    with tempfile.TemporaryDirectory(prefix="videomind-full-pipeline-") as directory:
        result = process_video(url, {}, {"model": "base", "device": "cpu", "compute_type": "int8"},
                               lambda *args: None, threading.Event(), temp_root=directory,
                               service_config=service_config)
        if not result.get("segments") or not result.get("markdown", "").strip():
            raise SystemExit("FAIL: the complete VideoMind pipeline returned no transcript.")
        print(f"Transcript segments: {len(result['segments'])}; Markdown characters: {len(result['markdown'])}.")
        if list(Path(directory).iterdir()):
            raise SystemExit("FAIL: temporary audio was not cleaned after transcription.")
    print("PASS: complete VideoMind original media-to-Whisper pipeline.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default=VIDEO_URL, help="Public media URL")
    parser.add_argument("--decode-only", action="store_true", help="Verify download and decode without loading a model")
    args = parser.parse_args()
    print("yt-dlp", version("yt-dlp"), "yt-dlp-ejs", version("yt-dlp-ejs"), "PyAV", av.__version__)
    runtime = shutil.which("deno")
    service_config = {"js_runtime_path": runtime} if runtime else {}
    if args.decode_only:
        probe_decode(args.url, service_config)
    else:
        probe_transcription(args.url, service_config)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        safe = classify_download_error(exc)
        raise SystemExit(f"FAIL: {safe.code}: {safe.message} ({type(exc).__name__}). "
                         f"Safe diagnostic: {_safe_diagnostic(exc)}.") from None
