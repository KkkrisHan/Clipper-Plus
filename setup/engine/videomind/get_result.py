"""Assemble the properties and transcript of a completed video."""

from datetime import date, datetime
from itertools import groupby, pairwise
from operator import itemgetter
import re
import sys
from unicodedata import category

from .clip_text import TRANSCRIPT_HEADING, _timestamp, render_transcript
from .transcript_segmentation import _join_text, segment_transcript
from .observability import phase

PROPERTY_KEYS = ("title", "source", "author", "published", "created", "description", "tags")
_FRONTMATTER = re.compile(r"\A\ufeff?---[ \t]*\r?\n.*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.MULTILINE | re.DOTALL)
_TRANSCRIPT_SECTION = re.compile(r"^ {0,3}##[ \t]+Transcript[ \t]*\r?\n(.*?)(?=^ {0,3}#{1,2}[ \t]+|\Z)",
                                 re.MULTILINE | re.DOTALL)


def _published(*values):
    for value in values:
        if isinstance(value, str) and value.strip():
            try:
                return datetime.fromisoformat(value.split(",", 1)[0].strip()).date().isoformat()
            except ValueError:
                continue
    return ""


def _properties(url, page_metadata, video_metadata):
    metadata = {key: value for source in (video_metadata, page_metadata) for key, value in source.items()
                if isinstance(value, str) and value}
    description = metadata.get("description", "")
    downloaded = video_metadata.get("description")
    if isinstance(downloaded, str):
        page_text = " ".join(description.split())
        downloaded_text = " ".join(downloaded.split())
        prefix = page_text.removesuffix("…").removesuffix("...").rstrip()
        if downloaded_text != page_text and len(downloaded_text) > len(prefix) and downloaded_text.startswith(prefix):
            description = downloaded
    authors = (author.strip() for author in metadata.get("author", "").split(", "))
    return {
        "title": metadata.get("title", ""),
        "source": url,
        "author": ",".join(author if author.startswith("[[") and author.endswith("]]") else f"[[{author}]]"
                           for author in authors if author),
        "published": _published(page_metadata.get("published"), video_metadata.get("published")),
        "created": date.today().isoformat(),
        "description": description,
        "tags": "clippings",
    }


def _require_list(value, location):
    if not isinstance(value, list):
        raise ValueError(f"{location} must be a list")


def _read_interval(item, location, *, required=True):
    if not isinstance(item, dict):
        raise ValueError(f"{location} must be a dict")
    start, end = item.get("start"), item.get("end")
    for field, value in (("start", start), ("end", end)):
        if not required and field not in item:
            continue
        if (type(value) not in (int, float) or not 0 <= value <= sys.float_info.max
                or float(value) != value):
            raise ValueError(
                f"{location}.{field} must be a nonnegative int or float "
                "exactly representable as a finite float"
            )
    if start is not None and end is not None and start > end:
        raise ValueError(f"{location}.start must not exceed {location}.end")
    return start, end


def check_subtitle_alignment(transcribe_result, diarize_result):
    """Require one raw diarization turn per cue. An empty cue list is vacuously covered."""
    def ordered_intervals(items, location):
        _require_list(items, location)
        ordered = True
        previous_start = -1
        for item in items:
            start, _ = _read_interval(item, location)
            if start < previous_start:
                ordered = False
            previous_start = start
        return items if ordered else sorted(items, key=itemgetter("start"))

    try:
        subtitles = ordered_intervals(transcribe_result, "Original subtitle")
        turns = ordered_intervals(diarize_result, "Diarization interval")
    except ValueError:
        return False

    turn_index = 0
    max_end = -1
    for subtitle in subtitles:
        while turn_index < len(turns) and turns[turn_index]["start"] <= subtitle["start"]:
            max_end = max(max_end, turns[turn_index]["end"])
            turn_index += 1
        if max_end < subtitle["end"]:
            return False
    return True


def _text_units(transcribe_result, *, allow_single_caption_boundary=False, require_words=False,
                original_subtitles=False):
    """Yield original text units and the source index for atomic subtitles."""
    _require_list(transcribe_result, "transcribe_result")
    for index, segment in enumerate(transcribe_result):
        location = f"transcribe_result[{index}]"
        if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
            raise ValueError(f"{location}.text must be a string")
        words = None if original_subtitles else segment.get("words")
        if words is not None and not isinstance(words, list):
            raise ValueError(f"{location}.words must be a list or None")
        text = "".join(segment["text"].split())
        if require_words and text and not words:
            raise ValueError(f"{location} needs word-level timestamps")
        if words or not text:
            _read_interval(segment, location, required=False)
        if not words and not text:
            continue

        require_both = not allow_single_caption_boundary or bool(words)
        spellings = []
        for word_index, unit in enumerate(words or (segment,)):
            unit_location = f"{location}.words[{word_index}]" if words else location
            start, end = _read_interval(unit, unit_location, required=require_both)
            if start is None and end is None:
                raise ValueError(f"{unit_location} must provide a start or end timestamp")
            if words:
                if not isinstance(unit.get("text"), str):
                    raise ValueError(f"{unit_location}.text must be a string")
                spellings.append("".join(unit["text"].split()))
            yield unit, None if words else index
        if words and "".join(spellings) != text:
            raise ValueError(f"{location}.text does not match its words ignoring whitespace")


def _numbered_speakers(speakers):
    return sorted(speakers, key=lambda speaker: int(speaker.removeprefix("speaker")))


def _query_group(start, end, speakers):
    return {"speaker": speakers, "time": {"start": start, "end": end}, "words": []}


def _speaker_interval(turn, location):
    start, end = _read_interval(turn, location)
    if start == end:
        return None
    speaker = turn.get("speaker")
    if not isinstance(speaker, str) or not speaker or speaker == "unknown":
        raise ValueError(f"{location}.speaker must be a nonempty string other than 'unknown'")
    return start, end, speaker


def _has_speaker_intervals(diarization_result):
    _require_list(diarization_result, "diarization_result")
    for index, turn in enumerate(diarization_result):
        try:
            if _speaker_interval(turn, f"diarization_result[{index}]") is not None:
                return True
        except ValueError:
            continue
    return False


def _speaker_groups(diarization_result):
    intervals = [interval for index, turn in enumerate(diarization_result)
                 if (interval := _speaker_interval(turn, f"diarization_result[{index}]")) is not None]
    if not intervals:
        return []

    intervals.sort(key=itemgetter(0))
    labels = {}
    events = []
    for start, end, speaker in intervals:
        if speaker not in labels:
            labels[speaker] = f"speaker{len(labels) + 1}"
        label = labels[speaker]
        events.extend(((start, label, 1), (end, label, -1)))
    events.sort(key=itemgetter(0))

    groups = []
    active = {}
    previous_time = events[0][0]
    for time, batch in groupby(events, key=itemgetter(0)):
        if previous_time < time:
            speakers = _numbered_speakers(active) if active else ["unknown"]
            if (groups and groups[-1]["time"]["end"] == previous_time
                    and groups[-1]["speaker"] == speakers):
                groups[-1]["time"]["end"] = time
            else:
                groups.append(_query_group(previous_time, time, speakers))
        for _, speaker, delta in batch:
            count = active.get(speaker, 0) + delta
            if count:
                active[speaker] = count
            else:
                del active[speaker]
        previous_time = time
    return groups


def alignment(transcribe_result, diarization_result, *, original_subtitles=False):
    """Assign each unit to the normalized speaker group containing its start."""
    _require_list(diarization_result, "diarization_result")
    groups = _speaker_groups(diarization_result)
    units = list(_text_units(transcribe_result, original_subtitles=original_subtitles))
    starts = [unit["start"] for unit, _ in units]
    order = range(len(units))
    if any(left > right for left, right in pairwise(starts)):
        order = sorted(order, key=starts.__getitem__)

    # Store assignments by source index so the text order survives a time-ordered scan.
    assignments = [None] * len(units)
    j = 0
    for index in order:
        start = starts[index]
        while j < len(groups) and groups[j]["time"]["end"] <= start:
            j += 1
        if j < len(groups) and groups[j]["time"]["start"] <= start:
            assignments[index] = groups[j]

    aligned = []
    for (unit, subtitle_index), group in zip(units, assignments):
        speakers = group["speaker"] if group is not None else ["unknown"]
        time = group["time"] if group is not None else unit
        start, end = time["start"], time["end"]
        if (subtitle_index is None and aligned and "words" in aligned[-1]
                and aligned[-1]["speaker"] == speakers):
            previous = aligned[-1]
            previous["words"].append(unit)
            previous["time"]["start"] = min(previous["time"]["start"], start)
            previous["time"]["end"] = max(previous["time"]["end"], end)
        else:
            item = {"speaker": speakers.copy(), "time": {"start": start, "end": end}}
            if subtitle_index is None:
                item["words"] = [unit]
            else:
                item["subtitle"] = unit
            aligned.append(item)
    return aligned


def _join_segments(segments, speakers):
    parts = [segments[0]["text"]]
    for left, right in pairwise(segments):
        parts.append(_join_text(left["text"][-1], right["text"])[1:])
    return {
        "start": segments[0]["start"],
        "end": max(segment["end"] for segment in segments),
        "text": "".join(parts),
        "speaker": speakers,
    }


def _merge_unknown_segments(segments):
    merged = []
    for _, same_timestamp in groupby(segments, key=lambda segment: _timestamp(segment["start"])):
        group = list(same_timestamp)
        index = 0
        while index < len(group):
            if group[index]["speaker"] != ["unknown"]:
                merged.append(group[index])
                index += 1
                continue

            start = index
            while index < len(group) and group[index]["speaker"] == ["unknown"]:
                index += 1
            before = group[start - 1] if start else None
            after = group[index] if index < len(group) else None
            if before and (not after or before["speaker"] == after["speaker"]):
                merged[-1] = _join_segments([merged[-1], *group[start:index]], before["speaker"])
            elif after and not before:
                merged.append(_join_segments(group[start:index + 1], after["speaker"]))
                index += 1
            else:
                merged.extend(group[start:index])
    return merged


def _filter_isolated_unknown(text):
    # Drop only the bare first-person pronoun "I"; surrounding whitespace and punctuation are ignored.
    core = text
    while core and (core[0].isspace() or category(core[0]).startswith("P")):
        core = core[1:]
    while core and (core[-1].isspace() or category(core[-1]).startswith("P")):
        core = core[:-1]
    return core in ("I", "i")


def _assemble_segments(transcribe_result, diarization_result=None, *, original_subtitles=False):
    _require_list(transcribe_result, "transcribe_result")
    if not original_subtitles and diarization_result is not None and not _has_speaker_intervals(diarization_result):
        diarization_result = None
    segments = []
    if transcribe_result:
        if diarization_result is None and original_subtitles:
            segments = [{key: subtitle[key] for key in ("start", "end", "text") if key in subtitle}
                        for subtitle in transcribe_result]
        elif diarization_result is None:
            with phase("result.validate_text_units"):
                for _ in _text_units(transcribe_result, allow_single_caption_boundary=True):
                    pass
            with phase("result.segment_transcript"):
                segments = segment_transcript(transcribe_result)
                for segment in segments:
                    segment.pop("speaker", None)
        else:
            for group in alignment(transcribe_result, diarization_result, original_subtitles=original_subtitles):
                if "subtitle" in group:
                    subtitle = group["subtitle"]
                    group_segments = [{key: subtitle[key] for key in ("start", "end", "text")}]
                else:
                    words = group["words"]
                    source_segment = {
                        "start": words[0]["start"],
                        "end": max(word["end"] for word in words),
                        "text": "".join(word["text"] for word in words),
                        "words": words,
                    }
                    group_segments = segment_transcript([source_segment])
                for segment in group_segments:
                    segment["speaker"] = group["speaker"].copy()
                segments.extend(group_segments)
            segments = [segment for segment in _merge_unknown_segments(segments)
                        if segment["speaker"] != ["unknown"] or not _filter_isolated_unknown(segment["text"])]
    elif diarization_result is not None:
        _require_list(diarization_result, "diarization_result")
        for index, turn in enumerate(diarization_result):
            if isinstance(turn, dict):
                _read_interval(turn, f"diarization_result[{index}]", required=False)
    return segments


def _original_transcript(metadata, has_subtitles, subtitle_span):
    note = metadata.get("markdown")
    if isinstance(note, str):
        if subtitle_span is not None:
            start, end = subtitle_span
            text = note[start:end]
            if text.strip():
                return text
        if has_subtitles:
            frontmatter = _FRONTMATTER.match(note)
            sections = _TRANSCRIPT_SECTION.findall(note, frontmatter.end() if frontmatter else 0)
            if len(sections) == 1 and sections[0].strip():
                return TRANSCRIPT_HEADING + sections[0]
    return metadata.get("original_transcript")


def get_result(url, page_metadata, video_metadata, transcribe_result, diarization_result=None, *,
               original_subtitles=False, original_markdown_has_subtitles=False,
               original_markdown_subtitle_span=None, on_speaker_markers=None) -> dict:
    with phase("result.assemble_segments"):
        segments = _assemble_segments(transcribe_result, diarization_result, original_subtitles=original_subtitles)
    with phase("result.render_transcript"):
        content, markers = render_transcript(segments)
    if segments and original_subtitles and diarization_result is None:
        with phase("result.preserve_original_subtitles"):
            original = _original_transcript(page_metadata, original_markdown_has_subtitles, original_markdown_subtitle_span)
            if isinstance(original, str) and original.strip():
                first_line, _, body = original.partition("\n")
                if first_line.rstrip("\r") == TRANSCRIPT_HEADING.rstrip("\n"):
                    if body.strip():
                        content = original
                else:
                    content = TRANSCRIPT_HEADING + "\n" + original
    if markers is not None and on_speaker_markers is not None:
        on_speaker_markers(markers)
    with phase("result.build_properties"):
        return {"properties": _properties(str(url), page_metadata, video_metadata), "content": content}
