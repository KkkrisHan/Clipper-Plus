"""Original audio downloads and shared yt-dlp runtime options."""
import datetime as dt
import ipaddress
import os
from pathlib import Path
import re
import socket
import stat
from urllib.parse import urlsplit

from .errors import AppError, _diagnostic_log, _safe_diagnostic, _safe_error
from .errors import classify_download_error as classify_download_error
from .observability import phase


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
        "external_downloader": "native",
        # Native HLS can fall back to FFmpeg. Keep that path from opening network inputs.
        "external_downloader_args": {"ffmpeg_i": ["-protocol_whitelist", "pipe"]},
        "js_runtimes": js_runtime_options(service_config or {}),
        # Python extra installs EJS locally. Never fetch scripts on each video.
        "remote_components": [],
    }


class _QuietLogger:
    def debug(self, message): pass
    def warning(self, message): pass
    def error(self, message): pass


_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")
_IPV6_DOCUMENTATION = ipaddress.IPv6Network("3fff::/20")
_IPV4_PROTOCOL_ASSIGNMENTS = ipaddress.IPv4Network("192.0.0.0/24")


def _is_public_ip(address):
    if isinstance(address, ipaddress.IPv6Address):
        if (address.scope_id is not None or address.is_site_local or address.teredo or address.sixtofour
                or address in _IPV6_DOCUMENTATION):
            return False
        if address.ipv4_mapped is not None:
            address = address.ipv4_mapped
        elif address in _NAT64:
            address = ipaddress.IPv4Address(int(address) & 0xffffffff)
    # Older supported Python releases may classify part of this IANA block as global.
    if address in _IPV4_PROTOCOL_ASSIGNMENTS and str(address) not in {"192.0.0.9", "192.0.0.10"}:
        return False
    return address.is_global and not (address.is_multicast or address.is_reserved)


class _VideoDiagnostic(RuntimeError):
    pass


def _target_error(code, message, stage, host, reason, retryable=False):
    error = AppError(code, message, retryable)
    error.__cause__ = _VideoDiagnostic(f"stage={stage} host={host} reason={reason}")
    return error


def _video_target(url):
    """Parse a network URL and reject local names and addresses without resolving DNS."""
    try:
        if not isinstance(url, str) or re.search(r"[\x00-\x20\x7f]", url):
            raise ValueError()
        parsed = urlsplit(url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.port not in {None, 80, 443}
                or not re.fullmatch(r"(?:\[[^\[\]]+\]|[^:]+)(?::[0-9]+)?", parsed.netloc)):
            raise ValueError()
        name = parsed.hostname.encode("idna").decode("ascii").lower()
        if not re.fullmatch(r"[a-z0-9._:-]{1,253}\.?", name) or not name.rstrip("."):
            raise ValueError()
        host = name.rstrip(".")
    except ValueError:
        raise _target_error("INVALID_URL", "Enter a valid HTTP or HTTPS video URL.",
                            "url_validation", "unknown", "invalid_url")

    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if (host in {"localhost", "local", "internal"} or host.endswith((".localhost", ".local", ".internal"))
            or (address is not None and not _is_public_ip(address))):
        raise _target_error("VIDEO_DNS_NON_PUBLIC", "The video target is not a public network address.",
                            "url_validation", host, "non_public_target")
    return parsed, name, address


def _validate_url(url):
    try:
        if isinstance(url, str) and len(url) > 8192:
            raise _target_error("INVALID_URL", "Enter a valid HTTP or HTTPS video URL.",
                                "url_validation", "unknown", "url_too_long")
        _video_target(url)
    except AppError as exc:
        _diagnostic_log.warning("error_code=%s %s", exc.code, exc.__cause__)
        raise
    return url


def _public_addresses(host, port, address, route):
    if address is not None:
        return (str(address),)
    try:
        answers = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        reason = f"resolver_error errno={exc.errno}"
    else:
        addresses = [ipaddress.ip_address(answer[4][0]) for answer in answers]
        public = tuple(dict.fromkeys(str(ip) for ip in addresses if _is_public_ip(ip)))
        if public:
            return public
        if addresses:
            raise _target_error("VIDEO_DNS_NON_PUBLIC", "The video target has no public network address.",
                                "dns_resolution", host, f"no_public_answer count={len(addresses)} route={route}")
        reason = "empty_answer"
    raise _target_error("VIDEO_DNS_RESOLUTION_FAILED", "The video host name could not be resolved.",
                        "dns_resolution", host, f"{reason} route={route}", True)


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
        with phase("download.prepare", connection=connection):
            import av
            from .download_network import GuardedYoutubeDL
            options = yt_dlp_options(service_config)
            task_root = Path(directory).resolve(strict=True)
        completed_files: list[str] = []
        last = None

        def progress(data):
            nonlocal last
            total = data.get("total_bytes")
            downloaded = data.get("downloaded_bytes")
            percent = None
            if (data.get("status") == "downloading" and isinstance(total, int) and total > 0
                    and isinstance(downloaded, int) and 0 <= downloaded <= total):
                percent = min(99, downloaded * 100 // total)
            if percent != last:
                last = percent
                connection.send(("progress", ("DOWNLOADING", percent, "Downloading audio.")))

        options.update({"format": "bestaudio/best", "outtmpl": str(task_root / "audio.%(ext)s"),
                        "progress_hooks": [progress], "restrictfilenames": True,
                        "post_hooks": [completed_files.append]})
        with phase("download.extract_and_download", connection=connection):
            with GuardedYoutubeDL(options) as downloader:
                info = downloader.extract_info(url, download=True)
        with phase("download.validate_audio", connection=connection):
            audio = _downloaded_audio(task_root, completed_files)
            try:
                with audio.open("rb") as stream, av.open(stream, mode="r", metadata_errors="ignore",
                                                         options={"protocol_whitelist": ""}) as media:
                    if not media.streams.audio:
                        raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded media has no audio stream.")
            except av.error.FFmpegError:
                raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded audio is unreadable or uses an unsupported format.") from None
        with phase("download.normalize_metadata", connection=connection):
            return {"audio": str(audio), "metadata": _normalise_metadata(info, url)}
    except Exception as exc:
        error = _safe_error(exc, "download")
        diagnostic = error.__cause__
        if not isinstance(diagnostic, _VideoDiagnostic):
            try:
                host = _video_target(url)[1]
            except AppError:
                host = "unknown"
            cause = exc.__cause__ or getattr(exc, "cause", None) or exc
            diagnostic = _VideoDiagnostic(f"stage=yt_dlp_download host={host} error_type={type(cause).__name__}"
                                          f" diagnostic={_safe_diagnostic(exc)}")
        _diagnostic_log.error("error_code=%s %s", error.code, diagnostic)
        raise error from diagnostic


def _downloaded_audio(task_root: Path, completed_files: list[str]) -> Path:
    invalid = AppError("VIDEO_DOWNLOAD_INCOMPLETE", "The downloader did not provide one valid completed audio file.", True)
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
