// auto-prices.js 테스트:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-shim.mjs';
import { AUTO_PATH, autoPricesRoute, withAuto, compactSeries, autoHist, mixManual } from '../auto-prices.js';

const TOKEN = 'test-token-0123456789-abcdef';
const day = (offset) => new Date(Date.now() + 9 * 3600e3 + offset * 864e5).toISOString().slice(0, 10).replace(/-/g, '.');
const call = (env, { method = 'POST', body, token = TOKEN, ip = '1.2.3.4' } = {}) =>
  autoPricesRoute(
    new Request('https://mepuri.test' + AUTO_PATH, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'CF-Connecting-IP': ip },
      body: body == null ? undefined : JSON.stringify(body),
    }),
    env,
    { onChange: () => env.changes++ },
  );
const fresh = () => ({ DB: makeD1(), PRICE_SYNC_TOKEN: TOKEN, changes: 0 });

test('비밀값이 없거나 짧으면 꺼져 있어요 (503)', async () => {
  const r = await call({ DB: makeD1() }, { method: 'GET' });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.name, 'AUTO_OFF');
  assert.equal((await call({ DB: makeD1(), PRICE_SYNC_TOKEN: 'short' }, { method: 'GET' })).status, 503);
});

test('토큰이 틀리면 401, 1분에 10번 틀리면 429', async () => {
  const env = fresh();
  for (let i = 0; i < 10; i++) assert.equal((await call(env, { method: 'GET', token: 'wrong-token-wrong-token-xx', ip: '9.9.9.9' })).status, 401);
  assert.equal((await call(env, { method: 'GET', token: TOKEN, ip: '9.9.9.9' })).status, 429, '막힌 동안은 맞는 토큰도 기다려야 해요');
  assert.equal((await call(env, { method: 'GET', ip: '8.8.8.8' })).status, 200, '다른 주소는 그대로');
});

test('보낸 시세를 저장하고, 공개 응답 hist에 날짜별로 섞어요', async () => {
  const env = fresh();
  const d1 = day(-2), d2 = day(-1);
  const r = await call(env, {
    body: {
      src: 'pinkbean',
      items: ['몽환의 벨트', '미트라의 분노 선택 상자'],
      sources: ['몽환의 벨트', '미트라의 분노'],
      rows: [
        { d: d1, item: '몽환의 벨트', price: 37.4, n: 367, conf: 'high', mg: 0.5, url: 'https://pinkbean.gg/item-prices/x', basis: '노작' },
        { d: d2, item: '몽환의 벨트', price: 36.2, n: 44, conf: 'high', mg: 0.9 },
        { d: d2, item: '미트라의 분노 선택 상자', price: 15.3, n: 185, conf: 'high' },
      ],
      state: { '몽환의 벨트': { collectedAt: '2026-11-30T15:33:19.377Z', cadenceDays: 0.64, opts: 'a', d: d2 } },
    },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, changed: true, items: 2, rows: 3 });
  assert.equal(env.changes, 1);

  const manual = { hist: [{ d: '2000.01.01', p: { '몽환의 벨트': 39, '영롱한 달빛 포션': 9 } }], conf: {}, ver: '1' };
  const pub = await withAuto(env.DB, manual);
  assert.deepEqual(pub.hist, [
    { d: '2000.01.01', p: { '몽환의 벨트': 39, '영롱한 달빛 포션': 9 } },
    { d: d1, p: { '몽환의 벨트': 37.4 } },
    { d: d2, p: { '몽환의 벨트': 36.2, '미트라의 분노 선택 상자': 15.3 } },
  ]);
  assert.equal(pub.auto.src.name, '핑크빈지지');
  assert.deepEqual(pub.auto.items['몽환의 벨트'], { d: d2, n: 44, conf: 'high', mg: 0.9 });

  const admin = await withAuto(env.DB, manual, { merge: false });
  assert.deepEqual(admin.hist, manual.hist, '관리 화면은 손으로 넣은 시세만');
  assert.equal(admin.auto.hist.length, 2);

  const st = await (await call(env, { method: 'GET' })).json();
  assert.equal(st.state['몽환의 벨트'].cadenceDays, 0.64);
});

