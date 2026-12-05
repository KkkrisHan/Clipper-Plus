"""Run speaker diarization with the project-local CPU models."""

from .errors import AppError
from .runtime import runtime_paths

ONNX_FILE = "onnx/model.onnx"
PLDA_REPO = "pyannote/speaker-diarization-community-1"
MODEL_FILES = (
    ("onnx-community/pyannote-segmentation-3.0", "segmentation", ONNX_FILE),
    ("onnx-community/wespeaker-voxceleb-resnet34-LM", "embedding", ONNX_FILE),
    (PLDA_REPO, "", "plda/plda.npz"),
    (PLDA_REPO, "", "plda/xvec_transform.npz"),
)


def missing_models(model_dir):
    missing = []
    for repo, folder, filename in MODEL_FILES:
        path = model_dir / folder / filename
        if not path.is_file() or path.stat().st_size == 0:
            missing.append((repo, folder, filename))
    return missing


def load_diarization(model_dir=None):
    if model_dir is None:
        model_dir = runtime_paths().root / "diarization"
    missing = missing_models(model_dir)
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


def diarize(audio_path: str) -> list[dict]:
    """Return speaker intervals in seconds, rounded to milliseconds."""
    from av.error import FFmpegError

    pipeline = load_diarization()
    try:
        output = pipeline(audio_path)
    except FFmpegError as exc:
        raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded audio is missing, unreadable, or uses an unsupported format.") from exc
    return [
        {"start": round(float(turn.start), 3), "end": round(float(turn.end), 3), "speaker": speaker}
        for turn, _, speaker in output.speaker_diarization.itertracks(yield_label=True)
    ]
