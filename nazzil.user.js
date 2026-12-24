// ==UserScript==
// @name         نزّل (Nazzil) — زر التنزيل السريع من المتصفح
// @namespace    https://github.com/Mohamed-Tapl/nazzil-pwa
// @version      1.3.0
// @description  زر تنزيل عائم داخل يوتيوب وأي موقع فيديو للتنزيل حتى 4K وقوائم التشغيل 1×1 والترجمة عبر Termux
// @author       Nazzil PWA
// @match        https://*/*
// @match        http://*/*
// @exclude      http://127.0.0.1:8765/*
// @exclude      http://127.0.0.1:8765/*
// @exclude      http://localhost:8765/*
// @icon         http://127.0.0.1:8765/icons/icon-192.png
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function() {
  "use strict";
  const BASE = "http://127.0.0.1:8765";
  const gmReq = (typeof GM_xmlhttpRequest === "function")
    ? GM_xmlhttpRequest
    : (typeof GM !== "undefined" && typeof GM.xmlHttpRequest === "function" ? GM.xmlHttpRequest.bind(GM) : null);

  window.__NAZZIL_BASE_URL__ = BASE;
  window.__NAZZIL_TRANSPORT__ = function(method, path, body) {
    return new Promise((resolve, reject) => {
      if (!gmReq) {
        fetch(BASE + path, {
          method: method || "GET",
          headers: { "Content-Type": "application/json", "X-Nazzil-Client": "userscript" },
          body: body ? JSON.stringify(body) : undefined
        })
          .then(async (r) => {
            const d = await r.json().catch(() => ({}));
            if (!r.ok) reject(new Error(d.error || ("HTTP " + r.status)));
            else resolve(d);
          })
          .catch(() => reject(new Error("تأكد من تشغيل أمر nazzil داخل Termux في الخلفية.")));
        return;
      }
      gmReq({
        method: method || "GET",
        url: BASE + path,
        headers: { "Content-Type": "application/json", "X-Nazzil-Client": "userscript" },
        data: body ? JSON.stringify(body) : undefined,
        timeout: 65000,
        onload: function(res) {
          let data = {};
          try { data = JSON.parse(res.responseText || "{}"); } catch (_e) {}
          if (res.status >= 200 && res.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || ("خطأ من الخادم (" + res.status + ")")));
          }
        },
        onerror: function() {
          reject(new Error("تعذر الاتصال بـ نزّل. افتح Termux وشغّل أمر: nazzil"));
        },
        ontimeout: function() {
          reject(new Error("انتهت مهلة الاتصال بالخادم المحلي."));
        }
      });
    });
  };
})();