test('같은 걸 또 보내면 바뀐 게 없다고 알려요 (판 번호 안 바뀜)', async () => {
  const env = fresh();
  const body = { items: ['거대한 공포'], rows: [{ d: day(-1), item: '거대한 공포', price: 38.2 }] };
  assert.equal((await (await call(env, { body })).json()).changed, true);
  assert.equal((await (await call(env, { body })).json()).changed, false);
  assert.equal(env.changes, 1);
});

test('이상한 값은 통째로 거절해요', async () => {
  const env = fresh();
  const bad = async (row, name, items = ['a']) => {
    const rows = row ? [row] : [];
    const r = await call(env, { body: items === null ? { rows } : { items, rows } }); // null = items를 아예 안 보냄

    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.name, name);
  };
  await bad({ d: '2026-11-30', item: 'a', price: 1 }, 'DATE');
  await bad({ d: day(5), item: 'a', price: 1 }, 'DATE');
  await bad({ d: day(-500), item: 'a', price: 1 }, 'DATE');
  await bad({ d: '2026.11.31', item: 'a', price: 1 }, 'DATE'); // 달력에 없는 날
  await bad({ d: day(-1), item: '', price: 1 }, 'ITEM');
  await bad({ d: day(-1), item: 'x'.repeat(61), price: 1 }, 'ITEM');
  await bad({ d: day(-1), item: '영롱한 달빛 포션', price: 1 }, 'ITEM'); // 목록(items)에 없는 템
  await bad({ d: day(-1), item: 'a', price: 0 }, 'PRICE');
  await bad({ d: day(-1), item: 'a', price: '3' }, 'PRICE');
  await bad({ d: day(-1), item: 'a', price: 100001 }, 'PRICE');
  await bad(null, 'ITEMS', []); // 빈 목록으로 통째로 지워지는 것 막기
  await bad(null, 'ITEMS', null);
  assert.equal((await call(env, { body: { items: ['a'], rows: 'x' } })).status, 400);
  assert.equal(env.changes, 0);
});

test('같은 날 손으로 고친 값이 자동 시세를 이기고, 한 줄로 합쳐요 (12.19)', async () => {
  const env = fresh();
  await call(env, { body: { items: ['A'], rows: [{ d: day(-1), item: 'A', price: 5 }] } });
  const pub = await withAuto(env.DB, { hist: [{ d: '2000.01.01', p: { A: 1, B: 2 } }, { d: day(-1), p: { B: 3, A: 9 } }] });
  assert.deepEqual(pub.hist, [{ d: '2000.01.01', p: { A: 1, B: 2 } }, { d: day(-1), p: { A: 9, B: 3 } }]);
});

test('그날 고친 값은 핑크빈에 더 새 날짜 시세가 나오기 전까지 이어져요', () => {
  const { series, keep } = mixManual(
    { A: [['2026.12.10', 10], ['2026.12.12', 12], ['2026.12.15', 15]], B: [['2026.12.11', 7]] },
    [{ d: '2000.01.01', p: { A: 1 } }, { d: '2026.12.13', p: { A: 99, C: 4 } }, { d: '2026.12.15', p: { B: 8 } }],
  );
  assert.deepEqual(keep, [{ d: '2000.01.01', p: { A: 1 } }]);
  const h = Object.fromEntries(autoHist(series).map((s) => [s.d, s.p]));
  assert.equal(h['2026.12.12'].A, 12);
  assert.equal(h['2026.12.13'].A, 99, '고친 날');
  assert.equal(h['2026.12.15'].A, 15, '새 핑크빈 시세가 나오면 다시 자동');
  assert.equal(h['2026.12.13'].C, 4, '자동 시세 없는 템도 그날부터');
  assert.equal(h['2026.12.15'].C, 4);
  assert.equal(h['2026.12.13'].B, 7);
  assert.equal(h['2026.12.15'].B, 8, '자동 시세가 멈춘 템은 고친 값이 이어짐');
});

