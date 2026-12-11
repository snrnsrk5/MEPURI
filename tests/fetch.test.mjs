// scripts/fetch-pinkbean-prices.mjs 테스트:  node --test
// 가짜 핑크빈 페이지 → 수집 스크립트 → 진짜 Worker 모듈(auto-prices.js) → D1(SQLite)까지 한 번에 돌려 봐요. 인터넷은 안 써요.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeD1 } from './d1-shim.mjs';
import { autoPricesRoute, withAuto } from '../auto-prices.js';

process.env.PINKBEAN_BASE = 'https://pinkbean.test/item-prices/';
process.env.PRICES_GAP_MS = '0';
process.env.PRICES_RETRY_MS = '0';
const m = await import('../scripts/fetch-pinkbean-prices.mjs');

const TOKEN = 'test-token-0123456789-abcdef';
const KST = 9 * 3600e3;
const iso = (offset) => new Date(Date.now() + KST + offset * 864e5).toISOString().slice(0, 10);
const dot = (offset) => iso(offset).replace(/-/g, '.');

/** 핑크빈 템 페이지 흉내: 시세 객체 바로 앞에 줄바꿈 없는 긴 글(T 줄, 한글이라 여러 바이트)을 둬요 */
function page(name, { median = 10, days = 5, trades = 40, cadenceDays = 1, sampled, buckets, basis = '노작 · ★0 · 잠재 없음' } = {}) {
  const daily = [];
  for (let i = days; i >= 0; i--) daily.push([iso(-i), trades, median + i, median + i - 0.1, median + i + 0.1, null, null, median + i, median + i, null, null, 400, median + i]);
  const data = { collectedAt: new Date(Date.now() - 3600e3).toISOString(), name, daily, cadenceDays, basis, sampled, dailyByExStat: buckets };
  const text = '가나다'.repeat(200);
  const payload = `0:["$","html",null,{}]\n1a:T${Buffer.byteLength(text).toString(16)},${text}1b:["$","div",null,${JSON.stringify({ children: [data] })}]\n`;
  const cut = Math.floor(payload.length / 2);
  return [payload.slice(0, cut), payload.slice(cut)].map((c) => `<script>self.__next_f.push([1,${JSON.stringify(c)}])</script>`).join('');
}

