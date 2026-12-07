"""Read-only prerequisite inspection and minimal virtual-environment repair."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import venv

from videomind.errors import AppError

YTDLP_VERSION = "2026.11.23"
BASE_INSTALL_SPACE = 3 * 1024**3
MODEL_SPACE = {"tiny": 80, "base": 160, "small": 512, "medium": 1600, "large-v3": 3200}
MIB = 1024**2


def ytdlp_version_key(version):
    try:
        parts = tuple(int(part) for part in version.split("."))
        return parts if len(parts) >= 3 else ()
    except (AttributeError, ValueError):
        return ()


def python_environment(setup_dir):
    environment = Path(setup_dir) / ".build" / "venv"
    return environment, environment / "Scripts" / "python.exe", environment / "Scripts" / "pythonw.exe"


def inspect_system(project_root):
    root = Path(project_root)
    checks = {
        "Windows 10/11": os.name == "nt" and sys.getwindowsversion().major >= 10,
        "Python 3.11-3.13": (3, 11) <= sys.version_info[:2] < (3, 14),
        "FFmpeg": shutil.which("ffmpeg") is not None,
        "FFprobe": shutil.which("ffprobe") is not None,
        "Project folder exists": root.is_dir(),
        "Project folder writable": root.is_dir() and os.access(root, os.W_OK),
    }
    free_space = shutil.disk_usage(root).free if root.exists() else 0
    checks["At least 3 GiB free"] = free_space >= BASE_INSTALL_SPACE
    return checks


def ensure_model_disk_space(project_root, model):
    model_mib = MODEL_SPACE.get(model, MODEL_SPACE["small"])
    if model in MODEL_SPACE:
        snapshots = Path(project_root) / "runtime" / "models" / "hub" / f"models--Systran--faster-whisper-{model}" / "snapshots"
        required_files = ["config.json", "model.bin", "tokenizer.json"]
        if model == "large-v3":
            required_files.append("preprocessor_config.json")
        try:
            if any(snapshot.is_dir() and all((snapshot / name).is_file() for name in required_files)
                   and any(file.is_file() for file in snapshot.glob("vocabulary.*")) for snapshot in snapshots.iterdir()):
                model_mib = 0
        except OSError:
            pass
    # shortcut: rounded-up budgets assume the default dependency footprint; refresh them if that footprint changes.
    required = BASE_INSTALL_SPACE + max(0, model_mib - MODEL_SPACE["small"]) * MIB
    if shutil.disk_usage(project_root).free < required:
        raise AppError("INSUFFICIENT_DISK_SPACE",
                       f"The selected Whisper model requires at least {required / 1024**3:.1f} GiB free in the project folder's drive.")


def inspect_python_dependencies(python):
    python = Path(python)
    if not python.is_file():
        return {"environment": "missing", "pip_check": False, "missing": ["virtual environment"]}
    code = ("import importlib.util,json,sys; from importlib.metadata import PackageNotFoundError,version; "
            "mods=['faster_whisper','yt_dlp','yt_dlp_ejs','av','win32pipe','PyInstaller','videomind']; "
            "packages=['faster-whisper','yt-dlp','yt-dlp-ejs','av','pywin32','pyinstaller','videomind-engine']; "
            "data={'python':list(sys.version_info[:3]),'pip':importlib.util.find_spec('pip') is not None,"
            "'modules':{m:importlib.util.find_spec(m) is not None for m in mods},'versions':{}}; "
            "\nfor p in packages:\n try: data['versions'][p]=version(p)\n except PackageNotFoundError: data['versions'][p]=None\n"
            "try:\n import ctranslate2\n data['ctranslate2_runtime']=True\n"
            "except Exception:\n data['ctranslate2_runtime']=False\n"
            "print(json.dumps(data))")
    try:
        probe = subprocess.run([str(python), "-c", code], capture_output=True, text=True,
                               timeout=30, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return {"environment": "broken", "pip_check": False,
                "missing": ["Python virtual environment probe"]}
    if probe.returncode:
        try:
            executable = subprocess.run([str(python), "-I", "-c", "pass"], capture_output=True,
                                        timeout=10, check=False).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            executable = False
        return {"environment": "present" if executable else "broken", "pip_check": False,
                "missing": ["Python dependency probe" if executable else "Python virtual environment probe"]}
    import json
    try:
        data = json.loads(probe.stdout)
    except ValueError:
        return {"environment": "present", "pip_check": False, "missing": ["Python dependency probe"]}
    module_packages = {"faster_whisper": "faster-whisper", "yt_dlp": "yt-dlp", "yt_dlp_ejs": "yt-dlp-ejs",
                       "av": "av", "win32pipe": "pywin32", "PyInstaller": "pyinstaller", "videomind": "videomind-engine"}
    missing = [package for module, package in module_packages.items() if not data["modules"].get(module)]
    if not data.get("ctranslate2_runtime"):
        missing.append("CTranslate2 native runtime import failed")
    python_version = tuple(data.get("python", (0, 0)))[:2]
    if not (3, 11) <= python_version < (3, 14):
        missing.append("Python 3.11-3.13 virtual environment")
    if not data.get("pip"):
        missing.append("pip")
    versions = data["versions"]
    if versions.get("av"):
        try:
            if tuple(int(part) for part in versions["av"].split(".")[:2]) >= (19, 0):
                missing.append("av<19")
        except ValueError:
            missing.append("av<19")
    if versions.get("yt-dlp") and ytdlp_version_key(versions["yt-dlp"]) < ytdlp_version_key(YTDLP_VERSION):
        missing.append(f"yt-dlp=={YTDLP_VERSION}")
    if versions.get("faster-whisper") and versions["faster-whisper"] != "1.2.1":
        missing.append("faster-whisper==1.2.1")
    try:
        pip_check = subprocess.run([str(python), "-m", "pip", "check"], capture_output=True,
                                   timeout=30, check=False).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        pip_check = False
    if not pip_check and "pip" not in missing:
        try:
            pip_available = subprocess.run([str(python), "-m", "pip", "--version"], capture_output=True,
                                           timeout=10, check=False).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            pip_available = False
        if not pip_available:
            missing.append("pip")
    return {"environment": "present", "pip_check": pip_check, "missing": sorted(set(missing)),
            "versions": versions}


def install_requirements(python, setup_dir, run_command, *, preserve_ytdlp=False):
    root = Path(setup_dir)
    pip_cache = root.parent / "runtime" / "cache" / "pip"
    pip_cache.mkdir(parents=True, exist_ok=True)
    requirements = root / "requirements.txt"
    temporary_requirements = None
    if preserve_ytdlp:
        build_dir = root / ".build"
        build_dir.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(prefix="requirements-", suffix=".txt", dir=build_dir)
        temporary_requirements = Path(temporary_name)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.writelines(line for line in requirements.read_text(encoding="utf-8").splitlines(keepends=True)
                              if not line.strip().startswith("yt-dlp[default]=="))
        requirements = temporary_requirements
    try:
        run_command([python, "-m", "pip", "--cache-dir", pip_cache, "install", "-r", requirements,
                     "-r", root / "requirements-build.txt", "-e", root / "engine"])
    finally:
        if temporary_requirements:
            temporary_requirements.unlink(missing_ok=True)
    result = inspect_python_dependencies(python)
    if not result["pip_check"] or result["missing"]:
        raise AppError("DEPENDENCY_VERIFICATION_FAILED",
                       "The Python environment still has missing or incompatible project dependencies after repair.")
    return result


def ensure_python_environment(setup_dir, run_command, *, preserve_ytdlp=False):
    environment, python, pythonw = python_environment(setup_dir)
    health = inspect_python_dependencies(python)

    def rebuild():
        if environment.resolve() != Path(setup_dir).resolve() / ".build" / "venv":
            raise AppError("INVALID_PYTHON_ENVIRONMENT", "The Python environment points outside its expected project location.")
        # Bootstrap starts Setup with the base interpreter it verified.
        try:
            venv.EnvBuilder(with_pip=True, clear=environment.exists()).create(environment)
        except (OSError, subprocess.SubprocessError):
            raise AppError("PYTHON_ENVIRONMENT_REPAIR_FAILED", "Could not rebuild Setup's Python environment. Retry Setup after checking for files locked by another process.", True) from None
        return inspect_python_dependencies(python)

    if health["environment"] in {"missing", "broken"}:
        health = rebuild()
    if "pip" in health["missing"]:
        try:
            run_command([python, "-m", "ensurepip", "--upgrade"])
        except AppError:
            pass
        health = inspect_python_dependencies(python)
        if "pip" in health["missing"]:
            health = rebuild()
    if health["environment"] != "present" or "pip" in health["missing"]:
        raise AppError("DEPENDENCY_VERIFICATION_FAILED", "The project Python interpreter or pip is still unavailable after repair.")
    install = bool(health["missing"] or not health["pip_check"])
    if install:
        install_requirements(python, setup_dir, run_command,
                             preserve_ytdlp=preserve_ytdlp and "yt-dlp" not in health["missing"])
    return {"environment": environment, "python": python, "pythonw": pythonw,
            "dependencies_installed": install}
