#!/usr/bin/env python3
"""교통 자리 자료(전 세계 역·터미널·공항·여객선, 국내 버스 정류장)를 OpenStreetMap(Overture 배포본)에서 만든다.

  check  새 배포본이 나왔는지 본다. 나왔으면 끝 번호 10.
  fetch  원본에서 필요한 줄만 받아 --work 에 둔다(7분쯤).
  make   받은 것으로 새 조각을 --work/transit 에 만든다.
  diff   지금 자료(--data)와 비교한다. 위험하면 끝 번호 2.
  apply  위험하지 않을 때만 지금 자료를 새 조각으로 바꾼다.
  pull   --from 폴더(홈페이지 사본)의 자료가 더 새것이면 가져온다. 새 판을 올리기 전에 돌려 자동으로 바뀐 자료를 옛것으로 덮지 않게 한다.

홈페이지 저장소의 .github/dobojido/transit.py 는 이 파일의 사본이다. 거기서 매주 check → fetch → make → diff → apply 를 돌린다."""
import argparse, collections, concurrent.futures as cf, datetime, hashlib, json, math, os, pathlib, re, shutil, statistics, sys, urllib.request

HERE = pathlib.Path(__file__).resolve()
DATA = HERE.parents[2] / 'packages/core/data/transit' if HERE.parent.name == 'transit' else HERE.parents[2] / 'dobojido/data/transit'
S3 = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/'
STATION = ['railway_station', 'railway_halt', 'subway_station', 'bus_station', 'ferry_terminal', 'airport', 'international_airport', 'regional_airport', 'municipal_airport', 'military_airport', 'seaplane_airport', 'airport_gate']
STEP = {'p': 5, 'b': 0.2}   # 조각 한 칸의 크기(도). p: 역·터미널·공항, b: 버스 정류장. transit.js의 STEP과 같아야 한다
KR = (124.5, 33.0, 131.0, 38.7)
# KTX·SRT가 서는 역(2026-12 기준). 역이 새로 생기거나 서지 않게 되면 여기만 고친다. '판교'는 경기도 역만 넣는다.
KTX = set('''서울 용산 영등포 광명 수원 천안아산 오송 대전 서대구 동대구 경주 울산 부산 구포 밀양 물금 경산 포항 진영 창원중앙 창원 마산 진주 행신 서대전 계룡 논산 공주 익산 김제 정읍 장성 광주송정 나주 목포
전주 남원 곡성 구례구 순천 여천 여수엑스포 여수EXPO 청량리 상봉 양평 서원주 만종 횡성 둔내 평창 진부 강릉 묵호 동해 원주 제천 단양 풍기 영주 안동 의성 영천 태화강 신해운대 부전 부발 가남 감곡장호원 앙성온천 충주 살미 수안보온천 연풍 문경
수서 동탄 평택지제 김천구미 판교'''.split())
# 도시철도와 함께 일반 기차도 서는 역. 자료에는 전철역으로만 적혀 있는 때가 있다
BOTH = set('서울 용산 영등포 수원 청량리 상봉 양평 용문 평내호평 가평 청평 강촌 남춘천 춘천 안양 평택 오산 천안 온양온천 아산 신창 지평 석불 일신 매곡 양동 안중 향남 화성시청 서화성 도라산 임진강 기장 센텀 남창'.split())
DONGHAE = set('거제해맞이 거제 교대 동래 안락 부산원동 재송 센텀 벡스코 신해운대 송정 오시리아 기장 일광 좌천 월내 서생 남창 망양 덕하 개운포 태화강'.split())   # 부산과 울산을 잇는 광역전철역
AIR = set('ICN GMP CJU PUS CJJ TAE KWJ MWX RSU USN KPO HIN KUV WJU YNY'.split())   # 여객기가 다니는 국내 공항
ALIVE = set('군북 진례 진영 한림정 김제 철암 양원 춘양 정선'.split())   # 종류가 적혀 있지 않지만 기차가 서는 국내 역
MUST = {('k', '서울'), ('k', '부산'), ('k', '광주송정'), ('k', '수서'), ('s', '강남'), ('a', '제주국제공항'), ('a', '인천국제공항'), ('r', '정동진')}   # 빠지면 자료가 잘못된 것


