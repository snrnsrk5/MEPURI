#!/usr/bin/env node
/**
 * 핑크빈지지(pinkbean.gg) 물욕 시세 → 메푸리 자동 시세
 *
 *  1. 메푸리에 지금 수집 상태를 물어봐요 (GET /api/admin/auto-prices)
 *  2. 핑크빈이 새로 수집했을 때가 된 템만, 공개된 템 시세 페이지를 3초 간격으로 읽어요.
 *     내부 API(/api/)는 robots.txt와 이용약관이 막고 있어서 안 써요. 거절(403·429)당하면 바로 멈춰요.
 *  3. 그날 체결가 중앙값(억)을 호가 단위로 반올림하고 사이트 템 이름으로 바꿔서 메푸리에 보내요 (POST /api/admin/auto-prices).
 *     처음 받는 템은 페이지에 있는 최근 91일 시세도 같이 보내서, 지난 드롭도 그날 시세로 계산돼요.
 *
 * 사용법: node scripts/fetch-pinkbean-prices.mjs [--force] [--dry-run] [--only <핑크빈 템>] [--items <경로>] [--out <경로>]
 *   --force     수집 주기와 상관없이 다 가져와요 (최근 91일 시세도 다시 보내요)
 *   --dry-run   메푸리에 보내지 않고 결과만 보여줘요. SITE_URL·토큰이 없어도 돼요. --out을 주면 보낼 내용을 파일로 저장
 *   --only      그 템 하나만 (확인용)
 * 환경변수: SITE_URL (예: https://mepuri.bosslog.workers.dev) · PRICE_SYNC_TOKEN · PRICES_USER_AGENT(선택)
 * Node 18 이상, 설치할 패키지 없음.
 * 핑크빈 데이터 이용 조건: 출처 '핑크빈지지(pinkbean.gg)' + 시세 페이지 링크 표시 (https://pinkbean.gg/terms#data-license)
 */
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 테스트할 때만 핑크빈 주소를 로컬로 바꿔요. 그때만 간격·재시도 대기를 줄일 수 있어요 (실제 핑크빈엔 늘 3초 간격)
const TEST_BASE = process.env.PINKBEAN_BASE || '';
const PINKBEAN_BASE = TEST_BASE || 'https://pinkbean.gg/item-prices/';
export const AUTO_PATH = '/api/admin/auto-prices';
const DEFAULT_UA = 'Mozilla/5.0 (compatible; maple-ledger-price-bot/1.0)';
const GAP_MS = TEST_BASE ? Number(process.env.PRICES_GAP_MS ?? 3_000) : 3_000; // 핑크빈 요청 사이 간격
const TIMEOUT_MS = 20_000;
const RETRY_MS = TEST_BASE ? Number(process.env.PRICES_RETRY_MS ?? 10_000) : 10_000;
const DAY_MS = 86_400_000;
const KST_MS = 9 * 3_600_000;
const HISTORY_DAYS = 91; // 처음 받을 때 같이 보내는 기간 (사이트는 91일 넘으면 달마다 하나만 씀)
const OVERLAP_DAYS = 2; // 평소엔 지난번 기준일 이틀 전부터 다시 보냄 (늦게 들어온 체결 반영)
const RED_AFTER_MS = 20 * 3_600_000; // 같은 템 오류가 이만큼 이어지면 실행을 실패(빨간불)로
const POST_CHUNK = 1500; // 한 번에 보내는 줄 수 (Worker 한도 2000)
const MIN_POOL_TRADES = 10; // 그날 체결이 이보다 적으면 최근 거래를 모아서 (표본을 늘려서) 시세를 정해요
const MAX_POOL_DAYS = 14; // 모으는 기간은 최대 14일

// 일별 행 순서: [날짜, 체결 건수, 중앙값, 저가, 고가, 아래 5% 지점, 위 5% 지점, 시가, 종가, ?, 수량, 거래대금, 평균가]
// 핑크빈 템 페이지의 '일별 상세' 표·차트 값과 대조해서 확인한 순서예요. 아래/위 5% 지점이 null이면 저가/고가와 같다는 뜻.
const COL = { date: 0, trades: 1, median: 2, low: 3, high: 4, lowTrim: 5, highTrim: 6, open: 7, close: 8, turnover: 11, avg: 12 };
// 관리도 상수 d2: 정규분포에서 값 n개의 (최대 − 최소) 기댓값 ÷ σ  (n = 2…19)
const D2 = [NaN, NaN, 1.128, 1.693, 2.059, 2.326, 2.534, 2.704, 2.847, 2.97, 3.078, 3.173, 3.258, 3.336, 3.407, 3.472, 3.532, 3.588, 3.64, 3.689];

