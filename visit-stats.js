/**
 * 메푸리 방문 통계 — worker.js가 불러 쓰는 모듈 (Cloudflare Worker · D1)
 *
 * 1) 신호 받기  POST /api/stat → statBeacon()  (응답은 늘 바로 204, 저장은 응답 뒤에)
 *    사이트가 보냄: { t:'pv'|'stay', v: 브라우저 무작위 번호, li: 로그인 중이면 1, nw: 첫 방문(pv만), s: 쓴 초(stay만),
 *                    e: 그날 쓴 화면·기능 비트(썼는지만, 횟수 없음), r: 다른 사이트에서 들어왔으면 그 도메인(pv만) }
 *    서버가 정함: 기기 종류 dv (1 PC · 2 모바일 · 3 태블릿 · 0 모름 — 브라우저 정보에서 이것만, 원문은 저장 안 함)
 *                 쓴 시간대 hb (신호를 받은 한국 시각의 '시', 24칸 비트)
 *    요청·쓰기는 예전과 같음: 신호 하나에 한 줄 UPSERT 한 번 (칸만 늘어남)
 *
 * 2) 저장 (2단)
 *    stat_vis  날짜·브라우저마다 한 줄 (번호는 해시로만, IP는 저장 안 함). 35일 지나면 지움 — 그날 요약을 만든 날만
 *    stat_day  날짜마다 한 줄, 숫자만 (브라우저 번호 없음 → 누구 것인지 알 수 없음). 계속 보관 (1년에 약 0.2MB)
 *    stat_acct 로그인한 계정마다 '최근 35일 중 쓴 날' (35칸 비트 하나 + 마지막으로 쓴 날) — 사람 기준 숫자에만 씀
 *              계정은 로그인 쿠키로 서버가 직접 확인 (사이트가 보낸 li는 '확인해 봐' 신호일 뿐). 계정마다 하루 한 번만 씀
 *              브라우저 번호와는 묶지 않음. 35일 안 쓰면 지우고, 계정을 삭제할 때 같이 지움 (worker.js)
 *
 * 3) 요약  어제 몫은 '그날 첫 신호'나 관리 화면을 열 때 한 번 만들어요 (cron 필요 없음). 빠진 날은 차례로 따라잡아요
 *          (처음 올렸을 때 예전 180일치도 이렇게 만들어요 — 한 번에 60일까지, 하루 이용자가 많으면 더 조금씩 나눠서)
 *          이미 만든 날은 덮지 않아요 (서버 두 곳이 같이 따라잡아도 먼저 만든 요약이 남음)
 *          기록이 시작되고 28일이 안 된 날은 창이 덜 차서 part:1 표시 (관리 화면 그래프에서 WAU·MAU 선을 안 그림)
 *
 * 4) 관리 화면  POST /api/admin/stats { days } → statAdmin()  (날짜별 요약 + 오늘 진행 중 + 최근 28일 자세히)
 *
 * 용어: 이용자 = 브라우저(무작위 번호) · 활성 = 그날 사이트를 열었거나 열어 둔 탭에서 쓴 브라우저
 *       WAU = 그날까지 7일 · MAU = 그날까지 28일 (목요일 초기화가 늘 4번 들어가게) · 사람 기준 = 로그인 안 한 브라우저 + 로그인 계정
 */

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|curl|wget|python|axios|node-fetch|undici|go-http|okhttp|java\/|phantom/i;
const STAY_MAX = 3 * 3600, DAY_ST = 12 * 3600; // 신호 하나 3시간 · 하루 12시간까지
export const RAW_DAYS = 35;  // stat_vis 보관 (일)
const RAW_HARD = 180;        // 요약이 밀려도 이보다 오래된 줄은 지움 (예전 보관 기간과 같음 — 처음 올릴 때 따라잡는 동안만 해당)
export const ACCT_ON = true; // 사람 기준(나안): false면 계정 '쓴 날'을 안 모으고 사람 기준은 '-' (끌 때는 처리방침의 그 줄도 빼고, D1에서 DELETE FROM stat_acct)
export const ACCT_DAYS = 35; // stat_acct 비트 칸 수 (최근 며칠)
const ACCT_MASK = 2 ** ACCT_DAYS - 1;
export const EV_N = 20;      // 화면·기능 비트 칸 수 (사이트 index.html의 STAT_VW·STAT_MD와 맞춤)
const SUM_VER = 1, CATCH_WORK = 50000; // 요약 판 · 따라잡을 때 한 번에 훑는 줄 수 한도 (무료 플랜 계산 시간 10ms 안에)
let CATCH_MAX = 60; // 한 번에 따라잡는 날 수 (테스트에서만 바꿈)
const SESSION_COOKIE = 'mp_sess'; // worker.js의 로그인 쿠키 이름과 같아야 해요
const ST_BINS = [10, 30, 60, 180, 300, 600, 1200, 1800, 3600, 7200]; // 사용 시간 칸 경계(초) → 11칸. 0~2 = 1분 미만 · 3~4 = 1~5분 · 5~ = 5분 이상
const DVI = { 1: 0, 2: 1, 3: 2 }; // dv → [PC, 모바일, 태블릿, 모름] 자리 (없으면 3)

