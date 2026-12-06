"""Whisper model loading and batch inference for a downloaded audio file."""
import math

from .errors import AppError, _log_exception, _safe_error
from .whisper_models import DEFAULT_MODEL, load_model


def _whisper_worker(audio, config, connection):
    try:
        from av.error import FFmpegError
        from faster_whisper import BatchedInferencePipeline
        model = load_model(config.get("model", DEFAULT_MODEL))
        pipeline = BatchedInferencePipeline(model)
    except Exception as exc:
        _log_exception("whisper_model_load", exc)
        raise _safe_error(exc, "model") from None
    try:
        # Word times let the local formatter give each sentence its real first-word
        # timestamp, including when Whisper returns multiple sentences in one segment.
        segments, info = pipeline.transcribe(audio, language=None, task="transcribe", multilingual=True,
                                             batch_size=8, beam_size=5, vad_filter=True, word_timestamps=True)
        output = []
        duration = float(getattr(info, "duration", 0) or 0)
        last = -1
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
