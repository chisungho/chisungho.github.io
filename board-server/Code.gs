// csh2020.com 게시판 서버 (Google Apps Script 웹 앱)
// 글 저장: 구글 시트 / 새 글 알림: 관리자 메일 / 관리자 확인: GitHub 저장소 쓰기 권한 토큰

var ADMIN_EMAIL = 'hgy671001@gmail.com';
var REPO_API = 'https://api.github.com/repos/chisungho/chisungho.github.io';
var SITE = 'https://csh2020.com';
var HEAD = ['id', 'ts', 'date', 'title', 'body', 'author', 'private', 'salt', 'hash', 'deleted', 'imgs'];
// 사진(2026-11-18): 시트 'images'에 [글 id, 순서, 조각 번호, base64 조각] 으로 나눠 저장 (셀 한도 5만 자)
var IMG_MAX = 3, IMG_MAXLEN = 900000, IMG_CHUNK = 45000;

function sheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  var ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create('csh2020 게시판 글');
    props.setProperty('SHEET_ID', ss.getId());
    ss.getSheets()[0].setName('posts').appendRow(HEAD);
  }
  var sh = ss.getSheetByName('posts');
  if (sh.getLastColumn() < HEAD.length) sh.getRange(1, HEAD.length).setValue(HEAD[HEAD.length - 1]);
  return sh;
}

function imgSheet_() {
  var ss = sheet_().getParent();
  return ss.getSheetByName('images') || ss.insertSheet('images');
}

function saveImgs_(id, list) {
  var rows = [];
  list.forEach(function (u, i) {
    for (var k = 0, c = 0; k < u.length; k += IMG_CHUNK, c++) rows.push([id, i, c, "'" + u.slice(k, k + IMG_CHUNK)]);
  });
  if (!rows.length) return;
  var sh = imgSheet_();
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
}

function imgs_(id) {
  var sh = imgSheet_();
  if (!sh.getLastRow()) return [];
  var cells = sh.getRange(1, 1, sh.getLastRow(), 1).createTextFinder(id).matchEntireCell(true).findAll();
  if (!cells.length) return [];
  var parts = cells.map(function (c) { return sh.getRange(c.getRow(), 1, 1, 4).getValues()[0]; });
  parts.sort(function (a, b) { return a[1] - b[1] || a[2] - b[2]; });
  var out = [];
  parts.forEach(function (r) { out[r[1]] = (out[r[1]] || '') + String(r[3]); });
  return out.filter(function (u) { return u; });
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function rows_() {
  var v = sheet_().getDataRange().getValues();
  var list = [];
  for (var i = 1; i < v.length; i++) {
    var o = {};
    HEAD.forEach(function (k, j) { o[k] = v[i][j]; });
    o.row = i + 1;
    o.private = o.private === true || o.private === 'TRUE';
    o.deleted = o.deleted === true || o.deleted === 'TRUE';
    if (!o.deleted) list.push(o);
  }
  return list.reverse();
}

function hash_(salt, pw) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function clip_(s, n) { return String(s == null ? '' : s).replace(/\r/g, '').trim().slice(0, n); }

function maskName_(s) { s = String(s || '익명'); return s.length <= 1 ? s : s.charAt(0) + '*'.repeat(Math.min(s.length - 1, 3)); }

function isAdmin_(token) {
  token = String(token || '').trim();
  if (!token) return false;
  var key = 'adm_' + hash_('k', token).slice(0, 40);
  var cache = CacheService.getScriptCache();
  if (cache.get(key) === '1') return true;
  try {
    var r = UrlFetchApp.fetch(REPO_API, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }, muteHttpExceptions: true });
    var j = JSON.parse(r.getContentText());
    if (r.getResponseCode() === 200 && j.permissions && j.permissions.push) { cache.put(key, '1', 1800); return true; }
  } catch (e) {}
  return false;
}

