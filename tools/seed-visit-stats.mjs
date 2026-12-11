#!/usr/bin/env node
/**
 * 가짜 방문 기록 넣기 — 가짜 서버(tools/dev-server.mjs)의 D1 파일에 방문 통계를 채워서 관리 화면 「방문 통계」를 미리 보는 도구
 *
 *   node tools/seed-visit-stats.mjs --db ..\mepuri-dev.db [--days 60] [--old] [--seed 7]
 *
 *  · 지금 메푸리 규모(하루 2~6명)를 흉내 내요: 매일 오는 사람·주 1~2번 오는 사람·한두 번 오고 마는 사람, 목요일(초기화)에 조금 많음
 *  · --old : 예전 표 모양(칸 6개)으로 넣어요 → 새 버전이 처음 켜질 때 칸 붙이기·지난 요약 만들기·35일 넘은 줄 지우기를 그대로 시험
 *  · 로그인 흉내: users·sessions 표에 가짜 계정 2개를 만들고(한 명은 PC·폰 둘 다 씀), 로그인 쿠키 값을 화면에 보여 줘요
 *    → 가짜 서버로 보내는 신호에 Cookie: mp_sess=<값> 을 붙이면 '사람 기준'이 세져요 (실제 구글 로그인 아님)
 *  · 이미 있는 방문 기록(stat_vis·stat_day·stat_acct)은 지우고 새로 넣어요. 다른 표는 안 건드려요
 * Node 22.13 이상
 */
import { DatabaseSync } from 'node:sqlite';
import { webcrypto as crypto } from 'node:crypto';
import { resolve } from 'node:path';

const args = { days: '60', seed: '7' };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--old') args.old = true;
  else if (['--db', '--days', '--seed'].includes(a) && argv[i + 1] != null) args[a.slice(2)] = argv[++i];
  else throw new Error(`모르는 옵션이에요: ${a}`);
}
if (!args.db) { console.error('사용법: node tools/seed-visit-stats.mjs --db <D1 파일> [--days 60] [--old] [--seed 7]'); process.exit(2); }
const DAYS = Math.max(7, Math.min(180, parseInt(args.days, 10) || 60));
let seed = parseInt(args.seed, 10) || 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = a => a[Math.floor(rnd() * a.length)];

const DAY = 86400000;
const kstDay = add => { const t = new Date(Date.now() + 9 * 3600000 + add * DAY); return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, '0')}.${String(t.getUTCDate()).padStart(2, '0')}`; };
const weekday = add => new Date(Date.now() + 9 * 3600000 + add * DAY).getUTCDay(); // 4 = 목요일
async function sha256(text) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Buffer.from(b).toString('base64url');
}

const db = new DatabaseSync(resolve(args.db));
db.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, google_sub TEXT NOT NULL UNIQUE, email TEXT, name TEXT, picture TEXT, created_at TEXT, last_login TEXT);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT, expires_at TEXT NOT NULL);`);
db.exec('DROP TABLE IF EXISTS stat_vis; DROP TABLE IF EXISTS stat_day; DROP TABLE IF EXISTS stat_acct;');
db.exec(args.old
  ? `CREATE TABLE stat_vis (d TEXT NOT NULL, v TEXT NOT NULL, li INTEGER NOT NULL DEFAULT 0, nw INTEGER NOT NULL DEFAULT 0,
      pv INTEGER NOT NULL DEFAULT 0, st INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (d, v))`
  : `CREATE TABLE stat_vis (d TEXT NOT NULL, v TEXT NOT NULL, li INTEGER NOT NULL DEFAULT 0, nw INTEGER NOT NULL DEFAULT 0,
      pv INTEGER NOT NULL DEFAULT 0, st INTEGER NOT NULL DEFAULT 0, dv INTEGER NOT NULL DEFAULT 0, hb INTEGER NOT NULL DEFAULT 0,
      eb INTEGER NOT NULL DEFAULT 0, rf TEXT, PRIMARY KEY (d, v))`);

// 가짜 계정 2개 (테스트용 — 실제 구글 계정 아님)
const now = new Date().toISOString(), exp = new Date(Date.now() + 30 * DAY).toISOString(), cookies = [];
for (const [sub, name] of [['seed-sub-1', '가짜 계정 1'], ['seed-sub-2', '가짜 계정 2']]) {
  db.prepare('INSERT INTO users (google_sub, email, name, created_at, last_login) VALUES (?, ?, ?, ?, ?) ON CONFLICT(google_sub) DO UPDATE SET last_login = excluded.last_login')
    .run(sub, `${sub}@example.test`, name, new Date(Date.now() - (DAYS - 3) * DAY).toISOString(), now);
  const id = db.prepare('SELECT id FROM users WHERE google_sub = ?').get(sub).id;
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(await sha256(token), id, now, exp);
  cookies.push({ name, id, token });
}

