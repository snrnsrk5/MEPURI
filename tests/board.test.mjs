// node --test tests/board.test.mjs
// 건의함(신고·금칙어·댓글) · 계정 삭제 · 관리 화면 로그인 · 추천용 전투력 — 진짜 worker.js를 메모리 DB와 가짜 넥슨으로 돌려요. 밖으로 나가는 요청은 없어요.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { makeD1 } from './d1-shim.mjs';

const root = new URL('../', import.meta.url).href;
registerHooks({ // worker.js가 beta/index.html을 글로 불러오니 Cloudflare처럼 글 모듈로 바꿔 줌
  load(url, ctx, next) {
    if (url.startsWith(root) && url.endsWith('.html')) return { format: 'module', source: `export default ${JSON.stringify(readFileSync(new URL(url), 'utf8'))}`, shortCircuit: true };
    if (url.startsWith(root) && url.endsWith('.js')) return { format: 'module', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true };
    return next(url, ctx);
  },
});
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const worker = (await import('../worker.js')).default;

const ORIGIN = 'https://mepuri.test';
const sha = t => createHash('sha256').update(t).digest('base64url');
const day = i => new Date(Date.now() + 9 * 36e5 - i * 864e5).toISOString().slice(0, 10); // 한국 시간 i일 전
let seq = 0;
const dk = () => sha('dk' + ++seq); // 기기 키 (43자)
const ADMIN = sha('시험용' + Math.random()); // 관리 비밀번호: 돌릴 때마다 새로 만드는 가짜 값

