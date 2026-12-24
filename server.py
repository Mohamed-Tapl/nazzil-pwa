#!/usr/bin/env python3
"""Zero-dependency HTTP + SSE server for Nazzil PWA (optimized for Android Termux)."""

from __future__ import annotations

import argparse
import io
import json
import mimetypes
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import zipfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse

from downloader import DownloadManager, is_termux

ROOT_DIR = Path(__file__).resolve().parent
STATIC_DIR = ROOT_DIR / "static"
EXTENSION_DIR = ROOT_DIR / "extension"

EXTRA_MIME_TYPES = {
    ".webmanifest": "application/manifest+json",
    ".json": "application/json; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".srt": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8",
}


class NazzilHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], manager: DownloadManager) -> None:
        super().__init__(server_address, NazzilRequestHandler)
        self.manager = manager


class NazzilRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def log_message(self, fmt: str, *args: Any) -> None:
        # Keep Termux terminal clean; only log errors unless NAZZIL_DEBUG=1
        if os.environ.get("NAZZIL_DEBUG") == "1":
            super().log_message(fmt, *args)

    @property
    def manager(self) -> DownloadManager:
        return self.server.manager  # type: ignore[attr-defined]

    def _allowed_cors_origin(self) -> str | None:
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return None
        if re.match(r"^(chrome-extension|moz-extension)://", origin):
            return origin
        if re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?$", origin):
            return origin
        return None

    def _write_cors_headers(self) -> None:
        allowed = self._allowed_cors_origin()
        if allowed:
            self.send_header("Access-Control-Allow-Origin", allowed)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Nazzil-Client")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    # -------------------- Routing --------------------

    def do_OPTIONS(self) -> None:
        self.close_connection = True
        self.send_response(HTTPStatus.NO_CONTENT)
        self._write_cors_headers()
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            return self._send_json(self.manager.get_environment_status())
        if path == "/api/queue":
            return self._send_json(self.manager.get_queue_state())
        if path == "/api/events":
            return self._handle_sse()
        if path == "/api/files":
            return self._send_json({"files": self.manager.list_files()})
        if path == "/api/files/download":
            rel = (qs.get("path") or [""])[0]
            as_attachment = (qs.get("download") or ["0"])[0] == "1"
            return self._serve_media_file(rel, as_attachment=as_attachment)
        if path == "/api/settings":
            return self._send_json(self.manager.get_settings())
        if path == "/nazzil.user.js":
            return self._serve_userscript()
        if path == "/api/extension.zip":
            return self._serve_extension_zip()

        return self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            if path == "/api/inspect":
                body = self._read_json_body()
                result = self.manager.inspect_url(
                    str(body.get("url", "")),
                    playlist_mode=str(body.get("playlist_mode", "auto")),
                )
                return self._send_json(result)

            if path == "/api/queue/add":
                body = self._read_json_body()
                added = self.manager.enqueue(body)
                return self._send_json({"added": added, "count": len(added)}, HTTPStatus.CREATED)

            if path == "/api/queue/pause":
                return self._send_json(self.manager.pause_queue())

            if path == "/api/queue/resume":
                return self._send_json(self.manager.resume_queue())

            if path == "/api/queue/clear":
                removed = self.manager.clear_finished()
                return self._send_json({"removed": removed})

            if path == "/api/settings":
                body = self._read_json_body()
                updated = self.manager.save_settings(body)
                return self._send_json(updated)

            m_cancel = re.fullmatch(r"/api/queue/([a-zA-Z0-9_-]+)/cancel", path)
            if m_cancel:
                ok = self.manager.cancel_item(m_cancel.group(1))
                if not ok:
                    return self._send_error_json("العنصر غير موجود.", HTTPStatus.NOT_FOUND)
                return self._send_json({"ok": True})

            m_retry = re.fullmatch(r"/api/queue/([a-zA-Z0-9_-]+)/retry", path)
            if m_retry:
                ok = self.manager.retry_item(m_retry.group(1))
                if not ok:
                    return self._send_error_json("تعذر إعادة المحاولة.", HTTPStatus.BAD_REQUEST)
                return self._send_json({"ok": True})

            return self._send_error_json("المسار غير موجود.", HTTPStatus.NOT_FOUND)

        except ValueError as exc:
            return self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except RuntimeError as exc:
            return self._send_error_json(str(exc), HTTPStatus.BAD_GATEWAY)
        except Exception as exc:
            return self._send_error_json(f"خطأ داخلي: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        try:
            m_item = re.fullmatch(r"/api/queue/([a-zA-Z0-9_-]+)", path)
            if m_item:
                ok = self.manager.remove_item(m_item.group(1))
                if not ok:
                    return self._send_error_json("العنصر غير موجود.", HTTPStatus.NOT_FOUND)
                return self._send_json({"ok": True})

            if path == "/api/files":
                rel = (qs.get("path") or [""])[0]
                if not rel:
                    return self._send_error_json("لم يتم تحديد الملف.", HTTPStatus.BAD_REQUEST)
                self.manager.delete_file(rel)
                return self._send_json({"ok": True})

            return self._send_error_json("المسار غير موجود.", HTTPStatus.NOT_FOUND)

        except ValueError as exc:
            return self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except FileNotFoundError as exc:
            return self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
        except Exception as exc:
            return self._send_error_json(f"تعذر الحذف: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    # -------------------- SSE Live Updates --------------------

    def _handle_sse(self) -> None:
        self.send_response(HTTPStatus.OK)
        self._write_cors_headers()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        buf = self.manager.events.subscribe()
        try:
            # Push initial snapshot immediately
            initial = json.dumps(self.manager.get_queue_state(), ensure_ascii=False)
            self.wfile.write(f"event: queue\ndata: {initial}\n\n".encode("utf-8"))
            self.wfile.flush()

            while not self.manager._stop_event.is_set():
                messages = self.manager.events.pop_wait(buf, timeout=5.0)
                if not messages:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
                    continue
                for msg in messages:
                    self.wfile.write(msg.encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.close_connection = True
            self.manager.events.unsubscribe(buf)

    # -------------------- Static & Media Serving --------------------

    def _serve_static(self, req_path: str) -> None:
        clean = unquote(req_path).lstrip("/")
        if not clean or clean == "share":
            clean = "index.html"

        target = (STATIC_DIR / clean).resolve()
        static_root = STATIC_DIR.resolve()
        if static_root not in target.parents and target != static_root:
            return self._send_error_json("غير مصرح.", HTTPStatus.FORBIDDEN)

        if not target.exists() or not target.is_file():
            # Fallback to index.html for client-side PWA routes
            target = static_root / "index.html"
            if not target.exists():
                return self._send_error_json("الملف غير موجود.", HTTPStatus.NOT_FOUND)

        data = target.read_bytes()
        ctype = EXTRA_MIME_TYPES.get(target.suffix.lower()) or (
            mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        )
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        if target.name in ("sw.js", "index.html", "manifest.json"):
            self.send_header("Cache-Control", "no-cache")
            if target.name == "sw.js":
                self.send_header("Service-Worker-Allowed", "/")
        else:
            self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(data)

    def _serve_media_file(self, rel_path: str, *, as_attachment: bool) -> None:
        try:
            target = self.manager.resolve_safe_file(rel_path)
        except ValueError as exc:
            return self._send_error_json(str(exc), HTTPStatus.FORBIDDEN)
        except FileNotFoundError as exc:
            return self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)

        file_size = target.stat().st_size
        ctype = EXTRA_MIME_TYPES.get(target.suffix.lower()) or (
            mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        )

        start = 0
        end = file_size - 1
        status = HTTPStatus.OK
        range_header = self.headers.get("Range")

        if range_header and file_size > 0:
            m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if m:
                if m.group(1):
                    start = int(m.group(1))
                if m.group(2):
                    end = int(m.group(2))
                if start >= file_size or end < start:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, file_size - 1)
                status = HTTPStatus.PARTIAL_CONTENT

        content_length = max(0, end - start + 1) if file_size > 0 else 0
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(content_length))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        if as_attachment:
            encoded_name = quote(target.name)
            self.send_header(
                "Content-Disposition",
                f"attachment; filename=\"download{target.suffix}\"; filename*=UTF-8''{encoded_name}",
            )
        self.end_headers()

        if content_length == 0:
            return

        chunk_size = 256 * 1024
        try:
            with target.open("rb") as fh:
                fh.seek(start)
                remaining = content_length
                while remaining > 0:
                    chunk = fh.read(min(chunk_size, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _serve_userscript(self) -> None:
        widget_path = EXTENSION_DIR / "nazzil_widget.js"
        if not widget_path.exists():
            return self._send_error_json("ملف الإضافة غير موجود.", HTTPStatus.NOT_FOUND)

        host_header = self.headers.get("Host") or "127.0.0.1:8765"
        base_url = f"http://{host_header}"
        widget_code = widget_path.read_text(encoding="utf-8")

        header = f"""// ==UserScript==
// @name         نزّل (Nazzil) — زر التنزيل السريع من المتصفح
// @namespace    https://github.com/Mohamed-Tapl/nazzil-pwa
// @version      1.3.0
// @description  زر تنزيل عائم داخل يوتيوب وأي موقع فيديو للتنزيل حتى 4K وقوائم التشغيل 1×1 والترجمة عبر Termux
// @author       Nazzil PWA
// @match        https://*/*
// @match        http://*/*
// @exclude      {base_url}/*
// @exclude      http://127.0.0.1:8765/*
// @exclude      http://localhost:8765/*
// @icon         {base_url}/icons/icon-192.png
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function() {{
  "use strict";
  const BASE = {json.dumps(base_url)};
  const gmReq = (typeof GM_xmlhttpRequest === "function")
    ? GM_xmlhttpRequest
    : (typeof GM !== "undefined" && typeof GM.xmlHttpRequest === "function" ? GM.xmlHttpRequest.bind(GM) : null);

  window.__NAZZIL_BASE_URL__ = BASE;
  window.__NAZZIL_TRANSPORT__ = function(method, path, body) {{
    return new Promise((resolve, reject) => {{
      if (!gmReq) {{
        fetch(BASE + path, {{
          method: method || "GET",
          headers: {{ "Content-Type": "application/json", "X-Nazzil-Client": "userscript" }},
          body: body ? JSON.stringify(body) : undefined
        }})
          .then(async (r) => {{
            const d = await r.json().catch(() => ({{}}));
            if (!r.ok) reject(new Error(d.error || ("HTTP " + r.status)));
            else resolve(d);
          }})
          .catch(() => reject(new Error("تأكد من تشغيل أمر nazzil داخل Termux في الخلفية.")));
        return;
      }}
      gmReq({{
        method: method || "GET",
        url: BASE + path,
        headers: {{ "Content-Type": "application/json", "X-Nazzil-Client": "userscript" }},
        data: body ? JSON.stringify(body) : undefined,
        timeout: 65000,
        onload: function(res) {{
          let data = {{}};
          try {{ data = JSON.parse(res.responseText || "{{}}"); }} catch (_e) {{}}
          if (res.status >= 200 && res.status < 300) {{
            resolve(data);
          }} else {{
            reject(new Error(data.error || ("خطأ من الخادم (" + res.status + ")")));
          }}
        }},
        onerror: function() {{
          reject(new Error("تعذر الاتصال بـ نزّل. افتح Termux وشغّل أمر: nazzil"));
        }},
        ontimeout: function() {{
          reject(new Error("انتهت مهلة الاتصال بالخادم المحلي."));
        }}
      }});
    }});
  }};
}})();

"""
        payload = (header + widget_code).encode("utf-8")
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self._write_cors_headers()
        self.send_header("Content-Type", "text/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(payload)

    def _serve_extension_zip(self) -> None:
        if not EXTENSION_DIR.exists():
            return self._send_error_json("مجلد الإضافة غير موجود.", HTTPStatus.NOT_FOUND)

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for file_path in sorted(EXTENSION_DIR.rglob("*")):
                if file_path.is_file():
                    arcname = str(file_path.relative_to(EXTENSION_DIR)).replace("\\", "/")
                    zf.write(file_path, arcname=arcname)

        data = buf.getvalue()
        self.close_connection = True
        self.send_response(HTTPStatus.OK)
        self._write_cors_headers()
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", 'attachment; filename="nazzil-extension.zip"')
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    # -------------------- Helpers --------------------

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > 2 * 1024 * 1024:
            raise ValueError("حجم الطلب كبير جداً.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise ValueError("بيانات JSON غير صالحة.") from exc
        if not isinstance(data, dict):
            raise ValueError("صيغة الطلب غير صالحة.")
        return data

    def _send_json(self, payload: dict[str, Any], status: HTTPStatus = HTTPStatus.OK) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.close_connection = True
        self.send_response(status)
        self._write_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_json(self, message: str, status: HTTPStatus) -> None:
        self._send_json({"error": message}, status=status)


def main() -> None:
    parser = argparse.ArgumentParser(description="Nazzil PWA - Video & Playlist Downloader Server")
    parser.add_argument("--host", default=os.environ.get("NAZZIL_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("NAZZIL_PORT", "8765")))
    parser.add_argument("--download-dir", default=None)
    parser.add_argument("--open", action="store_true", help="Open browser automatically on Termux")
    args = parser.parse_args()

    wake_locked = False
    if is_termux():
        wl = shutil.which("termux-wake-lock")
        if wl:
            try:
                subprocess.run([wl], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
                wake_locked = True
            except Exception:
                pass

    download_dir = Path(args.download_dir).expanduser() if args.download_dir else None
    manager = DownloadManager(download_dir=download_dir)
    server = NazzilHTTPServer((args.host, args.port), manager)

    url = f"http://{args.host}:{args.port}"
    print("=" * 52)
    print("  نزّل (Nazzil PWA) — جاهز للعمل!")
    print(f"  افتح المتصفح على:  {url}")
    print(f"  مجلد الحفظ:        {manager.get_download_dir()}")
    if wake_locked:
        print("  منع النوم (Wake-Lock): مفعّل للعمل في الخلفية")
    print("  لإيقاف الخادم اضغط Ctrl+C")
    print("=" * 52, flush=True)

    if args.open and is_termux():
        opener = shutil.which("termux-open-url")
        if opener:
            def _open_later() -> None:
                time.sleep(0.8)
                try:
                    subprocess.Popen([opener, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                except Exception:
                    pass
            threading.Thread(target=_open_later, daemon=True).start()

    def _handle_signal(_signum: int, _frame: Any) -> None:
        print("\nجاري إيقاف نزّل بأمان...", flush=True)
        manager.shutdown()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    try:
        server.serve_forever()
    finally:
        manager.shutdown()
        server.server_close()
        if wake_locked:
            wu = shutil.which("termux-wake-unlock")
            if wu:
                try:
                    subprocess.run([wu], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
                except Exception:
                    pass


if __name__ == "__main__":
    main()
