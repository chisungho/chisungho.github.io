/* 홈페이지판 오프라인 저장. 이 폴더(/dobojido/) 안의 화면·코스 자료만 맡고, 지도·길찾기 서버는 건드리지 않는다. */
const NAME = 'dobojido-v11.6.0';
const DATA = ['trails-index.json', 'trails-kr.json', ...['chungcheong', 'gangwon', 'gyeongsang', 'jeju', 'jeolla', 'long', 'sudo'].map((r) => `kr-courses-${r}.json`), 'hike/index.json', 'hike/signs.json', 'hike/places.json', 'pack/version.json', 'transit-kr.json'].map((f) => `./data/${f}`);
const key = (url) => { const u = new URL(url); return u.origin + u.pathname; };   // ?v= 등은 빼고 저장

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const c = await caches.open(NAME), page = await fetch('./', { cache: 'reload' });
  const html = await page.clone().text();
  await c.put(key(self.registration.scope), page);
  const files = [...html.matchAll(/(?:src|href)="(\.\/(?:assets\/|region\.js|dobojido-logo|manifest)[^"]*)"/g)].map((m) => m[1]);
  await Promise.all([...new Set([...files, ...DATA])].map(async (f) => { const r = await fetch(f); if (r.ok) await c.put(key(r.url), r); }));
  // 안내 말 녹음은 작은 파일이 수백 개라 몇 개씩 나누어 받는다. 못 받은 것은 처음 들을 때 저장된다.
  const ids = await fetch('./voice/ko/index.json').then((r) => r.json()).catch(() => []);
  await Promise.all(Array.from({ length: 8 }, async () => { while (ids.length) { const f = `./voice/ko/${ids.pop()}.mp3`; await fetch(f).then((r) => (r.ok ? c.put(key(r.url), r) : 0)).catch(() => 0); } }));
  self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const n of await caches.keys()) if (n.startsWith('dobojido-') && n !== NAME) await caches.delete(n);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url), scope = self.registration.scope;
  if (e.request.method !== 'GET' || !u.href.startsWith(scope)) return;
  const path = u.href.slice(scope.length).split(/[?#]/)[0];
  if (path.startsWith('world/') || path.endsWith('hike-pack.json') || path.startsWith('data/walk/')) return;   // 해외판은 바깥 지도가 있어야 열리고, 자료 묶음과 걷는 길 조각은 받는 쪽이 따로 저장한다
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    const save = async () => { const r = await fetch(e.request); if (r.status === 200) await c.put(key(u.href), r.clone()).catch(() => {}); return r; };
    const hit = (await c.match(key(u.href))) || (e.request.mode === 'navigate' && (path === '' || path === 'index.html') ? await c.match(key(scope)) : null);
    if (!hit) return save();
    if (path.startsWith('assets/')) return hit;               // 이름에 내용 표시가 있어 바뀌지 않는다
    // 나머지는 새것 먼저. 신호가 약해 2.5초 안에 오지 않으면 저장해 둔 것으로 열고, 새것은 뒤에서 마저 받아 다음에 쓴다.
    const net = save().then((r) => (r.ok ? r : hit), () => hit);
    e.waitUntil(net);
    return Promise.race([net, new Promise((ok) => setTimeout(ok, 2500, hit))]);
  })());
});
