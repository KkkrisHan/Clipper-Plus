import unittest
from unittest.mock import patch

from videomind.get_result import (
    _assemble_segments, _filter_isolated_unknown, _speaker_groups, alignment, get_result,
)
from videomind.transcript_segmentation import segment_transcript


URL = "https://example.com/video"


def segments_for(*items):
    transcript = [{"start": start, "end": end, "text": text} for start, end, text, _ in items]
    turns = [{"start": start, "end": end, "speaker": speaker}
             for start, end, _, speaker in items if speaker is not None]
    if items and not turns:
        end = max(item[1] for item in items)
        turns = [{"start": end + 1, "end": end + 2, "speaker": "Outside the transcript"}]
    return _assemble_segments(transcript, turns)


def segment(start, end, text, speaker="unknown"):
    return {"start": start, "end": end, "text": text, "speaker": [speaker]}


def word_segment(*items):
    words = [{"start": start, "end": end, "text": text} for start, end, text in items]
    return {"start": min(word["start"] for word in words), "end": max(word["end"] for word in words),
            "text": "".join(word["text"] for word in words), "words": words}


class AlignmentTests(unittest.TestCase):
    def test_assignment_uses_only_start_and_preserves_markdown(self):
        transcript = [word_segment(
            (0, 15, " Before first."), (1, 4, " Inside"), (4, 14, " across turns."),
            (5, 5, " Boundary."), (7, 8, " Shared"), (7, 15, " words."),
            (9, 14, " In gap."), (12, 13, " After gap."), (16, 16, " After last."),
        )]
        words = transcript[0]["words"]
        turns = [{"start": start, "end": end, "speaker": speaker}
                 for start, end, speaker in [(1, 5, "A"), (5, 9, "B"), (7, 9, "C"), (12, 16, "D")]]

        groups = alignment(transcript, turns)
        self.assertEqual([(group["speaker"], group["words"]) for group in groups], [
            (["unknown"], words[:1]), (["speaker1"], words[1:3]), (["speaker2"], words[3:4]),
            (["speaker2", "speaker3"], words[4:6]), (["unknown"], words[6:7]),
            (["speaker4"], words[7:8]), (["unknown"], words[8:]),
        ])
        self.assertEqual(groups[0]["time"], {"start": 0, "end": 15})
        self.assertEqual(groups[1]["time"], {"start": 1, "end": 5})
        self.assertEqual(groups[4]["time"], {"start": 9, "end": 12})

        self.assertEqual(_assemble_segments(transcript, turns)[1], segment(1, 14, "Inside across turns.", "speaker1"))
        markdown = get_result(URL, {}, {}, transcript, turns)["content"]
        self.assertEqual(markdown.split("## Transcript\n", 1)[1],
                         "\n[00:00:00] [unknown] Before first.\n"
                         "\n[00:00:01] [Speaker1] Inside across turns.\n"
                         "\n[00:00:05] [Speaker2] Boundary.\n"
                         "\n[00:00:07] [Speaker2&Speaker3] Shared words.\n"
                         "\n[00:00:09] [unknown] In gap.\n"
                         "\n[00:00:12] [Speaker4] After gap.\n"
                         "\n[00:00:16] [unknown] After last.\n")

    def test_unordered_and_duplicate_words_are_assigned_once_in_source_order(self):
        transcript = [
            word_segment((9, 13, "Nine"), (2, 3, " two"), (2, 8, " same start"), (8, 9, " eight")),
            word_segment((6, 7, " six"), (1, 3, " one"), (2, 3, " two")),
        ]
        words = [word for segment in transcript for word in segment["words"]]
        turns = [{"start": 0, "end": 5, "speaker": "A"}, {"start": 5, "end": 10, "speaker": "B"}]
        groups = alignment(transcript, turns)
        self.assertEqual([(group["speaker"], len(group["words"])) for group in groups], [
            (["speaker2"], 1), (["speaker1"], 2), (["speaker2"], 2), (["speaker1"], 2),
        ])
        self.assertEqual(groups[2]["time"], {"start": 5, "end": 10})
        aligned_words = [word for group in groups for word in group["words"]]
        self.assertEqual(len(aligned_words), len(words))
        for aligned, original in zip(aligned_words, words):
            self.assertIs(aligned, original)

    def test_large_ordered_alignment_uses_linearly_bounded_group_reads(self):
        size = 20_000

        class CountedTime(dict):
            reads = 0

            def __getitem__(self, key):
                CountedTime.reads += 1
                if CountedTime.reads > 5 * size:
                    raise AssertionError("Alignment did more than a linear number of group reads")
                return super().__getitem__(key)

        turns = [{"start": i, "end": i + 1, "speaker": "A" if i % 2 == 0 else "B"} for i in range(size)]
        groups = _speaker_groups(turns)
        for group in groups:
            group["time"] = CountedTime(group["time"])
        transcript = [word_segment(*((i, size, " word") for i in range(size)))]
        with patch("videomind.get_result._speaker_groups", return_value=groups):
            aligned = alignment(transcript, turns)
        self.assertEqual(len(aligned), size)
        self.assertEqual([group["words"][0] for group in aligned], transcript[0]["words"])
        self.assertGreater(CountedTime.reads, size)