// 호가 단위 (억): [이 금액 미만이면, 이 단위로 반올림]. 단위는 1·2·5 × 10ⁿ
//  coarse: 물욕템 기본 — 한 칸이 가격의 약 2~5%라 숫자가 덜 들썩여요 (2~10억은 1,000만, 20~50억은 1억, 500~1,000억은 20억 …)
//  fine  : 솔 에르다 조각·채집 재료처럼 거래가 많고 자주 바뀌는 재화 — 한 칸이 약 0.5~2.5% (price-items.json에서 "tick": "fine")
export const TICKS = {
  coarse: [[0.01, 0.0001], [0.1, 0.001], [1, 0.01], [2, 0.05], [10, 0.1], [20, 0.5], [50, 1], [100, 2], [250, 5], [500, 10], [1000, 20], [2500, 50], [Infinity, 100]],
  fine: [[0.001, 0.000001], [0.01, 0.00001], [0.1, 0.0001], [1, 0.001], [2, 0.01], [5, 0.05], [20, 0.1], [50, 0.5], [200, 1], [500, 5], [2000, 10], [Infinity, 50]],
};

/** 억 단위 시세를 호가 단위로 반올림해요. 아주 싼 템도 0이 되지 않게 최소 한 칸. */
export function snapEok(eok, kind = 'coarse') {
  const [, tick] = (TICKS[kind] ?? TICKS.coarse).find(([max]) => eok < max);
  return Math.round(Math.max(1, Math.round(eok / tick)) * tick * 1e8) / 1e8;
}

// 오류 문구는 값이 바뀌지 않게 고정 (같은 오류가 이어질 때 '처음 난 시각'을 지키려고)
const ERR = {
  notFound: '핑크빈에 없는 템이에요 (404) — price-items.json의 이름이나 slug를 확인해 주세요',
  forbidden: '핑크빈이 접근을 거절했어요 (403) — 자동 수집을 멈췄어요',
  tooMany: '핑크빈이 요청이 많다고 했어요 (429) — 자동 수집을 멈췄어요',
  server: '핑크빈 서버 오류 (5xx)',
  network: '핑크빈에 연결하지 못했어요',
  noData: '페이지에서 시세 데이터를 못 찾았어요 (핑크빈 페이지 구조가 바뀌었을 수 있어요)',
  format: '일별 시세 형식이 예상과 달라요 (핑크빈 페이지 구조가 바뀌었을 수 있어요)',
  bucket: '추옵 구간을 페이지에서 못 찾았어요 (exStatBucket 확인)',
  noDay: '하루가 다 끝난 시세가 아직 없어요',
  collected: '수집 시각을 읽지 못했어요',
  enhanced: '핑크빈 시세가 강화된 템 기준(★)이라 노작 시세로 안 써요 — 꼭 쓰려면 allowEnhanced: true',
  redirect: '핑크빈이 다른 주소로 보냈어요 — price-items.json의 이름이나 slug를 확인해 주세요',
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, digits) => (v == null ? null : Number(v.toFixed(digits)));
const norm = (s) => String(s).replace(/[\s()]/g, '');
const dotted = (iso) => iso.replace(/-/g, '.');
export const kstDate = (ms) => new Date(ms + KST_MS).toISOString().slice(0, 10);
const addDays = (iso, days) => new Date(Date.parse(iso) + days * DAY_MS).toISOString().slice(0, 10);

/** 핑크빈 주소 이름: 괄호를 빼고 띄어쓰기를 '-'로 ('익셉셔널 해머 (귀고리)' → '익셉셔널-해머-귀고리') */
export const slugOf = (name) => name.replace(/[()]/g, ' ').trim().replace(/\s+/g, '-');
export const itemUrl = (entry) => PINKBEAN_BASE + encodeURIComponent(entry.slug || slugOf(entry.name));

