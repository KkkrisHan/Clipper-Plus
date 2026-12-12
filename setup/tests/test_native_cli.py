"""Exercise the actual bridge entry point, not just its frame helper."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from videomind.native_host import configure_frozen_installation, read_message, write_message, _configuration_response


class NativeEntryTests(unittest.TestCase):
    def test_frozen_host_uses_installed_project_path(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root) / "project"
            host = project / "runtime" / "host"
            host.mkdir(parents=True)
            executable = host / "videomind-host" / "videomind-host.exe"
            configuration = project / "runtime" / "auth.json"
            ffmpeg_bin = project / "setup" / ".tools" / "ffmpeg-9.1" / "bin"
            ffmpeg_bin.mkdir(parents=True)
            (host / "config-location.txt").write_text(str(configuration), encoding="utf-8")
            from unittest.mock import patch
            with patch.dict(os.environ, {"PATH": "existing-path"}, clear=True):
                configure_frozen_installation(executable)
                self.assertEqual(os.environ["CLIPPER_PLUS_PROJECT_ROOT"], str(project.resolve()))
                self.assertEqual(os.environ["VIDEOMIND_CONFIG"], str(configuration))
                self.assertEqual(os.environ["PATH"], str(ffmpeg_bin) + os.pathsep + "existing-path")

    def invoke(self, configuration, origin, request_type="GET_CONFIGURATION", payload=None, extra_env=None):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "auth.json"
            if configuration is not None:
                path.write_text(json.dumps(configuration), encoding="utf-8")
            frame = io.BytesIO()
            write_message(frame, {"id": "correlated", "type": request_type, "payload": payload or {}})
            environment = dict(os.environ, VIDEOMIND_CONFIG=str(path))
            if extra_env:
                environment.update(extra_env)
            # Keep the bridge local: these tests must never depend on a running Engine.
            snippet = ("import sys; from unittest.mock import patch; "
                       "import videomind.native_host as host; "
                       "patch.object(host, '_engine_running', return_value=False).start(); "
                       "host.main(sys.argv[1:])")
            result = subprocess.run([sys.executable, "-c", snippet, origin], input=frame.getvalue(), capture_output=True, env=environment, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            return read_message(io.BytesIO(result.stdout))

    def test_missing_config_error_carries_request_id(self):
        response = self.invoke(None, "chrome-extension://" + "a" * 32 + "/")
        self.assertEqual(response["id"], "correlated")
        self.assertEqual(response["error"]["code"], "SETUP_REQUIRED")

    def test_unregistered_origin_is_rejected_before_engine_contact(self):
        with tempfile.TemporaryDirectory() as root:
            config = {"version": 1, "language": "en", "storage": {"original_dir": root}, "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}, "service": {"extension_id": "a" * 32}}
            response = self.invoke(config, "chrome-extension://" + "b" * 32 + "/")
            self.assertEqual(response["id"], "correlated")
            self.assertEqual(response["error"]["code"], "NATIVE_ORIGIN_DENIED")

    def test_configuration_payload_comes_from_auth_json(self):
        with tempfile.TemporaryDirectory() as root:
            config = {"version": 1, "language": "en", "storage": {"original_dir": root},
                      "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"},
                      "IsDiarization": True, "service": {"extension_id": "a" * 32}}
            response = self.invoke(config, "chrome-extension://" + "a" * 32 + "/")
            self.assertEqual(response["status"], "ok", response)
            data = response["data"]
            self.assertEqual(data["protocol_version"], 2)
            self.assertEqual(data["language"], "en")
            self.assertEqual(data["whisper"]["model"], "base")
            self.assertIsNone(data["whisper"]["switch"])
            self.assertTrue(data["IsDiarization"])
            self.assertEqual(data["transcription"], {"batch_size": 8, "cpu_threads": 8})
            self.assertIsNone(data["diarization_task"])

    def test_configuration_payload_initializes_missing_resource_fields_in_auth_json(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "auth.json"
            config = {"version": 1, "language": "en", "storage": {"original_dir": root},
                      "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}}
            path.write_text(json.dumps(config), encoding="utf-8")
            from unittest.mock import patch
            with patch.dict(os.environ, {"VIDEOMIND_CONFIG": str(path)}):
                response = _configuration_response(config, "settings")
            self.assertEqual(response["data"]["transcription"], {"batch_size": 8, "cpu_threads": 8})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["transcription"],
                             {"batch_size": 8, "cpu_threads": 8})

    def test_pending_migration_is_read_without_engine(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root) / "project"
            migration = project / "runtime" / "migration" / "extension-settings.json"
            migration.parent.mkdir(parents=True)
            envelope = {"schema": 1, "status": "pending", "consent": True, "id": "migration-id",
                        "vaults": ["Notes"], "templates": []}
            migration.write_text(json.dumps(envelope), encoding="utf-8")
            config = {"version": 1, "language": "en", "storage": {"original_dir": root},
                      "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"},
                      "service": {"extension_id": "a" * 32}}
            response = self.invoke(config, "chrome-extension://" + "a" * 32 + "/",
                                   "GET_PENDING_SETTINGS_MIGRATION",
                                   extra_env={"CLIPPER_PLUS_PROJECT_ROOT": str(project)})
            self.assertEqual(response["status"], "ok", response)
            self.assertEqual(response["data"]["migration"]["id"], "migration-id")

    def test_complete_migration_is_written_without_engine(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root) / "project"
            migration = project / "runtime" / "migration" / "extension-settings.json"
            migration.parent.mkdir(parents=True)
            envelope = {"schema": 1, "status": "pending", "consent": True, "id": "migration-id",
                        "vaults": [], "templates": []}
            migration.write_text(json.dumps(envelope), encoding="utf-8")
            config = {"version": 1, "language": "en", "storage": {"original_dir": root},
                      "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"},
                      "service": {"extension_id": "a" * 32}}
            response = self.invoke(config, "chrome-extension://" + "a" * 32 + "/",
                                   "COMPLETE_SETTINGS_MIGRATION", {"id": "migration-id"},
                                   extra_env={"CLIPPER_PLUS_PROJECT_ROOT": str(project)})
            self.assertEqual(response["status"], "ok", response)
            self.assertEqual(response["data"], {"completed": True})
            self.assertEqual(json.loads(migration.read_text(encoding="utf-8"))["status"], "complete")


if __name__ == "__main__":
    unittest.main()
