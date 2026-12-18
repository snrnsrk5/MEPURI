/**
 * 자동 시세 (핑크빈지지) — worker.js 옆에 두고 import 해서 쓰는 모듈
 *
 * GitHub Actions(scripts/fetch-pinkbean-prices.mjs)가 하루 한 번(10:30) 핑크빈지지 시세를 보내면
 * D1 site_conf의 'auto' 한 줄(JSON)에 템마다 날짜별 시세로 쌓아 두고,
 * /api/loot-prices 응답의 hist에 날짜별 시세로 섞어 줘요. (관리 화면에서 넣는 한 벌 시세는 그대로)
 *
 *   GET  /api/admin/auto-prices   지금 저장된 수집 상태 { state, info, at } — 수집 스크립트가 무엇을 받을지 정할 때
 *   POST /api/admin/auto-prices   { src, items, sources, rows:[{ d, item, price, n, days, conf, mg, url, basis }], state }
 *     items  : 자동으로 받는 메푸리 템 전체 (꼭 있어야 함). 여기 없는 템의 rows는 거절, 목록에서 빠진 템은 자동 시세에서 지움
 *     sources: 핑크빈 템 전체 (수집 상태 정리용)
 *   둘 다 머리글 Authorization: Bearer <PRICE_SYNC_TOKEN> (Worker 비밀값, 24자 이상)
 *
 * 저장 규칙: 템마다 날짜 시세를 줄여 둬요 — 최근 13일은 하루마다, 13주까지는 달력 주(목~수)마다, 그 전은 달마다 하나
 *  (칸마다 가장 최근 날). 주·달을 달력에 고정해서, 매일 다시 줄여도 지난 기록이 깎이지 않아요.
 *  한 줄만 읽고 써서 D1 읽기 수가 거의 안 늘어요.
 * 응답에 섞을 땐 날짜마다 '그날까지의 최신 값'을 채운 한 벌로 만들어요 → 화면의 날짜별 계산·압축(lootBaseAt·lootHistCompact)이 그대로 맞아요.
 */
export const AUTO_PATH = '/api/admin/auto-prices';

const CONF_KEY = 'auto';
const SRC = { name: '핑크빈지지', url: 'https://pinkbean.gg/item-prices' };
const MAX_BODY = 256 * 1024;
const MAX_ROWS = 2000;
const MAX_ITEMS = 100;
const MAX_CELLS = 12000; // 응답에 섞는 '날짜 수 × 템 수' 한도 — 공개 응답이 너무 커지지 않게 (지금 34개 템이면 1년에 2천 칸 정도)
const POST_LIMIT = 30; // 1분에 받는 저장 요청 수 (서버 메모리에서만 셈. 수집 스크립트는 한 번에 2~3번)
const FAIL_LIMIT = 10; // 토큰을 1분에 이만큼 틀리면 그 1분 동안 막음
const DAY_RE = /^\d{4}\.\d\d\.\d\d$/;
const BASE_DAY = '2000.01.01'; // 관리 화면 바탕 시세 줄 (worker.js ALL_DAY와 같음)
const DAY_MS = 864e5;
const WEEK_MS = 7 * DAY_MS;
const KST_MS = 9 * 3600e3;
const CONF_OK = new Set(['high', 'medium', 'low']);

const kstDay = (ms) => new Date(ms + KST_MS).toISOString().slice(0, 10).replace(/-/g, '.');
const dayMs = (d) => Date.parse(d.replace(/\./g, '-'));
/** 'YYYY.MM.DD'이고 달력에 있는 날 (2026.11.31 같은 날은 거절) */
const validDay = (d) => {
  if (typeof d !== 'string' || !DAY_RE.test(d)) return false;
  const ms = dayMs(d);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d.replace(/\./g, '-');
};
const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim(); // 공백만 다른 같은 이름은 하나로 (worker.js V5와 같음)
const roundMeso = (n) => Math.round(n * 1e8) / 1e8; // 억 단위지만 1메소까지 그대로 (호가 반올림은 수집 스크립트가 해서 보냄)
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
const fail = (status, name, message) => reply({ error: { name, message } }, status);

