// SpotiFree PWA Service Worker v8 — safe pass-through (never intercepts cross-origin or API calls)
const CACHE_NAME = 'spotifree-pwa-v8';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // NEVER intercept cross-origin requests (i.ytimg.com, youtube.com, fonts, googlevideo) or /api/ routes
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }
});
