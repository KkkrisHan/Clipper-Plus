"""Run the shared Setup script in the installed Python environment."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from .errors import AppError
from .runtime import runtime_paths


def run_diarization_setup(operation):
    paths = runtime_paths()
    setup = paths.project_root / "setup"
    python = Path(sys.executable).with_name("python.exe")
    script = setup / "load_diarization.py"
    models = paths.root / "diarization"
    if not python.is_file() or not script.is_file():
        raise AppError("DIARIZATION_SETUP_UNAVAILABLE", "The Clipper Plus diarization setup script or Python environment is missing.", True)
    try:
        if operation == "check":
            code = subprocess.run([python, script, models, "--check"], cwd=setup, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90,
                                  creationflags=subprocess.CREATE_NO_WINDOW).returncode
            if code in (0, 1):
                return code == 0
            raise AppError("DIARIZATION_CHECK_FAILED", f"Speaker diarization verification exited with code {code}.", True)
        with TemporaryDirectory(prefix="clipper-diarization-") as directory:
            result_file = Path(directory) / "result.txt"
            env = os.environ.copy()
            # The engine redirects Whisper's cache. Use the user's Hub login location for this child.
            hub_home = env.get("CLIPPER_DIARIZATION_HF_HOME")
            if hub_home and hub_home != str(paths.models):
                env["HF_HOME"] = hub_home
            elif env.get("HF_HOME") == str(paths.models):
                env.pop("HF_HOME")
            command = [python, script, models, "--result-file", result_file]
            if operation == "uninstall":
                command.append("--uninstall")
            code = subprocess.run(
                command,
                cwd=setup, env=env, creationflags=subprocess.CREATE_NEW_CONSOLE,
            ).returncode
            if code in (130, 0xC000013A, -1073741510):
                raise AppError("CANCELLED", "The speaker diarization operation was cancelled.", True)
            result = result_file.read_text(encoding="utf-8") if result_file.is_file() else None
            if code or result != "":
                message = result or f"The speaker diarization console closed or exited unexpectedly (exit {code})."
                raise AppError("DIARIZATION_SETUP_FAILED", message, True)
    except subprocess.TimeoutExpired:
        raise AppError("DIARIZATION_CHECK_FAILED", "Speaker diarization verification timed out.", True) from None
    except OSError as exc:
        raise AppError("DIARIZATION_SETUP_UNAVAILABLE",
                       f"Could not run the speaker diarization {operation} operation (OS error {getattr(exc, 'winerror', None) or exc.errno}).", True) from None
