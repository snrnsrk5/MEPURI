/**
 * 메푸리 API 서버 (Cloudflare Worker)
 * 넥슨 Open API 키를 서버에만 두고, 사이트는 캐릭터 이름만 보내서 조회한다.
 *
 * 필요한 설정 (Cloudflare 대시보드 → 이 Worker → 설정 → 변수 및 비밀)
 *   NEXON_API_KEY   (비밀, 필수)  openapi.nexon.com에서 받은 API 키
 *   ALLOWED_ORIGINS (선택)        넥슨 조회 응답에 CORS 허용 헤더를 붙일 다른 사이트 주소(쉼표로 구분). 비워두면 모두 허용.
 *                                 ※ 요청 자체를 막지는 않음 — 막는 건 구글 로그인 + 남발 방지
 *   RATE_* (선택)                 남발 방지 숫자 (아래). wrangler.toml의 keep_vars 덕분에 대시보드에서 넣은 값이 배포 뒤에도 남음
 *
 * 사이트(public 폴더)도 같이 올리면 이 Worker가 사이트와 API를 한 주소에서 같이 보여줌.
 *
 * 주소
 *   GET /api/health                    서버 확인
 *   GET /api/character?name=캐릭터명   이름 → 월드·레벨·직업·외형 이미지
 *   GET /api/character/basic?ocid=…    저장해 둔 ocid로 다시 불러오기(새로고침)
 *   GET /api/character/basic?ocid=…&date=YYYY-MM-DD   그날 기준 정보 (지난 월드 확인용)
 *   GET /api/scheduler?ocid=…          인게임 스케줄러(보스 완료 여부) 원본 그대로
 *   GET /api/character/power?ocid=…    추천 보스용: 최근 7일 중 가장 높은 전투력(7일 내내 사냥 세팅이면 20일 전까지 보스 세팅 날 · back = 며칠 전) + 6차(HEXA) 진행도 (솔 야누스 뺌) — 손님도 (사이트 전체 손님 한도에서 셈)
 *   GET /api/events                    메이플 진행 중 이벤트 (넥슨 공지 notice-event) — 누구나 · 넥슨은 사이트 전체에서 3시간에 한 번 (D1 nx_cache에 기억) · 그림(th)은 넥슨 홈페이지 이벤트 목록에서 3시간에 한 번
 *   GET /api/look?u=외형이미지주소     넥슨 외형 이미지를 같은 주소로 전달 (사이트가 캐릭터 부분만 잘라 쓰려고)
 *
 * 구글 로그인 + 기록 저장 (D1 데이터베이스 DB, 비밀값 GOOGLE_CLIENT_ID 필요)
 *   GET    /api/config              로그인 사용 가능 여부 + 구글 클라이언트 ID (공개값) + 손님 조회 하루 횟수 guest
 *   POST   /api/auth/google         구글 로그인 토큰 확인 → 로그인 쿠키 발급
 *   POST   /api/auth/logout         로그아웃
 *   GET    /api/me                  지금 로그인한 계정
 *   GET    /api/state               내 기록 불러오기  { data, rev, updatedAt }
 *   PUT    /api/state               내 기록 저장하기  { data, rev } — rev가 서버와 다르면 409 + 서버 기록
 *   DELETE /api/account             계정과 기록 모두 삭제 (건의함에 쓴 글·댓글·하트까지)
 *
 * 캐릭터 조회(/api/character, /api/character/basic, /api/scheduler)는 구글 로그인한 사람만 쓸 수 있음
 *   단, 이름으로 찾기(/api/character)는 로그인 없이도 조금 됨 (손님 조회 — 처음 온 사람이 바로 써 볼 수 있게)
 *     접속 주소(IPv6는 /64, 해시로만 셈)마다 하루 RATE_GUEST_IP번(기본 3) · 손님 전체 하루 RATE_GUEST_DAY번(기본 100, 0이면 손님 조회 끔)
 *     손님 조회 1번 = 넥슨 호출 약 2번(이름→ocid→기본 정보). 사이트 전체 한도(RATE_SITE_DAY)에도 같이 셈
 *     최근에 찾은 이름은 12시간 동안 D1에 기억해 두고, 손님이 같은 이름을 찾으면 넥슨을 다시 안 부름 (workers.dev에선 Cache API가 저장을 안 해서)
 *     넘으면 429 GUEST — 사이트가 '로그인하면 계속 찾을 수 있어요' 안내를 띄움
 *     추천용 전투력(/api/character/power)도 손님은 접속 주소마다 하루 RATE_GUEST_IP번
 *   남발 방지: 계정마다 1분 RATE_USER_MIN번 · 하루 RATE_USER_DAY번(넥슨을 실제로 부를 때만 셈), 접속 주소(IP)마다 1분 RATE_IP_MIN번(요청마다) (넘으면 429)
 *   기본값 60 · 3000 · 120 — 대시보드 변수로 바꿀 수 있음. /api/look(외형 그림)은 로그인 없이 되고 IP 제한만 (따로 1분 RATE_LOOK_MIN번, 기본 600)
 *   RATE_SITE_DAY를 넣으면 사이트 전체 하루 조회도 그 수에서 멈춤 (넥슨 개발 키 동안 450 추천). 하루는 한국 시간 자정에 바뀜
 *   그 밖에 로그인은 주소마다 1분 20번, 기록 저장은 계정마다 1분 40번
 *
 * 물욕 시세 (D1 데이터베이스 DB, 비밀값 ADMIN_PASSWORD 필요 — 없으면 시세 고치기는 꺼짐)
 *   GET  /api/loot-prices            날짜별 시세 전체  { hist:[{ d:'2026.10.03', p:{ 템이름: 억 } }], conf, ver } (누구나, 30초 기억)
 *   GET  /api/loot-ver               판 번호만 { ver } — 열어 둔 사이트가 1분마다 바뀌었는지 확인 (한 줄 읽기)
 *                                    안전장치: 접속 주소마다 1분에 전체 RATE_LOOT_MIN(60)번 · 판 번호 RATE_LOOT_VER_MIN(120)번 넘으면 잠깐 429
 *                                    바탕 시세 = d=2000.01.01 한 벌 (자동 시세 전 날짜 · 자동 시세 없는 템)
 *                                    그날 고친 값 = 날짜가 붙은 줄 → 자동 시세에 끼워 넣음 (같은 날이면 고친 값이 이김, 새 핑크빈 시세가 나올 때까지 이어짐)
 *   POST /api/admin/login            { password } 비밀번호 확인
 *   POST /api/admin/prices           { d, p } 그 날짜 시세를 통째로 저장 (빈 목록은 거절)
 *   POST /api/admin/price-day        { d, p:{ 템: 억 | null } } 그날 고친 값 몇 개만 넣기·지우기(null) — d는 오늘(한국)까지
 *   POST /api/admin/delete           { d } 그 날짜 시세 지우기 (관리 쿠키 또는 password 필요)
 *   POST /api/admin/logout           관리 쿠키 지우기
 *   POST /api/admin/state            관리 화면용: /api/loot-prices와 같은 내용을 기억 없이 바로 읽음
 *   POST /api/admin/beta             베타 열기: 이 기기에 30일짜리 베타 쿠키(mepuri_beta, Path=/beta)를 줌 (관리 쿠키 또는 password 필요)
 *
 * 베타 (/beta/) — 관리자만 보는 시험판. 화면 파일은 public이 아니라 beta/index.html을 Worker 안에 넣어서(import) 쿠키 없이는 절대 안 나감
 *   베타 쿠키가 맞으면 보여 주고, 없으면 정식 사이트(/)로 보냄. (public 폴더 파일은 Worker를 안 거치고 바로 나가서 거기엔 안 둠)
 *   베타 화면은 기록을 'mepuri-beta:' 칸에만 저장하고, 계정 저장(/api/state)·방문 통계(/api/stat)는 안 부름 (사이트 코드 BETA)
 *
 * 공유 링크 (연말 결산 · 10.28 링크 테스트, D1 표 share_links) — 결산 카드에 쓰는 숫자 요약만 저장 (원래 기록·가린 이름은 안 받음)
 *   POST /api/share/list    { dk }                 내 링크 목록 { links:[{id,o,title,at,exp,views}], max, days, mode, can, who }
 *   POST /api/share/create  { dk, o, data }        링크 만들기 → { id, at, exp, title }  (o = 옵션 {nm,lk,mt,tn,nk}, data = 결산 요약 V)
 *     링크 이름 tn: 'char' 대표 캐릭터(이름 보이기일 때만) · 'nick' 닉네임 nk(12자, 글자·숫자·띄어쓰기·기호 몇 개) · 'none' → 미리보기 제목 「○○님의 2026 메푸리 연말정산」
 *     미리보기: 작은 그림 카드(twitter:card summary) — 제목 · 짧은 설명(보스 N마리 · N주의 기록) · 연도별 정사각 그림(public/r/a/og<연도>.<해시>.jpg, 없으면 og.png)
 *   POST /api/share/delete  { dk, id }             내 링크 지우기
 *     dk = 사이트가 브라우저에 둔 무작위 기기 키 (로그인 안 한 사람의 링크 주인 확인용, 해시로만 저장)
 *     베타 화면은 /beta/api/share/… 로 부름 (베타 쿠키가 /beta에만 붙어서) → '관리자만' 모드에서 베타인지 확인
 *   GET  /r/<id>            링크 보기 화면 (누구나, 로그인 없이 카드만) — 화면 파일은 public/r/view.*.js·css, 데이터는 이 Worker가 넣음
 *                           검색엔진 막기 · 미리보기(og) 제목 · 본 횟수(미리보기 봇 빼고) · 30일 지난 링크는 '없거나 기간이 지난 링크'
 *   POST /api/admin/shares       관리 화면: 숫자(살아 있는 링크·오늘 만든 수·본 횟수) + 목록(주인 이메일은 일부만)
 *   POST /api/admin/share-del    { id } 관리자가 링크 지우기
 *   POST /api/share/update       { id, data } 내 링크 데이터를 새 집계로 (결산을 다시 열 때 사이트가 부름 · 주소·옵션·기간 그대로 · 하루 60번)
 *   POST /api/admin/share-mode   { mode } 새 링크 만들기: 'off' 멈춤 · 'admin' 관리자만(베타) · 'all' 모두 (처음 값 'all' — v0.26)
 *   POST /api/board/<list|post|comment|heart|report|delete>  건의함 (베타는 /beta/api/board/…) — 아래 boardApi 설명
 *   POST /api/admin/board            { act, … } 건의함 처리 (신고 글 가리기·되살리기·지우기·상태·쓰기 막기·열기 설정·운영자 표시)
 *   POST /api/admin/conf             { k, v } 사이트 설정 저장 (v가 null이면 지워서 기본값으로)
 *                                    k='tiers'  물욕 등급 기준 { black, red, dia, gold, silver, bronze } (억 이상)
 *                                    k='lootOn' 보스·난이도마다 물욕 기록 창에 기본으로 켜 둘 템 { '보스이름|난이도': [템…] }
 *                                    k='lootAdd' 보스·난이도마다 관리 화면에서 추가한 템 { '보스이름|난이도': [[템, 아이콘 data URI?]…] } (12.17)
 *                                    k='crystal' 결정 가격표·출시일·안내 { tables:[{from:{D,W,M},price}], open, notice } — 사이트는 없으면 페이지 안 기본 표
 *                                    k='marks'   그래프 점선 { auto:{날짜:{t,off}}, add:[{d,t}] } — 가격표 적용일 점선의 이름·숨김 + 직접 넣은 점선
 *                                    k='ad'      피드 광고 자리 { on, pin, label, title, sub, img, url, until } — 유저가 신청한 광고 (12.13 · 구글 광고 아님)
 *                                    → GET /api/loot-prices 응답의 conf로 사이트에 전달
 *   POST /api/admin/stats            { days: 7|30|90|365 } 방문 통계 — DAU·WAU·MAU·리텐션·유지/이탈·사용 시간·기기·유입·화면/기능·사람 기준 (visit-stats.js)
 *
 * 방문 통계 (D1 데이터베이스 DB) — 자세한 건 visit-stats.js 맨 위
 *   POST /api/stat                   사이트가 보내는 방문 신호 { t:'pv'|'stay', v: 브라우저 무작위 번호, li, nw, s, e, r } → 늘 204
 *                                    같은 사이트(Origin)에서 온 것만, 봇 이름이 붙은 브라우저는 안 셈, 접속 주소마다 1분 20번까지 (메모리에서만 셈)
 *                                    번호는 해시로만 저장하고 IP는 저장 안 함. 브라우저별 줄은 35일 뒤 지우고 날짜별 숫자 요약(stat_day)만 남김
 *                                    로그인한 채면 계정에 '최근 35일 중 쓴 날'만 기록 (stat_acct — 사람 기준 숫자용, 브라우저 번호와 안 묶음)
 *   관리 화면: /admin  (비밀번호를 5번 틀리면 그 주소에서 15분, 사이트 전체로 1시간에 30번 넘게 틀리면 막힘.
 *                      맞으면 30분짜리 관리 쿠키를 줘서 그동안은 비밀번호 없이 저장 — 비밀번호는 브라우저에 안 남김)
 */

const NEXON = 'https://open.api.nexon.com/maplestory/v1/';

// 같은 요청을 잠깐 기억해서 호출 한도를 아낌 (초 단위)
// ※ Cache API는 workers.dev 주소에선 저장이 안 되고, 내 도메인을 연결하면 동작함. 안 돼도 조회는 정상.
const TTL = { id: 60 * 60 * 24, basic: 60 * 10, scheduler: 60 * 5, past: 60 * 60 * 24 * 7 }; // past = 지난 날짜 정보(안 바뀜)

