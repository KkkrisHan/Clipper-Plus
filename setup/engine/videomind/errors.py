import errno
import logging
import re


_diagnostic_log = logging.getLogger("videomind.transcription")
_FFMPEG_MISSING = re.compile(
    r"\b(?:ffmpeg|ffprobe)(?: and (?:ffmpeg|ffprobe))? (?:is |are )?(?:not (?:found|installed|available)|missing)\b"
)


class AppError(Exception):
    """A safe error which can cross the native protocol boundary."""

    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable

    def to_dict(self):
        return {"code": self.code, "message": self.message, "retryable": self.retryable}


def _log_exception(stage, exc):
    """Log traceback frames and a redacted diagnostic without exception arguments."""
    import traceback
    frames = "\n".join(
        f'  File "{frame.filename}", line {frame.lineno}, in {frame.name}'
        for frame in traceback.extract_tb(exc.__traceback__)
    )[-12000:]
    _diagnostic_log.error("stage=%s exception_type=%s diagnostic=%s traceback_frames=\n%s",
                          stage, type(exc).__name__, _safe_diagnostic(exc), frames)


def _safe_diagnostic(exc):
    """Keep actionable exception text while removing URLs and credential fields."""
    text = str(exc)[:4000]
    text = re.sub(r"(?i)\b[a-z][a-z\d+.-]*://\S+", "[URL REDACTED]", text)
    quoted = r"""(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')"""
    # Header values can include whitespace, multiple cookies, and folded lines.
    text = re.sub(
        r"""(?i)(\b(?:proxy-authorization|authorization|set-cookie|cookie)\b['"]?[ \t]*[:=])"""
        r"[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*", r"\1 [REDACTED]", text,
    )
    text = re.sub(
        r"""(?i)(\b(?:api[_-]?key|token|password)\b['"]?[ \t]*[:=][ \t]*)"""
        rf"(?:{quoted}|[^\s,;]+)", r"\1[REDACTED]", text,
    )
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*", r"\1[REDACTED]", text)
    return text[:1500]


