import errno
import inspect
import multiprocessing
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
import wave
from unittest.mock import Mock, patch

from videomind.errors import AppError
from videomind import downloader, errors, get_result, transcription, workflow


def write_pcm(path):
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        output.writeframes(b"\x00\x20" * 320)


def wait_worker(connection):
    connection.send(("progress", ("TRANSCRIBING", 0.5, "Working.")))
    time.sleep(30)
    return {"unexpected": True}


def success_worker(connection):
    connection.send(("progress", ("TRANSCRIBING", 0.5, "Working.")))
    return {"text": "A real spawned worker."}


def failed_worker(connection):
    try:
        raise RuntimeError("Missing stream for https://private.example/video?token=secret")
    except RuntimeError as exc:
        raise AppError("VIDEO_FORMAT_UNAVAILABLE", "The video has no audio stream.", True) from exc


def unexpected_worker_failure(message, connection):
    raise RuntimeError(message)


def descendant_worker(connection):
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    connection.send(("progress", ("DOWNLOADING", 0.1, str(process.pid))))
    process.wait()
    return {}


class UrlTests(unittest.TestCase):
    def test_bad_input_never_starts_a_download_worker(self):
        invalid = ("file:///C:/secret", "ftp://example.com/v", "http://user:password@example.com/video",
                   "http://example.com:22/v", "https://[2606:4700::1]suffix/v", "invalid")
        non_public = ("https://localhost/video", "http://example.local/v", "http://127.0.0.1/v",
                      "http://10.0.0.5/v", "http://169.254.0.1/v", "https://[::1]/v",
                      "https://[::ffff:192.168.1.2]/v", "https://[2001::1]/v")
        for code, urls in (("INVALID_URL", invalid), ("VIDEO_DNS_NON_PUBLIC", non_public)):
            for url in urls:
                with self.subTest(url=url), patch.object(workflow, "_run_child") as child:
                    with self.assertRaises(AppError) as caught:
                        workflow.process_video(url, {}, {}, Mock(), threading.Event())
                    self.assertEqual(caught.exception.code, code)
                    child.assert_not_called()

    def test_valid_initial_urls_require_no_dns_preflight(self):
        for url in ("https://example.com/watch?v=1", "http://example.com/v",
                    "http://8.8.8.8/v", "https://[2606:4700::1]/v"):
            with self.subTest(url=url), patch.object(socket, "getaddrinfo") as resolve:
                self.assertEqual(downloader._validate_url(url), url)
                resolve.assert_not_called()


