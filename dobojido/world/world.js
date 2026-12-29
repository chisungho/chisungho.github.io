/* 도보지도 해외판 2026-12-24
   한국판 프로그램(/dobojido/의 화면·스크립트)을 그대로 불러오고, 카카오 지도·검색·상권·길찾기 자리에
   MapLibre + OpenStreetMap 계열 서비스를 끼운다. 한국판을 새로 올려도 이 파일은 그대로 쓴다. */
import PLACES from './places.js?v=20261224224346';

const APP = new URL('../', location.href).href, TITLE = '도보지도 · 해외판'; // 앱인토스 번들: 이 페이지(…/world/)의 한 단계 위가 한국판
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const PHOTON = 'https://photon.komoot.io/api/';
const NOMI = 'https://nominatim.openstreetmap.org/';
const KR_HOME = [126.8514, 35.1601];           // 한국판이 처음 여는 자리
const params = new URLSearchParams(location.search);
const city = PLACES.find((p) => p[0] === params.get('city'));
const START = city ? [city[1], city[2]] : [139.79553, 35.7134]; // 기본: 도쿄 센소지
const $ = (i) => document.getElementById(i);
const RAD = Math.PI / 180;
const dist = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD), a[1] - b[1]) * RAD * 6371000;
const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4;
const xy = (s) => String(s || '').split(',').map(Number);

/* ---------- 공개 서버를 아껴 쓰는 줄 세우기(서비스마다 1초에 1건) ---------- */
function lane(gap) {
  let tail = Promise.resolve(), last = 0;
  return (fn) => {
    const run = tail.then(async () => {
      const w = last + gap - Date.now();
      if (w > 0) await new Promise((r) => setTimeout(r, w));
      last = Date.now();
      return fn();
    });
    tail = run.catch(() => {});
    return run;
  };
}
const viaRoute = lane(1100), viaNomi = lane(1100), viaOver = lane(1000);
const realFetch = window.fetch.bind(window);
async function getJson(url, opt = {}, ms = 15000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await realFetch(url, { ...opt, signal: c.signal });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error('http'), { status: r.status, body: j });
    return j;
  } finally { clearTimeout(t); }
}

