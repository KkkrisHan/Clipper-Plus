"""Render the transcript and track the generated speaker labels."""
from hashlib import sha256

from .errors import AppError

TRANSCRIPT_HEADING = "## Transcript\n"


def _timestamp(seconds):
    whole = int(seconds)
    return f"{whole // 3600:02d}:{whole % 3600 // 60:02d}:{whole % 60:02d}"


def _digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def render_transcript(segments):
    parts = [TRANSCRIPT_HEADING]
    length = len(parts[0])
    spans = []
    for segment in segments:
        start = segment.get("start", segment.get("end"))
        timestamp = f"\n[{_timestamp(start)}] " if start is not None else "\n"
        text = segment["text"].replace("\r\n", "\n").replace("\r", "\n")
        labels = "&".join(speaker.replace("speaker", "Speaker", 1) for speaker in segment.get("speaker", ()))
        speaker_prefix = f"[{labels}] " if labels else ""
        if speaker_prefix:
            start = length + len(timestamp)
            spans.append((start, start + len(speaker_prefix)))
        line = timestamp + speaker_prefix + text + "\n"
        parts.append(line)
        length += len(line)
    transcript = "".join(parts)
    markers = {"start": 0, "length": length, "hash": _digest(transcript), "spans": spans} if spans else None
    return transcript, markers


def _verified_transcript(markdown, markers):
    if isinstance(markers, dict):
        start, length = markers.get("start"), markers.get("length")
        if type(start) is not int or type(length) is not int or start < 0 or length <= 0:
            return None
        transcript = markdown[start:start + length]
        if len(transcript) == length and _digest(transcript) == markers.get("hash"):
            return transcript
    return None


def move_speaker_markers(previous, edited, markers):
    if previous == edited:
        return markers
    # shortcut: require one unchanged transcript block, revisit if the editor tracks individual label edits.
    transcript = _verified_transcript(previous, markers)
    if transcript:
        start = edited.find(transcript)
        if start >= 0 and edited.find(transcript, start + 1) < 0:
            return {**markers, "start": start}
    return None


def remove_speaker_markers(markdown, markers):
    transcript = _verified_transcript(markdown, markers)
    if transcript is None:
        raise AppError("SPEAKER_MARKERS_UNVERIFIABLE", "The generated speaker labels cannot be identified safely after editing.")
    parts = []
    offset = 0
    for left, right in markers["spans"]:
        parts.append(transcript[offset:left])
        offset = right
    start = markers["start"]
    return "".join([markdown[:start], *parts, transcript[offset:], markdown[start + len(transcript):]])
