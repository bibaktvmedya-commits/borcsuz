// Borçsuz service worker: uygulamayı çevrimdışı açar.
const CACHE = 'borcsuz-v10';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Kur servisleri her zaman internetten
  if (u.hostname.includes('frankfurter') || u.hostname.includes('er-api')) return;
  // Uygulama dosyaları: önce internet (güncel sürüm), yoksa önbellek
  // aynı sitedeki dosyalar tarayıcı önbelleği atlanarak sunucuya sorulur; böylece yeni sürüm hemen gelir
  const req = u.origin === location.origin ? new Request(u.href, {cache:'no-cache', credentials:'same-origin'}) : e.request;
  e.respondWith(fetch(req).then(r => {
    if (r.ok && (u.origin === location.origin || u.hostname.includes('fonts.g'))) { const c = r.clone(); caches.open(CACHE).then(ca => ca.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request, {ignoreSearch: true}).then(r => r || caches.match('index.html'))));
});
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.openWindow('./#ozet')); });
