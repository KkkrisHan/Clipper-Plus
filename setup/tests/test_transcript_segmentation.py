import unittest

from videomind.transcript_segmentation import segment_transcript
from videomind.clip_text import render_clip_text


def words(items):
    return [{"start": start, "end": end, "text": text} for start, end, text in items]


class TranscriptSegmentationTests(unittest.TestCase):
    def test_fragments_across_whisper_segments_join_at_sentence_end(self):
        result = segment_transcript([
            {"start": 0, "end": 1, "text": "Today I want"},
            {"start": 1, "end": 2, "text": "to introduce"},
            {"start": 2, "end": 3, "text": "my new project."},
        ])
        self.assertEqual(result, [{"start": 0, "end": 3, "text": "Today I want to introduce my new project."}])

    def test_two_sentences_in_segment_use_word_start_times(self):
        result = segment_transcript([{"start": 0, "end": 10, "text": "Hello everyone. Today we will learn Python.", "words": words([
            (0.0, 1.0, " Hello"), (1.0, 5.1, " everyone."), (5.4, 5.8, " Today"),
            (5.8, 6.0, " we"), (6.0, 6.4, " will"), (6.4, 7.0, " learn"), (7.0, 8.0, " Python."),
        ])}])
        self.assertEqual([(item["start"], item["text"]) for item in result], [
            (0.0, "Hello everyone."), (5.4, "Today we will learn Python.")])

    def test_mixed_chinese_english_spacing(self):
        result = segment_transcript([
            {"start": 0, "end": 1, "text": "今天我们介绍"},
            {"start": 1, "end": 2, "text": "Python"},
            {"start": 2, "end": 3, "text": "这个编程语言。"},
        ])
        self.assertEqual(result[0]["text"], "今天我们介绍 Python 这个编程语言。")

    def test_abbreviation_and_decimal_do_not_break_sentence(self):
        result = segment_transcript([{"start": 0, "end": 5, "text": "Dr. Smith explained version 3.14.", "words": words([
            (0, .2, " Dr."), (.2, .5, " Smith"), (.5, .9, " explained"),
            (.9, 1.0, " version"), (1.0, 1.2, " 3.14."),
        ])}])
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["text"], "Dr. Smith explained version 3.14.")

    def test_indivisible_source_segment_retains_its_original_times(self):
        text = "a long continuous phrase without a reliable boundary"
        result = segment_transcript([{"start": 0, "end": 24, "text": text}])
        self.assertEqual(result, [{"start": 0, "end": 24, "text": text}])

    def test_pause_threshold_and_sentence_boundary(self):
        fragments = [
            {"start": 0, "end": 1, "text": "this continues"},
            {"start": 1.5, "end": 2, "text": "without punctuation"},
        ]
        self.assertEqual(len(segment_transcript(fragments)), 1)  # weak pause does not fracture a clause
        fragments[0]["end"] = 21
        fragments[1]["start"] = 22.4
        fragments[1]["end"] = 23
        self.assertEqual(len(segment_transcript(fragments)), 2)  # reliable long pause

    def test_text_order_and_content_are_preserved(self):
        source = [
            {"start": 0, "end": 1, "text": "alpha beta"},
            {"start": 1, "end": 2, "text": "gamma delta."},
        ]
        grouped = segment_transcript(source)
        self.assertEqual(" ".join(item["text"] for item in grouped), "alpha beta gamma delta.")

    def test_word_level_content_is_preserved_and_markdown_timestamp_is_original(self):
        result = segment_transcript([{"start": 0, "end": 4, "text": "Hi. There!", "words": words([
            (0.2, .5, " Hi."), (2.3, 2.8, " There!"),
        ])}])
        markdown = render_clip_text({"title": "Example", "metadata": {"url": "https://example.com/v"}, "segments": result})["markdown"]
        self.assertIn("[00:00:00] Hi.", markdown)
        self.assertIn("[00:00:02] There!", markdown)

    def test_chinese_and_english_without_punctuation_split_on_real_word_boundaries(self):
        for piece, separator in (("语句", ""), (" spoken", " ")):
            with self.subTest(piece=piece):
                timed = words((i, i + .9, piece) for i in range(180))
                text = (piece * len(timed)).strip()
                result = segment_transcript([{"start": 0, "end": 180, "text": text, "words": timed}])
                self.assertEqual(separator.join(item["text"] for item in result), text)
                self.assertTrue(all(10 < item["end"] - item["start"] <= 20 for item in result))
                self.assertEqual([item["start"] for item in result], list(range(0, 180, 20)))

    def test_weak_and_strong_pause_parameters_apply_with_words(self):
        timed = words((i + (.6 if i >= 3 else 0), i + (.6 if i >= 3 else 0) + .9, f" w{i}")
                      for i in range(7))
        source = [{"start": 0, "end": 8, "text": " ".join(f"w{i}" for i in range(7)), "words": timed}]
        self.assertEqual(segment_transcript(source, strong_pause=.65)[1]["start"], 3.6)
        self.assertEqual(len(segment_transcript(source, strong_pause=.75)), 1)
        self.assertEqual(segment_transcript(source, weak_pause=.65, soft_max_seconds=5)[1]["start"], 3.6)
        self.assertEqual(segment_transcript(source, weak_pause=.75, soft_max_seconds=5)[1]["start"], 4.6)

    def test_short_adjacent_sentences_merge_until_a_natural_boundary(self):
        timed = words((i, i + .75, " Yes.") for i in range(8))
        result = segment_transcript([{"start": 0, "end": 8, "text": " Yes." * 8, "words": timed}])
        self.assertEqual([r["start"] for r in result], [0, 6])
        self.assertEqual(" ".join(r["text"] for r in result), (" Yes." * 8).strip())

    def test_mismatch_and_missing_word_time_are_local_to_one_source_segment(self):
        first = {"start": 0, "end": 9, "text": "起头。 Second  part.", "words": words([
            (0.2, 5.4, "起头。"), (6.5, 7, " Second"), (7, 8, " part."),
        ])}
        mismatch = {"start": 12.3, "end": 40, "text": "Keep the source exactly.", "words": words([
            (17, 19, " Lost a different token."),
        ])}
        untimed = {"start": 42, "end": 80, "text": "Missing time.", "words": [{"text": "Missing time."}]}
        result = segment_transcript([first, mismatch, untimed])
        self.assertEqual([(r["start"], r["text"]) for r in result], [
            (.2, "起头。"), (6.5, "Second  part."), (12.3, "Keep the source exactly."), (42, "Missing time."),
        ])

    def test_decimal_abbreviation_year_and_split_english_word_remain_intact(self):
        text = "在2026-11年用 international，版本3.14由 Dr. Smith 提出"
        timed = words((i, i + .9, piece) for i, piece in enumerate((
            "在", "20", "26", "-", "11", "年", "用", " inter", "national", "，",
            "版本", "3.", "14", "由", " Dr", ".", " Smith", " 提出",
        )))
        result = segment_transcript([{"start": 0, "end": 18, "text": text, "words": timed}],
                                    soft_max_seconds=2.1)
        self.assertEqual("".join("".join(r["text"].split()) for r in result), "".join(text.split()))
        for token in ("2026-11", "international", "3.14", "Dr."):
            self.assertTrue(any(token in r["text"] for r in result))

    def test_accented_words_and_grouped_decimals_remain_intact(self):
        for spelling, pieces in (("café", ("caf", "é")), ("cafe\u0301", ("cafe", "\u0301")),
                                 ("co\u00adoperate", ("co\u00ad", "operate")),
                                 ("1,234.56", ("1,", "234.56"))):
            with self.subTest(spelling=spelling):
                result = segment_transcript([{"start": 0, "end": 18, "text": spelling, "words": words([
                    (0, 12, pieces[0]), (12, 18, pieces[1]),
                ])}], soft_max_seconds=15)
                self.assertEqual(result, [{"start": 0, "end": 18, "text": spelling}])

    def test_standalone_opening_quote_stays_with_the_quoted_words(self):
        for before, opening, closing in (("She said ", '"', '"'), ("她说道", "“", "”"),
                                         ("他说：", '"', '"')):
            with self.subTest(before=before):
                text = f"{before}{opening}hello!{closing}"
                result = segment_transcript([{"start": 0, "end": 17, "text": text, "words": words([
                    (0, 12, before), (12, 13, opening), (13, 16, "hello!"), (16, 17, closing),
                ])}], soft_max_seconds=15)
                self.assertEqual([(r["start"], r["text"]) for r in result], [
                    (0, before.strip()), (12, f"{opening}hello!{closing}"),
                ])

    def test_open_quote_at_source_edge_stays_with_the_following_source(self):
        for before, opening, closing in (("她说道", "“", "”"), ("他说：", '"', '"')):
            with self.subTest(before=before):
                result = segment_transcript([
                    {"start": 0, "end": 19.8, "text": before + opening,
                     "words": words([(0, 18, before), (19, 19.8, opening)])},
                    {"start": 20, "end": 21, "text": "hello!" + closing,
                     "words": words([(20, 21, "hello!" + closing)])},
                ])
                self.assertEqual([(r["start"], r["text"]) for r in result], [
                    (0, before), (19, f"{opening}hello!{closing}"),
                ])

    def test_source_quote_does_not_join_across_a_long_silence(self):
        source = [{"start": 0, "end": 2, "text": "She said “"},
                  {"start": 902, "end": 903, "text": "Hello”."}]
        self.assertEqual(segment_transcript(source), source)

    def test_strong_pause_also_splits_short_fragments_without_punctuation(self):
        source = [{"start": 0, "end": 1, "text": "one word"},
                  {"start": 10, "end": 11, "text": "two words"}]
        self.assertEqual(segment_transcript(source), source)

    def test_closing_quote_at_source_edge_stays_with_its_sentence(self):
        for opening, closing in (("“", "”"), ('"', '"'), ("'", "'")):
            for following in (" Goodbye.", "Goodbye."):
                with self.subTest(closing=closing, following=following):
                    source = [
                        {"start": 0, "end": 19.9, "text": opening + "Hello!",
                         "words": words([(0, 19.9, opening + "Hello!")])},
                        {"start": 19.9, "end": 25, "text": closing + following, "words": words([
                            (19.9, 20, closing), (20, 25, following),
                        ])},
                    ]
                    self.assertEqual(segment_transcript(source), [
                        {"start": 0, "end": 20, "text": f"{opening}Hello!{closing}"},
                        {"start": 20, "end": 25, "text": "Goodbye."},
                    ])

    def test_short_closing_quote_can_extend_an_indivisible_timed_piece_past_cap(self):
        source = [
            {"start": 0, "end": 20, "text": "'It's a quote!",
             "words": words([(0, 20, "'It's a quote!")])},
            {"start": 20, "end": 20.1, "text": "'", "words": words([(20, 20.1, "'")])},
        ]
        self.assertEqual(segment_transcript(source), [
            {"start": 0, "end": 20.1, "text": "'It's a quote!'"},
        ])

    def test_quote_and_following_text_in_same_timed_piece_keep_original_spacing(self):
        for quote in ("'", '"'):
            with self.subTest(quote=quote):
                source = [
                    {"start": 0, "end": 1, "text": f"We heard {quote}hello",
                     "words": words([(0, 1, f" We heard {quote}hello")])},
                    {"start": 1, "end": 2, "text": f"{quote}. More",
                     "words": words([(1, 2, f"{quote}. More")])},
                ]
                self.assertEqual(segment_transcript(source), [
                    {"start": 0, "end": 2, "text": f"We heard {quote}hello{quote}. More"},
                ])

    def test_word_pieces_without_space_or_pause_at_source_seam_stay_together(self):
        for tokens in ((" inter", "na", "tional"), (" well-", "known"),
                       (" 3.", "14"), (" U.", "S.")):
            with self.subTest(tokens=tokens):
                source = [{"start": i * 11, "end": (i + 1) * 11, "text": piece.strip(),
                           "words": words([(i * 11, (i + 1) * 11, piece)])}
                          for i, piece in enumerate(tokens)]
                self.assertEqual(segment_transcript(source), [
                    {"start": 0, "end": len(tokens) * 11, "text": "".join(tokens).strip()},
                ])

    def test_small_gap_or_overlap_does_not_split_explicit_word_continuation(self):
        for start in (0.98, 1.02):
            with self.subTest(start=start):
                source = [
                    {"start": 0, "end": 1, "text": "inter", "words": words([(0, 1, " inter")])},
                    {"start": start, "end": 2, "text": "national", "words": words([(start, 2, "national")])},
                ]
                self.assertEqual(segment_transcript(source), [
                    {"start": 0, "end": 2, "text": "international"},
                ])

    def test_adjacent_trimmed_words_keep_spaces_and_the_duration_cap(self):
        tokens = ("hello", "world") * 451 + ("hello",)
        source = [{"start": i, "end": i + 1, "text": word, "words": words([(i, i + 1, word)])}
                  for i, word in enumerate(tokens)]
        result = segment_transcript(source)
        self.assertEqual(" ".join(r["text"] for r in result), " ".join(tokens))
        self.assertTrue(all(r["end"] - r["start"] <= 20 for r in result))

    def test_explicit_cross_segment_spacing_is_preserved(self):
        source = [
            {"start": 0, "end": 1, "text": "Hello", "words": words([(0, 1, "Hello")])},
            {"start": 1, "end": 2, "text": "  world", "words": words([(1, 2, "  world")])},
        ]
        self.assertEqual(segment_transcript(source), [{"start": 0, "end": 2, "text": "Hello  world"}])

    def test_legacy_segment_with_only_end_uses_its_supplied_timestamp(self):
        self.assertEqual(segment_transcript([{"end": 3, "text": "Legacy."}]),
                         [{"start": 3, "end": 3, "text": "Legacy."}])

    def test_speaker_change_preserves_real_labels_with_word_times(self):
        result = segment_transcript([
            {"start": 0, "end": 1, "text": "Hi", "speaker": "A", "words": words([(.1, 1, "Hi")])},
            {"start": 1, "end": 2, "text": "Bye", "speaker": "B", "words": words([(1, 2, "Bye")])},
        ])
        self.assertEqual([(r["start"], r["speaker"]) for r in result], [(.1, "A"), (1, "B")])

    def test_empty_input(self):
        self.assertEqual(segment_transcript([]), [])
        self.assertEqual(segment_transcript([{"start": 0, "text": "  "}]), [])


if __name__ == "__main__":
    unittest.main()
