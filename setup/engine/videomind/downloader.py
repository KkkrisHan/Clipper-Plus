"""Original audio downloads and shared yt-dlp runtime options."""
import datetime as dt
import ipaddress
import os
from pathlib import Path
import re
import socket
import stat
from urllib.parse import urlsplit

from .errors import AppError, _log_exception, _safe_error


def js_runtime_options(service_config):
    path = service_config.get("js_runtime_path") if isinstance(service_config, dict) else None
    if not path:
        return {"deno": {}}
    runtime = Path(path)
    if not runtime.is_absolute() or not runtime.is_file():
        raise AppError("YOUTUBE_JS_RUNTIME_MISSING", "Clipper Plus's configured Deno runtime is unavailable. Run Setup to repair it.")
    return {"deno": {"path": str(runtime)}}


def yt_dlp_options(service_config=None):
    return {
        "quiet": True, "no_warnings": True, "logger": _QuietLogger(),
        "noplaylist": True, "socket_timeout": 20, "retries": 2,
        "cachedir": False, "enable_file_urls": False,
        "js_runtimes": js_runtime_options(service_config or {}),
        # Python extra installs EJS locally. Never fetch scripts on each video.
        "remote_components": [],
    }


class _QuietLogger:
    def debug(self, message): pass
    def warning(self, message): pass
    def error(self, message): pass


def classify_download_error(exc, phase="download"):
    """Return safe actionable errors without retaining yt-dlp's private URL text."""
    if isinstance(exc, AppError):
        return exc
    kind = type(exc).__name__
    text = str(exc).lower()
    if any(term in text for term in ("no supported javascript runtime", "no supported js runtime", "javascript runtime is not available")):
        return AppError("YOUTUBE_JS_RUNTIME_MISSING", "YouTube needs the Deno runtime. Run Clipper Plus Setup to install or repair it.")
    if any(term in text for term in ("js challenge", "javascript challenge", "challenge solving failed", "challenge solver")):
        return AppError("YOUTUBE_JS_CHALLENGE_FAILED", "YouTube's JavaScript check could not be solved. Verify Deno and yt-dlp-ejs in Setup.", True)
    if "yt-dlp-ejs" in text or "ejs scripts" in text or "no ejs" in text:
        return AppError("YOUTUBE_EJS_MISSING", "YouTube challenge scripts are missing. Run Setup to repair yt-dlp[default].")
    if "po token" in text or "pot provider" in text:
        return AppError("YOUTUBE_PO_TOKEN_REQUIRED", "YouTube requires a PO Token for this format. Try another available format or video.", True)
    if "unsupported url" in text:
        return AppError("UNSUPPORTED_URL", "This page is not a supported video page.")
    if any(term in text for term in ("no video formats", "requested format is not available")):
        return AppError("VIDEO_FORMAT_UNAVAILABLE", "No supported video or audio format is available.")
    if any(term in text for term in ("private video", "sign in", "login required", "members-only", "authentication required")):
        return AppError("VIDEO_AUTHENTICATION_REQUIRED", "This video is private or YouTube requires sign-in or bot verification from this network.")
    if any(term in text for term in ("video unavailable", "has been removed", "this video is unavailable", "not available in your country")):
        return AppError("VIDEO_UNAVAILABLE", "This video is unavailable or restricted by its publisher.")
    if any(term in text for term in ("timed out", "timeout", "connection reset", "temporary failure", "name or service not known", "urlopen error", "urllib error")):
        return AppError("VIDEO_NETWORK_ERROR", "The video service or network did not respond. Try again.", True)
    if kind in {"HTTPError"} and getattr(exc, "code", None) in {401, 403}:
        return AppError("VIDEO_DOWNLOAD_FAILED", "The video server denied this download. This does not necessarily mean sign-in is required.", True)
    return AppError("VIDEO_DOWNLOAD_FAILED", "Video processing failed. Check the Clipper Plus diagnostic log for its safe error type and stage.", True)


