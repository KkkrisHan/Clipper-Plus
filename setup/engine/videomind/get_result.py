"""Assemble the Markdown, metadata, and raw segments for a completed video."""
import json

from .transcript_segmentation import segment_transcript


def _merge_metadata(page_metadata, video_metadata, url):
    result = dict(video_metadata)
    # Upstream extraction/template data remains authoritative when nonempty.
    for key, value in page_metadata.items():
        if isinstance(key, str) and value is not None and value != "":
            result[key] = value
    result["url"] = url
    result.setdefault("title", "Untitled video")
    return result


def _timestamp(seconds):
    whole = max(0, int(seconds))
    return f"{whole // 3600:02d}:{whole % 3600 // 60:02d}:{whole % 60:02d}"


def format_markdown(metadata, segments):
    """Serialize source metadata independently of the speech engine."""
    title = str(metadata.get("title") or "Untitled video").replace("\r", " ").replace("\n", " ")
    frontmatter = {"title": title, "source": metadata.get("url", ""), "type": "video"}
    for key in ("author", "channel", "published", "duration", "thumbnail"):
        if key in metadata and metadata[key] is not None:
            frontmatter[key] = metadata[key]
    lines = ["---"]
    # JSON scalar/array syntax is valid YAML and safely quotes colons/newlines.
    lines.extend(f"{key}: {json.dumps(value, ensure_ascii=False)}" for key, value in frontmatter.items())
    lines.extend(["---", "", f"# {title}", ""])
    if metadata.get("description"):
        lines.extend(["## Description", "", str(metadata["description"]), ""])
    if metadata.get("markdown"):
        lines.extend(["## Original clipping", "", str(metadata["markdown"]), ""])
    lines.extend(["## Transcript", ""])
    for segment in segment_transcript(segments):
        lines.extend([f"[{_timestamp(segment['start'])}] {segment['text']}", ""])
    return "\n".join(lines).rstrip() + "\n"


def get_result(url, page_metadata, video_metadata, segments):
    metadata = _merge_metadata(page_metadata, video_metadata, url)
    return {"title": str(metadata["title"]), "markdown": format_markdown(metadata, segments),
            "metadata": {key: value for key, value in metadata.items() if key != "markdown"},
            "segments": segments}
