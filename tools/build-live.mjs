// 베타(beta/index.html) → 정식(public/index.html) 만들기 (12.11)
//
// 베타가 원본이에요. 정식과 달라야 하는 곳은 베타 코드 안에서 BETA 스위치로 나눠 둠
// (건의 탭 · 채집 · 결산 「만드는 중」 · 시안 주소 ?hm= 등 · 기록 칸 'mepuri-beta:').
// 이 스크립트는 그 위에 정식에만 있는 것을 지금 정식 파일에서 그대로 옮겨 붙여요:
//   ① <head> 제목·설명·공유 태그·구조화 데이터 (베타는 「메푸리 베타」 + noindex)
//   ② 소개·FAQ 본문(#view 안 #app 아래) + 그 CSS + 넓은 화면 #app 높이
//   ③ render()가 #app에 그리기
// 그리고 BETA=false. 하나라도 안 맞으면 아무것도 안 써요.
//
//   node tools/build-live.mjs           → public/index.html 새로 씀
//   node tools/build-live.mjs --check   → 맞는지만 보기
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const check = process.argv.includes('--check');
const beta = readFileSync('beta/index.html', 'utf8');
const live = readFileSync('public/index.html', 'utf8');
if (beta.includes('\r\n')) throw new Error('beta/index.html 줄바꿈이 CRLF예요 — LF로 맞춰 주세요');

const cut = (s, a, b, name) => { // a부터 b 앞까지 (a 포함, b 미포함) — 꼭 한 번씩
  const i = s.indexOf(a), j = i < 0 ? -1 : s.indexOf(b, i);
  if (i < 0 || j < 0 || s.indexOf(a, i + 1) >= 0) throw new Error(`정식 파일에서 「${name}」 자리를 못 찾았어요`);
  return s.slice(i, j);
};
let out = beta;
const swap = (find, repl, name) => {
  const n = out.split(find).length - 1;
  if (n !== 1) throw new Error(`베타에서 「${name}」 자리가 ${n}곳이에요 (1곳이어야 해요)`);
  out = out.replace(find, () => repl);
};

// ① 머리
const PRE = '<link rel="preconnect" href="https://fonts.googleapis.com">';
const head = (s) => s.slice(0, s.indexOf('</head>')); // 머리 안에서만 찾기 (<title>은 그림 안에도 있어요)
swap(cut(head(beta), '\n<title>', PRE, '머리(베타)'), cut(head(live), '\n<title>', PRE, '머리'), '머리');
// ② 소개·FAQ CSS · 넓은 화면 #app · 본문
const END = '\n</style>\n</head>';
swap(END, cut(live, '\n/* 소개·FAQ (JS', END, '소개 CSS') + END, '</style></head>');
const VIEWL = '  #view{flex:1 1 auto;min-height:0;width:100%;overflow-y:auto}\n';
swap(VIEWL, VIEWL + cut(live, '  #app{height:100%}', '\n', '#app 높이') + '\n', '#view 넓은 화면');
swap(cut(beta, '<main class="wrap" id="view">', '</main>', '본문(베타)'), cut(live, '<main class="wrap" id="view">', '</main>', '본문'), '본문');
// ③ render()
const R0 = "  const v=document.getElementById('view');\n  try{renderBanner();renderTabs();";
swap(R0, cut(live, "  const v=document.getElementById('app')||", '  try{renderBanner();', 'render #app') + '  try{renderBanner();renderTabs();', 'render');
// 정식 스위치
swap("const BETA=true,BETA_P='mepuri-beta:';", "const BETA=false,BETA_P='';", 'BETA');

let n = 0;
for (const m of out.matchAll(/<script(?![^>]*src)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)) { new vm.Script(m[1]); n++; }
for (const bad of ['noindex', '<title>메푸리 베타</title>']) if (out.includes(bad)) throw new Error(`정식에 「${bad}」가 남았어요`);
console.log(`맞아요 · 스크립트 ${n}개 문법 OK · ${(Buffer.byteLength(out) / 1024).toFixed(0)}KB`);
if (!check) { writeFileSync('public/index.html', out); console.log('public/index.html을 새로 썼어요'); }