let env, calls, pages, realFetch, dir;
before(async () => {
  realFetch = globalThis.fetch;
  dir = await mkdtemp(join(tmpdir(), 'pb-test-'));
});
after(async () => {
  globalThis.fetch = realFetch;
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  env = { DB: makeD1(), PRICE_SYNC_TOKEN: TOKEN, bumps: 0 };
  calls = [];
  pages = {};
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host === 'pinkbean.test') {
      const slug = decodeURIComponent(url.pathname.split('/').pop());
      calls.push(slug);
      const p = pages[slug];
      if (typeof p === 'number') return new Response('', { status: p });
      if (typeof p === 'function') return p();
      return p ? new Response(p, { status: 200 }) : new Response('not found', { status: 404 });
    }
    if (url.host === 'mepuri.test') return autoPricesRoute(new Request(url, init), env, { onChange: () => env.bumps++ });
    throw new Error(`예상 못 한 요청: ${url}`);
  };
});
const SITE = { SITE_URL: 'https://mepuri.test', PRICE_SYNC_TOKEN: TOKEN };
async function config(items) {
  const path = join(dir, `items-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(path, '\uFEFF' + JSON.stringify({ items }), 'utf8'); // BOM이 붙어 있어도 읽혀야 함
  return path;
}
const quiet = async (fn) => {
  const log = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  try {
    return { code: await fn(), lines };
  } finally {
    console.log = log;
  }
};

test('핑크빈 주소: 괄호는 빼고 띄어쓰기는 -', () => {
  assert.equal(m.slugOf('익셉셔널 해머 (귀고리)'), '익셉셔널-해머-귀고리');
  assert.equal(m.slugOf('리스트레인트 링 (4레벨)'), '리스트레인트-링-4레벨');
  assert.equal(m.itemUrl({ name: '솔 에르다 조각' }), 'https://pinkbean.test/item-prices/' + encodeURIComponent('솔-에르다-조각'));
  assert.equal(m.itemUrl({ name: 'x', slug: 'custom-slug' }), 'https://pinkbean.test/item-prices/custom-slug');
});

test('줄바꿈 없는 긴 글(T 줄)을 건너뛰고 시세를 찾아요', () => {
  const f = m.findPriceData(m.extractFlightData(page('몽환의 벨트')), '몽환의 벨트');
  assert.equal(f.fallback, false);
  assert.equal(f.data.name, '몽환의 벨트');
  const g = m.findPriceData(m.extractFlightData(page('리스트레인트 링')), '리스트레인트 링 4레벨');
  assert.equal(g.fallback, true, '페이지에 하나뿐이고 이름이 서로 포함되면 씀');
  assert.equal(m.findPriceData(m.extractFlightData(page('창세의 뱃지')), '몽환의 벨트'), null, '전혀 다른 이름이면 안 씀');
  assert.equal(m.findPriceData(m.extractFlightData(page('완전히 다른 이름')), 'X', '완전히 다른 이름').fallback, false, 'pageName으로 직접');
});

test('이상한 길이(음수)의 T 줄이 와도 멈추지 않고 끝나요', () => {
  const rows = [...m.flightRows('1:T-6,abc\n2:["$",{"a":1}]\n')];
  assert.ok(rows.length <= 1);
});

test('대표 시세는 마지막으로 끝난 날, 지난 시세는 since부터', () => {
  const data = m.findPriceData(m.extractFlightData(page('A', { median: 10, days: 5 })), 'A').data;
  const s = m.summarize(data, { since: iso(-3) });
  assert.equal(s.d, dot(-1));
  assert.equal(s.price, 11);
  assert.deepEqual(s.history.map((h) => h.d), [dot(-3), dot(-2), dot(-1)]);
  assert.equal(s.conf, 'high');
  const sampled = m.summarize(m.findPriceData(m.extractFlightData(page('A', { sampled: true })), 'A').data);
  assert.equal(sampled.conf, 'medium', '일부만 뽑아 본 날은 보통까지');
  assert.throws(() => m.summarize(data, { exStatBucket: 0 }), /추옵 구간/);
});

test('거래가 적은 날은 10건이 될 때까지 최근 거래를 모아요 (최대 14일)', () => {
  // 하루 1건씩, 값은 날마다 다름 (어제 = median+1, 그 전날 = median+2 …)
  const data = m.findPriceData(m.extractFlightData(page('B', { median: 100, days: 20, trades: 1 })), 'B').data;
  const s = m.summarize(data);
  assert.equal(s.days, 10, '1건씩 10일');
  assert.equal(s.n, 10);
  assert.equal(s.price, 105, '어제부터 10일치(101~110)의 가중 중앙값');
  const daily = m.summarize(m.findPriceData(m.extractFlightData(page('C', { median: 100, trades: 12 })), 'C').data);
  assert.equal(daily.days, 1, '10건 넘으면 그날 거래만');
  assert.equal(daily.price, 101);
  const thin = m.pooledAt([{ date: '2026-11-01', trades: 1, median: 5, low: 5, high: 5 }, { date: '2026-11-30', trades: 2, median: 9, low: 8, high: 10 }], 1);
  assert.equal(thin.days, 1, '14일보다 오래된 거래는 안 모음');
});

test('핑크빈 시세가 강화된 템 기준(★22 등)이면 막아요 — allowEnhanced로만 허용', async () => {
  pages['가디언-엔젤-링'] = page('가디언 엔젤 링', { basis: '★22 · 주스탯 30%' });
  const blocked = await quiet(async () => m.main(['--items', await config([{ name: '가디언 엔젤 링' }])], SITE));
  assert.ok(blocked.lines.some((l) => l.startsWith('::warning::가디언 엔젤 링') && l.includes('강화된 템 기준')));
  assert.equal(await withAuto(env.DB, { hist: [] }).then((b) => b.auto?.items['가디언 엔젤 링']), undefined);
  const allowed = await quiet(async () => m.main(['--items', await config([{ name: '가디언 엔젤 링', allowEnhanced: true }])], SITE));
  assert.equal(allowed.code, 0);
  assert.equal((await withAuto(env.DB, { hist: [] })).auto.items['가디언 엔젤 링'].basis, '★22 · 주스탯 30%');
});

test('호가 단위 반올림: 물욕템(coarse)은 한 칸 2~5%, 솔·채집(fine)은 더 촘촘하게', () => {
  const coarse = [[2.22, 2.2], [5.9, 5.9], [11.1, 11], [15.3, 15.5], [21.5, 22], [26.3, 26], [36.2, 36], [57.6, 58], [59, 60], [173.3, 175], [253.8, 250], [514.3, 520], [550, 560], [631.7, 640], [880, 880], [1250, 1250], [3400, 3400], [0.395, 0.4]];
  for (const [raw, want] of coarse) assert.equal(m.snapEok(raw), want, `coarse ${raw}`);
  const fine = [[0.0572, 0.0572], [2.22, 2.2], [36.2, 36], [173.3, 173], [514.3, 510]];
  for (const [raw, want] of fine) assert.equal(m.snapEok(raw, 'fine'), want, `fine ${raw}`);
  assert.equal(m.snapEok(0.00003), 0.0001, '아주 싼 템도 0이 아니라 최소 한 칸');
  assert.equal(m.snapEok(0.0000003, 'fine'), 0.000001);
});

test('같은 시세도 tick 설정대로 반올림해서 보내요', async () => {
  pages['A'] = page('A', { median: 172.3 }); // 어제 173.3억
  pages['B'] = page('B', { median: 172.3 });
  const items = await config([{ name: 'A' }, { name: 'B', tick: 'fine' }]);
  const { code } = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(code, 0);
  const last = (await withAuto(env.DB, { hist: [] })).hist.at(-1);
  assert.equal(last.d, dot(-1));
  assert.deepEqual(last.p, { A: 175, B: 173 });
  await assert.rejects(m.loadConfig(await config([{ name: 'C', tick: 'tiny' }])), /tick/);
});

test('설정 파일: BOM 무시, 같은 이름·같은 사이트 템 중복은 막음', async () => {
  const ok = await m.loadConfig(await config([{ name: '미트라의 분노', as: ['미트라의 분노 선택 상자'] }, { name: 'A' }]));
  assert.deepEqual(ok.map((e) => e.as), [['미트라의 분노 선택 상자'], ['A']]);
  await assert.rejects(m.loadConfig(await config([{ name: 'A' }, { name: 'A' }])), /두 번/);
  await assert.rejects(m.loadConfig(await config([{ name: 'A', as: ['X'] }, { name: 'B', as: ['X'] }])), /두 군데/);
});

test('받을 때: 처음·오류·설정 변경·수집 주기 지남', () => {
  const now = Date.now();
  const st = { collectedAt: new Date(now - 3600e3).toISOString(), cadenceDays: 1, opts: 'o' };
  assert.equal(m.isDue(undefined, now, 'o'), true);
  assert.equal(m.isDue(st, now, 'o'), false);
  assert.equal(m.isDue({ ...st, error: 'x' }, now, 'o'), true);
  assert.equal(m.isDue(st, now, 'other'), true);
  assert.equal(m.isDue(st, now + 864e5, 'o'), true);
});

test('처음 실행: 지난 시세까지 보내고, 상자 이름에도 같은 시세를 넣어요', async () => {
  pages['몽환의-벨트'] = page('몽환의 벨트', { median: 36 });
  pages['미트라의-분노'] = page('미트라의 분노', { median: 15 });
  const items = await config([{ name: '몽환의 벨트' }, { name: '미트라의 분노', as: ['미트라의 분노 선택 상자'] }, { name: '없는 템' }]);
  const { code, lines } = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(code, 0, '처음 난 오류는 경고만');
  assert.ok(lines.some((l) => l.startsWith('::warning::없는 템')));
  const pub = await withAuto(env.DB, { hist: [{ d: '2000.01.01', p: { '몽환의 벨트': 39 } }] });
  const last = pub.hist.at(-1);
  assert.equal(last.d, dot(-1));
  assert.deepEqual(last.p, { '몽환의 벨트': 37, '미트라의 분노 선택 상자': 16 });
  assert.equal(pub.hist.filter((h) => h.d !== '2000.01.01').length, 5, '지난 5일치');
  assert.equal(pub.auto.items['미트라의 분노 선택 상자'].n, 40);
  assert.equal(pub.auto.items['미트라의 분노 선택 상자'].url, undefined, '출처 링크는 https://pinkbean.gg/ 주소만 받아요 (테스트 주소는 버림)');
  assert.ok(env.bumps >= 1);

  // 바로 다시: 수집 주기 전이라 핑크빈엔 오류 난 템만 다시 물어봄
  calls.length = 0;
  const again = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(again.code, 0);
  assert.deepEqual(calls, ['없는-템']);
});

test('같은 오류가 20시간 넘게 이어지면 실패(빨간불)로', async () => {
  const items = await config([{ name: '없는 템' }]);
  await quiet(() => m.main(['--items', items], SITE));
  const row = await env.DB.prepare("SELECT v FROM site_conf WHERE k = 'auto'").first();
  const a = JSON.parse(row.v);
  a.state['없는 템'].errorAt = new Date(Date.now() - 21 * 3600e3).toISOString();
  await env.DB.prepare("UPDATE site_conf SET v = ?1 WHERE k = 'auto'").bind(JSON.stringify(a)).run();
  const { code, lines } = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(code, 1);
  assert.ok(lines.some((l) => l.startsWith('::error::없는 템')));
});

test('429를 받으면 바로 멈추고 실패로 (더 안 물어봄)', async () => {
  pages['A'] = 429;
  pages['B'] = page('B');
  const items = await config([{ name: 'A' }, { name: 'B' }]);
  const { code } = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(code, 1);
  assert.deepEqual(calls, ['A']);
});

test('핑크빈 서버 오류는 한 번 더 해 보고 멈춰요 (경고만)', async () => {
  pages['A'] = 503;
  pages['B'] = page('B');
  const items = await config([{ name: 'A' }, { name: 'B' }]);
  const { code, lines } = await quiet(() => m.main(['--items', items], SITE));
  assert.equal(code, 0);
  assert.deepEqual(calls, ['A', 'A']);
  assert.ok(lines.some((l) => l.includes('핑크빈 서버 오류')));
});

test('--dry-run은 메푸리에 안 보내고 파일로만', async () => {
  pages['A'] = page('A');
  const out = join(dir, 'out.json');
  const items = await config([{ name: 'A' }]);
  const { code } = await quiet(() => m.main(['--dry-run', '--items', items, '--out', out], {}));
  assert.equal(code, 0);
  const saved = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(saved.payload.rows.at(-1).item, 'A');
  assert.equal(saved.payload.rows.at(-1).d, dot(-1));
  assert.equal(await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'site_conf'").first(), null, 'D1은 그대로');
});
