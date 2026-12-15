"""Run the cancellable video workflow and own its subprocesses and temporary files."""
from contextlib import ExitStack
import math
import multiprocessing as mp
import os
from pathlib import Path
import shutil
import signal
import stat
import tempfile
import threading
import time

from .clip_text import TRANSCRIPT_HEADING
from .diarization import diarize
from .downloader import _download_worker, _validate_url
from .errors import AppError, _diagnostic_log, _log_exception, _safe_diagnostic, _safe_error
from .get_result import _read_interval, _text_units, check_subtitle_alignment, get_result
from .transcription import _whisper_worker
from .observability import phase, phase_event


class _WorkerCleanupError(AppError):
    def __init__(self):
        super().__init__("VIDEO_WORKER_FAILED", "Could not confirm that all video workers stopped.", True)


def _cancelled(event):
    if event.is_set():
        raise AppError("CANCELLED", "Task cancelled.")


def _remove_readonly_file(remove, path, error_info):
    error = error_info[1]
    if os.name != "nt" or remove is not os.unlink or not isinstance(error, PermissionError):
        raise error
    info = os.lstat(path)
    attributes = info.st_file_attributes
    if (not stat.S_ISREG(info.st_mode) or attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not attributes & stat.FILE_ATTRIBUTE_READONLY):
        raise error
    os.chmod(path, stat.S_IWRITE)
    remove(path)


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


