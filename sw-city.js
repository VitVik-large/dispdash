// Сервис-воркер мобильного монитора «Город».
// Страница и иконки — «сначала сеть, при обрыве — из кэша». Данные (script.google.com) не кэшируются никогда:
// чужие адреса воркер не трогает, поэтому на экране всегда свежие данные или явная ошибка связи.
const CACHE = 'city-v2';
const SHELL = ['/city-mobile.html', '/manifest-city.json', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('city-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;     // данные и CDN — мимо воркера
  const isPage = req.mode === 'navigate';
  e.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (res.ok && (isPage || SHELL.includes(url.pathname))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(isPage && url.pathname === '/city-mobile.html' ? '/city-mobile.html' : req, copy));
        }
        return res;
      })
      .catch(() => caches.match(isPage && url.pathname.startsWith('/city') ? '/city-mobile.html' : req, { ignoreSearch: true })
        .then((r) => r || new Response('Нет связи', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })))
  );
});
