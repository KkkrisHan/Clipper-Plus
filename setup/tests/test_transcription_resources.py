"""Lifecycle tests for Whisper resource parameters stored in runtime/auth.json."""
from contextlib import nullcontext
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from environment import YTDLP_VERSION
from videomind import transcription, whisper_models
from videomind.api import Application
from videomind.config import (TRANSCRIPTION_DEFAULTS, apply_transcription_defaults, load_config,
                              save_transcription_resources, transcription_resources, validate_config, write_config)
from videomind.errors import AppError

SETUP_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("clipper_setup_resources", SETUP_DIR / "main.py")
setup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(setup)


def base_config(root, resources=True):
    config = {"version": 2, "storage": {"original_dir": str(root)},
              "whisper": {"model": "small", "device": "cpu", "compute_type": "int8", "language": "auto"},
              "service": {"extension_id": "a" * 32}}
    if resources:
        config["transcription"] = dict(TRANSCRIPTION_DEFAULTS)
    return config


class ResourceTestCase(unittest.TestCase):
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
        write_config(self.auth, base_config(self.root))

    def on_disk(self):
        return json.loads(self.auth.read_text(encoding="utf-8"))


class ConfigResourceTests(ResourceTestCase):
    def test_default_initialization_rechecks_after_concurrent_explicit_write(self):
        from videomind.config import fresh_transcription_resources
        write_config(self.auth, base_config(self.root, resources=False))
        old = load_config()
        save_transcription_resources({"cpu_threads": 17, "batch_size": 19})
        with patch("videomind.config.load_config", side_effect=[old, load_config()]), \
                patch("videomind.config.write_config") as write:
            self.assertEqual(fresh_transcription_resources(), {"cpu_threads": 17, "batch_size": 19})
            write.assert_not_called()

    def test_missing_fields_and_sections_receive_canonical_defaults(self):
        without_section = base_config(self.root, resources=False)
        self.assertEqual(transcription_resources(without_section), {"batch_size": 8, "cpu_threads": 8})
        migrated = apply_transcription_defaults(without_section)
        self.assertEqual(migrated["transcription"], {"batch_size": 8, "cpu_threads": 8})
        partially = base_config(self.root)
        partially["transcription"] = {"cpu_threads": 17}
        self.assertEqual(apply_transcription_defaults(partially)["transcription"],
                         {"cpu_threads": 17, "batch_size": 8})

    def test_existing_values_are_preserved_by_migration(self):
        config = base_config(self.root)
        config["transcription"] = {"batch_size": 24, "cpu_threads": 3}
        apply_transcription_defaults(config)
        self.assertEqual(config["transcription"], {"batch_size": 24, "cpu_threads": 3})
        self.assertEqual(transcription_resources(config), {"batch_size": 24, "cpu_threads": 3})

    def test_invalid_types_and_ranges_are_rejected(self):
        for value in (True, False, 0, 33, -1, "8", 8.0, None, [], {}):
            with self.subTest(value=value), self.assertRaises(AppError) as caught:
                config = base_config(self.root)
                config["transcription"] = {"batch_size": value}
                validate_config(config)
            self.assertEqual(caught.exception.code, "SETUP_REQUIRED")
        for section in (8, [], "batch_size"):
            with self.subTest(section=section), self.assertRaises(AppError):
                config = base_config(self.root)
                config["transcription"] = section
                validate_config(config)

    def test_save_updates_one_field_and_preserves_everything_else(self):
        before = self.on_disk()
        self.assertEqual(save_transcription_resources({"batch_size": 16}),
                         {"batch_size": 16, "cpu_threads": 8})
        after = self.on_disk()
        self.assertEqual(after["transcription"], {"batch_size": 16, "cpu_threads": 8})
        for key, value in before.items():
            if key != "transcription":
                self.assertEqual(after[key], value)
        self.assertEqual(load_config()["transcription"]["batch_size"], 16)

    def test_save_adds_only_missing_fields_to_a_legacy_configuration(self):
        legacy = base_config(self.root, resources=False)
        write_config(self.auth, legacy)
        self.assertEqual(save_transcription_resources({"batch_size": 9}),
                         {"batch_size": 9, "cpu_threads": 8})
        self.assertEqual(self.on_disk()["transcription"], {"batch_size": 9, "cpu_threads": 8})

    def test_unchanged_value_does_not_write_the_configuration(self):
        with patch("videomind.config.atomic_json") as write:
            save_transcription_resources({"batch_size": 8})
        write.assert_not_called()

    def test_invalid_update_is_rejected_without_touching_the_file(self):
        original = self.auth.read_bytes()
        for payload in ({"batch_size": True}, {"cpu_threads": 0}, {"cpu_threads": 33},
                        {"batch_size": "8"}, {"batch_size": 8.5}, {}, {"unknown": 4}):
            with self.subTest(payload=payload), self.assertRaises(AppError) as caught:
                save_transcription_resources(payload)
            self.assertEqual(caught.exception.code,
                             "INVALID_REQUEST" if not payload or "unknown" in payload
                             else "TRANSCRIPTION_CONFIGURATION_INVALID")
            self.assertEqual(self.auth.read_bytes(), original)

    def test_write_failure_is_reported_instead_of_claiming_success(self):
        original = self.auth.read_bytes()
        failure = OSError("disk is locked")
        with patch("videomind.config.atomic_json", side_effect=failure), self.assertRaises(AppError) as caught:
            save_transcription_resources({"cpu_threads": 12})
        self.assertEqual(caught.exception.code, "TRANSCRIPTION_CONFIGURATION_WRITE_FAILED")
        self.assertEqual(self.auth.read_bytes(), original)

    def test_concurrent_updates_keep_both_parameters(self):
        barrier = threading.Barrier(2)
        failures = []

        def update(name, first, second):
            try:
                barrier.wait()
                save_transcription_resources({name: first})
                save_transcription_resources({name: second})
            except Exception as exc:  # pragma: no cover - surfaced by assertions
                failures.append(exc)

        threads = [threading.Thread(target=update, args=("batch_size", 11, 22)),
                   threading.Thread(target=update, args=("cpu_threads", 13, 26))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        self.assertEqual(failures, [])
        self.assertEqual(load_config()["transcription"], {"batch_size": 22, "cpu_threads": 26})


class SettingsBackendTests(ResourceTestCase):
    def request(self, command, **payload):
        return Application().handle({"id": "resources", "type": command, "payload": payload,
                                     "protocol_version": 2})

    def test_configuration_exposes_the_persisted_values(self):
        save_transcription_resources({"batch_size": 14, "cpu_threads": 7})
        response = self.request("GET_CONFIGURATION")
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual(response["data"]["transcription"], {"batch_size": 14, "cpu_threads": 7})

    def test_update_persists_one_value_and_returns_the_committed_values(self):
        response = self.request("SET_TRANSCRIPTION_RESOURCES", cpu_threads=19)
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual(response["data"]["transcription"], {"batch_size": 8, "cpu_threads": 19})
        self.assertEqual(self.on_disk()["transcription"], {"batch_size": 8, "cpu_threads": 19})
        self.assertEqual(self.request("GET_CONFIGURATION")["data"]["transcription"],
                         {"batch_size": 8, "cpu_threads": 19})

    def test_invalid_requests_are_rejected_and_leave_the_file_intact(self):
        original = self.auth.read_bytes()
        for payload in ({"batch_size": True}, {"cpu_threads": 64}, {"batch_size": 0}, {}, {"other": 4}):
            with self.subTest(payload=payload):
                response = self.request("SET_TRANSCRIPTION_RESOURCES", **payload)
                self.assertEqual(response["status"], "error", response)
                self.assertIn(response["error"]["code"],
                              {"INVALID_REQUEST", "TRANSCRIPTION_CONFIGURATION_INVALID"})
        self.assertEqual(self.auth.read_bytes(), original)


class RuntimeResourceTests(ResourceTestCase):
    def test_worker_reads_the_latest_persisted_values_without_a_hardcoded_fallback(self):
        write_config(self.auth, {**base_config(self.root), "transcription": {"batch_size": 19, "cpu_threads": 11}})
        library = Mock()
        upstream = [SimpleNamespace(start=0, end=1, text="Hello", words=[])]
        library.BatchedInferencePipeline.return_value.transcribe.return_value = (
            iter(upstream), Mock(duration=1))
        connection = Mock()
        with patch.dict("sys.modules", {"faster_whisper": library}), \
                patch("videomind.whisper_models._cached_snapshot", return_value=None):
            transcription._whisper_worker("audio.wav", {"model": "small"}, connection)
        library.WhisperModel.assert_called_once_with("small", device="cpu", compute_type="int8",
                                                     cpu_threads=11, local_files_only=False)
        library.BatchedInferencePipeline.return_value.transcribe.assert_called_once_with(
            "audio.wav", language=None, task="transcribe", multilingual=True, batch_size=19,
            beam_size=5, vad_filter=True, word_timestamps=True)

    def test_setup_validation_uses_the_same_cpu_thread_configuration(self):
        write_config(self.auth, {**base_config(self.root), "transcription": {"batch_size": 19, "cpu_threads": 11}})
        snapshot = Path(self.temp.name) / "snapshot"
        snapshot.mkdir()
        for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"):
            (snapshot / name).write_bytes(b"fixture")
        library = Mock()
        library.WhisperModel.return_value.feature_extractor.mel_filters.shape = (80,)
        library.WhisperModel.return_value.model.n_mels = 80
        with patch.dict("sys.modules", {"faster_whisper": library}), \
                patch("huggingface_hub.snapshot_download", return_value=str(snapshot)):
            self.assertEqual(whisper_models._prepare("tiny", local_only=True), 0)
        library.WhisperModel.assert_called_once_with(str(snapshot), device="cpu", compute_type="int8",
                                                     cpu_threads=11, local_files_only=True)

    def test_setup_validation_without_a_configuration_uses_the_canonical_initial_default(self):
        self.auth.unlink()
        snapshot = Path(self.temp.name) / "snapshot"
        snapshot.mkdir()
        for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"):
            (snapshot / name).write_bytes(b"fixture")
        library = Mock()
        library.WhisperModel.return_value.feature_extractor.mel_filters.shape = (80,)
        library.WhisperModel.return_value.model.n_mels = 80
        with patch.dict("sys.modules", {"faster_whisper": library}), \
                patch("huggingface_hub.snapshot_download", return_value=str(snapshot)):
            self.assertEqual(whisper_models._prepare("tiny", local_only=True), 0)
        self.assertEqual(library.WhisperModel.call_args.kwargs["cpu_threads"], 8)


class SetupMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.case = 0

    def install(self, existing=None):
        self.case += 1
        project = self.root / f"case-{self.case}"
        paths = setup.runtime_paths(project)
        if existing is not None:
            paths.auth.parent.mkdir(parents=True)
            write_config(paths.auth, existing)
        checks = {name: True for name in (
            "Windows 10/11", "Python 3.11-3.13", "FFmpeg", "FFprobe",
            "Project folder exists", "Project folder writable", "At least 3 GiB free")}

        def answer(label, default=""):
            return "yes" if label.startswith("Apply installation") else default

        with patch.object(setup, "SETUP", project / "setup"), \
                patch.object(setup, "runtime_paths", return_value=paths), \
                patch.object(setup, "legacy_config_path", return_value=project / "legacy-auth.json"), \
                patch.object(setup, "inspect_system", return_value=checks), \
                patch.object(setup, "detect_installation", return_value="Fresh Installation"), \
                patch.object(setup, "discover_chrome_extensions", return_value={}), \
                patch.object(setup, "ask", side_effect=answer), \
                patch.object(setup, "ensure_model_disk_space"), \
                patch.object(setup, "engine_maintenance", return_value=nullcontext()), \
                patch.object(setup, "query_logon_task", return_value={"exists": False}), \
                patch.object(setup, "select_whisper_model", return_value="small"), \
                patch.object(setup, "prepare_model"), \
                patch.object(setup, "inspect_python_dependencies",
                             return_value={"missing": [], "pip_check": True,
                                           "versions": {"yt-dlp": YTDLP_VERSION}}), \
                patch.object(setup, "ensure_python_environment",
                             return_value={"python": project / "python.exe", "pythonw": project / "pythonw.exe"}), \
                patch.object(setup, "_valid_deno", return_value=("C:/deno.exe", "2.9.8")), \
                patch.object(setup, "migrate_legacy_data", return_value={"copied": []}), \
                patch.object(setup, "verify_ytdlp_install", return_value=(YTDLP_VERSION, "0.8.0")), \
                patch.object(setup, "_select_option", return_value="No"), \
                patch.object(setup, "register_native_host"), \
                patch.object(setup, "ensure_engine_ready", return_value={"state": "READY"}), \
                patch.multiple(setup, _set_login_startup=Mock(), _stage_obsidian_migration=Mock()):
            self.assertEqual(setup.install("a" * 32), 0)
        return json.loads(paths.auth.read_text(encoding="utf-8"))

    def test_fresh_installation_initializes_both_parameters(self):
        self.assertEqual(self.install()["transcription"], {"batch_size": 8, "cpu_threads": 8})

    def test_existing_values_survive_setup_repair(self):
        config = base_config(self.root)
        config["transcription"] = {"batch_size": 23, "cpu_threads": 4}
        self.assertEqual(self.install(config)["transcription"], {"batch_size": 23, "cpu_threads": 4})

    def test_missing_fields_receive_defaults_during_migration(self):
        config = base_config(self.root)
        config["storage"]["summary_dir"] = "C:/legacy/summaries"
        config["transcription"] = {"batch_size": 15}
        migrated = self.install(config)
        self.assertEqual(migrated["transcription"], {"batch_size": 15, "cpu_threads": 8})
        self.assertNotIn("summary_dir", migrated["storage"])


if __name__ == "__main__":
    unittest.main()
