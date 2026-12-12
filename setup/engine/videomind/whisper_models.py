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


def load_model(model, *, cpu_threads, local_files_only=False):
    from faster_whisper import WhisperModel

    if model in MODELS:
        cached = _cached_snapshot(model)
        if cached is not None and _complete(cached, model):
            model = str(cached)
    # cpu_threads is a CPU execution parameter only; the device and compute type stay as configured for this runtime.
    return WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=cpu_threads,
                        local_files_only=local_files_only)


def _configured_cpu_threads():
    """Setup validates the model with the same canonical configuration the runtime reads."""
    from .config import TRANSCRIPTION_DEFAULTS, transcription_resources

    try:
        return transcription_resources()["cpu_threads"]
    except AppError:
        # Setup prepares the model before the first auth.json has been written.
        return TRANSCRIPTION_DEFAULTS["cpu_threads"]


def _snapshot(model, local_only, *, force_download=False):
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(
        f"Systran/faster-whisper-{model}", local_files_only=local_only, force_download=force_download,
        allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.*", "preprocessor_config.json"],
    ))


def _complete(path, model):
    def present(file):
        return file.is_file() and file.stat().st_size > 0

    required = ["config.json", "model.bin", "tokenizer.json"]
    if model == "large-v3":
        required.append("preprocessor_config.json")
    return (all(present(path / name) for name in required)
            and any(present(file) for file in path.glob("vocabulary.*")))


def _cached_snapshot(model):
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        return _snapshot(model, local_only=True)
    except LocalEntryNotFoundError:
        return None


def _prepare(model, local_only):
    # Legacy configurations can point to a CTranslate2 directory or a custom Hub model.
    model_path = model
    if model in MODELS:
        print(f"Checking local cache for Whisper model {model}...", flush=True)
        cached = _cached_snapshot(model)
        if cached is None or not _complete(cached, model):
            if local_only:
                return CACHE_MISS
            print(f"Downloading Whisper model {model}...", flush=True)
            try:
                # Hub resumes missing downloads, but accepts zero-byte files already in the snapshot.
                force = cached is not None and any(file.stat().st_size == 0 for file in cached.iterdir() if file.is_file())
                cached = _snapshot(model, local_only=False, force_download=force)
                if not _complete(cached, model):
                    raise RuntimeError("The downloaded model cache is incomplete.")
            except Exception as exc:
                print(f"Download failed: {_safe_diagnostic(exc)}", file=sys.stderr, flush=True)
                return DOWNLOAD_FAILED
        else:
            print("Using the cached model files.", flush=True)
        model_path = str(cached)
    print(f"Validating Whisper model {model} (CPU / INT8)...", flush=True)
    loaded = load_model(model_path, cpu_threads=_configured_cpu_threads(), local_files_only=local_only)
    mel_inputs = loaded.feature_extractor.mel_filters.shape[0]
    if mel_inputs != getattr(loaded.model, "n_mels", mel_inputs):
        raise ValueError("The Whisper preprocessor does not match the model.")
    print("Whisper model verified.", flush=True)
    return 0


def prepare_model(python, model, *, confirm_download=False):
    """Use the installed interpreter and keep model loading out of the engine process."""
    paths = runtime_paths()
    env = {**os.environ, "HF_HOME": str(paths.models),
           "HF_HUB_CACHE": str(paths.models / "hub"), "HUGGINGFACE_HUB_CACHE": str(paths.models / "hub")}
    cwd = paths.project_root / "setup"
    command = [str(python), "-m", "videomind.whisper_models", "--model=" + model]
    try:
        if not confirm_download:
            code = subprocess.run(command, env=env, cwd=cwd, check=False).returncode
        else:
            code = subprocess.run([*command, "--local-only"], env=env, cwd=cwd, check=False,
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
                    ["powershell.exe", "-NoProfile", "-Command", script], env=env, cwd=cwd, check=False,
                    creationflags=subprocess.CREATE_NEW_CONSOLE,
                ).returncode
                if code in (CANCELLED, 0xC000013A, -1073741510):
                    raise AppError("CANCELLED", "The Whisper model download was cancelled.")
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
