"""Core media inspection, subtitle discovery, and strict 1-by-1 sequential download manager."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

_YT_DLP_IMPORT_LOCK = threading.Lock()
_YT_DLP_MOD: Any = None
_YT_DLP_IMPORT_TRIED = False


def load_yt_dlp_module() -> Any:
    """Import yt_dlp in-process once and keep it warm in RAM to avoid 3-4s CLI cold starts."""
    global _YT_DLP_MOD, _YT_DLP_IMPORT_TRIED
    if _YT_DLP_IMPORT_TRIED:
        return _YT_DLP_MOD
    with _YT_DLP_IMPORT_LOCK:
        if not _YT_DLP_IMPORT_TRIED:
            try:
                import yt_dlp as _ydl  # type: ignore[import-not-found]

                _YT_DLP_MOD = _ydl
            except Exception:
                _YT_DLP_MOD = None
            _YT_DLP_IMPORT_TRIED = True
    return _YT_DLP_MOD


# Human-readable Arabic + native labels for common subtitle language codes
LANG_NAMES: dict[str, str] = {
    "ar": "العربية (ar)",
    "ar-EG": "العربية - مصر (ar-EG)",
    "ar-SA": "العربية - السعودية (ar-SA)",
    "en": "الإنجليزية (en)",
    "en-US": "الإنجليزية - أمريكا (en-US)",
    "en-GB": "الإنجليزية - بريطانيا (en-GB)",
    "en-orig": "الإنجليزية الأصلية (en-orig)",
    "fr": "الفرنسية (fr)",
    "es": "الإسبانية (es)",
    "de": "الألمانية (de)",
    "tr": "التركية (tr)",
    "ru": "الروسية (ru)",
    "it": "الإيطالية (it)",
    "pt": "البرتغالية (pt)",
    "pt-BR": "البرتغالية - البرازيل (pt-BR)",
    "ja": "اليابانية (ja)",
    "ko": "الكورية (ko)",
    "zh-Hans": "الصينية المبسطة (zh-Hans)",
    "zh-Hant": "الصينية التقليدية (zh-Hant)",
    "hi": "الهندية (hi)",
    "ur": "الأردية (ur)",
    "fa": "الفارسية (fa)",
    "id": "الإندونيسية (id)",
    "nl": "الهولندية (nl)",
    "pl": "البولندية (pl)",
    "sv": "السويدية (sv)",
    "uk": "الأوكرانية (uk)",
}

QUALITY_LABELS: dict[int, str] = {
    4320: "8K (4320p)",
    2160: "4K Ultra HD (2160p)",
    1440: "2K QHD (1440p)",
    1080: "Full HD (1080p)",
    720: "HD (720p)",
    480: "SD (480p)",
    360: "متوسطة (360p)",
    240: "منخفضة (240p)",
    144: "اقتصادية (144p)",
}

DEFAULT_PLAYLIST_QUALITIES = [
    {"id": "2160", "height": 2160, "label": "4K Ultra HD (2160p)", "badge": "4K", "type": "video"},
    {"id": "1440", "height": 1440, "label": "2K QHD (1440p)", "badge": "2K", "type": "video"},
    {"id": "1080", "height": 1080, "label": "Full HD (1080p)", "badge": "FHD", "type": "video"},
    {"id": "720", "height": 720, "label": "HD (720p)", "badge": "HD", "type": "video"},
    {"id": "480", "height": 480, "label": "SD (480p)", "badge": "SD", "type": "video"},
    {"id": "360", "height": 360, "label": "متوسطة (360p)", "badge": "360p", "type": "video"},
    {"id": "best", "height": 9999, "label": "أعلى جودة متاحة تلقائياً", "badge": "MAX", "type": "video"},
    {"id": "audio_mp3", "height": 0, "label": "صوت فقط (MP3)", "badge": "MP3", "type": "audio"},
    {"id": "audio_m4a", "height": 0, "label": "صوت فقط (M4A)", "badge": "M4A", "type": "audio"},
]

DEFAULT_PLAYLIST_SUBTITLES = [
    {"code": code, "label": label, "auto": True}
    for code, label in (
        ("ar", LANG_NAMES["ar"]),
        ("en", LANG_NAMES["en"]),
        ("fr", LANG_NAMES["fr"]),
        ("es", LANG_NAMES["es"]),
        ("de", LANG_NAMES["de"]),
        ("tr", LANG_NAMES["tr"]),
        ("ru", LANG_NAMES["ru"]),
        ("ja", LANG_NAMES["ja"]),
        ("ko", LANG_NAMES["ko"]),
        ("hi", LANG_NAMES["hi"]),
    )
]


def is_termux() -> bool:
    """Detect whether we are running inside Android Termux."""
    return bool(
        os.environ.get("TERMUX_VERSION")
        or os.environ.get("PREFIX", "").startswith("/data/data/com.termux")
        or Path("/data/data/com.termux").exists()
    )


def default_download_dir() -> Path:
    """Choose the best default download folder for Termux or desktop Linux."""
    env_dir = os.environ.get("NAZZIL_DOWNLOAD_DIR")
    if env_dir:
        return Path(env_dir).expanduser()

    if is_termux():
        candidates = [
            Path.home() / "storage" / "downloads" / "Nazzil",
            Path("/sdcard/Download/Nazzil"),
            Path("/storage/emulated/0/Download/Nazzil"),
        ]
        for candidate in candidates:
            parent = candidate.parent
            if parent.exists() and os.access(parent, os.W_OK):
                return candidate
        return Path.home() / "NazzilDownloads"

    downloads = Path.home() / "Downloads"
    if downloads.exists() and os.access(downloads, os.W_OK):
        return downloads / "Nazzil"
    return Path.cwd() / "downloads"


def default_data_dir() -> Path:
    """Directory for persistent app settings, queue state, and optional cookies."""
    env_dir = os.environ.get("NAZZIL_DATA_DIR")
    if env_dir:
        return Path(env_dir).expanduser()
    return Path.home() / ".nazzil"


def find_yt_dlp_cmd() -> list[str] | None:
    """Return command prefix to invoke yt-dlp reliably."""
    binary = shutil.which("yt-dlp")
    if binary:
        return [binary]
    try:
        res = subprocess.run(
            [sys.executable, "-m", "yt_dlp", "--version"],
            capture_output=True,
            text=True,
            timeout=8,
        )
        if res.returncode == 0:
            return [sys.executable, "-m", "yt_dlp"]
    except Exception:
        pass
    return None


def sanitize_filename(name: str, max_len: int = 80) -> str:
    """Sanitize a playlist or folder name safely across Android/Linux filesystems."""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name or "").strip(" .")
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return "Playlist"
    return cleaned[:max_len].strip(" .")


def format_duration(seconds: int | float | None) -> str:
    """Format seconds into HH:MM:SS or MM:SS."""
    if not seconds or seconds <= 0:
        return ""
    total = int(seconds)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def format_bytes(num_bytes: int | float | None) -> str:
    """Format byte size into human-readable MB/GB string."""
    if not num_bytes or num_bytes <= 0:
        return ""
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024.0 or unit == "TB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024.0
    return ""


def get_lang_label(code: str, api_name: str | None = None) -> str:
    """Return a clean Arabic/readable subtitle language label."""
    if code in LANG_NAMES:
        return LANG_NAMES[code]
    base = code.split("-")[0]
    if base in LANG_NAMES and code != base:
        base_ar = LANG_NAMES[base].split(" (")[0]
        return f"{base_ar} ({code})"
    if api_name and api_name.lower() != code.lower():
        return f"{api_name} ({code})"
    return code


def validate_http_url(url: str) -> str:
    """Validate that the input is a safe http/https URL."""
    url = (url or "").strip()
    if not url:
        raise ValueError("الرجاء إدخال رابط فيديو أو قائمة تشغيل.")
    # If shared text from YouTube app contains title + URL, extract the URL automatically
    match = re.search(r"https?://[^\s<>\"']+", url)
    if match:
        url = match.group(0)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("الرابط غير صالح. تأكد أنه يبدأ بـ https:// أو http://")
    return url


def url_looks_like_playlist(url: str) -> tuple[bool, bool]:
    """Return (has_playlist_param, is_pure_playlist_url)."""
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    path_lower = parsed.path.lower()
    has_list = "list" in qs and bool(qs["list"][0])
    is_pure = (
        "/playlist" in path_lower
        or "/sets/" in path_lower
        or (has_list and "v" not in qs and "/watch" not in path_lower)
    )
    return has_list, is_pure


@dataclass
class QueueItem:
    id: str
    url: str
    title: str
    thumbnail: str = ""
    uploader: str = ""
    duration_text: str = ""
    quality: str = "1080"
    quality_label: str = "Full HD (1080p)"
    container: str = "mp4"
    subtitle_mode: str = "none"  # none | separate | embed | only
    subtitle_langs: list[str] = field(default_factory=list)
    subtitle_auto: bool = False
    subtitle_format: str = "srt"
    playlist_id: str | None = None
    playlist_title: str | None = None
    playlist_index: int | None = None
    playlist_total: int | None = None
    status: str = "queued"  # queued | downloading | merging | completed | failed | canceled
    phase_text: str = "في الانتظار (دور واحد في المرة)"
    progress: float = 0.0
    speed: str = ""
    eta: str = ""
    downloaded_text: str = ""
    output_file: str = ""
    error: str = ""
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class EventBus:
    """Lightweight thread-safe pub/sub bus for Server-Sent Events."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: list[list[str]] = []
        self._cond = threading.Condition(self._lock)

    def subscribe(self) -> list[str]:
        buf: list[str] = []
        with self._lock:
            self._subscribers.append(buf)
        return buf

    def unsubscribe(self, buf: list[str]) -> None:
        with self._lock:
            if buf in self._subscribers:
                self._subscribers.remove(buf)

    def publish(self, event_type: str, payload: dict[str, Any]) -> None:
        encoded = f"event: {event_type}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
        with self._cond:
            for buf in self._subscribers:
                # Cap per-client buffer so slow mobile clients never leak RAM
                if len(buf) > 120:
                    del buf[:40]
                buf.append(encoded)
            self._cond.notify_all()

    def pop_wait(self, buf: list[str], timeout: float = 15.0) -> list[str]:
        with self._cond:
            if not buf:
                self._cond.wait(timeout=timeout)
            if not buf:
                return []
            items = list(buf)
            buf.clear()
            return items