test('관리 화면은 자동 시세를 템별 날짜 시세로도 받아요', async () => {
  const env = fresh();
  await call(env, { body: { items: ['A'], rows: [{ d: day(-2), item: 'A', price: 5 }, { d: day(-1), item: 'A', price: 6 }] } });
  const admin = await withAuto(env.DB, { hist: [{ d: day(-1), p: { A: 9 } }] }, { merge: false });
  assert.deepEqual(admin.hist, [{ d: day(-1), p: { A: 9 } }]);
  assert.deepEqual([...admin.auto.series.A].sort(), [[day(-2), 5], [day(-1), 6]]);
});

test('매일 다시 줄여도 지난 기록이 깎이지 않아요 (120일 흉내)', () => {
  const D = (i) => new Date(Date.UTC(2026, 11, 1) + i * 864e5).toISOString().slice(0, 10).replace(/-/g, '.');
  let s = [];
  for (let i = -91; i <= 0; i++) s.push([D(i), 100 + i]); // 처음: 최근 91일
  s = compactSeries(s, D(0));
  for (let k = 1; k <= 120; k++) s = compactSeries([...s, [D(k), 100 + k]], D(k)); // 그 뒤 하루에 한 번씩
  const T = Date.parse(D(120).replace(/\./g, '-'));
  const ages = s.map(([d]) => Math.round((T - Date.parse(d.replace(/\./g, '-'))) / 864e5)).sort((a, b) => a - b);
  for (let a = 0; a <= 13; a++) assert.ok(ages.includes(a), `최근 ${a}일 전`);
  for (let w = 14; w + 7 <= 91; w += 7) assert.ok(ages.some((a) => a >= w && a < w + 7), `${w}~${w + 6}일 전 사이에 하나`);
  assert.ok(ages.filter((a) => a > 91).length >= 3, `91일보다 오래된 달 대표값 (${ages.filter((a) => a > 91)})`);
  assert.ok(s.length < 45, `${s.length}개`);
});

test('목록에서 뺀 템은 자동 시세에서도 지워요', async () => {
  const env = fresh();
  await call(env, { body: { items: ['A', 'B'], rows: [{ d: day(-1), item: 'A', price: 1 }, { d: day(-1), item: 'B', price: 2 }], state: { A: { d: day(-1) }, B: { d: day(-1) } } } });
  await call(env, { body: { items: ['A'], sources: ['A'], rows: [] } });
  const pub = await withAuto(env.DB, { hist: [] });
  assert.deepEqual(pub.hist, [{ d: day(-1), p: { A: 1 } }]);
  assert.deepEqual(Object.keys(pub.auto.items), ['A']);
  assert.deepEqual(Object.keys((await (await call(env, { method: 'GET' })).json()).state), ['A']);
});

test('오래된 날짜는 사이트와 같은 규칙으로 줄여요', () => {
  const today = '2026.12.01';
  const series = [];
  for (let i = 0; i < 200; i++) series.push([new Date(Date.UTC(2026, 11, 1) - i * 864e5).toISOString().slice(0, 10).replace(/-/g, '.'), i]);
  const out = compactSeries(series, today);
  const ages = out.map(([, i]) => i);
  assert.deepEqual(ages.slice(0, 14), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], '최근 13일은 하루마다');
  assert.ok(ages.filter((a) => a > 13 && a <= 91).length <= 12, '13주까지는 주마다');
  assert.ok(out.length < 40, `200일치가 ${out.length}개로`);
  assert.deepEqual(compactSeries([['2026.01.01', 5]], today), [['2026.01.01', 5]], '하나뿐이면 오래돼도 남김');
});

test('날짜마다 그날까지의 최신 값으로 채워요 (뜸하게 받는 템도 빠지지 않게)', () => {
  const hist = autoHist({ A: [['2026.11.28', 1], ['2026.11.30', 2]], B: [['2026.11.29', 9]] });
  assert.deepEqual(hist, [
    { d: '2026.11.28', p: { A: 1 } },
    { d: '2026.11.29', p: { A: 1, B: 9 } },
    { d: '2026.11.30', p: { A: 2, B: 9 } },
  ]);
});

test('자동 시세가 아직 없으면 응답을 그대로 둬요', async () => {
  const body = { hist: [{ d: '2000.01.01', p: { A: 1 } }], conf: {}, ver: '0' };
  assert.equal(await withAuto(makeD1(), body), body);
});