// 베타 화면 (관리자만): Wrangler가 .html을 글자(Text)로 묶어 넣음 — 사이트 파일(public)이 아니라서 /beta 입구를 거치지 않고는 못 받음
import BETA_HTML from './beta/index.html';
import { AUTO_PATH, autoPricesRoute, withAuto } from './auto-prices.js';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);

    // 베타(관리자만): 쿠키를 확인하고 public/beta 파일을 보여 줌. 없으면 정식 사이트로
    if (url.pathname === '/beta' || url.pathname.startsWith('/beta/')) return beta(req, env, url, ctx);
    // Cloudflare는 정적 파일을 먼저 찾지만 로컬 서버에서는 이 함수가 먼저 실행된다.
    if (url.pathname.startsWith('/r/a/') && env.ASSETS) return env.ASSETS.fetch(req);
    // 공유 링크 보기 화면 (/r/<id>)
    if (url.pathname.startsWith('/r/')) return shareView(req, env, ctx, url);
    // /api/ 가 아닌 주소는 사이트 파일(public 폴더)로 넘김
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(req);
      if (url.pathname === '/') return json({ ok: true, service: 'mepuri-api' }, 200, cors);
      return fail(404, 'NOT_FOUND', '없는 주소예요', cors);
    }

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/api/health') return json({ ok: true, service: 'mepuri-api' }, 200, cors);

    // 로그인·기록 저장 (같은 사이트에서만 부름 — 쿠키를 쓰므로 CORS 헤더는 안 붙임)
    if (url.pathname === '/api/config' || url.pathname.startsWith('/api/auth/') || url.pathname === '/api/me' || url.pathname === '/api/state' || url.pathname === '/api/account') {
      try { return await account(req, env, url); }
      catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.code, e.message, {});
        return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', {});
      }
    }
    // 자동 시세 (핑크빈지지 → GitHub Actions가 보냄, 전용 토큰)
    if (url.pathname === AUTO_PATH) {
      try { return await autoPricesRoute(req, env, { onChange: () => bumpVer(env.DB) }); }
      catch (e) { return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', {}); }
    }
    // 물욕 시세: 읽기는 누구나, 고치기는 관리 비밀번호
    if (url.pathname === '/api/loot-prices' || url.pathname === '/api/loot-ver' || url.pathname.startsWith('/api/admin/')) {
      try { return await lootPrices(req, env, url, cors); }
      catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...cors, 'retry-after': String(e.retry) } : {});
        return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', {});
      }
    }
    // 방문 통계 신호: 응답은 늘 바로 204 (실패해도 사이트에 영향 없음). 본문은 응답 전에 읽고, 저장·요약은 응답 뒤에 (visit-stats.js)
    if (url.pathname === '/api/stat') return statBeacon(req, env, ctx, url);
    // 공유 링크 만들기·목록·지우기 (같은 사이트에서만, POST)
    if (url.pathname.startsWith('/api/share/')) return shareApi(req, env, ctx, url, false);
    // 건의함 (글·댓글·하트·신고, 같은 사이트에서만, POST). v0.26부터 정식에서도 열림 (site_conf boardMode)
    if (url.pathname.startsWith('/api/board/')) return boardApi(req, env, ctx, url, false);
    // 메이플 진행 중 이벤트 (넥슨 공지 API) — 누구나, 로그인 필요 없음. 넥슨은 3시간에 한 번만 부르고 그 사이엔 D1에 기억한 것 (11.30 · 홈 「이번 주 일정」)
    if (url.pathname === '/api/events') {
      if (req.method !== 'GET') return fail(405, 'METHOD', 'GET 요청만 받아요', cors);
      try { shareGuard(req); return json(await mapleEvents(env), 200, { ...cors, 'cache-control': 'public, max-age=600' }); }
      catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...cors, 'retry-after': String(e.retry) } : cors);
        return fail(502, 'EVENTS', '이벤트 일정을 불러오지 못했어요', cors);
      }
    }
    if (req.method !== 'GET') return fail(405, 'METHOD', 'GET 요청만 받아요', cors);

    // 넥슨 조회: 로그인 확인 + 남발 방지 (외형 그림은 IP 제한만)
    // 계정·하루·사이트 한도는 넥슨을 실제로 부를 때(캐시에 없을 때)만 셈 → 아래 charge
    let me = null;
    if (url.pathname === '/api/look' || NEXON_PATHS.includes(url.pathname)) {
      try { me = await guardNexon(req, env, url.pathname !== '/api/look', url.pathname); }
      catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...cors, 'retry-after': String(e.retry) } : cors);
        return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', cors);
      }
    }

    // 외형 이미지는 키가 필요 없음. 넥슨 외형 이미지 주소만 받아서 그대로 전달
    if (url.pathname === '/api/look') {
      // 주소를 정리(../ 풀기)한 뒤 넥슨 외형 이미지 경로인지 확인하고, 이미지 응답만 통과 (V2)
      const okLook = (u, any) => u.protocol === 'https:' && u.host === 'open.api.nexon.com' && !u.username && !u.password
        && u.pathname.startsWith(any ? '/static/maplestory/' : '/static/maplestory/character/look/');
      let lu; try { lu = new URL(url.searchParams.get('u') || ''); } catch { return fail(400, 'BAD_URL', '외형 이미지 주소가 아니에요', cors); }
      if (!okLook(lu)) return fail(400, 'BAD_URL', '외형 이미지 주소가 아니에요', cors);
      // 브라우저가 아닌 요청이라 넥슨이 거절하거나 주소를 옮겨 줄(리다이렉트) 때가 있어서:
      // 누가 보내는지 밝히는 머리글을 붙이고, 넥슨 이미지 주소 안에서만 3번까지 따라감 (V12)
      let r, cur = lu;
      const sig = AbortSignal.timeout(8000); // 그림은 8초 안에 못 받으면 포기 (사이트는 원본 그림으로 먼저 보여 줌)
      try {
        for (let i = 0; ; i++) {
          r = await fetch(cur.toString(), { redirect: 'manual', signal: sig, headers: { 'user-agent': 'Mozilla/5.0 (compatible; MEPURI/1.0; +https://github.com/snrnsrk5/MEPURI)', accept: 'image/avif,image/webp,image/png,image/*;q=0.8,*/*;q=0.5' } });
          if (r.status < 300 || r.status >= 400 || i >= 3) break;
          let nx; try { nx = new URL(r.headers.get('location') || '', cur); } catch { break; }
          if (!okLook(nx, true)) break;
          cur = nx;
        }
      } catch (e) { return e && e.name === 'TimeoutError' ? fail(504, 'LOOK', '외형 이미지를 불러오지 못했어요 (넥슨 응답 늦음)', cors) : fail(502, 'LOOK', '외형 이미지를 불러오지 못했어요 (넥슨 연결 실패)', cors); }
      const ct = r.headers.get('content-type') || '';
      if (!r.ok || !/^image\//.test(ct)) return fail(r.status >= 400 ? r.status : 502, 'LOOK', `외형 이미지를 불러오지 못했어요 (넥슨 ${r.status})`, cors);
      return new Response(r.body, {
        status: 200,
        headers: { ...cors, 'content-type': ct, 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' },
      });
    }
    if (!env.NEXON_API_KEY) return fail(500, 'NO_KEY', '서버에 NEXON_API_KEY가 설정되지 않았어요', cors);

    // 한 요청에서 넥슨을 여러 번 불러도(이름→ocid→기본 정보) 한도는 한 번만 셈
    let charged = false;
    // 손님(로그인 안 함)은 손님 풀에서, 로그인한 사람은 계정 한도에서 셈 — 둘 다 사이트 전체 한도도 셈
    const charge = me ? async () => { if (charged) return; charged = true; await (me.guest ? chargeGuest(env) : chargeNexon(env, me)); } : null;
    try {
      if (url.pathname === '/api/character') {
        const name = (url.searchParams.get('name') || '').trim();
        if (!name || name.length > 12) return fail(400, 'OPENAPI00004', '캐릭터 이름을 확인해 주세요', cors);
        let guest = null;
        if (me && me.guest) { // 손님: 찾을 때마다 접속 주소 하루 횟수를 셈 (기억해 둔 이름이어도 셈)
          const max = guestIp(env), n = await hit(env.DB, await guestKey(req), 86400, max, `로그인 없이 찾기는 하루 ${max}번까지예요. 구글 로그인하면 계속 찾을 수 있어요`, 'GUEST', true);
          guest = { left: Math.max(0, max - n), max };
        }
        const memo = guest ? await nameMemoGet(env.DB, name).catch(() => null) : null; // 기억해 둔 결과는 손님에게만 (로그인한 사람은 늘 최신)
        if (memo) return json(guest ? { ...memo, guest } : memo, 200, cors);
        const { ocid } = await nexon(env, ctx, 'id', { character_name: name }, TTL.id, charge);
        const basic = await nexon(env, ctx, 'character/basic', { ocid }, TTL.basic, charge);
        const out = slim(ocid, basic);
        if (env.DB) ctx.waitUntil(nameMemoPut(env.DB, name, out).catch(() => {}));
        return json(guest ? { ...out, guest } : out, 200, cors);
      }

      if (url.pathname === '/api/character/basic') {
        const ocid = url.searchParams.get('ocid');
        if (!ocid) return fail(400, 'OPENAPI00003', 'ocid가 필요해요', cors);
        // date=YYYY-MM-DD 를 붙이면 그날 기준 정보 (예: 챌린저스 월드에 있던 때의 월드 확인)
        const date = url.searchParams.get('date') || '';
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(400, 'OPENAPI00004', '날짜는 YYYY-MM-DD 형식이에요', cors);
        const basic = await nexon(env, ctx, 'character/basic', date ? { ocid, date } : { ocid }, date ? TTL.id : TTL.basic, charge);
        return json(slim(ocid, basic), 200, cors);
      }

      // 추천 보스용 (12.14): 넥슨 전투력은 지금 낀 세팅 기준이라 날마다 사냥·보스 세팅을 바꾸면 낮게 나옴 → 최근 7일 중 가장 높은 값
      // 12.15: 7일 내내 사냥 세팅처럼 보이면(가장 높은 날도 드롭률 100%↑) 20일 전까지 하루씩 거꾸로 — 드롭률이 60%p 이상 낮고 전투력이 더 높은 첫 날(보스 세팅 날)
      //        (보스를 2~3주에 한 번 도는 캐릭터 · 고스펙은 보스 세팅이어도 드롭 100%↑일 수 있어 「드롭 높은 날 빼기」가 아니라 「확 낮은 날 찾기」)
      if (url.pathname === '/api/character/power') {
        const ocid = url.searchParams.get('ocid');
        if (!ocid || !/^[0-9a-f]{16,64}$/i.test(ocid)) return fail(400, 'OPENAPI00003', 'ocid가 필요해요', cors);
        if (me && me.guest) await hit(env.DB, 'pw:' + (await guestKey(req)).slice(4), 86400, guestIp(env), `로그인 없이 전투력 추천은 하루 ${guestIp(env)}번까지예요. 구글 로그인하면 계속 쓸 수 있어요`, 'GUEST', true); // 한 번에 넥슨을 8~22번 부름
        const statOf = st => { const f = (st && st.final_stat) || [], g = n => { const v = f.find(x => x.stat_name === n); return v ? +v.stat_value || 0 : 0; }; return { cp: Math.round(g('전투력')), drop: g('아이템 드롭률') }; };
        const kst = new Date(Date.now() + 9 * 3600e3);
        // 넥슨 초당 한도(429)는 「기록 없음」이 아님 → 1.1초 쉬고 다시 (한 요청에 모두 6번까지). 그래도 안 되면 오류로 돌려줌 — 화면은 추천을 안 보여 주고 1시간 뒤 다시 물음 (12.22)
        let again = 6;
        const ask = async (path, q, ttl) => { for (;;) { try { return await nexon(env, ctx, path, q, ttl, charge); } catch (e) { if (!(e instanceof NexonError) || e.status !== 429 || again-- <= 0) throw e; await new Promise(r => setTimeout(r, 1100)); } } };
        const dayAt = async i => { // i일 전 (지난 날짜는 안 바뀌어서 7일 기억) · 없는 날(만들기 전 등)은 null
          const d = new Date(kst.getTime() - i * 864e5).toISOString().slice(0, 10);
          try { return statOf(await ask('character/stat', { ocid, date: d }, TTL.past)); } catch (e) { if (!(e instanceof NexonError) || e.status >= 500 || e.status === 429) throw e; return null; }
        };
        const now = statOf(await ask('character/stat', { ocid }, TTL.basic));
        const days = [now];
        for (let i = 1; i <= 6; i++) { const s = await dayAt(i); if (s) days.push(s); }
        let best = days.reduce((a, b) => (b.cp > a.cp ? b : a)), back = 0;
        if (best.drop >= 100) for (let i = 7; i <= 20; i++) { const s = await dayAt(i); if (s && s.cp > best.cp && s.drop <= best.drop - 60) { best = s; back = i; break; } }
        const hx = await ask('character/hexamatrix', { ocid }, TTL.basic);
        return json({ ocid, cp: best.cp, cpNow: now.cp, days: days.filter(x => x.cp > 0).length, back, hexa: hexaProg(hx), at: Date.now() }, 200, cors);
      }

      if (url.pathname === '/api/scheduler') {
        const ocid = url.searchParams.get('ocid');
        if (!ocid) return fail(400, 'OPENAPI00003', 'ocid가 필요해요', cors);
        const data = await nexon(env, ctx, 'scheduler/character-state', { ocid }, TTL.scheduler, charge);
        return json(data, 200, cors);
      }

      return fail(404, 'NOT_FOUND', '없는 주소예요', cors);
    } catch (e) {
      if (e instanceof NexonError) return fail(e.status, e.code, e.message, cors);
      if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...cors, 'retry-after': String(e.retry) } : cors);
      return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', cors);
    }
  },
};

class NexonError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// 넥슨 API 호출 (키는 헤더로만 보내고, 캐시 주소에는 넣지 않음)
async function nexon(env, ctx, path, params, ttl, charge) {
  const u = new URL(NEXON + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);

  const cache = caches.default;
  const cacheKey = new Request(u.toString());
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  // 캐시에 없어서 넥슨을 실제로 부를 때만 한도를 씀. 한도 셈이 없으면(로그인 확인을 안 거친 길) 부르지 않음
  if (!charge) throw new NexonError(503, 'NO_AUTH', '로그인 확인 없이 넥슨을 부를 수 없어요');
  await charge();

  // 넥슨이 오래 답이 없으면 15초에 끊고 알려 줌 (조회 창이 끝없이 도는 걸 막음, V12)
  let res;
  try { res = await fetch(u, { headers: { 'x-nxopen-api-key': env.NEXON_API_KEY }, signal: AbortSignal.timeout(15000) }); }
  catch (e) {
    if (e && e.name === 'TimeoutError') throw new NexonError(504, 'NEXON_SLOW', '넥슨 응답이 늦어요. 잠시 후 다시 시도해 주세요');
    throw new NexonError(502, 'NEXON_NET', '넥슨에 연결하지 못했어요. 잠시 후 다시 시도해 주세요');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = body.error || {};
    throw new NexonError(res.status, err.name || 'NEXON', err.message || '넥슨 API 오류');
  }
  // 빈 응답(아직 데이터 준비 전)은 기억하지 않음
  if (ttl && body && Object.keys(body).length) {
    ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` },
    })));
  }
  return body;
}

// 6차(HEXA) 진행도 = 솔 에르다 조각을 얼마나 썼나 ÷ 45,185 (솔 야누스 뺌 — 헥사환산과 상관없음) · 환산주스탯 막대와 같은 셈 (12.14 넥슨 API로 43명 중 33명 한 조각도 안 틀림)
// 레벨마다 드는 조각 (i = i레벨 → i+1레벨) — 나무위키 「HEXA 매트릭스」 표 · 솔 야누스(공용) 열은 사용자 표와 같음
const HEXA_FRAG = {
  S: [100,30,35,40,45,50,55,60,65,200,80,90,100,110,120,130,140,150,160,350,170,180,190,200,210,220,230,240,250,500], // 스킬 코어
  S3: [140,21,26,30,34,38,43,47,51,142,62,69,77,83,91,98,105,112,120,252,128,136,145,152,161,168,177,184,193,357], // 셋째 스킬 코어
  M: [50,15,18,20,23,25,28,30,33,100,40,45,50,55,60,65,70,75,80,175,85,90,95,100,105,110,115,120,125,250], // 마스터리
  E: [75,23,27,30,34,38,42,45,49,150,60,68,75,83,90,98,105,113,120,263,128,135,143,150,158,165,173,180,188,375], // 강화
  C: [125,38,44,50,57,63,69,75,82,300,110,124,138,152,165,179,193,207,220,525,234,248,262,275,289,303,317,330,344,750], // 공용 (솔 헤카테)
  J: [90,25,30,35,40,45,50,55,60,180,73,81,90,98,107,115,124,132,141,315,151,160,170,179,189,198,208,217,227,450], // 직업 공용 (○○ VI)
};
const HEXA_ALL = 45185;
function hexaProg(h) {
  const L = (h && h.character_hexa_core_equipment) || [], up = (k, lv) => HEXA_FRAG[k].slice(0, Math.max(0, Math.min(30, +lv || 0))).reduce((a, b) => a + b, 0);
  let s = 0, sk = 0;
  for (const c of L) {
    const t = c.hexa_core_type, lv = c.hexa_core_level;
    if (t === '스킬 코어') { s += sk === 2 ? up('S3', lv) : up('S', lv) - (sk === 1 && lv > 0 ? 100 : 0); sk++; } // 둘째 = 오리진 (1레벨은 6차 전직 때 무료)
    else if (t === '마스터리 코어') s += up('M', lv);
    else if (t === '강화 코어') s += up('E', lv);
    else if (t === '공용 코어' && c.hexa_core_name !== '솔 야누스') s += up(c.hexa_core_name === '솔 헤카테' ? 'C' : 'J', lv);
  }
  return Math.round(Math.min(1, s / HEXA_ALL) * 10000) / 10000;
}

// 사이트에 필요한 값만 추려서 돌려줌
function slim(ocid, b) {
  if (!b || !b.character_name) throw new NexonError(404, 'NO_DATA', '아직 이 캐릭터 정보가 없어요. 잠시 후 다시 시도해 주세요');
  return {
    ocid,
    name: b.character_name,
    world: b.world_name,
    level: b.character_level,
    job: b.character_class,
    image: b.character_image || null, // 외형(코디) 이미지 주소, 키 없이 <img>로 바로 쓸 수 있음
    guild: b.character_guild_name || null,
    date: b.date || null,
    created: b.character_date_create ? String(b.character_date_create).slice(0, 10) : null, // 만든 날 (12.17 — 챌린저스 시즌 판정: 월드를 옮기면 ocid 기록이 옮긴 날부터만 있어서)
  };
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const list = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const allow = !list.length ? '*' : list.includes(origin) ? origin : list[0];
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'Origin',
  };
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function fail(status, name, message, headers) {
  return json({ error: { name, message } }, status, headers);
}

/* ================= 구글 로그인 + 기록 저장 ================= */

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const SESSION_COOKIE = 'mp_sess';
const SESSION_DAYS = 30;
const MAX_STATE = 1900000; // 기록 한 덩어리 최대 크기(바이트). D1 한 칸 제한(2,000,000바이트)보다 조금 작게 — 예전엔 글자 수 900K였는데 한글은 3바이트라 넘칠 수 있었음
const GZ_TAG = 'gz1'; // 압축 기록 표시 (앱이 gzip → base64로 보냄. 서버는 그대로 저장·전달만 해서 CPU를 안 씀)

// 저장된 기록 응답: 문자열을 그대로 이어 붙임 (최대 1.9MB를 파싱했다 다시 만들지 않음)
//  · 압축 기록 + 압축을 아는 앱 → { z }   · 압축 기록 + 옛 탭/압축 못 하는 브라우저 → 서버가 풀어서 { data }
async function stateResp(row, status, gzOk, pre) {
  let body;
  if (!row) body = `{${pre}"data":null,"rev":0,"updatedAt":null}`;
  else {
    const tail = `,"rev":${Number(row.rev) || 0},"updatedAt":${JSON.stringify(row.updated_at || null)}}`;
    const d = String(row.data);
    if (!d.startsWith(GZ_TAG + ':')) body = `{${pre}"data":${d}${tail}`;
    else if (gzOk) body = `{${pre}"z":"${d}"${tail}`; // base64라 따옴표 안에 그대로 넣어도 안전 (PUT에서 확인)
    else { // 드문 경우라 서버가 풀어 줌. 깨진 기록이면 빈 기록으로 착각해 덮어쓰지 않게 오류로
      const t = await gunzipText(d.slice(GZ_TAG.length + 1)); JSON.parse(t);
      body = `{${pre}"data":${t}${tail}`;
    }
  }
  return new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8', ...noStore() } });
}
function b64Bytes(b64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
  const s = atob(b64), bin = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bin[i] = s.charCodeAt(i); return bin;
}
const gunzipStream = bin => new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
async function gunzipText(b64) {
  return await new Response(gunzipStream(b64Bytes(b64))).text();
}
// 압축 기록 검사 (저장 전): 깨진 압축본이 계정에 들어가지 않게.
// 계산 시간은 '풀린 크기'에 비례 (재 보니 풀린 424KB ≈ 2.3ms, 1.3MB ≈ 6ms, 3.4MB ≈ 16ms — 무료 서버는 요청당 10ms)
//  · 풀린 크기가 GZ_FULL 이하(지금 기록은 약 180KB) → 끝까지 풀어서 JSON·캐릭터 목록까지 확인
//  · 넘으면 그 자리에서 멈추고 앞부분이 기록의 시작('{')인지만 확인 (압축이 아무리 잘 돼도 계산 시간이 안 늘어남)
const GZ_FULL = 600000; // 풀린 바이트
async function gzOk(b64) {
  try {
    const bin = b64Bytes(b64);
    if (bin.length < 18 || bin[0] !== 0x1f || bin[1] !== 0x8b) return false; // gzip 머리
    const rd = gunzipStream(bin).getReader(), parts = []; let n = 0;
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      parts.push(value); n += value.byteLength;
      if (n > GZ_FULL) { // 큼: 앞부분만 보고 멈춤
        try { await rd.cancel(); } catch {}
        return new TextDecoder().decode(parts[0].subarray(0, 64)).trimStart().startsWith('{');
      }
    }
    const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; }
    const v = JSON.parse(new TextDecoder().decode(all));
    return !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.chars);
  } catch { return false; }
}
// 본문 읽기: 크기(바이트)를 먼저 보고, 읽는 도중에도 넘으면 바로 멈춤 (큰 본문을 통째로 메모리에 올리지 않음)
async function readText(req, max, msg) {
  const cl = Number(req.headers.get('content-length'));
  if (cl > max) throw new HttpError(413, 'TOO_BIG', msg);
  if (!req.body) return '';
  const rd = req.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    n += value.byteLength; if (n > max) { try { await rd.cancel(); } catch {} throw new HttpError(413, 'TOO_BIG', msg); }
    parts.push(value);
  }
  const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; }
  return new TextDecoder().decode(all);
}

async function account(req, env, url) {
  const p = url.pathname, m = req.method;
  const ready = !!(env.DB && env.GOOGLE_CLIENT_ID);

  if (p === '/api/config' && m === 'GET') {
    // guest: 로그인 없이 이름으로 찾을 수 있는 하루 횟수(접속 주소마다) — 0이면 손님 조회 없음
    return json({ auth: ready, googleClientId: ready ? env.GOOGLE_CLIENT_ID : null, guest: ready && guestDay(env) > 0 ? guestIp(env) : 0 }, 200, noStore());
  }
  if (!ready) throw new HttpError(503, 'NO_AUTH', '로그인 기능이 아직 설정되지 않았어요');

  // 다른 사이트에서 쿠키를 이용해 몰래 보내는 요청 막기: 바꾸는 요청은 같은 주소 + 전용 헤더만
  if (m !== 'GET') {
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'ORIGIN', '다른 사이트에서는 요청할 수 없어요');
    if (req.headers.get('x-mepuri') !== '1') throw new HttpError(403, 'HEADER', '잘못된 요청이에요');
  }
  await ensureSchema(env.DB);

  if (p === '/api/auth/google' && m === 'POST') {
    await ensureRateSchema(env.DB);
    await hit(env.DB, 'login:' + (req.headers.get('CF-Connecting-IP') || 'unknown'), 60, 20, '로그인을 너무 자주 했어요'); // (V7)
    const body = await readJson(req, 16 * 1024);
    const claims = await verifyGoogleIdToken(String(body.credential || ''), env.GOOGLE_CLIENT_ID);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO users (google_sub, email, name, picture, created_at, last_login) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT(google_sub) DO UPDATE SET email = ?2, name = ?3, picture = ?4, last_login = ?5`
    ).bind(claims.sub, claims.email || null, claims.name || null, claims.picture || null, now).run();
    const user = await env.DB.prepare('SELECT id, email, name, picture FROM users WHERE google_sub = ?1').bind(claims.sub).first();
    const token = randomToken();
    const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now), // 만료된 로그인 정리
      env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)').bind(await sha256(token), user.id, now, exp),
    ]);
    return json({ user: publicUser(user) }, 200, { ...noStore(), 'set-cookie': cookie(token, SESSION_DAYS * 86400) });
  }

  const me = await sessionUser(req, env);

  if (p === '/api/auth/logout' && m === 'POST') {
    const t = readCookie(req, SESSION_COOKIE);
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha256(t)).run();
    return json({ ok: true }, 200, { ...noStore(), 'set-cookie': cookie('', 0) });
  }
  if (p === '/api/me' && m === 'GET') return json({ user: me ? publicUser(me) : null }, 200, noStore());

  if (!me) throw new HttpError(401, 'LOGIN', '로그인이 필요해요');

  if (p === '/api/state' && m === 'GET') {
    const row = await env.DB.prepare('SELECT data, rev, updated_at FROM user_state WHERE user_id = ?1').bind(me.id).first();
    return stateResp(row, 200, req.headers.get('x-mepuri-enc') === GZ_TAG, '');
  }
  if (p === '/api/state' && m === 'PUT') {
    await ensureRateSchema(env.DB);
    await hit(env.DB, 'save:' + me.id, 60, 40, '저장을 너무 자주 했어요'); // 정상 사용은 1분에 몇 번 (V7)
    const gz = req.headers.get('x-mepuri-enc') === GZ_TAG; // 압축 기록: 본문 = 'gz1:' + base64(gzip(JSON)). 뜯지 않고 그대로 보관
    const text = await readText(req, MAX_STATE, '기록이 너무 커서 저장하지 못했어요');
    let base, data;
    if (gz) {
      if (!text.startsWith(GZ_TAG + ':') || text.length < 8 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text.slice(4))) throw new HttpError(400, 'DATA', '저장할 기록이 없어요');
      if (!(await gzOk(text.slice(GZ_TAG.length + 1)))) throw new HttpError(400, 'BROKEN', '기록이 깨져서 저장하지 않았어요. 계정에 있던 기록은 그대로예요');
      const rv = Number(req.headers.get('x-mepuri-rev'));
      base = Number.isInteger(rv) ? rv : -1; data = text;
    } else { // 옛 방식(압축 안 함): 옛 탭·압축을 못 하는 브라우저
      let body; try { body = JSON.parse(text); } catch { throw new HttpError(400, 'JSON', '잘못된 요청이에요'); }
      if (!body || typeof body.data !== 'object' || body.data === null) throw new HttpError(400, 'DATA', '저장할 기록이 없어요');
      base = Number.isInteger(body.rev) ? body.rev : -1; data = JSON.stringify(body.data);
    }
    const now = new Date().toISOString();
    // rev가 같을 때만 저장 (다른 기기에서 먼저 저장했으면 덮어쓰지 않음)
    const r = base === 0
      ? await env.DB.prepare('INSERT INTO user_state (user_id, data, rev, updated_at) SELECT ?1, ?2, 1, ?3 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1) ON CONFLICT(user_id) DO NOTHING').bind(me.id, data, now).run() // 계정을 막 지운 뒤 들어온 저장은 안 남김 (V8)
      : await env.DB.prepare('UPDATE user_state SET data = ?2, rev = rev + 1, updated_at = ?3 WHERE user_id = ?1 AND rev = ?4').bind(me.id, data, now, base).run();
    if (!r.meta || !r.meta.changes) {
      const row = await env.DB.prepare('SELECT data, rev, updated_at FROM user_state WHERE user_id = ?1').bind(me.id).first();
      return stateResp(row, 409, gz, '"error":{"name":"CONFLICT","message":"다른 기기에서 먼저 저장한 기록이 있어요"},');
    }
    return json({ rev: base + 1, updatedAt: now }, 200, noStore());
  }
  if (p === '/api/account' && m === 'DELETE') {
    await ensureShareSchema(env.DB); // 공유 링크를 한 번도 안 만든 서버면 표부터 (없는 표를 지우면 계정 삭제가 실패하니)
    await ensureStatSchema(env.DB); // 방문 통계 표도 같은 이유로 (계정이 쓴 날 기록 stat_acct를 같이 지우려고)
    await ensureBoardSchema(env.DB); // 건의함 표도
    const myP = 'SELECT id FROM board_posts WHERE uid = ?1', myC = `SELECT id FROM board_cmts WHERE uid = ?1 OR pid IN (${myP})`;
    await env.DB.batch([
      // 건의함 (12.22): 내 글(딸린 댓글까지)·내 댓글·내 하트·내 신고. 남의 글의 하트 수·댓글 수도 맞춤
      env.DB.prepare("UPDATE board_posts SET hearts = MAX(0, hearts - 1) WHERE id IN (SELECT id FROM board_hearts WHERE kind = 'p' AND uid = ?1)").bind(me.id),
      env.DB.prepare("UPDATE board_cmts SET hearts = MAX(0, hearts - 1) WHERE id IN (SELECT id FROM board_hearts WHERE kind = 'c' AND uid = ?1)").bind(me.id),
      env.DB.prepare('UPDATE board_posts SET cmts = MAX(0, cmts - (SELECT COUNT(*) FROM board_cmts AS c WHERE c.pid = board_posts.id AND c.uid = ?1)) WHERE id IN (SELECT pid FROM board_cmts WHERE uid = ?1)').bind(me.id),
      env.DB.prepare(`DELETE FROM board_hearts WHERE uid = ?1 OR (kind = 'p' AND id IN (${myP})) OR (kind = 'c' AND id IN (${myC}))`).bind(me.id),
      env.DB.prepare(`DELETE FROM board_reports WHERE who = ?2 OR (kind = 'p' AND id IN (${myP})) OR (kind = 'c' AND id IN (${myC}))`).bind(me.id, 'u:' + me.id),
      env.DB.prepare(`DELETE FROM board_cmts WHERE uid = ?1 OR pid IN (${myP})`).bind(me.id),
      env.DB.prepare('DELETE FROM board_posts WHERE uid = ?1').bind(me.id),
      env.DB.prepare('DELETE FROM board_mute WHERE who = ?1').bind('u:' + me.id),
      env.DB.prepare('DELETE FROM share_links WHERE user_id = ?1').bind(me.id), // 그 계정의 공유 링크도 바로 지움
      env.DB.prepare('DELETE FROM stat_acct WHERE user_id = ?1').bind(me.id), // 방문 통계: 이 계정이 쓴 날 기록 (최근 35일)
      env.DB.prepare('DELETE FROM user_state WHERE user_id = ?1').bind(me.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(me.id),
      env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(me.id),
    ]);
    return json({ ok: true }, 200, { ...noStore(), 'set-cookie': cookie('', 0) });
  }
  throw new HttpError(404, 'NOT_FOUND', '없는 주소예요');
}

