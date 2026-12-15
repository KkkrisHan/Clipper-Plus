"""One in-memory operation, owned by the independent engine process."""
from copy import deepcopy
import math
import logging
import threading
import time
from types import GeneratorType
from uuid import uuid4

from .completed_store import canonical_url, markdown_fields
from .contracts import encode_message
from .errors import AppError
from .observability import phase, task_id as diagnostic_task_id

_log = logging.getLogger("videomind.engine")

TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}
WAITING_FOR_SUBTITLE_DECISION = "WAITING_FOR_SUBTITLE_DECISION"
WAITING_FOR_SUBTITLE_CHOICE = "WAITING_FOR_SUBTITLE_CHOICE"
WAITING_FOR_VIDEO_SOURCE = "WAITING_FOR_VIDEO_SOURCE"
VIDEO_SOURCE_TIMEOUT_SECONDS = 45
WAITING = {WAITING_FOR_SUBTITLE_DECISION, WAITING_FOR_SUBTITLE_CHOICE, WAITING_FOR_VIDEO_SOURCE}
STAGES = {"DOWNLOADING": "download", "TRANSCRIBING": "transcribe", "DIARIZING": "diarization"}


class JobManager:
    def __init__(self, on_completed=None):
        self._lock = threading.RLock()
        self._completion_lock = threading.Lock()
        self._task = None
        self._cancel = None
        self._waiting = None
        self._source_timer = None
        self._finished = {}
        self._on_completed = on_completed

    def _check_available(self):
        if self._task and self._task["state"] not in TERMINAL:
            raise AppError("TASK_BUSY", "Another task is active. Wait for it to finish or cancel it.", True)

    def start(self, kind, worker, source_url="", *, wait_for_source=False, replacement=None):
        with self._lock:
            self._check_available()
            self._cancel = threading.Event()
            self._source_key = canonical_url(source_url) if source_url else None
            self._finished.pop(self._source_key, None)
            self._task = {"task_id": uuid4().hex, "kind": kind, "source_url": source_url,
                          "state": WAITING_FOR_VIDEO_SOURCE if wait_for_source else "QUEUED", "stages": [],
                          "message": "Task queued.",
                          "result": None, "error": None}
            self._task["replacement"] = replacement
            identifier, cancel = self._task["task_id"], self._cancel
            self._started_at = time.monotonic()
            _log.info("task_id=%s kind=%s event=started state=%s", identifier, kind, self._task["state"])
            try:
                if wait_for_source:
                    self._waiting = worker
                    self._source_deadline = time.monotonic() + VIDEO_SOURCE_TIMEOUT_SECONDS
                    self._source_timer = threading.Timer(VIDEO_SOURCE_TIMEOUT_SECONDS, self._expire_video_source,
                                                         args=(identifier,))
                    self._source_timer.daemon = True
                    self._source_timer.start()
                else:
                    self._start_worker(identifier, worker, cancel)
            except Exception as exc:
                self._clear_source_timer()
                self._waiting = None
                error = AppError("WORKER_START_FAILED", "Could not start the task. Retry when resources are available.", True)
                self._fail(error, cancel)
                raise error from exc
            return identifier

    def _clear_source_timer(self):
        if self._source_timer is not None:
            self._source_timer.cancel()
            self._source_timer = None

    def _expire_video_source(self, identifier):
        with self._lock:
            if self._task["task_id"] == identifier and self._task["state"] == WAITING_FOR_VIDEO_SOURCE:
                self._clear_source_timer()
                self._waiting = None
                self._fail(AppError("VIDEO_SOURCE_TIMEOUT", "Timed out waiting for the browser to read the video source. Retry with the video tab open.", True), self._cancel)

    def _start_worker(self, identifier, worker, cancel, decision=None):
        threading.Thread(target=self._run, args=(identifier, worker, cancel, decision), daemon=True,
                         name=f"videomind-{self._task['kind']}").start()

    def _progress(self, identifier, state, progress, message, completed=False):
        with self._lock:
            task = self._task
            if (task["task_id"] != identifier or self._cancel.is_set() or task["state"] in TERMINAL
                    or task["state"] in WAITING or task["state"] == "GENERATING_MARKDOWN"):
                return
            previous = (task["state"], task["message"], deepcopy(task["stages"]))
            stages = task["stages"]
            running = stages[-1] if stages and stages[-1]["status"] == "running" else None
            name = STAGES.get(state)
            if name:
                if running is None:
                    if completed or any(stage["name"] == name for stage in stages):
                        return
                    running = {"name": name, "status": "running", "progress": None}
                    stages.append(running)
                elif running["name"] != name:
                    return
                if completed:
                    running.update(status="completed", mode="determinate", progress=100)
                elif progress is None or not math.isfinite(progress):
                    running["mode"] = "indeterminate"
                else:
                    running.update(mode="determinate", progress=max(running["progress"] or 0, min(99, int(progress))))
            elif state != "GENERATING_MARKDOWN":
                return
            task.update(state=state, message=message)
            if previous != (task["state"], task["message"], stages):
                _log.info("task_id=%s state=%s stage_status=%s progress=%s mode=%s", identifier, state,
                          running["status"] if running else "-",
                          running["progress"] if running else "-",
                          running.get("mode", "-") if running else "-")

    def _run(self, identifier, worker, cancel, decision):
        token = diagnostic_task_id.set(identifier)
        try:
            result = (worker if decision is not None
                      else worker(lambda *args: self._progress(identifier, *args), cancel))
            if isinstance(result, GeneratorType):
                steps = result
                try:
                    wait_for = steps.send(decision)
                except StopIteration as completed:
                    result = completed.value
                else:
                    with self._lock:
                        if not cancel.is_set():
                            self._waiting = steps
                            self._task.update(state=wait_for or WAITING_FOR_SUBTITLE_DECISION,
                                              message="Waiting for a subtitle decision.")
                            _log.info("task_id=%s state=%s", identifier, self._task["state"])
                            return
                    steps.close()
                    raise AppError("CANCELLED", "Task cancelled.")
            persists_clip = self._on_completed and self._task["kind"] == "transcription"
            public_result = result
            if persists_clip and isinstance(result, dict):
                public_result = {key: result[key] for key in ("result", "title", "markdown", "IsDiarization") if key in result}
            # Structured clips are size-checked against the merged result during persistence.
            structured_clip = persists_clip and isinstance(public_result, dict) and "result" in public_result
            if not structured_clip and len(encode_message(public_result)) > 850_000:
                raise AppError("MESSAGE_TOO_LARGE", "Result exceeds the native message limit. Clip a shorter source.")
            with self._completion_lock:
                if cancel.is_set():
                    raise AppError("CANCELLED", "Task cancelled.")
                # A concurrent cancel must win before persistence or observe completion after the cache commit.
                if persists_clip:
                    try:
                        with phase("result.persist_cache"):
                            stored = self._on_completed(identifier, self._task["source_url"], result)
                    except Exception as exc:
                        self._fail(exc, cancel)
                        return
                    if stored is not None:
                        public_result = {"result": stored, "IsDiarization": result.get("IsDiarization") is True}
                with self._lock:
                    self._task.update(state="COMPLETED", message="Task completed.", result=public_result)
                    self._remember_completion()
                    self._log_terminal()
        except Exception as exc:
            self._fail(exc, cancel)
        finally:
            diagnostic_task_id.reset(token)

    def _log_terminal(self):
        error = self._task.get("error") or {}
        _log.info("task_id=%s event=finished state=%s elapsed_s=%.3f error_code=%s",
                  self._task["task_id"], self._task["state"], time.monotonic() - self._started_at,
                  error.get("code", "-"))

    def _fail(self, exc, cancel):
        error = exc if isinstance(exc, AppError) else AppError("PROCESSING_FAILED", "The task failed. Check the installation and try again.")
        with self._lock:
            cancelled = error.code == "CANCELLED" or cancel.is_set()
            if cancelled:
                error = AppError("CANCELLED", "Task cancelled.")
                self._task["stages"] = []
            elif self._task["kind"] == "transcription":
                self._task["failed_at_ms"] = time.time_ns() / 1_000_000
            self._task.update(state="CANCELLED" if cancelled else "FAILED", message=error.message,
                              result=None, error=error.to_dict())
            self._remember_completion()
            self._log_terminal()

    def _remember_completion(self):
        if self._source_key:
            self._finished[self._source_key] = self._task | {"result": None}

    def status(self, identifier=None, *, include_result=True, structured=False, include_replacement=False):
        with self._lock:
            if identifier is not None and (not self._task or identifier != self._task["task_id"]):
                raise AppError("TASK_NOT_FOUND", "This task is no longer available.")
            if not self._task:
                return None
            task = self._task.copy()
            if not include_result:
                task["result"] = None
            if not include_replacement:
                task.pop("replacement")
            task = deepcopy(task)
            if not structured and task and task["kind"] == "transcription" and task["result"] and "result" in task["result"]:
                result = task["result"]
                result.update(markdown_fields(result.pop("result")))
            return task

    def status_for_source(self, source_key, *, include_replacement=False):
        with self._lock:
            if self._task and self._source_key == source_key:
                return self.status(include_result=False, include_replacement=include_replacement), True
            finished = self._finished.get(source_key)
            if finished:
                return deepcopy(finished if include_replacement else {k: v for k, v in finished.items() if k != "replacement"}), True
            return self.status(include_result=False), False

    def resolve(self, identifier, expected_state, decision):
        with self._lock:
            self.status(identifier, include_result=False)
            if expected_state == WAITING_FOR_VIDEO_SOURCE:
                if self._task["state"] == expected_state and time.monotonic() >= self._source_deadline:
                    self._expire_video_source(identifier)
                if self._task["state"] != expected_state:
                    raise AppError("TASK_NOT_FOUND", "This task is no longer waiting for a video source.")
            if self._task["state"] == expected_state and self._waiting is not None:
                waiting = self._waiting
                if expected_state == WAITING_FOR_VIDEO_SOURCE:
                    self._start_worker(identifier, lambda progress, cancel: waiting(progress, cancel, decision), self._cancel)
                    self._clear_source_timer()
                else:
                    self._start_worker(identifier, waiting, self._cancel, decision)
                self._waiting = None
                self._task.update(state="QUEUED", message="Preparing to resume processing.")
                _log.info("task_id=%s state=QUEUED event=resumed", identifier)
            return self.status(include_result=False)

    def cancel(self, identifier):
        with self._completion_lock, self._lock:
            self.status(identifier, include_result=False)
            if self._task["state"] not in TERMINAL:
                changed = self._task["state"] != "CANCELLING"
                self._cancel.set()
                self._task.update(state="CANCELLING", stages=[], message="Cancelling; waiting for worker cleanup.")
                if changed:
                    _log.info("task_id=%s state=CANCELLING", identifier)
            if self._waiting is not None:
                self._clear_source_timer()
                steps, self._waiting = self._waiting, None
                try:
                    if isinstance(steps, GeneratorType):
                        steps.close()
                finally:
                    self._fail(AppError("CANCELLED", "Task cancelled."), self._cancel)
            return self.status(include_result=False)
