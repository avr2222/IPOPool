// IPO Pool — Service Worker.
// Strategy:
//   - Immutable versioned CDN libs (React, Supabase client, fonts): cache-first
//     so repeat loads & refreshes never block on third-party CDNs.
//   - HTML navigations: network-first (picks up new deploys immediately) with
//     cache fallback when offline.
//   - Same-origin static assets (JS, CSS, icons, manifests): stale-while-
//     revalidate so refreshes serve instantly from cache while refreshing in
//     the background; bumping CACHE on deploy pre-caches the new bundles.
//   - Supabase API & other cross-origin APIs: network-only (never cached).
const CACHE = 'ipo-pool-v79';

const APP_ASSETS = [
  './',
  './index.html',
  './src/tokens.css',
  './src/supabase-client.js',
  './src/db.js',
  './build/core.js',
  './build/member.js',
  './build/admin.js',
  './icon.svg',
  './manifest.json',
  './manifest-member.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.allSettled(APP_ASSETS.map(a => cache.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = e.request.url;

  const isCDN = url.includes('unpkg.com') || url.includes('cdn.jsdelivr.net')
             || url.includes('fonts.googleapis') || url.includes('fonts.gstatic');
  const isSameOrigin = new URL(url).origin === self.location.origin;

  // Supabase (and any other cross-origin API): network-only, never cached.
  if (!isCDN && !isSameOrigin) return;

  // Version-pinned CDN libraries: cache-first.
  if (isCDN) {
    e.respondWith(
      caches.match(e.request).then(cached => {
        if (cached) return cached;
        return fetch(e.request).then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then(cache => cache.put(e.request, clone));
          }
          return res;
        });
      })
    );
    return;
  }

  // HTML navigations: network-first so deploys reach users immediately,
  // falling back to cached shell when offline.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then(cache => cache.put(e.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(e.request).then(c => c || caches.match('./index.html')))
    );
    return;
  }

  // Same-origin sub-resources (bundles, CSS, icons, manifests):
  // stale-while-revalidate for instant page loads and refreshes.
  e.respondWith(
    caches.match(e.request).then(cached => {
      const networkFetch = fetch(e.request)
        .then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then(cache => cache.put(e.request, clone));
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        e.waitUntil(networkFetch);
        return cached;
      }
      return networkFetch.then(res => res || Response.error());
    })
  );
});