class UnknownPostProcessingTests(unittest.TestCase):
    def test_unknown_before_speaker_is_merged_before_filtering(self):
        self.assertEqual(
            segments_for((12.1, 12.2, "I", None), (12.2, 13, "love crochet.", "Alice")),
            [segment(12.1, 13, "I love crochet.", "speaker1")],
        )

    def test_unknown_after_speaker_is_merged(self):
        self.assertEqual(
            segments_for((12, 12.4, "I love", "Alice"), (12.4, 13, "crochet.", None)),
            [segment(12, 13, "I love crochet.", "speaker1")],
        )

    def test_distinct_float_times_share_the_formatted_timestamp(self):
        self.assertEqual(
            segments_for((3661.01, 3661.99, "Well then,", None), (3661.99, 3662, "let's go.", "Alice")),
            [segment(3661.01, 3662, "Well then, let's go.", "speaker1")],
        )

    def test_different_formatted_timestamps_do_not_merge(self):
        self.assertEqual(
            segments_for((12.95, 13, "Thank you.", None), (13, 14, "Let's go.", "Alice")),
            [segment(12.95, 13, "Thank you."), segment(13, 14, "Let's go.", "speaker1")],
        )

    def test_consecutive_unknown_segments_merge_on_both_sides_of_speaker(self):
        self.assertEqual(
            segments_for(
                (12.1, 12.2, "I", None), (12.2, 12.3, "really", None),
                (12.3, 12.4, "like", "Alice"), (12.4, 12.5, "that", None), (12.5, 13, "idea.", None),
            ),
            [segment(12.1, 13, "I really like that idea.", "speaker1")],
        )

    def test_isolated_pronoun_is_removed(self):
        self.assertEqual(
            segments_for((0, 1, "I", None), (1, 2, "Go", "Alice")),
            [segment(1, 2, "Go", "speaker1")],
        )

    def test_unmerged_multiword_text_is_preserved(self):
        self.assertEqual(
            segments_for((0, 1, "Thank you.", None), (1, 2, "I think so.", None)),
            [segment(0, 1, "Thank you."), segment(1, 2, "I think so.")],
        )

    def test_punctuation_around_the_pronoun_is_ignored(self):
        for text in ("I", "i", "I.", "I!"):
            with self.subTest(text=text):
                self.assertEqual(segments_for((0, 1, text, None)), [])

    def test_other_short_text_is_preserved(self):
        for text in ("No.", "Yes!", "Stop!", "A", "The"):
            with self.subTest(text=text):
                self.assertEqual(segments_for((0, 1, text, None)), [segment(0, 1, text)])

    def test_known_speakers_keep_short_text(self):
        self.assertEqual(
            segments_for((0, 1, "I", "Alice"), (1, 2, "Yes.", "Bob")),
            [segment(0, 1, "I", "speaker1"), segment(1, 2, "Yes.", "speaker2")],
        )

    def test_ambiguous_run_between_different_speakers_stays_unknown(self):
        self.assertEqual(
            segments_for(
                (12.1, 12.2, "Go.", "Alice"), (12.2, 12.3, "Thank you.", None),
                (12.3, 12.4, "Yes.", None), (12.4, 13, "Wait.", "Bob"),
            ),
            [segment(12.1, 12.2, "Go.", "speaker1"), segment(12.2, 12.3, "Thank you."),
             segment(12.3, 12.4, "Yes."), segment(12.4, 13, "Wait.", "speaker2")],
        )

    def test_same_speaker_on_both_sides_prefers_the_previous_segment(self):
        self.assertEqual(
            segments_for((12.1, 12.2, "I love", "Alice"), (12.2, 12.3, "crochet.", None),
                         (12.3, 13, "Next.", "Alice")),
            [segment(12.1, 12.3, "I love crochet.", "speaker1"), segment(12.3, 13, "Next.", "speaker1")],
        )

    def test_only_immediately_adjacent_segments_are_candidates(self):
        self.assertEqual(
            segments_for((12.1, 12.2, "Go.", "Alice"), (12.2, 12.3, "Thank you.", None),
                         (12.3, 12.4, "Wait.", "Bob"), (12.4, 13, "Please.", None)),
            [segment(12.1, 12.2, "Go.", "speaker1"), segment(12.2, 12.3, "Thank you."),
             segment(12.3, 13, "Wait. Please.", "speaker2")],
        )

    def test_join_preserves_cjk_spacing_and_attached_punctuation(self):
        self.assertEqual(
            segments_for((0, 0.2, "你好", None), (0.2, 0.4, "世界", "Alice"), (0.4, 1, "！", None)),
            [segment(0, 1, "你好世界！", "speaker1")],
        )

    def test_text_with_uncertain_word_boundaries_is_preserved(self):
        for text in ("谢谢你。", "ありがとう。", "ขอบคุณครับ", "Hello世界。", "…", "42"):
            with self.subTest(text=text):
                self.assertEqual(segments_for((0, 1, text, None)), [segment(0, 1, text)])

    def test_empty_single_and_all_unknown_results(self):
        self.assertEqual(segments_for(), [])
        self.assertEqual(segments_for((0, 1, "Yes.", "Alice")), [segment(0, 1, "Yes.", "speaker1")])
        self.assertEqual(
            segments_for((0, 0.4, "Yes.", None), (0.4, 1, "Thank you.", None)),
            [segment(0, 0.4, "Yes."), segment(0.4, 1, "Thank you.")],
        )

    def test_successful_diarization_without_usable_turns_keeps_whisper_text(self):
        transcript = [word_segment((0, 0.4, "Yes.")), word_segment((0.4, 1, " Thank you."))]
        for turns in ([], [{"start": 0, "end": 0, "speaker": "Alice"}], [{"speaker": "Alice"}]):
            with self.subTest(turns=turns):
                self.assertEqual(_assemble_segments(transcript, turns), _assemble_segments(transcript))

    def test_word_timed_text_is_processed_after_segmentation(self):
        words = [
            {"start": 0.1, "end": 0.2, "text": " I"},
            {"start": 0.2, "end": 0.4, "text": " love"},
            {"start": 0.4, "end": 0.8, "text": " crochet."},
        ]
        transcript = [{"start": 0.1, "end": 0.8, "text": "I love crochet.", "words": words}]
        turns = [{"start": 0.2, "end": 0.8, "speaker": "Alice"}]
        self.assertEqual(
            _assemble_segments(transcript, turns),
            [segment(0.1, 0.8, "I love crochet.", "speaker1")],
        )

    def test_without_diarization_keeps_the_original_segments(self):
        transcript = [{"start": 0, "end": 1, "text": "I"}, {"start": 3, "end": 4, "text": "Yes."}]
        self.assertEqual(
            _assemble_segments(transcript),
            segment_transcript(transcript),
        )


class IsolatedUnknownFilterTests(unittest.TestCase):
    def test_bare_pronoun_is_filtered(self):
        for text in ("I", "i", "I.", "I!", " I ", "“I”", "I…"):
            with self.subTest(text=text):
                self.assertTrue(_filter_isolated_unknown(text))

    def test_everything_else_is_kept(self):
        for text in ("No.", "Yes!", "Stop!", "A", "The", "I think", "I'm", "Thank you.",
                     "it.", "“Yes!”", "Don't!", "¡Sí!", "(merci)", "谢谢你。", "42", "…", ""):
            with self.subTest(text=text):
                self.assertFalse(_filter_isolated_unknown(text))
