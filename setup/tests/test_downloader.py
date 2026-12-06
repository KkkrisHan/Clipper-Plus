import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError

from videomind.downloader import classify_download_error, js_runtime_options, yt_dlp_options
from videomind.errors import AppError, _safe_error


YOUTUBE_BOT_FAILURE = """WARNING: [youtube] Unable to download webpage:
HTTP Error 429: Too Many Requests

[debug] [youtube] tv_samsung player response
playability status: LOGIN_REQUIRED

[debug] [youtube] visionos player response
playability status: LOGIN_REQUIRED

ERROR: [youtube] Sign in to confirm you’re not a bot.
Use --cookies-from-browser or --cookies for the authentication."""


class DownloaderTests(unittest.TestCase):
    def test_runtime_absolute_path_is_explicit_for_all_ytdlp_calls(self):
        with tempfile.TemporaryDirectory() as directory:
            deno = Path(directory) / "deno.exe"
            deno.write_bytes(b"test executable")
            runtime = js_runtime_options({"js_runtime_path": str(deno)})
            self.assertEqual(runtime, {"deno": {"path": str(deno)}})
            options = yt_dlp_options({"js_runtime_path": str(deno)})
            self.assertEqual(options["js_runtimes"], runtime)
            self.assertEqual(options["remote_components"], [])

    def test_missing_configured_runtime_is_actionable(self):
        with self.assertRaises(AppError) as caught:
            js_runtime_options({"js_runtime_path": r"C:\missing\deno.exe"})
        self.assertEqual(caught.exception.code, "YOUTUBE_JS_RUNTIME_MISSING")

    def test_youtube_errors_have_distinct_safe_categories(self):
        cases = {
            "No supported JavaScript runtime could be found": "YOUTUBE_JS_RUNTIME_MISSING",
            "n challenge solving failed": "YOUTUBE_JS_CHALLENGE_FAILED",
            "yt-dlp-ejs scripts were not installed": "YOUTUBE_EJS_MISSING",
            "PO Token provider required": "YOUTUBE_PO_TOKEN_REQUIRED",
            "Requested format is not available": "VIDEO_FORMAT_UNAVAILABLE",
            "This video is unavailable": "VIDEO_UNAVAILABLE",
            "Sign in to confirm you are not a bot": "VIDEO_BOT_VERIFICATION_REQUIRED",
            "<urllib error with https://private.example/watch?secret=x>": "VIDEO_NETWORK_ERROR",
        }
        for message, expected in cases.items():
            with self.subTest(message=message):
                result = classify_download_error(RuntimeError(message))
                self.assertEqual(result.code, expected)
                self.assertNotIn("private.example", json.dumps(result.to_dict()))
                self.assertNotIn("secret", json.dumps(result.to_dict()))

    def test_http_forbidden_is_not_misreported_as_authentication(self):
        error = HTTPError("https://example.com/video", 403, "Authentication required", {}, None)
        self.assertEqual(classify_download_error(error).code, "VIDEO_DOWNLOAD_FAILED")

    def test_classifies_final_download_failure(self):
        cases = {
            YOUTUBE_BOT_FAILURE: "VIDEO_BOT_VERIFICATION_REQUIRED",
            "ERROR: [youtube] Sign in to confirm you're not a bot.": "VIDEO_BOT_VERIFICATION_REQUIRED",
            "ERROR: [youtube] Sign in to confirm you’re not a bot.": "VIDEO_BOT_VERIFICATION_REQUIRED",
            "WARNING: disk full on another capture attempt\nERROR: Sign in to confirm you're not a bot.": "VIDEO_BOT_VERIFICATION_REQUIRED",
            "Video unavailable. YouTube is requiring a captcha challenge before playback": "VIDEO_BOT_VERIFICATION_REQUIRED",
            "HTTP Error 429: Too Many Requests": "VIDEO_RATE_LIMITED",
            "Video unavailable. The current session has been rate-limited by YouTube for up to an hour.": "VIDEO_RATE_LIMITED",
            "Request rate limit exceeded": "VIDEO_RATE_LIMITED",
            "Please sign in to watch this video": "VIDEO_AUTHENTICATION_REQUIRED",
            "This video requires a login.": "VIDEO_AUTHENTICATION_REQUIRED",
            "This video is only available to registered users": "VIDEO_AUTHENTICATION_REQUIRED",
            "Video unavailable. This video is private. Please sign in to watch this video.": "VIDEO_ACCESS_DENIED",
            "WARNING: HTTP Error 429\nERROR: This video is private": "VIDEO_ACCESS_DENIED",
            "WARNING: HTTP Error 429\nERROR: No valid streams returned": "VIDEO_DOWNLOAD_FAILED",
            "playability status: LOGIN_REQUIRED": "VIDEO_DOWNLOAD_FAILED",
            "HTTP Error 403: Forbidden": "VIDEO_DOWNLOAD_FAILED",
            "Download is incomplete": "VIDEO_DOWNLOAD_INCOMPLETE",
            "ERROR: Did not get any data blocks": "VIDEO_DOWNLOAD_INCOMPLETE",
            "ERROR: Content too short (expected 8192 bytes and served 4096)": "VIDEO_DOWNLOAD_INCOMPLETE",
            "WARNING: HTTP Error 429\nERROR: No space left on device": "INSUFFICIENT_DISK_SPACE",
            "FFmpeg and FFprobe are not installed": "FFMPEG_UNAVAILABLE",
            "An unknown failure": "VIDEO_DOWNLOAD_FAILED",
        }
        for message, code in cases.items():
            with self.subTest(message=message):
                self.assertEqual(_safe_error(RuntimeError(message), "download").code, code)

    def test_rate_limit_when_wrapped_http_status_is_the_only_known_reason(self):
        error = RuntimeError("ERROR: [download] Download failed: urllib error")
        error.__cause__ = HTTPError("https://example.com/video", 429, "", {}, None)
        self.assertEqual(classify_download_error(error).code, "VIDEO_RATE_LIMITED")
        more_specific = RuntimeError("ERROR: Read timed out")
        more_specific.__cause__ = error.__cause__
        self.assertEqual(classify_download_error(more_specific).code, "VIDEO_NETWORK_ERROR")


if __name__ == "__main__":
    unittest.main()
