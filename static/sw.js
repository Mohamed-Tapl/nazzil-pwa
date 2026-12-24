const CACHE_NAME = "nazzil-shell-v3";
const APP_SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never intercept API calls, SSE streams, userscript installer, or cross-origin requests
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/nazzil.user.js" ||
    event.request.method !== "GET"
  ) {
    return;
  }

  // Cache-First (Stale-While-Revalidate) for app shell so the installed PWA opens INSTANTLY
  // past the Android splash screen even if Termux is waking up from background
  const cacheKey = url.pathname === "/share" ? "/index.html" : url.pathname;
  event.respondWith(
    caches.match(cacheKey).then((cached) => {
      const networkUpdate = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
          }
          return response;
        })
        .catch(() => null);

      return cached || networkUpdate.then((res) => res || caches.match("/index.html"));
    })
  );
});