// ── 토큰 확인 (길이와 상관없이 같은 시간에 비교) ──
async function sha256(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}
async function tokenOk(req, secret) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.get('authorization') || '');
  if (!m) return false;
  const [a, b] = await Promise.all([sha256(m[1]), sha256(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
// 1분 칸마다 세기 (서버 메모리에서만 — Cloudflare가 서버를 여러 개 띄우면 정확한 수는 아니고 '과한 것만 막는' 정도)
const HITS = new Map();
function over(key, limit, add) {
  const win = Math.floor(Date.now() / 60000);
  if (HITS.size > 1000) for (const [k, v] of HITS) if (v.win !== win) HITS.delete(k);
  let h = HITS.get(key);
  if (!h || h.win !== win) HITS.set(key, (h = { win, n: 0 }));
  if (add) h.n++;
  return h.n > limit || (!add && h.n >= limit);
}
function ipKey(req) {
  const raw = req.headers.get('CF-Connecting-IP') || 'unknown';
  return raw.includes(':') ? raw.split(':').slice(0, 4).join(':') + '::/64' : raw;
}

// ── 저장 (site_conf의 'auto' 한 줄) ──
const schemaDone = new WeakSet(); // 데이터베이스마다 한 번만 (같은 서버 안에서)
async function ensureConf(db) {
  if (schemaDone.has(db)) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS site_conf (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT)').run();
  schemaDone.add(db);
}
async function loadAuto(db) {
  try {
    const r = await db.prepare('SELECT v FROM site_conf WHERE k = ?1').bind(CONF_KEY).first();
    const a = r ? JSON.parse(r.v) : null;
    return a && typeof a === 'object' && a.series && typeof a.series === 'object' ? a : null;
  } catch (e) {
    return null; // 표가 아직 없거나 깨진 값이면 자동 시세 없음
  }
}
async function saveAuto(db, data) {
  await db
    .prepare('INSERT INTO site_conf (k, v, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, updated_at = ?3')
    .bind(CONF_KEY, JSON.stringify(data), new Date().toISOString())
    .run();
}

/**
 * 템 하나의 날짜 시세 [[날짜, 억]…]를 줄여요 (최신 → 오래된 순으로 돌려줌).
 * 가장 최근 + 최근 13일은 하루마다, 13주까지는 달력 주마다, 그 전은 달마다 — 칸마다 가장 최근 날 하나.
 */
export function compactSeries(series, today) {
  const T = dayMs(today);
  const seen = new Set();
  const out = [];
  for (const [d, p] of [...series].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
    const t = dayMs(d);
    const age = Math.floor((T - t) / DAY_MS);
    const g = !out.length || age <= 13 ? 'd' + d : age <= 91 ? 'w' + Math.floor(t / WEEK_MS) : 'm' + d.slice(0, 7);
    if (seen.has(g)) continue;
    seen.add(g);
    out.push([d, p]);
  }
  return out;
}

/** 템별 날짜 시세 → 날짜마다 '그날까지의 최신 값' 한 벌 [{ d, p:{ 템: 억 } }] (오래된 → 최신) */
export function autoHist(series) {
  const items = Object.entries(series).map(([name, s]) => [name, [...s].sort((a, b) => (a[0] < b[0] ? -1 : 1))]);
  const dates = [...new Set(items.flatMap(([, s]) => s.map(([d]) => d)))].sort();
  const at = new Map(items.map(([name]) => [name, -1]));
  return dates.map((d) => {
    const p = {};
    for (const [name, s] of items) {
      let i = at.get(name);
      while (i + 1 < s.length && s[i + 1][0] <= d) i++;
      at.set(name, i);
      if (i >= 0) p[name] = s[i][1];
    }
    return { d, p };
  });
}

/**
 * 자동 시세(템별 날짜 시세)에 관리 화면에서 그날 고친 값(날짜가 붙은 손 시세 줄)을 끼워 넣어요 (12.19).
 *  같은 날이면 고친 값이 이기고, 그 템에 핑크빈 시세가 더 새 날짜로 나오기 전까지 이어져요.
 *  2000.01.01(바탕 시세) 줄은 그대로 두고 따로 돌려줘요.
 */
export function mixManual(series, hist) {
  const out = {};
  for (const [n, s] of Object.entries(series || {})) out[n] = [...s];
  const keep = [];
  for (const s of Array.isArray(hist) ? hist : []) {
    if (!s || s.d === BASE_DAY || !DAY_RE.test(s.d)) { if (s) keep.push(s); continue; }
    for (const [n, v] of Object.entries(s.p || {})) {
      if (!Number.isFinite(+v)) continue;
      const arr = out[n] || (out[n] = []);
      const i = arr.findIndex(([d]) => d === s.d);
      if (i >= 0) arr[i] = [s.d, +v]; else arr.push([s.d, +v]);
    }
  }
  return { series: out, keep };
}

/**
 * lootBody가 만든 { hist, conf, ver }에 자동 시세를 붙여요.
 *  merge: true  (공개 /api/loot-prices) → 바탕 시세 줄 + 날짜별 시세(자동 시세에 그날 고친 값을 끼워 넣은 것), auto에 출처·템별 정보
 *  merge: false (관리 화면 /api/admin/state) → hist는 손으로 넣은 시세만, 자동 시세는 auto.hist(날짜별 한 벌)·auto.series(템별 날짜 시세)로 따로
 */
export async function withAuto(db, body, { merge = true } = {}) {
  const a = await loadAuto(db);
  if (!a) return body;
  const auto = { src: SRC, at: a.at ?? null, items: a.info ?? {} };
  if (!merge) return { ...body, auto: { ...auto, hist: autoHist(a.series), series: a.series } };
  const { series, keep } = mixManual(a.series, body.hist);
  return { ...body, hist: [...keep, ...autoHist(series)], auto };
}

function cleanMeta(r) {
  const m = {};
  if (Number.isInteger(r.n) && r.n >= 0 && r.n <= 1e6) m.n = r.n;
  if (Number.isInteger(r.days) && r.days >= 1 && r.days <= 31) m.days = r.days; // 거래가 적어 며칠치를 모았을 때
  if (CONF_OK.has(r.conf)) m.conf = r.conf;
  if (typeof r.mg === 'number' && Number.isFinite(r.mg) && r.mg >= 0 && r.mg <= 100) m.mg = r.mg;
  const url = str(r.url, 300);
  if (url && url.startsWith('https://pinkbean.gg/')) m.url = url;
  const basis = str(r.basis, 60); // 핑크빈 글자 그대로라 화면에 넣을 땐 꼭 esc()
  if (basis) m.basis = basis;
  return m;
}
function cleanState(s) {
  const out = {};
  if (!s || typeof s !== 'object' || Array.isArray(s)) return out;
  for (const [k, v] of Object.entries(s).slice(0, MAX_ITEMS)) {
    const name = cleanName(k);
    if (!name || name.length > 60 || !v || typeof v !== 'object') continue;
    const e = {};
    for (const f of ['collectedAt', 'errorAt']) if (str(v[f], 40)) e[f] = v[f];
    for (const f of ['opts', 'error']) if (str(v[f], 300)) e[f] = v[f];
    if (validDay(v.d)) e.d = v.d;
    if (typeof v.cadenceDays === 'number' && v.cadenceDays > 0 && v.cadenceDays <= 7) e.cadenceDays = v.cadenceDays;
    out[name] = e;
  }
  return out;
}

/** /api/admin/auto-prices 처리. onChange: 시세가 바뀌었을 때 부름 (worker.js의 bumpVer) */
export async function autoPricesRoute(req, env, { onChange } = {}) {
  if (!env.DB) return fail(503, 'NO_DB', '데이터베이스가 아직 설정되지 않았어요');
  const secret = env.PRICE_SYNC_TOKEN ? String(env.PRICE_SYNC_TOKEN) : '';
  if (secret.length < 24) return fail(503, 'AUTO_OFF', '자동 시세 비밀값(PRICE_SYNC_TOKEN, 24자 이상)이 아직 없어요');
  const who = ipKey(req);
  if (over('f:' + who, FAIL_LIMIT, false)) return fail(429, 'RATE', '토큰을 여러 번 틀렸어요. 1분 뒤에 다시 해 주세요');
  if (!(await tokenOk(req, secret))) {
    over('f:' + who, FAIL_LIMIT, true);
    return fail(401, 'TOKEN', '자동 시세 토큰이 맞지 않아요');
  }
  await ensureConf(env.DB);

  if (req.method === 'GET') {
    const a = (await loadAuto(env.DB)) || {};
    return reply({ state: a.state || {}, info: a.info || {}, at: a.at || null });
  }
  if (req.method !== 'POST') return fail(405, 'METHOD', 'GET·POST 요청만 받아요');
  if (over('p', POST_LIMIT, true)) return fail(429, 'RATE', '저장 요청이 너무 많아요. 1분 뒤에 다시 해 주세요');

  const text = await req.text();
  if (text.length > MAX_BODY) return fail(413, 'TOO_BIG', '보낸 내용이 너무 커요');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(400, 'JSON', 'JSON 모양이 아니에요');
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.rows) || body.rows.length > MAX_ROWS) {
    return fail(400, 'ROWS', 'rows 목록이 없거나 너무 많아요');
  }
  // 자동으로 받는 템 목록은 꼭 있어야 해요 — 빈 목록으로 자동 시세가 통째로 지워지는 것 막기
  const keep = Array.isArray(body.items) ? new Set(body.items.map(cleanName).filter((s) => s && s.length <= 60)) : null;
  if (!keep || !keep.size) return fail(400, 'ITEMS', '자동으로 받는 템 목록(items)이 없어요');
  if (keep.size > MAX_ITEMS) return fail(400, 'TOO_MANY', `템은 ${MAX_ITEMS}개까지예요`);
  const sources = Array.isArray(body.sources) ? new Set(body.sources.map(cleanName).filter(Boolean)) : null;
  if (sources && sources.size > MAX_ITEMS) return fail(400, 'TOO_MANY', `템은 ${MAX_ITEMS}개까지예요`);

  const now = Date.now();
  const today = kstDay(now);
  const oldest = kstDay(now - 400 * DAY_MS);
  const newest = kstDay(now + DAY_MS);
  const rows = [];
  for (const r of body.rows) {
    const d = String(r?.d ?? '');
    const item = cleanName(r?.item);
    const price = r?.price;
    if (!validDay(d) || d < oldest || d > newest) return fail(400, 'DATE', `날짜가 이상해요: ${d.slice(0, 20)}`);
    if (!keep.has(item)) return fail(400, 'ITEM', `목록(items)에 없는 템이에요: ${item.slice(0, 20)}`);
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > 100000) {
      return fail(400, 'PRICE', `${item} 시세가 이상해요 (억 단위, 0보다 크고 10만 억까지)`);
    }
    rows.push({ d, item, price: roundMeso(price), meta: cleanMeta(r) });
  }

  const prev = (await loadAuto(env.DB)) || {};
  const series = {};
  for (const [name, s] of Object.entries(prev.series || {})) {
    if (keep.has(name) && Array.isArray(s)) series[name] = s.filter((x) => Array.isArray(x) && validDay(x[0]) && Number.isFinite(x[1]));
  }
  const info = {};
  for (const [name, i] of Object.entries(prev.info || {})) if (series[name]) info[name] = i;
  for (const { d, item, price, meta } of rows) {
    series[item] = [...(series[item] || []).filter(([x]) => x !== d), [d, price]];
    if (!info[item] || !(info[item].d > d)) info[item] = { d, ...meta };
  }
  for (const name of Object.keys(series)) series[name] = compactSeries(series[name], today);
  const dates = new Set(Object.values(series).flatMap((s) => s.map(([d]) => d)));
  if (dates.size * Object.keys(series).length > MAX_CELLS) return fail(400, 'TOO_MANY', '날짜·템이 너무 많아요');

  const state = { ...(prev.state || {}), ...cleanState(body.state) };
  if (sources) for (const name of Object.keys(state)) if (!sources.has(name)) delete state[name];

  const changed = JSON.stringify(autoHist(series)) !== JSON.stringify(autoHist(prev.series || {})) || JSON.stringify(info) !== JSON.stringify(prev.info || {});
  await saveAuto(env.DB, { v: 1, src: SRC, at: new Date(now).toISOString(), series, info, state });
  if (changed && onChange) await onChange();
  return reply({ ok: true, changed, items: Object.keys(series).length, rows: rows.length });
}
