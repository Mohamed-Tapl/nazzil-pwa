(() => {
  "use strict";

  const dot = document.getElementById("dot");
  const st = document.getElementById("st");
  const msgEl = document.getElementById("msg");

  function showMsg(text, isErr = false) {
    msgEl.textContent = text;
    msgEl.className = isErr ? "msg err" : "msg";
    msgEl.style.display = "block";
  }

  function bgApi(method, path, body) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: "NAZZIL_API", method, path, body }, (res) => {
        if (!res || !res.ok) reject(new Error((res && res.error) || "غير متصل بـ Termux"));
        else resolve(res.data);
      });
    });
  }

  bgApi("GET", "/api/health")
    .then(() => {
      dot.classList.add("ok");
      st.textContent = "متصل بـ Termux";
    })
    .catch(() => {
      dot.classList.remove("ok");
      st.textContent = "شغّل nazzil في Termux";
    });

  document.getElementById("openDrawerBtn").addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { type: "NAZZIL_TOGGLE" }, () => {
        if (chrome.runtime.lastError) {
          showMsg("أعد تحميل صفحة الفيديو أولاً لتظهر النافذة العائمة.", true);
        } else {
          window.close();
        }
      });
    });
  });

  document.querySelectorAll("[data-q]").forEach((btn) => {
    btn.addEventListener("click", () => {
      chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab || !tab.url || !/^https?:\/\//.test(tab.url)) {
          showMsg("افتح صفحة فيديو أولاً.", true);
          return;
        }
        try {
          await bgApi("POST", "/api/queue/add", {
            url: tab.url,
            title: tab.title || tab.url,
            quality: btn.dataset.q,
            quality_label: btn.dataset.l,
            container: "mp4",
            subtitle_mode: "none",
          });
          showMsg(`بدأ تنزيل ${btn.dataset.l} في الخلفية!`);
        } catch (err) {
          showMsg(err.message, true);
        }
      });
    });
  });
})();
