"""Validated per-user settings; secrets are never part of this document."""
import json
import os
import time
from pathlib import Path

from .errors import AppError
from .runtime import atomic_json, migration_lock, runtime_paths

# Whisper inference resources live in auth.json; these are the initial values only.
TRANSCRIPTION_DEFAULTS = {"batch_size": 8, "cpu_threads": 8}
TRANSCRIPTION_LIMITS = {"batch_size": (1, 32), "cpu_threads": (1, 32)}


def _valid_transcription_value(name, value):
    low, high = TRANSCRIPTION_LIMITS[name]
    # type() rejects booleans, which are otherwise accepted as integers.
    return type(value) is int and low <= value <= high


def current_sid():
    # Setup must obtain the identity before pywin32 has been installed in its venv.
    import ctypes
    from ctypes import wintypes
    if os.name != "nt":
        raise AppError("PLATFORM_UNSUPPORTED", "Clipper Plus requires Windows 10 or 11.")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    security = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    security.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    security.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    security.ConvertSidToStringSidW.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    token = wintypes.HANDLE()
    if not security.OpenProcessToken(kernel.GetCurrentProcess(), 0x8, ctypes.byref(token)):
        raise AppError("USER_IDENTITY_UNAVAILABLE", "Could not identify the current Windows user.")
    text = ctypes.c_void_p()
    try:
        size = wintypes.DWORD()
        security.GetTokenInformation(token, 1, None, 0, ctypes.byref(size))
        buffer = ctypes.create_string_buffer(size.value)
        if not security.GetTokenInformation(token, 1, buffer, size, ctypes.byref(size)):
            raise AppError("USER_IDENTITY_UNAVAILABLE", "Could not identify the current Windows user.")
        sid = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))[0]
        if not security.ConvertSidToStringSidW(sid, ctypes.byref(text)):
            raise AppError("USER_IDENTITY_UNAVAILABLE", "Could not identify the current Windows user.")
        return ctypes.wstring_at(text)
    finally:
        if text:
            kernel.LocalFree(text)
        kernel.CloseHandle(token)


def pipe_address():
    return rf"\\.\pipe\VideoMind-{current_sid()}"


def config_path(path=None):
    explicit = path or os.environ.get("VIDEOMIND_CONFIG")
    return Path(explicit).resolve() if explicit else runtime_paths().auth


def legacy_config_path():
    base = Path(os.environ.get("LOCALAPPDATA", Path.home()))
    return base / "VideoMind" / "auth.json"


def validate_config(value):
    def invalid():
        raise AppError("SETUP_REQUIRED", "Configuration is missing or invalid. Run Clipper Plus Setup.")

    if not isinstance(value, dict) or type(value.get("version")) is not int or value["version"] not in {1, 2}:
        invalid()
    if "IsDiarization" in value and type(value["IsDiarization"]) is not bool:
        invalid()
    if value["version"] == 1 and value.get("language") not in {"en", "zh-CN", "ja"}:
        invalid()
    def scan(node):
        if isinstance(node, dict):
            for key, item in node.items():
                if str(key).lower() in {"api_key", "apikey", "password", "token", "secret", "authorization"}:
                    invalid()
                scan(item)
        elif isinstance(node, list):
            for item in node:
                scan(item)
    scan(value)
    for section in ("storage", "whisper"):
        if not isinstance(value.get(section), dict):
            invalid()
    path = value["storage"].get("original_dir")
    if not isinstance(path, str) or not Path(path).is_absolute():
        invalid()
    whisper = value["whisper"]
    if not isinstance(whisper.get("model"), str) or not whisper["model"].strip():
        invalid()
    if whisper.get("device") not in {"cpu", "cuda", "auto"}:
        invalid()
    if whisper.get("compute_type") not in {"int8", "float16", "float32", "int8_float16", "int8_float32", "default", "auto"}:
        invalid()
    if whisper.get("language", "auto") not in {"auto", "zh", "en", "ja"}:
        invalid()
    transcription = value.get("transcription")
    if transcription is not None:
        if not isinstance(transcription, dict):
            invalid()
        for name in TRANSCRIPTION_LIMITS:
            if name in transcription and not _valid_transcription_value(name, transcription[name]):
                invalid()
    service = value.get("service", {})
    if not isinstance(service, dict):
        invalid()
    runtime_path = service.get("js_runtime_path")
    if runtime_path is not None and (not isinstance(runtime_path, str) or not Path(runtime_path).is_absolute()):
        invalid()
    return value