/** 페이지에 심어진 Next.js 데이터(self.__next_f.push 조각)를 이어 붙여요. */
export function extractFlightData(html) {
  let payload = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g)) payload += JSON.parse(`"${m[1]}"`);
  return payload;
}

/**
 * 데이터 줄을 하나씩 돌려줘요. 줄은 '아이디:내용\n'인데, 긴 글은 '아이디:T<바이트 수 16진수>,<글>'로
 * 줄바꿈 없이 붙어 있어서 바이트 수만큼 건너뛰어야 다음 줄이 안 섞여요.
 */
export function* flightRows(payload) {
  const buf = Buffer.from(payload, 'utf8');
  let i = 0;
  while (i < buf.length) {
    const colon = buf.indexOf(0x3a, i);
    if (colon < 0) return;
    if (!/^[0-9a-fA-F]+$/.test(buf.toString('latin1', i, colon))) {
      const nl = buf.indexOf(0x0a, i); // 줄 머리가 아니면 다음 줄로
      if (nl < 0) return;
      i = nl + 1;
      continue;
    }
    if (buf[colon + 1] === 0x54 /* T */) {
      const comma = buf.indexOf(0x2c, colon + 2);
      const len = comma < 0 ? NaN : parseInt(buf.toString('latin1', colon + 2, comma), 16);
      if (!Number.isFinite(len) || len < 0) return; // 이상한 길이면 그만 읽음 (뒤로 돌아가 끝없이 도는 것 막기)
      i = comma + 1 + len;
      continue;
    }
    let nl = buf.indexOf(0x0a, colon + 1);
    if (nl < 0) nl = buf.length;
    yield buf.toString('utf8', colon + 1, nl);
    i = nl + 1;
  }
}

function* walk(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 80) return;
  if (!Array.isArray(node)) yield node;
  for (const v of Array.isArray(node) ? node : Object.values(node)) yield* walk(v, depth + 1);
}

/**
 * 이 템의 시세 객체(collectedAt·daily·name이 있는 것)를 찾아요. 이름은 띄어쓰기·괄호를 빼고 비교 (pageName이 있으면 그 이름으로).
 * 이름이 딱 같은 게 없으면, 페이지에 시세 객체가 하나뿐이고 이름이 서로 포함될 때만 써요 (fallback: true).
 */
export function findPriceData(payload, name, pageName) {
  const want = norm(pageName || name);
  const found = [];
  for (const row of flightRows(payload)) {
    if (row[0] !== '[' && row[0] !== '{') continue;
    let tree;
    try {
      tree = JSON.parse(row);
    } catch {
      continue;
    }
    for (const node of walk(tree)) {
      if (typeof node.collectedAt === 'string' && Array.isArray(node.daily) && typeof node.name === 'string') {
        if (norm(node.name) === want) return { data: node, fallback: false };
        found.push(node);
      }
    }
  }
  const got = found.length === 1 ? norm(found[0].name) : '';
  return got && (got.includes(want) || want.includes(got)) ? { data: found[0], fallback: true } : null;
}

function toRow(raw) {
  if (!Array.isArray(raw)) return null;
  const row = { date: raw[COL.date] };
  for (const [key, i] of Object.entries(COL)) if (key !== 'date') row[key] = num(raw[i]);
  return row;
}
// 메푸리가 받는 범위(억 단위, 0보다 크고 10만 억까지, 달력에 있는 날)를 벗어난 행은 미리 빼요 — 한 줄 때문에 전체가 거절되지 않게
function isValidRow(r) {
  return (
    typeof r?.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    new Date(Date.parse(r.date) || 0).toISOString().slice(0, 10) === r.date &&
    Number.isInteger(r.trades) &&
    r.trades >= 1 &&
    r.median > 0 &&
    r.median <= 100000 &&
    r.low > 0 &&
    r.high > 0 &&
    r.low <= r.median &&
    r.median <= r.high
  );
}

/**
 * 그날(i번째 끝난 날) 시세. 체결이 10건보다 적으면 10건이 될 때까지 그 전날들 거래를 모아요 (최대 14일).
 * 모았을 땐 날마다의 중앙값을 체결 수로 가중한 중앙값 (거래 하나하나는 안 보여서 가장 가까운 근사).
 */
