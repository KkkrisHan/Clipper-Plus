"""Assemble metadata and timed transcript segments for a completed video."""

from itertools import groupby, pairwise
from operator import itemgetter
import sys
from unicodedata import category

from .clip_text import _timestamp
from .transcript_segmentation import _join_text, _LATIN_TOKEN, segment_transcript


def _merge_metadata(page_metadata, video_metadata, url):
    result = dict(video_metadata)
    # Upstream extraction/template data remains authoritative when nonempty.
    for key, value in page_metadata.items():
        if isinstance(key, str) and value is not None and value != "":
            result[key] = value
    result["url"] = url
    result.setdefault("title", "Untitled video")
    return result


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


def _text_units(transcribe_result, *, allow_single_caption_boundary=False, require_words=False):
    """Yield original text units and the source index for atomic subtitles."""
    _require_list(transcribe_result, "transcribe_result")
    previous_start = 0
    for index, segment in enumerate(transcribe_result):
        location = f"transcribe_result[{index}]"
        if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
            raise ValueError(f"{location}.text must be a string")
        words = segment.get("words")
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
            effective_start = start if start is not None else end
            if effective_start is None:
                raise ValueError(f"{unit_location} must provide a start or end timestamp")
            if effective_start < previous_start:
                field = "start" if start is not None else "end"
                raise ValueError(f"{unit_location}.{field} must be in nondecreasing order")
            previous_start = effective_start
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


def _speaker_groups(diarization_result):
    intervals = []
    for index, turn in enumerate(diarization_result):
        location = f"diarization_result[{index}]"
        start, end = _read_interval(turn, location)
        if start == end:
            continue
        speaker = turn.get("speaker")
        if not isinstance(speaker, str) or not speaker or speaker == "unknown":
            raise ValueError(f"{location}.speaker must be a nonempty string other than 'unknown'")
        intervals.append((start, end, speaker))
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


def _assignment(unit, subtitle_index, candidates):
    if not candidates:
        return ["unknown"], unit["start"], unit["end"]

    speakers = candidates[0]["speaker"]
    if subtitle_index is not None:
        if any(group["speaker"] != speakers for group in candidates):
            raise ValueError(
                f"transcribe_result[{subtitle_index}] subtitle "
                f"[{unit['start']}, {unit['end']}) spans multiple speaker combinations"
            )
    else:
        overlaps = [group for group in candidates if len(group["speaker"]) > 1]
        if overlaps:
            candidates = overlaps
            speakers = _numbered_speakers({speaker for group in overlaps for speaker in group["speaker"]})
        else:
            first_real = next((group for group in candidates if group["speaker"] != ["unknown"]), None)
            if first_real is not None:
                candidates = [first_real]
                speakers = first_real["speaker"]
    return speakers, candidates[0]["time"]["start"], candidates[-1]["time"]["end"]


def alignment(transcribe_result, diarization_result):
    _require_list(transcribe_result, "transcribe_result")
    _require_list(diarization_result, "diarization_result")
    groups = _speaker_groups(diarization_result)
    units = list(_text_units(transcribe_result))
    if not units:
        return []

    text_start = units[0][0]["start"]
    text_end = max(unit["end"] for unit, _ in units)
    if groups:
        first_start, last_end = groups[0]["time"]["start"], groups[-1]["time"]["end"]
        if text_start < first_start:
            groups.insert(0, _query_group(text_start, first_start, ["unknown"]))
        if text_end > last_end:
            groups.append(_query_group(last_end, text_end, ["unknown"]))
    elif text_start < text_end:
        groups.append(_query_group(text_start, text_end, ["unknown"]))

    aligned = []
    j = 0
    for unit, subtitle_index in units:
        start, end = unit["start"], unit["end"]
        while j < len(groups) and groups[j]["time"]["end"] <= start:
            j += 1
        candidates = []
        p = j
        while p < len(groups) and groups[p]["time"]["start"] < end:
            group = groups[p]
            if max(start, group["time"]["start"]) < min(end, group["time"]["end"]):
                candidates.append(group)
            p += 1

        speakers, assigned_start, assigned_end = _assignment(unit, subtitle_index, candidates)
        if (subtitle_index is None and aligned and "words" in aligned[-1]
                and aligned[-1]["speaker"] == speakers):
            previous = aligned[-1]
            previous["words"].append(unit)
            previous["time"]["start"] = min(previous["time"]["start"], assigned_start)
            previous["time"]["end"] = max(previous["time"]["end"], assigned_end)
        else:
            item = {"speaker": speakers.copy(), "time": {"start": assigned_start, "end": assigned_end}}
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


def _is_single_word(text):
    # Reuse the Latin tokenizer and keep text whose word boundaries it cannot establish.
    token = _LATIN_TOKEN.search(text)
    return (token is not None and any(char.isalpha() for char in token[0])
            and all(char.isspace() or category(char).startswith("P")
                    for char in text[:token.start()] + text[token.end():]))


def get_result(url, page_metadata, video_metadata, transcribe_result, diarization_result=None, *,
               original_subtitles=False) -> dict:
    metadata = _merge_metadata(page_metadata, video_metadata, url)
    _require_list(transcribe_result, "transcribe_result")
    segments = []
    if transcribe_result:
        if diarization_result is None and original_subtitles:
            segments = [{key: subtitle[key] for key in ("start", "end", "text") if key in subtitle}
                        for subtitle in transcribe_result]
        elif diarization_result is None:
            for _ in _text_units(transcribe_result, allow_single_caption_boundary=True):
                pass
            segments = segment_transcript(transcribe_result)
            for segment in segments:
                segment.pop("speaker", None)
        else:
            for group in alignment(transcribe_result, diarization_result):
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
                        if segment["speaker"] != ["unknown"] or not _is_single_word(segment["text"])]
    elif diarization_result is not None:
        _require_list(diarization_result, "diarization_result")
        for index, turn in enumerate(diarization_result):
            if isinstance(turn, dict):
                _read_interval(turn, f"diarization_result[{index}]", required=False)
    return {"title": str(metadata["title"]), "metadata": metadata, "segments": segments}
