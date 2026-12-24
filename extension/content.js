/* Nazzil MV3 Content Script Transport Adapter */
(() => {
  "use strict";

  window.__NAZZIL_BASE_URL__ = "http://127.0.0.1:8765";
  window.__NAZZIL_TRANSPORT__ = function (method, path, body) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          { type: "NAZZIL_API", method: method || "GET", path, body },
          (response) => {
            if (chrome.runtime.lastError) {
              reject(new Error("أعد تحميل الصفحة لتفعيل إضافة نزّل."));
              return;
            }
            if (!response || !response.ok) {
              reject(new Error((response && response.error) || "تعذر الاتصال بمحرك نزّل."));
              return;
            }
            resolve(response.data);
          }
        );
      } catch (err) {
        reject(err);
      }
    });
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "NAZZIL_TOGGLE") {
      window.dispatchEvent(new CustomEvent("NAZZIL_TOGGLE_DRAWER"));
      sendResponse({ ok: true });
    }
  });
})();