// ── 캐릭터 조회 지키기: 구글 로그인 + 남발 방지 ──
const NEXON_PATHS = ['/api/character', '/api/character/basic', '/api/scheduler', '/api/character/power'];
async function guardNexon(req, env, needLogin, path) {
  if (!env.DB) { if (needLogin) throw new HttpError(503, 'NO_AUTH', '로그인 기능이 아직 설정되지 않아서 조회할 수 없어요'); return; }
  await ensureRateSchema(env.DB);
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const lim = (k, d) => { const n = parseInt(env[k], 10); return n > 0 ? n : d; };
  // 외형 그림(/api/look)은 따로 셈: 캐릭터가 많아도 그림 때문에 캐릭터 조회가 막히지 않게
  if (!needLogin) { await hit(env.DB, 'ipl:' + ip, 60, lim('RATE_LOOK_MIN', 600), '외형 그림 요청이 너무 많아요'); return; }
  await hit(env.DB, 'ip:' + ip, 60, lim('RATE_IP_MIN', 120), '이 접속 주소에서 요청이 너무 많아요');
  if (!env.GOOGLE_CLIENT_ID) throw new HttpError(503, 'NO_AUTH', '로그인 기능이 아직 설정되지 않아서 조회할 수 없어요');
  await ensureSchema(env.DB);
  const me = await sessionUser(req, env);
  if (!me) {
    if ((path === '/api/character' || path === '/api/character/power') && guestDay(env) > 0) return { guest: true }; // 이름으로 찾기 · 추천용 전투력만 손님 허용
    throw new HttpError(401, 'LOGIN', '구글 계정으로 로그인해야 캐릭터를 조회할 수 있어요');
  }
  return me;
}
// 손님 조회 한도: 손님 전체 하루(RATE_GUEST_DAY, 기본 100 · 0이면 끔) · 접속 주소마다 하루(RATE_GUEST_IP, 기본 3)
function guestDay(env) { const v = env.RATE_GUEST_DAY; if (v === undefined || v === null || String(v).trim() === '') return 100; const n = parseInt(v, 10); return n > 0 ? n : 0; }
function guestIp(env) { const n = parseInt(env.RATE_GUEST_IP, 10); return n > 0 ? n : 3; }
// 접속 주소는 IPv6면 앞 64비트(/64, 한 집·한 폰 단위)로 묶고, 해시로만 셈
async function guestKey(req) {
  const raw = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ip = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') : raw;
  return 'gip:' + (await sha256('mepuri-gip:' + ip)).slice(0, 16);
}
async function chargeGuest(env) {
  await hit(env.DB, 'gsite', 86400, guestDay(env), '오늘은 로그인 없이 찾기를 다 썼어요. 구글 로그인하면 바로 찾을 수 있어요', 'GUEST', true);
  const site = parseInt(env.RATE_SITE_DAY, 10);
  if (site > 0) await hit(env.DB, 'site', 86400, site, '오늘 사이트 전체 조회 한도를 다 썼어요');
}
// 이름 → 찾은 결과를 12시간 기억 (같은 이름을 다시 찾으면 넥슨을 안 부름). 영문 이름은 대소문자 구분 없이
const NAME_MEMO_SEC = 12 * 3600;
let memoReady = false;
async function nameMemoGet(db, name) {
  if (!db) return null;
  if (!memoReady) { await db.prepare('CREATE TABLE IF NOT EXISTS name_memo (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL)').run(); memoReady = true; }
  const r = await db.prepare('SELECT v, exp FROM name_memo WHERE k = ?1').bind(name.toLowerCase()).first();
  if (!r || r.exp < Math.floor(Date.now() / 1000)) return null;
  try { return JSON.parse(r.v); } catch { return null; }
}
async function nameMemoPut(db, name, out) {
  const now = Math.floor(Date.now() / 1000);
  if (!memoReady) { await db.prepare('CREATE TABLE IF NOT EXISTS name_memo (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL)').run(); memoReady = true; }
  await db.prepare('INSERT INTO name_memo (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, exp = ?3').bind(name.toLowerCase(), JSON.stringify(out), now + NAME_MEMO_SEC).run();
  if (Math.random() < 0.02) await db.prepare('DELETE FROM name_memo WHERE exp < ?1').bind(now).run(); // 지난 것 가끔 청소
}
// 메이플 진행 중 이벤트 — 넥슨 공지 API notice-event (최근 20개 · 시작·끝 날짜, KST)
// 넥슨 권장: 실시간 또는 하루 한 번 이상 → 3시간마다 새로 받고, 그 사이엔 D1(nx_cache)에 기억한 걸 돌려줌 (workers.dev는 Cache API가 안 남아서 D1)
// 넥슨이 안 되면(키 없음·한도·오류) 기억해 둔 옛 목록을 stale:true로. 처음부터 없으면 502. 링크는 넥슨 주소(https, *.nexon.com)만
const EV_SEC = 3 * 3600;
// 썬데이 메이플 공지는 「일요일 전 마지막 출근일 오전 10시」(보통 금요일, 쉬는 날이면 목·수요일 — 12.06 사용자) →
// 수·목·금 오전 10~12시(한국 시간)에 다가오는 일요일 썬데이가 목록에 아직 없으면 3시간 대신 10분마다 새로 받음 (하루 최대 12번 더)
const EV_SUN_SEC = 600;
function evSunWait(nowSec, list) {
  const k = new Date((nowSec + 9 * 3600) * 1000), dw = k.getUTCDay(), h = k.getUTCHours(); // UTC getter = 한국 시간
  if (dw < 3 || dw > 5 || h < 10 || h >= 12) return false;
  const sun = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + 7 - dw)).toISOString().slice(0, 10);
  return !(list || []).some(e => /썬데이/.test(String(e.t || '')) && String(e.e || '').slice(0, 10) === sun);
}
let nxCacheReady = false;
const evUrl = u => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && /(^|\.)nexon\.com$/.test(x.hostname) ? x.toString() : ''; } catch { return ''; } };
async function mapleEventsRaw(env) {
  const db = env.DB;
  if (!db) throw new HttpError(500, 'NO_DB', '데이터베이스가 없어요');
  if (!nxCacheReady) { await db.prepare('CREATE TABLE IF NOT EXISTS nx_cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL)').run(); nxCacheReady = true; }
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare('SELECT v, at FROM nx_cache WHERE k = ?1').bind('notice-event').first();
  let old = null; if (row) { try { old = JSON.parse(row.v); } catch { old = null; } }
  if (old && row.at <= now + 60 && now - row.at < (evSunWait(now, old) ? EV_SUN_SEC : EV_SEC)) return { at: row.at, events: old }; // 시각이 미래로 적힌 기억(시험용 넣은 값 등)은 지난 걸로 봄
  try {
    if (!env.NEXON_API_KEY) throw new Error('NO_KEY');
    const site = parseInt(env.RATE_SITE_DAY, 10); // 사이트 전체 하루 한도를 넣었으면 같이 셈 (하루 8번쯤)
    if (site > 0) { await ensureRateSchema(db); await hit(db, 'site', 86400, site, '오늘 사이트 전체 조회 한도를 다 썼어요'); }
    const res = await fetch(NEXON + 'notice-event', { headers: { 'x-nxopen-api-key': env.NEXON_API_KEY }, signal: AbortSignal.timeout(10000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(body.event_notice)) throw new Error('NEXON');
    const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
    const list = body.event_notice.slice(0, 30).map(e => ({ t: cut(e.title, 120), u: evUrl(e.url), d: cut(e.date, 25), s: cut(e.date_event_start, 25), e: cut(e.date_event_end, 25) }));
    await db.prepare('INSERT INTO nx_cache (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, at = ?3').bind('notice-event', JSON.stringify(list), now).run();
    return { at: now, events: list };
  } catch (e) {
    // 12.13: 넥슨 API가 안 되면(키 없음 = 로컬 개발 · 한도 · 점검) 홈페이지 이벤트 목록(/News/Event)으로 대신 — 제목·기간·그림이 다 있음
    if (!(e instanceof HttpError && e.status === 429)) {
      const page = await eventsFromPage().catch(() => null);
      if (page) { await db.prepare('INSERT INTO nx_cache (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, at = ?3').bind('notice-event', JSON.stringify(page), now).run(); return { at: now, events: page, src: 'page' }; }
    }
    if (old) return { at: row.at, events: old, stale: true };
    throw e instanceof HttpError ? e : new HttpError(502, 'EVENTS', '이벤트 일정을 불러오지 못했어요');
  }
}
// 홈페이지 이벤트 목록 → API와 같은 모양 {t,u,d,s,e,th} (기간 글 「2026.12.13 (일) ~ 2026.12.13 (일) 오후 11시59분」 · 시작 시각은 안 적혀 있어 00:00으로)
function parseEventList(html) {
  const out = [], re = /<a href="\/News\/Event\/(\d+)"><img src="([^"]+)"[^>]*><\/a>\s*<dl>\s*<dt><a href="\/News\/Event\/\d+">([^<]*)<\/a><\/dt>\s*<dd><a[^>]*>([^<]*)<\/a><\/dd>/g;
  const dt = (s, end) => { const m = /(\d{4})\.(\d{2})\.(\d{2})/.exec(s || ''); if (!m) return ''; let h = end ? 23 : 0, mi = end ? 59 : 0;
    const t = /(오전|오후)\s*(\d{1,2})시(?:\s*(\d{1,2})분)?/.exec(s || ''); if (t) { h = (+t[2] % 12) + (t[1] === '오후' ? 12 : 0); mi = t[3] ? +t[3] : 0; }
    return `${m[1]}-${m[2]}-${m[3]}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}+09:00`; };
  const un = s => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  let m; while ((m = re.exec(html)) && out.length < 30) {
    const [a, b] = un(m[4]).split('~'), s = dt(a, false), e = dt(b || a, true); if (!s || !e) continue;
    out.push({ t: un(m[3]).slice(0, 120), u: evUrl('https://maplestory.nexon.com/News/Event/' + m[1]), d: s, s, e, th: evUrl(un(m[2])) });
  }
  return out;
}
async function eventsFromPage() {
  const res = await fetch(EV_PAGE, { headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'ko-KR,ko;q=0.9' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const list = parseEventList((await res.text()).slice(0, 1000000));
  return list.length >= 2 ? list : null; // 홈페이지 모양이 바뀌어 거의 못 읽으면 안 씀
}
// 이벤트 그림 (12.06 · 넥슨 API엔 그림이 없음): 넥슨 홈페이지 이벤트 목록(/News/Event · robots.txt가 안 막음)을 읽어 그림 주소만 뽑아 붙임
//  · 평소 3시간에 한 번 · 6시간 안에 새로 올라온 이벤트인데 그림이 없으면 10분 뒤 다시(금요일 10시 썬데이 공지 등) · 못 읽었으면 30분 뒤 다시
//  · 홈페이지 모양이 바뀌어 못 읽으면 지난 그림을 그대로 쓰고, 그것도 없으면 그림 없이(화면은 기본 무늬) — 이벤트 목록 자체는 안 막힘
const EV_PAGE = 'https://maplestory.nexon.com/News/Event';
const EVTH_SEC = 3 * 3600, EVTH_NEW = 600, EVTH_RETRY = 1800;
const evKey = t => String(t || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
function parseEventThumbs(html) {
  const out = {}, re = /<a href="\/News\/Event\/(\d+)"><img src="([^"]+)"[^>]*><\/a>\s*<dl>\s*<dt><a href="\/News\/Event\/\d+">([^<]*)<\/a>/g;
  let m; while ((m = re.exec(html))) { const th = evUrl(m[2].replace(/&amp;/g, '&')); if (!th) continue; out['n' + m[1]] = th; const k = evKey(m[3]); if (k) out['t' + k] = th; }
  return out;
}
const evThumbOf = (e, m) => { const n = /\/News\/Event\/(?:Ongoing\/)?(\d+)/i.exec(e.u || ''); return (n && m['n' + n[1]]) || m['t' + evKey(e.t)] || ''; };
async function eventThumbs(db, now, list) {
  const row = await db.prepare('SELECT v, at FROM nx_cache WHERE k = ?1').bind('event-thumbs').first();
  let old = null; if (row) { try { old = JSON.parse(row.v); } catch { old = null; } }
  const map = (old && old.m) || {};
  const fresh = (list || []).some(e => !e.th && !evThumbOf(e, map) && now - Date.parse(e.d || '') / 1000 < 6 * 3600);
  if (old && now - row.at < (old.f ? EVTH_RETRY : fresh ? EVTH_NEW : EVTH_SEC)) return map;
  let got = null;
  try {
    const res = await fetch(EV_PAGE, { headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'ko-KR,ko;q=0.9' }, signal: AbortSignal.timeout(8000) });
    if (res.ok) { got = parseEventThumbs((await res.text()).slice(0, 1000000)); if (Object.keys(got).length < 2) got = null; }
  } catch { got = null; }
  await db.prepare('INSERT INTO nx_cache (k, v, at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, at = ?3').bind('event-thumbs', JSON.stringify(got ? { m: got } : { m: map, f: 1 }), now).run();
  return got || map;
}
async function mapleEvents(env) {
  const r = await mapleEventsRaw(env);
  try { const m = await eventThumbs(env.DB, Math.floor(Date.now() / 1000), r.events); r.events = (r.events || []).map(e => { if (e.th) return e; const th = evThumbOf(e, m); return th ? { ...e, th } : e; }); }
  catch { /* 그림은 없어도 됨 */ }
  return r;
}
// 넥슨을 실제로 부를 때만 세는 한도: 계정 1분·하루, 사이트 전체 하루 (캐시에서 돌려준 응답은 안 셈)
async function chargeNexon(env, me) {
  const lim = (k, d) => { const n = parseInt(env[k], 10); return n > 0 ? n : d; };
  await hit(env.DB, 'u:' + me.id, 60, lim('RATE_USER_MIN', 60), '조회를 너무 자주 했어요');
  await hit(env.DB, 'ud:' + me.id, 86400, lim('RATE_USER_DAY', 3000), '오늘 조회 횟수를 다 썼어요');
  // 사이트 전체 하루 한도 (넣었을 때만): 넥슨 개발 키(하루 1,000건) 동안 한 사람이 다 써 버리는 걸 막음 (V3)
  const site = parseInt(env.RATE_SITE_DAY, 10);
  if (site > 0) await hit(env.DB, 'site', 86400, site, '오늘 사이트 전체 조회 한도를 다 썼어요');
}
// 고정 시간 칸(초)마다 횟수 세기. 넘으면 429 + 몇 초 뒤 다시
async function hit(db, key, sec, max, msg, code, bare) { // code: 오류 이름(기본 RATE) · bare: 'N시간 뒤에' 안 붙임. 돌려주는 값 = 이번까지 센 횟수
  // 하루 칸은 한국 시간 자정에 바뀜 (예전엔 UTC 자정 = 오전 9시) (V11)
  const off = sec >= 86400 ? 9 * 3600 : 0;
  const now = Math.floor(Date.now() / 1000), win = Math.floor((now + off) / sec), k = `${key}:${sec}:${win}`, reset = (win + 1) * sec - off;
  // 이미 한도를 넘은 칸이면 DB에 쓰지 않고 바로 거절 (무료 쓰기 한도 아끼기, V7)
  const cur = await db.prepare('SELECT n FROM api_rate WHERE k = ?1').bind(k).first();
  const tooMany = () => { const wait = reset - now, e = new HttpError(429, code || 'RATE', bare ? msg : `${msg}. ${wait >= 3600 ? Math.ceil(wait / 3600) + '시간' : wait >= 60 ? Math.ceil(wait / 60) + '분' : wait + '초'} 뒤에 다시 시도해 주세요`); e.retry = wait; return e; };
  if (cur && cur.n >= max) throw tooMany();
  const row = await db.prepare('INSERT INTO api_rate (k, n, reset) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n').bind(k, reset).first();
  if (Math.random() < 0.02) await db.prepare('DELETE FROM api_rate WHERE reset < ?1').bind(now).run(); // 지난 칸 가끔 청소
  if (row && row.n > max) throw tooMany();
  return row ? row.n : 1;
}
let rateSchemaReady = false;
async function ensureRateSchema(db) {
  if (rateSchemaReady) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS api_rate (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL)').run();
  rateSchemaReady = true;
}

