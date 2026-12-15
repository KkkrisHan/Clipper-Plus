import logging
import sys
from copy import deepcopy
from pathlib import Path
from threading import Lock
from types import GeneratorType

from .clip_text import _digest
from .config import (TRANSCRIPTION_LIMITS, fresh_transcription_resources, load_config, save_diarization,
                     save_transcription_resources, save_whisper_model)
from .contracts import PROTOCOL_VERSION, COMMANDS, encode_message, required_text, validate_request
from .diarization_setup import run_diarization_setup
from .errors import AppError
from .jobs import JobManager, TERMINAL, WAITING_FOR_SUBTITLE_CHOICE, WAITING_FOR_SUBTITLE_DECISION, WAITING_FOR_VIDEO_SOURCE
from .storage import save_markdown
from .completed_store import CompletedMarkdownStore, MAX_MARKDOWN_BYTES, canonical_url, check_replacement, result_digest
from .runtime import complete_settings_migration, pending_settings_migration, runtime_paths
from .workflow import process_video_steps, validate_original_subtitles
from .downloader import _validate_url
from .whisper_models import MODELS, model_options, prepare_model

_log = logging.getLogger("videomind.engine")


def _video_metadata(value):
    if not isinstance(value, dict) or len(encode_message(value)) > MAX_MARKDOWN_BYTES + 100_000:
        raise AppError("INVALID_REQUEST", "Invalid page metadata.")
    return value