class DownloadManager:
    """Manages media inspection, settings, and strict 1-at-a-time sequential downloading."""

    def __init__(self, data_dir: Path | None = None, download_dir: Path | None = None) -> None:
        self.data_dir = (data_dir or default_data_dir()).expanduser()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.state_file = self.data_dir / "state.json"
        self.settings_file = self.data_dir / "settings.json"
        self.cookies_file = self.data_dir / "cookies.txt"
        self.info_cache_dir = self.data_dir / "info_cache"
        self.info_cache_dir.mkdir(parents=True, exist_ok=True)

        self.events = EventBus()
        self._lock = threading.RLock()
        self._wake = threading.Event()
        self._stop_event = threading.Event()
        self._queue: list[QueueItem] = []
        self._paused = False
        self._active_proc: subprocess.Popen[str] | None = None
        self._active_item_id: str | None = None
        self._cancel_requested_id: str | None = None
        self._env_cache_lock = threading.Lock()
        self._yt_dlp_cmd_cache: list[str] | None = None
        self._yt_dlp_version_cache: str | None = None
        self._ffmpeg_cache: bool | None = None
        self._env_checked_at: float = 0.0

        # Fast inspection RAM cache + singleflight deduplication + cached info.json for fast download start
        self._cache_lock = threading.Lock()
        self._inspect_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
        self._inflight_inspect: dict[tuple[str, str], threading.Event] = {}
        self._raw_info_files: dict[str, tuple[float, Path]] = {}

        self.settings: dict[str, Any] = {
            "download_dir": str((download_dir or default_download_dir()).expanduser()),
            "default_quality": "1080",
            "default_container": "mp4",
            "default_sub_format": "srt",
            "playlist_delay_sec": 1.0,
            "max_retries": 5,
        }
        self._load_settings()
        self._ensure_download_dir()
        self._load_state()

        # Warm yt_dlp Python module & tool detection in background so startup and /api/inspect are instant
        threading.Thread(target=self._refresh_env_cache, daemon=True).start()

        # Single dedicated worker thread => guarantees strictly 1 download at a time
        self._worker_thread = threading.Thread(
            target=self._worker_loop, name="nazzil-sequential-worker", daemon=True
        )
        self._worker_thread.start()

    # -------------------- Settings & Persistence --------------------

    def _ensure_download_dir(self) -> Path:
        path = Path(self.settings["download_dir"]).expanduser()
        path.mkdir(parents=True, exist_ok=True)
        return path

    def get_download_dir(self) -> Path:
        with self._lock:
            return self._ensure_download_dir()

    def _load_settings(self) -> None:
        if not self.settings_file.exists():
            return
        try:
            loaded = json.loads(self.settings_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self.settings.update(loaded)
        except Exception:
            pass

    def save_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if "download_dir" in updates and str(updates["download_dir"]).strip():
                candidate = Path(str(updates["download_dir"]).strip()).expanduser()
                candidate.mkdir(parents=True, exist_ok=True)
                self.settings["download_dir"] = str(candidate)
            if "default_quality" in updates:
                self.settings["default_quality"] = str(updates["default_quality"])
            if "default_container" in updates and updates["default_container"] in ("mp4", "mkv"):
                self.settings["default_container"] = updates["default_container"]
            if "default_sub_format" in updates and updates["default_sub_format"] in ("srt", "vtt"):
                self.settings["default_sub_format"] = updates["default_sub_format"]
            if "playlist_delay_sec" in updates:
                try:
                    val = float(updates["playlist_delay_sec"])
                    self.settings["playlist_delay_sec"] = max(0.0, min(15.0, val))
                except (TypeError, ValueError):
                    pass
            if "cookies_text" in updates:
                raw_cookies = str(updates["cookies_text"] or "").strip()
                if raw_cookies:
                    self.cookies_file.write_text(raw_cookies + "\n", encoding="utf-8")
                    try:
                        os.chmod(self.cookies_file, 0o600)
                    except OSError:
                        pass
                elif self.cookies_file.exists():
                    self.cookies_file.unlink()
                self._invalidate_caches_if_cookies_changed()

            self.settings_file.write_text(
                json.dumps(self.settings, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            return self.get_settings()

    def _safe_prefetch_single(self, url: str) -> None:
        try:
            self.inspect_url(url, playlist_mode="single")
        except Exception:
            pass

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            data = dict(self.settings)
            data["has_cookies"] = self.cookies_file.exists() and self.cookies_file.stat().st_size > 0
            return data

    def _load_state(self) -> None:
        if not self.state_file.exists():
            return
        try:
            raw = json.loads(self.state_file.read_text(encoding="utf-8"))
            items = []
            for entry in raw.get("queue", []):
                item = QueueItem(**{k: v for k, v in entry.items() if k in QueueItem.__dataclass_fields__})
                if item.status in ("downloading", "merging"):
                    item.status = "queued"
                    item.phase_text = "في الانتظار (تمت الاستعادة)"
                    item.speed = ""
                    item.eta = ""
                items.append(item)
            self._queue = items
            self._paused = bool(raw.get("paused", False))
        except Exception:
            self._queue = []

    def _save_state(self) -> None:
        with self._lock:
            payload = {
                "paused": self._paused,
                "queue": [item.to_dict() for item in self._queue[-200:]],
            }
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self.state_file)

    def _broadcast_queue(self) -> None:
        self.events.publish("queue", self.get_queue_state())

    # -------------------- Environment --------------------

    def _refresh_env_cache(self) -> None:
        ydl_mod = load_yt_dlp_module()
        yt_version: str | None = None
        yt_cmd: list[str] | None = None

        if ydl_mod is not None:
            ver_obj = getattr(ydl_mod, "version", None)
            yt_version = getattr(ver_obj, "__version__", None)
            binary = shutil.which("yt-dlp")
            yt_cmd = [binary] if binary else [sys.executable, "-m", "yt_dlp"]
        else:
            yt_cmd = find_yt_dlp_cmd()
            if yt_cmd:
                try:
                    res = subprocess.run(yt_cmd + ["--version"], capture_output=True, text=True, timeout=6)
                    if res.returncode == 0:
                        yt_version = res.stdout.strip()
                except Exception:
                    pass

        ffmpeg_ok = bool(shutil.which("ffmpeg"))
        with self._env_cache_lock:
            self._yt_dlp_cmd_cache = yt_cmd
            self._yt_dlp_version_cache = yt_version
            self._ffmpeg_cache = ffmpeg_ok
            self._env_checked_at = time.monotonic()

    def get_environment_status(self) -> dict[str, Any]:
        with self._env_cache_lock:
            yt_cmd = self._yt_dlp_cmd_cache
            yt_version = self._yt_dlp_version_cache
            ffmpeg_ok = self._ffmpeg_cache
            stale = (time.monotonic() - self._env_checked_at) > 300.0

        if ffmpeg_ok is None:
            yt_cmd = [shutil.which("yt-dlp")] if shutil.which("yt-dlp") else None
            ffmpeg_ok = bool(shutil.which("ffmpeg"))
        if stale:
            threading.Thread(target=self._refresh_env_cache, daemon=True).start()

        with self._lock:
            active = sum(1 for i in self._queue if i.status in ("downloading", "merging"))
            waiting = sum(1 for i in self._queue if i.status == "queued")
            completed = sum(1 for i in self._queue if i.status == "completed")
            failed = sum(1 for i in self._queue if i.status == "failed")
        return {
            "ok": bool(yt_cmd),
            "yt_dlp_available": bool(yt_cmd),
            "yt_dlp_version": yt_version,
            "ffmpeg_available": bool(ffmpeg_ok),
            "termux": is_termux(),
            "download_dir": str(self.get_download_dir()),
            "queue_paused": self._paused,
            "counts": {
                "active": active,
                "waiting": waiting,
                "completed": completed,
                "failed": failed,
            },
        }

    # -------------------- URL Inspection (Fast In-Process + Cached) --------------------

    def _base_yt_dlp_args(self) -> list[str]:
        with self._env_cache_lock:
            yt_cmd = self._yt_dlp_cmd_cache
        if not yt_cmd:
            yt_cmd = find_yt_dlp_cmd()
        if not yt_cmd:
            raise RuntimeError(
                "أداة yt-dlp غير مثبتة. قم بتشغيل: pip install -U yt-dlp داخل Termux."
            )
        args = list(yt_cmd) + ["--no-warnings", "--no-color", "--force-ipv4"]
        if self.cookies_file.exists() and self.cookies_file.stat().st_size > 0:
            args += ["--cookies", str(self.cookies_file)]
        return args

    def _store_info_json_cache(self, url: str, data: dict[str, Any]) -> None:
        """Persist extracted single-video info.json for 10 min so downloading starts without re-extracting."""
        if not isinstance(data, dict) or data.get("_type") == "playlist" or not data.get("formats"):
            return
        try:
            digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
            info_path = self.info_cache_dir / f"{digest}.info.json"
            info_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            now = time.monotonic()
            with self._cache_lock:
                self._raw_info_files[url] = (now, info_path)
                web_url = data.get("webpage_url")
                if isinstance(web_url, str) and web_url:
                    self._raw_info_files[web_url] = (now, info_path)
                # Keep cache bounded
                if len(self._raw_info_files) > 50:
                    oldest_key = min(self._raw_info_files, key=lambda k: self._raw_info_files[k][0])
                    _, old_path = self._raw_info_files.pop(oldest_key, (0.0, None))  # type: ignore[arg-type]
                    if old_path and old_path.exists():
                        try:
                            old_path.unlink()
                        except OSError:
                            pass
        except Exception:
            pass

    def _get_fresh_info_json(self, url: str, max_age_sec: float = 600.0) -> Path | None:
        with self._cache_lock:
            entry = self._raw_info_files.get(url)
        if not entry:
            return None
        ts, path = entry
        if (time.monotonic() - ts) <= max_age_sec and path.exists():
            return path
        return None

    def _invalidate_caches_if_cookies_changed(self) -> None:
        with self._cache_lock:
            self._inspect_cache.clear()
            self._raw_info_files.clear()

    def inspect_url(self, raw_url: str, playlist_mode: str = "auto") -> dict[str, Any]:
        """Inspect a video or playlist URL with 15-min RAM cache and singleflight deduplication."""
        url = validate_http_url(raw_url)
        mode = playlist_mode if playlist_mode in ("auto", "playlist", "single") else "auto"
        cache_key = (url, mode)
        now = time.monotonic()

        with self._cache_lock:
            cached = self._inspect_cache.get(cache_key)
            if cached and (now - cached[0]) < 900.0:
                return copy.deepcopy(cached[1])

            inflight = self._inflight_inspect.get(cache_key)
            if inflight is None:
                inflight = threading.Event()
                self._inflight_inspect[cache_key] = inflight
                is_leader = True
            else:
                is_leader = False

        if not is_leader:
            inflight.wait(timeout=45.0)
            with self._cache_lock:
                cached = self._inspect_cache.get(cache_key)
                if cached:
                    return copy.deepcopy(cached[1])

        try:
            has_list, is_pure_playlist = url_looks_like_playlist(url)
            if mode == "playlist" or (mode == "auto" and is_pure_playlist):
                result = self._inspect_playlist(url)
            else:
                data = self._run_yt_dlp_json(url, flat_playlist=False, no_playlist=True)
                if data.get("_type") == "playlist" or ("entries" in data and data.get("entries") is not None):
                    result = self._format_playlist_info(url, data)
                else:
                    self._store_info_json_cache(url, data)
                    result = self._format_single_video_info(url, data)
                    if has_list and mode == "auto":
                        result["has_playlist_option"] = True

            with self._cache_lock:
                if len(self._inspect_cache) >= 64:
                    oldest_k = min(self._inspect_cache, key=lambda k: self._inspect_cache[k][0])
                    self._inspect_cache.pop(oldest_k, None)
                self._inspect_cache[cache_key] = (time.monotonic(), copy.deepcopy(result))
            return result
        finally:
            if is_leader:
                with self._cache_lock:
                    ev = self._inflight_inspect.pop(cache_key, None)
                if ev:
                    ev.set()

    def _run_yt_dlp_json(
        self, url: str, *, flat_playlist: bool, no_playlist: bool, timeout: int = 45
    ) -> dict[str, Any]:
        # Fast path: run in-process inside the already-warm Python interpreter (saves 3.5s cold start!)
        ydl_mod = load_yt_dlp_module()
        if ydl_mod is not None:
            ydl_opts: dict[str, Any] = {
                "quiet": True,
                "no_warnings": True,
                "no_color": True,
                "skip_download": True,
                "check_formats": False,
                "source_address": "0.0.0.0",
                "socket_timeout": min(15, timeout),
                "retries": 2,
                "noplaylist": bool(no_playlist),
            }
            if flat_playlist:
                ydl_opts["extract_flat"] = "in_playlist"
            if self.cookies_file.exists() and self.cookies_file.stat().st_size > 0:
                ydl_opts["cookiefile"] = str(self.cookies_file)

            try:
                with ydl_mod.YoutubeDL(ydl_opts) as ydl:
                    raw = ydl.extract_info(url, download=False)
                    if not raw:
                        raise RuntimeError("تعذر قراءة معلومات الرابط.")
                    sanitized = ydl.sanitize_info(raw)
                    if isinstance(sanitized, dict):
                        return sanitized
            except Exception as exc:
                raise RuntimeError(self._friendly_error(str(exc))) from exc

        # Fallback path: CLI subprocess if yt_dlp is only installed as an external binary
        cmd = self._base_yt_dlp_args() + [
            "--dump-single-json",
            "--skip-download",
            "--no-check-formats",
            "--socket-timeout",
            "15",
        ]
        if flat_playlist:
            cmd.append("--flat-playlist")
        if no_playlist:
            cmd.append("--no-playlist")
        cmd.append(url)

        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("استغرق فحص الرابط وقتاً طويلاً. حاول مرة أخرى أو تحقق من الإنترنت.") from exc

        if res.returncode != 0:
            err = (res.stderr or res.stdout or "").strip()
            last_line = err.splitlines()[-1] if err else "تعذر قراءة معلومات الرابط."
            raise RuntimeError(self._friendly_error(last_line))

        try:
            return json.loads(res.stdout)
        except json.JSONDecodeError as exc:
            raise RuntimeError("تعذر تحليل بيانات الفيديو من الموقع.") from exc

    def _inspect_playlist(self, url: str) -> dict[str, Any]:
        data = self._run_yt_dlp_json(url, flat_playlist=True, no_playlist=False, timeout=45)
        if data.get("_type") != "playlist" and not data.get("entries"):
            single_data = self._run_yt_dlp_json(url, flat_playlist=False, no_playlist=True)
            self._store_info_json_cache(url, single_data)
            return self._format_single_video_info(url, single_data)

        result = self._format_playlist_info(url, data)

        # Warm the first video asynchronously in background (zero wait for the user!)
        entries = result.get("entries", [])
        if entries and entries[0].get("url"):
            first_url = entries[0]["url"]

            def _warm_first() -> None:
                try:
                    self.inspect_url(first_url, playlist_mode="single")
                except Exception:
                    pass

            threading.Thread(target=_warm_first, daemon=True).start()

        return result

    def _format_single_video_info(self, url: str, data: dict[str, Any]) -> dict[str, Any]:
        qualities = self._extract_qualities(data)
        subtitles = self._extract_subtitles(data)
        return {
            "type": "video",
            "url": data.get("webpage_url") or url,
            "title": data.get("title") or "فيديو بدون عنوان",
            "uploader": data.get("uploader") or data.get("channel") or data.get("extractor_key") or "",
            "site": data.get("extractor_key") or "",
            "duration": data.get("duration") or 0,
            "duration_text": format_duration(data.get("duration")),
            "thumbnail": data.get("thumbnail") or "",
            "has_playlist_option": False,
            "qualities": qualities,
            "subtitles": subtitles,
        }

    def _format_playlist_info(self, url: str, data: dict[str, Any]) -> dict[str, Any]:
        raw_entries = data.get("entries") or []
        entries = []
        for idx, entry in enumerate(raw_entries, start=1):
            if not isinstance(entry, dict):
                continue
            entry_url = entry.get("url") or entry.get("webpage_url")
            if entry_url and not str(entry_url).startswith(("http://", "https://")):
                if "youtube" in (data.get("extractor_key") or "").lower() or "youtu" in url.lower():
                    entry_url = f"https://www.youtube.com/watch?v={entry_url}"
            if not entry_url:
                continue
            thumb = ""
            thumbs = entry.get("thumbnails")
            if isinstance(thumbs, list) and thumbs:
                thumb = thumbs[-1].get("url", "")
            elif entry.get("thumbnail"):
                thumb = entry["thumbnail"]
            title = entry.get("title") or f"فيديو رقم {idx}"
            if title in ("[Deleted video]", "[Private video]"):
                continue
            entries.append(
                {
                    "index": len(entries) + 1,
                    "url": entry_url,
                    "title": title,
                    "duration": entry.get("duration") or 0,
                    "duration_text": format_duration(entry.get("duration")),
                    "uploader": entry.get("uploader") or entry.get("channel") or "",
                    "thumbnail": thumb,
                }
            )

        thumb = data.get("thumbnail") or ""
        if not thumb and isinstance(data.get("thumbnails"), list) and data["thumbnails"]:
            thumb = data["thumbnails"][-1].get("url", "")
        if not thumb and entries:
            thumb = entries[0].get("thumbnail", "")

        return {
            "type": "playlist",
            "url": data.get("webpage_url") or url,
            "title": data.get("title") or "قائمة تشغيل",
            "uploader": data.get("uploader") or data.get("channel") or "",
            "site": data.get("extractor_key") or "",
            "thumbnail": thumb,
            "count": len(entries),
            "entries": entries,
            "qualities": list(DEFAULT_PLAYLIST_QUALITIES),
            "subtitles": list(DEFAULT_PLAYLIST_SUBTITLES),
        }

    def _extract_qualities(self, data: dict[str, Any]) -> list[dict[str, Any]]:
        formats = data.get("formats") or []
        best_audio_size = 0
        for fmt in formats:
            if fmt.get("vcodec") == "none" and fmt.get("acodec") not in (None, "none"):
                sz = fmt.get("filesize") or fmt.get("filesize_approx") or 0
                if sz > best_audio_size:
                    best_audio_size = sz

        by_height: dict[int, dict[str, Any]] = {}
        for fmt in formats:
            height = fmt.get("height")
            vcodec = fmt.get("vcodec")
            if not height or vcodec == "none":
                continue
            height = int(height)
            fps = int(round(fmt.get("fps") or 0))
            size = fmt.get("filesize") or fmt.get("filesize_approx") or 0
            if fmt.get("acodec") in (None, "none") and size and best_audio_size:
                size += best_audio_size
            tbr = fmt.get("tbr") or 0

            existing = by_height.get(height)
            if not existing or (fps, size, tbr) > (existing["fps"], existing["size_bytes"], existing["tbr"]):
                label = QUALITY_LABELS.get(height, f"{height}p")
                badge = (
                    "8K" if height >= 4320
                    else "4K" if height >= 2160
                    else "2K" if height >= 1440
                    else "FHD" if height >= 1080
                    else "HD" if height >= 720
                    else f"{height}p"
                )
                by_height[height] = {
                    "id": str(height),
                    "height": height,
                    "label": label,
                    "badge": badge,
                    "fps": fps,
                    "size_bytes": int(size),
                    "size_text": format_bytes(size),
                    "tbr": tbr,
                    "type": "video",
                }

        qualities = sorted(by_height.values(), key=lambda q: q["height"], reverse=True)
        if not qualities:
            qualities.append(
                {
                    "id": "best",
                    "height": 9999,
                    "label": "أفضل جودة متاحة",
                    "badge": "BEST",
                    "fps": 0,
                    "size_bytes": 0,
                    "size_text": "",
                    "type": "video",
                }
            )

        qualities.extend(
            [
                {
                    "id": "audio_mp3",
                    "height": 0,
                    "label": "صوت فقط (MP3 عالي الجودة)",
                    "badge": "MP3",
                    "fps": 0,
                    "size_bytes": int(best_audio_size),
                    "size_text": format_bytes(best_audio_size),
                    "type": "audio",
                },
                {
                    "id": "audio_m4a",
                    "height": 0,
                    "label": "صوت فقط (M4A أصلي)",
                    "badge": "M4A",
                    "fps": 0,
                    "size_bytes": int(best_audio_size),
                    "size_text": format_bytes(best_audio_size),
                    "type": "audio",
                },
            ]
        )
        return qualities

    def _extract_subtitles(self, data: dict[str, Any]) -> list[dict[str, Any]]:
        subs: list[dict[str, Any]] = []
        seen: set[tuple[str, bool]] = set()

        def _collect(mapping: Any, is_auto: bool) -> None:
            if not isinstance(mapping, dict):
                return
            for code, tracks in mapping.items():
                if not code or code == "live_chat":
                    continue
                key = (code, is_auto)
                if key in seen:
                    continue
                seen.add(key)
                api_name = None
                if isinstance(tracks, list) and tracks and isinstance(tracks[0], dict):
                    api_name = tracks[0].get("name")
                subs.append(
                    {
                        "code": code,
                        "label": get_lang_label(code, api_name),
                        "auto": is_auto,
                    }
                )

        _collect(data.get("subtitles"), False)
        _collect(data.get("automatic_captions"), True)

        # Sort priority: manual before auto, Arabic first, then English, then alphabetical
        def _sort_key(item: dict[str, Any]) -> tuple[int, int, str]:
            code = item["code"].lower()
            lang_rank = 0 if code == "ar" or code.startswith("ar-") else (
                1 if code == "en" or code.startswith("en-") else 2
            )
            return (1 if item["auto"] else 0, lang_rank, code)

        subs.sort(key=_sort_key)
        return subs

    # -------------------- Queue Operations --------------------

    def get_queue_state(self) -> dict[str, Any]:
        with self._lock:
            items = [i.to_dict() for i in self._queue]
            return {
                "paused": self._paused,
                "active_id": self._active_item_id,
                "items": items,
                "counts": {
                    "active": sum(1 for i in self._queue if i.status in ("downloading", "merging")),
                    "waiting": sum(1 for i in self._queue if i.status == "queued"),
                    "completed": sum(1 for i in self._queue if i.status == "completed"),
                    "failed": sum(1 for i in self._queue if i.status == "failed"),
                },
            }

    def enqueue(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        """Add one video or a list of playlist videos to the sequential queue."""
        entries = payload.get("items")
        if not entries:
            single_url = validate_http_url(payload.get("url", ""))
            entries = [
                {
                    "url": single_url,
                    "title": payload.get("title") or single_url,
                    "thumbnail": payload.get("thumbnail") or "",
                    "uploader": payload.get("uploader") or "",
                    "duration_text": payload.get("duration_text") or "",
                }
            ]

        quality = str(payload.get("quality") or self.settings.get("default_quality", "1080"))
        quality_label = str(payload.get("quality_label") or self._label_for_quality(quality))
        container = str(payload.get("container") or self.settings.get("default_container", "mp4"))
        if container not in ("mp4", "mkv"):
            container = "mp4"

        subtitle_mode = str(payload.get("subtitle_mode") or "none")
        if subtitle_mode not in ("none", "separate", "embed", "only"):
            subtitle_mode = "none"
        raw_langs = payload.get("subtitle_langs") or []
        subtitle_langs = [str(code).strip() for code in raw_langs if str(code).strip()]
        subtitle_auto = bool(payload.get("subtitle_auto", False))
        subtitle_format = str(
            payload.get("subtitle_format") or self.settings.get("default_sub_format", "srt")
        )
        if subtitle_format not in ("srt", "vtt"):
            subtitle_format = "srt"

        playlist_title = payload.get("playlist_title")
        playlist_id = str(uuid.uuid4())[:8] if playlist_title and len(entries) > 1 else None
        total = len(entries) if playlist_title else None

        added: list[QueueItem] = []
        with self._lock:
            for idx, entry in enumerate(entries, start=1):
                entry_url = validate_http_url(entry.get("url", ""))
                item = QueueItem(
                    id=str(uuid.uuid4())[:10],
                    url=entry_url,
                    title=str(entry.get("title") or f"فيديو {idx}"),
                    thumbnail=str(entry.get("thumbnail") or ""),
                    uploader=str(entry.get("uploader") or ""),
                    duration_text=str(entry.get("duration_text") or ""),
                    quality=quality,
                    quality_label=quality_label,
                    container=container,
                    subtitle_mode=subtitle_mode,
                    subtitle_langs=subtitle_langs,
                    subtitle_auto=subtitle_auto,
                    subtitle_format=subtitle_format,
                    playlist_id=playlist_id,
                    playlist_title=str(playlist_title) if playlist_title else None,
                    playlist_index=idx if playlist_title else None,
                    playlist_total=total,
                    status="queued",
                    phase_text="في الانتظار (فيديو واحد في المرة)",
                )
                self._queue.append(item)
                added.append(item)

            self._save_state()

        self._wake.set()
        self._broadcast_queue()
        return [i.to_dict() for i in added]

    def pause_queue(self) -> dict[str, Any]:
        with self._lock:
            self._paused = True
            self._save_state()
        self._broadcast_queue()
        return self.get_queue_state()

    def resume_queue(self) -> dict[str, Any]:
        with self._lock:
            self._paused = False
            self._save_state()
        self._wake.set()
        self._broadcast_queue()
        return self.get_queue_state()

    def cancel_item(self, item_id: str) -> bool:
        proc_to_kill = None
        with self._lock:
            item = self._find_item(item_id)
            if not item:
                return False
            if item.status == "queued":
                item.status = "canceled"
                item.phase_text = "تم الإلغاء"
                item.finished_at = time.time()
            elif item.status in ("downloading", "merging") and self._active_item_id == item_id:
                self._cancel_requested_id = item_id
                item.phase_text = "جاري الإلغاء..."
                proc_to_kill = self._active_proc
            self._save_state()

        if proc_to_kill is not None:
            self._terminate_process(proc_to_kill)

        self._broadcast_queue()
        return True

    def retry_item(self, item_id: str) -> bool:
        with self._lock:
            item = self._find_item(item_id)
            if not item or item.status in ("downloading", "merging"):
                return False
            item.status = "queued"
            item.phase_text = "إعادة المحاولة في الانتظار"
            item.progress = 0.0
            item.speed = ""
            item.eta = ""
            item.error = ""
            item.finished_at = None
            self._save_state()
        self._wake.set()
        self._broadcast_queue()
        return True

    def remove_item(self, item_id: str) -> bool:
        with self._lock:
            item = self._find_item(item_id)
            if not item:
                return False
            if item.status in ("downloading", "merging"):
                self.cancel_item(item_id)
            self._queue = [i for i in self._queue if i.id != item_id]
            self._save_state()
        self._broadcast_queue()
        return True

    def clear_finished(self) -> int:
        with self._lock:
            before = len(self._queue)
            self._queue = [
                i for i in self._queue if i.status in ("queued", "downloading", "merging")
            ]
            removed = before - len(self._queue)
            self._save_state()
        self._broadcast_queue()
        return removed

    def _find_item(self, item_id: str) -> QueueItem | None:
        for item in self._queue:
            if item.id == item_id:
                return item
        return None

    def _label_for_quality(self, quality: str) -> str:
        if quality == "audio_mp3":
            return "صوت فقط (MP3)"
        if quality == "audio_m4a":
            return "صوت فقط (M4A)"
        if quality == "best":
            return "أعلى جودة متاحة"
        if quality.isdigit():
            return QUALITY_LABELS.get(int(quality), f"{quality}p")
        return quality

    # -------------------- Sequential Worker Loop --------------------

    def _worker_loop(self) -> None:
        """Runs strictly ONE download at a time in FIFO order."""
        while not self._stop_event.is_set():
            next_item = self._pick_next_queued_item()
            if not next_item:
                self._wake.wait(timeout=1.0)
                self._wake.clear()
                continue

            self._execute_download(next_item)

            # Polite cooldown between consecutive playlist items to avoid YouTube errors/throttling
            delay = float(self.settings.get("playlist_delay_sec", 2.0))
            if delay > 0 and not self._stop_event.is_set() and self._has_more_queued():
                time.sleep(delay)

    def _pick_next_queued_item(self) -> QueueItem | None:
        with self._lock:
            if self._paused:
                return None
            for item in self._queue:
                if item.status == "queued":
                    item.status = "downloading"
                    item.phase_text = "جاري التحضير والاتصال..."
                    item.progress = 0.0
                    item.error = ""
                    self._active_item_id = item.id
                    self._cancel_requested_id = None
                    self._save_state()
                    return item
            return None

    def _has_more_queued(self) -> bool:
        with self._lock:
            return not self._paused and any(i.status == "queued" for i in self._queue)

    def _build_download_command(
        self, item: QueueItem, info_json_path: Path | None = None
    ) -> tuple[list[str], Path]:
        base_dir = self.get_download_dir()
        target_dir = base_dir
        if item.playlist_title:
            target_dir = base_dir / sanitize_filename(item.playlist_title)
        target_dir.mkdir(parents=True, exist_ok=True)

        prefix = f"{item.playlist_index:02d} - " if item.playlist_index is not None else ""
        output_template = str(target_dir / f"{prefix}%(title).120B [%(id)s].%(ext)s")

        ffmpeg_ok = bool(shutil.which("ffmpeg"))
        retries = str(int(self.settings.get("max_retries", 5)))

        cmd = self._base_yt_dlp_args() + [
            "--no-playlist",
            "--newline",
            "--continue",
            "--concurrent-fragments",
            "6",
            "--http-chunk-size",
            "10M",
            "--buffer-size",
            "64K",
            "--socket-timeout",
            "15",
            "--retries",
            retries,
            "--fragment-retries",
            retries,
            "--file-access-retries",
            "3",
            "--windows-filenames",
            "--progress-template",
            "download:NAZZIL_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._downloaded_bytes_str)s|%(progress._total_bytes_str)s",
            "--print",
            "after_move:NAZZIL_FILE:%(filepath)s",
            "-o",
            output_template,
        ]

        # Subtitle flags
        if item.subtitle_mode != "none" and item.subtitle_langs:
            lang_arg = ",".join(item.subtitle_langs)
            cmd += ["--write-subs", "--sub-langs", lang_arg]
            if item.subtitle_auto:
                cmd.append("--write-auto-subs")
            if ffmpeg_ok and item.subtitle_format in ("srt", "vtt"):
                cmd += ["--convert-subs", item.subtitle_format]
            if item.subtitle_mode == "embed" and ffmpeg_ok and item.quality not in ("audio_mp3", "audio_m4a"):
                cmd.append("--embed-subs")

        if item.subtitle_mode == "only":
            cmd.append("--skip-download")
        elif item.quality == "audio_mp3":
            cmd += ["-f", "bestaudio/best"]
            if ffmpeg_ok:
                cmd += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
        elif item.quality == "audio_m4a":
            cmd += ["-f", "bestaudio[ext=m4a]/bestaudio/best"]
            if ffmpeg_ok:
                cmd += ["-x", "--audio-format", "m4a"]
        else:
            # Video download (supports up to 4K 2160p and beyond)
            if ffmpeg_ok:
                if item.quality.isdigit():
                    h = item.quality
                    cmd += [
                        "-f",
                        f"bestvideo[height<={h}]+bestaudio/best[height<={h}]/best",
                        "-S",
                        f"res:{h},ext:{item.container}:m4a",
                    ]
                else:
                    cmd += ["-f", "bestvideo+bestaudio/best", "-S", f"ext:{item.container}:m4a"]
                cmd += ["--merge-output-format", item.container]
            else:
                # Fallback if ffmpeg is missing: single progressive stream
                if item.quality.isdigit():
                    h = item.quality
                    cmd += ["-f", f"best[height<={h}]/best"]
                else:
                    cmd += ["-f", "best"]

        if info_json_path is not None and info_json_path.exists():
            cmd += ["--load-info-json", str(info_json_path)]
        else:
            cmd.append(item.url)
        return cmd, target_dir

    def _peek_next_queued_url(self) -> str | None:
        with self._lock:
            for item in self._queue:
                if item.status == "queued":
                    return item.url
        return None

    def _execute_download(self, item: QueueItem) -> None:
        self._broadcast_queue()
        last_error_line = ""
        final_filepath = ""
        last_emit = 0.0

        # Pre-warm metadata (NOT download) for the next queued item so 1x1 transitions have zero extraction lag
        next_url = self._peek_next_queued_url()
        if next_url and not self._get_fresh_info_json(next_url):
            threading.Thread(
                target=lambda u=next_url: self._safe_prefetch_single(u), daemon=True
            ).start()

        def _run_attempt(info_path: Path | None) -> int:
            nonlocal last_error_line, final_filepath, last_emit
            cmd, _ = self._build_download_command(item, info_json_path=info_path)
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                start_new_session=True,
            )
            with self._lock:
                self._active_proc = proc

            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue

                if line.startswith("NAZZIL_PROG|"):
                    parts = line.split("|")
                    if len(parts) >= 6:
                        pct = self._parse_percent(parts[1])
                        speed = self._clean_stat(parts[2])
                        eta = self._clean_stat(parts[3])
                        dl_str = self._clean_stat(parts[4])
                        tot_str = self._clean_stat(parts[5])
                        size_info = f"{dl_str} / {tot_str}" if dl_str and tot_str else dl_str
                        with self._lock:
                            item.progress = pct
                            item.speed = speed
                            item.eta = eta
                            item.downloaded_text = size_info
                            item.status = "downloading"
                            item.phase_text = (
                                "جاري تنزيل الترجمة..."
                                if item.subtitle_mode == "only"
                                else "جاري التنزيل السريع..."
                            )
                        now = time.monotonic()
                        if now - last_emit >= 0.35 or pct >= 100.0:
                            last_emit = now
                            self.events.publish("progress", item.to_dict())
                    continue

                if line.startswith("NAZZIL_FILE:"):
                    final_filepath = line.split("NAZZIL_FILE:", 1)[1].strip()
                    continue

                if "[Merger]" in line or "[EmbedSubtitle]" in line or "[ExtractAudio]" in line:
                    with self._lock:
                        item.status = "merging"
                        item.progress = 99.0
                        item.speed = ""
                        item.eta = ""
                        if "[EmbedSubtitle]" in line:
                            item.phase_text = "جاري دمج الترجمة داخل الفيديو..."
                        elif "[ExtractAudio]" in line:
                            item.phase_text = "جاري تحويل الصوت..."
                        else:
                            item.phase_text = "جاري دمج الصوت والصورة (FFmpeg)..."
                    self._broadcast_queue()
                    continue

                if "Writing video subtitles" in line or "[SubtitlesConvertor]" in line:
                    with self._lock:
                        item.phase_text = "جاري حفظ وتحويل الترجمة..."
                    self.events.publish("progress", item.to_dict())
                    continue

                if "ERROR:" in line:
                    last_error_line = line

            return proc.wait()

        try:
            cached_info = self._get_fresh_info_json(item.url)
            rc = _run_attempt(cached_info)

            # Automatic fallback: if cached info.json expired or failed and user didn't cancel, retry fresh URL
            with self._lock:
                canceled_now = self._cancel_requested_id == item.id
            if rc != 0 and cached_info is not None and not canceled_now:
                last_error_line = ""
                rc = _run_attempt(None)

            with self._lock:
                was_canceled = self._cancel_requested_id == item.id
                self._active_proc = None
                self._active_item_id = None
                self._cancel_requested_id = None

                if was_canceled:
                    item.status = "canceled"
                    item.phase_text = "تم الإلغاء"
                    item.speed = ""
                    item.eta = ""
                    item.finished_at = time.time()
                elif rc == 0:
                    item.status = "completed"
                    item.progress = 100.0
                    item.speed = ""
                    item.eta = ""
                    item.phase_text = (
                        "اكتمل تنزيل الترجمة"
                        if item.subtitle_mode == "only"
                        else "اكتمل التنزيل بنجاح"
                    )
                    if final_filepath:
                        try:
                            rel = Path(final_filepath).resolve().relative_to(
                                self.get_download_dir().resolve()
                            )
                            item.output_file = str(rel).replace("\\", "/")
                        except Exception:
                            item.output_file = Path(final_filepath).name
                    item.finished_at = time.time()
                else:
                    item.status = "failed"
                    item.speed = ""
                    item.eta = ""
                    item.error = self._friendly_error(last_error_line or f"فشل التنزيل (رمز {rc})")
                    item.phase_text = "فشل التنزيل"
                    item.finished_at = time.time()

                self._save_state()

            if final_filepath and Path(final_filepath).exists():
                self._notify_android_media_scanner(Path(final_filepath))

        except Exception as exc:
            with self._lock:
                self._active_proc = None
                self._active_item_id = None
                item.status = "failed"
                item.speed = ""
                item.eta = ""
                item.error = self._friendly_error(str(exc))
                item.phase_text = "فشل التنزيل"
                item.finished_at = time.time()
                self._save_state()

        self._broadcast_queue()

    def _terminate_process(self, proc: subprocess.Popen[str]) -> None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            try:
                proc.terminate()
            except Exception:
                pass

    def _notify_android_media_scanner(self, filepath: Path) -> None:
        """Register downloaded media in Android Gallery when termux-api is installed."""
        scanner = shutil.which("termux-media-scan")
        if scanner:
            try:
                subprocess.Popen(
                    [scanner, str(filepath)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except Exception:
                pass

    @staticmethod
    def _parse_percent(raw: str) -> float:
        m = re.search(r"(\d+(?:\.\d+)?)", raw or "")
        if not m:
            return 0.0
        return max(0.0, min(100.0, float(m.group(1))))

    @staticmethod
    def _clean_stat(raw: str) -> str:
        val = (raw or "").strip()
        if not val or val in ("NA", "N/A", "Unknown", "Unknown B/s"):
            return ""
        return val

    @staticmethod
    def _friendly_error(msg: str) -> str:
        low = (msg or "").lower()
        if "sign in to confirm" in low or "not a bot" in low:
            return "طلب الموقع تحققاً من الحساب. يمكنك إضافة ملف cookies.txt من الإعدادات."
        if "private video" in low:
            return "هذا الفيديو خاص ولا يمكن تنزيله بدون صلاحية."
        if "video unavailable" in low:
            return "الفيديو غير متاح أو تم حذفه."
        if "unsupported url" in low:
            return "هذا الرابط غير مدعوم حالياً."
        if "urlopen error" in low or "name or service not known" in low or "timed out" in low:
            return "تعذر الاتصال بالإنترنت. تحقق من الشبكة وحاول مجدداً."
        return msg.replace("ERROR:", "").strip() or "حدث خطأ غير متوقع."

    # -------------------- Downloaded Files Library --------------------

    def list_files(self) -> list[dict[str, Any]]:
        base = self.get_download_dir().resolve()
        if not base.exists():
            return []

        media_exts = {".mp4", ".mkv", ".webm", ".mp3", ".m4a", ".opus", ".wav", ".srt", ".vtt", ".ass"}
        results: list[dict[str, Any]] = []

        for path in base.rglob("*"):
            if not path.is_file():
                continue
            if path.name.endswith((".part", ".ytdl", ".tmp")):
                continue
            ext = path.suffix.lower()
            if ext not in media_exts:
                continue
            try:
                stat = path.stat()
                rel = str(path.resolve().relative_to(base)).replace("\\", "/")
            except Exception:
                continue

            kind = (
                "subtitle" if ext in (".srt", ".vtt", ".ass")
                else "audio" if ext in (".mp3", ".m4a", ".opus", ".wav")
                else "video"
            )
            folder = str(Path(rel).parent)
            results.append(
                {
                    "name": path.name,
                    "path": rel,
                    "folder": "" if folder == "." else folder,
                    "kind": kind,
                    "ext": ext.lstrip(".").upper(),
                    "size_bytes": stat.st_size,
                    "size_text": format_bytes(stat.st_size),
                    "mtime": stat.st_mtime,
                }
            )

        results.sort(key=lambda f: f["mtime"], reverse=True)
        return results

    def resolve_safe_file(self, rel_path: str) -> Path:
        """Resolve a user-supplied relative path strictly inside download_dir."""
        base = self.get_download_dir().resolve()
        candidate = (base / rel_path).resolve()
        if base not in candidate.parents:
            raise ValueError("مسار ملف غير مسموح به.")
        if not candidate.exists() or not candidate.is_file():
            raise FileNotFoundError("الملف غير موجود.")
        return candidate

    def delete_file(self, rel_path: str) -> None:
        target = self.resolve_safe_file(rel_path)
        target.unlink()
        # Clean up empty playlist subfolder if now empty
        base = self.get_download_dir().resolve()
        parent = target.parent
        if parent != base and parent.exists() and not any(parent.iterdir()):
            try:
                parent.rmdir()
            except OSError:
                pass

    def shutdown(self) -> None:
        self._stop_event.set()
        self._wake.set()
        with self._lock:
            proc = self._active_proc
        if proc is not None:
            self._terminate_process(proc)
