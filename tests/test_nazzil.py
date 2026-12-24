"""Automated tests for Nazzil PWA downloader engine, strict 1-by-1 queue, and HTTP/SSE server."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from downloader import DownloadManager, QueueItem, validate_http_url
from server import NazzilHTTPServer


class TestNazzilCore(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name) / "data"
        self.dl_dir = Path(self.tmp.name) / "downloads"
        self.manager = DownloadManager(data_dir=self.data_dir, download_dir=self.dl_dir)
        self.manager.save_settings({"playlist_delay_sec": 0.05})

    def tearDown(self) -> None:
        self.manager.shutdown()
        self.tmp.cleanup()

    def test_validate_http_url_and_shared_text(self) -> None:
        self.assertEqual(
            validate_http_url("شاهد هذا الفيديو https://youtu.be/dQw4w9WgXcQ رائع"),
            "https://youtu.be/dQw4w9WgXcQ",
        )
        with self.assertRaises(ValueError):
            validate_http_url("file:///etc/passwd")
        with self.assertRaises(ValueError):
            validate_http_url("not a url")

    def test_extract_qualities_and_subtitles(self) -> None:
        sample = {
            "formats": [
                {"height": 2160, "vcodec": "vp9", "acodec": "none", "fps": 60, "filesize": 500_000_000},
                {"height": 1080, "vcodec": "avc1", "acodec": "none", "fps": 30, "filesize": 120_000_000},
                {"height": 720, "vcodec": "avc1", "acodec": "mp4a", "fps": 30, "filesize": 60_000_000},
                {"vcodec": "none", "acodec": "mp4a", "filesize": 15_000_000},
            ],
            "subtitles": {
                "en": [{"name": "English"}],
                "ar": [{"name": "Arabic"}],
                "live_chat": [{"name": "Chat"}],
            },
            "automatic_captions": {
                "fr": [{"name": "French"}],
                "ar": [{"name": "Arabic (auto)"}],
            },
        }
        qualities = self.manager._extract_qualities(sample)
        ids = [q["id"] for q in qualities]
        self.assertEqual(ids[:3], ["2160", "1080", "720"])
        self.assertIn("audio_mp3", ids)
        self.assertIn("audio_m4a", ids)
        self.assertEqual(qualities[0]["badge"], "4K")
        self.assertEqual(qualities[0]["fps"], 60)

        subs = self.manager._extract_subtitles(sample)
        self.assertNotIn("live_chat", [s["code"] for s in subs])
        # Manual Arabic must come first, then manual English, then auto captions
        self.assertEqual((subs[0]["code"], subs[0]["auto"]), ("ar", False))
        self.assertEqual((subs[1]["code"], subs[1]["auto"]), ("en", False))
        self.assertTrue(all(s["auto"] for s in subs[2:]))

    def test_build_command_4k_subtitles_and_playlist_folder(self) -> None:
        item = QueueItem(
            id="t1",
            url="https://www.youtube.com/watch?v=abc",
            title="Test Video",
            quality="2160",
            container="mp4",
            subtitle_mode="embed",
            subtitle_langs=["ar", "en"],
            subtitle_auto=True,
            subtitle_format="srt",
            playlist_title="My / Course: 2026",
            playlist_index=3,
            playlist_total=10,
        )
        with (
            mock.patch("downloader.find_yt_dlp_cmd", return_value=["yt-dlp"]),
            mock.patch("downloader.shutil.which", return_value="/usr/bin/ffmpeg"),
        ):
            cmd, target_dir = self.manager._build_download_command(item)

        self.assertIn("--no-playlist", cmd)
        self.assertIn("res:2160,ext:mp4:m4a", cmd)
        self.assertIn("--merge-output-format", cmd)
        self.assertIn("--write-subs", cmd)
        self.assertIn("--write-auto-subs", cmd)
        self.assertIn("ar,en", cmd)
        self.assertIn("--convert-subs", cmd)
        self.assertIn("--embed-subs", cmd)
        self.assertTrue(target_dir.name.startswith("My Course 2026"))
        out_arg = cmd[cmd.index("-o") + 1]
        self.assertIn("03 - ", out_arg)

    def test_build_command_subtitles_only(self) -> None:
        item = QueueItem(
            id="t2",
            url="https://www.youtube.com/watch?v=xyz",
            title="Sub Only",
            subtitle_mode="only",
            subtitle_langs=["ar"],
            subtitle_format="vtt",
        )
        with (
            mock.patch("downloader.find_yt_dlp_cmd", return_value=["yt-dlp"]),
            mock.patch("downloader.shutil.which", return_value="/usr/bin/ffmpeg"),
        ):
            cmd, _ = self.manager._build_download_command(item)
        self.assertIn("--skip-download", cmd)
        self.assertIn("--write-subs", cmd)
        self.assertIn("vtt", cmd)

    def test_inspection_cache_and_fast_download_flags(self) -> None:
        calls = 0

        def fake_run_json(url: str, *, flat_playlist: bool, no_playlist: bool, timeout: int = 45):
            nonlocal calls
            calls += 1
            return {
                "webpage_url": url,
                "title": "Cached Speed Video",
                "duration": 90,
                "formats": [{"height": 1080, "vcodec": "avc1", "acodec": "mp4a", "filesize": 10_000_000}],
                "subtitles": {"ar": [{"name": "Arabic"}]},
            }

        self.manager._run_yt_dlp_json = fake_run_json  # type: ignore[method-assign]
        url = "https://www.youtube.com/watch?v=speed123"
        res1 = self.manager.inspect_url(url)
        res2 = self.manager.inspect_url(url)
        self.assertEqual(calls, 1, "Second inspect_url call should hit instant RAM cache")
        self.assertEqual(res1["title"], res2["title"])

        cached_info = self.manager._get_fresh_info_json(url)
        self.assertIsNotNone(cached_info)
        assert cached_info is not None

        item = QueueItem(id="fast1", url=url, title="Cached Speed Video", quality="1080")
        with (
            mock.patch("downloader.find_yt_dlp_cmd", return_value=["yt-dlp"]),
            mock.patch("downloader.shutil.which", return_value="/usr/bin/ffmpeg"),
        ):
            cmd, _ = self.manager._build_download_command(item, info_json_path=cached_info)

        self.assertIn("--force-ipv4", cmd)
        self.assertIn("--concurrent-fragments", cmd)
        self.assertEqual(cmd[cmd.index("--concurrent-fragments") + 1], "6")
        self.assertIn("--http-chunk-size", cmd)
        self.assertIn("--load-info-json", cmd)
        self.assertNotIn(url, cmd)

    def test_strict_single_video_at_a_time_sequential_playlist(self) -> None:
        """Verify playlist items run strictly 1 at a time in FIFO order (max concurrency == 1)."""
        active_now = 0
        max_concurrent = 0
        execution_order: list[str] = []
        guard = threading.Lock()
        all_done = threading.Event()

        def fake_execute(item: QueueItem) -> None:
            nonlocal active_now, max_concurrent
            with guard:
                active_now += 1
                max_concurrent = max(max_concurrent, active_now)
                execution_order.append(item.title)
            time.sleep(0.08)
            with self.manager._lock:
                item.status = "completed"
                item.progress = 100.0
                self.manager._active_item_id = None
            with guard:
                active_now -= 1
                if len(execution_order) == 3:
                    all_done.set()

        self.manager._execute_download = fake_execute  # type: ignore[method-assign]
        self.manager.enqueue(
            {
                "playlist_title": "Test Playlist",
                "quality": "1080",
                "items": [
                    {"url": "https://example.com/1", "title": "Video 1"},
                    {"url": "https://example.com/2", "title": "Video 2"},
                    {"url": "https://example.com/3", "title": "Video 3"},
                ],
            }
        )

        self.assertTrue(all_done.wait(timeout=5.0), "Playlist items did not finish in time")
        self.assertEqual(max_concurrent, 1, "More than 1 video ran simultaneously!")
        self.assertEqual(execution_order, ["Video 1", "Video 2", "Video 3"])

    def test_path_traversal_protection(self) -> None:
        sample_file = self.dl_dir / "video.mp4"
        sample_file.write_bytes(b"0123456789")
        self.assertEqual(self.manager.resolve_safe_file("video.mp4"), sample_file.resolve())
        with self.assertRaises(ValueError):
            self.manager.resolve_safe_file("../data/settings.json")


class TestNazzilServerHTTP(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name) / "data"
        self.dl_dir = Path(self.tmp.name) / "downloads"
        self.manager = DownloadManager(data_dir=self.data_dir, download_dir=self.dl_dir)
        self.manager.pause_queue()
        self.server = NazzilHTTPServer(("127.0.0.1", 0), self.manager)
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.manager.shutdown()
        self.tmp.cleanup()

    def test_pwa_static_assets_and_manifest(self) -> None:
        with urlopen(f"{self.base}/") as resp:
            self.assertEqual(resp.status, 200)
            html = resp.read().decode("utf-8")
            self.assertIn('dir="rtl"', html)
            self.assertIn("/manifest.json", html)

        with urlopen(f"{self.base}/manifest.json") as resp:
            manifest = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(manifest["display"], "standalone")
            self.assertIn("share_target", manifest)

        with urlopen(f"{self.base}/sw.js") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Service-Worker-Allowed"), "/")

        with urlopen(f"{self.base}/icons/icon-192.png") as resp:
            self.assertEqual(resp.read(8), b"\x89PNG\r\n\x1a\n")

    def test_api_queue_sse_and_range_download(self) -> None:
        # Health endpoint
        with urlopen(f"{self.base}/api/health") as resp:
            health = json.loads(resp.read().decode("utf-8"))
            self.assertIn("download_dir", health)

        # Add item to paused queue
        req = Request(
            f"{self.base}/api/queue/add",
            data=json.dumps({"url": "https://example.com/v1", "title": "Sample"}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(req) as resp:
            self.assertEqual(resp.status, 201)
            body = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(body["count"], 1)
            item_id = body["added"][0]["id"]

        # Verify SSE emits initial queue event
        with urlopen(f"{self.base}/api/events", timeout=5) as resp:
            first_line = resp.readline().decode("utf-8")
            second_line = resp.readline().decode("utf-8")
            self.assertEqual(first_line.strip(), "event: queue")
            payload = json.loads(second_line.replace("data:", "", 1).strip())
            self.assertEqual(len(payload["items"]), 1)

        # Remove item
        del_req = Request(f"{self.base}/api/queue/{item_id}", method="DELETE")
        with urlopen(del_req) as resp:
            self.assertEqual(resp.status, 200)

        # Range download + traversal rejection
        demo = self.dl_dir / "clip.mp4"
        demo.write_bytes(b"ABCDEFGHIJ")
        range_req = Request(f"{self.base}/api/files/download?path=clip.mp4", headers={"Range": "bytes=0-3"})
        with urlopen(range_req) as resp:
            self.assertEqual(resp.status, 206)
            self.assertEqual(resp.read(), b"ABCD")

        with self.assertRaises(HTTPError) as ctx:
            urlopen(f"{self.base}/api/files/download?path=../data/state.json")
        self.assertEqual(ctx.exception.code, 403)

    def test_browser_extension_userscript_zip_and_cors(self) -> None:
        # 1. Userscript endpoint
        with urlopen(f"{self.base}/nazzil.user.js") as resp:
            self.assertEqual(resp.status, 200)
            self.assertIn("javascript", resp.headers.get("Content-Type", ""))
            code = resp.read().decode("utf-8")
            self.assertIn("// ==UserScript==", code)
            self.assertIn("@grant        GM_xmlhttpRequest", code)
            self.assertIn("nazzil-ext-root", code)

        # 2. Extension ZIP endpoint
        with urlopen(f"{self.base}/api/extension.zip") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Content-Type"), "application/zip")
            raw_zip = resp.read()
        with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
            names = set(zf.namelist())
            self.assertTrue(
                {
                    "manifest.json",
                    "background.js",
                    "content.js",
                    "nazzil_widget.js",
                    "popup.html",
                    "popup.js",
                    "icons/icon-192.png",
                }.issubset(names)
            )
            ext_manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertEqual(ext_manifest["manifest_version"], 3)

        # 3. Safe CORS: allow extension origins, reject arbitrary untrusted web origins
        ext_opt = Request(
            f"{self.base}/api/health",
            headers={"Origin": "chrome-extension://abcdefghijklmnop"},
            method="OPTIONS",
        )
        with urlopen(ext_opt) as resp:
            self.assertEqual(resp.status, 204)
            self.assertEqual(
                resp.headers.get("Access-Control-Allow-Origin"),
                "chrome-extension://abcdefghijklmnop",
            )

        untrusted_opt = Request(
            f"{self.base}/api/health",
            headers={"Origin": "https://untrusted.example.com"},
            method="OPTIONS",
        )
        with urlopen(untrusted_opt) as resp:
            self.assertEqual(resp.status, 204)
            self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