// ── 물욕 시세 ──
// 시세는 억 메소 단위 숫자. 날짜는 'YYYY.MM.DD' (사이트와 같은 모양)
const PRICE_MAX_ITEMS = 300, FAIL_LIMIT = 5, FAIL_LOCK_MIN = 15;
async function lootPrices(req, env, url, cors) {
  const p = url.pathname, m = req.method;
  if (!env.DB) throw new HttpError(503, 'NO_DB', '데이터베이스가 아직 설정되지 않았어요');
  await ensurePriceSchema(env.DB);

  // 안전장치: 공개 조회를 한 접속 주소에서 비정상적으로 많이 부르면 잠깐 막음 (정상 사용은 1분에 1~2번)
  if (m === 'GET' && (p === '/api/loot-ver' || p === '/api/loot-prices')) guardLoot(req, env, p === '/api/loot-ver' ? 'v' : 'f');
  // 열어 둔 사이트가 1분마다 묻는 '바뀌었나?' — 한 줄만 읽음. 같은 서버(isolate) 안에선 10초 동안 기억
  if (p === '/api/loot-ver' && m === 'GET') {
    if (!VER_MEMO || Date.now() - VER_MEMO.at > VER_MEMO_MS) VER_MEMO = { at: Date.now(), ver: await lootVer(env.DB) };
    return json({ ver: VER_MEMO.ver }, 200, { ...cors, ...noStore() });
  }
  if (p === '/api/loot-prices' && m === 'GET') {
    // 새로고침을 연달아 해도 데이터베이스는 30초에 한 번만 읽음 (같은 서버 안에서 응답을 기억). 관리 화면에서 저장하면 바로 잊음
    if (!LOOT_MEMO || Date.now() - LOOT_MEMO.at >= LOOT_MEMO_MS) LOOT_MEMO = { at: Date.now(), body: await withAuto(env.DB, await lootBody(env.DB)) };
    return json(LOOT_MEMO.body, 200, { ...cors, 'cache-control': 'public, max-age=60' });
  }
  if (m !== 'POST') throw new HttpError(405, 'METHOD', 'POST 요청만 받아요');
  if (!env.ADMIN_PASSWORD) throw new HttpError(503, 'ADMIN_OFF', '관리 비밀번호가 아직 설정되지 않았어요');
  // 다른 사이트 페이지에서 몰래 보내는 요청 막기 (Origin이 붙어 오면 같은 주소여야 함)
  const origin = req.headers.get('Origin');
  if (origin && origin !== url.origin) throw new HttpError(403, 'ORIGIN', '다른 사이트에서는 요청할 수 없어요');

  const body = await readJson(req, p === '/api/admin/conf' ? 160 * 1024 : 64 * 1024); // 결정 가격표는 표가 쌓이면 커져서 넉넉히 (안에서 다시 12만 자로 막음)
  if (p === '/api/admin/logout') return json({ ok: true }, 200, { ...noStore(), 'set-cookie': adminCookie('', 0) });
  const viaCookie = await adminCookieOk(req, env);
  if (!viaCookie && !body.password) throw new HttpError(401, 'LOGIN', '다시 로그인해 주세요 (관리 쿠키가 없거나 30분이 지났어요)'); // 틀린 횟수에 안 셈
  if (!viaCookie) await checkAdmin(req, env, typeof body.password === 'string' ? body.password : '');
  // 비밀번호로 들어오면 30분짜리 관리 쿠키를 줌 (비밀번호는 브라우저에 남기지 않음)
  const keep = viaCookie ? {} : { 'set-cookie': adminCookie(await adminToken(env, Date.now() + ADMIN_COOKIE_MIN * 60000), ADMIN_COOKIE_MIN * 60) };

  if (p === '/api/admin/login') return json({ ok: true, min: ADMIN_COOKIE_MIN }, 200, { ...noStore(), ...keep });
  if (p === '/api/admin/beta') { // 베타 열기: 이 기기에 30일짜리 베타 쿠키 (관리 쿠키를 새로 줄 때는 둘 다)
    const h = new Headers({ 'content-type': 'application/json; charset=utf-8', ...noStore() });
    if (keep['set-cookie']) h.append('set-cookie', keep['set-cookie']);
    h.append('set-cookie', betaCookie(await betaToken(env, Date.now() + BETA_DAYS * 864e5), BETA_DAYS * 86400));
    return new Response(JSON.stringify({ ok: true, days: BETA_DAYS }), { status: 200, headers: h });
  }
  if (p === '/api/admin/state') return json(await withAuto(env.DB, await lootBody(env.DB), { merge: false }), 200, { ...noStore(), ...keep }); // 관리 화면: 기억해 둔 값 말고 바로 지금 값
  if (p === '/api/admin/conf') { // { k, v } 사이트 설정 하나 저장 · v가 null이면 지워서 기본값으로
    const k = String(body.k || '');
    if (!CONF_KEYS.includes(k)) throw new HttpError(400, 'CONF', '없는 설정이에요');
    if (body.v === null) { await env.DB.prepare('DELETE FROM site_conf WHERE k = ?1').bind(k).run(); await bumpVer(env.DB); return json({ ok: true, k, reset: true }, 200, { ...noStore(), ...keep }); }
    const v = k === 'tiers' ? confTiers(body.v) : k === 'crystal' ? confCrystal(body.v) : k === 'marks' ? confMarks(body.v) : k === 'presets' ? confPresets(body.v) : k === 'ad' ? confAd(body.v) : k === 'lootAdd' ? confLootAdd(body.v) : confLootOn(body.v);
    await env.DB.prepare('INSERT INTO site_conf (k, v, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, updated_at = ?3')
      .bind(k, JSON.stringify(v), new Date().toISOString()).run();
    await bumpVer(env.DB);
    return json({ ok: true, k, v }, 200, { ...noStore(), ...keep });
  }
  if (p === '/api/admin/stats') return json(await statAdmin(env.DB, body), 200, { ...noStore(), ...keep });
  if (p === '/api/admin/shares') return json(await shareAdminList(env.DB), 200, { ...noStore(), ...keep });
  if (p === '/api/admin/board') return json(await boardAdmin(env.DB, body), 200, { ...noStore(), ...keep }); // 건의함 처리 { act: list·hide·show·del·status·mute·mode·role·reply·edit }
  if (p === '/api/admin/share-del') {
    const id = String(body.id || '');
    if (!SHARE_ID.test(id)) throw new HttpError(400, 'ID', '링크 주소가 이상해요');
    await ensureShareSchema(env.DB);
    const r = await env.DB.prepare('DELETE FROM share_links WHERE id = ?1').bind(id).run();
    return json({ ok: true, deleted: !!(r.meta && r.meta.changes) }, 200, { ...noStore(), ...keep });
  }
  if (p === '/api/admin/share-mode') {
    const mode = String(body.mode || '');
    if (!SHARE_MODES.includes(mode)) throw new HttpError(400, 'MODE', '없는 설정이에요');
    await env.DB.prepare("INSERT INTO site_conf (k, v, updated_at) VALUES ('share', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, updated_at = ?2").bind(mode, new Date().toISOString()).run();
    SHARE_MODE_MEMO = null;
    return json({ ok: true, mode }, 200, { ...noStore(), ...keep });
  }
  const d = String(body.d || '');
  if (!validDay(d)) throw new HttpError(400, 'DATE', '날짜는 2026.10.03 모양으로 적어 주세요');

  if (p === '/api/admin/price-day') { // 그날 고친 값 몇 개만 (12.19) — 빈 값(null)은 그날 고친 값을 지움 → 다시 핑크빈 시세
    if (d === ALL_DAY) throw new HttpError(400, 'DATE', '바탕 시세는 /api/admin/prices로 저장해요');
    if (d > kstDay(0)) throw new HttpError(400, 'DATE', '오늘 뒤 날짜는 고칠 수 없어요');
    const src = body.p && typeof body.p === 'object' && !Array.isArray(body.p) ? body.p : null;
    const ent = src ? Object.entries(src) : [];
    if (!ent.length) throw new HttpError(400, 'PRICES', '고칠 시세가 없어요');
    if (ent.length > PRICE_MAX_ITEMS) throw new HttpError(400, 'TOO_MANY', '템이 너무 많아요');
    const now = new Date().toISOString(), qs = [];
    for (const [item, v] of ent) {
      const name = String(item).replace(/\s+/g, ' ').trim();
      if (!name || name.length > 60) throw new HttpError(400, 'ITEM', '템 이름이 이상해요: ' + name.slice(0, 20));
      qs.push(env.DB.prepare('DELETE FROM loot_prices WHERE d = ?1 AND item = ?2').bind(d, name));
      if (v === null || v === '') continue;
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new HttpError(400, 'PRICE', `${name} 시세가 숫자가 아니에요 (억 단위 숫자)`);
      if (n < 0) throw new HttpError(400, 'PRICE', `${name} 시세가 0보다 작아요`);
      if (n > 100000) throw new HttpError(400, 'PRICE', `${name} 시세가 너무 커요 (억 단위, 10만 억까지)`);
      qs.push(env.DB.prepare('INSERT INTO loot_prices (d, item, price, updated_at) VALUES (?1, ?2, ?3, ?4)').bind(d, name, Math.round(n * 1000) / 1000, now));
    }
    await env.DB.batch(qs);
    await bumpVer(env.DB);
    return json({ ok: true, d, count: ent.length }, 200, { ...noStore(), ...keep });
  }
  if (p === '/api/admin/prices') {
    const src = body.p && typeof body.p === 'object' && !Array.isArray(body.p) ? body.p : null;
    if (!src) throw new HttpError(400, 'PRICES', '저장할 시세가 없어요');
    const rows = [], seen = new Set();
    for (const [item, v] of Object.entries(src)) {
      const name = String(item).replace(/\s+/g, ' ').trim(); // 공백만 다른 같은 이름은 하나로 (V5)
      if (!name || name.length > 60) throw new HttpError(400, 'ITEM', '템 이름이 이상해요: ' + name.slice(0, 20));
      if (v === null || v === '') continue; // 빈 칸은 저장 안 함
      // 숫자만 받기: 0x10·true·공백 같은 건 거절 (V6)
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new HttpError(400, 'PRICE', `${name} 시세가 숫자가 아니에요 (억 단위 숫자)`);
      if (n < 0) throw new HttpError(400, 'PRICE', `${name} 시세가 0보다 작아요`);
      if (n > 100000) throw new HttpError(400, 'PRICE', `${name} 시세가 너무 커요 (억 단위, 10만 억까지)`);
      if (seen.has(name)) throw new HttpError(400, 'ITEM', `${name}이(가) 두 번 들어 있어요`);
      seen.add(name); rows.push([name, Math.round(n * 1000) / 1000]);
    }
    if (!rows.length) throw new HttpError(400, 'EMPTY', '저장할 시세가 없어요. 모두 지우려면 "저장한 값 지우기"를 써 주세요'); // 빈 목록으로 통째로 지워지는 것 막기 (V6)
    if (rows.length > PRICE_MAX_ITEMS) throw new HttpError(400, 'TOO_MANY', '템이 너무 많아요');
    const now = new Date().toISOString();
    await env.DB.batch([
      // 그 날짜 줄만 바꿈 — 바탕 시세(2000.01.01)를 저장해도 그날 고친 값(날짜 줄)은 그대로 (12.19 · 예전엔 날짜 줄도 같이 지웠음)
      env.DB.prepare('DELETE FROM loot_prices WHERE d = ?1').bind(d),
      ...rows.map(([name, n]) => env.DB.prepare('INSERT INTO loot_prices (d, item, price, updated_at) VALUES (?1, ?2, ?3, ?4)').bind(d, name, n, now)),
    ]);
    await bumpVer(env.DB);
    return json({ ok: true, d, count: rows.length }, 200, { ...noStore(), ...keep });
  }
  if (p === '/api/admin/delete') {
    await env.DB.prepare('DELETE FROM loot_prices WHERE d = ?1').bind(d).run(); // 바탕 시세를 지워도 그날 고친 값은 그대로 (12.19)
    await bumpVer(env.DB);
    return json({ ok: true, d }, 200, { ...noStore(), ...keep });
  }
  throw new HttpError(404, 'NOT_FOUND', '없는 주소예요');
}

// 시세 + 사이트 설정 + 판 번호 한 벌 (공개 조회와 관리 화면이 같이 씀)
async function lootBody(db) {
  const { results } = await db.prepare('SELECT d, item, price FROM loot_prices ORDER BY d, item').all();
  const by = new Map();
  for (const r of results || []) { if (!by.has(r.d)) by.set(r.d, {}); by.get(r.d)[r.item] = r.price; }
  // 관리 화면에서 정한 사이트 설정 (기본 물욕템·등급 기준). 없으면 빈 칸 → 사이트는 페이지 안 기본값
  const conf = {}; let ver = '0';
  const cr = await db.prepare('SELECT k, v FROM site_conf').all();
  for (const r of cr.results || []) {
    if (r.k === 'ver') ver = r.v;
    else if (CONF_KEYS.includes(r.k)) { try { conf[r.k] = JSON.parse(r.v); } catch (e) { /* 깨진 값은 무시 */ } }
  }
  const body = { hist: [...by].map(([d, pr]) => ({ d, p: pr })), conf, ver };
  return body;
}
// 공개 조회 안전장치 — 데이터베이스에 안 쓰고 서버 메모리에서만 셈 (무료 쓰기 한도를 안 씀)
//  접속 주소(IPv6는 /64 묶음)마다 1분에 전체 조회 RATE_LOOT_MIN번(기본 60), 판 번호 RATE_LOOT_VER_MIN번(기본 120)
//  PC방처럼 한 주소를 여럿이 써도 넉넉한 수. 넘으면 그 1분이 끝날 때까지 429
//  ※ Cloudflare는 서버를 여러 개 띄울 수 있어서 정확한 수는 아니고 '과한 것만 막는' 정도
const LOOT_HITS = new Map();
function guardLoot(req, env, kind) {
  const raw = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ip = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') + '::/64' : raw;
  const lim = parseInt(env[kind === 'v' ? 'RATE_LOOT_VER_MIN' : 'RATE_LOOT_MIN'], 10) || (kind === 'v' ? 120 : 60);
  const now = Date.now(), win = Math.floor(now / 60000), k = kind + ':' + ip;
  if (LOOT_HITS.size > 5000) for (const [kk, v] of LOOT_HITS) if (v.win !== win) LOOT_HITS.delete(kk); // 지난 칸 정리
  let h = LOOT_HITS.get(k);
  if (!h || h.win !== win) { h = { win, n: 0 }; LOOT_HITS.set(k, h); }
  if (++h.n > lim) {
    const wait = Math.max(1, Math.ceil(((win + 1) * 60000 - now) / 1000));
    const e = new HttpError(429, 'RATE', `요청이 너무 많아요. ${wait}초 뒤에 다시 시도해 주세요`); e.retry = wait; throw e;
  }
}