// ── 날짜 (한국 시간 'YYYY.MM.DD') ──
const DAY = 86400000;
export function kstDay(add, at) {
  const t = new Date((at ?? Date.now()) + 9 * 3600000 + (add || 0) * DAY);
  return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`;
}
export const dayNo = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / DAY;
export function noDay(n) {
  const t = new Date(n * DAY);
  return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`;
}
const addDay = (d, k) => noDay(dayNo(d) + k);
const kstHour = at => new Date((at ?? Date.now()) + 9 * 3600000).getUTCHours();

// ── 1) 신호 받기 ──
export async function statBeacon(req, env, ctx, url) {
  if (req.method === 'POST' && env.DB) {
    try {
      const x = statGuard(req) ? await statRead(req, url) : null;
      if (x) ctx.waitUntil(statSave(env.DB, x, req).catch(() => {}));
    } catch (e) { /* 조용히 — 통계 때문에 사이트가 멈추면 안 됨 */ }
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

export async function statRead(req, url) {
  // 다른 사이트에서 보낸 건 안 셈. Origin이 없는 브라우저는 같은 사이트 표시(Sec-Fetch-Site·Referer)로 확인
  const og = req.headers.get('Origin');
  if (og ? og !== url.origin : !(req.headers.get('Sec-Fetch-Site') === 'same-origin' || (req.headers.get('Referer') || '').startsWith(url.origin + '/'))) return null;
  const ua = req.headers.get('User-Agent') || '';
  if (!ua || BOT.test(ua)) return null;
  if (+(req.headers.get('content-length') || 0) > 512) return null;
  const text = await req.text(); if (text.length > 512) return null;
  let o; try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const v = typeof o.v === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(o.v) ? o.v : null;
  if (!v) return null;
  const base = { v, li: o.li ? 1 : 0, e: Number.isInteger(o.e) && o.e > 0 && o.e < 2 ** EV_N ? o.e : 0, dv: devKind(req, ua), h: kstHour() };
  if (o.t === 'pv') return { ...base, t: 'pv', nw: o.nw ? 1 : 0, rf: refOf(o.r, ua) };
  if (o.t === 'stay') { const s = Math.round(Number(o.s)); return s >= 1 ? { ...base, t: 'stay', s: Math.min(s, STAY_MAX) } : null; }
  return null;
}

// 기기 종류: 크롬 계열이 보내는 Sec-CH-UA-Mobile과 브라우저 정보에서 PC·모바일·태블릿만 (원문은 안 남김)
// ※ 아이패드 사파리는 기본이 '데스크톱 모드'라 PC로 잡혀요
export function devKind(req, ua) {
  const m = req.headers.get('Sec-CH-UA-Mobile');
  if (/iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobile)/i.test(ua)) return 3;
  if (m === '?1' || /Mobi|iPhone|iPod|Windows Phone/i.test(ua)) return 2;
  if (m === '?0' || /Windows NT|Macintosh|X11|CrOS/i.test(ua)) return 1;
  return 0;
}

// 들어온 곳: 사이트가 보낸 도메인(주소 전체·검색어는 안 받음). 없으면 앱 안 브라우저 표시(카카오톡 등)만
const APPS = [[/KAKAOTALK/i, 'app:kakaotalk'], [/NAVER\(inapp/i, 'app:naver'], [/DaumApps/i, 'app:daum'], [/Instagram/i, 'app:instagram'],
  [/FBAN|FBAV/i, 'app:facebook'], [/\bLine\//, 'app:line'], [/everytimeApp/i, 'app:everytime']];
export function refOf(r, ua) {
  if (typeof r === 'string' && r) {
    const h = r.toLowerCase().replace(/^(www|m|mobile)\./, '');
    if (h.length <= 60 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) return h;
  }
  for (const [re, k] of APPS) if (re.test(ua || '')) return k;
  return null;
}

const HITS = new Map();
function statGuard(req) { // 접속 주소(IPv6는 /64)마다 1분 20번까지 — 넘으면 조용히 안 셈 (메모리에서만)
  const raw = req.headers.get('CF-Connecting-IP') || 'unknown';
  const ip = raw.includes(':') ? raw.split(':').slice(0, 4).join(':') : raw;
  const win = Math.floor(Date.now() / 60000);
  if (HITS.size > 5000) for (const [k, h] of HITS) if (h.win !== win) HITS.delete(k);
  let h = HITS.get(ip); if (!h || h.win !== win) { h = { win, n: 0 }; HITS.set(ip, h); }
  return ++h.n <= 20;
}

const PV_SQL = `INSERT INTO stat_vis (d, v, li, nw, pv, st, dv, hb, eb, rf) VALUES (?1, ?2, ?3, ?4, 1, 0, ?5, ?6, ?7, ?8)
  ON CONFLICT(d, v) DO UPDATE SET pv = pv + 1, li = MAX(li, ?3), nw = MAX(nw, ?4), dv = CASE WHEN dv = 0 THEN ?5 ELSE dv END,
  hb = hb | ?6, eb = eb | ?7, rf = COALESCE(rf, ?8)`;
const STAY_SQL = `INSERT INTO stat_vis (d, v, li, nw, pv, st, dv, hb, eb) VALUES (?1, ?2, ?3, 0, 0, MIN(?4, ?5), ?6, ?7, ?8)
  ON CONFLICT(d, v) DO UPDATE SET st = MIN(st + ?4, ?5), li = MAX(li, ?3), dv = CASE WHEN dv = 0 THEN ?6 ELSE dv END,
  hb = hb | ?7, eb = eb | ?8`;

export async function statSave(db, x, req, now = Date.now()) {
  await ensureStatSchema(db, now);
  const d = kstDay(0, now), v = (await sha256('mepuri-vid:' + x.v)).slice(0, 16), hb = 1 << x.h;
  if (x.t === 'pv') await db.prepare(PV_SQL).bind(d, v, x.li, x.nw, x.dv, hb, x.e, x.rf).run();
  else await db.prepare(STAY_SQL).bind(d, v, x.li, x.s, DAY_ST, x.dv, hb, x.e).run();
  if (ACCT_ON && x.li && req) await acctMark(db, req, dayNo(d));
  await statDaily(db, now);
}

// 사람 기준(로그인 계정): 로그인 쿠키 → 계정을 서버가 확인해서 '오늘 씀' 비트만 켬. 같은 날 두 번째부터는 안 씀
const ACCT_MEMO = new Map(); // 로그인 쿠키 해시 → 확인한 날 번호 (서버 메모리 — 같은 날 반복 확인 줄이기)
export async function acctMark(db, req, today) {
  const t = readCookie(req, SESSION_COOKIE);
  if (!t || t.length > 200) return;
  const h = await sha256(t);
  if (ACCT_MEMO.get(h) === today) return;
  try {
    await db.prepare(`INSERT INTO stat_acct (user_id, seen_d, seen)
      SELECT user_id, ?2, 1 FROM sessions WHERE token_hash = ?1 AND expires_at > ?3
      ON CONFLICT(user_id) DO UPDATE SET
        seen = CASE WHEN ?2 - seen_d >= ${ACCT_DAYS} THEN 1 ELSE ((seen << (?2 - seen_d)) | 1) & ${ACCT_MASK} END,
        seen_d = ?2
      WHERE ?2 > seen_d`).bind(h, today, new Date().toISOString()).run();
    if (ACCT_MEMO.size > 5000) ACCT_MEMO.clear();
    ACCT_MEMO.set(h, today); // 됐을 때만 기억 (D1이 잠깐 실패하면 다음 신호에 다시)
  } catch (e) { /* 로그인을 안 켠 서버(sessions 표 없음)면 조용히 */ }
}

// ── 2) 표 ──
let statReady = false;
export async function ensureStatSchema(db, now = Date.now()) {
  if (statReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS stat_vis (
      d TEXT NOT NULL, v TEXT NOT NULL, li INTEGER NOT NULL DEFAULT 0, nw INTEGER NOT NULL DEFAULT 0,
      pv INTEGER NOT NULL DEFAULT 0, st INTEGER NOT NULL DEFAULT 0, dv INTEGER NOT NULL DEFAULT 0,
      hb INTEGER NOT NULL DEFAULT 0, eb INTEGER NOT NULL DEFAULT 0, rf TEXT, PRIMARY KEY (d, v))`),
    db.prepare('CREATE TABLE IF NOT EXISTS stat_day (d TEXT PRIMARY KEY, ver INTEGER NOT NULL, j TEXT NOT NULL, at INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS stat_acct (user_id INTEGER PRIMARY KEY, seen_d INTEGER NOT NULL, seen INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS stat_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
    // 계정 '쓴 날' 기록을 시작한 날 = 이 버전이 처음 돈 날의 다음 날 (처음 돈 날엔 그 전에 로그인해서 온 사람이 계정 기록에 없어서)
    // 그 전 날이 낀 기간은 사람 기준을 '모름'으로
    db.prepare("INSERT INTO stat_meta (k, v) VALUES ('acct_since', ?1) ON CONFLICT(k) DO NOTHING").bind(String(dayNo(kstDay(0, now)) + 1)),
  ]);
  // 예전 표(칸 6개)에는 새 칸을 붙임 — 서버마다 처음 한 번만 확인
  const r = await db.prepare('PRAGMA table_info(stat_vis)').all();
  const have = new Set((r.results || []).map(c => c.name));
  for (const [c, def] of [['dv', 'INTEGER NOT NULL DEFAULT 0'], ['hb', 'INTEGER NOT NULL DEFAULT 0'], ['eb', 'INTEGER NOT NULL DEFAULT 0'], ['rf', 'TEXT']]) {
    if (have.has(c)) continue;
    try { await db.prepare(`ALTER TABLE stat_vis ADD COLUMN ${c} ${def}`).run(); }
    catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } // 다른 서버가 먼저 붙였으면 괜찮음
  }
  statReady = true;
}
export function _resetForTest() { statReady = false; ACCT_MEMO.clear(); HITS.clear(); SUM_MEMO.day = ''; SUM_MEMO.left = -1; SUM_MEMO.busy = false; }
export function _testLimits(o) { if (o.catchMax) CATCH_MAX = o.catchMax; }

// ── 3) 요약 ──
// 날짜 X의 요약 한 줄 (숫자만). byDay = Map(날짜 번호 → 그날 stat_vis 줄들), X−30일 ~ X일 줄이 있어야 해요
export function summarizeDay(byDay, X, o = {}) {
  const xN = dayNo(X), B = new Map(), day = byDay.get(xN) || [];
  for (let k = 0; k <= 30; k++) {
    for (const r of byDay.get(xN - k) || []) {
      let b = B.get(r.v); if (!b) B.set(r.v, b = { m: 0, l: 0, f: -1 });
      b.m |= 1 << k; if (r.li) b.l |= 1 << k; if (r.nw) b.f = k;
    }
  }
  // 그날
  const S = { d: X, a: day.length, n: 0, pv: 0, li: 0, c: 0, z: 0, b: 0, sn: 0, ss: 0, sm: 0, sh: new Array(11).fill(0), dv: [0, 0, 0, 0] };
  const hr = new Array(24).fill(0), ev = new Array(EV_N).fill(0), rf = {}, rn = {}, sts = [];
  for (const r of day) {
    const st = r.st || 0;
    if (r.nw) S.n++;
    S.pv += r.pv || 0;
    if (r.li) S.li++;
    if (!r.pv) S.c++;         // 열어 둔 탭으로만 (그날 새로 연 적 없음)
    if (!st) S.z++;           // 사용 시간 0초 (열기만 함)
    if (r.pv && st < 10) S.b++; // 바로 나감 (열고 10초 안 됨)
    if (st > 0) { S.sn++; S.ss += st; sts.push(st); S.sh[binOf(st)]++; }
    S.dv[DVI[r.dv] ?? 3]++;
    for (let h = 0; h < 24; h++) if (r.hb & (1 << h)) hr[h]++;
    for (let e = 0; e < EV_N; e++) if (r.eb & (1 << e)) ev[e]++;
    if (r.rf) { rf[r.rf] = (rf[r.rf] || 0) + 1; if (r.nw) rn[r.rf] = (rn[r.rf] || 0) + 1; }
  }
  S.sm = median(sts);
  if (hr.some(Boolean)) S.hr = hr;
  if (ev.some(Boolean)) S.ev = ev;
  if (Object.keys(rf).length) S.rf = top(rf, 8);
  if (Object.keys(rn).length) S.rn = top(rn, 5);
  // 그날로 끝나는 창: W1 = 0~6일 전, W0 = 7~13일 전, M = 0~27일 전
  const M7 = 0x7f, M28 = (1 << 28) - 1, M30 = (1 << 30) - 1;
  let w = 0, m = 0, wl = 0, ml = 0, kept = 0, churn = 0, w0 = 0, wn = 0, wb = 0;
  const wd = [0, 0, 0], md = [0, 0, 0, 0], c1 = [0, 0], c7 = [0, 0], c30 = [0, 0, 0];
  for (const b of B.values()) {
    const in1 = b.m & M7, in0 = (b.m >>> 7) & M7, inM = b.m & M28;
    if (in1) { w++; if (b.l & M7) wl++; const p = pop(in1); wd[p === 1 ? 0 : p <= 3 ? 1 : 2]++; }
    if (inM) { m++; if (b.l & M28) ml++; const p = pop(inM); md[p === 1 ? 0 : p <= 3 ? 1 : p <= 7 ? 2 : 3]++; }
    if (in0) { w0++; if (in1) kept++; else churn++; }
    const new1 = b.f >= 0 && b.f <= 6;
    if (in1 && new1) wn++; else if (in1 && !in0) wb++; // 복귀 = 이번 주에 왔는데 지난주엔 없었고 신규도 아님
    // 신규 코호트: 첫날 뒤 1·7·30일 안에 다시 왔나 (그날 기간이 다 찬 신규만)
    if (b.f === 1) { c1[0]++; if (b.m & 1) c1[1]++; }
    if (b.f === 7) { c7[0]++; if (b.m & M7) c7[1]++; }
    if (b.f === 30) { c30[0]++; if (b.m & M30) c30[1]++; if (b.l) c30[2]++; }
  }
  Object.assign(S, { w, m, wl, ml, k: kept, x: churn, w0, wn, wb, wd, md, c1, c7, c30 });
  // 사람 기준 (로그인 계정을 한 명으로): 계정 기록을 시작하기 전 날이 끼거나 비트가 창을 다 덮지 못하면 null(모름)
  if (o.acct) {
    const since = o.acctSince ?? -Infinity;
    const ad = acctCount(o.acct, xN, 1, since), aw = acctCount(o.acct, xN, 7, since), am = acctCount(o.acct, xN, 28, since);
    S.ad = ad; S.aw = aw; S.am = am;
    S.pd = ad == null ? null : S.a - S.li + ad;
    S.pw = aw == null ? null : w - wl + aw;
    S.pm = am == null ? null : m - ml + am;
  }
  S.jn = o.join || 0; S.sl = o.share || 0;
  if (o.from != null && xN - 27 < o.from) S.part = 1; // 기록이 시작되고 28일이 안 된 날: WAU·MAU·유지/복귀가 덜 찬 창으로 셈 (1년 그래프 앞쪽)
  return S;
}
export function summarize(rows, X, o) { return summarizeDay(groupByDay(rows), X, o); }

export function groupByDay(rows) {
  const by = new Map();
  for (const r of rows) { const n = dayNo(r.d); let a = by.get(n); if (!a) by.set(n, a = []); a.push(r); }
  return by;
}
// 창 [X−win+1, X]에 쓴 계정 수. 비트 k = (마지막으로 쓴 날 − k)일. since = 계정 기록을 시작한 날 번호
export function acctCount(list, xN, win, since = -Infinity) {
  const lo = xN - win + 1; let n = 0;
  if (lo < since) return null;           // 기록을 시작하기 전 날이 낌 → 모름
  for (const a of list) {
    const sd = a.seen_d;
    if (sd < lo) continue;               // 창이 시작하기 전에 마지막으로 씀 → 창 안엔 없음
    if (sd - lo >= ACCT_DAYS) return null; // 비트가 창 앞쪽을 못 덮음 → 모름
    const from = Math.max(0, sd - xN), to = sd - lo;
    if (Math.floor(a.seen / 2 ** from) % 2 ** (to - from + 1)) n++;
  }
  return n;
}
function binOf(s) { let i = 0; while (i < ST_BINS.length && s >= ST_BINS[i]) i++; return i; }
function pop(x) { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
export function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), h = s.length >> 1;
  return s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2);
}
function top(obj, n) {
  const e = Object.entries(obj).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)), out = Object.fromEntries(e.slice(0, n));
  const rest = e.slice(n).reduce((s, x) => s + x[1], 0);
  if (rest) out['_'] = rest; // 나머지 합 ('기타')
  return out;
}

// 어제까지 빠진 요약을 차례로 만들고, 다 쓴 줄을 지움. 남은 날 수를 돌려줌
export async function statCatchUp(db, now = Date.now()) {
  await ensureStatSchema(db, now);
  const yest = kstDay(-1, now);
  const sd = await db.prepare('SELECT MIN(d) AS a, MAX(d) AS b FROM stat_day').first();
  const last = sd?.b || null;
  let start = last ? addDay(last, 1) : (await db.prepare('SELECT MIN(d) AS d FROM stat_vis').first())?.d || null;
  if (!start || start > yest) { await statPrune(db, last, now); return 0; }
  const from = dayNo(sd?.a || start); // 기록이 시작된 날 — 그 전 기록이 없어서 28일 창이 덜 찬 날은 part 표시
  let end = addDay(start, CATCH_MAX - 1); if (end > yest) end = yest;
  // 하루 이용자가 많으면 한 번에 만드는 날 수를 줄임 (요약 하루 = 31일치 줄을 훑음). 개수만 먼저 세서 필요한 만큼만 읽음
  const cnt = (await db.prepare('SELECT COUNT(*) AS n FROM stat_vis WHERE d >= ?1 AND d <= ?2').bind(addDay(start, -30), end).first())?.n || 0;
  const per = Math.max(1, cnt / (dayNo(end) - dayNo(start) + 31));
  const can = Math.max(1, Math.min(CATCH_MAX, Math.floor(CATCH_WORK / (31 * per))));
  if (dayNo(end) - dayNo(start) + 1 > can) end = addDay(start, can - 1);
  const rows = (await db.prepare('SELECT d, v, li, nw, pv, st, dv, hb, eb, rf FROM stat_vis WHERE d >= ?1 AND d <= ?2')
    .bind(addDay(start, -30), end).all()).results || [];
  const byDay = groupByDay(rows), { acct, since } = await acctInfo(db);
  const join = await countByDay(db, 'SELECT created_at AS t FROM users WHERE created_at >= ?1 AND created_at < ?2', start, end, true);
  const share = await countByDay(db, 'SELECT at AS t FROM share_links WHERE at >= ?1 AND at < ?2', start, end, false);
  // 25일씩 계산해서 바로 넣음 (D1 한 질의 매개변수 100개 · 중간에 끊겨도 만든 만큼은 남게)
  // 이미 있는 날은 덮지 않음: 지난 날 요약은 처음 만든 게 맞고, 다른 서버가 늦게 읽어서(이미 지운 줄로) 만든 0이 덮으면 안 되니까.
  // 요약 판(ver)이 올라간 것만 바꿈
  for (let n = dayNo(start); n <= dayNo(end); n += 25) {
    const part = [];
    for (let k = n; k <= Math.min(n + 24, dayNo(end)); k++) { const d = noDay(k); part.push(summarizeDay(byDay, d, { acct, acctSince: since, from, join: join[d], share: share[d] })); }
    await db.prepare(`INSERT INTO stat_day (d, ver, j, at) VALUES ${part.map((_, k) => `(?${k * 4 + 1}, ?${k * 4 + 2}, ?${k * 4 + 3}, ?${k * 4 + 4})`).join(', ')}
      ON CONFLICT(d) DO UPDATE SET ver = excluded.ver, j = excluded.j, at = excluded.at WHERE excluded.ver > stat_day.ver`)
      .bind(...part.flatMap(s => [s.d, SUM_VER, JSON.stringify(s), now])).run();
  }
  await statPrune(db, end, now);
  return Math.max(0, dayNo(yest) - dayNo(end));
}
// 지우기: 브라우저별 줄은 35일 지나고 '다음 요약에 더는 안 쓰는' 것만 (요약이 밀려도 180일은 넘기지 않음) · 35일 안 쓴 계정 줄
async function statPrune(db, last, now) {
  const today = kstDay(0, now), keepFor = last ? addDay(last, -29) : today;
  let cut = addDay(today, -RAW_DAYS); if (keepFor < cut) cut = keepFor;
  const hard = addDay(today, -RAW_HARD); if (cut < hard) cut = hard;
  await db.batch([
    db.prepare('DELETE FROM stat_vis WHERE d < ?1').bind(cut),
    db.prepare('DELETE FROM stat_acct WHERE seen_d < ?1').bind(dayNo(today) - ACCT_DAYS + 1),
  ]);
}
// 계정 '쓴 날' 목록 + 기록을 시작한 날 번호
async function acctInfo(db) {
  if (!ACCT_ON) return { acct: null, since: Infinity }; // 나안 꺼짐 → 요약에 사람 기준 칸 없음
  let acct = [], since = Infinity;
  try { acct = (await db.prepare('SELECT seen_d, seen FROM stat_acct').all()).results || []; } catch (e) { /* 표 없음 */ }
  try { const r = await db.prepare("SELECT v FROM stat_meta WHERE k = 'acct_since'").first(); if (r && Number.isFinite(+r.v)) since = +r.v; } catch (e) { /* 표 없음 */ }
  return { acct, since };
}
// 표의 시각 칸을 한국 날짜별 개수로 (표가 없으면 빈 칸) — iso: ISO 문자열 칸이면 true, 밀리초 숫자 칸이면 false
async function countByDay(db, sql, from, to, iso) {
  const a = dayNo(from) * DAY - 9 * 3600000, b = (dayNo(to) + 1) * DAY - 9 * 3600000, out = {};
  try {
    const r = await db.prepare(sql).bind(iso ? new Date(a).toISOString() : a, iso ? new Date(b).toISOString() : b).all();
    for (const x of r.results || []) { const t = iso ? Date.parse(x.t) : Number(x.t); if (Number.isFinite(t)) { const k = kstDay(0, t); out[k] = (out[k] || 0) + 1; } }
  } catch (e) { /* 표 없음 */ }
  return out;
}

// '그날 첫 신호'에 어제 몫 요약 (서버마다 하루 한 번 확인, 밀린 날이 남아 있으면 다음 신호에 이어서)
const SUM_MEMO = { day: '', left: -1, busy: false };
async function statDaily(db, now) {
  const today = kstDay(0, now);
  if (SUM_MEMO.busy || (SUM_MEMO.day === today && SUM_MEMO.left === 0)) return;
  SUM_MEMO.busy = true;
  try { SUM_MEMO.left = await statCatchUp(db, now); SUM_MEMO.day = today; } finally { SUM_MEMO.busy = false; }
}

// ── 4) 관리 화면 ──
export async function statAdmin(db, body, now = Date.now()) {
  await ensureStatSchema(db, now);
  // 따라잡기가 실패해도(D1 잠깐 오류 등) 이미 있는 요약으로 화면은 보여 줌 — pending -1 = '요약 만들다 문제'
  let pending = 0; try { pending = await statCatchUp(db, now); } catch (e) { pending = -1; }
  const days = [7, 30, 90, 365].includes(+body.days) ? +body.days : 30;
  const today = kstDay(0, now);
  const sr = (await db.prepare('SELECT j FROM stat_day WHERE d >= ?1 ORDER BY d').bind(kstDay(-Math.max(days, 120) - 1, now)).all()).results || [];
  const sums = []; for (const r of sr) { try { sums.push(JSON.parse(r.j)); } catch (e) { /* 깨진 줄은 건너뜀 */ } }
  const raw = (await db.prepare('SELECT d, v, li, nw, pv, st, dv, hb, eb, rf FROM stat_vis WHERE d >= ?1').bind(kstDay(-30, now)).all()).results || [];
  const byDay = groupByDay(raw), { acct, since } = await acctInfo(db);
  const first = (await db.prepare('SELECT MIN(d) AS a FROM stat_day').first())?.a || (await db.prepare('SELECT MIN(d) AS a FROM stat_vis').first())?.a || today;
  const jt = await countByDay(db, 'SELECT created_at AS t FROM users WHERE created_at >= ?1 AND created_at < ?2', today, today, true);
  let users = 0; try { users = (await db.prepare('SELECT COUNT(*) AS n FROM users').first())?.n || 0; } catch (e) { /* 로그인 꺼짐 */ }
  return {
    today, days, sums, users, pending,
    live: summarizeDay(byDay, today, { acct, acctSince: since, from: dayNo(first), join: jt[today] }), // 오늘 (진행 중)
    win: windowDetail(byDay, today),                             // 최근 28일 (오늘 포함) 기기·유입·시간대·화면/기능
    s7: stayWindow(byDay, kstDay(-1, now), 7),                   // 지난 7일 (어제까지) 사용 시간
    cfg: { idle: 180, raw: RAW_DAYS, acct: ACCT_DAYS, ev: EV_N },
  };
}
export function windowDetail(byDay, X, win = 28) {
  const xN = dayNo(X), br = new Map(), hr = new Array(24).fill(0), rf = {}, rn = {};
  for (let k = 0; k < win; k++) {
    for (const r of byDay.get(xN - k) || []) {
      let b = br.get(r.v); if (!b) br.set(r.v, b = { dv: 0, eb: 0 });
      if (r.dv && !b.dv) b.dv = r.dv; b.eb |= r.eb || 0;
      for (let h = 0; h < 24; h++) if (r.hb & (1 << h)) hr[h]++;
      if (r.rf) { rf[r.rf] = (rf[r.rf] || 0) + 1; if (r.nw) rn[r.rf] = (rn[r.rf] || 0) + 1; }
    }
  }
  const dv = [0, 0, 0, 0], ev = new Array(EV_N).fill(0);
  for (const b of br.values()) { dv[DVI[b.dv] ?? 3]++; for (let e = 0; e < EV_N; e++) if (b.eb & (1 << e)) ev[e]++; }
  return { n: br.size, dv, ev, hr, rf: top(rf, 10), rn: top(rn, 6) };
}
export function stayWindow(byDay, X, win) {
  const xN = dayNo(X), a = []; let z = 0, n = 0;
  for (let k = 0; k < win; k++) for (const r of byDay.get(xN - k) || []) { n++; if (r.st > 0) a.push(r.st); else z++; }
  const b3 = [0, 0, 0]; for (const s of a) b3[s < 60 ? 0 : s < 300 ? 1 : 2]++;
  return { n, z, sn: a.length, ss: a.reduce((x, y) => x + y, 0), sm: median(a), b3 };
}

// ── 도우미 (worker.js와 같은 방식) ──
function readCookie(req, name) {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
async function sha256(text) { // worker.js와 똑같이 (해시 값이 같아야 예전 줄·로그인 쿠키와 맞음)
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let s = ''; for (const x of d) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
