// 가짜 서버 부품(.dev.vars 읽기 · 정적 파일)과 D1 흉내가 D1처럼 움직이는지
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeD1 } from './d1-shim.mjs';
import { assets, parseDevVars } from '../tools/dev-server.mjs';

test('.dev.vars: export · 따옴표 · 줄 끝 설명 · BOM · 주석 줄', () => {
  const vars = parseDevVars('﻿# 설명 줄\nADMIN_PASSWORD=abc # 시험용\nexport PRICE_SYNC_TOKEN="x y#z"\nNEXON_API_KEY=\'k\'\n\nEMPTY=\n');
  assert.deepEqual(vars, { ADMIN_PASSWORD: 'abc', PRICE_SYNC_TOKEN: 'x y#z', NEXON_API_KEY: 'k', EMPTY: '' });
});

test('정적 파일: .html 없는 주소, 밖으로 나가는 주소, 깨진 %', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mepuri-assets-'));
  try {
    await mkdir(join(dir, 'public'));
    await writeFile(join(dir, 'public', 'admin.html'), '<p>admin</p>');
    await writeFile(join(dir, 'public', 'index.html'), '<p>home</p>');
    await writeFile(join(dir, 'secret.txt'), 'no');
    const a = assets(join(dir, 'public'));
    const get = (p) => a.fetch(new Request('http://127.0.0.1' + p));
    const admin = await get('/admin');
    assert.equal(admin.status, 200);
    assert.equal(await admin.text(), '<p>admin</p>');
    assert.match(admin.headers.get('content-type'), /text\/html/);
    assert.equal(await (await get('/')).text(), '<p>home</p>');
    for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/nope']) assert.equal((await get(p)).status, 404, p);
    assert.equal((await get('/%E0%A4%A')).status, 400);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('D1 흉내: exec은 줄마다, RETURNING·주석 붙은 SELECT도 run()에 결과, batch는 한 번에', async () => {
  const db = makeD1();
  assert.deepEqual(await db.exec('CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)\nINSERT INTO t VALUES (\'a\', 1)'), { count: 2, duration: 0 });

  const ins = await db.prepare('INSERT INTO t VALUES (?, ?) RETURNING k').bind('b', 2).run();
  assert.deepEqual(ins.results, [{ k: 'b' }]);
  const sel = await db.prepare('-- 주석\n/* 설명 */ SELECT count(*) AS n FROM t').run();
  assert.deepEqual(sel.results, [{ n: 2 }]);
  assert.equal(sel.meta.changes, 0);

  const row = await db.prepare('SELECT * FROM t WHERE k = ?').bind('a').first();
  assert.ok(Object.prototype.hasOwnProperty.call(row, 'v') && typeof row.hasOwnProperty === 'function');
  assert.equal(await db.prepare('SELECT v FROM t WHERE k = ?').bind('zz').first('v'), null);
  assert.equal((await db.prepare('UPDATE t SET v = v + 1').run()).meta.changes, 2);

  await assert.rejects(db.batch([db.prepare("INSERT INTO t VALUES ('c', 3)"), db.prepare('INSERT INTO nope VALUES (1)')]));
  assert.equal(await db.prepare("SELECT count(*) AS n FROM t WHERE k = 'c'").first('n'), 0); // 앞 문장도 되돌려짐
});
