"""Prepare project-local diarization models with the Setup virtual environment."""

from getpass import GetPassWarning, getpass
from importlib.util import find_spec
import os
from pathlib import Path
import subprocess
import sys
import warnings

PACKAGE = "pyannote-onnx-community"
UPSTREAM_COMMIT = "86a95ebb6792c90cf2f29a76ed8743f635ebadcf"
UPSTREAM_ZIP = f"https://github.com/ben91lin/{PACKAGE}/archive/{UPSTREAM_COMMIT}.zip"
MODEL_DIR = Path(__file__).resolve().parents[1] / "runtime" / "diarization"
ONNX_FILE = "onnx/model.onnx"
PLDA_REPO = "pyannote/speaker-diarization-community-1"
MODEL_FILES = (
    ("onnx-community/pyannote-segmentation-3.0", "segmentation", ONNX_FILE),
    ("onnx-community/wespeaker-voxceleb-resnet34-LM", "embedding", ONNX_FILE),
    (PLDA_REPO, "", "plda/plda.npz"),
    (PLDA_REPO, "", "plda/xvec_transform.npz"),
)


def _missing_models(model_dir):
    missing = []
    for repo, folder, filename in MODEL_FILES:
        path = model_dir / folder / filename
        if not path.is_file() or path.stat().st_size == 0:
            missing.append((repo, folder, filename))
    return missing


def load_diarization(model_dir=MODEL_DIR):
    missing = _missing_models(model_dir)
    if missing:
        _, folder, filename = missing[0]
        raise FileNotFoundError(f"Missing local model: {model_dir / folder / filename}. Rerun Setup.")

    from pyannote_onnx_community import ONNXSpeakerDiarization
    from pyannote_onnx_community.config import SDConfig

    return ONNXSpeakerDiarization(
        segmentation_repo=str(model_dir / "segmentation" / ONNX_FILE),
        embedding_repo=str(model_dir / "embedding" / ONNX_FILE),
        config=SDConfig(plda_repo_id=str(model_dir)),
        providers=["CPUExecutionProvider"],
    )


def _install_package():
    if find_spec("pyannote_onnx_community") is not None:
        return

    print(f"Installing {PACKAGE} in the Setup Python environment...", flush=True)
    pip = [sys.executable, "-m", "pip", "install"]
    result = subprocess.run([*pip, PACKAGE], capture_output=True, text=True, errors="replace")
    print(result.stdout, end="", flush=True)
    print(result.stderr, end="", file=sys.stderr, flush=True)
    if result.returncode and f"No matching distribution found for {PACKAGE}" in result.stderr:
        print(f"Package unavailable from the pip index. Trying upstream ZIP at {UPSTREAM_COMMIT}...", flush=True)
        result = subprocess.run([*pip, UPSTREAM_ZIP])
    if result.returncode:
        raise RuntimeError(f"Could not install {PACKAGE} with Setup's Python (pip exit {result.returncode}).")


def _prompt_token():
    print(f"Accept the model conditions at https://huggingface.co/{PLDA_REPO}", flush=True)
    print("Create a read token with access to the model at https://huggingface.co/settings/tokens", flush=True)
    if not sys.stdin.isatty():
        raise RuntimeError("Hugging Face authorization requires an interactive Setup console.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", GetPassWarning)
        token = getpass("Hugging Face token (hidden): ").strip()
    if not token:
        raise RuntimeError("A Hugging Face token is required to download the PLDA models.")
    return token


def _download_models(model_dir):
    # Keep download caches project-local while allowing existing Hub login credentials.
    os.environ.update(HF_DEBUG="0", HF_HUB_VERBOSITY="warning", HF_HUB_CACHE=str(model_dir / ".cache" / "hub"),
                      HF_XET_CACHE=str(model_dir / ".cache" / "xet"))
    from huggingface_hub import get_token, hf_hub_download
    from huggingface_hub.errors import HfHubHTTPError

    token = None
    prompted = False
    for repo, folder, filename in _missing_models(model_dir):
        local_dir = model_dir / folder
        if repo == PLDA_REPO and token is None:
            token = get_token()
            if not token:
                token = _prompt_token()
                prompted = True
        print(f"Downloading diarization model {repo}/{filename}...", flush=True)
        while True:
            try:
                hf_hub_download(repo, filename, local_dir=local_dir,
                                token=token if repo == PLDA_REPO else False,
                                force_download=(local_dir / filename).is_file())
                break
            except HfHubHTTPError as error:
                status = error.response.status_code if error.response is not None else None
                if repo == PLDA_REPO and status in (401, 403):
                    if not prompted:
                        token = _prompt_token()
                        prompted = True
                        continue
                    raise RuntimeError("Hugging Face denied PLDA access. Check the model conditions and token permissions.") from None
                raise RuntimeError(f"Could not download {repo}/{filename} (HTTP {status}).") from None
            except Exception as error:
                raise RuntimeError(f"Could not download {repo}/{filename} ({type(error).__name__}). "
                                   "Check the network and available disk space.") from None


def prepare_diarization(model_dir):
    _install_package()
    _download_models(model_dir)
    print("Validating speaker diarization models (CPU)...", flush=True)
    load_diarization(model_dir)

    # The pipeline only loads PLDA on its first clustering call.
    from pyannote_onnx_community._plda import PLDA

    PLDA.from_pretrained(model_dir)
    print("Speaker diarization is ready.", flush=True)


if __name__ == "__main__":
    try:
        prepare_diarization(Path(sys.argv[1]).resolve())
    except KeyboardInterrupt:
        print("\nSpeaker diarization preparation cancelled.", file=sys.stderr)
        raise SystemExit(130) from None
    except Exception as error:
        print(f"Speaker diarization setup failed: {error}", file=sys.stderr, flush=True)
        raise SystemExit(1) from None
