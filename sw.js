// IPO Pool — Service Worker.
// Strategy:
//   - Immutable versioned CDN libs (React, Supabase client, fonts): cache-first
//     so repeat loads & refreshes never block on third-party CDNs.
//   - HTML navigations & app code (build/*.js, src/*.js, src/*.css): network-first
//     with HTTP cache revalidation so deploys reach users on their very next open,
//     falling back to cache when offline.
//   - Same-origin images & manifests: stale-while-revalidate.
//   - Supabase API & other cross-origin APIs: network-only (never cached).
const CACHE = 'ipo-pool-v91';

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

  // HTML navigations & app scripts/stylesheets: network-first (revalidating
  // against GitHub Pages CDN's 10-min HTTP cache) so deploys reach both #/me
  // and #/apply/... immediately, falling back to cache when offline.
  const urlPath = new URL(url).pathname;
  const isAppCode = urlPath.endsWith('.js') || urlPath.endsWith('.css');
  if (e.request.mode === 'navigate' || isAppCode) {
    e.respondWith(
      fetch(e.request.url, { cache: 'no-cache' })
        .then(res => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE).then(cache => cache.put(e.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(e.request).then(c => c || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
    );
    return;
  }

  // Same-origin non-code assets (icons, manifests): stale-while-revalidate.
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