def classify_download_error(exc):
    """Classify the final failure without exposing yt-dlp's exception text."""
    pending, seen = [exc], set()
    rate_limited = False
    incomplete = False
    while pending:
        error = pending.pop()
        if not isinstance(error, BaseException) or id(error) in seen:
            continue
        if isinstance(error, AppError):
            return error
        seen.add(id(error))
        kind = type(error).__name__
        rate_limited |= kind == "HTTPError" and 429 in (getattr(error, "status", None), getattr(error, "code", None))
        incomplete |= kind == "ContentTooShortError"
        pending.extend((error.__cause__, getattr(error, "cause", None),
                        (getattr(error, "exc_info", None) or (None, None))[1]))

    text = str(exc).lower().replace("’", "'")
    records = re.split(r"(?m)^[ \t]*(error:|warning:|\[debug\])", text)
    failures = [message for prefix, message in zip(records[1::2], records[2::2]) if prefix == "error:"]
    text = failures[-1] if failures else records[0]
    if re.search(r"sign in to confirm you(?:'re| are) not a bot", text) or any(term in text for term in (
            "requires human verification", "youtube is requiring a captcha challenge before playback",
    )):
        return AppError("VIDEO_BOT_VERIFICATION_REQUIRED", "The video platform requires human verification. The video is temporarily unavailable.")
    if re.search(r"\b(?:private video|(?:this |the )?video is private|members-only video|video is members-only)\b", text) or re.search(
            r"\b(?:do not|don't) have permission to (?:access|watch|view) (?:this|the) video\b", text):
        return AppError("VIDEO_ACCESS_DENIED", "You do not have permission to access this video.")
    if re.search(r"\b(?:sign in|log in|login required|authentication (?:is )?required) to (?:access|watch|view) (?:this|the) video\b", text) or re.search(
            r"\b(?:this|the) video (?:requires (?:a )?(?:sign[- ]in|log[- ]?in|authentication)|is only available to registered users)\b", text):
        return AppError("VIDEO_AUTHENTICATION_REQUIRED", "You need to sign in to access this video.")
    if "no space left" in text or "disk full" in text:
        return AppError("INSUFFICIENT_DISK_SPACE", "There is not enough disk space to process this video.")
    if any(term in text for term in ("no supported javascript runtime", "no supported js runtime", "javascript runtime is not available")):
        return AppError("YOUTUBE_JS_RUNTIME_MISSING", "YouTube needs the Deno runtime. Run Clipper Plus Setup to install or repair it.")
    if any(term in text for term in ("js challenge", "javascript challenge", "challenge solving failed", "challenge solver")):
        return AppError("YOUTUBE_JS_CHALLENGE_FAILED", "YouTube's JavaScript check could not be solved. Verify Deno and yt-dlp-ejs in Setup.", True)
    if "yt-dlp-ejs" in text or "ejs scripts" in text or "no ejs" in text:
        return AppError("YOUTUBE_EJS_MISSING", "YouTube challenge scripts are missing. Run Setup to repair yt-dlp[default].")
    if "po token" in text or "pot provider" in text:
        return AppError("YOUTUBE_PO_TOKEN_REQUIRED", "YouTube requires a PO Token for this format. Try another available format or video.", True)
    if _FFMPEG_MISSING.search(text):
        return AppError("FFMPEG_UNAVAILABLE", "FFmpeg and FFprobe must be installed and available on PATH.")
    if "unsupported url" in text:
        return AppError("UNSUPPORTED_URL", "This page is not a supported video page.")
    if any(term in text for term in ("no video formats", "requested format is not available")):
        return AppError("VIDEO_FORMAT_UNAVAILABLE", "No supported video or audio format is available.")
    if incomplete or re.search(
            r"\b(?:download (?:is )?incomplete|incomplete (?:video )?download|did not get any data blocks"
            r"|content too short \(expected \d+ bytes and served \d+\b)", text):
        return AppError("VIDEO_DOWNLOAD_INCOMPLETE", "The video download is incomplete.", True)
    network_failure = any(term in text for term in (
        "timed out", "timeout", "connection reset", "temporary failure", "name or service not known",
    ))
    restricted = any(term in text for term in ("has been removed", "not available in your country"))
    if re.search(r"\b(?:http(?: error| status(?: code)?)?[: ]+429|too many requests|rate[ -]limit(?:ed| exceeded| reached))\b", text) or (
            rate_limited and not (network_failure or restricted)):
        return AppError("VIDEO_RATE_LIMITED", "The video platform is rate limiting requests. Please try again later.", True)
    if restricted or "video unavailable" in text or "this video is unavailable" in text:
        return AppError("VIDEO_UNAVAILABLE", "This video is unavailable or restricted by its publisher.")
    if network_failure or "urlopen error" in text or "urllib error" in text:
        return AppError("VIDEO_NETWORK_ERROR", "The video service or network did not respond. Try again.", True)
    return AppError("VIDEO_DOWNLOAD_FAILED", "Failed to download the video.", True)


def _safe_error(exc, phase):
    if isinstance(exc, AppError):
        return exc
    if isinstance(exc, (ModuleNotFoundError, ImportError)):
        return AppError("SETUP_REQUIRED", "A video processing dependency is missing. Run setup.")
    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
        return AppError("INSUFFICIENT_DISK_SPACE", "There is not enough disk space to process this video.")
    if phase == "download":
        return classify_download_error(exc)
    # Only the safe message crosses the application error boundary.
    text = str(exc).lower()
    if "no space left" in text or "disk full" in text:
        return AppError("INSUFFICIENT_DISK_SPACE", "There is not enough disk space to process this video.")
    if phase == "processing":
        return AppError("PROCESSING_FAILED", "Failed to process the video.", True)
    if "unsupported url" in text or "no video formats" in text:
        return AppError("UNSUPPORTED_URL", "This page does not provide a supported video.")
    if any(token in text for token in ("unavailable", "not available", "removed", "404", "geo-restricted")):
        return AppError("VIDEO_UNAVAILABLE", "This video is unavailable.")
    if "ffmpeg" in text or "ffprobe" in text:
        return AppError("FFMPEG_UNAVAILABLE", "FFmpeg and FFprobe must be installed and available on PATH.")
    if phase == "model":
        return AppError("WHISPER_MODEL_FAILED", "The Whisper model could not be downloaded or loaded. Check the model and device settings.", True)
    if phase == "transcription":
        return AppError("TRANSCRIPTION_FAILED", "Speech recognition failed. Check the Whisper device and compute type.", True)
    return AppError("DOWNLOAD_FAILED", "Audio download failed. Check the video URL and network connection.", True)
