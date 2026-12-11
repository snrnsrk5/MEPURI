#!/usr/bin/env node
/**
 * 가짜 서버 — MEPURI worker.js를 Cloudflare 없이 내 컴퓨터에서 돌려 보는 확인용 도구
 *
 *  · D1      : Node 내장 SQLite. --db 파일을 주면 거기 저장(껐다 켜도 남음), 안 주면 끌 때 사라져요
 *  · 사이트   : public/ 파일을 그대로 내보내요 (/admin → admin.html 처럼 .html 없는 주소도). 파일을 고치면 새로고침만
 *  · 비밀값   : 저장소에 .dev.vars(wrangler dev와 같은 파일)가 있으면 그 값을 쓰고 — 이때 꼭 .gitignore에 —,
 *              ADMIN_PASSWORD(관리 화면)·PRICE_SYNC_TOKEN(자동 시세)이 없으면 이번 실행용 값을 만들어 화면에 보여 줘요
 *  · 안 되는 것: 넥슨 조회·구글 로그인 (그 비밀값이 없으면 그 기능만 꺼져요), Cloudflare 캐시
 *
 * 사용법 (저장소 맨 위 폴더에서): node tools/dev-server.mjs [--port 8787] [--db ..\mepuri-dev.db] [--root <저장소 폴더>]
 *  --db는 저장소 밖에 두는 걸 추천해요 (git에 안 올라가게)
 * Node 22.15 이상 (24 권장).
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import * as nodeModule from 'node:module';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeD1 } from '../tests/d1-shim.mjs';

const USAGE = '사용법: node tools/dev-server.mjs [--port 8787] [--db <D1 파일>] [--root <저장소 폴더>]';

// wrangler와 같은 dotenv 모양: `KEY=값`, `export KEY=값`, 따옴표 값, 줄 끝 ` # 설명`
export function parseDevVars(text) {
  const out = {};
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue; // 빈 줄 · # 주석
    let v = m[2].trim();
    const q = /^(['"`])(.*?)\1(\s+#.*)?$/.exec(v);
    if (q) v = q[1] === '"' ? q[2].replace(/\\n/g, '\n') : q[2];
    else v = v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  }
  return out;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.woff': 'font/woff', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

// Cloudflare 정적 파일(env.ASSETS) 흉내: /admin → admin.html, / → index.html, public 밖은 안 내보냄
export function assets(dir) {
  const base = resolve(dir);
  return {
    async fetch(request) {
      let path;
      try {
        path = decodeURIComponent(new URL(request.url).pathname);
      } catch {
        return new Response('Bad Request', { status: 400 }); // %가 깨진 주소
      }
      if (path.endsWith('/')) path += 'index.html';
      for (const candidate of extname(path) ? [path] : [path + '.html', path + '/index.html']) {
        const file = normalize(join(base, candidate));
        if (!file.startsWith(base + sep)) continue;
        try {
          if ((await stat(file)).isFile()) return new Response(await readFile(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } });
        } catch {}
      }
      return new Response('Not Found', { status: 404 });
    },
  };
}

async function readDevVars(file) {
  try {
    return parseDevVars(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

async function start(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--help' || argv[i] === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (!['--root', '--port', '--db'].includes(argv[i]) || argv[i + 1] == null || argv[i + 1].startsWith('--')) {
      fail(`모르는 옵션이거나 값이 없어요: ${argv[i]}\n${USAGE}`);
    }
    args[argv[i].slice(2)] = argv[i + 1];
  }
  const root = resolve(args.root ?? '.');
  const port = Number(args.port ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`포트는 1~65535 숫자여야 해요: ${args.port}\n${USAGE}`);
  if (!existsSync(join(root, 'worker.js'))) fail(`${root} 에 worker.js가 없어요. MEPURI 저장소 맨 위 폴더에서 돌리거나 --root로 알려 주세요.`);
  if (typeof nodeModule.registerHooks !== 'function') fail(`Node ${process.versions.node}에선 안 돼요. Node 22.15 이상(24 권장)으로 돌려 주세요.`);

  // wrangler가 묶는 방식처럼 불러오기: 저장소의 .js는 ES 모듈(package.json이 없어도),
  // `import X from './beta/index.html'`은 글자 그대로
  const ROOT_URL = pathToFileURL(root + sep).href;
  nodeModule.registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith(ROOT_URL) && url.endsWith('.html')) {
        return { format: 'module', source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')), shortCircuit: true };
      }
      if (url.startsWith(ROOT_URL) && url.endsWith('.js')) {
        return { format: 'module', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });

  // Cloudflare 캐시는 없는 걸로 (넥슨 조회에서만 씀)
  globalThis.caches ??= { default: { match: async () => undefined, put: async () => {} }, open: async () => ({ match: async () => undefined, put: async () => {} }) };

  const vars = await readDevVars(join(root, '.dev.vars'));
  const fromFile = Object.keys(vars);
  // .dev.vars에 없으면 이번 실행에만 쓰는 시험용 값을 만들어요 (파일로 안 남겨요)
  const made = [];
  for (const [key, bytes] of [['ADMIN_PASSWORD', 12], ['PRICE_SYNC_TOKEN', 32]]) {
    if (!vars[key]) {
      vars[key] = randomBytes(bytes).toString('base64url');
      made.push(key);
    }
  }
  const env = { ...vars, DB: makeD1(args.db ? resolve(args.db) : ':memory:'), ASSETS: assets(join(root, 'public')) };
  const worker = (await import(pathToFileURL(join(root, 'worker.js')).href)).default;

  const SKIP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive']);
  createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null && !SKIP.has(k)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      headers.set('CF-Connecting-IP', '127.0.0.1');
      const hasBody = !['GET', 'HEAD'].includes(req.method) && chunks.length;
      const request = new Request(`http://${req.headers.host ?? `127.0.0.1:${port}`}${req.url}`, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
      const ctx = { waitUntil: (p) => Promise.resolve(p).catch((err) => console.error('waitUntil:', err)), passThroughOnException() {} };
      const response = await worker.fetch(request, env, ctx);
      const out = {};
      response.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) out['set-cookie'] = cookies;
      res.writeHead(response.status, out);
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
      if (new URL(request.url).pathname.startsWith('/api/')) console.log(`${req.method} ${req.url} → ${response.status}`);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('가짜 서버 오류: ' + (err?.message ?? err));
    }
  }).listen(port, '127.0.0.1', () => {
    console.log(`가짜 서버: http://localhost:${port}   관리 화면: http://localhost:${port}/admin`);
    console.log(`저장소 ${root} · D1 ${args.db ? resolve(args.db) : '메모리 (끄면 사라져요)'}`);
    if (fromFile.length) console.log(`.dev.vars에서 읽은 값: ${fromFile.join(', ')}`);
    if (made.length) {
      console.log('이번 실행에만 쓰는 시험용 값 (끄면 바뀌어요):');
      for (const k of made) console.log(`  ${k}=${vars[k]}`);
    }
    console.log('끄려면 Ctrl+C');
  });
}

// 직접 돌렸을 때만 서버를 켜요 (테스트가 parseDevVars·assets만 불러갈 땐 안 켜요)
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}
if (isMain()) await start(process.argv.slice(2));
