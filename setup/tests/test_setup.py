"""Setup orchestration tests use isolated paths and never touch a real install."""
from contextlib import nullcontext
import importlib.util
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import MagicMock, patch
import xml.etree.ElementTree as ET
import zipfile

from videomind.config import legacy_config_path
from videomind.errors import AppError
from environment import (BASE_INSTALL_SPACE, MIB, MODEL_SPACE, YTDLP_VERSION,
                         ensure_model_disk_space, ensure_python_environment, inspect_python_dependencies,
                         install_requirements, ytdlp_version_key)

SETUP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SETUP_DIR))
from windows_integration import (_parse_schtasks_xml, configure_logon_task,
                                 query_logon_task, register_native_host, task_xml)
import windows_integration

_SPEC = importlib.util.spec_from_file_location("clipper_setup_test", SETUP_DIR / "main.py")
setup = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(setup)


def valid_config(version=2):
    value = {"version": version, "storage": {"original_dir": "C:/legacy/originals"},
             "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"},
             "service": {"extension_id": "a" * 32}}
    if version == 1:
        value["language"] = "zh-CN"
    return value


class InstallationDetectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.paths = setup.runtime_paths(self.root)
        self.setup_dir = self.root / "setup"
        self.python = self.setup_dir / ".build" / "venv" / "Scripts" / "python.exe"
        self.python.parent.mkdir(parents=True)
        self.python.write_bytes(b"fake python")
        self.stack = patch.multiple(setup, SETUP=self.setup_dir)
        self.stack.start()
        self.addCleanup(self.stack.stop)
        self.legacy = self.root / "legacy" / "auth.json"
        self.legacy.parent.mkdir()
        self.legacy_patch = patch.object(setup, "legacy_config_path", return_value=self.legacy)
        self.legacy_patch.start()
        self.addCleanup(self.legacy_patch.stop)

    def tearDown(self):
        self.temp.cleanup()

    def test_no_runtime_or_environment_is_fresh(self):
        self.python.unlink()
        self.assertEqual(setup.detect_installation(self.paths), "Fresh Installation")

    def test_legacy_configuration_is_upgrade_repair(self):
        self.legacy.write_text(json.dumps(valid_config(1)), encoding="utf-8")
        self.assertEqual(setup.detect_installation(self.paths), "Upgrade / Repair")

    def test_runtime_v2_configuration_is_existing(self):
        self.paths.root.mkdir()
        self.paths.auth.write_text(json.dumps(valid_config()), encoding="utf-8")
        with patch.object(setup, "inspect_python_dependencies",
                          return_value={"missing": [], "pip_check": True}):
            self.assertEqual(setup.detect_installation(self.paths), "Existing Installation")

    def test_invalid_configuration_is_broken(self):
        self.paths.root.mkdir()
        self.paths.auth.write_text("{}", encoding="utf-8")
        self.assertEqual(setup.detect_installation(self.paths), "Broken Installation")

    def test_missing_environment_or_configuration_is_partial(self):
        self.assertEqual(setup.detect_installation(self.paths), "Partial Installation")