function pub_(p, full) {
  var o = { id: p.id, ts: Number(p.ts), date: Utilities.formatDate(new Date(Number(p.ts)), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'), private: p.private, imgs: Number(p.imgs) || 0 };
  if (p.private && !full) {
    o.title = '비공개 글입니다';
    o.author = maskName_(p.author);
  } else {
    o.title = p.title; o.author = full ? p.author : maskName_(p.author); o.body = p.body;
  }
  return o;
}

function doGet(e) {
  var a = (e.parameter || {}).a || 'list';
  if (a === 'list') return out_({ ok: true, items: rows_().map(function (p) { return pub_(p, false); }) });
  if (a === 'img') {
    var p = find_(String(e.parameter.id || ''));
    if (!p || p.private) return out_({ ok: false, error: '사진을 볼 수 없습니다.' });
    return out_({ ok: true, imgs: imgs_(p.id) });
  }
  if (a === 'vc') return out_(visit_(String((e.parameter || {}).op || 'get')));
  if (a === 'ev') return out_(useHit_(String((e.parameter || {}).k || '')));
  if (a === 'usage') return out_(useStats_());
  if (a === 'an') return out_(analytics_(e.parameter || {}));
  if (a === 'rates') {
    var r = loadRates_();
    return out_(r.ok ? r : { ok: false });
  }
  return out_({ ok: false, error: 'unknown' });
}

// ===== 은행금리·환율: 매일 오전 9시(KST) 갱신 =====
var FX_CODES = { USD: 1, JPY: 100, EUR: 1, CNY: 1, GBP: 1, AUD: 1 };
var NET_BANKS = /카카오뱅크|토스뱅크|케이뱅크/;

function fetchFx_() {
  var j = JSON.parse(UrlFetchApp.fetch('https://open.er-api.com/v6/latest/KRW').getContentText());
  if (j.result !== 'success') throw new Error('fx');
  var props = PropertiesService.getScriptProperties();
  var hist = JSON.parse(props.getProperty('FX_HIST') || '{}');
  var day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  var today = {};
  Object.keys(FX_CODES).forEach(function (c) { today[c] = Math.round(FX_CODES[c] / j.rates[c] * 100) / 100; });
  hist[day] = today;
  var days = Object.keys(hist).sort().slice(-7);
  var kept = {}; days.forEach(function (d) { kept[d] = hist[d]; });
  props.setProperty('FX_HIST', JSON.stringify(kept));
  return Object.keys(FX_CODES).map(function (c) {
    var h = days.map(function (d) { return kept[d][c]; });
    var prev = h.length > 1 ? h[h.length - 2] : h[0];
    return { code: c, baseRate: today[c], change: Math.round((today[c] - prev) * 100) / 100, history: h };
  });
}

// 금융감독원 금융상품통합비교공시 오픈API (인증키는 스크립트 속성 FSS_KEY)
function fetchFss_(kind, key) {
  // 020000: 은행, 030300: 저축은행
  return fetchFssGroup_(kind, key, '020000').concat(fetchFssGroup_(kind, key, '030300'));
}

function fetchFssGroup_(kind, key, grp) {
  var url = 'https://finlife.fss.or.kr/finlifeapi/' + (kind === 'deposit' ? 'depositProductsSearch' : 'savingProductsSearch') + '.json?auth=' + key + '&topFinGrpNo=' + grp + '&pageNo=1';
  var res = JSON.parse(UrlFetchApp.fetch(url).getContentText()).result;
  var byCode = {};
  res.optionList.forEach(function (o) {
    if (kind === 'saving' && o.rsrv_type_nm && o.rsrv_type_nm.indexOf('자유') < 0) return;
    var m = Number(o.save_trm), b = Number(o.intr_rate) || 0, x = Number(o.intr_rate2) || b;
    var r = (byCode[o.fin_prdt_cd] = byCode[o.fin_prdt_cd] || {});
    if (!r[m] || x > r[m][1]) r[m] = [b, x];
  });
  return res.baseList.filter(function (p) { return byCode[p.fin_prdt_cd]; }).map(function (p) {
    var rates = byCode[p.fin_prdt_cd], terms = Object.keys(rates).map(Number).sort(function (a, b) { return a - b; });
    var ref = rates[12] || rates[terms[0]];
    return {
      id: kind + '_' + p.fin_prdt_cd, bank: p.kor_co_nm, sector: grp === '030300' ? 'savings_bank' : NET_BANKS.test(p.kor_co_nm) ? 'internet' : 'commercial', type: kind,
      productName: p.fin_prdt_nm, rateBase: ref[0], rateMax: ref[1], periodMonths: terms, rates: rates,
      preferentialCond: String(p.spcl_cnd || '없음').replace(/\s+/g, ' ').slice(0, 160), joinTarget: String(p.join_member || '').slice(0, 60),
      maxLimit: p.max_limit ? Number(p.max_limit).toLocaleString('ko-KR') + '원' : '제한없음'
    };
  });
}

// 금리 데이터는 시트 'rates'에 나눠 저장 (속성은 9KB 한도라 부족)
function ratesSheet_() {
  var ss = sheet_().getParent();
  return ss.getSheetByName('rates') || ss.insertSheet('rates');
}
function loadRates_() {
  var sh = ratesSheet_(), n = sh.getLastRow();
  if (!n) return {};
  try { return JSON.parse(sh.getRange(1, 1, n, 1).getValues().map(function (r) { return r[0]; }).join('')); } catch (e) { return {}; }
}
function saveRates_(o) {
  var s = JSON.stringify(o), parts = [];
  for (var i = 0; i < s.length; i += 40000) parts.push(["'" + s.slice(i, i + 40000)]);
  var sh = ratesSheet_();
  sh.clear();
  sh.getRange(1, 1, parts.length, 1).setValues(parts);
}

function updateRates() {
  var props = PropertiesService.getScriptProperties();
  var old = loadRates_();
  var now = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy.MM.dd HH:mm');
  var out = { ok: true, updated: now, fx: old.fx || null, fxDate: old.fxDate || null, products: old.products || null, productsDate: old.productsDate || null };
  try { out.fx = fetchFx_(); out.fxDate = now; } catch (e) { out.fxError = String(e); }
  var key = props.getProperty('FSS_KEY');
  if (key) {
    try { out.products = fetchFss_('deposit', key).concat(fetchFss_('saving', key)); out.productsDate = now; } catch (e) { out.productsError = String(e); }
  }
  saveRates_(out);
  return out;
}

// 처음 한 번 실행: 매일 오전 9시 자동 갱신 예약
function installDailyRates() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'updateRates') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('updateRates').timeBased().atHour(0).nearMinute(1).everyDays(1).inTimezone('Asia/Seoul').create();
  updateRates();
}