// 시세·설정 판 번호 (site_conf의 'ver'): 관리 화면에서 저장할 때마다 바뀜 → 열어 둔 사이트가 1분마다 비교해서 바뀌었을 때만 다시 받음
let LOOT_MEMO = null, VER_MEMO = null;
const LOOT_MEMO_MS = 30000, VER_MEMO_MS = 10000;
async function lootVer(db) { const r = await db.prepare("SELECT v FROM site_conf WHERE k = 'ver'").first(); return r ? String(r.v) : '0'; }
async function bumpVer(db) {
  await db.prepare("INSERT INTO site_conf (k, v, updated_at) VALUES ('ver', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, updated_at = ?2")
    .bind(String(Date.now()), new Date().toISOString()).run();
  LOOT_MEMO = null; VER_MEMO = null;
}

// 사이트 설정 (관리 화면)
//   tiers  : 물욕 등급 기준 { black, red, dia, gold, silver, bronze } 억 이상 — 위 등급일수록 커야 함
//   lootOn : 보스·난이도마다 물욕 기록 창에 기본으로 켜 둘 템 { '보스이름|난이도': [템이름…] } — 적은 칸만 바뀌고 나머지는 페이지 기본값
// 피드 광고 자리 (12.13): 글은 짧게 자르고, 그림·링크는 https 주소만
function confAd(v) {
  const bad = m => new HttpError(400, 'AD', m);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('광고 설정이 이상해요');
  const txt = (s, n) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '').slice(0, n);
  const url = s => { if (!s) return ''; try { const u = new URL(String(s)); return u.protocol === 'https:' && String(s).length <= 500 ? u.toString() : ''; } catch { return ''; } };
  const out = { on: !!v.on, pin: !!v.pin, label: txt(v.label, 20), title: txt(v.title, 40), sub: txt(v.sub, 70), img: url(v.img), url: url(v.url), until: /^\d{4}\.\d\d\.\d\d$/.test(String(v.until || '')) ? String(v.until) : '' };
  if (out.on && !out.title) throw bad('광고 제목을 적어 주세요');
  if (v.url && !out.url) throw bad('링크는 https:// 주소만 돼요');
  if (v.img && !out.img) throw bad('그림은 https:// 주소만 돼요');
  return out;
}
const CONF_KEYS = ['tiers', 'lootOn', 'lootAdd', 'crystal', 'marks', 'presets', 'ad'], TIER_KEYS = ['black', 'red', 'dia', 'gold', 'silver', 'bronze'];
function confTiers(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'TIERS', '등급 기준이 이상해요');
  const out = {}; let prev = Infinity;
  for (const t of TIER_KEYS) {
    const n = typeof v[t] === 'number' ? v[t] : typeof v[t] === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v[t]) ? Number(v[t]) : NaN;
    if (!Number.isFinite(n) || n <= 0 || n > 100000) throw new HttpError(400, 'TIERS', `${t} 기준은 0보다 크고 10만 이하인 숫자로 적어 주세요 (억 단위)`);
    if (n >= prev) throw new HttpError(400, 'TIERS', '위 등급일수록 기준 금액이 커야 해요');
    out[t] = prev = Math.round(n * 1000) / 1000;
  }
  return out;
}
// 결정 가격표 { tables:[{ from:{D,W,M}, price:{보스:{난이도:메소|null}} }], open:{'보스' 또는 '보스|난이도': 날짜}, notice:{id,text} }
//  가격표는 적용일(일간·주간 W 기준) 순서대로, 메소는 0 ~ 1000억 정수 또는 null(가격 미정)
const DIFFS = ['easy', 'normal', 'hard', 'chaos', 'extreme'];
function confCrystal(v) {
  const bad = m => new HttpError(400, 'CRYSTAL', m);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('결정 가격 설정이 이상해요');
  if (JSON.stringify(v).length > 120000) throw bad('결정 가격 설정이 너무 커요');
  const day = d => typeof d === 'string' && d !== ALL_DAY && validDay(d);
  if (!Array.isArray(v.tables) || !v.tables.length || v.tables.length > 60) throw bad('가격표가 없거나 너무 많아요');
  const tables = []; let prev = null;
  for (const [i, t] of v.tables.entries()) {
    const f = t && t.from;
    if (!f || !day(f.D) || !day(f.W) || !day(f.M)) throw bad(`${i + 1}번째 가격표의 적용일이 이상해요 (2026.10.22 모양)`);
    if (prev && !(f.W > prev.W && f.D > prev.D && f.M >= prev.M)) throw bad(`${i + 1}번째 가격표의 적용일은 앞 가격표보다 뒤여야 해요`);
    if (!t.price || typeof t.price !== 'object' || Array.isArray(t.price)) throw bad(`${i + 1}번째 가격표에 가격이 없어요`);
    const price = {}, ids = Object.keys(t.price);
    if (ids.length > 120) throw bad('보스가 너무 많아요');
    for (const id of ids) {
      if (!/^[a-z0-9]{1,24}$/.test(id)) throw bad('보스 이름이 이상해요: ' + String(id).slice(0, 24));
      const row = t.price[id]; if (!row || typeof row !== 'object' || Array.isArray(row)) throw bad('가격이 이상해요: ' + id);
      price[id] = {};
      for (const [d, x] of Object.entries(row)) {
        if (!DIFFS.includes(d)) throw bad(`난이도가 이상해요: ${id} ${String(d).slice(0, 12)}`);
        if (x !== null && !(Number.isInteger(x) && x >= 0 && x <= 1e11)) throw bad(`가격은 0 ~ 1000억 사이 정수(메소)로 적어 주세요: ${id} ${d}`);
        price[id][d] = x;
      }
    }
    tables.push({ from: { D: f.D, W: f.W, M: f.M }, price }); prev = f;
  }
  const open = {};
  if (v.open != null) {
    if (typeof v.open !== 'object' || Array.isArray(v.open) || Object.keys(v.open).length > 120) throw bad('출시일 설정이 이상해요');
    for (const [k, d] of Object.entries(v.open)) {
      if (!/^[a-z0-9]{1,24}(\|(easy|normal|hard|chaos|extreme))?$/.test(k) || !day(d)) throw bad('출시일이 이상해요: ' + String(k).slice(0, 30));
      open[k] = d;
    }
  }
  let notice = null;
  if (v.notice != null) {
    const n = v.notice;
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !/^[\w.-]{1,40}$/.test(n.id) || typeof n.text !== 'string') throw bad('안내 문구가 이상해요');
    const text = n.text.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 300) throw bad('안내 문구는 1 ~ 300자로 적어 주세요');
    notice = { id: n.id, text };
  }
  return notice ? { tables, open, notice } : { tables, open };
}
// 그래프 점선 { auto:{'2026.09.17':{t:'이름', off:true}}, add:[{d:'2026.08.20', t:'벨로나 출시'}] } — 이름은 1~10자
// 추천 프리셋 (관리 화면에서 고침): {list:[{id,name,desc,slots:'보스:난이도[*인원] …',icon?,hide?}]} — 사이트는 이 목록으로 기본 추천 프리셋을 바꿔 보여 줌
function confPresets(v) {
  const bad = m => new HttpError(400, 'PRESETS', m);
  if (!v || typeof v !== 'object' || !Array.isArray(v.list) || v.list.length > 40) throw bad('프리셋 목록이 이상해요');
  const ids = new Set(), TOK = /^[a-z0-9_]{1,24}:[enhcx](\*[1-6])?$/;
  const list = v.list.map((p, i) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw bad(`${i + 1}번째 프리셋이 이상해요`);
    const id = String(p.id || ''); if (!/^[a-z0-9_-]{1,24}$/i.test(id) || ids.has(id)) throw bad(`${i + 1}번째 프리셋 id가 이상해요`); ids.add(id);
    const name = typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 24) throw bad(`${i + 1}번째 프리셋 이름은 1 ~ 24자로 적어 주세요`);
    const desc = typeof p.desc === 'string' ? p.desc.replace(/\s+/g, ' ').trim() : '';
    if (desc.length > 120) throw bad(`'${name}' 설명이 너무 길어요 (120자까지)`);
    const toks = typeof p.slots === 'string' ? p.slots.trim().split(/\s+/).filter(Boolean) : [];
    if (!toks.length || toks.length > 14 || toks.some(t => !TOK.test(t))) throw bad(`'${name}' 보스 목록이 이상해요`);
    const boss = toks.map(t => t.split(':')[0]); if (new Set(boss).size !== boss.length) throw bad(`'${name}'에 같은 보스가 두 번 있어요`);
    const o = { id, name, desc, slots: toks.join(' ') };
    if (p.icon != null && p.icon !== '') { if (typeof p.icon !== 'string' || !boss.includes(p.icon)) throw bad(`'${name}' 대표 그림은 목록에 있는 보스여야 해요`); o.icon = p.icon; }
    if (p.hide === true) o.hide = true;
    if (p.hx != null && p.hx !== '') { const n = Math.round(+p.hx); if (!(n >= 0 && n <= 300000)) throw bad(`'${name}' 추천 헥환은 0 ~ 30만 사이로 적어 주세요`); o.hx = n; } // 12.14 이 헥환부터 「전투력에 맞게 고르기」가 이 프리셋을 추천
    return o;
  });
  return { list };
}
function confMarks(v) {
  const bad = m => new HttpError(400, 'MARKS', m);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('점선 설정이 이상해요');
  const day = d => typeof d === 'string' && d !== ALL_DAY && validDay(d);
  const txt = (t, opt) => { if (t == null && opt) return ''; if (typeof t !== 'string') throw bad('점선 이름이 이상해요'); const x = t.replace(/\s+/g, ' ').trim(); if ((!x && !opt) || x.length > 10) throw bad('점선 이름은 1 ~ 10자로 적어 주세요'); return x; };
  const auto = {}, add = [];
  if (v.auto != null) {
    if (typeof v.auto !== 'object' || Array.isArray(v.auto) || Object.keys(v.auto).length > 60) throw bad('점선 설정이 이상해요');
    for (const [d, o] of Object.entries(v.auto)) {
      if (!day(d) || !o || typeof o !== 'object' || Array.isArray(o)) throw bad('점선 날짜가 이상해요: ' + String(d).slice(0, 12));
      const t = txt(o.t, true), off = o.off === true;
      if (t || off) auto[d] = off ? (t ? { t, off } : { off }) : { t };
    }
  }
  if (v.add != null) {
    if (!Array.isArray(v.add) || v.add.length > 30) throw bad('직접 넣은 점선이 너무 많아요 (30개까지)');
    const seen = new Set();
    for (const o of v.add) {
      if (!o || typeof o !== 'object' || !day(o.d)) throw bad('점선 날짜는 2026.10.22 모양으로 적어 주세요');
      if (seen.has(o.d)) throw bad(`${o.d} 점선이 두 번 들어 있어요`); seen.add(o.d);
      add.push({ d: o.d, t: txt(o.t, false) });
    }
    add.sort((a, b) => (a.d < b.d ? -1 : 1));
  }
  return { auto, add };
}
// 12.17: 관리 화면에서 보스·난이도마다 템 추가 (새 보스·새 템을 코드 없이 — 예: 힐데 익스트림 프리아로이드). 아이콘은 작은 그림만
const LOOT_ICON_RE = /^data:image\/(png|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
function confLootAdd(v) {
  const bad = m => new HttpError(400, 'LOOT_ADD', m);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('추가한 템 설정이 이상해요');
  const cells = Object.entries(v); if (cells.length > 300) throw bad('칸이 너무 많아요');
  const out = {}; let size = 0;
  for (const [k, list] of cells) {
    const key = String(k).trim();
    if (!/^[^|]{1,40}\|(easy|normal|hard|chaos|extreme)$/.test(key) || !Array.isArray(list) || list.length > 20) throw bad('추가한 템 설정이 이상해요: ' + key.slice(0, 20));
    const items = [];
    for (const x of list) {
      if (!Array.isArray(x)) throw bad('추가한 템 모양이 이상해요');
      const n = String(x[0] == null ? '' : x[0]).replace(/\s+/g, ' ').trim(), ic = typeof x[1] === 'string' ? x[1] : '';
      if (!n || n.length > 60) throw bad('템 이름은 60자까지예요');
      if (ic && (ic.length > 20000 || !LOOT_ICON_RE.test(ic))) throw bad(n.slice(0, 20) + ' 아이콘은 작은 PNG·WEBP·GIF만 돼요');
      if (!items.some(y => y[0] === n)) items.push(ic ? [n, ic] : [n]);
      size += n.length + ic.length;
    }
    if (items.length) out[key] = items;
  }
  if (size > 400000) throw bad('추가한 템 아이콘이 너무 많아요');
  return out;
}
function confLootOn(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'LOOT_ON', '기본 물욕템 설정이 이상해요');
  const out = {}, bosses = Object.entries(v);
  if (bosses.length > 200) throw new HttpError(400, 'LOOT_ON', '보스가 너무 많아요');
  for (const [b, list] of bosses) {
    const name = String(b).trim();
    if (!name || name.length > 40 || !Array.isArray(list) || list.length > 80) throw new HttpError(400, 'LOOT_ON', '기본 물욕템 설정이 이상해요: ' + name.slice(0, 20));
    const items = [...new Set(list.map(x => String(x).replace(/\s+/g, ' ').trim()))];
    if (items.some(x => !x || x.length > 60)) throw new HttpError(400, 'LOOT_ON', '템 이름이 이상해요 (' + name.slice(0, 20) + ')');
    out[name] = items;
  }
  return out;
}

