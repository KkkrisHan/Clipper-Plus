"""Prepare and validate a Whisper model in the project's shared cache."""
import argparse
import os
from pathlib import Path
import subprocess
import sys

from .errors import AppError, _safe_diagnostic
from .runtime import runtime_paths

DEFAULT_MODEL = "small"
MODELS = {
    "tiny": ("Tiny", "Fastest, lower accuracy"),
    "base": ("Base", "Recommended for most users"),
    "small": ("Small", "Better accuracy, slower"),
    "medium": ("Medium", "Higher resource requirements"),
    "large-v3": ("Large v3", "Highest resource requirements"),
}
CANCELLED = 2
CACHE_MISS = 3
DOWNLOAD_FAILED = 4


def model_options(current):
    options = [{"id": model, "name": name} for model, (name, _) in MODELS.items()]
    if current not in MODELS:
        options.append({"id": current, "name": current})
    return options


def load_model(model):
    from faster_whisper import WhisperModel

    return WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=8)


def _snapshot(model, local_only, *, force_download=False):
    from huggingface_hub import snapshot_download

    if model not in MODELS:
        if Path(model).is_dir():
            return Path(model)
        # Older configurations could use any name recognized by faster-whisper.
        from faster_whisper.utils import download_model

        return Path(download_model(model, local_files_only=local_only))
    return Path(snapshot_download(
        f"Systran/faster-whisper-{model}", local_files_only=local_only, force_download=force_download,
        allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.*", "preprocessor_config.json"],
    ))


def _complete(path):
    def present(file):
        return file.is_file() and file.stat().st_size > 0

    return (all(present(path / name) for name in ("config.json", "model.bin", "tokenizer.json"))
            and any(present(file) for file in path.glob("vocabulary.*")))


def _prepare(model, local_only):
    from huggingface_hub.errors import LocalEntryNotFoundError

    print(f"Checking local cache for Whisper model {model}...", flush=True)
    try:
        cached = _snapshot(model, local_only=True)
    except LocalEntryNotFoundError:
        cached = None
    if cached is None or not _complete(cached):
        if local_only:
            return CACHE_MISS
        print(f"Downloading Whisper model {model}...", flush=True)
        try:
            # Hub resumes missing downloads, but accepts zero-byte files already in the snapshot.
            force = cached is not None and any(file.stat().st_size == 0 for file in cached.iterdir() if file.is_file())
            cached = _snapshot(model, local_only=False, force_download=force)
            if not _complete(cached):
                raise RuntimeError("The downloaded model cache is incomplete.")
        except Exception as exc:
            print(f"Download failed: {_safe_diagnostic(exc)}", file=sys.stderr, flush=True)
            return DOWNLOAD_FAILED
    else:
        print("Using the cached model files.", flush=True)
    print(f"Validating Whisper model {model} (CPU / INT8)...", flush=True)
    load_model(str(cached))
    print("Whisper model verified.", flush=True)
    return 0


def prepare_model(python, model, *, confirm_download=False):
    """Use the installed interpreter and keep model loading out of the engine process."""
    paths = runtime_paths()
    env = {**os.environ, "HF_HOME": str(paths.models),
           "HF_HUB_CACHE": str(paths.models / "hub"), "HUGGINGFACE_HUB_CACHE": str(paths.models / "hub")}
    command = [str(python), "-m", "videomind.whisper_models", "--model=" + model]
    try:
        if not confirm_download:
            code = subprocess.run(command, env=env, check=False).returncode
        else:
            code = subprocess.run([*command, "--local-only"], env=env, check=False,
                                  creationflags=subprocess.CREATE_NO_WINDOW).returncode
            if code == CACHE_MISS:
                env.update(CLIPPER_WHISPER_PYTHON=str(python), CLIPPER_WHISPER_MODEL=model)
                script = """
$choice = Read-Host "Whisper model $env:CLIPPER_WHISPER_MODEL requires a download. Download now? [y/N]"
if ($choice -notin @('y', 'yes')) { exit 2 }
& $env:CLIPPER_WHISPER_PYTHON -m videomind.whisper_models "--model=$env:CLIPPER_WHISPER_MODEL"
exit $LASTEXITCODE
"""
                code = subprocess.run(
                    ["powershell.exe", "-NoProfile", "-Command", script], env=env, check=False,
                    creationflags=subprocess.CREATE_NEW_CONSOLE,
                ).returncode
                if code in (CANCELLED, 0xC000013A, -1073741510):
                    raise AppError("WHISPER_DOWNLOAD_CANCELLED", "The Whisper model download was cancelled.")
    except OSError:
        raise AppError("WHISPER_PREPARATION_UNAVAILABLE", "Could not start Whisper model preparation. Check your Setup installation.", True) from None
    if code == DOWNLOAD_FAILED:
        raise AppError("WHISPER_DOWNLOAD_FAILED", "Could not download the Whisper model. Check the network and available disk space.", True)
    if code:
        raise AppError("WHISPER_MODEL_FAILED", "The Whisper model could not be loaded. Check the model files and available memory.", True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    parser.add_argument("--local-only", action="store_true")
    args = parser.parse_args()
    try:
        return _prepare(args.model, args.local_only)
    except Exception as exc:
        print(f"Whisper model preparation failed: {_safe_diagnostic(exc)}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
