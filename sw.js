/* Wörterbuch service worker: app shell offline; dictionary data is cached by the page (wb-data-*). */
const SHELL = 'wb-shell-v7';
const FILES = ['./', 'index.html', 'wotd.js', 'app.js', 'styles.css', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
// body font (Crimson Text, SIL OFL) from jsDelivr — kept in its own cache so app updates don't re-download it
const FONT_CACHE = 'wb-fonts-v1';
const FONT_BASE = 'https://cdn.jsdelivr.net/npm/@fontsource/crimson-text@5/files/crimson-text-latin-';
const FONTS = ['400-normal', '400-italic', '600-normal', '600-italic'].map(v => FONT_BASE + v + '.woff2');

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    await caches.open(SHELL).then(c => c.addAll(FILES));
    try { const fc = await caches.open(FONT_CACHE); await Promise.all(FONTS.map(async u => { if (!(await fc.match(u))) await fc.add(u).catch(() => {}); })); } catch {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('wb-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // fonts: cache first, network once
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/@fontsource/')) {
    e.respondWith((async () => {
      const fc = await caches.open(FONT_CACHE);
      const hit = await fc.match(req.url);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok) fc.put(req.url, r.clone());
      return r;
    })());
    return;
  }
  if (url.origin !== location.origin) return;

  // dictionary data: whatever the page cached (any wb-data-* cache), else network
  if (url.pathname.includes('/data/')) {
    if (url.pathname.endsWith('/meta.json')) {
      e.respondWith(fetch(req).catch(() => caches.match(req)));
    } else {
      e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
    }
    return;
  }

  // app shell: cached copy immediately, refreshed in the background
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const key = req.mode === 'navigate' ? 'index.html' : req;
    const hit = await cache.match(key, { ignoreSearch: true });
    const net = fetch(req).then(r => {
      if (r.ok) cache.put(req.mode === 'navigate' ? 'index.html' : req, r.clone());
      return r;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline', { status: 503 });
  })());
});