class ExtensionIdSelectionTests(unittest.TestCase):
    def test_detects_current_unpacked_extension_and_ignores_stale_record(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            folder = root / "dist_chromium"
            folder.mkdir()
            (folder / "manifest.json").write_text(json.dumps({
                "name": "Clipper Plus", "manifest_version": 3, "permissions": ["nativeMessaging"],
            }), encoding="utf-8")
            profile = root / "User Data" / "Default"
            profile.mkdir(parents=True)
            (profile / "Secure Preferences").write_text(json.dumps({"extensions": {"settings": {
                "a" * 32: {"location": 4, "path": None},
                "b" * 32: {"location": 4, "path": str(folder), "disable_reasons": []},
            }}}), encoding="utf-8")
            self.assertEqual(setup.discover_chrome_extensions(root / "User Data"), {"b" * 32: folder})

    def test_existing_installation_uses_detected_extension_instead_of_stale_id(self):
        with patch.object(setup, "discover_chrome_extensions", return_value={"b" * 32: Path("dist_chromium")}), \
                patch.object(setup, "ask", side_effect=lambda _label, default="": default) as ask:
            selected = setup.select_extension_id(valid_config())
        self.assertEqual(selected, "b" * 32)
        self.assertEqual(ask.call_args.args[1], "b" * 32)

    def test_unverified_legacy_id_is_not_offered_as_default(self):
        with patch.object(setup, "discover_chrome_extensions", return_value={}), \
                patch.object(setup, "ask", return_value="b" * 32) as ask:
            selected = setup.select_extension_id(valid_config())
        self.assertEqual(selected, "b" * 32)
        self.assertEqual(ask.call_args.args[1], "")

    def test_explicit_extension_id_skips_prompt_and_is_validated(self):
        with patch.object(setup, "ask") as ask:
            self.assertEqual(setup.select_extension_id(valid_config(), "b" * 32), "b" * 32)
            with self.assertRaises(Exception) as raised:
                setup.select_extension_id(valid_config(), "invalid")
        self.assertEqual(getattr(raised.exception, "code", None), "INVALID_CONFIGURATION")
        ask.assert_not_called()


class WhisperMenuTests(unittest.TestCase):
    def setUp(self):
        self.output = io.StringIO()
        self.enterContext(patch("sys.stdout", self.output))
        self.enterContext(patch("sys.stdin", io.StringIO()))

    def console(self):
        # Cursor on the last row after the help line, as in a scrolled console.
        screen = MagicMock()
        screen.GetConsoleScreenBufferInfo.return_value = {
            "Window": types.SimpleNamespace(Left=0, Right=79, Top=0, Bottom=23),
            "Size": types.SimpleNamespace(X=80),
            "CursorPosition": types.SimpleNamespace(Y=23),
        }
        console = types.SimpleNamespace(STD_INPUT_HANDLE=-10, STD_OUTPUT_HANDLE=-11,
                                        GetStdHandle={-10: MagicMock(), -11: screen}.get,
                                        PyCOORDType=lambda x, y: (x, y), error=OSError)
        self.enterContext(patch.dict(sys.modules, {"win32console": console, "msvcrt": MagicMock()}))
        self.enterContext(patch.object(sys.stdin, "isatty", return_value=True))
        self.enterContext(patch.object(self.output, "isatty", return_value=True))
        cells = {}

        def read(count, position):
            x, y = position
            self.assertEqual((count, x), (1, 1))
            return cells.get(y, self.output.getvalue().splitlines()[y - 23][x])

        def write(char, position):
            x, y = position
            self.assertEqual(x, 1)
            cells[y] = char
            return 1

        screen.ReadConsoleOutputCharacter.side_effect = read
        screen.WriteConsoleOutputCharacter.side_effect = write
        return screen

    def test_fresh_default_and_arrow_navigation(self):
        screen = self.console()
        keys = iter("x\xe0K\xe0P\x00H\xe0H\xe0H\xe0H\xe0P\r")
        seen = []

        def read_key():
            key = next(keys)
            if key in {"\xe0", "\x00", "\r"}:
                markers = [screen.ReadConsoleOutputCharacter(1, (1, y)) for y in range(17, 22)]
                self.assertEqual(markers.count(">"), 1)
                seen.append(list(setup.MODELS)[markers.index(">")])
            return key

        self.assertEqual(setup.select_whisper_model(setup.DEFAULT_MODEL, read_key), "tiny")
        self.assertEqual(seen, ["small", "small", "medium", "small", "base", "tiny", "large-v3", "tiny"])
        display = self.output.getvalue()
        self.assertEqual(display.count("Select a Whisper model:"), 1)
        self.assertIn("Selected: tiny", display)
        self.assertNotIn("\x1b", display)

    def test_existing_and_legacy_model_are_selected_by_default(self):
        self.console()
        for model in ("small", "medium", "distil-large-v3"):
            with self.subTest(model=model):
                self.assertEqual(setup.select_whisper_model(model, lambda: "\r"), model)
                self.assertIn(f"> {model}", self.output.getvalue())

    def test_escape_and_interrupt_cancel_selection(self):
        self.console()
        for key in ("\x1b", "\x03"):
            with self.subTest(key=key), self.assertRaises(KeyboardInterrupt):
                setup.select_whisper_model("small", lambda: key)
        self.assertNotIn("Selected:", self.output.getvalue())

    def test_diarization_menu_defaults_to_yes_and_updates_in_place(self):
        screen = self.console()
        options = {"Yes": "Yes", "No": "No"}
        for keys, expected in (("\r", "Yes"), ("\xe0P\r", "No")):
            with self.subTest(expected=expected):
                self.assertEqual(setup._select_option("Use speaker diarization?", options, "Yes",
                                                      iter(keys).__next__), expected)
                self.assertIn(f"Selected: {expected}\n", self.output.getvalue())
        self.assertEqual(screen.ReadConsoleOutputCharacter(1, (1, 20)), " ")
        self.assertEqual(screen.ReadConsoleOutputCharacter(1, (1, 21)), ">")
        self.assertEqual(self.output.getvalue().count("Use speaker diarization?"), 2)
        self.assertNotIn("\x1b", self.output.getvalue())

    def test_redirected_streams_use_numbers_retry_invalid_input_and_keep_defaults(self):
        for stdin_tty, stdout_tty in ((False, True), (True, False), (False, False)):
            with self.subTest(stdin=stdin_tty, stdout=stdout_tty), \
                    patch("sys.stdin", io.StringIO("x\n0\n6\n2\n\n")), \
                    patch.object(sys.stdin, "isatty", return_value=stdin_tty), \
                    patch.object(self.output, "isatty", return_value=stdout_tty):
                self.assertEqual(setup.select_whisper_model("small"), "base")
                self.assertEqual(setup.select_whisper_model("custom"), "custom")
        self.assertIn("1=tiny, 2=base, 3=small", self.output.getvalue())
        self.assertNotIn("arrow keys", self.output.getvalue())
        self.assertNotIn("\x1b", self.output.getvalue())

    def test_eof_does_not_confirm_the_default(self):
        with self.assertRaises(AppError) as error:
            setup.select_whisper_model("small")
        self.assertEqual(error.exception.code, "CONSOLE_REQUIRED")

    def test_unavailable_screen_or_narrow_window_uses_number_prompt(self):
        screen = self.console()
        screen.GetConsoleScreenBufferInfo.return_value["Window"].Right = 35
        with patch("builtins.input", return_value="4"):
            self.assertEqual(setup.select_whisper_model("small"), "medium")
            screen.GetConsoleScreenBufferInfo.side_effect = OSError()
            self.assertEqual(setup.select_whisper_model("small"), "medium")
        screen.WriteConsoleOutputCharacter.assert_not_called()

    def test_changed_screen_falls_back_without_overwriting_other_rows(self):
        screen = self.console()
        screen.ReadConsoleOutputCharacter.side_effect = lambda *_: "?"
        with patch("builtins.input", return_value="2"):
            self.assertEqual(setup.select_whisper_model("small", iter("\xe0P").__next__), "base")
        screen.WriteConsoleOutputCharacter.assert_not_called()
        self.assertEqual(self.output.getvalue().count("Select a Whisper model:"), 1)


class LegacyExtensionMigrationTests(unittest.TestCase):
    def test_fresh_install_keeps_selected_id_after_copying_legacy_config(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root)
            paths = setup.runtime_paths(project)
            legacy = project / "legacy" / "auth.json"
            legacy.parent.mkdir()
            legacy_config = valid_config(version=1)
            legacy_config["ai"] = {"base_url": "legacy setting"}
            legacy_config["storage"]["summary_dir"] = "C:/legacy/summaries"
            legacy_config["whisper"]["language"] = "ja"
            legacy.write_text(json.dumps(legacy_config), encoding="utf-8")
            checks = {name: True for name in (
                "Windows 10/11", "Python 3.11-3.13", "FFmpeg", "FFprobe",
                "Project folder exists", "Project folder writable", "At least 3 GiB free")}

            def answer(label, default=""):
                if label.startswith("Current Clipper Plus Chrome Extension ID"):
                    return default
                if label.startswith("Apply installation or repair"):
                    self.assertEqual(default, "yes")
                    return "yes"
                self.fail(f"Unexpected Setup prompt: {label}")

            events = []
            diarization = MagicMock(return_value="No")

            def select(model):
                events.append(("select", model))
                return "medium"

            def install_dependencies(*args, **kwargs):
                events.append(("dependencies", None))
                return {"python": project / "python.exe", "pythonw": project / "pythonw.exe"}

            def prepare(python, model):
                events.append(("prepare", model))
                self.assertFalse(paths.auth.exists())
                if len(events) == 3:
                    raise AppError("WHISPER_MODEL_FAILED", "Model did not load.")

            with patch.object(setup, "SETUP", project / "setup"), \
                    patch.object(setup, "runtime_paths", return_value=paths), \
                    patch.object(setup, "legacy_config_path", return_value=legacy), \
                    patch.object(setup, "inspect_system", return_value=checks), \
                    patch.object(setup, "detect_installation", return_value="Partial Installation"), \
                    patch.object(setup, "discover_chrome_extensions", return_value={"b" * 32: project / "dist_chromium"}), \
                    patch.object(setup, "ask", side_effect=answer), \
                    patch.object(setup, "engine_maintenance", return_value=nullcontext()), \
                    patch.object(setup, "query_logon_task", return_value={"exists": False}), \
                    patch.object(setup, "select_whisper_model", side_effect=select), \
                    patch.object(setup, "prepare_model", side_effect=prepare), \
                    patch.object(setup, "ensure_python_environment", side_effect=install_dependencies), \
                    patch.object(setup, "_valid_deno", return_value=("C:/deno.exe", "2.9.8")), \
                    patch.object(setup, "migrate_legacy_data", return_value={"copied": []}), \
                    patch.object(setup, "verify_ytdlp_install", return_value=(YTDLP_VERSION, "0.8.0")), \
                    patch.object(setup, "register_native_host") as register, \
                    patch.object(setup, "ensure_engine_ready", return_value={"state": "READY"}), \
                    patch.multiple(setup, _select_option=diarization, _set_login_startup=MagicMock(),
                                   _stage_obsidian_migration=MagicMock()):
                with self.assertRaisesRegex(AppError, "Model did not load"):
                    setup.install()
                self.assertFalse(paths.auth.exists())
                self.assertEqual(json.loads(legacy.read_text(encoding="utf-8"))["whisper"]["model"], "base")
                self.assertEqual(setup.install(), 0)
            diarization.assert_called_once_with("Use speaker diarization?", {"Yes": "Yes", "No": "No"}, "Yes")
            self.assertEqual(events, [("select", "base"), ("dependencies", None), ("prepare", "medium")] * 2)
            config = json.loads(paths.auth.read_text(encoding="utf-8"))
            self.assertEqual(config["version"], 2)
            self.assertNotIn("language", config)
            self.assertNotIn("ai", config)
            self.assertEqual(config["storage"], {"original_dir": str(paths.originals)})
            self.assertEqual(config["whisper"], {**legacy_config["whisper"], "model": "medium"})
            self.assertEqual(config["service"]["extension_id"], "b" * 32)
            self.assertEqual(register.call_args.args[3], "b" * 32)


class SchedulerTests(unittest.TestCase):
    def test_task_query_decodes_unicode_boms_utf8_and_cp936_without_changing_paths(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root) / "中文项目"
            pythonw = project / "setup" / ".build" / "venv" / "Scripts" / "pythonw.exe"
            auth = project / "runtime" / "auth.json"
            with patch("windows_integration.current_sid", return_value="S-1-5-21-test"):
                xml_text = task_xml(pythonw, auth, project / "setup").decode("utf-16")
            xml_text = xml_text.replace("?>", "?>\r\n", 1)
            variants = {
                "utf16-le": b"\xff\xfe" + xml_text.encode("utf-16-le"),
                "utf16-be": b"\xfe\xff" + xml_text.encode("utf-16-be"),
                "utf8-bom": b"\xef\xbb\xbf" + xml_text.encode("utf-8"),
                "utf8": xml_text.encode("utf-8"),
                "cp936-with-mismatched-declaration": xml_text.encode("cp936"),
            }
            with patch("windows_integration._task_output_encodings", return_value=["cp936"]):
                for label, raw in variants.items():
                    with self.subTest(encoding=label):
                        parsed = _parse_schtasks_xml(raw)
                        ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
                        self.assertEqual(parsed.findtext("t:Actions/t:Exec/t:Command", namespaces=ns), str(pythonw))
                        self.assertIn(str(auth), parsed.findtext("t:Actions/t:Exec/t:Arguments", namespaces=ns))

            with patch("windows_integration.current_sid", return_value="S-1-5-21-test"), \
                    patch("windows_integration._task_output_encodings", return_value=["cp936"]), \
                    patch("windows_integration.subprocess.run", return_value=subprocess.CompletedProcess([], 0, stdout=variants["cp936-with-mismatched-declaration"], stderr=b"")):
                task = query_logon_task("VideoMind-test")
            self.assertTrue(task["exists"])
            self.assertTrue(task["owned_logon"])
            self.assertEqual(task["command"], str(pythonw))

    def test_undecodable_existing_task_fails_closed_before_replacement(self):
        malformed = subprocess.CompletedProcess([], 0, stdout=b"<?xml version='1.0'?><Task>\xff</Task>", stderr=b"")
        with patch("windows_integration._task_output_encodings", return_value=["cp936"]), \
                patch("windows_integration.subprocess.run", return_value=malformed) as run:
            with self.assertRaises(Exception) as raised:
                configure_logon_task(True, Path("pythonw.exe"), Path("auth.json"), Path("setup"), "VideoMind-test")
        self.assertEqual(getattr(raised.exception, "code", None), "SCHEDULED_TASK_INVALID")
        self.assertEqual(run.call_count, 1)

    def test_task_query_uses_detected_ansi_or_oem_code_page(self):
        path = Path("C:/Clipper/Résumé/pythonw.exe")
        with patch("windows_integration.current_sid", return_value="S-1-5-21-test"):
            xml_text = task_xml(path, path.parent / "auth.json", path.parent).decode("utf-16")
        for page in ("cp1252", "cp437"):
            with self.subTest(code_page=page), \
                    patch("windows_integration._task_output_encodings", return_value=[page]):
                parsed = _parse_schtasks_xml(xml_text.encode(page))
                ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
                self.assertEqual(parsed.findtext("t:Actions/t:Exec/t:Command", namespaces=ns), str(path))

    def test_logon_task_runs_startup_coordinator_and_pins_user(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            pythonw, auth = root / "pythonw.exe", root / "runtime" / "auth.json"
            with patch("windows_integration.current_sid", return_value="S-1-5-21-test"):
                xml = task_xml(pythonw, auth, root / "setup")
            self.assertIsInstance(xml, bytes)
            self.assertTrue(xml.startswith(b"\xff\xfe"))
            self.assertIn("encoding='utf-16'", xml.decode("utf-16").lower())
            task = ET.fromstring(xml)
            ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
            args = task.findtext("t:Actions/t:Exec/t:Arguments", namespaces=ns)
            self.assertIn("videomind.startup", args)
            self.assertNotIn("videomind.server", args)
            self.assertEqual(task.findtext("t:Actions/t:Exec/t:WorkingDirectory", namespaces=ns), str(root / "setup"))
            self.assertEqual(task.findtext("t:Triggers/t:LogonTrigger/t:UserId", namespaces=ns), "S-1-5-21-test")
            self.assertEqual(task.findtext("t:Principals/t:Principal/t:RunLevel", namespaces=ns), "LeastPrivilege")

    def test_unknown_existing_task_is_never_deleted(self):
        with patch("windows_integration.query_logon_task",
                   return_value={"exists": True, "owned_logon": False}), \
                patch("windows_integration.subprocess.run") as run:
            with self.assertRaises(Exception) as raised:
                configure_logon_task(False, "pythonw.exe", "auth.json", "setup")
        self.assertEqual(getattr(raised.exception, "code", None), "SCHEDULED_TASK_OWNERSHIP_UNCLEAR")
        run.assert_not_called()

    def test_native_host_rebuild_tracks_engine_sources_not_only_entrypoint_mtime(self):
        with tempfile.TemporaryDirectory() as root:
            project = Path(root)
            setup_dir = project / "setup"
            source = setup_dir / "engine" / "videomind" / "server.py"
            source.parent.mkdir(parents=True)
            source.write_text("# first build", encoding="utf-8")
            (setup_dir / "native_entry.py").write_text("# host entry", encoding="utf-8")
            paths = setup.runtime_paths(project)
            builds = []

            def build(_python, output):
                builds.append(1)
                folder = output / "videomind-host"
                folder.mkdir(exist_ok=True)
                (folder / "videomind-host.exe").write_bytes(b"host")

            with patch.object(windows_integration, "os", types.SimpleNamespace(name="posix")):
                manifest = register_native_host("python.exe", paths, paths.auth, "a" * 32, build)
                self.assertEqual(Path(json.loads(manifest.read_text(encoding="utf-8"))["path"]),
                                 paths.host / "videomind-host" / "videomind-host.exe")
                register_native_host("python.exe", paths, paths.auth, "a" * 32, build)
                source.write_text("# changed engine module", encoding="utf-8")
                register_native_host("python.exe", paths, paths.auth, "a" * 32, build)
            self.assertEqual(len(builds), 2)


class EnvironmentTests(unittest.TestCase):
    def test_pip_repair_keeps_an_existing_venv_and_does_not_reinstall_healthy_dependencies(self):
        health = {"environment": "present", "pip_check": False, "missing": ["pip"]}
        healthy = {"environment": "present", "pip_check": True, "missing": []}
        with patch("environment.inspect_python_dependencies", side_effect=[health, healthy]), \
                patch("environment.venv.EnvBuilder") as builder:
            run = MagicMock()
            result = ensure_python_environment(Path("setup"), run)
        run.assert_called_once_with([result["python"], "-m", "ensurepip", "--upgrade"])
        builder.assert_not_called()
        self.assertFalse(result["dependencies_installed"])

    def test_broken_interpreter_rebuilds_only_the_project_venv(self):
        broken = {"environment": "broken", "pip_check": False, "missing": ["Python virtual environment probe"]}
        healthy = {"environment": "present", "pip_check": True, "missing": []}
        with tempfile.TemporaryDirectory() as directory:
            setup_dir = Path(directory) / "setup"
            environment = setup_dir / ".build" / "venv"
            environment.mkdir(parents=True)
            with patch("environment.inspect_python_dependencies", side_effect=[broken, healthy]), \
                    patch("environment.venv.EnvBuilder") as builder:
                ensure_python_environment(setup_dir, MagicMock())
            builder.assert_called_once_with(with_pip=True, clear=True)
            builder.return_value.create.assert_called_once_with(environment)

    def test_ytdlp_version_check_accepts_releases_after_recommended_version(self):
        self.assertGreater(ytdlp_version_key("2026.12.07"), ytdlp_version_key(YTDLP_VERSION))
        with tempfile.TemporaryDirectory() as root:
            python = Path(root) / "python.exe"
            python.touch()
            packages = {"faster-whisper": "1.2.1", "yt-dlp": "2026.12.07",
                        "yt-dlp-ejs": "0.8.0", "av": "18.1.1", "pywin32": "311",
                        "pyinstaller": "6.22.3"}
            modules = {"faster_whisper": True, "yt_dlp": True, "yt_dlp_ejs": True,
                       "av": True, "win32pipe": True, "PyInstaller": True, "videomind": True}
            probe = subprocess.CompletedProcess([], 0, json.dumps({"python": [3, 13, 0], "pip": True,
                                      "modules": modules, "versions": packages,
                                      "ctranslate2_runtime": True}), "")
            pip_check = subprocess.CompletedProcess([], 0, "No broken requirements found.", "")
            with patch("environment.subprocess.run", side_effect=[probe, pip_check]):
                result = inspect_python_dependencies(python)
        self.assertEqual(result["missing"], [])
        self.assertEqual(result["versions"]["yt-dlp"], "2026.12.07")

    def test_ytdlp_version_check_repairs_releases_before_recommended_version(self):
        with tempfile.TemporaryDirectory() as root:
            python = Path(root) / "python.exe"
            python.touch()
            packages = {"faster-whisper": "1.2.1", "yt-dlp": "2026.10.26",
                        "yt-dlp-ejs": "0.8.0", "av": "18.1.1", "pywin32": "311",
                        "pyinstaller": "6.22.3"}
            modules = {"faster_whisper": True, "yt_dlp": True, "yt_dlp_ejs": True,
                       "av": True, "win32pipe": True, "PyInstaller": True, "videomind": True}
            probe = subprocess.CompletedProcess([], 0, json.dumps({"python": [3, 13, 0], "pip": True,
                                      "modules": modules, "versions": packages,
                                      "ctranslate2_runtime": True}), "")
            pip_check = subprocess.CompletedProcess([], 0, "No broken requirements found.", "")
            with patch("environment.subprocess.run", side_effect=[probe, pip_check]):
                result = inspect_python_dependencies(python)
        self.assertIn(f"yt-dlp=={YTDLP_VERSION}", result["missing"])

    def test_ctranslate2_native_import_failure_is_reported(self):
        with tempfile.TemporaryDirectory() as root:
            python = Path(root) / "python.exe"
            python.touch()
            packages = {"faster-whisper": "1.2.1", "yt-dlp": YTDLP_VERSION,
                        "yt-dlp-ejs": "0.8.0", "av": "18.1.1", "pywin32": "311",
                        "pyinstaller": "6.22.3"}
            modules = {"faster_whisper": True, "yt_dlp": True, "yt_dlp_ejs": True,
                       "av": True, "win32pipe": True, "PyInstaller": True, "videomind": True}
            probe = subprocess.CompletedProcess([], 0, json.dumps({"python": [3, 13, 0], "pip": True,
                                      "modules": modules, "versions": packages,
                                      "ctranslate2_runtime": False}), "")
            pip_check = subprocess.CompletedProcess([], 0, "No broken requirements found.", "")
            with patch("environment.subprocess.run", side_effect=[probe, pip_check]):
                result = inspect_python_dependencies(python)
        self.assertIn("CTranslate2 native runtime import failed", result["missing"])

    def test_disk_reserve_grows_for_larger_whisper_models(self):
        with patch("environment.shutil.disk_usage", return_value=types.SimpleNamespace(free=BASE_INSTALL_SPACE)):
            ensure_model_disk_space("project", "small")
            with self.assertRaisesRegex(AppError, "requires at least"):
                ensure_model_disk_space("project", "medium")

        large_required = BASE_INSTALL_SPACE + (MODEL_SPACE["large-v3"] - MODEL_SPACE["small"]) * MIB
        with patch("environment.shutil.disk_usage", return_value=types.SimpleNamespace(free=large_required)):
            ensure_model_disk_space("project", "large-v3")

    def test_cached_large_model_does_not_reserve_its_download_space_again(self):
        with tempfile.TemporaryDirectory() as root:
            snapshot = (Path(root) / "runtime" / "models" / "hub" /
                        "models--Systran--faster-whisper-large-v3" / "snapshots" / "cached")
            snapshot.mkdir(parents=True)
            for name in ("config.json", "model.bin", "tokenizer.json", "preprocessor_config.json", "vocabulary.txt"):
                (snapshot / name).touch()
            with patch("environment.shutil.disk_usage", return_value=types.SimpleNamespace(free=BASE_INSTALL_SPACE)):
                ensure_model_disk_space(root, "large-v3")

    def test_higher_ytdlp_user_choices_preserve_or_install_recommended_version(self):
        python = Path("python.exe")
        with patch.object(setup, "ask", return_value="1"), patch.object(setup, "run") as run:
            self.assertTrue(setup.configure_ytdlp_version(python, Path("C:/Clipper/setup"), "2026.12.07"))
        run.assert_not_called()

        with tempfile.TemporaryDirectory() as root:
            setup_dir = Path(root) / "setup"
            setup_dir.mkdir()
            for choice, commands in (("2", 2), ("3", 1)):
                with self.subTest(choice=choice), patch.object(setup, "ask", return_value=choice), \
                        patch.object(setup, "run") as run:
                    self.assertFalse(setup.configure_ytdlp_version(python, setup_dir, "2026.12.07"))
                    self.assertEqual(run.call_count, commands)
                    if choice == "2":
                        self.assertEqual(run.call_args_list[0].args[0][-3:], ["uninstall", "-y", "yt-dlp"])
                    self.assertIn(f"yt-dlp[default]=={YTDLP_VERSION}", run.call_args_list[-1].args[0])

    def test_read_only_check_does_not_repair_environment(self):
        with tempfile.TemporaryDirectory() as root:
            setup_dir = Path(root) / "setup"
            python = setup_dir / ".build" / "venv" / "Scripts" / "python.exe"
            python.parent.mkdir(parents=True)
            python.write_bytes(b"fake")
            healthy = {"environment": "present", "pip_check": True, "missing": []}
            with patch.object(setup, "inspect_python_dependencies", return_value=healthy), \
                    patch.object(setup, "inspect_system", return_value={"Project folder exists": True}), \
                    patch.object(setup, "find_deno", return_value=("deno.exe", "2.9.8")), \
                    patch.object(setup, "detect_installation", return_value="Existing Installation"), \
                    patch.object(setup, "runtime_paths", return_value=MagicMock(project_root=Path(root))), \
                    patch.object(setup, "SETUP", setup_dir), \
                    patch.object(setup, "ensure_python_environment") as install:
                result = setup.check_environment()
            self.assertTrue(result)
            install.assert_not_called()

    def test_dependency_repair_uses_runtime_pip_cache(self):
        with tempfile.TemporaryDirectory() as root:
            setup_dir = Path(root) / "setup"
            setup_dir.mkdir()
            commands = []
            healthy = {"environment": "present", "pip_check": True, "missing": []}
            with patch("environment.inspect_python_dependencies", return_value=healthy):
                install_requirements("python.exe", setup_dir, commands.append)
            command = commands[0]
            cache_index = command.index("--cache-dir")
            self.assertEqual(Path(command[cache_index + 1]), Path(root) / "runtime" / "cache" / "pip")

    def test_dependency_repair_can_leave_a_newer_ytdlp_installed(self):
        with tempfile.TemporaryDirectory() as root:
            setup_dir = Path(root) / "setup"
            setup_dir.mkdir()
            (setup_dir / "requirements.txt").write_text(
                f"yt-dlp[default]=={YTDLP_VERSION}\nfaster-whisper==1.2.1\n", encoding="utf-8")
            (setup_dir / "requirements-build.txt").write_text("pyinstaller==6.22.3\n", encoding="utf-8")
            healthy = {"environment": "present", "pip_check": True, "missing": []}
            seen_requirements = []

            def run(command):
                requirements = Path(command[command.index("-r") + 1])
                seen_requirements.append(requirements.read_text(encoding="utf-8"))

            with patch("environment.inspect_python_dependencies", return_value=healthy):
                install_requirements("python.exe", setup_dir, run, preserve_ytdlp=True)
            self.assertEqual(len(seen_requirements), 1)
            self.assertNotIn("yt-dlp", seen_requirements[0])
            self.assertIn(f"yt-dlp[default]=={YTDLP_VERSION}", (setup_dir / "requirements.txt").read_text())


class DenoInstallTests(unittest.TestCase):
    def test_install_uses_direct_verified_deno_download(self):
        runtime = ("C:/Clipper/runtime/tools/deno/deno.exe", "2.9.8")
        with patch.object(setup, "install_deno_direct", return_value=runtime) as direct:
            self.assertEqual(setup.install_deno(), runtime)
        direct.assert_called_once_with()

    def test_direct_install_verifies_checksum_before_publishing_executable(self):
        with tempfile.TemporaryDirectory() as root:
            paths = setup.runtime_paths(root)
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w") as archive:
                archive.writestr("deno.exe", b"test Deno executable")
            zip_bytes = stream.getvalue()
            digest = hashlib.sha256(zip_bytes).hexdigest()

            def download(url, destination, _limit):
                if url.endswith(".sha256sum"):
                    Path(destination).write_text(f"Algorithm : SHA256\nHash : {digest}\n", encoding="utf-8")
                else:
                    Path(destination).write_bytes(zip_bytes)

            with patch.object(setup, "runtime_paths", return_value=paths), \
                    patch.object(setup, "_download_file", side_effect=download), \
                    patch.object(setup.platform, "machine", return_value="AMD64"), \
                    patch.object(setup, "_deno_version", side_effect=lambda p: (str(p), "2.9.8")):
                result = setup.install_deno_direct()
            self.assertEqual(result[0], str(paths.root / "tools" / "deno" / "deno.exe"))
            self.assertEqual(Path(result[0]).read_bytes(), b"test Deno executable")

    def test_direct_install_rejects_bad_checksum_without_publishing_executable(self):
        with tempfile.TemporaryDirectory() as root:
            paths = setup.runtime_paths(root)

            def download(url, destination, _limit):
                if url.endswith(".sha256sum"):
                    Path(destination).write_text("0" * 64, encoding="utf-8")
                else:
                    Path(destination).write_bytes(b"invalid archive")

            with patch.object(setup, "runtime_paths", return_value=paths), \
                    patch.object(setup, "_download_file", side_effect=download), \
                    patch.object(setup.platform, "machine", return_value="AMD64"):
                with self.assertRaises(Exception) as raised:
                    setup.install_deno_direct()
            self.assertEqual(getattr(raised.exception, "code", None), "DENO_INSTALL_FAILED")
            self.assertFalse((paths.root / "tools" / "deno" / "deno.exe").exists())


if __name__ == "__main__":
    unittest.main()
