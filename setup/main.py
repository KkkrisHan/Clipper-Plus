"""English-only setup orchestrator; runtime, environment and Windows tasks are separate subsystems."""
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.request import Request, urlopen
from uuid import uuid4
import zipfile

SETUP = Path(__file__).resolve().parent
sys.path.insert(0, str(SETUP / "engine"))

from videomind.config import (TRANSCRIPTION_DEFAULTS, apply_transcription_defaults, current_sid,
                              legacy_config_path, load_config, write_config)
from videomind.completed_store import CompletedMarkdownStore
from videomind.engine_lifecycle import engine_maintenance, ensure_engine_ready
from videomind.errors import AppError
from videomind.runtime import pending_settings_migration, copy_verified, ensure_runtime, migrate_legacy_data, migration_lock, runtime_paths
from videomind.whisper_models import DEFAULT_MODEL, MODELS, model_options, prepare_model
from environment import (YTDLP_VERSION, ensure_python_environment, inspect_python_dependencies,
                         inspect_system, ensure_model_disk_space, python_environment, ytdlp_version_key)
from obsidian_migration import discover_vaults, stage_settings_migration
from windows_integration import (configure_logon_task, query_logon_task,
                                 register_native_host)


def run(command):
    result = subprocess.run([str(part) for part in command], check=False)
    if result.returncode:
        raise AppError("INSTALLATION_FAILED", "A setup step failed. Review the diagnostic output and rerun Setup.")
    return result


def ask(label, default=""):
    try:
        response = input(f"{label}{f' [{default}]' if default else ''}: ").strip()
    except (EOFError, OSError):
        raise AppError("CONSOLE_REQUIRED", "No input received. Run Setup in a console or supply a response on stdin.") from None
    return response or default


def select_whisper_model(current, read_key=None):
    options = {}
    for item in model_options(current):
        model = item["id"]
        description = MODELS[model][1] if model in MODELS else "Current configured model"
        options[model] = f"{model:<9} - {description}"
    return _select_option("Select a Whisper model:", options, current, read_key)


def _select_number(choices, selected):
    numbers = {str(index): choice for index, choice in enumerate(choices, 1)}
    legend = ", ".join(f"{number}={choice}" for number, choice in numbers.items())
    print(f"Choose by number: {legend}")
    while True:
        answer = ask("Enter a number", str(selected + 1))
        if answer in numbers:
            return numbers[answer]
        print(f"Enter a number from 1 to {len(choices)}.")


def _choose_from_menu(choices, selected, lines, read_key):
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        return _select_number(choices, selected)
    try:
        import msvcrt
        import win32console
    except ImportError:
        return _select_number(choices, selected)

    help_text = "Use Up/Down arrow keys to select. Press Enter to confirm."
    try:
        keyboard = win32console.GetStdHandle(win32console.STD_INPUT_HANDLE)
        screen = win32console.GetStdHandle(win32console.STD_OUTPUT_HANDLE)
        if keyboard is None or screen is None:
            return _select_number(choices, selected)
        keyboard.GetConsoleMode()
        window = screen.GetConsoleScreenBufferInfo()["Window"]
        # Leave a spare column to prevent wrapping, and a row for the cursor.
        if (window.Right - window.Left < max(map(len, [*lines, help_text]))
                or window.Bottom - window.Top < len(lines) + 2):
            return _select_number(choices, selected)

        print(help_text, flush=True)
        # Anchor after printing so scrolling at the bottom of the buffer is accounted for.
        info = screen.GetConsoleScreenBufferInfo()
        top = info["CursorPosition"].Y - len(lines) - 1
        if top < 0:
            return _select_number(choices, selected)

        def marker(index):
            return win32console.PyCOORDType(1, top + index)

        read_key = read_key or msvcrt.getwch
        while True:
            key = read_key()
            if key == "\r":
                return choices[selected]
            if key in {"\x1b", "\x03"}:
                raise KeyboardInterrupt
            if key not in {"\x00", "\xe0"}:
                continue
            direction = {"H": -1, "P": 1}.get(read_key())
            if not direction:
                continue

            target = (selected + direction) % len(choices)
            # A resize or wrapped custom model name can invalidate the saved rows.
            current = screen.GetConsoleScreenBufferInfo()
            if (current["Size"].X != info["Size"].X
                    or current["CursorPosition"].Y != info["CursorPosition"].Y
                    or screen.ReadConsoleOutputCharacter(1, marker(selected)) != ">"
                    or screen.ReadConsoleOutputCharacter(1, marker(target)) != " "):
                break
            if screen.WriteConsoleOutputCharacter(" ", marker(selected)) != 1:
                break
            if screen.WriteConsoleOutputCharacter(">", marker(target)) != 1:
                break
            selected = target
    except (OSError, win32console.error):
        # A console can disappear or lack screen-buffer access despite isatty().
        pass
    return _select_number(choices, selected)


