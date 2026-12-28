/* csh2020.com·aoc-corp.com 익명 방문 통계
   기록: 사이트, 유입 분류, 처음 들어온 페이지, 페이지 경로, 체류시간, 주요 행동, 기기 분류
   기록하지 않음: IP, 이름, 연락처, 검색어, 전체 유입 주소, 입력값, 문의 내용
   기존 도구 사용 횟수(a=ev)도 그대로 유지한다. */
(function () {
  'use strict';

  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbx9Jf-wKeOwKCc7jlYqv27MAZrY_vBFdHXj-dIHYZJFzIGr4rzWRcH45ZbXDEAbWKbq/exec';
  var script = document.currentScript;
  var site = (script && script.getAttribute('data-site')) ||
    (/aoc-corp\.com$/i.test(location.hostname) ? 'aoc' : 'csh');
  var ua = navigator.userAgent || '';
  var bot = !!navigator.webdriver ||
    /bot|crawl|spider|slurp|yeti|daumoa|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|phantom|selenium|puppeteer|playwright|python|curl|wget|httpclient|okhttp|java\/|claude\//i.test(ua);
  if (bot) return;

  function cleanPath(path) {
    path = String(path || '/').split('?')[0].split('#')[0];
    try { path = decodeURIComponent(path); } catch (e) {}
    path = path.replace(/[^A-Za-z0-9/_-]/g, '-').replace(/\/{2,}/g, '/');
    if (path.length > 1) path = path.replace(/\/$/, '');
    if (!path) path = '/';
    return path.slice(0, 90);
  }

  function sourceName(value) {
    value = String(value || '').toLowerCase();
    if (/google|gclid|youtube|youtu\.be/.test(value)) {
      return /youtube|youtu\.be/.test(value) ? 'youtube' : 'google';
    }
    if (/naver/.test(value)) return 'naver';
    if (/daum|kakao/.test(value)) return /kakao/.test(value) ? 'kakao' : 'daum';
    if (/facebook|fb\.|meta/.test(value)) return 'facebook';
    if (/instagram/.test(value)) return 'instagram';
    if (/threads/.test(value)) return 'threads';
    if (/tiktok/.test(value)) return 'tiktok';
    if (/bing/.test(value)) return 'bing';
    return '';
  }

  function referrerSource() {
    try {
      var params = new URLSearchParams(location.search);
      var campaign = sourceName(params.get('utm_source') || params.get('ref') || '');
      if (campaign) return campaign;
      if (params.has('gclid')) return 'google';
      if (!document.referrer) return 'direct';
      var ref = new URL(document.referrer);
      if (ref.hostname === location.hostname) return 'direct';
      return sourceName(ref.hostname) || 'other';
    } catch (e) {
      return 'direct';
    }
  }

  function deviceName() {
    var width = Math.min(screen.width || innerWidth || 0, innerWidth || screen.width || 0);
    if (/ipad|tablet/i.test(ua) || (width >= 700 && width < 1024 && /android/i.test(ua))) return 'tablet';
    if (/mobi|iphone|android/i.test(ua) || width < 700) return 'mobile';
    return 'desktop';
  }

  function send(params) {
    var query = Object.keys(params).map(function (key) {
      return encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
    }).join('&');
    try {
      fetch(ENDPOINT + '?' + query, { mode: 'no-cors', keepalive: true }).catch(function () {});
    } catch (e) {
      try { new Image().src = ENDPOINT + '?' + query; } catch (ignored) {}
    }
  }

  function analytics(type, extra) {
    var params = { a: 'an', op: 'hit', site: site, type: type, path: cleanPath(location.pathname) };
    Object.keys(extra || {}).forEach(function (key) { params[key] = extra[key]; });
    send(params);
  }

  var sent = {};
  window.csTrack = function (key, once) {
    if (!key) return;
    if (once && sent[key]) return;
    sent[key] = 1;
    send({ a: 'ev', k: key });
    analytics('event', { k: String(key).replace(/[^a-z0-9_]/gi, '_').slice(0, 40) });
  };

  var sessionKey = site + '_analytics_session';
  var isNewSession = false;
  try {
    if (!sessionStorage.getItem(sessionKey)) {
      sessionStorage.setItem(sessionKey, '1');
      isNewSession = true;
    }
  } catch (e) {
    isNewSession = true;
  }
  if (isNewSession) {
    analytics('session', { src: referrerSource(), dev: deviceName() });
  }

  var currentPath = cleanPath(location.pathname);
  var visibleSince = document.visibilityState === 'visible' ? Date.now() : 0;
  var accumulatedMs = 0;

  function pageView() {
    currentPath = cleanPath(location.pathname);
    accumulatedMs = 0;
    visibleSince = document.visibilityState === 'visible' ? Date.now() : 0;
    analytics('page', {});
  }

  function flushDwell() {
    var now = Date.now();
    if (visibleSince) accumulatedMs += Math.max(0, now - visibleSince);
    visibleSince = document.visibilityState === 'visible' ? now : 0;
    var seconds = Math.round(accumulatedMs / 1000);
    if (seconds >= 1) {
      analytics('dwell', { path: currentPath, sec: Math.min(seconds, 1800) });
    }
    accumulatedMs = 0;
  }

  pageView();

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushDwell();
    else visibleSince = Date.now();
  });
  window.addEventListener('pagehide', flushDwell);
  window.addEventListener('beforeunload', flushDwell);

  function routeChanged() {
    var nextPath = cleanPath(location.pathname);
    if (nextPath === currentPath) return;
    flushDwell();
    pageView();
  }
  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    if (!original) return;
    history[name] = function () {
      var result = original.apply(this, arguments);
      setTimeout(routeChanged, 0);
      return result;
    };
  });
  window.addEventListener('popstate', function () { setTimeout(routeChanged, 0); });

  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('a[href],button[data-track]') : null;
    if (!link) return;
    var tracked = link.getAttribute && link.getAttribute('data-track');
    if (tracked) {
      analytics('event', { k: tracked.replace(/[^a-z0-9_]/gi, '_').slice(0, 40) });
      return;
    }
    var href = link.getAttribute('href') || '';
    var key = '';
    if (/^tel:/i.test(href)) key = 'phone_click';
    else if (/^mailto:/i.test(href)) key = 'email_click';
    else if (/inquiry|contact/i.test(href)) key = 'inquiry_click';
    else if (/cart|basket/i.test(href)) key = 'cart_click';
    else if (/store|product|shop/i.test(href)) key = 'store_click';
    else if (/\.(pdf|zip|hwp|docx?|xlsx?)(\?|#|$)/i.test(href)) key = 'download_click';
    else {
      try {
        var url = new URL(href, location.href);
        if (url.hostname && url.hostname !== location.hostname) key = 'outbound_click';
      } catch (e) {}
    }
    if (key) analytics('event', { k: key });
  }, true);

  var pageKey = script && script.getAttribute('data-k');
  if (pageKey) window.csTrack(pageKey, true);
})();
