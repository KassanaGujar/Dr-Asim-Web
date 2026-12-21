/* Service worker for the site (scope: /, registered by sw-register.js). Repeat visits: no network for anything heavy.
   - heavy / immutable assets (frames, live realm dist files, vendor three.js, images, glb, bin, video, fonts, hashed names): cache-first
   - html, css, js, json configs: stale-while-revalidate (instant, refreshed in the background)
   - live3d/realms.json + dist/<id>/realm.json: network first (a rebuild must never be paired with an old manifest); the loader reads realm.<hash>.json (immutable)
   Bump VERSION to drop every cache. On localhost it is opt-in (?sw=1) so it never serves stale code to someone iterating. */
const VERSION = 'site-3c4ca52e';
// the realm index and the plain realm manifest name the current build: always network first (cache only as the offline fallback), never stale-while-revalidate / cache-first
const FRESH = /\/live3d\/realms\.json$|\/live3d\/dist\/[^/]+\/realm\.json$/;
const HEAVY = /\/(frames|live3d\/dist|live3d\/realms|live3d\/vendor)\/|\.(webp|avif|png|jpg|glb|bin|ivf|wasm|woff2|ktx2)$|[.-][0-9a-f]{8,16}\.[a-z0-9]+$/i;

self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || req.headers.has('range') || /\/sw\.js$/.test(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (FRESH.test(url.pathname)) {
      try { const res = await fetch(req, { cache: 'no-cache' }); if (res.ok && res.status === 200) cache.put(req, res.clone()).catch(() => {}); return res; } catch (err) { if (hit) return hit; throw err; }
    }
    const fetchAndStore = async () => {
      const res = await fetch(req);
      if (res.ok && res.status === 200) cache.put(req, res.clone()).catch(() => {});
      return res;
    };
    if (HEAVY.test(url.pathname)) return hit || fetchAndStore();
    if (hit) { e.waitUntil(fetchAndStore().catch(() => {})); return hit; }
    return fetchAndStore();
  })());
});