export function pooledAt(done, i) {
  const end = done[i];
  const from = addDays(end.date, -(MAX_POOL_DAYS - 1));
  const win = [];
  let trades = 0;
  for (let j = i; j >= 0 && done[j].date >= from; j--) {
    win.push(done[j]);
    trades += done[j].trades;
    if (trades >= MIN_POOL_TRADES) break;
  }
  const lo = Math.min(...win.map((r) => r.lowTrim ?? r.low));
  const hi = Math.max(...win.map((r) => r.highTrim ?? r.high));
  if (win.length === 1) return { price: end.median, trades, days: 1, lo, hi };
  let acc = 0;
  let price = end.median;
  for (const r of [...win].sort((a, b) => a.median - b.median)) {
    acc += r.trades;
    if (acc * 2 >= trades) {
      price = r.median;
      break;
    }
  }
  return { price, trades, days: win.length, lo, hi };
}

/** 중앙값의 표본오차로 본 95% 범위(±, 억). 체결이 1건이면 null. 체결 표본이 무작위라고 본 근사치예요. */
export function sampleMargin(n, lo, hi) {
  if (!(n >= 2)) return null;
  // σ 추정: 20건 이상이면 5~95% 폭 ≈ 3.29σ, 그보다 적으면 값 n개의 기대 범위(d2)로 나눔 (5% 지점이 없으면 보수적으로 넓게 나와요)
  const sigma = (hi - lo) / (n >= 20 ? 3.29 : D2[n]);
  return (1.96 * 1.2533 * sigma) / Math.sqrt(n); // 중앙값의 표준오차 ≈ 1.2533·σ/√n
}

/** 신뢰도. 핑크빈이 거래를 일부만 뽑아 본 날(sampled)은 하루 전체 값이 아니라서 '보통'까지만 줘요. */
export function confidenceOf(trades, marginPct, sampled = false) {
  if (marginPct == null) return 'low';
  const c = trades >= 30 && marginPct <= 2 ? 'high' : trades >= 8 && marginPct <= 6 ? 'medium' : 'low';
  return sampled && c === 'high' ? 'medium' : c;
}

class ItemError extends Error {}

/**
 * 핑크빈 시세 객체 → 대표 시세(마지막으로 끝난 날) + 지난 날짜 시세.
 * since(YYYY-MM-DD)부터의 끝난 날만 history에 넣어요.
 */
export function summarize(data, { exStatBucket, since, now = Date.now() } = {}) {
  const parsed = Date.parse(data.collectedAt);
  if (Number.isNaN(parsed)) throw new ItemError(ERR.collected);
  const collectedMs = Math.min(parsed, now); // 핑크빈 시계가 앞서 있어도 진행 중인 날을 끝난 날로 보지 않게
  const cadence = num(data.cadenceDays);
  let series = data.daily;
  let basis = typeof data.basis === 'string' ? data.basis : null;
  if (exStatBucket != null) {
    const bucket = (Array.isArray(data.dailyByExStat) ? data.dailyByExStat : []).find((b) => b?.bucket === exStatBucket);
    if (!bucket || !Array.isArray(bucket.daily)) throw new ItemError(ERR.bucket);
    series = bucket.daily;
    basis = typeof bucket.label === 'string' ? bucket.label : basis;
  }
  const rows = series.map(toRow).filter(isValidRow).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) throw new ItemError(ERR.format);
  // 수집한 날(한국 시간) 행은 아직 진행 중인 하루라서 빼요 (핑크빈 화면과 같은 기준)
  const collectedDay = kstDate(collectedMs);
  const done = rows.filter((r) => r.date < collectedDay);
  if (!done.length) throw new ItemError(ERR.noDay);
  const last = done.length - 1;
  const p = pooledAt(done, last);
  const margin = sampleMargin(p.trades, p.lo, p.hi);
  const marginPct = margin == null ? null : round((margin / p.price) * 100, 2);
  const sampled = data.sampled === true;
  const history = [];
  done.forEach((r, i) => {
    if (!since || r.date >= since) {
      const q = pooledAt(done, i);
      history.push({ d: dotted(r.date), price: q.price, n: q.trades });
    }
  });
  return {
    d: dotted(done[last].date),
    price: p.price, // 억
    n: p.trades,
    days: p.days, // 거래를 모은 날 수 (1이면 그날 거래만)
    mg: marginPct,
    conf: confidenceOf(p.trades, marginPct, sampled),
    sampled,
    basis,
    cadenceDays: cadence == null ? null : Math.min(Math.max(cadence, 0.25), 7), // 이상한 주기로 몇 주씩 안 받는 일 없게
    collectedAt: new Date(collectedMs).toISOString(),
    history,
  };
}