// DB는 하나를 비워 가며 써요 (worker가 표를 한 번만 만들어서). count = 요청 하나가 DB에 보낸 문장 수
const db = makeD1(':memory:');
async function site() {
  const S = { db, count: 0 };
  const { results: tables } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const t of tables) await db.prepare('DELETE FROM ' + t.name).run();
  const wrap = st => ({ bind: (...a) => wrap(st.bind(...a)), run: () => (S.count++, st.run()), all: () => (S.count++, st.all()), first: c => (S.count++, st.first(c)), raw: () => (S.count++, st.raw()), _run: st._run, _st: st });
  const env = {
    DB: { prepare: q => wrap(db.prepare(q)), batch: l => { S.count += l.length; return db.batch(l.map(x => x._st)); }, exec: q => db.exec(q) },
    ASSETS: { fetch: async () => new Response('') }, GOOGLE_CLIENT_ID: 'test.apps.example', NEXON_API_KEY: 'fake', ADMIN_PASSWORD: ADMIN,
  };
  S.call = async (path, { method = 'POST', body, ip = '1.1.1.1', cookie } = {}) => {
    const headers = { 'x-mepuri': '1', 'content-type': 'application/json', 'CF-Connecting-IP': ip, ...(cookie ? { cookie } : {}) };
    const wait = [];
    S.count = 0;
    const r = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: p => wait.push(p), passThroughOnException() {} });
    await Promise.allSettled(wait);
    return { status: r.status, body: await r.json().catch(() => null), set: r.headers.get('set-cookie') };
  };
  S.login = async id => {
    await S.call('/api/me', { method: 'GET' }); // 표 만들기
    await db.prepare('INSERT OR IGNORE INTO users (id, google_sub, email, name, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, 's' + id, `t${id}@example.com`, '시험' + id, new Date().toISOString()).run();
    await db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)').bind(sha('tok' + id), id, new Date().toISOString(), new Date(Date.now() + 864e5).toISOString()).run();
    return { cookie: 'mp_sess=tok' + id, ip: '2.2.2.' + id };
  };
  S.post = async (u, title = '제목이에요', body = '본문') => (await S.call('/api/board/post', { ...u, body: { title, body } })).body.post.id;
  S.comment = (u, pid, body = '댓글') => S.call('/api/board/comment', { ...u, body: { pid, body, ...(u.cookie ? {} : { dk: u.dk }) } });
  S.report = (kind, id, u) => S.call('/api/board/report', { ...u, body: { kind, id, reason: 'abuse', ...(u.cookie ? {} : { dk: u.dk || dk() }) } });
  S.row = (kind, id) => db.prepare(`SELECT hidden, reps FROM ${kind === 'c' ? 'board_cmts' : 'board_posts'} WHERE id = ?1`).bind(id).first();
  S.list = async () => (await S.call('/api/board/list', { ip: '3.3.3.3', body: { sort: 'new' } })).body.posts;
  S.n = async (table, uid) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE uid = ?1`).bind(uid).first()).n;
  return S;
}

test('신고: 한 사람이 기기 키만 바꿔서는 글을 못 가려요', async () => {
  const S = await site(), a = await S.login(1), id = await S.post(a);
  for (let i = 0; i < 4; i++) assert.equal((await S.report('p', id, { ip: '9.9.9.9' })).status, 200);
  assert.deepEqual(await S.row('p', id), { hidden: 0, reps: 1 });
});

test('신고: 손님만 3명이면 안 가리고, 로그인한 사람이 끼면 3명째에 가려요', async () => {
  const S = await site(), a = await S.login(1), b = await S.login(2), p1 = await S.post(a), p2 = await S.post(a);
  for (let i = 0; i < 3; i++) await S.report('p', p1, { ip: '9.9.9.' + i });
  assert.deepEqual(await S.row('p', p1), { hidden: 0, reps: 3 });
  await S.report('p', p2, b); await S.report('p', p2, { ip: '9.9.9.1' });
  assert.equal((await S.row('p', p2)).hidden, 0);
  await S.report('p', p2, { ip: '9.9.9.2' });
  assert.equal((await S.row('p', p2)).hidden, 1);
});

test('신고: 운영자 답변은 저절로 가려지지 않아요', async () => {
  const S = await site(), a = await S.login(1), id = await S.post(a);
  const c = await S.db.prepare("INSERT INTO board_cmts (pid, who, uid, nm, body, at) VALUES (?1, 'op', NULL, 'MEPURI', '답변', ?2) RETURNING id").bind(id, Date.now()).first();
  for (const n of [2, 3, 4]) await S.report('c', c.id, await S.login(n));
  assert.deepEqual(await S.row('c', c.id), { hidden: 0, reps: 3 });
});

test('신고: 손님 신고에 남는 접속 주소 해시는 30일이 지나면 지워요', async t => {
  const S = await site(), a = await S.login(1), id = await S.post(a), real = Math.random;
  const put = (who, days) => S.db.prepare("INSERT INTO board_reports (kind, id, who, reason, at) VALUES ('p', ?1, ?2, 'abuse', ?3)").bind(id, who, Date.now() - days * 864e5).run();
  await put('g:old', 31); await put('g:new', 29); await put('u:7', 99);
  Math.random = () => 0; t.after(() => { Math.random = real; }); // 목록을 열 때 가끔만 지워서
  await S.list();
  assert.deepEqual((await S.db.prepare('SELECT who FROM board_reports ORDER BY who').all()).results.map(r => r.who), ['g:new', 'u:7']);
});

test('금칙어: 평범한 말은 되고, 욕은 어떤 말인지 알려 준 뒤 세 번째부터 막아요', async () => {
  const S = await site(), a = await S.login(1), pid = await S.post(a);
  const ok = ['오류가 다시 발생했어요', '화면이 자꾸 꺼져 있어요', '사냥 창이 자꾸 꺼져', '사용자 지정 기능', '3개 새로고침', '아직 못 보지 못했어요', '설정을 뒤져보니', '물욕템 표시 발라내기', '한남동 살아요', '시발점이에요'];
  for (const [i, t] of ok.entries()) assert.equal((await S.comment({ ip: '4.4.4.' + i, dk: dk() }, pid, t)).status, 200, t);
  const bad = ['시발', '시 발', '시1발', '개새들아', '꺼져', '야 좀 꺼져', '나가 뒤져', '닥쳐', '병신아'];
  for (const [i, t] of bad.entries()) assert.equal((await S.comment({ ip: '4.4.5.' + i, dk: dk() }, pid, t)).body.error.name, 'BAD_WORD', t);
  const g = { ip: '4.4.6.1', dk: dk() };
  for (const n of [1, 2]) {
    const r = await S.comment(g, pid, '이 병신아');
    assert.equal(r.status, 400); assert.match(r.body.error.message, /「병신」/); assert.doesNotMatch(r.body.error.message, /동안/, n + '번째는 알려 주기만');
  }
  assert.match((await S.comment(g, pid, '이 병신아')).body.error.message, /10분 동안/);
  assert.equal((await S.comment(g, pid, '평범한 말')).body.error.name, 'MUTED');
});

test('댓글: 다 합쳐 400개가 넘어도 방금 쓴 댓글이 보이고, 글마다 최근 30개만 줘요', async () => {
  const S = await site(), a = await S.login(1), old = await S.post(a), now = await S.post(a);
  await S.db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 450) INSERT INTO board_cmts (pid, who, uid, nm, body, at) SELECT ?1, 'u:9', 9, 'x', '옛 댓글 ' || i, i FROM n").bind(old).run();
  assert.equal((await S.comment({ ip: '4.4.4.4', dk: dk() }, now, '방금 쓴 댓글')).status, 200);
  const L = await S.list(), c = id => L.find(p => p.id === id).comments.map(x => x.body);
  assert.deepEqual(c(now), ['방금 쓴 댓글']);
  assert.equal(c(old).length, 30); assert.equal(c(old)[0], '옛 댓글 421'); assert.equal(c(old).at(-1), '옛 댓글 450');
});

test('계정 삭제: 건의함에 쓴 것도 지워지고, 남의 글의 하트·댓글 수가 맞아요', async () => {
  const S = await site(), a = await S.login(1), b = await S.login(2), mine = await S.post(a), other = await S.post(b);
  await S.comment(b, mine, '남이 단 댓글'); await S.comment(a, other, '내가 단 댓글');
  await S.comment({ ip: '4.4.4.4', dk: dk() }, other, '손님 댓글');
  for (const u of [a, b]) await S.call('/api/board/heart', { ...u, body: { kind: 'p', id: other } });
  await S.report('p', other, a);
  const before = (await S.list()).find(p => p.id === other);
  assert.deepEqual([before.hearts, before.cmts], [2, 2]);
  // 댓글이 아주 많아도 DB 문장 수가 늘지 않아야 해요 (무료 요금제는 요청 하나에 50개)
  await S.db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) INSERT INTO board_cmts (pid, who, uid, nm, body, at) SELECT ?1, 'u:1', 1, 'x', '많은 댓글', i FROM n").bind(other).run();
  await S.db.prepare('UPDATE board_posts SET cmts = cmts + 200 WHERE id = ?1').bind(other).run();
  assert.equal((await S.call('/api/account', { ...a, method: 'DELETE' })).status, 200);
  assert.ok(S.count < 50, 'DB 문장 ' + S.count + '개');
  for (const t of ['board_posts', 'board_cmts', 'board_hearts']) assert.equal(await S.n(t, 1), 0, t);
  assert.equal((await S.db.prepare("SELECT COUNT(*) AS n FROM board_reports WHERE who = 'u:1'").first()).n, 0);
  const L = await S.list();
  assert.deepEqual(L.map(p => p.id), [other]);
  assert.deepEqual([L[0].hearts, L[0].cmts, L[0].comments.map(c => c.body)], [1, 1, ['손님 댓글']]);
});

test('관리 화면: 비밀번호가 맞아야 열리고, 그다음엔 쿠키로 이어져요', async () => {
  const S = await site(), go = (o, cookie) => S.call('/api/admin/board', { cookie, body: { act: 'list', ...o } });
  assert.equal((await go({})).status, 401);
  const no = await go({ password: ADMIN + 'x' });
  assert.equal(no.status, 401); assert.equal(no.body.error.name, 'PASSWORD'); assert.equal(no.set, null);
  const ok = await go({ password: ADMIN });
  assert.equal(ok.status, 200); assert.match(ok.set, /HttpOnly; Secure; SameSite=Strict/);
  const cookie = ok.set.split(';')[0];
  assert.equal((await go({}, cookie)).status, 200);
  assert.equal((await go({}, cookie + 'x')).status, 401);
});

// 가짜 넥슨: 날마다 8,000만, 사흘 전만 3억. busy = 앞으로 몇 번이나 초당 한도(429)로 답할지
function nexon(busy = 0) {
  const real = globalThis.fetch, realT = globalThis.setTimeout, N = { calls: 0, busy };
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status });
  globalThis.fetch = async u => {
    const x = new URL(String(u));
    assert.equal(x.host, 'open.api.nexon.com');
    N.calls++;
    if (N.busy > 0) { N.busy--; return J({ error: { name: 'OPENAPI00007', message: '호출량 초과' } }, 429); }
    if (x.pathname.endsWith('/character/hexamatrix')) return J({ character_hexa_core_equipment: [] });
    return J({ final_stat: [{ stat_name: '전투력', stat_value: x.searchParams.get('date') === day(3) ? '300000000' : '80000000' }] });
  };
  globalThis.setTimeout = (f, ms, ...a) => realT(f, ms > 1000 ? 0 : ms, ...a); // 쉬는 시간은 건너뜀
  N.end = () => { globalThis.fetch = real; globalThis.setTimeout = realT; };
  return N;
}
const power = '/api/character/power?ocid=' + 'a'.repeat(32);

test('전투력 추천: 손님은 접속 주소마다 하루 3번이고, 다른 손님은 그대로 쓸 수 있어요', async t => {
  const N = nexon(); t.after(N.end);
  const S = await site(), go = ip => S.call(power, { method: 'GET', ip });
  for (let i = 0; i < 3; i++) assert.equal((await go('5.5.5.5')).status, 200);
  const calls = N.calls, r = await go('5.5.5.5');
  assert.equal(r.status, 429); assert.equal(r.body.error.name, 'GUEST'); assert.equal(N.calls, calls);
  assert.equal((await go('5.5.5.6')).status, 200);
});

test('전투력 추천: 넥슨이 바쁘면 쉬었다 다시 묻고, 계속 바쁘면 낮은 값 대신 오류로 알려요', async t => {
  const N = nexon(3); t.after(N.end);
  const S = await site(), u = await S.login(1);
  const r = await S.call(power, { ...u, method: 'GET' });
  assert.equal(r.status, 200); assert.equal(r.body.cp, 300000000);
  N.busy = 1e9; N.calls = 0;
  assert.equal((await S.call(power, { ...u, method: 'GET' })).status, 429);
  assert.equal(N.calls, 7); // 처음 1번 + 다시 6번
});
