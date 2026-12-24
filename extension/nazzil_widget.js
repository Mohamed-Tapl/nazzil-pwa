/* Nazzil In-Page Floating Downloader Widget (Shadow DOM, Mobile-First Arabic RTL) */
(() => {
  "use strict";

  if (window.top !== window.self) return;
  if (window.__NAZZIL_WIDGET_ACTIVE__) return;
  const hostLoc = window.location.host;
  if (hostLoc === "127.0.0.1:8765" || hostLoc === "localhost:8765") return;
  window.__NAZZIL_WIDGET_ACTIVE__ = true;

  const BASE_URL = window.__NAZZIL_BASE_URL__ || "http://127.0.0.1:8765";

  const KNOWN_VIDEO_HOSTS = [
    "youtube.com",
    "youtu.be",
    "tiktok.com",
    "instagram.com",
    "facebook.com",
    "fb.watch",
    "twitter.com",
    "x.com",
    "vimeo.com",
    "dailymotion.com",
    "twitch.tv",
    "reddit.com",
    "soundcloud.com",
    "bilibili.com",
    "rumble.com",
    "vk.com",
    "ok.ru",
    "streamable.com",
  ];

  function apiCall(method, path, body) {
    if (typeof window.__NAZZIL_TRANSPORT__ === "function") {
      return window.__NAZZIL_TRANSPORT__(method, path, body);
    }
    return fetch(BASE_URL + path, {
      method: method || "GET",
      headers: { "Content-Type": "application/json", "X-Nazzil-Client": "widget" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      return d;
    });
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isKnownVideoSite() {
    const h = window.location.hostname.toLowerCase();
    return KNOWN_VIDEO_HOSTS.some((d) => h === d || h.endsWith("." + d));
  }

  function pageHasMediaElement() {
    const vids = document.querySelectorAll("video");
    for (const v of vids) {
      if (v.src || v.currentSrc || v.querySelector("source")) return true;
      if (v.videoWidth > 120 || v.clientWidth > 150) return true;
    }
    return false;
  }

  function isFeedOnlyUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      const h = u.hostname.toLowerCase();
      const p = u.pathname.replace(/\/+$/, "") || "/";
      if (h.includes("youtube.com")) {
        if (p === "/" || p === "/feed/subscriptions" || p === "/feed/trending" || p === "/results") {
          return !u.searchParams.has("v") && !u.searchParams.has("list");
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  const state = {
    mounted: false,
    drawerOpen: false,
    dismissedForUrl: "",
    online: false,
    lastUrl: window.location.href,
    customUrl: "",
    inspecting: false,
    submitting: false,
    media: null,
    selectedQuality: "1080",
    selectedQualityLabel: "Full HD (1080p)",
    subMode: "none",
    subFormat: "srt",
    selectedSubs: new Set(),
    selectedPlaylist: new Set(),
    error: "",
    toast: "",
    activeSummary: null,
    pollTimer: null,
  };

  let hostEl = null;
  let shadow = null;

  const STYLES = `
    :host {
      all: initial;
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
      direction: rtl;
    }
    *, *::before, *::after {
      box-sizing: border-box;
      -webkit-tap-highlight-color: transparent;
    }
    .fab-wrap {
      position: fixed;
      bottom: 76px;
      left: 14px;
      z-index: 2147483645;
      display: flex;
      align-items: center;
      gap: 5px;
      direction: rtl;
    }
    .fab-wrap.hidden {
      display: none !important;
    }
    .fab-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 44px;
      padding: 0 15px;
      border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.18);
      background: #0d9488;
      color: #ffffff;
      font-size: 14px;
      font-weight: 700;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32);
      cursor: pointer;
      transition: transform 0.14s ease, background 0.16s ease;
    }
    .fab-btn:active {
      transform: scale(0.95);
    }
    .fab-close {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      border: 1px solid rgba(255,255,255,0.16);
      background: rgba(20, 24, 28, 0.82);
      color: #d5dce0;
      font-size: 12px;
      display: grid;
      place-items: center;
      cursor: pointer;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      background: rgba(8, 10, 12, 0.62);
      backdrop-filter: blur(4px);
      -webkit-backdrop-filter: blur(4px);
      z-index: 2147483646;
      display: flex;
      align-items: flex-end;
      justify-content: center;
    }
    .backdrop.hidden {
      display: none !important;
    }
    .sheet {
      width: 100%;
      max-width: 560px;
      max-height: 86dvh;
      background: #171a1d;
      color: #f2f4f6;
      border-top-left-radius: 22px;
      border-top-right-radius: 22px;
      border: 1px solid #2b3137;
      box-shadow: 0 -10px 34px rgba(0,0,0,0.5);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      direction: rtl;
      text-align: right;
    }
    .sheet-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 13px 16px;
      border-bottom: 1px solid #272c31;
      background: #1b1f23;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 9px;
    }
    .brand-icon {
      width: 30px;
      height: 30px;
      border-radius: 9px;
      background: #0d9488;
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 15px;
    }
    .brand-title {
      font-size: 15px;
      font-weight: 700;
      margin: 0;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: #a3adb5;
      margin-top: 1px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #ef4444;
    }
    .dot.ok {
      background: #22c55e;
    }
    .head-actions {
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .mini-link {
      height: 32px;
      padding: 0 10px;
      border-radius: 9px;
      border: 1px solid #30373e;
      background: #23282d;
      color: #e2e8ec;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      cursor: pointer;
    }
    .close-btn {
      width: 32px;
      height: 32px;
      border-radius: 9px;
      border: 1px solid #30373e;
      background: #23282d;
      color: #e2e8ec;
      font-size: 15px;
      cursor: pointer;
    }
    .sheet-body {
      padding: 14px 16px 20px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .url-row {
      display: flex;
      gap: 7px;
      align-items: center;
    }
    .url-input {
      flex: 1;
      min-width: 0;
      height: 38px;
      padding: 0 11px;
      border-radius: 10px;
      border: 1px solid #2f363d;
      background: #21262b;
      color: #f2f4f6;
      font-size: 12.5px;
      direction: ltr;
      text-align: left;
      outline: none;
    }
    .url-input:focus {
      border-color: #14b8a6;
    }
    .sec-label {
      font-size: 12.5px;
      font-weight: 700;
      color: #b4bec6;
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .quick-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    .q-fast {
      padding: 10px 11px;
      border-radius: 11px;
      border: 1px solid #2e353c;
      background: #21262b;
      color: #f2f4f6;
      text-align: right;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 13px;
      font-weight: 700;
      transition: border-color 0.14s ease, background 0.14s ease;
    }
    .q-fast:hover, .q-fast:active {
      border-color: #14b8a6;
      background: rgba(20, 184, 166, 0.14);
    }
    .q-fast span.badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 6px;
      background: #2d343b;
      color: #5eead4;
      direction: ltr;
    }
    .btn {
      min-height: 42px;
      padding: 0 14px;
      border-radius: 11px;
      border: 1px solid transparent;
      font-size: 13.5px;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      width: 100%;
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .btn-primary {
      background: #0d9488;
      color: #ffffff;
    }
    .btn-secondary {
      background: #23282e;
      border-color: #323941;
      color: #e6ecef;
    }
    .alert {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      line-height: 1.5;
    }
    .alert-err {
      background: rgba(239, 68, 68, 0.15);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: #fca5a5;
    }
    .alert-info {
      background: rgba(20, 184, 166, 0.13);
      border: 1px solid rgba(20, 184, 166, 0.3);
      color: #99f6e4;
    }
    .alert-ok {
      background: rgba(34, 197, 94, 0.15);
      border: 1px solid rgba(34, 197, 94, 0.32);
      color: #86efac;
    }
    .inspect-box {
      border: 1px solid #2c333a;
      border-radius: 13px;
      padding: 12px;
      background: #1d2126;
      display: flex;
      flex-direction: column;
      gap: 11px;
    }
    .media-title {
      font-size: 13.5px;
      font-weight: 700;
      line-height: 1.4;
      margin: 0;
    }
    .qual-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 7px;
    }
    .qual-item {
      padding: 8px 10px;
      border-radius: 9px;
      border: 1.5px solid #2e353d;
      background: #23282e;
      color: #f0f4f7;
      text-align: right;
      cursor: pointer;
      font-size: 12px;
    }
    .qual-item.sel {
      border-color: #14b8a6;
      background: rgba(20, 184, 166, 0.16);
    }
    .seg-row {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 5px;
      background: #15181b;
      padding: 4px;
      border-radius: 10px;
    }
    .seg {
      padding: 6px 4px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: #9ba6af;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .seg.sel {
      background: #262c32;
      color: #ffffff;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-height: 115px;
      overflow-y: auto;
    }
    .chip {
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid #353d46;
      background: #23282e;
      color: #dce3e8;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .chip.sel {
      background: #0d9488;
      border-color: #0d9488;
      color: #ffffff;
    }
    .pl-list {
      max-height: 150px;
      overflow-y: auto;
      border: 1px solid #2d343b;
      border-radius: 9px;
      background: #16191d;
    }
    .pl-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      border-bottom: 1px solid #24292e;
      font-size: 12px;
      cursor: pointer;
    }
    .pl-row:last-child { border-bottom: none; }
    .prog-card {
      padding: 10px 12px;
      border-radius: 11px;
      border: 1px solid #2c333a;
      background: #1f2429;
      font-size: 12px;
    }
    .prog-bar {
      height: 7px;
      border-radius: 999px;
      background: #131619;
      overflow: hidden;
      margin-top: 7px;
    }
    .prog-fill {
      height: 100%;
      background: #14b8a6;
      transition: width 0.25s ease;
    }
  `;

  function ensureMounted() {
    if (state.mounted && hostEl && document.documentElement.contains(hostEl)) return;
    hostEl = document.createElement("div");
    hostEl.id = "nazzil-ext-root";
    shadow = hostEl.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>${STYLES}</style>
      <div id="fabWrap" class="fab-wrap hidden">
        <button id="fabBtn" class="fab-btn" type="button" title="تنزيل عبر تطبيق نزّل">
          <span id="fabLabel">⬇ نزّل</span>
        </button>
        <button id="fabHideBtn" class="fab-close" type="button" title="إخفاء الزر في هذه الصفحة">✕</button>
      </div>
      <div id="backdrop" class="backdrop hidden">
        <div class="sheet" role="dialog" aria-label="نزّل — التنزيل السريع">
          <div class="sheet-head">
            <div class="brand">
              <div class="brand-icon">⬇</div>
              <div>
                <p class="brand-title">نزّل — التنزيل السريع</p>
                <div class="status-pill">
                  <span id="connDot" class="dot"></span>
                  <span id="connText">جاري فحص Termux...</span>
                </div>
              </div>
            </div>
            <div class="head-actions">
              <a class="mini-link" href="${BASE_URL}" target="_blank" rel="noopener">فتح التطبيق</a>
              <button id="closeSheetBtn" class="close-btn" type="button">✕</button>
            </div>
          </div>
          <div id="sheetBody" class="sheet-body"></div>
        </div>
      </div>
    `;
    document.documentElement.appendChild(hostEl);
    state.mounted = true;

    shadow.getElementById("fabBtn").addEventListener("click", () => openDrawer());
    shadow.getElementById("fabHideBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      state.dismissedForUrl = window.location.href;
      updateFabVisibility();
    });
    shadow.getElementById("closeSheetBtn").addEventListener("click", () => closeDrawer());
    shadow.getElementById("backdrop").addEventListener("click", (e) => {
      if (e.target.id === "backdrop") closeDrawer();
    });
  }

  function updateFabVisibility() {
    ensureMounted();
    const wrap = shadow.getElementById("fabWrap");
    const shouldShow =
      state.dismissedForUrl !== window.location.href &&
      (isKnownVideoSite() || pageHasMediaElement() || Boolean(state.activeSummary));
    wrap.classList.toggle("hidden", !shouldShow);

    const lbl = shadow.getElementById("fabLabel");
    if (state.activeSummary) {
      lbl.textContent = `⬇ ${state.activeSummary.pct}%${state.activeSummary.waiting ? ` (+${state.activeSummary.waiting})` : ""}`;
    } else {
      lbl.textContent = "⬇ نزّل";
    }
  }

  async function checkServerAndQueue() {
    try {
      const q = await apiCall("GET", "/api/queue");
      state.online = true;
      const items = q.items || [];
      const active = items.find((i) => i.status === "downloading" || i.status === "merging");
      const waiting = (q.counts && q.counts.waiting) || 0;
      if (active) {
        state.activeSummary = {
          title: active.title,
          pct: Math.round(active.progress || 0),
          phase: active.phase_text || "جاري التنزيل...",
          speed: active.speed || "",
          waiting,
        };
      } else if (waiting > 0) {
        state.activeSummary = {
          title: "في الانتظار...",
          pct: 0,
          phase: `${waiting} في الطابور`,
          speed: "",
          waiting,
        };
      } else {
        state.activeSummary = null;
      }
      schedulePoll(Boolean(active || waiting > 0));
    } catch {
      state.online = false;
      state.activeSummary = null;
      schedulePoll(false);
    }
    updateHeaderStatus();
    updateFabVisibility();
    if (state.drawerOpen) {
      const progSlot = shadow && shadow.getElementById("liveProgSlot");
      if (progSlot) progSlot.innerHTML = renderActiveProgressHtml();
    }
  }

  function schedulePoll(fast) {
    clearTimeout(state.pollTimer);
    if (!fast && !state.drawerOpen) return;
    state.pollTimer = setTimeout(checkServerAndQueue, fast ? 1600 : 4500);
  }

  function updateHeaderStatus() {
    if (!shadow) return;
    const dot = shadow.getElementById("connDot");
    const txt = shadow.getElementById("connText");
    dot.classList.toggle("ok", state.online);
    txt.textContent = state.online ? "متصل بمحرك Termux" : "غير متصل — شغّل nazzil في Termux";
  }

  function currentTargetUrl() {
    return (state.customUrl || window.location.href || "").trim();
  }

  function openDrawer() {
    ensureMounted();
    if (state.lastUrl !== window.location.href) {
      state.lastUrl = window.location.href;
      state.customUrl = "";
      state.media = null;
      state.error = "";
      state.toast = "";
    }
    state.drawerOpen = true;
    shadow.getElementById("backdrop").classList.remove("hidden");
    renderDrawerBody();
    checkServerAndQueue();
  }

  function closeDrawer() {
    state.drawerOpen = false;
    if (shadow) shadow.getElementById("backdrop").classList.add("hidden");
  }

  function renderActiveProgressHtml() {
    if (!state.activeSummary) return "";
    const a = state.activeSummary;
    return `
      <div class="prog-card">
        <div style="display:flex;justify-content:space-between;gap:8px;font-weight:700;">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.title)}</span>
          <span dir="ltr">${a.pct}%</span>
        </div>
        <div style="display:flex;justify-content:space-between;color:#9da7b0;margin-top:3px;font-size:11px;">
          <span>${esc(a.phase)}${a.waiting ? ` • بالانتظار: ${a.waiting}` : ""}</span>
          <span dir="ltr">${esc(a.speed)}</span>
        </div>
        <div class="prog-bar"><div class="prog-fill" style="width:${a.pct}%"></div></div>
      </div>
    `;
  }

  async function quickEnqueue(quality, qualityLabel) {
    const url = currentTargetUrl();
    if (!url || isFeedOnlyUrl(url)) {
      state.error = "افتح صفحة الفيديو أو قائمة التشغيل أولاً (أو الصق الرابط في الخانة بالأعلى).";
      renderDrawerBody();
      return;
    }
    state.submitting = true;
    state.error = "";
    state.toast = "";
    renderDrawerBody();
    try {
      await apiCall("POST", "/api/queue/add", {
        url,
        title: document.title || url,
        quality,
        quality_label: qualityLabel,
        container: "mp4",
        subtitle_mode: "none",
      });
      state.toast = `بدأ التنزيل (${qualityLabel}) في الخلفية! يمكنك متابعة التصفح.`;
      checkServerAndQueue();
    } catch (err) {
      state.error = err.message || "تعذر إرسال الرابط إلى نزّل.";
    } finally {
      state.submitting = false;
      renderDrawerBody();
    }
  }

  async function inspectCurrent(mode = "auto") {
    const url = currentTargetUrl();
    if (!url || isFeedOnlyUrl(url)) {
      state.error = "افتح الفيديو أو قائمة التشغيل أولاً ثم اضغط فحص، أو الصق الرابط بالأعلى.";
      renderDrawerBody();
      return;
    }
    state.inspecting = true;
    state.error = "";
    state.toast = "";
    renderDrawerBody();
    try {
      const data = await apiCall("POST", "/api/inspect", { url, playlist_mode: mode });
      state.media = data;
      const firstQ = (data.qualities || []).find((q) => q.id === "1080") || (data.qualities || [])[0];
      state.selectedQuality = firstQ ? firstQ.id : "best";
      state.selectedQualityLabel = firstQ ? firstQ.label : "أفضل جودة";
      state.subMode = "none";
      state.selectedSubs.clear();
      if (data.type === "playlist") {
        state.selectedPlaylist = new Set((data.entries || []).map((e) => e.index));
      } else {
        state.selectedPlaylist.clear();
      }
    } catch (err) {
      state.error = err.message || "فشل فحص الرابط.";
    } finally {
      state.inspecting = false;
      renderDrawerBody();
    }
  }

  async function submitInspectedDownload() {
    if (!state.media) return;
    const langs = [];
    let hasAuto = false;
    state.selectedSubs.forEach((k) => {
      const [code, autoFlag] = k.split("|");
      if (code && !langs.includes(code)) langs.push(code);
      if (autoFlag === "1") hasAuto = true;
    });

    if (state.subMode !== "none" && !langs.length) {
      state.error = "اختر لغة ترجمة واحدة على الأقل أو اختر بدون ترجمة.";
      renderDrawerBody();
      return;
    }

    const payload = {
      quality: state.selectedQuality,
      quality_label: state.selectedQualityLabel,
      container: "mp4",
      subtitle_mode: state.subMode,
      subtitle_langs: langs,
      subtitle_auto: hasAuto,
      subtitle_format: state.subFormat,
    };

    if (state.media.type === "playlist") {
      const chosen = (state.media.entries || []).filter((e) => state.selectedPlaylist.has(e.index));
      if (!chosen.length) {
        state.error = "حدد فيديو واحداً على الأقل من القائمة.";
        renderDrawerBody();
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

    state.submitting = true;
    state.error = "";
    renderDrawerBody();
    try {
      const res = await apiCall("POST", "/api/queue/add", payload);
      state.toast =
        res.count > 1
          ? `تمت إضافة ${res.count} فيديو للطابور (ينزل فيديو واحد كل مرة 1×1)`
          : "تمت إضافة التنزيل إلى الطابور بنجاح!";
      checkServerAndQueue();
    } catch (err) {
      state.error = err.message || "فشل بدء التنزيل.";
    } finally {
      state.submitting = false;
      renderDrawerBody();
    }
  }

  function renderDrawerBody() {
    if (!shadow) return;
    const body = shadow.getElementById("sheetBody");
    const targetUrl = currentTargetUrl();
    const onFeed = isFeedOnlyUrl(targetUrl);

    let inspectHtml = "";
    if (state.media) {
      const m = state.media;
      const qualsHtml = (m.qualities || [])
        .map(
          (q) => `
          <button type="button" class="qual-item ${q.id === state.selectedQuality ? "sel" : ""}" data-qid="${esc(q.id)}" data-qlabel="${esc(q.label)}">
            <div style="font-weight:700;">${esc(q.badge)} — ${esc(q.label)}</div>
            ${q.size_text ? `<div style="color:#9ba6af;font-size:11px;margin-top:2px;" dir="ltr">~ ${esc(q.size_text)}</div>` : ""}
          </button>
        `
        )
        .join("");

      const subs = m.subtitles || [];
      const chipsHtml = subs
        .map((s) => {
          const key = `${s.code}|${s.auto ? "1" : "0"}`;
          return `<button type="button" class="chip ${state.selectedSubs.has(key) ? "sel" : ""}" data-sub="${esc(key)}">${esc(s.label)} (${s.auto ? "تلقائية" : "أصلية"})</button>`;
        })
        .join("");

      const plSwitch = m.has_playlist_option
        ? `<div class="alert alert-info" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
             <span>هذا الفيديو داخل قائمة تشغيل</span>
             <button id="fetchPlBtn" type="button" class="mini-link">جلب القائمة كاملة (1×1)</button>
           </div>`
        : "";

      const plListHtml =
        m.type === "playlist"
          ? `
            <div>
              <div class="sec-label">
                <span>فيديوهات القائمة (${state.selectedPlaylist.size}/${(m.entries || []).length}) — تنزيل 1×1</span>
                <span style="display:flex;gap:6px;">
                  <button id="plAllBtn" type="button" class="mini-link" style="height:26px;">الكل</button>
                  <button id="plNoneBtn" type="button" class="mini-link" style="height:26px;">إلغاء</button>
                </span>
              </div>
              <div class="pl-list">
                ${(m.entries || [])
                  .map(
                    (e) => `
                  <label class="pl-row">
                    <input type="checkbox" data-pl="${e.index}" ${state.selectedPlaylist.has(e.index) ? "checked" : ""} />
                    <span dir="ltr" style="color:#8b96a0;">#${e.index}</span>
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(e.title)}</span>
                  </label>`
                  )
                  .join("")}
              </div>
            </div>
          `
          : "";

      inspectHtml = `
        <div class="inspect-box">
          <p class="media-title">${esc(m.title)}</p>
          ${plSwitch}
          ${plListHtml}
          <div>
            <div class="sec-label"><span>اختر الجودة المتاحة</span></div>
            <div class="qual-grid">${qualsHtml}</div>
          </div>
          <div>
            <div class="sec-label"><span>الترجمة (${subs.length} متاحة)</span></div>
            <div class="seg-row">
              <button type="button" class="seg ${state.subMode === "none" ? "sel" : ""}" data-sm="none">بدون</button>
              <button type="button" class="seg ${state.subMode === "separate" ? "sel" : ""}" data-sm="separate">ملف SRT</button>
              <button type="button" class="seg ${state.subMode === "embed" ? "sel" : ""}" data-sm="embed">دمج</button>
              <button type="button" class="seg ${state.subMode === "only" ? "sel" : ""}" data-sm="only">ترجمة فقط</button>
            </div>
            ${
              state.subMode !== "none"
                ? `<div style="margin-top:8px;">${
                    chipsHtml ? `<div class="chips">${chipsHtml}</div>` : `<div style="font-size:12px;color:#9ba6af;">لا توجد ترجمات لهذا الفيديو.</div>`
                  }</div>`
                : ""
            }
          </div>
          <button id="startCustomDlBtn" type="button" class="btn btn-primary" ${state.submitting ? "disabled" : ""}>
            ${
              m.type === "playlist"
                ? `تنزيل ${state.selectedPlaylist.size} فيديو (واحداً تلو الآخر 1×1)`
                : state.subMode === "only"
                ? "تنزيل ملف الترجمة الآن"
                : "ابدأ التنزيل بهذه الإعدادات"
            }
          </button>
        </div>
      `;
    }

    body.innerHTML = `
      <div id="liveProgSlot">${renderActiveProgressHtml()}</div>

      ${
        !state.online
          ? `<div class="alert alert-err">محرك نزّل غير متصل حالياً. افتح تطبيق <strong>Termux</strong> واكتب <code>nazzil</code> ثم ارجع لهذه الصفحة.</div>`
          : ""
      }
      ${
        onFeed
          ? `<div class="alert alert-info">أنت في الصفحة الرئيسية؛ افتح أي فيديو أو قائمة تشغيل للتنزيل بضغطة واحدة، أو الصق رابطاً بالأسفل:</div>`
          : ""
      }
      ${state.error ? `<div class="alert alert-err">${esc(state.error)}</div>` : ""}
      ${state.toast ? `<div class="alert alert-ok">${esc(state.toast)}</div>` : ""}

      <div class="url-row">
        <input id="customUrlInput" class="url-input" type="url" value="${esc(onFeed ? state.customUrl : targetUrl)}" placeholder="رابط الفيديو أو قائمة التشغيل..." />
      </div>

      <div>
        <div class="sec-label"><span>تنزيل فوري بضغطة واحدة</span></div>
        <div class="quick-grid">
          <button type="button" class="q-fast" data-fast="1080" data-flabel="Full HD (1080p)" ${state.submitting ? "disabled" : ""}>
            <span>Full HD</span><span class="badge">1080p</span>
          </button>
          <button type="button" class="q-fast" data-fast="2160" data-flabel="4K Ultra HD (2160p)" ${state.submitting ? "disabled" : ""}>
            <span>جودة فائقة</span><span class="badge">4K</span>
          </button>
          <button type="button" class="q-fast" data-fast="720" data-flabel="HD (720p)" ${state.submitting ? "disabled" : ""}>
            <span>جودة متوسطة</span><span class="badge">720p</span>
          </button>
          <button type="button" class="q-fast" data-fast="audio_mp3" data-flabel="صوت فقط (MP3)" ${state.submitting ? "disabled" : ""}>
            <span>صوت فقط</span><span class="badge">MP3</span>
          </button>
        </div>
      </div>

      <button id="inspectFullBtn" type="button" class="btn btn-secondary" ${state.inspecting ? "disabled" : ""}>
        ${state.inspecting ? "جاري فحص الجودات والترجمات..." : "فحص كل الجودات + الترجمة + قوائم التشغيل"}
      </button>

      ${inspectHtml}
    `;

    // Wire events
    const urlInp = body.querySelector("#customUrlInput");
    urlInp.addEventListener("input", () => {
      state.customUrl = urlInp.value.trim();
    });

    body.querySelectorAll("[data-fast]").forEach((btn) => {
      btn.addEventListener("click", () => quickEnqueue(btn.dataset.fast, btn.dataset.flabel));
    });

    body.querySelector("#inspectFullBtn").addEventListener("click", () => inspectCurrent("auto"));

    const fetchPlBtn = body.querySelector("#fetchPlBtn");
    if (fetchPlBtn) fetchPlBtn.addEventListener("click", () => inspectCurrent("playlist"));

    body.querySelectorAll("[data-qid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedQuality = btn.dataset.qid;
        state.selectedQualityLabel = btn.dataset.qlabel;
        renderDrawerBody();
      });
    });

    body.querySelectorAll("[data-sm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.subMode = btn.dataset.sm;
        if (state.subMode !== "none" && state.selectedSubs.size === 0 && state.media && (state.media.subtitles || []).length) {
          const ar = state.media.subtitles.find((s) => s.code === "ar" || s.code.startsWith("ar-"));
          const pick = ar || state.media.subtitles[0];
          state.selectedSubs.add(`${pick.code}|${pick.auto ? "1" : "0"}`);
        }
        renderDrawerBody();
      });
    });

    body.querySelectorAll("[data-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.sub;
        if (state.selectedSubs.has(k)) state.selectedSubs.delete(k);
        else state.selectedSubs.add(k);
        renderDrawerBody();
      });
    });

    body.querySelectorAll("input[data-pl]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const idx = parseInt(cb.dataset.pl, 10);
        if (cb.checked) state.selectedPlaylist.add(idx);
        else state.selectedPlaylist.delete(idx);
        renderDrawerBody();
      });
    });

    const plAll = body.querySelector("#plAllBtn");
    if (plAll) {
      plAll.addEventListener("click", () => {
        state.selectedPlaylist = new Set(((state.media && state.media.entries) || []).map((e) => e.index));
        renderDrawerBody();
      });
    }
    const plNone = body.querySelector("#plNoneBtn");
    if (plNone) {
      plNone.addEventListener("click", () => {
        state.selectedPlaylist.clear();
        renderDrawerBody();
      });
    }

    const startBtn = body.querySelector("#startCustomDlBtn");
    if (startBtn) startBtn.addEventListener("click", submitInspectedDownload);
  }

  // Handle SPA navigation (YouTube mobile/desktop, TikTok, X, etc.) & dynamic <video> insertion
  let lastHref = window.location.href;
  setInterval(() => {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      state.dismissedForUrl = "";
      updateFabVisibility();
    }
  }, 900);

  window.addEventListener("yt-navigate-finish", () => {
    state.dismissedForUrl = "";
    updateFabVisibility();
  });

  let mutTimer = null;
  const observer = new MutationObserver(() => {
    if (mutTimer) return;
    mutTimer = setTimeout(() => {
      mutTimer = null;
      updateFabVisibility();
    }, 1200);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Allow extension toolbar popup / shortcut to open the drawer on ANY website
  window.addEventListener("NAZZIL_TOGGLE_DRAWER", () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer();
  });

  updateFabVisibility();
  if (isKnownVideoSite() || pageHasMediaElement()) {
    checkServerAndQueue();
  }
})();
