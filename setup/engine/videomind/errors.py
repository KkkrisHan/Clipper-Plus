import errno
import logging
import re


_diagnostic_log = logging.getLogger("videomind.transcription")


class AppError(Exception):
    """A safe error which can cross the native protocol boundary."""

    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable

    def to_dict(self):
        return {"code": self.code, "message": self.message, "retryable": self.retryable}


def _log_exception(stage, exc):
    """Log traceback frames but never exception text, arguments, URLs, or headers."""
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
    text = re.sub(r"https?://[^\s'\"<>]+", "[URL REDACTED]", text, flags=re.IGNORECASE)
    text = re.sub(r"(?i)(authorization\s*:\s*)(?:bearer\s+)?[^\s,;]+",
                  r"\1[REDACTED]", text)
    text = re.sub(r"(?i)(authorization|cookie|set-cookie|api[_-]?key|token|password)(\s*[:=]\s*)([^\s,;]+)",
                  r"\1\2[REDACTED]", text)
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*", r"\1[REDACTED]", text)
    return text[:1500]


def _safe_error(exc, phase):
    if isinstance(exc, AppError):
        return exc
    if isinstance(exc, (ModuleNotFoundError, ImportError)):
        return AppError("SETUP_REQUIRED", "A video processing dependency is missing. Run setup.")
    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
        return AppError("INSUFFICIENT_DISK_SPACE", "There is not enough disk space to process this video.")
    # Used only to classify; original text is never returned or logged.
    text = str(exc).lower()
    if "no space left" in text or "disk full" in text:
        return AppError("INSUFFICIENT_DISK_SPACE", "There is not enough disk space to process this video.")
    if "unsupported url" in text or "no video formats" in text:
        return AppError("UNSUPPORTED_URL", "This page does not provide a supported video.")
    if any(token in text for token in ("sign in", "login", "authentication", "private video", "401", "403")):
        return AppError("VIDEO_AUTHENTICATION_REQUIRED", "This video requires authentication or access permission.")
    if any(token in text for token in ("unavailable", "not available", "removed", "404", "geo-restricted")):
        return AppError("VIDEO_UNAVAILABLE", "This video is unavailable.")
    if "ffmpeg" in text or "ffprobe" in text:
        return AppError("FFMPEG_UNAVAILABLE", "FFmpeg and FFprobe must be installed and available on PATH.")
    if phase == "model":
        return AppError("WHISPER_MODEL_FAILED", "The Whisper model could not be downloaded or loaded. Check the model and device settings.", True)
    if phase == "transcription":
        return AppError("TRANSCRIPTION_FAILED", "Speech recognition failed. Check the Whisper device and compute type.", True)
    return AppError("DOWNLOAD_FAILED", "Audio download failed. Check the video URL and network connection.", True)
