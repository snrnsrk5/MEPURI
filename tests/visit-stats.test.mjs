// 방문 통계 모듈(visit-stats.js) 테스트 — node --test tests/visit-stats.test.mjs  (Node 22.13 이상)
// D1은 tests/d1-shim.mjs(Node 내장 SQLite)로 흉내 내요. 인터넷·Cloudflare 필요 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-shim.mjs';
import * as VS from '../visit-stats.js';

const X = '2026.12.10', xN = VS.dayNo(X);
const dd = k => VS.noDay(xN - k);
const row = (k, v, o = {}) => ({ d: dd(k), v, li: 0, nw: 0, pv: 0, st: 0, dv: 0, hb: 0, eb: 0, rf: null, ...o });
const NOON = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 3); // 그날 한국 시간 낮 12시
async function sha(t) { // visit-stats.js·worker.js와 같은 해시 (base64url)
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const fresh = () => { VS._resetForTest(); return makeD1(); };
const OLD_TABLE = `CREATE TABLE stat_vis (d TEXT NOT NULL, v TEXT NOT NULL, li INTEGER NOT NULL DEFAULT 0, nw INTEGER NOT NULL DEFAULT 0,
  pv INTEGER NOT NULL DEFAULT 0, st INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (d, v))`;

// 손으로 계산한 시나리오 (X일 기준, k = 며칠 전)
function scenario() {
  const R = [];
  for (let k = 0; k <= 13; k++) R.push(row(k, 'A', { li: 1, nw: k === 13 ? 1 : 0, pv: 1, st: 300, dv: 1, hb: 1 << 20, eb: 1 | (1 << 16) })); // 매일 온 로그인 사용자
  R.push(row(7, 'B', { nw: 1, pv: 1, dv: 2 }), row(3, 'B', { pv: 2, st: 50, dv: 2 }));                    // 7일 전 신규 → 3일 전 다시
  R.push(row(1, 'C', { nw: 1, pv: 1, st: 20, dv: 2 }), row(0, 'C', { pv: 0, st: 400, dv: 2 }));           // 어제 신규 → 오늘 열어 둔 탭으로
  R.push(row(10, 'D', { pv: 1, st: 30 }));                                                                // 지난주만 → 이탈
  R.push(row(30, 'E', { nw: 1, pv: 1 }), row(25, 'E', { li: 1, pv: 1 }), row(20, 'E', { pv: 1, st: 100 })); // 30일 전 신규, 로그인함
  R.push(row(0, 'F', { nw: 1, pv: 1, st: 5, dv: 3, hb: 1 << 9, eb: 2, rf: 'google.com' }));              // 오늘 신규, 바로 나감
  R.push(row(0, 'G', { li: 1, pv: 1, st: 0, rf: 'app:kakaotalk' }));                                      // 오래만에 복귀, 0초
  R.push(row(40, 'H', { nw: 1, pv: 1, st: 999 }));                                                        // 창 밖 (무시)
  return R;
}

test('summarize: 그날·창·코호트 숫자가 손 계산과 같음', () => {
  const S = VS.summarize(scenario(), X);
  assert.equal(S.d, X);
  assert.deepEqual([S.a, S.n, S.pv, S.li, S.c, S.z, S.b], [4, 1, 3, 2, 1, 1, 2]);
  assert.deepEqual([S.sn, S.ss, S.sm], [3, 705, 300]);
  assert.equal(S.sh[0], 1); assert.equal(S.sh[5], 2); assert.equal(S.sh.reduce((a, b) => a + b, 0), 3);
  assert.deepEqual(S.dv, [1, 1, 1, 1]);
  assert.equal(S.hr[20], 1); assert.equal(S.hr[9], 1); assert.equal(S.hr.reduce((a, b) => a + b, 0), 2);
  assert.equal(S.ev[0], 1); assert.equal(S.ev[16], 1); assert.equal(S.ev[1], 1);
  assert.deepEqual(S.rf, { 'app:kakaotalk': 1, 'google.com': 1 });
  assert.deepEqual(S.rn, { 'google.com': 1 });
  assert.deepEqual([S.w, S.m, S.wl, S.ml], [5, 7, 2, 3]);
  assert.deepEqual([S.w0, S.k, S.x, S.wn, S.wb], [3, 2, 1, 2, 1]);
  assert.equal(S.k + S.wn + S.wb, S.w, 'WAU = 유지 + 신규 + 복귀');
  assert.deepEqual(S.wd, [3, 1, 1]);
  assert.deepEqual(S.md, [3, 3, 0, 1]);
  assert.deepEqual(S.c1, [1, 1]); assert.deepEqual(S.c7, [1, 1]); assert.deepEqual(S.c30, [1, 1, 1]);
  assert.equal(S.ad, undefined, '계정 목록을 안 주면 사람 기준 칸 없음');
});

test('summarize: 사람 기준 = 로그인 안 한 브라우저 + 계정', () => {
  const acct = [{ seen_d: xN, seen: 1 }, { seen_d: xN - 3, seen: 0b1001 }, { seen_d: xN - 20, seen: 1 }, { seen_d: xN - 40, seen: 1 }];
  const S = VS.summarize(scenario(), X, { acct, join: 2, share: 1 });
  assert.deepEqual([S.ad, S.aw, S.am], [1, 2, 3]);
  assert.deepEqual([S.pd, S.pw, S.pm], [3, 5, 7]);
  assert.deepEqual([S.jn, S.sl], [2, 1]);
  // 계정 기록을 6일 전부터 시작했다면: 하루·7일은 셈, 28일은 그 전 날이 껴서 모름
  const T = VS.summarize(scenario(), X, { acct, acctSince: xN - 6 });
  assert.deepEqual([T.ad, T.aw, T.am], [1, 2, null]);
  assert.deepEqual([T.pd, T.pw, T.pm], [3, 5, null]);
  assert.equal(VS.summarize(scenario(), X, { acct, acctSince: xN + 1 }).pd, null, "기록 시작 전 날");
});

test('acctCount: 비트가 창을 다 못 덮으면 null(모름)', () => {
  assert.equal(VS.acctCount([{ seen_d: xN + 10, seen: 1 }], xN, 28), null);
  assert.equal(VS.acctCount([{ seen_d: xN + 7, seen: 1 << 7 }], xN, 28), 1); // 7일 뒤 기준 비트 7 = X일
  assert.equal(VS.acctCount([{ seen_d: xN + 7, seen: 1 }], xN, 1), 0);
  assert.equal(VS.acctCount([], xN, 7), 0);
});

test('median·devKind·refOf', () => {
  assert.equal(VS.median([]), 0); assert.equal(VS.median([5, 1, 9]), 5); assert.equal(VS.median([1, 2, 3, 10]), 3);
  const h = (ua, m) => VS.devKind({ headers: new Headers(m ? { 'Sec-CH-UA-Mobile': m } : {}) }, ua);
  assert.equal(h('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36', '?0'), 1);
  assert.equal(h('Mozilla/5.0 (Linux; Android 10; K) Chrome/130 Mobile Safari/537.36', '?1'), 2);
  assert.equal(h('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 KAKAOTALK 10.8'), 2);
  assert.equal(h('Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/130 Safari/537.36', '?0'), 3);
  assert.equal(h('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), 3);
  assert.equal(h('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'), 1);
  assert.equal(h('SomethingElse/1.0'), 0);
  assert.equal(VS.refOf('www.Google.com', ''), 'google.com');
  assert.equal(VS.refOf('m.dcinside.com', ''), 'dcinside.com');
  assert.equal(VS.refOf('https://evil.com/?q=x', ''), null, '주소 전체는 안 받음');
  assert.equal(VS.refOf('', 'Mozilla/5.0 (iPhone) KAKAOTALK 10.8'), 'app:kakaotalk');
  assert.equal(VS.refOf(undefined, 'Mozilla/5.0 (Linux; Android 14) NAVER(inapp; search; 1000; 12.1.1)'), 'app:naver');
  assert.equal(VS.refOf('localhost', ''), null);
});

test('statRead: 같은 사이트·봇 거르기, 새 값(li·e·r·기기·시간대) 읽기', async () => {
  const url = new URL('https://mepuri.example/api/stat');
  const mk = (body, h = {}) => new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { Origin: url.origin, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130', ...h } });
  const v = 'abcdef0123456789abcdef01';
  const pv = await VS.statRead(mk({ t: 'pv', v, li: 1, nw: 1, e: 5, r: 'www.inven.co.kr' }), url);
  assert.equal(pv.t, 'pv'); assert.equal(pv.li, 1); assert.equal(pv.nw, 1); assert.equal(pv.e, 5); assert.equal(pv.rf, 'inven.co.kr'); assert.equal(pv.dv, 1);
  assert.ok(pv.h >= 0 && pv.h < 24);
  const st = await VS.statRead(mk({ t: 'stay', v, s: 99999, e: 2 ** 25 }), url);
  assert.equal(st.s, 3 * 3600, '신호 하나 3시간까지'); assert.equal(st.e, 0, '칸 밖 비트는 버림'); assert.equal(st.li, 0);
  assert.equal(await VS.statRead(mk({ t: 'pv', v }, { Origin: 'https://other.example' }), url), null);
  assert.equal(await VS.statRead(mk({ t: 'pv', v }, { 'User-Agent': 'Googlebot/2.1' }), url), null);
  assert.equal(await VS.statRead(mk({ t: 'pv', v: 'short' }), url), null);
  assert.equal(await VS.statRead(mk({ t: 'stay', v, s: 0 }), url), null);
});

test('ensureStatSchema: 예전 표(칸 6개)에 새 칸을 붙이고 예전 줄은 그대로', async () => {
  const db = fresh();
  await db.prepare(OLD_TABLE).run(); // 예전 서버 표 (D1처럼 한 문장씩)
  await db.prepare("INSERT INTO stat_vis (d, v, li, nw, pv, st) VALUES ('2026.12.01', 'old1', 1, 0, 3, 120)").run();
  await VS.ensureStatSchema(db);
  const cols = (await db.prepare('PRAGMA table_info(stat_vis)').all()).results.map(c => c.name);
  for (const c of ['dv', 'hb', 'eb', 'rf']) assert.ok(cols.includes(c), c);
  const r = await db.prepare("SELECT * FROM stat_vis WHERE v = 'old1'").first();
  assert.deepEqual([r.pv, r.st, r.li, r.dv, r.hb, r.eb, r.rf], [3, 120, 1, 0, 0, 0, null]);
  VS._resetForTest(); await VS.ensureStatSchema(db); // 두 번 해도 괜찮음
  // 계정 기록 시작일은 처음 한 번만 적힘
  const since = (await db.prepare("SELECT v FROM stat_meta WHERE k = 'acct_since'").first()).v;
  VS._resetForTest(); await VS.ensureStatSchema(db, Date.now() + 5 * 864e5);
  assert.equal((await db.prepare("SELECT v FROM stat_meta WHERE k = 'acct_since'").first()).v, since);
});

test('statSave: 조회·사용 시간이 한 줄에 합쳐지고, 쓰기는 신호마다 한 번', async () => {
  const db = fresh(), now = NOON(X);
  const base = { v: 'abcdef0123456789abcdef01', dv: 2, e: 1, h: 21 };
  await VS.statSave(db, { ...base, t: 'pv', li: 0, nw: 1, rf: 'google.com' }, null, now);
  await VS.statSave(db, { ...base, t: 'stay', li: 1, s: 120, e: 1 << 16, h: 22 }, null, now);
  await VS.statSave(db, { ...base, t: 'pv', li: 0, nw: 0, rf: 'naver.com', h: 22 }, null, now);
  const r = await db.prepare('SELECT * FROM stat_vis').all();
  assert.equal(r.results.length, 1);
  const x = r.results[0];
  assert.equal(x.d, X); assert.equal(x.v.length, 16);
  assert.deepEqual([x.pv, x.st, x.li, x.nw, x.dv, x.hb, x.eb, x.rf], [2, 120, 1, 1, 2, (1 << 21) | (1 << 22), 1 | (1 << 16), 'google.com']);
  // 예전 서버와 같은 해시 (이어서 셈)
  assert.equal(x.v, (await sha('mepuri-vid:' + base.v)).slice(0, 16));
});

test('acctMark: 로그인 쿠키로 계정 확인, 하루 한 번, 35일 넘으면 새로', async () => {
  const db = fresh();
  await VS.ensureStatSchema(db);
  await db.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT, expires_at TEXT NOT NULL)');
  await db.prepare('INSERT INTO sessions VALUES (?1, 7, ?2, ?3)').bind(await sha('tok-123'), new Date().toISOString(), new Date(Date.now() + 864e5).toISOString()).run();
  const req = new Request('https://x.example/api/stat', { headers: { Cookie: 'a=b; mp_sess=tok-123' } });
  const get = async () => db.prepare('SELECT user_id, seen_d, seen FROM stat_acct').all().then(r => r.results.map(x => ({ ...x })));
  await VS.acctMark(db, req, 1000);
  assert.deepEqual(await get(), [{ user_id: 7, seen_d: 1000, seen: 1 }]);
  VS._resetForTest(); // 서버 메모리가 비어도 같은 날은 안 바뀜 (WHERE)
  await VS.acctMark(db, req, 1000);
  assert.deepEqual(await get(), [{ user_id: 7, seen_d: 1000, seen: 1 }]);
  await VS.acctMark(db, req, 1002);
  assert.deepEqual(await get(), [{ user_id: 7, seen_d: 1002, seen: 0b101 }]);
  await VS.acctMark(db, req, 1002 + 40);
  assert.deepEqual(await get(), [{ user_id: 7, seen_d: 1042, seen: 1 }]);
  // 쿠키가 없거나 틀리면 아무것도 안 함
  await VS.acctMark(db, new Request('https://x.example/', { headers: { Cookie: 'mp_sess=nope' } }), 1050);
  await VS.acctMark(db, new Request('https://x.example/'), 1050);
  assert.equal((await get()).length, 1);
  // sessions 표가 없는 서버(로그인 꺼짐)도 조용히
  const db2 = fresh(); await VS.ensureStatSchema(db2);
  await VS.acctMark(db2, req, 1000);
});

test('statCatchUp: 지난 기록으로 날짜별 요약을 만들고 35일 넘은 줄은 지움', async () => {
  const db = fresh(), today = X, now = NOON(today);
  // 예전 서버 표(칸 6개)에 50일치 기록
  await db.prepare(OLD_TABLE).run(); // 예전 서버 표 (D1처럼 한 문장씩)
  const all = [];
  for (let k = 50; k >= 1; k--) {
    for (let i = 0; i < 4; i++) {
      if ((k + i) % 3 === 0) continue; // 들쭉날쭉
      const r = { d: dd(k), v: 'b' + i, li: i === 0 ? 1 : 0, nw: k === 50 - i ? 1 : 0, pv: 1 + (k % 2), st: 30 * i + k };
      all.push(r);
      await db.prepare('INSERT INTO stat_vis (d, v, li, nw, pv, st) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(r.d, r.v, r.li, r.nw, r.pv, r.st).run();
    }
  }
  const left = await VS.statCatchUp(db, now);
  assert.equal(left, 0);
  const days = (await db.prepare('SELECT d FROM stat_day ORDER BY d').all()).results.map(r => r.d);
  assert.equal(days.length, 50); assert.equal(days[0], dd(50)); assert.equal(days.at(-1), dd(1));
  // 저장된 요약 = 그 자리에서 다시 계산한 것 (새 칸은 예전 줄이라 0)
  const full = all.map(r => ({ ...r, dv: 0, hb: 0, eb: 0, rf: null }));
  for (const k of [1, 7, 20, 31, 50]) {
    const j = JSON.parse((await db.prepare('SELECT j FROM stat_day WHERE d = ?1').bind(dd(k)).first()).j);
    const want = VS.summarize(full, dd(k), { acct: [], acctSince: xN + 1, from: xN - 50, join: 0, share: 0 });
    assert.deepEqual(j, JSON.parse(JSON.stringify(want)), dd(k));
    assert.equal(j.part, k > 23 ? 1 : undefined, dd(k) + ': 기록 시작 28일 안이면 part');
  }
  // 35일 넘은 브라우저별 줄은 지워짐, 그 안쪽은 남음
  const minD = (await db.prepare('SELECT MIN(d) AS d FROM stat_vis').first()).d;
  assert.ok(minD >= VS.noDay(xN - 35), minD);
  assert.ok(minD <= VS.noDay(xN - 33), minD);
  // 다시 해도 새로 만들 날 없음
  assert.equal(await VS.statCatchUp(db, now), 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM stat_day').first()).n, 50);
  // 다음 날: 하루만 더 만듦
  await VS.statCatchUp(db, NOON(VS.noDay(xN + 1)));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM stat_day').first()).n, 51);
});

test('statCatchUp: 여러 번에 나눠 따라잡아도 아직 안 쓴 줄은 안 지움', async () => {
  const db = fresh(), now = NOON(X);
  await VS.ensureStatSchema(db);
  const all = [];
  for (let k = 60; k >= 1; k--) for (const v of ['z', 'y']) {
    if (v === 'y' && k % 4) continue; // y는 4일에 한 번
    const r = { d: dd(k), v, li: 0, nw: k === 60 ? 1 : 0, pv: 1, st: k, dv: 0, hb: 0, eb: 0, rf: null };
    all.push(r);
    await db.prepare('INSERT INTO stat_vis (d, v, nw, pv, st) VALUES (?1, ?2, ?3, 1, ?4)').bind(r.d, v, r.nw, r.st).run();
  }
  // 40일 전까지만 요약이 있었던 것처럼 + 한 번에 10일씩만
  await db.prepare('INSERT INTO stat_day (d, ver, j, at) VALUES (?1, 1, ?2, 0)').bind(dd(40), JSON.stringify({ d: dd(40) })).run();
  VS._testLimits({ catchMax: 10 });
  try {
    assert.equal(await VS.statCatchUp(db, now), 29, '39일 전~30일 전 10일 만들고 29일 남음');
    assert.equal(await VS.statCatchUp(db, now), 19);
    assert.equal(await VS.statCatchUp(db, now), 9);
    assert.equal(await VS.statCatchUp(db, now), 0);
  } finally { VS._testLimits({ catchMax: 200 }); }
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM stat_day').first()).n, 40);
  for (const k of [39, 30, 29, 10, 1]) {
    const j = JSON.parse((await db.prepare('SELECT j FROM stat_day WHERE d = ?1').bind(dd(k)).first()).j);
    assert.deepEqual(j, JSON.parse(JSON.stringify(VS.summarize(all, dd(k), { acct: [], acctSince: xN + 1, from: xN - 40, join: 0, share: 0 }))), dd(k));
  }
  assert.ok((await db.prepare('SELECT MIN(d) AS d FROM stat_vis').first()).d >= dd(35));
});

test('statAdmin: 관리 화면 숫자 (요약 + 오늘 + 최근 28일)', async () => {
  const db = fresh(), now = NOON(X);
  await VS.ensureStatSchema(db);
  const R = scenario();
  for (const r of R) await db.prepare('INSERT INTO stat_vis (d, v, li, nw, pv, st, dv, hb, eb, rf) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
    .bind(r.d, r.v, r.li, r.nw, r.pv, r.st, r.dv, r.hb, r.eb, r.rf).run();
  const o = await VS.statAdmin(db, { days: 7 }, now);
  assert.equal(o.today, X); assert.equal(o.days, 7); assert.equal(o.pending, 0); assert.equal(o.users, 0);
  assert.equal(o.live.a, 4, '오늘 진행 중');
  assert.equal(o.sums.at(-1).d, dd(1));
  assert.equal(o.win.n, 7, '최근 28일 브라우저');
  assert.deepEqual(o.win.dv, [1, 2, 1, 3], 'PC A · 모바일 B·C · 태블릿 F · 모름 D·E·G');
  assert.equal(o.s7.sn > 0, true);
  assert.equal((await VS.statAdmin(db, { days: 999 }, now)).days, 30, '모르는 기간은 30일');
});

test('따라잡기 두 개가 겹쳐도 먼저 만든 요약을 0으로 덮지 않아요', async () => {
  const db = fresh(), now = NOON(X);
  await VS.ensureStatSchema(db, now);
  for (let k = 100; k >= 1; k--) for (const v of ['p', 'q']) if (v === 'p' || k % 3 === 0) await db.prepare('INSERT INTO stat_vis (d, v, nw, pv, st) VALUES (?1, ?2, ?3, 1, 60)').bind(dd(k), v, k === 100 ? 1 : 0).run();
  // B: 줄을 읽기 바로 전에 멈춤 → 그 사이 A가 다 만들고 지움 → B가 지워진 뒤의 줄로 계산해서 씀
  let release; const gate = new Promise(r => { release = r; });
  const slow = {
    ...db,
    prepare: (sql) => {
      const st = db.prepare(sql);
      if (!/^SELECT d, v, li/.test(sql)) return st;
      return { ...st, bind: (...a) => { const b = st.bind(...a); return { ...b, all: async () => { await gate; return b.all(); } }; } };
    },
  };
  const B = VS.statCatchUp(slow, now);
  await new Promise(r => setTimeout(r, 0));
  await VS.statCatchUp(db, now);                       // A
  const snap = (await db.prepare('SELECT d, j FROM stat_day ORDER BY d').all()).results.map(r => ({ ...r }));
  release(); await B;
  const after = (await db.prepare('SELECT d, j FROM stat_day ORDER BY d').all()).results.map(r => ({ ...r }));
  assert.ok(snap.length >= 60);
  for (const s of snap) assert.equal(after.find(x => x.d === s.d).j, s.j, s.d + ': 먼저 만든 요약 그대로');
});

test('사용 시간 줄이 먼저 생겨도 그날 첫 방문(nw)은 남아요', async () => {
  const db = fresh(), now = NOON(X), base = { v: 'abcdef0123456789abcdef01', dv: 1, e: 0, h: 20 };
  await VS.statSave(db, { ...base, t: 'stay', li: 0, s: 30 }, null, now);
  await VS.statSave(db, { ...base, t: 'pv', li: 0, nw: 1, rf: null }, null, now);
  const r = await db.prepare('SELECT nw, pv, st FROM stat_vis').first();
  assert.deepEqual([r.nw, r.pv, r.st], [1, 1, 30]);
});

test('acctMark: 쓰기가 실패하면 기억하지 않고 다음 신호에 다시 해요', async () => {
  const db = fresh(); await VS.ensureStatSchema(db);
  const req = new Request('https://x.example/api/stat', { headers: { Cookie: 'mp_sess=tok-9' } });
  await VS.acctMark(db, req, 2000); // sessions 표가 없어서 실패 → 기억 안 함
  await db.prepare('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT, expires_at TEXT NOT NULL)').run();
  await db.prepare('INSERT INTO sessions VALUES (?1, 3, ?2, ?3)').bind(await sha('tok-9'), new Date().toISOString(), new Date(Date.now() + 864e5).toISOString()).run();
  await VS.acctMark(db, req, 2000); // 같은 날이어도 다시 시도해서 들어감
  const r = await db.prepare('SELECT user_id, seen_d, seen FROM stat_acct').all();
  assert.deepEqual(r.results.map(x => ({ ...x })), [{ user_id: 3, seen_d: 2000, seen: 1 }]);
});

test('계정 기록 시작일은 처음 돈 날의 다음 날 (그날 앞서 로그인해 온 사람이 계정 기록에 없어서)', async () => {
  const db = fresh(), now = NOON(X);
  await VS.ensureStatSchema(db, now);
  assert.equal((await db.prepare("SELECT v FROM stat_meta WHERE k = 'acct_since'").first()).v, String(xN + 1));
  const o = await VS.statAdmin(db, {}, now);
  assert.equal(o.live.pd, null, '처음 돈 날 사람 기준은 모름');
});
