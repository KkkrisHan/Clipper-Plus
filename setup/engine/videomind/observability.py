"""Redacted, change-based engine diagnostics; workers relay events to the parent."""
from contextlib import contextmanager
from contextvars import ContextVar
from copy import copy
import logging
from logging.handlers import RotatingFileHandler
import time

task_id = ContextVar("diagnostic_task_id", default="-")
_log = logging.getLogger("videomind.engine")


class ChangeOnlyFileHandler(RotatingFileHandler):
    """Compare adjacent effective records under the handler's existing lock."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._previous = None
        self._occurrences = 0

    def emit(self, record):
        # Exclude the wall-clock timestamp, but retain severity, logger and exception.
        key = (record.levelno, record.name, record.getMessage(),
               record.exc_text, record.stack_info,
               repr(record.exc_info) if record.exc_info else None)
        if key == self._previous:
            self._occurrences += 1
            if record.levelno < logging.WARNING:
                return
            # Independent repeated failures are never silently discarded.
            record = copy(record)
            record.msg = "%s repeated_occurrence=%d"
            record.args = (key[2], self._occurrences)
        else:
            self._previous = key
            self._occurrences = 1
        super().emit(record)


def phase_event(stage, event, elapsed=None, error_type=None):
    if elapsed is None:
        _log.info("task_id=%s phase=%s event=%s", task_id.get(), stage, event)
    elif error_type is None:
        _log.info("task_id=%s phase=%s event=%s elapsed_s=%.3f",
                  task_id.get(), stage, event, elapsed)
    else:
        _log.warning("task_id=%s phase=%s event=%s elapsed_s=%.3f exception_type=%s",
                     task_id.get(), stage, event, elapsed, error_type)


@contextmanager
def phase(stage, *, connection=None):
    """Time a real call without logging input paths, URLs, or transcript content."""
    def report(event, elapsed=None, error_type=None):
        value = (stage, event, elapsed, error_type)
        if connection is None:
            phase_event(*value)
        else:
            connection.send(("phase", value))

    started = time.monotonic()
    report("started")
    try:
        yield
    except BaseException as exc:
        report("failed", time.monotonic() - started, type(exc).__name__)
        raise
    else:
        report("completed", time.monotonic() - started)
