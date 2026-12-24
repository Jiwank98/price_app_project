// 오프라인에서도 열리도록 앱 파일을 저장하고, data.json은 항상 새로 받아 옵니다(실패하면 저장본 사용).
const CACHE = 'price-app-v11';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'data.json', 'config.json'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const name = url.pathname.endsWith('/config.json') ? 'config.json' : url.pathname.endsWith('/data.json') ? 'data.json' : '';
  const isData = !!name;
  const isPage = e.request.mode === 'navigate' || url.pathname.endsWith('/index.html');
  if (isData || isPage) {
    // 네트워크 우선: 최신 데이터·새 버전을 먼저 시도
    e.respondWith(
      fetch(e.request).then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(isData ? name : (isPage ? 'index.html' : e.request), copy));
        return r;
      }).catch(() => caches.match(isData ? name : 'index.html'))
    );
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
