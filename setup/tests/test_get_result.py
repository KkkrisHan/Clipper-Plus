import unittest

from videomind.get_result import get_result
from videomind.transcript_segmentation import segment_transcript


URL = "https://example.com/video"


def segments_for(*items):
    transcript = [{"start": start, "end": end, "text": text} for start, end, text, _ in items]
    turns = [{"start": start, "end": end, "speaker": speaker}
             for start, end, _, speaker in items if speaker is not None]
    return get_result(URL, {}, {}, transcript, turns)["segments"]


def segment(start, end, text, speaker="unknown"):
    return {"start": start, "end": end, "text": text, "speaker": [speaker]}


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

    def test_unmerged_single_word_is_removed(self):
        self.assertEqual(
            segments_for((0, 1, "I", None), (1, 2, "Go", "Alice")),
            [segment(1, 2, "Go", "speaker1")],
        )

    def test_unmerged_multiword_text_is_preserved(self):
        self.assertEqual(
            segments_for((0, 1, "Thank you.", None), (1, 2, "I think so.", None)),
            [segment(0, 1, "Thank you."), segment(1, 2, "I think so.")],
        )

    def test_punctuation_does_not_inflate_word_count(self):
        for text in ("it.", "Yes.", "“Yes!”", "Don't!", "¡Sí!", "(merci)"):
            with self.subTest(text=text):
                self.assertEqual(segments_for((0, 1, text, None)), [])

    def test_known_speakers_keep_single_words(self):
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
             segment(12.4, 13, "Wait.", "speaker2")],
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
            [segment(0.4, 1, "Thank you.")],
        )

    def test_word_timed_text_is_processed_after_segmentation(self):
        words = [
            {"start": 0.1, "end": 0.2, "text": " I"},
            {"start": 0.2, "end": 0.4, "text": " love"},
            {"start": 0.4, "end": 0.8, "text": " crochet."},
        ]
        transcript = [{"start": 0.1, "end": 0.8, "text": "I love crochet.", "words": words}]
        turns = [{"start": 0.2, "end": 0.8, "speaker": "Alice"}]
        self.assertEqual(
            get_result(URL, {}, {}, transcript, turns)["segments"],
            [segment(0.1, 0.8, "I love crochet.", "speaker1")],
        )

    def test_without_diarization_keeps_the_original_segments(self):
        transcript = [{"start": 0, "end": 1, "text": "I"}, {"start": 3, "end": 4, "text": "Yes."}]
        self.assertEqual(
            get_result(URL, {}, {}, transcript)["segments"],
            segment_transcript(transcript),
        )
