"""Persistence, URL identity, history, and completion commit regressions."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import multiprocessing
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from videomind.completed_store import CompletedMarkdownStore, canonical_url
from videomind.api import Application
from videomind.clip_text import render_transcript
from videomind.errors import AppError
from videomind.get_result import get_result
from videomind.jobs import JobManager


def _save_from_process(path, index):
    CompletedMarkdownStore(path).store_task_result(
        f"https://example.com/process/{index}", f"process-{index}",
        {"title": f"Process {index}", "markdown": f"# Process {index}"})


class CanonicalUrlTests(unittest.TestCase):
    def test_youtube_url_variants_map_to_one_video_without_merging_different_ids(self):
        urls = (
            "https://youtube.com/watch?v=abc123DEF_0&feature=share",
            "https://www.youtube.com/watch?v=abc123DEF_0",
            "https://m.youtube.com/watch?v=abc123DEF_0&t=4s",
            "https://youtu.be/abc123DEF_0?si=share",
            "https://www.youtube.com/shorts/abc123DEF_0",
            "https://youtube.com/live/abc123DEF_0",
            "https://youtube.com/embed/abc123DEF_0",
        )
        self.assertEqual({canonical_url(url) for url in urls}, {"https://www.youtube.com/watch?v=abc123DEF_0"})
        self.assertNotEqual(canonical_url(urls[0]), canonical_url("https://youtu.be/another456ID"))

    def test_generic_query_parameters_are_preserved_and_fragment_is_dropped(self):
        self.assertEqual(canonical_url("HTTPS://WWW.Example.com:443/video?id=a&track=2#captions"),
                         "https://www.example.com/video?id=a&track=2")
        self.assertNotEqual(canonical_url("https://example.com/video?id=a&utm_source=x"),
                            canonical_url("https://example.com/video?id=a"))
        self.assertEqual(canonical_url("http://example.com:80/video?b=2&a=1"),
                         "http://example.com/video?b=2&a=1")


class CompletedMarkdownStoreTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = Path(self.folder.name)
        self.path = self.root / "completed_markdown.json"
        self.store = CompletedMarkdownStore(self.path)
        self.url = "https://youtu.be/abc123DEF_0"

    def tearDown(self):
        self.folder.cleanup()

    def seed(self, url=None, task_id="task-1", markdown="# 测试\n\n東京 English"):
        self.store.store_task_result(url or self.url, task_id, {"title": "视频 🎞", "markdown": markdown})

    def test_editor_revision_and_late_creation_never_replace_saved_text(self):
        self.seed()
        version = self.store.get_markdown(self.url)["cache_version"]
        alias = canonical_url(self.url)
        first = self.store.update_result(alias, {"content": "one"}, version, editor="window-A", sequence=1)
        second = self.store.update_result(self.url, {"content": "two"}, version, editor="window-A", sequence=2)
        self.assertNotEqual(first["cache_version"], second["cache_version"])
        replay = self.store.update_result(alias, {"content": "two"}, version, editor="window-A", sequence=2)
        self.assertEqual(replay["cache_version"], second["cache_version"])
        with self.assertRaises(AppError):
            self.store.update_result(alias, {"content": "changed"}, version, editor="window-A", sequence=2)
        self.store.update_result(alias, {"properties": {"title": "B"}}, version, editor="window-B", sequence=1)
        for action in (
                lambda: self.store.update_result(alias, {"content": "late"}, version, editor="window-B", sequence=2),
                lambda: self.store.update_result(alias, {"content": "older"}, version, editor="window-A", sequence=1),
                lambda: self.store.update_markdown(alias, "unguarded"),
                lambda: self.store.store_task_result(alias, "late", {"markdown": "late"})):
            with self.assertRaises(AppError) as caught:
                action()
            self.assertEqual(caught.exception.code, "VIDEO_CACHE_CHANGED")
        app = Application({"whisper": {}}, cache_store=self.store)
        for command in ("START_TRANSCRIPTION", "START_SUBTITLE_PROCESSING"):
            payload = {"url": alias}
            if command == "START_SUBTITLE_PROCESSING":
                payload["original_subtitles"] = [{"text": "late", "start": 0, "end": 2}]
            result = app.handle({"type": command, "id": "late", "payload": payload})
            self.assertEqual(result["error"]["code"], "VIDEO_CACHE_CHANGED")
        self.assertIsNone(app.jobs.status())
        self.assertEqual(self.store.get_markdown(alias)["markdown"], "two")
        self.assertEqual(self.store.get_markdown(alias)["title"], "B")

    def test_initial_launch_and_timer_failure_release_slot(self):
        for waiting in (False, True):
            jobs = JobManager()
            with patch("threading.Thread.start", side_effect=RuntimeError()), self.assertRaises(AppError):
                jobs.start("transcription", lambda *_: {}, self.url, wait_for_source=waiting)
            self.assertEqual(jobs.status()["state"], "FAILED")
            self.assertIsNone(jobs._source_timer)
            self.assertIsNone(jobs._waiting)
            self.assertTrue(jobs.start("transcription", lambda *_: {}, self.url))

    def test_history_checks_only_visible_saved_paths(self):
        for i in range(6):
            self.store.record_local_file(self.url + str(i), "Clip", str(self.root / str(i)))
        with patch.object(Path, "is_file", return_value=False) as probe:
            page = self.store.list_history(query="clip", limit=2, offset=2)
        self.assertEqual(page["total"], 6)
        self.assertEqual(probe.call_count, 2)

    def test_legacy_save_failure_and_metadata_retry(self):
        self.seed()
        before = self.path.read_bytes()
        app = Application({"storage": {"original_dir": str(self.root / "missing")}}, cache_store=self.store)
        request = {"id": "export", "type": "SAVE_ORIGINAL", "payload": {
            "source_url": self.url, "title": "Clip", "markdown": "# Draft"}}
        self.assertEqual(app.handle(request)["error"]["code"], "OUTPUT_DIRECTORY_INVALID")
        self.assertEqual(self.path.read_bytes(), before)
        app.config["storage"]["original_dir"] = str(self.root)
        existing = self.root / "Clip.md"
        existing.write_text("original")
        with patch.object(self.store, "_write_unlocked", side_effect=OSError("full")):
            response = app.handle(request)
        self.assertEqual(response["error"]["code"], "EXPORT_METADATA_FAILED")
        self.assertEqual(self.path.read_bytes(), before)
        saved = Path(response["data"]["path"])
        self.assertEqual(saved.read_text(), "# Draft")
        self.assertEqual(app.handle(request)["data"]["path"], str(saved))
        self.assertEqual(len(list(self.root.glob("*.md"))), 2)
        self.assertEqual(existing.read_text(), "original")
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], "# Draft")

    def test_task_result_is_utf8_atomic_and_survives_new_store_instance(self):
        self.seed()
        raw = self.path.read_bytes()
        self.assertNotIn(b"\\u", raw)
        data = json.loads(raw.decode("utf-8"))
        self.assertEqual(data["version"], 1)
        self.assertEqual(len(data["entries"]), 1)
        entry = CompletedMarkdownStore(self.path).get_markdown("https://m.youtube.com/watch?v=abc123DEF_0")
        self.assertEqual(entry["markdown"], "# 测试\n\n東京 English")
        self.assertEqual(entry["title"], "视频 🎞")
        self.assertEqual(entry["source"], "cache")
        self.assertEqual(list(self.root.glob("*.tmp")), [])

    def test_concurrent_urls_do_not_overwrite_each_other(self):
        stores = [CompletedMarkdownStore(self.path), CompletedMarkdownStore(self.path)]
        urls = [f"https://example.com/video/{index}?resource={index}" for index in range(36)]

        def save(index):
            stores[index % len(stores)].store_task_result(urls[index], f"task-{index}",
                                                          {"title": f"Video {index}", "markdown": f"# {index}"})

        with ThreadPoolExecutor(max_workers=12) as pool:
            list(pool.map(save, range(len(urls))))
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(len(data["entries"]), len(urls))
        self.assertEqual(len(data["history"]), len(urls))
        for index, url in enumerate(urls):
            self.assertEqual(self.store.get_markdown(url)["markdown"], f"# {index}")

    def test_separate_process_writes_do_not_overwrite_each_other(self):
        context = multiprocessing.get_context("spawn")
        processes = [context.Process(target=_save_from_process, args=(str(self.path), index)) for index in range(8)]
        for process in processes:
            process.start()
        for process in processes:
            process.join(10)
        # Join every worker before asserting so a failure cannot race tempdir
        # cleanup while another process still owns the cache or lock files.
        for process in processes:
            self.assertFalse(process.is_alive(), "Concurrent cache writer did not exit.")
        for process in processes:
            self.assertEqual(process.exitcode, 0)
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(len(data["entries"]), len(processes))
        self.assertEqual(len(data["history"]), len(processes))

    def test_delete_cache_keeps_history_and_downloaded_file_reopens_without_cache(self):
        self.seed()
        saved = self.root / "Downloaded Markdown.md"
        saved.write_text("# Downloaded 東京", encoding="utf-8")
        self.assertTrue(self.store.delete_markdown(self.url, str(saved.resolve())))
        self.assertIsNone(self.store.get_markdown("https://youtube.com/watch?v=abc123DEF_0"))
        restored = self.store.get_history_markdown("https://www.youtube.com/watch?v=abc123DEF_0&list=playlist")
        self.assertEqual(restored["markdown"], "# Downloaded 東京")
        self.assertEqual(restored["source"], "file")
        rows = self.store.list_history()
        self.assertEqual(rows["total"], 1)
        self.assertFalse(rows["items"][0]["markdown_available"])
        self.assertTrue(rows["items"][0]["file_available"])

    def test_history_deletion_does_not_delete_a_local_markdown_file(self):
        self.seed()
        saved = self.root / "saved.md"
        saved.write_text("Keep me", encoding="utf-8")
        self.store.record_local_file(self.url, "Video", str(saved.resolve()))
        self.assertTrue(self.store.delete_history(self.url, delete_cache=True))
        self.assertIsNone(self.store.get_markdown(self.url))
        self.assertTrue(saved.is_file())
        self.assertEqual(self.store.list_history()["total"], 0)

    def test_history_query_pagination_and_clear_preserve_cache_by_default(self):
        for index in range(4):
            self.store.store_task_result(f"https://example.com/video/{index}", f"task-{index}",
                                         {"title": f"Bird {index}", "markdown": f"# {index}"})
        page = self.store.list_history(query="BIRD", limit=2, offset=1)
        self.assertEqual((page["total"], page["limit"], page["offset"]), (4, 2, 1))
        self.assertEqual(len(page["items"]), 2)
        self.assertEqual(self.store.clear_history(), 4)
        self.assertEqual(self.store.list_history()["total"], 0)
        self.assertIsNotNone(self.store.get_markdown("https://example.com/video/0"))

    def test_edit_updates_only_existing_cache_or_history(self):
        with self.assertRaises(AppError) as caught:
            self.store.update_markdown(self.url, "# arbitrary")
        self.assertEqual(caught.exception.code, "MARKDOWN_NOT_FOUND")
        self.seed()
        edited = "# 改过的标题\n\n[00:00:03] 修改后的字幕"
        self.store.update_markdown("https://www.youtube.com/watch?v=abc123DEF_0", edited, "改过的标题")
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], edited)
        self.assertEqual(self.store.list_history()["items"][0]["title"], "改过的标题")

    def test_structured_patch_is_atomic_and_keeps_the_original_cache_identity(self):
        original = get_result(self.url, {"title": '视频: "青"', "description": "Long:\r\n日本語\n🎬"}, {},
                              [{"start": 0, "end": 1, "text": "Original words."}])
        original["properties"]["created"] = "2024-02-29"
        self.store.store_task_result(self.url, "task-1", {"result": original})
        alias = "https://www.youtube.com/watch?v=abc123DEF_0"
        version = self.store.get_markdown(alias)["cache_version"]
        updates = [{"properties": {"source": "https://Edited.example/a#b"}},
                   {"properties": {"title": ""}}, {"content": 'Edited body: "新"\n\n[unknown]'}]

        def edit(change):
            CompletedMarkdownStore(self.path).update_result(alias, change, version)

        with ThreadPoolExecutor(max_workers=3) as executor:
            list(executor.map(edit, updates))
        persisted = CompletedMarkdownStore(self.path).get_markdown(self.url, structured=True)["result"]
        self.assertEqual(persisted, {"properties": original["properties"] | {"source": "https://Edited.example/a#b", "title": ""},
                                     "content": 'Edited body: "新"\n\n[unknown]'})
        self.assertIsNone(self.store.get_markdown(persisted["properties"]["source"], structured=True))
        entry = json.loads(self.path.read_bytes())["entries"][canonical_url(self.url)]
        self.assertEqual(entry["result"], persisted)
        self.assertNotIn("markdown", entry)
        self.assertNotIn("title", entry)
        self.assertEqual(self.store.list_history()["items"][0]["title"], "")
        before = self.path.read_bytes()
        for bad in ({"properties": {"author": [], "source": "https://example.com/"}}, {"properties": {"type": "video"}},
                    {"properties": {"title": "\ud800"}}, {"content": False}, {"title": "wrong level"}):
            with self.subTest(bad=bad), self.assertRaises(AppError) as caught:
                self.store.update_result(alias, bad)
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")
            self.assertEqual(self.path.read_bytes(), before)
        app = Application({}, cache_store=self.store)
        empty = {"properties": dict.fromkeys(original["properties"], ""), "content": ""}
        version = self.store.get_markdown(alias)["cache_version"]
        response = app.handle({"id": "edit", "type": "UPDATE_CACHED_RESULT", "payload": {
            "url": alias, "cache_version": version, "patch": empty,
        }})
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual(self.store.get_markdown(self.url, structured=True)["result"], empty)

    def test_legacy_cache_is_read_losslessly_and_migrates_only_when_edited(self):
        original = '---\n"review status": "Edited: 👋"\n---\n\n# My title\n\nEdited body.\r\n'
        recorded = self.root / "Obsidian download.md"
        recorded.write_text("External note", encoding="utf-8")
        key = canonical_url(self.url)
        entry = {"url": self.url, "title": "Custom title", "task_id": "legacy", "markdown": original,
                 "completed_at": "2024-02-29T17:00:00Z", "IsDiarization": False}
        self.path.write_text(json.dumps({"version": 1, "entries": {key: entry}, "history": {
            key: {"title": "Custom title", "local_path": str(recorded)},
        }}), encoding="utf-8")
        before = self.path.read_bytes()
        structured = self.store.get_markdown(self.url, structured=True)
        self.assertTrue(structured["legacy_content"])
        self.assertEqual(structured["result"]["properties"]["created"], "2024-02-29")
        self.assertEqual(structured["result"]["content"], original)
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], original)
        self.assertEqual(self.path.read_bytes(), before)
        self.store.update_result(self.url, {"properties": {"title": "Updated title"}})
        entry = json.loads(self.path.read_bytes())["entries"][key]
        self.assertNotIn("markdown", entry)
        self.assertEqual(entry["result"]["content"], original)
        self.assertEqual(entry["result"]["properties"]["title"], "Updated title")
        self.assertEqual(self.store.get_history_markdown(self.url)["markdown"], original)
        self.store.delete_markdown(self.url)
        self.assertIsNone(self.store.get_markdown(self.url, structured=True))
        with self.assertRaises(AppError) as missing:
            self.store.update_result(self.url, {"content": "Update"})
        self.assertEqual(missing.exception.code, "MARKDOWN_NOT_FOUND")
        self.assertEqual(recorded.read_text(encoding="utf-8"), "External note")

    def test_native_projections_each_fit_large_results_without_duplicating_content(self):
        result = get_result(self.url, {}, {}, [])
        result["content"] = "x" * 600_000
        self.store.store_task_result(self.url, "task-1", {"result": result})
        app = Application({}, cache_store=self.store)
        for structured in (True, False):
            response = app.handle({"id": "cache", "type": "GET_CACHED_MARKDOWN", "payload": {
                "url": self.url, "structured": structured,
            }})
            self.assertEqual(response["status"], "ok", response)
            entry = response["data"]["entry"]
            self.assertEqual("result" in entry, structured)
            self.assertEqual("markdown" in entry, not structured)
            self.assertEqual(entry["result"]["content"] if structured else entry["markdown"], result["content"])

    def test_history_title_summary_stays_small_without_shortening_the_result(self):
        app = Application({}, cache_store=self.store)
        title = "🎬" * 120_000
        for url in (self.url, "https://example.com/other-video"):
            self.store.store_task_result(url, "task", {"result": get_result(url, {}, {}, [])})
            self.store.update_result(url, {"properties": {"title": title}})
            self.assertEqual(self.store.get_markdown(url, structured=True)["result"]["properties"]["title"], title)
        response = app.handle({"id": "history", "type": "GET_HISTORY"})
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual([item["title"] for item in response["data"]["items"]], [title[:1000], title[:1000]])

    def test_replacement_preserves_current_properties_and_checks_combined_size(self):
        original = get_result(self.url, {"title": "Old title", "description": "Original note"}, {}, [])
        self.store.store_task_result(self.url, "task-1", {"result": original})
        version = self.store.get_markdown(self.url)["cache_version"]
        properties = {"title": "Edited title", "source": "", "created": "x" * 300_000, "description": "保留\n全文"}
        self.store.update_result(self.url, {"properties": properties})
        version = self.store.get_markdown(self.url)["cache_version"]
        before = self.path.read_bytes()
        replacement = get_result(self.url, {"title": "Fresh page title", "description": "x" * 200_000}, {}, [])
        replacement["content"] = "x" * 750_000
        with self.assertRaises(AppError) as oversized:
            self.store.store_task_result(self.url, "task-2", {"result": replacement, "replace_cache_version": version})
        self.assertEqual(oversized.exception.code, "MARKDOWN_PERSISTENCE_FAILED")
        self.assertEqual(self.path.read_bytes(), before)
        properties["created"] = "2024-02-29"
        self.store.update_result(self.url, {"properties": {"created": properties["created"]}}, version)
        version = self.store.get_markdown(self.url)["cache_version"]
        stored = self.store.store_task_result(self.url, "task-2", {"result": replacement, "replace_cache_version": version})
        self.assertEqual(stored, {"properties": original["properties"] | properties, "content": replacement["content"]})
        self.assertEqual(self.store.get_markdown(self.url, structured=True)["result"], stored)

    def test_replacement_preserves_content_edited_while_the_worker_runs(self):
        self.store.store_task_result(self.url, "task-1", {"result": get_result(self.url, {}, {}, [])})
        version = self.store.get_markdown(self.url)["cache_version"]
        entered, release = threading.Event(), threading.Event()

        def transcriber(url, *_args, **_kwargs):
            entered.set()
            self.assertTrue(release.wait(3))
            return {"result": get_result(url, {}, {}, [{"start": 0, "end": 1, "text": "Fresh transcript."}]),
                    "IsDiarization": True}

        app = Application({"IsDiarization": True, "whisper": {}}, transcriber=transcriber, cache_store=self.store)
        response = app.handle({"id": "start", "type": "START_TRANSCRIPTION", "payload": {
            "url": self.url, "replace_cache_version": version,
        }})
        self.assertEqual(response["status"], "accepted", response)
        try:
            self.assertTrue(entered.wait(3))
            self.store.update_result(self.url, {"content": "Edited while running."}, version)
        finally:
            release.set()
        deadline = time.monotonic() + 3
        task = app.jobs.status(response["data"]["task_id"])
        while task["state"] not in {"COMPLETED", "FAILED", "CANCELLED"} and time.monotonic() < deadline:
            time.sleep(0.005)
            task = app.jobs.status(task["task_id"])
        self.assertEqual(task["state"], "FAILED", task)
        self.assertEqual(task["error"]["code"], "VIDEO_CACHE_CHANGED")
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], "Edited while running.")
        self.assertNotEqual(self.store.get_markdown(self.url)["cache_version"], version)

    def test_atomic_replace_failure_preserves_previous_cache(self):
        self.seed(markdown="# previous")
        old_bytes = self.path.read_bytes()
        with patch("videomind.completed_store.os.replace", side_effect=OSError("disk full")):
            with self.assertRaises(AppError) as caught:
                self.store.store_task_result("https://example.com/new", "task-2", {"title": "New", "markdown": "# new"})
        self.assertEqual(caught.exception.code, "MARKDOWN_PERSISTENCE_FAILED")
        self.assertEqual(self.path.read_bytes(), old_bytes)
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], "# previous")
        self.assertEqual(list(self.root.glob("*.tmp")), [])

    def test_cache_capacity_is_checked_before_replace_and_oversized_history_can_be_archived(self):
        self.seed(markdown="# Earlier 😀")
        before = self.path.read_bytes()
        with patch("videomind.completed_store.MAX_STORE_BYTES", len(before)):
            self.assertEqual(self.store.get_markdown(self.url)["markdown"], "# Earlier 😀")
            with self.assertRaises(AppError) as full:
                self.store.store_task_result("https://example.com/new", "new", {"title": "New", "markdown": "# New"})
            self.assertEqual(full.exception.code, "MARKDOWN_STORE_FULL")
            self.assertEqual(self.path.read_bytes(), before)
            self.assertEqual(list(self.root.glob("*.tmp")), [])
        with patch("videomind.completed_store.MAX_STORE_BYTES", len(before) - 1):
            with self.assertRaises(AppError) as oversized:
                self.store.list_history()
            self.assertEqual(oversized.exception.code, "MARKDOWN_STORE_OVERSIZED")
            archive = self.store.archive_oversized()
            self.assertEqual(archive.read_bytes(), before)
            self.assertFalse(self.path.exists())
            self.assertEqual(self.store.list_history()["items"], [])

    def test_transient_replace_permission_error_is_retried(self):
        real_replace = os.replace
        attempts = []

        def flaky_replace(source, destination):
            attempts.append(1)
            if len(attempts) < 3:
                raise PermissionError("transient Windows sharing violation")
            return real_replace(source, destination)

        with patch("videomind.completed_store.os.replace", side_effect=flaky_replace):
            self.seed(markdown="# retried")
        self.assertEqual(len(attempts), 3)
        self.assertEqual(self.store.get_markdown(self.url)["markdown"], "# retried")

    def test_large_history_file_is_not_read_into_native_response(self):
        self.seed()
        huge = self.root / "huge.md"
        huge.write_bytes(b"x" * 850_001)
        self.store.record_local_file(self.url, "Video", str(huge.resolve()))
        self.store.delete_markdown(self.url)
        with self.assertRaises(AppError) as caught:
            self.store.get_history_markdown(self.url)
        self.assertEqual(caught.exception.code, "HISTORY_FILE_TOO_LARGE")

    def test_api_commands_cover_cache_edit_download_history_and_safe_file_restore(self):
        config = {"version": 1, "language": "en", "storage": {"original_dir": str(self.root)},
                  "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}}
        app = Application(config, cache_store=self.store)

        def call(command, payload=None):
            response = app.handle({"id": command, "type": command, "payload": payload or {}})
            self.assertEqual(response["status"], "ok", response)
            return response["data"]

        self.seed()
        hit = call("GET_CACHED_MARKDOWN", {"url": "https://m.youtube.com/watch?v=abc123DEF_0"})["entry"]
        self.assertEqual(hit["markdown"], "# 测试\n\n東京 English")
        edited = "# Edited\n\n[00:00:02] 新しい字幕"
        call("UPDATE_CACHED_MARKDOWN", {"url": self.url, "markdown": edited, "title": "Edited"})
        self.assertEqual(call("GET_HISTORY_MARKDOWN", {"url": self.url})["entry"]["markdown"], edited)
        downloaded = self.root / "download.md"
        downloaded.write_text(edited, encoding="utf-8")
        call("DELETE_CACHED_MARKDOWN", {"url": self.url, "local_path": str(downloaded.resolve())})
        history_entry = call("GET_HISTORY_MARKDOWN", {"url": self.url})["entry"]
        self.assertEqual(history_entry["source"], "file")
        self.assertEqual(history_entry["markdown"], edited)
        rows = call("GET_HISTORY", {"query": "edited", "limit": 10, "offset": 0})
        self.assertEqual((rows["total"], rows["items"][0]["title"]), (1, "Edited"))
        call("DELETE_HISTORY", {"url": self.url, "delete_cache": True})
        self.assertTrue(downloaded.is_file())
        self.assertEqual(call("GET_HISTORY", {})["total"], 0)

    def test_cache_response_preserves_saved_markdown_and_exposes_latest_failure(self):
        config = {"version": 1, "language": "en", "storage": {"original_dir": str(self.root)},
                  "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}}
        app = Application(config, cache_store=self.store)
        self.seed(task_id="completed-before-popup-closed", markdown="# Persisted success")
        task_id = app.jobs.start("transcription", lambda *_: (_ for _ in ()).throw(
            AppError("VIDEO_DOWNLOAD_FAILED", "Download failed.")), source_url=self.url)
        deadline = time.monotonic() + 2
        task = app.jobs.status(task_id)
        while task["state"] not in {"COMPLETED", "FAILED", "CANCELLED"} and time.monotonic() < deadline:
            time.sleep(0.005)
            task = app.jobs.status(task_id)
        self.assertEqual(task["state"], "FAILED")
        response = app.handle({"id": "cached", "type": "GET_CACHED_MARKDOWN", "payload": {"url": self.url}})
        self.assertEqual(response["status"], "ok")
        self.assertEqual(response["data"]["entry"]["markdown"], "# Persisted success")
        self.assertEqual(response["data"]["entry"]["task_id"], "completed-before-popup-closed")
        self.assertEqual(response["data"]["current_task_id"], task_id)
        self.assertEqual(response["data"]["source_task"]["state"], "FAILED")

    def test_remove_generated_speakers_preserves_clipping_and_edits(self):
        transcript, markers = render_transcript([
            {"start": 1.25, "text": "They said Speaker2: hello.\n[00:00:02] Quoted line.————Speaker1&Speaker2", "speaker": ["speaker1", "speaker2"]},
            {"start": 3, "text": "Other words.", "speaker": ["unknown"]},
        ])
        result = get_result(self.url, {"title": "Sample", "description": "Speaker1: My clipping. 🎬"}, {}, [])
        result["content"] = transcript
        self.store.store_task_result(self.url, "original", {"result": result, "IsDiarization": True, "speaker_markers": markers})
        app = Application({"IsDiarization": False}, cache_store=self.store)

        def call(command, **payload):
            return app.handle({"id": command, "type": command, "payload": {"url": self.url, **payload}})

        cached = call("GET_CACHED_MARKDOWN")["data"]
        entry = cached["entry"]
        self.assertFalse(cached["IsDiarization"])
        self.assertIs(entry["IsDiarization"], True)
        self.assertNotIn("speaker_markers", entry)
        version = entry["cache_version"]
        edited = "Speaker1: My edited clipping. 🎬\n\n" + entry["markdown"] + "\nMy note.————Speaker2"
        call("UPDATE_CACHED_RESULT", patch={"content": edited}, cache_version=version)
        self.assertEqual(call("REMOVE_CACHED_SPEAKERS", cache_version=version)["error"]["code"], "VIDEO_CACHE_CHANGED")
        converted = call("REMOVE_CACHED_SPEAKERS", cache_version=self.store.get_markdown(self.url)["cache_version"])["data"]["entry"]
        expected = edited.replace("[00:00:01] [Speaker1&Speaker2] ", "[00:00:01] ")
        expected = expected.replace("[00:00:03] [unknown] Other words.\n", "[00:00:03] Other words.\n")
        self.assertNotEqual(expected, edited)
        self.assertEqual(converted["markdown"], expected)
        self.assertIs(converted["IsDiarization"], False)
        structured = self.store.get_markdown(self.url, structured=True)
        self.assertEqual(structured["result"]["properties"], result["properties"])
        self.assertIsNone(app.jobs.status())
        self.assertEqual(call("UPDATE_CACHED_MARKDOWN", markdown=edited, cache_version=version)["error"]["code"],
                         "VIDEO_CACHE_CHANGED")
        self.assertEqual(CompletedMarkdownStore(self.path).get_markdown(self.url), converted)

    def test_remove_ambiguous_speakers_preserves_edited_text_and_flag(self):
        transcript, markers = render_transcript([
            {"start": 0, "text": "Words.", "speaker": ["speaker1"]},
        ])
        result = get_result(self.url, {"title": "Sample"}, {}, [])
        result["content"] = transcript
        self.store.store_task_result(self.url, "original", {"result": result, "IsDiarization": True, "speaker_markers": markers})
        version = self.store.get_markdown(self.url)["cache_version"]
        self.store.update_markdown(self.url, transcript.replace("Words.", "Edited words."))
        version = self.store.get_markdown(self.url)["cache_version"]
        before = self.path.read_bytes()
        with self.assertRaises(AppError) as caught:
            self.store.remove_speakers(self.url, version)
        self.assertEqual(caught.exception.code, "SPEAKER_MARKERS_UNVERIFIABLE")
        self.assertEqual(self.path.read_bytes(), before)

    def test_reprocess_keeps_edits_until_success_and_uses_start_setting(self):
        self.seed(markdown="# Generated")
        self.store.update_markdown(self.url, "# Edited original")
        old_entry = self.store.get_markdown(self.url)
        config = {"IsDiarization": True, "whisper": {}}
        release = threading.Event()

        def transcriber(_url, metadata, _config, _progress, _cancel, *, is_diarization, **_options):
            if not release.wait(3):
                raise AssertionError("Test did not release the worker")
            if metadata["outcome"] == "FAILED":
                raise AppError("DIARIZATION_FAILED", "Test failure.")
            self.assertIs(is_diarization, True)
            return {"title": "New", "markdown": "# Replacement", "IsDiarization": not is_diarization}

        app = Application(config, transcriber=transcriber, cache_store=self.store)

        def call(command, **payload):
            return app.handle({"id": command, "type": command, "payload": payload})

        for outcome in ("FAILED", "CANCELLED", "COMPLETED"):
            with self.subTest(outcome=outcome):
                config["IsDiarization"] = True
                release.clear()
                response = call("START_TRANSCRIPTION", url=self.url, metadata={"outcome": outcome},
                                replace_cache_version=old_entry["cache_version"])
                self.assertEqual(response["status"], "accepted", response)
                task_id = response["data"]["task_id"]
                cached = call("GET_CACHED_MARKDOWN", url="https://m.youtube.com/watch?v=abc123DEF_0")["data"]
                self.assertEqual(cached["entry"], old_entry)
                self.assertEqual(cached["active_task"]["task_id"], task_id)
                config["IsDiarization"] = False
                if outcome == "CANCELLED":
                    self.assertEqual(call("CANCEL_TASK", task_id=task_id)["status"], "ok")
                release.set()
                deadline = time.monotonic() + 3
                task = app.jobs.status(task_id)
                while task["state"] not in {"FAILED", "CANCELLED", "COMPLETED"} and time.monotonic() < deadline:
                    time.sleep(.005)
                    task = app.jobs.status(task_id)
                self.assertEqual(task["state"], outcome, task)
                reopened = Application(config, cache_store=CompletedMarkdownStore(self.path))
                cached = reopened.handle({"id": "reopen", "type": "GET_CACHED_MARKDOWN", "payload": {"url": self.url}})["data"]
                if outcome == "COMPLETED":
                    self.assertEqual(cached["entry"]["markdown"], "# Replacement")
                    self.assertIs(cached["entry"]["IsDiarization"], False)
                    self.assertIs(cached["IsDiarization"], False)
                    self.assertNotIn("replace_cache_version", task["result"])
                else:
                    self.assertEqual(cached["entry"], old_entry)

    def test_task_without_markdown_fails_and_does_not_persist(self):
        config = {"version": 1, "language": "en", "storage": {"original_dir": str(self.root)},
                  "whisper": {"model": "base", "device": "cpu", "compute_type": "int8"}}
        app = Application(config, cache_store=self.store)
        task_id = app.jobs.start("transcription", lambda *_: {"title": "Video", "markdown": ""},
                                 source_url=self.url)
        deadline = time.monotonic() + 2
        task = app.jobs.status(task_id)
        while task["state"] not in {"COMPLETED", "FAILED", "CANCELLED"} and time.monotonic() < deadline:
            time.sleep(0.005)
            task = app.jobs.status(task_id)
        self.assertEqual(task["state"], "FAILED")
        self.assertEqual(task["error"]["code"], "MARKDOWN_PERSISTENCE_FAILED")
        self.assertIsNone(self.store.get_markdown(self.url))

    def test_restart_parks_for_captions_and_snapshots_configuration_until_retry(self):
        self.seed(markdown="# Original")
        original = self.store.get_markdown(self.url)
        config = {"IsDiarization": True, "whisper": {"model": "base"}}
        invocations = []

        def transcriber(_url, _metadata, whisper, _progress, _cancel, *, service_config=None, is_diarization, **options):
            invocations.append((whisper["model"], is_diarization, options))
            if is_diarization:
                raise AppError("DIARIZATION_FAILED", "Fixture failure.")
            return {"title": "New", "markdown": "# Replacement"}

        app = Application(config, transcriber=transcriber, cache_store=self.store)

        def call(command, **payload):
            return app.handle({"id": command, "type": command, "payload": payload})

        def wait(task_id, state):
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                task = app.jobs.status(task_id)
                if task["state"] == state:
                    return task
                time.sleep(.005)
            self.fail(task)

        expected = {"url": self.url, "restart": {"cache_version": original["cache_version"]}}
        attempt = call("START_TRANSCRIPTION", **expected)["data"]["task_id"]
        wait(attempt, "WAITING_FOR_VIDEO_SOURCE")
        self.assertEqual(call("START_TRANSCRIPTION", **expected)["error"]["code"], "TASK_BUSY")
        config["whisper"]["model"], config["IsDiarization"] = "tiny", False
        subtitles = [{"text": "Original captions", "start": 1, "end": 2}]
        source = {"metadata": {"title": "Fixture"}, "original_subtitles": subtitles}
        self.assertEqual(call("RESOLVE_VIDEO_SOURCE", task_id=attempt, source=source)["status"], "ok")
        waiting = wait(attempt, "WAITING_FOR_SUBTITLE_CHOICE")
        self.assertEqual(waiting["stages"], [])
        self.assertEqual(call("GET_CACHED_MARKDOWN", url=self.url)["data"]["active_task"]["task_id"], attempt)
        self.assertEqual(call("RESOLVE_SUBTITLE_ALIGNMENT", task_id=attempt, use_whisper=True)["data"]["task"]["state"],
                         "WAITING_FOR_SUBTITLE_CHOICE")
        self.assertEqual(self.store.get_markdown(self.url), original)
        call("RESOLVE_SUBTITLE_CHOICE", task_id=attempt, use_whisper=False)
        call("RESOLVE_SUBTITLE_CHOICE", task_id=attempt, use_whisper=True)
        wait(attempt, "FAILED")
        self.assertEqual(invocations, [("base", True, {"original_subtitles": subtitles})])
        self.assertEqual(self.store.get_markdown(self.url), original)

        other = call("START_TRANSCRIPTION", url="https://example.com/other")["data"]["task_id"]
        wait(other, "COMPLETED")
        self.assertEqual(call("GET_TASK_STATUS", url=self.url)["data"]["task"]["task_id"], attempt)
        self.assertEqual(call("START_TRANSCRIPTION", **expected)["error"]["code"], "VIDEO_CACHE_CHANGED")
        retry_payload = {"url": self.url, "restart": {"failed_task_id": attempt}}
        retry = call("START_TRANSCRIPTION", **retry_payload)["data"]["task_id"]
        self.assertNotEqual(retry, attempt)
        self.assertEqual(call("RESOLVE_VIDEO_SOURCE", task_id=attempt, source=source)["error"]["code"], "TASK_NOT_FOUND")
        call("RESOLVE_VIDEO_SOURCE", task_id=retry, source=source)
        wait(retry, "WAITING_FOR_SUBTITLE_CHOICE")
        call("RESOLVE_SUBTITLE_CHOICE", task_id=retry, use_whisper=True)
        wait(retry, "COMPLETED")
        self.assertEqual(invocations[-1], ("tiny", False, {}))
        self.assertEqual(self.store.get_markdown(self.url)["task_id"], retry)
        self.assertEqual(call("START_TRANSCRIPTION", **retry_payload)["error"]["code"], "VIDEO_CACHE_CHANGED")

    def test_restart_cancel_during_source_collection_preserves_original_and_rejects_stale_input(self):
        self.seed(markdown="# Original")
        before = self.path.read_bytes()
        app = Application({"whisper": {}}, cache_store=self.store)
        version = self.store.get_markdown(self.url)["cache_version"]

        def call(command, **payload):
            return app.handle({"id": command, "type": command, "payload": payload})

        restart = {"url": self.url, "restart": {"cache_version": version}}
        task = call("START_TRANSCRIPTION", **restart)["data"]["task_id"]
        self.assertEqual(call("CANCEL_TASK", task_id=task)["data"]["task"]["state"], "CANCELLED")
        late = call("RESOLVE_VIDEO_SOURCE", task_id=task, source={"metadata": {}})
        self.assertEqual(late["error"]["code"], "TASK_NOT_FOUND")
        self.assertEqual(call("START_TRANSCRIPTION", **restart)["error"]["code"], "VIDEO_CACHE_CHANGED")
        self.assertEqual(self.path.read_bytes(), before)

    def test_reprocess_and_retry_cannot_overwrite_edits_or_recreate_deleted_cache(self):
        for change in ("edit", "delete"):
            with self.subTest(change=change):
                store = CompletedMarkdownStore(self.root / f"{change}.json")
                store.store_task_result(self.url, "old", {"title": "Old", "markdown": "# Original"})
                version = store.get_markdown(self.url)["cache_version"]
                app = Application({"whisper": {}}, cache_store=store,
                                  transcriber=lambda *_args, **_kwargs: {"title": "New", "markdown": "# New"})

                def call(command, **payload):
                    return app.handle({"id": command, "type": command, "payload": payload})

                attempt = call("START_TRANSCRIPTION", url=self.url, restart={"cache_version": version})["data"]["task_id"]
                if change == "delete":
                    store.delete_history(self.url, delete_cache=True)
                else:
                    store.update_result(self.url, {"properties": {"title": "New manual title"}}, version)
                before = store.path.read_bytes()
                call("RESOLVE_VIDEO_SOURCE", task_id=attempt, source={"metadata": {}})
                deadline = time.monotonic() + 2
                task = app.jobs.status(attempt)
                while task["state"] not in {"FAILED", "COMPLETED"} and time.monotonic() < deadline:
                    time.sleep(.005)
                    task = app.jobs.status(attempt)
                self.assertEqual(task["error"]["code"], "VIDEO_CACHE_CHANGED")
                retry = call("START_TRANSCRIPTION", url=self.url, restart={"failed_task_id": attempt})
                self.assertEqual(retry["error"]["code"], "VIDEO_CACHE_CHANGED")
                self.assertEqual(store.path.read_bytes(), before)

    def test_video_source_timeout_releases_slot_and_rejects_late_source(self):
        jobs = JobManager()
        worker = lambda _progress, _cancel, _source: self.fail("Expired source started a worker")
        with patch("videomind.jobs.VIDEO_SOURCE_TIMEOUT_SECONDS", .01):
            identifier = jobs.start("transcription", worker, self.url, wait_for_source=True)
            deadline = time.monotonic() + 1
            while jobs.status(identifier)["state"] != "FAILED" and time.monotonic() < deadline:
                time.sleep(.005)
        error = jobs.status(identifier)["error"]
        self.assertEqual(error["code"], "VIDEO_SOURCE_TIMEOUT")
        self.assertTrue(error["retryable"])
        with self.assertRaises(AppError) as late:
            jobs.resolve(identifier, "WAITING_FOR_VIDEO_SOURCE", {})
        self.assertEqual(late.exception.code, "TASK_NOT_FOUND")
        replacement = jobs.start("other", lambda *_: None)
        with self.assertRaises(AppError) as late:
            jobs.resolve(identifier, "WAITING_FOR_VIDEO_SOURCE", {})
        self.assertEqual(late.exception.code, "TASK_NOT_FOUND")
        self.assertEqual(jobs.status()["task_id"], replacement)


class CompletionOrderingTests(unittest.TestCase):
    def test_invalid_command_type_is_reported_without_unhandled_type_error(self):
        app = Application(config={"version": 1, "language": "en"}, cache_store=CompletedMarkdownStore("unused.json"))
        response = app.handle({"id": "bad-type", "type": [], "payload": {}})
        self.assertEqual(response["status"], "error")
        self.assertEqual(response["error"]["code"], "INVALID_REQUEST")

    def test_status_stays_responsive_without_reporting_completion_before_persistence(self):
        entered, release, persisted = threading.Event(), threading.Event(), threading.Event()

        def persist(task_id, url, result):
            entered.set()
            release.wait(2)
            persisted.set()

        manager = JobManager(on_completed=persist)
        task_id = manager.start("transcription", lambda *_: {"title": "Video", "markdown": "# Done"},
                                source_url="https://example.com/video")
        self.assertTrue(entered.wait(2))
        status_result = []
        status_read = threading.Event()
        reader = threading.Thread(target=lambda: (status_result.append(manager.status(task_id)), status_read.set()))
        reader.start()
        try:
            self.assertTrue(status_read.wait(1), "Reading status must not wait for persistence.")
            self.assertEqual(status_result[0]["state"], "QUEUED")
            self.assertFalse(persisted.is_set())
            with self.assertRaises(AppError) as busy:
                manager.start("transcription", lambda *_: {})
            self.assertEqual(busy.exception.code, "TASK_BUSY")
        finally:
            release.set()
            reader.join(2)
        task = manager.status(task_id)
        deadline = time.monotonic() + 2
        while task["state"] not in {"COMPLETED", "FAILED", "CANCELLED"} and time.monotonic() < deadline:
            time.sleep(0.005)
            task = manager.status(task_id)
        self.assertTrue(persisted.is_set())
        self.assertEqual(task["state"], "COMPLETED")

    def test_persistence_failure_marks_failed_and_never_reports_completed(self):
        def fail(*_):
            raise AppError("MARKDOWN_PERSISTENCE_FAILED", "Could not persist result.")

        manager = JobManager(on_completed=fail)
        task_id = manager.start("transcription", lambda *_: {"title": "Video", "markdown": "# Done"})
        deadline = time.monotonic() + 2
        task = manager.status(task_id)
        while task["state"] not in {"COMPLETED", "FAILED", "CANCELLED"} and time.monotonic() < deadline:
            time.sleep(0.005)
            task = manager.status(task_id)
        self.assertEqual(task["state"], "FAILED")
        self.assertEqual(task["error"]["code"], "MARKDOWN_PERSISTENCE_FAILED")
        self.assertIsNone(task["result"])

    def test_cancel_during_persistence_waits_then_observes_completed_state(self):
        entered, release = threading.Event(), threading.Event()
        cancel_result = []

        def persist(*_):
            entered.set()
            release.wait(2)

        manager = JobManager(on_completed=persist)
        task_id = manager.start("transcription", lambda *_: {"title": "Video", "markdown": "# Done"})
        self.assertTrue(entered.wait(2))
        cancelling = threading.Thread(target=lambda: cancel_result.append(manager.cancel(task_id)))
        cancelling.start()
        time.sleep(0.03)
        release.set()
        cancelling.join(2)
        task = manager.status(task_id)
        self.assertEqual(task["state"], "COMPLETED")
        self.assertEqual(cancel_result[0]["state"], "COMPLETED")


if __name__ == "__main__":
    unittest.main()
