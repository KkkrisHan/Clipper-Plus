import os
from pathlib import Path
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from load_diarization import PACKAGE, _download_models, uninstall_diarization
from videomind.api import Application
from videomind.config import load_config, save_diarization, write_config
from videomind.diarization_setup import run_diarization_setup
from videomind.errors import AppError
from videomind.jobs import TERMINAL
from videomind.speaker_diarize import MODEL_FILES


class DiarizationSettingsTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.auth = self.root / "runtime" / "auth.json"
        self.auth.parent.mkdir()
        self.enterContext(patch.dict(os.environ, CLIPPER_PLUS_PROJECT_ROOT=str(self.root),
                                     VIDEOMIND_CONFIG=str(self.auth)))
        write_config(self.auth, {"version": 2, "storage": {"original_dir": str(self.root)},
                                 "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}})
        self.app = Application()
        self.setup = self.enterContext(patch("videomind.api.run_diarization_setup"))

    def request(self, command, **payload):
        return self.app.handle({"id": "settings", "type": command, "payload": payload, "protocol_version": 2})

    def toggle(self, enabled, **options):
        return self.request("SET_DIARIZATION", enabled=enabled, **options)

    def configuration(self):
        return self.request("GET_CONFIGURATION")["data"]

    def finish(self, response):
        self.assertEqual(response["status"], "accepted", response)
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            task = self.configuration()["diarization_task"]
            if task["state"] in TERMINAL:
                self.assertEqual(task["task_id"], response["data"]["task_id"])
                return task
            time.sleep(.01)
        self.fail("Speaker diarization task never finished.")

    def test_keep_models_then_enable_with_local_validation(self):
        save_diarization(True)
        models = self.auth.parent / "diarization"
        models.mkdir()
        self.assertTrue(self.configuration()["IsDiarization"])
        self.assertEqual(self.toggle(False)["data"], {"IsDiarization": False})
        self.setup.assert_not_called()
        self.assertTrue(models.is_dir())
        self.assertIs(load_config()["IsDiarization"], False)
        self.setup.return_value = True
        self.assertEqual(self.finish(self.toggle(True))["state"], "COMPLETED")
        self.setup.assert_called_once_with("check")
        self.assertIs(load_config()["IsDiarization"], True)

    def test_missing_models_keep_setting_disabled_until_successful_install(self):
        save_diarization(False)
        self.setup.return_value = False
        self.assertEqual(self.finish(self.toggle(True))["result"], {"needs_install": True})
        self.assertIs(load_config()["IsDiarization"], False)
        release = threading.Event()
        self.setup.side_effect = lambda _operation: release.wait(3)
        try:
            response = self.toggle(True, maintenance=True)
            self.assertFalse(self.configuration()["IsDiarization"])
            self.assertEqual(self.configuration()["diarization_task"]["kind"], "install")
            self.assertEqual(self.toggle(True, maintenance=True)["error"]["code"], "DIARIZATION_BUSY")
        finally:
            release.set()
        self.assertEqual(self.finish(response)["state"], "COMPLETED")
        self.assertIs(load_config()["IsDiarization"], True)
        self.assertEqual([call.args for call in self.setup.call_args_list], [("check",), ("install",)])

    def test_failure_and_cancellation_keep_disabled_and_allow_retry(self):
        self.setup.side_effect = [AppError("DIARIZATION_SETUP_FAILED", "PLDA access denied."),
                                  AppError("CANCELLED", "Console closed."), None]
        for code in ("DIARIZATION_SETUP_FAILED", "CANCELLED"):
            task = self.finish(self.toggle(True, maintenance=True))
            self.assertEqual(task["error"]["code"], code)
            self.assertFalse(self.configuration()["IsDiarization"])
        self.assertEqual(self.finish(self.toggle(True, maintenance=True))["state"], "COMPLETED")
        self.assertTrue(self.configuration()["IsDiarization"])

    def test_uninstall_rejects_active_video_and_preserves_disabled_value_on_error(self):
        release = threading.Event()
        save_diarization(True)
        def transcribe(_progress, _cancel):
            release.wait(3)
            return {"title": "Test", "markdown": "# Test"}

        self.app.jobs.start("transcription", transcribe, source_url="https://example.com/video")
        try:
            self.assertEqual(self.toggle(False, maintenance=True)["error"]["code"], "DIARIZATION_VIDEO_BUSY")
            self.assertTrue(self.configuration()["IsDiarization"])
            self.setup.assert_not_called()
        finally:
            release.set()
        deadline = time.monotonic() + 3
        while self.app.jobs.status()["state"] not in TERMINAL and time.monotonic() < deadline:
            time.sleep(.01)
        self.assertIn(self.app.jobs.status()["state"], TERMINAL)

        def uninstall(operation):
            self.assertEqual(operation, "uninstall")
            self.assertIs(load_config()["IsDiarization"], False)
            raise AppError("DIARIZATION_SETUP_FAILED", "File is in use.")

        self.setup.side_effect = uninstall
        self.assertEqual(self.finish(self.toggle(False, maintenance=True))["error"]["message"], "File is in use.")
        self.assertFalse(self.configuration()["IsDiarization"])
        self.setup.side_effect = None
        self.assertEqual(self.finish(self.toggle(False, maintenance=True))["state"], "COMPLETED")


class DiarizationSetupTests(unittest.TestCase):
    def test_uninstall_keeps_shared_and_transitive_packages(self):
        with tempfile.TemporaryDirectory() as root:
            models = Path(root) / "diarization"
            models.mkdir()
            (models / "model").touch()
            home_cache = Path(root) / "hub"
            home_cache.mkdir()
            distributions = [SimpleNamespace(name=name, requires=requires) for name, requires in (
                (PACKAGE, ["scipy>=1.10", "numpy", "pyannote.core", "kaldi-native-fbank"]),
                ("scipy", ["numpy"]), ("pyannote.core", ["pandas"]), ("kaldi_native_fbank", None),
                ("other-app", ["scipy", "onnxruntime", "av"]), ("pandas", ["numpy"]),
            )]

            def uninstall(command):
                self.assertEqual(command, [sys.executable, "-m", "pip", "--no-input", "uninstall", "-y",
                                           "kaldi-native-fbank", "pyannote-core", PACKAGE])
                distributions[:] = [dist for dist in distributions
                                    if dist.name not in {PACKAGE, "pyannote.core", "kaldi_native_fbank"}]
                return SimpleNamespace(returncode=0)

            with patch("load_diarization.metadata.distributions", side_effect=lambda: distributions), \
                    patch("load_diarization.find_spec", return_value=None), \
                    patch("load_diarization.subprocess.run", side_effect=uninstall) as run:
                uninstall_diarization(models)
                run.assert_called_once()
            self.assertFalse(models.exists())
            self.assertTrue(home_cache.exists())

    def test_noninteractive_gated_download_reports_missing_credentials(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ), \
                patch("huggingface_hub.get_token", return_value=None), \
                patch("load_diarization._prompt_token") as prompt:
            with self.assertRaisesRegex(RuntimeError, "Hugging Face login"):
                _download_models(Path(root), MODEL_FILES[2:3], interactive=False)
            prompt.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows console")
    def test_install_uses_interactive_console_and_reports_specific_failure(self):
        with tempfile.TemporaryDirectory(prefix="Clipper Plus ") as root, \
                patch.dict(os.environ, CLIPPER_PLUS_PROJECT_ROOT=root):
            setup = Path(root) / "setup"
            setup.mkdir()
            (setup / "load_diarization.py").write_text(
                "import pathlib, sys\n"
                "assert sys.argv[1].endswith('diarization')\n"
                "assert '--non-interactive' not in sys.argv\n"
                "result = pathlib.Path(sys.argv[sys.argv.index('--result-file') + 1])\n"
                "if '--uninstall' in sys.argv:\n"
                "    result.write_text('Test: file in use.')\n"
                "    sys.exit(1)\n"
                "result.write_text('')\n", encoding="utf-8")
            run_diarization_setup("install")
            with self.assertRaisesRegex(AppError, "Test: file in use"):
                run_diarization_setup("uninstall")