class MarkdownTests(unittest.TestCase):
    def test_merge_preserves_nonempty_upstream_metadata(self):
        result = get_result.get_result("https://example.com/v", {"title": "Upstream", "author": "", "description": None},
                                       {"title": "Downloader", "author": "Channel", "description": "Video description"}, [])
        self.assertEqual(result["properties"]["title"], "Upstream")
        self.assertEqual(result["properties"]["author"], "[[Channel]]")
        self.assertEqual(result["properties"]["description"], "Video description")

    def test_result_keeps_special_characters_in_properties_and_timestamps_in_content(self):
        url = "https://example.com/v"
        title = 'A: "quoted"\nTitle'
        description = ('引号: "quoted" 🎬\r\n二行 & < >\n' * 50) + "Last line.\n"
        result = get_result.get_result(url, {
            "title": title, "author": "José, 李明", "description": description,
            "published": "2026-07-03T15:04:05Z, 2026-07-04", "markdown": "Upstream content",
        }, {"duration": 4000}, [
            {"start": 0, "text": "Unlabelled"}, {"start": 3661.9, "text": "Source words", "speaker": "Alice"},
        ])
        self.assertEqual(list(result), ["properties", "content"])
        self.assertEqual(list(result["properties"]), ["title", "source", "author", "published", "created", "description", "tags"])
        self.assertEqual(result["properties"], {
            "title": title, "source": url, "author": "[[José]],[[李明]]", "published": "2026-07-03",
            "created": get_result.date.today().isoformat(), "description": description, "tags": "clippings",
        })
        self.assertTrue(all(isinstance(value, str) for value in [result["content"], *result["properties"].values()]))
        markdown = result["content"]
        self.assertTrue(markdown.startswith("## Transcript\n"))
        self.assertIn("[01:01:01] Source words", markdown)
        self.assertNotIn("Alice:", markdown)
        self.assertIn("[00:00:00] Unlabelled", markdown)
        self.assertNotIn("Speaker 1", markdown)
        for metadata in (title, url, description, "Upstream content"):
            self.assertNotIn(metadata, markdown)

    def test_missing_metadata_and_naturally_repeated_values(self):
        url = "https://example.com/v"
        speech = {"start": 1, "end": 2, "text": f"Video title, description and {url}."}
        result = get_result.get_result(url, {}, {}, [speech])
        self.assertEqual({key: result["properties"][key] for key in ("title", "author", "published", "description")},
                         dict.fromkeys(("title", "author", "published", "description"), ""))
        repeat = get_result.get_result(url, {"title": "Video title", "description": "description"}, {}, [speech])
        self.assertEqual(repeat["content"], result["content"])
        self.assertIn(speech["text"], result["content"])

    def test_downloader_description_wins_over_a_page_excerpt(self):
        complete = "Long description:\r\n" + "abc" * 283
        excerpt = complete[:200].replace("\r\n", "\n")
        for shortened in (excerpt, excerpt + "...", excerpt + " …"):
            result = get_result.get_result("https://example.com/v", {"description": shortened},
                                           {"source": "Youtube", "description": complete}, [])
            self.assertEqual(result["properties"]["description"], complete)
        result = get_result.get_result("https://example.com/v", {"description": "Another source description."},
                                       {"description": complete}, [])
        self.assertEqual(result["properties"]["description"], "Another source description.")
        complete = "First line.\nSecond line.\nA full third paragraph."
        result = get_result.get_result("https://example.com/v", {"description": "First line. Second line…"},
                                       {"description": complete}, [])
        self.assertEqual(result["properties"]["description"], complete)

    def test_invalid_page_date_uses_valid_downloader_date(self):
        result = get_result.get_result("https://example.com/v", {"published": "09 November 2013"},
                                       {"published": "2013-11-09"}, [])
        self.assertEqual(result["properties"]["published"], "2013-11-09")


