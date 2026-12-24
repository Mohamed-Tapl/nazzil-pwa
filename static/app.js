/* Nazzil PWA Frontend Controller */
(() => {
  "use strict";

  const state = {
    tab: "download",
    media: null,
    selectedQuality: "1080",
    selectedQualityLabel: "Full HD (1080p)",
    container: "mp4",
    subMode: "none",
    subFormat: "srt",
    selectedSubLangs: new Set(),
    selectedSubHasAuto: false,
    selectedPlaylistIndices: new Set(),
    queue: { paused: false, active_id: null, items: [], counts: { active: 0, waiting: 0, completed: 0, failed: 0 } },
    files: [],
    fileFilter: "all",
    settings: null,
    health: null,
    deferredInstallPrompt: null,
    sse: null,
  };

  const $ = (id) => document.getElementById(id);

  // -------------------- Utilities --------------------

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  async function api(path, options = {}) {
    const opts = {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    };
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `خطأ في الاتصال (${res.status})`);
    }
    return data;
  }

  // -------------------- Theme & PWA Install --------------------

  function initTheme() {
    const saved = localStorage.getItem("nazzil_theme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = saved || (prefersDark ? "dark" : "light");
    applyTheme(theme);

    $("themeToggleBtn").addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "light";
      const next = current === "dark" ? "light" : "dark";
      applyTheme(next);
      localStorage.setItem("nazzil_theme", next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const icon = $("themeIcon");
    if (theme === "dark") {
      icon.innerHTML = `<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>`;
    } else {
      icon.innerHTML = `<path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"/>`;
    }
  }

  function initPWA() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $("installBtn").classList.remove("hidden");
    });

    $("installBtn").addEventListener("click", async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === "accepted") {
        showToast("تم تثبيت تطبيق نزّل على الشاشة الرئيسية");
      }
      state.deferredInstallPrompt = null;
      $("installBtn").classList.add("hidden");
    });
  }

  // -------------------- Navigation --------------------

  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll(".view-section").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${tabName}`);
    });
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    if (tabName === "files") loadFiles();
    if (tabName === "settings") loadHealthAndSettings();
  }

  function initNavigation() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    const goExtBtn = $("goExtSetupBtn");
    if (goExtBtn) {
      goExtBtn.addEventListener("click", () => {
        switchTab("settings");
        const card = $("extSetupCard");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  // -------------------- Health & Settings --------------------

  async function loadHealthAndSettings() {
    try {
      const [health, settings] = await Promise.all([api("/api/health"), api("/api/settings")]);
      state.health = health;
      state.settings = settings;
      state.container = settings.default_container || "mp4";
      state.subFormat = settings.default_sub_format || "srt";
      renderHealthWarning(health);
      renderDiagnostics(health);
      renderSettingsForm(settings);
      $("filesPathHint").textContent = `مجلد الحفظ: ${health.download_dir}`;
    } catch (err) {
      $("connDot").className = "conn-dot offline";
    }
  }

  function renderHealthWarning(health) {
    const warn = $("envWarning");
    const msgs = [];
    if (!health.yt_dlp_available) {
      msgs.push("أداة yt-dlp غير مثبتة بعد — شغّل: pip install -U yt-dlp في Termux.");
    }
    if (!health.ffmpeg_available) {
      msgs.push("أداة ffmpeg غير مثبتة — ستعمل الجودات المدمجة فقط حتى تثبّت: pkg install ffmpeg (مطلوبة لدقة 1080p/4K ودمج الترجمة).");
    }
    if (msgs.length) {
      warn.textContent = msgs.join(" ");
      warn.classList.remove("hidden");
    } else {
      warn.classList.add("hidden");
    }
  }

  function renderDiagnostics(h) {
    const items = [
      { k: "محرك yt-dlp", v: h.yt_dlp_available ? `مثبّت (${h.yt_dlp_version || "جاهز"})` : "غير مثبّت" },
      { k: "محرك FFmpeg (4K/دمج)", v: h.ffmpeg_available ? "متاح وجاهز" : "غير مثبّت" },
      { k: "البيئة", v: h.termux ? "Android Termux" : "Linux / Desktop" },
      { k: "مجلد التنزيلات", v: h.download_dir },
    ];
    $("diagGrid").innerHTML = items
      .map((i) => `<div class="diag-item"><div class="diag-k">${esc(i.k)}</div><div class="diag-v">${esc(i.v)}</div></div>`)
      .join("");
  }

  function renderSettingsForm(s) {
    $("setDownloadDir").value = s.download_dir || "";
    $("setDefaultQuality").value = s.default_quality || "1080";
    $("setPlaylistDelay").value = s.playlist_delay_sec ?? 2;
    $("setCookies").value = "";
    $("cookiesStatusHint").textContent = s.has_cookies
      ? "يوجد ملف cookies.txt محفوظ حالياً."
      : "لا يوجد ملف كوكيز محفوظ.";
    $("clearCookiesBtn").classList.toggle("hidden", !s.has_cookies);
  }

  function initSettingsForm() {
    $("settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        download_dir: $("setDownloadDir").value.trim(),
        default_quality: $("setDefaultQuality").value,
        playlist_delay_sec: parseFloat($("setPlaylistDelay").value || "2"),
      };
      const cookiesText = $("setCookies").value.trim();
      if (cookiesText) {
        payload.cookies_text = cookiesText;
      }
      try {
        const updated = await api("/api/settings", { method: "POST", body: JSON.stringify(payload) });
        state.settings = updated;
        renderSettingsForm(updated);
        loadHealthAndSettings();
        showToast("تم حفظ الإعدادات بنجاح");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("clearCookiesBtn").addEventListener("click", async () => {
      try {
        const updated = await api("/api/settings", {
          method: "POST",
          body: JSON.stringify({ cookies_text: "" }),
        });
        state.settings = updated;
        renderSettingsForm(updated);
        showToast("تم حذف ملف الكوكيز");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  // -------------------- Inspection & Download Form --------------------

  function initInspectForm() {
    const input = $("urlInput");
    const clearBtn = $("clearUrlBtn");

    input.addEventListener("input", () => {
      clearBtn.classList.toggle("hidden", !input.value.trim());
    });

    clearBtn.addEventListener("click", () => {
      input.value = "";
      clearBtn.classList.add("hidden");
      $("inspectError").classList.add("hidden");
      $("resultCard").classList.add("hidden");
      state.media = null;
      input.focus();
    });

    input.addEventListener("paste", () => {
      setTimeout(() => {
        const val = input.value.trim();
        clearBtn.classList.toggle("hidden", !val);
        if (/https?:\/\/\S+/i.test(val)) {
          runInspect("auto");
        }
      }, 50);
    });

    $("pasteBtn").addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          input.value = text.trim();
          clearBtn.classList.remove("hidden");
          if (/https?:\/\/\S+/i.test(input.value)) {
            runInspect("auto");
          } else {
            showToast("تم لصق النص");
          }
        } else {
          showToast("الحافظة فارغة");
        }
      } catch {
        showToast("اضغط مطولاً داخل الخانة للصق الرابط");
        input.focus();
      }
    });

    $("inspectForm").addEventListener("submit", (e) => {
      e.preventDefault();
      runInspect("auto");
    });

    $("loadFullPlaylistBtn").addEventListener("click", () => runInspect("playlist"));

    $("selectAllBtn").addEventListener("click", () => {
      if (!state.media || state.media.type !== "playlist") return;
      state.selectedPlaylistIndices = new Set(state.media.entries.map((e) => e.index));
      renderPlaylistEntries();
      updateStartButtonLabel();
    });

    $("deselectAllBtn").addEventListener("click", () => {
      state.selectedPlaylistIndices.clear();
      renderPlaylistEntries();
      updateStartButtonLabel();
    });

    // Container segmented buttons
    document.querySelectorAll("[data-container]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.container = btn.dataset.container;
        document.querySelectorAll("[data-container]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
      });
    });

    // Subtitle mode segmented buttons
    document.querySelectorAll("[data-sub-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.subMode = btn.dataset.subMode;
        document.querySelectorAll("[data-sub-mode]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        const showSubs = state.subMode !== "none";
        $("subLangsPanel").classList.toggle("hidden", !showSubs);
        // Auto-select Arabic or first language when enabling subtitles if none selected
        if (showSubs && state.selectedSubLangs.size === 0 && state.media && state.media.subtitles.length) {
          const ar = state.media.subtitles.find((s) => s.code === "ar" || s.code.startsWith("ar-"));
          const pick = ar || state.media.subtitles[0];
          state.selectedSubLangs.add(`${pick.code}|${pick.auto ? "1" : "0"}`);
          renderSubChips();
        }
        updateStartButtonLabel();
      });
    });

    // Subtitle format buttons
    document.querySelectorAll("[data-sub-fmt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.subFormat = btn.dataset.subFmt;
        document.querySelectorAll("[data-sub-fmt]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
      });
    });

    $("subSearchInput").addEventListener("input", () => renderSubChips());

    $("startDownloadBtn").addEventListener("click", submitDownload);
  }

  async function runInspect(playlistMode = "auto") {
    const url = $("urlInput").value.trim();
    if (!url) return;

    const btn = $("inspectBtn");
    const spinner = $("inspectSpinner");
    const label = $("inspectBtnLabel");
    const errBox = $("inspectError");

    errBox.classList.add("hidden");
    btn.disabled = true;
    spinner.classList.remove("hidden");
    label.textContent = playlistMode === "playlist" ? "جاري جلب قائمة التشغيل..." : "جاري فحص الرابط...";

    try {
      const data = await api("/api/inspect", {
        method: "POST",
        body: JSON.stringify({ url, playlist_mode: playlistMode }),
      });
      state.media = data;
      state.selectedSubLangs.clear();
      state.subMode = "none";
      document.querySelectorAll("[data-sub-mode]").forEach((b) =>
        b.classList.toggle("active", b.dataset.subMode === "none")
      );
      $("subLangsPanel").classList.add("hidden");
      $("subSearchInput").value = "";

      // Pick default quality that exists in list
      const defQ = (state.settings && state.settings.default_quality) || "1080";
      const match = data.qualities.find((q) => q.id === defQ) || data.qualities[0];
      state.selectedQuality = match ? match.id : "best";
      state.selectedQualityLabel = match ? match.label : "أفضل جودة";

      if (data.type === "playlist") {
        state.selectedPlaylistIndices = new Set((data.entries || []).map((e) => e.index));
      } else {
        state.selectedPlaylistIndices.clear();
      }

      renderInspectionResult(data);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
      $("resultCard").classList.add("hidden");
    } finally {
      btn.disabled = false;
      spinner.classList.add("hidden");
      label.textContent = "فحص الرابط وجلب الجودات";
    }
  }

  function renderInspectionResult(data) {
    $("resultCard").classList.remove("hidden");

    const thumb = $("mediaThumb");
    if (data.thumbnail) {
      thumb.src = data.thumbnail;
      thumb.parentElement.classList.remove("hidden");
    } else {
      thumb.parentElement.classList.add("hidden");
    }

    const dur = $("mediaDuration");
    if (data.type === "playlist") {
      dur.textContent = `${data.count} فيديو`;
      dur.classList.remove("hidden");
    } else if (data.duration_text) {
      dur.textContent = data.duration_text;
      dur.classList.remove("hidden");
    } else {
      dur.classList.add("hidden");
    }

    $("mediaTitle").textContent = data.title;

    const tags = [];
    if (data.type === "playlist") {
      tags.push(`<span class="tag tag-accent">قائمة تشغيل (${data.count} فيديو)</span>`);
    }
    if (data.site) tags.push(`<span class="tag">${esc(data.site)}</span>`);
    if (data.uploader) tags.push(`<span>${esc(data.uploader)}</span>`);
    $("mediaSubmeta").innerHTML = tags.join("");

    $("playlistSwitchBanner").classList.toggle("hidden", !data.has_playlist_option);
    $("playlistNotice").classList.toggle("hidden", data.type !== "playlist");
    $("playlistBox").classList.toggle("hidden", data.type !== "playlist");

    if (data.type === "playlist") {
      renderPlaylistEntries();
    }

    renderQualityGrid(data.qualities || []);
    renderSubChips();

    const subsCount = (data.subtitles || []).length;
    $("subCountHint").textContent = subsCount ? `${subsCount} لغة متاحة` : "لا توجد ترجمة";
    $("noSubsHint").classList.toggle("hidden", subsCount > 0);

    updateStartButtonLabel();
    $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderPlaylistEntries() {
    const entries = (state.media && state.media.entries) || [];
    $("playlistCountLabel").textContent = `المحدد: ${state.selectedPlaylistIndices.size} من ${entries.length} فيديو`;
    $("playlistList").innerHTML = entries
      .map((entry) => {
        const checked = state.selectedPlaylistIndices.has(entry.index) ? "checked" : "";
        return `
          <label class="playlist-row">
            <input type="checkbox" data-pl-idx="${entry.index}" ${checked} />
            <span class="playlist-idx">#${entry.index}</span>
            <span class="playlist-row-title">${esc(entry.title)}</span>
            ${entry.duration_text ? `<span class="playlist-row-dur">${esc(entry.duration_text)}</span>` : ""}
          </label>
        `;
      })
      .join("");

    $("playlistList").querySelectorAll("input[data-pl-idx]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const idx = parseInt(cb.dataset.plIdx, 10);
        if (cb.checked) state.selectedPlaylistIndices.add(idx);
        else state.selectedPlaylistIndices.delete(idx);
        $("playlistCountLabel").textContent = `المحدد: ${state.selectedPlaylistIndices.size} من ${entries.length} فيديو`;
        updateStartButtonLabel();
      });
    });
  }

  function renderQualityGrid(qualities) {
    const grid = $("qualityGrid");
    grid.innerHTML = qualities
      .map((q) => {
        const sel = q.id === state.selectedQuality ? "selected" : "";
        return `
          <button type="button" class="quality-opt ${sel}" data-qid="${esc(q.id)}" data-qlabel="${esc(q.label)}" data-qtype="${esc(q.type)}">
            <div class="quality-top">
              <span class="quality-badge">${esc(q.badge)}</span>
              ${q.fps && q.fps > 30 ? `<span class="quality-fps">${q.fps}fps</span>` : ""}
            </div>
            <span class="quality-label">${esc(q.label)}</span>
            ${q.size_text ? `<span class="quality-size">~ ${esc(q.size_text)}</span>` : ""}
          </button>
        `;
      })
      .join("");

    grid.querySelectorAll(".quality-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedQuality = btn.dataset.qid;
        state.selectedQualityLabel = btn.dataset.qlabel;
        grid.querySelectorAll(".quality-opt").forEach((b) => b.classList.toggle("selected", b === btn));
        $("containerSection").classList.toggle("hidden", btn.dataset.qtype === "audio");
      });
    });

    const selectedObj = qualities.find((q) => q.id === state.selectedQuality);
    $("containerSection").classList.toggle("hidden", !!(selectedObj && selectedObj.type === "audio"));
  }

  function renderSubChips() {
    const subs = (state.media && state.media.subtitles) || [];
    const query = ($("subSearchInput").value || "").trim().toLowerCase();
    const filtered = query
      ? subs.filter((s) => s.label.toLowerCase().includes(query) || s.code.toLowerCase().includes(query))
      : subs;

    const wrap = $("subChips");
    wrap.innerHTML = filtered
      .map((s) => {
        const key = `${s.code}|${s.auto ? "1" : "0"}`;
        const sel = state.selectedSubLangs.has(key) ? "selected" : "";
        return `
          <button type="button" class="sub-chip ${sel}" data-sub-key="${esc(key)}">
            <span>${esc(s.label)}</span>
            <span class="sub-chip-kind">${s.auto ? "تلقائية" : "أصلية"}</span>
          </button>
        `;
      })
      .join("");

    wrap.querySelectorAll(".sub-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.subKey;
        if (state.selectedSubLangs.has(key)) state.selectedSubLangs.delete(key);
        else state.selectedSubLangs.add(key);
        btn.classList.toggle("selected", state.selectedSubLangs.has(key));
      });
    });
  }

  function updateStartButtonLabel() {
    const btn = $("startDownloadBtn");
    if (!state.media) return;
    if (state.media.type === "playlist") {
      const n = state.selectedPlaylistIndices.size;
      btn.disabled = n === 0;
      btn.textContent =
        state.subMode === "only"
          ? `إضافة ترجمة ${n} فيديو للطابور (واحد تلو الآخر)`
          : `إضافة ${n} فيديو للطابور (واحد تلو الآخر)`;
    } else {
      btn.disabled = false;
      btn.textContent = state.subMode === "only" ? "تنزيل الترجمة فقط" : "ابدأ التنزيل الآن";
    }
  }

  async function submitDownload() {
    if (!state.media) return;

    const subLangs = [];
    let hasAuto = false;
    state.selectedSubLangs.forEach((key) => {
      const [code, autoFlag] = key.split("|");
      if (code && !subLangs.includes(code)) subLangs.push(code);
      if (autoFlag === "1") hasAuto = true;
    });

    if (state.subMode !== "none" && subLangs.length === 0) {
      showToast("اختر لغة ترجمة واحدة على الأقل أو اختر بدون ترجمة");
      return;
    }

    const payload = {
      quality: state.selectedQuality,
      quality_label: state.selectedQualityLabel,
      container: state.container,
      subtitle_mode: state.subMode,
      subtitle_langs: subLangs,
      subtitle_auto: hasAuto,
      subtitle_format: state.subFormat,
    };

    if (state.media.type === "playlist") {
      const chosen = (state.media.entries || []).filter((e) => state.selectedPlaylistIndices.has(e.index));
      if (!chosen.length) {
        showToast("اختر فيديو واحداً على الأقل من القائمة");
        return;
      }
      payload.playlist_title = state.media.title;
      payload.items = chosen.map((e) => ({
        url: e.url,
        title: e.title,
        thumbnail: e.thumbnail,
        uploader: e.uploader,
        duration_text: e.duration_text,
      }));
    } else {
      payload.url = state.media.url;
      payload.title = state.media.title;
      payload.thumbnail = state.media.thumbnail;
      payload.uploader = state.media.uploader;
      payload.duration_text = state.media.duration_text;
    }

    const btn = $("startDownloadBtn");
    btn.disabled = true;
    try {
      const res = await api("/api/queue/add", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      showToast(
        res.count > 1
          ? `تمت إضافة ${res.count} فيديو للطابور (سيتم التنزيل واحداً تلو الآخر)`
          : "تمت إضافة التنزيل إلى الطابور"
      );
      switchTab("queue");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  // -------------------- Queue & Live SSE --------------------

  function initQueueControls() {
    $("togglePauseBtn").addEventListener("click", async () => {
      try {
        const endpoint = state.queue.paused ? "/api/queue/resume" : "/api/queue/pause";
        const data = await api(endpoint, { method: "POST" });
        state.queue = data;
        renderQueue();
        showToast(data.paused ? "تم إيقاف الطابور مؤقتاً" : "تم استئناف الطابور");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("clearFinishedBtn").addEventListener("click", async () => {
      try {
        const res = await api("/api/queue/clear", { method: "POST" });
        showToast(res.removed ? `تم مسح ${res.removed} عنصر` : "لا توجد عناصر مكتملة للمسح");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function disconnectSSE() {
    if (state.sse) {
      try { state.sse.close(); } catch {}
      state.sse = null;
    }
  }

  function connectSSE() {
    disconnectSSE();
    const dot = $("connDot");
    const es = new EventSource("/api/events");
    state.sse = es;

    es.onopen = () => {
      dot.className = "conn-dot online";
      const warn = $("envWarning");
      if (warn && warn.dataset.offlineMsg === "1") {
        warn.classList.add("hidden");
        warn.dataset.offlineMsg = "0";
      }
    };

    es.addEventListener("queue", (ev) => {
      try {
        state.queue = JSON.parse(ev.data);
        renderQueue();
      } catch {}
    });

    es.addEventListener("progress", (ev) => {
      try {
        const updated = JSON.parse(ev.data);
        const idx = state.queue.items.findIndex((i) => i.id === updated.id);
        if (idx >= 0) {
          state.queue.items[idx] = updated;
          patchQueueItemProgress(updated);
        }
      } catch {}
    });

    es.onerror = () => {
      dot.className = "conn-dot offline";
      const warn = $("envWarning");
      if (warn && warn.classList.contains("hidden")) {
        warn.textContent = "الخادم المحلي في Termux غير متصل حالياً. افتح Termux وتأكد أن أمر nazzil يعمل في الخلفية.";
        warn.dataset.offlineMsg = "1";
        warn.classList.remove("hidden");
      }
    };
  }

  window.addEventListener("pagehide", disconnectSSE);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      disconnectSSE();
    } else {
      connectSSE();
      loadHealthAndSettings();
    }
  });

  function patchQueueItemProgress(item) {
    const card = document.querySelector(`[data-qid-card="${item.id}"]`);
    if (!card) {
      renderQueue();
      return;
    }
    const fill = card.querySelector(".progress-fill");
    const pctEl = card.querySelector(".q-pct");
    const phaseEl = card.querySelector(".q-phase");
    const speedEl = card.querySelector(".q-speed");
    if (fill) fill.style.width = `${Math.min(100, Math.max(0, item.progress || 0)).toFixed(1)}%`;
    if (pctEl) pctEl.textContent = `${(item.progress || 0).toFixed(1)}%`;
    if (phaseEl) phaseEl.textContent = item.phase_text || "";
    if (speedEl) {
      const parts = [item.downloaded_text, item.speed, item.eta ? `متبقي ${item.eta}` : ""].filter(Boolean);
      speedEl.textContent = parts.join(" • ");
    }
  }

  function statusTag(status) {
    switch (status) {
      case "downloading":
      case "merging":
        return `<span class="tag tag-accent">جاري الآن</span>`;
      case "queued":
        return `<span class="tag tag-warn">في الانتظار</span>`;
      case "completed":
        return `<span class="tag tag-success">مكتمل</span>`;
      case "failed":
        return `<span class="tag tag-danger">فشل</span>`;
      case "canceled":
        return `<span class="tag">ملغى</span>`;
      default:
        return `<span class="tag">${esc(status)}</span>`;
    }
  }

  function renderQueue() {
    const { items, counts, paused } = state.queue;
    $("statActive").textContent = counts.active;
    $("statWaiting").textContent = counts.waiting;
    $("statCompleted").textContent = counts.completed;
    $("statFailed").textContent = counts.failed;

    const pendingTotal = counts.active + counts.waiting;
    const badge = $("queueNavBadge");
    badge.textContent = pendingTotal;
    badge.classList.toggle("hidden", pendingTotal === 0);

    $("togglePauseBtn").textContent = paused ? "استئناف الطابور" : "إيقاف مؤقت";
    $("queueStatusSub").textContent = paused
      ? "الطابور متوقف مؤقتاً (لن يبدأ الفيديو التالي حتى تستأنف)."
      : "يعمل فيديو واحد فقط في المرة لضمان الاستقرار ومنع الأخطاء.";

    const list = $("queueList");
    if (!items.length) {
      list.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></svg>
          </div>
          <p class="empty-title">طابور التنزيل فارغ</p>
          <p class="empty-desc">الصق أي رابط فيديو أو قائمة تشغيل من تبويب "تنزيل" ليبدأ التحميل هنا.</p>
        </div>
      `;
      return;
    }

    // Order display: active first, then queued FIFO, then recent finished (newest first)
    const activeItems = items.filter((i) => i.status === "downloading" || i.status === "merging");
    const queuedItems = items.filter((i) => i.status === "queued");
    const doneItems = items
      .filter((i) => !["downloading", "merging", "queued"].includes(i.status))
      .slice()
      .reverse();
    const ordered = [...activeItems, ...queuedItems, ...doneItems];

    let waitPos = 0;
    list.innerHTML = ordered
      .map((item) => {
        const isActive = item.status === "downloading" || item.status === "merging";
        if (item.status === "queued") waitPos += 1;
        const pct = Math.min(100, Math.max(0, item.progress || 0));
        const fillClass = item.status === "completed" ? "done" : item.status === "failed" ? "failed" : "";
        const statsParts = [item.downloaded_text, item.speed, item.eta ? `متبقي ${item.eta}` : ""].filter(Boolean);
        const subTag =
          item.subtitle_mode !== "none" && item.subtitle_langs.length
            ? `<span class="tag">ترجمة: ${esc(item.subtitle_langs.join(", "))}</span>`
            : "";
        const plTag = item.playlist_title
          ? `<span class="tag">${esc(item.playlist_title)} (${item.playlist_index}/${item.playlist_total})</span>`
          : "";
        const waitTag = item.status === "queued" ? `<span class="tag">الدور #${waitPos}</span>` : "";

        const actions = [];
        if (isActive || item.status === "queued") {
          actions.push(`<button class="btn btn-danger-soft btn-sm" type="button" data-q-cancel="${esc(item.id)}">إلغاء</button>`);
        }
        if (item.status === "failed" || item.status === "canceled") {
          actions.push(`<button class="btn btn-primary btn-sm" type="button" data-q-retry="${esc(item.id)}">إعادة المحاولة</button>`);
        }
        if (item.status === "completed" && item.output_file) {
          actions.push(
            `<a class="btn btn-secondary btn-sm" style="text-decoration:none;" href="/api/files/download?path=${encodeURIComponent(item.output_file)}&download=1">حفظ الملف</a>`
          );
        }
        if (!isActive) {
          actions.push(`<button class="btn btn-secondary btn-sm" type="button" data-q-remove="${esc(item.id)}">إزالة</button>`);
        }

        return `
          <article class="q-item ${isActive ? "is-active" : ""}" data-qid-card="${esc(item.id)}">
            <div class="q-top">
              <h3 class="q-title">${esc(item.title)}</h3>
              ${statusTag(item.status)}
            </div>
            <div class="q-meta">
              <span class="tag">${esc(item.quality_label)}</span>
              ${plTag}
              ${waitTag}
              ${subTag}
            </div>
            <div class="progress-track">
              <div class="progress-fill ${fillClass}" style="width:${pct.toFixed(1)}%"></div>
            </div>
            <div class="q-stats-row">
              <span class="q-phase">${esc(item.phase_text)}</span>
              <span class="q-speed" dir="ltr">${esc(statsParts.join(" • "))}</span>
              <strong class="q-pct" dir="ltr">${pct.toFixed(1)}%</strong>
            </div>
            ${item.error ? `<div class="q-error">${esc(item.error)}</div>` : ""}
            ${actions.length ? `<div class="q-actions">${actions.join("")}</div>` : ""}
          </article>
        `;
      })
      .join("");

    list.querySelectorAll("[data-q-cancel]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/queue/${btn.dataset.qCancel}/cancel`, { method: "POST" }).catch((e) => showToast(e.message));
      });
    });
    list.querySelectorAll("[data-q-retry]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/queue/${btn.dataset.qRetry}/retry`, { method: "POST" }).catch((e) => showToast(e.message));
      });
    });
    list.querySelectorAll("[data-q-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/queue/${btn.dataset.qRemove}`, { method: "DELETE" }).catch((e) => showToast(e.message));
      });
    });
  }

  // -------------------- Files Library --------------------

  function initFilesView() {
    $("refreshFilesBtn").addEventListener("click", loadFiles);
    document.querySelectorAll("[data-file-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fileFilter = btn.dataset.fileFilter;
        document.querySelectorAll("[data-file-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderFiles();
      });
    });

    $("closeModalBtn").addEventListener("click", closeModal);
    $("previewModal").addEventListener("click", (e) => {
      if (e.target === $("previewModal")) closeModal();
    });
  }

  async function loadFiles() {
    try {
      const data = await api("/api/files");
      state.files = data.files || [];
      renderFiles();
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderFiles() {
    const filtered =
      state.fileFilter === "all"
        ? state.files
        : state.files.filter((f) => f.kind === state.fileFilter);

    const wrap = $("filesList");
    if (!filtered.length) {
      wrap.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
          </div>
          <p class="empty-title">لا توجد ملفات هنا بعد</p>
          <p class="empty-desc">ستظهر الفيديوهات والترجمات المحمّلة هنا تلقائياً فور اكتمالها.</p>
        </div>
      `;
      return;
    }

    wrap.innerHTML = filtered
      .map((f) => {
        const dlUrl = `/api/files/download?path=${encodeURIComponent(f.path)}&download=1`;
        return `
          <div class="file-row">
            <div class="file-info">
              <p class="file-name">${esc(f.name)}</p>
              <div class="file-sub">
                <span class="tag">${esc(f.ext)}</span>
                <span dir="ltr">${esc(f.size_text)}</span>
                ${f.folder ? `<span class="tag tag-accent">${esc(f.folder)}</span>` : ""}
              </div>
            </div>
            <div class="file-actions">
              <button class="btn btn-secondary btn-sm" type="button" data-f-preview="${esc(f.path)}" data-f-kind="${esc(f.kind)}" data-f-name="${esc(f.name)}">فتح</button>
              <a class="btn btn-primary btn-sm" style="text-decoration:none;" href="${dlUrl}">حفظ</a>
              <button class="btn btn-danger-soft btn-sm" type="button" data-f-del="${esc(f.path)}">حذف</button>
            </div>
          </div>
        `;
      })
      .join("");

    wrap.querySelectorAll("[data-f-preview]").forEach((btn) => {
      btn.addEventListener("click", () =>
        openPreview(btn.dataset.fPreview, btn.dataset.fKind, btn.dataset.fName)
      );
    });

    wrap.querySelectorAll("[data-f-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("هل تريد حذف هذا الملف نهائياً؟")) return;
        try {
          await api(`/api/files?path=${encodeURIComponent(btn.dataset.fDel)}`, { method: "DELETE" });
          showToast("تم حذف الملف");
          loadFiles();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  async function openPreview(relPath, kind, name) {
    const modal = $("previewModal");
    const body = $("modalBody");
    $("modalTitle").textContent = name;
    const streamUrl = `/api/files/download?path=${encodeURIComponent(relPath)}`;

    if (kind === "video") {
      body.innerHTML = `<video controls playsinline autoplay src="${streamUrl}"></video>`;
    } else if (kind === "audio") {
      body.innerHTML = `<audio controls autoplay src="${streamUrl}"></audio>`;
    } else {
      body.innerHTML = `<p class="section-desc">جاري تحميل الترجمة...</p>`;
      try {
        const res = await fetch(streamUrl);
        const text = await res.text();
        body.innerHTML = `<pre>${esc(text)}</pre>`;
      } catch {
        body.innerHTML = `<p class="section-desc">تعذر عرض ملف الترجمة.</p>`;
      }
    }
    modal.classList.remove("hidden");
  }

  function closeModal() {
    $("previewModal").classList.add("hidden");
    $("modalBody").innerHTML = "";
  }

  // -------------------- Android Share Target --------------------

  function handleSharedIntent() {
    const params = new URLSearchParams(window.location.search);
    const shared = params.get("url") || params.get("text") || "";
    const match = shared.match(/https?:\/\/[^\s<>"']+/);
    if (match) {
      $("urlInput").value = match[0];
      $("clearUrlBtn").classList.remove("hidden");
      window.history.replaceState({}, "", "/");
      runInspect("auto");
    }
  }

  // -------------------- Boot --------------------

  document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    initPWA();
    initNavigation();
    initInspectForm();
    initQueueControls();
    initFilesView();
    initSettingsForm();
    loadHealthAndSettings();
    connectSSE();
    handleSharedIntent();
  });
})();
