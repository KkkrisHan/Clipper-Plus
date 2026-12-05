"""Render an editable video clip and track only the generated speaker labels."""
from hashlib import sha256
import json

from .errors import AppError


def _timestamp(seconds):
    whole = int(seconds)
    return f"{whole // 3600:02d}:{whole % 3600 // 60:02d}:{whole % 60:02d}"


def _digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def render_clip_text(result, *, original_markdown=None, preserve_original_markdown=False):
    metadata = result["metadata"]
    title = (result["title"] or "Untitled video").replace("\r", " ").replace("\n", " ")
    if isinstance(original_markdown, str) and original_markdown.strip():
        if preserve_original_markdown:
            return {"title": title, "markdown": original_markdown}
        prefix = original_markdown + "\n\n"
    else:
        frontmatter = {"title": title, "source": metadata["url"], "type": "video"}
        for key in ("author", "channel", "published", "duration", "thumbnail"):
            if metadata.get(key) is not None:
                frontmatter[key] = metadata[key]
        lines = ["---", *(f"{key}: {json.dumps(value, ensure_ascii=False)}" for key, value in frontmatter.items()),
                 "---", "", f"# {title}", ""]
        for heading, key in (("Description", "description"), ("Original clipping", "markdown")):
            if metadata.get(key):
                lines.extend([f"## {heading}", "", str(metadata[key]), ""])
        prefix = "\n".join(lines).replace("\r\n", "\n").replace("\r", "\n") + "\n"

    parts = ["## Transcript\n"]
    length = len(parts[0])
    spans = []
    for segment in result["segments"]:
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
    rendered = {"title": title, "markdown": prefix + transcript}
    if spans:
        rendered["speaker_markers"] = {"start": len(prefix), "length": length,
                                       "hash": _digest(transcript), "spans": spans}
    return rendered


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