/* ---------- 길찾기 ---------- */
function decode(str) {
  const out = []; let i = 0, lat = 0, lng = 0;
  const next = () => { let r = 0, s = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { lat += next(); lng += next(); out.push([lng / 1e6, lat / 1e6]); }
  return out;
}
// "보도을 따라"처럼 어색한 조사를 바로잡는다.
function josa(t) {
  return t.replace(/(\S)(을|를) 따라/g, (m, c) => {
    if (!/[가-힣]/.test(c)) return `${c} 길을 따라`;
    return `${c}${(c.charCodeAt(0) - 0xac00) % 28 ? '을' : '를'} 따라`;
  }).replace(/\s+/g, ' ').replace(/\.$/, '').trim();
}
const COST = {
  BROAD_FIRST: { walking_speed: 4.5, walkway_factor: 0.9, sidewalk_factor: 0.8, alley_factor: 3 },
  SHORTEST: { walking_speed: 4.5, shortest: true },
  ACCESSIBLE: { walking_speed: 4.2, step_penalty: 600, use_hills: 0, elevator_penalty: 5 },
};
async function walk(b) {
  const pts = [b.from, ...(b.via || []), b.to].map(xy);
  if (pts.some((p) => p.length !== 2 || !p.every(Number.isFinite))) return { status: 'COORD' };
  if (pts.length === 2 && dist(pts[0], pts[1]) < 5) return { status: 'SAME_POINT' };
  if (pts.length === 2 && dist(pts[0], pts[1]) > 30000) return { status: 'TOO_FAR_AWAY' };
  const ask = (list, type) => ({
    locations: list.map((p, i) => ({ lon: p[0], lat: p[1], type: i && i < list.length - 1 ? type : 'break' })),
    costing: 'pedestrian', costing_options: { pedestrian: COST[b.mode] || COST.BROAD_FIRST }, language: 'ko-KR', units: 'kilometers',
  });
  // 경유지가 물 위나 막다른 곳이면 실패할 수 있다. 조건을 풀어 다시, 그래도 안 되면 반대쪽으로 도는 코스(새 길 찾기 중이면 바로 돌아오는 길)로 찾는다.
  const o = pts[0], end = pts[pts.length - 1], tries = [ask(pts, 'break_through')];
  if (pts.length > 2) tries.push(ask(pts, 'break'), ask(dist(o, end) < 5 ? pts.map((p, i) => (i && i < pts.length - 1 ? [2 * o[0] - p[0], 2 * o[1] - p[1]] : p)) : [o, end], 'break'));
  let r;
  for (const [n, body] of tries.entries()) {
    try { r = await viaRoute(() => getJson(VALHALLA, { method: 'POST', body: JSON.stringify(body) })); break; } catch (e) {
      const no = e.status === 400 || e.status === 404;
      if (n < tries.length - 1 && (no || e.status === 500)) continue;
      if (no) return { status: e.body?.error_code === 154 ? 'TOO_FAR_AWAY' : 'NOT_FOUND' };
      throw e;
    }
  }
  const legs = r.trip.legs, steps = [];
  legs.forEach((l, leg) => {
    const line = decode(l.shape), last = leg === legs.length - 1;
    let held = '', heldCount = 0;
    l.maneuvers.forEach((m, k) => {
      const pts2 = line.slice(m.begin_shape_index, m.end_shape_index + 1), d = Math.round(m.length * 1000);
      const start = m.type >= 1 && m.type <= 3, arrive = m.type >= 4 && m.type <= 6;
      let g = josa(m.instruction || '');
      if (arrive) g = last ? '도착' : '';
      else if (start && leg) g = '';               // 코스 중간 지점은 멈추지 않고 이어서 안내
      // 15m가 안 되는 짧은 꺾임은 다음 안내와 묶는다.
      const nx = l.maneuvers[k + 1];
      if (g && !arrive && d < 15 && nx && !(nx.type >= 4 && nx.type <= 6) && heldCount < 1) { held = g; heldCount++; steps.push({ leg, d, g: '', pts: pts2 }); return; }
      if (held) { g = g ? `${held}, 바로 이어서 ${g}` : held; held = ''; heldCount = 0; }
      steps.push({ leg, d, g, pts: pts2 });
    });
  });
  return { status: 'OK', d: Math.round(r.trip.summary.length * 1000), t: Math.round(r.trip.summary.time), steps };
}

/* ---------- 장소 이름 ---------- */
const HANGUL = /[가-힣]/;
const pickName = (t) => t['name:ko'] || t['name:en'] || t.int_name || t.name || '';
const plain = (s) => s.replace(/[\s·]/g, '').toLowerCase();
let enterAt = 0, emptyHint = false;
// 한글 지명은 위키데이터(한국어 이름표)에서 먼저 찾는다. 막히면 조용히 넘어가고 Nominatim 결과만 쓴다.
async function wiki(q) {
  const r = await getJson(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'query', format: 'json', formatversion: 2, origin: '*', generator: 'wbsearch', gwbssearch: q, gwbslanguage: 'ko', gwbslimit: 8, prop: 'coordinates|entityterms', colimit: 'max', wbetterms: 'label|description', wbetlanguage: 'ko', uselang: 'ko' })}`);
  return (r.query?.pages || []).filter((p) => p.coordinates && p.entityterms?.label).sort((a, c) => a.index - c.index).slice(0, 4)
    .map((p) => ({ name: p.entityterms.label[0], sub: p.entityterms.description?.[0] || '해외 지명', x: p.coordinates[0].lon, y: p.coordinates[0].lat }));
}
async function search(b) {
  const q = String(b.q || '').trim().slice(0, 60), at = b.at ? xy(b.at) : null;
  if (!q) return { places: [] };
  const done = Date.now() - enterAt < 400, key = plain(q);
  const mine = PLACES.filter((p) => plain(p[0]).includes(key)).map((p) => ({ name: p[0], sub: '해외 명소', x: p[1], y: p[2] }));
  emptyHint = false;
  // 명소 이름과 맞으면 바깥 서비스에 묻지 않는다.
  if (mine.length && (done || HANGUL.test(q))) return { places: mine.slice(0, 8) };
  let more = [];
  if (done) {
    const [w, r] = await Promise.all([
      HANGUL.test(q) ? wiki(q).catch(() => []) : [],
      viaNomi(() => getJson(`${NOMI}search?${new URLSearchParams({ q, format: 'jsonv2', limit: 6, 'accept-language': 'ko,en' })}`)).catch(() => null),
    ]);
    if (!r && !w.length) throw new Error('search');
    const n = (r || []).map((x) => ({ name: x.name || x.display_name.split(',')[0], sub: x.display_name.split(',').slice(1).map((s) => s.trim()).filter((s) => !/^[\d-]+$/.test(s)).slice(-4).join(', '), x: +x.lon, y: +x.lat }));
    more = [...w, ...n.filter((x) => !w.some((v) => dist([v.x, v.y], [x.x, x.y]) < 300))];
  } else if (!HANGUL.test(q)) {
    const p = new URLSearchParams({ q, limit: 7, lang: 'en' });
    const c = at || center();
    if (c) { p.set('lon', c[0].toFixed(3)); p.set('lat', c[1].toFixed(3)); }
    const r = await getJson(`${PHOTON}?${p}`);
    more = r.features.filter((f) => f.properties.name).map((f) => ({ name: f.properties.name, sub: [f.properties.street, f.properties.district, f.properties.city, f.properties.country].filter(Boolean).join(', '), x: f.geometry.coordinates[0], y: f.geometry.coordinates[1] }));
  } else emptyHint = true;                         // 한국어 이름은 검색(Enter)을 눌렀을 때만 찾는다(공개 서버 규정)
  return { places: [...mine, ...more].slice(0, 8) };
}
async function address(b) {
  const p = xy(b.at);
  if (city && near(p, START)) return { name: city[0] };
  const r = await viaNomi(() => getJson(`${NOMI}reverse?${new URLSearchParams({ lon: p[0], lat: p[1], format: 'jsonv2', zoom: 18, 'accept-language': 'ko,en' })}`));
  return { name: r.name || [r.address?.road, r.address?.house_number].filter(Boolean).join(' ') || String(r.display_name || '').split(',')[0] };
}

/* ---------- 주변 상권 ---------- */
const CAT = { FD6: '음식점', CE7: '카페', CS2: '편의점', PM9: '약국', MT1: '마트', BK9: '은행', HP8: '병원', CT1: '문화시설', AT4: '관광명소' };
const catOf = (t) => {
  const a = t.amenity, s = t.shop, u = t.tourism;
  if (/^(restaurant|fast_food|food_court)$/.test(a)) return 'FD6';
  if (a === 'cafe') return 'CE7';
  if (s === 'convenience') return 'CS2';
  if (a === 'pharmacy' || s === 'chemist') return 'PM9';
  if (/^(supermarket|department_store|mall)$/.test(s)) return 'MT1';
  if (/^(bank|bureau_de_change)$/.test(a)) return 'BK9';
  if (/^(hospital|clinic|doctors)$/.test(a)) return 'HP8';
  if (/^(theatre|cinema|arts_centre|library)$/.test(a) || /^(museum|gallery)$/.test(u)) return 'CT1';
  if (/^(attraction|viewpoint)$/.test(u)) return 'AT4';
  return '';
};
// 먼저 지도 화면이 이미 받은 자료(OpenFreeMap 타일의 가게·명소)에서 찾는다. 바깥 서버에 더 묻지 않아 빠르고 안정적이다.
const T_AMENITY = /^(restaurant|fast_food|food_court|cafe|pharmacy|bank|bureau_de_change|hospital|clinic|doctors|theatre|cinema|arts_centre|library)$/;
const T_SHOP = /^(convenience|chemist|supermarket|department_store|mall)$/, T_TOUR = /^(attraction|viewpoint|museum|gallery)$/;
async function fromTiles(at, r) {
  const ready = () => gl && styled && gl.getZoom() >= 13.5 && gl.getBounds().contains(at) && gl.areTilesLoaded();
  let out = [], still = 0;
  // 자료가 다 올 때까지 최대 20초 기다린다. 같은 수가 이어지면 끝(0곳이면 조금 더 확인).
  for (let i = 0; i < 80; i++) {
    if (ready()) {
      const got = readTiles(at, r);
      still = got.length === out.length ? still + 1 : 0; out = got;
      if (still >= (out.length ? 2 : 8)) break;
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return out;
}
function readTiles(at, r) {
  const src = Object.entries(gl.getStyle().sources).find(([, v]) => v.type === 'vector')?.[0], out = [], seen = new Set();
  for (const f of gl.querySourceFeatures(src, { sourceLayer: 'poi' })) {
    if (f.geometry.type !== 'Point') continue;
    const t = f.properties, k = t.subclass || t.class, [x, y] = f.geometry.coordinates, d = dist(at, [x, y]);
    if (d > r || !t.name) continue;
    const cat = catOf(T_AMENITY.test(k) ? { amenity: k } : T_SHOP.test(k) ? { shop: k } : T_TOUR.test(k) ? { tourism: k } : {});
    const id = `${t.name}|${x.toFixed(4)}|${y.toFixed(4)}`;
    if (!cat || seen.has(id)) continue;
    seen.add(id);
    const name = t['name:ko'] || t['name:en'] || t.name_en || t.name;
    out.push({ id, name, cat, catName: CAT[cat], detail: '', sub: t.name !== name ? t.name : '', phone: '', url: `https://www.openstreetmap.org/?mlat=${y.toFixed(5)}&mlon=${x.toFixed(5)}#map=19/${y.toFixed(5)}/${x.toFixed(5)}`, dist: Math.round(d), x, y });
  }
  return out;
}
const top = (all) => { const n = {}; return { places: all.sort((p, q) => p.dist - q.dist).filter((p) => (n[p.cat] = (n[p.cat] || 0) + 1) <= 12) }; };
const seenNear = new Map();
async function nearby(b) {
  let at = xy(b.at); if (near(at, KR_HOME)) at = START;
  const r = Math.min(1000, Math.max(100, +b.radius || 500)), key = at.map((v) => v.toFixed(3)).join();
  if (seenNear.has(key)) return seenNear.get(key);
  const tiles = await fromTiles(at, r).catch(() => []);
  if (tiles.length >= 8) { const o = top(tiles); seenNear.set(key, o); return o; }
  const a = `(around:${r},${at[1].toFixed(5)},${at[0].toFixed(5)})`;
  const q = `[out:json][timeout:15];(nwr${a}[name][amenity~"^(restaurant|fast_food|food_court|cafe|pharmacy|bank|bureau_de_change|hospital|clinic|doctors|theatre|cinema|arts_centre|library)$"];nwr${a}[name][shop~"^(convenience|chemist|supermarket|department_store|mall)$"];nwr${a}[name][tourism~"^(attraction|viewpoint|museum|gallery)$"];);out tags center 900;`;
  let data;
  try { data = await viaOver(() => getJson(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: q }) }, 12000)); }
  catch (e) { if (tiles.length) return top(tiles); throw e; }
  const all = [];
  for (const e of data.elements) {
    const t = e.tags || {}, cat = catOf(t), x = e.lon ?? e.center?.lon, y = e.lat ?? e.center?.lat;
    if (!cat || x == null) continue;
    const name = pickName(t), local = t.name && t.name !== name ? t.name : '';
    const web = /^https?:\/\//i.test(t.website || '') ? t.website : `https://www.openstreetmap.org/${e.type}/${e.id}`;
    all.push({ id: e.type + e.id, name, cat, catName: CAT[cat], detail: '', sub: [local, [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ')].filter(Boolean).join(' · '), phone: t.phone || '', url: web, dist: Math.round(dist(at, [x, y])), x, y });
  }
  const out = top(all); seenNear.set(key, out); return out;
}

/* ---------- 카카오 중계 서버로 가던 요청을 대신 처리 ---------- */
// 지도 자료가 늦게 와서 상권을 못 불러왔으면, 지도가 다 그려진 뒤 한 번씩(최대 3번) 다시 불러온다.
let shopFailed = false, shopRetry = 0;
const ROUTES = { '/config': async () => ({ jsKey: 'world' }), '/search': search, '/nearby': nearby, '/address': address, '/walk': walk };
window.fetch = async (input, opt) => {
  const url = typeof input === 'string' ? input : input.url;
  const m = /^https:\/\/walk-api\.[^/]+(\/[a-z]+)$/.exec(url);
  if (!m || !ROUTES[m[1]]) return realFetch(input, opt);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  try { return json(await ROUTES[m[1]](JSON.parse(opt?.body || '{}'))); }
  catch (e) {
    if (m[1] === '/nearby') shopFailed = true;
    console.warn('[도보지도 해외판]', m[1], e.status || e.message); return json({ error: 'upstream' }, e.status === 429 ? 429 : 502);
  }
};

/* ---------- 카카오 지도 자리에 MapLibre ---------- */
let gl = null, styled = false, waiting = [], seq = 0;
const center = () => { if (!gl) return null; const c = gl.getCenter(); return [c.lng, c.lat]; };
const whenStyled = (f) => (styled ? f() : waiting.push(f));
const zoomOf = (level) => 19 - level;
const pt = (l) => [l.getLng(), l.getLat()];
class LatLng { constructor(lat, lng) { this.a = lat; this.o = lng; } getLat() { return this.a; } getLng() { return this.o; } }
class LatLngBounds { constructor() { this.b = new maplibregl.LngLatBounds(); } extend(l) { this.b.extend(pt(l)); } }
class KMap {
  constructor(el, o) {
    const c = pt(o.center);
    gl = new maplibregl.Map({ container: el, style: STYLE, center: near(c, KR_HOME) ? START : c, zoom: zoomOf(o.level), attributionControl: { compact: true }, pitchWithRotate: false, dragRotate: false });
    // 처음 여는 지역은 지도 자료를 받는 데 몇 초 걸린다. 그동안 빈 화면으로 보이지 않게 알린다.
    const load = document.createElement('p'); load.className = 'wload'; load.textContent = '지도를 그리는 중이에요…'; el.append(load);
    setInterval(() => { load.hidden = styled && (gl.areTilesLoaded() || gl.queryRenderedFeatures().length > 30);
      if (shopFailed && shopRetry < 3 && styled && gl.areTilesLoaded()) { shopFailed = false; shopRetry++; $('shopRefresh')?.click(); }
    }, 500);
    gl.touchZoomRotate.disableRotation();
    gl.on('styleimagemissing', (e) => { if (!gl.hasImage(e.id)) gl.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }); });
    gl.once('load', () => el.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    gl.once('style.load', () => {
      // 지명·건물 이름은 한국어 → 영어 → 현지어 순서로. 길 이름은 표지판과 맞춰 현지어 그대로.
      for (const l of gl.getStyle().layers) {
        const f = l.type === 'symbol' && l.layout?.['text-field'];
        if (f && l['source-layer'] !== 'transportation_name' && JSON.stringify(f).includes('name')) gl.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:ko'], ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']]);
      }
      styled = true; waiting.splice(0).forEach((f) => f());
    });
  }
  getCenter() { const c = gl.getCenter(); return new LatLng(c.lat, c.lng); }
  setLevel(n) { gl.jumpTo({ zoom: zoomOf(n) }); }
  panTo(l) { gl.easeTo({ center: pt(l), duration: 350 }); }
  /* 안내 중: 내 둘레 m미터를 가는 방향이 위로 오게 보여 준다(heading.js) */
  around(l, way, m) {
    const c = gl.getContainer(), px = Math.min(c.clientWidth, c.clientHeight) / 2 || 150;
    gl.easeTo({ center: pt(l), bearing: way, zoom: Math.log2((78271.517 * Math.cos((l.getLat() * Math.PI) / 180) * px) / m), duration: 500 });
  }
  setBounds(b, t = 0, r = 0, m = 0, l = 0) { gl.fitBounds(b.b, { bearing: 0, padding: { top: t, right: r, bottom: m, left: l }, duration: 0, maxZoom: 17 }); }
  relayout() { gl.resize(); }
}
class CustomOverlay {
  constructor(o) {
    const box = document.createElement('div'), in1 = document.createElement('div');
    box.style.cssText = `width:0;height:0;z-index:${o.zIndex || 1}`;
    in1.className = 'wmk'; in1.style.transform = `translate(${-o.xAnchor * 100}%,${-o.yAnchor * 100}%)`;
    in1.append(o.content); box.append(in1);
    this.m = new maplibregl.Marker({ element: box, anchor: 'top-left' }).setLngLat(pt(o.position));
  }
  setMap(m) { if (m) this.m.addTo(gl); else this.m.remove(); }
}
const DASH = { shortdash: [1.4, 1.8], dashed: [2, 2], longdash: [4, 2] };
class Polyline {
  constructor(o) {
    this.id = `walk-line-${++seq}`; this.live = true;
    whenStyled(() => {
      if (!this.live) return;
      gl.addSource(this.id, { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: o.path.map(pt) } } });
      gl.addLayer({ id: this.id, type: 'line', source: this.id, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': o.strokeWeight, 'line-color': o.strokeColor, 'line-opacity': o.strokeOpacity, ...(DASH[o.strokeStyle] ? { 'line-dasharray': DASH[o.strokeStyle] } : {}) } });
    });
  }
  setMap(m) { if (m) return; this.live = false; if (gl.getLayer(this.id)) { gl.removeLayer(this.id); gl.removeSource(this.id); } }
}
let tapMap = null;
window.__doboMap = () => gl;
window.kakao = { maps: {
  load: (f) => f(), LatLng, LatLngBounds, Map: KMap, CustomOverlay, Polyline,
  event: { addListener: (m, type, f) => { if (type === 'click') tapMap = f; gl.on(type, (e) => f({ latLng: new LatLng(e.lngLat.lat, e.lngLat.lng) })); } },
} };
const realAppend = document.head.append.bind(document.head);
document.head.append = (...n) => {                 // 카카오 지도 스크립트는 받지 않는다
  if (n.length === 1 && n[0].tagName === 'SCRIPT' && /dapi\.kakao\.com/.test(n[0].src)) { setTimeout(() => n[0].onload?.(), 0); return; }
  realAppend(...n);
};

