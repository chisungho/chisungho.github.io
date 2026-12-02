/* 항목별 사용 수 (2026-12-02): 도구를 열 때와 주요 버튼을 누를 때 1번씩 센다.
   쓰는 법: <script src="/track.js" data-k="fin" defer></script>  → 페이지를 열면 'fin' 1번
            csTrack('lotto_print')                                 → 버튼 눌렀을 때
   개인정보는 보내지 않는다(항목 이름만). 봇·자동 브라우저는 세지 않는다(홈 방문자 수와 같은 기준). */
(function () {
  var A = 'https://script.google.com/macros/s/AKfycbx9Jf-wKeOwKCc7jlYqv27MAZrY_vBFdHXj-dIHYZJFzIGr4rzWRcH45ZbXDEAbWKbq/exec';
  var ua = navigator.userAgent || '';
  var bot = !!navigator.webdriver || /bot|crawl|spider|slurp|yeti|daumoa|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|phantom|selenium|puppeteer|playwright|python|curl|wget|httpclient|okhttp|java\/|claude\//i.test(ua);
  var sent = {};
  window.csTrack = function (k, once) {
    if (bot || !k) return;
    if (once && sent[k]) return;
    sent[k] = 1;
    try { fetch(A + '?a=ev&k=' + encodeURIComponent(k), { mode: 'no-cors', keepalive: true }).catch(function () {}); } catch (e) {}
  };
  var s = document.currentScript, k = s && s.getAttribute('data-k');
  if (k) window.csTrack(k, true);
})();
