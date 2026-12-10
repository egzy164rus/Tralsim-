/* Service worker: офлайн-кэш для PWA.
   - оболочка (HTML/JS/шрифты-вендоры/данные карты) кэшируется при установке;
   - текстуры (web/tex/…) подтягиваются в кэш по мере обращения и больше не
     запрашиваются по сети;
   - навигационные запросы — «сеть, при неудаче кэш», чтобы обновления
     подхватывались сразу, как только появился интернет.
   Чтобы сбросить кэш после обновления файлов — поменяйте VERSION. */

const VERSION = 'chelyabinsk-3d-v10';
const SHELL = [
  './',
  './index.html',
  './app.js',
  './scene3d.js',
  './scene2d.js',
  './drive.js',
  './wires.js',
  './precip.js',
  './audio.js',
  './pwa.js',
  './terrain.js',
  './quadrants.json',
  './route.js',
  './vehicle.js',
  './career.js',
  './ai_trolley.js',
  './poles.js',
  './start.js',
  './quadrants.js',
  './announcer.js',
  './controls.js',
  './schedule.js',
  './stopsign.js',
  './winter.js',
  './vendor/GLTFLoader.js',
  './models/models.json',
  './routes.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/three.module.js',
  './vendor/OrbitControls.js',
  './vendor/BufferGeometryUtils.js',
  // данные карты и рельеф (~8,5 МБ и ~5,5 МБ) специально НЕ предзагружаем: они попадут
  // в кэш при первом обращении, иначе установка SW слишком долгая
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // по одному, чтобы один сбой не отменил всю установку
    await Promise.all(SHELL.map(async (url) => {
      try { await cache.add(new Request(url, { cache: 'reload' })); } catch (err) { /* не критично */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // навигация: свежая страница, если сеть есть
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(VERSION);
        cache.put(req, fresh.clone());
        return fresh;
      } catch (err) {
        const cache = await caches.open(VERSION);
        return (await cache.match(req)) || (await cache.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // текстуры и вендоры — cache-first (меняются редко, весят много)
  if (url.pathname.includes('/tex/') || url.pathname.includes('/vendor/') || url.pathname.includes('/icons/')) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (err) {
        return hit || Response.error();
      }
    })());
    return;
  }

  // код (js/html) — network-first: после обновления сайта не бывает «смеси» версий
  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.html')) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const fresh = await fetch(req, { cache: 'no-cache' });
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (err) {
        return (await cache.match(req)) || Response.error();
      }
    })());
    return;
  }

  // остальное — stale-while-revalidate
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req);
    const network = fetch(req).then((fresh) => {
      if (fresh && fresh.ok) cache.put(req, fresh.clone());
      return fresh;
    }).catch(() => null);
    return hit || (await network) || Response.error();
  })());
});
