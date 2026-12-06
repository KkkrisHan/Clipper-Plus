"""One in-memory operation, owned by the independent engine process."""
from copy import deepcopy
import threading
import time
from types import GeneratorType
from uuid import uuid4

from .completed_store import markdown_fields
from .contracts import encode_message
from .errors import AppError

TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}
WAITING_FOR_SUBTITLE_DECISION = "WAITING_FOR_SUBTITLE_DECISION"


class JobManager:
    def __init__(self, on_completed=None):
        self._lock = threading.RLock()
        self._completion_lock = threading.Lock()
        self._task = None
        self._cancel = None
        self._waiting = None
        self._on_completed = on_completed

    def _check_available(self):
        if self._task and self._task["state"] not in TERMINAL:
            raise AppError("TASK_BUSY", "Another task is active. Wait for it to finish or cancel it.", True)

    def start(self, kind, worker, source_url=""):
        with self._lock:
            self._check_available()
            self._cancel = threading.Event()
            self._task = {"task_id": uuid4().hex, "kind": kind, "source_url": source_url,
                          "state": "QUEUED", "progress": 0.0,
                          "message": "Task queued.",
                          "result": None, "error": None}
            identifier, cancel = self._task["task_id"], self._cancel
            self._start_worker(identifier, worker, cancel)
            return identifier

    def _start_worker(self, identifier, worker, cancel, decision=None):
        threading.Thread(target=self._run, args=(identifier, worker, cancel, decision), daemon=True,
                         name=f"videomind-{self._task['kind']}").start()

    def _progress(self, identifier, state, progress, message):
        if state not in {"DOWNLOADING", "TRANSCRIBING", "DIARIZING", "GENERATING_MARKDOWN"}:
            return
        with self._lock:
            if self._task["task_id"] == identifier:
                self._task.update(state=state, progress=max(0.0, min(1.0, float(progress))), message=message)

    def _run(self, identifier, worker, cancel, decision):
        try:
            result = (worker if decision is not None
                      else worker(lambda *args: self._progress(identifier, *args), cancel))
            if isinstance(result, GeneratorType):
                steps = result
                try:
                    steps.send(decision)
                except StopIteration as completed:
                    result = completed.value
                else:
                    with self._lock:
                        if not cancel.is_set():
                            self._waiting = steps
                            self._task.update(state=WAITING_FOR_SUBTITLE_DECISION,
                                              message="Waiting for a subtitle alignment decision.")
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
                # Keep cancellation and completion persistence linearizable: a
                # concurrent cancel either wins before this point or observes
                # the completed task after the cache commit.
                if persists_clip:
                    stored = self._on_completed(identifier, self._task["source_url"], result)
                    if stored is not None:
                        public_result = {"result": stored, "IsDiarization": result.get("IsDiarization") is True}
                with self._lock:
                    self._task.update(state="COMPLETED", progress=1.0, message="Task completed.", result=public_result)
        except Exception as exc:
            error = exc if isinstance(exc, AppError) else AppError("PROCESSING_FAILED", "The task failed. Check the installation and try again.")
            with self._lock:
                cache_errors = {"MARKDOWN_PERSISTENCE_FAILED", "MARKDOWN_STORE_UNAVAILABLE"}
                cancelled = error.code == "CANCELLED" or (cancel.is_set() and error.code not in cache_errors)
                self._task.update(state="CANCELLED" if cancelled else "FAILED", message="Task cancelled." if cancelled else error.message, result=None, error=AppError("CANCELLED", "Task cancelled.").to_dict() if cancelled else error.to_dict())
                if not cancelled and self._task["kind"] == "transcription":
                    self._task["failed_at_ms"] = time.time_ns() / 1_000_000

    def status(self, identifier=None, *, include_result=True, structured=False):
        with self._lock:
            if identifier is not None and (not self._task or identifier != self._task["task_id"]):
                raise AppError("TASK_NOT_FOUND", "This task is no longer available.")
            if self._task and not include_result:
                return deepcopy(self._task | {"result": None})
            task = deepcopy(self._task)
            if not structured and task and task["kind"] == "transcription" and task["result"] and "result" in task["result"]:
                result = task["result"]
                result.update(markdown_fields(result.pop("result")))
            return task

    def resolve_subtitle_alignment(self, identifier, use_whisper):
        with self._lock:
            self.status(identifier, include_result=False)
            if self._waiting is not None:
                self._start_worker(identifier, self._waiting, self._cancel, use_whisper)
                self._waiting = None
                state = "TRANSCRIBING" if use_whisper else "GENERATING_MARKDOWN"
                self._task.update(state=state, message="Preparing to resume subtitle processing.")
            return self.status()

    def cancel(self, identifier):
        with self._completion_lock, self._lock:
            self.status(identifier, include_result=False)
            if self._task["state"] not in TERMINAL:
                self._cancel.set()
                self._task["message"] = "Cancelling; waiting for worker cleanup."
            if self._waiting is not None:
                steps, self._waiting = self._waiting, None
                try:
                    steps.close()
                finally:
                    error = AppError("CANCELLED", "Task cancelled.")
                    self._task.update(state="CANCELLED", message=error.message, error=error.to_dict())
            return self.status()
