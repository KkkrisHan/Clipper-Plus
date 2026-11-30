"""Whisper model loading and batch inference for a downloaded audio file."""
import math

from .errors import AppError, _log_exception, _safe_error


def _whisper_worker(audio, config, connection):
    try:
        from av.error import FFmpegError
        from faster_whisper import BatchedInferencePipeline, WhisperModel
        model = WhisperModel(config.get("model", "base"), device="cpu", compute_type="int8",
                             cpu_threads=8)
        pipeline = BatchedInferencePipeline(model)
    except Exception as exc:
        _log_exception("whisper_model_load", exc)
        raise _safe_error(exc, "model") from None
    try:
        configured_language = config.get("language", "auto")
        language = None if configured_language in {None, "", "auto"} else configured_language
        # Word times let the local formatter give each sentence its real first-word
        # timestamp, including when Whisper returns multiple sentences in one segment.
        segments, info = pipeline.transcribe(audio, language=language, batch_size=8, beam_size=5,
                                             vad_filter=True, word_timestamps=True)
        output = []
        duration = max(float(getattr(info, "duration", 0) or 0), 1)
        last = -1
        for segment in segments:
            start, end = float(segment.start), float(segment.end)
            text = str(segment.text).strip()
            if not (math.isfinite(start) and math.isfinite(end)):
                continue
            if text:
                item = {"start": max(0, start), "end": max(0, start, end), "text": text}
                words = getattr(segment, "words", None)
                if words:
                    item["words"] = [
                        {"start": max(0, float(word.start)),
                         "end": max(0, float(word.end)),
                         "text": str(word.word)}
                        for word in words
                        if math.isfinite(float(word.start)) and math.isfinite(float(word.end))
                        and str(word.word)
                    ]
                output.append(item)
            percent = int(min(100, max(0, end) * 100 / duration))
            if percent > last:
                last = percent
                connection.send(("progress", ("TRANSCRIBING", 0.5 + 0.4 * percent / 100, "Transcribing speech.")))
        return output
    except FFmpegError as exc:
        _log_exception("whisper_audio_decode", exc)
        raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The downloaded audio is unreadable or uses an unsupported format.") from None
    except Exception as exc:
        _log_exception("whisper_audio_transcription", exc)
        raise _safe_error(exc, "transcription") from None