// 날짜 칸: 관리 화면의 '한 벌 시세'(2000.01.01) 또는 실제 있는 날짜만 (2026.02.31 같은 건 거절, V6)
const ALL_DAY = '2000.01.01'; // 관리 화면이 저장하는 '모든 날짜에 쓰는 한 벌 시세' 칸
function validDay(d) {
  if (d === ALL_DAY) return true;
  const m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(d); if (!m) return false;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
}
// 비밀번호 확인 + 많이 틀리면 잠깐 막기
//  · 비밀번호를 비교하기 전에 시도 횟수부터 올림 → 한꺼번에 여러 개를 보내도 하나씩 셈 (V1)
//  · 주소(IP)마다 15분에 5번, 사이트 전체로 1시간에 30번 넘게 틀리면 막힘 (주소를 바꿔 가며 시도하는 것도 막음)
const FAIL_ALL = 30, FAIL_ALL_MIN = 60;
async function checkAdmin(req, env, password) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown', now = Date.now();
  const bump = (k, min) => env.DB.prepare(
    `INSERT INTO admin_fail (ip, n, until) VALUES (?1, 1, ?2)
     ON CONFLICT(ip) DO UPDATE SET n = CASE WHEN until <= ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until <= ?3 THEN ?2 ELSE until END
     RETURNING n, until`).bind(k, now + min * 60000, now).first();
  if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM admin_fail WHERE until < ?1 AND ip != '*'").bind(now - 864e5).run(); // 하루 지난 실패 기록 정리 (V8)
  const me = await bump(ip, FAIL_LOCK_MIN);
  if (me.n > FAIL_LIMIT) throw new HttpError(429, 'LOCKED', `비밀번호를 여러 번 틀려서 ${Math.ceil((me.until - now) / 60000)}분 동안 막혔어요`);
  const all = await bump('*', FAIL_ALL_MIN);
  if (all.n > FAIL_ALL) throw new HttpError(429, 'LOCKED', `관리 로그인 시도가 너무 많아서 ${Math.ceil((all.until - now) / 60000)}분 동안 막혔어요`);
  const ok = password.length > 0 && password.length <= 200 && (await sha256(password)) === (await sha256(String(env.ADMIN_PASSWORD)));
  if (ok) { // 맞으면 이번 시도는 빼 줌
    await env.DB.batch([env.DB.prepare('DELETE FROM admin_fail WHERE ip = ?1').bind(ip), env.DB.prepare("UPDATE admin_fail SET n = MAX(n - 1, 0) WHERE ip = '*'")]);
    return;
  }
  const left = FAIL_LIMIT - me.n;
  throw new HttpError(401, 'PASSWORD', left <= 0 ? `비밀번호를 ${FAIL_LIMIT}번 틀려서 ${FAIL_LOCK_MIN}분 동안 막혔어요` : `비밀번호가 달라요 (${me.n}/${FAIL_LIMIT})`);
}
// 30분 관리 쿠키: 만료 시각 + 서명(관리 비밀번호로 만든 HMAC). 비밀번호를 바꾸면 예전 쿠키는 저절로 무효 (V9)
const ADMIN_COOKIE = 'mepuri_admin', ADMIN_COOKIE_MIN = 30;
const adminCookie = (v, maxAge) => `${ADMIN_COOKIE}=${v}; Path=/api/admin/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
async function adminSig(env, exp) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('mepuri-admin|' + String(env.ADMIN_PASSWORD)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(String(exp)))));
}
async function adminToken(env, exp) { return exp + '.' + await adminSig(env, exp); }
async function adminCookieOk(req, env) {
  const v = readCookie(req, ADMIN_COOKIE); if (!v) return false;
  const [exp, sig] = v.split('.'); const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now() || e > Date.now() + ADMIN_COOKIE_MIN * 60000 + 60000 || !sig) return false;
  return sig === await adminSig(env, e);
}

// 베타 쿠키: 관리 쿠키와 같은 방식(만료 시각 + 관리 비밀번호로 만든 HMAC)이지만 서명 앞말이 달라서 서로 못 바꿔 씀. 비밀번호를 바꾸면 무효
const BETA_COOKIE = 'mepuri_beta', BETA_DAYS = 30;
const betaCookie = (v, maxAge) => `${BETA_COOKIE}=${v}; Path=/beta; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
async function betaSig(env, exp) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode('mepuri-beta|' + String(env.ADMIN_PASSWORD)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(String(exp)))));
}
async function betaToken(env, exp) { return exp + '.' + await betaSig(env, exp); }
async function betaOk(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const v = readCookie(req, BETA_COOKIE); if (!v) return false;
  const [exp, sig] = v.split('.'); const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now() || e > Date.now() + BETA_DAYS * 864e5 + 60000 || !sig) return false;
  return sig === await betaSig(env, e);
}
async function beta(req, env, url, ctx) {
  if (url.pathname.startsWith('/beta/api/board/')) return boardApi(req, env, ctx, url, await betaOk(req, env)); // 베타 화면의 건의함
  if (url.pathname.startsWith('/beta/api/share/')) return shareApi(req, env, ctx, url, await betaOk(req, env)); // 베타 화면의 공유 링크 (베타 쿠키 확인은 '관리자만' 모드에서)
  if (!(await betaOk(req, env))) return new Response(null, { status: 302, headers: { location: '/', ...noStore() } }); // 관리자 아니면 정식 사이트로
  if (url.pathname !== '/beta/') return new Response(null, { status: 307, headers: { location: '/beta/', ...noStore() } }); // 화면은 /beta/ 하나
  return new Response(BETA_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex, nofollow', ...noStore() } }); // 검색에 안 걸리게 · 늘 새 화면
}

// ── 건의함 (11.22) ──
// 글: 로그인한 사람만 (하루 3개) · 댓글: 누구나 (로그인 20초에 1개 · 비회원 1분에 1개·하루 20개, Turnstile 키가 있으면 확인) · 하트: 로그인한 사람만
// 이름: 메이플 몬스터 + 번호 (계정마다 / 기기마다 늘 같음). 진짜 이름·이메일은 안 보여 줌. 운영자 표시는 서버만 붙임 (site_conf 'boardRoles')
// 금칙어를 쓰면 저장 안 하고 잠깐 쓰기 금지 (10분 → 1시간 → 1일). 신고가 3명 쌓이면 자동으로 가려지고 관리 화면에서 처리
// 신고한 사람은 글쓴이에게 안 알려짐 (신고 표에는 해시만)
// 열기: site_conf 'boardMode' — 'off' 닫음 · 'admin' 베타에서만 · 'all' 모두(처음 값 · v0.26 정식에서 엶)
const BOARD_POST_DAY = 3, BOARD_CMT_SEC = 20, BOARD_HIDE_AT = 3, BOARD_GUEST_SEC = 60, BOARD_GUEST_DAY = 20, BOARD_REP_DAYS = 30; // 비회원 댓글: 1분에 1개 · 하루 20개 (12.17 사용자)
const BOARD_MON = ['주황버섯', '파란버섯', '초록버섯', '뿔버섯', '좀비버섯', '슬라임', '달팽이', '파란 달팽이', '빨간 달팽이', '스텀프', '다크 스텀프', '돼지', '리본돼지', '옥토퍼스', '이블아이', '와일드보어', '루팡', '페어리', '주니어 예티', '페페', '드레이크', '스톤골렘', '버블링', '주니어 네키', '크로코', '텍스', '쿨리 좀비', '머쉬맘', '핑크빈', '예티', '레이스', '샐리온'];
// 금칙어: 띄어쓰기로 나눈 낱말마다 봄 (12.22 — 다 붙여서 보면 「사용자 지정」·「다시 발생」이 걸림). 한 글자씩 띄운 것(「시 발」)만 이어서 봄
//  · BOARD_BAD = 낱말 어디에 들어 있어도 막음  · BOARD_BAD_RE = 평범한 말과 겹쳐서 앞뒤 낱말까지 맞을 때만 막음 (낱말 사이·처음·끝이 빈칸 하나인 글에 대고 봄)
const BOARD_BAD = ['씨발', 'ㅅㅂ', 'ㅆㅂ', '씨빨', '병신', 'ㅂㅅ', '븅신', '좆', 'ㅈ같', '새끼', '니애미', '느금', '엠창', '미친놈', '미친년', '지랄', 'ㅈㄹ', '창녀', '걸레', '틀딱', '장애인새', '자살해', '뒈져', '섹스'];
const BOARD_BAD_RE = [/ [야아와하개]{0,3}시발(?!점|역|차|택시)/, / 개새(야|꺄|들[아이은]?)? /, / 개색[기끼]/, / [니느]?애[미비](?!뉴)/, / (좀|다|걍|그냥)?꺼져라 /, /(^| ([야좀걍너넌니]{1,3}|그냥|당장|빨리|제발|닥치고)) (좀|걍|그냥)?꺼져(버려)? (?!있|버)/, /뒤져(라|버려)/, / 뒤져 $/, / 닥쳐라? /, / 한남[충들]? /, / 한녀(?!석)/, / 야동(?!작)/, /개보지|보지[년털빨]/, /개자지|자지[털빨]/];
const BOARD_AD = /(https?:\/\/|www\.|open\.kakao|오픈\s*채팅|카톡\s*아이디|텔레\s*그램|t\.me\/|\.(com|net|kr|io|gg|xyz)\b)/i;
const boardNorm = s => String(s).toLowerCase().replace(/[\s\d!-/:-@[-`{-~·ㆍ_]+/g, '');
const boardBad = s => { // 걸린 말(없으면 '')을 돌려줌
  const T = []; let one = '';
  for (const raw of [...String(s).split(/\s+/), '']) { if (/^[가-힣ㄱ-ㅎ]$/.test(raw)) { one += raw; continue; } if (one) T.push(one); one = ''; const w = boardNorm(raw); if (w) T.push(w); }
  for (const w of T) { const b = BOARD_BAD.find(x => w.includes(x)); if (b) return b; }
  const line = ` ${T.join(' ')} `;
  for (const r of BOARD_BAD_RE) { const m = r.exec(line); if (m) return m[0].trim().slice(0, 12); }
  const a = BOARD_AD.exec(String(s)); return a ? a[0].trim().slice(0, 40) : '';
};
let boardSchemaReady = false;
async function ensureBoardSchema(db) {
  if (boardSchemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS board_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, uid INTEGER, nm TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'got', hidden INTEGER NOT NULL DEFAULT 0,
      hearts INTEGER NOT NULL DEFAULT 0, cmts INTEGER NOT NULL DEFAULT 0, reps INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS board_cmts (id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, who TEXT NOT NULL, uid INTEGER, nm TEXT NOT NULL,
      body TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, hearts INTEGER NOT NULL DEFAULT 0, reps INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS board_cmts_pid ON board_cmts(pid)'),
    db.prepare('CREATE TABLE IF NOT EXISTS board_hearts (kind TEXT NOT NULL, id INTEGER NOT NULL, uid INTEGER NOT NULL, PRIMARY KEY (kind, id, uid))'),
    db.prepare('CREATE TABLE IF NOT EXISTS board_reports (kind TEXT NOT NULL, id INTEGER NOT NULL, who TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id, who))'),
    db.prepare('CREATE TABLE IF NOT EXISTS board_mute (who TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0)'),
  ]);
  boardSchemaReady = true;
}
async function boardConf(db, k, def) { try { const r = await db.prepare('SELECT v FROM site_conf WHERE k = ?1').bind(k).first(); return r ? JSON.parse(r.v) : def; } catch { return def; } }
async function boardName(who) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mepuri-board-nm|' + who))); return BOARD_MON[(h[0] << 8 | h[1]) % BOARD_MON.length] + ' #' + String((h[2] << 16 | h[3] << 8 | h[4]) % 10000).padStart(4, '0'); }
const boardRole = (roles, uid) => (uid != null && roles && roles[uid]) || null; // { r:'dev'|'admin', n:'표시 이름' }
const BOARD_OP = 'op'; // 관리 화면에서 단 답변 (12.21) — 계정 없이 who='op' · 사이트엔 늘 「MEPURI」 + 개발자 표시(주황)
const boardOut = (r, roles, myUid, mine) => {
  const ro = r.who === BOARD_OP ? { r: 'dev', n: 'MEPURI' } : boardRole(roles, r.uid);
  return { id: r.id, nm: ro && ro.n ? ro.n : r.nm, role: ro ? ro.r : '', guest: r.uid == null && r.who !== BOARD_OP, at: r.at, hearts: r.hearts, mine: !!mine, ...(r.title != null ? { title: r.title, body: r.body, status: r.status, cmts: r.cmts } : { body: r.body }) };
};
async function boardMuteCheck(db, who) {
  const m = await db.prepare('SELECT until FROM board_mute WHERE who = ?1').bind(who).first();
  if (m && m.until > Date.now()) { const w = Math.ceil((m.until - Date.now()) / 60000); throw new HttpError(429, 'MUTED', `쓰기가 잠깐 막혔어요. ${w >= 60 ? Math.ceil(w / 60) + '시간' : w + '분'} 뒤에 다시 써 주세요`); }
}
async function boardStrike(db, who, word) { // 금칙어: 처음 두 번은 어떤 말인지 알려 주기만 → 10분 → 1시간 → 1일
  const r = await db.prepare('INSERT INTO board_mute (who, n, until) VALUES (?1, 1, 0) ON CONFLICT(who) DO UPDATE SET n = n + 1 RETURNING n').bind(who).first();
  const n = (r ? r.n : 1) - 2, ms = n <= 1 ? 600000 : n === 2 ? 3600000 : 86400000;
  if (n < 1) throw new HttpError(400, 'BAD_WORD', `쓸 수 없는 말이 있어요: 「${word}」. 고쳐서 다시 올려 주세요`);
  await db.prepare('UPDATE board_mute SET until = ?2 WHERE who = ?1').bind(who, Date.now() + ms).run();
  throw new HttpError(400, 'BAD_WORD', `쓸 수 없는 말이 있어요: 「${word}」. ${n <= 1 ? '10분' : n === 2 ? '1시간' : '하루'} 동안 글·댓글을 쓸 수 없어요`);
}
async function turnstileOk(env, req, token) {
  if (!env.TURNSTILE_SECRET) return true; // 키를 아직 안 넣었으면 건너뜀
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const f = new FormData(); f.append('secret', env.TURNSTILE_SECRET); f.append('response', token); f.append('remoteip', req.headers.get('CF-Connecting-IP') || '');
  try { const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: f }); const j = await r.json(); return !!(j && j.success); } catch { return false; }
}
const boardTxt = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
async function boardApi(req, env, ctx, url, isBeta) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'METHOD', 'POST 요청만 받아요');
    if (!env.DB) throw new HttpError(503, 'NO_DB', '데이터베이스가 아직 설정되지 않았어요');
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'ORIGIN', '다른 사이트에서는 요청할 수 없어요');
    if (req.headers.get('x-mepuri') !== '1') throw new HttpError(403, 'HEADER', '잘못된 요청이에요');
    shareGuard(req); // 접속 주소마다 1분 60번 (공유 링크와 같이 셈)
    const op = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
    if (!['list', 'post', 'comment', 'heart', 'report', 'delete'].includes(op)) throw new HttpError(404, 'NOT_FOUND', '없는 주소예요');
    await ensureSchema(env.DB); await ensureRateSchema(env.DB); await ensurePriceSchema(env.DB); await ensureBoardSchema(env.DB);
    const mode = await boardConf(env.DB, 'boardMode', 'all');
    if (mode === 'off' || (mode === 'admin' && !isBeta)) throw new HttpError(403, 'BOARD_OFF', '건의함은 아직 준비 중이에요');
    const body = await readJson(req, 8 * 1024);
    const me = env.GOOGLE_CLIENT_ID ? await sessionUser(req, env) : null;
    const dk = typeof body.dk === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(body.dk) ? body.dk : '';
    const who = me ? 'u:' + me.id : dk ? 'd:' + (await sha256('mepuri-board|' + dk)).slice(0, 32) : '';
    const roles = await boardConf(env.DB, 'boardRoles', {});
    const now = Date.now(), db = env.DB;
    if (op === 'list') {
      if (Math.random() < 0.02) ctx.waitUntil(db.prepare("DELETE FROM board_reports WHERE who LIKE 'g:%' AND at < ?1").bind(now - BOARD_REP_DAYS * 864e5).run().catch(() => {})); // 손님 신고에 남는 접속 주소 해시는 30일만
      const sort = body.sort === 'new' ? 'new' : body.sort === 'done' ? 'done' : 'hot';
      const where = sort === 'done' ? "hidden = 0 AND status = 'done'" : 'hidden = 0';
      const order = sort === 'hot' ? '(hearts * 3 + cmts) DESC, at DESC' : 'at DESC';
      const { results: ps } = await db.prepare(`SELECT * FROM board_posts WHERE ${where} ORDER BY ${order} LIMIT 40`).all();
      const ids = (ps || []).map(p => p.id);
      let cs = [], hs = [];
      if (ids.length) {
        const q = ids.map((_, i) => '?' + (i + 1)).join(',');
        cs = (await db.prepare(`SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY pid ORDER BY at DESC, id DESC) AS rn FROM board_cmts WHERE hidden = 0 AND pid IN (${q})) WHERE rn <= 30 ORDER BY at ASC, id ASC`).bind(...ids).all()).results || []; // 글마다 최근 30개 (모두 합쳐 400개로 자르면 새 댓글이 안 보였음)
        if (me) hs = (await db.prepare('SELECT kind, id FROM board_hearts WHERE uid = ?1').bind(me.id).all()).results || [];
      }
      const hset = new Set(hs.map(h => h.kind + h.id));
      const cnt = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS d FROM board_posts WHERE hidden = 0").first();
      const left = me ? Math.max(0, BOARD_POST_DAY - ((await db.prepare('SELECT n FROM api_rate WHERE k = ?1').bind(`bp:${me.id}:86400:${Math.floor((Math.floor(now / 1000) + 9 * 3600) / 86400)}`).first()) || { n: 0 }).n) : 0;
      const myNm = who ? await boardName(who) : '';
      const ro = me ? boardRole(roles, me.id) : null;
      return json({
        posts: (ps || []).map(p => ({ ...boardOut(p, roles, me && me.id, p.who === who), hearted: hset.has('p' + p.id),
          comments: cs.filter(c => c.pid === p.id).map(c => ({ ...boardOut(c, roles, me && me.id, c.who === who), hearted: hset.has('c' + c.id) })) })),
        total: (cnt && cnt.n) || 0, done: (cnt && cnt.d) || 0, left, max: BOARD_POST_DAY, cmtSec: me ? BOARD_CMT_SEC : BOARD_GUEST_SEC,
        me: { login: !!me, nm: ro && ro.n ? ro.n : myNm, role: ro ? ro.r : '' }, ts: me ? '' : (env.TURNSTILE_SITE || ''),
      }, 200, noStore());
    }
    if (!who) throw new HttpError(400, 'DEVICE', '이 브라우저에서는 쓸 수 없어요 (사이트 저장 공간을 못 써요). 로그인해 주세요');
    const kind = body.kind === 'c' ? 'c' : 'p', id = Math.floor(Number(body.id)) || 0, tbl = kind === 'c' ? 'board_cmts' : 'board_posts';
    if (op === 'heart') {
      if (!me) throw new HttpError(401, 'LOGIN', '하트는 로그인하면 누를 수 있어요');
      const row = await db.prepare(`SELECT id FROM ${tbl} WHERE id = ?1 AND hidden = 0`).bind(id).first();
      if (!row) throw new HttpError(404, 'NOT_FOUND', '지워졌거나 가려진 글이에요');
      const ins = await db.prepare('INSERT OR IGNORE INTO board_hearts (kind, id, uid) VALUES (?1, ?2, ?3)').bind(kind, id, me.id).run();
      const on = !!(ins.meta && ins.meta.changes);
      if (!on) await db.prepare('DELETE FROM board_hearts WHERE kind = ?1 AND id = ?2 AND uid = ?3').bind(kind, id, me.id).run();
      const r = await db.prepare(`UPDATE ${tbl} SET hearts = (SELECT COUNT(*) FROM board_hearts WHERE kind = ?1 AND id = ?2) WHERE id = ?2 RETURNING hearts`).bind(kind, id).first();
      return json({ on, hearts: r ? r.hearts : 0 }, 200, noStore());
    }
    if (op === 'report') {
      const reason = ['abuse', 'spam', 'privacy', 'etc'].includes(body.reason) ? body.reason : 'etc';
      const row = await db.prepare(`SELECT who, uid FROM ${tbl} WHERE id = ?1`).bind(id).first();
      if (!row) throw new HttpError(404, 'NOT_FOUND', '이미 지워진 글이에요');
      if (row.who === who) throw new HttpError(400, 'SELF', '내 글은 신고할 수 없어요');
      const rw = me ? who : 'g:' + (await guestKey(req)).slice(4); // 손님 신고는 접속 주소(해시)마다 한 번
      await hit(db, 'brp:' + rw, 86400, 30, '오늘은 신고를 너무 많이 했어요', 'RATE', true);
      const ins = await db.prepare('INSERT OR IGNORE INTO board_reports (kind, id, who, reason, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(kind, id, rw, reason, now).run();
      if (ins.meta && ins.meta.changes) {
        await db.prepare(`UPDATE ${tbl} SET reps = reps + 1 WHERE id = ?1`).bind(id).run();
        // 저절로 가리기: 3명 이상 + 그중 로그인한 사람이 1명 이상. 운영자 글·답변은 저절로 안 가림 (관리 화면에서만)
        const c = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(who LIKE 'u:%'), 0) AS u FROM board_reports WHERE kind = ?1 AND id = ?2 AND done = 0").bind(kind, id).first();
        const op1 = row.who === BOARD_OP || !!boardRole(roles, row.uid);
        if (!op1 && c.n >= BOARD_HIDE_AT && c.u >= 1) await db.prepare(`UPDATE ${tbl} SET hidden = 1 WHERE id = ?1 AND hidden = 0`).bind(id).run();
      }
      return json({ ok: true }, 200, noStore());
    }
    if (op === 'delete') {
      const own = await db.prepare(`SELECT id FROM ${tbl} WHERE id = ?1 AND who = ?2`).bind(id, who).first();
      if (!own) throw new HttpError(404, 'NOT_FOUND', '이미 지워졌거나 내 글이 아니에요');
      await boardDrop(db, kind, id);
      return json({ ok: true }, 200, noStore());
    }
    await boardMuteCheck(db, who);
    const ro = me ? boardRole(roles, me.id) : null;
    const nm = await boardName(who);
    if (op === 'post') {
      if (!me) throw new HttpError(401, 'LOGIN', '글은 로그인하면 쓸 수 있어요');
      const title = boardTxt(body.title, 60).replace(/\n/g, ' '), text = boardTxt(body.body, 1000);
      if (title.length < 2) throw new HttpError(400, 'SHORT', '제목을 2자 이상 적어 주세요');
      const bad = boardBad(title) || boardBad(text); if (bad) await boardStrike(db, who, bad);
      if (!ro) await hit(db, 'bp:' + me.id, 86400, BOARD_POST_DAY, `글은 하루 ${BOARD_POST_DAY}개까지 쓸 수 있어요. 내일 다시 써 주세요`, 'RATE', true);
      const r = await db.prepare('INSERT INTO board_posts (who, uid, nm, title, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING *').bind(who, me.id, nm, title, text, now).first();
      return json({ post: { ...boardOut(r, roles, me.id, true), hearted: false, comments: [] } }, 200, noStore());
    }
    // 댓글
    const text = boardTxt(body.body, 300);
    if (!text) throw new HttpError(400, 'EMPTY', '댓글을 적어 주세요');
    const p = await db.prepare('SELECT id FROM board_posts WHERE id = ?1 AND hidden = 0').bind(Math.floor(Number(body.pid)) || 0).first();
    if (!p) throw new HttpError(404, 'NOT_FOUND', '지워졌거나 가려진 글이에요');
    if (!me && !(await turnstileOk(env, req, body.ts))) throw new HttpError(403, 'CHECK', '사람인지 확인하지 못했어요. 다시 해 주세요');
    const bad = boardBad(text); if (bad) await boardStrike(db, who, bad);
    const cs = me ? BOARD_CMT_SEC : BOARD_GUEST_SEC;
    if (!ro) await hit(db, 'bc:' + who, cs, 1, me ? `댓글은 ${cs}초에 하나씩 쓸 수 있어요` : '로그인 없이 쓰는 댓글은 1분에 하나씩 쓸 수 있어요', 'RATE');
    if (!me) await hit(db, 'bcg:' + (await guestKey(req)).slice(4), 86400, BOARD_GUEST_DAY, `로그인 없이 쓰는 댓글은 하루 ${BOARD_GUEST_DAY}개까지예요. 로그인하면 더 쓸 수 있어요`, 'RATE', true);
    const c = await db.prepare('INSERT INTO board_cmts (pid, who, uid, nm, body, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING *').bind(p.id, who, me ? me.id : null, nm, text, now).first();
    await db.prepare('UPDATE board_posts SET cmts = cmts + 1 WHERE id = ?1').bind(p.id).run();
    return json({ comment: { ...boardOut(c, roles, me && me.id, true), hearted: false } }, 200, noStore());
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...noStore(), 'retry-after': String(e.retry) } : noStore());
    return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', noStore());
  }
}
// 글·댓글 지우기 (글쓴이·관리자 같이 씀): 딸린 하트·신고까지 한 번에 (D1 batch = 한 묶음으로 실행)
//  · 댓글: 그 댓글 + 하트 + 신고, 글의 댓글 수 -1   · 글: 그 글 + 하트·신고 + 댓글 전부와 댓글들의 하트·신고
async function boardDrop(db, kind, id) {
  if (kind === 'c') {
    await db.batch([
      db.prepare('UPDATE board_posts SET cmts = MAX(0, cmts - 1) WHERE id = (SELECT pid FROM board_cmts WHERE id = ?1)').bind(id),
      db.prepare("DELETE FROM board_hearts WHERE kind = 'c' AND id = ?1").bind(id),
      db.prepare("DELETE FROM board_reports WHERE kind = 'c' AND id = ?1").bind(id),
      db.prepare('DELETE FROM board_cmts WHERE id = ?1').bind(id),
    ]);
    return;
  }
  await db.batch([
    db.prepare("DELETE FROM board_hearts WHERE kind = 'c' AND id IN (SELECT id FROM board_cmts WHERE pid = ?1)").bind(id),
    db.prepare("DELETE FROM board_reports WHERE kind = 'c' AND id IN (SELECT id FROM board_cmts WHERE pid = ?1)").bind(id),
    db.prepare('DELETE FROM board_cmts WHERE pid = ?1').bind(id),
    db.prepare("DELETE FROM board_hearts WHERE kind = 'p' AND id = ?1").bind(id),
    db.prepare("DELETE FROM board_reports WHERE kind = 'p' AND id = ?1").bind(id),
    db.prepare('DELETE FROM board_posts WHERE id = ?1').bind(id),
  ]);
}
// 관리 화면: 신고 쌓인 글·가려진 글 + 처리
async function boardAdmin(db, body) {
  await ensureSchema(db); await ensureBoardSchema(db);
  const act = String(body.act || 'list');
  if (act === 'list') {
    const { results: ps } = await db.prepare('SELECT id, nm, uid, title, body, status, hidden, hearts, cmts, reps, at FROM board_posts ORDER BY hidden DESC, reps DESC, at DESC LIMIT 200').all();
    const { results: cs } = await db.prepare('SELECT id, pid, nm, uid, body, hidden, reps, at FROM board_cmts WHERE reps > 0 OR hidden = 1 ORDER BY reps DESC, at DESC LIMIT 200').all();
    const { results: rs } = await db.prepare('SELECT kind, id, reason, COUNT(*) AS n FROM board_reports WHERE done = 0 GROUP BY kind, id, reason').all();
    // 글마다 댓글 줄 (관리 화면에서 답변과 같이 봄 · 최근 600개) — 기기 해시(who)는 안 보내고 운영자 답변인지만
    const { results: th } = await db.prepare('SELECT id, pid, nm, uid, who, body, hidden, at FROM board_cmts ORDER BY at DESC LIMIT 600').all();
    const thread = (th || []).reverse().map(c => ({ id: c.id, pid: c.pid, nm: c.nm, uid: c.uid, op: c.who === BOARD_OP, body: c.body, hidden: c.hidden, at: c.at }));
    return { posts: ps || [], cmts: cs || [], reports: rs || [], thread, mode: await boardConf(db, 'boardMode', 'all'), roles: await boardConf(db, 'boardRoles', {}) };
  }
  const kind = body.kind === 'c' ? 'c' : 'p', id = Math.floor(Number(body.id)) || 0, tbl = kind === 'c' ? 'board_cmts' : 'board_posts';
  if (act === 'hide' || act === 'show') {
    await db.batch([db.prepare(`UPDATE ${tbl} SET hidden = ?2${act === 'show' ? ', reps = 0' : ''} WHERE id = ?1`).bind(id, act === 'hide' ? 1 : 0),
      db.prepare('UPDATE board_reports SET done = 1 WHERE kind = ?1 AND id = ?2').bind(kind, id)]);
    return { ok: true };
  }
  if (act === 'del') {
    await boardDrop(db, kind, id);
    return { ok: true };
  }
  if (act === 'status') {
    const s = ['got', 'review', 'done'].includes(body.status) ? body.status : 'got';
    await db.prepare('UPDATE board_posts SET status = ?2 WHERE id = ?1').bind(id, s).run();
    return { ok: true };
  }
  if (act === 'reply') { // 관리 화면에서 답변 (12.21) — 「MEPURI」 댓글로
    const text = boardTxt(body.body, 1000);
    if (!text) throw new HttpError(400, 'EMPTY', '답변을 적어 주세요');
    const p = await db.prepare('SELECT id FROM board_posts WHERE id = ?1').bind(id).first();
    if (!p) throw new HttpError(404, 'NOT_FOUND', '없는 글이에요');
    const nm = 'MEPURI';
    const c = await db.prepare('INSERT INTO board_cmts (pid, who, uid, nm, body, at) VALUES (?1, ?2, NULL, ?3, ?4, ?5) RETURNING id').bind(p.id, BOARD_OP, nm, text, Date.now()).first();
    await db.prepare('UPDATE board_posts SET cmts = cmts + 1 WHERE id = ?1').bind(p.id).run();
    return { ok: true, id: c ? c.id : null, nm };
  }
  if (act === 'edit') { // 운영자 답변 고치기 (12.21) — 사이트엔 「수정됨」 표시 없음
    const text = boardTxt(body.body, 1000);
    if (!text) throw new HttpError(400, 'EMPTY', '답변을 적어 주세요');
    const r = await db.prepare('UPDATE board_cmts SET body = ?2 WHERE id = ?1 AND who = ?3').bind(id, text, BOARD_OP).run();
    if (!(r.meta && r.meta.changes)) throw new HttpError(404, 'NOT_FOUND', '운영자 답변만 고칠 수 있어요');
    return { ok: true };
  }
  if (act === 'mute') { // 글쓴이 쓰기 막기 (분, 0이면 풀기)
    const row = await db.prepare(`SELECT who FROM ${tbl} WHERE id = ?1`).bind(id).first();
    if (!row) throw new HttpError(404, 'NOT_FOUND', '없는 글이에요');
    const min = Math.max(0, Math.min(43200, Math.floor(Number(body.min)) || 0));
    await db.prepare('INSERT INTO board_mute (who, n, until) VALUES (?1, 0, ?2) ON CONFLICT(who) DO UPDATE SET until = ?2').bind(row.who, min ? Date.now() + min * 60000 : 0).run();
    return { ok: true };
  }
  if (act === 'mode') { // 'off' · 'admin'(베타만) · 'all'
    const m = ['off', 'admin', 'all'].includes(body.mode) ? body.mode : 'admin';
    await db.prepare("INSERT INTO site_conf (k, v, updated_at) VALUES ('boardMode', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, updated_at = ?2").bind(JSON.stringify(m), new Date().toISOString()).run();
    return { ok: true, mode: m };
  }
  if (act === 'role') { // 이 글·댓글을 쓴 계정에 운영자 표시: r = 'dev'(주황 체크) · 'admin'(파란 체크) · ''(빼기), n = 보일 이름
    const row = await db.prepare(`SELECT uid FROM ${tbl} WHERE id = ?1`).bind(id).first();
    if (!row || row.uid == null) throw new HttpError(400, 'GUEST', '로그인한 사람의 글에만 붙일 수 있어요');
    const roles = await boardConf(db, 'boardRoles', {});
    if (body.r === 'dev' || body.r === 'admin') roles[row.uid] = { r: body.r, n: boardTxt(body.n, 20) || (body.r === 'dev' ? '메푸리 개발자' : '관리자') }; else delete roles[row.uid];
    await db.prepare("INSERT INTO site_conf (k, v, updated_at) VALUES ('boardRoles', ?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?1, updated_at = ?2").bind(JSON.stringify(roles), new Date().toISOString()).run();
    return { ok: true, roles };
  }
  throw new HttpError(400, 'ACT', '모르는 처리예요');
}

// ── 공유 링크 (연말 결산) ──
// 링크 주인: 로그인했으면 계정(user_id) · 안 했으면 기기(dk의 해시 dev). 링크는 만든 날부터 30일 — 넥슨 데이터(이름·코디 등)를 오래 두지 않으려고 (링크 내용은 만든 날 그대로)
// 남발 방지: 주인마다 살아 있는 링크 5개 · 로그인 안 함은 접속 주소(IPv6 /64)마다 하루 5개 · 계정마다 하루 20개 · 사이트 전체 하루 1000개
// 지우기: 예약 작업 없이 — 30일 지난 링크는 그 순간부터 안 보이고, 데이터는 링크를 만들거나 관리 화면을 열거나 지난 링크를 열 때 지움
const SHARE_DAYS = 30, SHARE_MAX = 5, SHARE_GUEST_DAY = 5, SHARE_USER_DAY = 20, SHARE_SITE_DAY = 1000, SHARE_MAX_BODY = 72 * 1024;
const SHARE_ID = /^[A-Za-z0-9]{10}$/, SHARE_MODES = ['off', 'admin', 'all'];
// 링크 보기 화면 파일 (public/r/) — build_view.py가 만든 파일 이름(내용 해시)으로 바꿔 넣음
// 링크 미리보기 작은 그림 (정사각 600×600, 연도별) — build_view.py가 만든 파일 이름으로 바꿔 넣음. 없는 해는 사이트 그림(og.png)
const SHARE_OG = { 2025: '/r/a/og2025.196aeccbe9.jpg', 2026: '/r/a/og2026.fccda8118b.jpg', 2027: '/r/a/og2027.5cc5e51301.jpg', 2028: '/r/a/og2028.1894725dc9.jpg' };
const SHARE_VIEW = { js: '/r/a/view.a5c51e0bef.js', css: '/r/a/view.f698eb08c0.css' };
const SHARE_RECAP = '/r/a/recap.aa04f19e2a.js';
// 본 횟수에서 빼는 것: 링크 미리보기·검색 봇 (카톡·디스코드·슬랙·트위터·텔레그램·페이스북…)
const SHARE_BOT = /bot|crawl|spider|slurp|facebookexternalhit|kakaotalk-scrap|kakaostory-og|whatsapp|skypeuripreview|embedly|headless|lighthouse|curl|wget|python|axios|node-fetch|undici|go-http|okhttp|java\//i;
const SHARE_LOOK = /^https:\/\/open\.api\.nexon\.com\/static\/maplestory\/character\/look\/[A-Za-z0-9._~%\/-]+(\?[A-Za-z0-9._~%=&-]*)?$/;
const SHARE_OWN = '(user_id = ?1 OR (user_id IS NULL AND dev = ?2))'; // 지우기: 내 계정 링크 또는 이 기기 링크
let SHARE_MODE_MEMO = null;
async function shareMode(db) { // 'off' · 'admin'(관리자만 = 베타) · 'all'. 설정이 없으면 'all'(v0.26 — 12.16 정식에서 결산 엶). 같은 서버 안에선 10초 기억
  if (SHARE_MODE_MEMO && Date.now() - SHARE_MODE_MEMO.at < 10000) return SHARE_MODE_MEMO.v;
  await ensurePriceSchema(db);
  const r = await db.prepare("SELECT v FROM site_conf WHERE k = 'share'").first();
  const v = r && SHARE_MODES.includes(r.v) ? r.v : 'all';
  SHARE_MODE_MEMO = { at: Date.now(), v };
  return v;
}
const SHARE_HITS = new Map();
function shareGuard(req) { // 목록·지우기까지 포함해서 접속 주소마다 1분 60번 (메모리에서만 셈)
  const raw = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ip = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') : raw;
  const now = Date.now(), win = Math.floor(now / 60000);
  if (SHARE_HITS.size > 5000) for (const [k, h] of SHARE_HITS) if (h.win !== win) SHARE_HITS.delete(k);
  let h = SHARE_HITS.get(ip); if (!h || h.win !== win) { h = { win, n: 0 }; SHARE_HITS.set(ip, h); }
  if (++h.n > 60) { const wait = Math.max(1, Math.ceil(((win + 1) * 60000 - now) / 1000)); const e = new HttpError(429, 'RATE', `요청이 너무 많아요. ${wait}초 뒤에 다시 시도해 주세요`); e.retry = wait; throw e; }
}
function shareId() { // 10자 (영문 대소문자·숫자 62가지, 고르게)
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; let s = '';
  while (s.length < 10) for (const b of crypto.getRandomValues(new Uint8Array(16))) { if (b < 248 && s.length < 10) s += A[b % 62]; }
  return s;
}
// 옵션: 모르는 값은 가리는 쪽으로. 링크 이름 tn — 예전 화면(tn 없음)은 이름 보이기면 대표 캐릭터. 캐릭터 이름을 가렸으면 대표 캐릭터 이름도 제목에 안 씀
// 닉네임: 띄어쓰기 정리 후 1~12자, 글자·숫자·띄어쓰기와 기호 몇 개만 (주소·꺾쇠·보이지 않는 글자·한글 채움 문자 안 됨)
const SHARE_NICK = /^[\p{L}\p{N} _\-·~!?♡♥★☆^]{1,12}$/u, SHARE_FILL = /[\u115F\u1160\u3164\uFFA0]/;
function shareOpts(o) {
  o = o && typeof o === 'object' ? o : {};
  const r = { nm: o.nm === 'show' ? 'show' : 'hide', lk: o.lk === 'show' ? 'show' : 'job', mt: o.mt === 'show' || o.mt === 'anon' ? o.mt : 'hide' }; // mt: 넣기 · 이름 가리기(anon) · 빼기
  if (o.cost === 'show' || o.cost === 'hide') r.cost = o.cost;
  r.tn = ['char', 'nick', 'none'].includes(o.tn) ? o.tn : (r.nm === 'show' ? 'char' : 'none');
  if (r.tn === 'char' && r.nm !== 'show') r.tn = 'none';
  if (r.tn === 'nick') {
    const nk = typeof o.nk === 'string' ? o.nk.replace(/\s+/g, ' ').trim() : '';
    if (!SHARE_NICK.test(nk) || SHARE_FILL.test(nk)) throw new HttpError(400, 'NICK', '닉네임은 12자까지, 글자·숫자·띄어쓰기와 _ - · ~ ! ? ♡ ★ ^ 만 쓸 수 있어요');
    r.nk = nk;
  }
  return r;
}
const shareParse = t => { try { return JSON.parse(t); } catch { return null; } };
// 결산 요약 검사: 모양·크기만 (그리는 쪽에서도 하나하나 다시 확인). 바깥 주소는 넥슨 외형 그림(u)만
function shareClean(v) {
  const bad = m => new HttpError(400, 'SHARE_DATA', m || '결산 내용이 이상해요');
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad();
  if (v.v !== 1 || !Number.isInteger(v.Y) || v.Y < 2020 || v.Y > 2100 || !Array.isArray(v.cs) || v.cs.length > 12) throw bad();
  let nodes = 0;
  const walk = (x, depth, key) => {
    if (++nodes > 8000) throw bad('결산 내용이 너무 커요');
    if (x === null || typeof x === 'boolean') return;
    if (typeof x === 'number') { if (!Number.isFinite(x)) throw bad(); return; }
    if (typeof x === 'string') {
      if (key === 'u') { if (x.length > 1500 || !SHARE_LOOK.test(x)) throw bad('캐릭터 그림 주소가 이상해요'); return; }
      if (x.length > 200 || /[\u0000-\u001f\u007f]/.test(x) || /:\/\/|^\s*(data|javascript|vbscript):/i.test(x)) throw bad();
      return;
    }
    if (depth > 6) throw bad();
    if (Array.isArray(x)) { if (x.length > 120) throw bad(); for (const y of x) walk(y, depth + 1, key); return; }
    if (typeof x === 'object') {
      const ks = Object.keys(x);
      if (ks.length > (key === 'dayN' ? 400 : 80)) throw bad();
      for (const k of ks) { if (k.length > 24 || !/^[\w.]+$/.test(k)) throw bad(); walk(x[k], depth + 1, k); }
      return;
    }
    throw bad();
  };
  walk(v, 0, '');
  return v;
}
// 미리보기 제목: 링크 이름(대표 캐릭터 · 닉네임 · 안 넣기) + 「○○님의 2026 메푸리 연말정산」 (앱 안 화면은 '결산' 그대로, 링크만 연말정산)
function shareTitle(v, o) {
  let nm = '';
  if (o.tn === 'nick' && o.nk) nm = o.nk;
  else if (o.tn === 'char' && o.nm === 'show' && Array.isArray(v.chars) && v.chars[0] && Number.isInteger(v.chars[0].ci)) {
    const c = v.cs[v.chars[0].ci];
    if (c && typeof c.n === 'string') nm = c.n.replace(/[\u0000-\u001f\u007f<>"&]/g, '').trim().slice(0, 16);
  }
  const label = v.film === 7 ? '메푸리 결산' : '메푸리 연말정산';
  return (nm ? nm + '님의 ' : '') + v.Y + ' ' + label;
}
// 앱의 rcPaperCaption과 같은 기준으로 채팅 미리 보기를 만든다.
// 공유 설정을 이미 반영한 숫자만 사용한다. 이름, 아이템, 가격은 읽지 않는다.
function shareDescription(v) {
  const count = x => Number.isSafeInteger(x) && x > 0 && x <= 10000000 ? x : 0;
  const fmt = x => x.toLocaleString('ko-KR');
  const total = count(v.nK), lead = '보스 ' + fmt(total) + '마리 · ';
  const fallback = lead + count(v.nW) + '주의 기록';
  if (v.film !== 7) return fallback;
  const x = v.x3 || {}, u = x.ups2?.[0];
  if (count(u?.fp) > 1 && u.fp <= 6 && u.tp === 1 && u.from === u.to)
    return lead + u.fp + '인에서 솔로 격파까지';
  if (count(v.streak) >= 3 && v.streak <= 54) return lead + '주간 보스 ' + v.streak + '주 연속';
  return fallback;
}
let shareSchemaReady = false;
async function ensureShareSchema(db) {
  if (shareSchemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS share_links (
      id TEXT PRIMARY KEY, user_id INTEGER, dev TEXT, y INTEGER NOT NULL, o TEXT NOT NULL, title TEXT NOT NULL,
      data TEXT NOT NULL, at INTEGER NOT NULL, exp INTEGER NOT NULL, views INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS share_user ON share_links(user_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS share_dev ON share_links(dev)'),
    db.prepare('CREATE INDEX IF NOT EXISTS share_exp ON share_links(exp)'),
  ]);
  shareSchemaReady = true;
}
async function shareApi(req, env, ctx, url, isBeta) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'METHOD', 'POST 요청만 받아요');
    if (!env.DB) throw new HttpError(503, 'NO_DB', '데이터베이스가 아직 설정되지 않았어요');
    // 다른 사이트에서 쿠키를 이용해 몰래 보내는 요청 막기 (로그인·기록 저장과 같은 방식)
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'ORIGIN', '다른 사이트에서는 요청할 수 없어요');
    if (req.headers.get('x-mepuri') !== '1') throw new HttpError(403, 'HEADER', '잘못된 요청이에요');
    shareGuard(req);
    const op = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
    if (!['list', 'create', 'delete', 'update'].includes(op)) throw new HttpError(404, 'NOT_FOUND', '없는 주소예요');
    await ensureSchema(env.DB); await ensureRateSchema(env.DB); await ensureShareSchema(env.DB);
    const body = await readJson(req, SHARE_MAX_BODY);
    const me = env.GOOGLE_CLIENT_ID ? await sessionUser(req, env) : null;
    const dk = typeof body.dk === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(body.dk) ? body.dk : '';
    const dev = dk ? (await sha256('mepuri-share|' + dk)).slice(0, 32) : '';
    const now = Date.now(), mode = await shareMode(env.DB), can = mode === 'all' || (mode === 'admin' && isBeta);
    const own = me ? 'user_id = ?1' : 'user_id IS NULL AND dev = ?1', ownV = me ? me.id : (dev || '-'); // 목록·개수: 로그인했으면 계정 링크, 안 했으면 이 기기 링크
    if (op === 'list') {
      const { results } = await env.DB.prepare(`SELECT id, y, o, title, at, exp, views FROM share_links WHERE ${own} AND exp >= ?2 ORDER BY at DESC LIMIT 20`).bind(ownV, now).all();
      const links = (results || []).map(r => ({ id: r.id, y: r.y, o: shareParse(r.o), title: r.title, at: r.at, exp: r.exp, views: r.views }));
      return json({ links, max: SHARE_MAX, days: SHARE_DAYS, mode, can, who: me ? 'user' : 'device' }, 200, noStore());
    }
    if (op === 'delete') {
      const id = String(body.id || '');
      if (!SHARE_ID.test(id)) throw new HttpError(400, 'ID', '링크 주소가 이상해요');
      const r = await env.DB.prepare(`DELETE FROM share_links WHERE id = ?3 AND ${SHARE_OWN}`).bind(me ? me.id : -1, dev || '-', id).run();
      if (!r.meta || !r.meta.changes) throw new HttpError(404, 'NOT_FOUND', '이미 지워졌거나 내 링크가 아니에요');
      return json({ ok: true }, 200, noStore());
    }
    if (op === 'update') { // 12.16: 결산을 다시 열면 내 링크도 새 집계로 (보기 화면 코드는 늘 최신이라 데이터만 바꾸면 됨)
      const id = String(body.id || '');
      if (!SHARE_ID.test(id)) throw new HttpError(400, 'ID', '링크 주소가 이상해요');
      if (mode === 'off') throw new HttpError(503, 'SHARE_OFF', '지금은 링크를 고칠 수 없어요');
      const row = await env.DB.prepare(`SELECT y, o, data FROM share_links WHERE id = ?3 AND exp >= ?4 AND ${SHARE_OWN}`).bind(me ? me.id : -1, dev || '-', id, now).first();
      if (!row) throw new HttpError(404, 'NOT_FOUND', '이미 지워졌거나 내 링크가 아니에요');
      const data = shareClean(body.data), text = JSON.stringify(data);
      if (data.Y !== row.y) throw new HttpError(400, 'YEAR', '다른 해 결산으로는 고칠 수 없어요');
      if (text.length > 64 * 1024) throw new HttpError(413, 'TOO_BIG', '결산 내용이 너무 커요');
      if (text === row.data) return json({ ok: true, same: true }, 200, noStore());
      await hit(env.DB, 'shup:' + (me ? me.id : dev), 86400, 60, '오늘은 링크를 너무 많이 고쳤어요', 'RATE');
      let o = shareParse(row.o); try { o = shareOpts(o); } catch { o = shareOpts({ ...o, tn: 'none' }); }
      const title = shareTitle(data, o);
      await env.DB.prepare('UPDATE share_links SET data = ?2, title = ?3 WHERE id = ?1').bind(id, text, title).run();
      return json({ ok: true, title }, 200, noStore());
    }
    // 만들기
    if (mode === 'off') throw new HttpError(503, 'SHARE_OFF', '지금은 새 링크를 만들 수 없어요');
    if (!can) throw new HttpError(403, 'SHARE_BETA', '아직 준비 중인 기능이에요');
    if (!me && !dev) throw new HttpError(400, 'DEVICE', '이 브라우저에서는 링크를 만들 수 없어요 (사이트 저장 공간을 못 써요). 로그인하면 만들 수 있어요');
    const o = shareOpts(body.o), data = shareClean(body.data), text = JSON.stringify(data);
    if (text.length > 64 * 1024) throw new HttpError(413, 'TOO_BIG', '결산 내용이 너무 커서 링크를 만들지 못했어요');
    await env.DB.prepare('DELETE FROM share_links WHERE exp < ?1').bind(now).run(); // 기간 지난 링크 정리
    const cnt = await env.DB.prepare(`SELECT COUNT(*) AS n FROM share_links WHERE ${own} AND exp >= ?2`).bind(ownV, now).first();
    if (cnt && cnt.n >= SHARE_MAX) throw new HttpError(409, 'SHARE_MAX', `링크는 ${SHARE_MAX}개까지예요. 하나 지우고 만들어 주세요`);
    if (me) await hit(env.DB, 'shu:' + me.id, 86400, SHARE_USER_DAY, '오늘은 링크를 너무 많이 만들었어요', 'RATE');
    else await hit(env.DB, 'shg:' + (await guestKey(req)).slice(4), 86400, SHARE_GUEST_DAY, `로그인하지 않으면 하루 ${SHARE_GUEST_DAY}개까지 만들 수 있어요. 내일 다시 하거나 로그인해 주세요`, 'RATE', true);
    await hit(env.DB, 'shsite', 86400, SHARE_SITE_DAY, '오늘은 사이트 전체에서 만들 수 있는 링크 수를 다 썼어요');
    const exp = now + SHARE_DAYS * 864e5, title = shareTitle(data, o);
    for (let t = 0; t < 4; t++) { // 같은 주소가 이미 있으면(아주 드묾) 다시 뽑음
      const id = shareId();
      const r = await env.DB.prepare('INSERT OR IGNORE INTO share_links (id, user_id, dev, y, o, title, data, at, exp, views) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)')
        .bind(id, me ? me.id : null, me ? null : dev, data.Y, JSON.stringify(o), title, text, now, exp).run();
      if (r.meta && r.meta.changes) return json({ id, at: now, exp, title }, 200, noStore());
    }
    throw new HttpError(500, 'SERVER', '링크를 만들지 못했어요. 다시 해 주세요');
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.retry ? { ...noStore(), 'retry-after': String(e.retry) } : noStore());
    return fail(500, 'SERVER', '서버 오류예요. 잠시 후 다시 시도해 주세요', noStore());
  }
}
// 관리 화면: 숫자 + 목록 (주인 이메일은 앞 두 글자만)
const maskEmail = e => { if (!e || typeof e !== 'string' || !e.includes('@')) return '(이메일 없음)'; const i = e.lastIndexOf('@'), a = e.slice(0, i); return (a.length <= 2 ? a.slice(0, 1) : a.slice(0, 2)) + '***' + e.slice(i); };
async function shareAdminList(db) {
  await ensureSchema(db); await ensureShareSchema(db);
  const now = Date.now(), k = kstDay(0), today = Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)) - 9 * 3600000; // 한국 시간 오늘 0시
  await db.prepare('DELETE FROM share_links WHERE exp < ?1').bind(now).run();
  const s = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(views), 0) AS v, COALESCE(SUM(CASE WHEN at >= ?1 THEN 1 ELSE 0 END), 0) AS t FROM share_links').bind(today).first();
  const { results } = await db.prepare('SELECT s.id, s.user_id, s.o, s.title, s.at, s.exp, s.views, u.email FROM share_links s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.at DESC LIMIT 300').all();
  return {
    mode: await shareMode(db), max: SHARE_MAX, days: SHARE_DAYS, live: (s && s.n) || 0, today: (s && s.t) || 0, views: (s && s.v) || 0,
    links: (results || []).map(r => ({ id: r.id, o: shareParse(r.o), title: r.title, at: r.at, exp: r.exp, views: r.views, owner: r.user_id ? maskEmail(r.email) : null })),
  };
}
// 링크 보기 화면: 껍데기 HTML(미리보기 제목·검색 막기·보안 정책) + 결산 요약 데이터. 그리는 건 public/r/view.*.js
// (10.30 결산 v2: 곡 파일 /assets/rc2-bgm*.mp3를 fetch로 받아서 connect-src 'self' — 그 밖엔 서버에 아무것도 안 보냄)
const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHARE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: https://open.api.nexon.com; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const shareHead = () => ({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'content-security-policy': SHARE_CSP });
async function shareView(req, env, ctx, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD', ...noStore() } });
  const id = url.pathname.slice(3);
  let row = null;
  if (SHARE_ID.test(id) && env.DB) {
    try { await ensureShareSchema(env.DB); row = await env.DB.prepare('SELECT id, title, data, exp FROM share_links WHERE id = ?1').bind(id).first(); } catch (e) { row = null; }
  }
  if (!row || row.exp < Date.now()) {
    if (row) ctx.waitUntil(env.DB.prepare('DELETE FROM share_links WHERE id = ?1').bind(id).run().catch(() => {})); // 기간 지난 링크는 열어 볼 때도 지움
    return new Response(shareGoneHtml(), { status: 404, headers: shareHead() });
  }
  if (req.method === 'GET' && !SHARE_BOT.test(req.headers.get('User-Agent') || '')) ctx.waitUntil(env.DB.prepare('UPDATE share_links SET views = views + 1 WHERE id = ?1').bind(id).run().catch(() => {}));
  return new Response(shareHtml(row, url), { status: 200, headers: shareHead() });
}
function shareHtml(row, url) {
  const v = shareParse(row.data) || {}, n = x => (Number.isFinite(+x) ? Math.round(+x) : 0);
  // 미리보기: 디스코드 등은 작은 그림 카드(제목 · 짧은 설명 · 오른쪽 정사각 그림). 그 해 그림이 없으면 사이트 그림(가로)으로 큰 카드
  const og = v.film === 7 && v.Y === 2026 ? '/r/a/recap2026.d2e5426bc4.jpg' : SHARE_OG[n(v.Y)];
  const img = url.origin + (og || '/og.png'), iw = og ? 600 : 1200, ih = og ? 600 : 630, card = og ? 'summary' : 'summary_large_image';
  const t = escH(row.title), d = escH(shareDescription(v)), alt = escH(n(v.Y) + (v.film === 7 ? ' 메푸리 결산' : ' 메푸리 연말정산'));
  // JSON을 <script type="application/json">에 안전하게: </script>·<!--·줄 구분 문자를 바꿔 씀
  const data = row.data.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${t}</title>
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="description" content="${d}">
<meta property="og:type" content="website"><meta property="og:site_name" content="메푸리"><meta property="og:title" content="${t}"><meta property="og:description" content="${d}">
<meta property="og:image" content="${img}"><meta property="og:image:width" content="${iw}"><meta property="og:image:height" content="${ih}"><meta property="og:image:alt" content="${alt}"><meta property="og:url" content="${url.origin}/r/${row.id}">
<meta name="twitter:card" content="${card}"><meta name="twitter:title" content="${t}"><meta name="twitter:description" content="${d}"><meta name="twitter:image" content="${img}">
<meta name="theme-color" content="#F68600"><link rel="icon" href="/favicon.ico">
${v.film === 7 ? '' : `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700;800;900&display=swap">
<link rel="stylesheet" href="${SHARE_VIEW.css}">`}
<script id="rc-snap" type="application/json">${data}</script>
<script src="${v.film === 7 ? SHARE_RECAP : SHARE_VIEW.js}" defer></script>
</head><body><noscript><p style="padding:24px;font-family:sans-serif">결산을 보려면 자바스크립트를 켜 주세요. <a href="/">메푸리 열기</a></p></noscript></body></html>`;
}
function shareGoneHtml() {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>없거나 기간이 지난 링크예요 · 메푸리</title><meta name="robots" content="noindex,nofollow"><link rel="icon" href="/favicon.ico">
<style>:root{color-scheme:light dark;--bg:#F1F4F6;--card:#fff;--text:#1E3043;--sub:#6C7784;--bd:rgba(0,0,0,.08)}@media (prefers-color-scheme:dark){:root{color-scheme:dark;color-scheme:only dark;--bg:#14161B;--card:#1E2128;--text:#ECEEF2;--sub:#A3ABB6;--bd:rgba(255,255,255,.07)}}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;box-sizing:border-box;background:var(--bg);color:var(--text);font-family:"Noto Sans KR",system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;word-break:keep-all}
main{width:min(380px,100%);padding:28px 24px;border-radius:20px;background:var(--card);border:1px solid var(--bd);text-align:center}
b{display:block;font-size:13px;font-weight:800;letter-spacing:.06em;color:#F68600}h1{margin:10px 0 8px;font-size:21px}p{margin:0;font-size:14px;line-height:1.6;color:var(--sub)}
a{display:inline-flex;align-items:center;height:44px;margin-top:20px;padding:0 20px;border-radius:999px;background:#F68600;color:#fff;font-weight:800;text-decoration:none}</style></head>
<body><main><b>MEPURI</b><h1>없거나 기간이 지난 링크예요</h1><p>결산 공유 링크는 만든 날부터 ${SHARE_DAYS}일 동안만 볼 수 있어요.<br>만든 사람이 지웠을 수도 있어요.</p><a href="/">메푸리에서 내 결산 보기</a></main></body></html>`;
}

// ── 방문 통계 → visit-stats.js (수집 · 2단 저장 · 날짜별 요약 · 관리 화면 숫자) ──
import { statBeacon, statAdmin, ensureStatSchema } from './visit-stats.js';
// 한국 시간 날짜 'YYYY.MM.DD' (add: 며칠 뒤/앞) — 공유 링크가 씀
function kstDay(add, at) {
  const t = new Date((at ?? Date.now()) + 9 * 3600000 + (add || 0) * 86400000);
  return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`;
}

let priceSchemaReady = false;
async function ensurePriceSchema(db) {
  if (priceSchemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS loot_prices (
      d TEXT NOT NULL, item TEXT NOT NULL, price REAL NOT NULL, updated_at TEXT, PRIMARY KEY (d, item))`),
    db.prepare('CREATE TABLE IF NOT EXISTS admin_fail (ip TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS site_conf (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT)'),
  ]);
  priceSchemaReady = true;
}

// 표가 없으면 만들기 (처음 한 번만 실제로 실행됨)
let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, google_sub TEXT NOT NULL UNIQUE,
      email TEXT, name TEXT, picture TEXT, created_at TEXT, last_login TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT, expires_at TEXT NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_state (
      user_id INTEGER PRIMARY KEY, data TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, updated_at TEXT)`),
  ]);
  schemaReady = true;
}

async function sessionUser(req, env) {
  const t = readCookie(req, SESSION_COOKIE);
  if (!t) return null;
  return env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.picture FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`
  ).bind(await sha256(t), new Date().toISOString()).first();
}

const publicUser = u => ({ name: u.name || '', email: u.email || '', picture: u.picture || '' });
const noStore = () => ({ 'cache-control': 'no-store' });
const cookie = (v, maxAge) => `${SESSION_COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

function readCookie(req, name) {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function readJson(req, max) {
  const text = await req.text();
  if (text.length > max) throw new HttpError(413, 'TOO_BIG', '요청이 너무 커요');
  let o; try { o = JSON.parse(text || '{}'); } catch { throw new HttpError(400, 'JSON', '잘못된 요청이에요'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new HttpError(400, 'JSON', '잘못된 요청이에요'); // null·숫자·배열 막기 (V5)
  return o;
}

function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return b64url(b);
}
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}
function b64url(bytes) {
  let s = ''; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, ch => ch.charCodeAt(0));
}

// 구글 로그인 토큰(JWT) 확인: 구글 서명 + 우리 앱용 + 만료 안 됨
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
let certCache = { at: 0, keys: [] };
async function googleKeys(force) {
  if (!force && certCache.keys.length && Date.now() - certCache.at < 60 * 60 * 1000) return certCache.keys;
  const r = await fetch(GOOGLE_CERTS);
  if (!r.ok) throw new HttpError(502, 'GOOGLE', '구글 서버에 연결하지 못했어요');
  certCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return certCache.keys;
}
export async function verifyGoogleIdToken(token, clientId) {
  const bad = () => new HttpError(401, 'TOKEN', '구글 로그인 확인에 실패했어요. 다시 시도해 주세요');
  const parts = token.split('.');
  if (parts.length !== 3) throw bad();
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(unb64url(parts[1])));
  } catch { throw bad(); }
  if (header.alg !== 'RS256' || !header.kid) throw bad();
  let jwk = (await googleKeys(false)).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === header.kid); // 구글이 키를 바꿨을 수 있음
  if (!jwk) throw bad();
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64url(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw bad();
  const now = Math.floor(Date.now() / 1000);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) throw bad();
  if (claims.aud !== clientId) throw bad();
  if (!claims.exp || claims.exp < now - 60) throw bad();
  if (!claims.sub) throw bad();
  return claims;
}
