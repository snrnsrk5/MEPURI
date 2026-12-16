// 메푸리 사냥 기록 — 캡처에서 메소·솔 에르다 조각 개수 읽기 (생성형 AI·OCR 없이, 게임 숫자 모양 맞추기)
// img = {w,h,d: RGBA 배열}. 모든 판단은 "작은 배율" 좌표로 맞춘 뒤 함 (큰 배율 = 정확히 2배 → 동전 크기로 배율 s를 잼)
(function (root) {
  const T = root.HUNT_T || {}; // 숫자 모양 (tpl.js 가 채움)
  for (const L of Object.values(T.item || {})) for (const t of L) if (typeof t.b === 'string') t.b = t.b.split('').map(Number);

  // ---------- 기본 ----------
  const L = (d, i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  function crop(img, x0, y0, w, h) { // 범위 밖은 흰색
    const o = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = x0 + x, sy = y0 + y, j = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx >= img.w || sy >= img.h) { o[j] = o[j + 1] = o[j + 2] = o[j + 3] = 255; continue }
      const i = (sy * img.w + sx) * 4; o[j] = img.d[i]; o[j + 1] = img.d[i + 1]; o[j + 2] = img.d[i + 2]; o[j + 3] = 255;
    }
    return { w, h, d: o };
  }
  function shrink(img, s) { // 면적 평균으로 1/s 배 (s>=1)
    if (s <= 1.01) return img;
    const w = Math.max(1, Math.round(img.w / s)), h = Math.max(1, Math.round(img.h / s)), o = new Uint8ClampedArray(w * h * 4);
    const fx = img.w / w, fy = img.h / h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = x * fx, x1 = (x + 1) * fx, y0 = y * fy, y1 = (y + 1) * fy; let r = 0, g = 0, b = 0, a = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) { const wy = Math.min(y1, yy + 1) - Math.max(y0, yy); if (wy <= 0) continue;
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) { const wx = Math.min(x1, xx + 1) - Math.max(x0, xx); if (wx <= 0) continue;
          const i = (Math.min(img.h - 1, yy) * img.w + Math.min(img.w - 1, xx)) * 4, k = wx * wy; r += img.d[i] * k; g += img.d[i + 1] * k; b += img.d[i + 2] * k; a += k } }
      const j = (y * w + x) * 4; o[j] = r / a; o[j + 1] = g / a; o[j + 2] = b / a; o[j + 3] = 255;
    }
    return { w, h, d: o };
  }
  function comps(mask, w, h, minN, eight) { // 연결 덩어리 (eight면 대각선도)
    const seen = new Uint8Array(w * h), out = [], st = [];
    for (let p = 0; p < w * h; p++) {
      if (!mask[p] || seen[p]) continue;
      let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; const px = []; st.push(p); seen[p] = 1;
      while (st.length) { const q = st.pop(), x = q % w, y = (q / w) | 0; n++; px.push(q);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; if (!eight && dx && dy) continue; const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const r = yy * w + xx; if (mask[r] && !seen[r]) { seen[r] = 1; st.push(r) } } }
      if (n >= (minN || 1)) out.push({ n, x0, y0, x1, y1, px });
    }
    return out;
  }

  // ---------- 1) 메소 동전 찾기 → 배율 ----------
  function findCoin(img) {
    const { w, h, d } = img, m = new Uint8Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 4) { const R = d[i], G = d[i + 1], B = d[i + 2]; m[p] = R > 200 && G > 110 && G < 215 && B < 110 && R - B > 120 ? 1 : 0 }
    let best = null;
    for (const c of comps(m, w, h, 30)) {
      const cw = c.x1 - c.x0 + 1, ch = c.y1 - c.y0 + 1, ar = cw / ch; if (ar < .9 || ar > 1.6) continue;
      const fill = c.n / (cw * ch); if (fill < .55) continue;
      // 오른쪽이 흰 알약 칸인지
      const cy = (c.y0 + c.y1) >> 1; let white = 0, tot = 0;
      for (let x = c.x1 + Math.round(ch * .6); x < Math.min(w, c.x1 + ch * 8); x++) { tot++; if (L(d, (cy * w + x) * 4) > 200) white++ }
      const sc = tot ? white / tot : 0; if (sc < .45) continue;
      const s = snapS(Math.sqrt(c.n / 88)); if (s < .7 || s > 3.2) continue;
      (best = best || []).push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, n: c.n, s, sc });
    }
    return best ? best.sort((a, b) => b.sc - a.sc) : null;
  }

  // 게임 화면 배율은 1배·2배 두 가지뿐 → 가까우면 딱 맞춤 (어림값으로 줄이면 오른쪽으로 갈수록 칸이 밀림)
  function snapS(s) { return Math.abs(s - 2) < .12 ? 2 : Math.abs(s - 1) < .08 ? 1 : s }

  // 동전이 잘려 안 보일 때: 흰 알약 칸(높이 = 작은 배율 21픽셀)을 찾고, 그 왼쪽 끝에 동전이 있다고 치고 읽음
  function findPills(img) {
    const { w, h, d } = img, m = new Uint8Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 4) m[p] = Math.min(d[i], d[i + 1], d[i + 2]) >= 240 ? 1 : 0;
    const out = [];
    for (const c of comps(m, w, h, 200)) {
      const pw = c.x1 - c.x0 + 1, ph = c.y1 - c.y0 + 1; if (ph < 17 || ph > 70 || pw < ph * 4) continue;
      const s = snapS(ph / 21), cy = (c.y0 + c.y1) / 2, cut = c.x0 <= 1, x1 = cut ? Math.round(c.x0 - 6 * s) : Math.round(c.x0 + 18 * s);
      out.push({ x0: x1 - Math.round(12 * s) + 1, x1, y0: Math.round(cy - 6 * s), y1: Math.round(cy + 6 * s), s, sc: 0, pill: 1 });
    }
    return out;
  }

  // ---------- 2) 메소 읽기 ----------
  function readMeso(img, coin, ox, oy) { // ox,oy = 큰 배율에서 줄일 때 시작 픽셀 어긋남 보정
    const s = coin.s, ch = coin.y1 - coin.y0 + 1, cy = (coin.y0 + coin.y1) / 2;
    // 동전 오른쪽 흰 칸 끝까지
    const row = Math.min(img.h - 1, Math.round(cy + ch * .75)); let x = Math.max(0, coin.x1 + 2), lastWhite = x, run = 0;
    for (; x < img.w; x++) { const v = L(img.d, (row * img.w + x) * 4); if (v > 200) { lastWhite = x; run = 0 } else if (++run > Math.max(2, s * 2)) break }
    const x0 = coin.x1 + Math.round(ch * .5) + (ox || 0), x1 = Math.max(x0 + 8, lastWhite), y0 = Math.round(cy - ch * 1.2) + (oy || 0), y1 = Math.round(cy + ch * 1.2);
    const sm = shrink(crop(img, x0, y0, x1 - x0, y1 - y0), s), w = sm.w, h = sm.h, g = new Float32Array(w * h);
    for (let p = 0; p < w * h; p++) g[p] = L(sm.d, p * 4);
    let mn = 255; for (const v of g) mn = Math.min(mn, v);
    const th = mn + (230 - mn) * .55, dk = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) dk[p] = g[p] < th ? 1 : 0;
    // 글자 띠 (숫자 줄): 행별 어두운 픽셀 수
    const rc = new Array(h).fill(0); for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) rc[y] += dk[y * w + xx];
    const mx = Math.max(...rc); if (mx < 3) return { err: '메소 글자를 못 찾았어요' };
    let t = 0; while (rc[t] < mx * .3) t++; let b = h - 1; while (rc[b] < mx * .3) b--;
    // 숫자는 늘 8줄. 숫자가 적으면(예: 7억 52만) 억·만의 위아래 삐침이 띠에 섞이므로, 8줄이 아니면 글자 전체 높이로 다시 잡음 (억·만은 숫자보다 위아래 1줄씩 큼)
    if (b - t + 1 !== 8) { let top = 0; while (top < h && rc[top] < 2) top++; let bot = h - 1; while (bot > 0 && rc[bot] < 2) bot--;
      while (top < bot && rc[top] >= w * .6) top++; while (bot > top && rc[bot] >= w * .6) bot--; // 알약 테두리 줄은 빼기
      const sp = bot - top + 1; if (sp === 8) { t = top; b = bot } else if (sp === 10) { t = top + 1; b = bot - 1 } else if (sp === 9) { if (rc[top] <= rc[bot]) { t = top + 1; b = bot } else { t = top; b = bot - 1 } } }
    const colDark = xx => { for (let y = Math.max(0, t - 2); y <= Math.min(h - 1, b + 2); y++) if (dk[y * w + xx]) return 1; return 0 };
    // 낱말 (빈 칸 5줄 이상이면 띄어쓰기 — 숫자 1은 폭이 좁아 앞에 3~4줄이 비므로)
    const words = []; let cur = null, gap = 0;
    for (let xx = 0; xx < w; xx++) { if (colDark(xx)) { if (!cur || gap >= 5) { cur = { a: xx, b: xx }; words.push(cur) } cur.b = xx; gap = 0 } else gap++ }
    const out = []; let txt = '', conf = 1, lastB = w - 1, cut = false;
    for (let wi = 0; wi < words.length; wi++) { const wd = words[wi];
      // 숫자 줄 밖(위·아래)에 픽셀이 있으면 끝에 억/만
      let outMin = 1e9, bot = 0;
      for (let xx = wd.a; xx <= wd.b; xx++) for (const y of [t - 1, b + 1]) if (y >= 0 && y < h && dk[y * w + xx]) { outMin = Math.min(outMin, xx); if (y === b + 1) bot++ }
      const unit = outMin < 1e9 ? (bot >= 4 ? '만' : '억') : '';
      const ua = unit ? outMin - 1 : wd.b + 2;
      // 글자 칸 시작: 보통 첫 어두운 줄. 단, 묶음이 1로 시작하면 1은 칸 오른쪽에 그려져서 실제 칸은 2~3줄 앞 → 몇 가지로 맞춰 보고 가장 잘 맞는 것
      let best = null;
      for (let sh = 0; sh <= 3; sh++) { const a0 = wd.a - sh, n = Math.max(0, Math.round((ua - a0) / 7)); let d = '', q = 1, bad = 0, sq = 0;
        for (let k = 0; k < n; k++) { const r = classMesoDigit(g, w, h, a0 + 7 * k, t, b, th); d += r.c; q = Math.min(q, r.q); sq += r.q; if (r.c === '?') bad++ }
        const sc = bad * 10 - sq / Math.max(1, n) + sh * .01; if (!best || sc < best.sc) best = { sc, d, q, a0, n } }
      const ds = best ? best.d : ''; if (root.HUNT_POS && best) root.HUNT_POS.push({ x0, y0, s, t, b, a0: best.a0, n: best.n, d: best.d, ua, us: unit ? outMin : null, ue: wd.b, unit, next: words[wi + 1] ? words[wi + 1].a : null }); if (best) { conf = Math.min(conf, best.q); if (root.HUNT_COLLECT) for (let k = 0; k < best.n; k++) root.HUNT_COLLECT.push({ h: b - t + 1, v: Array.from(cellGray(g, w, h, best.a0 + 7 * k, t, b, 6)) }) }
      txt += ds + unit + ' '; out.push({ ds, unit }); lastB = wd.b;
      if (!unit) { const nx = words[wi + 1]; if (nx && nx.a - wd.b < 12) cut = true; break } // 메소는 마지막 묶음에 단위가 없음 → 그 뒤(포인트 칸 등)는 안 읽음. 바로 옆에 글자가 더 있으면 잘못 끊은 것
    }
    // 값 계산
    let v = 0, acc = 0, bad = false;
    for (const o of out) { if (/\?/.test(o.ds)) bad = true; const n = parseInt(o.ds || '0', 10); if (o.unit === '억') v += n * 1e8; else if (o.unit === '만') v += n * 1e4; else v += n }
    return { text: txt.trim(), value: bad ? null : v, conf, cut, box: [x0, y0, Math.min(x1, x0 + Math.round((lastB + 4) * s)), y1] };
  }
  function cellGray(g, w, h, x, t, b, cw) { // x부터 cw칸, t~b줄 → 0~1 어두움
    const H = b - t + 1, o = new Float32Array(cw * H);
    for (let y = 0; y < H; y++) for (let k = 0; k < cw; k++) { const xx = x + k, yy = t + y; o[y * cw + k] = xx >= 0 && xx < w ? Math.max(0, Math.min(1, (230 - g[yy * w + xx]) / 120)) : 0 }
    return o;
  }
  function classMesoDigit(g, w, h, x, t, b) {
    const H = b - t + 1; let best = { c: '?', e: 1e9 };
    for (let dx = -1; dx <= 1; dx++) {
      const cell = cellGray(g, w, h, x + dx, t, b, 6);
      for (const [c, list] of Object.entries(T.meso || {})) for (const tp of list) {
        if (tp.h !== H) continue; let e = 0; for (let i = 0; i < cell.length; i++) { const q = cell[i] - tp.v[i]; e += q * q }
        e /= cell.length; if (e < best.e) best = { c, e };
      }
    }
    if (best.e > .06) return { c: '?', q: 0 };
    return { c: best.c, q: 1 - best.e / .06 };
  }

  // ---------- 3) 솔 에르다 조각 칸 찾기 ----------
  function findFrag(sm, coin) { // sm = 작은 배율로 줄인 이미지, coin = 그 좌표의 동전. 캡처 가장자리에 반쯤 잘린 칸도 보이는 부분으로 맞춰 봄
    const tp = T.frag; if (!tp) return [];
    const { w, h, d } = sm, tw = tp.w, th = tp.h, pts = [];
    for (let i = 0; i < tw * th; i++) if (tp.m[i]) pts.push(i);
    const sub = pts.filter((_, k) => k % 4 === 0);
    const X0 = Math.max(-Math.round(tw * .6), coin.x0 - 20), X1 = Math.min(w - Math.round(tw * .4), coin.x0 + 820), Y0 = Math.max(-Math.round(th * .6), coin.y0 - 440), Y1 = Math.max(0, coin.y0 - th + 2);
    const score = (x, y, P) => { let e = 0, n = 0; for (const i of P) { const xx = x + i % tw, yy = y + ((i / tw) | 0); if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = (yy * w + xx) * 4, k = i * 3; n++; e += Math.abs(d[j] - tp.c[k]) + Math.abs(d[j + 1] - tp.c[k + 1]) + Math.abs(d[j + 2] - tp.c[k + 2]) }
      return n < P.length * .38 ? 1e9 : e / n / 3 };
    const cand = [];
    for (let y = Y0; y <= Y1; y += 2) for (let x = X0; x <= X1; x += 2) { const e = score(x, y, sub); if (e < 40) cand.push({ x, y, e }) }
    cand.sort((a, b) => a.e - b.e);
    const found = [];
    for (const c of cand) {
      if (found.some(f => Math.abs(f.x - c.x) < 30 && Math.abs(f.y - c.y) < 30)) continue;
      let bx = c.x, by = c.y, be = 1e9;
      for (let y = c.y - 2; y <= c.y + 2; y++) for (let x = c.x - 2; x <= c.x + 2; x++) { const e = score(x, y, pts); if (e < be) { be = e; bx = x; by = y } }
      // 숫자 칸(아래 왼쪽)이 캡처 안에 다 있어야 읽을 수 있음
      const cx0 = bx + tp.dx, cy0 = by + tp.dy; if (cx0 < 0 || cy0 < 0 || cx0 + tp.dw > w || cy0 + tp.dh > h) continue;
      if (be < 26) found.push({ x: bx, y: by, e: be });
      if (found.length >= 6) break;
    }
    return found;
  }

  // ---------- 4) 아이템 개수 숫자 읽기 ----------
  function readCount(sm, x0, y0, w0, h0) { // 칸 아래 왼쪽 영역
    const { w, d } = sm, W = w0, H = h0, blk = new Uint8Array(W * H), lit = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y0 + y) * w + x0 + x) * 4, M = Math.max(d[i], d[i + 1], d[i + 2]), m = Math.min(d[i], d[i + 1], d[i + 2]);
      blk[y * W + x] = M < 60 ? 1 : 0; lit[y * W + x] = m >= 245 || (d[i + 2] - d[i] >= 25 && d[i + 2] >= 170) ? 1 : 0 }
    // 안쪽: 영역 가장자리에서 검은 테두리를 넘지 않고 채워 들어가 안 닿는 곳 (아이템 그림 테두리가 있어도 위쪽이 열려 있어 바깥으로 침)
    const out = new Uint8Array(W * H), st = [];
    for (let x = 0; x < W; x++) for (const y of [0, H - 1]) { const p = y * W + x; if (!blk[p] && !out[p]) { out[p] = 1; st.push(p) } }
    for (let y = 0; y < H; y++) for (const x of [0, W - 1]) { const p = y * W + x; if (!blk[p] && !out[p]) { out[p] = 1; st.push(p) } }
    while (st.length) { const p = st.pop(), x = p % W; for (const r of [p - 1, p + 1, p - W, p + W]) { if (r < 0 || r >= W * H) continue; if ((r === p - 1 && x === 0) || (r === p + 1 && x === W - 1)) continue; if (!blk[r] && !out[r]) { out[r] = 1; st.push(r) } } }
    const core = new Uint8Array(W * H); for (let p = 0; p < W * H; p++) core[p] = !blk[p] && !out[p] && lit[p] ? 1 : 0;
    let cs0 = comps(core, W, H, 2, true);
    cs0 = mergeStack(cs0);
    let cs = cs0.filter(c => c.y1 - c.y0 >= 4).sort((a, b) => a.x0 - b.x0);
    { // 아이템 그림 조각 걸러내기 (12.16): 숫자는 모두 같은 밑줄에 닿고 키가 같음 — 숫자 위에 붙은 그림은 잘라내고, 밑줄에 안 닿는 덩어리는 버림
      const DH = 8; // 숫자 속(흰·하늘) 높이 - 1 (배율 1 기준)
      const clip = c => { if (c.y1 - c.y0 <= DH) return c; const y0 = c.y1 - DH; let x0 = 1e9, x1 = -1; for (let y = y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (core[y * W + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x) } return x1 < 0 ? c : { ...c, y0, x0, x1 } };
      let best = null; // 밑줄 = 숫자 견본과 가장 잘 맞는 덩어리의 아래 끝
      for (const c of cs) { const k = clip(c); if (k.x1 - k.x0 + 1 > 9 || k.y1 - k.y0 < 7) continue; const r = classItemDigit(core, blk, W, H, k); if (r.c !== '?' && (!best || r.q > best.q || (r.q === best.q && k.y1 > best.y1))) best = { q: r.q, y1: k.y1 } }
      if (best) cs = cs.filter(c => c.y1 >= best.y1 - 1).map(clip);
    }
    let s = '', q = 1;
    for (const c of cs) {
      const bw = c.x1 - c.x0 + 1;
      if (bw <= 9 || !T.item) { const r = classItemDigit(core, blk, W, H, c); s += r.c; q = Math.min(q, r.q); continue }
      // 넓은 덩어리: 1~3번 잘라 보고 가장 잘 맞는 것
      const sub = (a0, a1) => { let y0 = 1e9, y1 = -1; for (let y = c.y0; y <= c.y1; y++) for (let x = a0; x <= a1; x++) if (core[y * W + x]) { y0 = Math.min(y0, y); y1 = Math.max(y1, y) } return y1 < 0 ? null : { x0: a0, x1: a1, y0, y1 } };
      let best = null;
      const tryCuts = (cuts) => { const xs = [c.x0, ...cuts, c.x1 + 1]; let txt = '', e = 0; for (let i = 0; i < xs.length - 1; i++) { const b = sub(xs[i], xs[i + 1] - 1); if ((i === 0 || i === xs.length - 2) && (!b || b.y1 < c.y1 - 1)) { e += .5; continue } /* 12.16 밑줄에 안 닿는 끝 조각 = 숫자에 붙은 아이템 그림 → 버림 */ if (!b || b.y1 - b.y0 < 4) return; const r = classItemDigit(core, blk, W, H, b); txt += r.c; e += 1 - r.q } if (!txt) return; if (!best || e < best.e) best = { txt, e, n: xs.length - 1 } };
      for (let a1 = c.x0 + 3; a1 <= c.x1 - 2; a1++) { tryCuts([a1]); for (let a2 = a1 + 3; a2 <= c.x1 - 2; a2++) tryCuts([a1, a2]) }
      if (best) { s += best.txt; q = Math.min(q, 1 - best.e / best.n) } else { s += '?'; q = 0 }
    }
    return { text: s, value: s && !/\?/.test(s) ? parseInt(s, 10) : null, conf: q, comps: cs.map(c => [c.x0 + x0, c.y0 + y0, c.x1 + x0, c.y1 + y0]) };
  }
  function mergeStack(cs) { // 가로로 반 넘게 겹치는 덩어리(8의 위·아래 고리 등)는 한 글자로
    cs = cs.slice().sort((a, b) => a.x0 - b.x0); let ch = true;
    while (ch) { ch = false;
      for (let i = 0; i < cs.length && !ch; i++) for (let j = i + 1; j < cs.length && !ch; j++) { const a = cs[i], b = cs[j], ov = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
        if (ov >= Math.min(a.x1 - a.x0 + 1, b.x1 - b.x0 + 1) * .5) { cs[i] = { n: a.n + b.n, x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), px: a.px.concat(b.px) }; cs.splice(j, 1); ch = true } } }
    return cs;
  }
  function itemFeat(core, blk, W, H, c) { // 덩어리 둘레 1칸까지 원래 픽셀 모양: 1=안쪽(흰·하늘), 2=검은 선, 0=바탕
    const x0 = c.x0 - 1, y0 = c.y0 - 1, w = c.x1 - c.x0 + 3, h = c.y1 - c.y0 + 3, b = [];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const ok = x >= 0 && y >= 0 && x < W && y < H, p = y * W + x; b.push(!ok ? 0 : core[p] ? 1 : blk[p] ? 2 : 0) }
    return { w, h, b };
  }
  function bitDist(a, t) { // 아래·왼쪽 맞추고 ±1칸 밀어 보며 다른 픽셀 비율
    if (Math.abs(a.w - t.w) > 2 || Math.abs(a.h - t.h) > 2) return 1;
    let best = 1;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const W = Math.max(a.w, t.w) + 2, H = Math.max(a.h, t.h) + 2; let diff = 0, on = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const ay = a.h - 1 - (H - 2 - y), ax = x - 1, ty = t.h - 1 - (H - 2 - y) + oy, tx = x - 1 + ox;
        const av = ay >= 0 && ay < a.h && ax >= 0 && ax < a.w ? a.b[ay * a.w + ax] : 0, tv = ty >= 0 && ty < t.h && tx >= 0 && tx < t.w ? t.b[ty * t.w + tx] : 0;
        if (av || tv) on++; if (av !== tv) diff += (av && tv) ? 1 : (av === 1 || tv === 1 ? 1 : .5);
      }
      best = Math.min(best, on ? diff / on : 1);
    }
    return best;
  }
  function classItemDigit(core, blk, W, H, c) {
    const f = itemFeat(core, blk, W, H, c); let best = { c: '?', e: 1 }, second = 1;
    for (const [ch, list] of Object.entries(T.item || {})) { let e = 1; for (const tp of list) e = Math.min(e, bitDist(f, tp)); if (e < best.e) { if (best.c !== ch) second = best.e; best = { c: ch, e } } else if (e < second) second = e }
    if (best.e > .45) return { c: '?', q: 0 };
    return { c: best.c, q: best.e < .12 ? 1 : Math.max(0, 1 - (best.e - .12) * 4) }; // 견본과 거의 같으면 확실
  }

  // 큰 배율 숫자 칸: 평균으로 줄이면 2픽셀 선의 시작 위치가 어긋날 때 회색으로 뭉개짐 → s칸마다 한 픽셀씩 뽑되, 검정·흰색이 가장 또렷한 시작 위치를 고름
  function readCountAt(img, s, x0, y0, w, h) { // x0,y0,w,h 는 작은 배율 좌표
    if (s < 1.3) return readCount(img, Math.round(x0), Math.round(y0), w, h);
    const k = Math.round(s); let best = null;
    for (let oy = 0; oy < k; oy++) for (let ox = 0; ox < k; ox++) {
      const o = new Uint8ClampedArray(w * h * 4); let pure = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(img.w - 1, Math.max(0, Math.floor(x0 * s) + x * k + ox)), sy = Math.min(img.h - 1, Math.max(0, Math.floor(y0 * s) + y * k + oy)), i = (sy * img.w + sx) * 4, j = (y * w + x) * 4;
        o[j] = img.d[i]; o[j + 1] = img.d[i + 1]; o[j + 2] = img.d[i + 2]; o[j + 3] = 255;
        const M = Math.max(img.d[i], img.d[i + 1], img.d[i + 2]), m = Math.min(img.d[i], img.d[i + 1], img.d[i + 2]); if (M < 60 || m >= 245) pure++;
      }
      if (!best || pure > best.pure) best = { pure, im: { w, h, d: o } };
    }
    const r = readCount(best.im, 0, 0, w, h);
    r.comps = r.comps.map(b => [x0 + b[0], y0 + b[1], x0 + b[2], y0 + b[3]]); return r;
  }

  // ---------- 전체 ----------
  function analyze(img) {
    const cands = (findCoin(img) || []).slice(0, 12).concat(findPills(img).slice(0, 8)); if (!cands.length) return { err: '메소 칸을 못 찾았어요. 인벤토리 창 아래 메소 숫자가 보이게 찍어 주세요' };
    let coin = null, meso = null, bestQ = -1;
    const tries = [];
    for (const c of cands) { const k = c.s >= 1.3 ? Math.round(c.s) : 1; for (let oy = 0; oy < k; oy++) for (let ox = 0; ox < k; ox++) tries.push([c, ox, oy]) }
    for (const [c, ox, oy] of tries) {
      let m; try { m = readMeso(img, c, ox, oy) } catch (e) { continue }
      if (!m || m.err || !m.text) continue;
      const groups = m.text.split(' '), okFmt = groups.every((g, i) => /^\d{1,4}(억|만)?$/.test(g.replace(/\?/g, '0')) && (i === groups.length - 1 ? !/[억만]$/.test(g) : /[억만]$/.test(g)));
      const q = (okFmt ? 2 : 0) + (m.value != null ? 1 : 0) + m.conf - (m.cut ? 1.5 : 0) + (okFmt ? Math.min(groups.length, 3) * .4 : 0) - (c.pill ? .005 : 0);
      if (q > bestQ) { bestQ = q; coin = c; meso = m }
    }
    if (!coin) { coin = cands[0]; if (coin.pill && !findCoin(img)) return { err: '메소 칸을 못 찾았어요. 인벤토리 창 아래 메소 숫자가 보이게 찍어 주세요' }; meso = { err: '메소 글자를 못 읽었어요', text: '', value: null, conf: 0 } }
    const s = coin.s, sm = shrink(img, s), sc = { x0: Math.round(coin.x0 / s), y0: Math.round(coin.y0 / s), x1: Math.round(coin.x1 / s), y1: Math.round(coin.y1 / s) };
    // 숫자가 하나도 없고(1개짜리도 「1」이 보임) 그림도 덜 닮은 칸 = 인벤토리 밖 배경(보라 꽃 등) → 뺌. 진짜 칸은 e 0~12, 배경은 23~26 (12.16 사용자 원본 캡처)
    const fr = findFrag(sm, sc).map(f => { const r = readCountAt(img, s, f.x + T.frag.dx, f.y + T.frag.dy, T.frag.dw, T.frag.dh); return { ...f, ...r } }).filter(f => !(f.e >= 16 && !(f.text || '').length));
    const fragTotal = fr.length && fr.every(f => f.value != null) ? fr.reduce((a, f) => a + f.value, 0) : (fr.length ? null : 0);
    return { scale: +s.toFixed(2), coin, meso, frags: fr, fragTotal };
  }
  root.HUNT = { findPills, readCountAt, mergeStack, analyze, findCoin, readMeso, shrink, crop, comps, readCount, itemFeat, findFrag, L };
})(typeof window !== 'undefined' ? window : globalThis);
