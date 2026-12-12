"""Atomic completed clip cache and independent lightweight history index."""

from contextlib import contextmanager
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import re
import threading
import time
from urllib.parse import parse_qs, urlsplit, urlunsplit
from uuid import uuid4

from .clip_text import _digest, move_speaker_markers, remove_speaker_markers
from .contracts import encode_message
from .errors import AppError
from .get_result import PROPERTY_KEYS

_log = logging.getLogger("videomind.cache")
_locks_guard = threading.Lock()
_path_locks: dict[str, threading.RLock] = {}
_YOUTUBE_ID = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
MAX_MARKDOWN_BYTES = 850_000
MAX_STORE_BYTES = 128 * 1024 * 1024
MAX_TITLE_LENGTH = 1000
_MAX_LOCAL_MARKDOWN_BYTES = MAX_MARKDOWN_BYTES


def _replace_with_retry(source: Path, destination: Path) -> None:
    """Retry transient Windows sharing violations while the store lock is held."""
    delay = 0.025
    for attempt in range(8):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt == 7:
                raise
            time.sleep(delay)
            delay = min(delay * 2, 0.25)


def canonical_url(value: str) -> str:
    """Return a stable cache key without discarding meaningful generic query data."""
    if not isinstance(value, str) or not value or len(value) > 8192:
        raise AppError("INVALID_REQUEST", "A valid video URL is required.")
    try:
        parsed = urlsplit(value)
        scheme = parsed.scheme.lower()
        if scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        host = parsed.hostname.rstrip(".").lower()
        port = parsed.port
    except (ValueError, TypeError):
        raise AppError("INVALID_REQUEST", "A valid video URL is required.") from None

    if host in {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"}:
        video_id = None
        if host.endswith("youtu.be"):
            video_id = parsed.path.strip("/").split("/", 1)[0]
        else:
            query = parse_qs(parsed.query, keep_blank_values=True)
            if parsed.path.rstrip("/") == "/watch":
                video_id = (query.get("v") or [None])[0]
            else:
                parts = parsed.path.strip("/").split("/")
                if len(parts) >= 2 and parts[0].lower() in {"shorts", "live", "embed", "v"}:
                    video_id = parts[1]
        if video_id and _YOUTUBE_ID.fullmatch(video_id):
            return f"https://www.youtube.com/watch?v={video_id}"

    # For other sites, preserve the raw query byte-for-byte. Only normalize the
    # scheme/host/default port and discard fragments, which are client-side state.
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"  # IPv6 literal
    default_port = (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
    netloc = host if port is None or default_port else f"{host}:{port}"
    path = parsed.path or "/"
    return urlunsplit((scheme, netloc, path, parsed.query, ""))


def _timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _identity(entry):
    return f"{entry.get('task_id') or ''}:{int(entry.get('IsDiarization') is True)}"


def _cache_version(entry):
    revision = entry.get("revision", 0)
    return _identity(entry) + (f":{revision}" if revision else "")


def _check_edit(entry, expected, leaves, editor, sequence):
    """Version-1 entries start at revision zero. Only touched fields conflict."""
    identity = _identity(entry)
    current = entry.get("revision", 0)
    if expected is None or expected == identity:
        base = 0
    elif isinstance(expected, str) and expected.startswith(identity + ":") and expected[len(identity)+1:].isascii() and expected[len(identity)+1:].isdigit():
        base = int(expected[len(identity)+1:])
    else:
        base = -1
    if not 0 <= base <= current:
        raise AppError("VIDEO_CACHE_CHANGED", "This clip was replaced. Reopen it to load the latest text.", True)
    changes = entry.setdefault("field_revisions", {})
    for name in leaves:
        previous = changes.get(name, {})
        # A newer event from the same open editor supersedes its own earlier input.
        same_writer = editor and editor == previous.get("editor")
        if ((same_writer and sequence <= previous["sequence"]) or
                (not same_writer and previous.get("revision", 0) > base)):
            raise AppError("VIDEO_CACHE_CHANGED", "Another editor changed this field. Copy your draft and reopen the clip.", True)
    entry["revision"] = current + 1
    for name in leaves:
        changes[name] = {"revision": current + 1, "editor": editor, "sequence": sequence}


def _check_cache_version(entry, expected):
    if expected is not None and (not isinstance(entry, dict) or _cache_version(entry) != expected):
        raise AppError("VIDEO_CACHE_CHANGED", "The cached clip changed. Reopen the popup to load the latest text.", True)


def result_digest(result):
    return _digest(json.dumps(result, ensure_ascii=False, sort_keys=True))


def check_replacement(entry, result, condition):
    _check_cache_version(entry, condition.get("replace_cache_version"))
    digest = condition.get("replace_result_digest")
    if digest is not None and (result is None or result_digest(result) != digest):
        raise AppError("VIDEO_CACHE_CHANGED", "The cached clip was edited during processing. Reopen the popup to load the latest text.", True)
    content_digest = condition.get("replace_content_digest")
    if content_digest is not None and (result is None or _digest(result["content"]) != content_digest):
        raise AppError("VIDEO_CACHE_CHANGED", "The transcript was edited while speaker diarization was running.", True)


def _legacy_result(entry):
    # Preserve old notes verbatim; their frontmatter may contain arbitrary user properties.
    properties = dict.fromkeys(PROPERTY_KEYS, "")
    for field, key in (("title", "title"), ("source", "url"), ("created", "completed_at")):
        if isinstance(entry.get(key), str):
            properties[field] = entry[key][:10] if field == "created" else entry[key]
    return {"properties": properties, "content": entry["markdown"]}


def _entry_result(entry):
    if not isinstance(entry, dict):
        return None
    if "result" in entry:
        return entry["result"]
    if isinstance(entry.get("markdown"), str):
        return _legacy_result(entry)
    return None


def _write_result(entry, result):
    entry["result"] = result
    entry.pop("markdown", None)
    entry.pop("title", None)


def _validate_result_shape(result, error_code):
    if (not isinstance(result, dict) or result.keys() != {"properties", "content"}
            or not isinstance(result["content"], str) or not isinstance(result["properties"], dict)
            or result["properties"].keys() != set(PROPERTY_KEYS)
            or any(not isinstance(value, str) for value in result["properties"].values())):
        raise AppError(error_code, "A result requires the seven text properties and text content.")


def _validate_result_size(result, error_code):
    try:
        if len(encode_message(result)) <= MAX_MARKDOWN_BYTES:
            return
    except (AppError, UnicodeError):
        pass
    raise AppError(error_code, "The result must fit within the native message size limit as UTF-8 text.")


def markdown_fields(result):
    return {"title": result["properties"]["title"], "markdown": result["content"]}


def _public_entry(entry, result, structured):
    return {key: entry.get(key) for key in ("url", "completed_at", "task_id")} | {
        "source": "cache", "revision": entry.get("revision", 0), "IsDiarization": entry.get("IsDiarization") is True, "cache_version": _cache_version(entry),
    } | ({"result": result, **({"legacy_content": True} if "result" not in entry or entry.get("legacy_content") else {})}
         if structured else markdown_fields(result))


def _path_lock(path: Path) -> threading.RLock:
    key = str(path.resolve()).casefold()
    with _locks_guard:
        return _path_locks.setdefault(key, threading.RLock())


@contextmanager
def _file_lock(path: Path):
    """Serialize updates across threads and processes without an extra package."""
    lock_path = path.with_name(path.name + ".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with _path_lock(path):
        with lock_path.open("a+b") as stream:
            stream.seek(0, os.SEEK_END)
            if stream.tell() == 0:
                stream.write(b"\0")
                stream.flush()
            stream.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
                try:
                    yield
                finally:
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


class CompletedMarkdownStore:
    """Single-file cache and history store; all mutations are atomic transactions."""

    def __init__(self, path: str | Path):
        self.path = Path(path)

    @staticmethod
    def _empty() -> dict:
        return {"version": 1, "entries": {}, "history": {}}

    def _read_unlocked(self) -> dict:
        if not self.path.exists():
            return self._empty()
        try:
            if self.path.stat().st_size > MAX_STORE_BYTES:
                raise AppError("MARKDOWN_STORE_OVERSIZED",
                               "History exceeds the 128 MiB cache limit. Run Setup with --archive-oversized-cache to keep a backup and start a new cache.")
            value = json.loads(self.path.read_text(encoding="utf-8-sig"))
            if (not isinstance(value, dict) or value.get("version") != 1
                    or not isinstance(value.get("entries"), dict)
                    or not isinstance(value.get("history"), dict)):
                raise ValueError("invalid store schema")
            return value
        except (OSError, ValueError, TypeError) as exc:
            _log.error("completed_markdown_read_failed exception_type=%s", type(exc).__name__)
            raise AppError("MARKDOWN_STORE_UNAVAILABLE", "Completed Markdown storage is unreadable. Check the Clipper Plus data directory.") from None

    def archive_oversized(self):
        with _file_lock(self.path):
            if not self.path.exists() or self.path.stat().st_size <= MAX_STORE_BYTES:
                return None
            archive = self.path.with_name(f"{self.path.stem}.oversized-{uuid4().hex}.json")
            self.path.rename(archive)
            return archive

    def _read(self) -> dict:
        try:
            with _file_lock(self.path):
                return self._read_unlocked()
        except AppError:
            raise
        except (OSError, ValueError, TypeError, UnicodeError) as exc:
            _log.error("completed_markdown_lock_failed stage=read exception_type=%s", type(exc).__name__)
            raise AppError("MARKDOWN_STORE_UNAVAILABLE", "Completed Markdown storage is unavailable. Check the Clipper Plus data directory.") from None

    def _write_unlocked(self, value: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(f".{self.path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            with temporary.open("w", encoding="utf-8", newline="\n") as stream:
                json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
                stream.flush()
                if os.fstat(stream.fileno()).st_size > MAX_STORE_BYTES:
                    raise AppError("MARKDOWN_STORE_FULL", "The result would exceed the 128 MiB local cache limit. Free space in History and try again.", True)
                os.fsync(stream.fileno())
            _replace_with_retry(temporary, self.path)
        except (OSError, ValueError, TypeError, UnicodeError) as exc:
            _log.error("completed_markdown_write_failed stage=atomic_replace exception_type=%s", type(exc).__name__)
            raise AppError("MARKDOWN_PERSISTENCE_FAILED", "Completed Markdown could not be saved to the Clipper Plus data directory.") from None
        finally:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass

    def _update(self, callback):
        try:
            with _file_lock(self.path):
                data = self._read_unlocked()
                result = callback(data)
                self._write_unlocked(data)
                return result
        except AppError:
            raise
        except OSError as exc:
            _log.error("completed_markdown_lock_failed exception_type=%s", type(exc).__name__)
            raise AppError("MARKDOWN_PERSISTENCE_FAILED", "Completed Markdown could not be safely updated.") from None

    def store_task_result(self, source_url: str, task_id: str, result: dict) -> dict:
        if not isinstance(result, dict) or ("result" not in result and not result.get("markdown")):
            _log.error("completed_markdown_persist_failed stage=validate_result error_code=MARKDOWN_PERSISTENCE_FAILED")
            raise AppError("MARKDOWN_PERSISTENCE_FAILED", "The completed task did not contain a result to save.")
        key = canonical_url(source_url)
        completed_at = _timestamp()
        entry = {"url": source_url, "completed_at": completed_at, "task_id": task_id,
                 "IsDiarization": result.get("IsDiarization") is True}
        clip = result.get("result")
        if "result" not in result:
            title = result.get("title") if isinstance(result.get("title"), str) else "Video"
            clip = _legacy_result({**entry, "title": title[:MAX_TITLE_LENGTH], "markdown": result["markdown"]})
            entry["legacy_content"] = True
        _validate_result_shape(clip, "MARKDOWN_PERSISTENCE_FAILED")
        clip = {"properties": {key: clip["properties"][key] for key in PROPERTY_KEYS}, "content": clip["content"]}
        if entry["IsDiarization"] and result.get("speaker_markers"):
            entry["speaker_markers"] = result["speaker_markers"]
        def save(data):
            previous_entry = data["entries"].get(key)
            previous = data["history"].get(key, {})
            previous_clip = _entry_result(previous_entry)
            if previous_entry is not None and result.get("replace_cache_version") is None:
                raise AppError("VIDEO_CACHE_CHANGED", "This video already has a clip. Reopen it or choose Reprocess.", True)
            check_replacement(previous_entry, previous_clip, result)
            if previous_clip is not None:
                if result.get("replace_cache_version") is not None and "replace_result_digest" not in result and "result" in previous_entry:
                    clip["properties"] = previous_clip["properties"].copy()
                else:
                    clip["properties"]["created"] = previous_clip["properties"]["created"]
            elif isinstance(previous, dict) and isinstance(previous.get("completed_at"), str):
                clip["properties"]["created"] = previous["completed_at"][:10]
            _validate_result_shape(clip, "MARKDOWN_PERSISTENCE_FAILED")
            _validate_result_size(clip, "MARKDOWN_PERSISTENCE_FAILED")
            _write_result(entry, clip)
            data["entries"][key] = entry
            history = {"url": source_url, "title": clip["properties"]["title"][:MAX_TITLE_LENGTH], "completed_at": completed_at,
                       "task_id": task_id, "markdown_available": True}
            if isinstance(previous, dict) and previous.get("local_path"):
                history["local_path"] = previous["local_path"]
            data["history"][key] = history
            return clip

        return self._update(save)

    def get_markdown(self, url: str, *, structured=False) -> dict | None:
        entry = self._read()["entries"].get(canonical_url(url))
        result = _entry_result(entry)
        return _public_entry(entry, result, structured) if result is not None else None

    def get_history_markdown(self, url: str, *, structured=False) -> dict | None:
        key = canonical_url(url)
        data = self._read()
        entry = data["entries"].get(key)
        result = _entry_result(entry)
        if result is not None:
            return _public_entry(entry, result, structured)
        history = data["history"].get(key)
        local_path = history.get("local_path") if isinstance(history, dict) else None
        if not isinstance(local_path, str):
            return None
        path = Path(local_path)
        try:
            if path.is_symlink() or not path.is_file():
                return None
            if path.stat().st_size > _MAX_LOCAL_MARKDOWN_BYTES:
                raise AppError("HISTORY_FILE_TOO_LARGE", "The saved Markdown file is too large to reopen in Clipper Plus.")
            markdown = path.read_text(encoding="utf-8-sig")
            if len(markdown.encode("utf-8")) > MAX_MARKDOWN_BYTES:
                raise AppError("HISTORY_FILE_TOO_LARGE", "The saved Markdown file is too large to reopen in Clipper Plus.")
        except AppError:
            raise
        except (OSError, UnicodeError):
            return None
        return {"url": history.get("url", url), "title": history.get("title", path.stem),
                "markdown": markdown, "completed_at": history.get("completed_at", ""),
                "task_id": history.get("task_id", ""), "source": "file"}

    def remove_speakers(self, url: str, cache_version: str, *, structured=False) -> dict:
        key = canonical_url(url)

        def remove(data):
            entry = data["entries"].get(key)
            _check_cache_version(entry, cache_version)
            if entry.get("IsDiarization") is not True:
                raise AppError("VIDEO_CACHE_CHANGED", "This clip no longer has a speaker classification to remove.", True)
            result = _entry_result(entry)
            result["content"] = remove_speaker_markers(result["content"], entry.get("speaker_markers"))
            if "result" in entry:
                _write_result(entry, result)
            else:
                entry["markdown"] = result["content"]
            entry["IsDiarization"] = False
            entry["revision"] = entry.get("revision", 0) + 1
            entry.pop("speaker_markers", None)
            return _public_entry(entry, result, structured)

        return self._update(remove)

    def update_markdown(self, url, markdown, title=None, cache_version=None, **options):
        return self._patch_result(url, {"properties": {"title": title} if title else {}, "content": markdown},
                                  cache_version, **options)

    def update_result(self, url, patch, cache_version=None, **options):
        return self._patch_result(url, patch, cache_version, **options)

    def _patch_result(self, url, patch, cache_version, *, editor=None, sequence=None, create_file=None):
        if editor is not None and (not isinstance(editor, str) or not 1 <= len(editor) <= 128
                                   or type(sequence) is not int or sequence <= 0 or not cache_version):
            raise AppError("INVALID_REQUEST", "Invalid editor or edit sequence.")
        if (not isinstance(patch, dict) or not patch or patch.keys() - {"properties", "content"}
                or ("content" in patch and not isinstance(patch["content"], str))):
            raise AppError("INVALID_REQUEST", "A result edit must supply text content or properties.")
        properties = patch.get("properties", {})
        if (not isinstance(properties, dict) or properties.keys() - set(PROPERTY_KEYS)
                or any(not isinstance(value, str) for value in properties.values())
                or (not properties and "content" not in patch)):
            raise AppError("INVALID_REQUEST", "Result edits may only change the seven text properties or text content.")
        key = canonical_url(url)
        now = _timestamp()

        def update(data):
            entry = data["entries"].get(key)
            history = data["history"].get(key)
            result = _entry_result(entry)
            if result is None:
                _check_cache_version(entry, cache_version)
                raise AppError("MARKDOWN_NOT_FOUND", "There is no completed Markdown cache for this video.")
            leaves = set(properties)
            if "content" in patch:
                leaves.add("content")
            previous_version = _cache_version(entry)
            content = patch.get("content", result["content"])
            edited = {"properties": result["properties"] | properties, "content": content}
            _validate_result_shape(edited, "INVALID_REQUEST")
            _validate_result_size(edited, "INVALID_REQUEST")
            # The worker may have stopped after a durable commit but before clearing its receipt.
            if editor and edited == result and all(
                    change.get("editor") == editor and change.get("sequence") == sequence
                    for change in (entry.get("field_revisions", {}).get(name, {}) for name in leaves)):
                return {"saved_at": entry["edited_at"], "cache_version": previous_version,
                        "previous_version": previous_version}
            _check_edit(entry, cache_version, leaves, editor, sequence)
            markers = entry.get("speaker_markers")
            if markers:
                entry["speaker_markers"] = move_speaker_markers(result["content"], content, markers)
            if "result" not in entry:
                entry["legacy_content"] = True
            _write_result(entry, edited)
            entry.setdefault("IsDiarization", False)
            entry["edited_at"] = now
            data["entries"][key] = entry
            if isinstance(history, dict):
                if "title" in properties:
                    history["title"] = properties["title"][:MAX_TITLE_LENGTH]
                history["markdown_available"] = True
            response = {"saved_at": now, "cache_version": _cache_version(entry), "previous_version": previous_version}
            if create_file:
                path = create_file()
                self._record_file(data, key, url, properties.get("title"), path)
                response["path"] = path
            return response

        return self._update(update)

    def record_local_file(self, url: str, title: str, local_path: str) -> None:
        key = canonical_url(url)
        if not isinstance(local_path, str) or not local_path or len(local_path) > 32767 or not Path(local_path).is_absolute():
            raise AppError("INVALID_REQUEST", "The saved Markdown path must be an absolute local path.")
        self._update(lambda data: self._record_file(data, key, url, title, local_path))

    @staticmethod
    def _record_file(data, key, url, title, local_path):
        now = _timestamp()
        entry = data["entries"].get(key)
        previous = data["history"].get(key, {})
        result = _entry_result(entry)
        history_title = title or (result["properties"]["title"] if result is not None else previous.get("title", "Video"))
        history = {"url": (entry or {}).get("url") or url,
                   "title": history_title[:MAX_TITLE_LENGTH],
                   "completed_at": (entry or {}).get("completed_at") or (previous or {}).get("completed_at") or now,
                   "task_id": (entry or {}).get("task_id") or (previous or {}).get("task_id") or "",
                   "markdown_available": isinstance(entry, dict), "local_path": local_path}
        data["history"][key] = history

    def delete_markdown(self, url: str, local_path: str | None = None) -> bool:
        key = canonical_url(url)
        if local_path is not None and (not isinstance(local_path, str) or not local_path or len(local_path) > 32767 or not Path(local_path).is_absolute()):
            raise AppError("INVALID_REQUEST", "The downloaded Markdown path must be an absolute local path.")

        def delete(data):
            entry = data["entries"].pop(key, None)
            history = data["history"].get(key)
            if isinstance(history, dict):
                history["markdown_available"] = False
                if local_path:
                    history["local_path"] = local_path
            elif isinstance(entry, dict):
                history = {key_name: entry.get(key_name) for key_name in ("url", "completed_at", "task_id")}
                result = _entry_result(entry)
                history["title"] = result["properties"]["title"][:MAX_TITLE_LENGTH] if result is not None else "Video"
                history["markdown_available"] = False
                if local_path:
                    history["local_path"] = local_path
                data["history"][key] = history
            return isinstance(entry, dict)

        return self._update(delete)

    def list_history(self, query: str = "", limit: int = 50, offset: int = 0) -> dict:
        if not isinstance(query, str) or len(query) > 256:
            raise AppError("INVALID_REQUEST", "History search text must be 256 characters or fewer.")
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
            raise AppError("INVALID_REQUEST", "History page size must be between 1 and 50.")
        if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
            raise AppError("INVALID_REQUEST", "History offset must be a nonnegative integer.")
        data = self._read()
        result = []
        for key, item in data["history"].items():
            if not isinstance(item, dict):
                continue
            path = item.get("local_path")
            title = item.get("title", "Video")
            url_value = item.get("url", key)
            if not isinstance(title, str) or not isinstance(url_value, str):
                continue
            completed_at = item.get("completed_at", "")
            task_id = item.get("task_id", "")
            result.append({"url": url_value, "title": title[:MAX_TITLE_LENGTH], "completed_at": completed_at if isinstance(completed_at, str) else "",
                           "task_id": task_id if isinstance(task_id, str) else "", "markdown_available": key in data["entries"],
                           "local_path": path})
        result.sort(key=lambda item: item["completed_at"], reverse=True)
        needle = query.casefold().strip()
        if needle:
            result = [item for item in result if needle in item["title"].casefold() or needle in item["url"].casefold()]
        total = len(result)
        page = result[offset:offset + limit]
        for item in page:
            path = item.pop("local_path")
            item["file_available"] = False
            if isinstance(path, str):
                try:
                    item["file_available"] = Path(path).is_file() and not Path(path).is_symlink()
                except OSError:
                    pass
        return {"items": page, "total": total, "limit": limit, "offset": offset}

    def delete_history(self, url: str, delete_cache: bool = False) -> bool:
        key = canonical_url(url)

        def delete(data):
            existed = data["history"].pop(key, None) is not None
            if delete_cache:
                data["entries"].pop(key, None)
            return existed

        return self._update(delete)

    def clear_history(self, delete_cache: bool = False) -> int:
        def clear(data):
            count = len(data["history"])
            data["history"].clear()
            if delete_cache:
                data["entries"].clear()
            return count

        return self._update(clear)