class Application:
    def __init__(self, config=None, *, transcriber=None, cache_store=None):
        self.config = config
        self.cache_store = cache_store or CompletedMarkdownStore(runtime_paths().cache / "completed_markdown.json")
        self.jobs = JobManager(on_completed=lambda task_id, url, result: self.cache_store.store_task_result(url, task_id, result))
        self.model_jobs = JobManager()
        self.diarization_jobs = JobManager()
        self._diarization_lock = Lock()
        self._export_lock = Lock()
        self._partial_export = None
        self.transcriber = transcriber or process_video_steps

    def has_active_operations(self):
        return any((task := jobs.status(include_result=False)) and task["state"] not in TERMINAL
                   for jobs in (self.jobs, self.model_jobs, self.diarization_jobs))

    def _switch_model(self, model, previous):
        python = Path(sys.executable).with_name("python.exe")
        prepare_model(python, model, confirm_download=True)
        save_whisper_model(model, previous)

    def _set_diarization(self, payload):
        enabled, maintenance = payload.get("enabled"), payload.get("maintenance", False)
        if type(enabled) is not bool or type(maintenance) is not bool:
            raise AppError("INVALID_REQUEST", "Invalid diarization setting.")
        with self._diarization_lock:
            task = self.diarization_jobs.status()
            if task and task["state"] not in TERMINAL:
                raise AppError("DIARIZATION_BUSY", "A speaker diarization operation is already running.", True)
            if not enabled:
                active_video = self.jobs.status() if maintenance else None
                if active_video and active_video["state"] not in TERMINAL:
                    raise AppError("DIARIZATION_VIDEO_BUSY", "Wait for the current video task to finish before uninstalling speaker diarization.", True)
                save_diarization(False)
                if not maintenance:
                    return "ok", {"IsDiarization": False}
                operation = "uninstall"
            else:
                config = self.config if self.config is not None else load_config()
                if config.get("IsDiarization", False):
                    return "ok", {"IsDiarization": True}
                operation = "install" if maintenance else "check"

            def worker(_progress, _cancel):
                ready = run_diarization_setup(operation)
                if operation == "check" and not ready:
                    return {"needs_install": True}
                if enabled:
                    save_diarization(True)
                return None

            task_id = self.diarization_jobs.start(operation, worker)
            return "accepted", {"task_id": task_id}

    def handle(self, request):
        identifier = request.get("id") if isinstance(request, dict) and isinstance(request.get("id"), str) else None
        candidate_type = request.get("type") if isinstance(request, dict) else None
        request_type = candidate_type if isinstance(candidate_type, str) and candidate_type in COMMANDS else "unknown"
        raw_version = request.get("protocol_version") if isinstance(request, dict) else None
        request_version = ("unspecified" if raw_version is None else raw_version
                           if type(raw_version) is int and -1 <= raw_version <= 99 else "invalid")
        # Status polling is not an event; JobManager logs actual state changes.
        if request_type not in {"GET_TASK_STATUS", "GET_CONFIGURATION"}:
            _log.info("request_received command=%s protocol_version=%s", request_type, request_version)
        try:
            command, payload = validate_request(request)
            structured = payload.get("structured", False)
            if type(structured) is not bool:
                raise AppError("INVALID_REQUEST", "Structured result selection must be a boolean.")
            if command == "GET_TASK_STATUS":
                task_id = payload.get("task_id")
                if task_id is not None and not isinstance(task_id, str):
                    raise AppError("INVALID_REQUEST", "Invalid task id.")
                url = required_text(payload, "url", 8192) if "url" in payload else None
                if url is None:
                    data = {"task": self.jobs.status(task_id, structured=structured)}
                else:
                    task, matches_source = self.jobs.status_for_source(canonical_url(url))
                    if task_id is not None and (not matches_source or task["task_id"] != task_id):
                        raise AppError("TASK_NOT_FOUND", "This task is no longer available.")
                    data = {"task": task, "matches_source": matches_source}
                response = {"id": identifier, "status": "ok", "data": data}
                encode_message(response)
                return response
            model_switch = self.model_jobs.status() if command == "GET_CONFIGURATION" else None
            diarization_task = self.diarization_jobs.status() if command == "GET_CONFIGURATION" else None
            config = self.config if self.config is not None else load_config()
            status, data = "ok", {}
            if command == "GET_CONFIGURATION":
                if model_switch is not None:
                    model_switch = {key: model_switch[key] for key in ("task_id", "state", "error")}
                model = config["whisper"]["model"]
                data = {"language": "en", "protocol_version": PROTOCOL_VERSION,
                        "whisper": {"model": model, "options": model_options(model), "switch": model_switch}}
                data["IsDiarization"] = config.get("IsDiarization", False)
                data["transcription"] = fresh_transcription_resources(config)
                data["diarization_task"] = (
                    {key: diarization_task[key] for key in ("task_id", "state", "kind", "error", "result")}
                    if diarization_task is not None else None
                )
            elif command == "SET_DIARIZATION":
                status, data = self._set_diarization(payload)
            elif command == "SET_TRANSCRIPTION_RESOURCES":
                if set(payload) - set(TRANSCRIPTION_LIMITS) or not payload:
                    raise AppError("INVALID_REQUEST", "Invalid transcription resource update.")
                updates = {name: payload[name] for name in TRANSCRIPTION_LIMITS if name in payload}
                data = {"transcription": save_transcription_resources(updates)}
            elif command == "SWITCH_WHISPER_MODEL":
                model = required_text(payload, "model", 32)
                if model not in MODELS:
                    raise AppError("WHISPER_MODEL_INVALID", "Choose a supported Whisper model.")
                previous = config["whisper"]["model"]
                task_id = self.model_jobs.start("whisper-model", lambda _progress, _cancel: self._switch_model(model, previous))
                status, data = "accepted", {"task_id": task_id}
            elif command in {"START_TRANSCRIPTION", "START_SUBTITLE_PROCESSING"}:
                url = required_text(payload, "url", 8192)
                _validate_url(url)
                metadata = _video_metadata(payload.get("metadata", {}))
                options = {}
                if command == "START_SUBTITLE_PROCESSING":
                    original_subtitles = payload.get("original_subtitles")
                    validate_original_subtitles(original_subtitles)
                    if not isinstance(metadata.get("markdown", ""), str) or not isinstance(metadata.get("original_transcript", ""), str):
                        raise AppError("INVALID_REQUEST", "Original clipping and transcript Markdown must be text.")
                    original_markdown_has_subtitles = payload.get("original_markdown_has_subtitles", False)
                    if type(original_markdown_has_subtitles) is not bool:
                        raise AppError("INVALID_REQUEST", "Original Markdown subtitle presence must be a boolean.")
                    options["original_subtitles"] = original_subtitles
                    options["original_markdown_has_subtitles"] = original_markdown_has_subtitles
                    if "original_markdown_subtitle_span" in payload:
                        span = payload["original_markdown_subtitle_span"]
                        if (not isinstance(span, list) or len(span) != 2 or any(type(index) is not int for index in span)
                                or not 0 <= span[0] < span[1] <= len(metadata.get("markdown", ""))):
                            raise AppError("INVALID_REQUEST", "The original Markdown subtitle span is invalid.")
                        options["original_markdown_subtitle_span"] = span
                elif {"original_subtitles", "original_markdown_has_subtitles", "original_markdown_subtitle_span"} & payload.keys():
                    raise AppError("INVALID_REQUEST", "Use the subtitle processing command for original subtitles.")
                replace_version = required_text(payload, "replace_cache_version", 256) if "replace_cache_version" in payload else None
                restart = payload.get("restart")
                if "restart" in payload and (not isinstance(restart, dict) or options or replace_version is not None):
                    raise AppError("INVALID_REQUEST", "Invalid video restart.")
                replacement = None
                with self._diarization_lock:
                    config = deepcopy(self.config) if self.config is not None else load_config()
                    is_diarization = config.get("IsDiarization", False)
                    if restart is not None:
                        current, matches_source = self.jobs.status_for_source(canonical_url(url), include_replacement=True)
                        if current and current["state"] not in TERMINAL:
                            raise AppError("TASK_BUSY", "Another task is active. Wait for it to finish or cancel it.", True)
                        if "failed_task_id" in restart:
                            failed_id = required_text(restart, "failed_task_id", 128)
                            if not matches_source or current["task_id"] != failed_id or current["state"] != "FAILED":
                                raise AppError("VIDEO_CACHE_CHANGED", "The video task changed. Reopen the popup.", True)
                            replacement = current["replacement"]
                            if restart.get("create_new") is True:
                                replacement = None
                            if replacement is not None:
                                entry = self.cache_store.get_markdown(url, structured=True)
                                check_replacement(entry, entry["result"] if entry else None, replacement)
                        else:
                            version = required_text(restart, "cache_version", 256)
                            previous_id = restart.get("previous_task_id")
                            if previous_id is not None:
                                required_text(restart, "previous_task_id", 128)
                            entry = self.cache_store.get_markdown(url, structured=True)
                            if (entry is None or entry["cache_version"] != version
                                    or (matches_source and current["task_id"] != previous_id)):
                                raise AppError("VIDEO_CACHE_CHANGED", "The cached clip changed. Reopen the popup.", True)
                            replacement = {"replace_cache_version": version, "replace_result_digest": result_digest(entry["result"])}
                    elif replace_version is not None:
                        if not is_diarization:
                            raise AppError("DIARIZATION_SETTING_CHANGED", "Speaker diarization is now disabled. Reopen the popup.", True)
                        entry = self.cache_store.get_markdown(url)
                        if not entry or entry["IsDiarization"] or entry["cache_version"] != replace_version:
                            raise AppError("VIDEO_CACHE_CHANGED", "The cached clip changed. Reopen the popup to load the latest text.", True)
                        replacement = {"replace_cache_version": replace_version, "replace_content_digest": _digest(entry["markdown"])}

                    if replacement is None and self.cache_store.get_markdown(url) is not None:
                        raise AppError("VIDEO_CACHE_CHANGED", "A saved result exists. Reopen the clip or choose Reprocess.", True)

                    def worker(progress, cancel, source=None):
                        input_metadata, input_options = metadata, options
                        if restart is not None:
                            if source is None:
                                raise AppError("VIDEO_REPROCESS_SOURCE_UNAVAILABLE", "The original clipping could not be read.", True)
                            input_metadata, subtitles = source
                            transcript = input_metadata.pop("original_transcript", None)
                            if subtitles:
                                use_whisper = yield WAITING_FOR_SUBTITLE_CHOICE
                                if not use_whisper:
                                    input_options = {"original_subtitles": subtitles}
                                    if transcript:
                                        input_metadata["original_transcript"] = transcript
                        result = self.transcriber(url, input_metadata, config["whisper"], progress, cancel,
                                                  service_config=config.get("service", {}), is_diarization=is_diarization,
                                                  **input_options)
                        if isinstance(result, GeneratorType):
                            result = yield from result
                        return {"IsDiarization": False, **result, **(replacement or {})}

                    task_id = self.jobs.start("transcription", worker, source_url=url, wait_for_source=restart is not None,
                                              replacement=replacement)
                status, data = "accepted", {"task_id": task_id}
            elif command == "CANCEL_TASK":
                data = {"task": self.jobs.cancel(required_text(payload, "task_id", 128))}
            elif command == "RESOLVE_VIDEO_SOURCE":
                source = payload.get("source")
                if source is not None:
                    if not isinstance(source, dict):
                        raise AppError("INVALID_REQUEST", "Invalid video source.")
                    metadata = _video_metadata(source.get("metadata"))
                    subtitles = source.get("original_subtitles")
                    if subtitles is not None:
                        validate_original_subtitles(subtitles)
                    if not isinstance(metadata.get("original_transcript", ""), str):
                        raise AppError("INVALID_REQUEST", "Original transcript Markdown must be text.")
                    source = (metadata, subtitles)
                data = {"task": self.jobs.resolve(required_text(payload, "task_id", 128), WAITING_FOR_VIDEO_SOURCE, source)}
            elif command in {"RESOLVE_SUBTITLE_ALIGNMENT", "RESOLVE_SUBTITLE_CHOICE"}:
                use_whisper = payload.get("use_whisper")
                if type(use_whisper) is not bool:
                    raise AppError("INVALID_REQUEST", "Choose whether to transcribe the audio with Whisper.")
                state = WAITING_FOR_SUBTITLE_CHOICE if command == "RESOLVE_SUBTITLE_CHOICE" else WAITING_FOR_SUBTITLE_DECISION
                data = {"task": self.jobs.resolve(required_text(payload, "task_id", 128), state, use_whisper)}
            elif command == "SAVE_ORIGINAL":
                markdown = required_text(payload, "markdown", MAX_MARKDOWN_BYTES)
                title = required_text(payload, "title", 1000)
                source_url = payload.get("source_url")
                if source_url is not None:
                    source_url = required_text(payload, "source_url", 8192)
                    version = required_text(payload, "cache_version", 256) if "cache_version" in payload else None
                    # Keep the path after a failed metadata commit. A repeated request can
                    # finish the same export without creating another copy.
                    with self._export_lock:
                        signature = result_digest([identifier, source_url, title, markdown, version, config["storage"]["original_dir"]])
                        created = None

                        def create_file():
                            nonlocal created
                            if self._partial_export and self._partial_export[0] == signature:
                                path = Path(self._partial_export[1])
                                if (not path.is_symlink() and path.is_file() and path.stat().st_size <= MAX_MARKDOWN_BYTES
                                        and path.read_bytes() == markdown.encode("utf-8")):
                                    created = str(path)
                            if not created:
                                created = save_markdown(config, markdown, title)
                            return created

                        try:
                            data = self.cache_store.update_markdown(source_url, markdown, title, version, create_file=create_file)
                        except Exception:
                            if not created:
                                raise
                            self._partial_export = (signature, created)
                            return {"id": identifier, "status": "error", "data": {"path": created, "file_created": True},
                                    "error": AppError("EXPORT_METADATA_FAILED",
                                                      "The file was created but its cache metadata could not be saved. Check the returned path.").to_dict()}
                        self._partial_export = None
                else:
                    data = {"path": save_markdown(config, markdown, title)}
            elif command == "GET_CACHED_MARKDOWN":
                url = required_text(payload, "url", 8192)
                key = canonical_url(url)
                language = payload.get("ui_language", "en")
                if language not in {"en", "zh-CN", "ja"}:
                    language = "en"
                current, matches_source = self.jobs.status_for_source(key)
                while True:
                    entry = self.cache_store.get_markdown(url, structured=structured)
                    latest, latest_matches = self.jobs.status_for_source(key)
                    # A completion between the reads can publish a newer cache entry.
                    previous_id = current["task_id"] if current else None
                    latest_id = latest["task_id"] if latest else None
                    completed = latest and latest["state"] == "COMPLETED"
                    already_completed = current and current["state"] == "COMPLETED"
                    current, matches_source = latest, latest_matches
                    if previous_id == latest_id and bool(already_completed) == bool(completed):
                        break
                active_task = current if matches_source and current["state"] not in TERMINAL else None
                data = {"entry": entry, "language": language, "IsDiarization": config.get("IsDiarization", False),
                        "active_task": active_task, "source_task": current if matches_source and not active_task else None,
                        "current_task_id": current["task_id"] if current else None}
            elif command == "REMOVE_CACHED_SPEAKERS":
                url = required_text(payload, "url", 8192)
                cache_version = required_text(payload, "cache_version", 256)
                with self._diarization_lock:
                    config = self.config if self.config is not None else load_config()
                    if config.get("IsDiarization", False):
                        raise AppError("DIARIZATION_SETTING_CHANGED", "Speaker diarization is now enabled. Reopen the popup.", True)
                    data = {"entry": self.cache_store.remove_speakers(url, cache_version, structured=structured)}
            elif command == "GET_HISTORY_MARKDOWN":
                url = required_text(payload, "url", 8192)
                data = {"entry": self.cache_store.get_history_markdown(url, structured=structured)}
            elif command == "UPDATE_CACHED_RESULT":
                url = required_text(payload, "url", 8192)
                cache_version = required_text(payload, "cache_version", 256) if "cache_version" in payload else None
                data = self.cache_store.update_result(url, payload.get("patch"), cache_version,
                                                      editor=payload.get("editor_id"), sequence=payload.get("sequence"))
            elif command == "UPDATE_CACHED_MARKDOWN":
                url = required_text(payload, "url", 8192)
                markdown = payload.get("markdown")
                title = payload.get("title")
                if title is not None and (not isinstance(title, str) or len(title) > 1000):
                    raise AppError("INVALID_REQUEST", "Invalid video title.")
                cache_version = required_text(payload, "cache_version", 256) if "cache_version" in payload else None
                data = self.cache_store.update_markdown(url, markdown, title, cache_version,
                                                        editor=payload.get("editor_id"), sequence=payload.get("sequence"))
            elif command == "DELETE_CACHED_MARKDOWN":
                url = required_text(payload, "url", 8192)
                local_path = payload.get("local_path")
                if local_path is not None and (not isinstance(local_path, str) or not local_path):
                    raise AppError("INVALID_REQUEST", "Invalid downloaded Markdown path.")
                data = {"deleted": self.cache_store.delete_markdown(url, local_path)}
            elif command == "GET_HISTORY":
                query = payload.get("query", "")
                limit = payload.get("limit", 50)
                offset = payload.get("offset", 0)
                data = self.cache_store.list_history(query, limit, offset)
            elif command == "DELETE_HISTORY":
                url = required_text(payload, "url", 8192)
                delete_cache = payload.get("delete_cache", False)
                if type(delete_cache) is not bool:
                    raise AppError("INVALID_REQUEST", "Invalid cache deletion option.")
                data = {"deleted": self.cache_store.delete_history(url, delete_cache)}
            elif command == "CLEAR_HISTORY":
                delete_cache = payload.get("delete_cache", False)
                if type(delete_cache) is not bool:
                    raise AppError("INVALID_REQUEST", "Invalid cache deletion option.")
                data = {"deleted_count": self.cache_store.clear_history(delete_cache)}
            elif command == "GET_PENDING_SETTINGS_MIGRATION":
                data = pending_settings_migration()
            elif command == "COMPLETE_SETTINGS_MIGRATION":
                data = complete_settings_migration(required_text(payload, "id", 128))
            response = {"id": identifier, "status": status, "data": data}
            encode_message(response)
            return response
        except Exception as exc:
            error = exc if isinstance(exc, AppError) else AppError("INTERNAL_ERROR", "The engine could not process this request.")
            _log.warning("request_rejected command=%s protocol_version=%s error_code=%s",
                         request_type, request_version, error.code)
            return {"id": identifier, "status": "error", "error": error.to_dict()}