def get(url):
    for n in range(3):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'dobojido-data-check'}), timeout=30).read().decode()
        except Exception as e:
            err = e
    raise err


def latest():
    return sorted(set(re.findall(r'release/(\d{4}-\d\d-\d\d\.\d+)/', get(S3))))[-1]


def fetch(a):
    import pyarrow as pa, pyarrow.compute as pc, pyarrow.fs as fs, pyarrow.parquet as pq
    rel, work = a.release or latest(), pathlib.Path(a.work)
    work.mkdir(parents=True, exist_ok=True)
    if (work / 'release.txt').exists() and (work / 'release.txt').read_text() == rel and (work / 'raw.parquet').exists():
        return print('이미 받아 둠', rel)
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', connect_timeout=20, request_timeout=60)
    root = f'overturemaps-us-west-2/release/{rel}/theme=base/type=infrastructure'
    files = [f.path for f in s3.get_file_info(fs.FileSelector(root)) if f.path.endswith('.parquet')]
    keep = pa.array(STATION)

    def groups(p):
        m = pq.ParquetFile(s3.open_input_file(p)).metadata
        ix = {m.schema.column(i).path: i for i in range(m.num_columns)}
        # 줄 묶음마다 적힌 종류의 처음과 끝을 보고 교통이 들어 있을 수 없는 묶음은 건너뛴다
        for g in range(m.num_row_groups):
            st = m.row_group(g).column(ix['subtype']).statistics
            if st and st.has_min_max and (st.min > 'transit' or st.max < 'airport'):
                continue
            yield p, g

    def one(job):
        for n in range(5):
            try:
                t = pq.ParquetFile(s3.open_input_file(job[0]), pre_buffer=True).read_row_group(job[1], columns=['class', 'bbox', 'names.primary', 'names.common', 'source_tags'])
                x, y = pc.struct_field(t['bbox'], 'xmin'), pc.struct_field(t['bbox'], 'ymin')
                kr = pc.and_(pc.and_(pc.greater(x, KR[0]), pc.less(x, KR[2])), pc.and_(pc.greater(y, KR[1]), pc.less(y, KR[3])))
                return t.filter(pc.or_(pc.is_in(t['class'], keep), pc.and_(kr, pc.equal(t['class'], 'bus_stop'))))
            except OSError as e:
                err = e
        raise err
    with cf.ThreadPoolExecutor(16) as e:
        jobs = [j for l in e.map(lambda p: list(groups(p)), files) for j in l]
        print(rel, len(jobs), '묶음', flush=True)
        out = []
        for i, t in enumerate(e.map(one, jobs)):
            out.append(t)
            if i % 500 == 0:
                print(i, flush=True)
    t = pa.concat_tables(out)
    pq.write_table(t, work / 'raw.parquet')
    (work / 'release.txt').write_text(rel)
    print('받음', t.num_rows)


def dist(a, b):
    k = math.cos(math.radians(a[1]))
    return math.hypot((a[0] - b[0]) * k, a[1] - b[1]) * 111195


def north(x, y):
    """휴전선 북쪽(어림). 국내 역 목록에 섞이지 않게 뺀다."""
    return 124.5 < x < 129 and (y > 37.85 and x < 126.70 and not (x < 125 and y < 38) or y > 38.0 and x < 127.0 or y > 38.27 and x < 127.9 or y > 38.42 and x < 128.3 or y > 38.6)