def _select_option(prompt, options, current, read_key=None):
    choices = list(options)
    selected = choices.index(current)
    lines = [f" {'>' if index == selected else ' '} {label}" for index, label in enumerate(options.values())]
    print(f"\n{prompt}", *lines, sep="\n", flush=True)
    choice = _choose_from_menu(choices, selected, lines, read_key)
    print(f"Selected: {choice}", flush=True)
    return choice


def discover_chrome_extensions(user_data=None):
    """Find unpacked Clipper Plus copies without reading Chrome page or extension data."""
    local = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    profiles = Path(user_data) if user_data else local / "Google" / "Chrome" / "User Data"
    found = {}
    try:
        preference_files = sorted(profiles.glob("*/Secure Preferences"))
    except OSError:
        return found
    for preferences in preference_files:
        try:
            if preferences.stat().st_size > 64 * 1024 * 1024:
                continue
            settings = json.loads(preferences.read_text(encoding="utf-8")).get("extensions", {}).get("settings", {})
        except (OSError, ValueError, AttributeError):
            continue
        if not isinstance(settings, dict):
            continue
        for extension_id, info in settings.items():
            if not re.fullmatch(r"[a-p]{32}", extension_id) or not isinstance(info, dict):
                continue
            if info.get("location") != 4 or info.get("disable_reasons"):
                continue
            path = info.get("path")
            if not isinstance(path, str) or not path:
                continue
            folder = Path(path)
            if not folder.is_absolute():
                continue
            try:
                manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8-sig"))
            except (OSError, ValueError, AttributeError):
                continue
            if (isinstance(manifest, dict) and manifest.get("name") == "Clipper Plus"
                    and manifest.get("manifest_version") == 3
                    and isinstance(manifest.get("permissions"), list)
                    and "nativeMessaging" in manifest["permissions"]):
                found[extension_id] = folder
    return found


def select_extension_id(config=None, supplied=None):
    current = (config or {}).get("service", {}).get("extension_id", "")
    if supplied is None:
        detected = discover_chrome_extensions()
        if len(detected) == 1:
            default = next(iter(detected))
            print(f"Detected Clipper Plus Chrome Extension ID: {default}")
        else:
            default = ""
            if detected:
                print("Multiple Clipper Plus extensions were found. Choose the ID shown for the copy you use in chrome://extensions:")
                for identifier, folder in sorted(detected.items()):
                    print(f"  {identifier}  {folder}")
            elif current:
                print("The saved Chrome Extension ID could not be verified. Copy the current ID from chrome://extensions.")
        extension_id = ask("Current Clipper Plus Chrome Extension ID (32 lowercase letters a-p)", default)
        if detected and extension_id not in detected:
            raise AppError("INVALID_CONFIGURATION", "The entered ID does not match a loaded Clipper Plus extension in Chrome. Check chrome://extensions or use --extension-id for another Chrome profile.")
    else:
        extension_id = supplied
    if not re.fullmatch(r"[a-p]{32}", extension_id):
        raise AppError("INVALID_CONFIGURATION", "Copy the 32-character extension ID from chrome://extensions and rerun Setup.")
    return extension_id