/** 설정이 바뀌었는지 보는 표시 (바뀌면 다시 받아요) */
export const optsOf = (e) => JSON.stringify({ b: e.exStatBucket ?? null, as: [...e.as].sort(), s: e.slug ?? null, t: e.tick ?? 'coarse' });

/** 지난번 수집 시각 + 핑크빈 수집 주기가 지났거나, 오류였거나, 설정이 바뀌었으면 받을 때예요. */
export function isDue(st, now, opts) {
  if (!st || st.error || st.opts !== opts || !st.collectedAt || !(st.cadenceDays > 0)) return true;
  return now >= Date.parse(st.collectedAt) + st.cadenceDays * DAY_MS - 30 * 60_000;
}

export async function loadConfig(path) {
  const text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, ''); // 메모장·PowerShell이 붙이는 BOM 무시
  const items = JSON.parse(text).items;
  if (!Array.isArray(items) || !items.length) throw new Error(`${path}에 items 목록이 없어요`);
  const names = new Set();
  const siteNames = new Set();
  return items.map((raw, i) => {
    const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw new Error(`items[${i}]에 name이 없어요`);
    if (names.has(name)) throw new Error(`'${name}'이(가) 두 번 들어 있어요`);
    names.add(name);
    const as = (Array.isArray(raw.as) && raw.as.length ? raw.as : [name]).map((s) => String(s).replace(/\s+/g, ' ').trim());
    for (const s of as) {
      if (!s || s.length > 60) throw new Error(`'${name}'의 사이트 템 이름이 이상해요`);
      if (siteNames.has(s)) throw new Error(`사이트 템 '${s}'에 시세가 두 군데서 들어와요`);
      siteNames.add(s);
    }
    const exStatBucket = Number.isInteger(raw.exStatBucket) ? raw.exStatBucket : undefined;
    const slug = typeof raw.slug === 'string' && raw.slug.trim() ? raw.slug.trim() : undefined;
    const pageName = typeof raw.pageName === 'string' && raw.pageName.trim() ? raw.pageName.trim() : undefined;
    if (raw.tick != null && !TICKS[raw.tick]) throw new Error(`'${name}'의 tick은 "fine"이나 "coarse"만 돼요`);
    const tick = raw.tick ?? 'coarse';
    return { name, as, exStatBucket, slug, pageName, tick, allowEnhanced: raw.allowEnhanced === true };
  });
}

class StopRun extends Error {
  constructor(message, red) {
    super(message);
    this.red = red; // true면 실행을 빨간불로 (막혔을 수 있음)
  }
}

async function fetchPage(url, userAgent) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'user-agent': userAgent, accept: 'text/html', 'accept-language': 'ko' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      if (attempt >= 2) throw new StopRun(ERR.network, false);
      await sleep(RETRY_MS);
      continue;
    }
    if (res.url) {
      // 다른 곳으로 넘어갔으면 쓰지 않음 (다른 템 시세를 받거나 약관이 다루지 않는 주소로 가는 것 막기)
      const at = new URL(res.url);
      const base = new URL(PINKBEAN_BASE);
      if (at.origin !== base.origin || !at.pathname.startsWith(base.pathname)) throw new ItemError(ERR.redirect);
    }
    if (res.status === 404) throw new ItemError(ERR.notFound);
    if (res.status === 403) throw new StopRun(ERR.forbidden, true);
    if (res.status === 429) throw new StopRun(ERR.tooMany, true);
    if (res.status >= 500) {
      if (attempt >= 2) throw new StopRun(ERR.server, false);
      await sleep(RETRY_MS);
      continue;
    }
    if (!res.ok) throw new ItemError(`핑크빈 응답이 이상해요 (${res.status})`);
    return await res.text();
  }
}

