// 가짜 서버로 끝까지 확인 (방문 통계): 예전 표 → 새 칸·지난 요약 · 신호(기기·유입·시간대·화면/기능·로그인) · 관리 화면 숫자 · 계정 삭제 정리
//   1) node tools/seed-visit-stats.mjs --db <DB> --old          (예전 서버처럼 기록 채우기)
//   2) 저장소에 .dev.vars: ADMIN_PASSWORD=<아무 값> · GOOGLE_CLIENT_ID=<아무 값>  (가짜 서버 시험용, git에 안 올리기)
//   3) node tools/dev-server.mjs --port 8788 --db <DB>
//   4) node tests/visit-stats.e2e.mjs --url http://localhost:8788 --db <DB>
// 서버가 쓰는 DB 파일을 이 도구가 직접 읽고(확인) 가짜 계정·로그인 줄을 넣어요 (가짜 서버 DB에만 쓰세요)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto as crypto } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const a = process.argv.slice(2), opt = {};
for (let i = 0; i < a.length; i += 2) opt[a[i].replace(/^--/, '')] = a[i + 1];
if (!opt.url || !opt.db) { console.error('사용법: node tests/visit-stats.e2e.mjs --url http://localhost:8788 --db <D1 파일> [--root <저장소>]'); process.exit(2); }
const root = resolve(opt.root || join(dirname(fileURLToPath(import.meta.url)), '..'));
const vars = Object.fromEntries(readFileSync(join(root, '.dev.vars'), 'utf8').split(/\r?\n/).map(l => /^\s*([A-Z_]+)\s*=\s*(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2].trim()]));
assert.ok(vars.ADMIN_PASSWORD && vars.GOOGLE_CLIENT_ID, '.dev.vars에 ADMIN_PASSWORD·GOOGLE_CLIENT_ID가 있어야 해요');
const U = opt.url.replace(/\/$/, ''), db = new DatabaseSync(resolve(opt.db));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = async t => Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))).toString('base64url');
const kst = (add = 0) => { const t = new Date(Date.now() + 9 * 3600000 + add * 864e5); return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`; };
const UA = { pc: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', kakao: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.9.0', bot: 'Mozilla/5.0 (compatible; Googlebot/2.1)' };
const beacon = (o, h = {}) => fetch(U + '/api/stat', { method: 'POST', body: JSON.stringify(o), headers: { 'content-type': 'text/plain', Origin: U, 'User-Agent': UA.pc, ...h } });
const admin = async days => { const r = await fetch(U + '/api/admin/stats', { method: 'POST', headers: { 'content-type': 'application/json', Origin: U }, body: JSON.stringify({ password: vars.ADMIN_PASSWORD, days }) }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const vid = () => Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('hex');
const row = async v => db.prepare('SELECT * FROM stat_vis WHERE d = ? AND v = ?').get(kst(), (await sha('mepuri-vid:' + v)).slice(0, 16));
let step = 0; const ok = m => console.log(`✓ ${++step}. ${m}`);

// 1. 관리 화면을 처음 열면: 예전 표에 새 칸 · 지난 기록으로 날짜별 요약 · 35일 넘은 브라우저별 줄 지우기
const before = db.prepare('SELECT COUNT(*) n, MIN(d) a FROM stat_vis').get();
let o = await admin(30), calls = 1;
while (o.pending > 0 && calls < 12) { o = await admin(30); calls++; } // 한 번에 60일씩 — 새로고침하듯 다 될 때까지
const cols = db.prepare('PRAGMA table_info(stat_vis)').all().map(c => c.name);
for (const c of ['dv', 'hb', 'eb', 'rf']) assert.ok(cols.includes(c), c);
assert.equal(o.pending, 0);
const nDay = db.prepare('SELECT COUNT(*) n, MIN(d) a, MAX(d) b FROM stat_day').get();
assert.equal(nDay.a, before.a); assert.equal(nDay.b, kst(-1));
const after = db.prepare('SELECT COUNT(*) n, MIN(d) a FROM stat_vis').get();
assert.ok(after.a >= kst(-35), `35일 넘은 줄이 남음: ${after.a}`);
ok(`예전 표 → 새 칸 4개 · 날짜별 요약 ${nDay.n}일 (${nDay.a}~${nDay.b}, 관리 화면 ${calls}번에 나눠) · 브라우저별 줄 ${before.n} → ${after.n} (가장 오래된 ${after.a})`);
assert.equal(o.sums.length, Math.min(nDay.n, 121), '관리 화면이 받은 요약 = 만든 요약 (최근 121일까지)');
assert.ok(o.sums.every(s => typeof s.a === 'number' && typeof s.w === 'number' && typeof s.m === 'number'));
const y = o.sums.at(-1);
assert.equal(y.d, kst(-1)); assert.ok(y.m >= y.w && y.w >= y.a, 'MAU ≥ WAU ≥ DAU'); assert.equal(y.k + y.wn + y.wb, y.w, 'WAU = 유지+신규+복귀');
ok(`어제 요약: DAU ${y.a} · WAU ${y.w} · MAU ${y.m} · 유지 ${y.k}/${y.w0} · 신규 ${y.wn} · 복귀 ${y.wb} · 이탈 ${y.x}`);

// 2. 신호: 새 브라우저(PC, 인벤에서 옴) → 같은 브라우저 사용 시간(로그인 + 화면 비트)
db.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, google_sub TEXT NOT NULL UNIQUE, email TEXT, name TEXT, picture TEXT, created_at TEXT, last_login TEXT);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT, expires_at TEXT NOT NULL);`);
const mkUser = async sub => {
  db.prepare('INSERT INTO users (google_sub, email, name, created_at, last_login) VALUES (?, ?, ?, ?, ?)').run(sub, sub + '@example.test', 'e2e', new Date().toISOString(), new Date().toISOString());
  const id = db.prepare('SELECT id FROM users WHERE google_sub = ?').get(sub).id, tok = vid() + vid();
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(await sha(tok), id, new Date().toISOString(), new Date(Date.now() + 864e5).toISOString());
  return { id, tok };
};
const u1 = await mkUser('e2e-' + vid()), u2 = await mkUser('e2e-' + vid());
const v1 = vid(), v2 = vid(), v3 = vid();
assert.equal((await beacon({ t: 'pv', v: v1, nw: 1, li: 0, e: 1, r: 'www.inven.co.kr' })).status, 204);
await beacon({ t: 'stay', v: v1, s: 125, li: 1, e: 1 | 1 << 2 | 1 << 16 }, { Cookie: 'mp_sess=' + u1.tok });
await beacon({ t: 'pv', v: v2, nw: 1, li: 0, e: 1 }, { 'User-Agent': UA.kakao });
await beacon({ t: 'pv', v: v3, nw: 1 }, { 'User-Agent': UA.bot });
await beacon({ t: 'pv', v: v3, nw: 1 }, { Origin: 'https://other.example' });
await beacon({ t: 'stay', v: v2, s: 30, li: 1, e: 1 << 8 }, { 'User-Agent': UA.kakao, Cookie: 'mp_sess=' + u2.tok });
await sleep(400);
const r1 = await row(v1), r2 = await row(v2), h = new Date(Date.now() + 9 * 3600000).getUTCHours();
assert.deepEqual([r1.pv, r1.st, r1.li, r1.nw, r1.dv, r1.rf, r1.eb], [1, 125, 1, 1, 1, 'inven.co.kr', 1 | 4 | 65536]);
assert.ok(r1.hb & (1 << h) || r1.hb & (1 << ((h + 23) % 24)), '지금 시간대 비트');
assert.deepEqual([r2.dv, r2.rf, r2.eb, r2.li], [2, 'app:kakaotalk', 1 | 256, 1]);
assert.equal(await row(v3), undefined, '봇·다른 사이트 신호는 안 셈');
ok('신호: PC·인벤 유입·화면 비트·사용 시간 한 줄 / 카카오톡 앱 안·모바일 / 봇·다른 사이트는 버림');
const acct = db.prepare('SELECT user_id, seen_d, seen FROM stat_acct WHERE user_id IN (?, ?) ORDER BY user_id').all(u1.id, u2.id).map(x => ({ ...x }));
const todayNo = Math.floor((Date.now() + 9 * 3600000) / 864e5);
assert.deepEqual(acct, [{ user_id: u1.id, seen_d: todayNo, seen: 1 }, { user_id: u2.id, seen_d: todayNo, seen: 1 }]);
ok('나안: 로그인 쿠키로 계정 확인 → 계정마다 오늘 비트 하나 (브라우저 번호와 안 묶음)');

