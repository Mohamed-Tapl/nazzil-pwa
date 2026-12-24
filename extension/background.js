/* Nazzil MV3 Background Service Worker — Bridges HTTPS video sites to local Termux server */
const NAZZIL_BASE = "http://127.0.0.1:8765";

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "NAZZIL_API") return false;

  const url = NAZZIL_BASE + (msg.path || "/api/health");
  const opts = {
    method: msg.method || "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Nazzil-Client": "mv3-extension",
    },
  };
  if (msg.body !== undefined && msg.body !== null) {
    opts.body = JSON.stringify(msg.body);
  }

  fetch(url, opts)
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        sendResponse({ ok: false, error: data.error || `خطأ من الخادم (${res.status})` });
      } else {
        sendResponse({ ok: true, data });
      }
    })
    .catch(() => {
      sendResponse({
        ok: false,
        error: "تعذر الاتصال بمحرك نزّل. افتح Termux وتأكد من تشغيل أمر: nazzil",
      });
    });

  return true; // Keep async message channel open
});
