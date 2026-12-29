/* 도보지도 한국판 ↔ 해외판 자동 전환 (2026-12-24 / 2026-12-29 두 트랙 공용)
   '현재 위치 쓰기'를 눌렀을 때 받은 위치가 한국 밖이면 해외판으로, 해외판에서 한국 안이면 한국판으로 옮긴다. 위치는 저장하지 않는다.
   - 웹·플레이 트랙: 한국판 /dobojido/, 해외판 /dobojido/world/
   - 앱인토스 트랙: 한국판 /, 해외판 /world/ (origin 루트)
   어느 주소 아래에 놓여도 되도록 현재 주소(location.pathname) 기준 상대주소로 옮긴다.
   토스 앱은 브라우저 위치가 아니라 네이티브 위치(src/toss.js의 locate)를 쓰므로, 그쪽에서 window.doboSwitch를 부른다. */
(function () {
  var path = location.pathname;
  var world = /(^|\/)world(\/|$|index\.html$)/.test(path);
  var base = path.replace(/world(\/?(index\.html)?)?$/, '');   // 한국판·해외판이 놓인 기준 주소
  window.doboInKorea = function (x, y) {
    if (!(x > 124.5 && x < 132 && y > 33 && y < 38.65)) return false;
    return !(x > 129.15 && y < 34.95);   // 쓰시마·규슈·야마구치 쪽은 일본
  };
  // 받은 좌표가 지금 화면과 다른 판에 속하면 그 판으로 옮기고 true를 돌려준다.
  window.doboSwitch = function (x, y) {
    if (window.doboHold || window.doboInKorea(x, y) !== world) return false;   // 긴급 화면이 떠 있으면 옮기지 않는다
    location.replace(base + (world ? '' : window.doboWorldPath || 'world/') + '?gps=1');   // 앱 껍데기는 폴더 주소를 못 열어 world/index.html 을 쓴다
    return true;
  };
  var g = navigator.geolocation;
  if (g) {
    var org = g.getCurrentPosition.bind(g);
    try {
      g.getCurrentPosition = function (ok, no, opt) {
        org(function (p) {
          if (window.doboSwitch(p.coords.longitude, p.coords.latitude)) return;
          ok(p);
        }, no, opt);
      };
    } catch (e) { /* 위치 API를 가로챌 수 없으면 그대로 쓴다 */ }
  }
  // 옮겨 온 뒤에는 현재 위치를 한 번 자동으로 다시 잡는다
  if (/[?&]gps=1/.test(location.search)) {
    var n = 0, t = setInterval(function () {
      var m = document.getElementById('mapMsg');
      if (m && m.hidden) { clearInterval(t); document.getElementById('gps').click(); }
      else if (++n > 60) clearInterval(t);
    }, 250);
  }
})();
