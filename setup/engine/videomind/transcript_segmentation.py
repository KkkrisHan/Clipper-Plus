"""Group source transcript text into readable paragraphs with real timestamps."""
from __future__ import annotations

from dataclasses import dataclass
import math
import re


_ABBREVIATIONS = {
    "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
    "vs.", "etc.", "e.g.", "i.e.", "u.s.", "u.k.", "a.m.", "p.m.",
}
_CLOSERS = '”’"\'»)]}）】》」』'
_OPENERS = "“‘«([{（【《「『"
_SENTENCE_END = ".!?。！？…｡؟։។៕"
_CLAUSE_END = ",;:，；：、"
_ATTACHED_PUNCTUATION = ",.!?;:%)]}。！？、，；：…”’\"'»）】》」』"
_LATIN_CHARACTER = r"A-Za-z0-9\u00c0-\u024f\u0300-\u036f\u1e00-\u1eff"
_LATIN_TOKEN = re.compile(
    rf"\d{{1,3}}(?:,\d{{3}})+(?:\.\d+)?"
    rf"|[{_LATIN_CHARACTER}]+(?:['’._\u00ad\u2010\u2011-][{_LATIN_CHARACTER}]+)*")
_LATIN_SEAM = re.compile(rf"[{_LATIN_CHARACTER}]{{2}}")
_QUOTE_OR_BRACKET = re.compile(rf'[{re.escape(_OPENERS)}"\']')
_MAX_CHARACTERS = 240
_WORD_SEAM_TOLERANCE = 0.05


@dataclass(slots=True)
class _Piece:
    start: float
    end: float
    text: str
    speaker: str | None
    source_end: bool = False
    starts_with_closing_quote: bool = False


def _has_sentence_end(text: str) -> bool:
    value = text.rstrip().rstrip(_CLOSERS).rstrip()
    if not value or value[-1] not in _SENTENCE_END:
        return False
    if value[-1] == "." and not value.endswith("..."):
        token = re.search(r"(?:\b\w+\.)+$", value)
        if token and token.group(0).casefold() in _ABBREVIATIONS:
            return False
        if re.search(r"\b(?:[A-Z]\.){2,}$", value):
            return False
    return True


def _join_text(left: str, right: str) -> str:
    punctuation = right[0] in _ATTACHED_PUNCTUATION and not _opens_phrase(right, 0)
    if right[0].isspace() or left[-1].isspace() or punctuation:
        return left + right
    if _is_cjk(left[-1]) and _is_cjk(right[0]):
        return left + right
    return left + " " + right


def _is_cjk(char: str) -> bool:
    code = ord(char)
    return (0x3400 <= code <= 0x9FFF or 0xF900 <= code <= 0xFAFF
            or 0x3040 <= code <= 0x30FF or 0xAC00 <= code <= 0xD7AF)


def _opens_phrase(text: str, index: int) -> bool:
    char = text[index]
    if char in _OPENERS:
        return True
    if char not in "\"'":
        return False
    before = text[index - 1] if index else " "
    after = text[index + 1:index + 2]
    if after.isspace() and text[index + 1:].strip():
        return False
    return (before.isspace() or before in _OPENERS or before in _CLAUSE_END
            or (_is_cjk(before) and after.isalnum()))


def _opening_positions(text: str, open_quotes: set[str]) -> set[int]:
    openings = set()
    for match in _QUOTE_OR_BRACKET.finditer(text):
        index, char = match.start(), match[0]
        if char in _OPENERS:
            openings.add(index)
        elif char == "'" and index and _LATIN_SEAM.fullmatch(text[index - 1] + text[index + 1:index + 2]):
            continue
        elif char in open_quotes:
            open_quotes.remove(char)
        elif _opens_phrase(text, index) or index - 1 in openings:
            openings.add(index)
            open_quotes.add(char)
    return openings


def _word_pieces(text: str, words: list[dict], speaker: str | None,
                 openings: set[int]) -> list[_Piece]:
    tokens = []
    for word in words:
        spelling = "".join(str(word.get("text", "")).split())
        if not spelling:
            continue
        try:
            start, end = float(word["start"]), float(word["end"])
        except (KeyError, TypeError, ValueError):
            return []
        if not (0 <= start <= end < math.inf) or (tokens and start < tokens[-1][0]):
            return []
        tokens.append((start, end, spelling))

    if "".join(spelling for _, _, spelling in tokens) != "".join(text.split()):
        return []

    # Offsets preserve the segment's own spelling and spacing, including across tokens
    # that would otherwise split an English word, abbreviation or number.
    positions = [match.start() for match in re.finditer(r"\S", text)]
    inside_token = {offset for match in _LATIN_TOKEN.finditer(text)
                    for offset in range(match.start() + 1, match.end())}
    pieces = []
    offset = consumed = 0
    piece_start, piece_end = tokens[0][:2]
    for index, (_, end, spelling) in enumerate(tokens):
        consumed += len(spelling)
        piece_end = max(piece_end, end)
        if consumed == len(positions):
            cut = len(text)
        else:
            cut = positions[consumed - 1] + 1
            next_index = positions[consumed]
            if (cut in inside_token or cut - 1 in openings
                    or (text[next_index] in _ATTACHED_PUNCTUATION and next_index not in openings)):
                continue
        pieces.append(_Piece(piece_start, piece_end, text[offset:cut], speaker))
        offset = cut
        if index + 1 < len(tokens):
            piece_start, piece_end = tokens[index + 1][:2]
    return pieces