def write_config(target, config):
    validate_config(config)
    for attempt in range(6):
        try:
            atomic_json(target, config)
            return
        except OSError as exc:
            # A Windows reader can briefly deny replacing the config file.
            if getattr(exc, "winerror", None) not in {5, 32} or attempt == 5:
                raise AppError("WHISPER_CONFIGURATION_WRITE_FAILED", "Could not save the Whisper model configuration.", True) from None
            time.sleep(.05)


def save_whisper_model(model, previous):
    target = config_path()
    with migration_lock(runtime_paths()):
        config = load_config(target)
        if config["whisper"]["model"] != previous:
            raise AppError("WHISPER_CONFIGURATION_CHANGED", "The Whisper model configuration changed. Choose a model again.", True)
        config["whisper"]["model"] = model
        write_config(target, config)


def save_diarization(enabled):
    target = config_path()
    with migration_lock(runtime_paths()):
        config = load_config(target)
        config["IsDiarization"] = enabled
        try:
            write_config(target, config)
        except AppError as error:
            if error.code != "WHISPER_CONFIGURATION_WRITE_FAILED":
                raise
            raise AppError("DIARIZATION_CONFIGURATION_WRITE_FAILED", "Could not save the speaker diarization setting.", True) from None


def apply_transcription_defaults(config):
    """Add only the absent resource parameters; an existing value is never reset."""
    section = config.get("transcription")
    if not isinstance(section, dict):
        section = {}
    for name, default in TRANSCRIPTION_DEFAULTS.items():
        section.setdefault(name, default)
    config["transcription"] = section
    return config


def transcription_resources(config=None):
    """Read the canonical Whisper resource parameters from auth.json."""
    source = load_config() if config is None else validate_config(config)
    section = source.get("transcription")
    if not isinstance(section, dict):
        section = {}
    return {name: section.get(name, default) for name, default in TRANSCRIPTION_DEFAULTS.items()}


def fresh_transcription_resources(config=None):
    """Read auth.json for API responses, filling only absent resource fields in place."""
    try:
        current = load_config()
    except AppError as error:
        if error.code != "SETUP_REQUIRED" or config is None:
            raise
        return transcription_resources(config)
    section = current.get("transcription")
    section = section if isinstance(section, dict) else {}
    missing = {name: default for name, default in TRANSCRIPTION_DEFAULTS.items() if name not in section}
    if missing:
        # Reuse the existing locked, atomic write path used for every other Settings update.
        save_transcription_resources(missing)
        current = load_config()
    return transcription_resources(current)


def save_transcription_resources(updates):
    """Persist validated resource parameters under the shared lock, keeping every other field."""
    if not isinstance(updates, dict) or not updates:
        raise AppError("INVALID_REQUEST", "Choose a transcription resource to update.")
    if any(name not in TRANSCRIPTION_LIMITS for name in updates):
        raise AppError("INVALID_REQUEST", "Unknown transcription resource.")
    for name, value in updates.items():
        if not _valid_transcription_value(name, value):
            raise AppError("TRANSCRIPTION_CONFIGURATION_INVALID",
                           "The transcription resource value must be a whole number between 1 and 32.")
    target = config_path()
    with migration_lock(runtime_paths()):
        config = load_config(target)
        before = config.get("transcription")
        before = dict(before) if isinstance(before, dict) else {}
        apply_transcription_defaults(config)
        section = config["transcription"]
        changed = {name: value for name, value in updates.items() if before.get(name) != value}
        if changed or before != section:
            section.update(changed)
            try:
                write_config(target, config)
            except AppError as error:
                if error.code != "WHISPER_CONFIGURATION_WRITE_FAILED":
                    raise
                raise AppError("TRANSCRIPTION_CONFIGURATION_WRITE_FAILED",
                               "Could not save the transcription resource settings.", True) from None
        return transcription_resources(config)


def load_config(path=None):
    try:
        target = config_path(path)
        if target.stat().st_size > 65536:
            raise ValueError()
        return validate_config(json.loads(target.read_text(encoding="utf-8-sig")))
    except AppError:
        raise
    except (OSError, ValueError, TypeError, RecursionError):
        raise AppError("SETUP_REQUIRED", "Configuration is missing or invalid. Run Clipper Plus Setup.") from None
