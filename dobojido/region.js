/* 도보지도 한국판 ↔ 해외판 자동 전환 (2026-12-24)
   '현재 위치 쓰기'를 눌렀을 때 받은 위치가 한국 밖이면 해외판으로, 해외판에서 한국 안이면 한국판으로 옮긴다. 위치는 저장하지 않는다. */
(function () {
  var world = location.pathname.indexOf('/dobojido/world') === 0;
  window.doboInKorea = function (x, y) {
    if (!(x > 124.5 && x < 132 && y > 33 && y < 38.65)) return false;
    return !(x > 129.15 && y < 34.95);   // 쓰시마·규슈·야마구치 쪽은 일본
  };
  var g = navigator.geolocation;
  if (!g) return;
  var org = g.getCurrentPosition.bind(g);
  try {
    g.getCurrentPosition = function (ok, no, opt) {
      org(function (p) {
        var kr = window.doboInKorea(p.coords.longitude, p.coords.latitude);
        if (kr === world) { location.replace(world ? '/dobojido/?gps=1' : '/dobojido/world/?gps=1'); return; }
        ok(p);
      }, no, opt);
    };
  } catch (e) { return; }
  // 옮겨 온 뒤에는 현재 위치를 한 번 자동으로 다시 잡는다
  if (!world && /[?&]gps=1/.test(location.search)) {
    var n = 0, t = setInterval(function () {
      var m = document.getElementById('mapMsg');
      if (m && m.hidden) { clearInterval(t); document.getElementById('gps').click(); }
      else if (++n > 60) clearInterval(t);
    }, 250);
  }
})();
