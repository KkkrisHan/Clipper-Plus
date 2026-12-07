from functools import partial
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from videomind import get_result, workflow
from videomind.api import Application
from videomind.completed_store import CompletedMarkdownStore
from videomind.jobs import WAITING_FOR_SUBTITLE_DECISION


def intervals(spans):
    return [{"start": start, "end": end} for start, end in spans]


class SubtitleCheckTests(unittest.TestCase):
    def test_cover_requires_one_raw_turn_with_both_closed_boundaries(self):
        for subtitles, turns, expected in [
            ([(1, 2), (0, 2), (2, 4), (0, 4), (4, 4)], [(0, 4)], True),
            ([(1, 3)], [(0, 2), (2, 4)], False),
            ([(1, 5)], [(0, 2), (2, 4), (4, 6)], False),
            ([(2.5, 3.5)], [(0, 2), (4, 6)], False),
            ([(0, 2)], [(1, 4)], False),
            ([(3, 5)], [(1, 4)], False),
            ([(4, 8)], [(0, 6), (3, 10)], True),
            ([(3, 9), (8, 9), (2, 5)], [(5, 6), (0, 10), (2, 4)], True),
            ([(2, 5)], [(0, 4), (1, 7), (1.5, 3)], True),
            ([], [], True),
            ([(1, 2)], [], False),
        ]:
            with self.subTest(subtitles=subtitles, turns=turns):
                cues, ranges = intervals(subtitles), intervals(turns)
                self.assertIs(get_result.check_subtitle_alignment(cues, ranges), expected)
                self.assertEqual(cues, intervals(subtitles))
                self.assertEqual(ranges, intervals(turns))

    def test_rejects_missing_and_invalid_bounds_in_either_input(self):
        valid = intervals([(1, 2)])
        for malformed in [
            None, {"start": 1}, [{"end": 2}], [{"start": 1}], [{"start": 2, "end": 1}],
            [{"start": 1, "end": float("inf")}], [{"start": float("nan"), "end": 5}],
            [{"start": -1, "end": 5}], [{"start": "1", "end": 5}], [{"start": True, "end": 5}],
            [{"start": 1, "end": None}], [None],
        ]:
            with self.subTest(malformed=malformed):
                self.assertFalse(get_result.check_subtitle_alignment(malformed, valid))
                self.assertFalse(get_result.check_subtitle_alignment(valid, malformed))

    def test_reads_sorted_input_with_linearly_bounded_lookups(self):
        class Counted(dict):
            reads = 0

            def get(self, key):
                Counted.reads += 1
                return super().get(key)

            def __getitem__(self, key):
                Counted.reads += 1
                return super().__getitem__(key)

        size = 20_000
        subtitles = [Counted(start=i, end=i + 0.5) for i in range(size)]
        turns = [Counted(start=i, end=i + 1) for i in range(size)]
        self.assertTrue(get_result.check_subtitle_alignment(subtitles, turns))
        self.assertLess(Counted.reads, 8 * (len(subtitles) + len(turns)))