def _finish_windows_job(job):
    import pywintypes
    import win32api
    import win32con
    import win32event
    import win32job
    import winerror

    try:
        with ExitStack() as handles:
            # Seal the job before taking the snapshot of processes to wait on.
            limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
            basic = limits["BasicLimitInformation"]
            basic["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            basic["ActiveProcessLimit"] = 0
            win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
            process_handles = []
            for pid in win32job.QueryInformationJobObject(job, win32job.JobObjectBasicProcessIdList):
                try:
                    handle = win32api.OpenProcess(win32con.SYNCHRONIZE | win32con.PROCESS_QUERY_LIMITED_INFORMATION,
                                                  False, pid)
                except pywintypes.error as exc:
                    if exc.winerror != winerror.ERROR_INVALID_PARAMETER:
                        raise
                    continue
                handles.callback(handle.Close)
                if win32job.IsProcessInJob(handle, job):
                    process_handles.append(handle)

            win32job.TerminateJobObject(job, 1)
            deadline = time.monotonic() + 5
            for handle in process_handles:
                remaining_ms = max(0, math.ceil((deadline - time.monotonic()) * 1000))
                if win32event.WaitForSingleObject(handle, remaining_ms) != win32event.WAIT_OBJECT_0:
                    raise TimeoutError("A video worker process did not exit.")
    except (pywintypes.error, TimeoutError) as exc:
        _log_exception("video_worker_cleanup", exc)
        raise _WorkerCleanupError() from None
    finally:
        job.Close()  # Retain kill-on-close even if the explicit teardown fails.


def _child_entry(connection, ready, target, arguments):
    if os.name != "nt":
        os.setsid()
    ready.wait()  # Windows parent assigns job first: no untracked descendants.
    try:
        result = target(*arguments, connection)
        connection.send(("result", result))
    except BaseException as exc:
        error = _safe_error(exc, "download" if target is _download_worker else "processing")
        diagnostic_exc = exc.__cause__ or exc
        connection.send(("error", {"error": error.to_dict(),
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
    active_phases = {}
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
                    payload = value["error"]
                    _diagnostic_log.error("stage=%s error_code=%s exception_type=%s diagnostic=%s",
                                          value["stage"], payload["code"], value["diagnostic_type"],
                                          value["diagnostic"])
                    raise AppError(payload["code"], payload["message"], payload["retryable"])
                if kind == "phase":
                    stage, event, _, _ = value
                    if event == "started":
                        active_phases[stage] = time.monotonic()
                    else:
                        active_phases.pop(stage, None)
                    phase_event(*value)
                if kind == "progress" and on_progress:
                    on_progress(*value)
            elif not child.is_alive():
                raise AppError("VIDEO_WORKER_FAILED", "The video processing worker stopped unexpectedly.", True)
    finally:
        for stage, phase_started in active_phases.items():
            phase_event(stage, "interrupted", time.monotonic() - phase_started)
        try:
            if job is not None:
                _finish_windows_job(job)
            elif child.pid and child.is_alive():
                if os.name != "nt":
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                child.terminate()
        finally:
            try:
                if child.pid:
                    child.join(timeout=5)
                    if child.is_alive():
                        child.kill()
                        child.join(timeout=5)
                    if child.is_alive():
                        raise _WorkerCleanupError()
                    child.close()
            finally:
                receive.close()
                send.close()


def _diarize_worker(audio_path, _connection):
    try:
        return diarize(audio_path)
    except AppError:
        raise
    except Exception as exc:
        if isinstance(exc, (ImportError, FileNotFoundError)):
            raise AppError("SETUP_REQUIRED", "Speaker diarization is missing components. Run Setup.") from exc
        raise AppError("DIARIZATION_FAILED", "Speaker diarization failed. Check the installation and try again.", True) from exc


def validate_original_subtitles(subtitles):
    if not isinstance(subtitles, list) or not subtitles:
        raise AppError("INVALID_REQUEST", "Original subtitles must be a nonempty list.")
    try:
        for subtitle in subtitles:
            _read_interval(subtitle, "Original subtitle", required=False)
            if not isinstance(subtitle.get("text"), str) or not subtitle["text"].strip():
                raise ValueError
    except ValueError:
        raise AppError("INVALID_REQUEST", "Original subtitles need text and valid source timestamps when supplied.") from None


def _transcribe_audio(audio, whisper_config, on_progress, cancel_event):
    _cancelled(cancel_event)
    on_progress("TRANSCRIBING", None, "Loading Whisper and detecting the spoken language.")
    with phase("whisper.worker"):
        result = _run_child(_whisper_worker, (audio, whisper_config), cancel_event, on_progress, timeout=28800)
    _cancelled(cancel_event)
    try:
        with phase("whisper.validate_word_timestamps"):
            has_words = sum(1 for _ in _text_units(result, require_words=True))
    except (TypeError, ValueError):
        raise AppError("TRANSCRIPTION_FAILED", "Whisper did not return valid word-level timestamps.", True) from None
    if not has_words:
        raise AppError("NO_SPEECH_DETECTED", "No speech was detected in this video.")
    _cancelled(cancel_event)
    on_progress("TRANSCRIBING", None, "Transcription complete.", True)
    return result


def process_video(*args, **kwargs) -> dict:
    """Run a video without interactive decisions, e.g. from a standalone caller."""
    steps = process_video_steps(*args, **kwargs)
    try:
        next(steps)
    except StopIteration as completed:
        return completed.value
    finally:
        steps.close()
    raise AppError("SUBTITLE_ALIGNMENT_REQUIRED", "Original subtitles need a fallback decision before processing can continue.")


def process_video_steps(url: str, page_metadata: dict, whisper_config: dict,
                        on_progress, cancel_event: threading.Event, temp_root=None,
                        service_config=None, *, is_diarization=False, original_subtitles=None,
                        original_markdown_has_subtitles=False, original_markdown_subtitle_span=None):
    _cancelled(cancel_event)
    with phase("workflow.validate_input"):
        _validate_url(url)
        if not isinstance(page_metadata, dict) or not isinstance(whisper_config, dict):
            raise AppError("INVALID_REQUEST", "Video metadata and Whisper settings must be objects.")
        if original_subtitles is not None:
            validate_original_subtitles(original_subtitles)
    needs_whisper = original_subtitles is None
    have_transcribed = False
    transcribe_result = original_subtitles
    diarize_result = None
    audio = None
    video_metadata = {}
    directory = None
    try:
        try:
            if needs_whisper or is_diarization:
                with phase("download.prepare_environment"):
                    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
                        raise AppError("FFMPEG_UNAVAILABLE", "FFmpeg and FFprobe must be installed and available on PATH.")
                    if temp_root is not None:
                        Path(temp_root).mkdir(parents=True, exist_ok=True)
                    directory = tempfile.mkdtemp(prefix="videomind-", dir=temp_root)
                    if shutil.disk_usage(directory).free < 256 * 1024 * 1024:
                        raise AppError("INSUFFICIENT_DISK_SPACE", "At least 256 MB of free space is required to start processing.")
                _cancelled(cancel_event)
                on_progress("DOWNLOADING", None, "Downloading audio.")
                with phase("download.worker"):
                    downloaded = _run_child(_download_worker, (url, directory, service_config or {}), cancel_event, on_progress, timeout=7200)
                audio, video_metadata = downloaded["audio"], downloaded["metadata"]
                _cancelled(cancel_event)
                on_progress("DOWNLOADING", None, "Audio downloaded.", True)
            if needs_whisper:
                transcribe_result = _transcribe_audio(audio, whisper_config, on_progress, cancel_event)
                have_transcribed = True
            if is_diarization:
                _cancelled(cancel_event)
                on_progress("DIARIZING", None, "Identifying speakers.")
                diarize_result = _run_child(_diarize_worker, (audio,), cancel_event, on_progress, timeout=28800)
                _cancelled(cancel_event)
                on_progress("DIARIZING", None, "Speakers identified.", True)
            _cancelled(cancel_event)
            if (not have_transcribed and is_diarization
                    and not check_subtitle_alignment(transcribe_result, diarize_result)):
                use_whisper = yield
                _cancelled(cancel_event)
                if use_whisper:
                    transcribe_result = _transcribe_audio(audio, whisper_config, on_progress, cancel_event)
                    have_transcribed = True
                else:
                    diarize_result = None
            on_progress("GENERATING_MARKDOWN", None, "Preparing the transcript.")
            markers = []
            with phase("result.generate"):
                result = get_result(url, page_metadata, video_metadata, transcribe_result, diarize_result,
                                    original_subtitles=not have_transcribed,
                                    original_markdown_has_subtitles=original_markdown_has_subtitles,
                                    original_markdown_subtitle_span=original_markdown_subtitle_span,
                                    on_speaker_markers=markers.append)
            if result["content"] == TRANSCRIPT_HEADING:
                raise AppError("NO_SPEECH_DETECTED", "No speech was detected in this video.")
            return {"result": result, "IsDiarization": bool(markers),
                    **({"speaker_markers": markers[0]} if markers else {})}
        except _WorkerCleanupError:
            directory = None
            raise
        finally:
            if directory is not None:
                with phase("workflow.cleanup_temporary_audio"):
                    shutil.rmtree(directory, onerror=_remove_readonly_file)
    except OSError as exc:
        raise _safe_error(exc, "processing") from None
