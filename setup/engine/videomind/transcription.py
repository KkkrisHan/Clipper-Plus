"""Whisper model loading and batch inference for a downloaded audio file."""
import math

from .config import transcription_resources
from .errors import AppError, _log_exception, _safe_error
from .whisper_models import DEFAULT_MODEL, load_model
from .observability import phase


def _whisper_worker(audio, config, connection):
    try:
        with phase("whisper.load_model", connection=connection):
            from av.error import FFmpegError
            from faster_whisper import BatchedInferencePipeline
            # The worker reads auth.json itself so a running task never keeps a stale submission-time value.
            resources = transcription_resources()
            model = load_model(config.get("model", DEFAULT_MODEL), cpu_threads=resources["cpu_threads"])
            pipeline = BatchedInferencePipeline(model)
    except Exception as exc:
        _log_exception("whisper_model_load", exc)
        raise _safe_error(exc, "model") from None
    try:
        # Word times preserve each sentence's first-word timestamp when Whisper groups multiple sentences.
        with phase("whisper.prepare_audio_and_language", connection=connection):
            segments, info = pipeline.transcribe(audio, language=None, task="transcribe", multilingual=True,
                                                 batch_size=resources["batch_size"], beam_size=5, vad_filter=True,
                                                 word_timestamps=True)
        output = []
        duration = float(getattr(info, "duration", 0) or 0)
        last = -1
        with phase("whisper.inference_and_word_timestamps", connection=connection):
            for segment in segments:
                start, end = float(segment.start), float(segment.end)
                text = str(segment.text).strip()
                if text:
                    words = [{"start": float(word.start), "end": float(word.end), "text": word.word}
                             for word in (getattr(segment, "words", None) or [])]
                    output.append({"start": start, "end": end, "text": text, "words": words})
                if math.isfinite(duration) and duration > 0 and 0 <= end <= duration:
                    percent = min(99, int(end / duration * 100))
                    if percent > last:
                        last = percent
                        connection.send(("progress", ("TRANSCRIBING", percent, "Transcribing speech.")))
        return output
    except FFmpegError as exc:
        _log_exception("whisper_audio_decode", exc)
        raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded audio is unreadable or uses an unsupported format.") from None
    except Exception as exc:
        _log_exception("whisper_audio_transcription", exc)
        raise _safe_error(exc, "transcription") from None