/* ---------- 음성: 한국어 목소리가 못 읽는 글자(한자·가나·태국어 등)는 빼고 읽는다 ---------- */
const FOREIGN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Greek}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}\p{Script=Devanagari}]/u;
const forVoice = (t) => t.split(' ').filter((w) => !FOREIGN.test(w)).join(' ').replace(/ +([.,])/g, '$1');
// 산행 안내 음성: 가까운 명소가 속한 나라의 말을 고른다. 준비된 언어가 없는 나라는 영어.
const LANG_OF = { 일본: 'ja', 대만: 'zh', 홍콩: 'zh', 중국: 'zh', 마카오: 'zh', 베트남: 'vi', 태국: 'th', 이탈리아: 'it', 프랑스: 'fr', '스페인·포르투갈': 'es', 인도네시아: 'id' };
window.doboGuideLang = (x, y) => {
  const k = Math.cos(y * Math.PI / 180); let best = null;
  for (const p of PLACES) { const d = Math.hypot((p[1] - x) * k, p[2] - y); if (!best || d < best.d) best = { d, g: p[3] }; }
  if (best && best.g === '스페인·포르투갈' && x < -6.5 && y < 42) return 'en';   // 포르투갈
  return best && best.d < 9 ? LANG_OF[best.g] || 'en' : 'en';
};
window.doboVoiceText = (t) => forVoice(t) || '안내';
const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(v) {
  const m = /^(https:\/\/walk-api\.[^?]+\/tts\?q=)(.+)$/.exec(v);
  src.set.call(this, m ? m[1] + encodeURIComponent(forVoice(decodeURIComponent(m[2])) || '안내') : v);
} });