async function siteCall(method, body, { siteUrl, token, userAgent }) {
  const res = await fetch(new URL(AUTO_PATH, siteUrl), {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': userAgent },
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`메푸리 응답 ${res.status}${j?.error?.message ? ` — ${j.error.message}` : ''}`);
  return j;
}

function parseArgs(argv) {
  const args = { force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') args.force = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--out' || a === '--items' || a === '--only') {
      const value = argv[++i];
      if (!value) throw new Error(`${a} 뒤에 값을 적어 주세요`);
      args[a.slice(2)] = value;
    } else throw new Error(`모르는 옵션이에요: ${a}`);
  }
  return args;
}

const fmtEok = (v) => (v >= 1 ? `${round(v, 2)}억` : v >= 0.0001 ? `${round(v * 1e4, 1)}만` : `${Math.round(v * 1e8)}메소`);
const CONF_KO = { high: '높음', medium: '보통', low: '낮음' };

export async function main(argv = [], env = process.env) {
  const args = parseArgs(argv);
  const itemsPath = resolve(args.items ?? fileURLToPath(new URL('./price-items.json', import.meta.url)));
  const conn = {
    siteUrl: env.SITE_URL ? String(env.SITE_URL).replace(/\/+$/, '') : '',
    token: env.PRICE_SYNC_TOKEN || '',
    userAgent: env.PRICES_USER_AGENT || DEFAULT_UA,
  };
  const useSite = !args.dryRun || (conn.siteUrl && conn.token);
  if (!args.dryRun && (!conn.siteUrl || !conn.token)) throw new Error('SITE_URL과 PRICE_SYNC_TOKEN이 필요해요 (--dry-run이면 없어도 돼요)');
  // 다른 목록 파일로 메푸리에 보내면, 그 목록에 없는 템이 자동 시세에서 지워져요 → 확인용(--dry-run)으로만
  if (args.items && !args.dryRun && !TEST_BASE) throw new Error('--items는 --dry-run과 같이만 써요 (목록에 없는 템은 메푸리 자동 시세에서 지워져서)');

  const entries = await loadConfig(itemsPath);
  const targets = args.only ? entries.filter((e) => e.name === args.only) : entries;
  if (!targets.length) throw new Error(`price-items.json에 '${args.only}'이(가) 없어요`);

  const remote = useSite ? await siteCall('GET', null, conn) : { state: {} };
  const state = remote?.state && typeof remote.state === 'object' ? remote.state : {};
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const rows = [];
  const newState = {};
  const report = [];
  let stop = null;
  let requested = false;
  for (const e of targets) {
    const st = state[e.name];
    const opts = optsOf(e);
    if (stop) break;
    if (!args.force && !isDue(st, now, opts)) {
      console.log(`· ${e.name}: 핑크빈 다음 수집 전이라 건너뜀`);
      continue;
    }
    if (requested) await sleep(GAP_MS);
    requested = true;
    const url = itemUrl(e);
    try {
      const found = findPriceData(extractFlightData(await fetchPage(url, conn.userAgent)), e.name, e.pageName);
      if (!found) throw new ItemError(ERR.noData);
      if (found.fallback) console.log(`::warning::${e.name}: 페이지 속 이름 '${found.data.name}'로 찾았어요 — 맞으면 price-items.json에 "pageName"으로 적어 두세요`);
      const fresh = args.force || !st?.d || st.opts !== opts; // 처음이거나 설정이 바뀌면 최근 91일도 보냄
      const since = fresh ? addDays(kstDate(now), -HISTORY_DAYS) : addDays(st.d.replace(/\./g, '-'), -OVERLAP_DAYS);
      const s = summarize(found.data, { exStatBucket: e.exStatBucket, since, now });
      if (/★\s*[1-9]/.test(s.basis ?? '') && !e.allowEnhanced) throw new ItemError(ERR.enhanced); // 노작이 아닌 시세는 막음
      newState[e.name] = { collectedAt: s.collectedAt, cadenceDays: s.cadenceDays ?? undefined, opts, d: s.d };
      if (!fresh && st?.collectedAt === s.collectedAt && !st.error) {
        console.log(`· ${e.name}: 아직 새 데이터 없음 (${s.d})`);
        continue;
      }
      const price = snapEok(s.price, e.tick); // 호가 단위로 반올림한 값을 보내요 (지난 시세도 같은 규칙)
      for (const item of e.as) {
        for (const h of s.history) if (h.d !== s.d) rows.push({ d: h.d, item, price: snapEok(h.price, e.tick), n: h.n });
        rows.push({ d: s.d, item, price, n: s.n, days: s.days, conf: s.conf, mg: s.mg ?? undefined, url, basis: s.basis ?? undefined });
      }
      report.push({ name: e.name, as: e.as, d: s.d, price, raw: s.price, tick: e.tick, n: s.n, days: s.days, mg: s.mg, conf: s.conf, history: s.history.length, basis: s.basis });
      const trades = s.days > 1 ? `최근 ${s.days}일 체결 ${s.n}건` : `체결 ${s.n}건`;
      const shown = price === s.price ? fmtEok(price) : `${fmtEok(price)} (${fmtEok(s.price)})`;
      console.log(`✓ ${e.name}${e.as.join() !== e.name ? ` → ${e.as.join(', ')}` : ''}: ${s.d.slice(5)} ${shown} · ${trades} · ±${s.mg ?? '?'}% · 신뢰도 ${CONF_KO[s.conf]}${s.history.length > 1 ? ` · 지난 시세 ${s.history.length - 1}일치` : ''}`);
    } catch (err) {
      if (err instanceof StopRun) stop = err;
      const msg = err instanceof ItemError || err instanceof StopRun ? err.message : ERR.noData;
      if (!(err instanceof ItemError) && !(err instanceof StopRun)) console.log(`  (${e.name}: ${err?.message ?? err})`);
      newState[e.name] = { ...(st || {}), error: msg, errorAt: st?.error === msg && st.errorAt ? st.errorAt : nowIso };
      console.log(`::warning::${e.name}: ${msg}`);
    }
  }

  const payload = {
    src: 'pinkbean',
    items: entries.flatMap((e) => e.as),
    sources: entries.map((e) => e.name),
    rows,
    state: newState,
  };
  rows.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)); // 오래된 날짜부터 (최신 줄의 출처 정보가 마지막에 남게)

  if (args.out) {
    await writeFile(resolve(args.out), JSON.stringify({ payload, report }, null, 2) + '\n', 'utf8');
    console.log(`보낼 내용을 저장했어요 → ${resolve(args.out)}`);
  }
  if (args.dryRun) {
    console.log(`(--dry-run) 메푸리에 안 보냈어요: 시세 ${rows.length}줄, 상태 ${Object.keys(newState).length}개`);
  } else if (rows.length || Object.keys(newState).length) {
    let changed = false;
    for (let i = 0; i < Math.max(rows.length, 1); i += POST_CHUNK) {
      const last = i + POST_CHUNK >= rows.length;
      const res = await siteCall('POST', { ...payload, rows: rows.slice(i, i + POST_CHUNK), state: last ? newState : {} }, conn);
      changed ||= !!res?.changed;
    }
    console.log(`메푸리에 보냈어요: 시세 ${rows.length}줄${changed ? ' (사이트 시세가 바뀜)' : ' (바뀐 시세 없음)'}`);
  } else {
    console.log('보낼 게 없어요');
  }

  // 실행 결과: 거절당해 멈췄거나, 같은 오류가 오래 이어지는 템이 있으면 실패(빨간불)로 — GitHub가 메일로 알려줘요
  const lasting = Object.entries({ ...state, ...newState }).filter(
    ([name, s]) => entries.some((e) => e.name === name) && s?.error && s.errorAt && now - Date.parse(s.errorAt) >= RED_AFTER_MS,
  );
  for (const [name, s] of lasting) console.log(`::error::${name}: ${s.error} (${s.errorAt}부터)`);
  if (stop) console.log(`${stop.red ? '::error::' : '::warning::'}${stop.message}`);
  return stop?.red || lasting.length ? 1 : 0;
}

// 직접 돌렸을 때만 실행 (테스트가 불러갈 땐 안 돌아요). 바로가기·연결 폴더로 실행해도 맞게 실제 경로끼리 비교해요
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}
if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(`::error::${err?.message ?? err}`);
      process.exitCode = 1;
    },
  );
}
