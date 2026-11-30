"""Run the cancellable video workflow and own its subprocesses and temporary files."""
import multiprocessing as mp
import os
from pathlib import Path
import shutil
import signal
import tempfile
import threading
import time

from .downloader import _download_worker, _validate_url
from .errors import AppError, _diagnostic_log, _safe_diagnostic, _safe_error
from .get_result import get_result
from .transcription import _whisper_worker


def _cancelled(event):
    if event.is_set():
        raise AppError("CANCELLED", "Task cancelled.")


def _attach_job(pid):
    """Assign the waiting Windows child to a kill-on-close job before it starts."""
    if os.name != "nt":
        return None
    job = None
    try:
        import win32api
        import win32con
        import win32job
        job = win32job.CreateJobObject(None, "")
        info = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
        info["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, info)
        handle = win32api.OpenProcess(win32con.PROCESS_SET_QUOTA | win32con.PROCESS_TERMINATE, False, pid)
        try:
            win32job.AssignProcessToJobObject(job, handle)
        finally:
            handle.Close()
        return job
    except Exception:
        if job is not None:
            job.Close()
        raise AppError("SETUP_REQUIRED", "Windows process isolation is unavailable. Install pywin32 and restart the background engine.") from None


def _child_entry(connection, ready, target, arguments):
    if os.name != "nt":
        os.setsid()
    ready.wait()  # Windows parent assigns job first: no untracked descendants.
    try:
        result = target(*arguments, connection)
        connection.send(("result", result))
    except BaseException as exc:
        error = _safe_error(exc, "download")
        diagnostic_exc = exc.__cause__ or exc
        connection.send(("error", {"error": error.to_dict(), "exception_type": type(exc).__name__,
                                    "diagnostic_type": type(diagnostic_exc).__name__,
                                    "diagnostic": _safe_diagnostic(diagnostic_exc), "stage": getattr(target, "__name__", "worker")}))
    finally:
        connection.close()


def _run_child(target, arguments, cancel_event, on_progress=None, timeout=90):
    _cancelled(cancel_event)
    context = mp.get_context("spawn")
    receive, send = context.Pipe(duplex=False)
    ready = context.Event()
    child = context.Process(target=_child_entry, args=(send, ready, target, arguments))
    job = None
    started = time.monotonic()
    try:
        child.start()
        send.close()
        job = _attach_job(child.pid)
        ready.set()
        while True:
            _cancelled(cancel_event)
            if time.monotonic() - started > timeout:
                raise AppError("VIDEO_PROCESSING_TIMEOUT", "Video processing took too long. Try a shorter video.", True)
            if receive.poll(0.1):
                try:
                    kind, value = receive.recv()
                except EOFError:
                    raise AppError("VIDEO_WORKER_FAILED", "The video processing worker stopped unexpectedly.", True) from None
                if kind == "result":
                    _cancelled(cancel_event)
                    return value
                if kind == "error":
                    if isinstance(value, dict) and "error" in value:
                        payload = value["error"]
                        _diagnostic_log.error("stage=%s error_code=%s exception_type=%s diagnostic=%s",
                                              value.get("stage", "worker"), payload.get("code"),
                                              value.get("diagnostic_type", value.get("exception_type", "Exception")),
                                              value.get("diagnostic", ""))
                    else:  # Compatibility with an older spawned worker.
                        payload = value
                    raise AppError(payload["code"], payload["message"], payload.get("retryable", False))
                if kind == "progress" and on_progress:
                    on_progress(*value)
            elif not child.is_alive():
                raise AppError("VIDEO_WORKER_FAILED", "The video processing worker stopped unexpectedly.", True)
    finally:
        if job is not None:
            job.Close()  # Terminates child and all descendants, including FFmpeg.
        elif child.pid and child.is_alive():
            if os.name != "nt":
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            child.terminate()
        if child.pid:
            child.join(timeout=5)
            if child.is_alive():
                child.kill()
                child.join(timeout=5)
            child.close()
        receive.close()
        send.close()


def process_video(url: str, page_metadata: dict, whisper_config: dict,
                  on_progress, cancel_event: threading.Event, temp_root=None,
                  service_config=None) -> dict:
    _cancelled(cancel_event)
    _validate_url(url)
    if not isinstance(page_metadata, dict) or not isinstance(whisper_config, dict):
        raise AppError("INVALID_REQUEST", "Video metadata and Whisper settings must be objects.")
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise AppError("FFMPEG_UNAVAILABLE", "FFmpeg and FFprobe must be installed and available on PATH.")
    try:
        if temp_root is not None:
            Path(temp_root).mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="videomind-", dir=temp_root) as directory:
            if shutil.disk_usage(directory).free < 256 * 1024 * 1024:
                raise AppError("INSUFFICIENT_DISK_SPACE", "At least 256 MB of free space is required to start processing.")
            on_progress("DOWNLOADING", 0.01, "Downloading audio.")
            downloaded = _run_child(_download_worker, (url, directory, service_config or {}), cancel_event, on_progress, timeout=7200)
            _cancelled(cancel_event)
            on_progress("TRANSCRIBING", 0.5, "Loading Whisper and detecting the spoken language.")
            segments = _run_child(_whisper_worker, (downloaded["audio"], whisper_config), cancel_event, on_progress, timeout=28800)
            _cancelled(cancel_event)
            if not segments:
                raise AppError("NO_SPEECH_DETECTED", "No speech was detected in this video.")
            on_progress("GENERATING_MARKDOWN", 0.95, "Preparing the original Markdown.")
            return get_result(url, page_metadata, downloaded["metadata"], segments)
    except OSError as exc:
        raise _safe_error(exc, "download") from None
