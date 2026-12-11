// 무작위 메소 금액을 실제 캡처 글자 조각으로 이어 붙여 만들고(큰 배율 2배 / 작은 배율 1배 / 1픽셀 어긋남), 판독 정확도 측정
//  node synth.js [개수] [캡처 파일 이름 — 기본 keep_meso1.png, 큰 배율은 inv_big_full_1.png]
const fs = require('fs'), { PNG } = require('pngjs');
require('./tpl.js'); require('./core.js'); const H = globalThis.HUNT;
const load = f => { const p = PNG.sync.read(fs.readFileSync(f)); return { w: p.width, h: p.height, d: p.data } };
// 글자 위치 기록 (시작 x0,y0 은 원본 좌표, a0 등은 1/2 줄인 좌표)
function glyphs(img) {
  const r = H.analyze(img);
  for (const c of (H.findCoin(img) || []).slice(0, 12).concat(H.findPills(img))) for (const ox of [0, 1]) for (const oy of [0, 1]) { globalThis.HUNT_POS = []; const m = H.readMeso(img, c, ox, oy); if (m.text === r.meso.text) { const P = globalThis.HUNT_POS; globalThis.HUNT_POS = null; return P } }
  throw new Error('no pos');
}
const SRC = [process.argv[3]||'keep_meso1.png'].map(f => (process.env.HUNT_CAPS||(__dirname+'/caps/'))+f).map(f => { const img = load(f), P = glyphs(img); const G = { img, top: Math.round(P[0].y0 + P[0].s * P[0].t), dig: {}, unit: {} };
  for (const q of P) { for (let k = 0; k < q.n; k++) { const d = q.d[k]; (G.dig[d] = G.dig[d] || []).push(Math.round(q.x0 + q.s * (q.a0 + 7 * k))) }
    if (q.unit) G.unit[q.unit] = { x: Math.round(q.x0 + q.s * (q.us - 1)), w: Math.round(q.s * (q.ue - q.us + 2)) } }
  return G });
const base = SRC[0], T0 = base.top, R0 = -8, R1 = 26; // 글자 띠 기준 위아래로 복사할 범위
const textX = (() => { const P = glyphs(base.img); return Math.round(P[0].x0 + P[0].s * (P[0].a0 - 2)) })(), rightCap = (() => { const P = glyphs(base.img), l = P[P.length - 1]; return Math.round(l.x0 + l.s * (l.ue + 4)) })();
function compose(groups) { // groups: [{d:'477',u:'억'},...]
  const W = 900, H2 = base.img.h, d = new Uint8ClampedArray(W * H2 * 4).fill(255);
  const blit = (src, sx, sy, w, h, dx, dy) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const X = sx + x, Y = sy + y, DX = dx + x, DY = dy + y; if (X < 0 || Y < 0 || X >= src.w || Y >= src.h || DX >= W || DY < 0 || DY >= H2) continue; const i = (Y * src.w + X) * 4, j = (DY * W + DX) * 4; d[j] = src.d[i]; d[j + 1] = src.d[i + 1]; d[j + 2] = src.d[i + 2]; d[j + 3] = 255 } };
  const B = base.img; let x = textX & ~1;
  blit(B, 0, 0, x, B.h, 0, 0); // 동전·알약 왼쪽
  const fillCol = (dx, w) => { for (let k = 0; k < w; k++) { blit(B, textX - 2, 0, 1, B.h, dx + k, 0); for (let y = T0 + R0 - 2; y < T0 + R1 + 2; y++) { const j = (y * W + dx + k) * 4; if (dx + k < W) d[j] = d[j + 1] = d[j + 2] = 255 } } }; // 알약 안쪽 흰 기둥 (글자 띠는 순백)
  const put = (G, sx, w) => { fillCol(x, w); blit(G.img, sx, G.top + R0, w, R1 - R0, x, T0 + R0); x += w };
  let gi = 0;
  for (const g of groups) {
    if (gi++) { fillCol(x, 14); x += 14 } // 띄어쓰기 7칸
    for (const ch of g.d) { const G = SRC.filter(S => S.dig[ch]); const S = G[Math.random() * G.length | 0], xs = S.dig[ch]; put(S, xs[Math.random() * xs.length | 0], 14) }
    if (g.u) { const S = SRC[Math.random() * SRC.length | 0], u = S.unit[g.u]; fillCol(x, 2); x += 2; put(S, u.x, u.w) }
  }
  fillCol(x, 30); x += 30; blit(B, rightCap, 0, B.w - rightCap, B.h, x, 0); x += B.w - rightCap;
  return { w: Math.min(W, x), h: H2, d: (() => { const o = new Uint8ClampedArray(Math.min(W, x) * H2 * 4); for (let y = 0; y < H2; y++) o.set(d.subarray(y * W * 4, (y * W + Math.min(W, x)) * 4), y * Math.min(W, x) * 4); return o })() };
}
const shift = (img, dx) => { const w = img.w + dx, d = new Uint8ClampedArray(w * img.h * 4).fill(255); for (let y = 0; y < img.h; y++) d.set(img.d.subarray(y * img.w * 4, (y + 1) * img.w * 4), (y * w + dx) * 4); return { w, h: img.h, d } };
const half = img => { const w = img.w >> 1, h = img.h >> 1, d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = ((2 * y) * img.w + 2 * x) * 4, j = (y * w + x) * 4; d[j] = img.d[i]; d[j + 1] = img.d[i + 1]; d[j + 2] = img.d[i + 2]; d[j + 3] = 255 } return { w, h, d } };
const DG = (process.argv[3]||'keep_meso1.png').includes('inv_big') ? '2345679' : '124579'; // 같은 화질 캡처 두 장에 있는 숫자만 (0·8은 실제 캡처로 따로 확인됨)
const rnd = n => { let s = ''; for (let i = 0; i < n; i++) s += DG[Math.random() * DG.length | 0]; return s };
const N = +process.argv[2] || 200, res = { big: 0, bigShift: 0, small: 0 }, fails = [];
let seed = 1; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // 같은 결과가 나오게
for (let i = 0; i < N; i++) {
  const hasE = Math.random() < .7, gs = [];
  if (hasE) gs.push({ d: rnd(1 + (Math.random() * 4 | 0)), u: '억' });
  gs.push({ d: rnd(1 + (Math.random() * 4 | 0)), u: '만' }); gs.push({ d: rnd(1 + (Math.random() * 4 | 0)), u: '' });
  const want = gs.map(g => g.d + g.u).join(' '), img = compose(gs);
  for (const [k, im] of [['big', img], ['bigShift', shift(img, 1)], ['small', half(img)]]) {
    let got; try { const r = H.analyze(im); got = r.err ? 'ERR' : r.meso.text } catch (e) { got = 'EXC ' + e.message }
    if (got === want) res[k]++; else { if (k === 'big' && fails.length < 3) fs.writeFileSync('syn_fail' + fails.length + '.png', PNG.sync.write(Object.assign(new PNG({ width: im.w, height: im.h }), { data: Buffer.from(im.d) }))); } if (got !== want && fails.length < 25) fails.push(`${k.padEnd(8)} ${want.padEnd(20)} → ${got}`);
    if (i === 0 && k === 'big') fs.writeFileSync('syn_example.png', PNG.sync.write(Object.assign(new PNG({ width: im.w, height: im.h }), { data: Buffer.from(im.d) })));
  }
}
console.log(`무작위 ${N}개 — 큰 배율 ${res.big}/${N}, 큰 배율 1px 밀림 ${res.bigShift}/${N}, 작은 배율 ${res.small}/${N}`);
console.log(fails.join('\n'));