class SubtitleDecisionTests(unittest.TestCase):
    url = "https://example.com/video"
    embedded = "**0:01** · Edited caption."
    note = "---\ntitle: Edited title\nemoji: 🎬\n---\nUser notes.\n\n" + embedded
    subtitles = [{"start": 1, "end": 3, "text": "Original caption."}]
    diarization = [{"start": 0, "end": 2, "speaker": "A"}, {"start": 2, "end": 10, "speaker": "B"}]
    words = [{"start": 1, "end": 2.5, "text": "Whisper sentence.", "words": [
        {"start": 1, "end": 2.5, "text": "Whisper"}, {"start": 1.25, "end": 2, "text": " sentence."},
    ]}]

    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temporary) / "audio"
        self.calls = []
        self.config = {"IsDiarization": True, "whisper": {"model": "base"}}
        self.store = CompletedMarkdownStore(Path(temporary) / "completed.json")
        self.app = Application(config=self.config, cache_store=self.store,
                               transcriber=partial(workflow.process_video_steps, temp_root=self.root))
        self.enterContext(patch("videomind.api._validate_url"))
        self.enterContext(patch.object(workflow, "_validate_url"))
        self.enterContext(patch.object(workflow.shutil, "which", return_value="ffmpeg"))
        self.enterContext(patch.object(workflow, "_run_child", side_effect=self.run_child))
        self.check = self.enterContext(patch.object(workflow, "check_subtitle_alignment",
                                                  wraps=get_result.check_subtitle_alignment))
        self.align = self.enterContext(patch.object(get_result, "alignment", wraps=get_result.alignment))
        self.assemble = self.enterContext(patch.object(workflow, "get_result", wraps=get_result.get_result))

    def run_child(self, worker, args, cancel, progress, *, timeout):
        self.calls.append(worker.__name__)
        if worker == workflow._download_worker:
            self.audio = Path(args[1]) / "audio.wav"
            self.audio.write_bytes(b"audio")
            return {"audio": self.audio, "metadata": {}}
        self.assertEqual(args[0], self.audio)
        self.assertTrue(self.audio.exists())
        if worker == workflow._diarize_worker:
            self.diarization_thread = threading.current_thread()
            return self.diarization
        self.assertEqual(worker, workflow._whisper_worker)
        progress("TRANSCRIBING", 72, "Transcribing speech.")
        self.whisper_status = self.app.jobs.status(self.task_id)
        return self.words

    def call(self, command, **payload):
        reply = self.app.handle({"type": command, "id": "test", "payload": payload})
        self.assertIn(reply["status"], {"accepted", "ok"}, reply)
        return reply["data"]

    def wait_for(self, state):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            current = self.call("GET_TASK_STATUS", url=self.url)["task"]
            if current["state"] == state:
                return current
            if current["state"] in {"FAILED", "CANCELLED", "COMPLETED"}:
                break
            time.sleep(0.005)
        self.fail(f"Expected {state}, got {current}")

    def start(self, subtitles=None):
        self.task_id = self.call("START_SUBTITLE_PROCESSING", url=self.url,
                                 metadata={"title": "Edited title", "markdown": self.note,
                                           "original_transcript": "**0:01** · Extracted caption."},
                                 original_subtitles=self.subtitles if subtitles is None else subtitles,
                                 original_markdown_has_subtitles=False,
                                 original_markdown_subtitle_span=[len(self.note) - len(self.embedded), len(self.note)])["task_id"]

    def wait_for_decision(self):
        parked = self.wait_for(WAITING_FOR_SUBTITLE_DECISION)
        self.diarization_thread.join(timeout=1)
        self.assertFalse(self.diarization_thread.is_alive())
        self.assertTrue(self.audio.exists())
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker"])
        self.check.assert_called_once_with(self.subtitles, self.diarization)
        self.align.assert_not_called()
        self.assertEqual(self.call("GET_CACHED_MARKDOWN", url=self.url)["active_task"], parked)
        self.assertEqual(parked["stages"], [
            {"name": name, "status": "completed", "mode": "determinate", "progress": 100}
            for name in ("download", "diarization")
        ])
        self.assertIsNone(self.store.get_markdown(self.url))

    def test_no_preserves_the_original_transcript_and_persists_actual_diarization(self):
        self.start()
        self.wait_for_decision()
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=False)
        completed = self.wait_for("COMPLETED")
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=True)
        self.assertEqual([stage["name"] for stage in completed["stages"]], ["download", "diarization"])
        entry = self.store.get_markdown(self.url)
        self.assertEqual(entry["markdown"], "## Transcript\n\n" + self.embedded)
        self.assertEqual(entry["title"], "Edited title")
        self.assertFalse(entry["IsDiarization"])
        self.assertTrue(self.config["IsDiarization"])
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker"])
        self.align.assert_not_called()
        self.assertTrue(self.assemble.call_args.kwargs["original_subtitles"])
        self.assertFalse(self.audio.exists())

    def test_yes_reuses_intermediates_and_applies_speakers_once(self):
        self.start()
        self.wait_for_decision()
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=True)
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=False)
        completed = self.wait_for("COMPLETED")
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker", "_whisper_worker"])
        self.check.assert_called_once()
        self.align.assert_called_once_with(self.words, self.diarization, original_subtitles=False)
        self.assertFalse(self.assemble.call_args.kwargs["original_subtitles"])
        self.assertEqual(self.whisper_status["state"], "TRANSCRIBING")
        self.assertEqual([(stage["name"], stage["progress"]) for stage in self.whisper_status["stages"]],
                         [("download", 100), ("diarization", 100), ("transcribe", 72)])
        self.assertEqual([(stage["name"], stage["progress"]) for stage in completed["stages"]],
                         [("download", 100), ("diarization", 100), ("transcribe", 100)])
        entry = self.store.get_markdown(self.url)
        self.assertTrue(entry["IsDiarization"])
        self.assertTrue(entry["markdown"].startswith("## Transcript\n"))
        self.assertNotIn(self.note.removesuffix(self.embedded), entry["markdown"])
        self.assertNotIn(self.embedded, entry["markdown"])
        self.assertIn("[Speaker1] Whisper sentence.", entry["markdown"])
        self.assertFalse(self.audio.exists())

    def test_empty_diarization_keeps_whisper_text_without_speaker_labels(self):
        self.diarization = []
        self.words = [{"start": 1, "end": 2, "text": "Yes.",
                       "words": [{"start": 1, "end": 2, "text": "Yes."}]}]
        self.start()
        self.wait_for_decision()
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=True)
        self.wait_for("COMPLETED")
        self.align.assert_not_called()
        entry = self.store.get_markdown(self.url)
        self.assertIn("[00:00:01] Yes.", entry["markdown"])
        self.assertFalse(entry["IsDiarization"])
        self.assertTrue(self.config["IsDiarization"])

    def test_passing_original_cues_align_and_replace_the_original_block(self):
        cues = [{"start": 1, "end": 2, "text": "Original caption."}]
        self.start(cues)
        self.wait_for("COMPLETED")
        self.check.assert_called_once_with(cues, self.diarization)
        self.align.assert_called_once_with(cues, self.diarization, original_subtitles=True)
        entry = self.store.get_markdown(self.url)
        self.assertTrue(entry["IsDiarization"])
        self.assertEqual(entry["markdown"].count("Original caption."), 1)
        self.assertIn("[Speaker1] Original caption.", entry["markdown"])
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker"])

    def test_covered_unordered_original_cues_keep_source_order_and_remain_atomic(self):
        self.diarization = [{"start": 0, "end": 6, "speaker": "A"}, {"start": 3, "end": 10, "speaker": "B"}]
        cues = [
            {"start": 8, "end": 10, "text": "Later caption."},
            {"start": 4, "end": 8, "text": "Overlap caption.", "words": [
                {"start": 7, "end": 7.5, "text": "Overlap"}, {"start": 7.5, "end": 8, "text": " caption."},
            ]},
            {"start": 1, "end": 3, "text": "Early caption."},
        ]
        self.start(cues)
        self.wait_for("COMPLETED")
        self.check.assert_called_once_with(cues, self.diarization)
        self.align.assert_called_once_with(cues, self.diarization, original_subtitles=True)
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker"])
        entry = self.store.get_markdown(self.url)
        self.assertTrue(entry["IsDiarization"])
        self.assertEqual(entry["markdown"].split("## Transcript\n", 1)[1],
                         "\n[00:00:08] [Speaker2] Later caption.\n"
                         "\n[00:00:04] [Speaker1&Speaker2] Overlap caption.\n"
                         "\n[00:00:01] [Speaker1] Early caption.\n")

    def test_cancel_while_parked_cleans_audio_without_persisting_or_resuming(self):
        self.start()
        self.wait_for_decision()
        cancelled = self.call("CANCEL_TASK", task_id=self.task_id)["task"]
        self.assertEqual(cancelled["state"], "CANCELLED")
        self.assertEqual(cancelled["stages"], [])
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=True)
        self.assertIsNone(self.store.get_markdown(self.url))
        self.assertFalse(self.audio.exists())
        self.assertEqual(self.calls, ["_download_worker", "_diarize_worker"])

    def test_invalid_whisper_timing_fails_without_alignment_or_cache(self):
        self.words = [{"start": 1, "end": 2, "text": "Only a segment."}]
        self.start()
        self.wait_for_decision()
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=True)
        failed = self.wait_for("FAILED")
        self.assertEqual(failed["error"]["code"], "TRANSCRIPTION_FAILED")
        self.align.assert_not_called()
        self.assertIsNone(self.store.get_markdown(self.url))
        self.assertFalse(self.audio.exists())

    def test_thread_start_failure_keeps_the_decision_and_audio_available(self):
        self.start()
        self.wait_for_decision()
        with patch.object(self.app.jobs, "_start_worker", side_effect=RuntimeError):
            reply = self.app.handle({"type": "RESOLVE_SUBTITLE_ALIGNMENT", "id": "test",
                                     "payload": {"task_id": self.task_id, "use_whisper": True}})
        self.assertEqual(reply["status"], "error")
        self.wait_for_decision()
        self.call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=self.task_id, use_whisper=False)
        self.wait_for("COMPLETED")
        self.assertFalse(self.audio.exists())
