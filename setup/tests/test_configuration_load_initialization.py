"""Tests for filling missing Whisper resource fields when Settings loads GET_CONFIGURATION."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from videomind.api import Application
from videomind.config import load_config, write_config


def configuration(root, resources=None):
    config = {"version": 2, "storage": {"original_dir": str(root)},
              "whisper": {"model": "small", "device": "cpu", "compute_type": "int8", "language": "auto"},
              "service": {"extension_id": "a" * 32}}
    if resources is not None:
        config["transcription"] = resources
    return config


class ConfigurationLoadInitializationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.auth = self.root / "runtime" / "auth.json"
        self.auth.parent.mkdir(parents=True)
        environment = patch.dict(os.environ, VIDEOMIND_CONFIG=str(self.auth),
                                 CLIPPER_PLUS_PROJECT_ROOT=str(self.root))
        environment.start()
        self.addCleanup(environment.stop)

    def load(self, resources=None):
        write_config(self.auth, configuration(self.root, resources))
        response = Application().handle({"id": "settings", "type": "GET_CONFIGURATION",
                                         "payload": {}, "protocol_version": 2})
        self.assertEqual(response["status"], "ok", response)
        return response["data"]["transcription"], json.loads(self.auth.read_text(encoding="utf-8"))

    def on_disk(self):
        return json.loads(self.auth.read_text(encoding="utf-8"))

    def test_both_missing_fields_are_filled_and_persisted(self):
        returned, written = self.load()
        self.assertEqual(returned, {"batch_size": 8, "cpu_threads": 8})
        self.assertEqual(written["transcription"], {"batch_size": 8, "cpu_threads": 8})
        self.assertEqual(load_config()["transcription"], {"batch_size": 8, "cpu_threads": 8})

    def test_only_missing_field_is_filled(self):
        returned, written = self.load({"cpu_threads": 17})
        self.assertEqual(returned, {"cpu_threads": 17, "batch_size": 8})
        self.assertEqual(written["transcription"], {"cpu_threads": 17, "batch_size": 8})
        returned, written = self.load({"batch_size": 21})
        self.assertEqual(returned, {"batch_size": 21, "cpu_threads": 8})
        self.assertEqual(written["transcription"], {"batch_size": 21, "cpu_threads": 8})

    def test_existing_values_are_kept_without_rewriting_other_fields(self):
        original = configuration(self.root, {"batch_size": 19, "cpu_threads": 11})
        write_config(self.auth, original)
        with patch("videomind.config.atomic_json") as write:
            response = Application().handle({"id": "settings", "type": "GET_CONFIGURATION",
                                             "payload": {}, "protocol_version": 2})
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual(response["data"]["transcription"], {"batch_size": 19, "cpu_threads": 11})
        self.assertEqual(self.on_disk(), original)
        write.assert_not_called()

    def test_write_failure_is_reported_without_a_successful_configuration(self):
        write_config(self.auth, configuration(self.root))
        original = self.auth.read_bytes()
        with patch("videomind.config.atomic_json", side_effect=OSError("config file is locked")):
            response = Application().handle({"id": "settings", "type": "GET_CONFIGURATION",
                                             "payload": {}, "protocol_version": 2})
        self.assertEqual(response["status"], "error", response)
        self.assertEqual(response["error"]["code"], "TRANSCRIPTION_CONFIGURATION_WRITE_FAILED")
        self.assertNotIn("data", response)
        self.assertEqual(self.auth.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
