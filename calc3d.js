/* 계산기 3종 공통: 쉼표 입력, 한글 금액, 눌러서 더하기·빼기, 입체 막대 */
var C3=(function(){
  function $(id){return document.getElementById(id);}
  function num(id){return +$(id).value.replace(/[^0-9.]/g,'')||0;}
  function pick(name){return document.querySelector('input[name="'+name+'"]:checked').value;}
  function han(n){
    n=Math.round(n);if(!n)return '0원';
    var o=[],e=Math.floor(n/1e8),m=Math.floor(n%1e8/1e4),w=n%1e4;
    if(e)o.push(e.toLocaleString('ko-KR')+'억');if(m)o.push(m.toLocaleString('ko-KR')+'만');
    return w?o.concat(w.toLocaleString('ko-KR')+'원').join(' '):o.join(' ')+' 원';
  }
  function paint(el){
    if(!el.hasAttribute('data-money'))return;
    var right=el.value.slice(el.selectionEnd).replace(/\D/g,'').length;
    var d=el.value.replace(/\D/g,'').slice(0,13);
    el.value=d?(+d).toLocaleString('ko-KR'):'';
    if(document.activeElement===el){var p=el.value.length;while(right>0&&p>0){p--;if(/\d/.test(el.value[p]))right--;}el.setSelectionRange(p,p);}
    var h=$(el.id+'Han');if(h)h.textContent=d?han(+d):'금액을 넣어 주세요';
  }
  function set(id,v){var el=$(id);v=Math.max(v,+el.getAttribute('data-min')||0);el.value=String(Math.round(v*1000)/1000);paint(el);}
  function bar(segs,max){
    var sum=segs.reduce(function(a,s){return a+s[0];},0)||1;
    return '<div class="bar" aria-hidden="true">'+segs.filter(function(s){return s[0]>0;}).map(function(s){return '<i style="width:'+(s[0]/(max||sum)*100).toFixed(2)+'%;--c:'+s[1]+'"></i>';}).join('')+'</div>';
  }
  function init(run){
    document.querySelectorAll('.c3 .box input').forEach(function(el){
      paint(el);
      el.addEventListener('input',function(){
        if(el.hasAttribute('data-money'))paint(el);else{var v=el.value.replace(/[^0-9.]/g,'').replace(/(\..*)\./g,'$1');if(v!==el.value)el.value=v;}
        run(el.id);
      });
      el.addEventListener('focus',function(){setTimeout(function(){el.select();},0);});
    });
    document.querySelectorAll('.c3 .opt input').forEach(function(el){el.addEventListener('change',function(){run(el.name);});});
    document.querySelectorAll('.c3 .k[data-for]').forEach(function(b){b.addEventListener('click',function(){
      var id=b.getAttribute('data-for'),a=b.getAttribute('data-add');
      set(id,a!==null?num(id)+ +a:+b.getAttribute('data-set'));run(id);
    });});
    run();
  }
  return {$:$,num:num,pick:pick,han:han,set:set,bar:bar,init:init};
})();
