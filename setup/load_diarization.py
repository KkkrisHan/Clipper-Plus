"""Check, prepare, or remove diarization in the Setup virtual environment."""

import argparse
from getpass import GetPassWarning, getpass
from importlib import metadata
from importlib.util import find_spec
import os
from pathlib import Path
import shutil
import subprocess
import sys
import warnings

from videomind.errors import _safe_diagnostic
from videomind.speaker_diarize import MODEL_FILES, PLDA_REPO, load_diarization, missing_models

PACKAGE = "pyannote-onnx-community"
EXCLUSIVE_PACKAGES = {PACKAGE, "kaldi-native-fbank", "pyannote-core", "scipy"}
DEPENDENCIES = {"numpy": "numpy", "onnxruntime": "onnxruntime", "scipy": "scipy.linalg",
                "av": "av", "huggingface-hub": "huggingface_hub",
                "kaldi-native-fbank": "kaldi_native_fbank", "pyannote-core": "pyannote.core"}
UPSTREAM_COMMIT = "86a95ebb6792c90cf2f29a76ed8743f635ebadcf"
UPSTREAM_ZIP = f"https://github.com/ben91lin/{PACKAGE}/archive/{UPSTREAM_COMMIT}.zip"


def _can_import(module):
    return subprocess.run([sys.executable, "-c", "import importlib, sys; importlib.import_module(sys.argv[1])", module],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def _install_package():
    def can_load():
        return _can_import("onnxruntime") and _can_import("pyannote_onnx_community")

    if can_load():
        return
    pip = [sys.executable, "-m", "pip", "--no-input", "install"]
    print(f"Installing or repairing {PACKAGE} in the Setup Python environment...", flush=True)
    missing_on_index = False
    with subprocess.Popen([*pip, PACKAGE], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, errors="replace") as process:
        for line in process.stdout:
            print(line, end="", flush=True)
            missing_on_index |= f"No matching distribution found for {PACKAGE}" in line
        code = process.wait()
    if code and missing_on_index:
        print(f"Package unavailable from the pip index. Trying upstream ZIP at {UPSTREAM_COMMIT}...", flush=True)
        code = subprocess.run([*pip, UPSTREAM_ZIP]).returncode
    if code:
        raise RuntimeError(f"Could not install {PACKAGE} with Setup's Python (pip exit {code}).")
    if can_load():
        return
    for name, module in DEPENDENCIES.items():
        if _can_import(module):
            continue
        version = metadata.version(name)
        print(f"Repairing {name} {version}...", flush=True)
        if subprocess.run([*pip, "--force-reinstall", "--no-deps", f"{name}=={version}"]).returncode:
            raise RuntimeError(f"Could not repair {name} {version} with Setup's Python.")
    if not can_load():
        source = metadata.distribution(PACKAGE).read_text("direct_url.json")
        target = UPSTREAM_ZIP if source and UPSTREAM_ZIP in source else f"{PACKAGE}=={metadata.version(PACKAGE)}"
        print(f"Repairing {PACKAGE}...", flush=True)
        if subprocess.run([*pip, "--force-reinstall", "--no-deps", target]).returncode:
            raise RuntimeError(f"Could not repair {PACKAGE} with Setup's Python.")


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


def _download_models(model_dir, models, *, interactive):
    if not models:
        return
    # Keep download caches project-local while allowing existing Hub login credentials.
    os.environ.update(HF_DEBUG="0", HF_HUB_VERBOSITY="warning", HF_HUB_CACHE=str(model_dir / ".cache" / "hub"),
                      HF_XET_CACHE=str(model_dir / ".cache" / "xet"))
    from huggingface_hub import get_token, hf_hub_download
    from huggingface_hub.errors import HfHubHTTPError

    token = None
    prompted = False
    for repo, folder, filename in models:
        local_dir = model_dir / folder
        if repo == PLDA_REPO and token is None:
            token = get_token()
            if not token:
                if not interactive:
                    raise RuntimeError("Hugging Face login with access to the gated PLDA model is required. Sign in to Hugging Face and retry.")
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
                    if interactive and not prompted:
                        token = _prompt_token()
                        prompted = True
                        continue
                    raise RuntimeError("Hugging Face denied PLDA access. Check the model conditions and token permissions.") from None
                raise RuntimeError(f"Could not download {repo}/{filename} (HTTP {status}).") from None
            except Exception as error:
                raise RuntimeError(f"Could not download {repo}/{filename} ({type(error).__name__}). "
                                   "Check the network and available disk space.") from None


def validate_diarization(model_dir):
    load_diarization(model_dir)
    # The pipeline only loads PLDA on its first clustering call.
    import numpy as np
    from pyannote_onnx_community._plda import PLDA

    transformed = PLDA.from_pretrained(model_dir)(np.arange(256, dtype=np.float32).reshape(1, 256))
    if transformed.shape != (1, 128) or not np.isfinite(transformed).all():
        raise ValueError("The diarization PLDA model returned invalid parameters.")


def _models_to_repair(model_dir):
    import numpy as np
    from pyannote_onnx_community._lib import load_embedding_session, load_segmentation_session

    missing = set(missing_models(model_dir))
    for model in MODEL_FILES:
        if model in missing:
            continue
        _, folder, filename = model
        path = model_dir / folder / filename
        try:
            if folder:
                loader = load_segmentation_session if folder == "segmentation" else load_embedding_session
                loader(str(path), providers=["CPUExecutionProvider"])
            else:
                with np.load(path) as arrays:
                    if path.name == "plda.npz":
                        mu, tr, psi = (arrays[key] for key in ("mu", "tr", "psi"))
                        size = mu.size
                        if (mu.shape != (size,) or tr.shape != (size, size) or psi.shape != (size,)
                                or size != 128 or not np.all(psi > 0)
                                or not all(np.isfinite(array).all() for array in (mu, tr, psi))):
                            raise ValueError("Invalid PLDA parameters.")
                        np.linalg.cholesky(tr.T @ tr)
                    else:
                        mean1, mean2, lda = (arrays[key] for key in ("mean1", "mean2", "lda"))
                        if (mean1.shape != (256,) or mean2.shape != (128,) or lda.shape != (256, 128)
                                or not all(np.isfinite(array).all() for array in (mean1, mean2, lda))):
                            raise ValueError("Invalid PLDA transform.")
        except Exception:
            missing.add(model)
    return [model for model in MODEL_FILES if model in missing]


def prepare_diarization(model_dir, *, interactive=True):
    print("Checking speaker diarization dependencies...", flush=True)
    _install_package()
    print("Checking local speaker diarization models...", flush=True)
    _download_models(model_dir, _models_to_repair(model_dir), interactive=interactive)
    print("Validating speaker diarization models (CPU)...", flush=True)
    validate_diarization(model_dir)
    print("Speaker diarization is ready.", flush=True)


def uninstall_diarization(model_dir):
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name

    if model_dir.resolve() != model_dir.parent.resolve() / model_dir.name:
        raise RuntimeError("The diarization directory points outside its expected location.")
    requirements = {}
    for dist in metadata.distributions():
        requirements[canonicalize_name(dist.name)] = {
            canonicalize_name(Requirement(item).name) for item in dist.requires or ()
        }
    removable = EXCLUSIVE_PACKAGES & requirements.keys()
    while removable:
        shared = set().union(*(deps for name, deps in requirements.items() if name not in removable))
        if not (shared & removable):
            break
        removable -= shared
    if PACKAGE in requirements and PACKAGE not in removable:
        raise RuntimeError(f"Another installed package requires {PACKAGE}.")
    if removable:
        print("Uninstalling speaker diarization packages...", flush=True)
        result = subprocess.run([sys.executable, "-m", "pip", "--no-input", "uninstall", "-y", *sorted(removable)])
        if result.returncode:
            raise RuntimeError(f"Could not uninstall speaker diarization packages (pip exit {result.returncode}).")
        if removable & {canonicalize_name(dist.name) for dist in metadata.distributions()}:
            raise RuntimeError("Speaker diarization packages are still installed.")
    if find_spec("pyannote_onnx_community") is not None:
        raise RuntimeError(f"{PACKAGE} is still importable from the Setup Python environment.")
    print("Removing project-local speaker diarization models...", flush=True)
    if model_dir.exists():
        shutil.rmtree(model_dir)
    if model_dir.exists():
        raise RuntimeError("The speaker diarization model directory still exists.")
    print("Speaker diarization was removed.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model_dir", type=Path)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--uninstall", action="store_true")
    parser.add_argument("--non-interactive", action="store_true")
    parser.add_argument("--result-file", type=Path)
    args = parser.parse_args()
    try:
        if args.check:
            validate_diarization(args.model_dir)
        elif args.uninstall:
            uninstall_diarization(args.model_dir)
        else:
            prepare_diarization(args.model_dir, interactive=not args.non_interactive)
        if args.result_file:
            args.result_file.write_text("", encoding="utf-8")
        return 0
    except KeyboardInterrupt:
        print("\nSpeaker diarization preparation cancelled.", file=sys.stderr)
        return 130
    except Exception as error:
        message = f"Speaker diarization {'uninstallation' if args.uninstall else 'preparation'} failed: {_safe_diagnostic(error)}"
        print(message, file=sys.stderr, flush=True)
        if args.result_file:
            args.result_file.write_text(message, encoding="utf-8")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