def rows(work):
    """원본 → (갈래, 경도, 위도, 이름, 딴이름, 알림 거리) 목록"""
    import pyarrow.parquet as pq
    raw, gates = [], collections.defaultdict(list)
    for x in pq.read_table(pathlib.Path(work) / 'raw.parquet').to_pylist():
        b, q, nm = x['bbox'], dict(x['source_tags'] or []), x['names'] or {}
        p = ((b['xmin'] + b['xmax']) / 2, (b['ymin'] + b['ymax']) / 2)
        if x['class'] == 'airport_gate':
            gates[(math.floor(p[0]), math.floor(p[1]))].append(p)
            continue
        raw.append((x['class'], p, b, q, nm.get('primary') or '', dict(nm.get('common') or [])))
    out = []
    for c, p, b, q, name, com in raw:
        kr = bool(KR[0] < p[0] < KR[2] and KR[1] < p[1] < KR[3] and not (p[0] > 128.6 and p[1] < 34.9)) and not re.search('[\u3040-\u30ff\u4e00-\u9fff]', name)
        if c == 'bus_stop':
            if kr and not north(*p):
                out.append(('b', *p, tidy(name), '', 0))
            continue
        if not name or (kr and north(*p)):
            continue
        ko = com.get('ko', '')
        alt = '' if kr else (name if ko and ko != name else com.get('en', '') if com.get('en') != name else '')
        name = tidy(ko or name)
        kinds, r = [], 0
        if c in ('railway_station', 'railway_halt', 'subway_station'):
            st, net, base = q.get('station', ''), q.get('network', ''), re.sub(r'\s*\(.*?\)|역$', '', name).replace(' ', '')
            metro = c == 'subway_station' or q.get('subway') == 'yes' or q.get('light_rail') == 'yes' or q.get('monorail') == 'yes' or bool(re.search('subway|light_rail|monorail', st)) or '전철' in net or '도시철도' in net
            if q.get('train') == 'no' and not metro or re.search('miniature|funicular|tram', st) or q.get('usage') == 'tourism' or q.get('military') == 'yes':
                continue
            if kr:
                train = c != 'subway_station' and ('train' in st or q.get('train') == 'yes') or base in ALIVE
                if re.search('승강장|레일바이크|레일파크|삭도', name) or not metro and not train:
                    continue
                if base == '김천' and '구미' in name:
                    base = '김천구미'
                metro = metro or p[1] > 36.95 and p[0] < 127.75 and base not in BOTH | KTX or base in DONGHAE and p[0] > 129.05 and 35.15 < p[1] < 35.6   # 수도권·동해선 전철역
                fast = base in KTX and not (base == '판교' and p[1] < 37) and train
                kinds = ['k'] if fast else ['r'] if train and (not metro or base in BOTH) else []
                name = re.sub(r'역$', '', name)
            else:
                kinds = [] if metro and 'train' not in st else ['r']
            kinds += ['s'] if metro else []
        elif c == 'bus_station':
            if re.search('차고지|회차지|(시내|마을|군내)버스.*종점', name) or kr and not re.search('터미널|터미날|정류|환승|스퀘어', name):
                continue
            if kr and re.search('정류장|방향', name) and re.search('버스|방향', name) and not re.search('시외|고속|공용|터미널|합동|공항', name):
                out.append(('b', *p, name, '', 0))   # 큰 정류장을 터미널로 적어 둔 것
                continue
            kinds = ['t']
        elif c == 'ferry_terminal':
            if q.get('cargo') == 'yes' and q.get('foot') != 'yes' and q.get('passenger') != 'yes':
                continue
            if kr and not re.search('항|선착장|터미널|포구|여객|나루|부두|매표소|대합실|승강장|크루즈', name):
                continue
            kinds = ['f']
        else:
            code = q.get('iata', '')
            if not re.fullmatch('[A-Z]{3}', code) or (code not in AIR if kr else c == 'military_airport' and not re.search('airport|international|空港|机场|機場', name + com.get('en', ''), re.I)) or not re.search('공항', name) and kr:
                continue
            m = .004
            g = [t for i in range(math.floor(b['xmin'] - m), math.floor(b['xmax'] + m) + 1) for j in range(math.floor(b['ymin'] - m), math.floor(b['ymax'] + m) + 1) for t in gates[(i, j)]
                 if b['xmin'] - m < t[0] < b['xmax'] + m and b['ymin'] - m < t[1] < b['ymax'] + m]
            if g:   # 활주로 한가운데가 아니라 타는 곳(탑승구가 모인 자리)을 쓴다
                p = (statistics.median(t[0] for t in g), statistics.median(t[1] for t in g))
                far = statistics.quantiles([dist(p, t) for t in g], n=10)[8] if len(g) > 2 else 0
                r = 0 if far < 700 else min(4000, int(far) + 500)
            else:
                r = max(1500, min(4000, int(dist((b['xmin'], b['ymin']), (b['xmax'], b['ymax'])) / 2)))
            kinds = ['a']
        out += [(k, *p, name, alt, r) for k in kinds]
    return dedupe(out)


