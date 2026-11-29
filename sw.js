/**
 * Service Worker WebMental â€” stratÃ©gie Cache-First stricte pour les ressources locales
 * et Network-Only stricte pour les API externes (Intervals.icu, Gemini, Google Apps Script).
 */

const CACHE_NAME = "webmental-v4";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./catalog.js",
  "./engine.js",
  "./fallbackGenerator.js",
  "./betEngine.js",
  "./bleHr.js",
  "./intervalsClient.js",
  "./geminiClient.js",
  "./gemini-help-widget.js",
  "./gemini-help-init.js",
  "./vault.js",
  "./outbox.js",
  "./driveSync.js",
  "./errorGuard.js",
  "./icon.svg",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./manifest.webmanifest",
];

const NETWORK_ONLY_HOSTS = new Set([
  "intervals.icu",
  "generativelanguage.googleapis.com",
  "script.google.com",
  "script.googleusercontent.com",
]);

const PRECACHE_PATH_SET = new Set(
  PRECACHE_ASSETS.map((asset) => new URL(asset, self.location.href).pathname)
);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((obsoleteKey) => caches.delete(obsoleteKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Network-Only strict sur les domaines API externes
  if (NETWORK_ONLY_HOSTS.has(url.hostname)) {
    event.respondWith(fetch(request));
    return;
  }

  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  // Cache-First strict sur PRECACHE_ASSETS
  if (PRECACHE_PATH_SET.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) {
          return cached;
        }
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok) {
          cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      })
    );
  }
});
