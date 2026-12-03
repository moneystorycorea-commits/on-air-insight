// 앱 셸만 캐시한다(P8 §1, A10). 리포트 API(/api/)와 데모 토큰은 절대 캐시하지 않는다(서버 응답도 no-store).
const CACHE = 'onair-insight-shell-v2';
const SHELL = ['./', 'index.html', 'app.js', 'styles.css', 'manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const isShell = (url) => url.origin === location.origin && SHELL.some((p) => new URL(p, self.registration.scope).pathname === url.pathname);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !isShell(url)) return; // 데이터·토큰·그 밖의 요청은 네트워크로만
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request).then((m) => m || caches.match('index.html'))));
});
