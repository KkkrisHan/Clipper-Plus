import contextlib
import io
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

from faster_whisper.utils import available_models
from huggingface_hub.errors import LocalEntryNotFoundError

from videomind import whisper_models
from videomind.api import Application
from videomind.config import load_config, save_whisper_model
from videomind.errors import AppError
from videomind.runtime import atomic_json, runtime_paths


class PreparationTests(unittest.TestCase):
    def test_supported_model_names_match_installed_faster_whisper(self):
        self.assertLessEqual(whisper_models.MODELS.keys(), set(available_models()))

    def test_cache_reuse_and_incomplete_cache_download_only_selected_model(self):
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory)
            for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
                (snapshot / name).write_bytes(b"fixture")
            with patch("huggingface_hub.snapshot_download", return_value=directory) as download, \
                    patch.object(whisper_models, "load_model") as load, contextlib.redirect_stdout(io.StringIO()):
                load.return_value.feature_extractor.mel_filters.shape = (80,)
                load.return_value.model.n_mels = 80
                self.assertEqual(whisper_models._prepare("base", local_only=False), 0)
                download.assert_called_once()
                self.assertTrue(download.call_args.kwargs["local_files_only"])
                load.assert_called_once_with(directory, cpu_threads=8, local_files_only=False)
                download.reset_mock()
                (snapshot / "model.bin").write_bytes(b"")

                def from_hub(repo, **kwargs):
                    self.assertEqual(repo, "Systran/faster-whisper-base")
                    if not kwargs["local_files_only"]:
                        self.assertTrue(kwargs["force_download"])
                        (snapshot / "model.bin").write_bytes(b"fixture")
                    return directory

                download.side_effect = from_hub
                self.assertEqual(whisper_models._prepare("base", local_only=True), whisper_models.CACHE_MISS)
                self.assertEqual(whisper_models._prepare("base", local_only=False), 0)
                self.assertEqual([call.kwargs["local_files_only"] for call in download.call_args_list], [True, True, False])

    def test_worker_loads_the_prepared_snapshot_without_a_network_lookup(self):
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory)
            for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
                (snapshot / name).write_bytes(b"fixture")
            with patch("huggingface_hub.snapshot_download", return_value=directory) as download, \
                    patch("faster_whisper.WhisperModel") as constructor:
                whisper_models.load_model("base", cpu_threads=8)
                download.assert_called_once()
                self.assertTrue(download.call_args.kwargs["local_files_only"])
                constructor.assert_called_once_with(directory, device="cpu", compute_type="int8",
                                                    cpu_threads=8, local_files_only=False)

    def test_legacy_model_uses_existing_faster_whisper_loader(self):
        with patch.object(whisper_models, "load_model") as load, contextlib.redirect_stdout(io.StringIO()):
            load.return_value.feature_extractor.mel_filters.shape = (80,)
            load.return_value.model.n_mels = 80
            self.assertEqual(whisper_models._prepare("custom-model", local_only=False), 0)
            load.assert_called_once_with("custom-model", cpu_threads=8, local_files_only=False)

    def test_large_v3_requires_matching_preprocessor(self):
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory)
            for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt"):
                (snapshot / name).write_bytes(b"fixture")
            with patch("huggingface_hub.snapshot_download", return_value=directory), \
                    patch.object(whisper_models, "load_model") as load, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(whisper_models._prepare("large-v3", local_only=True), whisper_models.CACHE_MISS)
                load.assert_not_called()
                (snapshot / "preprocessor_config.json").write_bytes(b"fixture")
                load.return_value.feature_extractor.mel_filters.shape = (80,)
                load.return_value.model.n_mels = 128
                with self.assertRaisesRegex(ValueError, "preprocessor does not match"):
                    whisper_models._prepare("large-v3", local_only=True)

    def test_failed_download_is_reported_before_model_loading(self):
        with patch("huggingface_hub.snapshot_download", side_effect=[LocalEntryNotFoundError("miss"), OSError("network")]), \
                patch.object(whisper_models, "load_model") as load, contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(whisper_models._prepare("medium", local_only=False), whisper_models.DOWNLOAD_FAILED)
            load.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows PowerShell launch")
    def test_powershell_opens_only_on_cache_miss(self):
        for codes, expected in (([0], None), ([3, 0], None), ([3, 2], "CANCELLED"),
                                ([3, 4], "WHISPER_DOWNLOAD_FAILED"), ([1], "WHISPER_MODEL_FAILED")):
            with self.subTest(codes=codes), patch.object(whisper_models.subprocess, "run",
                    side_effect=[Mock(returncode=code) for code in codes]) as run:
                if expected is None:
                    whisper_models.prepare_model(Path("python.exe"), "tiny", confirm_download=True)
                else:
                    with self.assertRaises(AppError) as thrown:
                        whisper_models.prepare_model(Path("python.exe"), "tiny", confirm_download=True)
                    self.assertEqual(thrown.exception.code, expected)
                self.assertEqual(len(run.call_args_list), len(codes))
                self.assertIn("--local-only", run.call_args_list[0].args[0])
                if len(codes) == 2:
                    self.assertEqual(run.call_args.args[0][0], "powershell.exe")
                    self.assertEqual(run.call_args.kwargs["creationflags"], subprocess.CREATE_NEW_CONSOLE)
                    self.assertEqual(run.call_args.kwargs["env"]["CLIPPER_WHISPER_MODEL"], "tiny")


class ConfigurationSwitchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.paths = runtime_paths(temp.name)
        environment = patch.dict(os.environ, {"VIDEOMIND_CONFIG": str(self.paths.auth),
                                             "CLIPPER_PLUS_PROJECT_ROOT": str(self.paths.project_root)})
        environment.start()
        self.addCleanup(environment.stop)
        atomic_json(self.paths.auth, {"version": 1, "language": "en",
            "storage": {"original_dir": str(self.paths.originals)},
            "whisper": {"model": "base", "device": "cpu", "compute_type": "int8", "language": "ja"},
            "transcription": {"batch_size": 8, "cpu_threads": 8}})

    def call(self, app, command, **payload):
        return app.handle({"id": "model-test", "type": command, "payload": payload})

    def wait(self, app, kind="model"):
        end = time.monotonic() + 3
        while time.monotonic() < end:
            configuration = self.call(app, "GET_CONFIGURATION")["data"]["whisper"]
            task = configuration["switch"] if kind == "model" else app.jobs.status()
            if task["state"] in {"COMPLETED", "FAILED", "CANCELLED"}:
                return configuration, task
            time.sleep(.01)
        self.fail(f"Timed out waiting for {kind} task")

    def test_switch_is_independent_of_transcription_and_next_job_reads_disk(self):
        started, finish, preparing, verified = (threading.Event() for _ in range(4))
        observed = []

        def transcribe(url, metadata, config, progress, cancel, **kwargs):
            started.set()
            self.assertTrue(finish.wait(3))
            observed.append(config.copy())
            return {"title": "Transcript", "markdown": "Transcript"}

        def prepare(*args, **kwargs):
            preparing.set()
            self.assertTrue(verified.wait(3))

        app = Application(transcriber=transcribe)
        self.assertEqual(self.call(app, "START_TRANSCRIPTION", url="https://example.com/a")["status"], "accepted")
        self.assertTrue(started.wait(3))
        with patch("videomind.api.prepare_model", side_effect=prepare):
            self.assertEqual(self.call(app, "SWITCH_WHISPER_MODEL", model="small")["status"], "accepted")
            self.assertTrue(preparing.wait(3))
            try:
                self.assertEqual(self.call(app, "SWITCH_WHISPER_MODEL", model="tiny")["error"]["code"], "TASK_BUSY")
                self.assertEqual(load_config()["whisper"]["model"], "base")
            finally:
                verified.set()
            configuration, task = self.wait(app)
            self.assertEqual(task["state"], "COMPLETED")
            self.assertEqual(configuration["model"], "small")
        self.assertEqual(app.jobs.status()["state"], "QUEUED")
        finish.set()
        self.assertEqual(self.wait(app, "transcription")[1]["state"], "COMPLETED")

        restarted = Application(transcriber=transcribe)
        self.assertEqual(self.call(restarted, "GET_CONFIGURATION")["data"]["whisper"]["model"], "small")
        self.assertEqual(self.call(restarted, "START_TRANSCRIPTION", url="https://example.com/b")["status"], "accepted")
        self.assertEqual(self.wait(restarted, "transcription")[1]["state"], "COMPLETED")
        self.assertEqual([config["model"] for config in observed], ["base", "small"])
        self.assertTrue(all(config["device"] == "cpu" and config["compute_type"] == "int8"
                            and config["language"] == "ja" for config in observed))

    def test_config_commit_retries_a_temporary_windows_sharing_violation(self):
        sharing_violation = PermissionError("Windows sharing violation")
        sharing_violation.winerror = 32
        app = Application()
        attempts = iter((False, True))

        def replace(target, config):
            if not next(attempts):
                raise sharing_violation
            atomic_json(target, config)

        with patch("videomind.api.prepare_model") as prepare, \
                patch("videomind.config.atomic_json", side_effect=replace) as write:
            self.assertEqual(self.call(app, "SWITCH_WHISPER_MODEL", model="tiny")["status"], "accepted")
            configuration, task = self.wait(app)
            self.assertEqual(task["state"], "COMPLETED")
            self.assertEqual(configuration["model"], "tiny")
        prepare.assert_called_once()
        self.assertEqual(write.call_count, 2)

    @unittest.skipUnless(os.name == "nt", "Windows config replacement")
    def test_real_windows_config_reader_temporarily_blocks_atomic_commit(self):
        with self.paths.auth.open(encoding="utf-8") as reader:
            blocked = []

            def replace(target, config):
                try:
                    atomic_json(target, config)
                except PermissionError as exc:
                    blocked.append(exc.winerror)
                    reader.close()
                    raise

            with patch("videomind.config.atomic_json", side_effect=replace):
                save_whisper_model("tiny", "base")
        self.assertEqual(len(blocked), 1)
        self.assertIn(blocked[0], {5, 32})
        self.assertEqual(load_config()["whisper"]["model"], "tiny")

    def test_failed_or_cancelled_switch_keeps_config_and_rejects_unknown_models(self):
        app = Application()
        initial = self.paths.auth.read_bytes()
        response = self.call(app, "SWITCH_WHISPER_MODEL", model="some/foreign-repo")
        self.assertEqual(response["error"]["code"], "WHISPER_MODEL_INVALID")
        for code in ("CANCELLED", "WHISPER_DOWNLOAD_FAILED", "WHISPER_MODEL_FAILED"):
            with self.subTest(code=code), patch("videomind.api.prepare_model", side_effect=AppError(code, "Test error")):
                self.assertEqual(self.call(app, "SWITCH_WHISPER_MODEL", model="tiny")["status"], "accepted")
                configuration, task = self.wait(app)
                self.assertEqual(task["error"]["code"], code)
                self.assertEqual(configuration["model"], "base")
                self.assertEqual(self.paths.auth.read_bytes(), initial)