def tidy(t):
    return re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f\u200b-\u200f\ufeff]', '', t)).strip()[:60]


def dedupe(l):
    """같은 역이 노선마다 따로 적힌 것(서울역 등)을 하나로 모은다. 버스 정류장은 길 양쪽이 달라 그대로 둔다."""
    seen, out = collections.defaultdict(list), []
    for q in sorted(l):
        if q[0] != 'b':
            key, at = (q[0], q[3].replace(' ', '').lower()), q[1:3]
            if any(dist(at, o) < (3000 if q[0] == 'a' else 600 if q[0] == 'k' else 250) for o in seen[key]):
                continue
            seen[key].append(at)
        out.append(q)
    return out


def make(a):
    work = pathlib.Path(a.work)
    l, out, tiles = rows(work), work / 'transit', collections.defaultdict(list)
    for k, x, y, n, alt, r in l:
        z = 'b' if k == 'b' else 'p'
        q = [round(x * 1e5), round(y * 1e5), n] if z == 'b' else [k, round(x * 1e5), round(y * 1e5), n, *([alt] if alt or r else []), *([r] if r else [])]
        tiles[f'{z}/{math.floor(x / STEP[z] + 1e-9)}_{math.floor(y / STEP[z] + 1e-9)}.json'].append(q)
    shutil.rmtree(out, ignore_errors=True)
    sha = hashlib.sha256()
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':')).encode()
    for f in sorted(tiles):
        body = dump(sorted(tiles[f], key=lambda q: [str(v) for v in q]))
        sha.update(f.encode() + body)
        (out / f).parent.mkdir(parents=True, exist_ok=True)
        (out / f).write_bytes(body)
    inkr = lambda q: KR[0] < q[1] < KR[2] and KR[1] < q[2] < KR[3]
    count = lambda ls: dict(sorted(collections.Counter(q[0] for q in ls).items()))
    (out / 'kr.json').write_bytes(dump([[q[0], round(q[1] * 1e5), round(q[2] * 1e5), q[3], *(['', q[5]] if q[5] else [])] for q in l if q[0] != 'b' and inkr(q) and re.search('[가-힣]', q[3]) and not q[4]]))
    rel = (work / 'release.txt').read_text()
    v = dict(schema=1, version=f'{rel[:10]}-{sha.hexdigest()[:8]}', release=rel, date=rel[:10], count=dict(world=count(l), korea=count([q for q in l if inkr(q)])), tiles=sorted(tiles))
    (out / 'version.json').write_bytes(dump(v))
    print(v['version'], v['count'], len(tiles), '조각', round(sum(f.stat().st_size for f in out.rglob('*.json')) / 1e6, 1), 'MB')


def names(d):
    return {(q[0], q[3]) for q in json.loads((pathlib.Path(d) / 'kr.json').read_text())}