/* Nazzil In-Page Floating Downloader Widget
 * 100% Pure DOM (Zero innerHTML) — Immune to YouTube TrustedTypes & strict CSP
 */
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

  // Safe pure-DOM hyperscript builder (never uses innerHTML -> passes YouTube TrustedTypes CSP)
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "className") {
          el.className = String(v);
        } else if (k === "style" && typeof v === "object") {
          Object.assign(el.style, v);
        } else if (k.startsWith("on") && typeof v === "function") {
          el.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (v === true) {
          el.setAttribute(k, "");
        } else {
          el.setAttribute(k, String(v));
        }
      }
    }
    const append = (child) => {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) {
        child.forEach(append);
      } else if (child instanceof Node) {
        el.appendChild(child);
      } else {
        el.appendChild(document.createTextNode(String(child)));
      }
    };
    children.forEach(append);
    return el;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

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

  function isKnownVideoSite() {
    const hn = window.location.hostname.toLowerCase();
    return KNOWN_VIDEO_HOSTS.some((d) => hn === d || hn.endsWith("." + d));
  }

  function pageHasMediaElement() {
    const vids = document.querySelectorAll("video");
    for (const v of vids) {
      if (v.src || v.currentSrc || v.querySelector("source")) return true;
      if (v.videoWidth > 100 || v.clientWidth > 120) return true;
    }
    return false;
  }

  function isFeedOnlyUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      const hn = u.hostname.toLowerCase();
      const p = u.pathname.replace(/\/+$/, "") || "/";
      if (hn.includes("youtube.com")) {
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
  let refs = {};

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
      bottom: 72px;
      left: 14px;
      z-index: 2147483645;
      display: flex;
      align-items: center;
      gap: 6px;
      direction: rtl;
    }
    .fab-wrap.hidden {
      display: none !important;
    }
    .fab-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 46px;
      padding: 0 16px;
      border-radius: 999px;
      border: 1.5px solid rgba(255,255,255,0.24);
      background: #0d9488;
      color: #ffffff;
      font-size: 14.5px;
      font-weight: 800;
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.4);
      cursor: pointer;
    }
    .fab-btn:active {
      transform: scale(0.95);
    }
    .fab-close {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 1px solid rgba(255,255,255,0.2);
      background: rgba(20, 24, 28, 0.86);
      color: #d5dce0;
      font-size: 12px;
      display: grid;
      place-items: center;
      cursor: pointer;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      background: rgba(8, 10, 12, 0.65);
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
      max-height: 86vh;
      background: #171a1d;
      color: #f2f4f6;
      border-top-left-radius: 22px;
      border-top-right-radius: 22px;
      border: 1px solid #2b3137;
      box-shadow: 0 -10px 34px rgba(0,0,0,0.55);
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
      width: 32px;
      height: 32px;
      border-radius: 9px;
      background: #0d9488;
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 16px;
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
      margin-top: 2px;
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
      padding: 14px 16px 22px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .url-input {
      width: 100%;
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
      padding: 11px 12px;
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
    }
    .q-fast:active {
      border-color: #14b8a6;
      background: rgba(20, 184, 166, 0.16);
    }
    .badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 6px;
      background: #2d343b;
      color: #5eead4;
      direction: ltr;
    }
    .btn {
      min-height: 43px;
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
      line-height: 1.55;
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
      max-height: 120px;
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
    if (state.mounted && hostEl && document.documentElement && document.documentElement.contains(hostEl)) {
      return;
    }
    if (!document.documentElement) return;

    hostEl = h("div", { id: "nazzil-ext-root" });
    shadow = hostEl.attachShadow({ mode: "open" });

    const fabLabel = h("span", null, "⬇ نزّل");
    const fabBtn = h(
      "button",
      { className: "fab-btn", type: "button", title: "تنزيل عبر تطبيق نزّل", onClick: () => openDrawer() },
      fabLabel
    );
    const fabHideBtn = h(
      "button",
      {
        className: "fab-close",
        type: "button",
        title: "إخفاء الزر في هذه الصفحة",
        onClick: (e) => {
          e.stopPropagation();
          state.dismissedForUrl = window.location.href;
          updateFabVisibility();
        },
      },
      "✕"
    );
    const fabWrap = h("div", { className: "fab-wrap hidden" }, fabBtn, fabHideBtn);

    const connDot = h("span", { className: "dot" });
    const connText = h("span", null, "جاري فحص Termux...");
    const sheetBody = h("div", { className: "sheet-body" });

    const backdrop = h(
      "div",
      {
        className: "backdrop hidden",
        onClick: (e) => {
          if (e.target === backdrop) closeDrawer();
        },
      },
      h(
        "div",
        { className: "sheet", role: "dialog", "aria-label": "نزّل — التنزيل السريع" },
        h(
          "div",
          { className: "sheet-head" },
          h(
            "div",
            { className: "brand" },
            h("div", { className: "brand-icon" }, "⬇"),
            h(
              "div",
              null,
              h("p", { className: "brand-title" }, "نزّل — التنزيل السريع"),
              h("div", { className: "status-pill" }, connDot, connText)
            )
          ),
          h(
            "div",
            { className: "head-actions" },
            h("a", { className: "mini-link", href: BASE_URL, target: "_blank", rel: "noopener" }, "فتح التطبيق"),
            h("button", { className: "close-btn", type: "button", onClick: () => closeDrawer() }, "✕")
          )
        ),
        sheetBody
      )
    );

    shadow.appendChild(h("style", null, STYLES));
    shadow.appendChild(fabWrap);
    shadow.appendChild(backdrop);

    refs = { fabWrap, fabLabel, connDot, connText, sheetBody, backdrop, liveProgSlot: null };
    document.documentElement.appendChild(hostEl);
    state.mounted = true;
  }

  function updateFabVisibility() {
    ensureMounted();
    if (!refs.fabWrap) return;
    const shouldShow =
      state.dismissedForUrl !== window.location.href &&
      (isKnownVideoSite() || pageHasMediaElement() || Boolean(state.activeSummary));
    refs.fabWrap.classList.toggle("hidden", !shouldShow);

    if (state.activeSummary) {
      refs.fabLabel.textContent = `⬇ ${state.activeSummary.pct}%${
        state.activeSummary.waiting ? ` (+${state.activeSummary.waiting})` : ""
      }`;
    } else {
      refs.fabLabel.textContent = "⬇ نزّل";
    }
  }

  function buildActiveProgressNode() {
    if (!state.activeSummary) return null;
    const a = state.activeSummary;
    return h(
      "div",
      { className: "prog-card" },
      h(
        "div",
        { style: { display: "flex", justifyContent: "space-between", gap: "8px", fontWeight: "700" } },
        h(
          "span",
          { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
          a.title
        ),
        h("span", { dir: "ltr" }, `${a.pct}%`)
      ),
      h(
        "div",
        {
          style: {
            display: "flex",
            justifyContent: "space-between",
            color: "#9da7b0",
            marginTop: "3px",
            fontSize: "11px",
          },
        },
        h("span", null, `${a.phase}${a.waiting ? ` • بالانتظار: ${a.waiting}` : ""}`),
        h("span", { dir: "ltr" }, a.speed || "")
      ),
      h("div", { className: "prog-bar" }, h("div", { className: "prog-fill", style: { width: `${a.pct}%` } }))
    );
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
    if (state.drawerOpen && refs.liveProgSlot) {
      clearNode(refs.liveProgSlot);
      const node = buildActiveProgressNode();
      if (node) refs.liveProgSlot.appendChild(node);
    }
  }

  function schedulePoll(fast) {
    clearTimeout(state.pollTimer);
    if (!fast && !state.drawerOpen) return;
    state.pollTimer = setTimeout(checkServerAndQueue, fast ? 1600 : 4500);
  }

  function updateHeaderStatus() {
    if (!refs.connDot) return;
    refs.connDot.classList.toggle("ok", state.online);
    refs.connText.textContent = state.online ? "متصل بمحرك Termux" : "غير متصل — شغّل nazzil في Termux";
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
    refs.backdrop.classList.remove("hidden");
    renderDrawerBody();
    checkServerAndQueue();
    if (!state.media && !state.inspecting && !isFeedOnlyUrl(currentTargetUrl())) {
      inspectCurrent("auto");
    }
  }

  function closeDrawer() {
    state.drawerOpen = false;
    if (refs.backdrop) refs.backdrop.classList.add("hidden");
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

  function buildInspectBox() {
    const m = state.media;
    if (!m) return null;

    const qualButtons = (m.qualities || []).map((q) =>
      h(
        "button",
        {
          type: "button",
          className: `qual-item ${q.id === state.selectedQuality ? "sel" : ""}`,
          onClick: () => {
            state.selectedQuality = q.id;
            state.selectedQualityLabel = q.label;
            renderDrawerBody();
          },
        },
        h("div", { style: { fontWeight: "700" } }, `${q.badge} — ${q.label}`),
        q.size_text
          ? h("div", { dir: "ltr", style: { color: "#9ba6af", fontSize: "11px", marginTop: "2px" } }, `~ ${q.size_text}`)
          : null
      )
    );

    const subs = m.subtitles || [];
    const subModes = [
      ["none", "بدون"],
      ["separate", "ملف SRT"],
      ["embed", "دمج"],
      ["only", "ترجمة فقط"],
    ];

    const plSwitch = m.has_playlist_option
      ? h(
          "div",
          {
            className: "alert alert-info",
            style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" },
          },
          h("span", null, "هذا الفيديو داخل قائمة تشغيل"),
          h(
            "button",
            { type: "button", className: "mini-link", onClick: () => inspectCurrent("playlist") },
            "جلب القائمة كاملة (1×1)"
          )
        )
      : null;

    const plSection =
      m.type === "playlist"
        ? h(
            "div",
            null,
            h(
              "div",
              { className: "sec-label" },
              h("span", null, `فيديوهات القائمة (${state.selectedPlaylist.size}/${(m.entries || []).length}) — تنزيل 1×1`),
              h(
                "span",
                { style: { display: "flex", gap: "6px" } },
                h(
                  "button",
                  {
                    type: "button",
                    className: "mini-link",
                    style: { height: "26px" },
                    onClick: () => {
                      state.selectedPlaylist = new Set((m.entries || []).map((e) => e.index));
                      renderDrawerBody();
                    },
                  },
                  "الكل"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "mini-link",
                    style: { height: "26px" },
                    onClick: () => {
                      state.selectedPlaylist.clear();
                      renderDrawerBody();
                    },
                  },
                  "إلغاء"
                )
              )
            ),
            h(
              "div",
              { className: "pl-list" },
              (m.entries || []).map((entry) => {
                const cb = h("input", {
                  type: "checkbox",
                  onChange: () => {
                    if (cb.checked) state.selectedPlaylist.add(entry.index);
                    else state.selectedPlaylist.delete(entry.index);
                    renderDrawerBody();
                  },
                });
                cb.checked = state.selectedPlaylist.has(entry.index);
                return h(
                  "label",
                  { className: "pl-row" },
                  cb,
                  h("span", { dir: "ltr", style: { color: "#8b96a0" } }, `#${entry.index}`),
                  h(
                    "span",
                    { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                    entry.title
                  )
                );
              })
            )
          )
        : null;

    const startLabel =
      m.type === "playlist"
        ? `تنزيل ${state.selectedPlaylist.size} فيديو (واحداً تلو الآخر 1×1)`
        : state.subMode === "only"
        ? "تنزيل ملف الترجمة الآن"
        : "ابدأ التنزيل بهذه الإعدادات";

    return h(
      "div",
      { className: "inspect-box" },
      h("p", { className: "media-title" }, m.title),
      plSwitch,
      plSection,
      h("div", null, h("div", { className: "sec-label" }, h("span", null, "اختر الجودة المتاحة")), h("div", { className: "qual-grid" }, qualButtons)),
      h(
        "div",
        null,
        h("div", { className: "sec-label" }, h("span", null, `الترجمة (${subs.length} متاحة)`)),
        h(
          "div",
          { className: "seg-row" },
          subModes.map(([modeKey, modeLabel]) =>
            h(
              "button",
              {
                type: "button",
                className: `seg ${state.subMode === modeKey ? "sel" : ""}`,
                onClick: () => {
                  state.subMode = modeKey;
                  if (state.subMode !== "none" && state.selectedSubs.size === 0 && subs.length) {
                    const ar = subs.find((s) => s.code === "ar" || s.code.startsWith("ar-"));
                    const pick = ar || subs[0];
                    state.selectedSubs.add(`${pick.code}|${pick.auto ? "1" : "0"}`);
                  }
                  renderDrawerBody();
                },
              },
              modeLabel
            )
          )
        ),
        state.subMode !== "none"
          ? h(
              "div",
              { style: { marginTop: "8px" } },
              subs.length
                ? h(
                    "div",
                    { className: "chips" },
                    subs.map((s) => {
                      const key = `${s.code}|${s.auto ? "1" : "0"}`;
                      return h(
                        "button",
                        {
                          type: "button",
                          className: `chip ${state.selectedSubs.has(key) ? "sel" : ""}`,
                          onClick: () => {
                            if (state.selectedSubs.has(key)) state.selectedSubs.delete(key);
                            else state.selectedSubs.add(key);
                            renderDrawerBody();
                          },
                        },
                        `${s.label} (${s.auto ? "تلقائية" : "أصلية"})`
                      );
                    })
                  )
                : h("div", { style: { fontSize: "12px", color: "#9ba6af" } }, "لا توجد ترجمات لهذا الفيديو.")
            )
          : null
      ),
      h(
        "button",
        {
          type: "button",
          className: "btn btn-primary",
          disabled: state.submitting,
          onClick: submitInspectedDownload,
        },
        startLabel
      )
    );
  }

  function renderDrawerBody() {
    if (!refs.sheetBody) return;
    clearNode(refs.sheetBody);

    const targetUrl = currentTargetUrl();
    const onFeed = isFeedOnlyUrl(targetUrl);

    const liveProgSlot = h("div");
    const progNode = buildActiveProgressNode();
    if (progNode) liveProgSlot.appendChild(progNode);
    refs.liveProgSlot = liveProgSlot;

    const urlInp = h("input", {
      className: "url-input",
      type: "url",
      value: onFeed ? state.customUrl : targetUrl,
      placeholder: "رابط الفيديو أو قائمة التشغيل...",
      onInput: () => {
        state.customUrl = urlInp.value.trim();
      },
    });

    const fastPresets = [
      ["1080", "Full HD (1080p)", "Full HD", "1080p"],
      ["2160", "4K Ultra HD (2160p)", "جودة فائقة", "4K"],
      ["720", "HD (720p)", "جودة متوسطة", "720p"],
      ["audio_mp3", "صوت فقط (MP3)", "صوت فقط", "MP3"],
    ];

    const children = [
      liveProgSlot,
      !state.online
        ? h(
            "div",
            { className: "alert alert-err" },
            "محرك نزّل غير متصل حالياً. افتح تطبيق Termux واكتب nazzil ثم ارجع لهذه الصفحة."
          )
        : null,
      onFeed
        ? h(
            "div",
            { className: "alert alert-info" },
            "أنت في الصفحة الرئيسية؛ افتح أي فيديو أو قائمة تشغيل للتنزيل بضغطة واحدة، أو الصق رابطاً بالأسفل:"
          )
        : null,
      state.error ? h("div", { className: "alert alert-err" }, state.error) : null,
      state.toast ? h("div", { className: "alert alert-ok" }, state.toast) : null,
      urlInp,
      h(
        "div",
        null,
        h("div", { className: "sec-label" }, h("span", null, "تنزيل فوري بضغطة واحدة")),
        h(
          "div",
          { className: "quick-grid" },
          fastPresets.map(([qid, qLabel, titleTxt, badgeTxt]) =>
            h(
              "button",
              {
                type: "button",
                className: "q-fast",
                disabled: state.submitting,
                onClick: () => quickEnqueue(qid, qLabel),
              },
              h("span", null, titleTxt),
              h("span", { className: "badge" }, badgeTxt)
            )
          )
        )
      ),
      h(
        "button",
        {
          type: "button",
          className: "btn btn-secondary",
          disabled: state.inspecting,
          onClick: () => inspectCurrent("auto"),
        },
        state.inspecting ? "جاري فحص الجودات والترجمات..." : "فحص كل الجودات + الترجمة + قوائم التشغيل"
      ),
      buildInspectBox(),
    ];

    children.forEach((c) => {
      if (c) refs.sheetBody.appendChild(c);
    });
  }

  let prefetchTimer = null;
  let lastPrefetchedUrl = "";

  function applyMediaData(data) {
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
  }

  function scheduleBackgroundPrefetch() {
    clearTimeout(prefetchTimer);
    const url = window.location.href;
    if (!url || url === lastPrefetchedUrl || isFeedOnlyUrl(url)) return;
    if (!isKnownVideoSite() && !pageHasMediaElement()) return;

    prefetchTimer = setTimeout(async () => {
      if (window.location.href !== url || isFeedOnlyUrl(url)) return;
      lastPrefetchedUrl = url;
      try {
        const data = await apiCall("POST", "/api/inspect", { url, playlist_mode: "auto" });
        state.online = true;
        if (window.location.href === url && !state.media) {
          state.lastUrl = url;
          applyMediaData(data);
          if (state.drawerOpen) renderDrawerBody();
        }
        updateHeaderStatus();
      } catch {
        // Silent background prefetch failure — user can still inspect manually
      }
    }, 350);
  }

  // Handle SPA navigation & dynamic <video> insertion
  let lastHref = window.location.href;
  setInterval(() => {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      state.dismissedForUrl = "";
      state.media = null;
      updateFabVisibility();
      scheduleBackgroundPrefetch();
    } else if (hostEl && document.documentElement && !document.documentElement.contains(hostEl)) {
      state.mounted = false;
      updateFabVisibility();
    }
  }, 900);

  window.addEventListener("yt-navigate-finish", () => {
    state.dismissedForUrl = "";
    if (window.location.href !== state.lastUrl) state.media = null;
    updateFabVisibility();
    scheduleBackgroundPrefetch();
  });

  let mutTimer = null;
  if (document.documentElement) {
    const observer = new MutationObserver(() => {
      if (mutTimer) return;
      mutTimer = setTimeout(() => {
        mutTimer = null;
        updateFabVisibility();
      }, 1200);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  window.addEventListener("NAZZIL_TOGGLE_DRAWER", () => {
    if (state.drawerOpen) closeDrawer();
    else openDrawer();
  });

  updateFabVisibility();
  if (isKnownVideoSite() || pageHasMediaElement()) {
    checkServerAndQueue();
    scheduleBackgroundPrefetch();
  }
})();