// 3. 관리 화면 숫자에 오늘 진행 중·최근 28일이 들어감
o = await admin(7);
assert.ok(o.live.a >= 2 && o.live.li >= 2, '오늘 DAU·로그인');
// 사람 기준은 처음 올린 날 다음 날부터 (그날 앞서 로그인해 온 사람이 계정 기록에 없어서) → 오늘은 '모름'이 맞음
const since = +db.prepare("SELECT v FROM stat_meta WHERE k = 'acct_since'").get().v;
if (since > todayNo) {
  assert.equal(o.live.pd, null, '처음 올린 날 사람 기준은 모름');
  db.prepare("UPDATE stat_meta SET v = ? WHERE k = 'acct_since'").run(String(todayNo)); // 어제 올린 것처럼 해서 숫자 확인
  o = await admin(7);
}
assert.ok(o.live.ad >= 2 && o.live.pd != null, '오늘 사람 기준');
assert.ok(o.win.dv[0] >= 1 && o.win.dv[1] >= 1, '기기 PC·모바일');
assert.ok(o.win.rf['inven.co.kr'] >= 1 && o.win.rf['app:kakaotalk'] >= 1, '들어온 곳');
assert.ok(o.win.ev[16] >= 1 && o.win.ev[8] >= 1, '화면·기능');
assert.ok(o.win.hr.some(Boolean), '시간대');
ok(`관리 화면: 오늘 DAU ${o.live.a} (로그인 ${o.live.li}, 사람 기준 ${o.live.pd}) · 28일 기기 ${o.win.dv.join('/')} · 유입 ${Object.keys(o.win.rf).length}곳`);

// 4. 계정 삭제 → 그 계정의 stat_acct 줄도 지워짐 (worker.js)
const del = await fetch(U + '/api/account', { method: 'DELETE', headers: { Origin: U, 'x-mepuri': '1', Cookie: 'mp_sess=' + u2.tok } });
assert.equal(del.status, 200, await del.clone().text());
assert.equal(db.prepare('SELECT COUNT(*) n FROM stat_acct WHERE user_id = ?').get(u2.id).n, 0);
assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(u2.id).n, 0);
assert.equal(db.prepare('SELECT COUNT(*) n FROM stat_acct WHERE user_id = ?').get(u1.id).n, 1, '다른 계정은 그대로');
ok('계정 삭제: 계정·로그인과 함께 stat_acct 줄도 지워짐');
console.log('모두 통과');