def compare(old, new):
    n = json.loads((new / 'version.json').read_text())
    bad = [f'꼭 있어야 할 곳이 빠짐: {b}' for a_, b in MUST - names(new)]
    lines = [f"새 자료 {n['version']}", '', '| 갈래 | 지금(세계) | 새것(세계) | 지금(국내) | 새것(국내) |', '|---|---|---|---|---|']
    if not (old / 'version.json').exists():
        return bad, '\n'.join(lines + ['처음 만드는 자료'])
    o = json.loads((old / 'version.json').read_text())
    label = dict(s='지하철역', k='KTX·SRT역', r='기차역', b='버스 정류장', t='버스 터미널', a='공항', f='여객선 터미널')
    for k in label:
        c = [v['count'][w].get(k, 0) for w in ('world', 'korea') for v in (o, n)]
        lines.append(f'| {label[k]} | {c[0]:,} | {c[1]:,} | {c[2]:,} | {c[3]:,} |')
        for was, now, w in ((c[0], c[1], '세계'), (c[2], c[3], '국내')):
            if was >= 10 and (now < was * .93 or now > was * 1.25 + 5):
                bad.append(f'{label[k]}({w})이 {was:,}곳에서 {now:,}곳으로 크게 바뀜')
    a1, b1 = names(old), names(new)
    show = lambda s: ', '.join(sorted(f'{q[1]}({label[q[0]]})' for q in s)[:40]) + (f' 외 {len(s) - 40}곳' if len(s) > 40 else '') or '없음'
    lines += ['', f'- 국내에 새로 생긴 이름({len(b1 - a1)}): {show(b1 - a1)}', f'- 국내에서 빠진 이름({len(a1 - b1)}): {show(a1 - b1)}']
    if len(a1 - b1) > len(a1) * .05:
        bad.append(f'국내 역·터미널 이름이 {len(a1 - b1)}개나 빠짐')
    return bad, '\n'.join(lines + (['', '### 바꾸지 않은 까닭', *[f'- {b}' for b in bad]] if bad else []))


def diff(a):
    bad, text = compare(pathlib.Path(a.data), pathlib.Path(a.work) / 'transit')
    print(text)
    if a.md:
        pathlib.Path(a.md).write_text(text + '\n')
    sys.exit(2 if bad else 0)


def swap(new, data):
    data.mkdir(parents=True, exist_ok=True)
    for f in ('p', 'b'):
        shutil.rmtree(data / f, ignore_errors=True)
        shutil.copytree(new / f, data / f)
    for f in ('kr.json', 'version.json'):
        shutil.copy(new / f, data / f)


def apply(a):
    new, data = pathlib.Path(a.work) / 'transit', pathlib.Path(a.data)
    bad, text = compare(data, new)
    if bad:
        print(text)
        sys.exit('자료를 바꾸지 않았습니다.')
    swap(new, data)
    print('바꿨습니다', json.loads((data / 'version.json').read_text())['version'])


def check(a):
    f, now = pathlib.Path(a.data) / 'version.json', latest()
    was = json.loads(f.read_text())['release'] if f.exists() else ''
    print(f'지금 {was or "없음"}, 나온 것 {now}')
    sys.exit(10 if now > was else 0)


def pull(a):
    src, data = pathlib.Path(a.src), pathlib.Path(a.data)
    v = lambda d: json.loads((d / 'version.json').read_text())['version'] if (d / 'version.json').exists() else ''
    if v(src)[:10] > v(data)[:10]:
        swap(src, data)
        print('홈페이지의 새 자료를 가져왔습니다', v(data))
    else:
        print('그대로', v(data))


p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
s = p.add_subparsers(dest='cmd', required=True)
for name, fn in dict(check=check, fetch=fetch, make=make, diff=diff, apply=apply, pull=pull).items():
    q = s.add_parser(name)
    q.set_defaults(fn=fn)
    q.add_argument('--data', default=str(DATA))
    if name in ('fetch', 'make', 'diff', 'apply'):
        q.add_argument('--work', required=True)
    if name == 'fetch':
        q.add_argument('--release')
    if name == 'diff':
        q.add_argument('--md')
    if name == 'pull':
        q.add_argument('--from', dest='src', required=True)
if __name__ == '__main__':
    a = p.parse_args()
    a.fn(a)