// 방문하는 브라우저들: [이름, 첫날(며칠 전), 오는 확률, 로그인(계정 번호), 기기, 들어온 곳]
const people = [
  ['매일1-PC', DAYS, 0.85, 0, 1, null], ['매일1-폰', DAYS - 10, 0.55, 0, 2, null],     // 계정 1: PC·폰 둘 다 (사람 기준이면 한 명)
  ['매일2', DAYS, 0.8, 1, 2, 'app:kakaotalk'],
  ['주간1', DAYS, 0.3, -1, 1, 'inven.co.kr'], ['주간2', DAYS - 5, 0.28, -1, 2, 'google.com'], ['주간3', DAYS - 20, 0.32, -1, 2, 'dcinside.com'],
];
for (let i = 0; i < Math.round(DAYS / 3); i++) people.push([`한번${i}`, Math.floor(rnd() * DAYS), 0.04 + rnd() * 0.06, -1, pick([1, 2, 2, 3]), pick(['google.com', 'app:kakaotalk', 'naver.com', 'inven.co.kr', null, null])]);
const ins = args.old
  ? db.prepare('INSERT INTO stat_vis (d, v, li, nw, pv, st) VALUES (?, ?, ?, ?, ?, ?)')
  : db.prepare('INSERT INTO stat_vis (d, v, li, nw, pv, st, dv, hb, eb, rf) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
let n = 0;
const acctDays = new Map(); // 계정 → 쓴 날 (며칠 전)
for (const [nm, first, p, acct, dv, rf] of people) {
  const v = (await sha256('seed:' + nm)).slice(0, 16);
  for (let k = first; k >= 1; k--) {
    const thu = weekday(-k) === 4 ? 1.8 : 1;
    if (k !== first && rnd() > p * thu) continue;
    const pv = rnd() < 0.08 && k !== first ? 0 : 1 + (rnd() < 0.25 ? 1 : 0); // 가끔 열어 둔 탭으로만
    const st = rnd() < 0.08 ? 0 : rnd() < 0.15 ? Math.round(3 + rnd() * 6) : Math.round(Math.exp(4.6 + rnd() * 2.4)); // 0초·바로 나감·보통(1~20분쯤)
    const hour = Math.min(23, Math.max(0, Math.round(20 + (rnd() - 0.5) * 8)));
    const eb = 1 | (rnd() < 0.4 ? 4 : 0) | (rnd() < 0.2 ? 8 : 0) | (rnd() < 0.3 ? 2 : 0) | (rnd() < 0.6 ? 1 << 16 : 0) | (rnd() < 0.2 ? 1 << 17 : 0) | (k === first ? (1 << 8) | (1 << 18) : 0);
    const li = acct >= 0 ? 1 : 0;
    const row = [kstDay(-k), v, li, k === first ? 1 : 0, pv, Math.min(st, 12 * 3600)];
    if (!args.old) row.push(dv, 1 << hour, eb, k === first || rnd() < 0.15 ? rf : null);
    ins.run(...row); n++;
    if (acct >= 0) { const s = acctDays.get(acct) || new Set(); s.add(k); acctDays.set(acct, s); }
  }
}
// 나안 기록(계정마다 최근 35일 중 쓴 날)도 이미 돌던 것처럼
if (!args.old) {
  db.exec('CREATE TABLE IF NOT EXISTS stat_acct (user_id INTEGER PRIMARY KEY, seen_d INTEGER NOT NULL, seen INTEGER NOT NULL)');
  const todayNo = Math.floor((Date.now() + 9 * 3600000) / DAY);
  db.exec('CREATE TABLE IF NOT EXISTS stat_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  db.prepare("INSERT INTO stat_meta (k, v) VALUES ('acct_since', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(todayNo - DAYS)); // 이미 돌던 것처럼
  for (const [a, ks] of acctDays) {
    const last = Math.min(...ks); if (last > 34) continue;
    let bits = 0; for (const k of ks) if (k - last < 35) bits += 2 ** (k - last);
    db.prepare('INSERT INTO stat_acct (user_id, seen_d, seen) VALUES (?, ?, ?)').run(cookies[a].id, todayNo - last, bits);
  }
}
console.log(`방문 기록 ${n}줄을 넣었어요 (${DAYS}일 전 ~ 어제${args.old ? ', 예전 표 모양' : ''}) → ${resolve(args.db)}`);
console.log('가짜 로그인 쿠키 (이 DB에서만 통함):');
for (const c of cookies) console.log(`  ${c.name} (users.id ${c.id}): mp_sess=${c.token}`);
