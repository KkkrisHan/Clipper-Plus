import logging
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

from videomind.observability import ChangeOnlyFileHandler, phase


class ObservabilityTests(unittest.TestCase):
    def test_adjacent_duplicates_and_repeated_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "engine.log"
            handler = ChangeOnlyFileHandler(path, encoding="utf-8")
            logger = logging.Logger("observability-test")
            logger.addHandler(handler)
            try:
                logger.info("poll")
                logger.info("poll")
                logger.info("changed")
                logger.info("poll")
                logger.error("failure")
                logger.error("failure")
            finally:
                handler.close()
            self.assertEqual(path.read_text(encoding="utf-8").splitlines(),
                             ["poll", "changed", "poll", "failure", "failure repeated_occurrence=2"])

    def test_worker_reports_phase_and_duration_without_payload(self):
        connection = Mock()
        with phase("whisper.load_model", connection=connection):
            pass
        events = [call.args[0] for call in connection.send.call_args_list]
        self.assertEqual(events[0], ("phase", ("whisper.load_model", "started", None, None)))
        self.assertEqual(events[1][1][:2], ("whisper.load_model", "completed"))
        self.assertGreaterEqual(events[1][1][2], 0)

    def test_failure_reports_type_not_exception_message(self):
        connection = Mock()
        with self.assertRaises(ValueError):
            with phase("download.prepare", connection=connection):
                raise ValueError("private input")
        event = connection.send.call_args_list[-1].args[0]
        self.assertEqual(event[1][:2], ("download.prepare", "failed"))
        self.assertEqual(event[1][3], "ValueError")
        self.assertNotIn("private input", repr(event))