def segment_transcript(segments: list[dict], *, weak_pause: float = 0.25,
                       strong_pause: float = 1.2, soft_max_seconds: float = 20.0) -> list[dict]:
    """Prefer sentence endings and word gaps, then use the nearest safe timed boundary."""
    pieces = []
    ends_open = False
    open_quotes: set[str] = set()
    previous_word_has_space = False
    for segment in segments:
        text = str(segment.get("text", ""))
        trimmed = text.rstrip()
        if not trimmed:
            continue
        speaker = segment.get("speaker") or None
        if pieces and pieces[-1].speaker != speaker:
            open_quotes.clear()
        openings = _opening_positions(text, open_quotes)
        words = segment.get("words") or []
        aligned = _word_pieces(text, words, speaker, openings)
        has_word_times = bool(aligned)
        if not has_word_times:
            start, end = segment.get("start"), segment.get("end")
            if start is None and end is None:
                raise ValueError("A transcript segment needs a source timestamp.")
            start = float(start if start is not None else end)
            end = float(end) if end is not None else start
            aligned = [_Piece(start, end, text, speaker)]
        aligned[-1].source_end = True
        first = aligned[0]
        first_text = first.text.strip()
        leading_opener = len(first.text) - len(first.text.lstrip()) in openings
        first.starts_with_closing_quote = first_text[0] in "\"'" and not leading_opener
        continuation = False
        if pieces and pieces[-1].speaker == speaker:
            previous = pieces[-1]
            combined_end = max(previous.end, first.end)
            span = combined_end - previous.start
            gap = first.start - previous.end
            near = gap < strong_pause
            closing = (near and span <= soft_max_seconds + strong_pause
                       and first.end - first.start <= strong_pause
                       and all(char in _ATTACHED_PUNCTUATION for char in first_text)
                       and not leading_opener)
            first_word = str(words[0].get("text", "")) if has_word_times else ""
            # Require evidence of Whisper's word spaces on the left, since some
            # callers trim every token. Bound runs of ambiguous adjacent pieces.
            if (previous_word_has_space and first_word and not first_word[0].isspace()
                    and abs(gap) <= _WORD_SEAM_TOLERANCE and span <= 2 * soft_max_seconds):
                seam = len(previous.text)
                joined = previous.text + first.text
                continuation = any(match.start() < seam < match.end()
                                   for match in _LATIN_TOKEN.finditer(joined))
            if (near and ends_open and span <= soft_max_seconds) or closing or continuation:
                previous.end = combined_end
                previous.text += first.text
                previous.source_end = first.source_end
                del aligned[0]
        pieces.extend(aligned)
        ends_open = len(trimmed) - 1 in openings
        previous_word_has_space = (str(words[-1].get("text", ""))[:1].isspace()
                                   if has_word_times and aligned else continuation)

    result = []
    left = 0
    minimum = min(5, soft_max_seconds / 2)
    while left < len(pieces):
        first = pieces[left]
        right = preferred = left
        end = preferred_end = first.end
        size = len(first.text)
        rank = 0
        while right + 1 < len(pieces):
            current, following = pieces[right], pieces[right + 1]
            elapsed = end - first.start
            gap = following.start - end
            tail = current.text.rstrip()[-1] if current.text[-1].isspace() else current.text[-1]
            sentence = (tail in _SENTENCE_END or tail in _CLOSERS) and _has_sentence_end(current.text)
            if (current.speaker != following.speaker
                    or (sentence and elapsed >= minimum)
                    or gap >= strong_pause):
                break

            if elapsed >= soft_max_seconds / 2 or size >= _MAX_CHARACTERS / 2:
                ending = current.text.rstrip().rstrip(_CLOSERS).rstrip() if tail in _CLOSERS else tail
                clause = bool(ending) and ending[-1] in _CLAUSE_END
                priority = 2 if gap >= weak_pause or clause else int(current.source_end)
                if priority and priority >= rank:
                    preferred, preferred_end, rank = right, end, priority

            # A source segment without aligned words can exceed the limit on its own.
            if (max(end, following.end) - first.start > soft_max_seconds
                    or size + len(following.text) > _MAX_CHARACTERS):
                if rank:
                    right, end = preferred, preferred_end
                break
            right += 1
            end = max(end, following.end)
            size += len(following.text)

        paragraph = pieces[left:right + 1]
        text = [first.text]
        for current, following in zip(paragraph, paragraph[1:]):
            piece_text = following.text
            if current.source_end and not following.starts_with_closing_quote:
                piece_text = _join_text(current.text[-1], piece_text)[1:]
            text.append(piece_text)
        item = {"start": first.start, "end": end, "text": "".join(text).strip()}
        if first.speaker:
            item["speaker"] = first.speaker
        result.append(item)
        left = right + 1

    return result