function doPost(e) {
  var d;
  try { d = JSON.parse(e.postData.contents); } catch (x) { return out_({ ok: false, error: '잘못된 요청입니다.' }); }
  switch (d.a) {
    case 'write': return out_(write_(d));
    case 'view': return out_(view_(d));
    case 'admin': return out_(admin_(d));
    case 'del': return out_(del_(d));
  }
  return out_({ ok: false, error: 'unknown' });
}

function write_(d) {
  if (d.hp) return { ok: true }; // 자동 등록 방지용 숨은 칸
  var title = clip_(d.title, 80), body = clip_(d.body, 3000), author = clip_(d.author, 20) || '익명';
  var priv = !!d.private, pw = String(d.pw || '');
  if (!title || !body) return { ok: false, error: '제목과 내용을 입력해 주세요.' };
  if (priv && pw.length < 4) return { ok: false, error: '비공개 글은 비밀번호를 4자 이상 넣어 주세요.' };
  var pics = (Array.isArray(d.images) ? d.images : []).slice(0, IMG_MAX).filter(function (u) {
    return typeof u === 'string' && u.length <= IMG_MAXLEN && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+\/=]+$/.test(u);
  });
  if (Array.isArray(d.images) && pics.length !== Math.min(d.images.length, IMG_MAX)) return { ok: false, error: '사진을 올리지 못했습니다. 다른 사진으로 다시 시도해 주세요.' };
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get('rate') || 0);
  if (n >= 10) return { ok: false, error: '잠시 뒤에 다시 올려 주세요.' };
  cache.put('rate', String(n + 1), 60);

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var id, now = new Date();
  try {
    id = 'p' + now.getTime().toString(36) + Math.floor(Math.random() * 1296).toString(36);
    var salt = Utilities.getUuid(), h = priv ? hash_(salt, pw) : '';
    sheet_().appendRow([id, now.getTime(), Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd HH:mm'), title, body, author, priv, priv ? salt : '', h, false, pics.length]);
    saveImgs_(id, pics);
  } finally { lock.releaseLock(); }

  try {
    var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    MailApp.sendEmail({
      to: ADMIN_EMAIL,
      subject: '[csh2020 게시판] ' + (priv ? '(비공개) ' : '') + title,
      htmlBody: '<p><b>' + esc(author) + '</b>님이 게시판에 ' + (priv ? '<b>비공개</b> ' : '') + '글을 올렸습니다.</p>' +
        '<p><b>제목:</b> ' + esc(title) + (pics.length ? ' (사진 ' + pics.length + '장)' : '') + '</p><div style="white-space:pre-line;border-left:3px solid #22d3ee;padding:8px 12px;background:#f1f5f9">' + esc(body) + '</div>' +
        '<p><a href="' + SITE + '/board-admin">관리자 게시판에서 보기 →</a></p>'
    });
  } catch (x) {}
  return { ok: true, id: id };
}

function find_(id) { return rows_().filter(function (p) { return p.id === id; })[0]; }

function view_(d) {
  var p = find_(String(d.id || ''));
  if (!p) return { ok: false, error: '글을 찾을 수 없습니다.' };
  var withImg = function (o) { if (Number(p.imgs) > 0) o.imgList = imgs_(p.id); return o; };
  if (!p.private) return { ok: true, item: withImg(pub_(p, false)) };
  if (isAdmin_(d.token)) return { ok: true, item: withImg(pub_(p, true)) };
  if (hash_(p.salt, String(d.pw || '')) !== p.hash) return { ok: false, error: '비밀번호가 맞지 않습니다.' };
  var o = pub_(p, true); o.author = maskName_(p.author);
  return { ok: true, item: withImg(o) };
}

function admin_(d) {
  if (!isAdmin_(d.token)) return { ok: false, error: '관리자 확인에 실패했습니다.' };
  return { ok: true, items: rows_().map(function (p) { return pub_(p, true); }) };
}

function del_(d) {
  if (!isAdmin_(d.token)) return { ok: false, error: '관리자 확인에 실패했습니다.' };
  var p = find_(String(d.id || ''));
  if (!p) return { ok: false, error: '글을 찾을 수 없습니다.' };
  sheet_().getRange(p.row, HEAD.indexOf('deleted') + 1).setValue(true);
  return { ok: true };
}

// 처음 한 번 실행해서 시트를 만들고 권한을 허용합니다.
function setup() {
  sheet_();
  MailApp.getRemainingDailyQuota();
  UrlFetchApp.fetch('https://api.github.com/zen', { muteHttpExceptions: true });
}

// ===== 방문자 수 (2026-11-18): 홈 화면 '오늘 방문·누적 방문' =====
// 예전 외부 카운터(abacus)가 30초씩 멈춰 이 서버로 옮김. 날짜는 한국 시간, 값은 스크립트 속성에 저장.
function visit_(op) {
  var props = PropertiesService.getScriptProperties();
  var day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
  var read = function () {
    var dd = props.getProperty('VC_DAY'), t = Number(props.getProperty('VC_TODAY') || 0);
    return { ok: true, day: day, today: dd === day ? t : 0, total: Number(props.getProperty('VC_TOTAL') || 281) };
  };
  if (op !== 'hit') return read();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return read();
  try {
    var r = read();
    r.today += 1; r.total += 1;
    var hist = {};
    try { hist = JSON.parse(props.getProperty('VC_HIST') || '{}'); } catch (x) {}
    hist[day] = r.today;
    var keys = Object.keys(hist).sort().slice(-90), kept = {};
    keys.forEach(function (k) { kept[k] = hist[k]; });
    props.setProperties({ VC_DAY: day, VC_TODAY: String(r.today), VC_TOTAL: String(r.total), VC_HIST: JSON.stringify(kept) });
    return r;
  } finally { lock.releaseLock(); }
}

// ===== 항목별 사용 수 (2026-12-02): 어떤 도구를 많이 쓰는지 =====
// 페이지(track.js)가 도구를 열 때·주요 버튼을 누를 때 a=ev&k=<항목>을 보낸다. 정해진 항목만 센다.
// 날짜별 값은 스크립트 속성 'U_yyyyMMdd'(JSON {항목:수}), 누적은 'U_TOTAL'. 날짜별은 120일만 남긴다.
var USE_KEYS = ['timer', 'fin', 'saju', 'dream', 'lotto', 'mbti', 'info', 'shop', 'board',
  'lotto_gen', 'lotto_print', 'lotto_blank', 'board_write'];
function useHit_(k) {
  if (USE_KEYS.indexOf(k) < 0) return { ok: false };
  var props = PropertiesService.getScriptProperties();
  var day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: false, busy: true };
  try {
    var d = {}, t = {};
    try { d = JSON.parse(props.getProperty('U_' + day) || '{}'); } catch (x) {}
    try { t = JSON.parse(props.getProperty('U_TOTAL') || '{}'); } catch (x) {}
    d[k] = (d[k] || 0) + 1; t[k] = (t[k] || 0) + 1;
    var set = {}; set['U_' + day] = JSON.stringify(d); set.U_TOTAL = JSON.stringify(t);
    props.setProperties(set);
    if (d[k] === 1) { // 그날 처음일 때만 오래된 날짜 정리
      var old = Utilities.formatDate(new Date(Date.now() - 120 * 864e5), 'Asia/Seoul', 'yyyyMMdd');
      props.getKeys().forEach(function (key) { if (/^U_\d{8}$/.test(key) && key.slice(2) < old) props.deleteProperty(key); });
    }
    return { ok: true };
  } finally { lock.releaseLock(); }
}
function useStats_() {
  var all = PropertiesService.getScriptProperties().getProperties(), days = {}, total = {};
  Object.keys(all).forEach(function (key) {
    try {
      if (/^U_\d{8}$/.test(key)) days[key.slice(2)] = JSON.parse(all[key]);
      else if (key === 'U_TOTAL') total = JSON.parse(all[key]);
    } catch (x) {}
  });
  return { ok: true, today: Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd'), total: total, days: days };
}

// ===== csh2020.com·aoc-corp.com 익명 방문 통계 (2026-12-28) =====
var ANALYTICS_SOURCES = ['direct', 'google', 'naver', 'daum', 'kakao', 'youtube', 'facebook', 'instagram', 'threads', 'tiktok', 'bing', 'other'];
var ANALYTICS_DEVICES = ['mobile', 'tablet', 'desktop'];
function analyticsEmpty_() { return { sessions: 0, pageviews: 0, sources: {}, landing: {}, pages: {}, events: {}, hours: {}, devices: {} }; }
function analyticsPath_(value) { var path = String(value || '/').split('?')[0].split('#')[0]; path = path.replace(/[^A-Za-z0-9/_-]/g, '-').replace(/\/{2,}/g, '/'); if (path.length > 1) path = path.replace(/\/$/, ''); if (!path || path.charAt(0) !== '/') path = '/'; return path.slice(0, 90); }
function analyticsInc_(obj, key, amount) { obj[key] = (Number(obj[key]) || 0) + (amount || 1); }
function analyticsPage_(data, path) { if (!data.pages[path]) data.pages[path] = { views: 0, dwellSec: 0, dwellCount: 0, buckets: {} }; return data.pages[path]; }
function analyticsBucket_(seconds) { if (seconds < 10) return 'under_10s'; if (seconds < 30) return '10_30s'; if (seconds < 60) return '30_60s'; if (seconds < 180) return '1_3m'; return 'over_3m'; }
function analyticsRead_(site, day) { var raw = PropertiesService.getScriptProperties().getProperty('AN_' + site + '_' + day); if (!raw) return analyticsEmpty_(); try { var parsed = JSON.parse(raw); var empty = analyticsEmpty_(); Object.keys(empty).forEach(function (key) { if (parsed[key] == null) parsed[key] = empty[key]; }); return parsed; } catch (e) { return analyticsEmpty_(); } }
function analyticsGet_(p) { var day = /^\d{8}$/.test(String(p.day || '')) ? String(p.day) : Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd'); if (p.site === 'all') return { ok: true, day: day, csh: analyticsRead_('csh', day), aoc: analyticsRead_('aoc', day) }; var site = p.site === 'aoc' ? 'aoc' : 'csh'; return { ok: true, day: day, site: site, data: analyticsRead_(site, day) }; }
function analytics_(p) {
  if (p.op === 'get') return analyticsGet_(p);
  if (p.op !== 'hit') return { ok: false, error: 'unknown_op' };
  var site = p.site === 'aoc' ? 'aoc' : p.site === 'csh' ? 'csh' : '';
  var type = String(p.type || '');
  if (!site || ['session', 'page', 'dwell', 'event'].indexOf(type) < 0) return { ok: false, error: 'invalid' };
  var now = new Date();
  var day = Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMdd');
  var hour = Utilities.formatDate(now, 'Asia/Seoul', 'HH');
  var path = analyticsPath_(p.path);
  var props = PropertiesService.getScriptProperties();
  var key = 'AN_' + site + '_' + day;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: false, busy: true };
  try {
    var data = analyticsRead_(site, day);
    if (type === 'session') {
      var source = ANALYTICS_SOURCES.indexOf(String(p.src || '')) >= 0 ? String(p.src) : 'other';
      var device = ANALYTICS_DEVICES.indexOf(String(p.dev || '')) >= 0 ? String(p.dev) : 'desktop';
      data.sessions += 1; analyticsInc_(data.sources, source); analyticsInc_(data.landing, path); analyticsInc_(data.devices, device); analyticsInc_(data.hours, hour);
    } else if (type === 'page') {
      data.pageviews += 1; analyticsPage_(data, path).views += 1;
    } else if (type === 'dwell') {
      var seconds = Math.max(0, Math.min(1800, Math.round(Number(p.sec) || 0)));
      if (seconds >= 1) { var page = analyticsPage_(data, path); page.dwellSec += seconds; page.dwellCount += 1; analyticsInc_(page.buckets, analyticsBucket_(seconds)); }
    } else if (type === 'event') {
      var eventKey = String(p.k || '').replace(/[^a-z0-9_]/gi, '_').slice(0, 40);
      if (eventKey) analyticsInc_(data.events, eventKey);
    }
    props.setProperty(key, JSON.stringify(data));
    var cutoff = Utilities.formatDate(new Date(Date.now() - 120 * 864e5), 'Asia/Seoul', 'yyyyMMdd');
    props.getKeys().forEach(function (propertyKey) { var match = /^AN_(csh|aoc)_(\d{8})$/.exec(propertyKey); if (match && match[2] < cutoff) props.deleteProperty(propertyKey); });
    return { ok: true };
  } finally { lock.releaseLock(); }
}