class DiagnosticTests(unittest.TestCase):
    def test_distinct_decoder_failures_are_not_returned_to_users_or_logs(self):
        import logging
        import io
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        logger = logging.getLogger("videomind.transcription")
        logger.addHandler(handler)
        try:
            try:
                raise TypeError("metadata_errors rejected; url=https://private.example/watch?token=secret Authorization: Bearer secret")
            except TypeError as exc:
                errors._log_exception("whisper_audio_transcription", exc)
                error = errors._safe_error(exc, "transcription")
        finally:
            logger.removeHandler(handler)
        self.assertEqual(error.code, "TRANSCRIPTION_FAILED")
        self.assertIn("exception_type=TypeError", stream.getvalue())
        self.assertIn("whisper_audio_transcription", stream.getvalue())
        self.assertIn("metadata_errors rejected", stream.getvalue())
        self.assertNotIn("private.example", stream.getvalue())
        self.assertNotIn("secret", stream.getvalue())

    def test_safe_diagnostic_preserves_reason_but_redacts_video_url_and_secrets(self):
        detail = errors._safe_diagnostic(RuntimeError(
            "Challenge failed https://youtube.example/watch?v=private&token=abc Authorization: Bearer xyz Cookie: session=123"))
        self.assertIn("Challenge failed", detail)
        self.assertNotIn("youtube.example", detail)
        self.assertNotIn("private", detail)
        self.assertNotIn("abc", detail)
        self.assertNotIn("xyz", detail)
        self.assertNotIn("123", detail)

    def test_pyav_18_metadata_errors_decoder_regression(self):
        from faster_whisper.audio import decode_audio
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory) / "sample.wav"
            write_pcm(audio)
            samples = decode_audio(str(audio), sampling_rate=16000)
        self.assertEqual(samples.shape, (320,))
        self.assertTrue((samples == 0.25).all())


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.url = patch.object(workflow, "_validate_url", side_effect=lambda url: url)
        self.which = patch.object(workflow.shutil, "which", return_value="ffmpeg")
        self.url.start()
        self.which.start()
        self.addCleanup(self.url.stop)
        self.addCleanup(self.which.stop)

    def test_original_subtitles_without_diarization_need_no_audio(self):
        original = [{"start": 1.25, "text": "Original caption."}, {"text": "Untimed caption."}]
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child") as child, \
                patch.object(workflow.shutil, "which") as which, \
                patch.object(workflow, "get_result", wraps=get_result.get_result) as assemble:
            progress = Mock()
            result = workflow.process_video("https://example.com/v", {}, {}, progress, threading.Event(), root,
                                            original_subtitles=original)
            self.assertEqual(list(Path(root).iterdir()), [])
        child.assert_not_called()
        which.assert_not_called()
        self.assertIs(assemble.call_args.kwargs["original_subtitles"], True)
        self.assertIs(assemble.call_args.args[3], original)
        self.assertEqual(result["result"]["content"].split("## Transcript\n", 1)[1],
                         "\n[00:00:01] Original caption.\n\nUntimed caption.\n")
        self.assertIs(result["IsDiarization"], False)
        self.assertEqual([call.args[0] for call in progress.call_args_list], ["GENERATING_MARKDOWN"])

    def test_original_subtitles_run_diarization_without_whisper_or_early_result(self):
        original = [{"start": 1, "end": 2, "text": "Original caption."}]
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=[
            {"audio": "audio.webm", "metadata": {}}, [{"start": 0, "end": 3, "speaker": "Alice"}],
        ]) as child, patch.object(workflow, "get_result", wraps=get_result.get_result) as assemble:
            progress = Mock()
            result = workflow.process_video("https://example.com/v", {}, {}, progress, threading.Event(), root,
                                            original_subtitles=original, is_diarization=True)
            self.assertEqual(list(Path(root).iterdir()), [])
        self.assertEqual([call.args[0] for call in child.call_args_list], [downloader._download_worker, workflow._diarize_worker])
        self.assertEqual(child.call_args.args[1], ("audio.webm",))
        self.assertEqual([(call.args[0], call.args[1], call.args[3:]) for call in progress.call_args_list], [
            ("DOWNLOADING", None, ()), ("DOWNLOADING", None, (True,)),
            ("DIARIZING", None, ()), ("DIARIZING", None, (True,)), ("GENERATING_MARKDOWN", None, ()),
        ])
        self.assertIs(assemble.call_args.args[3], original)
        self.assertIn("[Speaker1] Original caption.", result["result"]["content"])
        self.assertTrue(result["IsDiarization"])

    def test_pipeline_cleans_audio_and_produces_metadata_and_progress(self):
        def run(target, arguments, *rest, **kwargs):
            if target == downloader._download_worker:
                audio = Path(arguments[1]) / "audio.webm"
                audio.write_bytes(b"fake audio")
                return {"audio": str(audio), "metadata": {"title": "Video", "author": "Channel"}}
            return [{"start": 5, "end": 8, "text": "Transcribed sentence.", "words": [
                {"start": 5, "end": 7.5, "text": "Transcribed"}, {"start": 7.5, "end": 8, "text": " sentence."},
            ]}]
        progress = Mock()
        service_config = {"js_runtime_path": r"C:\\VideoMind\\deno.exe"}
        calls = []
        def recording_run(target, arguments, *rest, **kwargs):
            calls.append((target, arguments))
            return run(target, arguments, *rest, **kwargs)
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=recording_run), \
                patch.object(workflow, "get_result", wraps=get_result.get_result) as assemble:
            result = workflow.process_video("https://example.com/v", {"title": "Upstream title", "description": "Original page description"}, {}, progress, threading.Event(), root, service_config=service_config)
            self.assertEqual(list(Path(root).iterdir()), [])
        self.assertEqual(calls[0][0], downloader._download_worker)
        self.assertEqual(calls[0][1][2], service_config)
        self.assertEqual(calls[1][1][0], str(Path(calls[0][1][1]) / "audio.webm"))
        self.assertEqual([target for target, _ in calls], [downloader._download_worker, transcription._whisper_worker])
        clip = result["result"]
        self.assertEqual(clip["properties"]["title"], "Upstream title")
        self.assertIn("[00:00:05] Transcribed sentence.", clip["content"])
        self.assertEqual(clip["properties"]["description"], "Original page description")
        self.assertNotIn("Original page description", clip["content"])
        self.assertNotIn("metadata", clip)
        self.assertIs(result["IsDiarization"], False)
        self.assertIs(assemble.call_args.kwargs["original_subtitles"], False)
        self.assertEqual([(call.args[0], call.args[1], call.args[3:]) for call in progress.call_args_list], [
            ("DOWNLOADING", None, ()), ("DOWNLOADING", None, (True,)),
            ("TRANSCRIBING", None, ()), ("TRANSCRIBING", None, (True,)), ("GENERATING_MARKDOWN", None, ()),
        ])

    def test_diarization_uses_the_downloaded_audio_after_whisper(self):
        transcribed = [{"start": 0, "end": 3, "text": "Overlap. Other.", "words": [
            {"start": 0, "end": 1, "text": "Overlap."}, {"start": 2, "end": 3, "text": " Other."},
        ]}]
        turns = [{"start": 0, "end": 1, "speaker": "Alice"}, {"start": 0, "end": 1, "speaker": "Bob"}]
        progress = Mock()
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=[
            {"audio": "audio.webm", "metadata": {}}, transcribed, turns,
        ]) as child:
            result = workflow.process_video("https://example.com/v", {}, {}, progress, threading.Event(), root,
                                            is_diarization=True)
            self.assertEqual(list(Path(root).iterdir()), [])
        self.assertEqual([call.args[0] for call in child.call_args_list],
                         [downloader._download_worker, transcription._whisper_worker, workflow._diarize_worker])
        self.assertEqual(child.call_args.args[1], ("audio.webm",))
        self.assertEqual([call.args[0] for call in progress.call_args_list if call.args[3:] == ()],
                         ["DOWNLOADING", "TRANSCRIBING", "DIARIZING", "GENERATING_MARKDOWN"])
        self.assertEqual(result["result"]["content"].split("## Transcript\n", 1)[1],
                         "\n[00:00:00] [Speaker1&Speaker2] Overlap.\n")
        self.assertIs(result["IsDiarization"], True)
        self.assertNotIn("segments", result["result"])

    def test_unordered_whisper_words_keep_natural_word_timed_splits(self):
        transcribed = [{"start": 0, "end": 20, "text": "First. Second one.", "words": [
            {"start": 12, "end": 18, "text": "First."}, {"start": 2, "end": 6, "text": " Second"},
            {"start": 3, "end": 10, "text": " one."},
        ]}]
        for diarize in (False, True):
            with self.subTest(diarize=diarize), tempfile.TemporaryDirectory() as root:
                results = [{"audio": "audio.webm", "metadata": {}}, transcribed]
                if diarize:
                    results.append([{"start": 0, "end": 20, "speaker": "Alice"}])
                with patch.object(workflow, "_run_child", side_effect=results):
                    result = workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root,
                                                    is_diarization=diarize)
                speaker = "[Speaker1] " if diarize else ""
                self.assertEqual(result["result"]["content"].split("## Transcript\n", 1)[1],
                                 f"\n[00:00:12] {speaker}First.\n\n[00:00:02] {speaker}Second one.\n")

    def test_diarization_worker_uses_public_interface_and_surfaces_safe_error(self):
        with patch.object(workflow, "diarize", return_value=[]) as diarize:
            self.assertEqual(workflow._diarize_worker("audio.webm", Mock()), [])
            diarize.assert_called_once_with("audio.webm")
        with patch.object(workflow, "diarize", side_effect=ValueError("private detail")), self.assertRaises(AppError) as caught:
            workflow._diarize_worker("audio.webm", Mock())
        self.assertEqual(caught.exception.code, "DIARIZATION_FAILED")
        self.assertNotIn("private detail", str(caught.exception))

    def test_failed_worker_cleans_temp_directory(self):
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=AppError("DOWNLOAD_FAILED", "Failed.")):
            with self.assertRaises(AppError):
                workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root)
            self.assertEqual(list(Path(root).iterdir()), [])

    def test_unconfirmed_worker_exit_keeps_task_files(self):
        def stop_failed(target, arguments, *args, **kwargs):
            (Path(arguments[1]) / "audio.webm.part").write_bytes(b"unfinished download")
            raise workflow._WorkerCleanupError()

        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=stop_failed):
            with self.assertRaises(AppError) as caught:
                workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root)
            self.assertEqual(caught.exception.code, "VIDEO_WORKER_FAILED")
            audio, = Path(root).glob("videomind-*/audio.webm.part")
            self.assertEqual(audio.read_bytes(), b"unfinished download")

    @unittest.skipUnless(os.name == "nt", "Windows file attributes")
    def test_completed_workflow_removes_readonly_audio(self):
        def run(target, arguments, *args, **kwargs):
            if target == downloader._download_worker:
                audio = Path(arguments[1]) / "audio.webm"
                audio.write_bytes(b"downloaded audio")
                audio.chmod(stat.S_IREAD)
                return {"audio": str(audio), "metadata": {}}
            words = [{"start": 0, "end": 2, "text": "Complete."}]
            return [{**words[0], "words": words}]

        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=run):
            result = workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root)
            self.assertIn("[00:00:00] Complete.", result["result"]["content"])
            self.assertEqual(list(Path(root).iterdir()), [])

    def test_cancelled_task_never_starts_download(self):
        event = threading.Event()
        event.set()
        with patch.object(workflow, "_run_child") as run, self.assertRaises(AppError) as caught:
            workflow.process_video("https://example.com/v", {}, {}, Mock(), event)
        self.assertEqual(caught.exception.code, "CANCELLED")
        run.assert_not_called()

    def test_insufficient_disk_space_and_missing_ffmpeg(self):
        with patch.object(workflow.shutil, "disk_usage", return_value=types.SimpleNamespace(free=1)), self.assertRaises(AppError) as caught:
            workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event())
        self.assertEqual(caught.exception.code, "INSUFFICIENT_DISK_SPACE")
        with patch.object(workflow.shutil, "which", return_value=None), self.assertRaises(AppError) as caught:
            workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event())
        self.assertEqual(caught.exception.code, "FFMPEG_UNAVAILABLE")

    def test_no_speech_is_explicit_and_cleans_audio(self):
        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=[{"audio": "fake.mp3", "metadata": {}}, []]):
            with self.assertRaises(AppError) as caught:
                workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root)
            self.assertEqual(caught.exception.code, "NO_SPEECH_DETECTED")
            self.assertEqual(list(Path(root).iterdir()), [])

    def test_missing_or_invalid_word_timestamps_stop_before_diarization(self):
        segment = {"start": 0, "end": 3, "text": "Recognized words"}
        for words in ([], [{"start": 0, "end": None, "text": "Recognized words"}],
                      [{"start": 0, "end": 3, "text": "Recognized"}]):
            with self.subTest(words=words), tempfile.TemporaryDirectory() as root, \
                    patch.object(workflow, "_run_child", side_effect=[
                        {"audio": "audio.webm", "metadata": {}}, [{**segment, "words": words}],
                    ]) as child, patch.object(workflow, "get_result") as assemble, self.assertRaises(AppError) as caught:
                workflow.process_video("https://example.com/v", {}, {}, Mock(), threading.Event(), root, is_diarization=True)
            self.assertEqual(caught.exception.code, "TRANSCRIPTION_FAILED")
            self.assertEqual([call.args[0] for call in child.call_args_list], [downloader._download_worker, transcription._whisper_worker])
            assemble.assert_not_called()

    def test_cancellation_after_whisper_result_stops_before_diarization(self):
        cancel = threading.Event()

        def run(target, *_args, **_kwargs):
            if target is downloader._download_worker:
                return {"audio": "audio.webm", "metadata": {}}
            cancel.set()
            word = {"start": 0, "end": 3, "text": "Valid"}
            return [{**word, "words": [word]}]

        with tempfile.TemporaryDirectory() as root, patch.object(workflow, "_run_child", side_effect=run) as child, \
                patch.object(workflow, "get_result") as assemble:
            with self.assertRaises(AppError) as caught:
                workflow.process_video("https://example.com/v", {}, {}, Mock(), cancel, root, is_diarization=True)
            self.assertEqual(list(Path(root).iterdir()), [])
        self.assertEqual(caught.exception.code, "CANCELLED")
        self.assertEqual([call.args[0] for call in child.call_args_list], [downloader._download_worker, transcription._whisper_worker])
        assemble.assert_not_called()

    def test_whisper_batches_with_word_times_and_monotonic_progress(self):
        from numpy import float64

        upstream = [types.SimpleNamespace(
            start=0.2, end=2, text=" Real words ",
            words=[types.SimpleNamespace(start=float64(.2), end=float64(.8), word=" Real"),
                   types.SimpleNamespace(start=float64(.8), end=float64(2), word=" words")]),
            types.SimpleNamespace(start=1, end=1.5, text="Earlier end"),
            types.SimpleNamespace(start=3, end=4, text="Later end")]
        for configured in ("auto", "zh"):
            with self.subTest(configured=configured):
                library = Mock()
                pipeline = library.BatchedInferencePipeline.return_value
                pipeline.transcribe.return_value = (iter(upstream), types.SimpleNamespace(duration=4))
                connection = Mock()
                with patch.dict("sys.modules", {"faster_whisper": library}), \
                        patch("videomind.whisper_models._cached_snapshot", return_value=None), \
                        patch("videomind.transcription.transcription_resources",
                              return_value={"batch_size": 12, "cpu_threads": 6}):
                    segments = transcription._whisper_worker("audio.webm", {"model": "small", "language": configured},
                                                      connection)
                library.WhisperModel.assert_called_once_with("small", device="cpu", compute_type="int8",
                                                             cpu_threads=6, local_files_only=False)
                library.BatchedInferencePipeline.assert_called_once_with(library.WhisperModel.return_value)
                pipeline.transcribe.assert_called_once_with("audio.webm", language=None, task="transcribe",
                                                           multilingual=True, batch_size=12, beam_size=5,
                                                           vad_filter=True, word_timestamps=True)
                self.assertEqual(segments[0], {"start": .2, "end": 2, "text": "Real words", "words": [
                    {"start": .2, "end": .8, "text": " Real"}, {"start": .8, "end": 2, "text": " words"},
                ]})
                for word, _ in get_result._text_units(segments[:1], require_words=True):
                    self.assertIs(type(word["start"]), float)
                    self.assertIs(type(word["end"]), float)
                self.assertEqual(len(segments), 3)
                self.assertEqual([call.args[0][1][1] for call in connection.send.call_args_list if call.args[0][0] == "progress"], [50, 99])

    def test_whisper_batch_iteration_failure_is_safe(self):
        def fail():
            yield types.SimpleNamespace(start=0, end=1, text="First batch")
            raise RuntimeError("private inference detail")
        library = Mock()
        library.BatchedInferencePipeline.return_value.transcribe.return_value = (
            fail(), types.SimpleNamespace(duration=60))
        with patch.dict("sys.modules", {"faster_whisper": library}), \
                patch("videomind.transcription.transcription_resources",
                      return_value={"batch_size": 8, "cpu_threads": 8}), self.assertRaises(AppError) as caught:
            transcription._whisper_worker("audio.m4a", {}, Mock())
        self.assertEqual(caught.exception.code, "TRANSCRIPTION_FAILED")
        self.assertNotIn("private inference detail", str(caught.exception))

    def test_video_markdown_keeps_unicode_and_special_symbols(self):
        result = get_result.get_result("https://example.com/v",
            {"title": "中文 日本語 🌏", "description": "引号 ' 和符号 & < >"}, {},
            [{"start": 1, "end": 2, "text": "你好 / Hello / こんにちは 🎬"}])
        markdown = result["content"]
        self.assertEqual(result["properties"]["title"], "中文 日本語 🌏")
        self.assertEqual(result["properties"]["description"], "引号 ' 和符号 & < >")
        self.assertIn("你好 / Hello / こんにちは 🎬", markdown)
        self.assertIn("[00:00:01]", markdown)

    def test_whisper_model_failure_is_safe(self):
        library = Mock()
        library.WhisperModel.side_effect = RuntimeError("secret download error")
        with patch.dict("sys.modules", {"faster_whisper": library}), \
                patch("videomind.transcription.transcription_resources",
                      return_value={"batch_size": 8, "cpu_threads": 8}):
            with self.assertRaises(AppError) as caught:
                transcription._whisper_worker("audio.mp3", {}, Mock())
        self.assertEqual(caught.exception.code, "WHISPER_MODEL_FAILED")
        self.assertNotIn("secret", str(caught.exception))

    def download_from_hook(self, root, *paths, warning=None):
        with patch("videomind.download_network.GuardedYoutubeDL") as factory:
            def extract(url, download):
                if warning:
                    factory.call_args.args[0]["logger"].warning(warning)
                for path in paths:
                    factory.call_args.args[0]["post_hooks"][0](str(path))
                return {"title": "Downloaded"}
            factory.return_value.__enter__.return_value.extract_info.side_effect = extract
            result = downloader._download_worker("https://example.com/v", root, {}, Mock())
        return result, factory.call_args.args[0]

    def test_download_uses_final_hook_path_without_transcoding(self):
        with tempfile.TemporaryDirectory(prefix="Media café ") as directory:
            root = Path(directory).resolve()
            audio = root / "completed.wav"
            write_pcm(audio)
            result, options = self.download_from_hook(root, audio, warning="HTTP Error 429: Too Many Requests")
        self.assertEqual(result["audio"], str(audio))
        self.assertEqual(result["metadata"]["title"], "Downloaded")
        self.assertEqual(options["format"], "bestaudio/best")
        self.assertEqual(Path(options["outtmpl"]), root / "audio.%(ext)s")
        self.assertNotIn("postprocessors", options)

    def test_download_progress_uses_exact_byte_counts_until_validation(self):
        with tempfile.TemporaryDirectory() as directory, patch("videomind.download_network.GuardedYoutubeDL") as factory:
            root = Path(directory).resolve()
            audio = root / "audio.wav"
            write_pcm(audio)
            connection = Mock()

            def extract(url, download):
                options = factory.call_args.args[0]
                hook = options["progress_hooks"][0]
                hook({"status": "downloading", "downloaded_bytes": 20, "total_bytes_estimate": 100})
                hook({"status": "downloading", "downloaded_bytes": 42, "total_bytes": 100})
                hook({"status": "downloading", "downloaded_bytes": 80, "total_bytes_estimate": 120})
                hook({"status": "downloading", "downloaded_bytes": 100, "total_bytes": 100})
                hook({"status": "finished", "downloaded_bytes": 100, "total_bytes": 100})
                options["post_hooks"][0](str(audio))
                return {}

            factory.return_value.__enter__.return_value.extract_info.side_effect = extract
            downloader._download_worker("https://example.com/v", root, {}, connection)
            self.assertEqual([call.args[0][1][1] for call in connection.send.call_args_list if call.args[0][0] == "progress"], [42, None, 99, None])

    def test_download_rejects_incomplete_and_unreadable_media(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            partial = root / "audio.webm.part"
            write_pcm(partial)
            invalid = root / "audio.webm"
            invalid.write_bytes(b"invalid media")
            for paths, code in (((), "VIDEO_DOWNLOAD_INCOMPLETE"), ((partial,), "VIDEO_DOWNLOAD_INCOMPLETE"),
                                ((invalid,), "VIDEO_FORMAT_UNAVAILABLE")):
                with self.subTest(paths=paths), self.assertRaises(AppError) as caught:
                    self.download_from_hook(root, *paths)
                self.assertEqual(caught.exception.code, code)

    def test_download_failure_keeps_redacted_diagnostics(self):
        failure = (
            "Sign in to confirm you're not a bot. https://private.example/video?token=url-secret\n"
            "Cookie: SID=first-cookie-secret; HSID=second-cookie-secret\n"
            "Proxy-Authorization: Basic basic-auth-secret\n"
            "{'Cookie': 'SID=repr-short-secret; HSID=repr-long-secret'}\n"
            "socks5://proxy-user-secret:proxy'password-secret@proxy.example"
        )
        with tempfile.TemporaryDirectory() as directory, \
                patch("videomind.download_network.GuardedYoutubeDL") as factory, \
                self.assertLogs("videomind.transcription", level="ERROR") as logs:
            factory.return_value.__enter__.return_value.extract_info.side_effect = RuntimeError(failure)
            with self.assertRaises(AppError) as caught:
                downloader._download_worker("https://example.com/video", directory, {}, Mock())
        self.assertEqual(caught.exception.code, "VIDEO_BOT_VERIFICATION_REQUIRED")
        self.assertIn("not a bot", logs.output[0])
        for output in (str(caught.exception.to_dict()), logs.output[0], str(caught.exception.__cause__)):
            self.assertNotIn("-secret", output)
            self.assertNotIn("private.example", output)
            self.assertNotIn("proxy.example", output)


class SpawnTests(unittest.TestCase):
    def test_worker_signatures_put_ipc_connection_after_worker_arguments(self):
        self.assertEqual(list(inspect.signature(downloader._download_worker).parameters),
                         ["url", "directory", "service_config", "connection"])
        self.assertEqual(list(inspect.signature(transcription._whisper_worker).parameters),
                         ["audio", "config", "connection"])

    def test_real_spawn_worker_result(self):
        progress = Mock()
        result = workflow._run_child(success_worker, (), threading.Event(), progress, timeout=15)
        self.assertEqual(result["text"], "A real spawned worker.")
        progress.assert_called_once()

    def test_real_spawn_preserves_safe_worker_error(self):
        with self.assertLogs("videomind.transcription", level="ERROR") as logs:
            with self.assertRaises(AppError) as caught:
                workflow._run_child(failed_worker, (), threading.Event(), timeout=15)
        self.assertEqual(caught.exception.to_dict(), {
            "code": "VIDEO_FORMAT_UNAVAILABLE", "message": "The video has no audio stream.", "retryable": True,
        })
        self.assertIn("stage=failed_worker", logs.output[0])
        self.assertIn("exception_type=RuntimeError", logs.output[0])
        self.assertIn("[URL REDACTED]", logs.output[0])
        self.assertNotIn("secret", logs.output[0])

    def test_real_spawn_classifies_unexpected_non_download_failure_as_processing(self):
        for message in ("HTTP Error 404 from diarization worker", "Model unavailable", "HTTP Error 429"):
            with self.subTest(message=message), self.assertRaises(AppError) as caught:
                workflow._run_child(unexpected_worker_failure, (message,), threading.Event(), timeout=15)
            self.assertEqual(caught.exception.code, "PROCESSING_FAILED")

    def test_real_spawn_cancellation_reaps_child(self):
        event = threading.Event()
        before = {child.pid for child in multiprocessing.active_children()}
        def progress(*args):
            event.set()
        started = time.monotonic()
        with self.assertRaises(AppError) as caught:
            workflow._run_child(wait_worker, (), event, progress, timeout=15)
        self.assertEqual(caught.exception.code, "CANCELLED")
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual({child.pid for child in multiprocessing.active_children()}, before)

    @unittest.skipUnless(os.name == "nt", "Windows job-object descendant behavior")
    def test_cancellation_terminates_ffmpeg_like_descendant(self):
        import win32api
        import win32con
        import win32event
        event = threading.Event()
        handles = []
        def progress(state, value, message):
            handles.append(win32api.OpenProcess(win32con.SYNCHRONIZE, False, int(message)))
            event.set()
        try:
            with self.assertRaises(AppError) as caught:
                workflow._run_child(descendant_worker, (), event, progress, timeout=15)
            self.assertEqual(caught.exception.code, "CANCELLED")
            self.assertEqual(win32event.WaitForSingleObject(handles[0], 0), win32event.WAIT_OBJECT_0)
        finally:
            for handle in handles:
                handle.Close()


if __name__ == "__main__":
    unittest.main()
