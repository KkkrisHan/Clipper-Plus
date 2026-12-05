from contextlib import ExitStack
import http.server
import io
import os
from pathlib import Path
import socket
import tempfile
import threading
import unittest
import wave
from urllib.parse import urlsplit
from unittest.mock import Mock, patch

from urllib3.util import connection
from yt_dlp.downloader import FFmpegFD, HlsFD
from yt_dlp.networking.exceptions import RequestError
from yt_dlp.utils import DownloadError

from videomind.download_network import GuardedYoutubeDL
from videomind.downloader import _download_worker, classify_download_error, yt_dlp_options
from videomind.errors import AppError


def answers(*addresses):
    return [
        (socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 80))
        for ip in addresses
    ]


class RecordingHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.seen.append(("GET", self.path, self.headers.get("Host")))
        path = urlsplit(self.path).path
        location = self.server.redirects.get(path)
        content_type, content = self.server.resources.get(path, ("text/plain", b"public response"))
        self.send_response(302 if location else 200)
        if location:
            self.send_header("Location", location)
        else:
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        if not location:
            self.wfile.write(content)

    def do_CONNECT(self):
        self.server.seen.append(("CONNECT", self.path, self.headers.get("Host")))
        self.send_error(502, "No upstream in the test proxy")


class NetworkTests(unittest.TestCase):
    def setUp(self):
        server = http.server.HTTPServer(("127.0.0.1", 0), RecordingHandler)
        server.seen, server.redirects, server.resources = [], {}, {}
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.server = server
        self.proxy = f"http://127.0.0.1:{server.server_port}"
        self.system_resolver = socket.getaddrinfo

    def resolve_only(self, resolve):
        def resolver(host, port, *args, **kwargs):
            if host == "127.0.0.1":
                return self.system_resolver(host, port, *args, **kwargs)
            return resolve(host)
        return patch.object(socket, "getaddrinfo", side_effect=resolver)

    def test_system_proxy_uses_only_public_numeric_targets(self):
        def resolve(host):
            self.assertEqual(host, "video.example")
            return answers("2001::1", "31.13.92.37", "10.0.0.1")

        with self.resolve_only(resolve), patch("urllib.request.getproxies", return_value={"http": self.proxy}):
            with GuardedYoutubeDL(yt_dlp_options()) as ydl:
                with ydl.urlopen("http://video.example/v") as response:
                    self.assertEqual(response.url, "http://video.example/v")
                    self.assertEqual(response.read(), b"public response")
                with self.assertRaises(RequestError):
                    ydl.urlopen("https://video.example/v")
        self.assertEqual(self.server.seen[0], ("GET", "http://31.13.92.37/v", "31.13.92.37"))
        self.assertEqual(self.server.seen[1][:2], ("CONNECT", "31.13.92.37:443"))

    def test_download_worker_extracts_and_downloads_audio_through_environment_proxy(self):
        stream = io.BytesIO()
        with wave.open(stream, "wb") as pcm:
            pcm.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            pcm.writeframes(b"\x00\x20" * 320)
        self.server.resources["/media.wav"] = ("audio/wav", stream.getvalue())
        with patch.dict(os.environ, {"HTTP_PROXY": self.proxy, "NO_PROXY": ""}), \
                self.resolve_only(lambda host: answers("2001::1", "8.8.8.8")), \
                tempfile.TemporaryDirectory() as directory:
            sink = Mock()
            result = _download_worker("http://video.example/media.wav", directory, {}, sink)
            self.assertEqual(Path(result["audio"]).read_bytes(), stream.getvalue())
            self.assertEqual(result["metadata"]["url"], "http://video.example/media.wav")
            sink.send.assert_called()
        self.assertGreaterEqual(len(self.server.seen), 2)
        self.assertTrue(all(event[1] == "http://8.8.8.8/media.wav" for event in self.server.seen))

    def test_direct_ipv4_ipv6_and_dual_stack_use_checked_addresses(self):
        for ips in (("8.8.8.8",), ("2606:4700::1",), ("2606:4700::1", "8.8.8.8")):
            with self.subTest(ips=ips):
                dialed = []

                def dial(endpoint, *args, **kwargs):
                    dialed.append(endpoint)
                    if len(ips) == 2 and len(dialed) == 1:
                        raise OSError("IPv6 route unavailable")
                    return socket.create_connection(self.server.server_address)

                with self.resolve_only(lambda host: answers(*ips)), \
                        patch("urllib.request.getproxies", return_value={"http": self.proxy, "no": "video.example"}), \
                        patch.object(connection, "create_connection", side_effect=dial):
                    with GuardedYoutubeDL(yt_dlp_options()) as ydl:
                        with ydl.urlopen("http://video.example/v") as response:
                            response.read()
                self.assertEqual(dialed, [(ip, 80) for ip in ips])
                self.assertEqual(self.server.seen[-1], ("GET", "/v", "video.example"))

    def test_redirect_does_not_contact_a_non_public_target(self):
        self.server.redirects["/v"] = "http://blocked.example/internal"

        def resolve(host):
            return answers("8.8.8.8" if host == "video.example" else "127.0.0.1")

        with self.resolve_only(resolve), GuardedYoutubeDL({**yt_dlp_options(), "proxy": self.proxy}) as ydl:
            with self.assertRaises(RequestError) as caught:
                ydl.urlopen("http://video.example/v")
        self.assertEqual(classify_download_error(caught.exception).code, "VIDEO_DNS_NON_PUBLIC")
        self.assertEqual(len(self.server.seen), 1)

    def test_only_the_checked_answer_can_be_used_after_dns_changes(self):
        self.server.redirects["/v"] = "/next"
        queried = []

        def resolve(host):
            queried.append(host)
            return answers("8.8.8.8" if len(queried) == 1 else "127.0.0.1")

        with self.resolve_only(resolve), GuardedYoutubeDL({**yt_dlp_options(), "proxy": self.proxy}) as ydl:
            with self.assertRaises(RequestError) as caught:
                ydl.urlopen("http://video.example/v")
        self.assertEqual(queried, ["video.example", "video.example"])
        self.assertEqual(classify_download_error(caught.exception).code, "VIDEO_DNS_NON_PUBLIC")
        self.assertEqual(len(self.server.seen), 1)

    def test_dns_errors_survive_ytdlp_wrapping_without_connecting(self):
        for result, code in (
            (answers("2001::1", "::ffff:192.168.1.2", "224.0.0.1", "240.0.0.1",
                     "fec0::1", "64:ff9b::a00:1", "192.0.0.8", "3fff::1"), "VIDEO_DNS_NON_PUBLIC"),
            ([], "VIDEO_DNS_RESOLUTION_FAILED"),
            (socket.gaierror(11001, "DO NOT LOG THIS"), "VIDEO_DNS_RESOLUTION_FAILED"),
        ):
            def resolve(host):
                if isinstance(result, Exception):
                    raise result
                return result

            with self.subTest(code=code), self.resolve_only(resolve):
                with GuardedYoutubeDL({**yt_dlp_options(), "proxy": self.proxy}) as ydl:
                    with self.assertRaises(RequestError) as caught:
                        ydl.extract_info("http://video.example/v?token=sensitive", download=False)
                wrapped = DownloadError("extractor gave up", (RequestError, caught.exception, None))
                error = classify_download_error(wrapped)
                self.assertEqual(error.code, code)
                self.assertIn("host=video.example", str(error.__cause__))
                self.assertNotIn("sensitive", str(error.__cause__))
                self.assertNotIn("DO NOT LOG THIS", str(error.__cause__))
        self.assertEqual(self.server.seen, [])

    def test_hls_fragment_uses_the_same_address_policy(self):
        self.server.resources["/v.m3u8"] = ("application/vnd.apple.mpegurl",
            b"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://media.example/part.ts\n#EXT-X-ENDLIST\n")

        def resolve(host):
            return answers("8.8.8.8" if host == "video.example" else "169.254.0.1")

        open_file = HlsFD.sanitize_open

        def track_open(downloader, *args):
            stream, path = open_file(downloader, *args)
            files.callback(stream.close)
            return stream, path

        with self.resolve_only(resolve), tempfile.TemporaryDirectory() as directory, \
                GuardedYoutubeDL({**yt_dlp_options(), "proxy": self.proxy}) as ydl, ExitStack() as files, \
                patch.object(HlsFD, "sanitize_open", track_open):
            with self.assertRaises((DownloadError, RequestError)) as caught:
                ydl.dl(str(Path(directory) / "audio.mp4"),
                       {"url": "http://video.example/v.m3u8", "protocol": "m3u8_native",
                        "id": "fixture", "ext": "mp4"})
        self.assertEqual(classify_download_error(caught.exception).code, "VIDEO_DNS_NON_PUBLIC")
        self.assertEqual(self.server.seen, [("GET", "http://8.8.8.8/v.m3u8", "8.8.8.8")])

    def test_external_network_downloader_is_denied(self):
        with GuardedYoutubeDL(yt_dlp_options()) as ydl, self.assertRaises(AppError) as caught:
            ydl.dl("unused", {"url": "https://video.example/media.m3u8", "protocol": "m3u8",
                              "is_live": True})
        self.assertEqual(caught.exception.code, "VIDEO_FORMAT_UNAVAILABLE")

    def test_format_probe_cannot_start_an_unguarded_hls_downloader(self):
        with GuardedYoutubeDL(yt_dlp_options()) as ydl:
            result = ydl.dl("unused", {"url": "https://video.example/media.m3u8", "protocol": "m3u8"}, test=True)
        self.assertEqual(result, (False, False))

    def test_native_hls_ffmpeg_fallback_has_no_network_input_protocols(self):
        options = yt_dlp_options()
        with GuardedYoutubeDL(options) as ydl, \
                patch("yt_dlp.downloader.external.FFmpegPostProcessor") as ffmpeg, \
                patch("yt_dlp.downloader.external.Popen") as popen:
            ffmpeg.return_value.executable = "ffmpeg"
            ffmpeg.return_value._ffmpeg_filename_argument.return_value = "output.mp4"
            FFmpegFD(ydl, options)._call_downloader("output.mp4", {
                "url": "https://video.example/media.m3u8", "protocol": "m3u8_native", "ext": "mp4",
            })
        args = popen.call_args.args[0]
        input_position = args.index("-i")
        self.assertEqual(args[input_position - 2:input_position], ["-protocol_whitelist", "pipe"])