def safe_video_host(url):
    try:
        return (urlsplit(url).hostname or "unknown")[:253]
    except (ValueError, TypeError):
        return "unknown"


def _validate_url(url):
    if not isinstance(url, str) or not url or len(url) > 8192:
        raise AppError("INVALID_URL", "Enter a valid public video URL.")
    try:
        parsed = urlsplit(url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.port not in {None, 80, 443}):
            raise ValueError()
        host = parsed.hostname.rstrip(".").lower()
        if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
            raise ValueError()
        addresses = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(item[4][0].split("%")[0]).is_global
                                for item in addresses):
            raise ValueError()
    except socket.gaierror:
        raise AppError("NETWORK_ERROR", "The video host could not be reached.", True) from None
    except (ValueError, TypeError):
        raise AppError("INVALID_URL", "Only public HTTP or HTTPS video URLs are allowed.") from None
    return url


def _normalise_metadata(info, url):
    fields = {"title": info.get("title"), "url": info.get("webpage_url") or url,
              "author": info.get("uploader") or info.get("channel") or info.get("creator"),
              "channel": info.get("channel"), "description": info.get("description"),
              "duration": info.get("duration"), "thumbnail": info.get("thumbnail"),
              "source": info.get("extractor_key") or info.get("extractor")}
    date = info.get("upload_date")
    if isinstance(date, str):
        try:
            fields["published"] = dt.datetime.strptime(date, "%Y%m%d").date().isoformat()
        except ValueError:
            pass
    return {key: value for key, value in fields.items() if value is not None and value != ""}


def _download_worker(url, directory, service_config, connection):
    try:
        import av
        import yt_dlp
        options = yt_dlp_options(service_config)
        task_root = Path(directory).resolve(strict=True)
        completed_files: list[str] = []
        last = -1

        def progress(data):
            nonlocal last
            total = data.get("total_bytes") or data.get("total_bytes_estimate")
            downloaded = data.get("downloaded_bytes", 0)
            percent = int(min(100, downloaded * 100 / total)) if total else 0
            if percent != last:
                last = percent
                connection.send(("progress", ("DOWNLOADING", 0.05 + 0.4 * percent / 100, "Downloading audio.")))

        options.update({"format": "bestaudio/best", "outtmpl": str(task_root / "audio.%(ext)s"),
                        "progress_hooks": [progress], "restrictfilenames": True,
                        "post_hooks": [completed_files.append]})
        with yt_dlp.YoutubeDL(options) as downloader:
            info = downloader.extract_info(url, download=True)
        audio = _downloaded_audio(task_root, completed_files)
        try:
            with av.open(str(audio), mode="r", metadata_errors="ignore") as media:
                if not media.streams.audio:
                    raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded media has no audio stream.")
        except av.error.FFmpegError:
            raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded audio is unreadable or uses an unsupported format.") from None
        return {"audio": str(audio), "metadata": _normalise_metadata(info, url)}
    except Exception as exc:
        error = (_safe_error(exc, "download") if isinstance(exc, ImportError)
                 else classify_download_error(exc, "download"))
        _log_exception(f"yt_dlp_download:{error.code}", exc)
        if error is exc:
            raise
        raise error from exc


def _downloaded_audio(task_root: Path, completed_files: list[str]) -> Path:
    invalid = AppError("DOWNLOAD_FAILED", "The downloader did not provide one valid completed audio file.", True)
    if len(completed_files) != 1 or not isinstance(completed_files[0], str):
        raise invalid
    audio = Path(completed_files[0])
    if audio.parent != task_root or (os.name == "nt" and ":" in audio.name):
        raise invalid
    suffixes = {suffix.casefold() for suffix in audio.suffixes}
    excluded = {".part", ".ytdl", ".temp", ".tmp", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}
    if suffixes & excluded or re.search(r"-frag\d+", audio.name, re.IGNORECASE):
        raise invalid
    try:
        info = audio.lstat()
    except (OSError, ValueError):
        raise invalid from None
    if (not stat.S_ISREG(info.st_mode) or info.st_size == 0 or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise invalid
    return audio