def _deno_version(candidate):
    if not candidate or not Path(candidate).is_file():
        return None
    try:
        result = subprocess.run([str(candidate), "--version"], capture_output=True, text=True,
                                timeout=10, check=False,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        match = re.search(r"(?m)^deno\s+(\d+)\.(\d+)\.(\d+)", result.stdout)
        if result.returncode == 0 and match:
            version_tuple = tuple(map(int, match.groups()))
            if version_tuple >= (2, 3, 0):
                return str(Path(candidate).resolve()), ".".join(map(str, version_tuple))
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None


def find_deno():
    candidates = [str(runtime_paths().root / "tools" / "deno" / "deno.exe"), shutil.which("deno")]
    profile = Path(os.environ.get("USERPROFILE", Path.home()))
    local = Path(os.environ.get("LOCALAPPDATA", profile / "AppData" / "Local"))
    candidates.extend([str(profile / ".deno" / "bin" / "deno.exe"),
                       str(local / "Microsoft" / "WinGet" / "Links" / "deno.exe"),
                       str(local / "Programs" / "Deno" / "deno.exe")])
    try:
        candidates.extend(str(folder / "deno.exe") for folder in
                          (local / "Microsoft" / "WinGet" / "Packages").glob("DenoLand.Deno_*") if folder.is_dir())
    except OSError:
        pass
    seen = set()
    for candidate in candidates:
        if not candidate or candidate.casefold() in seen:
            continue
        seen.add(candidate.casefold())
        runtime = _deno_version(candidate)
        if runtime:
            return runtime
    return None


def _download_file(url, destination, limit):
    request = Request(url, headers={"User-Agent": "Clipper-Plus-Setup"})
    with urlopen(request, timeout=45) as response, Path(destination).open("wb") as output:
        if not response.url.startswith("https://"):
            raise ValueError("The download did not use HTTPS.")
        size = 0
        while block := response.read(1024 * 1024):
            size += len(block)
            if size > limit:
                raise ValueError("The download exceeded its size limit.")
            output.write(block)
        if size == 0:
            raise ValueError("The download was empty.")


def install_deno_direct():
    """Install the official, SHA-256-verified Deno binary into project Runtime."""
    architecture = platform.machine().lower()
    target = "aarch64" if architecture in {"arm64", "aarch64"} else "x86_64" if architecture in {"amd64", "x86_64"} else None
    if target is None:
        raise AppError("DENO_INSTALL_FAILED", "This Windows CPU architecture is not supported by the automatic Deno installer.")
    asset = f"deno-{target}-pc-windows-msvc.zip"
    base = "https://github.com/denoland/deno/releases/latest/download/"
    paths = ensure_runtime(runtime_paths())
    destination = paths.root / "tools" / "deno" / "deno.exe"
    print("Downloading Deno directly from its official Release and verifying SHA-256.")
    try:
        with tempfile.TemporaryDirectory(prefix="deno-", dir=paths.temp) as directory:
            temporary = Path(directory)
            checksum = temporary / (asset + ".sha256sum")
            archive = temporary / asset
            _download_file(base + asset + ".sha256sum", checksum, 16 * 1024)
            hashes = re.findall(r"(?i)\b[a-f0-9]{64}\b", checksum.read_text(encoding="utf-8-sig"))
            if len(hashes) != 1:
                raise ValueError("The Deno checksum was invalid.")
            _download_file(base + asset, archive, 512 * 1024 * 1024)
            with archive.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if digest.casefold() != hashes[0].casefold():
                raise ValueError("The Deno download failed SHA-256 verification.")
            with zipfile.ZipFile(archive) as package:
                files = [item for item in package.infolist() if not item.is_dir()]
                if len(files) != 1 or files[0].filename != "deno.exe" or files[0].file_size > 768 * 1024 * 1024:
                    raise ValueError("The Deno archive did not contain the expected executable.")
                staged = temporary / "deno.exe"
                with package.open(files[0]) as source, staged.open("wb") as output:
                    shutil.copyfileobj(source, output)
            runtime = _deno_version(staged)
            if not runtime:
                raise ValueError("The downloaded Deno executable did not pass its version check.")
            destination.parent.mkdir(parents=True, exist_ok=True)
            os.replace(staged, destination)
    except (OSError, ValueError, zipfile.BadZipFile, UnicodeError):
        raise AppError("DENO_INSTALL_FAILED", "Automatic Deno download failed. Check the network connection and rerun Setup.") from None
    runtime = _deno_version(destination)
    if not runtime:
        raise AppError("DENO_INSTALL_FAILED", "Deno was downloaded but could not be verified. Rerun Setup.")
    return runtime


def install_deno():
    return install_deno_direct()


def verify_ytdlp_install(python, deno_path):
    code = ("import sys; from importlib.metadata import version; from yt_dlp import YoutubeDL; "
            "print(version('yt-dlp')); print(version('yt-dlp-ejs')); "
            "y=YoutubeDL({'quiet':True,'js_runtimes':{'deno':{'path':sys.argv[1]}},'remote_components':[]}); "
            "i=y._js_runtimes['deno'].info; "
            "assert i and i.supported and i.path; print(i.version); print(i.path)")
    result = subprocess.run([str(python), "-c", code, str(deno_path)], capture_output=True,
                            text=True, timeout=20, check=False)
    lines = result.stdout.splitlines()
    if (result.returncode or len(lines) < 4 or
            ytdlp_version_key(lines[0]) < ytdlp_version_key(YTDLP_VERSION) or not lines[1]):
        raise AppError("YTDLP_RUNTIME_INVALID", "yt-dlp, yt-dlp-ejs, or the configured JavaScript runtime could not be verified.")
    return lines[0], lines[1]


def configure_ytdlp_version(python, setup_dir, current_version):
    if not current_version or ytdlp_version_key(current_version) <= ytdlp_version_key(YTDLP_VERSION):
        return False
    print(f"Recommended yt-dlp version: {YTDLP_VERSION}. Current version: {current_version}.")
    print("  1. Keep the current version")
    print(f"  2. Uninstall the current version, then install {YTDLP_VERSION}")
    print(f"  3. Install {YTDLP_VERSION} directly")
    choice = ask("Choose yt-dlp version [1/2/3]", "1")
    if choice not in {"1", "2", "3"}:
        raise AppError("INVALID_CONFIGURATION", "Choose 1, 2, or 3 for the yt-dlp version.")
    if choice == "1":
        return True
    pip_cache = Path(setup_dir).parent / "runtime" / "cache" / "pip"
    pip_cache.mkdir(parents=True, exist_ok=True)
    prefix = [python, "-m", "pip", "--cache-dir", pip_cache]
    if choice == "2":
        run(prefix + ["uninstall", "-y", "yt-dlp"])
    run(prefix + ["install", "--upgrade", f"yt-dlp[default]=={YTDLP_VERSION}"])
    return False


def build_native_host(python, host_dir):
    host_dir = Path(host_dir)
    run([python, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--name", "videomind-host",
         "--paths", SETUP / "engine", "--hidden-import", "win32timezone", "--hidden-import", "win32event",
         "--distpath", host_dir, "--workpath", SETUP / ".build" / "pyinstaller",
         "--specpath", SETUP / ".build" / "pyinstaller", SETUP / "native_entry.py"])


def detect_installation(paths=None, dependency_health=None):
    paths = paths or runtime_paths()
    runtime_auth = paths.auth.is_file()
    legacy_auth = legacy_config_path().is_file()
    _, python, _ = python_environment(SETUP)
    venv_present = python.is_file()
    if not runtime_auth and not legacy_auth and not venv_present and not paths.root.exists():
        return "Fresh Installation"
    if not runtime_auth and not legacy_auth and not venv_present:
        return "Partial Installation"
    config_file = paths.auth if runtime_auth else legacy_config_path()
    loaded = None
    if config_file.is_file():
        try:
            loaded = load_config(config_file)
        except AppError:
            return "Broken Installation"
    if runtime_auth and venv_present and loaded and loaded.get("version") == 2:
        if dependency_health is None:
            dependency_health = inspect_python_dependencies(python)
        if dependency_health["missing"] or not dependency_health["pip_check"]:
            return "Upgrade / Repair"
        return "Existing Installation"
    if legacy_auth and venv_present:
        return "Upgrade / Repair"
    if runtime_auth and loaded and loaded.get("version") == 1 and venv_present:
        return "Upgrade / Repair"
    return "Partial Installation"


def check_environment():
    paths = runtime_paths()
    checks = inspect_system(paths.project_root)
    for label, ok in checks.items():
        print(f"[{'OK' if ok else 'MISSING'}] {label}")
    environment, python, _ = python_environment(SETUP)
    dependencies_ready = False
    dependencies = None
    if python.is_file():
        dependencies = inspect_python_dependencies(python)
        dependencies_ready = not dependencies["missing"] and dependencies["pip_check"]
        print(f"[{'OK' if dependencies_ready else 'REPAIR'}] Python environment: {environment}")
        current_ytdlp = dependencies.get("versions", {}).get("yt-dlp")
        if current_ytdlp and ytdlp_version_key(current_ytdlp) > ytdlp_version_key(YTDLP_VERSION):
            print(f"[RECOMMENDED] yt-dlp {YTDLP_VERSION}; current version is {current_ytdlp}. Setup offers version choices during repair.")
        for package in dependencies["missing"]:
            print(f"[MISSING] {package}")
        if not dependencies["pip_check"]:
            print("[REPAIR] pip check found dependency conflicts")
    else:
        print(f"[MISSING] Python virtual environment: {environment}")
    deno = find_deno()
    print(f"[OK] Deno {deno[1]} ({deno[0]})" if deno else "[MISSING] Deno >= 2.3.0")
    print(f"Installation state: {detect_installation(paths, dependencies)}")
    return all(checks.values()) and dependencies_ready and deno is not None


def _valid_deno(config):
    saved = config.get("service", {}).get("js_runtime_path")
    if saved and Path(saved).is_file():
        try:
            result = subprocess.run([saved, "--version"], capture_output=True, text=True,
                                    timeout=10, check=False,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            match = re.search(r"(?m)^deno\s+(\d+)\.(\d+)\.(\d+)", result.stdout)
            if result.returncode == 0 and match and tuple(map(int, match.groups())) >= (2, 3, 0):
                return str(Path(saved).resolve()), ".".join(match.groups())
        except (OSError, subprocess.TimeoutExpired):
            pass
    return find_deno()


def _stage_obsidian_migration(paths):
    migration_file = paths.migration / "extension-settings.json"
    if migration_file.exists():
        pending_settings_migration(paths)
        print("An Obsidian settings migration is already staged or complete; it was left unchanged.")
        return
    vaults = discover_vaults()
    print(f"Found {len(vaults)} Obsidian vault(s) from Obsidian's own vault registry.")
    for vault in vaults:
        print(f"  - {vault['name']} (path verified)")
    export_path = ask("Official Web Clipper Export all settings JSON path (blank to skip templates)")
    if export_path and not Path(export_path).is_file():
        print("The export file was not found. No settings migration was staged.")
        return
    if not vaults and not export_path:
        return
    print("Clipper Plus cannot read another extension's chrome.storage. Only the Obsidian vault registry and an official exported JSON file will be used.")
    if ask("Merge the listed vaults and exported templates into Clipper Plus Settings? Type yes", "no").lower() != "yes":
        print("Settings migration declined. Existing Extension Settings are unchanged.")
        return
    result = stage_settings_migration(vaults, export_path or None, paths)
    print(f"[OK] Settings migration staged: {result['vault_count']} vault(s), {result['template_count']} template(s).")
    print("The Extension will merge it into its own Settings the next time Settings opens; existing values are retained.")


def _set_login_startup(config, paths, pythonw):
    existing = query_logon_task()
    if existing["exists"]:
        current = existing["enabled"]
        print(f"Current Windows login startup: {'enabled' if current else 'disabled'}.")
        choice = ask("Keep automatic startup when you sign in? [Y]es / [N]o", "yes" if current else "no").lower()
    else:
        choice = ask("Would you like Clipper Plus to start automatically when you sign in to Windows? [Y] Yes / [N] No").lower()
    if choice in {"y", "yes"}:
        configure_logon_task(True, pythonw, paths.auth, SETUP)
        print("[OK] Clipper Plus will start when the current Windows user signs in.")
    elif existing["exists"] and existing.get("owned_logon"):
        remove = ask("Remove the existing Clipper Plus login task? [y/N]", "no").lower()
        if remove in {"y", "yes"}:
            configure_logon_task(False, pythonw, paths.auth, SETUP)
            print("[OK] Clipper Plus login startup was disabled; the current Engine remains running.")
        else:
            print("The existing login task remains enabled. The current Engine remains running.")
    else:
        print("Automatic startup is disabled. The Native Messaging Host can start the Engine when Chrome next requests it.")


def install(extension_id_override=None):
    paths = runtime_paths()
    system = inspect_system(paths.project_root)
    state = detect_installation(paths)
    print(f"Clipper Plus Setup — {state}")
    for name, ok in system.items():
        if not ok:
            print(f"[MISSING] {name}")
    mandatory = ["Windows 10/11", "Python 3.11-3.13", "Project folder exists", "Project folder writable", "At least 3 GiB free"]
    if any(not system[key] for key in mandatory):
        raise AppError("PREREQUISITES_MISSING", "Resolve the missing Windows, Python, disk, or project-folder prerequisite before Setup can continue.")
    if not system["FFmpeg"] or not system["FFprobe"]:
        raise AppError("FFMPEG_MISSING", "Install FFmpeg and FFprobe, add their bin folder to PATH, then rerun Setup.")

    config_source = paths.auth if paths.auth.is_file() else legacy_config_path()
    config = None
    recover_config = False
    if config_source.is_file():
        try:
            config = load_config(config_source)
        except AppError as error:
            if error.code != "SETUP_REQUIRED":
                raise
            print(f"[REPAIR] Configuration is invalid: {config_source}")
            if ask("Back up this file and recover using Setup defaults? Type yes or no", "no").lower() != "yes":
                print("Setup cancelled. The original configuration was kept.")
                return 0
            recover_config = True
    original_config = config
    if config is None:
        extension_id = select_extension_id(supplied=extension_id_override)
        config = {"version": 2, "storage": {"original_dir": str(paths.originals)},
                  "IsDiarization": False,
                  "whisper": {"model": DEFAULT_MODEL, "device": "cpu", "compute_type": "int8", "language": "auto"},
                  "transcription": dict(TRANSCRIPTION_DEFAULTS),
                  "service": {"pipe_name": f"VideoMind-{current_sid()}", "extension_id": extension_id}}
    else:
        config = deepcopy(config)
        config.setdefault("IsDiarization", False)
        config["version"] = 2
        config.pop("language", None)
        config.pop("ai", None)
        config.setdefault("storage", {}).pop("summary_dir", None)
        config.setdefault("service", {})
        config["service"]["extension_id"] = select_extension_id(config, extension_id_override)
        # Migration only adds absent resource parameters; a chosen value is preserved.
        apply_transcription_defaults(config)
    legacy_original_dir = config.get("storage", {}).get("original_dir")

    print(f"Project Runtime: {paths.root}")
    print(f"Python environment: {SETUP / '.build' / 'venv'}")
    print("Setup will ask which Whisper model to prepare. It also checks the current Deno, output-directory and Extension settings.")
    if ask("Apply installation or repair? Type yes or no", "yes").lower() != "yes":
        print("Setup cancelled. No changes applied.")
        return 0

    selected_model = select_whisper_model(config["whisper"]["model"])
    ensure_model_disk_space(paths.project_root, selected_model)
    with engine_maintenance():
        _, python, _ = python_environment(SETUP)
        health = inspect_python_dependencies(python)
        current_ytdlp = health.get("versions", {}).get("yt-dlp")
        preserve_ytdlp = ytdlp_version_key(current_ytdlp) > ytdlp_version_key(YTDLP_VERSION)
        paths = ensure_runtime(paths)
        environment = ensure_python_environment(SETUP, run, preserve_ytdlp=preserve_ytdlp)
        python, pythonw = environment["python"], environment["pythonw"]
        if preserve_ytdlp:
            version = inspect_python_dependencies(python).get("versions", {}).get("yt-dlp")
            configure_ytdlp_version(python, SETUP, version)
        deno = _valid_deno(config)
        if not deno:
            print("Deno 2.3.0 or later is missing. Setup will install it automatically.")
            deno = install_deno()
        config["service"]["js_runtime_path"] = deno[0]

        data_migration = migrate_legacy_data(paths, original_dir=legacy_original_dir)
        print(f"[OK] Runtime data migration verified ({len(data_migration.get('copied', []))} item(s)); old sources were retained.")

        versions = verify_ytdlp_install(python, deno[0])
        print(f"[OK] Dependencies: yt-dlp {versions[0]}, yt-dlp-ejs {versions[1]}, Deno {deno[1]}.")
        prepare_model(python, selected_model)
        if _select_option("Use speaker diarization?", {"Yes": "Yes", "No": "No"}, "Yes") == "Yes":
            run([python, SETUP / "load_diarization.py", paths.root / "diarization"])
            config["IsDiarization"] = True
        else:
            config["IsDiarization"] = False
        config["whisper"]["model"] = selected_model
        config["storage"]["original_dir"] = str(paths.originals)
        with migration_lock(paths):
            if recover_config:
                try:
                    load_config(config_source)
                except AppError:
                    backup = config_source.with_name(f"{config_source.name}.corrupt-{uuid4().hex}.bak")
                    try:
                        backed_up = copy_verified(config_source, backup)
                    except OSError:
                        backed_up = False
                    if not backed_up:
                        raise AppError("CONFIG_BACKUP_FAILED", "Could not back up the damaged configuration. Setup left it unchanged.")
                    print(f"[OK] Damaged configuration backed up to {backup}")
                else:
                    raise AppError("CONFIGURATION_CHANGED", "The configuration was repaired during Setup. Rerun Setup to keep the repaired settings.")
            elif ((paths.auth.is_file() and config_source != paths.auth) or
                  (original_config is not None and load_config(config_source) != original_config)):
                raise AppError("CONFIGURATION_CHANGED", "The configuration changed during Setup. Rerun Setup to keep the latest settings.")
            write_config(paths.auth, config)
            load_config(paths.auth)

        register_native_host(python, paths, paths.auth, config["service"]["extension_id"], build_native_host)
        print("[OK] Native Messaging Host registered for the current Chrome Extension.")
        ready = ensure_engine_ready(paths.auth)
        print(f"[OK] Background Engine {ready['state']} independently of Setup.")
        _set_login_startup(config, paths, pythonw)
    try:
        _stage_obsidian_migration(paths)
    except AppError as error:
        print(f"[NOTICE] {error.message} Engine setup remains complete.")
    print("Setup is complete. Closing Setup does not stop the background Engine.")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="Clipper Plus Setup (English only)")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--check", action="store_true", help="Read-only environment diagnostics")
    action.add_argument("--install", action="store_true", help="Initialize or repair the local installation")
    action.add_argument("--archive-oversized-cache", action="store_true", help="Keep a backup of the oversized cache and start a new cache")
    parser.add_argument("--extension-id", help="Use the current Chrome extension ID during installation or repair")
    args = parser.parse_args(argv)
    try:
        if args.check:
            return 0 if check_environment() else 1
        if args.install:
            return install(args.extension_id)
        if args.archive_oversized_cache:
            store = CompletedMarkdownStore(runtime_paths().cache / "completed_markdown.json")
            with engine_maintenance():
                try:
                    archive = store.archive_oversized()
                except OSError:
                    raise AppError("CACHE_ARCHIVE_FAILED", "Could not archive the oversized cache. Check the cache folder permissions.") from None
            print(f"Previous cache and History kept at {archive}" if archive else "No oversized cache was found.")
            return 0
        parser.print_help()
        print("No changes were made. Run with --check to diagnose or --install to initialize or repair.")
        return 0
    except AppError as error:
        print(f"[ERROR] {error.code}: {error.message}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nSetup cancelled. Existing data and configuration were left in place.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