/* ---------- 화면 꾸미기와 시작 ---------- */
function dress() {
  const bar = document.querySelector('.webbar');
  if (bar) { bar.querySelector('span').textContent = TITLE; let t = bar.querySelector('.toss'); if (!t) { t = document.createElement('a'); t.className = 'toss'; bar.append(t); } t.textContent = '🇰🇷 한국판'; t.href = APP; t.removeAttribute('target'); bar.querySelector('.world')?.remove(); }
  const w = document.createElement('div'); w.className = 'wbar';
  const sel = document.createElement('select'); sel.setAttribute('aria-label', '여행지 고르기');
  sel.append(new Option('🌏 여행지 고르기 (산책 코스 바로 보기)', ''), ...[...new Set(PLACES.map((p) => p[3]))].map((g) => { const o = document.createElement('optgroup'); o.label = g; o.append(...PLACES.filter((p) => p[3] === g).map((p) => new Option(p[0], p[0]))); return o; }));
  sel.value = city ? city[0] : '';
  sel.onchange = () => { if (sel.value) location.href = `${location.pathname}?city=${encodeURIComponent(sel.value)}`; };
  const tip = document.createElement('p'); tip.textContent = '목록에 없는 곳도 전 세계 어디나 돼요. 출발 칸에 지명을 쓰고 키보드의 검색(Enter)을 누르거나, 지도를 누르세요.';
  w.append(sel, tip);
  const slot = $('worldSlot');                    // 새 화면(구글플레이·홈페이지)은 자리를 따로 둔다
  if (slot) { slot.hidden = false; slot.append(w); } else if (bar) bar.after(w); else document.body.prepend(w);
  const ask = document.querySelector('#ask p');
  if (ask) ask.textContent = '위치는 지도를 보여주고 길과 주변 상권을 찾는 데만 써요. 해외 지도 서비스(OpenStreetMap 계열)에 전달하고, 저희 서버에는 저장하지 않아요. 걸은 기록은 이 기기에만 남아요.';
  const n = document.createElement('p'); n.className = 'wnote';
  n.innerHTML = '나라에 따라 길·가게 정보가 실제와 다를 수 있으니 현장 표지판을 먼저 확인해 주세요. 중국은 정보가 적어요.<br>지도·장소 © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap 기여자</a> · 지도 화면 OpenFreeMap · 길찾기 Valhalla(FOSSGIS) · 검색 Nominatim·Photon·Wikidata';
  document.querySelector('main .side')?.append(n);
  for (const k of ['from', 'to']) {
    $(k).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) enterAt = Date.now(); }, true);
    $(k).setAttribute('enterkeyhint', 'search');
    new MutationObserver(() => { const p = $(k + 'Sug').querySelector('p'); if (p && emptyHint) { emptyHint = false; p.textContent = '키보드의 검색(Enter)을 누르면 전 세계에서 찾아봐요.'; } }).observe($(k + 'Sug'), { childList: true });
  }
}
function begin() {
  let n = 0;
  const t = setInterval(() => {
    if (!tapMap || !$('mapMsg').hidden) { if (++n > 80) clearInterval(t); return; }
    clearInterval(t);
    if (params.get('gps') === '1') return $('gps').click();
    // 고른 여행지를 출발지로 넣어 코스를 바로 보여 준다(길찾기 상태면 산책 코스로 바꾼다).
    if (city) {
      const walkTab = $('tabs').querySelector('input[value="walk"]');
      if (!walkTab.checked) walkTab.click();
      tapMap({ latLng: new LatLng(city[2], city[1]) });
    }
  }, 150);
}
try {
  const doc = new DOMParser().parseFromString(await (await realFetch(APP, { cache: 'no-cache' })).text(), 'text/html');
  const css = [...doc.querySelectorAll('link[rel="stylesheet"]')].map((l) => new URL(l.getAttribute('href'), APP).href);
  const js = new URL(doc.querySelector('script[type="module"][src]').getAttribute('src'), APP).href;
  await Promise.all(css.map((h) => new Promise((ok) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = h; l.onload = l.onerror = ok; realAppend(l); })));
  doc.querySelectorAll('body script').forEach((s) => s.remove());
  $('wfail').remove();
  document.body.append(...doc.body.childNodes);
  dress();
  await import(js);
  begin();
} catch (e) {
  console.error(e);
  const f = $('wfail'); if (f) f.innerHTML = `해외판을 열지 못했어요. 잠시 뒤에 다시 시도해 주세요.<br><a href="${APP}">한국판으로 가기</a>`;
}
